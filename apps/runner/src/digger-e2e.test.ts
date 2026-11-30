/**
 * Full end-to-end integration test for Digger:
 *
 *   Runner → DiggerProvider → PodManager / pod-init.mjs → DiggerServer + DiggerTurnRunner
 *     → FakeModelTransport → real HTTP fake Whombat MCP server + workspace file Edit → final answer
 *
 * Covers:
 * 1. Readiness gating in `createRegistry` (`checkDiggerReadiness` / `diggerCheck`, `engines()`, `status().digger`, `report()`, `recheck()`).
 * 2. Dispatch with `engine: 'digger'`: Whombat MCP tool call over HTTP with bearer token + real file edit + timing events + final answer.
 * 3. Session resume on the next turn (same `digger:<uuid>`, prior history preserved).
 * 4. Mid-turn steering (`ProgressResponse.inject` → `turn.steer` → `turn.steered` → `ProgressBody.injected` → updated answer).
 * 5. Mid-turn Stop (`progress` cancel → `turn.cancel` → clean abort, `outcome: 'cancelled'`).
 * 6. Simulated SIGKILL crash mid-write → pod supervisor restarts Digger → Attempt 2 refuses before calling the model with
 *    `provider.uncertain_write` and runner completes as a final refusal (`failure: { code: 'refused' }`, short plain-English `refusal`).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server as HttpServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDiggerPodConfig, type WhombatMcp } from '@whombat/agent-runtime';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import { type DispatchContext, isDiggerSessionId, type TurnInjection } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunnerApi } from './api';
import { FakeServer } from './commands/fakes';
import { AgentNet } from './commands/net';
import { PodManager } from './pods';
import { createRegistry } from './registry';
import { Runner } from './runner';
import { testContext } from './test-context';
import { testPolicy, unwalledSandbox } from './test-sandbox';
import type { TurnDeps, TurnOutcome } from './turn';

const E2E_ENGINE_TS = fileURLToPath(
  new URL('../../../packages/digger/src/testing/e2e-engine.ts', import.meta.url),
);

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
}

interface FakeMcpServer {
  url: string;
  calls: { name: string; args: Record<string, unknown>; token: string }[];
  crashSideEffects: number;
  releaseSteerWait(): void;
  waitForSteerToolStarted(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Minimal stateless Streamable HTTP JSON-RPC MCP server implementing `initialize`, `tools/list`, and `tools/call`
 * so Digger's real `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport` calls it end-to-end over loopback HTTP.
 */
