import { AppError } from '../../core/errors';
import { BaseRepository, mapRow, mapRows } from '../../core/database/baseRepository';
import type { Db, DbCapabilities } from '../../core/database/connection';
import { nowIso } from '../../core/utils/dates';
import { assertPiastres } from '../../core/utils/money';
import { buildSearchText, normalizeSearch, queryTokens } from '../../core/utils/search';
import type { ItemKind } from '../../../../shared/types/enums';
import type {
  Category, CreateItemInput, DeviceModel, Item, ItemListParams, ItemSearchParams, ItemSearchResult,
  NewStockMovement, StockAlert, StockMovement, StockStats, ToolListParams, ToolRow, ToolStats, UpdateItemInput,
} from './types';

const CAT_BOOLS = ['isScreen', 'isSystem', 'isActive'] as const;

export class CategoryRepository extends BaseRepository {
  listActive(): Category[] {
    return mapRows<Category>(this.stmt('SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order, name').all(), CAT_BOOLS);
  }
  getById(id: number): Category | undefined {
    const r = this.stmt('SELECT * FROM categories WHERE id = ?').get(id);
    return r ? mapRow<Category>(r, CAT_BOOLS) : undefined;
  }
  create(name: string, isScreen = false): number {
    const max = (this.stmt(`SELECT COALESCE(MAX(sort_order),0) AS m FROM categories WHERE sort_order < 999`).get() as { m: number }).m;
    return Number(this.stmt('INSERT INTO categories (name, is_screen, sort_order) VALUES (?, ?, ?)').run(name.trim(), isScreen ? 1 : 0, max + 10).lastInsertRowid);
  }
  /** Caller must run ItemRepository.rebuildAllSearchText() afterwards (category name is part of search_text). */
  rename(id: number, name: string): boolean {
    return this.stmt('UPDATE categories SET name = ? WHERE id = ?').run(name.trim(), id).changes > 0;
  }
  deactivate(id: number): boolean {
    return this.stmt('UPDATE categories SET is_active = 0 WHERE id = ? AND is_system = 0').run(id).changes > 0;
  }
  existsByName(name: string, exceptId?: number): boolean {
    return !!this.stmt('SELECT 1 FROM categories WHERE lower(name) = lower(?) AND (? IS NULL OR id <> ?)').get(name.trim(), exceptId ?? null, exceptId ?? null);
  }
  countLiveItems(id: number): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM items WHERE category_id = ? AND deleted_at IS NULL').get(id) as { n: number }).n;
  }
}

export class DeviceModelRepository extends BaseRepository {
  /** "A 12" and "a12" resolve to the same row (unique name_norm). */
  findOrCreate(name: string, brand: string | null = null): number {
    this.requireTx('deviceModels.findOrCreate');
    const norm = normalizeSearch(name);
    if (!norm) throw new AppError('VALIDATION_ERROR', 'Empty model name', 422);
    const row = this.stmt('SELECT id FROM device_models WHERE name_norm = ?').get(norm) as { id: number } | undefined;
    if (row) return row.id;
    return Number(this.stmt('INSERT INTO device_models (name, name_norm, brand) VALUES (?, ?, ?)').run(name.trim(), norm, brand).lastInsertRowid);
  }
  resolveMany(names: string[]): number[] {
    return [...new Set(names.map((n) => this.findOrCreate(n)))];
  }
  /** Autocomplete for the "compatible with" field. */
  suggest(q: string, limit = 20): DeviceModel[] {
    const t = normalizeSearch(q);
    return mapRows<DeviceModel>(this.stmt(`SELECT * FROM device_models WHERE name_norm LIKE '%' || ? || '%' ORDER BY name_norm LIMIT ?`).all(t, limit));
  }
  getById(id: number): DeviceModel | undefined {
    const r = this.stmt('SELECT * FROM device_models WHERE id = ?').get(id);
    return r ? mapRow<DeviceModel>(r) : undefined;
  }
  /** Renaming changes search_text of linked items: caller then runs ItemRepository.refreshSearchTextForModel(id). */
  rename(id: number, name: string): void {
    this.requireTx('deviceModels.rename');
    this.stmt('UPDATE device_models SET name = ?, name_norm = ? WHERE id = ?').run(name.trim(), normalizeSearch(name), id);
  }
}

