// Run: npx tsx tests/forecast_smoke.ts — the forecast engine (pure maths, no database).
import assert from 'node:assert/strict';
import { buildForecast, confidenceOf, slope, weightedLevel, type AdviceFacts, type ForecastRows } from '../backend/src/modules/reports/forecast';

let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };
const facts: AdviceFacts = { outstanding: 0, topDebtor: null, readyDevices: { count: 0, oldestDays: null }, shortItems: [] };
const none = (): ForecastRows => ({ received: [], delivered: [], payments: [], sales: [], profit: [] });
// noon Cairo on the 15th of a 30-day month: day 15 of 30 → exactly half way
const now = new Date('2026-11-15T10:00:00Z');
const keys = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
const at = (key: string, day: number): string => `${key}-${String(day).padStart(2, '0')}T10:00:00.000Z`;

/** `profits[i]` of profit, one device and one payment and one invoice (sales 2×profit, parts cost = profit) in keys[i], on `day`. */
function history(profits: number[], day = 5): ForecastRows {
  const r = none();
  profits.forEach((p, i) => {
    const k = keys[keys.length - profits.length + i] as string;
    if (!p) return;
    r.received.push(at(k, day)); r.delivered.push(at(k, day)); r.payments.push({ at: at(k, day), amount: p * 2 });
    r.sales.push({ at: at(k, day), total: p * 2, partsCost: p });
    // a finished month earns evenly (half by the 15th, half after), the month in progress has only what is earned so far
    if (i === profits.length - 1) r.profit.push({ at: at(k, day), amount: p }); else r.profit.push({ at: at(k, 5), amount: p / 2 }, { at: at(k, 20), amount: p / 2 });
  });
  return r;
}

{
  assert.equal(weightedLevel([100]), 100); assert.equal(weightedLevel([100, 200, 300]), (100 + 400 + 900) / 6);
  assert.equal(slope([10, 20]), 0);                       // two points are not a trend
  assert.equal(slope([10, 20, 30, 40]), 10); assert.equal(slope([5, 5, 5]), 0);
  assert.deepEqual([0, 2, 3, 5, 6, 12].map(confidenceOf), ['low', 'low', 'medium', 'medium', 'high', 'high']);
}
t('maths helpers: weighted level, trend slope, confidence steps');

{
  const d = buildForecast({ now, monthKeys: keys, firstActivityAt: null, rows: none(), facts });
  assert.deepEqual(d.months, []); assert.equal(d.current.projected, 0); assert.deepEqual(d.next.map((x) => x.expected), [0, 0, 0]);
  assert.equal(d.confidence, 'low'); assert.deepEqual(d.advice.map((a) => a.id), ['no-data']);
}
t('empty shop: zeros, no months, one honest sentence');

{
  // five steady months of 1,000.00 (100000), then a month half done at the same pace (profit so far 50,000)
  const rows = history([100000, 100000, 100000, 100000, 100000, 50000]);
  const d = buildForecast({ now, monthKeys: keys, firstActivityAt: at('2026-06', 5), rows, facts });
  assert.equal(d.months.length, 6); assert.equal(d.completeMonths, 5); assert.equal(d.confidence, 'medium');
  assert.equal(d.current.day, 15); assert.equal(d.current.daysInMonth, 30); assert.equal(d.current.profitSoFar, 50000);
  assert.equal(d.current.projected, 100000);                          // pace says 100,000 and so does history
  assert.deepEqual(d.next.map((x) => x.expected), [100000, 100000, 100000]);
  assert.ok(d.next.every((x) => x.low === 100000 && x.high === 100000));   // perfectly steady → no spread
  assert.equal(d.months[0]!.marginPct, 50); assert.equal(d.months[0]!.collected, 200000);
  assert.deepEqual(d.advice.map((a) => a.id), ['all-good']);
}
t('steady business: forecast = the steady level, no spread, nothing to warn about');

