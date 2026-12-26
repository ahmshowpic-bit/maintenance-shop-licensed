/**
 * The queue, pushed instead of polled.
 *
 * The REST client can only ask "anything new?" on a timer, and Firestore bills a minimum of one document read for every
 * query — even one that returns nothing. On the shop's plan that turned an idle open program into thousands of reads a day.
 * A listener is billed only when a document in its result set changes, so this is the shape that costs what the shop actually
 * does. It hands its documents to applyDocuments, the same function the REST drain uses: one merge, one cursor, no second way
 * to apply, and a change that arrives by both paths is applied once.
 *
 * The plain reads and writes stay on the REST client. This file is only the feed.
 */
import { initializeApp, deleteApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithCredential, type UserCredential } from 'firebase/auth';
import {
  getFirestore, collection, doc, getDoc, onSnapshot, orderBy, query, startAt, where,
  type DocumentChange, type QuerySnapshot, type Unsubscribe,
} from 'firebase/firestore';
import type { ADb } from '../database/adb';
import type { FirestoreConfig } from './firestoreConfig';
import type { ChangeDocument } from './firestoreClient';
import { changeName, expandChangeDocument } from './firestoreClient';
import { applyDocuments, queueAckOutbox, readCursor } from './firestore';
import { isRowRejection } from './merge';
import { localBootstrap, recordLastExchange, withSyncOperationLock } from './protocol';
import { failureDetail, failureText } from './failureText';
import { recordPeerHeartbeat } from './presence';
import { reportFilteredChanges } from './filterReports';

export interface QueueListener {
  stop(): Promise<void>;
  running(): boolean;
  /** what the card shows: alive, attaching, or dead with the SDK's reason. Never a bare "running" again. */
  health(): QueueHealth;
  /** the SDK's own id token, so the REST client can share one sign-in instead of opening a second */
  token(): Promise<string | null>;
  uid(): string | null;
}

/**
 * How the feed is doing, in words the card can print. `live` is only true once the SDK has delivered a snapshot: an attached
 * query that never answers is not alive, and the old code called it alive anyway.
 */
export type QueueHealthState = 'attaching' | 'live' | 'error';
export interface QueueHealth {
  state: QueueHealthState;
  /** documents applied through the feed since the program started: 0 while attaching, and 0 forever when it is dead */
  delivered: number;
  lastAt: string | null;
  /** what the card prints: Arabic, and only ever his words */
  reason: string | null;
  /** the SDK's own text, for the log. Never rendered. */
  detail?: string | null;
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Peer changes apply only once the first transfer verified. Applying post-cutoff changes
 *  into a half-transferred phone (matching generation, state bootstrapping/verify-failed)
 *  polluted it with rows the bootstrap then counted as the phone's own data. */
export function listenerMayApply(state: string): boolean { return state === 'verified'; }
const asNumber = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0) || 0);

/**
 * Which way into the feed this caller needs (same rule as the phone).
 * `app` = the SDK already holds the signed-in user, so the feed uses that
 * app as-is — no credential exchange, and therefore no way to hand
 * GoogleAuthProvider.credential() a FIREBASE id token, which it refuses
 * («Invalid id_token in IdP response»). That mix-up is exactly what the
 * computer did: sessionToken is the Firebase token from signInQueueWithIdToken.
 * `credential` is only the fresh-consent path with a GOOGLE id token.
 */
export function queueIdentity(a: { app?: unknown; idToken?: string | null }): 'app' | 'credential' | 'none' {
  if (a.app) return 'app';
  return a.idToken ? 'credential' : 'none';
}

