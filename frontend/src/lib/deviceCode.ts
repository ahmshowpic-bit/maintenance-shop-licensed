/**
 * The number written on the sticker is the DV code without the zeros: «25» means DV-0025.
 * Same rules as the server's normalizeDeviceCode, so what the owner types here is exactly what the API resolves.
 */
export const latinDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

export const formatDeviceCode = (n: number): string => `DV-${String(n).padStart(4, '0')}`;

/** "25", "dv25", "DV-0025", "٢٥" → { number: 25, code: "DV-0025" }. Anything else (empty, letters, 0) → null. */
export function parseDeviceNumber(raw: string): { number: number; code: string } | null {
  const m = /^(?:DV-?)?(\d{1,9})$/.exec(latinDigits(raw.trim().toUpperCase().replace(/\s+/g, '')));
  if (!m) return null;
  const number = Number(m[1]);
  return number > 0 ? { number, code: formatDeviceCode(number) } : null;
}
