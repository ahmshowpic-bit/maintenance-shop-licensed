import { z } from 'zod';
import { REPAIR_STATUSES } from '../../../../shared/types/enums';
import { isIso } from '../../core/utils/dates';

/**
 * Request validation (Zod). Conventions for the whole API:
 *  - every money value is an INTEGER number of piastres (1 EGP = 100); the UI converts with egpToPiastres()
 *  - unknown keys are rejected (strictObject) so a typo in the frontend fails loudly instead of being ignored
 *  - "" is treated as "no value" for optional texts (null clears a field, undefined leaves it unchanged)
 */
const MAX_PIASTRES = 10_000_000_000; // 100M EGP: a typo guard, not a business rule

const posInt = (msg: string) => z.number({ error: msg }).int(msg).positive(msg);
const piastres = (label: string) =>
  z.number({ error: `${label} يجب أن يكون رقماً` })
    .int(`${label} يجب أن يكون عدداً صحيحاً بالقروش`)
    .min(0, `${label} لا يمكن أن يكون سالباً`)
    .max(MAX_PIASTRES, `${label} كبير جداً`);
const positivePiastres = (label: string) => piastres(label).min(1, `${label} يجب أن يكون أكبر من صفر`);
const optText = (max: number, label: string) =>
  z.string({ error: `${label} غير صالح` }).trim().max(max, `${label} طويل جدًا (الحد ${max} حرفًا)`)
    .transform((v) => (v === '' ? null : v)).nullable().optional();
const isoDate = z.string({ error: 'تاريخ غير صالح' }).refine(isIso, 'تاريخ غير صالح');
const boolEnum = (msg: string) => z.enum(['true', 'false', '1', '0'], { error: msg }).transform((v) => v === 'true' || v === '1');
const queryBool = boolEnum('القيمة يجب أن تكون true أو false');
/** Destructive endpoints: the client must say it explicitly, never rely on a default. */
const requiredBool = (name: string) => boolEnum(`حدّد ${name} صراحةً (true أو false)`);
const nonEmpty = (o: object): boolean => Object.values(o).some((v) => v !== undefined);
const NOTHING = 'لا توجد حقول للتعديل';

// ---- shared pieces -------------------------------------------------------------------------------
const paramId = z.coerce.number({ error: 'معرّف غير صالح' }).int('معرّف غير صالح').positive('معرّف غير صالح');
const status = z.enum(REPAIR_STATUSES, { error: 'حالة غير صالحة (in_repair | ready | delivered)' });

/** Existing customer by id, OR a name (+ optional phone): an existing phone is reused, otherwise a customer is created. */
const customerRef = z.union([
  z.strictObject({ id: posInt('معرّف العميل غير صالح') }),
  z.strictObject({
    name: z.string({ error: 'اسم العميل مطلوب' }).trim().min(1, 'اسم العميل مطلوب').max(120, 'اسم العميل طويل جدًا'),
    phone: optText(30, 'رقم الهاتف'),
  }),
], { error: 'بيانات العميل غير صالحة: أرسل id أو name' });

const partLine = z.strictObject({
  itemId: posInt('معرّف القطعة غير صالح'),
  quantity: z.number({ error: 'الكمية غير صالحة' }).int('الكمية يجب أن تكون عدداً صحيحاً').min(1, 'الكمية يجب أن تكون 1 على الأقل').max(10_000, 'الكمية كبيرة جداً'),
  /** Defaults to the item's current sell price; send it only to override (e.g. a discount on this part). */
  unitPrice: piastres('سعر القطعة').optional(),
});

// ---- bodies --------------------------------------------------------------------------------------
export const createRepairBody = z.strictObject({
  customer: customerRef,
  deviceType: z.string().trim().min(1, 'نوع الجهاز مطلوب').max(60, 'نوع الجهاز طويل جدًا').default('موبايل'),
  deviceModel: optText(120, 'موديل الجهاز'),
  problem: optText(1000, 'العطل'),
  parts: z.array(partLine, { error: 'القطع يجب أن تكون قائمة' }).max(50, 'عدد القطع كبير جداً').default([]),
  laborCost: piastres('أجرة اليد').default(0),
  discount: piastres('الخصم').default(0),
  paidNow: piastres('المدفوع الآن').default(0),
  status: status.default('in_repair'),
  notes: optText(2000, 'الملاحظات'),
  receivedAt: isoDate.optional(),
});

/** «طياري»: every field is optional except the price. Name/phone become mandatory in the service when a balance is left. */
export const quickRepairBody = z.strictObject({
  customer: z.union([
    z.strictObject({ id: posInt('معرّف العميل غير صالح') }),
    z.strictObject({ name: optText(120, 'اسم العميل'), phone: optText(30, 'رقم الهاتف') }),
  ], { error: 'بيانات العميل غير صالحة' }).optional(),
  itemId: posInt('معرّف القطعة غير صالح').optional(),
  quantity: z.number({ error: 'الكمية غير صالحة' }).int('الكمية يجب أن تكون عدداً صحيحاً').min(1, 'الكمية يجب أن تكون 1 على الأقل').max(10_000, 'الكمية كبيرة جداً').default(1),
  deviceType: z.string().trim().min(1, 'نوع الجهاز مطلوب').max(60, 'نوع الجهاز طويل جدًا').default('موبايل'),
  deviceModel: optText(120, 'اسم الجهاز'),
  work: optText(1000, 'وصف الشغل'),
  price: positivePiastres('السعر'),
  discount: piastres('الخصم').default(0),
  paidNow: piastres('المدفوع الآن').default(0),
  notes: optText(2000, 'الملاحظات'),
  receivedAt: isoDate.optional(),
  clientRequestId: z.string().trim().min(8).max(64).optional(),
});
export const convertQuickBody = z.strictObject({
  customer: customerRef.optional(),
  deviceModel: optText(120, 'موديل الجهاز'),
  problem: optText(1000, 'العطل'),
  note: optText(300, 'الملاحظة'),
});

