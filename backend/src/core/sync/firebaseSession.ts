/**
 * The queue's sign-in on the computer: the Google consent already happened (electron/gdrive.ts, with openid/email/profile on
 * the same request), so its id_token is what signs the queue in. No password is stored, and there is no second screen.
 *
 * The REST client is handed the Firebase id token, so the exchange, the listener and the plain reads all share one identity.
 *
 * One source of truth for «الحساب مربوط», as on the phone: the live Firebase session. The client token is kept
 * fresh by the SDK's own watcher, and when Firebase reports no user — or refuses the token outright — the session
 * is reported dead so the sync service drops it and every card agrees the account needs linking again. Before
 * this, the session object stood forever once set: signedIn stayed true over a dead grant while pairing and
 * recovery answered «اربط حساب Google أولًا».
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onIdTokenChanged, signInWithCredential } from 'firebase/auth';
import type { FirestoreConfig } from './firestoreConfig';
import { createFirestoreClient, type FirestoreClient } from './firestoreClient';

export interface QueueSession {
  client: FirestoreClient; uid: string;
  /** the FIREBASE id token (REST client only — never a Google credential) */
  idToken: string;
  /** the signed-in app itself: the listener reuses this identity as-is */
  app: FirebaseApp;
}

/** A session Firebase itself refuses; a network failure is not this and must never unlink a working account. */
const DEAD_SESSION = /auth\/(user-token-expired|invalid-user-token|user-disabled|user-not-found|requires-recent-login|invalid-credential)/;

/** Only the latest sign-in's watcher may act; an older one reporting late must not kill a fresh session. */
let watchGen = 0;
let unwatch: (() => void) | null = null;

export async function signInQueueWithIdToken(
  cfg: FirestoreConfig,
  idToken: string,
  onSessionDead?: () => void,
): Promise<QueueSession> {
  const app = getApps().length ? getApps()[0]! : initializeApp({ projectId: cfg.projectId, apiKey: cfg.apiKey, authDomain: cfg.authDomain, appId: cfg.appId }, 'fixmanager-session');
  const auth = getAuth(app);
  const cred = await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
  const client = createFirestoreClient(cfg);
  const token = await cred.user.getIdToken();
  client.useToken(token, cred.user.uid);
  const gen = ++watchGen;
  unwatch?.();
  let deadTimer: ReturnType<typeof setTimeout> | null = null;
  unwatch = onIdTokenChanged(auth, (u) => {
    if (gen !== watchGen) return;
    if (!u) {
      // A transient null during token refresh must not kill a live session:
      // only a user still absent after a short grace is really dead.
      deadTimer ??= setTimeout(() => { if (gen === watchGen) onSessionDead?.(); }, 5_000);
      return;
    }
    if (deadTimer) { clearTimeout(deadTimer); deadTimer = null; }
    void u.getIdToken().then(
      (fresh) => { if (gen === watchGen) client.useToken(fresh, u.uid); },
      (e: unknown) => {
        if (gen === watchGen && DEAD_SESSION.test(String((e as { code?: unknown })?.code ?? ''))) onSessionDead?.();
      },
    );
  });
  return { client, uid: cred.user.uid, idToken: token, app };
}
