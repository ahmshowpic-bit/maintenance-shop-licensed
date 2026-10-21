const TZ = 'Africa/Cairo';
const dateTime = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, dateStyle: 'medium' });

const timeOnly = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, timeStyle: 'short' });

export const formatTime = (iso: string): string => timeOnly.format(new Date(iso));
export const formatDateTime = (iso: string): string => dateTime.format(new Date(iso));
export const formatDate = (iso: string): string => dateOnly.format(new Date(iso));
