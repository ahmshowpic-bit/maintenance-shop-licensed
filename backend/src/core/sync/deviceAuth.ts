/**
 * This installation's own Firebase identity.
 *
 * The shop account says WHICH shop; it no longer says who may write. Each installation signs in anonymously once
 * and keeps the refresh token in its local settings (never synced, never in a backup packet): that uid is the
 * device identity the computer authorises in the control record, and the rules reject every other writer. A
 * reinstall is a new identity — which is exactly the point: the old installation's identity is fenced out until
 * the owner pairs the new one with a code from the computer's screen.
 *
 * Plain REST, like the queue client: identitytoolkit signUp for the first identity, securetoken refresh after.
 * Anonymous auth is available on the Spark plan; no Cloud Functions are involved anywhere in this design.
 */
import type { ADb } from '../database/adb';
import { createFirestoreClient, FirestoreError, type FirestoreClient, type FirestoreTarget } from './firestoreClient';

export interface DeviceIdentity { uid: string; token: string }

interface Stored { uid: string; refreshToken: string }
let cached: { uid: string; token: string; expiresAt: number; refreshToken: string } | null = null;

const setting = async (db: ADb, key: string): Promise<string | null> =>
  (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null;
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, key, value);
};

async function authCall(url: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`device auth ${res.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text) as Record<string, unknown>;
}

async function signUp(target: FirestoreTarget): Promise<Stored & { token: string; expiresIn: number }> {
  const base = target.authBaseUrl ? `${target.authBaseUrl}/identitytoolkit.googleapis.com` : 'https://identitytoolkit.googleapis.com';
  const r = await authCall(`${base}/v1/accounts:signUp?key=${encodeURIComponent(target.apiKey)}`, { returnSecureToken: true });
  return {
    uid: String(r.localId ?? ''), token: String(r.idToken ?? ''),
    refreshToken: String(r.refreshToken ?? ''), expiresIn: Number(r.expiresIn ?? 3600),
  };
}

async function refresh(target: FirestoreTarget, refreshToken: string): Promise<{ uid: string; token: string; refreshToken: string; expiresIn: number }> {
  const base = target.authBaseUrl ? `${target.authBaseUrl}/securetoken.googleapis.com` : 'https://securetoken.googleapis.com';
  const r = await authCall(`${base}/v1/token?key=${encodeURIComponent(target.apiKey)}`, { grant_type: 'refresh_token', refresh_token: refreshToken });
  return {
    uid: String(r.user_id ?? ''), token: String(r.id_token ?? ''),
    refreshToken: String(r.refresh_token ?? refreshToken), expiresIn: Number(r.expires_in ?? 3600),
  };
}

/** The device identity, created on first use and refreshed as needed. `force` re-mints the token (after a 401). */
export async function deviceIdentity(db: ADb, target: FirestoreTarget, force = false): Promise<DeviceIdentity> {
  if (!force && cached && cached.expiresAt > Date.now() + 5 * 60_000) return { uid: cached.uid, token: cached.token };
  const storedUid = await setting(db, 'sync_device_uid');
  const storedRefresh = await setting(db, 'sync_device_refresh');
  let out: { uid: string; token: string; refreshToken: string; expiresIn: number };
  if (storedRefresh) {
    try {
      out = await refresh(target, storedRefresh);
      if (storedUid && out.uid !== storedUid) throw new Error('device identity changed on refresh');
    } catch (e) {
      // A revoked refresh token means this installation's identity is gone. Minting a new one silently would
      // present as a new device that must pair again — which is the truth, and the pairing flow says so.
      if (/TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_DISABLED|USER_NOT_FOUND/.test(e instanceof Error ? e.message : '')) {
        out = await signUp(target);
      } else throw e;
    }
  } else {
    out = await signUp(target);
  }
  if (!out.uid || !out.token) throw new Error('device auth returned no identity');
  await putSetting(db, 'sync_device_uid', out.uid);
  await putSetting(db, 'sync_device_refresh', out.refreshToken);
  cached = { uid: out.uid, token: out.token, refreshToken: out.refreshToken, expiresAt: Date.now() + out.expiresIn * 1000 };
  return { uid: out.uid, token: out.token };
}

/** Forget the cached token (tests, identity rotation after restore). The stored refresh token is untouched. */
export function forgetDeviceToken(): void { cached = null; }

/** A queue client speaking as this device, addressed at the linked shop. */
export async function deviceClient(db: ADb, target: FirestoreTarget, shopId: string): Promise<FirestoreClient> {
  const identity = await deviceIdentity(db, target);
  const client = createFirestoreClient(target);
  client.setShopId(shopId);
  client.useToken(identity.token, identity.uid);
  return client;
}

/** Run work with the device client; one forced token refresh and retry on a 401, then the error stands. */
export async function withDeviceClient<T>(
  db: ADb, target: FirestoreTarget, shopId: string,
  work: (client: FirestoreClient, identity: DeviceIdentity) => Promise<T>,
): Promise<T> {
  try {
    const identity = await deviceIdentity(db, target);
    const client = createFirestoreClient(target);
    client.setShopId(shopId);
    client.useToken(identity.token, identity.uid);
    return await work(client, identity);
  } catch (e) {
    if (!(e instanceof FirestoreError) || e.status !== 401) throw e;
    const identity = await deviceIdentity(db, target, true);
    const client = createFirestoreClient(target);
    client.setShopId(shopId);
    client.useToken(identity.token, identity.uid);
    return await work(client, identity);
  }
}
