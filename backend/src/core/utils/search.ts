const DIGITS: Record<string, string> = {};
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((c, i) => (DIGITS[c] = String(i)));
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((c, i) => (DIGITS[c] = String(i)));

/**
 * Canonical form used for search_text / name_norm / device_models.name_norm and for queries:
 * lower-case, no diacritics/tatweel, alef variants -> ا, ى -> ي, ة -> ه, Arabic digits -> Latin,
 * and EVERYTHING that is not a letter/digit removed (spaces, dashes, punctuation).
 * "A 12" / "a-12" / "A12" -> "a12".   Output only contains \p{L}\p{N}, so it is safe inside LIKE.
 */
export function normalizeSearch(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .normalize('NFKD')                       // أ -> ا + hamza mark (stripped next)
    .replace(/[\p{M}\u0640]/gu, '')          // diacritics (tashkeel) + tatweel
    .toLowerCase()
    .replace(/[٠-٩۰-۹]/g, (c) => DIGITS[c] ?? c)
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function buildSearchText(parts: Array<string | null | undefined>): string {
  return parts.map(normalizeSearch).filter(Boolean).join('');
}

/** Query -> normalized tokens (AND semantics, any order): "samsung a 12" -> ["samsung","a","12"]. */
export function queryTokens(q: string): string[] {
  return q.split(/\s+/).map(normalizeSearch).filter(Boolean);
}

/** "A12, A 12 ,a13" -> unique display names ["A12","a13"] by normalized identity. */
export function splitModels(csv: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of csv.split(/[,،;\n]/)) {
    const name = raw.trim();
    const key = normalizeSearch(name);
    if (key && !seen.has(key)) { seen.add(key); out.push(name); }
  }
  return out;
}
