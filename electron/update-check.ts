/**
 * "Is there a newer version?" — pure logic (no Electron imports, so it is unit-testable).
 *
 * Every build publishes the installer to the PUBLIC store repo as a release tagged `repair-vX.Y.Z` (see .github/workflows/build-windows.yml).
 * The same repo also carries the Android apps' releases, so we list the releases, keep only the `repair-v…` ones and take the highest version.
 * The release text (body) is what the owner wrote in release-notes.md for that build: it is shown to the user as "what's new".
 */
export const STORE_REPO = 'ahmshowpic-bit/AHMED-STORE';
export const RELEASES_URL = `https://api.github.com/repos/${STORE_REPO}/releases?per_page=30`;
const TAG = /^repair-v(\d+)\.(\d+)\.(\d+)$/;
export const INSTALLER = 'AhmedPro-Repair-Setup.exe';
const DOWNLOAD_PREFIX = `https://github.com/${STORE_REPO}/releases/`;
const MIN_INSTALLER_BYTES = 5 * 1024 * 1024;       // a real Electron installer is far bigger than this
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

export type UpdateInfo = {
  version: string;               // "0.5.5"
  notes: string;                 // release text as written (plain / light markdown), capped
  publishedAt: string | null;
  downloadUrl: string;           // the installer itself, else the release page — always on github.com/<store repo>/releases/
  installer: { url: string; size: number; sha256: string | null } | null;   // set only when downloadUrl really is the checked installer: the app may then download and run it by itself
};

export function parseVersion(s: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** >0 when a is newer than b. */
export function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** The newest published `repair-v…` release when it is newer than `current`; otherwise null. Anything unexpected in the answer is ignored. */
export function pickUpdate(releases: unknown, current: string): UpdateInfo | null {
  const cur = parseVersion(current);
  if (!cur || !Array.isArray(releases)) return null;
  let best: { v: [number, number, number]; r: Record<string, unknown>; tag: string } | null = null;
  for (const r of releases) {
    if (!isObj(r) || r.draft === true || r.prerelease === true || typeof r.tag_name !== 'string') continue;
    const m = TAG.exec(r.tag_name);
    if (!m) continue;
    const v: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!best || compareVersions(v, best.v) > 0) best = { v, r, tag: r.tag_name };
  }
  if (!best || compareVersions(best.v, cur) <= 0) return null;

  let downloadUrl = `${DOWNLOAD_PREFIX}tag/${best.tag}`;
  let installer: UpdateInfo['installer'] = null;
  const assets = best.r.assets;
  if (Array.isArray(assets)) {
    for (const a of assets) {
      if (!isObj(a) || a.name !== INSTALLER || typeof a.browser_download_url !== 'string') continue;
      // The link must be exactly this release's installer on the store repo, and the file must have a plausible size.
      if (a.browser_download_url !== `${DOWNLOAD_PREFIX}download/${best.tag}/${INSTALLER}`) continue;
      if (typeof a.size !== 'number' || a.size < MIN_INSTALLER_BYTES || a.size > MAX_INSTALLER_BYTES) continue;
      downloadUrl = a.browser_download_url;
      const m = typeof a.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(a.digest) : null;   // GitHub publishes each asset's checksum
      installer = { url: a.browser_download_url, size: a.size, sha256: m ? m[1]!.toLowerCase() : null };
      break;
    }
  }
  return {
    version: best.v.join('.'),
    notes: typeof best.r.body === 'string' ? best.r.body.slice(0, 4000) : '',
    publishedAt: typeof best.r.published_at === 'string' ? best.r.published_at : null,
    downloadUrl,
    installer,
  };
}
