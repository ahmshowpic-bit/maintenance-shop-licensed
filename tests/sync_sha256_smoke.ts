// Run: npx tsx tests/sync_sha256_smoke.ts — the pure-TS SHA-256 against the FIPS 180-4 vectors.
// Manifest digests, pairing-code hashes and the recovery-code hash are compared across devices (and, for
// recovery, against what Firestore rules compute), so this implementation must be exactly SHA-256.
import crypto from 'node:crypto';
import { sha256Hex } from '../backend/src/core/sync/sha256';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

// FIPS 180-4 / NIST CAVP example vectors
check('empty string', sha256Hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', sha256Hex(''));
check('"abc"', sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', sha256Hex('abc'));
check('56-byte two-block message',
  sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')
    === '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
check('112-byte message',
  sha256Hex('abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu')
    === 'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1');
check('one million "a" (long-message vector)',
  sha256Hex('a'.repeat(1_000_000)) === 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
// padding boundaries and UTF-8 (Arabic) agree with Node crypto
for (const s of ['x'.repeat(55), 'x'.repeat(56), 'x'.repeat(63), 'x'.repeat(64), 'x'.repeat(65), 'المتخصص ستور', 'رمز الاسترداد ١٢٣٤']) {
  const want = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
  check(`agrees with Node crypto (${s.length} chars)`, sha256Hex(s) === want);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
