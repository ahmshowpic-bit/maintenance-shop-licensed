/**
 * A log file has to be able to say why a write was refused, and the engine must not be able to wedge the screens.
 *
 * Why this test exists: on 1 Jan the app could read everything and write nothing, and four log files came back with no
 * useful line in them - the refusal never reached the log at all, and the one export that carried it named the wrong
 * cause twice. Then at 15:58 the sync worker stopped answering while it kept talking, so the silence watchdog never
 * replaced it and every screen behind it, including the export, waited ten minutes for nothing.
 *
 * What this asserts:
 *   1. the change rule's conditions are judged from the document we actually sent and the control we actually hold,
 *      every failing one, in the rule's own order - and a refusal nothing explains says exactly that;
 *   2. the pass line and the refusal line carry six-character prefixes, never a whole uid;
 *   3. a call is a wedge on its own clock, not on the engine's last word anywhere, and a restart is allowed until the
 *      cap and then said out loud instead of silently giving up;
 *   4. the three lines are wired where they have to be: the pass summary, the refusal branch, the app's log, and the
 *      watchdog.
 *
 * Run from the repo root: npx tsx tests/sync_diag_line_smoke.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { identityLogLine, refusalConditions, refusalLine, shortId, type ControlFacts, type SentDocFacts } from '../backend/src/core/sync/refusal';
import { callExceededGrace, restartAllowed } from '../backend/src/core/sync/wedge';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const ME = 'device-uid-now-1234', SHOP = 'shop-uid-9', PHONE = 'phone-uid-7';
const control = (over: Partial<ControlFacts> = {}): ControlFacts => ({
  protocol: 2, generation: 176, pcUid: ME, phoneUid: PHONE,
  pcInstance: 'inst-pc', phoneInstance: 'inst-phone', phoneState: 'verified',
  ackGeneration: 176, ackPhoneUid: PHONE, ...over,
});
const doc = (over: Partial<SentDocFacts> = {}): SentDocFacts => ({
  protocol: 2, generation: 176, authorUid: ME, device: 'pc', instance: 'inst-pc', ...over,
});

// 1) a document that satisfies every condition explains nothing
check('a document that satisfies the rule has no failing condition', refusalConditions(doc(), control(), ME).length === 0);

// each condition alone, in the rule's own order
check('protocol is named first when it is wrong', refusalConditions(doc({ protocol: 1 }), control(), ME).join() === 'protocol');
check('a generation the control does not have is named', refusalConditions(doc({ generation: 175 }), control(), ME).join() === 'generation');
check('an author that is not the token is named', refusalConditions(doc({ authorUid: 'someone-else' }), control(), ME).join() === 'authorUid');
check('an identity the control does not name is named', refusalConditions(doc(), control({ pcUid: SHOP }), ME).join() === 'identity');
check('an instance the control does not hold is named', refusalConditions(doc({ instance: 'inst-old' }), control(), ME).join() === 'instance');

// two at once: both, in rule order, never one picked at random
check('two failing conditions are both named, in the rule order',
  refusalConditions(doc({ generation: 175, instance: 'inst-old' }), control(), ME).join() === 'generation,instance');

// the phone: its write needs the verified state or a matching ack, and it is judged as a phone
check('the phone with a verified control and a matching ack has no failing condition',
  refusalConditions(doc({ device: 'android', instance: 'inst-phone', authorUid: PHONE }), control({ phoneState: 'bootstrapping' }), PHONE).length === 0);
check('the phone in bootstrapping with no ack for this generation is named',
  refusalConditions(doc({ device: 'android', instance: 'inst-phone', authorUid: PHONE }), control({ phoneState: 'bootstrapping', ackGeneration: 175 }), PHONE).join() === 'ack');
check('the phone whose control is neither verified nor bootstrapping is named for its state',
  refusalConditions(doc({ device: 'android', instance: 'inst-phone', authorUid: PHONE }), control({ phoneState: 'pairing' }), PHONE).join() === 'phoneState');
check('the phone with another phone identity is named for identity',
  refusalConditions(doc({ device: 'android', instance: 'inst-phone' }), control(), ME).join() === 'identity');

// a refusal nothing explains must say so rather than guess
check('an unexplained refusal says so', refusalLine('repairs', 41, []).includes('no condition in this list explains it'));
check('a named refusal carries the table, the row and the conditions',
  refusalLine('repairs', 41, ['generation', 'instance']) === 'refused repairs#41 — generation, instance');

// 2) no whole uid, anywhere
check('a short id is six characters', shortId(ME).length === 6 && ME.startsWith(shortId(ME)));
check('a missing id is a dash, not a crash', shortId(null) === '—' && shortId(undefined) === '—');
check('the refusal line never contains a uid', !refusalLine('repairs', 41, ['identity']).includes(ME));

// 3) the wedge is on the call's own clock
check('a call inside the grace is not a wedge', callExceededGrace(1000, 1000 + 59_000, 60_000) === false);
check('a call at the grace is a wedge', callExceededGrace(1000, 1000 + 60_000, 60_000) === true);
check('chatter elsewhere does not reset it: the clock is the call\'s own', callExceededGrace(1000, 1000 + 600_000, 60_000) === true);
check('a restart is allowed while restarts remain', restartAllowed(0, 8) === true && restartAllowed(7, 8) === true);
check('at the cap no restart is claimed', restartAllowed(8, 8) === false);

// 4) wiring: the lines exist where they have to
const read = (rel: string): string => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
const firestore = read('backend/src/core/sync/firestore.ts');
const main = read('electron/main.ts');
const host = read('electron/syncHost.ts');
const service = read('backend/src/modules/sync/sync.service.ts');
// the line must be on the return every pass takes, not only on the helper that early returns use: the hand-built
// summary at the end of the pass is the one his computer returns on, and it dropped the line for three builds
check('the pass summary carries the identity line', /identity\?: IdentityLine/.test(firestore)
  && /identity = await buildIdentityLine\(control\)/.test(firestore)
  && /state: after\.state, detail: after\.detail, \.\.\.\(identity \? \{ identity \} : \{\}\)/.test(firestore));
check('the refusal branch judges the conditions from the control it just read', /refusalConditions\(/.test(firestore) && /readControl\(ctx\.client\)/.test(firestore));
check('the app log prints the pass line', /sync: identity \$\{i\.branch\}/.test(main));
check('the app log prints one line per refusal', /sync: refused \$\{f\.tbl\}#\$\{f\.rowId\}/.test(main));
check('the run result carries the identity and the refusals', /identity\?: \{/.test(service) && /refusals\?: \{/.test(service));
check('the watchdog measures the call, not the engine\'s last word', /callExceededGrace\(startedAt, now, wedgeGraceMs\)/.test(host));
check('the watchdog says so when it has no restarts left', /no restarts left this session/.test(host));
check('the identity line prints prefixes only', /controlUid: shortId\(/.test(firestore) && /deviceUid: shortId\(/.test(firestore));

// the pass line itself, and the two placements that made it invisible on 1 Jan
const line = identityLogLine({
  branch: 'match', controlGeneration: 176, controlInstance: 'abc123', deviceGeneration: 176, deviceInstance: 'abc123',
  controlUid: 'def456', deviceUid: 'def456', phoneState: 'verified', failing: [],
});
check('the pass line names the branch, both generations, both instances and the verdict', /identity match/.test(line) && /control gen=176 inst=abc123/.test(line) && /this gen=176 inst=abc123/.test(line) && /fails=none/.test(line), line);
check('a failing condition appears on the pass line', /fails=instance/.test(identityLogLine({ ...{ branch: 'match', controlGeneration: 1, controlInstance: 'a', deviceGeneration: 1, deviceInstance: 'b', controlUid: 'c', deviceUid: 'c', phoneState: 'verified' }, failing: ['instance'] })));
check('the pass line never carries a whole uid', !line.includes(ME) && !line.includes(SHOP));
check('the pass line is built before the fence check, so a fenced device still prints it',
  firestore.indexOf('identity = await buildIdentityLine(control)') > 0
  && firestore.indexOf('identity = await buildIdentityLine(control)') < firestore.indexOf("const mine = ctx.role"));
const core = read('electron/syncWorkerCore.ts');
check('every pass reports its line from the engine thread', /setPassReporter\(/.test(service) && /passReporter\?\.\(identityLogLine/.test(service));
check('the engine thread hands the line to the host', /setPassReporter\(/.test(core) && /type: 'log'/.test(core));
check('the host writes it to the log file', /type === 'log'/.test(host) && /log\(level, String\(m\.text/.test(host));
check('the startup line carries the state and the gate', /state=\$\{r\.state/.test(main) && /gate=\$\{r\.gate/.test(main));
check('a run that returned early says which gate it stopped at', /gate: 'not-allowed'/.test(service) && /gate: 'quota-quiet'/.test(service));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
