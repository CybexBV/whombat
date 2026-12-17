/**
 * The browser ADB session's pieces without a database: the ticket's shapes, the fresh reading that must allow it, the
 * daemon's one-byte handshake on its browser socket, and the bytes between that socket and a session stream (raw both
 * ways, paced, closed from either side and at the deadline).
 */
import { mkdtempSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LinkGatewayStatus } from '@whombat/core';
import { ConsoleMessageDecoder, encodeConsoleMessages } from '@whombat/protocol/console';
import type { Frame } from '@whombat/protocol/frame';
import { afterEach, describe, expect, it } from 'vitest';
import { STREAM_RESET } from '../managed/ports';
import { SessionStream } from '../managed/session/streams';
import {
  isLinkGatewayBrowserConsole,
  LINK_GATEWAY_BROWSER_TEXT,
  LinkGatewayBrowserTicket,
  linkGatewayBrowserBlock,
  linkGatewayBrowserSocketPath,
  linkGatewayBrowserTarget,
} from './browser';
import {
  type BrowserSocket,
  BrowserSocketError,
  connectBrowserSocket,
  pumpBrowserConsole,
} from './browser-stream';
import { exampleStatus } from './testing';

const TOKEN = 'a'.repeat(64);

describe('the ticket', () => {
  it('is the SHA-256 of the token’s UTF-8 bytes, behind its own prefix', () => {
    const target = linkGatewayBrowserTarget(TOKEN);
    expect(target).toMatch(/^[0-9a-f]{64}$/);
    expect(target).toBe('ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb');
    expect(LinkGatewayBrowserTicket.safeParse({ sessionId: `pixel-${target}`, token: TOKEN }).success).toBe(
      true,
    );
    expect(isLinkGatewayBrowserConsole(`pixel-${target}`)).toBe(true);
    // A hosts console never starts with it.
    expect(isLinkGatewayBrowserConsole('cs_0123')).toBe(false);
  });

  it.each([
    ['upper-case token', { sessionId: `pixel-${'b'.repeat(64)}`, token: 'A'.repeat(64) }],
    ['short token', { sessionId: `pixel-${'b'.repeat(64)}`, token: 'a'.repeat(63) }],
    ['a path in the id', { sessionId: 'pixel-../../adb.sock', token: TOKEN }],
    ['a longer id', { sessionId: `pixel-${'b'.repeat(64)}0`, token: TOKEN }],
    ['another prefix', { sessionId: `pixel_${'b'.repeat(64)}`, token: TOKEN }],
    ['a newline', { sessionId: `pixel-${'b'.repeat(64)}\n`, token: TOKEN }],
    ['an extra field', { sessionId: `pixel-${'b'.repeat(64)}`, token: TOKEN, burrow: 'x' }],
  ])('refuses %s', (_name, ticket) => {
    expect(LinkGatewayBrowserTicket.safeParse(ticket).success).toBe(false);
  });

  it('uses the browser socket beside the control socket, never the CLI’s', () => {
    expect(linkGatewayBrowserSocketPath('/run/whombat-link-gateway/control.sock')).toBe(
      '/run/whombat-link-gateway/browser.sock',
    );
    expect(linkGatewayBrowserSocketPath('/run/whombat-link-gateway/browser.sock')).toBeNull();
    expect(linkGatewayBrowserSocketPath(null)).toBeNull();
  });
});

