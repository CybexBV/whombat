import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DiggerTurnEvent, DiggerTurnStart } from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { collectCompletion, type ModelRequest } from '../model/index.js';
import { WarmSessionStore } from '../runner.js';
import { DiggerTurnRunner } from '../turn-runner.js';
import {
  AdmissionRelay,
  CLAUDE_SPARE_ENV,
  type ClaudeCallMetrics,
  ClaudeModelTransport,
  ClaudeSparePool,
  ExtraUsageStore,
  hasSubscriptionSpareExpiryMargin,
  isClaudeSpareEnabled,
  isPidAlive,
  liveTreePids,
  RECHECK_MS,
  resetBufferedToolInputSessions,
  SPARE_PLACEHOLDER_TOKEN,
  SUBSCRIPTION_SPARE_EXPIRY_MARGIN_MS,
} from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(here, 'testing', 'fake-claude.mjs');

const temps: string[] = [];
const pools: ClaudeSparePool[] = [];
const transports: ClaudeModelTransport[] = [];
const runners: DiggerTurnRunner[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function makeCredsJson(accessToken: string, expiresAtMs: number = Date.now() + 2 * 3_600_000): string {
  return JSON.stringify({
    claudeAiOauth: {
      accessToken,
      refreshToken: 'sk-ant-ort01-test-refresh',
      expiresAt: expiresAtMs,
    },
  });
}

function writeFakeConfig(dir: string, name: string, cfg: Record<string, unknown>): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(cfg), 'utf8');
  return path;
}

function trackPool(pool: ClaudeSparePool): ClaudeSparePool {
  pools.push(pool);
  return pool;
}

function trackTransport(client: ClaudeModelTransport): ClaudeModelTransport {
  transports.push(client);
  return client;
}

function trackRunner(runner: DiggerTurnRunner): DiggerTurnRunner {
  runners.push(runner);
  return runner;
}

function requireSnap(pool: ClaudeSparePool) {
  const snap = pool.inspect();
  if (!snap) throw new Error('expected an idle spare snapshot');
  return snap;
}

/** Reads `/proc/<pid>/environ` on Linux into a map to prove what the live OS child process holds. */
function readProcEnviron(pid: number): Record<string, string> | null {
  if (process.platform !== 'linux') return null;
  const raw = readFileSync(`/proc/${pid}/environ`, 'utf8');
  const out: Record<string, string> = {};
  for (const entry of raw.split('\0')) {
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq > 0) out[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return out;
}

/** Waits for `targetPath` to disappear using event-driven fs.watch (no blind sleep). */
async function waitForPathAbsent(targetPath: string, timeoutMs = 5000): Promise<void> {
  const isGone = (): boolean => {
    try {
      lstatSync(targetPath);
      return false;
    } catch {
      return true;
    }
  };
  if (isGone()) return;
  const { watch } = await import('node:fs');
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      watcher.close();
      if (err) reject(err);
      else resolve();
    };
    const watcher = watch(dirname(targetPath), () => {
      if (isGone()) done();
    });
    const timer = setTimeout(() => done(new Error(`Timed out waiting for ${targetPath} removal`)), timeoutMs);
    timer.unref?.();
    if (isGone()) done();
  });
}