/** One document from the feed, in the shape the merge already understands. */
function toChange(id: string, data: Record<string, unknown>): ChangeDocument {
  const accepted = data.acceptedAt as { toDate?: () => Date } | string | undefined;
  return {
    id, protocol: asNumber(data.protocol), generation: asNumber(data.generation), authorUid: asString(data.authorUid),
    instance: asString(data.instance), seq: asNumber(data.seq), device: asString(data.device), tbl: asString(data.tbl),
    rowId: asNumber(data.rowId), op: asString(data.op), at: asString(data.at),
    row: asString(data.row) || null, uid: asString(data.uid) || null, agreed: data.agreed === true,
    parents: asString(data.parents) || '[]', base: asString(data.base), changed: asString(data.changed) || '[]',
    tombstone: data.tombstone === true,
    batch: asString(data.batch) || undefined, seqStart: asNumber(data.seqStart),
    partial: data.partial === true,
    acceptedAt: typeof accepted === 'string' ? accepted : accepted?.toDate ? accepted.toDate().toISOString() : '',
  };
}

/**
 * Watch one device's queue while the program is open. Throws when there is no config or no shop account — the caller then
 * keeps the run-on-open path and says nothing to him.
 */
export async function listenQueue(a: {
  config: FirestoreConfig;
  db: ADb;
  device: string;
  peers: string[];
  /** an app whose Auth already holds the signed-in user: the feed uses it exactly as it is */
  app?: FirebaseApp | null;
  /** the GOOGLE id_token from the consent. Never a Firebase id token. */
  idToken?: string | null;
  onApplied?: (n: number) => void;
  /** health transitions (attaching -> live/error) so callers never sample a stale flag */
  onHealth?: (state: QueueHealthState) => void;
}): Promise<QueueListener> {
  const cfg = a.config;
  const identity = queueIdentity(a);
  if (identity === 'none') throw new Error('no signed-in session: link the Google account first');
  const ownsApp = identity !== 'app';
  const app: FirebaseApp = a.app ?? initializeApp({ projectId: cfg.projectId, apiKey: cfg.apiKey, authDomain: cfg.authDomain, appId: cfg.appId }, `fixmanager-${Date.now()}`);
  let stopped = false;
  const health: QueueHealth = { state: 'attaching', delivered: 0, lastAt: null, reason: null };
  const setHealth = (state: QueueHealthState): void => { if (health.state !== state) { health.state = state; a.onHealth?.(state); } };
  const unsubs: Unsubscribe[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  try {
    const auth = getAuth(app);
    // A signed-in app already has its user: nothing to exchange. A fresh
    // consent has no user yet, so its GOOGLE id token is exchanged once here.
    const cred: UserCredential | null = identity === 'credential'
      ? await signInWithCredential(auth, GoogleAuthProvider.credential(a.idToken!)) : null;
    const fs = getFirestore(app);
    const shop = (cred?.user ?? auth.currentUser)?.uid ?? '';
    if (!shop) throw new Error('no signed-in session: link the Google account first');
    for (const peer of a.peers) {
      // which journal the peer is on now: a reinstalled device starts its sequence again, and its new journal is a new feed
      const deviceDoc = await getDoc(doc(fs, 'shops', shop, 'devices', peer));
      const instance = asString(deviceDoc.data()?.instance);
      const cursor = (await readCursor(a.db, peer, instance)) ?? 0;
      // Presence/owing digest changes are changes too: push-nudge an exchange
      // (which force-reads the peer heartbeat) instead of waiting out a poll.
      // Idle costs nothing; the listener fires only when the peer writes.
      // Presence heartbeat delivery is NOT a change to exchange: no full
      // exchange (and no REST re-read) per heartbeat. Owing/reconcile state
      // is picked up by the next real change or supervisor tick locally.
      unsubs.push(onSnapshot(doc(fs, 'shops', shop, 'devices', peer), (snap) => {
        const data = snap.data() as Record<string, unknown> | undefined;
        const seenInstance = asString(data?.instance);
        if (instance && seenInstance && seenInstance !== instance) {
          setHealth('error'); health.reason = 'جارٍ استعادة المزامنة تلقائيًا.'; health.detail = 'peer instance changed';
          if (a.onApplied) a.onApplied(0);
          return;
        }
        setHealth('live'); health.reason = null;
        // The SDK snapshot exposes no server updateTime. Stamp receipt time locally so heartbeat movement can be compared
        // with this device's local last-exchange clock without trusting the peer's clock.
        void recordPeerHeartbeat(a.db, data?.pending, new Date().toISOString()).catch(() => undefined);
        if (Number(data?.pending ?? 0) > 0 && a.onApplied) a.onApplied(0);
      }, () => undefined));
      const q = query(
        collection(fs, 'shops', shop, 'changes'),
        where('device', '==', peer), where('instance', '==', instance),
        orderBy('__name__'), startAt(changeName(peer, instance, cursor + 1)),
      );
      unsubs.push(onSnapshot(q, (snap: QuerySnapshot) => {
        // the first snapshot, even an empty one, is the proof the query attached: from here the feed is live
        setHealth('live'); health.reason = null;
        const all = snap.docChanges()
          .filter((c: DocumentChange) => c.type === 'added' || c.type === 'modified')
          .flatMap((c: DocumentChange) => expandChangeDocument(toChange(c.doc.id, c.doc.data() as Record<string, unknown>)));
        if (!all.length) return;
        // only the authorised generation is applied; anything else in the collection is fenced history.
        // one apply at a time, in arrival order: the merge is a transaction and the cursor moves with it
        chain = chain.then(() => withSyncOperationLock(async () => {
          const local = await localBootstrap(a.db).catch(() => null);
          const mayApply = !!local && listenerMayApply(local.state);
          const docs = mayApply
            ? all.filter((d) => d.protocol === 2 && d.generation <= local.generation && (!local.peer_uid || d.authorUid === local.peer_uid))
            : [];
          if (mayApply) await reportFilteredChanges(a.db, peer as 'pc' | 'android', all, local.generation, local.peer_uid ?? '');
          const outcome = await applyDocuments(a.db, peer as 'pc' | 'android', docs);
          await queueAckOutbox(a.db, peer, outcome.throughSeq, outcome.ackRows).catch(() => undefined);
          return outcome;
        }))
          .then((o) => {
            const r = o.result;
            const n = Object.values(r.inserted).reduce((s, x) => s + x, 0) + Object.values(r.updated).reduce((s, x) => s + x, 0);
            if (n) { health.delivered += n; health.lastAt = new Date().toISOString(); void recordLastExchange(a.db, health.lastAt).catch(() => undefined); }
            if (n || o.ackRows.length || o.throughSeq) { if (a.onApplied) a.onApplied(n); }
          })
          .catch((e: unknown) => {
            // One change the database refuses (a balance guard on partial state, say) is
            // recorded as a held/rejected row by the apply path and retried on exchange;
            // it must not stop the feed or brand it dead («المستمع واقف») while the rest
            // still applies. Only feed/connection failures mark health as error.
            if (isRowRejection(e)) { setHealth('live'); health.reason = null; health.detail = failureDetail(e); return; }
            setHealth('error'); health.reason = failureText(e); health.detail = failureDetail(e);
          });
      }, (e: unknown) => {
        // a refused or broken listen is NOT silent any more: the card says which, and the run-on-open path still carries it
        setHealth('error');
        health.reason = failureText(e);
        health.detail = failureDetail(e);
      }));
    }
    return {
      running: () => !stopped,
      health: () => ({ ...health }),
      async stop(): Promise<void> {
        stopped = true;
        for (const u of unsubs) { try { u(); } catch { /* already gone */ } }
        // the app we did not create belongs to the sign-in session: deleting it would take his session with it
        if (ownsApp) await deleteApp(app).catch(() => undefined);
      },
      async token(): Promise<string | null> {
        try { return await (cred?.user ?? auth.currentUser)?.getIdToken() ?? null; } catch { return null; }
      },
      uid: () => shop,
    };
  } catch (e) {
    if (ownsApp) await deleteApp(app).catch(() => undefined);
    throw e;
  }
}
