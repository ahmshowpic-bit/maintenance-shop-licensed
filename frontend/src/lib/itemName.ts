/** "OPPO A15": the company in front of the model, unless the name already contains it ("Honor X6A شاشة"). */
export function itemLabel(name: string, brand?: string | null): string {
  const b = brand?.trim();
  if (!b) return name;
  return name.toLowerCase().includes(b.toLowerCase()) ? name : `${b} ${name}`;
}

/** "يناسب: A15, A16 …" — compatible models, trimmed to `max` names with a "+N" tail. Empty string when there are none. */
export function compatText(models: Array<string | { name: string }> | undefined, max = 6): string {
  const names = (models ?? []).map((m) => (typeof m === 'string' ? m : m.name)).filter(Boolean);
  if (!names.length) return '';
  const shown = names.slice(0, max).join('، ');
  return `يناسب: ${shown}${names.length > max ? ` +${names.length - max}` : ''}`;
}
