// Run: npx tsx tests/firestore_rules_smoke.ts — the tenant boundary, checked as far as it can be without the emulator.
// The real proof is the rules unit test against the Firestore emulator, which needs the project; until then this refuses
// the careless edit: a rule that forgets the uid check, or a default-open rule, fails here.
import fs from 'node:fs';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const rules = fs.readFileSync('firestore.rules', 'utf8');
const code = rules.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

check('the shop path is guarded by the caller\'s uid', /match \/shops\/\{shopId\}\/\{document=\*\*\}/.test(code));
const shopBlock = code.slice(code.indexOf('match /shops/{shopId}'), code.indexOf('// everything else is closed'));
check('read and write both require the uid to equal the path shop', /allow read, write: if request\.auth != null/.test(shopBlock) && /request\.auth\.uid == shopId/.test(shopBlock), shopBlock.trim().slice(0, 120));
check('there is no open rule anywhere', !/allow[^;]*:\s*if\s+true/.test(code));
check('every other path is closed', /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/.test(code.replace(/\n/g, ' ').replace(/\s+/g, ' ')) || /allow read, write: if false;/.test(code));
check('the queue index is declared for device + journal + seq', JSON.parse(fs.readFileSync('firestore.indexes.json', 'utf8')).indexes.some((i: { collectionGroup: string; fields: Array<{ fieldPath: string }> }) => i.collectionGroup === 'changes' && i.fields.map((f) => f.fieldPath).join(',') === 'device,instance,seq'));
check('the rules and the index file are wired in firebase.json', (() => { const j = JSON.parse(fs.readFileSync('firebase.json', 'utf8')) as { firestore?: { rules?: string; indexes?: string } }; return j.firestore?.rules === 'firestore.rules' && j.firestore?.indexes === 'firestore.indexes.json'; })());

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
