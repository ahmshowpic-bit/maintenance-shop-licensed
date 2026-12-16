/**
 * The queue's sign-in on the computer: the Google consent already happened (electron/gdrive.ts, with openid/email/profile on
 * the same request), so its id_token is what signs the queue in. No password is stored, and there is no second screen.
 *
 * The REST client is handed the Firebase id token, so the exchange, the listener and the plain reads all share one identity.
 */
import { initializeApp, getApps } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import type { FirestoreConfig } from './firestoreConfig';
import { createFirestoreClient, type FirestoreClient } from './firestoreClient';

export interface QueueSession { client: FirestoreClient; uid: string; idToken: string }

export async function signInQueueWithIdToken(cfg: FirestoreConfig, idToken: string): Promise<QueueSession> {
  const app = getApps().length ? getApps()[0]! : initializeApp({ projectId: cfg.projectId, apiKey: cfg.apiKey, authDomain: cfg.authDomain, appId: cfg.appId }, 'fixmanager-session');
  const auth = getAuth(app);
  const cred = await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
  const client = createFirestoreClient(cfg);
  const token = await cred.user.getIdToken();
  client.useToken(token, cred.user.uid);
  return { client, uid: cred.user.uid, idToken: token };
}
