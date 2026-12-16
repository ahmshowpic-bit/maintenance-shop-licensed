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
import { getAuth, GoogleAuthProvider, signInWithCredential, signInWithEmailAndPassword, type UserCredential } from 'firebase/auth';
import {
  getFirestore, collection, doc, getDoc, onSnapshot, orderBy, query, startAt, where,
  type DocumentChange, type QuerySnapshot, type Unsubscribe,
} from 'firebase/firestore';
import type { ADb } from '../database/adb';
import type { FirestoreConfig } from './firestoreConfig';
import type { ChangeDocument } from './firestoreClient';
import { changeName } from './firestoreClient';
import { applyDocuments, readCursor } from './firestore';

export interface QueueListener {
  stop(): Promise<void>;
  running(): boolean;
  /** the SDK's own id token, so the REST client can share one sign-in instead of opening a second */
  token(): Promise<string | null>;
  uid(): string | null;
}

const asString = (v: unknown): string => (typeof v === 'string' ? v : '');
const asNumber = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0) || 0);

/** One document from the feed, in the shape the merge already understands. */
function toChange(id: string, data: Record<string, unknown>): ChangeDocument {
  return {
    id, instance: asString(data.instance), seq: asNumber(data.seq), device: asString(data.device), tbl: asString(data.tbl),
    rowId: asNumber(data.rowId), op: asString(data.op), at: asString(data.at),
    row: asString(data.row) || null, uid: asString(data.uid) || null, agreed: data.agreed === true,
    parents: asString(data.parents) || '[]',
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
  /** the id_token from the Google consent (the sign-in screen). Used instead of a password when present. */
  idToken?: string | null;
  onApplied?: (n: number) => void;
}): Promise<QueueListener> {
  const cfg = a.config;
  if (!a.idToken && (!cfg.email || !cfg.password)) throw new Error('no shop account and no signed-in session');
  const app: FirebaseApp = initializeApp({ projectId: cfg.projectId, apiKey: cfg.apiKey, authDomain: cfg.authDomain, appId: cfg.appId }, `fixmanager-${Date.now()}`);
  let stopped = false;
  const unsubs: Unsubscribe[] = [];
  let chain: Promise<unknown> = Promise.resolve();
  try {
    const auth = getAuth(app);
    // one consent already happened: the id_token from it signs the queue in, with no password anywhere
    const cred: UserCredential = a.idToken
      ? await signInWithCredential(auth, GoogleAuthProvider.credential(a.idToken))
      : await signInWithEmailAndPassword(auth, cfg.email!, cfg.password!);
    const fs = getFirestore(app);
    const shop = cred.user.uid;
    for (const peer of a.peers) {
      // which journal the peer is on now: a reinstalled device starts its sequence again, and its new journal is a new feed
      const deviceDoc = await getDoc(doc(fs, 'shops', shop, 'devices', peer));
      const instance = asString(deviceDoc.data()?.instance);
      const cursor = (await readCursor(a.db, peer, instance)) ?? 0;
      const q = query(
        collection(fs, 'shops', shop, 'changes'),
        where('device', '==', peer), where('instance', '==', instance),
        orderBy('__name__'), startAt(changeName(peer, instance, cursor + 1)),
      );
      unsubs.push(onSnapshot(q, (snap: QuerySnapshot) => {
        const docs = snap.docChanges()
          .filter((c: DocumentChange) => c.type === 'added' || c.type === 'modified')
          .map((c: DocumentChange) => toChange(c.doc.id, c.doc.data() as Record<string, unknown>));
        if (!docs.length) return;
        // one apply at a time, in arrival order: the merge is a transaction and the cursor moves with it
        chain = chain.then(() => applyDocuments(a.db, peer, docs))
          .then((r) => {
            const n = Object.values(r.inserted).reduce((s, x) => s + x, 0) + Object.values(r.updated).reduce((s, x) => s + x, 0);
            if (n && a.onApplied) a.onApplied(n);
          })
          .catch(() => undefined);      // a dead feed is silent: the run-on-open path is still there
      }, () => { /* permission or network: silent, and the next open catches up from the cursor */ }));
    }
    return {
      running: () => !stopped,
      async stop(): Promise<void> {
        stopped = true;
        for (const u of unsubs) { try { u(); } catch { /* already gone */ } }
        await deleteApp(app).catch(() => undefined);
      },
      async token(): Promise<string | null> {
        try { return await cred.user.getIdToken(); } catch { return null; }
      },
      uid: () => shop,
    };
  } catch (e) {
    await deleteApp(app).catch(() => undefined);
    throw e;
  }
}