/** Waits for a JSON file satisfying `predicate` using event-driven fs.watch (no blind sleep). */
async function waitForJsonFile<T>(
  filePath: string,
  predicate: (value: T) => boolean = () => true,
  timeoutMs = 5000,
): Promise<T> {
  const tryRead = (): T | null => {
    if (!existsSync(filePath)) return null;
    try {
      const text = readFileSync(filePath, 'utf8');
      if (!text.trim()) return null;
      const parsed = JSON.parse(text) as T;
      return predicate(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const immediate = tryRead();
  if (immediate !== null) return immediate;

  const { watch } = await import('node:fs');
  return await new Promise<T>((resolve, reject) => {
    const dir = dirname(filePath);
    let settled = false;
    const done = (val: T | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      watcher.close();
      if (val instanceof Error) reject(val);
      else resolve(val);
    };
    const watcher = watch(dir, () => {
      const parsed = tryRead();
      if (parsed !== null) done(parsed);
    });
    const timer = setTimeout(() => done(new Error(`Timed out waiting for ${filePath}`)), timeoutMs);
    timer.unref?.();
    const afterWatch = tryRead();
    if (afterWatch !== null) done(afterWatch);
  });
}

interface MockUpstream {
  url: string;
  bodies: Record<string, unknown>[];
  headers: http.IncomingHttpHeaders[];
  close(): Promise<void>;
}

async function startUpstream(
  replyText: (index: number) => string = (i) => `REPLY_${i}`,
): Promise<MockUpstream> {
  const bodies: Record<string, unknown>[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const idx = bodies.length;
      const raw = Buffer.concat(chunks).toString('utf8');
      bodies.push(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      headers.push(req.headers);
      const text = replyText(idx);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'request-id': `req_spare_${idx}`,
      });
      const events = [
        {
          type: 'message_start',
          message: {
            id: `msg_${idx}`,
            role: 'assistant',
            content: [],
            usage: {
              input_tokens: 10,
              output_tokens: 0,
              cache_read_input_tokens: 4,
              cache_creation_input_tokens: 2,
            },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
        { type: 'message_stop' },
      ];
      for (const ev of events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/ai-gateway/claude`,
    bodies,
    headers,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

afterEach(async () => {
  resetBufferedToolInputSessions();
  await Promise.allSettled([
    ...runners.splice(0).map((r) => r.close()),
    ...transports.splice(0).map((c) => c.close()),
    ...pools.splice(0).map((p) => p.close()),
  ]);
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

describe('ClaudeModelTransport prewarmed spare lifecycle and isolation', () => {
  it('takes the prewarmed spare on a matching call (gateway + token rotation) and reports usedSpare', async () => {
    const dir = makeTemp('digger-spare-match-gw-');
    const upstream = await startUpstream((i) => `GW_${i}`);
    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay' });
      const pool = trackPool(new ClaudeSparePool());
      const metrics: ClaudeCallMetrics[] = [];

      const turn1Client = trackTransport(
        new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: upstream.url,
          gatewayToken: 'digger-att-turn-1',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
          tmpRoot: dir,
          sparePool: pool,
          onMetrics: (m) => metrics.push(m),
        }),
      );

      const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
      const turn1 = await collectCompletion(
        turn1Client.stream({
          model: 'sonnet',
          effort: 'low',
          system: 'Be concise.',
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      );
      expect(turn1.text).toBe('GW_0');
      expect(turn1.usage.admission?.usedSpare).toBe(false);
      expect(metrics[0]?.usedSpare).toBe(false);

      const warmed = await warmedPromise;
      expect(warmed.type).toBe('warmed');
      const sparePid = warmed.type === 'warmed' ? warmed.pid : -1;
      expect(isPidAlive(sparePid)).toBe(true);

      // Turn 2 arrives with a fresh per-turn gateway attemptRef on the same pod pool -> takes the spare!
      const turn2Client = trackTransport(
        new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: upstream.url,
          gatewayToken: 'digger-att-turn-2',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
          tmpRoot: dir,
          sparePool: pool,
          onMetrics: (m) => metrics.push(m),
        }),
      );

      const takenPromise = pool.waitForEvent((ev) => ev.type === 'taken');
      const turn2 = await collectCompletion(
        turn2Client.stream({
          model: 'sonnet',
          effort: 'low',
          system: 'Be concise.',
          messages: [
            { role: 'user', content: 'Hello' },
            turn1.message,
            { role: 'user', content: 'Follow up' },
          ],
        }),
      );
      const taken = await takenPromise;
      expect(taken.type === 'taken' ? taken.pid : null).toBe(sparePid);
      expect(turn2.text).toBe('GW_1');
      expect(turn2.usage.admission?.usedSpare).toBe(true);
      expect(metrics[1]?.usedSpare).toBe(true);
      expect(metrics[1]?.childPid).toBe(sparePid);

      // Upstream received Turn 1's token on Call 1 and Turn 2's token on Call 2 — never the placeholder.
      expect(upstream.headers[0]?.authorization).toBe('Bearer digger-att-turn-1');
      expect(upstream.headers[1]?.authorization).toBe('Bearer digger-att-turn-2');
    } finally {
      await upstream.close();
    }
  });

  it('binds subscription credentials via an atomic folder symlink swap without symlinking individual files or touching real login files on cleanup', async () => {
    const dir = makeTemp('digger-spare-match-sub-');
    const realLoginDir = join(dir, 'real-claude-login');
    mkdirSync(realLoginDir, { recursive: true, mode: 0o700 });
    const credsPath = join(realLoginDir, '.credentials.json');
    const credsContent = makeCredsJson('sk-ant-oat01-sub-spare-test');
    writeFileSync(credsPath, credsContent, { mode: 0o600 });

    const upstream = await startUpstream((i) => `SUB_${i}`);
    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', {
        mode: 'relay',
        readCredentialsAtQuery: true,
        refuseSymlinkCredentials: true,
      });
      const store = new ExtraUsageStore();
      const client = trackTransport(
        new ClaudeModelTransport({
          mode: 'subscription',
          claudeConfigDir: realLoginDir,
          upstreamUrl: upstream.url,
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
          tmpRoot: dir,
          extraUsageStore: store,
          usageProbe: async () => ({
            limits: { extra_usage: { is_enabled: false }, limits: [] },
            reason: null,
          }),
        }),
      );
      const pool = client.sparePool as ClaudeSparePool;

      const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
      const turn1 = await collectCompletion(
        client.stream({
          model: 'sonnet',
          system: 'System.',
          messages: [{ role: 'user', content: 'First' }],
        }),
      );
      expect(turn1.text).toBe('SUB_0');
      expect(turn1.usage.admission?.usedSpare).toBe(false);

      const warmed = await warmedPromise;
      expect(warmed.type).toBe('warmed');
      const snap = requireSnap(pool);
      // While idle, CLAUDE_CONFIG_DIR is an owned symlink pointing at an empty 0700 idle folder.
      expect(lstatSync(snap.configDir).isSymbolicLink()).toBe(true);
      expect(realpathSync(snap.configDir)).toBe(realpathSync(snap.idleConfigDir));
      expect(statSync(snap.idleConfigDir).mode & 0o777).toBe(0o700);
      expect(readdirSync(snap.idleConfigDir)).toEqual([]);
      expect(snap.configDir).not.toBe(realLoginDir);
      expect(snap.bound).toBe(false);

      const turn2 = await collectCompletion(
        client.stream({
          model: 'sonnet',
          system: 'System.',
          messages: [{ role: 'user', content: 'First' }, turn1.message, { role: 'user', content: 'Second' }],
        }),
      );
      expect(turn2.text).toBe('SUB_1');
      expect(turn2.usage.admission?.usedSpare).toBe(true);
      expect(upstream.headers[1]?.authorization).toBe('Bearer sk-ant-oat01-sub-spare-test');

      await client.close();
      // Cleanup removed only our symlink and idle folder; the owner's real credentials file is untouched and regular.
      expect(lstatSync(credsPath).isFile()).toBe(true);
      expect(lstatSync(credsPath).isSymbolicLink()).toBe(false);
      expect(readFileSync(credsPath, 'utf8')).toBe(credsContent);
    } finally {
      await upstream.close();
    }
  });

  it('routes atomic credential writes and lock dirs through the swapped symlink into the real login folder', async () => {
    const dir = makeTemp('digger-spare-atomic-write-');
    const realLoginDir = join(dir, 'real-claude-login');
    mkdirSync(realLoginDir, { recursive: true, mode: 0o700 });
    const credsPath = join(realLoginDir, '.credentials.json');
    const initialCreds = makeCredsJson('sk-ant-oat01-initial');
    const rotatedCreds = {
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-rotated',
        refreshToken: 'sk-ant-ort01-rotated-refresh',
        expiresAt: Date.now() + 4 * 3_600_000,
      },
    };
    writeFileSync(credsPath, initialCreds, { mode: 0o600 });

    const upstream = await startUpstream((i) => `ROT_${i}`);
    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', {
        mode: 'relay',
        readCredentialsAtQuery: true,
        refuseSymlinkCredentials: true,
      });
      const client = trackTransport(
        new ClaudeModelTransport({
          mode: 'subscription',
          claudeConfigDir: realLoginDir,
          upstreamUrl: upstream.url,
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
          tmpRoot: dir,
          extraUsageStore: new ExtraUsageStore(),
          usageProbe: async () => ({
            limits: { extra_usage: { is_enabled: false }, limits: [] },
            reason: null,
          }),
        }),
      );
      const pool = client.sparePool as ClaudeSparePool;

      const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
      const turn1 = await collectCompletion(
        client.stream({
          model: 'sonnet',
          system: 'System.',
          messages: [{ role: 'user', content: 'First' }],
        }),
      );
      await warmedPromise;
      const snap = requireSnap(pool);
      const idleDir = snap.idleConfigDir;
      const configLink = snap.configDir;

      // Now configure fake-claude so the bound spare performs an atomic temp+rename write + .storage-write.lock.
      writeFileSync(
        cfg,
        JSON.stringify({
          mode: 'relay',
          readCredentialsAtQuery: true,
          refuseSymlinkCredentials: true,
          atomicWriteCredentialsAtQuery: rotatedCreds,
        }),
        'utf8',
      );

      const turn2 = await collectCompletion(
        client.stream({
          model: 'sonnet',
          system: 'System.',
          messages: [{ role: 'user', content: 'First' }, turn1.message, { role: 'user', content: 'Second' }],
        }),
      );
      expect(turn2.usage.admission?.usedSpare).toBe(true);
      // Wait for fast-return background drain to finish cleanup of the used spare's symlink & idle dir.
      await waitForPathAbsent(dirname(configLink));
      await client.close();

      // The atomic rename landed in realLoginDir as a regular file and survived spare cleanup.
      expect(lstatSync(credsPath).isFile()).toBe(true);
      expect(lstatSync(credsPath).isSymbolicLink()).toBe(false);
      expect(JSON.parse(readFileSync(credsPath, 'utf8'))).toEqual(rotatedCreds);
      expect(existsSync(configLink)).toBe(false);
      expect(existsSync(idleDir)).toBe(false);
      expect(readdirSync(dir).filter((f) => f.startsWith('digger-claude-spare-'))).toEqual([]);
    } finally {
      await upstream.close();
    }
  });

  it('kills the waiting spare and spawns fresh on any spawn-flag, route, or credential mismatch', async () => {
    const dir = makeTemp('digger-spare-mismatch-');
    const cfg = writeFakeConfig(dir, 'cfg.json', { text: 'ok' });
    const pool = trackPool(new ClaudeSparePool());
    const metrics: ClaudeCallMetrics[] = [];

    const makeClient = (
      overrides: {
        mode?: 'subscription' | 'gateway';
        claudeConfigDir?: string;
        gatewayBaseUrl?: string;
      } = {},
    ) =>
      trackTransport(
        overrides.mode === 'gateway'
          ? new ClaudeModelTransport({
              mode: 'gateway',
              gatewayBaseUrl: overrides.gatewayBaseUrl ?? 'http://127.0.0.1:47104/ai-gateway/claude',
              gatewayToken: 'gw-tok',
              command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
              env: { PATH: process.env.PATH, HOME: dir },
              tmpRoot: dir,
              sparePool: pool,
              onMetrics: (m) => metrics.push(m),
            })
          : new ClaudeModelTransport({
              mode: 'subscription',
              claudeConfigDir: overrides.claudeConfigDir ?? join(dir, 'login-a'),
              command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
              env: { PATH: process.env.PATH, HOME: dir },
              tmpRoot: dir,
              sparePool: pool,
              extraUsageStore: new ExtraUsageStore(),
              usageProbe: async () => ({
                limits: { extra_usage: { is_enabled: false }, limits: [] },
                reason: null,
              }),
              onMetrics: (m) => metrics.push(m),
            }),
      );

    const baseReq: ModelRequest = {
      model: 'sonnet',
      effort: 'low',
      system: 'Sys A',
      tools: [{ name: 't1', description: 'Tool 1', inputSchema: { type: 'object', properties: {} } }],
      messages: [{ role: 'user', content: 'Open A' }],
    };

    const loginADir = join(dir, 'login-a');
    mkdirSync(loginADir, { recursive: true });
    writeFileSync(join(loginADir, '.credentials.json'), makeCredsJson('acct-a-v1'), 'utf8');

    const loginBDir = join(dir, 'login-b');
    mkdirSync(loginBDir, { recursive: true });
    writeFileSync(join(loginBDir, '.credentials.json'), makeCredsJson('acct-b-v1'), 'utf8');

    const cases: {
      name: string;
      before?: () => void;
      client?: () => ClaudeModelTransport;
      req: ModelRequest;
    }[] = [
      { name: 'model changed', req: { ...baseReq, model: 'opus' } },
      { name: 'effort changed', req: { ...baseReq, effort: 'high' } },
      { name: 'system prompt changed', req: { ...baseReq, system: 'Sys B' } },
      {
        name: 'tools/settings changed',
        req: {
          ...baseReq,
          tools: [{ name: 't2', description: 'Tool 2', inputSchema: { type: 'object', properties: {} } }],
        },
      },
      { name: 'sessionId changed', req: { ...baseReq, messages: [{ role: 'user', content: 'Open B' }] } },
      {
        name: 'subscription credentials rotated in same dir',
        before: () => {
          writeFileSync(join(loginADir, '.credentials.json'), makeCredsJson('acct-a-v2'), 'utf8');
        },
        req: baseReq,
      },
      {
        name: 'credential dir changed',
        client: () => makeClient({ claudeConfigDir: loginBDir }),
        req: baseReq,
      },
      { name: 'route switched to gateway', client: () => makeClient({ mode: 'gateway' }), req: baseReq },
    ];

    const subClient = makeClient();
    let warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
    await collectCompletion(subClient.stream(baseReq));
    let warmed = await warmedPromise;

    for (const testCase of cases) {
      const oldPid = warmed.type === 'warmed' ? warmed.pid : -1;
      expect(isPidAlive(oldPid)).toBe(true);

      testCase.before?.();
      const mismatchPromise = pool.waitForEvent((ev) => ev.type === 'mismatch');
      warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
      const client = testCase.client ? testCase.client() : subClient;
      const done = await collectCompletion(client.stream(testCase.req));
      const mismatch = await mismatchPromise;

      expect(mismatch.type === 'mismatch' ? mismatch.pid : null, testCase.name).toBe(oldPid);
      expect(isPidAlive(oldPid), `${testCase.name}: old spare killed`).toBe(false);
      expect(done.usage.admission?.usedSpare, `${testCase.name}: spawned fresh`).toBe(false);
      expect(metrics[metrics.length - 1]?.childPid, testCase.name).not.toBe(oldPid);

      warmed = await warmedPromise;
    }
  });

  it('detects a dead spare (after exit and immediately after SIGKILL) and falls back to fresh spawn transparently', async () => {
    const dir = makeTemp('digger-spare-dead-');
    const cfg = writeFakeConfig(dir, 'cfg.json', { text: 'recovered' });
    const client = trackTransport(
      new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
        tmpRoot: dir,
      }),
    );
    const pool = client.sparePool as ClaudeSparePool;
    const req: ModelRequest = {
      model: 'sonnet',
      system: 'Stay alive.',
      messages: [{ role: 'user', content: 'Hi' }],
    };

    // Case 1: Spare dies while idle and pool handles its `exit` event before the next call.
    let warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
    await collectCompletion(client.stream(req));
    let warmed = await warmedPromise;
    const deadPid1 = warmed.type === 'warmed' ? warmed.pid : -1;

    const diedPromise = pool.waitForEvent((ev) => ev.type === 'died');
    process.kill(deadPid1, 'SIGKILL');
    await diedPromise;
    expect(pool.inspect()).toBeNull();

    warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
    const fallback1 = await collectCompletion(client.stream(req));
    expect(fallback1.text).toBe('recovered');
    expect(fallback1.usage.admission?.usedSpare).toBe(false);
    warmed = await warmedPromise;

    // Case 2: Spare is killed synchronously right before `stream()` (before SIGCHLD is delivered).
    const deadPid2 = warmed.type === 'warmed' ? warmed.pid : -1;
    process.kill(deadPid2, 'SIGKILL');
    const fallback2 = await collectCompletion(client.stream(req));
    expect(fallback2.text).toBe('recovered');
    expect(fallback2.usage.admission?.usedSpare).toBe(false);
    expect(isPidAlive(deadPid2)).toBe(false);
  });

  it('Stop/cancel kills the spare’s entire process tree including detached grandchildren', async () => {
    const dir = makeTemp('digger-spare-stop-');
    const pidsFile = join(dir, 'spare-pids.json');
    const cfg = writeFakeConfig(dir, 'cfg.json', {
      spawnGrandchildren: true,
      pidsFile,
      waitForPidsFile: true,
      text: 'ok',
    });

    const client = trackTransport(
      new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
        tmpRoot: dir,
      }),
    );
    const pool = client.sparePool as ClaudeSparePool;

    const req: ModelRequest = {
      model: 'sonnet',
      messages: [{ role: 'user', content: 'start' }],
    };
    const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
    await collectCompletion(client.stream(req));
    const warmed = await warmedPromise;
    const sparePid = warmed.type === 'warmed' ? warmed.pid : -1;

    // Wait specifically for the idle spare itself to publish its own parent/child/grandchild tree.
    const pids = await waitForJsonFile<{ parent: number; child: number; grandchild: number }>(
      pidsFile,
      (v) => v.parent === sparePid,
    );
    expect(pids.parent).toBe(sparePid);
    expect(pids.child).not.toBe(sparePid);
    expect(pids.grandchild).not.toBe(pids.child);
    expect(isPidAlive(sparePid)).toBe(true);
    expect(isPidAlive(pids.child)).toBe(true);
    expect(isPidAlive(pids.grandchild)).toBe(true);

    // Pressing Stop (`AbortSignal` on stream) kills the idle spare and its entire tree before returning.
    const ac = new AbortController();
    ac.abort('stop pressed');
    await expect(collectCompletion(client.stream({ ...req, signal: ac.signal }))).rejects.toMatchObject({
      code: 'cancelled',
    });

    expect(isPidAlive(sparePid)).toBe(false);
    expect(isPidAlive(pids.child)).toBe(false);
    expect(isPidAlive(pids.grandchild)).toBe(false);
    expect(liveTreePids(sparePid).filter((p) => p !== process.pid)).toEqual([]);
    expect(pool.inspect()).toBeNull();
  });

  it('shutdown leaves zero spare processes and cleans up all staging directories', async () => {
    const dir = makeTemp('digger-spare-shutdown-');
    const pidsFile = join(dir, 'shutdown-pids.json');
    const cfg = writeFakeConfig(dir, 'cfg.json', {
      spawnGrandchildren: true,
      pidsFile,
      waitForPidsFile: true,
      text: 'ok',
    });
    const pool = trackPool(new ClaudeSparePool());
    const client = trackTransport(
      new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
        tmpRoot: dir,
        sparePool: pool,
      }),
    );

    const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
    await collectCompletion(client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }));
    const warmed = await warmedPromise;
    const sparePid = warmed.type === 'warmed' ? warmed.pid : -1;
    const snap = requireSnap(pool);
    expect(isPidAlive(sparePid)).toBe(true);

    await pool.close();

    expect(pool.closed).toBe(true);
    expect(pool.inspect()).toBeNull();
    expect(isPidAlive(sparePid)).toBe(false);
    expect(liveTreePids(sparePid).filter((p) => p !== process.pid)).toEqual([]);
    expect(existsSync(snap.configDir)).toBe(false);
    expect(readdirSync(dir).filter((f) => f.startsWith('digger-claude-spare-'))).toEqual([]);
  });

  it('holds zero credentials in the idle spare’s env and config dir, and refuses unbound relay requests', async () => {
    const dir = makeTemp('digger-spare-nologin-');
    const personalLogin = join(dir, 'personal-claude');
    mkdirSync(personalLogin, { recursive: true, mode: 0o700 });
    writeFileSync(join(personalLogin, '.credentials.json'), makeCredsJson('sk-ant-oat01-SECRET-NEVER-IDLE'), {
      mode: 0o600,
    });

    const upstream = await startUpstream(() => 'ok');
    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay' });

      // 1. Gateway mode idle spare: placeholder token only, empty staging dir, unbound relay refuses POST.
      const gwClient = trackTransport(
        new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: upstream.url,
          gatewayToken: 'real-secret-gateway-token',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            CLAUDE_CONFIG_DIR: personalLogin,
            ANTHROPIC_API_KEY: 'sk-ant-api-secret',
            CLAUDE_CODE_OAUTH_TOKEN: 'oauth-secret',
            WHOMBAT_MCP_TOKEN: 'mcp-secret',
            WHOMBAT_VAULT_MCP_FOO: 'vault-secret',
          },
          tmpRoot: dir,
        }),
      );
      const gwPool = gwClient.sparePool as ClaudeSparePool;
      const gwWarmedPromise = gwPool.waitForEvent((ev) => ev.type === 'warmed');
      await collectCompletion(
        gwClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'gw' }] }),
      );
      await gwWarmedPromise;

      const gwSnap = requireSnap(gwPool);
      expect(gwSnap.bound).toBe(false);
      expect(gwSnap.configDir).not.toBe(personalLogin);
      expect(readdirSync(gwSnap.configDir)).toEqual([]);
      expect(gwSnap.env.ANTHROPIC_AUTH_TOKEN).toBe(SPARE_PLACEHOLDER_TOKEN);
      expect(gwSnap.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(gwSnap.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      expect(gwSnap.env.WHOMBAT_MCP_TOKEN).toBeUndefined();
      expect(gwSnap.env.WHOMBAT_VAULT_MCP_FOO).toBeUndefined();

      const gwProcEnv = readProcEnviron(gwSnap.pid);
      if (gwProcEnv) {
        expect(gwProcEnv.ANTHROPIC_AUTH_TOKEN).toBe(SPARE_PLACEHOLDER_TOKEN);
        expect(gwProcEnv.CLAUDE_CONFIG_DIR).toBe(gwSnap.configDir);
        expect(gwProcEnv.ANTHROPIC_API_KEY).toBeUndefined();
        expect(gwProcEnv.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        expect(gwProcEnv.WHOMBAT_MCP_TOKEN).toBeUndefined();
        expect(JSON.stringify(gwProcEnv)).not.toContain('real-secret-gateway-token');
        expect(JSON.stringify(gwProcEnv)).not.toContain('sk-ant-oat01-SECRET-NEVER-IDLE');
      }

      // Direct POST to the idle spare's unbound relay fails closed (503) without contacting upstream.
      const beforeUnboundHits = upstream.bodies.length;
      const unboundRes = await fetch(`${gwSnap.relayUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(unboundRes.status).toBe(503);
      expect(await unboundRes.text()).toContain('DIGGER_SPARE_UNBOUND');
      expect(upstream.bodies.length).toBe(beforeUnboundHits);
      await gwClient.close();

      // 2. Subscription mode idle spare: zero tokens in env, empty staging dir, no symlinks to personalLogin.
      const subClient = trackTransport(
        new ClaudeModelTransport({
          mode: 'subscription',
          claudeConfigDir: personalLogin,
          upstreamUrl: upstream.url,
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            ANTHROPIC_API_KEY: 'sk-ant-api-secret',
            WHOMBAT_MCP_TOKEN: 'mcp-secret',
          },
          tmpRoot: dir,
          extraUsageStore: new ExtraUsageStore(),
          usageProbe: async () => ({
            limits: { extra_usage: { is_enabled: false }, limits: [] },
            reason: null,
          }),
        }),
      );
      const subPool = subClient.sparePool as ClaudeSparePool;
      const subWarmedPromise = subPool.waitForEvent((ev) => ev.type === 'warmed');
      await collectCompletion(
        subClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'sub' }] }),
      );
      await subWarmedPromise;

      const subSnap = requireSnap(subPool);
      expect(subSnap.bound).toBe(false);
      expect(subSnap.configDir).not.toBe(personalLogin);
      expect(lstatSync(subSnap.configDir).isSymbolicLink()).toBe(true);
      expect(realpathSync(subSnap.configDir)).toBe(realpathSync(subSnap.idleConfigDir));
      expect(statSync(subSnap.idleConfigDir).mode & 0o777).toBe(0o700);
      expect(readdirSync(subSnap.configDir)).toEqual([]);
      expect(subSnap.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
      expect(subSnap.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(subSnap.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      expect(subSnap.env.WHOMBAT_MCP_TOKEN).toBeUndefined();

      const subProcEnv = readProcEnviron(subSnap.pid);
      if (subProcEnv) {
        expect(subProcEnv.CLAUDE_CONFIG_DIR).toBe(subSnap.configDir);
        expect(subProcEnv.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
        expect(subProcEnv.ANTHROPIC_API_KEY).toBeUndefined();
        expect(subProcEnv.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
        expect(JSON.stringify(subProcEnv)).not.toContain('sk-ant-oat01-SECRET-NEVER-IDLE');
      }

      await subClient.close();
      expect(() => lstatSync(subSnap.configDir)).toThrow();
      expect(existsSync(subSnap.idleConfigDir)).toBe(false);
      expect(existsSync(join(personalLogin, '.credentials.json'))).toBe(true);

      // 3. AdmissionRelay with overrideAuthToken returning null fails closed with 401 (never forwards placeholder).
      const emptyTokenRelay = await AdmissionRelay.start({
        upstreamUrl: upstream.url,
        timeoutMs: 5000,
        unbound: true,
      });
      try {
        emptyTokenRelay.bind({
          timeoutMs: 5000,
          overrideAuthToken: () => null,
        });
        const hitsBefore = upstream.bodies.length;
        const noTokRes = await fetch(`${emptyTokenRelay.url}/v1/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${SPARE_PLACEHOLDER_TOKEN}`,
          },
          body: '{}',
        });
        expect(noTokRes.status).toBe(401);
        expect(await noTokRes.text()).toContain('DIGGER_SPARE_NO_TOKEN');
        expect(upstream.bodies.length).toBe(hitsBefore);
      } finally {
        await emptyTokenRelay.close();
      }
    } finally {
      await upstream.close();
    }
  });

  it('never binds or uses the idle spare when the fail-closed extra-usage check refuses', async () => {
    const dir = makeTemp('digger-spare-extra-usage-');
    const realLoginDir = join(dir, 'login');
    mkdirSync(realLoginDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(realLoginDir, '.credentials.json'), makeCredsJson('sk-ant-oat01-never-bound'), {
      mode: 0o600,
    });

    const upstream = await startUpstream(() => 'ok');
    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay', readCredentialsAtQuery: true });
      let nowMs = Date.parse('2026-11-30T10:00:00Z');
      let probeMode: 'ok' | 'unknown' | 'spilling' = 'ok';
      const resetIso = '2026-11-30T15:00:00Z';

      const client = trackTransport(
        new ClaudeModelTransport({
          mode: 'subscription',
          claudeConfigDir: realLoginDir,
          upstreamUrl: upstream.url,
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
          tmpRoot: dir,
          extraUsageStore: new ExtraUsageStore({ now: () => nowMs }),
          usageProbe: async () => {
            if (probeMode === 'ok') {
              return { limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null };
            }
            if (probeMode === 'unknown') {
              return { limits: null, reason: 'billing probe unavailable' };
            }
            return {
              limits: {
                extra_usage: { is_enabled: true },
                limits: [{ kind: 'session', percent: 100, resets_at: resetIso }],
              },
              reason: null,
            };
          },
        }),
      );
      const pool = client.sparePool as ClaudeSparePool;

      const req: ModelRequest = {
        model: 'sonnet',
        system: 'Be brief.',
        messages: [{ role: 'user', content: 'Hello' }],
      };

      const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
      await collectCompletion(client.stream(req));
      await warmedPromise;

      const snapBefore = requireSnap(pool);
      expect(readdirSync(snapBefore.configDir)).toEqual([]);
      expect(realpathSync(snapBefore.configDir)).toBe(realpathSync(snapBefore.idleConfigDir));
      expect(snapBefore.bound).toBe(false);
      expect(upstream.bodies).toHaveLength(1);

      // Advance past 15-minute recheck window and refuse on unknown billing.
      nowMs += RECHECK_MS + 1;
      probeMode = 'unknown';
      await expect(collectCompletion(client.stream(req))).rejects.toMatchObject({
        code: 'extra_usage_unknown',
      });

      // Spare was NEVER taken, NEVER bound, symlink STILL points at idle dir, zero upstream calls.
      const snapAfterUnknown = pool.inspect();
      expect(snapAfterUnknown?.pid).toBe(snapBefore.pid);
      expect(snapAfterUnknown?.bound).toBe(false);
      expect(realpathSync(snapBefore.configDir)).toBe(realpathSync(snapBefore.idleConfigDir));
      expect(readdirSync(snapBefore.configDir)).toEqual([]);
      expect(upstream.bodies).toHaveLength(1);

      // Now refuse on spilling paid extra usage.
      probeMode = 'spilling';
      await expect(collectCompletion(client.stream(req))).rejects.toMatchObject({
        code: 'extra_usage_blocked',
        credentialState: 'quota_exhausted',
        credentialUntil: resetIso,
      });

      const snapAfterSpilling = pool.inspect();
      expect(snapAfterSpilling?.pid).toBe(snapBefore.pid);
      expect(snapAfterSpilling?.bound).toBe(false);
      expect(realpathSync(snapBefore.configDir)).toBe(realpathSync(snapBefore.idleConfigDir));
      expect(readdirSync(snapBefore.configDir)).toEqual([]);
      expect(upstream.bodies).toHaveLength(1);
    } finally {
      await upstream.close();
    }
  });

  it('refuses own-plan spares and spawns fresh when expiresAt is within 30 minutes, missing, or unreadable', async () => {
    const dir = makeTemp('digger-spare-expiry-margin-');
    const loginDir = join(dir, 'login');
    mkdirSync(loginDir, { recursive: true, mode: 0o700 });
    const credsPath = join(loginDir, '.credentials.json');

    let nowMs = Date.parse('2026-11-30T12:00:00Z');
    const margin = SUBSCRIPTION_SPARE_EXPIRY_MARGIN_MS;
    expect(margin).toBe(30 * 60_000);

    // Direct helper boundary checks.
    expect(hasSubscriptionSpareExpiryMargin(null, nowMs)).toBe(false);
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);

    writeFileSync(credsPath, makeCredsJson('tok', nowMs + margin + 1), { mode: 0o600 });
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(true);

    writeFileSync(credsPath, makeCredsJson('tok', nowMs + margin), { mode: 0o600 });
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);

    writeFileSync(credsPath, makeCredsJson('tok', nowMs + margin - 60_000), { mode: 0o600 });
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);

    writeFileSync(credsPath, makeCredsJson('tok', nowMs - 1000), { mode: 0o600 });
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);

    writeFileSync(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'tok' } }), { mode: 0o600 });
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);

    writeFileSync(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: 'later' } }), {
      mode: 0o600,
    });
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);

    writeFileSync(credsPath, '{not-json', { mode: 0o600 });
    expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);

    if (process.getuid?.() !== 0) {
      writeFileSync(credsPath, makeCredsJson('tok', nowMs + 2 * 3_600_000), { mode: 0o600 });
      chmodSync(credsPath, 0o000);
      try {
        expect(hasSubscriptionSpareExpiryMargin(loginDir, nowMs)).toBe(false);
      } finally {
        chmodSync(credsPath, 0o600);
      }
    }

    // End-to-end with ClaudeModelTransport: warm when >30 min left, then advance clock inside margin -> kill & spawn fresh.
    const upstream = await startUpstream((i) => `EXP_${i}`);
    try {
      writeFileSync(credsPath, makeCredsJson('sk-ant-oat01-expiring', nowMs + 45 * 60_000), { mode: 0o600 });
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay', readCredentialsAtQuery: true });
      const pool = trackPool(new ClaudeSparePool({ now: () => nowMs }));
      const metrics: ClaudeCallMetrics[] = [];
      const client = trackTransport(
        new ClaudeModelTransport({
          mode: 'subscription',
          claudeConfigDir: loginDir,
          upstreamUrl: upstream.url,
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
          tmpRoot: dir,
          sparePool: pool,
          extraUsageStore: new ExtraUsageStore({ now: () => nowMs }),
          usageProbe: async () => ({
            limits: { extra_usage: { is_enabled: false }, limits: [] },
            reason: null,
          }),
          onMetrics: (m) => metrics.push(m),
        }),
      );

      const req: ModelRequest = {
        model: 'sonnet',
        system: 'Margin test.',
        messages: [{ role: 'user', content: 'Hello' }],
      };

      // Turn 1: 45 min remaining (> 30 min) -> fresh spawn, warms spare.
      const warmed1Promise = pool.waitForEvent((ev) => ev.type === 'warmed');
      const t1 = await collectCompletion(client.stream(req));
      expect(t1.usage.admission?.usedSpare).toBe(false);
      const warmed1 = await warmed1Promise;
      const sparePid1 = warmed1.type === 'warmed' ? warmed1.pid : -1;
      expect(isPidAlive(sparePid1)).toBe(true);

      // Advance clock by 20 min (now 25 min remaining <= 30 min); file bytes unchanged so credentialDigest matches!
      nowMs += 20 * 60_000;
      const discardedNear = pool.waitForEvent((ev) => ev.type === 'discarded');
      const t2 = await collectCompletion(client.stream(req));
      const evNear = await discardedNear;
      expect(evNear.type === 'discarded' ? evNear.reason : null).toBe('token_near_expiry');
      expect(evNear.type === 'discarded' ? evNear.pid : null).toBe(sparePid1);
      expect(isPidAlive(sparePid1)).toBe(false);
      expect(t2.usage.admission?.usedSpare).toBe(false);
      expect(metrics[1]?.usedSpare).toBe(false);
      expect(metrics[1]?.childPid).not.toBe(sparePid1);
      // Still within 30-min margin -> no useless spare warmed.
      expect(pool.inspect()).toBeNull();

      // Token renewed far into the future -> Turn 3 warms a spare again.
      writeFileSync(credsPath, makeCredsJson('sk-ant-oat01-renewed', nowMs + 3 * 3_600_000), { mode: 0o600 });
      const warmed3Promise = pool.waitForEvent((ev) => ev.type === 'warmed');
      await collectCompletion(client.stream(req));
      const warmed3 = await warmed3Promise;
      const sparePid3 = warmed3.type === 'warmed' ? warmed3.pid : -1;
      expect(isPidAlive(sparePid3)).toBe(true);

      // Missing expiresAt field -> kills waiting spare and spawns fresh.
      writeFileSync(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'sk-ant-oat01-no-exp' } }), {
        mode: 0o600,
      });
      const discardedMissing = pool.waitForEvent((ev) => ev.type === 'discarded');
      const t4 = await collectCompletion(client.stream(req));
      const evMissing = await discardedMissing;
      expect(evMissing.type === 'discarded' ? evMissing.reason : null).toBe('token_near_expiry');
      expect(evMissing.type === 'discarded' ? evMissing.pid : null).toBe(sparePid3);
      expect(isPidAlive(sparePid3)).toBe(false);
      expect(t4.usage.admission?.usedSpare).toBe(false);
      expect(pool.inspect()).toBeNull();

      // Re-warm with valid token, then make credentials unreadable/corrupt -> kills waiting spare and spawns fresh.
      writeFileSync(credsPath, makeCredsJson('sk-ant-oat01-renewed-2', nowMs + 3 * 3_600_000), {
        mode: 0o600,
      });
      const warmed5Promise = pool.waitForEvent((ev) => ev.type === 'warmed');
      await collectCompletion(client.stream(req));
      const warmed5 = await warmed5Promise;
      const sparePid5 = warmed5.type === 'warmed' ? warmed5.pid : -1;
      expect(isPidAlive(sparePid5)).toBe(true);

      writeFileSync(credsPath, '{corrupt', { mode: 0o600 });
      const discardedCorrupt = pool.waitForEvent((ev) => ev.type === 'discarded');
      const t6 = await collectCompletion(client.stream(req));
      const evCorrupt = await discardedCorrupt;
      expect(evCorrupt.type === 'discarded' ? evCorrupt.reason : null).toBe('token_near_expiry');
      expect(evCorrupt.type === 'discarded' ? evCorrupt.pid : null).toBe(sparePid5);
      expect(isPidAlive(sparePid5)).toBe(false);
      expect(t6.usage.admission?.usedSpare).toBe(false);
      expect(pool.inspect()).toBeNull();
    } finally {
      await upstream.close();
    }
  });

  it('kills an idle spare once its bounded idle timeout expires', async () => {
    const dir = makeTemp('digger-spare-idle-');
    const cfg = writeFakeConfig(dir, 'cfg.json', { text: 'ok' });
    const client = trackTransport(
      new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
        tmpRoot: dir,
        spareIdleMs: 60,
      }),
    );
    const pool = client.sparePool as ClaudeSparePool;

    const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed');
    const expiredPromise = pool.waitForEvent((ev) => ev.type === 'expired');
    await collectCompletion(client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }));
    const warmed = await warmedPromise;
    const sparePid = warmed.type === 'warmed' ? warmed.pid : -1;
    const configDir = warmed.type === 'warmed' ? warmed.configDir : '';

    const expired = await expiredPromise;
    expect(expired.type === 'expired' ? expired.pid : null).toBe(sparePid);
    expect(isPidAlive(sparePid)).toBe(false);
    expect(existsSync(configDir)).toBe(false);
    expect(pool.inspect()).toBeNull();
  });

  it('can be switched off via option or WHOMBAT_DIGGER_CLAUDE_SPARE env flag', async () => {
    expect(isClaudeSpareEnabled(undefined, {})).toBe(true);
    expect(isClaudeSpareEnabled(undefined, { [CLAUDE_SPARE_ENV]: '1' })).toBe(true);
    expect(isClaudeSpareEnabled(undefined, { [CLAUDE_SPARE_ENV]: '0' })).toBe(false);
    expect(isClaudeSpareEnabled(undefined, { [CLAUDE_SPARE_ENV]: 'false' })).toBe(false);
    expect(isClaudeSpareEnabled(undefined, { [CLAUDE_SPARE_ENV]: 'OFF' })).toBe(false);
    expect(isClaudeSpareEnabled(true, { [CLAUDE_SPARE_ENV]: '0' })).toBe(true);
    expect(isClaudeSpareEnabled(false, { [CLAUDE_SPARE_ENV]: '1' })).toBe(false);

    const dir = makeTemp('digger-spare-off-');
    const cfg = writeFakeConfig(dir, 'cfg.json', { text: 'fresh-only' });
    const req: ModelRequest = { model: 'sonnet', messages: [{ role: 'user', content: 'same' }] };

    const envOffClient = trackTransport(
      new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir, [CLAUDE_SPARE_ENV]: '0' },
        tmpRoot: dir,
      }),
    );
    expect(envOffClient.sparePool).toBeNull();
    const r1 = await collectCompletion(envOffClient.stream(req));
    const r2 = await collectCompletion(envOffClient.stream(req));
    expect(r1.usage.admission?.usedSpare).toBe(false);
    expect(r2.usage.admission?.usedSpare).toBe(false);
    expect(readdirSync(dir).filter((f) => f.startsWith('digger-claude-spare-'))).toEqual([]);
  });

  it('DiggerTurnRunner shares one spare across owner Claude turns, drops it on route change/Stop/forget/shutdown, and never shares across profiles', async () => {
    const dir = makeTemp('digger-spare-runner-');
    const ownerProfile = join(dir, 'profiles', 'person');
    const outsiderProfile = join(dir, 'profiles', '_feedback');
    const cwd = join(dir, 'work');
    mkdirSync(ownerProfile, { recursive: true });
    mkdirSync(outsiderProfile, { recursive: true });
    mkdirSync(cwd, { recursive: true });

    const upstream = await startUpstream((i) => `TURN_${i}`);
    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay' });
      const runner = trackRunner(
        new DiggerTurnRunner({
          profileDir: ownerProfile,
          env: { PATH: process.env.PATH, HOME: dir },
          allowScriptedFake: true,
          connectMcp: async () => ({
            serverName: 'whombat',
            url: 'http://127.0.0.1:1/mcp',
            closed: false,
            servedTools: [],
            call: async () => ({ ok: true, isError: false, text: '' }),
            close: async () => {},
          }),
          resolveTransport: (ctx) => {
            if (ctx.route.kind !== 'gateway') return null;
            return new ClaudeModelTransport({
              mode: 'gateway',
              gatewayBaseUrl: upstream.url,
              gatewayToken: ctx.route.credentialRef,
              command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
              env: { PATH: process.env.PATH, HOME: dir },
              tmpRoot: dir,
              spare: ctx.claudeSpare,
              sparePool: ctx.claudeSparePool,
            });
          },
        }),
      );

      const makeStart = (overrides: Partial<DiggerTurnStart> = {}): DiggerTurnStart => ({
        type: 'turn.start',
        dispatchId: 'dsp_1',
        attempt: 1,
        prompt: 'Hi Dusty',
        attachments: [],
        model: 'sonnet',
        effort: 'low',
        cwd,
        sandbox: 'read-only',
        network: false,
        mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok' },
        policy: { rules: [], default: 'allow' },
        persona: { soul: 'Dusty', whombat: 'Helpful' },
        disabledSkills: [],
        disabledToolsets: ['memory', 'skills', 'todo'],
        replyOnly: true,
        route: {
          kind: 'gateway',
          stage: 'parity',
          provider: 'claude',
          name: 'Fusebox',
          baseUrl: upstream.url,
          home: join(dir, 'gw-home'),
          credentialRef: 'digger-att-1',
        },
        ...overrides,
      });

      const runOne = async (start: DiggerTurnStart, signal = new AbortController().signal) => {
        const events: DiggerTurnEvent[] = [];
        const res = await runner.run(start, {
          sessions: new WarmSessionStore(),
          signal,
          emit: (ev) => events.push(ev),
          steered: () => {},
          onSteer: () => () => {},
          ask: async () => ({ allow: false, reason: 'no' }),
        });
        return { res, events };
      };

      // Turn 1: fresh spawn -> warms owner's pod spare -> emits timing with usedSpare: false.
      const warmed1Promise = runner.claudeSparePool.waitForEvent((ev) => ev.type === 'warmed');
      const t1 = await runOne(makeStart({ dispatchId: 'dsp_1' }));
      expect(t1.res.stopReason).toBe('end_turn');
      const sessionId = t1.events.find((e) => e.type === 'session')?.sessionId;
      expect(sessionId).toBeTruthy();
      const t1Timing = t1.events.find((e) => e.type === 'timing' && e.phase === 'model_response');
      expect(t1Timing?.type === 'timing' ? t1Timing.usedSpare : undefined).toBe(false);
      const warmed1 = await warmed1Promise;
      const sparePid1 = warmed1.type === 'warmed' ? warmed1.pid : -1;
      expect(isPidAlive(sparePid1)).toBe(true);

      // Outsider turn in another profile never touches or takes the owner's spare!
      const outTurn = await runOne(
        makeStart({
          dispatchId: 'dsp_out',
          outside: true,
          profileDir: outsiderProfile,
          route: {
            kind: 'gateway',
            stage: 'parity',
            provider: 'claude',
            name: 'Fusebox',
            baseUrl: upstream.url,
            home: join(dir, 'gw-home'),
            credentialRef: 'digger-att-out',
          },
        }),
      );
      expect(outTurn.res.stopReason).toBe('end_turn');
      const outTiming = outTurn.events.find((e) => e.type === 'timing' && e.phase === 'model_response');
      expect(outTiming?.type === 'timing' ? outTiming.usedSpare : undefined).toBe(false);
      // Owner's spare is still alive and untouched!
      expect(runner.claudeSparePool.inspect()?.pid).toBe(sparePid1);

      // Turn 2 (owner resuming same session, new gateway attemptRef): takes the owner's spare!
      const warmed2Promise = runner.claudeSparePool.waitForEvent((ev) => ev.type === 'warmed');
      const t2 = await runOne(
        makeStart({
          dispatchId: 'dsp_2',
          resumeSessionId: sessionId,
          prompt: 'Follow up',
          route: {
            kind: 'gateway',
            stage: 'parity',
            provider: 'claude',
            name: 'Fusebox',
            baseUrl: upstream.url,
            home: join(dir, 'gw-home'),
            credentialRef: 'digger-att-2',
          },
        }),
      );
      expect(t2.res.stopReason).toBe('end_turn');
      const t2Timing = t2.events.find((e) => e.type === 'timing' && e.phase === 'model_response');
      expect(t2Timing?.type === 'timing' ? t2Timing.usedSpare : undefined).toBe(true);
      const warmed2 = await warmed2Promise;
      const sparePid2 = warmed2.type === 'warmed' ? warmed2.pid : -1;
      expect(isPidAlive(sparePid2)).toBe(true);

      // Switching to a non-Claude route (scripted fake) kills the waiting Claude spare immediately.
      const t3 = await runOne(
        makeStart({
          dispatchId: 'dsp_3',
          route: { kind: 'none', stage: 'parity', provider: 'claude' },
        }),
      );
      expect(t3.res.stopReason).toBe('end_turn');
      expect(isPidAlive(sparePid2)).toBe(false);
      expect(runner.claudeSparePool.inspect()).toBeNull();

      // Re-warm on Turn 4, then verify `forgetSession` kills the spare cleanly.
      const warmed4Promise = runner.claudeSparePool.waitForEvent((ev) => ev.type === 'warmed');
      await runOne(makeStart({ dispatchId: 'dsp_4', resumeSessionId: sessionId, prompt: 'Again' }));
      const warmed4 = await warmed4Promise;
      const sparePid4 = warmed4.type === 'warmed' ? warmed4.pid : -1;
      expect(isPidAlive(sparePid4)).toBe(true);

      await runner.forgetSession(sessionId as string);
      expect(isPidAlive(sparePid4)).toBe(false);
      expect(runner.claudeSparePool.inspect()).toBeNull();

      // Re-warm on Turn 5, then verify Stop on a new turn cancels and kills the spare cleanly.
      const warmed5Promise = runner.claudeSparePool.waitForEvent((ev) => ev.type === 'warmed');
      await runOne(makeStart({ dispatchId: 'dsp_5', prompt: 'Fresh session' }));
      const warmed5 = await warmed5Promise;
      const sparePid5 = warmed5.type === 'warmed' ? warmed5.pid : -1;
      expect(isPidAlive(sparePid5)).toBe(true);

      const stopAc = new AbortController();
      stopAc.abort('stop pressed');
      const cancelled = await runOne(makeStart({ dispatchId: 'dsp_6', prompt: 'Cancelled' }), stopAc.signal);
      expect(cancelled.res.stopReason).toBe('cancelled');
      expect(isPidAlive(sparePid5)).toBe(false);
      expect(runner.claudeSparePool.inspect()).toBeNull();

      // Re-warm on Turn 7, then verify `runner.close()` kills the spare cleanly on engine shutdown.
      const warmed7Promise = runner.claudeSparePool.waitForEvent((ev) => ev.type === 'warmed');
      await runOne(makeStart({ dispatchId: 'dsp_7', prompt: 'Before shutdown' }));
      const warmed7 = await warmed7Promise;
      const sparePid7 = warmed7.type === 'warmed' ? warmed7.pid : -1;
      expect(isPidAlive(sparePid7)).toBe(true);

      await runner.close();
      expect(isPidAlive(sparePid7)).toBe(false);
      expect(runner.claudeSparePool.closed).toBe(true);
    } finally {
      await upstream.close();
    }
  });
});
