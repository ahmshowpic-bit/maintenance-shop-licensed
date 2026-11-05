import { z } from 'zod';
import { isIso } from '../../core/utils/dates';

const MAX_PIASTRES = 10_000_000_000;
const piastres = (label: string) =>
  z.number({ error: `${label} يجب أن يكون رقماً` }).int(`${label} يجب أن يكون عدداً صحيحاً بالقروش`).min(0, `${label} لا يمكن أن يكون سالباً`).max(MAX_PIASTRES, `${label} كبير جداً`);
const optText = (max: number, label: string) =>
  z.string({ error: `${label} غير صالح` }).trim().max(max, `${label} طويل جداً (الحد ${max} حرفاً)`).transform((v) => (v === '' ? null : v)).nullable().optional();
const isoDate = z.string({ error: 'تاريخ غير صالح' }).refine(isIso, 'تاريخ غير صالح');

const money = z.strictObject({ amount: piastres('المبلغ').min(1, 'المبلغ يجب أن يكون أكبر من صفر'), note: optText(300, 'الملاحظة') });
const shopCapital = z.strictObject({ amount: piastres('رأس المال').min(1, 'رأس المال يجب أن يكون أكبر من صفر') });
const adjust = z.strictObject({ newBalance: piastres('الرصيد الجديد'), note: optText(300, 'الملاحظة') });

const ledgerQuery = (kinds: readonly string[]) => z.strictObject({
  kind: z.enum(kinds as [string, ...string[]], { error: 'نوع الحركة غير صالح' }).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(30),
});

const CAPITAL_KINDS = ['deposit', 'withdraw', 'adjustment', 'stock_purchase', 'supplier_payment', 'repair_collection', 'repair_adjustment', 'repair_reversal', 'profit_transfer'] as const;
const PROFIT_KINDS = ['repair_collection', 'repair_adjustment', 'repair_reversal', 'withdraw', 'transfer_to_capital', 'adjustment'] as const;

export const T = {
  capitalList: { query: ledgerQuery(CAPITAL_KINDS) },
  profitList: { query: ledgerQuery(PROFIT_KINDS) },
  money: { body: money },
  adjust: { body: adjust },
  shopCapital: { body: shopCapital },
} as const;
