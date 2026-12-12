/**
 * End-to-end runner test for Digger beside Hermes in one person pod:
 * - `Runner` advertises `engines: ['hermes', 'digger']` in its claim body when Digger can run.
 * - A dispatch with `engine: 'digger'` runs through `DiggerProvider` → `PodManager` → `pod-init.mjs` → Digger,
 *   returning Digger's reply and a `digger:<uuid>` session id.
 * - A dispatch without `engine` runs on the same pod (no restart) through `HermesProvider` → `scripted-hermes.ts`,
 *   returning Hermes's scripted reply and a `hermes:...` session id.
 * - Session planning and preflight keep `digger:` and `hermes:` sessions strictly separated by engine.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  hermesFeedbackProfile,
  isHermesSessionId,
  resolveDiggerPodConfig,
  type SandboxSession,
  type SandboxTask,
  type WhombatMcp,
} from '@whombat/agent-runtime';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import { type DispatchContext, isDiggerSessionId } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunnerApi } from './api';
import { PodManager } from './pods';
import { createRegistry } from './registry';
import { Runner } from './runner';
import { testContext } from './test-context';
import { diggerEnv } from './test-digger';
import { testPolicy, unwalledSandbox } from './test-sandbox';
import { buildTurnInput, type TurnOutcome } from './turn';
import { preflight } from './turn/preflight';
import { planSession, TurnSession } from './turn/session';

class QueueApi implements RunnerApi {
  readonly claims: Record<string, unknown>[] = [];
  readonly completed: { id: string; body: Record<string, unknown> }[] = [];
  readonly queue: DispatchContext[] = [];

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

  async progress() {
    return { cancel: false, reason: null };
  }

  async complete(id: string, body: Record<string, unknown>) {
    this.completed.push({ id, body });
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

describe('Runner end-to-end with Digger and scripted Hermes', () => {
  let root: string;
  let pods: PodManager | null = null;
  let runner: Runner | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'wb-digger-runner-'));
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
    runner = null;
    pods = null;
    rmSync(root, { recursive: true, force: true });
  });

  it('claims with engines:[hermes,digger] and routes digger vs default dispatches through the same pod', async () => {
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const hermesRoot = join(root, 'hermes');
    const env = await diggerEnv();
    const registry = await createRegistry({
      hermes: { bin: hermesBin, root: hermesRoot, settleMs: 0, env },
      cliCheck: async () => ({ ok: true, version: '2.1.0 (Claude Code)' }),
      listModels: async () => [
        { id: 'claude-sonnet-4-6', label: 'Sonnet', description: null, efforts: [], isDefault: true },
      ],
    });
    expect(registry.engines?.()).toEqual(['hermes', 'digger']);

    const tasks: SandboxTask[] = [];
    const baseSandbox = unwalledSandbox();
    const sandboxes = {
      ...baseSandbox,
      async open(task: SandboxTask): Promise<SandboxSession> {
        tasks.push(task);
        return baseSandbox.open(task);
      },
    };
    pods = new PodManager({
      sandboxes,
      hermes: () => ({ gateway: null, acp: ['acp'] }),
      digger: () => resolveDiggerPodConfig(env),
      stateDir: join(root, 'pods'),
      hermesRoot,
      roots: () => [join(root, 'workspaces')],
      serverUrl: 'http://127.0.0.1:9',
      log: () => {},
      lingerMs: 0,
    });

    const api = new QueueApi();
    const mcp = new RecordingMcp();
    const diggerCtx: DispatchContext = {
      ...testContext({
        dispatch: { ...testContext().dispatch, id: 'dsp_digger_1', engine: 'digger' },
        agent: { ...testContext().agent, runtime: { provider: 'claude' } },
      }),
      credential: null,
    };
    const hermesCtx: DispatchContext = {
      ...testContext({
        dispatch: { ...testContext().dispatch, id: 'dsp_hermes_1' },
        agent: { ...testContext().agent, runtime: { provider: 'claude' } },
      }),
      credential: null,
    };
    api.queue.push(diggerCtx);

    const outcomes = new Map<string, TurnOutcome>();
    runner = new Runner({
      api,
      registry,
      serverUrl: 'http://127.0.0.1:9',
      workspacesRoot: join(root, 'workspaces'),
      host: {
        home: root,
        whombatHome: join(root, 'whombat'),
        agentHome: join(root, 'agent-home'),
        env,
      },
      managed: { ...testPolicy(), sandbox: sandboxes },
      pods,
      connectMcp: async () => mcp,
      waitMs: 50,
      heartbeatMs: 60_000,
      progressMs: 60_000,
      onTurn: (id, outcome) => {
        outcomes.set(id, outcome);
      },
    });
    runner.start();

    // 1. Digger turn runs first through the pod and returns a digger:<uuid> session and Digger's skeleton reply.
    await vi.waitFor(() => expect(outcomes.has('dsp_digger_1')).toBe(true), {
      timeout: 20_000,
      interval: 10,
    });
    const diggerOutcome = outcomes.get('dsp_digger_1');
    // With its error, so a failure says why.
    expect({ outcome: diggerOutcome?.outcome, error: diggerOutcome?.error }).toEqual({ outcome: 'done' });
    expect(isDiggerSessionId(diggerOutcome?.providerSessionId)).toBe(true);
    expect(mcp.posts[0]?.text).toMatch(/Digger/i);
    expect(api.claims[0]).toMatchObject({ engines: ['hermes', 'digger'] });
    expect(tasks).toHaveLength(1);

    // 2. A default (no `engine` field) dispatch runs on scripted Hermes in the exact same pod (no restart).
    api.queue.push(hermesCtx);
    await vi.waitFor(() => expect(outcomes.has('dsp_hermes_1')).toBe(true), {
      timeout: 20_000,
      interval: 10,
    });
    const hermesOutcome = outcomes.get('dsp_hermes_1');
    expect(hermesOutcome?.outcome).toBe('done');
    expect(isHermesSessionId(hermesOutcome?.providerSessionId)).toBe(true);
    expect(mcp.posts[1]?.text).toBeTruthy();
    expect(mcp.posts[1]?.text).not.toBe(mcp.posts[0]?.text);
    // One pod shape for both engines: switching from Digger to Hermes did not restart the pod.
    expect(tasks).toHaveLength(1);

    // 3. Resuming the Digger session keeps the exact same digger:<uuid> session id.
    const diggerResumeCtx: DispatchContext = {
      ...testContext({
        dispatch: {
          ...testContext().dispatch,
          id: 'dsp_digger_2',
          engine: 'digger',
          providerSessionId: diggerOutcome?.providerSessionId ?? null,
        },
        agent: { ...testContext().agent, runtime: { provider: 'claude' } },
      }),
      credential: null,
    };
    api.queue.push(diggerResumeCtx);
    await vi.waitFor(() => expect(outcomes.has('dsp_digger_2')).toBe(true), {
      timeout: 20_000,
      interval: 10,
    });
    expect(outcomes.get('dsp_digger_2')).toMatchObject({
      outcome: 'done',
      providerSessionId: diggerOutcome?.providerSessionId,
    });
    expect(tasks).toHaveLength(1);
  }, 30_000);

  it('keeps digger: and hermes: sessions separated in planSession and refuses digger when disabled', async () => {
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const registry = await createRegistry({
      hermes: { bin: hermesBin, root: join(root, 'hermes'), settleMs: 0 },
      digger: false,
      cliCheck: async () => ({ ok: true, version: '2.1.0 (Claude Code)' }),
      listModels: async () => [
        { id: 'claude-sonnet-4-6', label: 'Sonnet', description: null, efforts: [], isDefault: true },
      ],
    });
    expect(registry.engines?.()).toEqual(['hermes']);

    const diggerCtx = testContext({
      dispatch: { ...testContext().dispatch, engine: 'digger', providerSessionId: 'hermes:old' },
      agent: { ...testContext().agent, runtime: { provider: 'claude' } },
    });
    expect(preflight(diggerCtx, { registry })).toEqual({
      ok: false,
      error: 'No claude provider on this runner (digger)',
    });

    const api = new QueueApi();
    const built = await buildTurnInput(diggerCtx, {
      serverUrl: 'http://127.0.0.1:9',
      workspacesRoot: join(root, 'workspaces'),
      api,
      host: { home: root, whombatHome: join(root, 'whombat'), agentHome: join(root, 'agent-home') },
    });
    const hermesProvider = registry.for('claude');
    expect(hermesProvider).not.toBeNull();
    if (!hermesProvider) return;
    // Digger turn handed a hermes: session drops it.
    const s1 = new TurnSession('hermes:old');
    planSession({ ctx: diggerCtx, session: s1 }, { turnCtx: diggerCtx, provider: hermesProvider, built });
    expect(built.input.resumeSessionId).toBeUndefined();
    expect(s1.id).toBeUndefined();

    // Digger turn handed a digger: session keeps it.
    const diggerId = 'digger:11111111-1111-4111-8111-111111111111';
    built.input.resumeSessionId = diggerId;
    const s2 = new TurnSession(diggerId);
    planSession({ ctx: diggerCtx, session: s2 }, { turnCtx: diggerCtx, provider: hermesProvider, built });
    expect(built.input.resumeSessionId).toBe(diggerId);
    expect(s2.id).toBe(diggerId);

    // Hermes turn handed a digger: session drops it.
    const hermesCtx = testContext({
      dispatch: { ...testContext().dispatch, providerSessionId: diggerId },
      agent: { ...testContext().agent, runtime: { provider: 'claude' } },
    });
    const s3 = new TurnSession(diggerId);
    planSession({ ctx: hermesCtx, session: s3 }, { turnCtx: hermesCtx, provider: hermesProvider, built });
    expect(built.input.resumeSessionId).toBeUndefined();
    expect(s3.id).toBeUndefined();
  });

  it('keeps an outsider Digger turn out of the person pod and owner profile, and runs mode:run turns in the pod', async () => {
    const hermesBin = await scriptedHermesLauncher(join(root, 'bin'), { thinkMs: 0 });
    const hermesRoot = join(root, 'hermes');
    const outsideProfile = hermesFeedbackProfile(hermesRoot);
    mkdirSync(join(hermesRoot, 'memories'), { recursive: true });
    mkdirSync(join(hermesRoot, 'digger', 'sessions'), { recursive: true });
    const ownerMemory = join(hermesRoot, 'memories', 'MEMORY.md');
    const ownerUser = join(hermesRoot, 'memories', 'USER.md');
    const ownerSession = join(hermesRoot, 'digger', 'sessions', 'owner-only.json');
    writeFileSync(ownerMemory, 'owner secret memory\n');
    writeFileSync(ownerUser, 'owner private profile\n');
    writeFileSync(ownerSession, JSON.stringify({ id: 'owner-only', messages: ['private'] }));

    const env = await diggerEnv();
    const registry = await createRegistry({
      hermes: { bin: hermesBin, root: hermesRoot, settleMs: 0, env },
      cliCheck: async () => ({ ok: true, version: '2.1.0 (Claude Code)' }),
      listModels: async () => [
        { id: 'claude-sonnet-4-6', label: 'Sonnet', description: null, efforts: [], isDefault: true },
      ],
    });

    const tasks: SandboxTask[] = [];
    const baseSandbox = unwalledSandbox();
    const sandboxes = {
      ...baseSandbox,
      async open(task: SandboxTask): Promise<SandboxSession> {
        tasks.push(task);
        return baseSandbox.open(task);
      },
    };
    pods = new PodManager({
      sandboxes,
      hermes: () => ({ gateway: null, acp: ['acp'] }),
      digger: () => resolveDiggerPodConfig(env),
      stateDir: join(root, 'pods'),
      hermesRoot,
      roots: () => [join(root, 'workspaces')],
      serverUrl: 'http://127.0.0.1:9',
      log: () => {},
      lingerMs: 0,
    });

    const api = new QueueApi();
    const mcp = new RecordingMcp();
    const personRunCtx: DispatchContext = {
      ...testContext({
        dispatch: {
          ...testContext().dispatch,
          id: 'dsp_run_1',
          mode: 'run',
          trigger: 'run_control',
          runId: 'run_digger_1',
          engine: 'digger',
        },
        diggerStage: 'parity',
        agent: { ...testContext().agent, runtime: { provider: 'claude' } },
      }),
      credential: null,
    };
    const outsideCtx: DispatchContext = {
      ...testContext({
        dispatch: {
          ...testContext().dispatch,
          id: 'dsp_outside_1',
          mode: 'reply',
          trigger: 'automation',
          engine: 'digger',
        },
        outside: true,
        diggerStage: 'parity',
        agent: { ...testContext().agent, runtime: { provider: 'claude' } },
      }),
      credential: null,
    };

    const outcomes = new Map<string, TurnOutcome>();
    runner = new Runner({
      api,
      registry,
      serverUrl: 'http://127.0.0.1:9',
      workspacesRoot: join(root, 'workspaces'),
      host: {
        home: root,
        whombatHome: join(root, 'whombat'),
        agentHome: join(root, 'agent-home'),
        env,
      },
      managed: { ...testPolicy(), sandbox: sandboxes },
      pods,
      connectMcp: async () => mcp,
      waitMs: 50,
      heartbeatMs: 60_000,
      progressMs: 60_000,
      onTurn: (id, outcome) => {
        outcomes.set(id, outcome);
      },
    });
    runner.start();

    // 1. A mode:'run' Digger turn runs inside the person's pod and records a digger:<uuid> session id.
    api.queue.push(personRunCtx);
    await vi.waitFor(() => expect(outcomes.has('dsp_run_1')).toBe(true), { timeout: 20_000, interval: 10 });
    const runOutcome = outcomes.get('dsp_run_1');
    expect(runOutcome?.outcome).toBe('done');
    expect(isDiggerSessionId(runOutcome?.providerSessionId)).toBe(true);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.stateDirs).toContain(hermesRoot);

    // 2. An outsider Digger turn opens a separate task sandbox with ONLY `_feedback`, never entering the person's pod.
    api.queue.push(outsideCtx);
    await vi.waitFor(() => expect(outcomes.has('dsp_outside_1')).toBe(true), {
      timeout: 20_000,
      interval: 10,
    });
    const outsideOutcome = outcomes.get('dsp_outside_1');
    expect({ outcome: outsideOutcome?.outcome, error: outsideOutcome?.error }).toEqual({ outcome: 'done' });
    expect(isDiggerSessionId(outsideOutcome?.providerSessionId)).toBe(true);
    expect(tasks).toHaveLength(2);
    const outsideTask = tasks[1];
    expect(outsideTask?.stateDirs).toEqual([outsideProfile]);
    expect(outsideTask?.stateDirs).not.toContain(hermesRoot);
    expect(outsideTask?.env?.HERMES_HOME).toBe(outsideProfile);

    // 3. Owner's memory and sessions remain untouched.
    expect(readFileSync(ownerMemory, 'utf8')).toBe('owner secret memory\n');
    expect(readFileSync(ownerUser, 'utf8')).toBe('owner private profile\n');
    expect(JSON.parse(readFileSync(ownerSession, 'utf8'))).toEqual({
      id: 'owner-only',
      messages: ['private'],
    });
  }, 30_000);

  it('claims and runs real local HTTP provider turns on Digger alone when Hermes is missing (pod + outsider isolation)', async () => {
    const hermesRoot = join(root, 'hermes');
    const missingHermesBin = join(root, 'no-such-hermes');
    const outsideProfile = hermesFeedbackProfile(hermesRoot);
    mkdirSync(join(hermesRoot, 'memories'), { recursive: true });
    mkdirSync(join(hermesRoot, 'digger', 'sessions'), { recursive: true });
    const ownerMemory = join(hermesRoot, 'memories', 'MEMORY.md');
    writeFileSync(ownerMemory, 'owner secret memory\n');

    // Real HTTP server handling both Whombat's /mcp endpoint and proxied OpenAI Chat Completions requests.
    const modelRequests: { url: string; model: string }[] = [];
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
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        modelRequests.push({ url: req.url ?? '', model: String(parsed.model ?? '') });
        const reply =
          modelRequests.length === 1
            ? 'Answered over real local HTTP in pod without Hermes.'
            : 'Answered outsider over real local HTTP without Hermes.';
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          [
            `data: ${JSON.stringify({ id: `chatcmpl_${modelRequests.length}`, choices: [{ index: 0, delta: { content: reply }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ id: `chatcmpl_${modelRequests.length}`, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 6 } })}`,
            'data: [DONE]',
            '',
          ].join('\n\n'),
        );
      });
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const proxyPort = (httpServer.address() as AddressInfo).port;
    const proxyUrl = `http://127.0.0.1:${proxyPort}`;
    httpServer.on('connect', (_req, clientSocket, head) => {
      const upstream = connect(proxyPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });

    try {
      const env: NodeJS.ProcessEnv = {
        ...(await diggerEnv()),
        HTTP_PROXY: proxyUrl,
        http_proxy: proxyUrl,
        NO_PROXY: '127.0.0.1,localhost,::1',
        no_proxy: '127.0.0.1,localhost,::1',
        NODE_USE_ENV_PROXY: '1',
      };
      // Real checkHermes against the nonexistent binary: Hermes is genuinely missing.
      const registry = await createRegistry({
        hermes: { bin: missingHermesBin, root: hermesRoot, settleMs: 0, env },
        cliCheck: async () => ({ ok: false, kind: 'missing', reason: 'Claude Code isn’t installed.' }),
        listModels: async () => null,
      });
      expect(registry.status?.().hermes).toMatchObject({ ready: false, problem: 'missing' });
      expect(registry.status?.().digger).toMatchObject({ ready: true, problem: null });
      expect(registry.hermesScripted?.()).toBe(false);
      expect(registry.engines?.()).toEqual(['digger']);
      // ChatGPT runs on Digger alone: its sign-ins are Whombat's own steps.
      expect(registry.claims()).toEqual(['codex', 'local']);

      // Preflight refuses Hermes dispatches while Hermes is missing; ChatGPT goes to Digger.
      expect(
        preflight(
          testContext({
            dispatch: { ...testContext().dispatch, engine: 'hermes' },
            agent: { ...testContext().agent, runtime: { provider: 'local' } },
          }),
          { registry },
        ),
      ).toEqual({ ok: false, error: 'No local provider on this runner' });
      const chatgpt = preflight(
        testContext({
          dispatch: { ...testContext().dispatch, engine: 'digger' },
          agent: { ...testContext().agent, runtime: { provider: 'codex' } },
        }),
        { registry },
      );
      expect(chatgpt.ok && chatgpt.provider.kind).toBe('codex');

      const tasks: SandboxTask[] = [];
      const baseSandbox = unwalledSandbox();
      const sandboxes = {
        ...baseSandbox,
        async open(task: SandboxTask): Promise<SandboxSession> {
          tasks.push(task);
          return baseSandbox.open({
            ...task,
            env: {
              ...(task.env ?? {}),
              HTTP_PROXY: proxyUrl,
              http_proxy: proxyUrl,
              NO_PROXY: '127.0.0.1,localhost,::1',
              no_proxy: '127.0.0.1,localhost,::1',
              NODE_USE_ENV_PROXY: '1',
            },
          });
        },
      };
      pods = new PodManager({
        sandboxes,
        hermes: () => ({ gateway: ['gateway', 'run', '--quiet'], acp: ['acp'] }),
        digger: () => resolveDiggerPodConfig(env),
        stateDir: join(root, 'pods'),
        hermesRoot,
        roots: () => [join(root, 'workspaces')],
        serverUrl: proxyUrl,
        log: () => {},
        lingerMs: 0,
      });

      const api = new QueueApi();
      const mcp = new RecordingMcp();
      const localModel = {
        v: 1 as const,
        baseUrl: 'http://10.100.0.10:11434/v1',
        model: 'qwen-test',
        defaultModel: 'qwen-test',
        apiKey: null,
      };
      const personLocalCtx: DispatchContext = {
        ...testContext({
          dispatch: { ...testContext().dispatch, id: 'dsp_digger_local_pod', engine: 'digger' },
          diggerStage: 'parity',
          agent: { ...testContext().agent, runtime: { provider: 'local', model: 'qwen-test' } },
          localModel,
        }),
        credential: null,
      };
      const outsideLocalCtx: DispatchContext = {
        ...testContext({
          dispatch: {
            ...testContext().dispatch,
            id: 'dsp_digger_local_outside',
            trigger: 'automation',
            engine: 'digger',
          },
          outside: true,
          diggerStage: 'parity',
          agent: { ...testContext().agent, runtime: { provider: 'local', model: 'qwen-test' } },
          localModel,
        }),
        credential: null,
      };

      const outcomes = new Map<string, TurnOutcome>();
      runner = new Runner({
        api,
        registry,
        serverUrl: proxyUrl,
        workspacesRoot: join(root, 'workspaces'),
        host: {
          home: root,
          whombatHome: join(root, 'whombat'),
          agentHome: join(root, 'agent-home'),
          env,
        },
        managed: { ...testPolicy(), sandbox: sandboxes },
        pods,
        connectMcp: async () => mcp,
        waitMs: 50,
        heartbeatMs: 60_000,
        progressMs: 60_000,
        onTurn: (id, outcome) => {
          outcomes.set(id, outcome);
        },
      });
      runner.start();

      // 1. Person's pod turn runs over real HTTP ChatCompletionsModelTransport with zero Hermes binary.
      api.queue.push(personLocalCtx);
      await vi.waitFor(() => expect(outcomes.has('dsp_digger_local_pod')).toBe(true), {
        timeout: 20_000,
        interval: 15,
      });
      const podOutcome = outcomes.get('dsp_digger_local_pod');
      expect({ outcome: podOutcome?.outcome, error: podOutcome?.error }).toEqual({ outcome: 'done' });
      expect(isDiggerSessionId(podOutcome?.providerSessionId)).toBe(true);
      expect(api.claims[0]).toMatchObject({ providers: ['codex', 'local'], engines: ['digger'] });
      expect(mcp.posts[0]?.text).toContain('Answered over real local HTTP in pod without Hermes.');
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.path).toEqual([]);
      expect(tasks[0]?.installs).not.toContain('/');
      expect(tasks[0]?.denied).toEqual(
        expect.arrayContaining([join(hermesRoot, 'locks'), join(hermesRoot, 'profiles')]),
      );

      // 2. Outsider turn runs in a separate task sandbox with only `_feedback`, never entering the person's pod.
      api.queue.push(outsideLocalCtx);
      await vi.waitFor(() => expect(outcomes.has('dsp_digger_local_outside')).toBe(true), {
        timeout: 20_000,
        interval: 15,
      });
      const outOutcome = outcomes.get('dsp_digger_local_outside');
      expect({ outcome: outOutcome?.outcome, error: outOutcome?.error }).toEqual({ outcome: 'done' });
      expect(isDiggerSessionId(outOutcome?.providerSessionId)).toBe(true);
      expect(mcp.posts[1]?.text).toContain('Answered outsider over real local HTTP without Hermes.');
      expect(tasks).toHaveLength(2);
      expect(tasks[1]?.stateDirs).toEqual([outsideProfile]);
      expect(tasks[1]?.stateDirs).not.toContain(hermesRoot);
      expect(modelRequests).toHaveLength(2);
      expect(
        modelRequests.every((r) => r.url.endsWith('/v1/chat/completions') && r.model === 'qwen-test'),
      ).toBe(true);
      expect(readFileSync(ownerMemory, 'utf8')).toBe('owner secret memory\n');
    } finally {
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }, 30_000);
});
