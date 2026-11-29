/** 4-box PIN helpers for restoring an Android backup (pure, unit-tested). */

export const PIN_BOXES = 4;

const ARABIC_INDIC = /[\u0660-\u0669]/g;
const EXTENDED_ARABIC_INDIC = /[\u06f0-\u06f9]/g;

/** Digits typed on an Arabic keyboard (٠-٩ or ۰-۹) become the ASCII digits the phone used for the PIN. */
export const toAsciiDigits = (v: string): string =>
  v.replace(ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x0660)).replace(EXTENDED_ARABIC_INDIC, (d) => String(d.charCodeAt(0) - 0x06f0));

/** What one box may hold: one ASCII digit (Arabic digits converted), anything else dropped. */
export const cleanPinDigit = (v: string): string => toAsciiDigits(v).replace(/\D/g, '').slice(0, PIN_BOXES);

/** A whole PIN as the four boxes show it (missing digits are empty strings). Leading zeros stay. */
export const pinBoxes = (v: string): string[] => {
  const clean = cleanPinDigit(v);
  return Array.from({ length: PIN_BOXES }, (_, i) => clean[i] ?? '');
};

/** All four boxes filled. */
export const pinComplete = (v: string): boolean => /^\d{4}$/.test(toAsciiDigits(v));
