/**
 * Phase 2 runner and pod soak + security tests for Digger:
 * - Soak 3: Real SIGKILL crash recovery at every phase (pre-model, mid-stream, mid-read-tool,
 *   post-write before final answer, mid-write uncertain write) through `Runner` -> `DiggerProvider`
 *   -> `PodManager` -> `pod-init.mjs` -> `DiggerServer` + `DiggerTurnRunner`.
 * - Soak 5: Four concurrent Digger turns (`WHOMBAT_POD_DIGGER_TURNS=4`, `diggerCap: 4`) on one warm
 *   pod and one Digger process with isolated sessions, MCP bearer tokens, `GatewayForwarder` tokens,
 *   and concurrent keyed asks.
 * - Security 6: Real `toolAsker` timeout (with injected clock, no sleeps) routed through `DiggerProvider`
 *   fails closed and never executes the tool.
 * - Security 7: `turnBinds` sandbox path guards reject denied paths directly, parents of denied paths,
 *   symlinks to denied/credential paths, and credential homes while mounting `~/files` read-only.
 * - Security 10: Profile backup and restore via `HermesHomeService` — old Hermes-only backup restores
 *   and Digger starts cleanly on it with restored memory; dual-engine backup restores both engines'
 *   files and Digger resumes its session from disk.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type Server as HttpServer,
  request as httpRequest,
  type IncomingMessage,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DiggerProvider,
  podRequest,
  resolveDiggerPodConfig,
  type SandboxSession,
  type SandboxTask,
  type TurnEvent,
  type TurnInput,
  type WhombatMcp,
} from '@whombat/agent-runtime';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import { type DispatchContext, isDiggerSessionId, type TurnInjection } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunnerApi } from './api';
import type { AuthorizeWaitReply, RunnerCommandsApi } from './commands/api';
import { turnBinds } from './commands/binds';
import { FakeServer } from './commands/fakes';
import { AgentNet } from './commands/net';
import { HermesHomeService } from './hermes-home';
import { DIGGER_ATTEMPT_REF_PREFIX, PodManager, type PodShape, type PodTurnRoutes } from './pods';
import { createRegistry } from './registry';
import { Runner } from './runner';
import { testContext } from './test-context';
import { testPolicy, unwalledSandbox } from './test-sandbox';
import { toolAsker } from './tool-asks';
import type { TurnDeps, TurnOutcome } from './turn';

const SOAK_ENGINE_TS = fileURLToPath(
  new URL('../../../packages/digger/src/testing/soak-engine.ts', import.meta.url),
);

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
}

function assertValidSessionJsonl(profileDir: string, sessionId: string): void {
  const uuid = sessionId.replace(/^digger:/, '');
  const path = join(profileDir, 'digger', 'sessions', `${uuid}.jsonl`);
  const raw = readFileSync(path, 'utf8');
  expect(raw.endsWith('\n')).toBe(true);
  const lines = raw.split('\n').filter((line) => line.length > 0);
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(() => JSON.parse(line)).not.toThrow();
  }
}

interface SoakMcpServer {
  url: string;
  calls: { name: string; args: Record<string, unknown>; token: string }[];
  writeOnceCount: number;
  midWriteCount: number;
  close(): Promise<void>;
}

/** Stateless HTTP JSON-RPC MCP server for crash recovery and concurrent-turn soak tests. */
async function startSoakMcpServer(opts: {
  pidFile?: string;
  onProbeTurn?: (args: Record<string, unknown>, token: string) => Promise<Record<string, unknown>>;
}): Promise<SoakMcpServer> {
  const calls: { name: string; args: Record<string, unknown>; token: string }[] = [];
  let writeOnceCount = 0;
  let midWriteCount = 0;

  const tools = [
    {
      name: 'crash_read',
      description: 'Read tool whose handler kills the Digger process mid-tool.',
      inputSchema: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'write_once',
      description: 'Write tool that succeeds and counts invocations.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      annotations: { readOnlyHint: false },
    },
    {
      name: 'crash_mid_write',
      description: 'Write tool that performs its side effect then SIGKILLs Digger before returning.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      annotations: { readOnlyHint: false },
    },
    {
      name: 'probe_turn',
      description: 'Read tool for checking per-turn MCP and gateway isolation.',
      inputSchema: {
        type: 'object',
        properties: { idx: { type: 'number' }, attemptRef: { type: 'string' } },
        required: ['idx'],
      },
      annotations: { readOnlyHint: true },
    },
  ];

  const killDigger = () => {
    if (!opts.pidFile) return;
    const pid = Number.parseInt(readFileSync(opts.pidFile, 'utf8').trim(), 10);
    if (Number.isFinite(pid) && pid > 0) process.kill(pid, 'SIGKILL');
  };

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

      if (name === 'crash_read') {
        killDigger();
        res.destroy();
        return;
      }
      if (name === 'write_once') {
        writeOnceCount += 1;
        const out = { ok: true, id: args.id, count: writeOnceCount };
        reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out });
        return;
      }
      if (name === 'crash_mid_write') {
        midWriteCount += 1;
        killDigger();
        res.destroy();
        return;
      }
      if (name === 'probe_turn') {
        const out = opts.onProbeTurn ? await opts.onProbeTurn(args, token) : { ok: true, idx: args.idx };
        reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out });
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
    get writeOnceCount() {
      return writeOnceCount;
    },
    get midWriteCount() {
      return midWriteCount;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

class QueueRunnerApi implements RunnerApi {
  readonly completed = new Map<string, Record<string, unknown>[]>();
  readonly queue: DispatchContext[] = [];

  async claim(_body: Record<string, unknown>, signal?: AbortSignal): Promise<DispatchContext | null> {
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

  async progress(): Promise<{ cancel: boolean; reason: 'cancelled' | null; inject?: TurnInjection[] }> {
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

function makeDiggerContext(
  id: string,
  over: {
    dispatch?: Partial<DispatchContext['dispatch']>;
    askWeb?: boolean;
  } = {},
): DispatchContext {
  const base = testContext();
  return {
    ...base,
    dispatch: {
      ...base.dispatch,
      id,
      engine: 'digger',
      trigger: 'dm',
      conversationId: 'cnv_dm_soak',
      ...over.dispatch,
    },
    conversation: { ...base.conversation, id: 'cnv_dm_soak', kind: 'dm', title: 'Dusty', topic: '' },
    agent: {
      ...base.agent,
      runtime: { provider: 'claude' },
      keys: {
        ...base.agent.keys,
        ask: over.askWeb
          ? [...base.agent.keys.ask, { id: 'web.browse', label: 'Browse the web' }]
          : base.agent.keys.ask,
      },
    },
    commands: { productionServers: [], homeNetworks: ['10.100.0.0/16'], lan: false },
    credential: null,
  };
}

async function collectTurnEvents(
  provider: DiggerProvider,
  input: TurnInput,
  signal: AbortSignal,
): Promise<TurnEvent[]> {
  const events: TurnEvent[] = [];
  for await (const ev of provider.runTurn(input, signal)) {
    events.push(ev);
  }
  return events;
}

describe('Digger Phase 2 runner & pod soak and security tests', () => {
  let root: string;
  const closers: (() => Promise<void>)[] = [];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'wb-digger-soak-'));
    mkdirSync(join(root, 'hermes'), { recursive: true, mode: 0o700 });
    mkdirSync(join(root, 'workspaces'), { recursive: true });
    mkdirSync(join(root, 'whombat'), { recursive: true });
    mkdirSync(join(root, 'agent-home', 'work'), { recursive: true });
    mkdirSync(join(root, 'bin'), { recursive: true });
  });

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      if (fn) await fn().catch(() => {});
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('Soak 3: recovers from real SIGKILL at every phase (pre-model, mid-stream, mid-read, post-write, mid-write)', async () => {
    const hermesRoot = join(root, 'hermes');
    const pidFile = join(hermesRoot, '.soak-pid');
    const pidsLog = join(hermesRoot, '.soak-pids');
    const mcpServer = await startSoakMcpServer({ pidFile });
    closers.push(() => mcpServer.close());

    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const registry = await createRegistry({
      hermes: { bin: hermesBin, root: hermesRoot, settleMs: 0 },
      cliCheck: async () => ({ ok: true, version: '2.1.0 (Claude Code)' }),
      listModels: async () => [
        { id: 'sonnet', label: 'Sonnet', description: null, efforts: [], isDefault: true },
      ],
    });

    const podEnv = { ...process.env, WHOMBAT_DIGGER_ENTRY: SOAK_ENGINE_TS };
    const tasks: SandboxTask[] = [];
    const baseSandbox = unwalledSandbox();
    const sandboxes = {
      ...baseSandbox,
      async open(task: SandboxTask): Promise<SandboxSession> {
        tasks.push(task);
        return baseSandbox.open(task);
      },
    };
    const pods = new PodManager({
      sandboxes,
      hermes: () => ({ gateway: null, acp: ['acp'] }),
      digger: () => resolveDiggerPodConfig(podEnv),
      stateDir: join(root, 'pods'),
      hermesRoot,
      roots: () => [join(root, 'workspaces')],
      serverUrl: mcpServer.url,
      log: () => {},
      lingerMs: 0,
    });
    closers.push(() => pods.close());

    const api = new QueueRunnerApi();
    const fallbackMcp = new RecordingMcp();
    const outcomes = new Map<string, TurnOutcome[]>();
    const agentHome = join(root, 'agent-home');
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

    const runner = new Runner({
      api,
      registry,
      serverUrl: mcpServer.url,
      workspacesRoot: join(root, 'workspaces'),
      host: { home: root, whombatHome: join(root, 'whombat'), agentHome, env: podEnv },
      managed: { ...testPolicy(), sandbox: sandboxes },
      pods,
      commands: commandsDeps,
      connectMcp: async () => fallbackMcp,
      waitMs: 25,
      heartbeatMs: 60_000,
      progressMs: 40,
      onTurn: (id, outcome) => {
        const list = outcomes.get(id) ?? [];
        list.push(outcome);
        outcomes.set(id, list);
      },
    });
    closers.push(() => runner.stop());
    runner.start();

    const runAndWait = async (id: string, over: Partial<DispatchContext['dispatch']> = {}) => {
      const prev = outcomes.get(id)?.length ?? 0;
      api.queue.push(makeDiggerContext(id, { dispatch: over }));
      await vi.waitFor(() => expect(outcomes.get(id)?.length ?? 0).toBe(prev + 1), {
        timeout: 20_000,
        interval: 15,
      });
      return outcomes.get(id)?.[prev] as TurnOutcome;
    };

    // 0. Seed turn creates the session and starts Digger once.
    const seed = await runAndWait('dsp_soak_seed');
    expect({ outcome: seed.outcome, error: seed.error }).toEqual({ outcome: 'done' });
    const sessionId = seed.providerSessionId ?? '';
    expect(isDiggerSessionId(sessionId)).toBe(true);
    const podSocket = join(tasks[0]?.cwd as string, 'pod.sock');
    expect(await podRequest(podSocket, 'status')).toMatchObject({
      ok: true,
      digger: { up: true, starts: 1 },
    });

    // Phase A: SIGKILL before the model emits any token -> supervisor restarts, retry resumes cleanly.
    const pre1 = await runAndWait('dsp_crash_pre_model', { providerSessionId: sessionId, attempts: 1 });
    expect(pre1.outcome).toBe('failed');
    const pre2 = await runAndWait('dsp_crash_pre_model', { providerSessionId: sessionId, attempts: 2 });
    expect({ outcome: pre2.outcome, error: pre2.error }).toEqual({ outcome: 'done' });
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Recovered after pre-model crash.');
    assertValidSessionJsonl(hermesRoot, sessionId);

    // Phase B: SIGKILL mid-stream -> supervisor restarts, valid JSONL with no half-written line, retry completes.
    const stream1 = await runAndWait('dsp_crash_mid_stream', { providerSessionId: sessionId, attempts: 1 });
    expect(stream1.outcome).toBe('failed');
    const stream2 = await runAndWait('dsp_crash_mid_stream', { providerSessionId: sessionId, attempts: 2 });
    expect({ outcome: stream2.outcome, error: stream2.error }).toEqual({ outcome: 'done' });
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Recovered after mid-stream crash.');
    assertValidSessionJsonl(hermesRoot, sessionId);

    // Phase C: SIGKILL mid-read-tool -> supervisor restarts, retry closes dangling tool call and completes.
    const read1 = await runAndWait('dsp_crash_mid_read', { providerSessionId: sessionId, attempts: 1 });
    expect(read1.outcome).toBe('failed');
    const read2 = await runAndWait('dsp_crash_mid_read', { providerSessionId: sessionId, attempts: 2 });
    expect({ outcome: read2.outcome, error: read2.error }).toEqual({ outcome: 'done' });
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Recovered after mid-read crash.');
    assertValidSessionJsonl(hermesRoot, sessionId);

    // Phase D: SIGKILL after a completed write, before final answer -> supervisor restarts, retry deduplicates write.
    const post1 = await runAndWait('dsp_crash_post_write', { providerSessionId: sessionId, attempts: 1 });
    expect(post1.outcome).toBe('failed');
    expect(mcpServer.writeOnceCount).toBe(1);
    const post2 = await runAndWait('dsp_crash_post_write', { providerSessionId: sessionId, attempts: 2 });
    expect({ outcome: post2.outcome, error: post2.error }).toEqual({ outcome: 'done' });
    expect(mcpServer.writeOnceCount).toBe(1);
    expect(fallbackMcp.posts.at(-1)?.text).toContain('Recovered after post-write crash (deduplicated).');
    assertValidSessionJsonl(hermesRoot, sessionId);

    // Phase E: SIGKILL mid-write -> supervisor restarts, retry refuses BEFORE calling model with `provider.uncertain_write`.
    const mid1 = await runAndWait('dsp_crash_mid_write', { providerSessionId: sessionId, attempts: 1 });
    expect(mid1.outcome).toBe('failed');
    expect(mcpServer.midWriteCount).toBe(1);
    const mid2 = await runAndWait('dsp_crash_mid_write', { providerSessionId: sessionId, attempts: 2 });
    expect(mid2.outcome).toBe('failed');
    const completeBody = api.completed.get('dsp_crash_mid_write')?.[1];
    expect(completeBody).toMatchObject({
      outcome: 'failed',
      error: 'provider.uncertain_write',
      providerSessionId: sessionId,
      failure: { code: 'refused' },
    });
    expect(String(completeBody?.refusal ?? '')).toMatch(/may or may not/i);
    expect(mcpServer.midWriteCount).toBe(1);
    expect(existsSync(join(hermesRoot, '.soak-unexpected-model'))).toBe(false);

    // One pod stayed up across all 5 crashes while pod-init supervised 6 Digger process starts (initial + 5 restarts).
    expect(tasks).toHaveLength(1);
    const startedPids = readFileSync(pidsLog, 'utf8').trim().split('\n').filter(Boolean);
    expect(startedPids.length).toBe(6);
    expect(new Set(startedPids).size).toBe(6);
    expect(await podRequest(podSocket, 'status')).toMatchObject({
      ok: true,
      digger: { up: true, starts: 6 },
    });
  }, 60_000);

  it('Soak 5: runs 4 concurrent turns on one warm pod (diggerCap=4) with zero cross-talk of sessions, MCP tokens, gateway tokens, or asks', async () => {
    const hermesRoot = join(root, 'hermes');
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const podEnv = { ...process.env, WHOMBAT_DIGGER_ENTRY: SOAK_ENGINE_TS };
    const workDir = join(root, 'workspaces', 'c4');
    mkdirSync(workDir, { recursive: true });

    // Upstream fake AI gateway that echoes back the swapped `x-api-key` token so we can verify per-turn token isolation.
    const gatewayTokensSeen: string[] = [];
    const upstreamGateway = createServer((req, res) => {
      const apiKey = String(req.headers['x-api-key'] ?? '');
      gatewayTokensSeen.push(apiKey);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ forwardedToken: apiKey }));
    });
    await new Promise<void>((resolve) => upstreamGateway.listen(0, '127.0.0.1', () => resolve()));
    closers.push(() => new Promise<void>((resolve) => upstreamGateway.close(() => resolve())));
    const gatewayPort = (upstreamGateway.address() as AddressInfo).port;

    const tasks: SandboxTask[] = [];
    const baseSandbox = unwalledSandbox();
    const sandboxes = {
      ...baseSandbox,
      async open(task: SandboxTask): Promise<SandboxSession> {
        tasks.push(task);
        return baseSandbox.open(task);
      },
    };

    const pods = new PodManager({
      sandboxes,
      hermes: () => ({ gateway: null, acp: ['acp'] }),
      digger: () => resolveDiggerPodConfig(podEnv),
      stateDir: join(root, 'pods'),
      hermesRoot,
      roots: () => [join(root, 'workspaces')],
      serverUrl: `http://127.0.0.1:${gatewayPort}`,
      log: () => {},
      cap: 4,
      diggerCap: 4,
      lingerMs: 0,
    });
    closers.push(() => pods.close());
    expect(pods.diggerCap).toBe(4);

    const postGatewayOverUnix = (
      socketPath: string,
      presentedRef: string,
    ): Promise<{ status: number; body: string }> =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            socketPath,
            path: '/ai-gateway/claude/v1/messages',
            method: 'POST',
            headers: { 'x-api-key': presentedRef },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
            );
          },
        );
        req.on('error', reject);
        req.end('{}');
      });

    // Four independent MCP servers; each checks the pod's real GatewayForwarder while all 4 turns are live.
    const gatewayObservedByTurn: Record<number, { status: number; forwardedToken: string }> = {};
    const mcpServers = await Promise.all(
      [0, 1, 2, 3].map((i) =>
        startSoakMcpServer({
          onProbeTurn: async (args, token) => {
            const ref = String(args.attemptRef ?? '');
            const gwSock = tasks[0]?.gateway?.socket as string;
            const res = await postGatewayOverUnix(gwSock, ref);
            const parsed = JSON.parse(res.body) as { forwardedToken: string };
            gatewayObservedByTurn[i] = { status: res.status, forwardedToken: parsed.forwardedToken };
            return { idx: i, mcpToken: token, gatewayToken: parsed.forwardedToken };
          },
        }),
      ),
    );
    for (const srv of mcpServers) closers.push(() => srv.close());

    const shape: PodShape = {
      profile: hermesRoot,
      bin: hermesBin,
      installs: [join(hermesBin, '..')],
      readable: [],
      path: [join(hermesBin, '..')],
      env: { HERMES_HOME: hermesRoot },
      credential: null,
      denied: [],
      mcpUrl: mcpServers[0]?.url as string,
      egress: { allow: [] },
    };

    const provider = new DiggerProvider({ kind: 'claude', root: hermesRoot, hermesBin, env: podEnv });
    const admitted = await Promise.all(
      [0, 1, 2, 3].map((i) => {
        const routes: PodTurnRoutes = {
          dispatchId: `dsp_c4_${i}`,
          attempt: 1,
          commands: null,
          logins: null,
          gatewayToken: `gw_secret_${i}`,
          egress: { allow: [] },
        };
        return pods.admit(shape, routes, undefined, { threads: [`cnv/t_${i}`], engine: 'digger' });
      }),
    );

    const asksSeenByTurn: string[][] = [[], [], [], []];
    const refsSeen: string[] = [];

    const results = await Promise.all(
      [0, 1, 2, 3].map(async (i) => {
        const turn = admitted[i];
        if (!turn) throw new Error('missing admitted turn');
        const ctx = makeDiggerContext(`dsp_c4_${i}`, { askWeb: true });
        const ac = new AbortController();
        const input: TurnInput = {
          context: ctx,
          prompt: `Concurrent pod turn ${i}`,
          cwd: workDir,
          sandbox: 'workspace-write',
          network: true,
          mcp: { url: mcpServers[i]?.url as string, token: `mcp_secret_${i}` },
          pod: {
            mcpUrl: turn.mcpUrl,
            spawnAcp: (cwd) => turn.spawnAcp(cwd),
            bind: (s) => turn.bind(s),
            connect: async (cwd, sig) => {
              const conn = await turn.connect(cwd, sig);
              refsSeen.push(conn.attemptRef);
              return conn;
            },
          },
          askPerson: async (ask) => {
            asksSeenByTurn[i]?.push(ask.detail);
            if (i === 0) return { allow: true, reason: 'allowed on pod turn 0' };
            return { allow: false, reason: 'denied on pod turn 1', message: 'Denied on pod turn 1.' };
          },
        };
        try {
          return await collectTurnEvents(provider, input, ac.signal);
        } finally {
          await turn.release();
        }
      }),
    );

    // One pod, one warm Digger process served all 4 turns simultaneously!
    expect(tasks).toHaveLength(1);
    const podSocket = join(tasks[0]?.cwd as string, 'pod.sock');
    expect(await podRequest(podSocket, 'status')).toMatchObject({
      ok: true,
      digger: { up: true, starts: 1 },
    });
    expect(refsSeen).toHaveLength(4);
    expect(new Set(refsSeen).size).toBe(4);
    for (const ref of refsSeen) expect(ref.startsWith(DIGGER_ATTEMPT_REF_PREFIX)).toBe(true);

    // Four distinct digger:<uuid> sessions, peak concurrency = 4 inside the single Digger process.
    const sessionIds = results.map((evs) => {
      const ev = evs.find((e) => e.type === 'session');
      return ev?.type === 'session' ? ev.sessionId : '';
    });
    expect(new Set(sessionIds).size).toBe(4);
    for (const sid of sessionIds) expect(isDiggerSessionId(sid)).toBe(true);

    const finalText = (i: number) => {
      const ev = results[i]?.find((e) => e.type === 'final');
      return ev?.type === 'final' ? ev.text : '';
    };
    for (let i = 0; i < 4; i += 1) {
      expect(finalText(i)).toContain(`c4[${i}] peak=4`);
      expect(gatewayObservedByTurn[i]).toEqual({ status: 200, forwardedToken: `gw_secret_${i}` });
      expect(mcpServers[i]?.calls).toHaveLength(1);
      expect(mcpServers[i]?.calls[0]).toMatchObject({
        name: 'probe_turn',
        token: `mcp_secret_${i}`,
        args: { idx: i },
      });
    }
    expect(finalText(0)).toContain('fetched:https://pod-turn-0.example.com');
    expect(finalText(0)).not.toContain('pod-turn-1');
    expect(finalText(1)).toContain('Denied on pod turn 1.');
    expect(finalText(1)).not.toContain('fetched:');
    expect(asksSeenByTurn[0]).toHaveLength(1);
    expect(asksSeenByTurn[1]).toHaveLength(1);
    expect(asksSeenByTurn[2]).toEqual([]);
    expect(asksSeenByTurn[3]).toEqual([]);
    expect(gatewayTokensSeen.sort()).toEqual(['gw_secret_0', 'gw_secret_1', 'gw_secret_2', 'gw_secret_3']);

    // Once released, every attemptRef is immediately revoked on the pod's GatewayForwarder.
    const gwSock = tasks[0]?.gateway?.socket as string;
    for (const ref of refsSeen) {
      const after = await postGatewayOverUnix(gwSock, ref);
      expect(after.status).toBe(503);
    }
  }, 45_000);

  it('Security 6: real toolAsker timeout (injected clock) fails closed through DiggerProvider and never runs the tool', async () => {
    const hermesRoot = join(root, 'hermes');
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const podEnv = { ...process.env, WHOMBAT_DIGGER_ENTRY: SOAK_ENGINE_TS };
    const workDir = join(root, 'workspaces', 'ask-timeout');
    mkdirSync(workDir, { recursive: true });
    const mcpServer = await startSoakMcpServer({});
    closers.push(() => mcpServer.close());

    const pods = new PodManager({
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
    closers.push(() => pods.close());

    const shape: PodShape = {
      profile: hermesRoot,
      bin: hermesBin,
      installs: [join(hermesBin, '..')],
      readable: [],
      path: [join(hermesBin, '..')],
      env: { HERMES_HOME: hermesRoot },
      credential: null,
      denied: [],
      mcpUrl: mcpServer.url,
      egress: { allow: [] },
    };

    // Controllable clock: each authorizeWait advances the clock by 10 minutes so the 15-minute wait times out instantly.
    let clockMs = 1_000_000;
    let waitCalls = 0;
    const fakeCmdApi: Pick<RunnerCommandsApi, 'authorizeCommand' | 'authorizeWait'> = {
      async authorizeCommand() {
        return { outcome: 'pending', approvalId: 'apr_timeout_1', message: '', open: [] };
      },
      async authorizeWait(): Promise<AuthorizeWaitReply> {
        waitCalls += 1;
        clockMs += 10 * 60_000;
        return { outcome: 'pending', scope: null, message: '', open: [] };
      },
    };

    const askPerson = toolAsker({
      api: fakeCmdApi,
      dispatchId: 'dsp_ask_timeout',
      lease: { runnerId: 'rnr_test', attempt: 1 },
      approvalWaitMs: 15 * 60_000,
      log: () => {},
      now: () => clockMs,
    });

    const turn = await pods.admit(
      shape,
      {
        dispatchId: 'dsp_ask_timeout',
        attempt: 1,
        commands: null,
        logins: null,
        gatewayToken: null,
        egress: { allow: [] },
      },
      undefined,
      { engine: 'digger' },
    );
    const provider = new DiggerProvider({ kind: 'claude', root: hermesRoot, hermesBin, env: podEnv });
    try {
      const events = await collectTurnEvents(
        provider,
        {
          context: makeDiggerContext('dsp_ask_timeout', { askWeb: true }),
          prompt: 'Fetch timeout.example.com',
          cwd: workDir,
          sandbox: 'workspace-write',
          network: true,
          mcp: { url: mcpServer.url, token: 'tok_timeout' },
          pod: {
            mcpUrl: turn.mcpUrl,
            spawnAcp: (cwd) => turn.spawnAcp(cwd),
            bind: (s) => turn.bind(s),
            connect: (cwd, sig) => turn.connect(cwd, sig),
          },
          askPerson,
        },
        new AbortController().signal,
      );
      const final = events.find((e) => e.type === 'final');
      expect(final?.type).toBe('final');
      expect(final?.type === 'final' ? final.text : '').toMatch(
        /timed out|15 minutes|didn’t answer|nobody answered/i,
      );
      expect(waitCalls).toBe(2);
      // Fail closed: WebFetch MUST NOT have executed.
      expect(existsSync(join(hermesRoot, '.soak-webfetch-ran'))).toBe(false);
    } finally {
      await turn.release();
    }
  }, 30_000);

  it('Security 7: turnBinds blocks denied paths directly, parents of denied paths, symlinks, and credential homes', () => {
    const whombatHome = join(root, 'whombat-home');
    const workspaces = join(whombatHome, 'workspaces', 'repo');
    const hermesDigger = join(whombatHome, 'hermes', 'digger');
    const credHome = join(whombatHome, 'credentials', 'claude');
    const credSub = join(credHome, 'nested');
    const filesTree = join(root, 'conv-files');
    const linksDir = join(root, 'links');
    for (const d of [workspaces, hermesDigger, credSub, filesTree, linksDir]) {
      mkdirSync(d, { recursive: true });
    }
    const symlinkToDigger = join(linksDir, 'to-digger');
    const symlinkToCred = join(linksDir, 'to-cred');
    symlinkSync(hermesDigger, symlinkToDigger);
    symlinkSync(credHome, symlinkToCred);

    // 1. Denied directory itself (exact match) and symlink to it must NEVER be bound.
    expect(
      turnBinds({
        task: {
          cwd: hermesDigger,
          writeCwd: false,
          readable: [symlinkToDigger, credHome, credSub, symlinkToCred],
          credentialHome: credHome,
        },
        denied: [whombatHome, hermesDigger],
        dispatchId: 'dsp_sec7',
      }),
    ).toEqual([]);

    // 2. Parent containing a denied directory must NEVER be bound.
    expect(
      turnBinds({
        task: { cwd: whombatHome, writeCwd: false, credentialHome: credHome },
        denied: [whombatHome, hermesDigger],
        dispatchId: 'dsp_sec7',
      }),
    ).toEqual([]);

    // 3. Legitimate workspace under WHOMBAT_HOME IS bound while ~/files is mounted strictly read-only.
    const okBinds = turnBinds({
      task: {
        cwd: workspaces,
        writeCwd: true,
        readable: [hermesDigger, credHome],
        credentialHome: credHome,
      },
      denied: [whombatHome, hermesDigger],
      dispatchId: 'dsp_sec7',
      files: { tree: filesTree, home: join(root, 'agent-home') },
    });
    expect(okBinds).toEqual([
      { src: workspaces, dest: workspaces, mode: 'rw' },
      { src: filesTree, dest: join(root, 'agent-home', 'files'), mode: 'ro' },
    ]);
  });

  it('Security 10: old Hermes-only backup restores cleanly for Digger and dual-engine backup restores and resumes Digger sessions', async () => {
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const podEnv = { ...process.env, WHOMBAT_DIGGER_ENTRY: SOAK_ENGINE_TS };
    const workDir = join(root, 'workspaces', 'backup');
    mkdirSync(workDir, { recursive: true });
    const mcpServer = await startSoakMcpServer({});
    closers.push(() => mcpServer.close());

    const makeService = (profileDir: string) => {
      mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      const svc = new HermesHomeService({ root: profileDir, bin: hermesBin, lockWaitMs: 200 });
      const ok = async <T = Record<string, unknown>>(method: string, params: unknown): Promise<T> => {
        const res = await svc.handle({ id: 'b', method: method as never, params });
        if (!res.ok) throw new Error(`${method}: ${res.code} ${res.error}`);
        return res.result as T;
      };
      return { svc, ok };
    };

    const exportProfile = async (ok: ReturnType<typeof makeService>['ok']) => {
      const begun = await ok<{ transfer: string; bytes: number; sha256: string; files: number }>(
        'home.exportBegin',
        { home: { kind: 'profile', home: 'person' } },
      );
      const parts: Buffer[] = [];
      for (let offset = 0; offset < begun.bytes; ) {
        const { data } = await ok<{ data: string }>('home.exportChunk', {
          transfer: begun.transfer,
          offset,
          length: Math.min(64 * 1024, begun.bytes - offset),
        });
        const chunk = Buffer.from(data, 'base64');
        parts.push(chunk);
        offset += chunk.length;
      }
      await ok('home.discard', { transfer: begun.transfer });
      return { ...begun, archive: Buffer.concat(parts) };
    };

    const importProfile = async (
      ok: ReturnType<typeof makeService>['ok'],
      archive: Buffer,
      sha256: string,
      mode: 'replace' | 'fill',
    ) => {
      const { transfer } = await ok<{ transfer: string }>('home.importBegin', {
        home: { kind: 'profile', home: 'person' },
        bytes: archive.length,
        sha256,
      });
      for (let offset = 0; offset < archive.length; offset += 50_000) {
        await ok('home.importChunk', {
          transfer,
          offset,
          data: archive.subarray(offset, offset + 50_000).toString('base64'),
        });
      }
      return ok<{ files: number; kept: number }>('home.importCommit', { transfer, mode });
    };

    let podIdx = 0;
    const runDiggerTurnOnProfile = async (
      profileDir: string,
      dispatchId: string,
      resumeSessionId: string | null = null,
    ) => {
      podIdx += 1;
      const pods = new PodManager({
        sandboxes: unwalledSandbox(),
        hermes: () => ({ gateway: null, acp: ['acp'] }),
        digger: () => resolveDiggerPodConfig(podEnv),
        stateDir: join(root, `p${podIdx}`),
        hermesRoot: profileDir,
        roots: () => [join(root, 'workspaces')],
        serverUrl: mcpServer.url,
        log: () => {},
        lingerMs: 0,
      });
      const shape: PodShape = {
        profile: profileDir,
        bin: hermesBin,
        installs: [join(hermesBin, '..')],
        readable: [],
        path: [join(hermesBin, '..')],
        env: { HERMES_HOME: profileDir },
        credential: null,
        denied: [],
        mcpUrl: mcpServer.url,
        egress: { allow: [] },
      };
      const provider = new DiggerProvider({ kind: 'claude', root: profileDir, hermesBin, env: podEnv });
      const turn = await pods.admit(
        shape,
        { dispatchId, attempt: 1, commands: null, logins: null, gatewayToken: null, egress: { allow: [] } },
        undefined,
        { engine: 'digger' },
      );
      try {
        return await collectTurnEvents(
          provider,
          {
            context: makeDiggerContext(dispatchId),
            prompt: `Backup check ${dispatchId}`,
            ...(resumeSessionId ? { resumeSessionId } : {}),
            cwd: workDir,
            sandbox: 'workspace-write',
            network: false,
            mcp: { url: mcpServer.url, token: 'tok_backup' },
            pod: {
              mcpUrl: turn.mcpUrl,
              spawnAcp: (cwd) => turn.spawnAcp(cwd),
              bind: (s) => turn.bind(s),
              connect: (cwd, sig) => turn.connect(cwd, sig),
            },
          },
          new AbortController().signal,
        );
      } finally {
        await turn.release();
        await pods.close();
      }
    };

    // 1. Build an old Hermes-only profile backup (memories + state.db + sessions, NO digger/ directory).
    const oldHermesDir = join(root, 'profile-old-hermes');
    const oldSvc = makeService(oldHermesDir);
    mkdirSync(join(oldHermesDir, 'memories'), { recursive: true, mode: 0o700 });
    mkdirSync(join(oldHermesDir, 'sessions'), { recursive: true, mode: 0o700 });
    writeFileSync(join(oldHermesDir, 'memories', 'MEMORY.md'), 'Restored Hermes memory note\n', 'utf8');
    writeFileSync(join(oldHermesDir, 'memories', 'USER.md'), 'Owner likes concise answers\n', 'utf8');
    writeFileSync(join(oldHermesDir, 'state.db'), 'sqlite-placeholder', 'utf8');
    writeFileSync(join(oldHermesDir, 'sessions', 'hermes-legacy.json'), '{"engine":"hermes"}\n', 'utf8');
    const oldBackup = await exportProfile(oldSvc.ok);
    expect(oldBackup.files).toBe(4);

    // 2. Restore the old Hermes-only backup onto a profile that previously had stale Digger files.
    const restoredDir = join(root, 'profile-restored');
    const restoredSvc = makeService(restoredDir);
    mkdirSync(join(restoredDir, 'digger', 'sessions'), { recursive: true, mode: 0o700 });
    writeFileSync(join(restoredDir, 'digger', 'sessions', 'stale.jsonl'), '{"stale":true}\n', 'utf8');

    await importProfile(restoredSvc.ok, oldBackup.archive, oldBackup.sha256, 'replace');
    // Stale digger/ is cleared; Hermes memories and legacy session are intact.
    expect(existsSync(join(restoredDir, 'digger'))).toBe(false);
    expect(readFileSync(join(restoredDir, 'memories', 'MEMORY.md'), 'utf8')).toContain(
      'Restored Hermes memory note',
    );
    expect(existsSync(join(restoredDir, 'sessions', 'hermes-legacy.json'))).toBe(true);

    // 3. Digger starts cleanly on the restored Hermes-only profile, reads restored memories, and creates a session.
    const freshEvents = await runDiggerTurnOnProfile(restoredDir, 'dsp_backup_fresh');
    const freshSession = freshEvents.find((e) => e.type === 'session');
    const freshFinal = freshEvents.find((e) => e.type === 'final');
    expect(freshSession?.type === 'session' && isDiggerSessionId(freshSession.sessionId)).toBe(true);
    expect(freshFinal?.type === 'final' ? freshFinal.text : '').toContain(
      'Started cleanly on restored backup with memory.',
    );
    const createdSessionId = freshSession?.type === 'session' ? freshSession.sessionId : '';
    assertValidSessionJsonl(restoredDir, createdSessionId);

    // 4. Export a dual-engine backup (Hermes memories/sessions + Digger session) and restore onto a clean box.
    const dualBackup = await exportProfile(restoredSvc.ok);
    expect(dualBackup.files).toBeGreaterThanOrEqual(5);

    const targetDir = join(root, 'profile-target');
    const targetSvc = makeService(targetDir);
    await importProfile(targetSvc.ok, dualBackup.archive, dualBackup.sha256, 'replace');
    expect(existsSync(join(targetDir, 'sessions', 'hermes-legacy.json'))).toBe(true);
    expect(readFileSync(join(targetDir, 'memories', 'MEMORY.md'), 'utf8')).toContain(
      'Restored Hermes memory note',
    );
    assertValidSessionJsonl(targetDir, createdSessionId);

    // 5. Digger resumes the restored session from disk on the new profile with its prior history intact.
    const resumedEvents = await runDiggerTurnOnProfile(targetDir, 'dsp_backup_resume', createdSessionId);
    const resumedSession = resumedEvents.find((e) => e.type === 'session');
    const resumedFinal = resumedEvents.find((e) => e.type === 'final');
    expect(resumedSession).toMatchObject({ type: 'session', sessionId: createdSessionId });
    expect(resumedFinal?.type === 'final' ? resumedFinal.text : '').toContain(
      'Resumed Digger session from backup.',
    );
  }, 45_000);

  it('Security 10b: outsider Digger turns serialize under _feedback lock, clean lent ChatGPT tokens on abort, and isolate session deletes from the owner pod', async () => {
    const hermesRoot = join(root, 'h');
    const outsideProfile = join(hermesRoot, 'profiles', '_feedback');
    const workDir = join(root, 'workspaces', 'out-work');
    mkdirSync(join(hermesRoot, 'memories'), { recursive: true, mode: 0o700 });
    mkdirSync(join(hermesRoot, 'digger', 'sessions'), { recursive: true, mode: 0o700 });
    mkdirSync(join(outsideProfile, 'digger', 'sessions'), { recursive: true, mode: 0o700 });
    mkdirSync(workDir, { recursive: true });
    writeFileSync(join(hermesRoot, 'memories', 'MEMORY.md'), 'OWNER_PRIVATE_MEMORY\n', 'utf8');
    writeFileSync(join(hermesRoot, 'digger', 'sessions', 'shared-id.jsonl'), '{"owner":true}\n', 'utf8');
    writeFileSync(
      join(outsideProfile, 'digger', 'sessions', 'shared-id.jsonl'),
      '{"outside":true}\n',
      'utf8',
    );

    // 1. Deleting an outsider Digger session removes ONLY _feedback's copy and NEVER calls the owner pod's forgetSession hook.
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const podForgetCalls: string[] = [];
    const svc = new HermesHomeService({
      root: hermesRoot,
      bin: hermesBin,
      lockWaitMs: 200,
      digger: {
        forgetSession(id) {
          podForgetCalls.push(id);
        },
      },
    });
    const delRes = await svc.handle({
      id: 'out-del',
      method: 'sessions.delete',
      params: { home: 'outside', sessions: ['digger:shared-id'] },
    });
    expect(delRes.ok).toBe(true);
    await svc.idle();
    expect(existsSync(join(outsideProfile, 'digger', 'sessions', 'shared-id.jsonl'))).toBe(false);
    expect(existsSync(join(hermesRoot, 'digger', 'sessions', 'shared-id.jsonl'))).toBe(true);
    expect(podForgetCalls).toEqual([]);

    // 2. Two concurrent outsider turns serialize one at a time under the _feedback lock; aborting turn 1 still
    // clears its lent ChatGPT auth.json and releases the lock so turn 2 runs cleanly and clears its own auth.json.
    const mcpServer = await startSoakMcpServer({});
    closers.push(() => mcpServer.close());
    const lendScript = join(root, 'fake-lend.mjs');
    const lendLog = join(root, 'lend-log.txt');
    writeFileSync(
      lendScript,
      `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const to = typeof input.to === 'string' ? input.to : null;
if (to) writeFileSync(join(to, 'auth.json'), JSON.stringify({ access_token: 'lent-token-' + process.pid }));
appendFileSync(${JSON.stringify(lendLog)}, 'lent\\n');
process.stdout.write(JSON.stringify({ ok: true, expiresAt: '2026-12-01T00:00:00Z' }) + '\\n');
`,
      'utf8',
    );

    const podEnv = { ...process.env, WHOMBAT_DIGGER_ENTRY: SOAK_ENGINE_TS };
    const provider = new DiggerProvider({
      kind: 'codex',
      root: hermesRoot,
      hermesBin,
      env: podEnv,
      chatgptSteps: { command: [process.execPath, lendScript] },
      // As the runner's registry gives it: a ChatGPT plan turn that names no model takes the list's default.
      defaultModel: () => 'gpt-6.2-sol',
    });

    const makeOutsideInput = (id: string): TurnInput => {
      const ctx = makeDiggerContext(id);
      ctx.outside = true;
      ctx.diggerStage = 'parity';
      ctx.dispatch.trigger = 'automation';
      return {
        context: ctx,
        prompt: `Outside turn ${id}`,
        cwd: workDir,
        sandbox: 'workspace-write',
        network: false,
        mcp: { url: mcpServer.url, token: `tok_${id}` },
        credential: {
          workflow: 'NA',
          provider: 'codex',
          home: join(root, 'cred-codex'),
          authMode: 'chatgpt',
          env: {},
        },
      };
    };

    const ac1 = new AbortController();
    const startedMarker = join(outsideProfile, '.outside-started');
    let turn1EarlyEvents: TurnEvent[] | null = null;
    const turn1Promise = collectTurnEvents(provider, makeOutsideInput('dsp_outside_abort'), ac1.signal).then(
      (evs) => {
        turn1EarlyEvents = evs;
        return evs;
      },
    );
    // Wait until turn 1 holds the _feedback lock and has started Digger (fail fast if turn 1 exits early).
    await vi.waitFor(
      () => {
        if (turn1EarlyEvents) {
          throw new Error(`turn 1 exited before starting: ${JSON.stringify(turn1EarlyEvents)}`);
        }
        expect(existsSync(startedMarker)).toBe(true);
      },
      { timeout: 15_000, interval: 15 },
    );
    expect(existsSync(join(outsideProfile, 'auth.json'))).toBe(true);

    // Start turn 2 while turn 1 holds the _feedback lock: it must wait (lendLog still has only 1 lend!).
    let turn2Done = false;
    const turn2Promise = collectTurnEvents(
      provider,
      makeOutsideInput('dsp_outside_second'),
      new AbortController().signal,
    ).then((evs) => {
      turn2Done = true;
      return evs;
    });
    expect(readFileSync(lendLog, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(turn2Done).toBe(false);

    // Abort turn 1: it cleans up lent auth.json + ephemeral socket and releases the lock so turn 2 runs.
    ac1.abort('stop outsider 1');
    await turn1Promise;
    const turn2Events = await turn2Promise;
    expect(turn2Events.find((e) => e.type === 'final')).toMatchObject({
      text: 'Outsider turn 2 ran cleanly in _feedback.',
    });
    expect(readFileSync(lendLog, 'utf8').trim().split('\n')).toHaveLength(2);
    // Lent ChatGPT token and ephemeral socket are completely gone after both turns end, and owner memory is intact.
    expect(existsSync(join(outsideProfile, 'auth.json'))).toBe(false);
    expect(existsSync(join(outsideProfile, '.dg.sock'))).toBe(false);
    expect(readFileSync(join(hermesRoot, 'memories', 'MEMORY.md'), 'utf8')).toBe('OWNER_PRIVATE_MEMORY\n');
  }, 45_000);
});
