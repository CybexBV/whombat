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
  type DiggerTurnEvent,
  type DiggerTurnStart,
  type DiggerTurnSteer,
  isDiggerSessionId,
  parseDiggerServerLine,
} from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planModelRequestCache } from './context/index.js';
import { attachLineReader, writeDiggerMessage } from './framing.js';
import { FakeModelTransport, fakeTextReply, fakeToolCallReply, type ModelEvent } from './model/index.js';
import type { DiggerAskReply, DiggerAskRequest, TurnContext } from './runner.js';
import { WarmSessionStore } from './runner.js';
import { DiggerServer } from './server.js';
import { makeToolResult } from './tools/output.js';
import type { DiggerTool } from './tools/types.js';
import { chooseModelTransport } from './transport.js';
import { DiggerTurnRunner } from './turn-runner.js';
import { mapModelErrorInfo } from './usage/index.js';

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function startFakeMcpServer(
  tools: Tool[],
  onCall: (name: string, args: Record<string, unknown>, token: string) => CallToolResult,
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
    close: () => new Promise<void>((resolve) => httpServer.close(() => resolve())),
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
    sendSteer: (id: string, prompt: string, dispatchId = 'dsp_turn_1') => {
      for (const l of listeners) l({ type: 'turn.steer', dispatchId, id, prompt });
    },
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

  it('builds system prompt from SOUL.md, persona, replyLanguage late block, frozen memory and skills; runs MCP + file Edit + memory', async () => {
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
      expect(sysText1).toContain('Dusty from disk SOUL.md');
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
    expect(planned.cache.positions?.some((p) => p.target === 'tools')).toBe(true);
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
});
