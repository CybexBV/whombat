import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIGGER_SESSION_PREFIX, type DiggerTurnStart, isDiggerSessionId } from '@whombat/core';
import { DIGGER_SKELETON_REPLY, DiggerServer, type TurnRunner } from '@whombat/digger';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  PodDiggerConnection,
  ToolAsk,
  TurnEvent,
  TurnInput,
  TurnSteer,
  TurnSteering,
} from '../contract';
import { HermesProvider } from '../hermes/provider';
import { personal } from '../testing/contexts';
import { resolveDiggerPodConfig } from './entry';
import { forgetDiggerSessionOverSocket } from './forget';
import { DiggerProvider } from './provider';

function directConnect(
  socketPath: string,
  ref = 'digger-att-test-1',
  onClose?: () => void,
): (cwd: string) => Promise<PodDiggerConnection> {
  return async () => {
    const socket = connect(socketPath);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    let closed = false;
    return {
      socket,
      attemptRef: ref,
      close: () => {
        if (closed) return;
        closed = true;
        socket.destroy();
        onClose?.();
      },
    };
  };
}

function makeCtx() {
  return structuredClone(personal);
}

function makeInput(dir: string, over: Partial<TurnInput> = {}): TurnInput {
  const ctx = makeCtx();
  return {
    context: ctx,
    prompt: 'Hello Digger',
    mcp: { url: 'http://127.0.0.1:47100/mcp', token: 'tok_dispatch_1' },
    cwd: dir,
    sandbox: 'workspace-write',
    network: true,
    model: 'claude-sonnet-4-6',
    effort: 'medium',
    fast: false,
    attachments: [],
    ...over,
  };
}

async function collect(
  iterable: AsyncIterable<TurnEvent>,
  onEvent?: (ev: TurnEvent) => void,
): Promise<TurnEvent[]> {
  const out: TurnEvent[] = [];
  for await (const ev of iterable) {
    out.push(ev);
    onEvent?.(ev);
  }
  return out;
}

