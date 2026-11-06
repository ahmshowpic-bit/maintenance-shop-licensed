import type { CustomerBrief } from '@shared/types/repairs';
import { QUICK_CUSTOMER_NAME } from './quickForm';

/** «جهاز جديد لنفس العميل» only makes sense for a real customer, not for the shared walk-in placeholder «عميل طياري». */
export const canRepeatFor = (c: CustomerBrief | null | undefined): c is CustomerBrief =>
  !!c && !(c.name === QUICK_CUSTOMER_NAME && !(c.phone ?? '').trim());