const ITEM_COLUMNS: Record<string, string> = {
  categoryId: 'category_id', kind: 'kind', brand: 'brand', internalCode: 'internal_code', minQuantity: 'min_quantity',
  purchasePrice: 'purchase_price', sellPrice: 'sell_price', condition: 'condition', origin: 'origin',
  screenType: 'screen_type', hasFrame: 'has_frame', notes: 'notes',
  // name/name_norm handled explicitly; quantity is deliberately NOT updatable here.
};

export class ItemRepository extends BaseRepository {
  constructor(db: Db, private readonly caps: Pick<DbCapabilities, 'fts5Trigram'>) { super(db); }

  /**
   * The item a shop owner means when he types a name he already has: same normalised name, same kind, still in the shop.
   * Re-buying «سوكت شحن» must add to one row, never open a second one (28 Dec 2026: two «سوكتات» rows, one from a
   * supplier invoice and one from a cash purchase, because both routes created a new item every time).
   */
  findByNameAndKind(name: string, kind: ItemKind): { id: number; purchasePrice: number } | undefined {
    const r = this.stmt(`SELECT id, purchase_price AS purchasePrice FROM items
                         WHERE name_norm = ? AND kind = ? AND deleted_at IS NULL
                         ORDER BY id LIMIT 1`).get(normalizeSearch(name), kind) as { id: number; purchasePrice: number } | undefined;
    return r;
  }
  create(input: CreateItemInput): number {
    this.requireTx('items.create');
    assertPiastres(input.purchasePrice, 'purchasePrice'); assertPiastres(input.sellPrice, 'sellPrice');
    const now = nowIso();
    const info = this.stmt(`
      INSERT INTO items (name, name_norm, category_id, kind, brand, internal_code, min_quantity, purchase_price, sell_price,
                         condition, origin, screen_type, has_frame, notes, created_at, updated_at)
      VALUES (@name, @nameNorm, @categoryId, @kind, @brand, @internalCode, @minQuantity, @purchasePrice, @sellPrice,
              @condition, @origin, @screenType, @hasFrame, @notes, @now, @now)`).run({
      name: input.name.trim(), nameNorm: normalizeSearch(input.name), categoryId: input.categoryId, kind: input.kind ?? 'part',
      brand: input.brand?.trim() || null, internalCode: input.internalCode?.trim() || null,
      minQuantity: input.minQuantity ?? 1, purchasePrice: input.purchasePrice, sellPrice: input.sellPrice,
      condition: input.condition ?? 'new', origin: input.origin ?? null, screenType: input.screenType ?? null,
      hasFrame: input.hasFrame == null ? null : input.hasFrame ? 1 : 0, notes: input.notes ?? null, now,
    });
    const id = Number(info.lastInsertRowid);
    this.setCompatibleModels(id, input.compatibleModelIds ?? []);
    this.refreshSearchText(id);
    return id;
  }

  update(id: number, patch: UpdateItemInput): boolean {
    this.requireTx('items.update');
    if (patch.purchasePrice !== undefined) assertPiastres(patch.purchasePrice, 'purchasePrice');
    if (patch.sellPrice !== undefined) assertPiastres(patch.sellPrice, 'sellPrice');
    const cols = { ...ITEM_COLUMNS, ...(patch.name !== undefined ? { name: 'name', nameNorm: 'name_norm' } : {}) };
    const changed = this.patchRow('items', id, {
      ...patch,
      name: patch.name?.trim(),
      nameNorm: patch.name !== undefined ? normalizeSearch(patch.name) : undefined,
    }, cols);
    if (patch.compatibleModelIds) this.setCompatibleModels(id, patch.compatibleModelIds);
    if (changed || patch.compatibleModelIds) this.refreshSearchText(id);
    return changed;
  }