{
  // growing: 100k, 120k, 140k, 160k, 180k and the current month is on pace for 200k
  const rows = history([100000, 120000, 140000, 160000, 180000, 100000]);
  const d = buildForecast({ now, monthKeys: keys, firstActivityAt: at('2026-06', 5), rows, facts });
  assert.ok(d.current.projected > 180000, `projected ${d.current.projected}`);
  assert.ok(d.next[0]!.expected > 180000 && d.next[2]!.expected > d.next[0]!.expected, 'a rising trend keeps rising, damped');
  assert.ok(d.next.every((x, i) => x.low <= x.expected && x.expected <= x.high && (i === 0 || x.high - x.low >= d.next[i - 1]!.high - d.next[i - 1]!.low)), 'range widens with distance');
  assert.ok(d.advice.some((a) => a.id === 'above-avg' && a.level === 'good'));
}
t('growing business: rising forecast, widening range, good-news advice');

{
  // falling: never below zero
  const rows = history([90000, 60000, 30000, 10000, 5000, 0]);
  const d = buildForecast({ now, monthKeys: keys, firstActivityAt: at('2026-06', 5), rows, facts });
  assert.ok(d.next.every((x) => x.expected >= 0 && x.low >= 0));
}
t('falling business: forecasts never go below zero');

{
  // a shop that started in September: leading empty months are dropped, 2 finished months → low confidence
  const rows = history([80000, 60000, 20000], 20);
  const d = buildForecast({ now, monthKeys: keys, firstActivityAt: at('2026-09', 20), rows, facts });
  assert.deepEqual(d.months.map((m) => m.key), ['2026-09', '2026-10', '2026-11']);
  assert.equal(d.completeMonths, 2); assert.equal(d.confidence, 'low'); assert.ok(d.advice.some((a) => a.id === 'few-months'));
  assert.equal(d.current.projected >= d.current.profitSoFar, true);
}
t('young shop: months before the first device are dropped; few months → low confidence + a note');

{
  // same-point comparison: last month had 100k by day 10 and 400k at the end; this month has 60k by day 15
  const r = history([400000, 0]);
  r.profit = [{ at: at('2026-10', 10), amount: 100000 }, { at: at('2026-10', 28), amount: 300000 }, { at: at('2026-11', 12), amount: 60000 }];
  r.received = [at('2026-10', 3), at('2026-10', 20), at('2026-11', 4)];
  const d = buildForecast({ now, monthKeys: keys, firstActivityAt: at('2026-10', 3), rows: r, facts });
  assert.deepEqual(d.current.vsPrevious, { profitNow: 60000, profitPrevSamePoint: 100000, receivedNow: 1, receivedPrevSamePoint: 1 });   // only the day-3 device counts
  assert.ok(d.advice.some((a) => a.id === 'pace-down' && a.level === 'warn'));
}
t('half a month is compared with the same half of last month, not with all of it');

{
  const rows = history([100000, 100000, 100000, 100000, 100000, 50000]);
  const f: AdviceFacts = { outstanding: 80000, topDebtor: { name: 'محل', outstanding: 50000 }, readyDevices: { count: 3, oldestDays: 12 }, shortItems: ['شاشة A12', 'بطارية'] };
  const d = buildForecast({ now, monthKeys: keys, firstActivityAt: at('2026-06', 5), rows, facts: f });
  const ids = d.advice.map((a) => a.id);
  assert.ok(['debts', 'ready-waiting', 'restock'].every((i) => ids.includes(i)) && !ids.includes('all-good'), ids.join());
  assert.match(d.advice.find((a) => a.id === 'debts')!.text, /محل/);
  // margin drop: 50% → 40%
  const m = history([100000, 100000, 100000, 100000, 100000, 50000]);
  m.sales = m.sales.map((s, i) => (i === 4 ? { ...s, partsCost: 120000 } : s));    // October: sales 200k, parts 120k → 40%
  assert.ok(buildForecast({ now, monthKeys: keys, firstActivityAt: at('2026-06', 5), rows: m, facts }).advice.some((a) => a.id === 'margin'));
}
t('advice rules: debts, devices waiting, parts to restock, margin drop');

console.log(`\nforecast_smoke: ALL ${passed} GROUPS PASSED`);