describe('the fresh reading', () => {
  const ok = (): LinkGatewayStatus => ({
    ...exampleStatus(),
    adb: { enabled: true, state: 'ready', session: 'closed', remaining_s: 0 },
  });
  const report = () => exampleStatus().phone.report as NonNullable<LinkGatewayStatus['phone']['report']>;
  const t = LINK_GATEWAY_BROWSER_TEXT;

  it('allows a fresh, idle, paired Pixel with ADB free', () => {
    expect(linkGatewayBrowserBlock(ok())).toBeNull();
  });

  it('only accepts silence with a recent affirmative Android check for the stopped Gateway', () => {
    const s = ok();
    const adb = {
      enabled: true,
      state: 'ready',
      session: 'closed',
      remaining_s: 0,
      version: '0.21.0',
      running: false,
      idle: true,
    } as const;
    for (const state of ['unreachable', 'absent'] as const) {
      const silent = { ...s, phone: { state }, adb };
      expect(linkGatewayBrowserBlock(silent)).toBeNull();
      for (const override of [
        { idle: false },
        { idle: undefined },
        { running: true },
        { enabled: false },
        { version: undefined },
        { state: 'unauthorized' as const },
      ]) {
        expect(linkGatewayBrowserBlock({ ...silent, adb: { ...adb, ...override } })).toBe(t.stale);
      }
      const claimed = { ...silent, adb: { ...adb, session: 'connected' as const } };
      expect(linkGatewayBrowserBlock(claimed)).toBe(t.busy);
      expect(linkGatewayBrowserBlock(claimed, true)).toBeNull();
    }
    for (const state of ['not_enabled', 'slow_down', 'wrong_key'] as const)
      expect(linkGatewayBrowserBlock({ ...s, phone: { state }, adb })).toBe(t.stale);
  });

  it.each<[string, (s: LinkGatewayStatus) => LinkGatewayStatus, string]>([
    ['no lease', (s) => ({ ...s, lease: { state: 'none' } }), t.blocked],
    ['no ADB on the daemon', ({ adb: _, ...s }) => s as LinkGatewayStatus, t.blocked],
    ['the backup in use', (s) => ({ ...s, failover: { ...s.failover, state: 'active' } }), t.backup],
    ['no reading', (s) => ({ ...s, phone: { state: 'unreachable' } }), t.stale],
    ['an old reading', (s) => ({ ...s, phone: { ...s.phone, age_s: 16 } }), t.stale],
    [
      'the guard held',
      (s) => ({
        ...s,
        phone: { ...s.phone, report: { ...report(), guard: { held: true, remaining_s: 60 } } },
      }),
      t.backup,
    ],
    ...(['ringing', 'call', 'texting', 'unknown'] as const).map(
      (line): [string, (s: LinkGatewayStatus) => LinkGatewayStatus, string] => [
        `the line ${line}`,
        (s) => ({
          ...s,
          phone: { ...s.phone, report: { ...report(), link: { ...report().link, line } } },
        }),
        t.notIdle,
      ],
    ),
    [
      'another ADB session',
      (s) => ({ ...s, adb: { enabled: true, state: 'ready', session: 'waiting', remaining_s: 30 } }),
      t.busy,
    ],
  ])('refuses with %s', (_name, change, words) => {
    expect(linkGatewayBrowserBlock(change(ok()))).toBe(words);
  });
});

/* The daemon's browser socket ------------------------------------------------------------------------------------- */

const servers: Server[] = [];
const peers: Socket[] = [];
afterEach(async () => {
  for (const p of peers.splice(0)) p.destroy();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

function socketPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'lgb-')), 'browser.sock');
}

