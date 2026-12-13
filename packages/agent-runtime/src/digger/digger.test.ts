import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DIGGER_SESSION_PREFIX,
  type DiggerTurnStart,
  type DispatchContext,
  FINANCE_TURN_REFUSED,
  isDiggerSessionId,
} from '@whombat/core';
import { DIGGER_SKELETON_REPLY, DiggerServer, DiggerTurnRunner, type TurnRunner } from '@whombat/digger';
import { describeTurnRoute, RouteSelectionError, turnRouteDataFromDiggerRoute } from '@whombat/digger/routes';
import { parseToolPolicy } from '@whombat/digger/tools';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bundleForTest } from '../../../../scripts/vitest-bundle.js';
import type {
  PodDiggerConnection,
  ToolAsk,
  TurnEvent,
  TurnInput,
  TurnSteer,
  TurnSteering,
} from '../contract';
import { HERMES_TOOLSETS } from '../hermes/assessment';
import { hermesFeedbackProfile, hermesFinanceProfile, hermesPersonProfile } from '../hermes/profile';
import { HermesProvider, LOCAL_MODEL_KEY_FILE } from '../hermes/provider';
import { claudeModelsFrom } from '../models';
import { languageLines, turnPrompt } from '../persona/prompt';
import { CLAUDE_KEY_FILE } from '../providers/credential-home';
import { personal } from '../testing/contexts';
import { DIGGER_ENTRY_ENV } from './entry';
import { forgetDiggerSessionOverSocket } from './forget';
import { DiggerProvider } from './provider';

// The per-turn Digger runs bundled instead of through tsx, which transpiles all of Digger in the child on every start.
const bundledDiggerEnv = async (): Promise<NodeJS.ProcessEnv> => ({
  ...process.env,
  [DIGGER_ENTRY_ENV]: await bundleForTest(
    fileURLToPath(new URL('../../../digger/src/main.ts', import.meta.url)),
  ),
});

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

