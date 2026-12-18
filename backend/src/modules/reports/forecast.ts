import { localDateKey } from '../../core/utils/dates';
import type { Advice, ForecastConfidence, ForecastData, ForecastPoint, MonthStat } from '../../../../shared/types/reports';
import { cairoToday, shiftMonthKey } from './periods';

/**
 * Plain, explainable statistics — no machine learning, nothing hidden. Money is integer piastres.
 *  • month in progress  = blend of "pace so far × days in month" and the recent-months level; the pace gets more weight as the month goes on
 *  • coming months      = level (weighted average of the last 3 months, newest counts most) + half of the recent linear trend; never below 0
 *  • range (low–high)   = one standard deviation of the recent months, a little wider for each month further away
 * With few finished months the numbers are rough, and `confidence` says so.
 */

export interface ForecastRows {
  received: string[];                                        // received_at of every repair in the window
  delivered: string[];                                       // delivered_at
  payments: Array<{ at: string; amount: number }>;           // repair_payments
  sales: Array<{ at: string; total: number; partsCost: number }>;   // by the repair's received_at
  profit: Array<{ at: string; amount: number }>;             // profit-ledger rows that come from repairs
}
export interface AdviceFacts {
  outstanding: number;                                       // what customers still owe (all months)
  topDebtor: { name: string; outstanding: number } | null;
  readyDevices: { count: number; oldestDays: number | null };
  shortItems: string[];                                      // parts used lately whose stock is at/below the minimum
}
export interface ForecastInput { now: Date; monthKeys: string[]; firstActivityAt: string | null; rows: ForecastRows; facts: AdviceFacts }

const egp = (p: number): string => `${Math.round(p / 100).toLocaleString('en-US')} ج.م`;
const monthOf = (iso: string): string => localDateKey(iso).slice(0, 7);
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]): number => (xs.length ? sum(xs) / xs.length : 0);
const stdev = (xs: number[]): number => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / xs.length); };

/** Newest counts most: weights 3,2,1 over the last three values. */
export function weightedLevel(xs: number[]): number {
  const last = xs.slice(-3);
  const w = last.map((_, i) => i + 1 + (3 - last.length));   // oldest of the three → 1 … newest → 3 (fewer values keep the newest on 3)
  const total = sum(w);
  return total ? sum(last.map((x, i) => x * (w[i] as number))) / total : 0;
}
/** Least-squares slope per step; 0 with fewer than 3 points (too little to call a trend). */
export function slope(xs: number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  const mx = (n - 1) / 2; const my = mean(xs);
  let num = 0; let den = 0;
  xs.forEach((y, i) => { num += (i - mx) * (y - my); den += (i - mx) ** 2; });
  return den ? num / den : 0;
}
export const confidenceOf = (completeMonths: number): ForecastConfidence => (completeMonths < 3 ? 'low' : completeMonths < 6 ? 'medium' : 'high');

function monthStats(input: ForecastInput): MonthStat[] {
  const first = input.firstActivityAt ? monthOf(input.firstActivityAt) : null;
  const keys = input.monthKeys.filter((k) => first !== null && k >= first);
  const current = input.monthKeys[input.monthKeys.length - 1];
  const m = new Map<string, MonthStat & { parts: number }>(keys.map((key) => [key, { key, received: 0, delivered: 0, collected: 0, sales: 0, profit: 0, marginPct: null, isCurrent: key === current, parts: 0 }]));
  for (const t of input.rows.received) { const s = m.get(monthOf(t)); if (s) s.received++; }
  for (const t of input.rows.delivered) { const s = m.get(monthOf(t)); if (s) s.delivered++; }
  for (const p of input.rows.payments) { const s = m.get(monthOf(p.at)); if (s) s.collected += p.amount; }
  for (const x of input.rows.sales) { const s = m.get(monthOf(x.at)); if (s) { s.sales += x.total; s.parts += x.partsCost; } }
  for (const x of input.rows.profit) { const s = m.get(monthOf(x.at)); if (s) s.profit += x.amount; }
  return keys.map((k) => { const { parts, ...s } = m.get(k) as MonthStat & { parts: number }; return { ...s, marginPct: s.sales > 0 ? Math.round(((s.sales - parts) / s.sales) * 100) : null }; });
}