/** A stand-in for the daemon's browser socket: `greet` runs for each connection. */
async function daemon(path: string, greet: (peer: Socket) => void): Promise<Server> {
  const server = createServer((peer) => {
    peers.push(peer);
    peer.on('error', () => {});
    greet(peer);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return server;
}

async function until<T>(fn: () => T | undefined | null | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof BrowserSocketError ? e.code : 'other'),
  );

describe('the daemon’s handshake', () => {
  it('waits for its byte, keeps what came after it and stays paused', async () => {
    const path = socketPath();
    await daemon(path, (peer) => peer.write(Buffer.from([1, 0x43, 0x4e])));
    const b = await connectBrowserSocket(path, { ackMs: 2000 });
    expect(b.early && [...b.early]).toEqual([0x43, 0x4e]);
    expect(b.socket.isPaused()).toBe(true);
    b.socket.destroy();
  });

  it('refuses another first byte, silence, a missing socket and an abort', async () => {
    const wrong = socketPath();
    await daemon(wrong, (peer) => peer.write(Buffer.from([2])));
    expect(await failure(connectBrowserSocket(wrong, { ackMs: 2000 }))).toBe('bad_ack');
    const quiet = socketPath();
    await daemon(quiet, () => {});
    expect(await failure(connectBrowserSocket(quiet, { ackMs: 150 }))).toBe('timeout');
    expect(await failure(connectBrowserSocket(socketPath(), { ackMs: 300 }))).toBe('no_socket');
    const abort = new AbortController();
    const waiting = failure(connectBrowserSocket(quiet, { ackMs: 2000, signal: abort.signal }));
    abort.abort();
    expect(await waiting).toBe('aborted');
    const closing = socketPath();
    await daemon(closing, (peer) => peer.end());
    expect(await failure(connectBrowserSocket(closing, { ackMs: 2000 }))).toBe('closed');
  });
});

/* The pump -------------------------------------------------------------------------------------------------------- */

/** A session stream whose frames toward the client are kept, with a small window so credit matters. */
function sessionStream(window = 64 * 1024) {
  const sent: Frame[] = [];
  const stream = new SessionStream(
    1,
    async (f) => {
      sent.push(f);
    },
    {
      initialSendCredit: window,
      window,
    },
  );
  const messages = () => {
    const d = new ConsoleMessageDecoder();
    return sent.flatMap((f) => (f.type === 'data' ? d.push(f.payload) : []));
  };
  const received = () => Buffer.concat(messages());
  const credit = (n: number) => stream.receive({ type: 'credit', streamId: 1, credit: n });
  const fromClient = (bytes: Uint8Array) => stream.receive({ type: 'data', streamId: 1, payload: bytes });
  return { stream, sent, received, credit, fromClient };
}

/** A connected browser socket and the daemon's side of it. */
async function connected(early: number[] = []): Promise<{ browser: BrowserSocket; peer: Socket }> {
  const path = socketPath();
  let peer: Socket | null = null;
  await daemon(path, (p) => {
    peer = p;
    p.write(Buffer.from([1, ...early]));
  });
  const browser = await connectBrowserSocket(path, { ackMs: 2000 });
  return { browser, peer: await until(() => peer) };
}

describe('the bytes', () => {
  it('carries raw bytes both ways unchanged, in console framing', async () => {
    const { browser, peer } = await connected([0x00, 0xff]);
    const s = sessionStream();
    let closedCount = 0;
    const opened = pumpBrowserConsole(s, browser, {
      endsAt: Date.now() + 60_000,
      onClosed: () => closedCount++,
    });
    expect(opened.meta).toEqual({ kind: 'console', protocol: 'adb' });
    const run = opened.run?.();
    const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    peer.write(all);
    await until(() => s.received().length === 258);
    expect(s.received()).toEqual(Buffer.concat([Buffer.from([0x00, 0xff]), all]));
    // From the client: framed messages, split anywhere across DATA frames, reach the daemon unframed.
    const up: Buffer[] = [];
    peer.on('data', (c: Buffer) => up.push(c));
    const framed = encodeConsoleMessages([new Uint8Array([0x43, 0x4e, 0x58, 0x4e]), new Uint8Array(all)]);
    expect(s.fromClient(framed.subarray(0, 3))).toBeNull();
    expect(s.fromClient(framed.subarray(3))).toBeNull();
    await until(() => Buffer.concat(up).length === 260);
    expect(Buffer.concat(up)).toEqual(Buffer.concat([Buffer.from('CNXN'), all]));
    // The daemon closing ENDs the stream, once.
    peer.end();
    await run;
    expect(s.sent.at(-1)).toEqual({ type: 'end', streamId: 1 });
    expect(closedCount).toBe(1);
  });

  it('pauses the daemon while the client gives no credit, then catches up', async () => {
    const { browser, peer } = await connected();
    const s = sessionStream(16 * 1024);
    const opened = pumpBrowserConsole(s, browser, {
      endsAt: Date.now() + 60_000,
      onClosed: () => {},
      highWater: 32 * 1024,
    });
    const run = opened.run?.();
    const big = Buffer.alloc(512 * 1024, 7);
    peer.write(big);
    // Credit runs out at 16 KiB: the socket stops reading once 32 KiB wait.
    await until(() => browser.socket.isPaused());
    expect(s.received().length).toBeLessThan(big.length);
    // Credit back as the client reads: everything arrives, in order.
    while (s.received().length < big.length) {
      s.credit(16 * 1024);
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(s.received()).toEqual(big);
    peer.destroy();
    s.credit(1024);
    await run;
  });

  it('closes the daemon’s side when the client resets or ends, and at the deadline', async () => {
    const reset = await connected();
    const a = sessionStream();
    let closedA = 0;
    void pumpBrowserConsole(a, reset.browser, {
      endsAt: Date.now() + 60_000,
      onClosed: () => closedA++,
    }).run?.();
    a.stream.receive({ type: 'reset', streamId: 1, code: STREAM_RESET.cancelled });
    await until(() => reset.peer.destroyed || reset.peer.readableEnded);
    await until(() => closedA === 1);

    const ended = await connected();
    const b = sessionStream();
    const runB = pumpBrowserConsole(b, ended.browser, {
      endsAt: Date.now() + 60_000,
      onClosed: () => {},
    }).run?.();
    let sawEnd = false;
    ended.peer.on('end', () => {
      sawEnd = true;
      ended.peer.end();
    });
    ended.peer.resume();
    b.stream.receive({ type: 'end', streamId: 1 });
    await until(() => sawEnd);
    await runB;

    const late = await connected();
    const c = sessionStream();
    const started = Date.now();
    const runC = pumpBrowserConsole(c, late.browser, {
      endsAt: Date.now() + 150,
      onClosed: () => {},
    }).run?.();
    await until(() => late.peer.destroyed || late.peer.readableEnded);
    await runC;
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    expect(c.sent.at(-1)).toEqual({ type: 'end', streamId: 1 });
  });

  it('resets on bad framing and closes the daemon’s side', async () => {
    const { browser, peer } = await connected();
    const s = sessionStream();
    const run = pumpBrowserConsole(s, browser, { endsAt: Date.now() + 60_000, onClosed: () => {} }).run?.();
    // A message announcing more than the console's 2 MiB bound.
    s.fromClient(new Uint8Array([0xff, 0xff, 0xff, 0xff, 1]));
    await until(() => s.stream.resetCode === STREAM_RESET.protocolError);
    await until(() => peer.destroyed || peer.readableEnded);
    await run;
  });
});
