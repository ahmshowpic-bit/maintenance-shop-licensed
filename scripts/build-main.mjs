// Bundles electron/main.ts + preload.ts (and the whole backend) into out/*.cjs and copies the SQL migrations next to them.
import { build } from 'esbuild';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
// runtime dependencies stay as real node_modules (native sqlite must not be bundled); electron-builder ships them
const external = ['electron', ...Object.keys(pkg.dependencies ?? {})];

fs.rmSync('out', { recursive: true, force: true });
await build({
  entryPoints: { main: 'electron/main.ts', preload: 'electron/preload.ts', 'activation-preload': 'electron/activation-preload.ts' },
  outdir: 'out', outExtension: { '.js': '.cjs' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: false, external, logLevel: 'info',
});
fs.cpSync('backend/src/migrations', 'out/migrations', { recursive: true });
fs.copyFileSync('electron/activation.html', 'out/activation.html');
console.log('main process built -> out/');
