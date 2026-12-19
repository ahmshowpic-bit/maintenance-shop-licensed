/** The big phone companies: the names offered in the item form, and the colour each one wears. */
export interface BrandTheme { bg: string; fg: string; border: string }
interface BrandDef { name: string; theme: BrandTheme; aliases: string[] }

const solid = (bg: string, fg = '#FFFFFF'): BrandTheme => ({ bg, fg, border: bg });

/** Names are upper-case on purpose: that is how the shop's existing items are already stored, so new items match them. */
export const MAJOR_BRANDS: readonly BrandDef[] = [
  { name: 'SAMSUNG', theme: solid('#1D4ED8'), aliases: ['سامسونج', 'سامسونغ'] },
  { name: 'IPHONE', theme: solid('#111827'), aliases: ['apple', 'ابل', 'ايفون'] },
  { name: 'XIAOMI', theme: solid('#C2410C'), aliases: ['شاومي', 'mi'] },
  { name: 'REDMI', theme: solid('#C2410C'), aliases: ['ريدمي'] },
  { name: 'POCO', theme: solid('#C2410C'), aliases: ['بوكو'] },
  { name: 'OPPO', theme: solid('#15803D'), aliases: ['اوبو'] },
  { name: 'REALME', theme: { bg: '#FACC15', fg: '#1B1B1B', border: '#CA8A04' }, aliases: ['ريلمي', 'ريالمي'] },
  { name: 'VIVO', theme: { bg: '#BAE6FD', fg: '#075985', border: '#7DD3FC' }, aliases: ['فيفو'] },
  { name: 'HUAWEI', theme: solid('#C8102E'), aliases: ['هواوي'] },
  { name: 'HONOR', theme: solid('#C8102E'), aliases: ['هونر', 'هونور'] },
  { name: 'NOKIA', theme: solid('#0B1F4B'), aliases: ['نوكيا'] },
  { name: 'INFINIX', theme: solid('#0F766E'), aliases: ['انفينكس'] },
  { name: 'TECNO', theme: solid('#6D28D9'), aliases: ['تكنو'] },
];

export const NEUTRAL_THEME: BrandTheme = { bg: '#E5E7EB', fg: '#374151', border: '#D1D5DB' };

/** Lower-case, no extra spaces, alef variants folded — so «Samsung», «SAMSUNG» and « samsung » are one company. */
export const brandKey = (s: string): string =>
  s.trim().replace(/\s+/g, ' ').replace(/[أإآ]/g, 'ا').toLowerCase();

/** The big company a stored name refers to («Apple», «ابل» → IPHONE), or null for any other name. */
export function findBrand(name: string | null | undefined): BrandDef | null {
  const k = brandKey(name ?? '');
  if (!k) return null;
  return MAJOR_BRANDS.find((b) => brandKey(b.name) === k || b.aliases.some((a) => brandKey(a) === k)) ?? null;
}

/** Colour for a company name; grey for anything that is not one of the big ones. */
export const brandTheme = (name: string | null | undefined): BrandTheme => findBrand(name)?.theme ?? NEUTRAL_THEME;

/** Colour for an item: the stored company, or else a big company named inside the item name («Samsung A15» with no company set). */
export function itemBrandTheme(brand: string | null | undefined, name: string): BrandTheme {
  const direct = findBrand(brand);
  if (direct) return direct.theme;
  for (const w of `${brand ?? ''} ${name}`.split(/\s+/)) { const b = findBrand(w); if (b) return b.theme; }
  return NEUTRAL_THEME;
}
