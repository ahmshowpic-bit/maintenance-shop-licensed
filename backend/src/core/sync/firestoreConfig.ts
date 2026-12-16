/**
 * Where the Firebase config comes from: never from the code.
 *
 * The Android repository is public, so a project id committed there is a project id published. The config is therefore
 * injected — the builder holds it and drops a file next to the app's own data, or sets one environment variable — and this
 * module is the only place that reads it. Missing config is not a crash: the transport simply is not configured, and the
 * card can say so in his words.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface FirestoreConfig {
  projectId: string;
  apiKey: string;
  authDomain?: string;
  appId?: string;
  /** the emulator's REST base, for proofs only */
  baseUrl?: string;
  /**
   * The shop account, for the test pair only: a config the builder injects can carry it so the app signs in with no screen.
   * Before any shop other than his, a sign-in form replaces this and the password never sits in a file.
   */
  email?: string;
  password?: string;
}

export const CONFIG_FILE = 'firebase.config.json';

/** Where the builder puts the config: the app's data directory, or an explicit path. */
export const configPaths = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const out: string[] = [];
  if (env.FM_FIREBASE_CONFIG_FILE) out.push(env.FM_FIREBASE_CONFIG_FILE);
  if (env.FM_DATA_DIR) out.push(path.join(env.FM_DATA_DIR, CONFIG_FILE));
  out.push(path.join(os.homedir(), '.fixmanager', CONFIG_FILE));
  // a config shipped INSIDE the installed app (resources/ next to the exe): how a build carries its own Firebase project,
  // so a test build signs in with nothing typed and nothing dropped into the user's home folder.
  const resources = (process as unknown as { resourcesPath?: unknown }).resourcesPath;
  if (typeof resources === 'string' && resources) out.push(path.join(resources, CONFIG_FILE));
  return out;
};

/**
 * The config, or null when it is not there. `FM_FIREBASE_CONFIG` (the JSON itself) wins, then the first readable file.
 * A malformed config throws instead of half-working: a shop that silently does not sync is worse than one that says why.
 */
export function loadFirestoreConfig(env: NodeJS.ProcessEnv = process.env, readFile: (p: string) => string = (p) => fs.readFileSync(p, 'utf8')): FirestoreConfig | null {
  const parse = (raw: string, from: string): FirestoreConfig => {
    let parsed: Partial<FirestoreConfig>;
    try { parsed = JSON.parse(raw) as Partial<FirestoreConfig>; } catch { throw new Error(`Firebase config is not valid JSON (${from})`); }
    if (!parsed.projectId || !parsed.apiKey) throw new Error(`Firebase config is missing projectId or apiKey (${from})`);
    return { projectId: parsed.projectId, apiKey: parsed.apiKey, authDomain: parsed.authDomain, appId: parsed.appId, baseUrl: parsed.baseUrl, email: parsed.email, password: parsed.password };
  };
  if (env.FM_FIREBASE_CONFIG) return parse(env.FM_FIREBASE_CONFIG, 'FM_FIREBASE_CONFIG');
  for (const p of configPaths(env)) {
    try { return parse(readFile(p), p); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;   // not there: keep looking
      throw e;                                                       // there but broken: say so
    }
  }
  return null;
}
