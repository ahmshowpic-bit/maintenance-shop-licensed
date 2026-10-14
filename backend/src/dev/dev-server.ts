/**
 * DEV ONLY. Boots the real backend (encrypted SQLite + all routers) on a fixed port with demo data, so the frontend can
 * be developed in a normal browser before Electron exists. The production entry point is electron/main.ts (next steps):
 * it uses a random port, a random token and the DPAPI-protected key instead of the plain key file used here.
 *
 *   npm run dev:api      env: PORT=4000  DEV_DATA_DIR=.devdata  SEED=demo|items|none  DEV_TOKEN=…  DEV_ORIGINS=a,b
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../app';
import { buildContainer } from '../container';
import { openDatabase } from '../core/database/connection';
import { migrate } from '../core/database/migrator';
import { sessionTokenGuard } from '../core/middleware/auth';
import { seedItems, seedRepairs } from './seed';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4000);
const dataDir = path.resolve(process.env.DEV_DATA_DIR ?? path.join(process.cwd(), '.devdata'));
const token = process.env.DEV_TOKEN ?? 'dev-session-token-0123456789';
const seed = (process.env.SEED ?? 'demo') as 'demo' | 'items' | 'none';
const origins = ['http://localhost:5173', 'http://127.0.0.1:5173', ...(process.env.DEV_ORIGINS?.split(',').filter(Boolean) ?? [])];

fs.mkdirSync(dataDir, { recursive: true });
const keyFile = path.join(dataDir, 'dev.key');           // DEV ONLY: production keeps the key DPAPI-encrypted (safeStorage)
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'));
const key = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');

const database = openDatabase({ path: path.join(dataDir, 'shop.db'), key });
migrate({ db: database.db, dir: path.join(here, '../migrations'), capabilities: database.capabilities });
const c = buildContainer({ db: database.db, capabilities: database.capabilities, backup: { dbPath: path.join(dataDir, 'shop.db'), dir: path.join(dataDir, 'backups'), key } });

if ((database.db.prepare('SELECT COUNT(*) n FROM items').get() as { n: number }).n === 0 && seed !== 'none') {
  seedItems(c, database.db, database.capabilities);
  if (seed === 'demo') seedRepairs(c);
  console.log(`seeded (${seed})`);
}

const app = createApp({
  routers: c.routers, corsOrigins: origins, guards: [sessionTokenGuard(token)],
  logger: { error: (o, m) => console.error(m ?? 'error', o) },
});
const server = app.listen(port, '127.0.0.1', () => console.log(`READY http://127.0.0.1:${port}/api  (token: ${token})`));
const stop = () => { server.close(); database.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
