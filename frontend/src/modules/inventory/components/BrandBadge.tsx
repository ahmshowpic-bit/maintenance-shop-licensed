import { brandTheme } from '../lib/brands';

/** The company as a coloured tag: light text on a dark fill (or the reverse), so it stands out on the white page. Every tag has the same minimum width, so a column of them lines up. */
export function BrandBadge({ brand }: { brand: string | null | undefined }) {
  const name = brand?.trim();
  if (!name) return null;
  const t = brandTheme(name);
  return (
    <span className="ltr inline-block min-w-[88px] max-w-[150px] truncate rounded-md px-2.5 py-0.5 text-center text-xs font-bold leading-5" style={{ backgroundColor: t.bg, color: t.fg, border: `1px solid ${t.border}` }}>{name}</span>
  );
}
