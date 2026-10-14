import crypto from 'node:crypto';

/** App-specific, irreversible device code (20 hex chars, grouped 4-4-4-4-4) derived from a raw machine identifier. */
export function makeDeviceId(rawMachineId: string): string {
  const hex = crypto.createHash('sha256').update(`MaintenanceShop.device.v1|${rawMachineId}`).digest('hex').toUpperCase().slice(0, 20);
  return hex.match(/.{4}/g)!.join('-');
}
