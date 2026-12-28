/**
 * The update dialog shows release-notes.md to Arabic-speaking customers, word for word. A build whose notes are in
 * English shipped once (0.5.241) and the owner caught it on his own screen, so this guard blocks the build instead:
 * every heading must carry Arabic letters, and Arabic letters must clearly outnumber Latin ones in the whole file.
 *
 * Run: node scripts/check-release-notes.mjs [path]
 */
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'release-notes.md';
const text = readFileSync(file, 'utf8');
const arabic = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
const latin = (text.match(/[A-Za-z]/g) ?? []).length;
const headings = text.split('\n').filter((l) => /^#{2,4}\s/.test(l));
const englishHeadings = headings.filter((l) => !/[\u0600-\u06FF]/.test(l));

const problems = [];
if (!headings.length) problems.push('no section headings at all');
if (englishHeadings.length) problems.push(`headings without Arabic: ${JSON.stringify(englishHeadings)}`);
if (arabic < latin * 3) problems.push(`only ${arabic} Arabic letters against ${latin} Latin letters`);

if (problems.length) {
  console.error(`release notes must be in Arabic (${file}): ${problems.join('; ')}`);
  process.exit(1);
}
console.log(`release notes are Arabic: ${arabic} Arabic letters, ${latin} Latin, ${headings.length} headings`);