  softDelete(id: number): boolean {
    this.requireTx('items.softDelete');
    return this.stmt('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL').run(nowIso(), nowIso(), id).changes > 0;
  }

  getById(id: number, withModels = true): Item | undefined {
    const r = this.stmt(`SELECT i.*, c.name AS category_name FROM items i JOIN categories c ON c.id = i.category_id
                         WHERE i.id = ? AND i.deleted_at IS NULL`).get(id);
    if (!r) return undefined;
    const item = mapRow<Item>(r, ['hasFrame']);
    if (withModels) {
      item.compatibleModels = mapRows<DeviceModel>(this.stmt(`
        SELECT m.* FROM item_compatible_models l JOIN device_models m ON m.id = l.device_model_id
        WHERE l.item_id = ? AND l.deleted_at IS NULL ORDER BY m.name`).all(id));
    }
    return item;
  }

  setCompatibleModels(itemId: number, modelIds: number[]): void {
    this.requireTx('items.setCompatibleModels');
    // The links he removed become tombstones with the time they were removed (the row stays, flagged), so the other device
    // can order them against its own copy instead of seeing them vanish.
    this.stmt('UPDATE item_compatible_models SET deleted_at = ?, updated_at = ? WHERE item_id = ? AND deleted_at IS NULL').run(nowIso(), nowIso(), itemId);
    const ins = this.stmt(`INSERT INTO item_compatible_models (item_id, device_model_id, deleted_at) VALUES (?, ?, NULL)
      ON CONFLICT(item_id, device_model_id) DO UPDATE SET deleted_at = NULL, updated_at = ?`);
    for (const m of modelIds) ins.run(itemId, m, nowIso());
  }

  /** Rebuilds search_text (name + brand + category + code + compatible models) and name_norm. */
  refreshSearchText(id: number): void {
    const row = this.stmt(`SELECT i.name, i.brand, i.internal_code, c.name AS category_name
                           FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?`).get(id) as
      { name: string; brand: string | null; internal_code: string | null; category_name: string } | undefined;
    if (!row) return;
    const models = this.stmt(`SELECT m.name FROM item_compatible_models l JOIN device_models m ON m.id = l.device_model_id
                              WHERE l.item_id = ? AND l.deleted_at IS NULL`).all(id) as Array<{ name: string }>;
    const text = buildSearchText([row.name, row.brand, row.category_name, row.internal_code, ...models.map((m) => m.name)]);
    this.stmt('UPDATE items SET search_text = ?, name_norm = ? WHERE id = ?').run(text, normalizeSearch(row.name), id);
  }
  refreshSearchTextForModel(modelId: number): void {
    const ids = this.stmt('SELECT item_id FROM item_compatible_models WHERE device_model_id = ? AND deleted_at IS NULL').all(modelId) as Array<{ item_id: number }>;
    ids.forEach((r) => this.refreshSearchText(r.item_id));
  }
  /** After category rename, normalisation changes, or an import. */
  rebuildAllSearchText(): number {
    this.requireTx('items.rebuildAllSearchText');
    const ids = this.stmt('SELECT id FROM items').all() as Array<{ id: number }>;
    ids.forEach((r) => this.refreshSearchText(r.id));
    return ids.length;
  }

  // ---- search -------------------------------------------------------------------------------

