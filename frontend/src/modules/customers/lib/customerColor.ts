/** Each customer wears one colour, chosen from his name so it never changes between visits. White text must stay readable on both ends. */
export interface CustomerColor { from: string; to: string; glow: string }

export const CUSTOMER_COLORS: readonly CustomerColor[] = [
  { from: '#1d4ed8', to: '#3b6cf0', glow: 'rgba(29,78,216,0.38)' },
  { from: '#5b30c0', to: '#7c4de0', glow: 'rgba(91,48,192,0.38)' },
  { from: '#0b7a6c', to: '#0d8071', glow: 'rgba(11,122,108,0.38)' },
  { from: '#b4234f', to: '#d03a69', glow: 'rgba(180,35,79,0.36)' },
  { from: '#3730a3', to: '#4f46c8', glow: 'rgba(55,48,163,0.38)' },
  { from: '#166534', to: '#15803d', glow: 'rgba(22,101,52,0.36)' },
  { from: '#334155', to: '#475569', glow: 'rgba(51,65,85,0.36)' },
  { from: '#0e7490', to: '#0c819f', glow: 'rgba(14,116,144,0.38)' },
];

/** The same name always gets the same colour. */
export function customerColor(name: string): CustomerColor {
  let h = 0;
  for (const ch of name.trim().toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return CUSTOMER_COLORS[h % CUSTOMER_COLORS.length]!;
}

/** First letter of the name, for the round badge. */
export const customerInitial = (name: string): string => (Array.from(name.trim())[0] ?? '؟').toUpperCase();

/** «عملية واحدة / عمليتان / 3 عمليات / 11 عملية». */
export function repairsLabel(n: number): string {
  if (n === 1) return 'عملية واحدة';
  if (n === 2) return 'عمليتان';
  return n <= 10 ? `${n} عمليات` : `${n} عملية`;
}
