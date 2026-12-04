import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createHouseFetch } from './fetch.js';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

async function startLocalHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Expected IPv4 address');
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  cleanups.push(close);
  return { url: `http://127.0.0.1:${addr.port}`, close };
}

describe('createHouseFetch', () => {
  it('supports arbitrary HTTP methods (SUBSCRIBE / UNSUBSCRIBE) and allows stop-time cleanup after instance abort', async () => {
    const seen: { method: string | undefined; sid: string | undefined; callback: string | undefined }[] = [];
    const srv = await startLocalHttpServer((req, res) => {
      seen.push({
        method: req.method,
        sid: req.headers.sid as string | undefined,
        callback: req.headers.callback as string | undefined,
      });
      res.writeHead(200, { SID: 'uuid:sonos-sub-1', TIMEOUT: 'Second-1800' });
      res.end('ok');
    });

    const controller = new AbortController();
    const houseFetch = createHouseFetch(controller.signal);

    // SUBSCRIBE while running works with custom UPnP headers.
    const sub = await houseFetch(`${srv.url}/MediaRenderer/AVTransport/Event`, {
      method: 'SUBSCRIBE',
      headers: {
        CALLBACK: '<http://127.0.0.1:44900/notify>',
        NT: 'upnp:event',
        TIMEOUT: 'Second-1800',
      },
    });
    expect(sub.status).toBe(200);
    expect(sub.headers.get('sid')).toBe('uuid:sonos-sub-1');

    // Host aborts the instance's signal before calling instance.stop().
    controller.abort();

    // Stop-time UNSUBSCRIBE without init.signal still completes instead of throwing AbortError.
    const unsub = await houseFetch(`${srv.url}/MediaRenderer/AVTransport/Event`, {
      method: 'UNSUBSCRIBE',
      headers: { SID: 'uuid:sonos-sub-1' },
    });
    expect(unsub.status).toBe(200);
    expect(seen).toEqual([
      { method: 'SUBSCRIBE', sid: undefined, callback: '<http://127.0.0.1:44900/notify>' },
      { method: 'UNSUBSCRIBE', sid: 'uuid:sonos-sub-1', callback: undefined },
    ]);

    // Passing init.signal explicitly DOES abort immediately when aborted.
    await expect(
      houseFetch(`${srv.url}/MediaRenderer/AVTransport/Event`, {
        method: 'GET',
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it('bounds stop-time requests with a short timeout when the device stalls', async () => {
    const srv = await startLocalHttpServer((_req, _res) => {
      // Deliberately stall to prove stop-time requests time out cleanly.
    });

    const controller = new AbortController();
    controller.abort();
    const houseFetch = createHouseFetch(controller.signal);

    const started = Date.now();
    await expect(
      houseFetch(`${srv.url}/MediaRenderer/AVTransport/Event`, {
        method: 'UNSUBSCRIBE',
        timeoutMs: 80,
      }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('ends a request without a timeout (a long poll) once the instance stops', async () => {
    let reached!: () => void;
    const requestArrived = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const srv = await startLocalHttpServer(() => {
      // A long poll the device never answers.
      reached();
    });
    const controller = new AbortController();
    const houseFetch = createHouseFetch(controller.signal, { stopGraceMs: 30 });

    const poll = houseFetch(`${srv.url}/events`, { timeoutMs: 0 });
    const outcome = poll.then(
      () => 'answered',
      () => 'ended',
    );
    await requestArrived;
    controller.abort();
    expect(await outcome).toBe('ended');

    // A long poll asked for after the stop gets the short stop-time limit instead of none.
    await expect(houseFetch(`${srv.url}/events`, { timeoutMs: 0 })).rejects.toThrow();
  });
});