describe('DiggerProvider against DiggerServer in-process', () => {
  let dir: string;
  let servers: DiggerServer[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wb-digger-prov-'));
    servers = [];
  });

  afterEach(async () => {
    for (const s of servers) await s.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function startServer(runner?: TurnRunner): Promise<DiggerServer> {
    const server = new DiggerServer({
      socketPath: join(dir, `digger-${servers.length}.sock`),
      ...(runner ? { runner } : {}),
    });
    await server.listen();
    servers.push(server);
    return server;
  }

  it('runs a turn against the skeleton engine, forwards all TurnInput data, and revokes the connection on exit', async () => {
    const seen: DiggerTurnStart[] = [];
    const server = await startServer({
      async run(start, ctx) {
        seen.push(start);
        ctx.emit({ type: 'timing', phase: 'turn_start', atMs: 100 });
        const { sessionId } = ctx.sessions.create();
        ctx.emit({ type: 'session', sessionId });
        ctx.emit({ type: 'text_delta', text: DIGGER_SKELETON_REPLY });
        ctx.emit({
          type: 'final',
          text: DIGGER_SKELETON_REPLY,
          usage: {
            inputTokens: 1000,
            outputTokens: 50,
            cacheReadTokens: 800,
            cacheWriteTokens: 100,
            largestCallInputTokens: 1000,
          },
        });
        return { stopReason: 'end_turn' };
      },
    });
    const skillsDir = join(dir, 'hermes', 'skills', '.whombat');
    mkdirSync(skillsDir, { recursive: true });
    writeFileSync(
      join(skillsDir, 'skills.json'),
      JSON.stringify({ v: 2, off: ['noisy-skill'], defaults: [], skills: {} }),
    );

    let closed = 0;
    const provider = new DiggerProvider({
      kind: 'claude',
      root: join(dir, 'hermes'),
      connect: directConnect(server.socketPath, 'digger-att-ref-42', () => {
        closed += 1;
      }),
    });

    expect(provider.capabilities()).toMatchObject({
      sessionResume: true,
      cancel: true,
      usage: true,
      steering: true,
    });

    const ctx = makeCtx();
    ctx.replyLanguage = 'nl';
    ctx.webSearch = { v: 1, provider: 'brave', apiKey: 'brave_example_key' };
    const events = await collect(
      provider.runTurn(
        makeInput(dir, {
          context: ctx,
          gateway: {
            name: 'Fusebox',
            baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
            home: join(dir, 'gw'),
          },
          attachments: [
            {
              id: 'att_1',
              name: 'log.txt',
              mediaType: 'text/plain',
              size: 12,
              kind: 'text',
              path: join(dir, 'log.txt'),
            },
          ],
          host: { env: { GIT_AUTHOR_NAME: 'Dusty' } },
        }),
        new AbortController().signal,
      ),
    );

    expect(closed).toBe(1);
    const sessionEv = events.find((e) => e.type === 'session');
    expect(sessionEv?.type === 'session' && isDiggerSessionId(sessionEv.sessionId)).toBe(true);
    expect(events.find((e) => e.type === 'timing')).toEqual({
      type: 'timing',
      phase: 'turn_start',
      atMs: 100,
    });
    expect(events.find((e) => e.type === 'final')).toMatchObject({
      type: 'final',
      text: DIGGER_SKELETON_REPLY,
      usage: { inputTokens: 1000, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 100 },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      dispatchId: ctx.dispatch.id,
      attempt: 1,
      prompt: 'Hello Digger',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      fast: false,
      cwd: dir,
      sandbox: 'workspace-write',
      network: true,
      mcp: { url: 'http://127.0.0.1:47100/mcp', token: 'tok_dispatch_1' },
      replyLanguage: 'nl',
      braveApiKey: 'brave_example_key',
      disabledSkills: ['noisy-skill'],
      attemptRef: 'digger-att-ref-42',
      route: {
        kind: 'gateway',
        name: 'Fusebox',
        baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        home: join(dir, 'gw'),
        credentialRef: 'digger-att-ref-42',
      },
      env: { GIT_AUTHOR_NAME: 'Dusty' },
    });
    expect(seen[0]?.persona.soul).toContain('Dusty');
    expect(seen[0]?.policy.default).toBe('block');
    expect(seen[0]?.attachments).toHaveLength(1);
  });

  it('maps own-plan credential home, handles steering, keyed asks, cancel and session forget', async () => {
    let askResult: unknown = null;
    const steersSeen: string[] = [];
    let releaseTurn!: () => void;
    const turnGate = new Promise<void>((r) => {
      releaseTurn = r;
    });
    let onStart!: () => void;
    const turnStarted = new Promise<void>((r) => {
      onStart = r;
    });

    const server = await startServer({
      async run(start, ctx) {
        ctx.emit({ type: 'session', sessionId: `${DIGGER_SESSION_PREFIX}${start.dispatchId}` });
        if (start.dispatchId === 'dsp_cancel') {
          onStart();
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) return resolve();
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return { stopReason: 'cancelled' };
        }
        const unsub = ctx.onSteer((s) => {
          steersSeen.push(s.prompt);
          ctx.steered(s.id);
          releaseTurn();
        });
        try {
          askResult = await ctx.ask({
            keyId: 'web.browse',
            tool: 'web_search',
            detail: 'example.com',
            toolCallId: 'tc_web_1',
          });
          await turnGate;
          ctx.emit({ type: 'final', text: 'Finished with ask and steer.' });
          return { stopReason: 'end_turn' };
        } finally {
          unsub();
        }
      },
    });

    const provider = new DiggerProvider({
      kind: 'claude',
      root: join(dir, 'hermes'),
      connect: directConnect(server.socketPath),
    });

    // Keyed ask + steering.
    const asks: ToolAsk[] = [];
    let takeSteer: ((s: TurnSteer) => boolean) | null = null;
    const steering: TurnSteering = {
      open(take) {
        takeSteer = take;
      },
      close() {
        takeSteer = null;
      },
    };
    const events = await collect(
      provider.runTurn(
        makeInput(dir, {
          host: { credentialHome: join(dir, 'cred', 'claude') },
          steering,
          askPerson: async (ask) => {
            asks.push(ask);
            // Send a steer right after answering the ask.
            setImmediate(() => takeSteer?.({ id: 'msg_steer_1', prompt: 'Add summary.' }));
            return { allow: true, reason: 'person approved' };
          },
        }),
        new AbortController().signal,
      ),
    );
    expect(asks).toEqual([
      { keyId: 'web.browse', tool: 'web_search', detail: 'example.com', id: expect.any(String) },
    ]);
    expect(askResult).toEqual({ allow: true, reason: 'person approved' });
    expect(steersSeen).toEqual(['Add summary.']);
    expect(events.find((e) => e.type === 'permission')).toMatchObject({
      type: 'permission',
      tool: 'web_search',
      allowed: true,
      id: 'tc_web_1',
      target: 'example.com',
    });
    expect(events.find((e) => e.type === 'steered')).toEqual({ type: 'steered', id: 'msg_steer_1' });
    expect(events.find((e) => e.type === 'final')).toMatchObject({ text: 'Finished with ask and steer.' });

    // Cancel.
    const cancelCtx = makeCtx();
    cancelCtx.dispatch.id = 'dsp_cancel';
    const abort = new AbortController();
    const cancelRun = collect(provider.runTurn(makeInput(dir, { context: cancelCtx }), abort.signal));
    await turnStarted;
    abort.abort('user cancelled');
    const cancelledEvents = await cancelRun;
    expect(cancelledEvents.find((e) => e.type === 'error')).toBeUndefined();

    // Session forget over socket.
    const created = server.sessions.create('sess-warm-1');
    const forgetConn = await directConnect(server.socketPath)(dir);
    try {
      expect(await forgetDiggerSessionOverSocket(forgetConn.socket, created.sessionId)).toBe(true);
      expect(server.sessions.has(created.sessionId)).toBe(false);
    } finally {
      forgetConn.close();
    }
  });

  it('produces the exact same PodNeeds as HermesProvider so switching engines never restarts the pod', async () => {
    const root = join(dir, 'hermes');
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
    const hermes = new HermesProvider({ kind: 'claude', root, bin: process.execPath, env });
    const digger = new DiggerProvider({ kind: 'claude', root, hermesBin: process.execPath, env });
    const inp = makeInput(dir);

    expect(await digger.podNeeds(inp)).toEqual(await hermes.podNeeds(inp));

    const outsideCtx = makeCtx();
    outsideCtx.outside = true;
    expect(await digger.podNeeds(makeInput(dir, { context: outsideCtx }))).toBeNull();
  });

  it('resolves the development entry point in a repository checkout', () => {
    const cfg = resolveDiggerPodConfig({});
    expect(cfg).not.toBeNull();
    expect(cfg?.bundled).toBe(false);
    expect(cfg?.entry).toMatch(/packages\/digger\/src\/main\.ts$/);
    expect(cfg?.args).toContain('--import');
  });
});