export function buildForecast(input: ForecastInput): ForecastData {
  const { now } = input;
  const months = monthStats(input);
  const currentKey = input.monthKeys[input.monthKeys.length - 1] as string;
  const cur = months.find((x) => x.isCurrent);
  const complete = months.filter((x) => !x.isCurrent);
  const n = complete.length;

  const today = cairoToday(now);
  const day = Number(today.slice(8));
  const [y, mo] = currentKey.split('-').map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const frac = day / daysInMonth;

  const mtd = cur?.profit ?? 0;
  const history = complete.map((x) => x.profit);
  const pace = Math.round(mtd / frac);
  const baseline = n > 0 ? weightedLevel(history) : null;
  const projected = Math.max(mtd, Math.round(baseline === null ? pace : frac * pace + (1 - frac) * baseline));
  const sdHistory = n >= 2 ? stdev(history.slice(-6)) : projected * 0.35;
  const projectedLow = Math.max(mtd, Math.round(projected - sdHistory * (1 - frac)));
  const projectedHigh = Math.round(projected + sdHistory * (1 - frac));

  const series = [...history, projected].slice(-6);
  const level = weightedLevel(series);
  const trend = slope(series);
  const sd = series.length >= 2 ? stdev(series) : projected * 0.35;
  const next: ForecastPoint[] = [1, 2, 3].map((k) => {
    const expected = Math.max(0, Math.round(level + trend * 0.5 * k));
    const band = sd * (1 + 0.2 * (k - 1));
    return { key: shiftMonthKey(currentKey, k), expected, low: Math.max(0, Math.round(expected - band)), high: Math.round(expected + band) };
  });

  // same point of the previous month
  const prevKey = shiftMonthKey(currentKey, -1);
  const prevStat = months.find((x) => x.key === prevKey);
  const upTo = (iso: string): boolean => monthOf(iso) === prevKey && Number(localDateKey(iso).slice(8)) <= day;
  const vsPrevious = prevStat ? {
    profitNow: mtd,
    profitPrevSamePoint: sum(input.rows.profit.filter((p) => upTo(p.at)).map((p) => p.amount)),
    receivedNow: cur?.received ?? 0,
    receivedPrevSamePoint: input.rows.received.filter(upTo).length,
  } : null;
  const vsAverage = n > 0 ? { average: Math.round(mean(history)), projected } : null;

  const data: ForecastData = {
    generatedAt: now.toISOString(), months,
    current: { key: currentKey, day, daysInMonth, profitSoFar: mtd, projected, projectedLow, projectedHigh, vsPrevious, vsAverage },
    next, completeMonths: n, confidence: confidenceOf(n), advice: [],
  };
  data.advice = buildAdvice(data, input.facts, complete);
  return data;
}

/** Observations from the numbers above. Each rule has a fixed threshold; nothing is invented, and an empty shop gets one honest sentence. */
export function buildAdvice(d: ForecastData, f: AdviceFacts, complete: MonthStat[]): Advice[] {
  const out: Advice[] = [];
  const add = (id: string, level: Advice['level'], text: string): void => { out.push({ id, level, text }); };
  const c = d.current;

  if (d.completeMonths === 0 && c.profitSoFar === 0 && d.months.every((m) => m.received === 0)) {
    return [{ id: 'no-data', level: 'info', text: 'لا توجد عمليات كافية بعد. بعد أيام من العمل ستبدأ التوقعات والنصائح في الظهور.' }];
  }
  if (d.completeMonths < 3) add('few-months', 'info', `لديك ${d.completeMonths} ${d.completeMonths === 1 ? 'شهر كامل' : 'شهور كاملة'} من البيانات فقط، لذا فالتوقعات تقريبية وستصبح أدق مع كل شهر جديد.`);

  const v = c.vsPrevious;
  if (v && v.profitPrevSamePoint > 0 && c.day >= 7) {
    const pct = Math.round(((v.profitNow - v.profitPrevSamePoint) / v.profitPrevSamePoint) * 100);
    if (pct >= 15) add('pace-up', 'good', `ربحك حتى يوم ${c.day} أعلى من الشهر الماضي في الوقت نفسه بنسبة ${pct}%. واصل على الإيقاع نفسه.`);
    else if (pct <= -15) add('pace-down', 'warn', `ربحك حتى يوم ${c.day} أقل من الشهر الماضي في الوقت نفسه بنسبة ${-pct}%. راجع العمليات الجاهزة غير المسلّمة والمبالغ غير المحصّلة.`);
  }
  const a = c.vsAverage;
  if (a && a.average > 0 && d.completeMonths >= 2) {
    if (a.projected >= a.average * 1.1) add('above-avg', 'good', `من المتوقع أن ينتهي هذا الشهر عند نحو ${egp(a.projected)}، أعلى من متوسط شهورك (${egp(a.average)}).`);
    else if (a.projected <= a.average * 0.9 && c.day >= 10) add('below-avg', 'warn', `من المتوقع أن ينتهي هذا الشهر عند نحو ${egp(a.projected)}، أقل من متوسط شهورك (${egp(a.average)}).`);
  }

  const avgCollected = complete.length ? mean(complete.map((m) => m.collected)) : 0;
  if (f.outstanding > 0 && avgCollected > 0 && f.outstanding >= avgCollected * 0.3) {
    add('debts', 'warn', `المبالغ لدى العملاء ${egp(f.outstanding)}، أي نحو ${Math.round((f.outstanding / avgCollected) * 100)}% من متوسط تحصيلك الشهري.${f.topDebtor ? ` ابدأ بـ «${f.topDebtor.name}» (${egp(f.topDebtor.outstanding)}).` : ''}`);
  }
  if (f.readyDevices.count > 0 && (f.readyDevices.oldestDays ?? 0) >= 7) {
    add('ready-waiting', 'warn', `${f.readyDevices.count} جهاز جاهز بانتظار التسليم، وأقدمها منذ ${f.readyDevices.oldestDays} يومًا. اتصل بأصحابها، فتسليم كل جهاز يُدخل مبلغًا.`);
  }
  if (f.shortItems.length > 0) add('restock', 'warn', `قطع تُستخدم في الصيانة نفد مخزونها أو قارب: ${f.shortItems.slice(0, 4).join('، ')}. اطلبها قبل أن يتوقف العمل.`);

  const withMargin = complete.filter((m) => m.marginPct !== null);
  const [prev, last] = [withMargin[withMargin.length - 2], withMargin[withMargin.length - 1]];
  if (prev && last && (prev.marginPct as number) - (last.marginPct as number) >= 5) {
    add('margin', 'warn', `انخفض هامش الربح من ${prev.marginPct}% إلى ${last.marginPct}%. راجع أسعار القطع من الموردين أو أجور الصيانة.`);
  }

  if (!out.some((x) => x.level === 'warn')) add('all-good', 'good', 'لا توجد مشكلات واضحة في الأرقام الآن.');
  return out;
}
