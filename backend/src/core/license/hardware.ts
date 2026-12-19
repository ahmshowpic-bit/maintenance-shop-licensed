import crypto from 'node:crypto';

/**
 * Hardware fingerprint for lifetime licenses: a SHA-256 hash over stable hardware identifiers, so the same
 * physical PC yields the same fingerprint after a Windows reinstall (unlike the MachineGuid device code),
 * while changing the motherboard, boot disk, CPU, or a genuinely-serialled case changes it.
 *
 * Components (read on Windows in electron/machine-id.ts via CIM):
 *  - baseboard manufacturer + product + serial   (Win32_BaseBoard)
 *  - every CPU manufacturer + name + ProcessorId (Win32_Processor)
 *  - boot/system disk model + serial             (Get-Disk, IsBoot/IsSystem only — data/USB disks never count)
 *  - chassis/case serial, when genuinely present (Win32_SystemEnclosure)
 *
 * Fail-closed: no fingerprint (null) unless the baseboard serial AND every boot/system disk serial are
 * genuine — placeholder serials ("To be filled by O.E.M.", "Default string", all-zero, sequential, ...) are
 * treated as missing, never hashed, so thousands of white-box PCs do not share one fingerprint. A null
 * fingerprint can never activate a lifetime license; term licenses keep working via the device code.
 * Known limits: a chassis with a placeholder serial cannot detect a case change; a same-model CPU/board
 * swap may keep the same identifiers; a cloned VM copies its virtual serials with it.
 */
export interface HardwareComponents {
  boardManufacturer?: string | null;
  boardProduct?: string | null;
  boardSerial?: string | null;
  /** one "manufacturer|name|processorId" entry per CPU */
  cpus: string[];
  chassisSerial?: string | null;
  /** one "model|serial" entry per boot/system disk */
  disks: string[];
}

const normText = (s: string | null | undefined): string => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
const normSerial = (s: string | null | undefined): string => normText(s).replace(/[^A-Z0-9]/g, '');

const PLACEHOLDER_TEXT = new Set([
  '', 'NONE', 'N/A', 'NA', 'NULL', 'UNKNOWN', 'OEM', 'INVALID', 'DEFAULT STRING', 'TO BE FILLED BY O.E.M.',
  'TO BE FILLED BY OEM', 'NOT SPECIFIED', 'NOT AVAILABLE', 'SYSTEM SERIAL NUMBER', 'SERIAL NUMBER',
  'CHASSIS SERIAL NUMBER', 'BASEBOARD SERIAL NUMBER', '0123456789', '1234567890', '123456789',
]);
const PLACEHOLDER_SERIAL = /^(0+|F+|X+|0123456789|1234567890|123456789|9876543210|MB1234567890|DEFAULTSTRING|TOBEFILLEDBYOEM|NOTSPECIFIED|NOTAVAILABLE|SYSTEMSERIALNUMBER|SERIALNUMBER)$/;

/** A serial worth binding a lifetime license to: present, long enough, and not an OEM placeholder. */
export function genuineSerial(raw: string | null | undefined): string | null {
  if (PLACEHOLDER_TEXT.has(normText(raw))) return null;
  const serial = normSerial(raw);
  if (serial.length < 4 || PLACEHOLDER_SERIAL.test(serial)) return null;
  return serial;
}

/** Placeholder manufacturer/product strings are dropped (not hashed) so firmware string changes cannot lock the owner out. */
const genuineText = (raw: string | null | undefined): string => (PLACEHOLDER_TEXT.has(normText(raw)) ? '' : normText(raw));

const sortedUnique = (entries: string[]): string[] => [...new Set(entries.filter(Boolean))].sort();

/** Pure: components -> 64-hex fingerprint, or null when the strong serials are missing/placeholder. */
export function hardwareFingerprint(c: HardwareComponents): string | null {
  const boardSerial = genuineSerial(c.boardSerial);
  if (!boardSerial) return null;
  const cpus = sortedUnique(c.cpus.map((e) => e.split('|').map((part) => genuineText(part)).join('|')));
  if (cpus.length === 0 || cpus.every((e) => e.replace(/\|/g, '') === '')) return null;
  if (c.disks.length === 0) return null;
  const disks: string[] = [];
  for (const entry of c.disks) {
    const [model, ...serialParts] = entry.split('|');
    const serial = genuineSerial(serialParts.join('|'));
    if (!serial) return null;   // a boot/system disk without a genuine serial: fail closed, never guess
    disks.push(`${genuineText(model)}|${serial}`);
  }
  const canonical = [
    'FixManager.hardware.v1',
    `board=${genuineText(c.boardManufacturer)}|${genuineText(c.boardProduct)}|${boardSerial}`,
    `cpu=${sortedUnique(cpus).join(';')}`,
    `disk=${sortedUnique(disks).join(';')}`,
    `chassis=${genuineSerial(c.chassisSerial) ?? ''}`,
  ].join('\n');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/** Defensive parse of the PowerShell CIM JSON (singletons collapse to objects/strings, arrays stay arrays). */
export function componentsFromCim(value: unknown): HardwareComponents {
  const o = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const board = (o.board && typeof o.board === 'object' ? o.board : {}) as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : v == null ? null : String(v));
  const list = (v: unknown): string[] => (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => str(x) ?? '').filter(Boolean);
  return {
    boardManufacturer: str(board.Manufacturer),
    boardProduct: str(board.Product),
    boardSerial: str(board.SerialNumber),
    cpus: list(o.cpu),
    chassisSerial: str(o.chassis),
    disks: list(o.disks),
  };
}
