// Run: npx tsx tests/firestore_rules_smoke.ts — the protocol-2 tenant/fencing boundary, checked statically.
// The authoritative proof is the emulator suite (tests-emulator) plus sync_rules2_smoke against the enforcing
// fake; this refuses the careless edit: a rule that drops the device-identity check, the generation, the
// acceptance stamp, or opens a default-allow, fails here.
import fs from 'node:fs';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const rules = fs.readFileSync('firestore.rules', 'utf8');
const code = rules.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const flat = code.replace(/\s+/g, ' ');

check('the shop path is match /shops/{shopId}', /match \/shops\/\{shopId\} \{/.test(code));
check('the computer and phone are named by device identity in the control record',
  flat.includes('request.auth.uid == control(shopId).pcUid') && flat.includes('request.auth.uid == control(shopId).phoneUid'));
const changesBlock = flat.slice(flat.indexOf('match /changes/{docId}'), flat.indexOf('match /devices/{device}'));
check('the shop account alone cannot write shop data (canRead is read-only; changes need a device identity)',
  flat.includes('function canRead()') && !changesBlock.includes('uid == shopId')
  && changesBlock.includes('isPc()') && changesBlock.includes('phoneWriteOk()'));
check('control record: created once by the shop account as protocol 2 generation 1',
  flat.includes('request.resource.data.protocol == 2') && flat.includes('request.resource.data.generation == 1')
  && flat.includes("request.resource.data.phoneState == 'none'"));
check('control record: only the computer identity manages pairing; recovery needs the code hash to rotate',
  flat.includes('hashing.sha256(request.resource.data.recoveryProof.toUtf8()).toHexString() == resource.data.recoveryHash')
  && flat.includes('request.resource.data.recoveryHash != resource.data.recoveryHash'));
check('change documents: current generation, own author uid, Firestore acceptance stamp',
  flat.includes('request.resource.data.generation == control(shopId).generation')
  && flat.includes('request.resource.data.authorUid == request.auth.uid')
  && flat.includes('request.resource.data.acceptedAt == request.time'));
check('change documents: phone writes only after verification (phoneWriteOk gate)',
  flat.includes('phoneWriteOk()') && flat.includes("c.phoneState == 'verified'"));
check('change documents are immutable once accepted', /match \/changes\/\{docId\} \{[^}]*allow update: if false;/.test(flat));
check('there is no open rule anywhere', !/allow[^;]*:\s*if\s+true/.test(code));
check('every other path is closed', /match \/\{document=\*\*\} \{ allow read, write: if false; \}/.test(flat));
check('the queue index is declared for device + journal + seq',
  JSON.parse(fs.readFileSync('firestore.indexes.json', 'utf8')).indexes.some(
    (i: { collectionGroup: string; fields: Array<{ fieldPath: string }> }) =>
      i.collectionGroup === 'changes' && i.fields.map((f) => f.fieldPath).join(',') === 'device,instance,seq'));
check('the rules and the index file are wired in firebase.json', (() => {
  const j = JSON.parse(fs.readFileSync('firebase.json', 'utf8')) as { firestore?: { rules?: string; indexes?: string } };
  return j.firestore?.rules === 'firestore.rules' && j.firestore?.indexes === 'firestore.indexes.json';
})());

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