export const updateInfoBody = z.strictObject({
  customer: customerRef.optional(),
  deviceType: z.string().trim().min(1, 'نوع الجهاز مطلوب').max(60, 'نوع الجهاز طويل جدًا').optional(),
  deviceModel: optText(120, 'موديل الجهاز'),
  problem: optText(1000, 'العطل'),
  notes: optText(2000, 'الملاحظات'),
  warrantyDays: z.number().int('مدة الضمان بالأيام (رقم صحيح)').min(0, 'مدة الضمان لا تكون سالبة').max(3650, 'مدة الضمان طويلة جداً').optional(),
}).refine(nonEmpty, NOTHING);

/** Either {laborCost?, discount?} or {laborCost?, finalPrice}: finalPrice means "the price agreed with the customer". */
export const updatePricingBody = z.strictObject({
  laborCost: piastres('أجرة اليد').optional(),
  discount: piastres('الخصم').optional(),
  finalPrice: piastres('السعر النهائي').optional(),
}).refine(nonEmpty, NOTHING)
  .refine((v) => !(v.discount !== undefined && v.finalPrice !== undefined), 'أرسل الخصم أو السعر النهائي وليس كليهما');

export const changeStatusBody = z.strictObject({ status, note: optText(300, 'الملاحظة') });
export const addPartsBody = z.strictObject({ parts: z.array(partLine).min(1, 'أضف قطعة واحدة على الأقل').max(50, 'عدد القطع كبير جداً') });
export const addPaymentBody = z.strictObject({ amount: positivePiastres('المبلغ'), note: optText(300, 'الملاحظة'), paidAt: isoDate.optional() });
export const updatePaymentBody = z.strictObject({
  amount: positivePiastres('المبلغ').optional(), note: optText(300, 'الملاحظة'), paidAt: isoDate.optional(),
}).refine(nonEmpty, NOTHING);

// ---- queries -------------------------------------------------------------------------------------
export const listQuery = z.strictObject({
  status: status.optional(),
  customerId: paramId.optional(),
  q: z.string().trim().max(100, 'نص البحث طويل جدًا').optional(),
  /** only repairs with remaining > 0 */
  owing: queryBool.optional(),
  /** only «طياري» jobs */
  quick: queryBool.optional(),
  /** received_at range [from, to): send ISO instants (the UI converts Cairo day boundaries) */
  from: isoDate.optional(),
  to: isoDate.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export const deleteQuery = z.strictObject({
  /** put the used parts back into stock (stock_movements 'repair_return') */
  restoreStock: requiredBool('restoreStock'),
  /** post reversal rows to capital/profit equal to what this repair collected */
  reverseMoney: requiredBool('reverseMoney'),
});
export const removePartQuery = z.strictObject({ restoreStock: queryBool.default(true) });

// ---- per-route bundles (used by validate() and, typed, by the controller) ------------------------
export const S = {
  list: { query: listQuery },
  summary: {},
  byCode: { params: z.strictObject({ code: z.string().trim().min(1, 'كود الجهاز مطلوب').max(30) }) },
  create: { body: createRepairBody },
  createQuick: { body: quickRepairBody },
  convertQuick: { params: z.strictObject({ id: paramId }), body: convertQuickBody },
  get: { params: z.strictObject({ id: paramId }) },
  updateInfo: { params: z.strictObject({ id: paramId }), body: updateInfoBody },
  updatePricing: { params: z.strictObject({ id: paramId }), body: updatePricingBody },
  changeStatus: { params: z.strictObject({ id: paramId }), body: changeStatusBody },
  addParts: { params: z.strictObject({ id: paramId }), body: addPartsBody },
  removePart: { params: z.strictObject({ id: paramId, lineId: paramId }), query: removePartQuery },
  addPayment: { params: z.strictObject({ id: paramId }), body: addPaymentBody },
  updatePayment: { params: z.strictObject({ id: paramId, paymentId: paramId }), body: updatePaymentBody },
  deletePayment: { params: z.strictObject({ id: paramId, paymentId: paramId }) },
  remove: { params: z.strictObject({ id: paramId }), query: deleteQuery },
  duplicate: { params: z.strictObject({ id: paramId }) },
} as const;

export type CreateRepairBody = z.infer<typeof createRepairBody>;
export type QuickRepairBody = z.infer<typeof quickRepairBody>;
export type ConvertQuickBody = z.infer<typeof convertQuickBody>;
export type UpdateInfoBody = z.infer<typeof updateInfoBody>;
export type UpdatePricingBody = z.infer<typeof updatePricingBody>;
export type PartLineBody = z.infer<typeof partLine>;
