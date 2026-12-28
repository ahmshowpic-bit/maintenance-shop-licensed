import { z } from 'zod';
import { isIso } from '../../core/utils/dates';

const MAX_PIASTRES = 10_000_000_000;
const MAX_QTY = 1_000_000;

const queryBool = z.enum(['true', 'false', '1', '0'], { error: 'القيمة يجب أن تكون true أو false' }).transform((v) => v === 'true' || v === '1');
const paramId = z.coerce.number({ error: 'معرّف غير صالح' }).int('معرّف غير صالح').positive('معرّف غير صالح');
const piastres = (label: string) =>
  z.number({ error: `${label} يجب أن يكون رقماً` }).int(`${label} يجب أن يكون عدداً صحيحاً بالقروش`)
    .min(0, `${label} لا يمكن أن يكون سالباً`).max(MAX_PIASTRES, `${label} كبير جداً`);
const qty = (label: string) =>
  z.number({ error: `${label} يجب أن تكون رقماً` }).int(`${label} يجب أن تكون عدداً صحيحاً`).min(0, `${label} لا يمكن أن تكون سالبة`).max(MAX_QTY, `${label} كبيرة جداً`);
const posQty = (label: string) => qty(label).min(1, `${label} يجب أن تكون أكبر من صفر`);
const optText = (max: number, label: string) =>
  z.string({ error: `${label} غير صالح` }).trim().max(max, `${label} طويل جدًا (الحد ${max} حرفًا)`)
    .transform((v) => (v === '' ? null : v)).nullable().optional();
const nonEmpty = (o: object): boolean => Object.values(o).some((v) => v !== undefined);
const NOTHING = 'لا توجد حقول للتعديل';

const name = z.string({ error: 'اسم الصنف مطلوب' }).trim().min(1, 'اسم الصنف مطلوب').max(150, 'اسم الصنف طويل جدًا');
const modelNames = z.array(z.string().trim().min(1, 'اسم موديل فارغ').max(80, 'اسم الموديل طويل جدًا'), { error: 'قائمة الموديلات غير صالحة' }).max(100, 'عدد الموديلات كبير');

const itemKind = z.enum(['part', 'tool', 'consumable'], { error: 'نوع الصنف غير صالح' });
const isoDate = z.string({ error: 'تاريخ غير صالح' }).refine(isIso, 'تاريخ غير صالح');

const itemFields = {
  categoryId: z.number({ error: 'التصنيف مطلوب' }).int().positive('التصنيف مطلوب'),
  kind: itemKind.optional(),
  brand: optText(60, 'الشركة'),
  internalCode: optText(40, 'الكود الداخلي'),
  minQuantity: qty('الحد الأدنى').optional(),
  purchasePrice: piastres('سعر الجملة'),
  sellPrice: piastres('سعر البيع'),
  condition: z.enum(['new', 'refurbished', 'used'], { error: 'حالة الصنف غير صالحة' }).optional(),
  origin: z.enum(['original', 'commercial'], { error: 'الأصل غير صالح' }).nullable().optional(),
  screenType: optText(60, 'نوع الشاشة'),
  hasFrame: z.boolean({ error: 'قيمة الإطار غير صالحة' }).nullable().optional(),
  notes: optText(500, 'الملاحظات'),
  compatibleModels: modelNames.optional(),
};

