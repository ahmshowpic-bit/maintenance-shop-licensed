/**
 * The store release body is what a shop owner reads in «الجديد في هذا الإصدار», so it carries only what he can see
 * and use. release-notes.md keeps the maintenance sections for the GitHub release; this strips them for the store.
 *
 * Sections dropped by their heading text (whole section, heading included, up to the next heading of the same or a
 * higher level): «أمان المزامنة» and «نشر قواعد Firestore». Everything else is passed through untouched.
 *
 * Run: node scripts/store-notes.mjs [source] [target]   (defaults: release-notes.md, release/store-notes.md)
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const INTERNAL = [/أمان المزامنة/, /نشر قواعد Firestore/];

const source = process.argv[2] ?? 'release-notes.md';
const target = process.argv[3] ?? 'release/store-notes.md';

const lines = readFileSync(source, 'utf8').split('\n');
const out = [];
let skipLevel = 0;                       // 0 = not skipping; else the level of the heading that started the skip
for (const line of lines) {
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    const level = heading[1]!.length;
    if (skipLevel && level <= skipLevel) skipLevel = 0;
    if (!skipLevel && INTERNAL.some((re) => re.test(heading[2]!))) {
      skipLevel = level;
      continue;
    }
  }
  if (!skipLevel) out.push(line);
}

const text = out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
if (!/[\u0600-\u06FF]/.test(text)) {
  console.error(`${target} came out without Arabic - refusing to write it`);
  process.exit(1);
}
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, text);
console.log(`${target}: ${text.split('\n').filter((l) => l.trim()).length} lines, ${(text.match(/[\u0600-\u06FF]/g) ?? []).length} Arabic letters`);
