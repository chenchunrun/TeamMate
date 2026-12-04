import { createServer, Server } from 'http';
import type { AddressInfo } from 'net';
import type { Express } from 'express';

/**
 * One HTTP server per test file, bound to the loopback address only. It is
 * listening before the file's own hooks run and it is closed when the file ends.
 *
 * `request(app)` starts a server for every single request and binds it to every
 * interface. On macOS another process listening on 127.0.0.1 can then answer a
 * request meant for a test, which showed up as `Parse Error: Expected HTTP/`,
 * `socket hang up` or `read ECONNRESET` in unrelated suites. A server bound to
 * 127.0.0.1 alone is the one that answers there.
 *
 * supertest reads the port the moment a request is built, and listening on a
 * named address binds asynchronously; so the file waits for the server here,
 * before any of its own hooks. A server that is not listening at that moment
 * makes supertest start one per request again, on every interface.
 */
export function loopbackServer(app: Express): Server {
  const server = createServer(app);
  let bound = '';

  beforeAll(() => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address() as AddressInfo;
      bound = `${address.address}:${address.port}`;
      resolve();
    });
  }));

  afterAll(async () => {
    // supertest closes a server it had to start itself. If that happened, the
    // file silently fell back to a wildcard bind per request: fail, do not hide it.
    const address = server.address();
    expect(address ? `${(address as AddressInfo).address}:${(address as AddressInfo).port}` : String(address)).toBe(bound);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return server;
}
