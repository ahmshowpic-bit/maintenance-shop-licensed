import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { makeDeviceId } from '../backend/src/core/license/deviceId';
import { componentsFromCim, hardwareFingerprint } from '../backend/src/core/license/hardware';

/** This PC's device code, derived from the Windows MachineGuid (stable until Windows is reinstalled). */
export function readDeviceId(): string {
  let raw = '';
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      raw = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{36})/.exec(out)?.[1]?.toLowerCase() ?? '';
    } catch { /* fall back below */ }
  }
  if (!raw) raw = `fallback:${os.hostname()}:${os.userInfo().username}`;   // development on non-Windows machines
  return makeDeviceId(raw);
}

/**
 * One CIM query for every fingerprint component: baseboard (Win32_BaseBoard), CPUs (Win32_Processor),
 * chassis serial (Win32_SystemEnclosure), and the boot/system disks only (Get-Disk IsBoot/IsSystem, so
 * adding a data or USB disk never changes the fingerprint). Raw serials never leave this process: only
 * the SHA-256 fingerprint (hardware.ts) is returned, shown to the customer as the hardware code, and
 * bound into lifetime licenses by the issuing tool.
 */
const CIM_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$b=Get-CimInstance Win32_BaseBoard | Select-Object -First 1 Manufacturer,Product,SerialNumber',
  "$c=@(Get-CimInstance Win32_Processor | ForEach-Object { \"$($_.Manufacturer)|$($_.Name)|$($_.ProcessorId)\" })",
  '$e=Get-CimInstance Win32_SystemEnclosure | Select-Object -First 1 SerialNumber',
  "$d=@(Get-Disk | Where-Object { $_.IsBoot -or $_.IsSystem } | ForEach-Object { \"$($_.Model)|$($_.SerialNumber)\" })",
  '[pscustomobject]@{board=$b;cpu=$c;chassis=$e.SerialNumber;disks=$d} | ConvertTo-Json -Compress -Depth 4',
].join('; ');

let cachedFingerprint: string | null | undefined;

/**
 * This PC's hardware fingerprint hash, or null when genuine baseboard/boot-disk serials cannot be read
 * (placeholder serials, CIM unavailable, non-Windows dev machine). Null never activates a lifetime
 * license; term licenses keep working via the device code. Cached: hardware does not change mid-run,
 * and a change is judged on the next launch.
 */
export function readHardwareFingerprint(): string | null {
  if (cachedFingerprint !== undefined) return cachedFingerprint;
  cachedFingerprint = null;
  if (process.platform !== 'win32') return cachedFingerprint;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CIM_SCRIPT],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    cachedFingerprint = hardwareFingerprint(componentsFromCim(JSON.parse(out) as unknown));
  } catch { /* CIM unavailable: lifetime stays unavailable, term licensing is unaffected */ }
  return cachedFingerprint;
}
