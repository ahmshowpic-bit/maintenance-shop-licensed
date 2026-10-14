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

fs.rmSync('out', { recursive: true, force: true });
await build({
  entryPoints: { main: 'electron/main.ts', preload: 'electron/preload.ts', 'activation-preload': 'electron/activation-preload.ts' },
  outdir: 'out', outExtension: { '.js': '.cjs' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: false, external, logLevel: 'info',
});

// Obfuscate the Node-context bundles only (main process + preloads). These run outside the renderer's
// CSP, so selfDefending/debugProtection (which rely on eval/new Function) would be *safe* to use here,
// but are still left off on purpose: they are mainly anti-debugging theater, they make Electron's own
// crash/error reporting much harder to read, and they are known to misbehave inside some CI sandboxes
// (GitHub Actions' windows-latest runner included) in ways that are hard to diagnose remotely. Control
// flow flattening + dead code injection + an encoded string array already give real deterrence.
const OBFUSCATED_FILES = ['main.cjs', 'preload.cjs', 'activation-preload.cjs'];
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
