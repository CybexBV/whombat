/**
 * Integration tests for `DiggerTurnRunner`, `chooseModelTransport`, `createScriptedDevTransport`,
 * tool adapters, unified cache/usage paths, `mapModelErrorInfo`, `session.forget` on disk, and
 * seams (`resolveTransport`, `extraTools`, `beforeModelCall`).
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server as HttpServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import {
  type DiggerServerMessage,
  DiggerTurnEvent,
  type DiggerTurnStart,
  type DiggerTurnSteer,
  FINANCE_TURN_META,
  isDiggerSessionId,
  parseDiggerServerLine,
} from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodePng } from './attachments/index.js';
import type { BrowserDriver, NavigateOptions } from './browser/index.js';
import { formatCompactionSummaryMessage } from './compress/index.js';
import { planModelRequestCache } from './context/index.js';
import { attachLineReader, writeDiggerMessage } from './framing.js';
import {
  FakeModelTransport,
  fakeTextReply,
  fakeToolCallReply,
  type ModelEvent,
  type ModelRequest,
  type ModelTransport,
} from './model/index.js';
import type { ReviewUsageReport } from './review/index.js';
import type { DiggerAskReply, DiggerAskRequest, TurnContext } from './runner.js';
import { WarmSessionStore } from './runner.js';
import { DiggerServer } from './server.js';
import { SessionStore } from './session/index.js';
import { makeToolResult } from './tools/output.js';
import { TODO_INJECTION_HEADER } from './tools/todo.js';
import type { DiggerTool } from './tools/types.js';
import {
  chooseModelTransport,
  DEFAULT_DIGGER_MODEL,
  defaultModelForRoute,
  MODEL_NOT_NAMED_ERROR_CODE,
} from './transport.js';
import { compactionMarkOf, DiggerTurnRunner } from './turn-runner.js';
import { mapModelErrorInfo } from './usage/index.js';

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function startFakeMcpServer(
  tools: Tool[],
  onCall: (
    name: string,
    args: Record<string, unknown>,
    token: string,
  ) => CallToolResult | Promise<CallToolResult>,
) {
  const calls: { name: string; args: Record<string, unknown>; token: string }[] = [];
  const httpServer: HttpServer = createServer(async (req, res) => {
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    const body = await readJsonBody(req);
    const mcp = new Server(
      { name: 'whombat', version: '1.0.0' },
      { capabilities: { tools: { listChanged: false } } },
    );
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>;
      calls.push({ name: request.params.name, args, token });
      return onCall(request.params.name, args, token);
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        httpServer.closeAllConnections?.();
        httpServer.close(() => resolve());
      }),
  };
}

function makeStart(cwd: string, mcpUrl: string, over: Partial<DiggerTurnStart> = {}): DiggerTurnStart {
  return {
    type: 'turn.start',
    dispatchId: 'dsp_turn_1',
    attempt: 1,
    resumeSessionId: null,
    prompt: 'Check the status and update notes.txt.',
    attachments: [],
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    fast: false,
    cwd,
    sandbox: 'workspace-write',
    network: false,
    mcp: { url: mcpUrl, token: 'tok_turn_1' },
    policy: {
      default: 'block',
      rules: [
        { tools: ['mcp__whombat__*'], action: 'allow' },
        { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'], action: 'allow' },
        { tools: ['memory', 'skills_list', 'skill_view'], action: 'allow' },
        { tools: ['web_search'], action: 'approve', key: 'web.browse' },
        { tools: ['extra_probe'], action: 'allow' },
        { tools: ['*'], action: 'block', message: 'Policy blocked this tool.' },
      ],
    },
    persona: {
      soul: 'You are Dusty, the owner’s agent in Whombat.',
      whombat: 'Answer in short plain English.',
      notes: 'Owner prefers concise updates.',
    },
    replyLanguage: 'nl',
    disabledSkills: [],
    route: { kind: 'none' },
    attemptRef: 'digger-att-test-1',
    ...over,
  };
}

function makeTurnContext(
  options: { ask?: (req: DiggerAskRequest) => Promise<DiggerAskReply>; signal?: AbortSignal } = {},
) {
  const events: DiggerTurnEvent[] = [];
  const steered: string[] = [];
  const asks: DiggerAskRequest[] = [];
  const listeners = new Set<(s: DiggerTurnSteer) => void>();
  const controller = new AbortController();
  const signal = options.signal ?? controller.signal;

  const ctx: TurnContext = {
    emit: (ev) => events.push(ev),
    ask: async (req) => {
      asks.push(req);
      if (options.ask) return options.ask(req);
      return { allow: false, reason: 'denied' };
    },
    steered: (id) => steered.push(id),
    onSteer: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sessions: new WarmSessionStore(),
    signal,
  };

  return {
    ctx,
    events,
    steered,
    asks,
    controller,
    sendSteer: (
      id: string,
      prompt: string,
      dispatchId = 'dsp_turn_1',
      attachments?: DiggerTurnSteer['attachments'],
    ) => {
      for (const l of listeners)
        l({ type: 'turn.steer', dispatchId, id, prompt, ...(attachments ? { attachments } : {}) });
    },
  };
}

function emitFakeResponse(
  req: ModelRequest,
  response: ReturnType<typeof fakeTextReply> | ReturnType<typeof fakeToolCallReply>,
): AsyncIterable<ModelEvent> {
  return new FakeModelTransport([response]).stream(req);
}

const fakePublicDns = async () => ['93.184.216.34'];

function makeAllowAllPolicy(): DiggerTurnStart['policy'] {
  return {
    default: 'block',
    rules: [{ tools: ['*'], action: 'allow' }],
  };
}

describe('DiggerTurnRunner integration', () => {
  let root: string;
  let profileDir: string;
  let workspaceDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'digger-turn-runner-'));
    profileDir = join(root, 'profile');
    workspaceDir = join(root, 'workspace');
    await mkdir(join(profileDir, 'memories'), { recursive: true });
    await mkdir(workspaceDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('builds system prompt from the runner’s soul, persona, replyLanguage late block, frozen memory and skills; runs MCP + file Edit + memory', async () => {
    await writeFile(join(profileDir, 'SOUL.md'), 'You are Dusty from disk SOUL.md.', 'utf8');
    await writeFile(join(profileDir, 'memories', 'MEMORY.md'), 'Existing durable note', 'utf8');
    await writeFile(join(profileDir, 'memories', 'USER.md'), 'Owner is Mara', 'utf8');
    await writeFile(join(workspaceDir, 'notes.txt'), 'status: pending\n', 'utf8');

    const mcp = await startFakeMcpServer(
      [
        {
          name: 'get_status',
          description: 'Reads box status.',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
      () => ({
        content: [{ type: 'text', text: JSON.stringify({ status: 'ok', boxes: 1 }) }],
        structuredContent: { status: 'ok', boxes: 1 },
      }),
    );

    try {
      const fake = new FakeModelTransport([
        fakeToolCallReply([
          { id: 'tc_mcp', name: 'mcp__whombat__get_status', input: {} },
          {
            id: 'tc_edit',
            name: 'Edit',
            input: {
              file_path: join(workspaceDir, 'notes.txt'),
              old_string: 'status: pending',
              new_string: 'status: healthy',
            },
          },
          {
            id: 'tc_mem',
            name: 'memory',
            input: {
              target: 'memory',
              operations: [{ action: 'add', content: 'Box checked on Nov 30' }],
            },
          },
          { id: 'tc_skills', name: 'skills_list', input: {} },
        ]),
        fakeTextReply('All healthy and updated notes.txt.'),
      ]);

      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => fake,
      });
      const turn = makeTurnContext();
      const result = await runner.run(makeStart(workspaceDir, mcp.url), turn.ctx);

      expect(result).toEqual({ stopReason: 'end_turn' });
      expect(mcp.calls).toEqual([{ name: 'get_status', args: {}, token: 'tok_turn_1' }]);
      expect(await readFile(join(workspaceDir, 'notes.txt'), 'utf8')).toBe('status: healthy\n');

      // System prompt carried SOUL.md, persona, notes, frozen memory and skills index; replyLanguage stayed in late block on user message.
      expect(fake.requests).toHaveLength(2);
      const req1 = fake.requests[0]?.request;
      const req2 = fake.requests[1]?.request;
      expect(req1).toBeDefined();
      expect(req2).toBeDefined();
      if (!req1 || !req2) return;
      const sysText1 = Array.isArray(req1.system)
        ? req1.system.map((b) => b.text).join('\n\n')
        : (req1.system ?? '');
      const sysText2 = Array.isArray(req2.system)
        ? req2.system.map((b) => b.text).join('\n\n')
        : (req2.system ?? '');
      expect(sysText1).toBe(sysText2); // Frozen memory + stable system across calls!
      // The runner's soul wins over SOUL.md on disk.
      expect(sysText1).toContain('Dusty, the owner’s agent in Whombat');
      expect(sysText1).not.toContain('Dusty from disk SOUL.md');
      expect(sysText1).toContain('Answer in short plain English');
      expect(sysText1).toContain('Existing durable note');
      expect(sysText1).toContain('Owner is Mara');
      expect(sysText1).toContain('whombat:settings');
      expect(sysText1).not.toContain('Box checked on Nov 30'); // Memory snapshot stayed frozen for cache stability!

      // Late block with reply language landed on the turn's user message, not inside system.
      const userMsg = req1.messages[0];
      expect(userMsg?.role).toBe('user');
      expect(JSON.stringify(userMsg?.content)).toContain('<turn-context>');
      expect(JSON.stringify(userMsg?.content)).toContain('Dutch');
      // The late block comes first, so the turn's own prompt (and its reply-length line) stays last.
      const blocks = Array.isArray(userMsg?.content) ? userMsg.content : [];
      const firstBlock = blocks[0];
      const lastBlock = blocks.at(-1);
      expect(firstBlock?.type === 'text' ? firstBlock.text : '').toMatch(/^<turn-context>/);
      expect(lastBlock?.type === 'text' ? lastBlock.text : '').toBe('Check the status and update notes.txt.');

      // Whombat MCP tool events report the bare name `get_status` for runner activity/reply handling.
      const mcpCallEv = turn.events.find((e) => e.type === 'tool_call' && e.id === 'tc_mcp');
      const mcpResEv = turn.events.find((e) => e.type === 'tool_result' && e.id === 'tc_mcp');
      expect(mcpCallEv).toMatchObject({ type: 'tool_call', name: 'get_status', category: 'mcp' });
      expect(mcpResEv).toMatchObject({ type: 'tool_result', name: 'get_status', ok: true });

      // Durable write record recorded Edit and memory (not read-only MCP/skills_list) exactly once each.
      const writes = await runner.writeStore.inspect('dsp_turn_1');
      expect(writes.uncertain).toHaveLength(0);
      expect(writes.completed.map((w) => w.tool)).toEqual(['Edit', 'memory']);

      // Memory persisted to disk for future sessions.
      expect(await readFile(join(profileDir, 'memories', 'MEMORY.md'), 'utf8')).toContain(
        'Box checked on Nov 30',
      );
    } finally {
      await mcp.close();
    }
  });

  it('supports extraTools seam, keyed asks bridged to ctx.ask, and beforeModelCall compression seam', async () => {
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    let seamCleaned = 0;
    let compressedCalls = 0;

    const webTool: DiggerTool = {
      name: 'web_search',
      description: 'Search the web.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      readOnly: true,
      parallelSafe: false,
      category: 'web',
      async run(input) {
        return makeToolResult({
          ok: true,
          output: `results for ${String((input as { query: string }).query)}`,
        });
      },
    };
    const extraProbe: DiggerTool = {
      name: 'extra_probe',
      description: 'Extra seam tool.',
      inputSchema: { type: 'object', properties: {} },
      readOnly: true,
      parallelSafe: true,
      category: 'other',
      async run() {
        return makeToolResult({ ok: true, output: 'seam-ok' });
      },
    };

    try {
      const fake = new FakeModelTransport([
        fakeToolCallReply([
          { id: 'tc_ask', name: 'web_search', input: { query: 'whombat status' } },
          { id: 'tc_extra', name: 'extra_probe', input: {} },
        ]),
        fakeTextReply('Done with seam and ask.'),
      ]);

      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => fake,
        extraTools: () => ({
          tools: [webTool, extraProbe],
          close: () => {
            seamCleaned += 1;
          },
        }),
        beforeModelCall: (ctx) => {
          compressedCalls += 1;
          // Seam can observe and reshape messages right before each model call.
          return { messages: ctx.messages };
        },
      });

      const turn = makeTurnContext({
        ask: async (req) => {
          expect(req.keyId).toBe('web.browse');
          expect(req.tool).toBe('web_search');
          expect(req.toolCallId).toBe('tc_ask');
          return { allow: true, reason: 'person approved' };
        },
      });

      const result = await runner.run(makeStart(workspaceDir, mcp.url), turn.ctx);
      expect(result).toEqual({ stopReason: 'end_turn' });
      expect(turn.asks).toHaveLength(1);
      expect(compressedCalls).toBe(2);
      expect(seamCleaned).toBe(1);
      // Wire ask does not duplicate `permission` event (DiggerProvider emits it on turn.ask).
      expect(turn.events.filter((e) => e.type === 'permission')).toHaveLength(0);
    } finally {
      await mcp.close();
    }
  });

  it('routes model failures through mapModelFailure and fails closed on route:none outside dev scripted mode', async () => {
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      // 1. Failing closed when route is `none` and allowScriptedFake is false.
      const strictRunner = new DiggerTurnRunner({ profileDir, allowScriptedFake: false });
      const t1 = makeTurnContext();
      const r1 = await strictRunner.run(
        makeStart(workspaceDir, mcp.url, { route: { kind: 'none' } }),
        t1.ctx,
      );
      expect(r1.stopReason).toBe('error');
      const err1 = t1.events.find((e) => e.type === 'error');
      expect(err1).toMatchObject({
        type: 'error',
        retryable: false,
        credentialState: 'auth_expired',
        code: 'logged_out',
      });

      // 2. ModelTransport error mapped through mapModelFailure (extra_usage_blocked).
      const errorTransport = {
        name: 'failing-fake',
        async *stream(): AsyncIterable<ModelEvent> {
          yield {
            type: 'error',
            error: {
              message: 'Third-party apps draw from your extra usage on this plan.',
              code: 'extra_usage_blocked',
              retryable: false,
            },
          };
        },
      };
      const r2Runner = new DiggerTurnRunner({ profileDir, resolveTransport: () => errorTransport });
      const t2 = makeTurnContext();
      const r2 = await r2Runner.run(makeStart(workspaceDir, mcp.url), t2.ctx);
      expect(r2.stopReason).toBe('error');
      expect(t2.events.find((e) => e.type === 'error')).toMatchObject({
        type: 'error',
        retryable: false,
        credentialState: 'quota_exhausted',
        code: 'extra_usage_blocked',
      });

      // 3. Direct unit check on mapModelErrorInfo for rate_limit reset & outage.
      const resetEv = mapModelErrorInfo({
        message: 'Plan limit reached',
        code: 'rate_limit',
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2026-12-01T12:00:00Z',
      });
      expect(resetEv).toMatchObject({
        type: 'error',
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2026-12-01T12:00:00.000Z',
      });
      expect(resetEv.message).toContain('2026-12-01T12:00:00Z');
    } finally {
      await mcp.close();
    }
  });

  it('ends a chat still too long after shortening as a final refusal in plain words', async () => {
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      let calls = 0;
      const tooLong = {
        name: 'too-long-fake',
        async *stream(): AsyncIterable<ModelEvent> {
          calls += 1;
          yield {
            type: 'error',
            error: {
              message: 'prompt is too long: 250000 tokens > 200000 maximum',
              code: 'request_rejected',
              retryable: false,
            },
          };
        },
      };
      const runner = new DiggerTurnRunner({ profileDir, resolveTransport: () => tooLong });
      const turn = makeTurnContext();
      const result = await runner.run(makeStart(workspaceDir, mcp.url), turn.ctx);
      expect(result.stopReason).toBe('refusal');
      expect(turn.events.find((e) => e.type === 'error')).toMatchObject({
        code: 'provider.context_overflow',
        retryable: false,
      });
      // The first try and two retries after shortening; the shortening itself may ask the model too.
      expect(calls).toBeGreaterThanOrEqual(3);
    } finally {
      await mcp.close();
    }
  });

  it('lets a session’s frozen memory go with its warm copy, so a later resume reads memory afresh', async () => {
    await writeFile(join(profileDir, 'memories', 'MEMORY.md'), 'First durable note', 'utf8');
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      const fake = new FakeModelTransport([
        fakeTextReply('One.'),
        fakeTextReply('Two.'),
        fakeTextReply('Three.'),
        fakeTextReply('Four.'),
      ]);
      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => fake,
        sessionStore: new SessionStore(profileDir, { maxWarmSessions: 1 }),
      });
      const systemOf = (i: number) => {
        const system = fake.requests[i]?.request.system;
        return Array.isArray(system) ? system.map((b) => b.text).join('\n\n') : (system ?? '');
      };
      const turn = async (dispatchId: string, resumeSessionId: string | null) => {
        const t = makeTurnContext();
        await runner.run(makeStart(workspaceDir, mcp.url, { dispatchId, resumeSessionId }), t.ctx);
        const ev = t.events.find((e) => e.type === 'session');
        return ev?.type === 'session' ? ev.sessionId : '';
      };

      const first = await turn('dsp_mem_1', null);
      await writeFile(join(profileDir, 'memories', 'MEMORY.md'), 'Second durable note', 'utf8');
      // Still warm: the session keeps the memory it started with.
      await turn('dsp_mem_2', first);
      expect(systemOf(1)).toContain('First durable note');
      // Another session takes the only warm place: the first one's memory goes with it.
      await turn('dsp_mem_3', null);
      await writeProfileSkill(profileDir, 'delta-sweep', 'Sweeps the delta logs.');
      await turn('dsp_mem_4', first);
      expect(systemOf(3)).toContain('Second durable note');
      // The frozen skills index went with the memory: the resumed session lists today's skills.
      expect(systemOf(3)).toContain('delta-sweep');
      await runner.close();
    } finally {
      await mcp.close();
    }
  });

  it('wires session.forget over DiggerServer to SessionStore.forget (drops warm + on-disk files)', async () => {
    const socketPath = join(root, 'forget.sock');
    const runner = new DiggerTurnRunner({
      profileDir,
      allowScriptedFake: true,
    });
    const server = new DiggerServer({ socketPath, runner });
    await server.listen();

    try {
      const sock = netConnect(socketPath);
      const msgs: DiggerServerMessage[] = [];
      const waiters: (() => void)[] = [];
      attachLineReader(sock, {
        onLine: (line) => {
          const parsed = parseDiggerServerLine(line);
          if (parsed.ok) {
            msgs.push(parsed.message);
            for (const w of waiters.splice(0)) w();
          }
        },
        onOversized: () => {},
        onClose: () => {},
      });
      const waitFor = async (pred: () => boolean) => {
        while (!pred()) {
          await new Promise<void>((resolve) => waiters.push(resolve));
        }
      };

      writeDiggerMessage(sock, { type: 'hello', v: 1 });
      await waitFor(() => msgs.some((m) => m.type === 'ready'));

      writeDiggerMessage(sock, makeStart(workspaceDir, 'http://127.0.0.1:9'));
      await waitFor(() => msgs.some((m) => m.type === 'turn.done'));

      const sessEv = msgs.find(
        (m): m is Extract<DiggerServerMessage, { type: 'turn.event' }> =>
          m.type === 'turn.event' && m.event.type === 'session',
      );
      expect(sessEv?.event.type).toBe('session');
      const sessionId = sessEv?.event.type === 'session' ? sessEv.event.sessionId : '';
      expect(isDiggerSessionId(sessionId)).toBe(true);
      const sessionFile = runner.sessionStore.pathFor(sessionId);
      expect(existsSync(sessionFile)).toBe(true);

      writeDiggerMessage(sock, { type: 'session.forget', sessionId });
      await waitFor(() => msgs.some((m) => m.type === 'session.forgotten' && m.sessionId === sessionId));

      const forgotten = msgs.find(
        (m): m is Extract<DiggerServerMessage, { type: 'session.forgotten' }> =>
          m.type === 'session.forgotten' && m.sessionId === sessionId,
      );
      expect(forgotten?.dropped).toBe(true);
      expect(existsSync(sessionFile)).toBe(false);
      expect(await runner.sessionStore.resume(sessionId)).toBeNull();
      sock.destroy();
    } finally {
      await server.close();
    }
  });

  it('unifies ModelRequest cache planning and never exceeds 4 breakpoints', () => {
    const planned = planModelRequestCache({
      system: [
        { type: 'text', text: 'stable prefix' },
        { type: 'text', text: 'session suffix' },
      ],
      tools: [{ name: 'Read', description: 'Read file', inputSchema: { type: 'object' } }],
      messages: [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'second' },
      ],
      lateBlock: '<turn-context><reply-language>nl</reply-language></turn-context>',
      ttl: '5m',
    });

    expect(planned.cache.positions?.length).toBeLessThanOrEqual(4);
    expect(planned.cache.positions?.some((p) => p.target === 'system')).toBe(true);
    expect(planned.cache.positions?.some((p) => p.target === 'system' && p.index === 1)).toBe(true);
    expect(planned.cache.positions?.filter((p) => p.target === 'message')).toHaveLength(2);
    // Late block attached to the latest user message, leaving message 0 untouched.
    expect(planned.messages[0]?.content).toBe('first');
    expect(JSON.stringify(planned.messages[2]?.content)).toContain('<turn-context>');
  });

  it('rejects scripted fake transport when NODE_ENV is production even if allowScriptedFake is true', async () => {
    const start = makeStart(workspaceDir, 'http://127.0.0.1:9', { route: { kind: 'none' } });
    await expect(
      chooseModelTransport({
        route: start.route,
        start,
        profileDir,
        env: { NODE_ENV: 'production' },
        allowScriptedFake: true,
      }),
    ).rejects.toMatchObject({ code: 'logged_out', retryable: false });
  });

  it('chooses every parity route transport via turnRouteDataFromDiggerRoute + chooseRouteTransport and enforces pilot & unknown refusals', async () => {
    const keyFile = join(root, 'api-key');
    await writeFile(keyFile, 'sk-test-key-0001\n', { mode: 0o600 });
    const baseStart = makeStart(workspaceDir, 'http://127.0.0.1:9');

    const cases: Array<{ route: DiggerTurnStart['route']; expectedName: string }> = [
      {
        route: { kind: 'api_key', stage: 'parity', provider: 'claude', apiKeyFile: keyFile },
        expectedName: 'anthropic-api',
      },
      {
        route: { kind: 'api_key', stage: 'parity', provider: 'codex', apiKeyFile: keyFile },
        expectedName: 'openai-responses',
      },
      {
        route: {
          kind: 'api_key',
          stage: 'parity',
          provider: 'codex',
          apiKeyFile: keyFile,
          baseUrl: 'https://openrouter.example.com/api/v1',
        },
        expectedName: 'chat-completions',
      },
      {
        route: {
          kind: 'own_plan',
          stage: 'parity',
          provider: 'claude',
          credentialHome: root,
          authMode: 'api_key',
        },
        expectedName: 'anthropic-api',
      },
      {
        route: { kind: 'chatgpt', stage: 'parity', profileDir },
        expectedName: 'chatgpt-subscription-codex',
      },
      {
        route: {
          kind: 'gateway',
          stage: 'parity',
          provider: 'codex',
          name: 'Fusebox',
          baseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
          home: join(root, 'gw-codex'),
          credentialRef: 'att_ref_codex',
        },
        expectedName: 'whombat-chatgpt-gateway',
      },
      {
        route: {
          kind: 'local',
          stage: 'parity',
          baseUrl: 'http://10.100.0.20:11434/v1',
          model: 'qwen2.5-coder:32b',
        },
        expectedName: 'chat-completions',
      },
    ];

    for (const c of cases) {
      const transport = await chooseModelTransport({
        route: c.route,
        start: { ...baseStart, route: c.route },
        profileDir,
        env: {},
        allowScriptedFake: false,
      });
      expect(transport.name).toBe(c.expectedName);
      await transport.close?.();
    }

    // Pilot boundary rejects non-Claude routes plainly (omitted stage defaults to 'pilot').
    const pilotChatgpt: DiggerTurnStart['route'] = { kind: 'chatgpt', profileDir };
    await expect(
      chooseModelTransport({
        route: pilotChatgpt,
        start: { ...baseStart, route: pilotChatgpt },
        profileDir,
        env: {},
        allowScriptedFake: false,
      }),
    ).rejects.toMatchObject({ code: 'request_rejected', retryable: false });

    // Unsupported route fails closed in DiggerTurnRunner with a plain-English refusal.
    const runner = new DiggerTurnRunner({ profileDir, allowScriptedFake: false });
    const turn = makeTurnContext();
    const badRoute = { kind: 'mystery_route' } as unknown as DiggerTurnStart['route'];
    const res = await runner.run(
      makeStart(workspaceDir, 'http://127.0.0.1:9', { route: badRoute }),
      turn.ctx,
    );
    expect(res.stopReason).toBe('error');
    const errEv = turn.events.find((e) => e.type === 'error');
    expect(errEv).toMatchObject({ type: 'error', retryable: false });
    expect(errEv?.type === 'error' ? errEv.message : '').toMatch(/not supported|isn’t supported/i);
    await runner.close();
  });

  it('wires browser, web_search, attachments (prompt & steer), vision, todo, session_search, execute_code, delegate_task, and skill_manage', async () => {
    let gateReached!: () => void;
    const gateReachedP = new Promise<void>((r) => {
      gateReached = r;
    });
    let releaseSteerGate!: () => void;
    const steerGate = new Promise<void>((r) => {
      releaseSteerGate = r;
    });

    const mcp = await startFakeMcpServer(
      [
        {
          name: 'wait_gate',
          description: 'Pauses briefly so a steer with an attachment can be injected.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      async (name) => {
        if (name === 'wait_gate') {
          gateReached();
          await steerGate;
        }
        return { content: [{ type: 'text', text: 'gate ok' }] };
      },
    );

    const tinyPng = encodePng({ width: 2, height: 2, channels: 4, data: Buffer.alloc(16, 180) });
    const promptImgPath = join(root, 'prompt-photo.png');
    const steerNotePath = join(root, 'steer-note.txt');
    const workspaceImgPath = join(workspaceDir, 'diagram.png');
    const workspaceFilePath = join(workspaceDir, 'data.txt');
    await writeFile(promptImgPath, tinyPng);
    await writeFile(steerNotePath, 'extra-steer-clue-42\n');
    await writeFile(workspaceImgPath, tinyPng);
    await writeFile(workspaceFilePath, 'secret-value-from-file\n');

    // Create a prior Digger session on disk so `session_search` finds it.
    const runnerHelper = new DiggerTurnRunner({ profileDir });
    const oldSession = await runnerHelper.sessionStore.create('digger:prior-session-1');
    await oldSession.append({ role: 'user', content: 'Remember the juniper-lantern deployment steps.' });
    await oldSession.append({ role: 'assistant', content: 'Saved juniper-lantern steps.' });
    await runnerHelper.close();

    // Fake BrowserDriver returning deterministic snapshot & screenshot PNG.
    let browserClosed = 0;
    const navigatedUrls: string[] = [];
    const fakeDriver: BrowserDriver = {
      async navigate(url, opts: NavigateOptions) {
        if (opts.checkRedirectUrl) {
          const blocked = await opts.checkRedirectUrl(url);
          if (blocked) return { url, title: '', blockedReason: blocked };
        }
        navigatedUrls.push(url);
        return { url, title: 'Example Status' };
      },
      async snapshot() {
        return { snapshot: 'link "Details" [ref=e1]', elementCount: 1 };
      },
      async getText() {
        return 'All systems nominal.';
      },
      async click() {},
      async type() {},
      async press() {},
      async scroll() {},
      async back() {
        return { url: 'https://example.com' };
      },
      async currentUrl() {
        return 'https://example.com';
      },
      async console() {
        return { consoleMessages: [], jsErrors: [] };
      },
      async evaluate() {
        return { ok: true, value: 'ok' };
      },
      async screenshot() {
        return { data: tinyPng, mediaType: 'image/png' };
      },
      close() {
        browserClosed += 1;
      },
    };

    // Fake Brave Search fetch returning deterministic hits.
    const searchUrls: string[] = [];
    const fakeBraveFetch: typeof fetch = async (input) => {
      searchUrls.push(String(input));
      return new Response(
        JSON.stringify({
          web: {
            results: [
              { title: 'Example Docs', url: 'https://example.com/docs', description: 'Helpful guide.' },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    // Tiny fake commands launcher script that forwards `bash -c <cmd>` straight to `/bin/sh -c` for `execute_code`.
    const fakeLauncherScript = join(root, 'fake-launcher.mjs');
    await writeFile(
      fakeLauncherScript,
      [
        "import { spawn } from 'node:child_process';",
        'const args = process.argv.slice(2);',
        "const child = spawn(args[0], args.slice(1), { stdio: 'inherit' });",
        "child.on('exit', (code, sig) => process.exit(code ?? (sig ? 128 : 1)));",
      ].join('\n'),
    );

    const allParityPolicy: DiggerTurnStart['policy'] = {
      default: 'block',
      rules: [
        { tools: ['mcp__whombat__*'], action: 'allow' },
        { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'execute_code'], action: 'allow' },
        {
          tools: [
            'memory',
            'skills_list',
            'skill_view',
            'skill_manage',
            'todo_list',
            'session_search',
            'vision_analyze',
            'delegate_task',
            'web_search',
            'browser_*',
          ],
          action: 'allow',
        },
        { tools: ['*'], action: 'block', message: 'Blocked by policy.' },
      ],
    };

    const requests: ModelRequest[] = [];
    let mainStep = 0;
    let childCalls = 0;

    // Smart fake transport handling both parent steps and the delegated child loop.
    const smartTransport: ModelTransport = {
      name: 'fake-parity-transport',
      async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
        requests.push(req);
        const sysText =
          typeof req.system === 'string' ? req.system : (req.system ?? []).map((b) => b.text).join('\n');
        // Delegated child has its own system prompt mentioning isolated subagent/task goal without parent's SOUL.
        if (!sysText.includes('Dusty')) {
          childCalls += 1;
          yield* emitFakeResponse(
            req,
            fakeTextReply('Child summary: verified everything.', {
              usage: { inputTokens: 300, uncachedInputTokens: 300, outputTokens: 45, costUsd: 0.002 },
            }),
          );
          return;
        }

        mainStep += 1;
        if (mainStep === 1) {
          yield* emitFakeResponse(
            req,
            fakeToolCallReply(
              [
                { id: 'tc_browse', name: 'browser_navigate', input: { url: 'https://example.com' } },
                { id: 'tc_bvis', name: 'browser_vision', input: { question: 'Describe header' } },
                { id: 'tc_search', name: 'web_search', input: { query: 'whombat docs', limit: 2 } },
                {
                  id: 'tc_vis',
                  name: 'vision_analyze',
                  input: { image_url: workspaceImgPath, question: 'Inspect diagram' },
                },
                {
                  id: 'tc_todo',
                  name: 'todo_list',
                  input: { todos: [{ id: '1', content: 'Finish audit', status: 'in_progress' }] },
                },
                { id: 'tc_sess', name: 'session_search', input: { query: 'juniper-lantern' } },
                {
                  id: 'tc_skill',
                  name: 'skill_manage',
                  input: {
                    operations: [
                      {
                        action: 'create',
                        name: 'garden-care',
                        content:
                          '---\nname: garden-care\ndescription: Use when checking garden sensors. Reads status cleanly.\n---\n\nAlways check moisture first.\n',
                      },
                    ],
                  },
                },
                {
                  id: 'tc_exec',
                  name: 'execute_code',
                  input: {
                    code: `from hermes_tools import read_file\nres = read_file(${JSON.stringify(workspaceFilePath)})\nprint("GOT:" + res["content"].strip())`,
                  },
                },
                {
                  id: 'tc_del',
                  name: 'delegate_task',
                  input: { tasks: [{ goal: 'Check sub-task health' }] },
                },
                { id: 'tc_gate', name: 'mcp__whombat__wait_gate', input: {} },
              ],
              { usage: { inputTokens: 1000, uncachedInputTokens: 1000, outputTokens: 120, costUsd: 0.01 } },
            ),
          );
          return;
        }

        yield* emitFakeResponse(
          req,
          fakeTextReply('All parity tools succeeded.', {
            usage: { inputTokens: 1500, uncachedInputTokens: 1500, outputTokens: 50, costUsd: 0.005 },
          }),
        );
      },
    };

    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => smartTransport,
      browserDriver: fakeDriver,
      browserResolveHost: fakePublicDns,
      webSearch: { fetchImpl: fakeBraveFetch },
      executeCodeLauncher: { node: process.execPath, script: fakeLauncherScript },
      compression: { enabled: false, backgroundEnabled: false },
      review: { enabled: false },
    });

    try {
      const turn = makeTurnContext();
      const start = makeStart(workspaceDir, mcp.url, {
        policy: allParityPolicy,
        network: true,
        braveApiKey: 'brave_test_key_123',
        browser: { cdpUrl: 'http://127.0.0.1:47105', sites: ['example.com'] },
        attachments: [
          {
            id: 'att_img_1',
            name: 'prompt-photo.png',
            mediaType: 'image/png',
            size: tinyPng.length,
            kind: 'image',
            path: promptImgPath,
          },
        ],
      });

      const runPromise = runner.run(start, turn.ctx);
      // Wait for wait_gate event (fail immediately if the turn ended early before reaching wait_gate).
      await Promise.race([
        gateReachedP,
        runPromise.then((early) => {
          throw new Error(
            `Turn ended before wait_gate: ${JSON.stringify(early)} events=${JSON.stringify(turn.events)}`,
          );
        }),
      ]);
      turn.sendSteer('steer_with_att', 'Check the attached clue too.', start.dispatchId, [
        {
          id: 'att_steer_1',
          name: 'steer-note.txt',
          mediaType: 'text/plain',
          size: 20,
          kind: 'text',
          path: steerNotePath,
        },
      ]);
      releaseSteerGate();

      const res = await runPromise;
      expect(res).toEqual({ stopReason: 'end_turn' });
      expect(browserClosed).toBe(1);
      expect(navigatedUrls).toEqual(['https://example.com']);
      expect(searchUrls.length).toBe(1);
      expect(childCalls).toBe(1);

      // Verify advertised tool list on request 1 included every parity tool.
      const advertisedNames = new Set((requests[0]?.tools ?? []).map((t) => t.name));
      for (const expectedTool of [
        'browser_navigate',
        'browser_vision',
        'web_search',
        'vision_analyze',
        'todo_list',
        'session_search',
        'skill_manage',
        'execute_code',
        'delegate_task',
      ]) {
        expect(advertisedNames.has(expectedTool), `expected tool ${expectedTool}`).toBe(true);
      }

      // Verify prompt image attachment reached the model as a ModelImageBlock.
      const firstUser = requests[0]?.messages[0];
      expect(Array.isArray(firstUser?.content)).toBe(true);
      expect(Array.isArray(firstUser?.content) && firstUser.content.some((b) => b.type === 'image')).toBe(
        true,
      );

      // Verify step 2 received multimodal image results from browser_vision & vision_analyze,
      // tool outputs from execute_code / session_search / skill_manage / delegate_task, and steer attachment!
      const allMainReqs = requests.filter((r) =>
        (typeof r.system === 'string' ? r.system : (r.system ?? []).map((b) => b.text).join('\n')).includes(
          'Dusty',
        ),
      );
      const lastMainReq = allMainReqs[allMainReqs.length - 1];
      expect(lastMainReq).toBeDefined();
      const toolMsgs = (lastMainReq?.messages ?? []).filter((m) => m.role === 'tool');
      const byId = new Map(toolMsgs.map((m) => [m.toolCallId, m]));

      // Multimodal image blocks preserved for both browser_vision and vision_analyze!
      expect(Array.isArray(byId.get('tc_bvis')?.content)).toBe(true);
      expect(Array.isArray(byId.get('tc_vis')?.content)).toBe(true);
      expect(String(byId.get('tc_search')?.content)).toContain('Example Docs');
      expect(String(byId.get('tc_sess')?.content)).toContain('juniper-lantern');
      expect(String(byId.get('tc_skill')?.content)).toContain('"success":true');
      expect(String(byId.get('tc_exec')?.content)).toContain('1|secret-value-from-file');
      expect(String(byId.get('tc_del')?.content)).toContain('Child summary: verified everything.');

      // Steer attachment text reached the model!
      const steerMsgText = (lastMainReq?.messages ?? [])
        .filter((m) => m.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
      expect(steerMsgText).toContain('extra-steer-clue-42');
      expect(turn.steered).toContain('steer_with_att');

      // Delegated child usage (300 in, 45 out, $0.002) rolled into parent final.usage!
      const finalEvents = turn.events.filter((e) => e.type === 'final');
      const finalEv = finalEvents[finalEvents.length - 1];
      expect(finalEv?.type === 'final' ? finalEv.usage : undefined).toMatchObject({
        inputTokens: 1000 + (allMainReqs.length - 1) * 1500 + 300,
        outputTokens: 120 + (allMainReqs.length - 1) * 50 + 45,
        largestCallInputTokens: 1500,
      });

      // Skill created on disk under <profile>/skills/garden-care/SKILL.md.
      expect(existsSync(join(profileDir, 'skills', 'garden-care', 'SKILL.md'))).toBe(true);

      // Cold resume hydrates todo_list from disk!
      const sessEv = turn.events.find((e) => e.type === 'session');
      const sessionId = sessEv?.type === 'session' ? sessEv.sessionId : '';
      const coldFake = new FakeModelTransport([
        fakeToolCallReply([{ id: 'tc_read_todo', name: 'todo_list', input: {} }]),
        fakeTextReply('Todos hydrated.'),
      ]);
      const coldRunner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => coldFake,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: false },
      });
      const coldTurn = makeTurnContext();
      await coldRunner.run(
        makeStart(workspaceDir, mcp.url, {
          dispatchId: 'dsp_cold_todo',
          resumeSessionId: sessionId,
          policy: allParityPolicy,
        }),
        coldTurn.ctx,
      );
      const readTodoMsg = coldFake.requests[1]?.request.messages.find(
        (m) => m.role === 'tool' && m.toolCallId === 'tc_read_todo',
      );
      expect(String(readTodoMsg?.content)).toContain('Finish audit');
      await coldRunner.close();
    } finally {
      releaseSteerGate();
      await runner.close();
      await mcp.close();
    }
  });

  it('omits policy-denied, outside-forbidden, and assessment-disabled tools and refuses calls fail-closed', async () => {
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      // 1. Policy denies parity tools -> absent from req.tools AND refused fail-closed if invoked anyway.
      const denyFake = new FakeModelTransport([
        fakeToolCallReply([{ id: 'tc_denied', name: 'delegate_task', input: { tasks: [{ goal: 'hi' }] } }]),
        fakeTextReply('Understood, blocked.'),
      ]);
      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => denyFake,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: false },
      });
      const t1 = makeTurnContext();
      await runner.run(
        makeStart(workspaceDir, mcp.url, {
          braveApiKey: 'brave_key_1',
          browser: { cdpUrl: 'http://127.0.0.1:47105', sites: null },
          policy: {
            default: 'block',
            rules: [
              { tools: ['Read'], action: 'allow' },
              { tools: ['*'], action: 'block', message: 'Denied by test policy.' },
            ],
          },
        }),
        t1.ctx,
      );
      const tools1 = (denyFake.requests[0]?.request.tools ?? []).map((t) => t.name);
      expect(tools1).toEqual(['Read']);
      expect(t1.events.some((e) => e.type === 'permission' && e.tool === 'delegate_task' && !e.allowed)).toBe(
        true,
      );

      // 2a. Outsider turn pointed at the owner's profile fails closed without calling the model.
      await mkdir(join(profileDir, 'memories'), { recursive: true });
      await writeFile(join(profileDir, 'memories', 'MEMORY.md'), 'Owner private secret memory.\n');
      const refusedFake = new FakeModelTransport([fakeTextReply('Should never run.')]);
      const refusedRunner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => refusedFake,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: false },
      });
      const tRefused = makeTurnContext();
      const refusedRes = await refusedRunner.run(
        makeStart(workspaceDir, mcp.url, {
          dispatchId: 'dsp_outside_refused',
          outside: true,
          profileDir,
          policy: makeAllowAllPolicy(),
        }),
        tRefused.ctx,
      );
      expect(refusedRes.stopReason).toBe('error');
      expect(tRefused.events).toContainEqual(
        expect.objectContaining({ type: 'error', retryable: false, code: 'outsider_profile_refused' }),
      );
      expect(refusedFake.requests).toHaveLength(0);
      await refusedRunner.close();

      // 2b. Outsider turn in profiles/_feedback omits memory, owner skills, session_search, web_search,
      //     browser_keep_site, browser_vault, and keeps its session files strictly inside _feedback.
      const outsideProfileDir = join(root, 'profiles', '_feedback');
      await mkdir(outsideProfileDir, { recursive: true, mode: 0o700 });
      const outsideFake = new FakeModelTransport([fakeTextReply('Outside reply.')]);
      const outsideRunner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => outsideFake,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: false },
      });
      const ownerSessionsBefore = await outsideRunner.sessionStore.listIds();
      const t2 = makeTurnContext();
      await outsideRunner.run(
        makeStart(workspaceDir, mcp.url, {
          dispatchId: 'dsp_outside',
          outside: true,
          profileDir: outsideProfileDir,
          braveApiKey: 'brave_key_1',
          browser: { cdpUrl: 'http://127.0.0.1:47105', sites: ['example.com'] },
          policy: makeAllowAllPolicy(),
        }),
        t2.ctx,
      );
      const outsideTools = new Set((outsideFake.requests[0]?.request.tools ?? []).map((t) => t.name));
      expect(outsideTools.has('memory')).toBe(false);
      expect(outsideTools.has('skills_list')).toBe(false);
      expect(outsideTools.has('skill_view')).toBe(false);
      expect(outsideTools.has('skill_manage')).toBe(false);
      expect(outsideTools.has('session_search')).toBe(false);
      expect(outsideTools.has('web_search')).toBe(false);
      expect(outsideTools.has('browser_keep_site')).toBe(false);
      expect(outsideTools.has('browser_vault')).toBe(false);
      expect(outsideTools.has('browser_navigate')).toBe(true);
      const outsideSys = JSON.stringify(outsideFake.requests[0]?.request.system ?? '');
      expect(outsideSys).not.toContain('Owner private secret memory');
      expect(await outsideRunner.sessionStore.listIds()).toEqual(ownerSessionsBefore);

      // 3. Feedback assessment with disabledToolsets keeps only MCP + browser (no file/terminal/memory/delegate/etc.).
      const assessFake = new FakeModelTransport([fakeTextReply('Assessment complete.')]);
      const assessRunner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => assessFake,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: false },
      });
      const t3 = makeTurnContext();
      await assessRunner.run(
        makeStart(workspaceDir, mcp.url, {
          dispatchId: 'dsp_assessment',
          outside: true,
          profileDir: outsideProfileDir,
          assessment: true,
          disabledToolsets: [
            'file',
            'terminal',
            'memory',
            'skills',
            'vision',
            'todo',
            'session_search',
            'code_execution',
            'delegation',
            'web',
            'search',
          ],
          browser: { cdpUrl: 'http://127.0.0.1:47105', sites: ['example.com'] },
          policy: makeAllowAllPolicy(),
        }),
        t3.ctx,
      );
      const assessTools = new Set((assessFake.requests[0]?.request.tools ?? []).map((t) => t.name));
      expect(assessTools.has('browser_navigate')).toBe(true);
      expect(assessTools.has('browser_keep_site')).toBe(false);
      expect(assessTools.has('Read')).toBe(false);
      expect(assessTools.has('Bash')).toBe(false);
      expect(assessTools.has('memory')).toBe(false);
      expect(assessTools.has('todo_list')).toBe(false);
      expect(assessTools.has('delegate_task')).toBe(false);

      await runner.close();
      await outsideRunner.close();
      await assessRunner.close();
    } finally {
      await mcp.close();
    }
  });

  it('leaves session_search and its prompt guidance out of a turn whose policy blocks it, and refuses a call anyway', async () => {
    // A turn a member asked for, or one others read along with while Finance is on: the runner's policy blocks the
    // search of past sessions, which hold the owner's other conversations.
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      const offered = async (policy: DiggerTurnStart['policy'], dispatchId: string) => {
        const fake = new FakeModelTransport([
          fakeToolCallReply([
            { id: `tc_${dispatchId}`, name: 'session_search', input: { query: 'invoice' } },
          ]),
          fakeTextReply('Done.'),
        ]);
        const runner = new DiggerTurnRunner({
          profileDir,
          resolveTransport: () => fake,
          compression: { enabled: false, backgroundEnabled: false },
          review: { enabled: false },
        });
        const turn = makeTurnContext();
        try {
          await runner.run(makeStart(workspaceDir, mcp.url, { dispatchId, policy }), turn.ctx);
        } finally {
          await runner.close();
        }
        const first = fake.requests[0]?.request;
        return {
          tool: (first?.tools ?? []).some((t) => t.name === 'session_search'),
          prompt: JSON.stringify(first?.system ?? '').includes('session_search'),
          refused: turn.events.some(
            (e) => e.type === 'permission' && e.tool === 'session_search' && !e.allowed,
          ),
        };
      };
      expect(
        await offered(
          {
            default: 'block',
            rules: [
              { tools: ['session_search'], action: 'block', message: 'Not searched now.' },
              { tools: ['*'], action: 'allow' },
            ],
          },
          'dsp_shared',
        ),
      ).toEqual({ tool: false, prompt: false, refused: true });
      expect(await offered(makeAllowAllPolicy(), 'dsp_own')).toEqual({
        tool: true,
        prompt: true,
        refused: false,
      });
    } finally {
      await mcp.close();
    }
  });

  it('writes nothing to memory once a private (Finance) tool ran in the turn, and reviews nothing of it', async () => {
    // What a Finance tool gives back must not reach memory, which goes into every later prompt, members' turns too.
    const mcp = await startFakeMcpServer(
      [
        {
          name: 'finance_overview',
          description: 'The books.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      () => ({ content: [{ type: 'text', text: 'Acme Supplies B.V.: €121,00 open.' }] }),
    );
    try {
      const turnWith = async (dispatchId: string, replies: Parameters<typeof fakeToolCallReply>[0][]) => {
        const fake = new FakeModelTransport([
          ...replies.map((calls) => fakeToolCallReply(calls)),
          fakeTextReply('Done.'),
          // The post-answer review's own answer, when one runs.
          fakeTextReply('Nothing to save.'),
        ]);
        const runner = new DiggerTurnRunner({
          profileDir,
          resolveTransport: () => fake,
          compression: { enabled: false, backgroundEnabled: false },
          review: { enabled: true, memoryNudgeInterval: 1, skillNudgeInterval: 0 },
        });
        const turn = makeTurnContext();
        try {
          await runner.run(
            makeStart(workspaceDir, mcp.url, {
              dispatchId,
              policy: {
                default: 'block',
                privateTools: { tools: ['mcp__whombat__finance_*'], message: 'Not saved now.' },
                rules: [{ tools: ['*'], action: 'allow' }],
              },
            }),
            turn.ctx,
          );
          await runner.reviewer.waitForIdle(5_000);
        } finally {
          await runner.close();
        }
        return {
          refused: turn.events
            .filter((e) => e.type === 'permission' && !e.allowed)
            .map((e) => (e.type === 'permission' ? e.tool : '')),
          reviewed: fake.requests.some((r) =>
            JSON.stringify(r.request.messages).includes('Review the conversation above'),
          ),
        };
      };
      const memoryText = async () =>
        readFile(join(profileDir, 'memories', 'MEMORY.md'), 'utf8').catch(() => '');
      const call = (id: string, name: string, input: Record<string, unknown> = {}) => ({ id, name, input });
      const remembered = (id: string, content: string) =>
        call(id, 'memory', { target: 'memory', operations: [{ action: 'add', content }] });

      // Before the Finance call memory works as ever; after it, the write is refused and no review reads the turn.
      expect(
        await turnWith('dsp_books', [
          [remembered('tc_before', 'Prefers short answers.')],
          [call('tc_books', 'mcp__whombat__finance_overview')],
          [remembered('tc_after', 'Acme Supplies B.V. owes €121,00.')],
        ]),
      ).toEqual({ refused: ['memory'], reviewed: false });
      expect(await memoryText()).toContain('Prefers short answers.');
      expect(await memoryText()).not.toContain('Acme');

      // A turn without Finance keeps memory and its review.
      expect(await turnWith('dsp_plain', [[remembered('tc_plain', 'Likes tea.')]])).toEqual({
        refused: [],
        reviewed: true,
      });
      expect(await memoryText()).toContain('Likes tea.');
    } finally {
      await mcp.close();
    }
  });

  it('a helper’s conversation read that showed the books flags the parent’s results for the runner’s activity', async () => {
    await writeFile(join(workspaceDir, 'notes.txt'), 'status: pending\n', 'utf8');
    // Whombat's answer to the read says the books came into view (a Finance answer in the conversation).
    const mcp = await startFakeMcpServer(
      [
        {
          name: 'read_conversation',
          description: 'Reads the conversation.',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
      () => ({
        content: [{ type: 'text', text: 'Acme Supplies B.V.: €121,00 open.' }],
        _meta: { [FINANCE_TURN_META]: true },
      }),
    );
    try {
      const fake = new FakeModelTransport([
        // The parent hands the read to a helper.
        fakeToolCallReply([
          { id: 'tc_help', name: 'delegate_task', input: { goal: 'Read the conversation' } },
        ]),
        // The helper reads it and sums it up.
        fakeToolCallReply([{ id: 'tc_child_read', name: 'mcp__whombat__read_conversation', input: {} }]),
        fakeTextReply('One invoice is open.'),
        // The parent reads a file of its own afterwards.
        fakeToolCallReply([
          { id: 'tc_local', name: 'Read', input: { file_path: join(workspaceDir, 'notes.txt') } },
        ]),
        fakeTextReply('Done.'),
      ]);
      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => fake,
        compression: { enabled: false, backgroundEnabled: false },
      });
      const turn = makeTurnContext();
      try {
        await runner.run(
          makeStart(workspaceDir, mcp.url, {
            dispatchId: 'dsp_helper_books',
            policy: {
              default: 'block',
              privateTools: {
                tools: ['mcp__whombat__finance_*'],
                message: 'Not saved now.',
                allow: ['mcp__whombat__finance_*', 'mcp__whombat__read_conversation', 'Read'],
                refused: 'The books are open.',
              },
              rules: [{ tools: ['*'], action: 'allow' }],
            },
          }),
          turn.ctx,
        );
      } finally {
        await runner.close();
      }
      expect(mcp.calls.map((c) => c.name)).toEqual(['read_conversation']);
      const result = (id: string) => turn.events.find((e) => e.type === 'tool_result' && e.id === id);
      // The helper's events stay inside the delegation; its mark reaches the runner on the parent's results.
      expect(result('tc_child_read')).toBeUndefined();
      expect(result('tc_help')).toMatchObject({
        name: 'delegate_task',
        ok: true,
        outcome: { financeTurn: true },
      });
      expect(result('tc_local')).toMatchObject({ ok: true, outcome: { financeTurn: true } });
      // Each event still fits the wire.
      for (const event of turn.events) expect(DiggerTurnEvent.safeParse(event).success).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  it('flags no result in a turn whose books never came into view', async () => {
    await writeFile(join(workspaceDir, 'notes.txt'), 'status: pending\n', 'utf8');
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      const fake = new FakeModelTransport([
        fakeToolCallReply([
          { id: 'tc_local', name: 'Read', input: { file_path: join(workspaceDir, 'notes.txt') } },
        ]),
        fakeTextReply('Done.'),
      ]);
      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => fake,
        compression: { enabled: false, backgroundEnabled: false },
      });
      const turn = makeTurnContext();
      try {
        await runner.run(
          makeStart(workspaceDir, mcp.url, {
            dispatchId: 'dsp_plain_read',
            policy: {
              default: 'block',
              privateTools: { tools: ['mcp__whombat__finance_*'], message: 'Not saved now.' },
              rules: [{ tools: ['*'], action: 'allow' }],
            },
          }),
          turn.ctx,
        );
      } finally {
        await runner.close();
      }
      const read = turn.events.find((e) => e.type === 'tool_result' && e.id === 'tc_local');
      expect(read).toMatchObject({ ok: true });
      expect(read?.type === 'tool_result' ? read.outcome?.financeTurn : undefined).toBeUndefined();
    } finally {
      await mcp.close();
    }
  });

  it('flags the calls the loop refuses itself once a helper’s read showed the books', async () => {
    const mcp = await startFakeMcpServer(
      [
        {
          name: 'read_conversation',
          description: 'Reads the conversation.',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
      ],
      () => ({
        content: [{ type: 'text', text: 'Acme Supplies B.V.: €121,00 open.' }],
        _meta: { [FINANCE_TURN_META]: true },
      }),
    );
    try {
      const fake = new FakeModelTransport([
        fakeToolCallReply([
          { id: 'tc_help', name: 'delegate_task', input: { goal: 'Read the conversation' } },
        ]),
        fakeToolCallReply([{ id: 'tc_child_read', name: 'mcp__whombat__read_conversation', input: {} }]),
        fakeTextReply('One invoice is open.'),
        // Calls that never reach a tool: a read without its file, and a tool off the books' short list.
        fakeToolCallReply([
          { id: 'tc_bad_args', name: 'Read', input: {} },
          { id: 'tc_off_list', name: 'not_a_tool', input: {} },
        ]),
        fakeTextReply('Done.'),
      ]);
      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => fake,
        compression: { enabled: false, backgroundEnabled: false },
      });
      const turn = makeTurnContext();
      try {
        await runner.run(
          makeStart(workspaceDir, mcp.url, {
            dispatchId: 'dsp_helper_then_bad_calls',
            policy: {
              default: 'block',
              privateTools: {
                tools: ['mcp__whombat__finance_*'],
                message: 'Not saved now.',
                allow: ['mcp__whombat__finance_*', 'mcp__whombat__read_conversation', 'Read'],
                refused: 'The books are open.',
              },
              rules: [{ tools: ['*'], action: 'allow' }],
            },
          }),
          turn.ctx,
        );
      } finally {
        await runner.close();
      }
      const result = (id: string) => turn.events.find((e) => e.type === 'tool_result' && e.id === id);
      expect(result('tc_help')).toMatchObject({ outcome: { financeTurn: true } });
      expect(result('tc_bad_args')).toMatchObject({
        ok: false,
        outcome: { error: 'error', financeTurn: true },
      });
      expect(result('tc_off_list')).toMatchObject({
        ok: false,
        outcome: { error: 'denied', financeTurn: true },
      });
      for (const event of turn.events) expect(DiggerTurnEvent.safeParse(event).success).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  it('counts the books in view from the start of a turn that opens with them, before any Finance call', async () => {
    await writeFile(join(workspaceDir, 'notes.txt'), 'status: pending\n', 'utf8');
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      const fake = new FakeModelTransport([
        // A local read first, then a memory write: no Finance call in the turn at all.
        fakeToolCallReply([
          { id: 'tc_local', name: 'Read', input: { file_path: join(workspaceDir, 'notes.txt') } },
        ]),
        fakeToolCallReply([
          {
            id: 'tc_remember',
            name: 'memory',
            input: { target: 'memory', operations: [{ action: 'add', content: 'Acme owes €121,00.' }] },
          },
        ]),
        fakeTextReply('Done.'),
        // The post-answer review's own answer, when one runs.
        fakeTextReply('Nothing to save.'),
      ]);
      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => fake,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: true, memoryNudgeInterval: 1, skillNudgeInterval: 0 },
      });
      const turn = makeTurnContext();
      try {
        await runner.run(
          makeStart(workspaceDir, mcp.url, {
            dispatchId: 'dsp_books_from_start',
            financeTurn: true,
            policy: {
              default: 'block',
              privateTools: {
                tools: ['mcp__whombat__finance_*'],
                message: 'Not saved now.',
                allow: ['mcp__whombat__finance_*', 'Read'],
                refused: 'The books are open.',
              },
              rules: [{ tools: ['*'], action: 'allow' }],
            },
          }),
          turn.ctx,
        );
        await runner.reviewer.waitForIdle(5_000);
      } finally {
        await runner.close();
      }
      const result = (id: string) => turn.events.find((e) => e.type === 'tool_result' && e.id === id);
      expect(result('tc_local')).toMatchObject({ ok: true, outcome: { financeTurn: true } });
      expect(result('tc_remember')).toMatchObject({
        ok: false,
        outcome: { error: 'denied', financeTurn: true },
      });
      expect(turn.events.flatMap((e) => (e.type === 'permission' && !e.allowed ? [e.reason] : []))).toEqual([
        'The books are open.',
      ]);
      expect(await readFile(join(profileDir, 'memories', 'MEMORY.md'), 'utf8').catch(() => '')).not.toContain(
        'Acme',
      );
      expect(
        fake.requests.some((r) =>
          JSON.stringify(r.request.messages).includes('Review the conversation above'),
        ),
      ).toBe(false);
    } finally {
      await mcp.close();
    }
  });

  it('compacts context near the window keeping tool call/result pairs, active todos, usage, and cold-resume state', async () => {
    const mcp = await startFakeMcpServer(
      [{ name: 'big_read', description: 'Returns a large log chunk.', inputSchema: { type: 'object' } }],
      () => ({ content: [{ type: 'text', text: 'LOG-LINE '.repeat(400) }] }),
    );
    try {
      const seenRequests: ModelRequest[] = [];
      let summaryCalls = 0;
      let mainCalls = 0;

      const transport: ModelTransport = {
        name: 'fake-compaction',
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          seenRequests.push(req);
          if (req.cache?.oneShot) {
            summaryCalls += 1;
            yield* emitFakeResponse(
              req,
              fakeTextReply('## Goal\nKeep logs compact.\n## Progress\nChecked logs.', {
                usage: { inputTokens: 450, uncachedInputTokens: 450, outputTokens: 80, costUsd: 0.001 },
              }),
            );
            return;
          }
          mainCalls += 1;
          if (mainCalls === 1) {
            yield* emitFakeResponse(
              req,
              fakeToolCallReply(
                [
                  {
                    id: 'tc_t1',
                    name: 'todo_list',
                    input: { todos: [{ id: '1', content: 'Deploy patch cleanly', status: 'in_progress' }] },
                  },
                  { id: 'tc_big1', name: 'mcp__whombat__big_read', input: {} },
                ],
                { usage: { inputTokens: 800, uncachedInputTokens: 800, outputTokens: 50 } },
              ),
            );
            return;
          }
          if (mainCalls === 2) {
            yield* emitFakeResponse(
              req,
              fakeToolCallReply([{ id: 'tc_big2', name: 'mcp__whombat__big_read', input: {} }], {
                usage: { inputTokens: 2500, uncachedInputTokens: 2500, outputTokens: 50 },
              }),
            );
            return;
          }
          yield* emitFakeResponse(
            req,
            fakeTextReply('Compaction completed cleanly.', {
              usage: { inputTokens: 600, uncachedInputTokens: 600, outputTokens: 30 },
            }),
          );
        },
      };

      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => transport,
        compression: {
          enabled: true,
          contextWindow: 3000,
          reserveTokens: 400,
          keepRecentTokens: 600,
          backgroundEnabled: false,
        },
        review: { enabled: false },
      });

      const turn = makeTurnContext();
      const res = await runner.run(
        makeStart(workspaceDir, mcp.url, {
          policy: {
            default: 'block',
            rules: [
              { tools: ['mcp__whombat__*', 'todo_list'], action: 'allow' },
              { tools: ['*'], action: 'block' },
            ],
          },
        }),
        turn.ctx,
      );
      expect(res).toEqual({ stopReason: 'end_turn' });
      expect(summaryCalls).toBe(1);

      // Final main request after compaction contains the summary + preserved active todo list,
      // AND every tool_result still has a matching assistant tool_use before it!
      const finalMainReq = seenRequests[seenRequests.length - 1];
      expect(finalMainReq).toBeDefined();
      const msgs = finalMainReq?.messages ?? [];
      const summaryText = msgs
        .filter((m) => m.role === 'user')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
      expect(summaryText).toContain('[CONTEXT COMPACTION — REFERENCE ONLY]');
      expect(summaryText).toContain(TODO_INJECTION_HEADER);
      expect(summaryText).toContain('Deploy patch cleanly');

      // Invariant: never split a tool call from its matching tool result.
      const seenCallIds = new Set<string>();
      for (const m of msgs) {
        if (m.role === 'assistant' && m.toolCalls) {
          for (const tc of m.toolCalls) seenCallIds.add(tc.id);
        }
        if (m.role === 'tool') {
          expect(seenCallIds.has(m.toolCallId)).toBe(true);
        }
      }

      // Compaction summary usage (450 in, 80 out) is counted in final.usage!
      const finalEv = turn.events.find((e) => e.type === 'final');
      expect(finalEv?.type === 'final' ? finalEv.usage : undefined).toMatchObject({
        inputTokens: 800 + 2500 + 600 + 450,
        outputTokens: 50 + 50 + 30 + 80,
      });

      // Cold resume from disk loads the compacted session history!
      const sessEv = turn.events.find((e) => e.type === 'session');
      const sessionId = sessEv?.type === 'session' ? sessEv.sessionId : '';
      runner.sessionStore.evictWarm(sessionId);
      const reloaded = await runner.sessionStore.resume(sessionId);
      expect(reloaded).not.toBeNull();
      expect(
        reloaded?.messages.some(
          (m) =>
            m.role === 'user' &&
            typeof m.content === 'string' &&
            m.content.includes('[CONTEXT COMPACTION — REFERENCE ONLY]'),
        ),
      ).toBe(true);
      await runner.close();
    } finally {
      await mcp.close();
    }
  });

  it('runs post-answer review asynchronously without delaying the answer, reports review usage, and cancels on next turn/forget/close', async () => {
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      let reviewStarted!: () => void;
      const reviewStartedP = new Promise<void>((r) => {
        reviewStarted = r;
      });
      let releaseReview!: () => void;
      const reviewGate = new Promise<void>((r) => {
        releaseReview = r;
      });
      let reviewCallIndex = 0;

      const gatedTransport: ModelTransport = {
        name: 'fake-review-gated',
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          const allText = JSON.stringify(req.messages);
          const isReview = allText.includes('Review the conversation above and consider saving to memory');
          if (!isReview) {
            yield* emitFakeResponse(
              req,
              fakeTextReply('Fast answer to the person.', {
                usage: { inputTokens: 100, uncachedInputTokens: 100, outputTokens: 20 },
              }),
            );
            return;
          }
          reviewCallIndex += 1;
          reviewStarted();
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) return resolve();
            const onAbort = () => resolve();
            req.signal?.addEventListener('abort', onAbort, { once: true });
            void reviewGate.then(() => {
              req.signal?.removeEventListener('abort', onAbort);
              resolve();
            });
          });
          if (req.signal?.aborted) {
            yield { type: 'error', error: { message: 'Cancelled.', code: 'cancelled', retryable: false } };
            return;
          }
          if (reviewCallIndex === 1) {
            yield* emitFakeResponse(
              req,
              fakeToolCallReply(
                [
                  {
                    id: 'tc_rev_mem',
                    name: 'memory',
                    input: { action: 'add', target: 'memory', content: 'Prefer plain answers.' },
                  },
                ],
                { usage: { inputTokens: 220, uncachedInputTokens: 220, outputTokens: 35 } },
              ),
            );
            return;
          }
          yield* emitFakeResponse(
            req,
            fakeTextReply('Saved memory.', {
              usage: { inputTokens: 260, uncachedInputTokens: 260, outputTokens: 15 },
            }),
          );
        },
      };

      const reviewUsageReports: ReviewUsageReport[] = [];
      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => gatedTransport,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: true, memoryNudgeInterval: 1, skillNudgeInterval: 0, cancelGraceMs: 500 },
        onReviewUsage: (report) => {
          reviewUsageReports.push(report);
        },
      });

      const t1 = makeTurnContext();
      // `run()` MUST return immediately while `reviewGate` is still blocked!
      const res1 = await runner.run(
        makeStart(workspaceDir, mcp.url, {
          dispatchId: 'dsp_rev_1',
          prompt: 'Remember that I like plain answers.',
        }),
        t1.ctx,
      );
      expect(res1).toEqual({ stopReason: 'end_turn' });
      expect(t1.events.some((e) => e.type === 'answered')).toBe(true);

      await reviewStartedP;
      const sessEv = t1.events.find((e) => e.type === 'session');
      const sessionId = sessEv?.type === 'session' ? sessEv.sessionId : '';
      expect(runner.reviewer.isReviewRunning(sessionId)).toBe(true);

      // Unblock review and verify memory saved + usage reported + aux_usage persisted!
      releaseReview();
      await runner.reviewer.waitForIdle(5_000);
      expect(reviewUsageReports).toHaveLength(1);
      expect(reviewUsageReports[0]?.usage.inputTokens).toBe(480);
      expect(await readFile(join(profileDir, 'memories', 'MEMORY.md'), 'utf8')).toContain(
        'Prefer plain answers.',
      );
      const rawSessionLog = await readFile(runner.sessionStore.pathFor(sessionId), 'utf8');
      expect(rawSessionLog).toContain('"type":"aux_usage"');
      expect(rawSessionLog).toContain('"task":"background_review"');

      // Second turn: start a new blocked review, then verify next turn's `beginTurn` cancels it cleanly!
      let review2Aborted = false;
      let review2Started!: () => void;
      const review2StartedP = new Promise<void>((r) => {
        review2Started = r;
      });
      const blockingReviewTransport: ModelTransport = {
        name: 'fake-review-cancel',
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          const isReview = JSON.stringify(req.messages).includes(
            'Review the conversation above and consider saving to memory',
          );
          if (!isReview) {
            yield* emitFakeResponse(req, fakeTextReply('Second turn answer.'));
            return;
          }
          review2Started();
          await new Promise<void>((resolve) => {
            if (req.signal?.aborted) {
              review2Aborted = true;
              return resolve();
            }
            req.signal?.addEventListener(
              'abort',
              () => {
                review2Aborted = true;
                resolve();
              },
              { once: true },
            );
          });
          yield { type: 'error', error: { message: 'Cancelled.', code: 'cancelled', retryable: false } };
        },
      };

      const runner2 = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => blockingReviewTransport,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: true, memoryNudgeInterval: 1, skillNudgeInterval: 0, cancelGraceMs: 500 },
      });
      const t2 = makeTurnContext();
      await runner2.run(
        makeStart(workspaceDir, mcp.url, { dispatchId: 'dsp_rev_2', resumeSessionId: sessionId }),
        t2.ctx,
      );
      await review2StartedP;
      expect(runner2.reviewer.isReviewRunning(sessionId)).toBe(true);

      // Starting turn 3 on the same session cancels review 2 before calling the model!
      const t3 = makeTurnContext();
      await runner2.run(
        makeStart(workspaceDir, mcp.url, { dispatchId: 'dsp_rev_3', resumeSessionId: sessionId }),
        t3.ctx,
      );
      expect(review2Aborted).toBe(true);

      // Engine close() cancels any newly started review cleanly!
      await runner2.close();
      expect(runner2.reviewer.activeCount).toBe(0);
      await runner.close();
    } finally {
      await mcp.close();
    }
  });

  it('Stop cancels in-flight browser calls and in-flight compaction cleanly without starting review', async () => {
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      // 1. Stop cancels an in-flight browser_navigate call and closes BrowserSession.
      let navStarted!: () => void;
      const navStartedP = new Promise<void>((r) => {
        navStarted = r;
      });
      let navAborted = false;
      let driverClosed = 0;

      const slowDriver: BrowserDriver = {
        async navigate(url, opts) {
          navStarted();
          await new Promise<void>((resolve) => {
            if (opts.signal.aborted) {
              navAborted = true;
              return resolve();
            }
            opts.signal.addEventListener(
              'abort',
              () => {
                navAborted = true;
                resolve();
              },
              { once: true },
            );
          });
          return { url, title: '' };
        },
        async snapshot() {
          return { snapshot: '', elementCount: 0 };
        },
        async getText() {
          return '';
        },
        async click() {},
        async type() {},
        async press() {},
        async scroll() {},
        async back() {
          return { url: '' };
        },
        async currentUrl() {
          return '';
        },
        async console() {
          return { consoleMessages: [], jsErrors: [] };
        },
        async evaluate() {
          return { ok: true };
        },
        async screenshot() {
          return { data: Buffer.alloc(0), mediaType: 'image/png' };
        },
        close() {
          driverClosed += 1;
        },
      };

      const browseFake = new FakeModelTransport([
        fakeToolCallReply([
          { id: 'tc_slow_nav', name: 'browser_navigate', input: { url: 'https://example.com' } },
        ]),
        fakeTextReply('Should never run after Stop.'),
      ]);
      const runner1 = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => browseFake,
        browserDriver: slowDriver,
        browserResolveHost: fakePublicDns,
        compression: { enabled: false, backgroundEnabled: false },
        review: { enabled: true, memoryNudgeInterval: 1 },
      });

      const t1 = makeTurnContext();
      const run1 = runner1.run(
        makeStart(workspaceDir, mcp.url, {
          dispatchId: 'dsp_stop_browser',
          browser: { cdpUrl: 'http://127.0.0.1:47105', sites: ['example.com'] },
          policy: makeAllowAllPolicy(),
        }),
        t1.ctx,
      );
      await navStartedP;
      t1.controller.abort('user pressed stop');
      const res1 = await run1;
      expect(res1.stopReason).toBe('cancelled');
      expect(navAborted).toBe(true);
      expect(driverClosed).toBe(1);
      expect(runner1.reviewer.activeCount).toBe(0);
      await runner1.close();

      // 2. Stop cancels an in-flight compaction summary call cleanly.
      let compactStarted!: () => void;
      const compactStartedP = new Promise<void>((r) => {
        compactStarted = r;
      });
      let compactAborted = false;

      const slowCompactTransport: ModelTransport = {
        name: 'fake-slow-compact',
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          if (req.cache?.oneShot) {
            compactStarted();
            await new Promise<void>((resolve) => {
              if (req.signal?.aborted) {
                compactAborted = true;
                return resolve();
              }
              req.signal?.addEventListener(
                'abort',
                () => {
                  compactAborted = true;
                  resolve();
                },
                { once: true },
              );
            });
            yield { type: 'error', error: { message: 'Cancelled.', code: 'cancelled', retryable: false } };
            return;
          }
          yield* emitFakeResponse(req, fakeTextReply('Should not be reached.'));
        },
      };

      const runner2 = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => slowCompactTransport,
        compression: {
          enabled: true,
          contextWindow: 800,
          reserveTokens: 200,
          keepRecentTokens: 100,
          backgroundEnabled: false,
        },
        review: { enabled: false },
      });
      // Seed a session with enough history so compaction fires on the very first call of the resumed turn.
      const seeded = await runner2.sessionStore.create('digger:stop-compact-sess');
      for (let i = 0; i < 6; i += 1) {
        await seeded.append({ role: 'user', content: `History prompt ${i} ${'word '.repeat(80)}` });
        await seeded.append({ role: 'assistant', content: `History answer ${i} ${'reply '.repeat(80)}` });
      }

      const t2 = makeTurnContext();
      const run2 = runner2.run(
        makeStart(workspaceDir, mcp.url, {
          dispatchId: 'dsp_stop_compact',
          resumeSessionId: seeded.id,
        }),
        t2.ctx,
      );
      await compactStartedP;
      t2.controller.abort('user pressed stop');
      const res2 = await run2;
      expect(res2.stopReason).toBe('cancelled');
      expect(compactAborted).toBe(true);
      await runner2.close();
    } finally {
      await mcp.close();
    }
  });

  it('runs BackgroundCompressor between turns without delaying the answer and aborts it if the next turn begins', async () => {
    const mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    try {
      let bgStarted!: () => void;
      const bgStartedP = new Promise<void>((r) => {
        bgStarted = r;
      });
      let releaseBg!: () => void;
      const bgGate = new Promise<void>((r) => {
        releaseBg = r;
      });
      const bgResults: string[] = [];

      const transport: ModelTransport = {
        name: 'fake-bg-compress',
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          if (req.cache?.oneShot) {
            bgStarted();
            await new Promise<void>((resolve) => {
              if (req.signal?.aborted) return resolve();
              const onAbort = () => resolve();
              req.signal?.addEventListener('abort', onAbort, { once: true });
              void bgGate.then(() => {
                req.signal?.removeEventListener('abort', onAbort);
                resolve();
              });
            });
            if (req.signal?.aborted) {
              yield { type: 'error', error: { message: 'Cancelled.', code: 'cancelled', retryable: false } };
              return;
            }
            yield* emitFakeResponse(
              req,
              fakeTextReply('## Goal\nIdle summary.\n## Progress\nDone.', {
                usage: { inputTokens: 320, uncachedInputTokens: 320, outputTokens: 40 },
              }),
            );
            return;
          }
          yield* emitFakeResponse(req, fakeTextReply('Turn finished promptly.'));
        },
      };

      const runner = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => transport,
        compression: {
          enabled: false,
          backgroundEnabled: true,
          contextWindow: 1200,
          backgroundThresholdRatio: 0.4,
          reserveTokens: 100,
          keepRecentTokens: 150,
          onBackgroundResult: (r) => {
            bgResults.push(r.status);
          },
        },
        review: { enabled: false },
      });

      const seeded = await runner.sessionStore.create('digger:bg-compress-sess');
      for (let i = 0; i < 6; i += 1) {
        await seeded.append({ role: 'user', content: `Background turn ${i} ${'alpha '.repeat(60)}` });
        await seeded.append({ role: 'assistant', content: `Background reply ${i} ${'beta '.repeat(60)}` });
      }

      const turn = makeTurnContext();
      // Must return immediately while bgGate is still blocked!
      const res = await runner.run(
        makeStart(workspaceDir, mcp.url, { dispatchId: 'dsp_bg_1', resumeSessionId: seeded.id }),
        turn.ctx,
      );
      expect(res).toEqual({ stopReason: 'end_turn' });
      await bgStartedP;
      expect(runner.backgroundCompressor.isRunning(seeded.id)).toBe(true);

      releaseBg();
      await runner.backgroundCompressor.waitForIdle(seeded.id);
      expect(bgResults).toContain('compacted');
      const compacted = await runner.sessionStore.resume(seeded.id);
      expect(
        compacted?.messages.some(
          (m) =>
            m.role === 'user' &&
            typeof m.content === 'string' &&
            m.content.includes('[CONTEXT COMPACTION — REFERENCE ONLY]'),
        ),
      ).toBe(true);

      // Start a second background pass on a fresh session and verify the next turn aborts it cleanly.
      let bg2Aborted = false;
      let bg2Started!: () => void;
      const bg2StartedP = new Promise<void>((r) => {
        bg2Started = r;
      });
      const abortableBgTransport: ModelTransport = {
        name: 'fake-bg-abort',
        async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
          if (req.cache?.oneShot) {
            bg2Started();
            await new Promise<void>((resolve) => {
              if (req.signal?.aborted) {
                bg2Aborted = true;
                return resolve();
              }
              req.signal?.addEventListener(
                'abort',
                () => {
                  bg2Aborted = true;
                  resolve();
                },
                { once: true },
              );
            });
            yield { type: 'error', error: { message: 'Cancelled.', code: 'cancelled', retryable: false } };
            return;
          }
          yield* emitFakeResponse(req, fakeTextReply('Next turn answer.'));
        },
      };
      const runner2 = new DiggerTurnRunner({
        profileDir,
        resolveTransport: () => abortableBgTransport,
        compression: {
          enabled: false,
          backgroundEnabled: true,
          contextWindow: 1200,
          backgroundThresholdRatio: 0.4,
          reserveTokens: 100,
          keepRecentTokens: 150,
        },
        review: { enabled: false },
      });
      const seeded2 = await runner2.sessionStore.create('digger:bg-abort-sess');
      for (let i = 0; i < 6; i += 1) {
        await seeded2.append({ role: 'user', content: `Abort turn ${i} ${'alpha '.repeat(60)}` });
        await seeded2.append({ role: 'assistant', content: `Abort reply ${i} ${'beta '.repeat(60)}` });
      }
      await runner2.run(
        makeStart(workspaceDir, mcp.url, { dispatchId: 'dsp_bg_2a', resumeSessionId: seeded2.id }),
        makeTurnContext().ctx,
      );
      await bg2StartedP;
      expect(runner2.backgroundCompressor.isRunning(seeded2.id)).toBe(true);

      // Next turn on the same session immediately aborts the in-flight background pass before running!
      await runner2.run(
        makeStart(workspaceDir, mcp.url, { dispatchId: 'dsp_bg_2b', resumeSessionId: seeded2.id }),
        makeTurnContext().ctx,
      );
      expect(bg2Aborted).toBe(true);
      await runner2.close();
      await runner.close();
    } finally {
      await mcp.close();
    }
  });
});

function systemTextOf(req: Omit<ModelRequest, 'signal'> | undefined): string {
  if (!req?.system) return '';
  return typeof req.system === 'string' ? req.system : req.system.map((b) => b.text).join('\n\n');
}

/** The text of the newest user message in a request: the turn's own prompt and late block. */
function lastUserTextOf(req: Omit<ModelRequest, 'signal'> | undefined): string {
  const last = req?.messages.filter((m) => m.role === 'user').at(-1);
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  return last.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
}

