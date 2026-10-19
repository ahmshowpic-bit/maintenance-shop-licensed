import { brandTheme } from '../lib/brands';

/** The company as a small coloured tag: light text on a dark fill (or the reverse), so it stands out on the white page. */
export function BrandBadge({ brand }: { brand: string | null | undefined }) {
  const name = brand?.trim();
  if (!name) return null;
  const t = brandTheme(name);
  return (
    <span className="ltr rounded-md px-2 py-0.5 text-[11px] font-bold leading-5" style={{ backgroundColor: t.bg, color: t.fg, border: `1px solid ${t.border}` }}>{name}</span>
  );
}
