# Local backup (.msbak v1): password rule

**Decision (owner, 29 Nov 2026):** the password of a local Windows backup is **exactly 4 digits**, on purpose, for simple daily use in the shop. This is the same for creating, verifying and restoring a backup. A 4-digit code is not a mistake: do not "fix" it by allowing longer passwords.

## Where it is enforced (all three say the same thing)
| Layer | Place | Rule |
|---|---|---|
| API schema | `backend/src/modules/settings/settings.module.ts` (`BACKUP_PASSWORD`, used by create, verify, restore) | `/^\d{4}$/`, 422 «كلمة المرور يجب أن تكون 4 أرقام فقط» |
| Service | `backend/src/modules/settings/backup.service.ts` (`PASSWORD_PATTERN`, `create`) | same pattern and message |
| Screen | `frontend/src/modules/settings/lib/backupForm.ts` (`PASSWORD_LENGTH = 4`) and `BackupActionDialog.tsx` | digits only, max 4, checked before sending |

Tests: `tests/settings_smoke.ts` (4321 and 8765 succeed with 201; `123`, `abcd`, 5 digits, long text and empty are refused with 422) and `tests/restore_smoke.ts` (verify and restore refuse anything but 4 digits).

## What this does not change
- The file format `.msbak` v1: `writeBackup` / `extractBackup` still take any password (scrypt N=32768, r=8, p=1, fresh salt per file, AES-256-GCM key wrap, SHA-256 integrity check). The 4-digit rule lives in the app layer only.
- Android backups (v2): the key comes from the phone PIN (4 digits). Unchanged.
- Google Drive backups: the code (4 digits) is set when Google is connected (`cloudBackup.service.ts`). Unchanged.
- The app lock PIN and the technician lock. Unchanged.
- **Old backups made with a longer password can no longer be verified or restored from the screen or API.** The owner confirmed on 29 Nov 2026 that no such backups exist. If one turns up, it can still be opened by a tool that calls `extractBackup` directly.

## Honest security note
4 digits are 10,000 possibilities. scrypt makes each guess slow, but an attacker who gets the file can try all of them offline. Keep backup files in a safe place and do not share them openly. Possible hardening, each needing a new owner decision: an optional longer password, an attempt limit with delay on restore, and stronger scrypt parameters (format version bump).
