import { z } from 'zod';
import { isIso } from '../../core/utils/dates';

const MAX_PIASTRES = 10_000_000_000;
const MAX_QTY = 1_000_000;
const queryBool = z.enum(['true', 'false', '1', '0'], { error: 'القيمة يجب أن تكون true أو false' }).transform((v) => v === 'true' || v === '1');
const paramId = z.coerce.number({ error: 'معرّف غير صالح' }).int('معرّف غير صالح').positive('معرّف غير صالح');
const piastres = (label: string) =>
  z.number({ error: `${label} يجب أن يكون رقماً` }).int(`${label} يجب أن يكون عدداً صحيحاً بالقروش`).min(0, `${label} لا يمكن أن يكون سالباً`).max(MAX_PIASTRES, `${label} كبير جداً`);
const optText = (max: number, label: string) =>
  z.string({ error: `${label} غير صالح` }).trim().max(max, `${label} طويل جدًا (الحد ${max} حرفًا)`).transform((v) => (v === '' ? null : v)).nullable().optional();
const isoDate = z.string({ error: 'تاريخ غير صالح' }).refine(isIso, 'تاريخ غير صالح');
const nonEmpty = (o: object): boolean => Object.values(o).some((v) => v !== undefined);

const partyFields = {
  name: z.string({ error: 'الاسم مطلوب' }).trim().min(1, 'الاسم مطلوب').max(100, 'الاسم طويل جدًا'),
  phone: optText(30, 'رقم الهاتف'),
  notes: optText(500, 'الملاحظات'),
};
const partyPatch = z.strictObject({ name: partyFields.name.optional(), phone: partyFields.phone, notes: partyFields.notes }).refine(nonEmpty, 'لا توجد حقول للتعديل');
const idParams = { params: z.strictObject({ id: paramId }) };

export const C = {
  list: {
    query: z.strictObject({
      q: z.string().trim().max(100, 'نص البحث طويل جدًا').default(''),
      owing: queryBool.optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(25),
    }),
  },
  get: idParams,
  create: { body: z.strictObject(partyFields) },
  update: { params: idParams.params, body: partyPatch },
  remove: idParams,
  pin: { params: idParams.params, body: z.strictObject({ pinned: z.boolean({ error: 'قيمة التثبيت غير صالحة' }) }) },
} as const;

const invoiceLine = z.strictObject({
  itemId: z.number({ error: 'الصنف غير صالح' }).int().positive().nullable().optional(),
  /** A product that is not in the inventory yet: it is created there (with zero stock) and then receives this line's quantity. */
  newItem: z.strictObject({
    name: z.string({ error: 'اسم الصنف مطلوب' }).trim().min(1, 'اسم الصنف مطلوب').max(150, 'اسم الصنف طويل جدًا'),
    categoryId: z.number({ error: 'التصنيف مطلوب' }).int().positive('التصنيف مطلوب').optional(),
    brand: optText(60, 'الشركة'),
    sellPrice: piastres('سعر البيع'),
    minQuantity: z.number().int().min(0).max(MAX_QTY).optional(),
    /** part | tool | consumable — a tool or consumable line is what fills the «الأدوات» section. */
    kind: z.enum(['part', 'tool', 'consumable'], { error: 'نوع الصنف غير صالح' }).optional(),
  }).optional(),
  kind: z.enum(['part', 'tool', 'consumable'], { error: 'نوع الصنف غير صالح' }).optional(),
  itemName: z.string({ error: 'اسم الصنف غير صالح' }).trim().min(1, 'اسم الصنف مطلوب').max(150, 'اسم الصنف طويل جدًا').optional(),
  quantity: z.number({ error: 'الكمية يجب أن تكون رقماً' }).int('الكمية يجب أن تكون عدداً صحيحاً').min(1, 'الكمية يجب أن تكون 1 أو أكثر').max(MAX_QTY, 'الكمية كبيرة جداً'),
  unitCost: piastres('سعر الوحدة'),
}).refine((l) => [l.itemId != null, !!l.newItem, !!l.itemName].filter(Boolean).length === 1, { message: 'حدّد الصنف: من المخزون أو صنف جديد', path: ['itemId'] });

export const SUP = {
  list: { query: z.strictObject({ q: z.string().trim().max(100, 'نص البحث طويل جدًا').default(''), owing: queryBool.optional() }) },
  get: idParams,
  create: { body: z.strictObject(partyFields) },
  update: { params: idParams.params, body: partyPatch },
  remove: idParams,
  purchase: {
    params: idParams.params,
    body: z.strictObject({
      itemId: z.number({ error: 'الصنف غير صالح' }).int().positive().nullable().optional(),
      itemName: z.string({ error: 'اسم الصنف غير صالح' }).trim().min(1, 'اسم الصنف مطلوب').max(150, 'اسم الصنف طويل جدًا').optional(),
      quantity: z.number({ error: 'الكمية يجب أن تكون رقماً' }).int('الكمية يجب أن تكون عدداً صحيحاً').min(1, 'الكمية يجب أن تكون 1 أو أكثر').max(MAX_QTY, 'الكمية كبيرة جداً'),
      unitCost: piastres('سعر الوحدة'),
      paidNow: piastres('المدفوع الآن').default(0),
      purchasedAt: isoDate.optional(),
      note: optText(300, 'الملاحظة'),
      fundFrom: z.enum(['external', 'profit'], { error: 'مصدر التمويل غير صالح' }).optional(),
    }).refine((b) => b.itemId != null || !!b.itemName, { message: 'اسم الصنف مطلوب', path: ['itemName'] }),
  },
  invoice: {
    params: idParams.params,
    body: z.strictObject({
      lines: z.array(invoiceLine, { error: 'أضف صنفاً واحداً على الأقل' }).min(1, 'أضف صنفاً واحداً على الأقل').max(100, 'عدد الأصناف كبير (الحد 100)'),
      paidNow: piastres('المدفوع الآن').default(0),
      purchasedAt: isoDate.optional(),
      note: optText(300, 'الملاحظة'),
      fundFrom: z.enum(['external', 'profit'], { error: 'مصدر التمويل غير صالح' }).optional(),
    }),
  },
  deletePurchase: { params: z.strictObject({ id: paramId, purchaseId: paramId }) },
  returns: idParams,
  addReturn: {
    params: idParams.params,
    body: z.strictObject({
      purchaseId: z.number({ error: 'الفاتورة غير صالحة' }).int().positive('الفاتورة مطلوبة'),
      quantity: z.number({ error: 'الكمية يجب أن تكون رقماً' }).int('الكمية يجب أن تكون عدداً صحيحاً').min(1, 'الكمية يجب أن تكون 1 أو أكثر').max(MAX_QTY, 'الكمية كبيرة جداً'),
      reason: z.enum(['defective', 'wrong_item', 'supplier_agreement', 'other'], { error: 'سبب المرتجع غير صالح' }).optional(),
      returnedAt: isoDate.optional(),
      note: optText(300, 'الملاحظة'),
    }),
  },
  payment: {
    params: idParams.params,
    body: z.strictObject({
      amount: piastres('المبلغ').min(1, 'المبلغ يجب أن يكون أكبر من صفر'),
      note: optText(300, 'الملاحظة'),
      paidAt: isoDate.optional(),
      fundFrom: z.enum(['external', 'profit'], { error: 'مصدر التمويل غير صالح' }).optional(),
    }),
  },
} as const;
