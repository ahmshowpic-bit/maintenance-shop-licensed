#!/usr/bin/env node
/**
 * The release gate that 0.5.230 needed and did not have.
 *
 * 0.5.230 shipped a sync worker that existed, was marked unpacked, and whose bytes matched the archive — and that threw
 * `Cannot find module 'express'` the moment it loaded on the owner's machine, because it was started from
 * `resources/app.asar.unpacked/out/`, where only the native sqlite package lives. Every check said PASS; the shop had no
 * sync at all. So the check is not "the file is there". It is: every package the built worker requires at top level must
 * be reachable from the exact directory the app starts that worker from.
 *
 * Where that directory is, is not repeated here: it is imported from the app's own rule (out/worker-path.cjs, built from
 * electron/workerPath.ts), so this gate cannot drift away from the program it checks.
 *
 * Usage:
 *   node scripts/packaged-worker-proof.cjs                      # the last packaged build in release/
 *   node scripts/packaged-worker-proof.cjs --resources DIR      # any app.asar + app.asar.unpacked pair
 *   node scripts/packaged-worker-proof.cjs --self-test          # prove the gate still catches the 0.5.230 layout
 */
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');

const root = process.cwd();
const outDir = path.join(root, 'out');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

let failures = 0;
const fail = (message) => { failures += 1; console.error(`FAIL ${message}`); };
const pass = (message) => console.log(`PASS ${message}`);

/** The app's own rule for where a worker starts from (built from electron/workerPath.ts). */
function workerRule() {
  const file = path.join(outDir, 'worker-path.cjs');
  if (!fs.existsSync(file)) {
    console.error(`The build is missing ${path.relative(root, file)}. Run "npm run build:main" first: this gate checks the built app, not the source.`);
    process.exit(2);
  }
  return require(file);
}

/** The rule 0.5.230 shipped with, kept only so --self-test can prove the gate would have failed it. */
const legacyRule = {
  syncWorkerFile: (dir, name) => path.join(dir, name).replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`),
  backupWorkerFile: (dir, name) => path.join(dir, name).replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`),
};

// ---- a minimal asar reader: the archive's file table, with each entry's unpacked flag ----------------------------------
function readAsar(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    // asar header: [uint32 4][uint32 pickle payload size][uint32 payload size][uint32 json length][json]
    const head = Buffer.alloc(20);
    fs.readSync(fd, head, 0, 20, 0);
    const pickleSize = head.readUInt32LE(4);
    const jsonSize = head.readUInt32LE(12);
    const json = Buffer.alloc(jsonSize);
    fs.readSync(fd, json, 0, jsonSize, 16);
    const tree = JSON.parse(json.toString('utf8'));
    const dataStart = 8 + pickleSize;
    const files = new Map();          // 'node_modules/express/package.json' -> { size, offset, unpacked }
    const walk = (node, prefix) => {
      for (const [name, entry] of Object.entries(node.files ?? {})) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (entry.files) walk(entry, rel);
        else files.set(rel, { size: Number(entry.size ?? 0), offset: entry.offset !== undefined ? Number(entry.offset) : null, unpacked: entry.unpacked === true });
      }
    };
    walk(tree, '');
    return {
      has: (rel) => files.has(rel),
      entry: (rel) => files.get(rel),
      read: (rel) => {
        const e = files.get(rel);
        if (!e || e.offset === null) return null;      // an unpacked entry keeps its bytes beside the archive
        const buf = Buffer.alloc(e.size);
        fs.readSync(fd, buf, 0, e.size, dataStart + e.offset);
        return buf.toString('utf8');
      },
    };
  } finally { fs.closeSync(fd); }
}

/** Every top-level `require("name")` in a bundle, in the order the file runs them. */
function topLevelRequires(source) {
  const names = [];
  const re = /require\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    const name = m[1];
    if (name.startsWith('.') || name.startsWith('/') || name.startsWith('node:')) continue;
    if (builtinModules.includes(name)) continue;
    const pkgName = name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0];
    if (!names.includes(pkgName)) names.push(pkgName);
  }
  return names;
}

