/**
 * Concurrent tab isolation tests for `CdpBrowserDriver`: verifies that concurrent Digger turns inside one pod never
 * attach to the same browser tab, serialize target picking/creation, release claims on close, close tabs they created,
 * and avoid stealing another turn's tab during `focusOrigin`.
 */
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CdpBrowserDriver } from './cdp.js';

interface FakeTarget {
  targetId: string;
  url: string;
}

interface FakeCdpServer {
  url: string;
  targets: FakeTarget[];
  createdTargets: string[];
  closedTargets: string[];
  close(): Promise<void>;
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeServerFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x81, len]), payload]);
  }
  const head = Buffer.alloc(4);
  head[0] = 0x81;
  head[1] = 126;
  head.writeUInt16BE(len, 2);
  return Buffer.concat([head, payload]);
}

async function startFakeCdp(initialTargets: FakeTarget[]): Promise<FakeCdpServer> {
  const targets = initialTargets.map((t) => ({ ...t }));
  const createdTargets: string[] = [];
  const closedTargets: string[] = [];
  const sockets = new Set<Socket>();
  let nextTarget = 1;
  let nextSession = 1;

  const server: Server = createServer((req, res) => {
    if (req.url === '/json/version') {
      const addr = server.address() as AddressInfo;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${addr.port}/devtools/browser/fake` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const key = String(req.headers['sec-websocket-key'] ?? '');
    const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const sessionTargets = new Map<string, string>();
    let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);

    const handleCommand = (raw: string) => {
      const msg = JSON.parse(raw) as {
        id: number;
        method: string;
        params?: Record<string, unknown>;
        sessionId?: string;
      };
      const reply = (result: Record<string, unknown> = {}) => {
        if (!socket.destroyed) socket.write(encodeServerFrame(JSON.stringify({ id: msg.id, result })));
      };

      switch (msg.method) {
        case 'Target.getTargets':
          reply({
            targetInfos: targets.map((t) => ({ targetId: t.targetId, type: 'page', url: t.url })),
          });
          return;
        case 'Target.createTarget': {
          const targetId = `created-${nextTarget++}`;
          const url = typeof msg.params?.url === 'string' ? msg.params.url : 'about:blank';
          targets.push({ targetId, url });
          createdTargets.push(targetId);
          // Slight async delay to exercise concurrent Target.getTargets / Target.createTarget races.
          setTimeout(() => reply({ targetId }), 5);
          return;
        }
        case 'Target.closeTarget': {
          const id = String(msg.params?.targetId ?? '');
          closedTargets.push(id);
          const idx = targets.findIndex((t) => t.targetId === id);
          if (idx >= 0) targets.splice(idx, 1);
          reply({ success: true });
          return;
        }
        case 'Target.attachToTarget': {
          const targetId = String(msg.params?.targetId ?? '');
          const sessionId = `sess-${nextSession++}`;
          sessionTargets.set(sessionId, targetId);
          reply({ sessionId });
          return;
        }
        case 'Target.detachFromTarget':
          reply({});
          return;
        case 'Page.getFrameTree': {
          const targetId = msg.sessionId ? sessionTargets.get(msg.sessionId) : undefined;
          const target = targets.find((t) => t.targetId === targetId);
          reply({
            frameTree: { frame: { id: `frame-${targetId ?? '0'}`, url: target?.url ?? 'about:blank' } },
          });
          return;
        }
        case 'Runtime.evaluate': {
          const targetId = msg.sessionId ? sessionTargets.get(msg.sessionId) : undefined;
          const target = targets.find((t) => t.targetId === targetId);
          if (msg.params?.expression === 'window.location.href') {
            reply({ result: { value: target?.url ?? 'about:blank' } });
            return;
          }
          reply({ result: { value: true } });
          return;
        }
        default:
          reply({});
      }
    };

    socket.on('data', (chunk) => {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      buf = Buffer.concat([buf, part]);
      for (;;) {
        if (buf.length < 2) return;
        const opcode = (buf[0] as number) & 0x0f;
        const masked = ((buf[1] as number) & 0x80) !== 0;
        let len = (buf[1] as number) & 0x7f;
        let at = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          at = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          at = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < at + maskLen + len) return;
        const mask = masked ? buf.subarray(at, at + 4) : null;
        const payload = Buffer.from(buf.subarray(at + maskLen, at + maskLen + len));
        buf = buf.subarray(at + maskLen + len);
        if (mask) {
          for (let i = 0; i < payload.length; i++) {
            payload[i] = (payload[i] as number) ^ (mask[i % 4] as number);
          }
        }
        if (opcode === 0x8) {
          socket.destroy();
          return;
        }
        if (opcode === 0x1) handleCommand(payload.toString('utf8'));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    targets,
    createdTargets,
    closedTargets,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('CdpBrowserDriver concurrent tab isolation', () => {
  const servers: FakeCdpServer[] = [];
  const drivers: CdpBrowserDriver[] = [];

  afterEach(async () => {
    for (const d of drivers.splice(0)) d.close();
    for (const s of servers.splice(0)) await s.close();
  });

  it('gives simultaneous drivers distinct targets, closes created tabs on close, and releases reused tabs', async () => {
    const cdp = await startFakeCdp([{ targetId: 'initial-blank', url: 'about:blank' }]);
    servers.push(cdp);

    const opts = { signal: new AbortController().signal, timeoutMs: 5_000 };
    const d1 = new CdpBrowserDriver(cdp.url);
    const d2 = new CdpBrowserDriver(cdp.url);
    const d3 = new CdpBrowserDriver(cdp.url);
    drivers.push(d1, d2, d3);

    await Promise.all([d1.currentUrl(opts), d2.currentUrl(opts), d3.currentUrl(opts)]);

    const targetOf = (d: CdpBrowserDriver) => d.currentPagePin()?.split(':')[0] ?? null;
    const t1 = targetOf(d1);
    const t2 = targetOf(d2);
    const t3 = targetOf(d3);

    expect(t1).toBe('initial-blank');
    expect(new Set([t1, t2, t3]).size).toBe(3);
    expect(cdp.createdTargets).toEqual([t2, t3]);

    // Closing drivers that created tabs closes those tabs; closing the driver that reused the initial blank keeps it.
    d2.close();
    d3.close();
    d1.close();

    // Wait briefly for the async Target.closeTarget RPCs to land on loopback.
    for (let i = 0; i < 40 && cdp.closedTargets.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(cdp.closedTargets.sort()).toEqual([t2, t3].sort());
    expect(cdp.closedTargets).not.toContain('initial-blank');

    // Once d1 closed, a subsequent driver reuses the freed initial-blank tab.
    const d4 = new CdpBrowserDriver(cdp.url);
    drivers.push(d4);
    await d4.currentUrl(opts);
    expect(targetOf(d4)).toBe('initial-blank');
  });

  it('never steals another concurrent driver’s tab during focusOrigin', async () => {
    const cdp = await startFakeCdp([
      { targetId: 'blank-1', url: 'about:blank' },
      { targetId: 'blank-2', url: 'about:blank' },
    ]);
    servers.push(cdp);

    const opts = { signal: new AbortController().signal, timeoutMs: 5_000 };
    const d1 = new CdpBrowserDriver(cdp.url);
    const d2 = new CdpBrowserDriver(cdp.url);
    drivers.push(d1, d2);

    await Promise.all([d1.currentUrl(opts), d2.currentUrl(opts)]);
    // Simulate d1 having navigated its claimed tab to example.com.
    const t1Id = d1.currentPagePin()?.split(':')[0];
    const t1 = cdp.targets.find((t) => t.targetId === t1Id);
    if (t1) t1.url = 'https://example.com/login';

    // d2 must not hijack d1's claimed tab even though it matches https://example.com.
    const focused = await d2.focusOrigin('https://example.com', undefined, opts);
    expect(focused).toBeNull();
    expect(d2.currentPagePin()?.split(':')[0]).not.toBe(t1Id);

    // An unclaimed popup tab with the same origin IS fair game for d2.
    cdp.targets.push({ targetId: 'popup-login', url: 'https://example.com/oauth' });
    const focusedPopup = await d2.focusOrigin('https://example.com', undefined, opts);
    expect(focusedPopup).toBe('https://example.com');
    expect(d2.currentPagePin()?.split(':')[0]).toBe('popup-login');
  });
});
