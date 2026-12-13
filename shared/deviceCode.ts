/**
 * The device code written on the sticker (and printed on the receipt): a platform prefix and the number.
 * Both apps share this file so what the owner types is resolved by exactly the same rules everywhere.
 *
 *   DV-0025  repairs recorded before the platform prefixes existed (kept forever, never rewritten)
 *   MB-0025  recorded on Android
 *   PC-0025  recorded on Windows
 *
 * The number is what the owner types: «25», «mb25», «pc-25», «dv25» and «٢٥» all mean number 25.
 */
export const DEVICE_CODE_PREFIXES = ['DV', 'MB', 'PC'] as const;
export type DeviceCodePrefix = (typeof DEVICE_CODE_PREFIXES)[number];
/** The prefix new repairs get, per platform. */
export const PREFIX_ANDROID: DeviceCodePrefix = 'MB';
export const PREFIX_DESKTOP: DeviceCodePrefix = 'PC';
export const LEGACY_PREFIX: DeviceCodePrefix = 'DV';

/** Arabic-Indic digits → Latin ("٢٥" → "25"), so a number typed on an Arabic keyboard finds the same rows. */
export const latinDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

export const formatDeviceCode = (n: number, prefix: DeviceCodePrefix): string => `${prefix}-${String(n).padStart(4, '0')}`;

/**
 * The code as the owner sees it. Storage keeps every code in its original DV-#### shape (the column's CHECK is part
 * of the shipped schema); the platform that wrote it lives in repairs.code_prefix, so a repair recorded on Android
 * shows MB-0025 and one recorded before the prefixes existed shows DV-0025.
 */
export const displayDeviceCode = (stored: string, prefix?: string | null, number?: number | null): string => {
  const n = typeof number === 'number' && Number.isInteger(number) && number > 0 ? number : null;
  if (n !== null) return formatDeviceCode(n, (prefix ?? LEGACY_PREFIX) as DeviceCodePrefix);
  return prefix && prefix !== LEGACY_PREFIX && /^[A-Z]{2}-\d+$/.test(stored) ? `${prefix}-${stored.slice(3)}` : stored;
};

/** "25", "mb25", "PC-25", "dv 25", "٢٥" → 25. Anything else (empty, letters, 0) → null. */
export function deviceCodeNumber(raw: string): number | null {
  const s = latinDigits(raw.trim().toUpperCase().replace(/\s+/g, ''));
  const m = /^(?:DV|MB|PC)?-?(\d{1,9})$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/** Every stored shape that number may have, the local prefix first: what a lookup must try. */
export function deviceCodeCandidates(raw: string, localPrefix: DeviceCodePrefix): string[] {
  const n = deviceCodeNumber(raw);
  if (n === null) return [latinDigits(raw.trim().toUpperCase())];
  const order: DeviceCodePrefix[] = [localPrefix, LEGACY_PREFIX, ...DEVICE_CODE_PREFIXES.filter((p) => p !== localPrefix && p !== LEGACY_PREFIX)];
  return [...new Set(order)].map((p) => formatDeviceCode(n, p));
}
