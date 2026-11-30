/**
 * End-to-end runner test for Digger beside Hermes in one person pod:
 * - `Runner` advertises `engines: ['hermes', 'digger']` in its claim body when Digger can run.
 * - A dispatch with `engine: 'digger'` runs through `DiggerProvider` → `PodManager` → `pod-init.mjs` → Digger,
 *   returning Digger's reply and a `digger:<uuid>` session id.
 * - A dispatch without `engine` runs on the same pod (no restart) through `HermesProvider` → `scripted-hermes.ts`,
 *   returning Hermes's scripted reply and a `hermes:...` session id.
 * - Session planning and preflight keep `digger:` and `hermes:` sessions strictly separated by engine.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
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

// These tests are about the engines, not Hermes's own readiness check (it has its own tests): the check says what the
// scripted Hermes says, so the runner's engines don't depend on how fast the test machine starts it.
const SCRIPTED_READY = { ready: true, version: '0.22.5 (scripted)', problem: null, detail: null };

describe('Runner end-to-end with Digger and scripted Hermes', () => {
  let root: string;
  let pods: PodManager | null = null;
  let runner: Runner | null = null;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'wb-digger-runner-'));
    mkdirSync(join(root, 'hermes'), { recursive: true });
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
    const registry = await createRegistry({
      hermes: { bin: hermesBin, root: hermesRoot, settleMs: 0 },
      hermesCheck: async () => SCRIPTED_READY,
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
      digger: () => resolveDiggerPodConfig(process.env),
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
        env: process.env,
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
    expect(diggerOutcome?.outcome).toBe('done');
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
      hermesCheck: async () => SCRIPTED_READY,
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
});
