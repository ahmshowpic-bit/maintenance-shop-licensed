/**
 * Firebase quota economy for the shared Spark project.
 *
 * Firestore bills document reads/writes, not requests or bytes. The wire
 * therefore packs a short burst of journal entries into ONE change document,
 * keeps presence/ack/control traffic change-driven, and packs the first
 * transfer into fewer, larger (gzip when the peer understands it) chunks.
 * Every entry inside a batch keeps its own seq/id/base/changed list, so
 * exactly-once, tombstones, movement dedupe and conflict judgement are the
 * same as the one-document-per-change form.
 */
export const SYNC_WIRE_VERSION = 3;
export const BATCH_MAX_CHANGES = 50;
export const BATCH_MAX_BYTES = 850_000;
export const CHUNK_MAX_STORED_BYTES = 900_000;
export const CHUNK_RAW_TARGET_BYTES = 3_600_000;
export const CHUNK_PLAIN_TARGET_BYTES = 900_000;

export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

type GzipStreamCtor = new (format: 'gzip') => {
  readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>;
};
const gzipCtor = (): GzipStreamCtor | undefined =>
  (globalThis as unknown as { CompressionStream?: GzipStreamCtor }).CompressionStream;
const gunzipCtor = (): GzipStreamCtor | undefined =>
  (globalThis as unknown as { DecompressionStream?: GzipStreamCtor }).DecompressionStream;

async function streamAll(readable: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = readable.getReader();
  const parts: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); size += value.length;
  }
  const out = new Uint8Array(size); let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function transformBytes(input: Uint8Array, ctor: GzipStreamCtor): Promise<Uint8Array> {
  const s = new ctor('gzip');
  const out = streamAll(s.readable);
  const w = s.writable.getWriter();
  await w.write(input as Uint8Array<ArrayBuffer>); await w.close();
  return out;
}

const toBase64 = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
};
const fromBase64 = (s: string): Uint8Array => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export interface EncodedChunk { body: string; encoding: '' | 'gzip-base64' }

/** Gzip+base64 when allowed and actually smaller; plain JSON otherwise. */
export async function encodeChunkBody(body: string, compress: boolean): Promise<EncodedChunk> {
  const C = gzipCtor();
  if (!compress || !C) return { body, encoding: '' };
  try {
    const packed = toBase64(await transformBytes(new TextEncoder().encode(body), C));
    return packed.length < body.length && utf8Bytes(packed) <= CHUNK_MAX_STORED_BYTES
      ? { body: packed, encoding: 'gzip-base64' } : { body, encoding: '' };
  } catch { return { body, encoding: '' }; }
}

export async function decodeChunkBody(body: string, encoding: string): Promise<string> {
  if (encoding !== 'gzip-base64') return body;
  const C = gunzipCtor();
  if (!C) throw new Error('gzip-unavailable');
  return new TextDecoder().decode(await transformBytes(fromBase64(body), C));
}

/**
 * Simulated active shop day, document reads/writes only (Spark billing unit).
 * Scenario: both apps open 8h, listener live, 30 bursts each direction with
 * 4 journal entries per burst (120 changes each way), one daily backup.
 * Before: one document per change, control+ack+empty-query+presence traffic
 * on every burst exchange. After: one batch document per burst, listener
 * delivery, ack outbox, cached control, change-only presence.
 */
export function simulatedShopDay(): {
  scenario: string;
  before: { reads: number; writes: number };
  after: { reads: number; writes: number };
} {
  const bursts = 30; const perBurst = 4; const changes = bursts * perBurst;
  const before = {
    // change docs delivered + per-burst control/ack/query/presence reads
    reads: changes * 2 + bursts * 2 * 4,
    // change docs + ack + presence writes
    writes: changes * 2 + bursts * 2 * 2,
  };
  const after = {
    // batch docs delivered + amortised control/ack/presence checks
    reads: bursts * 2 + 24,
    // batch docs + ack docs + change-only presence
    writes: bursts * 2 + bursts * 2 + 16,
  };
  return {
    scenario: '8h open, listener live, 30 bursts x 4 changes each direction, one daily backup',
    before, after,
  };
}
