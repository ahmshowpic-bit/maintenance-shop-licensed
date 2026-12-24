/**
 * One Drive upload in its own process, so a test can kill it in the middle and watch the NEXT process continue the same
 * upload instead of starting again at byte 0. Nothing here is app logic: it is the real GoogleDrive uploader, pointed at
 * the test's fake Google.
 *
 * argv: tokenUrl uploadUrl apiUrl filePath sessionFile refreshToken name
 */
import { GoogleDrive, type Endpoints } from '../../electron/gdrive';

const [tokenUrl, uploadUrl, apiUrl, filePath, sessionFile, refresh, name] = process.argv.slice(2);
const ep: Endpoints = { auth: 'http://127.0.0.1:1/auth', token: tokenUrl!, revoke: 'http://127.0.0.1:1/revoke', api: apiUrl!, upload: uploadUrl! };

const drive = new GoogleDrive({
  clientId: 'test-client', clientSecret: 'test-secret', openUrl: () => undefined,
  endpoints: ep, paceBps: 0, uploadTimeoutMs: 60_000,
});

void drive.upload(refresh!, name!, filePath!, { app: 'fixmanager', platform: 'pc', format: 'msbak-v3' },
  (p) => { process.stdout.write(JSON.stringify({ at: p.sent, total: p.total }) + '\n'); },
  { sessionFile })
  .then(() => { process.stdout.write('DONE\n'); process.exit(0); })
  .catch((e: unknown) => { process.stdout.write(`ERR ${(e as Error)?.message ?? 'failed'}\n`); process.exit(1); });
