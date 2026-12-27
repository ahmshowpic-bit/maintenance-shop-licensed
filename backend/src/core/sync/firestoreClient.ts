/**
 * The queue, over Firestore's REST API — protocol 2.
 *
 * No SDK on purpose: this runs inside a WebView on the phone and inside Electron on the computer, and both already
 * talk to Google over plain fetch. Tenancy is the shop account's uid in the path (/shops/{uid}/…), but the data
 * plane no longer writes as the shop account: each installation holds its own anonymous Firebase identity, the
 * computer authorises exactly one phone identity in the control record, and the rules reject every other writer —
 * including an old installation of the same shop. The shop token is used only to claim the shop and to recover it.
 *
 * A change document is created once, with a server timestamp (`acceptedAt`) stamped by Firestore itself in the
 * same commit. That acceptance time — never either device's clock — is what decides a same-field conflict, and
 * because it lives in the document, the REST drain and the SDK listener judge by the same value.
 */
export interface FirestoreTarget {
  projectId: string;
  apiKey: string;
  /** the emulator's REST base, for proofs; unset means the real service */
  baseUrl?: string;
  /** the auth emulator's base, for proofs; unset means the real identitytoolkit */
  authBaseUrl?: string;
}

export interface ChangeDocument {
  id: string;
  protocol: number;
  generation: number;
  authorUid: string;
  /** which journal this came from: sequence numbers restart when a database is replaced */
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
  /** the rows this one points at, so the other device can translate its references */
  parents: string;
  /** JSON {fields:{column:baseValue}, deleted:boolean} — what the author saw for the fields they changed */
  base: string;
  /** JSON array of the content columns this change actually changed */
  changed: string;
  tombstone: boolean;
  /** Firestore's acceptance time (server timestamp in the document), ISO string; '' until known */
  acceptedAt: string;
  /** Quota batch: JSON array of entries (each a full change minus repeated envelope fields).
   *  The outer document's seq is the LAST entry seq, so a cursor inside the batch still finds it. */
  batch?: string;
  seqStart?: number;
  /** row carries changed fields only (peer already holds the agreed row) */
  partial?: boolean;
}

/** Expand a batch document into its entries; a plain change expands to itself. */
export function expandChangeDocument(doc: ChangeDocument): ChangeDocument[] {
  if (!doc.batch) return [doc];
  let entries: Array<Partial<ChangeDocument>> = [];
  try { entries = JSON.parse(doc.batch) as Array<Partial<ChangeDocument>>; } catch { return []; }
  return entries
    .filter((e) => Number.isInteger(e.seq))
    .map((e) => ({
      id: e.id || changeName(doc.device, doc.instance, Number(e.seq)),
      protocol: doc.protocol, generation: doc.generation, authorUid: doc.authorUid,
      instance: doc.instance, seq: Number(e.seq), device: doc.device,
      tbl: String(e.tbl ?? ''), rowId: Number(e.rowId ?? 0), op: String(e.op ?? ''),
      at: String(e.at ?? ''), row: e.row ?? null, uid: e.uid ?? null,
      agreed: e.agreed === true, parents: e.parents || '[]', base: e.base || '',
      changed: e.changed || '[]', tombstone: e.tombstone === true,
      acceptedAt: doc.acceptedAt, partial: e.partial === true,
    }))
    .sort((a, b) => a.seq - b.seq);
}

export interface FsDoc {
  id: string;
  fields: Record<string, string | number | boolean | null>;
  createTime: string;
  updateTime: string;
}

export interface HeadlineFigures {
  profit: number;
  drawer: number;
  stockValue: number;
  customerRemaining: number;
  supplierDue: number;
}