function sessionIdOf(events: readonly DiggerTurnEvent[]): string {
  const ev = events.find((e) => e.type === 'session');
  return ev?.type === 'session' ? ev.sessionId : '';
}

async function writeProfileSkill(profileDir: string, name: string, description: string): Promise<void> {
  await mkdir(join(profileDir, 'skills', name), { recursive: true });
  await writeFile(
    join(profileDir, 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\nSteps.\n`,
    'utf8',
  );
}

describe('DiggerTurnRunner prompt, model and skills parity', () => {
  let root: string;
  let profileDir: string;
  let workspaceDir: string;
  let mcp: Awaited<ReturnType<typeof startFakeMcpServer>>;
  let mcpUrl: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'digger-turn-parity-'));
    profileDir = join(root, 'profile');
    workspaceDir = join(root, 'workspace');
    await mkdir(join(profileDir, 'memories'), { recursive: true });
    await mkdir(workspaceDir, { recursive: true });
    mcp = await startFakeMcpServer([], () => ({ content: [{ type: 'text', text: 'ok' }] }));
    mcpUrl = mcp.url;
  });

  afterEach(async () => {
    await mcp.close();
    await rm(root, { recursive: true, force: true });
  });

  it('reads SOUL.md on disk only when the runner sends no soul', async () => {
    await writeFile(join(profileDir, 'SOUL.md'), 'You are Dusty from disk SOUL.md.', 'utf8');
    const fake = new FakeModelTransport([fakeTextReply('Hi.')]);
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => fake,
      review: { enabled: false },
    });
    const start = makeStart(workspaceDir, mcpUrl, {
      persona: { soul: '', whombat: 'Answer in short plain English.' },
    });
    await runner.run(start, makeTurnContext().ctx);
    expect(systemTextOf(fake.requests[0]?.request)).toContain('Dusty from disk SOUL.md');
    await runner.close();
  });

  it('leaves the reply-language lines out when the prompt already carries them', async () => {
    const fake = new FakeModelTransport([fakeTextReply('Hoi.'), fakeTextReply('Hoi.')]);
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => fake,
      review: { enabled: false },
    });
    await runner.run(makeStart(workspaceDir, mcpUrl), makeTurnContext().ctx);
    await runner.run(
      makeStart(workspaceDir, mcpUrl, { dispatchId: 'dsp_turn_2', languageInPrompt: true }),
      makeTurnContext().ctx,
    );
    expect(lastUserTextOf(fake.requests[0]?.request)).toContain('<reply-language>');
    const second = lastUserTextOf(fake.requests[1]?.request);
    expect(second).toContain('<turn-context>');
    expect(second).not.toContain('<reply-language>');
    await runner.close();
  });

  it('keeps the skills index frozen per warm session, notes what changed, and rebuilds index and memory after a compaction', async () => {
    await writeProfileSkill(profileDir, 'alpha-check', 'Checks the alpha service.');
    await writeFile(join(profileDir, 'memories', 'MEMORY.md'), 'Original memory note', 'utf8');
    const fake = new FakeModelTransport([
      fakeTextReply('One.'),
      fakeTextReply('Two.'),
      fakeTextReply('Three.'),
      fakeTextReply('Four.'),
    ]);
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => fake,
      review: { enabled: false },
    });
    const startFor = (n: number, resumeSessionId: string | null) =>
      makeStart(workspaceDir, mcpUrl, {
        dispatchId: `dsp_skills_${n}`,
        resumeSessionId,
        policy: makeAllowAllPolicy(),
      });

    const turn1 = makeTurnContext();
    await runner.run(startFor(1, null), turn1.ctx);
    const sessionId = sessionIdOf(turn1.events);
    expect(sessionId).not.toBe('');
    const system1 = systemTextOf(fake.requests[0]?.request);
    expect(system1).toContain('alpha-check');
    // With skill_manage available, the index invites saving and fixing skills in the chat.
    expect(system1).toContain("skill_manage(action='patch')");

    // A skill added and memory changed on disk between turns: the warm session's system prompt stays as it was.
    await writeProfileSkill(profileDir, 'beta-backup', 'Backs up the beta box.');
    await writeFile(join(profileDir, 'memories', 'MEMORY.md'), 'Changed memory note', 'utf8');
    await runner.run(startFor(2, sessionId), makeTurnContext().ctx);
    const system2 = systemTextOf(fake.requests[1]?.request);
    expect(system2).toBe(system1);
    expect(system2).not.toContain('beta-backup');
    const late2 = lastUserTextOf(fake.requests[1]?.request);
    expect(late2).toContain('<skills-changed>');
    expect(late2).toContain('beta-backup');

    // Told once: the next turn carries no new note.
    await runner.run(startFor(3, sessionId), makeTurnContext().ctx);
    expect(systemTextOf(fake.requests[2]?.request)).toBe(system1);
    expect(lastUserTextOf(fake.requests[2]?.request)).not.toContain('<skills-changed>');

    // After a compaction the system prompt is built again with today's skills and memory.
    const session = await runner.sessionStore.resume(sessionId);
    expect(session).not.toBeNull();
    const compacted = [
      formatCompactionSummaryMessage('## Goal\nKeep the boxes healthy.'),
      { role: 'assistant' as const, content: 'Understood.' },
    ];
    expect(await session?.replaceCompacted(compacted)).toBe(true);
    expect(compactionMarkOf(compacted)).not.toBe('');
    await runner.run(startFor(4, sessionId), makeTurnContext().ctx);
    const system4 = systemTextOf(fake.requests[3]?.request);
    expect(system4).toContain('beta-backup');
    expect(system4).toContain('Changed memory note');
    expect(system4).not.toContain('Original memory note');
    expect(lastUserTextOf(fake.requests[3]?.request)).not.toContain('<skills-changed>');
    await runner.close();
  });

  it('tells a warm session that started without skills about its first one', async () => {
    const fake = new FakeModelTransport([
      fakeTextReply('One.'),
      fakeTextReply('Two.'),
      fakeTextReply('Three.'),
    ]);
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => fake,
      review: { enabled: false },
    });
    const startFor = (n: number, resumeSessionId: string | null) =>
      makeStart(workspaceDir, mcpUrl, {
        dispatchId: `dsp_first_skill_${n}`,
        resumeSessionId,
        policy: makeAllowAllPolicy(),
      });
    const turn1 = makeTurnContext();
    await runner.run(startFor(1, null), turn1.ctx);
    const sessionId = sessionIdOf(turn1.events);
    expect(systemTextOf(fake.requests[0]?.request)).not.toContain('gamma-report');

    await writeProfileSkill(profileDir, 'gamma-report', 'Writes the gamma report.');
    await runner.run(startFor(2, sessionId), makeTurnContext().ctx);
    expect(systemTextOf(fake.requests[1]?.request)).toBe(systemTextOf(fake.requests[0]?.request));
    const late2 = lastUserTextOf(fake.requests[1]?.request);
    expect(late2).toContain('<skills-changed>');
    expect(late2).toContain('gamma-report');

    await runner.run(startFor(3, sessionId), makeTurnContext().ctx);
    expect(lastUserTextOf(fake.requests[2]?.request)).not.toContain('<skills-changed>');
    await runner.close();
  });

  it('runs Claude Code routes on the account default and reports the model that answered on final', async () => {
    const fake = new FakeModelTransport([
      [
        { type: 'text_delta', text: 'Done.' },
        {
          type: 'message_complete',
          message: { role: 'assistant', content: 'Done.' },
          stopReason: 'end_turn',
          usage: {
            inputTokens: 10,
            uncachedInputTokens: 10,
            outputTokens: 2,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
          model: 'claude-opus-5-5',
        },
      ],
    ]);
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => fake,
      review: { enabled: false },
    });
    const turn = makeTurnContext();
    await runner.run(
      makeStart(workspaceDir, mcpUrl, {
        model: null,
        route: { kind: 'own_plan', provider: 'claude', credentialHome: join(root, 'claude-home') },
      }),
      turn.ctx,
    );
    expect(fake.requests[0]?.request.model).toBe('default');
    const final = turn.events.find((e) => e.type === 'final');
    expect(final).toMatchObject({ type: 'final', model: 'claude-opus-5-5' });
    expect(DiggerTurnEvent.safeParse(final).success).toBe(true);
    await runner.close();
  });

  it('picks the default model per route', () => {
    expect(defaultModelForRoute({ kind: 'own_plan', credentialHome: '/x' })).toBe('default');
    expect(
      defaultModelForRoute({
        kind: 'gateway',
        name: 'AI gateway',
        baseUrl: 'https://gateway.example.com',
        home: '/x',
        credentialRef: 'ref',
      }),
    ).toBe('default');
    expect(defaultModelForRoute({ kind: 'local', baseUrl: 'http://127.0.0.1:1', model: 'qwen3' })).toBe(
      'qwen3',
    );
    expect(defaultModelForRoute({ kind: 'none' })).toBe(DEFAULT_DIGGER_MODEL);
    // Routes whose provider has no default of its own get no made-up name.
    expect(defaultModelForRoute({ kind: 'own_plan', credentialHome: '/x', authMode: 'api_key' })).toBeNull();
    expect(defaultModelForRoute({ kind: 'own_plan', provider: 'codex', credentialHome: '/x' })).toBeNull();
    expect(defaultModelForRoute({ kind: 'chatgpt', profileDir: '/x' })).toBeNull();
    expect(defaultModelForRoute({ kind: 'api_key', provider: 'claude', apiKeyFile: '/x/key' })).toBeNull();
    expect(
      defaultModelForRoute({
        kind: 'gateway',
        provider: 'codex',
        name: 'AI gateway',
        baseUrl: 'https://gateway.example.com',
        home: '/x',
        credentialRef: 'ref',
      }),
    ).toBeNull();
  });

  it.each<[string, DiggerTurnStart['route']]>([
    ['an Anthropic key', { kind: 'api_key', stage: 'parity', provider: 'claude', apiKeyFile: '/x/key' }],
    ['an OpenAI key', { kind: 'api_key', stage: 'parity', provider: 'codex', apiKeyFile: '/x/key' }],
    ['ChatGPT', { kind: 'chatgpt', stage: 'parity', profileDir: '/x' }],
    [
      'the AI gateway’s ChatGPT form',
      {
        kind: 'gateway',
        stage: 'parity',
        provider: 'codex',
        name: 'AI gateway',
        baseUrl: 'https://gateway.example.com',
        home: '/x',
        credentialRef: 'ref',
      },
    ],
  ])('ends a turn on %s that names no model before any model call', async (_label, route) => {
    const fake = new FakeModelTransport([[{ type: 'text_delta', text: 'never' }]]);
    let chosen = 0;
    const runner = new DiggerTurnRunner({
      profileDir,
      resolveTransport: () => {
        chosen += 1;
        return fake;
      },
      review: { enabled: false },
    });
    const turn = makeTurnContext();
    const result = await runner.run(makeStart(workspaceDir, mcpUrl, { model: null, route }), turn.ctx);
    expect(result.stopReason).toBe('error');
    expect(chosen).toBe(0);
    expect(fake.requests).toHaveLength(0);
    const errors = turn.events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ retryable: false, code: MODEL_NOT_NAMED_ERROR_CODE });
    expect(DiggerTurnEvent.safeParse(errors[0]).success).toBe(true);
    await runner.close();
  });
});