/** Inventory validation. Money = integer piastres. Unknown keys are rejected. */
export const S = {
  search: {
    query: z.strictObject({
      q: z.string().trim().max(100, 'نص البحث طويل جدًا').default(''),
      categoryId: z.coerce.number({ error: 'تصنيف غير صالح' }).int().positive().optional(),
      inStockOnly: queryBool.optional(),
      /** Which kinds the picker offers: "part" (default) or "part,consumable" for the repairs picker. */
      kinds: z.string().trim().max(40).optional().transform((v) => (v ? v.split(',').map((x) => x.trim()).filter((x): x is 'part' | 'tool' | 'consumable' => x === 'part' || x === 'tool' || x === 'consumable') : undefined)),
      limit: z.coerce.number().int().min(1).max(50).default(20),
    }),
  },
  list: {
    query: z.strictObject({
      q: z.string().trim().max(100, 'نص البحث طويل جدًا').default(''),
      categoryId: z.coerce.number({ error: 'تصنيف غير صالح' }).int().positive().optional(),
      status: z.enum(['out', 'low', 'ok'], { error: 'حالة المخزون غير صالحة (out | low | ok)' }).optional(),
      /** "tools" = الأدوات + المواد الاستهلاكية together (the «الأدوات» section). */
      kind: z.enum(['part', 'tool', 'consumable', 'tools'], { error: 'نوع القسم غير صالح' }).optional(),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(25),
    }),
  },
  get: { params: z.strictObject({ id: paramId }) },
  create: {
    body: z.strictObject({
      name,
      ...itemFields,
      openingQuantity: qty('الكمية الافتتاحية').optional(),
    }),
  },
  update: {
    params: z.strictObject({ id: paramId }),
    body: z.strictObject({
      name: name.optional(),
      ...Object.fromEntries(Object.entries(itemFields).map(([k, v]) => [k, v.optional()])) as { [K in keyof typeof itemFields]: z.ZodOptional<(typeof itemFields)[K]> },
    }).refine(nonEmpty, NOTHING),
  },
  remove: { params: z.strictObject({ id: paramId }) },
  adjust: {
    params: z.strictObject({ id: paramId }),
    body: z.strictObject({ newQuantity: qty('الكمية الجديدة'), note: optText(300, 'الملاحظة') }),
  },
  purchase: {
    params: z.strictObject({ id: paramId }),
    body: z.strictObject({
      quantity: posQty('الكمية'),
      unitCost: piastres('سعر الوحدة'),
      updatePurchasePrice: z.boolean({ error: 'قيمة غير صالحة' }).default(true),
      note: optText(300, 'الملاحظة'),
      fundFrom: z.enum(['external', 'profit'], { error: 'مصدر التمويل غير صالح' }).optional(),
    }),
  },
  movements: {
    params: z.strictObject({ id: paramId }),
    query: z.strictObject({
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(50),
    }),
  },
  tools: {
    query: z.strictObject({
      q: z.string().trim().max(100, 'نص البحث طويل جدًا').default(''),
      type: z.enum(['all', 'tool', 'consumable', 'low'], { error: 'نوع التصفية غير صالح' }).default('all'),
      page: z.coerce.number().int().min(1).default(1),
      pageSize: z.coerce.number().int().min(1).max(200).default(25),
    }),
  },
  cashPurchase: {
    body: z.strictObject({
      name: z.string({ error: 'اسم الصنف مطلوب' }).trim().min(1, 'اسم الصنف مطلوب').max(150, 'اسم الصنف طويل جدًا'),
      kind: z.enum(['tool', 'consumable'], { error: 'النوع يجب أن يكون أداة أو مادة استهلاكية' }),
      categoryId: z.number({ error: 'التصنيف غير صالح' }).int().positive().optional(),
      quantity: posQty('الكمية'),
      unitCost: piastres('سعر الوحدة'),
      boughtFrom: optText(80, 'مكان الشراء'),
      purchasedAt: isoDate.optional(),
      note: optText(300, 'الملاحظة'),
      minQuantity: qty('الحد الأدنى').optional(),
      fundFrom: z.enum(['external', 'profit'], { error: 'مصدر التمويل غير صالح' }).optional(),
    }),
  },
  models: { query: z.strictObject({ q: z.string().trim().max(60).default(''), limit: z.coerce.number().int().min(1).max(50).default(20) }) },
  categoryCreate: { body: z.strictObject({ name: z.string({ error: 'اسم التصنيف مطلوب' }).trim().min(1, 'اسم التصنيف مطلوب').max(60, 'اسم التصنيف طويل'), isScreen: z.boolean().default(false) }) },
  categoryRename: {
    params: z.strictObject({ id: paramId }),
    body: z.strictObject({ name: z.string({ error: 'اسم التصنيف مطلوب' }).trim().min(1, 'اسم التصنيف مطلوب').max(60, 'اسم التصنيف طويل') }),
  },
  categoryRemove: { params: z.strictObject({ id: paramId }) },
} as const;
