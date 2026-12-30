// Run: npx tsx tests/webview_globals_smoke.ts — the code under backend/src also runs inside the Android WebView, which has
// no Node globals. `setImmediate` is one of them: on 30 Dec the drain threw «setImmediate is not defined» on his phone,
// the queue it was draining stopped moving, and every reconcile pass for a day stopped behind it at queue-busy. A build
// that typechecks and passes every other proof did not catch it, because Node has the global and the WebView does not.
// This test walks the shared source and fails on the globals that exist only on one side.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', 'backend', 'src');
const BANNED: Array<{ pattern: RegExp; why: string }> = [
  { pattern: /\bsetImmediate\s*\(/, why: 'setImmediate is Node-only; the WebView has setTimeout(fn, 0)' },
  { pattern: /\bprocess\s*\.\s*nextTick\s*\(/, why: 'process.nextTick is Node-only; use setTimeout(fn, 0)' },
  { pattern: /\bnew\s+Buffer\s*\(/, why: 'new Buffer is Node-only; the WebView has no Buffer' },
];

const files: string[] = [];
const walk = (dir: string): void => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
    if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) files.push(full);
  }
};
walk(root);
assert.ok(files.length > 50, `expected the shared source, found ${files.length} files`);

const offences: string[] = [];
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (/^\s*(\*|\/\/)/.test(line)) return;             // a comment may name the global; code may not use it
    for (const banned of BANNED) if (banned.pattern.test(line)) offences.push(`${path.relative(root, file)}:${i + 1} ${banned.why}`);
  });
}
assert.deepEqual(offences, [], `Node-only globals reached code that also runs in the WebView:\n${offences.join('\n')}`);
console.log(`webview_globals_smoke: ${files.length} shared files, no Node-only globals`);
