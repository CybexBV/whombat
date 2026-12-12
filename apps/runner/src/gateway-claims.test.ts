/** Claims list providers and engines independently. Every advertised pair must resolve on this runner. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Availability, DiggerReadiness } from '@whombat/agent-runtime';
import type { AgentEngine, HermesCheck } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import type { RunnerApi } from './api';
import { createRegistry, type RegistryOptions } from './registry';
import { Runner } from './runner';
import { testPolicy } from './test-sandbox';

const HERMES_READY: HermesCheck = { ready: true, version: '0.22.5', problem: null, detail: null };
const HERMES_MISSING: HermesCheck = { ready: false, version: null, problem: 'missing', detail: 'not there' };
const DIGGER_READY: DiggerReadiness = {
  ready: true,
  reason: null,
  problem: null,
  nodeVersion: '24.0.0',
  claudeVersion: null,
};
const DIGGER_MISSING: DiggerReadiness = {
  ready: false,
  reason: 'Digger bundle missing.',
  problem: 'missing_files',
  nodeVersion: '24.0.0',
  claudeVersion: null,
};

const LOGGED_OUT: Availability = {
  ok: false,
  reason: 'Claude is installed but not logged in.',
  kind: 'logged_out',
};
const MISSING: Availability = { ok: false, reason: 'spawn claude ENOENT', kind: 'missing' };
const READY: Availability = { ok: true, version: '2.1.302 (Claude Code)' };

/** A registry whose Hermes, Digger and Claude Code answer what the test says. */
function registryWith(
  claude: Availability,
  hermes = HERMES_READY,
  extra: Pick<RegistryOptions, 'digger' | 'diggerCheck' | 'log'> = {},
) {
  return createRegistry({
    hermesCheck: async () => hermes,
    cliCheck: async () => claude,
    listModels: async () => null,
    ...extra,
  });
}

