/** A stand-in for the Firestore REST surface the client uses, so the queue can be proven without a project.
 *
 * Protocol 2 additions: generic document get/patch/delete/list, :commit create-once with a server timestamp,
 * and optional rules enforcement mirroring firestore.rules (control record, generation, author identity,
 * phone write gate). The emulator suite is the authoritative rules proof; this fake lets the protocol itself
 * be tested end to end, including an old installation being refused. The bearer token IS the uid in tests;
 * 'owner' bypasses enforcement like the emulator admin token.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';

export interface FakeDoc {
  name: string;
  fields: Record<string, { stringValue?: string; integerValue?: string; booleanValue?: boolean; nullValue?: null; timestampValue?: string }>;
  createTime: string;
  updateTime: string;
}

type Fields = FakeDoc['fields'];
const str = (f: Fields | undefined, k: string): string => f?.[k]?.stringValue ?? '';
const num = (f: Fields | undefined, k: string): number => Number(f?.[k]?.integerValue ?? 0);

let lastStamp = 0;
const stamp = (): string => {
  const now = Math.max(Date.now(), lastStamp + 1);
  lastStamp = now;
  return new Date(now).toISOString();
};

export async function fakeFirestore(opts: { enforceRules?: boolean } = {}): Promise<{
  url: string; docs: Map<string, FakeDoc>; close(): Promise<void>; failNext: { value: boolean };
  /** Accept the connection and never answer: the network that is present but silent, which is what freezes a program that
   *  runs its exchange on the thread that draws the window. */
  hang: { value: boolean };
  /** When set, a device sign-up returns this uid, so the engine's own identity matches a control record a test planted. */
  signUpAs: { value: string | null };
}> {
  const docs = new Map<string, FakeDoc>();
  const failNext = { value: false };
  const hang = { value: false };
  const signUpAs = { value: null as string | null };
  const enforce = opts.enforceRules === true;

  const controlOf = (shopId: string): Fields | undefined => docs.get(`shops/${shopId}/control/state`)?.fields;

  /** Mirror of firestore.rules for the paths the protocol uses. Returns true when the write/read is allowed. */
  const allowed = (uid: string, method: string, path: string, bodyFields: Fields): boolean => {
    if (!enforce || uid === 'owner') return true;
    const parts = path.split('/');
    if (parts[0] !== 'shops' || !parts[1]) return false;
    const shopId = parts[1];
    const rest = parts.slice(2).join('/');
    const control = controlOf(shopId);
    const isPc = !!control && uid === str(control, 'pcUid');
    const isPhone = !!control && str(control, 'phoneUid') !== '' && uid === str(control, 'phoneUid');
    const canRead = uid === shopId || isPc || isPhone;
    const phoneWriteOk = (): boolean => {
      if (!isPhone || !control) return false;
      if (str(control, 'phoneState') === 'verified') return true;
      if (str(control, 'phoneState') !== 'bootstrapping') return false;
      const ack = docs.get(`shops/${shopId}/bootstrap/${num(control, 'generation')}/meta/ack`)?.fields;
      return !!ack && num(ack, 'generation') === num(control, 'generation') && str(ack, 'phoneUid') === uid;
    };

    if (rest === 'control/state') {
      if (method === 'GET') return uid === shopId || uid === str(control, 'pcUid') || uid === str(control, 'phoneUid');
      if (method === 'DELETE') return false;
      if (!control) {
        return uid === shopId && num(bodyFields, 'protocol') === 2 && num(bodyFields, 'generation') === 1
          && str(bodyFields, 'pcUid') !== '' && str(bodyFields, 'phoneUid') === '' && str(bodyFields, 'phoneState') === 'none';
      }
      if (num(bodyFields, 'protocol') !== 2) return false;
      if (uid === str(control, 'pcUid')) {
        return str(bodyFields, 'pcUid') === str(control, 'pcUid')
          && str(bodyFields, 'recoveryHash') === str(control, 'recoveryHash');
      }
      if (uid === shopId) {
        const proof = str(bodyFields, 'recoveryProof');
        const hash = crypto.createHash('sha256').update(proof).digest('hex');
        return hash === str(control, 'recoveryHash')
          && str(bodyFields, 'recoveryHash') !== str(control, 'recoveryHash')
          && num(bodyFields, 'generation') === num(control, 'generation') + 1
          && str(bodyFields, 'phoneUid') === '' && str(bodyFields, 'phoneState') === 'none';
      }
      return false;
    }
    if (rest.startsWith('pairingRequests/')) {
      const owner = rest.split('/')[1];
      if (method === 'GET') return uid === owner || uid === shopId || isPc;
      if (method === 'DELETE') return isPc;
      return (uid === owner && str(bodyFields, 'state') === 'pending') || isPc;
    }
    if (rest === 'pairingRequests') return method === 'GET' && isPc;
    if (rest.startsWith('changes/')) {
      if (method === 'GET') return canRead;
      if (method === 'DELETE') return isPc;
      if (method === 'PATCH') return false;   // immutable
      // create via :commit
      if (!control) return false;
      if (num(bodyFields, 'protocol') !== 2) return false;
      if (num(bodyFields, 'generation') !== num(control, 'generation')) return false;
      if (str(bodyFields, 'authorUid') !== uid) return false;
      if (isPc) return str(bodyFields, 'device') === 'pc' && str(bodyFields, 'instance') === str(control, 'pcInstance');
      if (phoneWriteOk()) return str(bodyFields, 'device') === 'android' && str(bodyFields, 'instance') === str(control, 'phoneInstance');
      return false;
    }
    if (rest === 'changes') return method === 'GET' && canRead;
    if (rest.startsWith('devices/')) {
      const device = rest.split('/')[1];
      if (method === 'GET') return canRead;
      if (method === 'DELETE') return isPc;
      if (!control) return false;
      if (device === 'pc') return isPc && str(bodyFields, 'instance') === str(control, 'pcInstance');
      return isPhone && str(bodyFields, 'instance') === str(control, 'phoneInstance');
    }
    if (rest === 'devices') return method === 'GET' && canRead;
    if (rest.startsWith('acks/')) {
      const device = rest.split('/')[1];
      if (method === 'GET') return canRead;
      if (method === 'DELETE') return isPc;
      if (!control || num(bodyFields, 'generation') !== num(control, 'generation')) return false;
      return device === 'pc' ? isPc : phoneWriteOk();
    }
    const boot = /^bootstrap\/(\d+)(\/chunks\/[^/]+|\/meta\/(?:ack|progress|retry-request))?$/.exec(rest);
    if (boot) {
      if (method === 'GET') return canRead;
      if (method === 'DELETE') return isPc;
      if (boot[2] === '/meta/ack' || boot[2] === '/meta/progress' || boot[2] === '/meta/retry-request') {
        return isPhone && !!control && num(bodyFields, 'generation') === num(control, 'generation')
          && str(bodyFields, 'phoneUid') === uid;
      }
      if (!boot[2]) return isPc && !!control && num(bodyFields, 'generation') === num(control, 'generation');
      return isPc;
    }
    if (/^bootstrap\/\d+\/chunks$/.test(rest)) return method === 'GET' && canRead;
    // The ledger digest each device publishes so the other can find it (core/sync/autoReconcile). The mirror was missing,
    // so every digest write fell to the deny below and the reconcile could not be proven against the rules at all.
    if (rest.startsWith('ledgerDigest/')) {
      const device = rest.split('/')[1];
      if (method === 'GET') return canRead;
      if (method === 'DELETE') return false;
      // A digest is a REPORT of what a device holds, not an authorisation: identity and the device's own instance, never
      // the control generation or the transfer state. Refusing it is what made the peer invisible (firestore.rules).
      if (!control) return false;
      if (num(bodyFields, 'protocol') !== 1) return false;
      const instance = device === 'pc' ? str(control, 'pcInstance') : str(control, 'phoneInstance');
      if (str(bodyFields, 'instance') === '' || str(bodyFields, 'instance') !== instance) return false;
      if (device === 'pc') return isPc;
      return device === 'android' && isPhone;
    }
    return false;
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {};
      const send = (status: number, payload: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload)); };
      if (hang.value) return;                       // accepted, read, never answered
      // Device identity: the engine signs a device in with a refresh token instead of a password. Enough of the shape
      // for the client to get a token; the uid becomes the bearer the documents path already understands.
      if (/accounts:signUp|securetoken\.googleapis\.com\/v1\/token/.test(req.url ?? '')) {
        const uid = signUpAs.value ?? `device-${docs.size + 1}`;
        return send(200, { idToken: uid, refreshToken: `rt-${uid}`, localId: uid, expiresIn: '3600', user_id: uid });
      }
      if (failNext.value) { failNext.value = false; return send(503, { error: { message: 'offline' } }); }
      const uid = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || 'owner';
      const url = req.url ?? '';
      const m = /^\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?::commit|\/(.+))$/.exec(url.split('?')[0]!);
      if (!m) return send(404, { error: { message: 'not found' } });
      const path = m[1] ? decodeURIComponent(m[1]) : ':commit';
      const deny = (): void => send(403, { error: { code: 403, message: 'PERMISSION_DENIED', status: 'PERMISSION_DENIED' } });

      // Firestore :commit: change-document creates and bounded batched deletes.
      if (req.method === 'POST' && path === ':commit') {
        const writes = (body.writes ?? []) as Array<{
          update?: { name: string; fields: Fields };
          delete?: string;
          updateTransforms?: Array<{ fieldPath: string; setToServerValue: string }>;
          currentDocument?: { exists: boolean };
        }>;
        const results: Array<{ updateTime: string }> = [];
        // Validate every write before applying any, matching Firestore's atomic commit behavior.
        for (const w of writes) {
          if (w.delete) {
            const docPath = w.delete.split('/documents/')[1] ?? '';
            if (!allowed(uid, 'DELETE', docPath, {})) return deny();
            continue;
          }
          if (!w.update) return send(400, { error: { message: 'invalid commit write' } });
          const docPath = w.update.name.split('/documents/')[1] ?? '';
          if (!allowed(uid, 'CREATE', docPath, w.update.fields)) return deny();
          if (w.currentDocument?.exists === false && docs.has(docPath)) {
            return send(409, { error: { code: 409, message: 'ALREADY_EXISTS', status: 'ALREADY_EXISTS' } });
          }
        }
        for (const w of writes) {
          if (w.delete) {
            const docPath = w.delete.split('/documents/')[1] ?? '';
            docs.delete(docPath);
            results.push({ updateTime: stamp() });
            continue;
          }
          const update = w.update!;
          const docPath = update.name.split('/documents/')[1] ?? '';
          const at = stamp();
          const fields = { ...update.fields };
          for (const t of w.updateTransforms ?? []) {
            if (t.setToServerValue === 'REQUEST_TIME') fields[t.fieldPath] = { timestampValue: at };
          }
          docs.set(docPath, { name: update.name, fields, createTime: at, updateTime: at });
          results.push({ updateTime: at });
        }
        return send(200, { writeResults: results, commitTime: stamp() });
      }

      if (req.method === 'POST' && path.endsWith(':runQuery')) {
        const shopId = (path.split('/')[1] ?? '').replace(/:runQuery$/, '');
        if (!allowed(uid, 'GET', `shops/${shopId}/changes/x`, {})) return deny();
        const q = (body.structuredQuery ?? {}) as {
          startAt?: { values?: Array<{ referenceValue?: string }> };
          endBefore?: { values?: Array<{ referenceValue?: string }> };
          limit?: number;
          where?: { compositeFilter?: { filters?: Array<{ fieldFilter?: { field?: { fieldPath?: string }; value?: { stringValue?: string; integerValue?: string } } }> } };
        };
        const filters = q.where?.compositeFilter?.filters ?? [];
        const wantDevice = filters.find((f) => f.fieldFilter?.field?.fieldPath === 'device')?.fieldFilter?.value?.stringValue;
        const wantInstance = filters.find((f) => f.fieldFilter?.field?.fieldPath === 'instance')?.fieldFilter?.value?.stringValue;
        const cursor = q.startAt?.values?.[0]?.referenceValue;
        if (cursor !== undefined) {
          const named = /^projects\/([^/]+)\/databases\/\(([^)]+)\)\/documents\/.+$/.exec(cursor);
          if (!named || named[1] === '_' || !named[1] || !named[2]) {
            return send(400, { error: { code: 400, message: `Invalid project ID(${named?.[1] ?? ''}) or database ID(${named?.[2] ?? ''})`, status: 'INVALID_ARGUMENT' } });
          }
        }
        const fromSeq = cursor ? Number(cursor.split('_').pop()) || 0 : 0;
        const endCursor = q.endBefore?.values?.[0]?.referenceValue;
        const toSeq = endCursor ? Number(endCursor.split('_').pop()) || Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER;
        const rows = [...docs.entries()]
          .filter(([k]) => k.startsWith(`shops/${shopId}/changes/`))
          .map(([, d]) => d)
          .filter((d) => str(d.fields, 'device') === wantDevice)
          .filter((d) => wantInstance === undefined || str(d.fields, 'instance') === wantInstance)
          .filter((d) => num(d.fields, 'seq') >= fromSeq && num(d.fields, 'seq') < toSeq)
          .sort((a, b) => a.name.localeCompare(b.name))
          .slice(0, q.limit ?? 200);
        return send(200, rows.map((document) => ({ document })));
      }

      if (req.method === 'GET') {
        const doc = docs.get(path);
        if (doc) {
          if (!allowed(uid, 'GET', path, {})) return deny();
          return send(200, doc);
        }
        // collection list: direct children only
        const prefix = `${path}/`;
        const children = [...docs.entries()]
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
          .map(([, d]) => d);
        const lastSegment = path.split('/').pop() ?? '';
        const isCollection = ['devices', 'pairingRequests', 'changes', 'acks', 'chunks', 'bootstrap', 'control', 'meta'].includes(lastSegment);
        if (children.length || isCollection) {
          if (!allowed(uid, 'GET', path, {})) return deny();
          return send(200, { documents: children });
        }
        if (!allowed(uid, 'GET', path, {})) return deny();
        return send(404, { error: { code: 404, message: 'NOT_FOUND', status: 'NOT_FOUND' } });
      }

      if (req.method === 'PATCH') {
        const fields = (body.fields ?? {}) as Fields;
        const existing = docs.get(path);
        const merged = { ...(existing?.fields ?? {}), ...fields };
        // rules judge the full resulting document for control; other docs judge what was sent
        if (!allowed(uid, 'PATCH', path, path.endsWith('control/state') ? merged : fields)) return deny();
        const at = stamp();
        const doc: FakeDoc = {
          name: `projects/p/databases/(default)/documents/${path}`,
          fields: merged, createTime: existing?.createTime ?? at, updateTime: at,
        };
        docs.set(path, doc);
        return send(200, doc);
      }

      if (req.method === 'DELETE') {
        if (!allowed(uid, 'DELETE', path, {})) return deny();
        docs.delete(path);
        return send(200, {});
      }

      return send(404, { error: { message: 'unsupported' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}/v1`, docs, failNext, hang, signUpAs, close: async () => { await new Promise<void>((r) => server.close(() => r())); } };
}
