#!/usr/bin/env node
// Refuse to publish a version the owner has already seen, or an older one.
//
// The night of 29–30 December shipped 0.5.250, 0.5.253, 0.5.255, 0.5.258 and 1.0.145 … 1.0.150, with one
// build superseded inside the hour and two cancelled mid-flight. A lower number must never become visible:
// the in-app update only moves forward, so a mistake here is invisible to the person it hurts.
//
// Usage:
//   node scripts/store-guard.mjs --android 1.0.151        # compares with the live version.json
//   node scripts/store-guard.mjs --windows 0.5.259        # compares with the newest repair-v* release in the store repo
//   node scripts/store-guard.mjs --android 1.0.151 --windows 0.5.259
//
// Exit 0 when every candidate is strictly newer than what the store serves, 1 otherwise.
// No dependencies: plain fetch, so it runs anywhere node does.
const STORE = 'ahmshowpic-bit/store';
const VERSION_JSON = 'https://ahmshowpic-bit.github.io/store/version.json';

const args = process.argv.slice(2);
const valueOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
};
const cmp = (a, b) => {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
};

let bad = 0;

const android = valueOf('--android');
if (android) {
  const res = await fetch(`${VERSION_JSON}?cb=${Date.now()}`, { headers: { 'cache-control': 'no-cache' } });
  if (!res.ok) { console.error(`store-guard: could not read ${VERSION_JSON} (${res.status}); refusing to guess`); bad += 1; }
  else {
    const live = await res.json();
    const c = cmp(android, live.versionName);
    if (c <= 0) { console.error(`store-guard: android ${android} is not newer than the live ${live.versionName} (${live.versionCode}); refusing`); bad += 1; }
    else console.log(`store-guard: android ${android} > live ${live.versionName} (${live.versionCode}) — ok`);
  }
}

const windows = valueOf('--windows');
if (windows) {
  // The store repo is public: read its tags without a token.
  const out = await new Promise((resolve) => {
    import('node:child_process').then(({ execFile }) => {
      execFile('git', ['ls-remote', '--tags', `https://github.com/${STORE}.git`, 'repair-v*'], (e, stdout) => {
        resolve(e ? '' : String(stdout));
      });
    });
  });
  const versions = out.split('\n')
    .map((l) => /refs\/tags\/repair-v(\d+\.\d+\.\d+)$/.exec(l.trim()))
    .filter(Boolean).map((m) => m[1]);
  if (!versions.length) { console.error('store-guard: could not list the store releases; refusing to guess'); bad += 1; }
  else {
    const live = versions.sort(cmp).at(-1);
    const c = cmp(windows, live);
    if (c <= 0) { console.error(`store-guard: windows ${windows} is not newer than the live ${live}; refusing`); bad += 1; }
    else console.log(`store-guard: windows ${windows} > live ${live} — ok`);
  }
}

if (!android && !windows) { console.error('store-guard: pass --android X.Y.Z and/or --windows X.Y.Z'); process.exit(1); }
process.exit(bad ? 1 : 0);
