import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** A local stand-in for identitytoolkit/securetoken: mints the computer's device identity, nothing leaves 127.0.0.1. */
export async function fakeAuth(): Promise<{ url: string; close(): Promise<void> }> {
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on('data', (c: Buffer) => chunks.push(c)); req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        localId: 'pc-device-uid', idToken: 'pc-device-uid', refreshToken: 'refresh-1', expiresIn: '3600',
        user_id: 'pc-device-uid', id_token: 'pc-device-uid', refresh_token: 'refresh-1', expires_in: '3600',
      }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}
