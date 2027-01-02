import assert from 'node:assert/strict';
import type { ADb } from '../backend/src/core/database/adb';
import { storedFigureMismatches } from '../backend/src/core/sync/presence';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';

class SettingsDb {
  values = new Map<string, string>();
  pending = 0;
  async get<T = unknown>(sql: string, ...args: unknown[]): Promise<T | undefined> {
    if (sql.includes('FROM settings')) {
      const value = this.values.get(String(args[0]));
      return value === undefined ? undefined : { value } as T;
    }
    if (sql.includes('FROM change_log')) return { n: this.pending } as T;
    return undefined;
  }
  // The gate now reads the pending rows themselves (a row that used up its re-sends is not work in flight), so the
  // fake has to answer that query with one row per pending change instead of a count.
  async all<T = unknown>(sql: string): Promise<T[]> {
    if (sql.includes('FROM change_log')) {
      return Array.from({ length: this.pending }, (_, i) => ({ tbl: 'profit_transactions', row_id: i + 1 })) as T[];
    }
    return [];
  }
  async run(): Promise<{ changes: number; lastId: number }> { return { changes: 0, lastId: 0 }; }
  async exec(): Promise<void> {}
  async pragma(): Promise<void> {}
}

const db = new SettingsDb();
const now = Date.parse('2026-12-27T16:00:00.000Z');
db.values.set('sync_presence_peer_at', new Date(now - 20_000).toISOString());
db.values.set('sync_peer_pending', '0');
db.values.set('sync_presence_own_figures', JSON.stringify({ profit: 1200, drawer: 80, stockValue: 500, customerRemaining: 90, supplierDue: 25 }));
db.values.set('sync_presence_peer_figures', JSON.stringify({ profit: 1100, drawer: 80, stockValue: 500, customerRemaining: 90, supplierDue: 25 }));
const mismatches = await storedFigureMismatches(db as unknown as ADb, now);
assert.deepEqual(mismatches, [{ key: 'profit', label: 'الأرباح', own: 1200, peer: 1100 }]);

db.values.set('sync_peer_pending', '1');
assert.deepEqual(await storedFigureMismatches(db as unknown as ADb, now), [], 'peer queued work suppresses mismatch');
db.values.set('sync_peer_pending', '0');
db.pending = 1;
assert.deepEqual(await storedFigureMismatches(db as unknown as ADb, now), [], 'local queued work suppresses mismatch');
db.pending = 0;
db.values.set('sync_presence_peer_at', new Date(now - 181_000).toISOString());
assert.deepEqual(await storedFigureMismatches(db as unknown as ADb, now), [], 'stale peer is offline, never a mismatch');
db.values.set('sync_presence_peer_at', new Date(now - 20_000).toISOString());
db.values.set('sync_presence_peer_figures', '');
assert.deepEqual(await storedFigureMismatches(db as unknown as ADb, now), [], 'older peer without figures does not mismatch');
const figures = { profit: 1200, drawer: 80, stockValue: 500, customerRemaining: 90, supplierDue: 25 };
let patchUrl = '';
let patchBody = '';
const wireFields = {
  figureProfit: { integerValue: '1200' }, figureDrawer: { integerValue: '80' },
  figureStockValue: { integerValue: '500' }, figureCustomerRemaining: { integerValue: '90' }, figureSupplierDue: { integerValue: '25' },
};
const client = createFirestoreClient({ projectId: 'test-project', apiKey: 'test-key', authDomain: 'test.invalid', appId: 'test-app' }, {
  fetchImpl: async (url, init) => {
    if (init?.method === 'PATCH') { patchUrl = url; patchBody = init.body ?? ''; }
    return { ok: true, status: 200, text: async () => JSON.stringify({ name: 'projects/test-project/databases/(default)/documents/shops/test-shop/devices/pc', fields: wireFields }) };
  },
});
client.setShopId('test-shop');
await client.publishDevice('pc', { name: 'pc', at: new Date(now).toISOString(), figures });
assert.match(patchUrl, /\/devices\/pc\?/);
const sent = JSON.parse(patchBody) as { fields: Record<string, unknown> };
for (const key of ['figureProfit', 'figureDrawer', 'figureStockValue', 'figureCustomerRemaining', 'figureSupplierDue']) assert.ok(key in sent.fields);
assert.deepEqual((await client.deviceInfo('pc'))?.figures, figures);
console.log('PASS heartbeat serializes and reads the five aggregate figures on the existing device document');
console.log('PASS aggregate mismatch requires complete figures, a fresh peer, and empty local and peer queues');
