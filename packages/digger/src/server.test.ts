import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DIGGER_PROTOCOL_VERSION,
  DIGGER_SESSION_PREFIX,
  type DiggerClientMessage,
  type DiggerServerMessage,
  type DiggerTurnStart,
  parseDiggerServerLine,
} from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundleForTest } from '../../../scripts/vitest-bundle.js';
import { attachLineReader, writeDiggerMessage } from './framing';
import type { TurnContext, TurnResult, TurnRunner } from './runner';
import { DEFAULT_MAX_CONCURRENT_TURNS, DIGGER_VERSION, DiggerServer, MAX_CONCURRENT_TURNS } from './server';
import { DIGGER_SKELETON_REPLY, SkeletonTurnRunner } from './skeleton';

const MAIN_TS = fileURLToPath(new URL('./main.ts', import.meta.url));

function makeStart(over: Partial<DiggerTurnStart> = {}): DiggerTurnStart {
  return {
    type: 'turn.start',
    dispatchId: 'dsp_1',
    attempt: 1,
    resumeSessionId: null,
    prompt: 'Hello Digger',
    attachments: [],
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    fast: null,
    cwd: '/tmp',
    sandbox: 'read-only',
    network: false,
    mcp: { url: 'http://127.0.0.1:47100/mcp', token: 'tok_1' },
    policy: { rules: [{ tools: ['*'], action: 'block' }], default: 'block' },
    persona: { soul: 'You are Dusty.', whombat: 'Be brief.' },
    replyLanguage: 'en',
    braveApiKey: null,
    disabledSkills: [],
    route: { kind: 'none' },
    ...over,
  };
}

class TestClient {
  readonly socket: Socket;
  readonly received: DiggerServerMessage[] = [];
  /** Lines the runner's own parser would refuse (and fail the turn on). */
  readonly refused: string[] = [];
  readonly #waiters: (() => void)[] = [];
  closed = false;

