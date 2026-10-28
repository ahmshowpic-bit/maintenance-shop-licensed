export type Reward = 'add' | 'receive' | 'ready' | 'deliver' | 'money';

/** Higher wins when several things are saved at once (e.g. a payment and the delivery in the same click). */
export const REWARD_PRIORITY: Record<Reward, number> = { add: 1, money: 2, ready: 3, receive: 4, deliver: 5 };

const has = (b: unknown, k: string, v: string): boolean => typeof b === 'object' && b !== null && (b as Record<string, unknown>)[k] === v;

/**
 * Decides which reward sound a successful save deserves, from what was saved. Edits, deletes and plain reads stay silent.
 * (receive = a new device taken in · deliver = handed back to the customer · ready = repaired · money = a payment in/out · add = anything new)
 */
export function classify(method: string, url: string, body: unknown): Reward | null {
  if (method !== 'POST' && method !== 'PATCH') return null;
  const path = url.split('?')[0] ?? '';
  if (method === 'POST') {
    if (/^\/repairs$/.test(path)) return 'receive';
    if (/^\/repairs\/\d+\/payments$/.test(path)) return 'money';
    if (/^\/suppliers\/\d+\/payments$/.test(path)) return 'money';
    if (path === '/treasury/capital/deposit') return 'money';
    if (/^\/repairs\/\d+\/parts$/.test(path)) return 'add';
    if (/^\/(customers|suppliers)$/.test(path)) return 'add';
    if (/^\/suppliers\/\d+\/(purchases|invoices)$/.test(path)) return 'add';
    if (/^\/inventory\/(items|categories)$/.test(path)) return 'add';
    if (/^\/inventory\/items\/\d+\/purchase$/.test(path)) return 'add';
    return null;
  }
  if (/^\/repairs\/\d+\/status$/.test(path)) {
    if (has(body, 'status', 'delivered')) return 'deliver';
    if (has(body, 'status', 'ready')) return 'ready';
  }
  return null;
}