async function startFakeHttpMcp(pidFile: string): Promise<FakeMcpServer> {
  const calls: { name: string; args: Record<string, unknown>; token: string }[] = [];
  let crashSideEffects = 0;

  let steerToolStartedResolve!: () => void;
  const steerToolStarted = new Promise<void>((r) => {
    steerToolStartedResolve = r;
  });
  let steerWaitRelease!: () => void;
  const steerWaitGate = new Promise<void>((r) => {
    steerWaitRelease = r;
  });

  const tools = [
    {
      name: 'read_status',
      description: 'Read service health status.',
      inputSchema: { type: 'object', properties: { service: { type: 'string' } }, required: ['service'] },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'wait_for_steer',
      description: 'Waits for a mid-turn steer message.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'crash_after_effect',
      description: 'Performs a write side effect then simulates a process crash.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      annotations: { readOnlyHint: false },
    },
  ];

  const server: HttpServer = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const rpc = await readJson(req);
    const id = rpc.id ?? null;
    const method = String(rpc.method ?? '');

    const reply = (result: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    };

    if (method === 'initialize') {
      reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'whombat', version: '1.0.0' },
      });
      return;
    }
    if (method === 'notifications/initialized') {
      res.writeHead(202).end();
      return;
    }
    if (method === 'tools/list') {
      reply({ tools });
      return;
    }
    if (method === 'tools/call') {
      const params = (rpc.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      const name = String(params.name ?? '');
      const args = params.arguments ?? {};
      calls.push({ name, args, token });

      if (name === 'read_status') {
        const out = { status: 'ok', service: args.service, healthy: true };
        reply({
          content: [{ type: 'text', text: JSON.stringify(out) }],
          structuredContent: out,
        });
        return;
      }
      if (name === 'wait_for_steer') {
        steerToolStartedResolve();
        await steerWaitGate;
        const out = { status: 'ok', ready: true };
        reply({
          content: [{ type: 'text', text: JSON.stringify(out) }],
          structuredContent: out,
        });
        return;
      }
      if (name === 'crash_after_effect') {
        crashSideEffects += 1;
        // Kill the Digger engine process abruptly with SIGKILL after the side effect landed,
        // before sending any MCP response so `recordResult` never runs!
        const pid = Number.parseInt(readFileSync(pidFile, 'utf8').trim(), 10);
        if (Number.isFinite(pid) && pid > 0) {
          process.kill(pid, 'SIGKILL');
        }
        res.destroy();
        return;
      }
      reply({ isError: true, content: [{ type: 'text', text: `Unknown tool: ${name}` }] });
      return;
    }
    reply({});
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    get crashSideEffects() {
      return crashSideEffects;
    },
    releaseSteerWait: () => steerWaitRelease(),
    waitForSteerToolStarted: () => steerToolStarted,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

class E2eApi implements RunnerApi {
  readonly claims: Record<string, unknown>[] = [];
  readonly completed = new Map<string, Record<string, unknown>[]>();
  readonly progressBodies: { id: string; body: Record<string, unknown> }[] = [];
  readonly queue: DispatchContext[] = [];
  cancelFor = new Set<string>();
  injectFor = new Map<string, TurnInjection[]>();

  async claim(body: Record<string, unknown>, signal?: AbortSignal): Promise<DispatchContext | null> {
    this.claims.push(body);
    const next = this.queue.shift();
    if (next) return next;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
    return null;
  }

  async progress(
    id: string,
    body: Record<string, unknown>,
  ): Promise<{ cancel: boolean; reason: 'cancelled' | null; inject?: TurnInjection[] }> {
    this.progressBodies.push({ id, body });
    if (this.cancelFor.has(id)) {
      return { cancel: true, reason: 'cancelled' };
    }
    const inject = this.injectFor.get(id);
    if (inject && inject.length > 0) {
      return { cancel: false, reason: null, inject };
    }
    return { cancel: false, reason: null };
  }

  async complete(id: string, body: Record<string, unknown>) {
    const list = this.completed.get(id) ?? [];
    list.push(body);
    this.completed.set(id, list);
  }

  async heartbeat() {
    return { cancel: [] };
  }

  async gitCredentials(): Promise<never> {
    throw new Error('no git');
  }
}

class RecordingMcp implements WhombatMcp {
  readonly posts: { tool: string; text: string }[] = [];

  async call(name: string, args: unknown) {
    if (name === 'post_message' || name === 'reply_in_thread') {
      const text =
        typeof (args as { text?: unknown })?.text === 'string' ? (args as { text: string }).text : '';
      this.posts.push({ tool: name, text });
      return { ok: true, isError: false, body: { messageId: `msg_${this.posts.length}` } };
    }
    return { ok: true, isError: false, body: { status: 'ok' } };
  }

  async close() {}
}

describe('Digger full end-to-end (runner → DiggerProvider → pod → DiggerTurnRunner → fake model + MCP + file edit)', () => {
  let root: string;
  let pods: PodManager | null = null;
  let runner: Runner | null = null;
  let mcpServer: FakeMcpServer | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'wb-digger-e2e-'));
    // Hermes refuses a home other users can open; the test machine's umask may be 022.
    mkdirSync(join(root, 'hermes'), { recursive: true, mode: 0o700 });
    mkdirSync(join(root, 'workspaces'), { recursive: true });
    mkdirSync(join(root, 'whombat'), { recursive: true });
    mkdirSync(join(root, 'agent-home'), { recursive: true });
    mkdirSync(join(root, 'bin'), { recursive: true });
  });

  afterEach(async () => {
    await runner?.stop();
    await pods?.close();
    await mcpServer?.close();
    runner = null;
    pods = null;
    mcpServer = null;
    rmSync(root, { recursive: true, force: true });
  });

  it('gates Digger claiming on checkDiggerReadiness and surfaces its reason beside Hermes readiness', async () => {
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    let ready = false;
    const registry = await createRegistry({
      hermes: { bin: hermesBin, root: join(root, 'hermes'), settleMs: 0 },
      cliCheck: async () => ({ ok: true, version: '2.1.0 (Claude Code)' }),
      listModels: async () => [
        { id: 'sonnet', label: 'Sonnet', description: null, efforts: [], isDefault: true },
      ],
      diggerCheck: async () =>
        ready
          ? { ready: true, reason: null, problem: null, nodeVersion: '24.0.0', claudeVersion: '2.1.0' }
          : {
              ready: false,
              problem: 'claude_missing',
              reason: 'Pinned Claude binary is missing.',
              nodeVersion: '24.0.0',
              claudeVersion: null,
            },
    });

    expect(registry.engines?.()).toEqual(['hermes']);
    expect(registry.for('claude', { engine: 'digger' })).toBeNull();
    expect(registry.status?.().digger).toMatchObject({
      ready: false,
      problem: 'claude_missing',
      detail: 'Pinned Claude binary is missing.',
    });
    expect(
      registry
        .report()
        .some((line) => line.includes('digger: not ready') && line.includes('Pinned Claude binary')),
    ).toBe(true);

    ready = true;
    const changes = await registry.recheck?.({ force: true });
    expect(changes?.some((line) => line.includes('digger: ready'))).toBe(true);
    expect(registry.engines?.()).toEqual(['hermes', 'digger']);
    expect(registry.for('claude', { engine: 'digger' })).not.toBeNull();
    expect(registry.status?.().digger).toMatchObject({ ready: true, problem: null, detail: null });
  });

  it('runs MCP + file edit, timing events, session resume, steer, Stop, and SIGKILL uncertain-write refusal end to end', async () => {
    const hermesRoot = join(root, 'hermes');
    const pidFile = join(hermesRoot, '.e2e-pid');
    const stateFile = join(hermesRoot, '.e2e-state');
    mcpServer = await startFakeHttpMcp(pidFile);

    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const registry = await createRegistry({
      hermes: { bin: hermesBin, root: hermesRoot, settleMs: 0 },
      cliCheck: async () => ({ ok: true, version: '2.1.0 (Claude Code)' }),
      listModels: async () => [
        { id: 'sonnet', label: 'Sonnet', description: null, efforts: [], isDefault: true },
      ],
    });
    expect(registry.engines?.()).toEqual(['hermes', 'digger']);

    const podEnv = {
      ...process.env,
      WHOMBAT_DIGGER_ENTRY: E2E_ENGINE_TS,
    };

    const timingLogs: Record<string, unknown>[] = [];
    pods = new PodManager({
      sandboxes: unwalledSandbox(),
      hermes: () => ({ gateway: null, acp: ['acp'] }),
      digger: () => resolveDiggerPodConfig(podEnv),
      stateDir: join(root, 'pods'),
      hermesRoot,
      roots: () => [join(root, 'workspaces')],
      serverUrl: mcpServer.url,
      log: () => {},
      lingerMs: 0,
    });

    const api = new E2eApi();
    const fallbackMcp = new RecordingMcp();
    const outcomes = new Map<string, TurnOutcome[]>();

    // Prepare the agent work folder (`<agentHome>/work`) with status.txt for the Edit tool to update.
    const agentHome = join(root, 'agent-home');
    const agentWorkDir = join(agentHome, 'work');
    mkdirSync(agentWorkDir, { recursive: true });
    writeFileSync(join(agentWorkDir, 'status.txt'), 'state=old\n', 'utf8');

    const commandsDeps: NonNullable<TurnDeps['commands']> = {
      box: {
        guard: () => null,
        net: new AgentNet({ control: join(root, 'none.sock'), log: () => {} }),
        proxySocket: join(root, 'none.sock'),
        log: () => {},
        agentHome,
        tools: null,
        nixLd: { ld: null, libraryPath: null },
        hostPath: '/usr/bin:/bin',
        containers: null,
        notify: async () => {},
      },
      api: new FakeServer(),
      chromium: false,
    };

    runner = new Runner({
      api,
      registry,
      serverUrl: mcpServer.url,
      workspacesRoot: join(root, 'workspaces'),
      host: {
        home: root,
        whombatHome: join(root, 'whombat'),
        agentHome,
        env: podEnv,
      },
      managed: { ...testPolicy(), sandbox: unwalledSandbox() },
      pods,
      commands: commandsDeps,
      connectMcp: async () => fallbackMcp,
      waitMs: 30,
      heartbeatMs: 60_000,
      progressMs: 40,
      log: (_level, msg, extra) => {
        if (msg === 'turn.timing' && extra) timingLogs.push(extra);
      },
      onTurn: (id, outcome) => {
        const list = outcomes.get(id) ?? [];
        list.push(outcome);
        outcomes.set(id, list);
      },
    });
    runner.start();

    const makeDiggerDispatch = (
      id: string,
      over: Partial<DispatchContext['dispatch']> = {},
    ): DispatchContext => {
      const base = testContext();
      return {
        ...base,
        dispatch: {
          ...base.dispatch,
          id,
          engine: 'digger',
          trigger: 'dm',
          conversationId: 'cnv_dm_dusty',
          ...over,
        },
        conversation: { ...base.conversation, id: 'cnv_dm_dusty', kind: 'dm', title: 'Dusty', topic: '' },
        agent: { ...base.agent, runtime: { provider: 'claude' } },
        commands: { productionServers: [], homeNetworks: ['10.100.0.0/16'], lan: false },
        credential: null,
      };
    };

    // 1. MCP tool call + real file Edit + timing events + final answer.
    api.queue.push(makeDiggerDispatch('dsp_e2e_mcp_edit'));
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_mcp_edit')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    const turn1 = outcomes.get('dsp_e2e_mcp_edit')?.[0];
    expect({ outcome: turn1?.outcome, error: turn1?.error }).toEqual({ outcome: 'done' });
    expect(isDiggerSessionId(turn1?.providerSessionId)).toBe(true);
    expect(readFileSync(join(agentWorkDir, 'status.txt'), 'utf8')).toBe('state=updated\n');
    expect(
      mcpServer.calls.some(
        (c) => c.name === 'read_status' && c.args.service === 'nginx' && c.token.length > 0,
      ),
    ).toBe(true);
    expect(fallbackMcp.posts.at(-1)?.text).toContain('updated status.txt');
    const timing1 = timingLogs.find((t) => t.dispatchId === 'dsp_e2e_mcp_edit');
    expect(timing1).toMatchObject({ engine: 'digger', outcome: 'done' });
    const fromClaim = timing1?.fromClaim as
      | { ready?: number; firstModelRequest?: number; final?: number }
      | undefined;
    expect(typeof fromClaim?.ready).toBe('number');
    expect(typeof fromClaim?.firstModelRequest).toBe('number');
    expect(typeof fromClaim?.final).toBe('number');

    // 2. Session resume on the next turn (keeps exact same digger:<uuid> and prior assistant message).
    const sessionId = turn1?.providerSessionId ?? '';
    expect(isDiggerSessionId(sessionId)).toBe(true);
    api.queue.push(makeDiggerDispatch('dsp_e2e_resume', { providerSessionId: sessionId }));
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_resume')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    const turn2 = outcomes.get('dsp_e2e_resume')?.[0];
    expect(turn2).toMatchObject({ outcome: 'done', providerSessionId: sessionId });
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Resumed session with prior history intact');

    // 3. Mid-turn steer: inject follow-up while MCP tool is waiting, verify delivery and updated answer.
    if (existsSync(stateFile)) rmSync(stateFile, { force: true });
    const steerCtx = makeDiggerDispatch('dsp_e2e_steer', { providerSessionId: sessionId });
    expect(steerCtx.trigger).toBeTruthy();
    if (!steerCtx.trigger) return;
    api.queue.push(steerCtx);
    await mcpServer.waitForSteerToolStarted();
    api.injectFor.set('dsp_e2e_steer', [
      {
        dispatchId: 'dsp_steer_child',
        messageId: 'msg_steer_1',
        message: {
          ...steerCtx.trigger,
          id: 'msg_steer_1',
          text: 'Actually focus on backups instead.',
        },
        attachments: [],
      },
    ]);
    await vi.waitFor(() => expect(existsSync(stateFile)).toBe(true), { timeout: 10_000, interval: 15 });
    mcpServer.releaseSteerWait();
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_steer')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    expect(outcomes.get('dsp_e2e_steer')?.[0]?.outcome).toBe('done');
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Switched focus to backups as steered');

    // 4. Mid-turn Stop: cancel via progress response while model call is in flight.
    if (existsSync(stateFile)) rmSync(stateFile, { force: true });
    api.queue.push(makeDiggerDispatch('dsp_e2e_stop', { providerSessionId: sessionId }));
    await vi.waitFor(() => expect(existsSync(stateFile)).toBe(true), { timeout: 10_000, interval: 15 });
    api.cancelFor.add('dsp_e2e_stop');
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_stop')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    expect(outcomes.get('dsp_e2e_stop')?.[0]?.outcome).toBe('cancelled');

    // 5. Simulated SIGKILL crash mid-write on attempt 1, then retry attempt 2 -> uncertain-write final refusal.
    if (existsSync(stateFile)) rmSync(stateFile, { force: true });
    api.queue.push(makeDiggerDispatch('dsp_e2e_crash', { providerSessionId: sessionId, attempts: 1 }));
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_crash')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    expect(outcomes.get('dsp_e2e_crash')?.[0]?.outcome).toBe('failed');
    expect(mcpServer.crashSideEffects).toBe(1);

    // Attempt 2 on the same dispatch & session: pod-init restarts Digger; Digger inspects WriteRecordStore
    // BEFORE calling the model and ends with `provider.uncertain_write` final refusal.
    api.queue.push(makeDiggerDispatch('dsp_e2e_crash', { providerSessionId: sessionId, attempts: 2 }));
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_crash')?.length).toBe(2), {
      timeout: 20_000,
      interval: 15,
    });
    const retryComplete = api.completed.get('dsp_e2e_crash')?.[1];
    expect(retryComplete).toMatchObject({
      outcome: 'failed',
      error: 'provider.uncertain_write',
      providerSessionId: sessionId,
      failure: { code: 'refused' },
    });
    expect(typeof retryComplete?.refusal).toBe('string');
    expect(String(retryComplete?.refusal)).toMatch(/may or may not/i);
    // Side effect ran ONCE across crash + retry, and attempt 2 never called the model!
    expect(mcpServer.crashSideEffects).toBe(1);
    expect(existsSync(stateFile)).toBe(false);

    // 6. Parity tools in the pod: todo_list, skill_manage, delegate_task (with child usage rollup) + policy gating.
    api.queue.push(makeDiggerDispatch('dsp_e2e_parity_tools'));
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_parity_tools')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    const parityTurn = outcomes.get('dsp_e2e_parity_tools')?.[0];
    expect(parityTurn?.outcome).toBe('done');
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Parity tools ran cleanly in pod');
    expect(existsSync(join(hermesRoot, 'skills', 'pod-backup-check', 'SKILL.md'))).toBe(true);
    const parityComplete = api.completed.get('dsp_e2e_parity_tools')?.[0];
    expect(parityComplete?.usage).toMatchObject({
      inputTokens: 600 + 700 + 250,
      outputTokens: 60 + 40 + 30,
    });

    // 7. In-turn compaction through the pod on that resumed session: preserves tool pairs & active todos + counts compaction tokens.
    const paritySessionId = parityTurn?.providerSessionId ?? '';
    expect(isDiggerSessionId(paritySessionId)).toBe(true);
    api.queue.push(makeDiggerDispatch('dsp_e2e_compaction', { providerSessionId: paritySessionId }));
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_compaction')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    expect(outcomes.get('dsp_e2e_compaction')?.[0]?.outcome).toBe('done');
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Pod compaction kept tool pairs and todos');
    const compactComplete = api.completed.get('dsp_e2e_compaction')?.[0];
    expect(compactComplete?.usage).toMatchObject({
      inputTokens: 2400 + 500 + 200,
      outputTokens: 40 + 30 + 40,
    });

    // 8. Post-answer review runs AFTER `answered` without delaying turn completion, then writes memory once released.
    if (existsSync(stateFile)) rmSync(stateFile, { force: true });
    const releaseFile = join(hermesRoot, '.e2e-release-review');
    if (existsSync(releaseFile)) rmSync(releaseFile, { force: true });
    api.queue.push(makeDiggerDispatch('dsp_e2e_review'));
    // Must complete BEFORE `.e2e-release-review` exists (proving review never delays the answer)!
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_review')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    expect(outcomes.get('dsp_e2e_review')?.[0]?.outcome).toBe('done');
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Answered before review ran');
    await vi.waitFor(() => expect(existsSync(stateFile)).toBe(true), { timeout: 10_000, interval: 15 });
    writeFileSync(releaseFile, 'go\n', 'utf8');
    await vi.waitFor(
      () => {
        const memPath = join(hermesRoot, 'memories', 'MEMORY.md');
        expect(existsSync(memPath)).toBe(true);
        expect(readFileSync(memPath, 'utf8')).toContain('Pod review memory saved.');
      },
      { timeout: 10_000, interval: 15 },
    );

    // 9. Unconfigured/unsupported route fails closed through the pod with a plain-English refusal.
    api.queue.push(makeDiggerDispatch('dsp_e2e_bad_route'));
    await vi.waitFor(() => expect(outcomes.get('dsp_e2e_bad_route')?.length).toBe(1), {
      timeout: 20_000,
      interval: 15,
    });
    const badRouteOutcome = outcomes.get('dsp_e2e_bad_route')?.[0];
    expect(badRouteOutcome?.outcome).toBe('failed');
    expect(badRouteOutcome?.error ?? '').toMatch(/AI|signed in/i);
  }, 45_000);
});