export interface FirestoreClient {
  /** The shop id: the Google account's uid, learned at link time and stored locally. Never chosen by a write. */
  shopId(): string;
  setShopId(shopId: string): void;
  /** Hand the client a Firebase id token and the uid it belongs to (shop account or device identity). */
  useToken(token: string, uid: string): void;
  uid(): string;
  token(): string;
  /** Create the change document once. A retry finds it already accepted and returns the original acceptance time. */
  publish(doc: ChangeDocument): Promise<{ acceptedAt: string; alreadyExisted: boolean }>;
  /** The peer's changes in one journal after `after` (a sequence number), oldest first. */
  changes(device: string, instance: string, after: number | null, limit?: number): Promise<ChangeDocument[]>;
  devices(): Promise<string[]>;
  publishDevice(device: string, body: { name: string; at: string; instance?: string | null; backupClaimDay?: string; backupClaimAt?: string; backupDoneDay?: string; backupDoneAt?: string; owingDigest?: string; owingCount?: number; owingTotal?: number; pending?: number; reconcileState?: string; syncVersion?: number; lastExchangeAt?: string; figures?: HeadlineFigures }): Promise<void>;
  deviceInfo(device: string): Promise<{ name: string; at: string; instance: string | null; updateTime: string; backupClaimDay: string; backupClaimAt: string; backupDoneDay: string; backupDoneAt: string; owingDigest: string; owingCount: number; owingTotal: number; pending: number; reconcileState: string; syncVersion: number; lastExchangeAt: string; figuresAt?: string; figures?: HeadlineFigures | null } | null>;
  /** Generic document access under shops/{shopId}/ — control, pairing, bootstrap, acks. Path is relative to the shop. */
  getDoc(path: string, timeoutMs?: number): Promise<FsDoc | null>;
  patchDoc(path: string, fields: Record<string, string | number | boolean | null>): Promise<FsDoc>;
  deleteDoc(path: string): Promise<void>;
  /** Delete multiple relative document paths in one Firestore :commit request. */
  deleteDocs(paths: string[], timeoutMs?: number): Promise<void>;
  listDocs(collectionPath: string, timeoutMs?: number): Promise<FsDoc[]>;
  /** Document names of one journal in a sequence range, for pruning what both devices acked past. */
  changeNames(device: string, instance: string, fromSeq: number, toSeq: number, limit?: number, timeoutMs?: number): Promise<string[]>;
}

interface FetchLike { (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<{ ok: boolean; status: number; text(): Promise<string> }> }

const FIRESTORE = 'https://firestore.googleapis.com/v1';

type FsValue = { stringValue?: string; integerValue?: string; booleanValue?: boolean; nullValue?: null; timestampValue?: string };
const toFs = (v: unknown): FsValue => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number' && Number.isInteger(v)) return { integerValue: String(v) };
  return { stringValue: String(v) };
};
const fromFs = (v: FsValue | undefined): string | number | boolean | null => {
  if (!v) return null;
  if (v.booleanValue !== undefined) return v.booleanValue;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  if (v.timestampValue !== undefined) return v.timestampValue;
  if (v.stringValue !== undefined) return v.stringValue;
  return null;
};
const fieldsOf = (fields: Record<string, unknown>): Record<string, FsValue> =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toFs(v)]));
const plainFields = (fields: Record<string, FsValue> | undefined): Record<string, string | number | boolean | null> =>
  Object.fromEntries(Object.entries(fields ?? {}).map(([k, v]) => [k, fromFs(v)]));

export const changeName = (device: string, instance: string, seq: number): string => `${device}_${instance}_${String(seq).padStart(12, '0')}`;

export class FirestoreError extends Error {
  constructor(readonly status: number, readonly body: string, method: string) {
    super(`firestore ${method} ${status}: ${body.slice(0, 300)}`);
    this.name = 'FirestoreError';
  }
  get permissionDenied(): boolean { return this.status === 403 || /PERMISSION_DENIED/.test(this.body); }
  get alreadyExists(): boolean { return this.status === 409 || /ALREADY_EXISTS/.test(this.body); }
}

export const FIRESTORE_RULES_REFUSAL_TEXT = 'قواعد Firestore رفضت طلب المقارنة. راجع إعدادات القواعد وإصدار firestore.rules ثم أعد المحاولة.';
export function compareRulesRefusal(error: unknown): string | null {
  return error instanceof FirestoreError && error.permissionDenied ? FIRESTORE_RULES_REFUSAL_TEXT : null;
}

