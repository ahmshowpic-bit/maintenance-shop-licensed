/**
 * The sync diagnostic recorder — deliberately removable.
 *
 * He asked for something inside the product that says what is failing, to be taken out once it works. So: one structured
 * line per sync attempt (and per gate that blocked one), a ring buffer in memory and a capped file on disk, nothing that
 * touches the network and nothing that changes what sync does. `setSyncDiagEnabled(false)` stops it and drops what it
 * holds; deleting this file and its two call sites removes it completely.
 *
 * Nothing here may hold a credential, a token, an email, a phone number or a customer's name: `maskDiag` strips those
 * before a line is kept, and callers only pass counts, names of gates, and error text.
 */
import fs from 'node:fs';

export type SyncDiagOutcome = 'ok' | 'blocked' | 'failed' | 'idle';
export interface SyncDiagLine {
  at: string;
  /** which named step it reached or was blocked by: config, pairing, identity, exchange, licence, backoff, idle */
  gate: string;
  outcome: SyncDiagOutcome;
  sent?: number;
  received?: number;
  bytes?: number;
  ms?: number;
  /** the raw error, masked, never the customer's data */
  error?: string;
  /** the state values that identify which gate is closed */
  bootstrap?: string;
  detail?: string | null;
  shopId?: boolean;
  session?: boolean;
  listener?: string;
}
const MAX_LINES = 200;                 // in memory
const MAX_FILE_BYTES = 128 * 1024;     // on disk
const KEEP_ON_TRIM = 100;
let enabled = true;
let filePath: string | null = null;
let lines: SyncDiagLine[] = [];
let lastIdle = '';                     // consecutive identical idle ticks are recorded once

/** Point the recorder at a file (the app's data directory) and/or switch it off. Safe to call more than once. */
export const configureSyncDiag = (o: { filePath?: string | null; enabled?: boolean }): void => {
  try {
    if (o.filePath !== undefined) filePath = o.filePath;
    if (o.enabled !== undefined) enabled = o.enabled;
    if (!enabled) clearSyncDiag();
  } catch { /* diagnostics never throw into sync */ }
};

export const syncDiagOn = (): boolean => enabled;

/** Off means off: nothing is kept, nothing is written, and what was kept is dropped. */
export const setSyncDiagEnabled = (on: boolean): void => { enabled = on; if (!on) clearSyncDiag(); };

/** Empty the buffer and the file, leaving the recorder on: the card's «تفريغ» button. */
export const clearSyncDiagBuffer = (): void => clearSyncDiag();
const clearSyncDiag = (): void => {
  lines = []; lastIdle = '';
  try { if (filePath) fs.rmSync(filePath, { force: true }); } catch { /* ignore */ }
};

/** Emails, phone numbers, long digit runs and long hex blobs never reach a line. */
export const maskDiag = (text: string): string => String(text ?? '')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '•••')
  .replace(/\b\+?\d[\d\s-]{5,}\b/g, '•••')
  .replace(/\b[0-9a-f]{24,}\b/gi, '•••')
  .slice(0, 300);

const format = (l: SyncDiagLine): string => {
  const bits = [l.at, l.gate, l.outcome];
  if (l.ms !== undefined) bits.push(`${l.ms}ms`);
  if (l.sent !== undefined || l.received !== undefined) bits.push(`sent=${l.sent ?? 0} recv=${l.received ?? 0}`);
  if (l.bytes !== undefined) bits.push(`bytes=${l.bytes}`);
  bits.push(`boot=${l.bootstrap ?? '?'}${l.detail ? `/${l.detail}` : ''}`);
  bits.push(`shop=${l.shopId === undefined ? '?' : l.shopId ? 'yes' : 'no'} session=${l.session === undefined ? '?' : l.session ? 'yes' : 'no'}`);
  if (l.listener) bits.push(`listener=${l.listener}`);
  if (l.error) bits.push(`err=${l.error}`);
  return bits.join(' | ');
};

/** One line. Cheap: an array push and, at most, an append to a capped file. */
export const recordSyncDiag = (line: Omit<SyncDiagLine, 'at'> & { at?: string }): void => {
  if (!enabled) return;
  try {
    if (line.outcome === 'idle') {
      const key = `${line.gate}:${line.bootstrap}:${line.detail ?? ''}:${line.shopId}:${line.session}`;
      if (key === lastIdle) return;    // an idle tick that says the same thing adds nothing
      lastIdle = key;
    } else lastIdle = '';
    const full: SyncDiagLine = { ...line, at: line.at ?? new Date().toISOString(), error: line.error ? maskDiag(line.error) : undefined };
    lines.push(full);
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    if (!filePath) return;
    try {
      const st = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
      if (st && st.size > MAX_FILE_BYTES) fs.writeFileSync(filePath, lines.slice(-KEEP_ON_TRIM).map(format).join('\n') + '\n');
      else fs.appendFileSync(filePath, format(full) + '\n');
    } catch { /* a diagnostic that cannot be written must never break a sync */ }
  } catch { /* ignore */ }
};

/** The last N lines, newest last, for the settings screen. */
export const syncDiagTail = (n = 50): SyncDiagLine[] => lines.slice(-Math.max(1, n));

/** The whole buffer as text, for the export button. */
export const syncDiagText = (n = MAX_LINES): string => lines.slice(-n).map(format).join('\n');