  /** WHERE fragment + params for a free-text query (AND of tokens, any order, case/space/dash-insensitive). */
  private searchClause(q: string): { sql: string; params: unknown[] } {
    const tokens = queryTokens(q);
    if (!tokens.length) return { sql: '', params: [] };
    const sql: string[] = []; const params: unknown[] = [];
    const long = this.caps.fts5Trigram ? tokens.filter((t) => [...t].length >= 3) : [];
    if (long.length) {   // trigram index handles substrings of >= 3 chars
      sql.push('i.id IN (SELECT rowid FROM items_fts WHERE items_fts MATCH ?)');
      params.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND '));
    }
    for (const t of tokens.filter((t) => !long.includes(t))) {   // LIKE fallback (short tokens, or no FTS5)
      sql.push(`i.search_text LIKE '%' || ? || '%'`); params.push(t);
    }
    return { sql: ' AND ' + sql.join(' AND '), params };
  }

  /** GET /inventory/items/search — relevance first, then most used, then name. */
  search(p: ItemSearchParams): ItemSearchResult[] {
    const { sql, params } = this.searchClause(p.q);
    const whole = normalizeSearch(p.q);
    const rows = this.stmt(`
      SELECT i.id, i.name, i.category_id, c.name AS category_name, i.kind, i.brand, i.internal_code, i.quantity, i.min_quantity,
             i.sell_price, i.purchase_price, i.screen_type, i.has_frame,
             CASE WHEN i.quantity = 0 THEN 'out' WHEN i.quantity <= i.min_quantity THEN 'low' ELSE 'ok' END AS stock_status
      FROM items i JOIN categories c ON c.id = i.category_id
      WHERE i.deleted_at IS NULL
        AND (@categoryId IS NULL OR i.category_id = @categoryId)
        AND (@inStockOnly = 0 OR i.quantity > 0)
        AND (@kinds IS NULL OR i.kind IN (SELECT value FROM json_each(@kinds)))${sql}
      ORDER BY CASE WHEN i.name_norm = @whole THEN 0
                    WHEN i.name_norm LIKE @whole || '%' THEN 1
                    WHEN i.name_norm LIKE '%' || @whole || '%' THEN 2
                    ELSE 3 END,
               i.usage_count DESC, i.name_norm
      LIMIT @limit`).all(
      { categoryId: p.categoryId ?? null, inStockOnly: p.inStockOnly ? 1 : 0, whole, limit: Math.min(p.limit ?? 20, 100),
        kinds: p.kinds?.length ? JSON.stringify(p.kinds) : null },
      ...params,
    );
    const found = mapRows<ItemSearchResult>(rows, ['hasFrame']);
    const models = this.modelsByItem(found.map((i) => i.id));
    for (const it of found) it.compatibleModels = (models.get(it.id) ?? []).map((m) => m.name);
    return found;
  }

