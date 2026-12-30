// Run: npx tsx tests/rules_refusal_smoke.ts
//
// A refused write must say its own name. From the outside a rules refusal is indistinguishable from «nothing happened»:
// the write does not land, the other device sees no digest, and the card reports the peer offline. Tonight's generation
// 92-versus-93 refusal is exactly that shape. This proof pins the line the diagnostics export carries.
import { rulesRefusalLine } from '../backend/src/core/sync/failureText';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const line = rulesRefusalLine('pc-u1-000123', 92, 93);
check('the line says it was a rules refusal', line.startsWith('rules-refused'), line);
check('it names the document that was refused', line.includes('pc-u1-000123'));
check('it names the generation this device wrote under', line.includes('generation=92'));
check('it names the generation the shop is actually on', line.includes('shop-generation=93'));
const blind = rulesRefusalLine('doc-1', 5, null);
check('and it never claims a generation it could not read', blind.includes('shop-generation=unknown'), blind);
check('the card is not given this text', !/[\u0600-\u06FF]/.test(line), 'no Arabic in the export line');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
