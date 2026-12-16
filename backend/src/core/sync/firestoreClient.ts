/**
 * The queue, over Firestore's REST API.
 *
 * No SDK on purpose: this runs inside a WebView on the phone and inside Electron on the computer, and both already talk to
 * Google over plain fetch. The client knows three things — sign in, write one change document, read the changes after a
 * cursor — and nothing about the shop's data.
 *
 * Tenancy is the signed-in account's uid: the path is /shops/{uid}/… and the rules only allow a read or a write when the
 * request's uid equals the path's shop id. There is no claim to set, nothing for the app to choose, and a stolen shop
 * password exposes exactly one shop.
 */
export interface FirestoreTarget {
  projectId: string;
  apiKey: string;
  /** the emulator's REST base, for proofs; unset means the real service */
  baseUrl?: string;
}

export interface ChangeDocument {
  id: string;
  /** which journal this came from: sequence numbers restart when a database is replaced, so the pair (device, instance) is the queue */
  instance: string;
  seq: number;
  device: string;
  tbl: string;
  rowId: number;
  op: string;
  at: string;
  /** the row exactly as this device holds it, ids included: the other side translates them */
  row: string | null;
  uid: string | null;
  agreed: boolean;
  /** the rows this one points at, so the other device can translate its references instead of holding it aside */
  parents: string;
}

export interface FirestoreClient {
  /** Who we are: the shop id is the account's uid, and it comes from the token, never from the app. */
  shopId(): string;
  publish(doc: ChangeDocument): Promise<void>;
  /** The other device's changes in ONE of its journals after `after` (a sequence number), oldest first. `instance` null
   *  reads every journal that device ever wrote, the shape an older peer has. */
  changes(device: string, instance: string | null, after: number | null, limit?: number): Promise<ChangeDocument[]>;
  devices(): Promise<string[]>;
  /** Hand the client an already-obtained Firebase id token (the Google consent), instead of signing in with a password. */
  useToken(token: string, uid: string): void;
  publishDevice(device: string, body: { name: string; at: string; instance?: string | null }): Promise<void>;
  /** What a peer last said about itself, including which journal it is on. Null when it has never announced. */
  deviceInfo(device: string): Promise<{ name: string; at: string; instance: string | null } | null>;
}

interface FetchLike { (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ ok: boolean; status: number; text(): Promise<string> }> }

const FIRESTORE = 'https://firestore.googleapis.com/v1';
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword';

/** Firestore's typed value encoding, only for what a change document carries. */
type FsValue = { stringValue?: string; integerValue?: string; booleanValue?: boolean };
const toFs = (v: unknown): FsValue => {
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number' && Number.isInteger(v)) return { integerValue: String(v) };
  return { stringValue: v === null || v === undefined ? '' : String(v) };
};
const fromFs = (v: FsValue | undefined): string | number | boolean | null => {
  if (!v) return null;
  if (v.booleanValue !== undefined) return v.booleanValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.stringValue !== undefined) return v.stringValue;
  return null;
};

export const changeName = (device: string, instance: string, seq: number): string => `${device}_${instance}_${String(seq).padStart(12, '0')}`;
const docName = (base: string, shopId: string, device: string, instance: string, seq: number): string =>
  `${base}/shops/${shopId}/changes/${changeName(device, instance, seq)}`;
/** The full resource name a cursor points at (it need not exist: a cursor is a position). */
const namePath = (shopId: string, device: string, instance: string, seq: number): string =>
  `projects/_/databases/(default)/documents/shops/${shopId}/changes/${changeName(device, instance, seq)}`;

