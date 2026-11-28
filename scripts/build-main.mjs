// Bundles electron/main.ts + preload.ts (and the whole backend) into out/*.cjs and copies the SQL migrations next to them.
//
// Hardening step (after esbuild, before anything else touches out/): the three Node-context bundles
// (main.cjs, preload.cjs, activation-preload.cjs) are obfuscated with javascript-obfuscator. This is
// deterrence against casual/manual tampering of the packaged app, not a cryptographic guarantee — see
// docs/HARDENING.md. frontend/dist (the renderer, loaded under a strict CSP with no 'unsafe-eval') is
// deliberately left to Vite's normal minification only; none of the license logic lives there anyway.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import JavaScriptObfuscator from 'javascript-obfuscator';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
// runtime dependencies stay as real node_modules (native sqlite must not be bundled); electron-builder ships them
const external = ['electron', ...Object.keys(pkg.dependencies ?? {})];

// Google Drive backup: the OAuth client SECRET is never in the repo. It is read here, at build time, from (first match):
//   1. env FIXMANAGER_GOOGLE_CLIENT_SECRET            (GitHub Actions: repo secret of the same name, see .github/workflows/build-windows.yml)
//   2. the JSON file named by env FIXMANAGER_SECRETS_FILE, or ../fixmanager-secrets/google-oauth.json  ({ "clientSecret": "..." }) OUTSIDE the repo folder
// Not found = the build still works, with the Drive backup switched off (the program says so on the connect call).
function readGoogleSecret() {
  if (process.env.FIXMANAGER_GOOGLE_CLIENT_SECRET) return process.env.FIXMANAGER_GOOGLE_CLIENT_SECRET.trim();
  const file = process.env.FIXMANAGER_SECRETS_FILE ?? path.resolve('..', 'fixmanager-secrets', 'google-oauth.json');
  try { return String(JSON.parse(fs.readFileSync(file, 'utf8')).clientSecret ?? '').trim(); } catch { return ''; }
}
const googleSecret = readGoogleSecret();
console.log(googleSecret ? 'google drive backup: client secret found (backup ENABLED in this build)' : 'google drive backup: no client secret found (backup DISABLED in this build)');

fs.rmSync('out', { recursive: true, force: true });
await build({
  entryPoints: { main: 'electron/main.ts', preload: 'electron/preload.ts', 'activation-preload': 'electron/activation-preload.ts' },
  outdir: 'out', outExtension: { '.js': '.cjs' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: false, external, logLevel: 'info',
  define: { __GOOGLE_CLIENT_SECRET__: JSON.stringify(googleSecret) },
});

// Obfuscate main.cjs ONLY — not the preloads. Two reasons:
//  1. All the real value (license verification, device id, DB keying, the API itself) lives in main.cjs,
//     which bundles the whole backend. The two preloads are a few lines each that just forward fixed IPC
//     calls (contextBridge.exposeInMainWorld) — there is no secret logic in them worth protecting.
//  2. In practice, obfuscating those tiny preload bundles broke them at runtime inside Electron's sandboxed
//     preload context (confirmed on a real Windows build: the activation window loaded completely blank,
//     because window.activation was never exposed). Preload scripts are tiny and run in a more restricted
//     V8 context than the main process, so transforms like control-flow flattening and dead-code injection
//     — safe and well-tested on larger files like main.cjs — produced broken output on these few-line files.
//     `node --check` only validates syntax, not runtime behavior under Electron's sandbox, which is exactly
//     the gap that let this slip through; see docs/HARDENING.md for the full note on this.
// selfDefending/debugProtection stay off regardless: they rely on eval/new Function, they make Electron's
// own crash/error reporting much harder to read, and they are known to misbehave inside some CI sandboxes
// (GitHub Actions' windows-latest runner included) in ways that are hard to diagnose remotely. Control
// flow flattening + dead code injection + an encoded string array already give real deterrence on main.cjs.
const OBFUSCATED_FILES = ['main.cjs'];   // main only; the tiny preloads must stay un-obfuscated (see note above)
const obfuscatorOptions = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.4,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.75,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,       // must stay false: esbuild's CJS output relies on the real names
                              // `exports`/`module`/`require` (e.g. `Object.defineProperty(exports, ...)`);
                              // renaming globals here breaks CommonJS interop and Node would fail to load the file.
  selfDefending: false,       // relies on eval/new Function; also fights source maps/crash reports for no real gain here
  debugProtection: false,     // same reasoning: anti-debugging theater that breaks diagnosability more than it stops anyone
  disableConsoleOutput: false, // keep our own log() calls (electron/main.ts writes to app.log) working normally
  target: 'node',
};

for (const file of OBFUSCATED_FILES) {
  const full = path.join('out', file);
  const source = fs.readFileSync(full, 'utf8');
  const obfuscated = JavaScriptObfuscator.obfuscate(source, obfuscatorOptions).getObfuscatedCode();
  fs.writeFileSync(full, obfuscated);
  console.log(`obfuscated -> ${full}`);
}

fs.cpSync('backend/src/migrations', 'out/migrations', { recursive: true });
fs.copyFileSync('electron/activation.html', 'out/activation.html');
console.log('main process built -> out/');