  constructor(socketPath: string) {
    this.socket = connect(socketPath);
    this.socket.on('error', () => {});
    attachLineReader(this.socket, {
      onLine: (line) => {
        const parsed = parseDiggerServerLine(line);
        if (parsed.ok) this.received.push(parsed.message);
        else this.refused.push(line.slice(0, 200));
        for (const wake of this.#waiters.splice(0)) wake();
      },
      onOversized: () => {
        this.socket.destroy();
      },
      onClose: () => {
        this.closed = true;
        for (const wake of this.#waiters.splice(0)) wake();
      },
    });
  }

  send(msg: DiggerClientMessage): void {
    writeDiggerMessage(this.socket, msg);
  }

  sendRaw(raw: string): void {
    this.socket.write(raw);
  }

  async waitFor(
    predicate: (msgs: DiggerServerMessage[]) => boolean,
    timeoutMs = 5_000,
  ): Promise<DiggerServerMessage[]> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate(this.received)) {
      if (this.closed)
        throw new Error(`socket closed while waiting; received=${JSON.stringify(this.received)}`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting; received=${JSON.stringify(this.received)}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(left, 50));
        t.unref?.();
        this.#waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    return this.received;
  }

  async handshake(): Promise<void> {
    this.send({ type: 'hello', v: DIGGER_PROTOCOL_VERSION });
    await this.waitFor((m) => m.some((x) => x.type === 'ready'));
  }

  close(): void {
    this.socket.destroy();
  }
}

describe('DiggerServer over a unix socket', () => {
  let dir: string;
  let servers: DiggerServer[];
  let clients: TestClient[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wb-digger-'));
    servers = [];
    clients = [];
  });

  afterEach(async () => {
    for (const c of clients) c.close();
    for (const s of servers) await s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function startServer(
    options: Partial<Omit<ConstructorParameters<typeof DiggerServer>[0], 'socketPath'>> = {},
  ) {
    const server = new DiggerServer({
      socketPath: join(dir, 'digger.sock'),
      runner: new SkeletonTurnRunner(),
      ...options,
    });
    await server.listen();
    servers.push(server);
    return server;
  }

  function openClient(socketPath: string): TestClient {
    const client = new TestClient(socketPath);
    clients.push(client);
    return client;
  }

  it('answers a turn with the fixed reply, reports a digger:<uuid> session, resumes warm, and forgets on session.forget', async () => {
    const server = await startServer();

    const c1 = openClient(server.socketPath);
    await c1.handshake();
    c1.send(makeStart({ dispatchId: 'dsp_1' }));
    await c1.waitFor((m) => m.some((x) => x.type === 'turn.done'));

    const ready = c1.received.find((m) => m.type === 'ready');
    expect(ready).toEqual({ type: 'ready', v: DIGGER_PROTOCOL_VERSION, version: DIGGER_VERSION });

    const events = c1.received
      .filter((m): m is Extract<DiggerServerMessage, { type: 'turn.event' }> => m.type === 'turn.event')
      .map((m) => m.event);
    const sessionEv = events.find((e) => e.type === 'session');
    expect(sessionEv?.type).toBe('session');
    const sessionId = sessionEv?.type === 'session' ? sessionEv.sessionId : '';
    expect(sessionId).toMatch(
      new RegExp(`^${DIGGER_SESSION_PREFIX}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`),
    );
    expect(events.find((e) => e.type === 'final')).toMatchObject({
      type: 'final',
      text: DIGGER_SKELETON_REPLY,
    });
    expect(c1.received.at(-1)).toEqual({ type: 'turn.done', dispatchId: 'dsp_1', stopReason: 'end_turn' });
    c1.close();

    // Resuming the warm session keeps the same session id.
    const c2 = openClient(server.socketPath);
    await c2.handshake();
    c2.send(makeStart({ dispatchId: 'dsp_2', resumeSessionId: sessionId }));
    await c2.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    const resumedSession = c2.received.find(
      (m): m is Extract<DiggerServerMessage, { type: 'turn.event' }> =>
        m.type === 'turn.event' && m.event.type === 'session',
    );
    expect(resumedSession?.event).toEqual({ type: 'session', sessionId });
    c2.close();

    // Forgetting drops the warm copy so the next turn mints a new session.
    const c3 = openClient(server.socketPath);
    await c3.handshake();
    c3.send({ type: 'session.forget', sessionId });
    await c3.waitFor((m) => m.some((x) => x.type === 'session.forgotten'));
    expect(c3.received.find((m) => m.type === 'session.forgotten')).toEqual({
      type: 'session.forgotten',
      sessionId,
      dropped: true,
    });
    c3.send({ type: 'session.forget', sessionId });
    await c3.waitFor((m) => m.filter((x) => x.type === 'session.forgotten').length === 2);
    expect(c3.received.filter((m) => m.type === 'session.forgotten')[1]).toEqual({
      type: 'session.forgotten',
      sessionId,
      dropped: false,
    });
    c3.send(makeStart({ dispatchId: 'dsp_3', resumeSessionId: sessionId }));
    await c3.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    const freshSession = c3.received.find(
      (m): m is Extract<DiggerServerMessage, { type: 'turn.event' }> =>
        m.type === 'turn.event' && m.event.type === 'session',
    );
    expect(freshSession?.event.type === 'session' ? freshSession.event.sessionId : '').not.toBe(sessionId);
  });

  it('runs strictly one turn at a time when maxConcurrentTurns is 1 and supports cancelling a queued turn', async () => {
    const order: string[] = [];
    let activeNow = 0;
    let maxActive = 0;
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const firstReady = new Promise<void>((r) => {
      firstStarted = r;
    });
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const runner: TurnRunner = {
      async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
        activeNow += 1;
        maxActive = Math.max(maxActive, activeNow);
        order.push(`start:${start.dispatchId}`);
        ctx.emit({ type: 'session', sessionId: `digger:${start.dispatchId}` });
        if (start.dispatchId === 'dsp_first') {
          firstStarted();
          await firstGate;
        }
        order.push(`end:${start.dispatchId}`);
        activeNow -= 1;
        ctx.emit({ type: 'final', text: `reply:${start.dispatchId}` });
        return { stopReason: 'end_turn' };
      },
    };
    const server = await startServer({ runner, maxConcurrentTurns: 1 });

    const c1 = openClient(server.socketPath);
    const c2 = openClient(server.socketPath);
    const c3 = openClient(server.socketPath);
    await Promise.all([c1.handshake(), c2.handshake(), c3.handshake()]);

    c1.send(makeStart({ dispatchId: 'dsp_first' }));
    await firstReady;

    // Second and third arrive while the first is running.
    c2.send(makeStart({ dispatchId: 'dsp_queued_cancel' }));
    c3.send(makeStart({ dispatchId: 'dsp_third' }));

    // Cancel the queued second turn before releasing the first.
    c2.send({ type: 'turn.cancel', dispatchId: 'dsp_queued_cancel', reason: 'cancelled' });
    await c2.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    expect(c2.received.at(-1)).toEqual({
      type: 'turn.done',
      dispatchId: 'dsp_queued_cancel',
      stopReason: 'cancelled',
    });

    // Release the first turn; the third runs only after the first ends.
    releaseFirst();
    await Promise.all([
      c1.waitFor((m) => m.some((x) => x.type === 'turn.done')),
      c3.waitFor((m) => m.some((x) => x.type === 'turn.done')),
    ]);

    expect(maxActive).toBe(1);
    expect(order).toEqual(['start:dsp_first', 'end:dsp_first', 'start:dsp_third', 'end:dsp_third']);
  });

  it('handles cancel, steer and keyed asks on a running turn', async () => {
    const steers: string[] = [];
    let askReply: unknown = null;
    let startedResolve!: () => void;
    const started = new Promise<void>((r) => {
      startedResolve = r;
    });

    const runner: TurnRunner = {
      async run(start, ctx): Promise<TurnResult> {
        ctx.emit({ type: 'session', sessionId: `digger:${start.dispatchId}` });
        if (start.dispatchId === 'dsp_cancel') {
          startedResolve();
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) return resolve();
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return { stopReason: 'cancelled' };
        }
        const unsub = ctx.onSteer((s) => {
          steers.push(s.prompt);
          ctx.steered(s.id);
        });
        try {
          askReply = await ctx.ask({ keyId: 'web.browse', tool: 'web_search', detail: 'example.com' });
          ctx.emit({ type: 'final', text: 'Done after ask.' });
          return { stopReason: 'end_turn' };
        } finally {
          unsub();
        }
      },
    };
    const server = await startServer({ runner, maxConcurrentTurns: 1 });

    // Cancel an active turn.
    const cCancel = openClient(server.socketPath);
    await cCancel.handshake();
    cCancel.send(makeStart({ dispatchId: 'dsp_cancel' }));
    await started;
    cCancel.send({ type: 'turn.cancel', dispatchId: 'dsp_cancel', reason: 'user stopped' });
    await cCancel.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    expect(cCancel.received.at(-1)).toEqual({
      type: 'turn.done',
      dispatchId: 'dsp_cancel',
      stopReason: 'cancelled',
    });

    // Steer and answer a keyed ask on the next turn.
    const cAsk = openClient(server.socketPath);
    await cAsk.handshake();
    cAsk.send(makeStart({ dispatchId: 'dsp_ask' }));
    await cAsk.waitFor((m) => m.some((x) => x.type === 'turn.ask'));
    const askMsg = cAsk.received.find(
      (m): m is Extract<DiggerServerMessage, { type: 'turn.ask' }> => m.type === 'turn.ask',
    );
    expect(askMsg).toMatchObject({ keyId: 'web.browse', tool: 'web_search', detail: 'example.com' });

    cAsk.send({ type: 'turn.steer', dispatchId: 'dsp_ask', id: 'msg_steer_1', prompt: 'Check DNS too.' });
    await cAsk.waitFor((m) => m.some((x) => x.type === 'turn.steered'));
    expect(cAsk.received.find((m) => m.type === 'turn.steered')).toEqual({
      type: 'turn.steered',
      dispatchId: 'dsp_ask',
      id: 'msg_steer_1',
    });

    if (!askMsg) throw new Error('expected turn.ask');
    cAsk.send({
      type: 'turn.ask_answer',
      dispatchId: 'dsp_ask',
      askId: askMsg.askId,
      allow: true,
      reason: 'allowed once',
    });
    await cAsk.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    expect(steers).toEqual(['Check DNS too.']);
    expect(askReply).toEqual({ allow: true, reason: 'allowed once' });
  });

  it('rejects malformed lines, bad handshakes and oversized lines without crashing the server', async () => {
    const server = await startServer({ maxLineBytes: 512 });

    // Malformed JSON.
    const badJson = openClient(server.socketPath);
    badJson.sendRaw('{broken\n');
    await badJson.waitFor((m) => m.some((x) => x.type === 'protocol.error'));
    expect(badJson.received[0]).toMatchObject({ type: 'protocol.error' });

    // Missing handshake.
    const noHello = openClient(server.socketPath);
    noHello.send({ type: 'session.forget', sessionId: 'digger:1' });
    await noHello.waitFor((m) => m.some((x) => x.type === 'protocol.error'));
    expect(noHello.received[0]).toMatchObject({ type: 'protocol.error' });

    // Oversized line.
    const big = openClient(server.socketPath);
    big.sendRaw(`${'x'.repeat(600)}\n`);
    await big.waitFor((m) => m.some((x) => x.type === 'protocol.error'));
    expect(big.received[0]).toMatchObject({ type: 'protocol.error' });

    // Server still serves a valid client afterwards.
    const good = openClient(server.socketPath);
    await good.handshake();
    good.send(makeStart({ dispatchId: 'dsp_after_errors' }));
    await good.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    expect(good.received.at(-1)).toEqual({
      type: 'turn.done',
      dispatchId: 'dsp_after_errors',
      stopReason: 'end_turn',
    });
  });

  // main.ts runs bundled, as a release ships it, so the child starts in a fraction of a second; the long timeout only
  // bounds a hung child, so a busy machine can never fail this by being slow.
  it('starts via main.ts subprocess, prints ready, serves a turn and stops cleanly on SIGTERM', async () => {
    const socketPath = join(dir, 'main.sock');
    const profileDir = join(dir, 'profile');
    const main = await bundleForTest(MAIN_TS);
    const child = spawn(
      process.execPath,
      [main, '--socket', socketPath, '--profile', profileDir, '--max-turns', '2'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, WHOMBAT_DIGGER_ALLOW_SCRIPTED: '1' },
      },
    );
    try {
      const readyLine = await new Promise<string>((resolve, reject) => {
        let buf = '';
        child.stdout.on('data', (d: Buffer) => {
          buf += d.toString('utf8');
          const nl = buf.indexOf('\n');
          if (nl >= 0) resolve(buf.slice(0, nl));
        });
        child.once('exit', (code) => reject(new Error(`digger exited early (${code})`)));
      });
      expect(JSON.parse(readyLine)).toEqual({ ready: true, socket: socketPath, version: DIGGER_VERSION });

      const client = openClient(socketPath);
      await client.handshake();
      client.send(makeStart({ dispatchId: 'dsp_proc' }));
      await client.waitFor((m) => m.some((x) => x.type === 'turn.done'));
      expect(client.received.at(-1)).toEqual({
        type: 'turn.done',
        dispatchId: 'dsp_proc',
        stopReason: 'end_turn',
      });
      client.close();

      const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
      expect(existsSync(socketPath)).toBe(false);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }, 30_000);

  it('defaults maxConcurrentTurns to 4 and clamps configured values to 1..16', async () => {
    const def = await startServer();
    expect(def.maxConcurrentTurns).toBe(DEFAULT_MAX_CONCURRENT_TURNS);
    expect(def.maxConcurrentTurns).toBe(4);

    const low = new DiggerServer({
      socketPath: join(dir, 'low.sock'),
      runner: new SkeletonTurnRunner(),
      maxConcurrentTurns: 0,
    });
    expect(low.maxConcurrentTurns).toBe(1);

    const high = new DiggerServer({
      socketPath: join(dir, 'high.sock'),
      runner: new SkeletonTurnRunner(),
      maxConcurrentTurns: 32,
    });
    expect(high.maxConcurrentTurns).toBe(MAX_CONCURRENT_TURNS);
    expect(high.maxConcurrentTurns).toBe(16);
  });

  it('runs turns of different sessions concurrently up to maxConcurrentTurns while holding same-session turns in order', async () => {
    const order: string[] = [];
    let activeNow = 0;
    let maxActive = 0;

    const gates = new Map<string, () => void>();
    const started = new Map<string, () => void>();
    const startedPromises = new Map<string, Promise<void>>();
    for (const id of ['dsp_a1', 'dsp_a2', 'dsp_b1', 'dsp_c1']) {
      startedPromises.set(
        id,
        new Promise<void>((r) => {
          started.set(id, r);
        }),
      );
    }

    const runner: TurnRunner = {
      async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
        activeNow += 1;
        maxActive = Math.max(maxActive, activeNow);
        order.push(`start:${start.dispatchId}`);
        ctx.emit({ type: 'session', sessionId: start.resumeSessionId ?? `digger:${start.dispatchId}` });
        started.get(start.dispatchId)?.();
        await new Promise<void>((resolve) => {
          gates.set(start.dispatchId, resolve);
          ctx.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        order.push(`end:${start.dispatchId}`);
        activeNow -= 1;
        ctx.emit({ type: 'final', text: `done:${start.dispatchId}` });
        return { stopReason: ctx.signal.aborted ? 'cancelled' : 'end_turn' };
      },
    };

    const server = await startServer({ runner, maxConcurrentTurns: 2 });
    expect(server.maxConcurrentTurns).toBe(2);

    const cA1 = openClient(server.socketPath);
    const cA2 = openClient(server.socketPath);
    const cB1 = openClient(server.socketPath);
    const cC1 = openClient(server.socketPath);
    await Promise.all([cA1.handshake(), cA2.handshake(), cB1.handshake(), cC1.handshake()]);

    // 1. Start session A.
    cA1.send(makeStart({ dispatchId: 'dsp_a1', resumeSessionId: 'digger:sess-a' }));
    await startedPromises.get('dsp_a1');
    expect(server.activeCount).toBe(1);

    // 2. Queue a second turn on the SAME session A, then a turn on DIFFERENT session B.
    // Session B must not be blocked behind the queued same-session turn and runs concurrently with A1.
    cA2.send(makeStart({ dispatchId: 'dsp_a2', resumeSessionId: 'digger:sess-a' }));
    cB1.send(makeStart({ dispatchId: 'dsp_b1', resumeSessionId: 'digger:sess-b' }));
    await startedPromises.get('dsp_b1');
    expect(server.activeCount).toBe(2);
    expect(maxActive).toBe(2);
    expect(order).toEqual(['start:dsp_a1', 'start:dsp_b1']);

    // 3. A third distinct session C arrives while at limit=2 and must wait for a free slot.
    cC1.send(makeStart({ dispatchId: 'dsp_c1', resumeSessionId: 'digger:sess-c' }));
    await new Promise((r) => setImmediate(r));
    expect(server.activeCount).toBe(2);
    expect(order).toEqual(['start:dsp_a1', 'start:dsp_b1']);

    // 4. Release A1: session A is now free so A2 (queued earlier than C1) takes the slot while B1 still runs.
    gates.get('dsp_a1')?.();
    await cA1.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    await startedPromises.get('dsp_a2');
    expect(server.activeCount).toBe(2);
    expect(order.indexOf('end:dsp_a1')).toBeLessThan(order.indexOf('start:dsp_a2'));

    // 5. Release B1: C1 takes the freed slot while A2 runs.
    gates.get('dsp_b1')?.();
    await cB1.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    await startedPromises.get('dsp_c1');
    expect(server.activeCount).toBe(2);

    // 6. Release remaining turns.
    gates.get('dsp_a2')?.();
    gates.get('dsp_c1')?.();
    await Promise.all([
      cA2.waitFor((m) => m.some((x) => x.type === 'turn.done')),
      cC1.waitFor((m) => m.some((x) => x.type === 'turn.done')),
    ]);
    expect(server.activeCount).toBe(0);
    expect(maxActive).toBe(2);
  });

  it('holds a turn resuming a freshly minted session until the first turn completes', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    let firstEmittedSession!: () => void;
    const sessionReady = new Promise<void>((r) => {
      firstEmittedSession = r;
    });

    const runner: TurnRunner = {
      async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
        order.push(`start:${start.dispatchId}`);
        ctx.emit({ type: 'session', sessionId: 'digger:minted-1' });
        if (start.dispatchId === 'dsp_fresh') {
          firstEmittedSession();
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        order.push(`end:${start.dispatchId}`);
        ctx.emit({ type: 'final', text: `ok:${start.dispatchId}` });
        return { stopReason: 'end_turn' };
      },
    };
    const server = await startServer({ runner, maxConcurrentTurns: 4 });

    const c1 = openClient(server.socketPath);
    const c2 = openClient(server.socketPath);
    await Promise.all([c1.handshake(), c2.handshake()]);

    c1.send(makeStart({ dispatchId: 'dsp_fresh', resumeSessionId: null }));
    await sessionReady;

    c2.send(makeStart({ dispatchId: 'dsp_followup', resumeSessionId: 'digger:minted-1' }));
    await new Promise((r) => setImmediate(r));
    expect(server.activeCount).toBe(1);
    expect(order).toEqual(['start:dsp_fresh']);

    releaseFirst();
    await Promise.all([
      c1.waitFor((m) => m.some((x) => x.type === 'turn.done')),
      c2.waitFor((m) => m.some((x) => x.type === 'turn.done')),
    ]);
    expect(order).toEqual(['start:dsp_fresh', 'end:dsp_fresh', 'start:dsp_followup', 'end:dsp_followup']);
  });

  it('stops a turn that lands in a session another running turn has', async () => {
    let releaseFirst!: () => void;
    let firstInSession!: () => void;
    const inSession = new Promise<void>((r) => {
      firstInSession = r;
    });
    let secondAborted = false;
    const runner: TurnRunner = {
      async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
        ctx.emit({ type: 'session', sessionId: 'digger:shared-1' });
        if (start.dispatchId === 'dsp_first') {
          firstInSession();
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        } else {
          secondAborted = ctx.signal.aborted;
        }
        ctx.emit({ type: 'final', text: `ok:${start.dispatchId}` });
        return { stopReason: 'end_turn' };
      },
    };
    const server = await startServer({ runner, maxConcurrentTurns: 2 });
    const c1 = openClient(server.socketPath);
    const c2 = openClient(server.socketPath);
    await Promise.all([c1.handshake(), c2.handshake()]);
    c1.send(makeStart({ dispatchId: 'dsp_first' }));
    await inSession;
    c2.send(makeStart({ dispatchId: 'dsp_second' }));
    const second = await c2.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    expect(secondAborted).toBe(true);
    expect(second.find((x) => x.type === 'turn.done')).toMatchObject({ stopReason: 'error' });
    // Nothing of what it did after landing there reached its client.
    expect(second.some((x) => x.type === 'turn.event' && x.event.type === 'final')).toBe(false);
    releaseFirst();
    const first = await c1.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    expect(first.find((x) => x.type === 'turn.done')).toMatchObject({ stopReason: 'end_turn' });
    expect(server.activeCount).toBe(0);
  });