  /** Compatible model names per item, for a whole page of items in one query. */
  private modelsByItem(ids: number[]): Map<number, DeviceModel[]> {
    const out = new Map<number, DeviceModel[]>();
    if (!ids.length) return out;
    const rows = this.stmt(`SELECT l.item_id AS itemId, m.* FROM item_compatible_models l JOIN device_models m ON m.id = l.device_model_id
                            WHERE l.deleted_at IS NULL AND l.item_id IN (${ids.map(() => '?').join(',')}) ORDER BY m.name`).all(...ids) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const { itemId, ...rest } = r;
      const m = mapRow<DeviceModel>(rest);
      const arr = out.get(Number(itemId)); if (arr) arr.push(m); else out.set(Number(itemId), [m]);
    }
    return out;
  }

  list(p: ItemListParams): { rows: Item[]; total: number } {
    const { sql, params } = this.searchClause(p.q ?? '');
    const where = `i.deleted_at IS NULL AND (@categoryId IS NULL OR i.category_id = @categoryId)
      AND (@status IS NULL OR (CASE WHEN i.quantity = 0 THEN 'out' WHEN i.quantity <= i.min_quantity THEN 'low' ELSE 'ok' END) = @status)
      AND (@kind IS NULL OR (@kind = 'tools' AND i.kind IN ('tool','consumable')) OR i.kind = @kind)${sql}`;
    const named = { categoryId: p.categoryId ?? null, status: p.stockStatus ?? null, kind: p.kind ?? null };
    const total = (this.stmt(`SELECT COUNT(*) AS n FROM items i WHERE ${where}`).get(named, ...params) as { n: number }).n;
    const rows = this.stmt(`SELECT i.*, c.name AS category_name FROM items i JOIN categories c ON c.id = i.category_id
                            WHERE ${where} ORDER BY i.name_norm LIMIT @limit OFFSET @offset`)
      .all({ ...named, limit: Math.min(p.limit ?? 50, 500), offset: p.offset ?? 0 }, ...params);
    const items = mapRows<Item>(rows, ['hasFrame']);
    const models = this.modelsByItem(items.map((i) => i.id));
    for (const it of items) it.compatibleModels = models.get(it.id) ?? [];
    return { rows: items, total };
  }

  codeTaken(code: string, exceptId?: number): boolean {
    return !!this.stmt('SELECT 1 FROM items WHERE internal_code = ? AND deleted_at IS NULL AND (? IS NULL OR id <> ?)').get(code.trim(), exceptId ?? null, exceptId ?? null);
  }

  distinctBrands(): string[] {
    return (this.stmt('SELECT DISTINCT brand FROM items WHERE deleted_at IS NULL AND brand IS NOT NULL ORDER BY brand').all() as Array<{ brand: string }>).map((r) => r.brand);
  }

  // ---- dashboard numbers (inventory part) ----------------------------------------------------

  getStockStats(): StockStats {
    return mapRow<StockStats>(this.stmt(`
      SELECT COUNT(*)                                                        AS distinct_items,
             COALESCE(SUM(i.quantity), 0)                                    AS total_pieces,
             COALESCE(SUM(i.quantity * i.purchase_price), 0)                 AS inventory_value,
             COALESCE(SUM(i.quantity = 0), 0)                                AS out_of_stock,
             COALESCE(SUM(i.quantity > 0 AND i.quantity <= i.min_quantity), 0) AS low_stock,
             COALESCE(SUM(CASE WHEN c.is_screen = 1 THEN i.quantity END), 0) AS screen_pieces,
             COALESCE(SUM(c.is_screen = 1), 0)                               AS screen_models
      FROM items i JOIN categories c ON c.id = i.category_id
      WHERE i.deleted_at IS NULL AND i.kind = 'part'`).get());
  }

  getStockAlerts(limit = 50): StockAlert[] {
    return mapRows<StockAlert>(this.stmt(`
      SELECT v.item_id, v.name, i.brand, v.quantity, v.min_quantity, v.stock_status FROM v_item_stock_status v JOIN items i ON i.id = v.item_id
      WHERE v.stock_status <> 'ok' AND i.kind = 'part' ORDER BY v.quantity, v.name LIMIT ?`).all(limit));
  }

  // ---- «الأدوات» section (tools + consumables, with where each one came from) -----------------------

  /**
   * The list behind the tools screen: one row per tool/consumable with the source of its LAST purchase — the supplier invoice
   * line it came on (supplier + date), or a cash purchase from outside (date, no supplier). The same item bought from several
   * suppliers keeps one quantity but shows the newest purchase here; every purchase stays on its own invoice.
   */
  toolsList(p: ToolListParams): { rows: ToolRow[]; total: number } {
    const { sql, params } = this.searchClause(p.q);
    const where = `i.deleted_at IS NULL AND i.kind IN ('tool','consumable')
      AND (@type IS NULL
           OR (@type IN ('tool','consumable') AND i.kind = @type)
           OR (@type = 'low' AND i.quantity <= i.min_quantity))${sql}`;
    const named = { type: p.type === 'all' ? null : p.type };
    const total = (this.stmt(`SELECT COUNT(*) AS n FROM items i WHERE ${where}`).get(named, ...params) as { n: number }).n;
    const rows = this.stmt(`
      WITH last_sup AS (
        SELECT p.item_id AS item_id, p.supplier_id, s.name AS supplier_name, p.purchased_at, p.quantity,
               ROW_NUMBER() OVER (PARTITION BY p.item_id ORDER BY p.purchased_at DESC, p.id DESC) AS rn
        FROM supplier_purchases p JOIN suppliers s ON s.id = p.supplier_id
        WHERE p.item_id IS NOT NULL AND p.deleted_at IS NULL),
      last_cash AS (
        SELECT m.item_id AS item_id, m.created_at AS purchased_at, m.change_qty AS quantity,
               ROW_NUMBER() OVER (PARTITION BY m.item_id ORDER BY m.created_at DESC, m.id DESC) AS rn
        FROM stock_movements m WHERE m.reason = 'purchase_receipt' AND m.ref_type IS NULL)
      SELECT i.id, i.name, i.kind, i.brand, i.category_id, c.name AS category_name, i.quantity, i.min_quantity,
             i.purchase_price, i.updated_at,
             ls.supplier_id AS last_supplier_id, ls.supplier_name AS last_supplier_name, ls.purchased_at AS sup_at, ls.quantity AS sup_qty,
             lc.purchased_at AS cash_at, lc.quantity AS cash_qty
      FROM items i JOIN categories c ON c.id = i.category_id
      LEFT JOIN last_sup ls ON ls.item_id = i.id AND ls.rn = 1
      LEFT JOIN last_cash lc ON lc.item_id = i.id AND lc.rn = 1
      WHERE ${where}
      ORDER BY i.name_norm LIMIT @limit OFFSET @offset`).all({ ...named, limit: Math.min(p.limit, 500), offset: p.offset }, ...params) as Array<Record<string, unknown>>;
    return { rows: rows.map((r) => {
      const supAt = r.sup_at as string | null, cashAt = r.cash_at as string | null;
      const fromSupplier = supAt !== null && (cashAt === null || supAt >= cashAt);
      return {
        id: Number(r.id), name: String(r.name), kind: r.kind as ToolRow['kind'], brand: (r.brand as string | null) ?? null,
        categoryId: Number(r.category_id), categoryName: String(r.category_name), quantity: Number(r.quantity),
        minQuantity: Number(r.min_quantity), purchasePrice: Number(r.purchase_price), updatedAt: String(r.updated_at),
        lastSource: fromSupplier ? 'supplier' : cashAt !== null ? 'cash' : null,
        lastSupplierId: fromSupplier ? Number(r.last_supplier_id) : null,
        lastSupplierName: fromSupplier ? (r.last_supplier_name as string) : null,
        lastPurchaseAt: fromSupplier ? supAt : cashAt,
        lastPurchaseQty: fromSupplier ? Number(r.sup_qty) : cashAt !== null ? Math.abs(Number(r.cash_qty)) : null,
      } satisfies ToolRow;
    }), total };
  }

  /** The four counters of the tools screen. Purchases of the month = what was actually spent on tools/consumables since the 1st. */
  toolsStats(monthStart: string): ToolStats {
    const base = `FROM items i WHERE i.deleted_at IS NULL AND i.kind IN ('tool','consumable')`;
    const counts = mapRow<ToolStats>(this.stmt(`
      SELECT COALESCE(SUM(i.kind = 'tool'), 0)       AS tools_count,
             COALESCE(SUM(i.kind = 'consumable'), 0) AS consumables_count,
             COALESCE(SUM(i.quantity <= i.min_quantity), 0) AS running_low,
             COALESCE(SUM(i.quantity = 0), 0)        AS finished,
             COALESCE(SUM(i.quantity), 0)            AS total_pieces,
             COALESCE(SUM(i.quantity * i.purchase_price), 0) AS total_value
      ${base}`).get());
    const spent = (this.stmt(`
      SELECT COALESCE(SUM(p.total_cost), 0) AS n FROM supplier_purchases p
      JOIN items i ON i.id = p.item_id
      WHERE p.deleted_at IS NULL AND i.deleted_at IS NULL AND i.kind IN ('tool','consumable') AND p.purchased_at >= ?`).get(monthStart) as { n: number }).n
      + (this.stmt(`
      SELECT COALESCE(SUM(m.change_qty * COALESCE(m.price_at_time, 0)), 0) AS n FROM stock_movements m
      JOIN items i ON i.id = m.item_id
      WHERE m.reason = 'purchase_receipt' AND m.ref_type IS NULL AND m.change_qty > 0
        AND i.deleted_at IS NULL AND i.kind IN ('tool','consumable') AND m.created_at >= ?`).get(monthStart) as { n: number }).n;
    return { ...counts, monthPurchases: spent };
  }

  /** Value of the tools and consumables the shop holds, at cost. Kept OUT of the stock value (they are not stock). */
  toolsValue(): number {
    return (this.stmt(`SELECT COALESCE(SUM(i.quantity * i.purchase_price), 0) AS n FROM items i
                       WHERE i.deleted_at IS NULL AND i.kind IN ('tool','consumable')`).get() as { n: number }).n;
  }

  /** The default category a new tool/consumable goes into (the seeded «أدوات ومستلزمات», else the last category). */
  toolsCategoryId(): number | null {
    const r = this.stmt(`SELECT id FROM categories WHERE is_active = 1 ORDER BY (name = 'أدوات ومستلزمات') DESC, sort_order DESC LIMIT 1`).get() as { id: number } | undefined;
    return r ? r.id : null;
  }
}