export function createFirestoreClient(target: FirestoreTarget, opts: { fetchImpl?: FetchLike } = {}): FirestoreClient & { signIn(email: string, password: string): Promise<void>; token(): string } {
  const doFetch = (opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike));
  const emulator = !!target.baseUrl;
  const base = `${target.baseUrl ?? FIRESTORE}/projects/${target.projectId}/databases/(default)/documents`;
  let idToken = '';
  let uid = '';
  let refreshToken = '';

  const headers = (): Record<string, string> => ({
    'content-type': 'application/json',
    // the emulator has no accounts: it accepts the owner token and the rules are exercised by the rules tests instead
    authorization: `Bearer ${emulator ? 'owner' : idToken}`,
  });

  const call = async (url: string, method: string, body?: unknown): Promise<unknown> => {
    const res = await doFetch(url, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`firestore ${method} ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) as unknown : {};
  };

  return {
    token: () => idToken,
    async signIn(email: string, password: string): Promise<void> {
      if (emulator) { uid = 'emulator-shop'; return; }
      const out = await call(`${IDENTITY}?key=${encodeURIComponent(target.apiKey)}`, 'POST', { email, password, returnSecureToken: true }) as { idToken?: string; localId?: string; refreshToken?: string };
      if (!out.idToken || !out.localId) throw new Error('sign-in did not return a token');
      idToken = out.idToken; uid = out.localId; refreshToken = out.refreshToken ?? '';
    },
    useToken(token: string, uidValue: string): void {
      idToken = token;
      uid = uidValue;
    },
    shopId(): string {
      if (!uid) throw new Error('not signed in');
      return uid;
    },
    async publish(doc: ChangeDocument): Promise<void> {
      const fields: Record<string, FsValue> = {
        seq: toFs(doc.seq), device: toFs(doc.device), tbl: toFs(doc.tbl), rowId: toFs(doc.rowId), op: toFs(doc.op), at: toFs(doc.at),
        row: toFs(doc.row ?? ''), uid: toFs(doc.uid ?? ''), agreed: toFs(doc.agreed), parents: toFs(doc.parents),
        instance: toFs(doc.instance),
      };
      await call(docName(base, this.shopId(), doc.device, doc.instance, doc.seq), 'PATCH', { fields });
    },
    async changes(device: string, instance: string | null, after: number | null, limit = 200): Promise<ChangeDocument[]> {
      // Read one journal in order, from the cursor: the documents are named <device>_<instance>_<seq padded>, so ordering by
      // the DOCUMENT NAME is the same order as seq — and a name-ordered query with equality filters needs no composite index
      // and no console step from him. (Ordering by the `seq` field would need device+instance+seq deployed first.)
      const filters: unknown[] = [
        { fieldFilter: { field: { fieldPath: 'device' }, op: 'EQUAL', value: { stringValue: device } } },
      ];
      // an older peer's documents carry no instance; reading them is the behaviour from before the journal had an identity
      if (instance !== null) filters.push({ fieldFilter: { field: { fieldPath: 'instance' }, op: 'EQUAL', value: { stringValue: instance } } });
      const startAt = instance === null ? undefined : { values: [{ referenceValue: namePath(this.shopId(), device, instance, (after ?? 0) + 1) }] };
      const query = {
        structuredQuery: {
          from: [{ collectionId: 'changes' }],
          where: { compositeFilter: { op: 'AND', filters } },
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          ...(startAt ? { startAt } : {}),
          limit,
        },
      };
      const res = await call(`${base}/shops/${this.shopId()}:runQuery`, 'POST', query) as Array<{ document?: { name: string; fields: Record<string, FsValue> } }>;
      return res.filter((r) => !!r.document).map((r) => {
        const f = r.document!.fields;
        return {
          id: r.document!.name.split('/').pop() ?? '', instance: String(fromFs(f.instance) ?? ''),
          seq: Number(fromFs(f.seq) ?? 0), device: String(fromFs(f.device) ?? ''), tbl: String(fromFs(f.tbl) ?? ''),
          rowId: Number(fromFs(f.rowId) ?? 0), op: String(fromFs(f.op) ?? ''), at: String(fromFs(f.at) ?? ''),
          row: (fromFs(f.row) as string) || null, uid: (fromFs(f.uid) as string) || null, agreed: fromFs(f.agreed) === true,
          parents: (fromFs(f.parents) as string) || '[]',
        };
      });
    },
    async publishDevice(device: string, body: { name: string; at: string; instance?: string | null }): Promise<void> {
      await call(`${base}/shops/${this.shopId()}/devices/${device}`, 'PATCH', {
        fields: { name: toFs(body.name), at: toFs(body.at), instance: toFs(body.instance ?? '') },
      });
    },
    async deviceInfo(device: string): Promise<{ name: string; at: string; instance: string | null } | null> {
      try {
        const res = await call(`${base}/shops/${this.shopId()}/devices/${device}`, 'GET') as { fields?: Record<string, FsValue> };
        const f = res.fields ?? {};
        return { name: String(fromFs(f.name) ?? device), at: String(fromFs(f.at) ?? ''), instance: (fromFs(f.instance) as string) || null };
      } catch { return null; }        // never announced, or not readable yet: the caller falls back to the older shape
    },
    async devices(): Promise<string[]> {
      const res = await call(`${base}/shops/${this.shopId()}/devices`, 'GET') as { documents?: Array<{ name: string }> };
      return (res.documents ?? []).map((d) => d.name.split('/').pop() ?? '').filter(Boolean);
    },
  };
}