/** Is `pkgName` reachable by Node's resolution from where the worker runs? An archive directory answers from its table. */
function reachable(from, pkgName, asar) {
  if (from.kind === 'archive') {
    const parts = from.rel.split('/').slice(0, -1);          // the worker's directory inside the archive
    for (let i = parts.length; i >= 0; i--) {
      const base = parts.slice(0, i).join('/');
      const candidate = `${base ? `${base}/` : ''}node_modules/${pkgName}/package.json`;
      if (asar.has(candidate)) return candidate;
    }
    return null;
  }
  let dir = from.abs;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', pkgName, 'package.json');
    if (fs.existsSync(candidate)) return candidate;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function checkWorker({ name, from, asar, unpackedRoot }) {
  let source = null;
  if (from.kind === 'archive') {
    const entry = asar.entry(from.rel);
    if (!entry) return fail(`${name}: not inside the archive at ${from.rel} — the app starts it from there`);
    // An asarUnpack entry stays listed in the archive while its bytes live beside it; Electron maps the read. Both are
    // fine, and both are checked the same way: what matters is the directory the worker's requires resolve from.
    source = asar.read(from.rel) ?? (fs.existsSync(path.join(unpackedRoot, from.rel)) ? fs.readFileSync(path.join(unpackedRoot, from.rel), 'utf8') : null);
    if (!source) return fail(`${name}: listed in the archive at ${from.rel} but its bytes are nowhere`);
    pass(`${name}: started from inside app.asar at ${from.rel}${entry.unpacked ? ' (unpacked entry, read through the archive path)' : ''}`);
  } else {
    const abs = path.join(unpackedRoot, from.rel);
    if (!fs.existsSync(abs)) return fail(`${name}: not unpacked at ${from.rel} — the app starts it from there`);
    source = fs.readFileSync(abs, 'utf8');
    pass(`${name}: started from app.asar.unpacked at ${from.rel}`);
  }
  const wanted = topLevelRequires(source);
  if (!wanted.length) return fail(`${name}: no external requires found — the gate cannot be checking what it thinks`);
  const where = from.kind === 'archive' ? 'app.asar' : 'app.asar.unpacked';
  for (const dep of wanted) {
    const hit = reachable(from, dep, asar);
    if (hit) pass(`${name}: require("${dep}") resolves from ${where} → ${hit}`);
    else fail(`${name}: require("${dep}") CANNOT resolve from where the app starts it (${where}, ${from.rel}). This is the 0.5.230 failure: the worker loads and throws on its first require.`);
  }
}

function resolveResources(explicit) {
  if (explicit) return path.resolve(explicit);
  const candidates = [
    path.join(root, 'release', 'win-unpacked', 'resources'),
    path.join(root, 'release', 'linux-unpacked', 'resources'),
    path.join(root, 'release', 'mac', 'FixManager.app', 'Contents', 'Resources'),
  ];
  for (const dir of candidates) if (fs.existsSync(path.join(dir, 'app.asar'))) return dir;
  return null;
}

function runChecks(rule, resources, { label }) {
  const asarPath = path.join(resources, 'app.asar');
  const unpackedRoot = `${asarPath}.unpacked`;
  const asar = readAsar(asarPath);
  console.log(`Checking ${asarPath} with ${label}\n`);

  // main.cjs runs from <app.asar>/out, so that is the directory the rule is applied to.
  const appDir = path.join(asarPath, 'out');
  const toFrom = (absPath) => {
    const insideArchive = absPath === asarPath || absPath.startsWith(`${asarPath}${path.sep}`);
    if (insideArchive) return { kind: 'archive', rel: path.relative(asarPath, absPath).split(path.sep).join('/') };
    return { kind: 'unpacked', rel: path.relative(unpackedRoot, absPath).split(path.sep).join('/'), abs: absPath };
  };
  checkWorker({ name: 'sync-worker.cjs', from: toFrom(rule.syncWorkerFile(appDir, 'sync-worker.cjs')), asar, unpackedRoot });
  checkWorker({ name: 'backup-worker.cjs', from: toFrom(rule.backupWorkerFile(appDir, 'backup-worker.cjs')), asar, unpackedRoot });

  // node_modules has to be where the sync worker can see it, or nothing above can resolve.
  const runtimeDeps = Object.keys(pkg.dependencies ?? {}).filter((d) => d !== 'better-sqlite3-multiple-ciphers');
  const missingAtRoot = runtimeDeps.filter((d) => !asar.has(`node_modules/${d}/package.json`));
  if (missingAtRoot.length === 0) pass(`app.asar carries node_modules (${runtimeDeps.length} runtime packages checked)`);
  else fail(`app.asar is missing runtime packages at node_modules/: ${missingAtRoot.join(', ')}`);

  // asarUnpack must still lift the native module out: a worker that cannot load it is dead.
  const native = 'better-sqlite3-multiple-ciphers';
  if (fs.existsSync(path.join(unpackedRoot, 'node_modules', native, 'package.json'))) pass(`the native package is unpacked where both workers can load it: ${native}`);
  else fail(`the native package is NOT unpacked at app.asar.unpacked/node_modules/${native}`);
}

function main() {
  const args = process.argv.slice(2);
  const explicit = args.includes('--resources') ? args[args.indexOf('--resources') + 1] : null;
  const rule = workerRule();
  const resources = resolveResources(explicit);
  if (!resources || !fs.existsSync(path.join(resources, 'app.asar'))) {
    console.error('No packaged app found. Build one (npm run dist) or pass --resources <dir containing app.asar>.');
    process.exit(2);
  }

  if (args.includes('--self-test')) {
    // The gate's own check: the layout that broke 0.5.230 must fail it, or the gate is decoration.
    const before = failures;
    runChecks(legacyRule, resources, { label: 'the 0.5.230 worker rule (self-test)' });
    const caught = failures - before;
    console.log('');
    if (caught > 0) {
      console.log(`PASS the gate catches the 0.5.230 layout (${caught} unresolved require${caught === 1 ? '' : 's'})`);
      process.exit(0);
    }
    console.error('FAIL the gate did NOT catch the 0.5.230 layout: it would have let that build ship');
    process.exit(1);
  }

  runChecks(rule, resources, { label: "the app's own worker rule" });
  console.log('');
  if (failures) {
    console.error(`The packaged workers cannot all load (${failures} problem${failures === 1 ? '' : 's'}). This build must not be published.`);
    process.exit(1);
  }
  console.log('Every top-level require of every packaged worker resolves from where the app starts it.');
}

main();
