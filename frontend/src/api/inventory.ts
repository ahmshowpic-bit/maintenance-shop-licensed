import type {
  AdjustStockBody, CashPurchaseBody, Category, CreateInventoryItem, DeviceModel, InventoryItem, ItemListQuery, ItemSearchQuery,
  ItemSearchResult, PurchaseFromCapitalBody, StockAlert, StockMovementRow, StockStats, ToolListQuery, ToolRow, ToolStats, UpdateInventoryItem,
} from '@shared/types/inventory';
import { fundField } from '@/modules/treasury/lib/drawerFunding';
import { request } from './client';

const items = '/inventory/items';
/** Axios would send an array param as `kinds[]=part&kinds[]=consumable`; the API takes the comma form `kinds=part,consumable`. */
const searchParams = (q: ItemSearchQuery): Record<string, unknown> => {
  const { kinds, ...rest } = q;
  return kinds && kinds.length > 0 ? { ...rest, kinds: kinds.join(',') } : rest;
};
export const inventoryApi = {
  // used by the repairs part picker — keep these two signatures
  searchItems: async (q: ItemSearchQuery) => (await request<ItemSearchResult[]>({ method: 'GET', url: `${items}/search`, params: searchParams(q) })).data,
  categories: async () => (await request<Category[]>({ method: 'GET', url: '/inventory/categories' })).data,

  async list(q: ItemListQuery) {
    const r = await request<InventoryItem[]>({ method: 'GET', url: items, params: q });
    return { rows: r.data, total: r.meta.total ?? 0, page: r.meta.page ?? 1, pageSize: r.meta.pageSize ?? q.pageSize ?? 25 };
  },
  get: async (id: number) => (await request<InventoryItem>({ method: 'GET', url: `${items}/${id}` })).data,
  create: async (body: CreateInventoryItem) => (await request<InventoryItem>({ method: 'POST', url: items, data: body })).data,
  update: async (id: number, body: UpdateInventoryItem) => (await request<InventoryItem>({ method: 'PATCH', url: `${items}/${id}`, data: body })).data,
  remove: async (id: number) => { await request({ method: 'DELETE', url: `${items}/${id}` }); },
  adjust: async (id: number, body: AdjustStockBody) => (await request<InventoryItem>({ method: 'POST', url: `${items}/${id}/adjust`, data: body })).data,
  purchase: async (id: number, body: PurchaseFromCapitalBody) => (await request<InventoryItem>({ method: 'POST', url: `${items}/${id}/purchase`, data: { ...body, ...fundField() } })).data,
  async movements(id: number, page: number, pageSize = 20) {
    const r = await request<StockMovementRow[]>({ method: 'GET', url: `${items}/${id}/movements`, params: { page, pageSize } });
    return { rows: r.data, total: r.meta.total ?? 0 };
  },

  // ---- «الأدوات» section: tools + consumables, kept out of the stock figures ------------------------
  async tools(q: ToolListQuery) {
    const r = await request<ToolRow[]>({ method: 'GET', url: '/inventory/tools', params: q });
    return { rows: r.data, total: r.meta.total ?? 0, page: r.meta.page ?? 1, pageSize: r.meta.pageSize ?? q.pageSize ?? 25 };
  },
  toolsStats: async () => (await request<ToolStats>({ method: 'GET', url: '/inventory/tools/stats' })).data,
  /** A tool or consumable bought from outside the suppliers, paid out of the drawer. */
  cashPurchase: async (body: CashPurchaseBody) => (await request<InventoryItem>({ method: 'POST', url: '/inventory/tools/cash', data: { ...body, ...fundField() } })).data,

  stats: async () => (await request<StockStats>({ method: 'GET', url: '/inventory/stats' })).data,
  alerts: async () => (await request<StockAlert[]>({ method: 'GET', url: '/inventory/alerts' })).data,
  brands: async () => (await request<string[]>({ method: 'GET', url: '/inventory/brands' })).data,
  models: async (q: string) => (await request<DeviceModel[]>({ method: 'GET', url: '/inventory/models', params: { q, limit: 12 } })).data,

  createCategory: async (name: string, isScreen: boolean) => (await request<Category>({ method: 'POST', url: '/inventory/categories', data: { name, isScreen } })).data,
  renameCategory: async (id: number, name: string) => (await request<Category>({ method: 'PATCH', url: `/inventory/categories/${id}`, data: { name } })).data,
  removeCategory: async (id: number) => { await request({ method: 'DELETE', url: `/inventory/categories/${id}` }); },
};

/** Every out-of-stock and low-stock item (the list endpoint caps a page at 200, so this walks the pages). Used by the shortages report. */
export async function fetchAllShortages(): Promise<InventoryItem[]> {
  const all: InventoryItem[] = [];
  for (const status of ['out', 'low'] as const) {
    for (let page = 1; page <= 50; page++) {
      const r = await inventoryApi.list({ status, page, pageSize: 200 });
      all.push(...r.rows);
      if (r.rows.length === 0 || page * 200 >= r.total) break;
    }
  }
  return all;
}
