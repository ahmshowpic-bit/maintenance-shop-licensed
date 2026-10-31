/**
 * COMPILE-TIME ONLY (no runtime code). Fails `npm run typecheck` if the request shapes the frontend uses
 * (shared/types/repairs.ts) drift from the Zod schemas the API validates with.
 */
import type { z } from 'zod';
import type {
  AddPaymentInput, ChangeStatusInput, ConvertQuickInput, CreateRepairInput, QuickRepairInput, RepairListQuery, UpdatePaymentInput, UpdatePricingInput, UpdateRepairInfoInput,
} from '../../../../shared/types/repairs';
import { S } from './devices.schema';

type Assert<T extends true> = T;
/** true only if every value type is accepted by the schema AND the shared type uses no key the schema doesn't know. */
type Accepts<Schema extends z.ZodType, Shared> =
  [Shared] extends [z.input<Schema>] ? ([keyof Shared] extends [keyof z.input<Schema>] ? true : false) : false;

export type _Contract = [
  Assert<Accepts<typeof S.create.body, CreateRepairInput>>,
  Assert<Accepts<typeof S.createQuick.body, QuickRepairInput>>,
  Assert<Accepts<typeof S.convertQuick.body, ConvertQuickInput>>,
  Assert<Accepts<typeof S.updateInfo.body, UpdateRepairInfoInput>>,
  Assert<Accepts<typeof S.updatePricing.body, UpdatePricingInput>>,
  Assert<Accepts<typeof S.changeStatus.body, ChangeStatusInput>>,
  Assert<Accepts<typeof S.addPayment.body, AddPaymentInput>>,
  Assert<Accepts<typeof S.updatePayment.body, UpdatePaymentInput>>,
  // the list query travels as strings over HTTP, so only the key names are compared:
  Assert<[keyof RepairListQuery] extends [keyof z.input<typeof S.list.query>] ? true : false>,
];