export function createFirestoreClient(target: FirestoreTarget, opts: { fetchImpl?: FetchLike } = {}): FirestoreClient {
  const doFetch = (opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike));
  const emulator = !!target.baseUrl;
  const base = `${target.baseUrl ?? FIRESTORE}/projects/${target.projectId}/databases/(default)/documents`;
  let idToken = '';
  let uid = '';
  let shop = '';

  const headers = (): Record<string, string> => ({
    'content-type': 'application/json',
    // the emulator accepts the owner token for harness setup; a real token always wins when one is set
    authorization: `Bearer ${idToken || (emulator ? 'owner' : '')}`,
  });

  const call = async (url: string, method: string, body?: unknown, timeoutMs = 30_000): Promise<unknown> => {
    // A hung request must not freeze an exchange tick forever. Pruning passes its remaining time budget here.
    const controller = new AbortController();
    const boundedTimeout = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(30_000, timeoutMs)) : 30_000;
    const timer = setTimeout(() => controller.abort(), boundedTimeout);
    let res: Awaited<ReturnType<FetchLike>>;
    let text = '';
    try {
      res = await doFetch(url, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal });
      text = await res.text();
    } finally { clearTimeout(timer); }
    if (!res.ok) throw new FirestoreError(res.status, text, method);
    return text ? JSON.parse(text) as unknown : {};
  };

  const shopPath = (path: string): string => {
    if (!shop) throw new Error('shop not linked');
    return `${base}/shops/${shop}/${path}`;
  };
  const toDoc = (raw: { name?: string; fields?: Record<string, FsValue>; createTime?: string; updateTime?: string }): FsDoc => ({
    id: (raw.name ?? '').split('/').pop() ?? '',
    fields: plainFields(raw.fields),
    createTime: raw.createTime ?? '',
    updateTime: raw.updateTime ?? '',
  });

  const client: FirestoreClient = {
    shopId(): string {
      if (!shop) throw new Error('shop not linked');
      return shop;
    },
    setShopId(shopId: string): void { shop = shopId; },
    useToken(token: string, uidValue: string): void {
      idToken = token;
      uid = uidValue;
      // legacy callers signed in as the shop account itself: that uid IS the shop id
      if (!shop && uidValue) shop = uidValue;
    },
    uid: () => uid,
    token: () => idToken,

    async publish(doc: ChangeDocument): Promise<{ acceptedAt: string; alreadyExisted: boolean }> {
      const name = `projects/${target.projectId}/databases/(default)/documents/shops/${client.shopId()}/changes/${changeName(doc.device, doc.instance, doc.seq)}`;
      const fields = fieldsOf({
        protocol: doc.protocol, generation: doc.generation, authorUid: doc.authorUid,
        seq: doc.seq, device: doc.device, tbl: doc.tbl, rowId: doc.rowId, op: doc.op, at: doc.at,
        row: doc.row ?? '', uid: doc.uid ?? '', agreed: doc.agreed, parents: doc.parents,
        instance: doc.instance, base: doc.base, changed: doc.changed, tombstone: doc.tombstone,
        batch: doc.batch ?? '', seqStart: doc.seqStart ?? doc.seq, partial: doc.partial === true,
      });
      try {
        const res = await call(`${base}:commit`, 'POST', {
          writes: [{
            update: { name, fields },
            updateTransforms: [{ fieldPath: 'acceptedAt', setToServerValue: 'REQUEST_TIME' }],
            currentDocument: { exists: false },
          }],
        }) as { writeResults?: Array<{ updateTime?: string }> };
        return { acceptedAt: res.writeResults?.[0]?.updateTime ?? '', alreadyExisted: false };
      } catch (e) {
        if (!(e instanceof FirestoreError) || !e.alreadyExists) throw e;
        // A retry after a cut between Firestore accepting and this device recording it: the document is already
        // there with its original acceptance time. Verify it is the same change, then report that time.
        const existing = await client.getDoc(`changes/${changeName(doc.device, doc.instance, doc.seq)}`);
        if (!existing) throw e;
        // Adopt the accepted document when its IDENTITY is this change
        // (author/device/instance/seq/table/row/uid): the first attempt was
        // accepted and only its response was lost. Content may differ in
        // recomputed parents/partial/changed — the accepted copy is the
        // truth the peer applies, and refusing it wedged the head of the
        // queue for ever. A different identity is a real collision.
        const f = existing.fields;
        const sameIdentity = String(f.authorUid ?? '') === doc.authorUid
          && String(f.device ?? '') === doc.device
          && String(f.instance ?? '') === doc.instance
          && Number(f.seq ?? 0) === doc.seq
          && String(f.tbl ?? '') === doc.tbl
          && Number(f.rowId ?? 0) === doc.rowId
          && (!(f.uid) || !doc.uid || String(f.uid) === doc.uid);
        if (!sameIdentity) {
          throw new Error(`change document ${doc.id} already exists with different content`);
        }
        return { acceptedAt: String(existing.fields.acceptedAt ?? existing.createTime ?? ''), alreadyExisted: true };
      }
    },

    async changes(device: string, instance: string, after: number | null, limit = 200): Promise<ChangeDocument[]> {
      const filters: unknown[] = [
        { fieldFilter: { field: { fieldPath: 'device' }, op: 'EQUAL', value: { stringValue: device } } },
        { fieldFilter: { field: { fieldPath: 'instance' }, op: 'EQUAL', value: { stringValue: instance } } },
      ];
      const cursorName = `projects/${target.projectId}/databases/(default)/documents/shops/${client.shopId()}/changes/${changeName(device, instance, (after ?? 0) + 1)}`;
      const query = {
        structuredQuery: {
          from: [{ collectionId: 'changes' }],
          where: { compositeFilter: { op: 'AND', filters } },
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          startAt: { values: [{ referenceValue: cursorName }] },
          limit,
        },
      };
      const res = await call(`${base}/shops/${client.shopId()}:runQuery`, 'POST', query) as Array<{ document?: { name: string; fields: Record<string, FsValue>; createTime?: string } }>;
      return res.filter((r) => !!r.document).map((r) => {
        const f = plainFields(r.document!.fields);
        return {
          id: r.document!.name.split('/').pop() ?? '',
          protocol: Number(f.protocol ?? 0), generation: Number(f.generation ?? 0), authorUid: String(f.authorUid ?? ''),
          instance: String(f.instance ?? ''), seq: Number(f.seq ?? 0), device: String(f.device ?? ''),
          tbl: String(f.tbl ?? ''), rowId: Number(f.rowId ?? 0), op: String(f.op ?? ''), at: String(f.at ?? ''),
          row: (f.row as string) || null, uid: (f.uid as string) || null, agreed: f.agreed === true,
          parents: (f.parents as string) || '[]', base: (f.base as string) || '', changed: (f.changed as string) || '[]',
          tombstone: f.tombstone === true,
          acceptedAt: String(f.acceptedAt ?? r.document!.createTime ?? ''),
          batch: String(f.batch ?? '') || undefined,
          seqStart: Number(f.seqStart ?? f.seq ?? 0),
          partial: f.partial === true,
        };
      }).flatMap((d) => expandChangeDocument(d))
        .filter((d) => after === null || d.seq > after)
        .sort((a, b) => a.seq - b.seq);
    },

    async publishDevice(device: string, body: { name: string; at: string; instance?: string | null; backupClaimDay?: string; backupClaimAt?: string; backupDoneDay?: string; backupDoneAt?: string; owingDigest?: string; owingCount?: number; owingTotal?: number; pending?: number; reconcileState?: string; syncVersion?: number; lastExchangeAt?: string; figures?: HeadlineFigures }): Promise<void> {
      const fields: Record<string, string | number | boolean | null> = { name: body.name, at: body.at, instance: body.instance ?? '', backupClaimDay: body.backupClaimDay ?? '', backupClaimAt: body.backupClaimAt ?? '', backupDoneDay: body.backupDoneDay ?? '', backupDoneAt: body.backupDoneAt ?? '', owingDigest: body.owingDigest ?? '', owingCount: body.owingCount ?? 0, owingTotal: body.owingTotal ?? 0, pending: body.pending ?? 0, reconcileState: body.reconcileState ?? '', syncVersion: body.syncVersion ?? 0, lastExchangeAt: body.lastExchangeAt ?? '' };
      if (body.figures) Object.assign(fields, { figureProfit: body.figures.profit, figureDrawer: body.figures.drawer, figureStockValue: body.figures.stockValue, figureCustomerRemaining: body.figures.customerRemaining, figureSupplierDue: body.figures.supplierDue });
      fields.figuresAt = body.figures ? body.at : '';
      await client.patchDoc(`devices/${device}`, fields);
    },
    async deviceInfo(device: string): Promise<{ name: string; at: string; instance: string | null; updateTime: string; backupClaimDay: string; backupClaimAt: string; backupDoneDay: string; backupDoneAt: string; owingDigest: string; owingCount: number; owingTotal: number; pending: number; reconcileState: string; syncVersion: number; lastExchangeAt: string; figuresAt?: string; figures?: HeadlineFigures | null } | null> {
      const doc = await client.getDoc(`devices/${device}`).catch(() => null);
      if (!doc) return null;
      const hasFigures = ['figureProfit', 'figureDrawer', 'figureStockValue', 'figureCustomerRemaining', 'figureSupplierDue'].every((key) => typeof doc.fields[key] === 'number');
      const figures = hasFigures ? { profit: Number(doc.fields.figureProfit), drawer: Number(doc.fields.figureDrawer), stockValue: Number(doc.fields.figureStockValue), customerRemaining: Number(doc.fields.figureCustomerRemaining), supplierDue: Number(doc.fields.figureSupplierDue) } : null;
      return { name: String(doc.fields.name ?? device), at: String(doc.fields.at ?? ''), instance: (doc.fields.instance as string) || null, updateTime: doc.updateTime ?? '', backupClaimDay: String(doc.fields.backupClaimDay ?? ''), backupClaimAt: String(doc.fields.backupClaimAt ?? ''), backupDoneDay: String(doc.fields.backupDoneDay ?? ''), backupDoneAt: String(doc.fields.backupDoneAt ?? ''), owingDigest: String(doc.fields.owingDigest ?? ''), owingCount: Number(doc.fields.owingCount ?? 0), owingTotal: Number(doc.fields.owingTotal ?? 0), pending: Number(doc.fields.pending ?? 0), reconcileState: String(doc.fields.reconcileState ?? ''), syncVersion: Number(doc.fields.syncVersion ?? 0), lastExchangeAt: String(doc.fields.lastExchangeAt ?? ''), figuresAt: String(doc.fields.figuresAt ?? ''), figures };
    },
    async devices(): Promise<string[]> {
      const docs = await client.listDocs('devices').catch(() => [] as FsDoc[]);
      return docs.map((d) => d.id).filter(Boolean);
    },

    async getDoc(path: string, timeoutMs = 30_000): Promise<FsDoc | null> {
      try {
        const res = await call(shopPath(path), 'GET', undefined, timeoutMs) as { name?: string; fields?: Record<string, FsValue>; createTime?: string; updateTime?: string };
        return toDoc(res);
      } catch (e) {
        if (e instanceof FirestoreError && e.status === 404) return null;
        throw e;
      }
    },
    async patchDoc(path: string, fields: Record<string, string | number | boolean | null>): Promise<FsDoc> {
      // updateMask naming exactly the fields sent: a partial write (the pairing ack) cannot erase the rest, and a
      // full write still replaces every field it names. Clearing a field is sending it empty, never omitting it.
      const mask = Object.keys(fields).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      const res = await call(`${shopPath(path)}?${mask}`, 'PATCH', { fields: fieldsOf(fields) }) as { name?: string; fields?: Record<string, FsValue>; createTime?: string; updateTime?: string };
      return toDoc(res);
    },
    async deleteDoc(path: string): Promise<void> {
      await call(shopPath(path), 'DELETE');
    },
    async deleteDocs(paths: string[], timeoutMs = 30_000): Promise<void> {
      const unique = [...new Set(paths)];
      if (unique.length > 500) throw new RangeError('Firestore commit cannot contain more than 500 deletes');
      if (!unique.length) return;
      await call(`${base}:commit`, 'POST', { writes: unique.map((path) => ({ delete: shopPath(path) })) }, timeoutMs);
    },
    async changeNames(device: string, instance: string, fromSeq: number, toSeq: number, limit = 200, timeoutMs = 30_000): Promise<string[]> {
      const name = (seq: number): string =>
        `projects/${target.projectId}/databases/(default)/documents/shops/${client.shopId()}/changes/${changeName(device, instance, seq)}`;
      const query = {
        structuredQuery: {
          from: [{ collectionId: 'changes' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'device' }, op: 'EQUAL', value: { stringValue: device } } },
                { fieldFilter: { field: { fieldPath: 'instance' }, op: 'EQUAL', value: { stringValue: instance } } },
              ],
            },
          },
          orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
          startAt: { values: [{ referenceValue: name(fromSeq) }] },
          endBefore: { values: [{ referenceValue: name(toSeq + 1) }] },
          select: { fields: [{ fieldPath: 'seq' }] },
          limit,
        },
      };
      const res = await call(`${base}/shops/${client.shopId()}:runQuery`, 'POST', query, timeoutMs) as Array<{ document?: { name: string } }>;
      return res.filter((r) => !!r.document).map((r) => r.document!.name.split('/').pop() ?? '').filter(Boolean);
    },
    async listDocs(collectionPath: string, timeoutMs = 30_000): Promise<FsDoc[]> {
      const res = await call(`${shopPath(collectionPath)}?pageSize=1000`, 'GET', undefined, timeoutMs) as { documents?: Array<{ name?: string; fields?: Record<string, FsValue>; createTime?: string; updateTime?: string }> };
      return (res.documents ?? []).map(toDoc);
    },
  };
  return client;
}