/** A Finance document read's turn, with the owner's notes present to show they never reach the model. */
function financeReadCtx(): DispatchContext {
  const ctx = makeCtx();
  return {
    ...ctx,
    dispatch: {
      ...ctx.dispatch,
      id: 'dsp_finread00001',
      trigger: 'finance_read',
      mode: 'reply',
      messageId: null,
    },
    diggerStage: 'parity',
    trigger: null,
    window: [],
    thread: null,
    facts: [],
    onBehalfOf: null,
    attachments: [],
    files: null,
    session: null,
    pastSessions: false,
    memoryWrites: false,
    financeTurn: true,
    notes: 'OWNER-NOTES-MARKER',
    vault: null,
    commands: null,
    webSearch: { v: 1, provider: 'brave', apiKey: 'brave_owner_secret' },
    financeRead: {
      runId: 'fai_run000000001',
      dossierId: 'fds_dos000000001',
      documentId: 'fdc_doc000000001',
      isReceipt: true,
      fileName: 'bon-shell.jpg',
      mediaType: 'image/jpeg',
      pageCount: null,
      baseCurrency: 'EUR',
    },
  };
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

  async function startServer(runner: TurnRunner): Promise<DiggerServer> {
    const server = new DiggerServer({
      socketPath: join(dir, `digger-${servers.length}.sock`),
      runner,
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
          model: 'claude-opus-5-5',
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
      images: true,
      documents: true,
      sessionResume: true,
      cancel: true,
      usage: true,
      steering: true,
      answersFollowUpsAtOnce: true,
    });
    expect(new DiggerProvider({ kind: 'codex', root: join(dir, 'hermes') }).capabilities()).toMatchObject({
      images: true,
      documents: false,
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
      model: 'claude-opus-5-5',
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
    // The prompt didn't carry the language lines, so Digger says the language itself.
    expect(seen[0]?.languageInPrompt).toBeUndefined();
  });

  it('carries the turn’s Finance and reply-language facts over the wire', async () => {
    const seen: DiggerTurnStart[] = [];
    const server = await startServer({
      async run(start, ctx) {
        seen.push(start);
        const { sessionId } = ctx.sessions.create();
        ctx.emit({ type: 'session', sessionId });
        ctx.emit({ type: 'final', text: DIGGER_SKELETON_REPLY });
        return { stopReason: 'end_turn' };
      },
    });
    const provider = new DiggerProvider({
      kind: 'claude',
      root: join(dir, 'hermes'),
      connect: directConnect(server.socketPath),
    });
    await collect(provider.runTurn(makeInput(dir, { context: makeCtx() }), new AbortController().signal));
    const start = seen[0];
    if (!start) throw new Error('Digger got no turn');
    expect(start.financeTurn).toBeUndefined();
    expect(start.policy.privateTools).toMatchObject({ refused: FINANCE_TURN_REFUSED });
    // Digger's own policy as it reads the start it was sent: open until the mark, then Finance's list only.
    const policy = parseToolPolicy(start.policy, { hermesHome: hermesPersonProfile(join(dir, 'hermes')) });
    const at = { cwd: dir };
    expect(await policy.evaluate('terminal', { command: 'ls' }, at)).toMatchObject({ action: 'allow' });
    policy.markPrivate?.();
    for (const tool of [
      'terminal',
      'web_search',
      'browser_navigate',
      'delegate_task',
      'mcp__whombat__get_status',
    ])
      expect(await policy.evaluate(tool, {}, at), tool).toMatchObject({
        action: 'block',
        message: FINANCE_TURN_REFUSED,
      });
    expect(await policy.evaluate('mcp__whombat__finance_overview', {}, at)).toMatchObject({
      action: 'allow',
    });

    // A turn with the books open from its start says so.
    const books = makeCtx();
    books.financeTurn = true;
    await collect(provider.runTurn(makeInput(dir, { context: books }), new AbortController().signal));
    expect(seen[1]?.financeTurn).toBe(true);

    // A prompt that already carries the reply-language lines says so, so Digger doesn't add them again.
    const ctx = makeCtx();
    ctx.replyLanguage = 'nl';
    const prompt = `${languageLines(ctx).join('\n')}\n\nHallo Digger`;
    await collect(provider.runTurn(makeInput(dir, { context: ctx, prompt }), new AbortController().signal));
    expect(seen[2]).toMatchObject({ replyLanguage: 'nl', languageInPrompt: true });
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

  it('omits Hermes mounts and PATH when the Hermes binary is missing, keeping denied dirs and outsider isolation safe', async () => {
    const root = join(dir, 'hermes');
    const fakeClaudeDir = join(dir, 'claude-bin');
    mkdirSync(fakeClaudeDir, { recursive: true });
    const fakeClaude = join(fakeClaudeDir, 'claude');
    writeFileSync(fakeClaude, '#!/bin/sh\necho "2.1.302 (Claude Code)"\n', { mode: 0o755 });
    const env = { PATH: '/nonexistent', WHOMBAT_CLAUDE_PATH: fakeClaude };

    for (const missingBin of ['/nonexistent', join(dir, 'missing', 'bin', 'hermes'), 'hermes']) {
      const digger = new DiggerProvider({ kind: 'claude', root, hermesBin: missingBin, env });
      const pod = await digger.podNeeds(makeInput(dir));
      expect(pod).not.toBeNull();
      expect(pod?.bin).toBe('');
      expect(pod?.path).toEqual([]);
      expect(pod?.installs).toEqual([fakeClaudeDir]);
      expect(pod?.installs).not.toContain('/');
      expect(pod?.installs).not.toContain('.');
      expect(pod?.denied).toEqual(expect.arrayContaining([join(root, 'locks'), join(root, 'profiles')]));

      const outsideCtx = makeCtx();
      outsideCtx.outside = true;
      const sandbox = await digger.sandboxNeeds(
        makeInput(dir, {
          context: outsideCtx,
          browser: { cdpUrl: 'http://127.0.0.1:47105', sites: null },
        }),
      );
      expect(sandbox.stateDirs).toEqual([hermesFeedbackProfile(root)]);
      expect(sandbox.path).toBeUndefined();
      expect(sandbox.installs).not.toContain('/');
    }
  });

  it('runs ChatGPT AI gateway turns on Digger without Hermes or ChatGPT helper steps for both person and outsider turns', async () => {
    const root = join(dir, 'hermes');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const received: { path: string; auth: string; model: string }[] = [];
    const httpServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if ((req.url ?? '').startsWith('/mcp')) {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' }).end();
            return;
          }
          const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: unknown; method?: string };
          if (rpc.method === 'notifications/initialized') {
            res.writeHead(202).end();
            return;
          }
          const result =
            rpc.method === 'initialize'
              ? {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'whombat', version: '1.0.0' },
                }
              : { tools: [] };
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? null, result }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        received.push({
          path: req.url ?? '',
          auth: req.headers.authorization ?? '',
          model: String(body.model ?? ''),
        });
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          [
            `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'Gateway reply without Hermes.' })}`,
            `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', model: body.model ?? 'gpt-5.3-codex', usage: { input_tokens: 10, output_tokens: 5 } } })}`,
            '',
          ].join('\n\n'),
        );
      });
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const port = (httpServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}/ai-gateway/codex/v1`;
    const mcp = { url: `http://127.0.0.1:${port}/mcp`, token: 'tok_gw_1' };

    try {
      // 1. Person's turn over in-process DiggerServer (simulating pod connection) with missing Hermes and no chatgptSteps.
      const diggerServer = await startServer(new DiggerTurnRunner({ profileDir: root }));
      const provider = new DiggerProvider({
        kind: 'codex',
        root,
        hermesBin: '/nonexistent/hermes',
        chatgptSteps: null,
        connect: directConnect(diggerServer.socketPath),
      });
      const ctx = makeCtx();
      ctx.diggerStage = 'parity';
      ctx.gateway = { v: 1, provider: 'codex', connectionId: 'con_gw1', name: 'Fusebox', kind: 'fusebox' };
      const personEvents = await collect(
        provider.runTurn(
          makeInput(dir, {
            context: ctx,
            model: 'gpt-5.3-codex',
            mcp,
            gateway: { name: 'Fusebox', home: join(dir, 'gw-home'), baseUrl },
          }),
          new AbortController().signal,
        ),
      );
      expect(personEvents.find((e) => e.type === 'error')).toBeUndefined();
      expect(personEvents.find((e) => e.type === 'final')).toMatchObject({
        type: 'final',
        text: 'Gateway reply without Hermes.',
      });

      // 2. Outsider turn: ephemeral Digger in profiles/_feedback, still needs zero Hermes or chatgptLend.
      const outsideProvider = new DiggerProvider({
        kind: 'codex',
        root,
        hermesBin: '/nonexistent/hermes',
        chatgptSteps: null,
        env: await bundledDiggerEnv(),
      });
      const outCtx = makeCtx();
      outCtx.outside = true;
      outCtx.diggerStage = 'parity';
      outCtx.gateway = { v: 1, provider: 'codex', connectionId: 'con_gw1', name: 'Fusebox', kind: 'fusebox' };
      const outEvents = await collect(
        outsideProvider.runTurn(
          makeInput(dir, {
            context: outCtx,
            model: 'gpt-5.3-codex',
            mcp,
            gateway: { name: 'Fusebox', home: join(dir, 'gw-home'), baseUrl },
          }),
          new AbortController().signal,
        ),
      );
      expect(outEvents.find((e) => e.type === 'error')).toBeUndefined();
      expect(outEvents.find((e) => e.type === 'final')).toMatchObject({
        type: 'final',
        text: 'Gateway reply without Hermes.',
      });
      expect(received).toHaveLength(2);
      expect(received.every((r) => r.path.endsWith('/responses') && r.model === 'gpt-5.3-codex')).toBe(true);
    } finally {
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }, 20_000);

  it('builds every pilot and parity DiggerRoute variant and validates each through Digger’s route chooser', async () => {
    const root = join(dir, 'hermes');
    const claudeCredHome = join(dir, 'cred', 'claude');
    const codexCredHome = join(dir, 'cred', 'codex');

    // 1. Pilot Claude own plan & Claude gateway.
    const claude = new DiggerProvider({ kind: 'claude', root, connect: directConnect(join(dir, 'x.sock')) });
    const pilotCtx = makeCtx();
    pilotCtx.diggerStage = 'pilot';
    const pilotOwn = await claude.buildTurnStart(
      makeInput(dir, {
        context: pilotCtx,
        credential: {
          workflow: 'PI',
          provider: 'claude',
          home: claudeCredHome,
          authMode: 'subscription_cli',
          env: {},
        },
      }),
      'digger-att-1',
    );
    expect(pilotOwn.route).toMatchObject({
      kind: 'own_plan',
      stage: 'pilot',
      provider: 'claude',
      credentialHome: claudeCredHome,
    });
    expect(describeTurnRoute(turnRouteDataFromDiggerRoute(pilotOwn.route))).toEqual({
      kind: 'claude-subscription',
      provider: 'claude',
      viaGateway: false,
      fallbackFrom: null,
    });

    // 2. Parity Claude API key (rejected in pilot, allowed in parity).
    const parityCtx = makeCtx();
    parityCtx.diggerStage = 'parity';
    const parityAnthropicKey = await claude.buildTurnStart(
      makeInput(dir, {
        context: parityCtx,
        credential: {
          workflow: 'PI',
          provider: 'claude',
          home: claudeCredHome,
          authMode: 'api_key',
          env: {},
        },
      }),
      'digger-att-2',
    );
    expect(parityAnthropicKey.route).toEqual({
      kind: 'api_key',
      stage: 'parity',
      provider: 'claude',
      apiKeyFile: join(claudeCredHome, CLAUDE_KEY_FILE),
    });
    expect(describeTurnRoute(turnRouteDataFromDiggerRoute(parityAnthropicKey.route))).toEqual({
      kind: 'anthropic-api',
      provider: 'claude',
      viaGateway: false,
      fallbackFrom: null,
    });
    const pilotAnthropicKey = await claude.buildTurnStart(
      makeInput(dir, {
        context: pilotCtx,
        credential: {
          workflow: 'PI',
          provider: 'claude',
          home: claudeCredHome,
          authMode: 'api_key',
          env: {},
        },
      }),
      'digger-att-2b',
    );
    expect(() => describeTurnRoute(turnRouteDataFromDiggerRoute(pilotAnthropicKey.route))).toThrow(
      RouteSelectionError,
    );

    // 3. Parity ChatGPT own plan, ChatGPT gateway, OpenAI API key, and cross-provider gateway fallback.
    const codex = new DiggerProvider({ kind: 'codex', root, connect: directConnect(join(dir, 'x.sock')) });
    const parityChatGpt = await codex.buildTurnStart(
      makeInput(dir, {
        context: parityCtx,
        credential: { workflow: 'PI', provider: 'codex', home: codexCredHome, authMode: 'chatgpt', env: {} },
      }),
      'digger-att-3',
    );
    expect(parityChatGpt.route).toEqual({
      kind: 'chatgpt',
      stage: 'parity',
      profileDir: hermesPersonProfile(root),
      authMode: 'chatgpt',
    });
    expect(describeTurnRoute(turnRouteDataFromDiggerRoute(parityChatGpt.route))).toEqual({
      kind: 'chatgpt-subscription',
      provider: 'codex',
      viaGateway: false,
      fallbackFrom: null,
    });

    const codexGwCtx = makeCtx();
    codexGwCtx.diggerStage = 'parity';
    codexGwCtx.gateway = {
      v: 1,
      provider: 'codex',
      connectionId: 'con_gw1',
      name: 'Fusebox',
      kind: 'fusebox',
    };
    const parityChatGptGw = await codex.buildTurnStart(
      makeInput(dir, {
        context: codexGwCtx,
        gateway: {
          name: 'Fusebox',
          baseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
          home: join(dir, 'gw-codex'),
        },
      }),
      'digger-att-4',
    );
    expect(describeTurnRoute(turnRouteDataFromDiggerRoute(parityChatGptGw.route))).toEqual({
      kind: 'chatgpt-gateway',
      provider: 'codex',
      viaGateway: true,
      fallbackFrom: null,
    });

    const parityOpenAiKey = await codex.buildTurnStart(
      makeInput(dir, {
        context: parityCtx,
        credential: { workflow: 'PI', provider: 'codex', home: codexCredHome, authMode: 'api_key', env: {} },
      }),
      'digger-att-5',
    );
    expect(describeTurnRoute(turnRouteDataFromDiggerRoute(parityOpenAiKey.route))).toEqual({
      kind: 'openai-responses',
      provider: 'codex',
      viaGateway: false,
      fallbackFrom: null,
    });

    const fallbackCtx = makeCtx();
    fallbackCtx.diggerStage = 'parity';
    fallbackCtx.gatewayFallback = {
      from: 'claude',
      code: 'gateway.unreachable',
      name: 'Fusebox',
    };
    const parityFallback = await codex.buildTurnStart(
      makeInput(dir, {
        context: fallbackCtx,
        credential: { workflow: 'PI', provider: 'codex', home: codexCredHome, authMode: 'chatgpt', env: {} },
      }),
      'digger-att-6',
    );
    expect(describeTurnRoute(turnRouteDataFromDiggerRoute(parityFallback.route))).toEqual({
      kind: 'chatgpt-subscription',
      provider: 'codex',
      viaGateway: false,
      fallbackFrom: 'claude',
    });

    // 4. Parity local model (with apiKey).
    const local = new DiggerProvider({ kind: 'local', root, connect: directConnect(join(dir, 'x.sock')) });
    const localCtx = makeCtx();
    localCtx.diggerStage = 'parity';
    localCtx.localModel = {
      v: 1,
      baseUrl: 'http://10.100.0.20:11434/v1',
      model: 'qwen2.5-coder:32b',
      apiKey: 'local-secret-token',
    };
    const parityLocal = await local.buildTurnStart(
      makeInput(dir, {
        context: localCtx,
        model: 'qwen2.5-coder:32b',
        modelEndpoint: 'http://10.100.0.20:11434/v1',
      }),
      'digger-att-7',
    );
    expect(parityLocal.route).toEqual({
      kind: 'local',
      stage: 'parity',
      baseUrl: 'http://10.100.0.20:11434/v1',
      model: 'qwen2.5-coder:32b',
      apiKeyFile: join(hermesPersonProfile(root), LOCAL_MODEL_KEY_FILE),
    });
    expect(describeTurnRoute(turnRouteDataFromDiggerRoute(parityLocal.route))).toEqual({
      kind: 'chat-completions',
      provider: 'local',
      viaGateway: false,
      fallbackFrom: null,
    });
  });

  it('names the model each route can read: ChatGPT’s default when none is named, Claude’s API id on a key', async () => {
    const root = join(dir, 'hermes');
    const parityCtx = makeCtx();
    parityCtx.diggerStage = 'parity';

    // A ChatGPT plan turn that names no model takes the default of the runner's list, as on Hermes.
    const codex = new DiggerProvider({ kind: 'codex', root, defaultModel: () => 'gpt-6.2-sol' });
    const chatgpt = await codex.buildTurnStart(
      makeInput(dir, {
        context: parityCtx,
        model: undefined,
        credential: {
          workflow: 'PI',
          provider: 'codex',
          home: join(dir, 'cred'),
          authMode: 'chatgpt',
          env: {},
        },
      }),
      'digger-att-model-1',
    );
    expect(chatgpt.model).toBe('gpt-6.2-sol');

    // An organisation key reaches the Anthropic API, which knows the API id, not Claude Code's alias.
    claudeModelsFrom([
      { value: 'default', resolvedModel: 'claude-sonnet-5-5', displayName: 'Default' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
    ]);
    const claude = new DiggerProvider({ kind: 'claude', root });
    const keyed = await claude.buildTurnStart(
      makeInput(dir, {
        context: parityCtx,
        model: 'sonnet',
        credential: {
          workflow: 'PI',
          provider: 'claude',
          home: join(dir, 'cred'),
          authMode: 'api_key',
          env: {},
        },
      }),
      'digger-att-model-2',
    );
    expect(keyed.model).toBe('claude-sonnet-5-5');

    // Claude Code reads its own aliases: an own-plan turn keeps the name it was given.
    const ownPlan = await claude.buildTurnStart(
      makeInput(dir, {
        context: parityCtx,
        model: 'sonnet',
        credential: {
          workflow: 'PI',
          provider: 'claude',
          home: join(dir, 'cred'),
          authMode: 'subscription_cli',
          env: {},
        },
      }),
      'digger-att-model-3',
    );
    expect(ownPlan.model).toBe('sonnet');
  });

  it('keeps outsiders in profiles/_feedback, strips owner access/Vault/Brave/skills, and drops Vault on capped turns', async () => {
    const root = join(dir, 'hermes');
    const ownerProfile = hermesPersonProfile(root);
    const outsideProfile = hermesFeedbackProfile(root);
    const provider = new DiggerProvider({ kind: 'claude', root, hermesBin: process.execPath });

    const outsideCtx = makeCtx();
    outsideCtx.outside = true;
    outsideCtx.diggerStage = 'parity';
    outsideCtx.dispatch.trigger = 'feedback';
    outsideCtx.webSearch = { v: 1, provider: 'brave', apiKey: 'brave_owner_secret' };

    const inp = makeInput(dir, {
      context: outsideCtx,
      browser: { cdpUrl: 'http://127.0.0.1:47103', sites: ['example.com'], logins: [] },
      vaultMcpServers: [
        { name: 'vault_home', url: 'http://10.100.0.10:8080/mcp', headers: [], tools: ['toggle'] },
      ],
      gateway: {
        name: 'Fusebox',
        baseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        home: join(dir, 'gw-outside'),
      },
    });

    // Never enters the person's pod; task sandbox mounts ONLY `_feedback`, never owner profile.
    expect(await provider.podNeeds(inp)).toBeNull();
    const needs = await provider.sandboxNeeds(inp);
    expect(needs.stateDirs).toEqual([outsideProfile]);
    expect(needs.stateDirs).not.toContain(ownerProfile);
    expect(needs.env?.HERMES_HOME).toBe(outsideProfile);

    // Wire payload carries outside flag, _feedback profileDir, no Vault, no Brave key, assessor browser policy,
    // and uses the dispatch token directly for task-sandbox gateway requests.
    const start = await provider.buildTurnStart(inp, 'digger-att-outside');
    expect(start.outside).toBe(true);
    expect(start.assessment).toBe(true);
    expect(start.profileDir).toBe(outsideProfile);
    expect(start.braveApiKey).toBeNull();
    expect(start.vaultMcpServers).toBeUndefined();
    expect(start.disabledSkills).toEqual([]);
    expect(start.browser).toEqual({ cdpUrl: 'http://127.0.0.1:47103', sites: ['example.com'] });
    expect(start.disabledToolsets).toContain('file');
    expect(start.disabledToolsets).toContain('memory');
    expect(start.disabledToolsets).not.toContain('browser');
    expect(start.policy.review).toBe(false);
    expect(start.route).toMatchObject({
      kind: 'gateway',
      stage: 'parity',
      credentialRef: 'tok_dispatch_1',
    });

    // Capped member turn also omits Vault MCP servers and disables review.
    const cappedCtx = makeCtx();
    cappedCtx.diggerStage = 'parity';
    cappedCtx.askedBy = { id: 'prn_member', name: 'Noor', access: 'ask', capped: true };
    const cappedStart = await provider.buildTurnStart(
      makeInput(dir, {
        context: cappedCtx,
        vaultMcpServers: [
          { name: 'vault_home', url: 'http://10.100.0.10:8080/mcp', headers: [], tools: ['toggle'] },
        ],
      }),
      'digger-att-capped',
    );
    expect(cappedStart.vaultMcpServers).toBeUndefined();
    expect(cappedStart.policy.review).toBe(false);

    // A member who doesn't see every channel: Digger neither offers nor runs its search of past sessions, which holds
    // every thread's; the owner's turn keeps it.
    const searchable = async (askedBy: DispatchContext['askedBy']) => {
      const ctx = makeCtx();
      ctx.diggerStage = 'parity';
      ctx.askedBy = askedBy;
      const turn = await provider.buildTurnStart(makeInput(dir, { context: ctx }), 'digger-att-sessions');
      return parseToolPolicy(turn.policy, { hermesHome: ownerProfile }).canAllowTool('session_search');
    };
    expect(
      await searchable({
        id: 'prn_member',
        name: 'Noor',
        access: 'work',
        capped: false,
        channelsHidden: true,
      }),
    ).toBe(false);
    expect(await searchable(null)).toBe(true);
    // Any member's turn, one who sees every channel too, and on a box that had Finance every turn, the owner's own
    // personal Chat included (the server sends `pastSessions: false` in each).
    expect(await searchable({ id: 'prn_member', name: 'Noor', access: 'work', capped: false })).toBe(false);
    const booksCtx = makeCtx();
    booksCtx.diggerStage = 'parity';
    booksCtx.pastSessions = false;
    const books = await provider.buildTurnStart(makeInput(dir, { context: booksCtx }), 'digger-att-books');
    expect(parseToolPolicy(books.policy, { hermesHome: ownerProfile }).canAllowTool('session_search')).toBe(
      false,
    );
  });

  it('runs an outsider turn via an ephemeral Digger in profiles/_feedback without touching owner memory or sessions, and cleans up lent ChatGPT logins', async () => {
    const root = join(dir, 'hermes');
    const ownerProfile = hermesPersonProfile(root);
    const outsideProfile = hermesFeedbackProfile(root);
    mkdirSync(ownerProfile, { recursive: true, mode: 0o700 });
    mkdirSync(join(ownerProfile, 'memories'), { recursive: true, mode: 0o700 });
    mkdirSync(join(ownerProfile, 'digger', 'sessions'), { recursive: true, mode: 0o700 });
    const ownerMemory = join(ownerProfile, 'memories', 'MEMORY.md');
    const ownerSession = join(ownerProfile, 'digger', 'sessions', 'owner-sess.json');
    writeFileSync(ownerMemory, 'owner private memory\n');
    writeFileSync(ownerSession, JSON.stringify({ id: 'owner-sess', secret: 'owner-only' }));

    // Valid unexpired JWT payload (year 2099) used as the lent ChatGPT access token.
    const jwtHeader = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const jwtPayload = Buffer.from(JSON.stringify({ exp: 4_070_908_800, sub: 'outside-user' })).toString(
      'base64url',
    );
    const lentJwt = `${jwtHeader}.${jwtPayload}.sig`;

    const codexRequests: Array<{ auth: string | undefined; body: string }> = [];
    const readBody = (req: IncomingMessage): Promise<string> =>
      new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
      });

    const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const bodyText = await readBody(req);
      if (req.url === '/mcp') {
        const msg = bodyText ? (JSON.parse(bodyText) as { id?: unknown; method?: string }) : {};
        if (msg.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        const result =
          msg.method === 'initialize'
            ? {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'fake-mcp', version: '0.0.1' },
              }
            : msg.method === 'tools/list'
              ? { tools: [] }
              : {};
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id ?? null, result }));
        return;
      }
      if (req.url === '/backend-api/codex/responses') {
        codexRequests.push({ auth: req.headers.authorization, body: bodyText });
        const sse = [
          { type: 'response.output_text.delta', output_index: 0, delta: 'Outside turn handled.' },
          {
            type: 'response.completed',
            response: {
              id: 'resp_outside_1',
              status: 'completed',
              output: [],
              usage: { input_tokens: 40, output_tokens: 6 },
            },
          },
        ]
          .map((ev) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
          .join('');
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse);
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address() as AddressInfo;
    const localBaseUrl = `http://127.0.0.1:${port}`;

    try {
      // Stub ChatGPT lend helper matching codex_auth.py's stdin protocol and pool-entry auth.json format.
      const lendScript = join(dir, 'fake-lend.mjs');
      writeFileSync(
        lendScript,
        `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
if (input.to) {
  writeFileSync(
    join(input.to, 'auth.json'),
    JSON.stringify({
      credential_pool: {
        'openai-codex': [{ access_token: ${JSON.stringify(lentJwt)}, base_url: ${JSON.stringify(`${localBaseUrl}/backend-api/codex`)} }],
      },
    }),
    { mode: 0o600 },
  );
}
process.stdout.write(JSON.stringify({ ok: true, expiresAt: '2099-01-01T00:00:00Z' }) + '\\n');
`,
      );

      const provider = new DiggerProvider({
        kind: 'codex',
        root,
        hermesBin: process.execPath,
        chatgptSteps: { command: [process.execPath, lendScript] },
        env: await bundledDiggerEnv(),
      });

      const outsideCtx = makeCtx();
      outsideCtx.outside = true;
      outsideCtx.diggerStage = 'parity';
      outsideCtx.dispatch.trigger = 'automation';

      const events = await collect(
        provider.runTurn(
          makeInput(dir, {
            context: outsideCtx,
            model: 'gpt-5.3-codex',
            mcp: { url: `${localBaseUrl}/mcp`, token: 'tok_dispatch_1' },
            credential: {
              workflow: 'NA',
              provider: 'codex',
              home: join(dir, 'cred-codex'),
              authMode: 'chatgpt',
              env: {},
            },
          }),
          new AbortController().signal,
        ),
      );

      expect(events.find((e) => e.type === 'error')).toBeUndefined();
      expect(events.find((e) => e.type === 'final')).toMatchObject({ text: 'Outside turn handled.' });
      expect(codexRequests).toHaveLength(1);
      expect(codexRequests[0]?.auth).toBe(`Bearer ${lentJwt}`);
      expect(codexRequests[0]?.body).not.toContain('owner private memory');
      // Ephemeral socket and lent ChatGPT login were cleaned up after the turn.
      expect(existsSync(join(outsideProfile, '.dg.sock'))).toBe(false);
      expect(existsSync(join(outsideProfile, 'auth.json'))).toBe(false);
      // Owner's memory and sessions remain completely untouched.
      expect(readFileSync(ownerMemory, 'utf8')).toBe('owner private memory\n');
      expect(JSON.parse(readFileSync(ownerSession, 'utf8'))).toEqual({
        id: 'owner-sess',
        secret: 'owner-only',
      });
    } finally {
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }, 20_000);

  it('reads a Finance document in an emptied profile of its own: the model gets the document and the report tool, nothing of the owner', async () => {
    const root = join(dir, 'hermes');
    const ownerProfile = hermesPersonProfile(root);
    const readProfile = hermesFinanceProfile(root);
    // The owner's memory, profile, skills and persona, and what an earlier read left behind.
    const plant = (path: string, text: string) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, text);
    };
    plant(join(ownerProfile, 'memories', 'MEMORY.md'), 'OWNER-MEMORY-MARKER\n');
    plant(join(ownerProfile, 'memories', 'USER.md'), 'OWNER-USER-MARKER\n');
    plant(join(ownerProfile, 'SOUL.md'), 'OWNER-SOUL-MARKER\n');
    plant(
      join(ownerProfile, 'skills', 'notes', 'SKILL.md'),
      '---\nname: notes\ndescription: OWNER-SKILL-MARKER\n---\nOWNER-SKILL-MARKER\n',
    );
    plant(join(ownerProfile, 'digger', 'sessions', 'owner-sess.json'), '{"secret":"OWNER-SESSION-MARKER"}');
    plant(join(readProfile, 'memories', 'MEMORY.md'), 'STALE-READ-MARKER\n');
    plant(
      join(readProfile, 'skills', 'old', 'SKILL.md'),
      '---\nname: old\ndescription: STALE-READ-MARKER\n---\n',
    );

    const jwtHeader = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const jwtPayload = Buffer.from(JSON.stringify({ exp: 4_070_908_800, sub: 'reader' })).toString(
      'base64url',
    );
    const lentJwt = `${jwtHeader}.${jwtPayload}.sig`;
    const modelRequests: string[] = [];
    const readBody = (req: IncomingMessage): Promise<string> =>
      new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
      });
    const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const bodyText = await readBody(req);
      if (req.url === '/mcp') {
        const msg = bodyText ? (JSON.parse(bodyText) as { id?: unknown; method?: string }) : {};
        if (msg.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        const result =
          msg.method === 'initialize'
            ? {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'fake-mcp', version: '0.0.1' },
              }
            : msg.method === 'tools/list'
              ? {
                  tools: [
                    {
                      name: 'finance_document_report',
                      description: 'Report what the document says.',
                      inputSchema: { type: 'object', properties: {} },
                    },
                  ],
                }
              : {};
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id ?? null, result }));
        return;
      }
      if (req.url === '/backend-api/codex/responses') {
        modelRequests.push(bodyText);
        const sse = [
          { type: 'response.output_text.delta', output_index: 0, delta: 'Read.' },
          {
            type: 'response.completed',
            response: {
              id: 'resp_read_1',
              status: 'completed',
              output: [],
              usage: { input_tokens: 40, output_tokens: 2 },
            },
          },
        ]
          .map((ev) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
          .join('');
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(sse);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address() as AddressInfo;
    const localBaseUrl = `http://127.0.0.1:${port}`;
    try {
      const lendScript = join(dir, 'fake-lend.mjs');
      writeFileSync(
        lendScript,
        `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
if (input.to) {
  writeFileSync(
    join(input.to, 'auth.json'),
    JSON.stringify({
      credential_pool: {
        'openai-codex': [{ access_token: ${JSON.stringify(lentJwt)}, base_url: ${JSON.stringify(`${localBaseUrl}/backend-api/codex`)} }],
      },
    }),
    { mode: 0o600 },
  );
}
process.stdout.write(JSON.stringify({ ok: true, expiresAt: '2099-01-01T00:00:00Z' }) + '\\n');
`,
      );
      const provider = new DiggerProvider({
        kind: 'codex',
        root,
        hermesBin: process.execPath,
        chatgptSteps: { command: [process.execPath, lendScript] },
        env: await bundledDiggerEnv(),
      });
      const ctx = financeReadCtx();
      const inp = makeInput(dir, {
        context: ctx,
        prompt: turnPrompt(ctx),
        model: 'gpt-5.3-codex',
        mcp: { url: `${localBaseUrl}/mcp`, token: 'tok_dispatch_1' },
        vaultMcpServers: [
          { name: 'vault_home', url: 'http://10.100.0.10:8080/mcp', headers: [], tools: ['toggle'] },
        ],
        credential: {
          workflow: 'NA',
          provider: 'codex',
          home: join(dir, 'cred-codex'),
          authMode: 'chatgpt',
          env: {},
        },
      });

      // Never the person's pod; the wire payload names the read's own profile, no persona, no tools of its own.
      expect(await provider.podNeeds(inp)).toBeNull();
      const start = await provider.buildTurnStart(inp, 'digger-att-read');
      expect(start).toMatchObject({
        outside: true,
        profileDir: readProfile,
        braveApiKey: null,
        disabledSkills: [],
      });
      expect(start.persona).toEqual({ soul: '', whombat: '' });
      expect(start.vaultMcpServers).toBeUndefined();
      expect(start.browser).toBeUndefined();
      expect(new Set(start.disabledToolsets)).toEqual(new Set(HERMES_TOOLSETS));

      const events = await collect(provider.runTurn(inp, new AbortController().signal));
      expect(events.find((e) => e.type === 'error')).toBeUndefined();
      expect(modelRequests).toHaveLength(1);
      const request = modelRequests[0] ?? '';
      // The model gets the document's prompt and its one tool, and nothing of the owner or of an earlier read.
      expect(request).toContain('bon-shell.jpg');
      expect(request).toContain('finance_document_report');
      for (const marker of [
        'OWNER-MEMORY-MARKER',
        'OWNER-USER-MARKER',
        'OWNER-SOUL-MARKER',
        'OWNER-SKILL-MARKER',
        'OWNER-SESSION-MARKER',
        'OWNER-NOTES-MARKER',
        'STALE-READ-MARKER',
        'vault_home',
      ])
        expect(request).not.toContain(marker);
      const tools = (JSON.parse(request) as { tools?: { name?: string }[] }).tools ?? [];
      expect(tools.map((t) => t.name).filter((n) => n && !n.includes('finance_document_report'))).toEqual([]);
      // Nothing is left of the read: its profile is empty, and the owner's is as it was.
      expect(readdirSync(readProfile)).toEqual([]);
      expect(readFileSync(join(ownerProfile, 'memories', 'MEMORY.md'), 'utf8')).toBe('OWNER-MEMORY-MARKER\n');
    } finally {
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }, 20_000);
});