export class StockMovementRepository extends BaseRepository {
  /** Appends to the ledger. items.quantity is updated by trigger; negative stock aborts the transaction. */
  append(m: NewStockMovement): number {
    this.requireTx('stockMovements.append');
    if (!Number.isSafeInteger(m.changeQty) || m.changeQty === 0) throw new AppError('VALIDATION_ERROR', 'changeQty must be a non-zero integer', 422);
    if (m.priceAtTime != null) assertPiastres(m.priceAtTime, 'priceAtTime');
    return Number(this.stmt(`
      INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time, ref_type, ref_id, note, created_at, counted_qty, book_qty)
      VALUES (@itemId, @changeQty, @reason, @priceAtTime, @refType, @refId, @note, @createdAt, @countedQty, @bookQty)`).run({
      itemId: m.itemId, changeQty: m.changeQty, reason: m.reason, priceAtTime: m.priceAtTime ?? null,
      refType: m.refType ?? null, refId: m.refId ?? null, note: m.note ?? null, createdAt: m.createdAt ?? nowIso(),
      countedQty: m.countedQty ?? null, bookQty: m.bookQty ?? null,
    }).lastInsertRowid);
  }
  countByItem(itemId: number): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM stock_movements WHERE item_id = ?').get(itemId) as { n: number }).n;
  }
  listByItem(itemId: number, limit = 100, offset = 0): StockMovement[] {
    return mapRows<StockMovement>(this.stmt('SELECT * FROM stock_movements WHERE item_id = ? ORDER BY id DESC LIMIT ? OFFSET ?').all(itemId, limit, offset));
  }
  listByRef(refType: string, refId: number): StockMovement[] {
    return mapRows<StockMovement>(this.stmt('SELECT * FROM stock_movements WHERE ref_type = ? AND ref_id = ? ORDER BY id').all(refType, refId));
  }
  /** Integrity check: cached items.quantity must equal the ledger sum. Expected result: []. */
  findDrift(): Array<{ itemId: number; cached: number; ledger: number }> {
    return mapRows(this.stmt(`
      SELECT i.id AS item_id, i.quantity AS cached, COALESCE(SUM(m.change_qty), 0) AS ledger
      FROM items i LEFT JOIN stock_movements m ON m.item_id = i.id
      GROUP BY i.id HAVING cached <> ledger`).all());
  }
}
