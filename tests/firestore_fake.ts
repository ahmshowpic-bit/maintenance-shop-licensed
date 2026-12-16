/** A stand-in for the Firestore REST surface the client uses, so the queue can be proven without a project. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeDoc { name: string; fields: Record<string, { stringValue?: string; integerValue?: string; booleanValue?: boolean }> }

export async function fakeFirestore(): Promise<{ url: string; docs: Map<string, FakeDoc>; close(): Promise<void>; failNext: { value: boolean } }> {
  const docs = new Map<string, FakeDoc>();
  const failNext = { value: false };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {};
      const send = (status: number, payload: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); };
      if (failNext.value) { failNext.value = false; return send(503, { error: { message: 'offline' } }); }
      const url = req.url ?? '';
      const m = /^\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents\/(.+)$/.exec(url.split('?')[0]!);
      if (!m) return send(404, { error: { message: 'not found' } });
      const path = m[1]!;
      if (req.method === 'GET' && path.includes('/devices/')) {
        const doc = docs.get(path);
        return doc ? send(200, doc) : send(404, { error: { message: 'no such document' } });
      }
      if (req.method === 'GET' && path.endsWith('/devices')) {
        const seen = [...docs.entries()].filter(([k]) => k.includes('/devices/')).map(([, d]) => ({ name: d.name }));
        return send(200, { documents: seen });
      }
      if (req.method === 'PATCH' && (path.includes('/changes/') || path.includes('/devices/'))) {
        const name = `projects/p/databases/(default)/documents/${path}`;
        docs.set(path, { name, fields: (body.fields ?? {}) as FakeDoc['fields'] });
        return send(200, { name });
      }
      if (req.method === 'POST' && path.endsWith(':runQuery')) {
        const q = (body.structuredQuery ?? {}) as { startAt?: { values?: Array<{ referenceValue?: string }> }; where?: { compositeFilter?: { filters?: Array<{ fieldFilter?: { field?: { fieldPath?: string }; value?: { stringValue?: string; integerValue?: string } } }> } } };
        const filters = q.where?.compositeFilter?.filters ?? [];
        const wantDevice = filters.find((f) => f.fieldFilter?.field?.fieldPath === 'device')?.fieldFilter?.value?.stringValue;
        const wantInstance = filters.find((f) => f.fieldFilter?.field?.fieldPath === 'instance')?.fieldFilter?.value?.stringValue;
        const afterSeq = Number(filters.find((f) => f.fieldFilter?.field?.fieldPath === 'seq')?.fieldFilter?.value?.integerValue ?? 0);
        // a name-ordered query carries its cursor as a document name; the seq inside it is the position
        const cursor = (q as { startAt?: { values?: Array<{ referenceValue?: string }> } }).startAt?.values?.[0]?.referenceValue;
        // The real service parses a cursor strictly and refuses `projects/_` outright: «Invalid project ID(_) or database
        // ID()». Accepting it here is how a broken cursor passed every proof while nothing was ever delivered.
        if (cursor !== undefined) {
          const named = /^projects\/([^/]+)\/databases\/\(([^)]+)\)\/documents\/.+$/.exec(cursor);
          if (!named || named[1] === '_' || !named[1] || !named[2]) {
            return send(400, { error: { code: 400, message: `Invalid project ID(${named?.[1] ?? ''}) or database ID(${named?.[2] ?? ''})`, status: 'INVALID_ARGUMENT' } });
          }
        }
        const fromSeq = cursor ? Number(cursor.split('_').pop()) || 0 : afterSeq + 1;
        const rows = [...docs.values()]
          .filter((d) => d.fields.device?.stringValue === wantDevice)
          .filter((d) => wantInstance === undefined || d.fields.instance?.stringValue === wantInstance)
          .filter((d) => (cursor ? Number(d.fields.seq?.integerValue ?? 0) >= fromSeq : Number(d.fields.seq?.integerValue ?? 0) > afterSeq))
          .sort((a, b) => a.name.localeCompare(b.name));
        return send(200, rows.map((document) => ({ document })));
      }
      return send(404, { error: { message: 'unsupported' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/v1`, docs, failNext, close: async () => { await new Promise<void>((r) => server.close(() => r())); } };
}