  it('cancelling one concurrent turn leaves the other running and frees its slot', async () => {
    const started = new Map<string, () => void>();
    const startedPromises = new Map<string, Promise<void>>();
    const gates = new Map<string, () => void>();
    const abortedIds: string[] = [];

    for (const id of ['dsp_cancel_me', 'dsp_keep_me', 'dsp_waiting']) {
      startedPromises.set(
        id,
        new Promise<void>((r) => {
          started.set(id, r);
        }),
      );
    }

    const runner: TurnRunner = {
      async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
        ctx.emit({ type: 'session', sessionId: start.resumeSessionId ?? `digger:${start.dispatchId}` });
        started.get(start.dispatchId)?.();
        const cancelled = await new Promise<boolean>((resolve) => {
          gates.set(start.dispatchId, () => resolve(false));
          ctx.signal.addEventListener(
            'abort',
            () => {
              abortedIds.push(start.dispatchId);
              resolve(true);
            },
            { once: true },
          );
        });
        if (cancelled) return { stopReason: 'cancelled' };
        ctx.emit({ type: 'final', text: `finished:${start.dispatchId}` });
        return { stopReason: 'end_turn' };
      },
    };
    const server = await startServer({ runner, maxConcurrentTurns: 2 });

    const c1 = openClient(server.socketPath);
    const c2 = openClient(server.socketPath);
    const c3 = openClient(server.socketPath);
    await Promise.all([c1.handshake(), c2.handshake(), c3.handshake()]);

    c1.send(makeStart({ dispatchId: 'dsp_cancel_me', resumeSessionId: 'digger:s1' }));
    c2.send(makeStart({ dispatchId: 'dsp_keep_me', resumeSessionId: 'digger:s2' }));
    await Promise.all([startedPromises.get('dsp_cancel_me'), startedPromises.get('dsp_keep_me')]);

    c3.send(makeStart({ dispatchId: 'dsp_waiting', resumeSessionId: 'digger:s3' }));
    await new Promise((r) => setImmediate(r));
    expect(server.activeCount).toBe(2);

    // Cancel turn 1; turn 2 stays running and turn 3 takes turn 1's slot.
    c1.send({ type: 'turn.cancel', dispatchId: 'dsp_cancel_me', reason: 'user stopped' });
    await c1.waitFor((m) => m.some((x) => x.type === 'turn.done'));
    expect(c1.received.at(-1)).toEqual({
      type: 'turn.done',
      dispatchId: 'dsp_cancel_me',
      stopReason: 'cancelled',
    });

    await startedPromises.get('dsp_waiting');
    expect(server.activeCount).toBe(2);
    expect(abortedIds).toEqual(['dsp_cancel_me']);

    // Finish turns 2 and 3 normally.
    gates.get('dsp_keep_me')?.();
    gates.get('dsp_waiting')?.();
    await Promise.all([
      c2.waitFor((m) => m.some((x) => x.type === 'turn.done')),
      c3.waitFor((m) => m.some((x) => x.type === 'turn.done')),
    ]);
    expect(c2.received.at(-1)).toEqual({
      type: 'turn.done',
      dispatchId: 'dsp_keep_me',
      stopReason: 'end_turn',
    });
    expect(c3.received.at(-1)).toEqual({
      type: 'turn.done',
      dispatchId: 'dsp_waiting',
      stopReason: 'end_turn',
    });
    expect(abortedIds).toEqual(['dsp_cancel_me']);
  });

  it('keeps every event within what the runner accepts: a large file write, large command details, a long reply', async () => {
    const bigFile = 'line of the report\n'.repeat(40_000); // about 760 KB, over the tool input limit
    const longReply = 'ab'.repeat(150_000); // over one text delta's limit
    const runner: TurnRunner = {
      async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
        ctx.emit({ type: 'session', sessionId: `digger:${start.dispatchId}` });
        ctx.emit({
          type: 'tool_call',
          id: 'c1',
          name: 'write_file',
          input: { path: 'report.txt', content: bigFile },
        });
        ctx.emit({
          type: 'tool_result',
          id: 'c1',
          name: 'execute_code',
          ok: true,
          // Escaped control characters and accented letters make the JSON far larger than the text.
          outcome: {
            output: 'done',
            structured: { status: 'ok', stdout: '\u0001é'.repeat(20_000), exit_code: 0 },
          },
        });
        ctx.emit({ type: 'text_delta', text: longReply });
        ctx.emit({ type: 'final', text: 'All written.' });
        return { stopReason: 'end_turn' };
      },
    };
    const server = await startServer({ runner, maxConcurrentTurns: 1 });
    const client = openClient(server.socketPath);
    await client.handshake();
    client.send(makeStart({ dispatchId: 'dsp_big' }));
    await client.waitFor((m) => m.some((x) => x.type === 'turn.done'));

    expect(client.refused).toEqual([]);
    const events = client.received.flatMap((m) => (m.type === 'turn.event' ? [m.event] : []));
    const call = events.find((e) => e.type === 'tool_call');
    expect(call?.type === 'tool_call' && (call.input as { path?: unknown }).path).toBe('report.txt');
    const result = events.find((e) => e.type === 'tool_result');
    expect(result?.type === 'tool_result' && result.outcome?.structured).toMatchObject({
      status: 'ok',
      exit_code: 0,
    });
    const text = events.flatMap((e) => (e.type === 'text_delta' ? [e.text] : [])).join('');
    expect(text).toBe(longReply);
    expect(events.find((e) => e.type === 'final')).toMatchObject({ text: 'All written.' });
  });
});
