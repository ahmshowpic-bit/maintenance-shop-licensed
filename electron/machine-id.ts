import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { makeDeviceId } from '../backend/src/core/license/deviceId';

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
