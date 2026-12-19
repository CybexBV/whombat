import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { silentBoxLinkLogger } from '../types';
import {
  type AdmissionTicket,
  backoffDelay,
  createRelayDnsCache,
  followLinkWithRelay,
  RELAY_MAX_MESSAGE_BYTES,
  RelayClient,
  RelayDuplex,
  relayUnreachable,
  relayUrl,
  ticketLabel,
} from './index';

function fakeJwt(claims: Record<string, unknown>): string {
  const head = Buffer.from(JSON.stringify({ alg: 'EdDSA' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${head}.${body}.sig`;
}

class MiniRelay {
  server: Server = createServer();
  wss = new WebSocketServer({ server: this.server, path: '/v1/connect' });
  controls: WebSocket[] = [];
  dataHellos: string[] = [];
  dataClasses: string[] = [];
  refused: string[] = [];
  renews: string[] = [];
  lease: number | null = null;
  standbyMax: number | null = null;
  standbySockets: WebSocket[] = [];
  ignoreData = 0;
  private readonly hellos = new Map<WebSocket, Record<string, unknown>>();
  private readonly sockets = new Map<WebSocket, Socket>();
  private readonly dataSockets = new Map<string, WebSocket>();

  constructor() {
    this.wss.on('connection', (ws, req) => {
      this.sockets.set(ws, req.socket);
      ws.once('message', (raw) => {
        const hello = JSON.parse(raw.toString()) as Record<string, unknown>;
        this.hellos.set(ws, hello);
        if (hello.standby === true) {
          this.standbySockets.push(ws);
          ws.send(
            JSON.stringify({
              t: 'welcome',
              v: 1,
              conn: 'conn-standby',
              heartbeatMs: 20000,
              maxMessage: 262144,
            }),
          );
          return;
        }
        if (typeof hello.session === 'string') {
          this.dataHellos.push(hello.session);
          this.dataClasses.push(String(hello.class));
          this.dataSockets.set(hello.session, ws);
          if (this.ignoreData > 0) {
            this.ignoreData -= 1;
            return;
          }
          ws.send(
            JSON.stringify({ t: 'welcome', v: 1, conn: 'conn-data', heartbeatMs: 20000, maxMessage: 262144 }),
          );
          ws.send(JSON.stringify({ t: 'ready' }));
          return;
        }
        this.controls.push(ws);
        ws.on('message', (m) => {
          const msg = JSON.parse(m.toString()) as { t?: string; session?: string; ticket?: string };
          if (msg.t === 'refuse' && msg.session) this.refused.push(msg.session);
          if (msg.t === 'renew' && msg.ticket) {
            this.renews.push(msg.ticket);
            ws.send(JSON.stringify({ t: 'renewed', lease: { renewWithinS: this.lease ?? 300 } }));
          }
        });
        ws.send(
          JSON.stringify({
            t: 'welcome',
            v: 1,
            conn: 'conn-ctl',
            heartbeatMs: 20000,
            maxMessage: 262144,
            ...(this.lease === null ? {} : { lease: { renewWithinS: this.lease } }),
            ...(this.standbyMax === null ? {} : { standby: { max: this.standbyMax } }),
          }),
        );
      });
    });
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = this.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return `ws://127.0.0.1:${port}/v1/connect`;
  }

  helloOf(ws: WebSocket) {
    return this.hellos.get(ws);
  }

  dataOf(session: string) {
    return this.dataSockets.get(session);
  }

  stallControl(): void {
    this.sockets.get(this.controls.at(-1) as WebSocket)?.pause();
  }

  stallSocket(ws: WebSocket): void {
    this.sockets.get(ws)?.pause();
  }

  async close(): Promise<void> {
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

async function waitFor(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error('timed out waiting');
}

describe('relay helpers', () => {
  it('normalizes relay URLs, reads ticket labels, detects transient outages and computes jitter backoff', () => {
    expect(relayUrl('wss://relay.example.com')).toBe('wss://relay.example.com/v1/connect');
    expect(relayUrl('wss://relay.example.com/custom')).toBe('wss://relay.example.com/custom');

    expect(ticketLabel(fakeJwt({ lbl: 'sunny-cedar-fox' }))).toBe('sunny-cedar-fox');
    expect(ticketLabel(fakeJwt({ wrk: 'w1' }))).toBeNull();
    expect(ticketLabel('not-a-jwt')).toBeNull();

    expect(relayUnreachable(new Error('Unexpected server response: 502'))).toBe(true);
    expect(relayUnreachable(Object.assign(new Error('down'), { code: 'ECONNREFUSED' }))).toBe(true);
    expect(relayUnreachable(new Error('Unexpected server response: 403'))).toBe(false);

    expect(backoffDelay(0, 500, 30_000, () => 0.5)).toBe(250);
    expect(backoffDelay(10, 500, 30_000, () => 0.99)).toBe(29_700);
  });

  it('caches DNS lookups until invalidated', async () => {
    let calls = 0;
    const cache = createRelayDnsCache(60_000, ((
      _host: string,
      _opts: unknown,
      cb: (e: null, a: string, f: number) => void,
    ) => {
      calls += 1;
      cb(null, '203.0.113.10', 4);
    }) as never);
    const lookup = () =>
      new Promise<string>((resolve, reject) =>
        cache.lookup('relay.example.com', {}, (err, addr) => (err ? reject(err) : resolve(String(addr)))),
      );
    expect(await lookup()).toBe('203.0.113.10');
    expect(await lookup()).toBe('203.0.113.10');
    expect(calls).toBe(1);
    cache.invalidate('relay.example.com');
    expect(await lookup()).toBe('203.0.113.10');
    expect(calls).toBe(2);
  });
});

describe('followLinkWithRelay', () => {
  it('starts immediately while active and waits delayMs before closing after turning off', () => {
    vi.useFakeTimers();
    try {
      let active = false;
      let starts = 0;
      let closes = 0;
      const follower = followLinkWithRelay({
        active: () => active,
        start: () => {
          starts += 1;
        },
        close: () => {
          closes += 1;
        },
        delayMs: 3_000,
      });

      // Inactive from the start closes right away.
      follower.follow();
      expect(closes).toBe(1);

      active = true;
      follower.follow();
      expect(starts).toBe(1);

      active = false;
      follower.follow();
      expect(closes).toBe(1);
      vi.advanceTimersByTime(2_999);
      expect(closes).toBe(1);
      vi.advanceTimersByTime(1);
      expect(closes).toBe(2);
      follower.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('RelayDuplex', () => {
  const servers: WebSocketServer[] = [];
  afterEach(async () => {
    for (const s of servers.splice(0)) {
      for (const c of s.clients) c.terminate();
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it('chunks large writes at RELAY_MAX_MESSAGE_BYTES and coalesces small _writev chunks', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    servers.push(wss);
    await new Promise<void>((r) => wss.once('listening', r));
    const port = (wss.address() as { port: number }).port;
    const received: Buffer[] = [];
    wss.on('connection', (ws) => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) received.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      });
    });

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((r) => ws.once('open', r));
    const duplex = new RelayDuplex(ws, { remote: '203.0.113.7', local: 'door' });

    const big = Buffer.alloc(RELAY_MAX_MESSAGE_BYTES + 123, 0x41);
    duplex.write(big);
    await waitFor(() => received.length === 2);
    expect(received[0]?.length).toBe(RELAY_MAX_MESSAGE_BYTES);
    expect(received[1]?.length).toBe(123);

    received.length = 0;
    duplex.cork();
    duplex.write(Buffer.from('hello '));
    duplex.write(Buffer.from('world'));
    duplex.uncork();
    await waitFor(() => received.length === 1);
    expect(received[0]?.toString('utf8')).toBe('hello world');

    duplex.destroy();
  });
});

describe('RelayClient', () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it('connects, splices data streams, handles door admission, lease renewal, and control stalls', async () => {
    const relay = new MiniRelay();
    relay.lease = 1;
    const url = await relay.listen();
    cleanups.push(() => relay.close());

    let ticketSeq = 0;
    let label = 'cedar-fox-lake';
    const manager = {
      async ticket(): Promise<AdmissionTicket> {
        ticketSeq += 1;
        return {
          ticket: fakeJwt({ lbl: label, seq: ticketSeq }),
          relayUrl: url,
          worker: 'w1',
          expiresAt: new Date(Date.now() + 600_000 + ticketSeq * 60_000).toISOString(),
        };
      },
    };

    let acceptSessions = true;
    let doorClasses: ('web' | 'acme')[] = ['web', 'acme'];
    const appStreams: number[] = [];
    const doorStreams: { cls: string; src: string }[] = [];

    const client = new RelayClient({
      manager,
      log: silentBoxLinkLogger,
      accept: () => acceptSessions,
      onStream: (s) => {
        appStreams.push(1);
        void s.close();
      },
      door: {
        accepts: () => doorClasses,
        admit: () => () => {},
        onStream: (stream, cls, src) => {
          doorStreams.push({ cls, src });
          stream.destroy();
        },
      },
      backoff: { baseMs: 20, maxMs: 50 },
      livenessMs: 60,
      pongWaitMs: 80,
      renewAheadMs: 900,
      renewRetryMs: 30,
      ticketWarmAheadMs: 0,
    });
    cleanups.push(() => client.stop());

    client.start();
    await waitFor(() => client.status === 'connected');
    expect(relay.helloOf(relay.controls[0] as WebSocket)).toMatchObject({
      t: 'hello',
      accepts: ['web', 'acme'],
    });

    // Lease renewal fires in-band.
    await waitFor(() => client.stats.renewed >= 1);
    expect(relay.renews.length).toBeGreaterThanOrEqual(1);

    // Incoming app session splices.
    relay.controls
      .at(-1)
      ?.send(JSON.stringify({ t: 'incoming', session: 'sess-00000001', class: 'interactive' }));
    await waitFor(() => appStreams.length === 1);

    // Refused when at capacity.
    acceptSessions = false;
    relay.controls
      .at(-1)
      ?.send(JSON.stringify({ t: 'incoming', session: 'sess-00000002', class: 'interactive' }));
    await waitFor(() => relay.refused.includes('sess-00000002'));

    // Incoming web door stream with valid IP src joins.
    relay.controls
      .at(-1)
      ?.send(JSON.stringify({ t: 'incoming', session: 'sess-00000003', class: 'web', src: '203.0.113.9' }));
    await waitFor(() => doorStreams.length === 1);
    expect(doorStreams[0]).toEqual({ cls: 'web', src: '203.0.113.9' });

    // Redeclare when door classes change.
    doorClasses = ['acme'];
    label = 'birch-river-owl';
    await client.refresh(true);
    await waitFor(() => relay.controls.length >= 2);
    expect(relay.helloOf(relay.controls[1] as WebSocket)).toMatchObject({ accepts: ['acme'] });

    // Stalled control connection is replaced.
    const before = relay.controls.length;
    relay.stallControl();
    await waitFor(() => relay.controls.length > before);
    expect(client.stats.controlStalls).toBeGreaterThanOrEqual(1);
  });

  it('opens no control connection when stopped while its ticket was on its way', async () => {
    const relay = new MiniRelay();
    const url = await relay.listen();
    cleanups.push(() => relay.close());
    const pending: { hand?: (t: AdmissionTicket) => void } = {};
    const manager = {
      ticket: () =>
        new Promise<AdmissionTicket>((resolve) => {
          pending.hand = resolve;
        }),
    };
    const client = new RelayClient({
      manager,
      log: silentBoxLinkLogger,
      accept: () => true,
      onStream: () => {},
      ticketWarmAheadMs: 0,
    });
    cleanups.push(() => client.stop());
    client.start();
    await waitFor(() => pending.hand !== undefined);
    client.stop();
    pending.hand?.({
      ticket: fakeJwt({ seq: 1 }),
      relayUrl: url,
      worker: 'w1',
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(relay.wss.clients.size).toBe(0);
    expect(relay.controls).toHaveLength(0);
    expect(client.status).toBe('stopped');
  });

  it('dials no data connection and gives the door slot back when stopped while a data ticket was on its way', async () => {
    const relay = new MiniRelay();
    const url = await relay.listen();
    cleanups.push(() => relay.close());
    let seq = 0;
    const pending: { hand?: (t: AdmissionTicket) => void } = {};
    const ticketOf = (expiresInMs: number): AdmissionTicket => {
      seq += 1;
      return {
        ticket: fakeJwt({ seq }),
        relayUrl: url,
        worker: 'w1',
        expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      };
    };
    const manager = {
      ticket: (): Promise<AdmissionTicket> =>
        // The control connection runs on an expired ticket, so a data join has to wait for a fresh one.
        seq === 0
          ? Promise.resolve(ticketOf(-1_000))
          : new Promise<AdmissionTicket>((resolve) => {
              pending.hand = resolve;
            }),
    };
    let released = 0;
    const doorStreams: string[] = [];
    const client = new RelayClient({
      manager,
      log: silentBoxLinkLogger,
      accept: () => true,
      onStream: () => {},
      door: {
        accepts: () => ['web'],
        admit: () => () => {
          released += 1;
        },
        onStream: (stream, _cls, src) => {
          doorStreams.push(src);
          stream.destroy();
        },
      },
      ticketWarmAheadMs: 0,
    });
    cleanups.push(() => client.stop());
    client.start();
    await waitFor(() => client.status === 'connected');
    relay.controls
      .at(-1)
      ?.send(JSON.stringify({ t: 'incoming', session: 'sess-00000009', class: 'web', src: '203.0.113.9' }));
    await waitFor(() => pending.hand !== undefined);
    client.stop();
    pending.hand?.(ticketOf(600_000));
    await waitFor(() => released === 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(relay.dataHellos).toHaveLength(0);
    expect(doorStreams).toHaveLength(0);
    expect(client.status).toBe('stopped');
  });

  it('parks standby data sockets when welcome.standby is advertised, splices on ready, and replenishes', async () => {
    const relay = new MiniRelay();
    relay.standbyMax = 2;
    const url = await relay.listen();
    cleanups.push(() => relay.close());

    const manager = {
      ticket: async (): Promise<AdmissionTicket> => ({
        ticket: fakeJwt({ seq: 1 }),
        relayUrl: url,
        worker: 'w1',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      }),
    };
    const received: Buffer[] = [];
    const doorSrcs: string[] = [];
    const client = new RelayClient({
      manager,
      log: silentBoxLinkLogger,
      accept: () => true,
      onStream: (stream) => {
        void (async () => {
          const chunk = await stream.read();
          if (chunk) received.push(Buffer.from(chunk));
        })();
      },
      door: {
        accepts: () => ['web'],
        admit: () => () => {},
        onStream: (stream, _cls, src) => {
          doorSrcs.push(src);
          stream.destroy();
        },
      },
      ticketWarmAheadMs: 0,
    });
    cleanups.push(() => client.stop());
    client.start();

    // Two standby sockets park immediately after welcome.standby: { max: 2 }.
    await waitFor(() => relay.standbySockets.length === 2);
    expect(client.stats.standbyConnected).toBe(2);

    // Assigning the first standby to an interactive session delivers binary frames immediately and replenishes.
    const first = relay.standbySockets[0];
    expect(first).toBeDefined();
    first?.send(JSON.stringify({ t: 'ready', session: 'ses-standby01', class: 'interactive' }));
    first?.send(Buffer.from('zero-rtt-hello'));
    await waitFor(() => received.length === 1);
    expect(received[0]?.toString('utf8')).toBe('zero-rtt-hello');
    expect(client.stats.standbyUsed).toBe(1);
    await waitFor(() => relay.standbySockets.length === 3);

    // Assigning the second standby to a declared door stream routes to door.onStream.
    const second = relay.standbySockets[1];
    expect(second).toBeDefined();
    second?.send(JSON.stringify({ t: 'ready', session: 'ses-standby02', class: 'web', src: '203.0.113.42' }));
    await waitFor(() => doorSrcs.length === 1);
    expect(doorSrcs).toEqual(['203.0.113.42']);
    expect(client.stats.doorStreams).toBe(1);

    // Stopping closes all remaining parked standby sockets.
    client.stop();
    await waitFor(() => relay.standbySockets.every((s) => s.readyState === WebSocket.CLOSED));
  });

  it('checks per-connection declared classes for web/acme incoming and standby assignments', async () => {
    const relay = new MiniRelay();
    relay.standbyMax = 1;
    const url = await relay.listen();
    cleanups.push(() => relay.close());

    let accepted: ('web' | 'acme')[] = [];
    const doorSrcs: string[] = [];
    const manager = {
      ticket: async (): Promise<AdmissionTicket> => ({
        ticket: fakeJwt({ seq: 1 }),
        relayUrl: url,
        worker: 'w1',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      }),
    };
    const client = new RelayClient({
      manager,
      log: silentBoxLinkLogger,
      accept: () => true,
      onStream: () => {},
      door: {
        accepts: () => accepted,
        admit: () => () => {},
        onStream: (stream, _cls, src) => {
          doorSrcs.push(src);
          stream.destroy();
        },
      },
      random: () => 0,
      backoff: { baseMs: 10, maxMs: 20 },
      ticketWarmAheadMs: 0,
    });
    cleanups.push(() => client.stop());
    client.start();

    await waitFor(() => relay.controls.length === 1 && relay.standbySockets.length === 1);
    const oldControl = relay.controls[0] as WebSocket;
    const oldStandby = relay.standbySockets[0] as WebSocket;
    expect(relay.helloOf(oldControl)?.accepts).toBeUndefined();

    // Pause reads on the old sockets so their close handshakes stay open while a new control connection declares 'web'.
    relay.stallSocket(oldControl);
    relay.stallSocket(oldStandby);
    accepted = ['web'];
    oldControl.send(JSON.stringify({ t: 'drain', retryAfterMs: 0 }));

    await waitFor(
      () =>
        relay.controls.length === 2 && relay.helloOf(relay.controls[1] as WebSocket)?.accepts !== undefined,
    );
    expect(relay.helloOf(relay.controls[1] as WebSocket)?.accepts).toEqual(['web']);

    // Stale incoming on the old control connection that never declared 'web' MUST be refused.
    oldControl.send(
      JSON.stringify({ t: 'incoming', session: 'sess-oldctl01', class: 'web', src: '203.0.113.10' }),
    );
    await waitFor(() => client.stats.doorRefused >= 1);

    // Stale standby parked under the old control connection MUST also be refused for 'web'.
    oldStandby.send(
      JSON.stringify({ t: 'ready', session: 'sess-oldstb01', class: 'web', src: '203.0.113.11' }),
    );
    await waitFor(() => client.stats.doorRefused >= 2);

    await new Promise((r) => setTimeout(r, 50));
    expect(doorSrcs).toEqual([]);
    expect(relay.dataHellos).not.toContain('sess-oldctl01');
  });

  it('releases door slots on early socket close without stream drain and synchronous door.onStream throws', async () => {
    const relay = new MiniRelay();
    relay.standbyMax = 2;
    const url = await relay.listen();
    cleanups.push(() => relay.close());

    let inFlight = 0;
    let mode: 'ignore' | 'throw' = 'ignore';
    let seen = 0;
    const manager = {
      ticket: async (): Promise<AdmissionTicket> => ({
        ticket: fakeJwt({ seq: 1 }),
        relayUrl: url,
        worker: 'w1',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      }),
    };
    const client = new RelayClient({
      manager,
      log: silentBoxLinkLogger,
      accept: () => true,
      onStream: () => {},
      door: {
        accepts: () => ['web'],
        admit: () => {
          inFlight += 1;
          let released = false;
          return () => {
            if (!released) {
              released = true;
              inFlight -= 1;
            }
          };
        },
        onStream: (_stream) => {
          seen += 1;
          if (mode === 'throw') throw new Error('door handler failed');
          // Deliberately leave _stream unread and undestroyed to simulate an early close before consumption.
        },
      },
      ticketWarmAheadMs: 0,
    });
    cleanups.push(() => client.stop());
    client.start();
    await waitFor(() => client.status === 'connected' && relay.standbySockets.length === 2);

    // 1. openData: ws closes before stream is read or destroyed.
    mode = 'ignore';
    relay.controls
      .at(-1)
      ?.send(JSON.stringify({ t: 'incoming', session: 'sess-leak-001', class: 'web', src: '203.0.113.21' }));
    await waitFor(() => seen === 1);
    expect(inFlight).toBe(1);
    relay.dataOf('sess-leak-001')?.close();
    await waitFor(() => inFlight === 0);

    // 2. openData: door.onStream throws synchronously.
    mode = 'throw';
    relay.controls
      .at(-1)
      ?.send(JSON.stringify({ t: 'incoming', session: 'sess-leak-002', class: 'web', src: '203.0.113.22' }));
    await waitFor(() => seen === 2 && client.stats.dataFailures >= 1);
    await waitFor(() => inFlight === 0);

    // 3. openStandby: ws closes before stream is read or destroyed.
    mode = 'ignore';
    const stby1 = relay.standbySockets[0] as WebSocket;
    stby1.send(JSON.stringify({ t: 'ready', session: 'sess-leak-003', class: 'web', src: '203.0.113.23' }));
    await waitFor(() => seen === 3);
    expect(inFlight).toBe(1);
    stby1.close();
    await waitFor(() => inFlight === 0);

    // 4. openStandby: door.onStream throws synchronously.
    mode = 'throw';
    const stby2 = relay.standbySockets[1] as WebSocket;
    stby2.send(JSON.stringify({ t: 'ready', session: 'sess-leak-004', class: 'web', src: '203.0.113.24' }));
    await waitFor(() => seen === 4 && client.stats.dataFailures >= 2);
    await waitFor(() => inFlight === 0);
  });
});
