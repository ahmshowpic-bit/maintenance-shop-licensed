/** «عميل له جهازين / 3 أجهزة / 11 جهاز» — a customer who brought more than one device to the shop. */
export function devicesLabel(count: number): string {
  if (count === 2) return 'عميل له جهازين';
  return count <= 10 ? `عميل له ${count} أجهزة` : `عميل له ${count} جهاز`;
}