describe('a runner’s claims on Hermes (HE-32, AIG-16)', () => {
  it('claims Claude Code installed here, signed in or not, or its gateway switch on; ChatGPT with Hermes; local', async () => {
    const registry = await registryWith(MISSING);
    expect(registry.claims()).toEqual(['codex', 'local']);
    expect(registry.for('claude')).toBeNull();
    expect(registry.for('codex')?.kind).toBe('codex');
    expect(registry.for('local')?.kind).toBe('local');

    // Switched on for Claude: Claude Code isn't installed here, which a gateway turn doesn't need.
    expect(registry.setGateway?.({ claude: true, codex: false })).toBe(true);
    expect(registry.claims()).toEqual(['claude', 'codex', 'local']);
    expect(registry.for('claude', { gateway: true })?.kind).toBe('claude');
    expect(registry.for('claude')).toBeNull();
    // The same switches again: nothing changed.
    expect(registry.setGateway?.({ claude: true, codex: false })).toBe(false);

    // Off (or a server without the gateway): not claimed for any more, but a gateway turn claimed before still runs (AIG-07).
    expect(registry.setGateway?.(null)).toBe(true);
    expect(registry.claims()).toEqual(['codex', 'local']);
    expect(registry.for('claude', { gateway: true })?.kind).toBe('claude');
    // The AI provider panel still reads the truth about the host's Claude Code, ChatGPT's Hermes, and Hermes.
    const status = registry.status?.();
    expect(status?.providers.find((p) => p.provider === 'claude')?.state).toBe('missing');
    expect(status?.providers.find((p) => p.provider === 'codex')).toMatchObject({
      state: 'ready',
      version: 'Hermes 0.22.5',
    });
    expect(status?.hermes).toEqual(HERMES_READY);
    const loggedOut = await registryWith(LOGGED_OUT);
    expect(loggedOut.claims()).toEqual(['claude', 'codex', 'local']);
  });

  it('with the scripted Hermes claims every provider and runs them without a CLI (HE-46)', async () => {
    const registry = await registryWith(MISSING, {
      ready: true,
      version: '0.22.5 (scripted)',
      problem: null,
      detail: null,
    });
    expect(registry.claims()).toEqual(['claude', 'codex', 'local']);
    expect(registry.for('claude')?.kind).toBe('claude');
    expect(registry.hermesScripted?.()).toBe(true);
    // A real Hermes is never taken for it.
    const real = await registryWith(MISSING);
    expect(real.claims()).toEqual(['codex', 'local']);
    expect(real.hermesScripted?.()).toBe(false);
  });

  it('resolves every claimed engine and provider when only Hermes can use the Claude gateway', async () => {
    const logs: string[] = [];
    const registry = await registryWith(MISSING, HERMES_READY, {
      diggerCheck: async () => DIGGER_READY,
      log: (line) => logs.push(line),
    });
    expect(registry.engines?.()).toEqual(['hermes', 'digger']);
    expect(registry.setGateway?.({ claude: true, codex: false })).toBe(true);
    expect(registry.claims()).toContain('claude');
    for (const engine of registry.engines?.() ?? []) {
      for (const kind of registry.claims()) {
        expect(registry.for(kind, { engine, gateway: kind === 'claude' })?.kind).toBe(kind);
      }
    }
    expect(registry.engines?.()).toEqual(['hermes']);
    expect(logs.filter((line) => line.includes('only Hermes'))).toHaveLength(1);
    expect(registry.setGateway?.(null)).toBe(true);
    expect(registry.engines?.()).toEqual(['hermes', 'digger']);
    const installed = await registryWith(READY, HERMES_READY, { diggerCheck: async () => DIGGER_READY });
    installed.setGateway?.({ claude: true, codex: false });
    expect(installed.engines?.()).toEqual(['hermes', 'digger']);
  });

  it('claims nothing and runs nothing while neither Hermes nor Digger is ready', async () => {
    for (const extra of [{ digger: false as const }, { diggerCheck: async () => DIGGER_MISSING }]) {
      const registry = await registryWith(READY, HERMES_MISSING, extra);
      expect(registry.status?.().providers.find((p) => p.provider === 'codex')?.state).toBe('missing');
      expect(registry.engines?.()).toEqual([]);
      expect(registry.claims()).toEqual([]);
      expect(registry.for('claude')).toBeNull();
      expect(registry.for('claude', { engine: 'digger' })).toBeNull();
      expect(registry.for('codex', { engine: 'digger', gateway: true })).toBeNull();
      expect(registry.for('local')).toBeNull();
      expect(registry.for('local', { engine: 'digger' })).toBeNull();
      expect(registry.status?.().hermes).toMatchObject({ ready: false, problem: 'missing' });
    }
  });

  it('separates Digger readiness from Hermes and claims only routes that truly run without Hermes', async () => {
    // Digger ready + Hermes missing + Claude CLI installed: Claude, ChatGPT (Whombat's own sign-in) and local on Digger.
    const withClaude = await registryWith(READY, HERMES_MISSING, { diggerCheck: async () => DIGGER_READY });
    expect(withClaude.engines?.()).toEqual(['digger']);
    expect(withClaude.claims()).toEqual(['claude', 'codex', 'local']);
    expect(withClaude.for('claude', { engine: 'digger' })?.kind).toBe('claude');
    expect(withClaude.for('claude', { engine: 'digger', gateway: true })?.kind).toBe('claude');
    expect(withClaude.for('local', { engine: 'digger' })?.kind).toBe('local');
    expect(withClaude.for('codex', { engine: 'digger' })?.kind).toBe('codex');
    // Hermes engine is refused for every provider while Hermes is not ready.
    expect(withClaude.for('claude')).toBeNull();
    expect(withClaude.for('codex')).toBeNull();
    expect(withClaude.for('local')).toBeNull();
    expect(withClaude.status?.().providers.find((p) => p.provider === 'codex')).toMatchObject({
      state: 'ready',
      version: 'Digger',
    });

    // Logged-out Claude CLI still lets Digger claim claude (turn checks person sign-in).
    const loggedOut = await registryWith(LOGGED_OUT, HERMES_MISSING, {
      diggerCheck: async () => DIGGER_READY,
    });
    expect(loggedOut.engines?.()).toEqual(['digger']);
    expect(loggedOut.claims()).toEqual(['claude', 'codex', 'local']);

    // Digger ready + Hermes missing + Claude CLI missing: never claims an unusable Claude gateway.
    const noClaude = await registryWith(MISSING, HERMES_MISSING, { diggerCheck: async () => DIGGER_READY });
    expect(noClaude.engines?.()).toEqual(['digger']);
    expect(noClaude.claims()).toEqual(['codex', 'local']);
    expect(noClaude.for('claude', { engine: 'digger' })).toBeNull();
    expect(noClaude.for('claude', { engine: 'digger', gateway: true })).toBeNull();
    expect(noClaude.setGateway?.({ claude: true, codex: false })).toBe(false);
    expect(noClaude.claims()).toEqual(['codex', 'local']);
    expect(noClaude.for('claude', { engine: 'digger', gateway: true })).toBeNull();
  });

  it('claims ChatGPT on Digger alone only for its gateway while the sign-in’s lock can’t be taken', async () => {
    // Without util-linux's flock, Whombat's own ChatGPT steps can't keep a sign-in.
    vi.stubEnv('PATH', mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wb-no-flock-')));
    let localOnly: Awaited<ReturnType<typeof registryWith>>;
    try {
      localOnly = await registryWith(MISSING, HERMES_MISSING, { diggerCheck: async () => DIGGER_READY });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(localOnly.claims()).toEqual(['local']);
    expect(localOnly.status?.().providers.find((p) => p.provider === 'codex')?.state).toBe('missing');
    expect(localOnly.for('codex', { engine: 'digger' })).toBeNull();

    // ChatGPT AI gateway runs over HTTP without a sign-in here: switching codex gateway on claims codex for gateway only.
    expect(localOnly.setGateway?.({ claude: false, codex: true })).toBe(true);
    expect(localOnly.claims()).toEqual(['codex', 'local']);
    expect(localOnly.for('codex', { engine: 'digger', gateway: true })?.kind).toBe('codex');
    expect(localOnly.for('codex', { engine: 'digger' })).toBeNull();
    expect(localOnly.for('codex', { gateway: true })).toBeNull();

    // Switching gateway off drops codex from claims while an already-claimed gateway turn still resolves.
    expect(localOnly.setGateway?.(null)).toBe(true);
    expect(localOnly.claims()).toEqual(['local']);
    expect(localOnly.for('codex', { engine: 'digger', gateway: true })?.kind).toBe('codex');
  });
});

interface Claim {
  providers: string[];
  engines: AgentEngine[] | undefined;
  signal: AbortSignal | undefined;
  answered: boolean;
}

/** A server whose claims wait (a long poll) until the runner hangs up; its heartbeats carry the switches. */
class Api implements RunnerApi {
  claims: Claim[] = [];
  gateway: { claude: boolean; codex: boolean } | undefined;
  async claim(body: Parameters<RunnerApi['claim']>[0], signal?: AbortSignal) {
    const claim: Claim = {
      providers: [...body.providers],
      engines: body.engines ? [...body.engines] : undefined,
      signal,
      answered: false,
    };
    this.claims.push(claim);
    await new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    claim.answered = true;
    return null;
  }
  async progress() {
    return { cancel: false, reason: null };
  }
  async complete() {}
  async heartbeat() {
    return { cancel: [], ...(this.gateway ? { gateway: this.gateway } : {}) } as Awaited<
      ReturnType<RunnerApi['heartbeat']>
    >;
  }
  async gitCredentials(): Promise<never> {
    throw new Error('no git');
  }
}

async function until<T>(read: () => T | undefined, ms = 2_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('a runner’s claims follow the AI gateway’s switches (AIG-16, SUB-53)', () => {
  it('a switch change ends the waiting claim, and the next one asks for what it can run now', async () => {
    const api = new Api();
    const registry = await registryWith(MISSING);
    const logs: string[] = [];
    const runner = new Runner({
      api,
      registry,
      serverUrl: 'http://127.0.0.1:1',
      workspacesRoot: '/nonexistent',
      managed: testPolicy(),
      waitMs: 60_000,
      heartbeatMs: 3_600_000,
      log: (_level, msg) => logs.push(msg),
    });
    runner.start();
    try {
      const first = await until(() => api.claims[0]);
      expect(first.providers.sort()).toEqual(['codex', 'local']);

      // Switched on for Claude Code: its CLI isn't installed here, which a gateway turn doesn't need.
      api.gateway = { claude: true, codex: false };
      await runner.beat();
      const second = await until(() => api.claims[1]);
      expect(first.answered).toBe(true);
      expect(second.providers.sort()).toEqual(['claude', 'codex', 'local']);
      expect(logs.join('\n')).toContain('switched on: claude');

      // The same switches: the claim waits on (a change would have ended it within the beat).
      await runner.beat();
      await new Promise((r) => setImmediate(r));
      expect(second.signal?.aborted).toBe(false);
      expect(api.claims).toHaveLength(2);

      // Off again (here: a server that stopped sending them).
      api.gateway = undefined;
      await runner.beat();
      const third = await until(() => api.claims[2]);
      expect(second.answered).toBe(true);
      expect(third.providers.sort()).toEqual(['codex', 'local']);
    } finally {
      await runner.stop(1_000);
    }
  });

  it('reclaims cleanly as engines come and go independently (Digger alone, both, Hermes alone, neither)', async () => {
    let hermesState: HermesCheck = HERMES_MISSING;
    let diggerState: DiggerReadiness = DIGGER_READY;
    const api = new Api();
    const registry = await createRegistry({
      hermesCheck: async () => hermesState,
      diggerCheck: async () => diggerState,
      cliCheck: async () => MISSING,
      listModels: async () => null,
      retryMs: 0,
      refreshMs: 0,
    });
    const runner = new Runner({
      api,
      registry,
      serverUrl: 'http://127.0.0.1:1',
      workspacesRoot: '/nonexistent',
      managed: testPolicy(),
      waitMs: 60_000,
      heartbeatMs: 3_600_000,
    });
    runner.start();
    try {
      // 1. Digger alone without Claude CLI: ChatGPT (Whombat's own sign-in) and local, with engines: ['digger'].
      const first = await until(() => api.claims[0]);
      expect(first.providers.sort()).toEqual(['codex', 'local']);
      expect(first.engines).toEqual(['digger']);

      // 2. Hermes becomes ready: immediately reclaims with ['codex', 'local'] and ['hermes', 'digger'].
      hermesState = HERMES_READY;
      await runner.beat();
      const second = await until(() => api.claims[1]);
      expect(first.answered).toBe(true);
      expect(second.providers.sort()).toEqual(['codex', 'local']);
      expect(second.engines).toEqual(['hermes', 'digger']);

      // 3. Digger breaks while Hermes stays ready: falls back to engines: ['hermes'].
      diggerState = DIGGER_MISSING;
      await runner.beat();
      const third = await until(() => api.claims[2]);
      expect(second.answered).toBe(true);
      expect(third.providers.sort()).toEqual(['codex', 'local']);
      expect(third.engines).toEqual(['hermes']);

      // 4. Hermes also breaks: cancels the waiting claim and sends no further claim.
      hermesState = HERMES_MISSING;
      await runner.beat();
      await until(() => (third.answered ? true : undefined));
      await new Promise((r) => setTimeout(r, 30));
      expect(api.claims).toHaveLength(3);
    } finally {
      await runner.stop(1_000);
    }
  });
});

it('a deployed runner never falls back to another engine, even with an old configuration', async () => {
  const registry = await createRegistry({
    hermes: {
      env: { NODE_ENV: 'production', WHOMBAT_HERMES_BIN: '/old/scripted-hermes.ts', WHOMBAT_DIGGER: '0' },
    },
    cliCheck: async () => READY,
    listModels: async () => null,
    diggerCheck: async () => DIGGER_READY,
  });
  expect(registry.engines?.()).toEqual(['digger']);
  expect(registry.for('local', { engine: 'hermes' })).toBeNull();
  expect(registry.for('local')?.kind).toBe('local');
  expect(registry.status?.().hermes.problem).toBe('missing');
});
