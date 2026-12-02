/**
 * Phase 2 soak tests for Digger:
 * 1. Long session (hundreds of turns with compaction, engine restart & disk resume, bounded memory &
 *    log size, warm and disk resume latency asserted under the plan aims with headroom).
 * 2. Cancel and steer under load (Stop at every phase: pre-model, mid-stream with real child +
 *    detached grandchild, mid-tool with real Bash + detached grandchild, during write recording and
 *    during write execution; zero lingering PIDs, valid JSONL session lines, accurate write records;
 *    burst steering under load).
 * 4. 429 and 529 from the model (Claude client single-admission retry limits with zero duplication,
 *    Fusebox pool 429, unified-reset 429, transient 429 with Retry-After, 529 overloaded, loop
 *    exponential backoff & retry limits with injected clock/sleep, honest failure codes).
 * 5. Concurrent turns (up to 4) on one DiggerServer + DiggerTurnRunner with zero cross-talk of
 *    sessions, MCP bearer tokens, steers, cancels, or keyed asks.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { chmod } from 'node:fs/promises';
import http, { type IncomingMessage } from 'node:http';
import { type AddressInfo, connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DIGGER_PROTOCOL_VERSION,
  type DiggerClientMessage,
  type DiggerServerMessage,
  type DiggerTurnStart,
  isDiggerSessionId,
  parseDiggerServerLine,
} from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyTurnFailure, claudePlanResetAt, gatewayRoomAt } from '../../agent-runtime/src/failures.js';
import { ClaudeModelTransport, ExtraUsageStore, isPidAlive } from './claude/index.js';
import { compactIfNeeded } from './compress/compact.js';
import { attachLineReader, writeDiggerMessage } from './framing.js';
import { LoopMessageQueue, type LoopTool, type LoopTurnEvent, runDiggerLoop } from './loop/index.js';
import {
  collectCompletion,
  FakeModelTransport,
  fakeErrorReply,
  fakeTextReply,
  fakeToolCallReply,
  type ModelEvent,
  type ModelRequest,
  type ModelTransport,
} from './model/index.js';
import { DiggerServer } from './server.js';
import { SessionStore, sessionFilePath } from './session/index.js';
import { adaptRegistryToLoopTools, createWriteRecorderBridge } from './tool-adapter.js';
import {
  COMMANDS_LAUNCHER_ENV,
  COMMANDS_NODE_ENV,
  createCommandTool,
  createTurnAsker,
  createTurnRegistry,
  type DiggerTool,
  makeToolResult,
} from './tools/index.js';
import { DiggerTurnRunner } from './turn-runner.js';
import { mapModelErrorInfo } from './usage/index.js';
import { UNCERTAIN_WRITE_ERROR_CODE, WriteRecordStore } from './writes/index.js';

const FAKE_CLAUDE = fileURLToPath(new URL('./claude/testing/fake-claude.mjs', import.meta.url));

const tempDirs: string[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function assertValidJsonlFile(filePath: string): Record<string, unknown>[] {
  const raw = readFileSync(filePath, 'utf8');
  expect(raw.endsWith('\n')).toBe(true);
  const lines = raw.split('\n').filter((line) => line.length > 0);
  expect(lines.length).toBeGreaterThan(0);
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function waitForFileContent(filePath: string, timeoutMs = 5000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const text = readFileSync(filePath, 'utf8').trim();
      if (text.length > 0) return text;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

interface UpstreamReply {
  status: number;
  headers?: Record<string, string>;
  rawBody?: string;
}

async function startUpstream(
  handler: (body: Record<string, unknown>, req: http.IncomingMessage, index: number) => UpstreamReply,
): Promise<{
  url: string;
  bodies: Record<string, unknown>[];
  close(): Promise<void>;
}> {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const idx = bodies.length;
      const parsed = chunks.length
        ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
        : {};
      bodies.push(parsed);
      const reply = handler(parsed, req, idx);
      res.writeHead(reply.status, { 'Content-Type': 'application/json', ...(reply.headers ?? {}) });
      res.end(reply.rawBody ?? '');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/ai-gateway/claude`,
    bodies,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class SocketTestClient {
  readonly socket: Socket;
  readonly received: DiggerServerMessage[] = [];
  readonly #waiters: (() => void)[] = [];
  closed = false;

  constructor(socketPath: string) {
    this.socket = connect(socketPath);
    this.socket.on('error', () => {});
    attachLineReader(this.socket, {
      onLine: (line) => {
        const parsed = parseDiggerServerLine(line);
        if (parsed.ok) this.received.push(parsed.message);
        for (const wake of this.#waiters.splice(0)) wake();
      },
      onOversized: () => this.socket.destroy(),
      onClose: () => {
        this.closed = true;
        for (const wake of this.#waiters.splice(0)) wake();
      },
    });
  }

  send(msg: DiggerClientMessage): void {
    writeDiggerMessage(this.socket, msg);
  }

  async waitFor(
    predicate: (msgs: DiggerServerMessage[]) => boolean,
    timeoutMs = 5_000,
  ): Promise<DiggerServerMessage[]> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate(this.received)) {
      if (this.closed)
        throw new Error(`socket closed while waiting; received=${JSON.stringify(this.received)}`);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting; received=${JSON.stringify(this.received)}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(left, 50));
        t.unref?.();
        this.#waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    return this.received;
  }

  async handshake(): Promise<void> {
    this.send({ type: 'hello', v: DIGGER_PROTOCOL_VERSION });
    await this.waitFor((m) => m.some((x) => x.type === 'ready'));
  }

  close(): void {
    this.socket.destroy();
  }
}

async function startSimpleMcpServer(name: string): Promise<{
  url: string;
  calls: { tool: string; token: string; args: Record<string, unknown> }[];
  close(): Promise<void>;
}> {
  const calls: { tool: string; token: string; args: Record<string, unknown> }[] = [];
  const server = http.createServer(async (req: IncomingMessage, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const rpc = chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      : {};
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
        serverInfo: { name, version: '1.0.0' },
      });
      return;
    }
    if (method === 'notifications/initialized') {
      res.writeHead(202).end();
      return;
    }
    if (method === 'tools/list') {
      reply({
        tools: [
          {
            name: 'check_item',
            description: 'Read an item status.',
            inputSchema: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] },
            annotations: { readOnlyHint: true },
          },
        ],
      });
      return;
    }
    if (method === 'tools/call') {
      const params = (rpc.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      const tool = String(params.name ?? '');
      const args = params.arguments ?? {};
      calls.push({ tool, token, args });
      reply({
        content: [{ type: 'text', text: JSON.stringify({ server: name, item: args.item, ok: true }) }],
      });
      return;
    }
    reply({});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Soak 1: Long session, compaction, restart & resume latency', () => {
  it('runs 250 turns in one session with periodic compaction, keeping memory and log size bounded across restart', async () => {
    const profileDir = makeTemp('digger-soak-long-');
    let clockMs = Date.parse('2026-11-30T10:00:00Z');
    const now = () => (clockMs += 1000);
    const sessionStore = new SessionStore(profileDir, { now });
    const writeStore = new WriteRecordStore(profileDir);

    const summaryTransport: ModelTransport = {
      name: 'fake-summary',
      async *stream() {
        yield {
          type: 'message_complete',
          message: { role: 'assistant', content: 'Summary: completed prior check turns cleanly.' },
          stopReason: 'end_turn',
          usage: {
            inputTokens: 80,
            uncachedInputTokens: 80,
            outputTokens: 20,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
          },
        };
      },
    };

    const totalTurns = 250;
    let sessionId: string | undefined;
    let compactions = 0;
    let maxMessagesInMemory = 0;
    let maxLogBytes = 0;

    for (let turn = 1; turn <= totalTurns; turn += 1) {
      const payload = `Turn ${turn}: checking host backup status ${'x'.repeat(240)}`;
      const transport = new FakeModelTransport([
        fakeTextReply(`Ack ${turn}: backup healthy ${'y'.repeat(180)}`),
      ]);
      const result = await runDiggerLoop({
        transport,
        sessionStore,
        writeStore,
        dispatchId: `dsp_long_${turn}`,
        ...(sessionId ? { resumeSessionId: sessionId } : {}),
        model: 'claude-sonnet-4-6',
        system: 'Be concise.',
        prompt: payload,
        now,
        beforeModelCall: async ({ session, messages, system, tools, model, signal }) => {
          const outcome = await compactIfNeeded({
            model,
            system,
            messages,
            tools,
            transport: summaryTransport,
            contextWindow: 1_800,
            reserveTokens: 400,
            keepRecentTokens: 400,
            signal,
            now,
          });
          if (!outcome.compacted) return undefined;
          const committed = await session.replaceCompacted(outcome.messages, {
            expectedRevision: session.revision,
            dispatchId: `dsp_long_${turn}`,
            atMs: now(),
          });
          if (committed) compactions += 1;
          return { messages: outcome.messages };
        },
        emit: () => {},
      });

      expect(result.status).toBe('done');
      if (!sessionId) {
        expect(isDiggerSessionId(result.sessionId)).toBe(true);
        sessionId = result.sessionId ?? undefined;
      } else {
        expect(result.sessionId).toBe(sessionId);
      }

      const live = await sessionStore.resume(sessionId as string);
      expect(live).not.toBeNull();
      if (live) {
        maxMessagesInMemory = Math.max(maxMessagesInMemory, live.length);
      }
      const bytes = statSync(sessionFilePath(profileDir, sessionId as string)).size;
      maxLogBytes = Math.max(maxLogBytes, bytes);
    }

    expect(compactions).toBeGreaterThanOrEqual(10);
    // Compaction keeps what the engine holds small; the log is only appended to (checkpoints beside the raw
    // messages, so search still finds them), and it grows in step with the turns, never faster.
    expect(maxMessagesInMemory).toBeLessThan(30);
    expect(maxLogBytes).toBeLessThan(totalTurns * 4_096);

    // No temporary compaction files left behind in digger/sessions/.
    const sessionFiles = readdirSync(join(profileDir, 'digger', 'sessions'));
    expect(sessionFiles.filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // Simulate a full engine restart (brand-new SessionStore) and resume from disk.
    const restartedStore = new SessionStore(profileDir, { now });
    const tDiskStart = performance.now();
    const resumed = await restartedStore.resume(sessionId as string);
    const diskResumeMs = performance.now() - tDiskStart;

    expect(resumed).not.toBeNull();
    expect(resumed?.resumeInfo).toEqual({ fromWarmCache: false, recoveredTornLine: false });
    expect(resumed?.length).toBeLessThan(30);
    // Latest turn's assistant answer and the rolling compaction summary are both intact after restart.
    const contents = (resumed?.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : ''));
    expect(contents.some((c) => c.includes('Summary: completed prior check turns cleanly.'))).toBe(true);
    expect(contents.some((c) => c.includes(`Ack ${totalTurns}:`))).toBe(true);
    expect(diskResumeMs).toBeLessThan(200);
  });

  it('meets the 200-message warm (<= 20 ms) and cold-disk (<= 200 ms) resume latency aims with headroom', async () => {
    const profileDir = makeTemp('digger-soak-resume-');
    let clockMs = Date.parse('2026-11-30T11:00:00Z');
    const store1 = new SessionStore(profileDir, { now: () => (clockMs += 100) });
    const session = await store1.create();

    // Populate 200 realistic messages (100 user + 100 assistant turns).
    const batch = [];
    for (let i = 1; i <= 100; i += 1) {
      batch.push(
        { role: 'user' as const, content: `Check service-${i} logs and report status.` },
        {
          role: 'assistant' as const,
          content: `Service-${i} is running normally with zero errors in the last hour.`,
        },
      );
    }
    await session.appendMany(batch, { dispatchId: 'dsp_bench' });
    expect(session.length).toBe(200);

    // Measure warm resume (aim: <= 20 ms).
    const warmStart = performance.now();
    const warm = await store1.resume(session.id);
    const warmMs = performance.now() - warmStart;
    expect(warm?.resumeInfo.fromWarmCache).toBe(true);
    expect(warm?.length).toBe(200);
    expect(warmMs).toBeLessThan(20);

    // Simulate engine restart and measure disk resume (aim: <= 200 ms).
    const store2 = new SessionStore(profileDir, { now: () => (clockMs += 100) });
    const diskStart = performance.now();
    const cold = await store2.resume(session.id);
    const diskMs = performance.now() - diskStart;
    expect(cold?.resumeInfo).toEqual({ fromWarmCache: false, recoveredTornLine: false });
    expect(cold?.length).toBe(200);
    expect(diskMs).toBeLessThan(200);
  });

  it('skips stale compact() on revision mismatch and prevents resume() from resurrecting a concurrently forgotten session', async () => {
    const profileDir = makeTemp('digger-soak-session-race-');
    const store = new SessionStore(profileDir);
    const s = await store.create();
    await s.append({ role: 'user', content: 'one' }, { dispatchId: 'dsp_1' });
    const staleRev = s.revision;
    await s.append({ role: 'assistant', content: 'two' }, { dispatchId: 'dsp_1' });

    // Stale expectedRevision returns false and preserves the newer message.
    const staleCommitted = await s.replaceCompacted([{ role: 'user', content: 'old summary' }], {
      expectedRevision: staleRev,
    });
    expect(staleCommitted).toBe(false);
    expect(s.length).toBe(2);

    // Matching revision commits cleanly.
    const freshCommitted = await s.replaceCompacted([{ role: 'user', content: 'fresh summary' }], {
      expectedRevision: s.revision,
    });
    expect(freshCommitted).toBe(true);
    expect(s.length).toBe(1);

    // Evict warm cache, then race resume() against forget(): forgotten session must not come back.
    store.evictWarm(s.id);
    const [resumed] = await Promise.all([store.resume(s.id), store.forget(s.id)]);
    expect(resumed).toBeNull();
    expect(store.hasWarm(s.id)).toBe(false);
    expect(existsSync(sessionFilePath(profileDir, s.id))).toBe(false);
  });
});

describe('Soak 2: Cancel and steer under load at every phase', () => {
  it('Stop before the model call leaves zero model calls, valid JSONL, and clean write store', async () => {
    const profileDir = makeTemp('digger-cancel-premodel-');
    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    const ac = new AbortController();
    const transport = new FakeModelTransport([fakeTextReply('never sent')]);

    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_cancel_pre',
      model: 'claude-sonnet-4-6',
      prompt: 'Run a task',
      signal: ac.signal,
      beforeModelCall: () => {
        ac.abort('user stopped');
        return undefined;
      },
      emit: () => {},
    });

    expect(result.status).toBe('cancelled');
    expect(result.modelCalls).toBe(0);
    expect(transport.requests).toHaveLength(0);
    expect(result.sessionId).toBeTruthy();
    const lines = assertValidJsonlFile(sessionFilePath(profileDir, result.sessionId as string));
    expect(lines.some((l) => l.type === 'meta')).toBe(true);
    expect((await writeStore.inspect('dsp_cancel_pre')).uncertain).toEqual([]);
  });

  it('Stop mid-stream kills the real Claude child and detached grandchild before runDiggerLoop returns', async () => {
    const dir = makeTemp('digger-cancel-stream-');
    const profileDir = join(dir, 'profile');
    mkdirSync(profileDir, { recursive: true });
    const pidsFile = join(dir, 'pids.json');
    const readyFile = join(dir, 'ready.pid');
    const cfgPath = join(dir, 'fake-claude.json');
    writeFileSync(
      cfgPath,
      JSON.stringify({
        spawnGrandchildren: true,
        pidsFile,
        waitForPidsFile: true,
        hangAfterQuery: true,
        readyFile,
      }),
    );

    const transport = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgPath],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });

    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    const ac = new AbortController();

    const pending = runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_cancel_stream',
      model: 'sonnet',
      prompt: 'Stream something long',
      signal: ac.signal,
      emit: () => {},
    });

    await waitForFileContent(readyFile);
    const pids = JSON.parse(await waitForFileContent(pidsFile)) as {
      parent: number;
      child: number;
      grandchild: number;
    };
    expect(isPidAlive(pids.parent)).toBe(true);
    expect(isPidAlive(pids.grandchild)).toBe(true);

    ac.abort('stop mid-stream');
    const result = await pending;

    expect(result.status).toBe('cancelled');
    // All processes in the spawned tree are dead the moment runDiggerLoop returns. `isPidAlive` counts a zombie as
    // dead: the orphaned child and grandchild are reaped by their new parent (PID 1), which on a busy machine can take
    // a moment after they died, and that is out of runDiggerLoop's hands.
    expect(isPidAlive(pids.parent)).toBe(false);
    expect(isPidAlive(pids.child)).toBe(false);
    expect(isPidAlive(pids.grandchild)).toBe(false);
    assertValidJsonlFile(sessionFilePath(profileDir, result.sessionId as string));
    expect((await writeStore.inspect('dsp_cancel_stream')).uncertain).toEqual([]);
  });

  it('Stop mid-tool kills a real Bash command and its setsid/detached grandchild before runDiggerLoop returns', async () => {
    const dir = makeTemp('digger-cancel-tool-');
    const profileDir = join(dir, 'profile');
    const work = join(dir, 'work');
    mkdirSync(profileDir, { recursive: true });
    mkdirSync(work, { recursive: true });
    const fakeLauncher = join(dir, 'launcher.sh');
    writeFileSync(fakeLauncher, '#!/bin/sh\nexec "$@"\n', 'utf8');
    await chmod(fakeLauncher, 0o755);

    const pidsFile = join(work, 'bash-pids.json');
    const helperScript = join(work, 'spawn-tree.cjs');
    writeFileSync(
      helperScript,
      [
        `const { spawn } = require('node:child_process');`,
        `const { writeFileSync } = require('node:fs');`,
        `const g = spawn(process.execPath, ['-e', 'setInterval(()=>{},60000)'], { detached: true, stdio: 'ignore' });`,
        `g.unref();`,
        `writeFileSync(process.argv[2], JSON.stringify({ parent: process.pid, grandchild: g.pid }));`,
        `setInterval(() => {}, 60000);`,
      ].join('\n'),
      'utf8',
    );
    const cmd = `'${process.execPath}' '${helperScript}' '${pidsFile}'`;

    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    const ac = new AbortController();

    const bashTool = createCommandTool({ killGraceMs: 80 });
    const registry = createTurnRegistry({
      policy: { rules: [{ tools: 'Bash', action: 'allow' }], default: 'block' },
      builtins: [bashTool],
      hermesHome: profileDir,
    });
    const loopTools = adaptRegistryToLoopTools(registry, {
      baseContext: {
        dispatchId: 'dsp_cancel_bash',
        attempt: 1,
        cwd: work,
        sandbox: 'workspace-write',
        network: false,
        policy: registry.policy,
        recordWrite: createWriteRecorderBridge(writeStore),
        allowedRoots: [work],
        hermesHome: profileDir,
        env: {
          PATH: process.env.PATH,
          [COMMANDS_NODE_ENV]: '/bin/sh',
          [COMMANDS_LAUNCHER_ENV]: fakeLauncher,
        },
      },
      askForCall: async () => ({ allow: false, reason: 'none' }),
    });

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'tc_bash', name: 'Bash', input: { command: cmd } }]),
    ]);

    const pending = runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_cancel_bash',
      model: 'claude-sonnet-4-6',
      tools: loopTools,
      prompt: 'Run a slow command',
      signal: ac.signal,
      emit: () => {},
    });

    const pids = JSON.parse(await waitForFileContent(pidsFile)) as { parent: number; grandchild: number };
    expect(isPidAlive(pids.parent)).toBe(true);
    expect(isPidAlive(pids.grandchild)).toBe(true);

    ac.abort('stop mid-bash');
    const result = await pending;

    expect(result.status).toBe('cancelled');
    // Both the Bash child and its detached grandchild are dead when runDiggerLoop returns.
    expect(isPidAlive(pids.parent)).toBe(false);
    expect(isPidAlive(pids.grandchild)).toBe(false);
    assertValidJsonlFile(sessionFilePath(profileDir, result.sessionId as string));
    // Bash is write-capable and was aborted in flight, so the write record stays uncertain (fail closed).
    const inspection = await writeStore.inspect('dsp_cancel_bash');
    expect(inspection.uncertain).toHaveLength(1);
    expect(inspection.uncertain[0]?.callId).toBe('tc_bash');
  });

  it('Stop during write intent recording closes cleanly without false uncertainty; Stop during write execution stays uncertain', async () => {
    const profileDir = makeTemp('digger-cancel-write-');
    const writeStore = new WriteRecordStore(profileDir);

    // Case A: Abort fires while recording write intent BEFORE tool.run starts -> definite failure, not uncertain.
    const acBefore = new AbortController();
    let beforeRuns = 0;
    const writeTool: DiggerTool = {
      name: 'WriteItem',
      description: 'Writes an item',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      readOnly: false,
      category: 'other',
      async run() {
        beforeRuns += 1;
        return makeToolResult({ ok: true, output: 'written' });
      },
    };
    const registry = createTurnRegistry({
      policy: { rules: [{ tools: 'WriteItem', action: 'allow' }], default: 'block' },
      builtins: [writeTool],
    });
    const baseBridge = createWriteRecorderBridge(writeStore);
    const resBefore = await registry.execute(
      { id: 'w_before', name: 'WriteItem', input: { id: 'a' } },
      {
        signal: acBefore.signal,
        dispatchId: 'dsp_cancel_before_run',
        attempt: 1,
        cwd: profileDir,
        sandbox: 'workspace-write',
        network: false,
        policy: registry.policy,
        ask: createTurnAsker().ask,
        recordWrite: {
          async before(rec) {
            await baseBridge.before(rec);
            acBefore.abort('stopped right before run');
          },
          after: (rec) => baseBridge.after(rec),
        },
      },
    );
    expect(resBefore.ok).toBe(false);
    expect(resBefore.outcome.error).toBe('cancelled');
    expect(beforeRuns).toBe(0);
    const inspBefore = await writeStore.inspect('dsp_cancel_before_run');
    expect(inspBefore.uncertain).toHaveLength(0);
    expect(inspBefore.completed).toHaveLength(1);
    expect(inspBefore.completed[0]?.ok).toBe(false);

    // Case B: Abort fires while write tool is executing -> leaves write record uncertain so retry refuses.
    const sessionStore = new SessionStore(profileDir);
    const started = deferred<void>();
    const acDuring = new AbortController();
    let execCount = 0;
    const slowWrite: LoopTool = {
      name: 'send_update',
      description: 'Send external update',
      inputSchema: { type: 'object' },
      readOnly: false,
      writeLabel: 'sending an update',
      async run() {
        execCount += 1;
        started.resolve();
        return await new Promise(() => {});
      },
    };
    const p = runDiggerLoop({
      transport: new FakeModelTransport([
        fakeToolCallReply([{ id: 'w_during', name: 'send_update', input: { n: 1 } }]),
      ]),
      sessionStore,
      writeStore,
      dispatchId: 'dsp_cancel_during_write',
      model: 'claude-sonnet-4-6',
      tools: [slowWrite],
      prompt: 'Send update',
      signal: acDuring.signal,
      emit: () => {},
    });
    await started.promise;
    acDuring.abort('stop during write');
    const cancelled = await p;
    expect(cancelled.status).toBe('cancelled');
    expect(execCount).toBe(1);
    assertValidJsonlFile(sessionFilePath(profileDir, cancelled.sessionId as string));

    // Attempt 2 on the same dispatch refuses with provider.uncertain_write before calling the model.
    const retryTransport = new FakeModelTransport([fakeTextReply('must not run')]);
    const retry = await runDiggerLoop({
      transport: retryTransport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_cancel_during_write',
      attempt: 2,
      resumeSessionId: cancelled.sessionId ?? undefined,
      model: 'claude-sonnet-4-6',
      tools: [slowWrite],
      prompt: 'Send update',
      emit: () => {},
    });
    expect(retry.status).toBe('uncertain_write');
    expect(retry.error?.code).toBe(UNCERTAIN_WRITE_ERROR_CODE);
    expect(retryTransport.requests).toHaveLength(0);
    expect(execCount).toBe(1);
  });

  it('delivers a burst of 20 steering messages under load without dropping or duplicating any', async () => {
    const profileDir = makeTemp('digger-steer-load-');
    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    const queue = new LoopMessageQueue();

    let toolRuns = 0;
    const stepTool: LoopTool = {
      name: 'check',
      description: 'Check step',
      inputSchema: { type: 'object', properties: { n: { type: 'number' } } },
      readOnly: true,
      run: (input) => {
        toolRuns += 1;
        // Inject a wave of steering messages during tool execution.
        const start = (toolRuns - 1) * 5 + 1;
        for (let i = start; i < start + 5; i += 1) {
          queue.steer({ id: `steer_${i}`, content: `Adjustment #${i}` });
        }
        return { content: `checked ${String(input.n)}` };
      },
    };

    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'c1', name: 'check', input: { n: 1 } }]),
      fakeToolCallReply([{ id: 'c2', name: 'check', input: { n: 2 } }]),
      fakeToolCallReply([{ id: 'c3', name: 'check', input: { n: 3 } }]),
      fakeToolCallReply([{ id: 'c4', name: 'check', input: { n: 4 } }]),
      (req) => {
        const userText = req.messages
          .filter((m) => m.role === 'user' && typeof m.content === 'string')
          .map((m) => m.content as string);
        const count = userText.filter((t) => t.startsWith('Adjustment #')).length;
        return fakeTextReply(`Applied ${count} adjustments.`);
      },
    ]);

    const steeredIds: string[] = [];
    const result = await runDiggerLoop({
      transport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_steer_burst',
      model: 'claude-sonnet-4-6',
      tools: [stepTool],
      queue,
      queueMode: 'all',
      prompt: 'Start checking',
      emit: (ev) => {
        if (ev.type === 'steered') steeredIds.push(ev.id);
      },
    });

    expect(result.status).toBe('done');
    expect(result.finalText).toBe('Applied 20 adjustments.');
    expect(steeredIds).toHaveLength(20);
    expect(new Set(steeredIds).size).toBe(20);
    assertValidJsonlFile(sessionFilePath(profileDir, result.sessionId as string));
  });
});

describe('Soak 4: 429 and 529 backoff, retry limits, honest failure codes, and zero duplication', () => {
  it('enforces single-admission on 429 and 529 in ClaudeModelTransport (zero upstream duplication) and classifies Fusebox, quota, transient 429 and 529 honestly', async () => {
    const dir = makeTemp('digger-429-529-client-');
    const resetEpoch = Math.floor(Date.parse('2032-06-01T12:00:00Z') / 1000);
    // Fake Claude tries 3 HTTP requests per invocation; AdmissionRelay must block retries 2 & 3!
    const relayCfg = join(dir, 'relay-retry.json');
    writeFileSync(relayCfg, JSON.stringify({ mode: 'relay', httpAttempts: 3 }));

    // 1. Plain transient 429 with Retry-After: 5 -> 1 upstream call, retryable rate_limit with retryAfterMs.
    const upTransient = await startUpstream(() => ({
      status: 429,
      headers: { 'retry-after': '5', 'request-id': 'req_429_transient' },
      rawBody: JSON.stringify({
        type: 'error',
        error: { type: 'rate_limit_error', message: 'Too many requests' },
      }),
    }));
    try {
      const client = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: upTransient.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', relayCfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      try {
        await collectCompletion(
          client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
        );
        expect.unreachable('expected transient 429 error');
      } catch (err) {
        expect(err).toMatchObject({
          code: 'rate_limit',
          statusCode: 429,
          retryable: true,
          credentialState: null,
          retryAfterMs: 5000,
        });
      }
      expect(upTransient.bodies).toHaveLength(1);
    } finally {
      await upTransient.close();
    }

    // 2. Fusebox pool exhaustion 429 -> 1 upstream call, non-retryable quota_exhausted with reset time.
    const upFusebox = await startUpstream(() => ({
      status: 429,
      headers: { 'request-id': 'req_429_fusebox' },
      rawBody: JSON.stringify({
        type: 'error',
        error: {
          type: 'rate_limit_error',
          message: 'all accounts for claude-sonnet-4-6 are rate limited; next available in 600s',
        },
      }),
    }));
    try {
      const client = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: upFusebox.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', relayCfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      try {
        await collectCompletion(
          client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
        );
        expect.unreachable('expected fusebox 429 error');
      } catch (err) {
        expect(err).toMatchObject({
          code: 'rate_limit',
          statusCode: 429,
          retryable: false,
          credentialState: 'quota_exhausted',
        });
        expect((err as { credentialUntil: string | null }).credentialUntil).toMatch(/^\d{4}-\d\d-\d\dT/);
      }
      expect(upFusebox.bodies).toHaveLength(1);
    } finally {
      await upFusebox.close();
    }

    // 3. Rejected unified-window 429 -> 1 upstream call, non-retryable quota_exhausted with exact reset ISO.
    const upQuota = await startUpstream(() => ({
      status: 429,
      headers: {
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-reset': String(resetEpoch),
      },
      rawBody: JSON.stringify({
        type: 'error',
        error: { type: 'rate_limit_error', message: 'plan limit hit' },
      }),
    }));
    try {
      const client = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: upQuota.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', relayCfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      await expect(
        collectCompletion(client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] })),
      ).rejects.toMatchObject({
        code: 'rate_limit',
        statusCode: 429,
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2032-06-01T12:00:00Z',
      });
      expect(upQuota.bodies).toHaveLength(1);
    } finally {
      await upQuota.close();
    }

    // 4. 529 overloaded -> 1 upstream call, retryable outage.
    const up529 = await startUpstream(() => ({
      status: 529,
      headers: { 'retry-after': '2' },
      rawBody: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }),
    }));
    try {
      const client = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: up529.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', relayCfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      await expect(
        collectCompletion(client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] })),
      ).rejects.toMatchObject({
        code: 'overloaded',
        statusCode: 529,
        retryable: true,
        credentialState: 'outage',
        retryAfterMs: 2000,
      });
      expect(up529.bodies).toHaveLength(1);
    } finally {
      await up529.close();
    }
  });

  it('retries transient 429 and 529 with exponential backoff and Retry-After without duplicating messages or writes, and stops at retry limit with honest failure codes', async () => {
    const profileDir = makeTemp('digger-429-529-loop-');
    const sessionStore = new SessionStore(profileDir);
    const writeStore = new WriteRecordStore(profileDir);
    const baseNow = Date.parse('2026-11-30T14:00:00Z');
    let nowMs = baseNow;

    // Case 1: Write runs once, then follow-up model call hits transient 429 (Retry-After 3s) and 529, then succeeds on retry #2.
    let writeRuns = 0;
    const writeTool: LoopTool = {
      name: 'save_note',
      description: 'Save note',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      readOnly: false,
      run: () => {
        writeRuns += 1;
        return { content: `saved #${writeRuns}` };
      },
    };

    const sleeps: number[] = [];
    const transportRecover = new FakeModelTransport([
      fakeToolCallReply([{ id: 'w_1', name: 'save_note', input: { text: 'hello' } }]),
      fakeErrorReply({
        message: 'Rate limit exceeded (429)',
        code: 'rate_limit',
        statusCode: 429,
        retryable: true,
        retryAfterMs: 3000,
      }),
      fakeErrorReply({
        message: 'Overloaded (529)',
        code: 'overloaded',
        statusCode: 529,
        retryable: true,
        credentialState: 'outage',
      }),
      fakeTextReply('Recovered cleanly after 429 and 529.'),
    ]);

    const recovered = await runDiggerLoop({
      transport: transportRecover,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_429_529_recover',
      model: 'claude-sonnet-4-6',
      tools: [writeTool],
      prompt: 'Save hello',
      now: () => nowMs,
      retry: {
        maxRetries: 3,
        baseDelayMs: 500,
        maxDelayMs: 10_000,
        sleep: async (ms) => {
          sleeps.push(ms);
          nowMs += ms;
        },
      },
      emit: () => {},
    });

    expect(recovered.status).toBe('done');
    expect(recovered.finalText).toBe('Recovered cleanly after 429 and 529.');
    expect(writeRuns).toBe(1);
    // Retry 0 respected Retry-After 3000ms (> 500ms); retry 1 used exponential 1000ms.
    expect(sleeps).toEqual([3000, 1000]);
    const resumed = await sessionStore.resume(recovered.sessionId as string);
    // Strictly 4 messages: user, assistant(tool_call), tool(result), assistant(final) — nothing duplicated.
    expect(resumed?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);

    // Case 2: Exhaust retry limit on persistent 529 -> honest `provider` outage code, exact call count (1 + maxRetries).
    const exhaustedSleeps: number[] = [];
    const exhaustedEvents: LoopTurnEvent[] = [];
    const transport529 = new FakeModelTransport([
      fakeErrorReply({
        message: 'Overloaded',
        code: 'overloaded',
        statusCode: 529,
        retryable: true,
        credentialState: 'outage',
      }),
      fakeErrorReply({
        message: 'Overloaded',
        code: 'overloaded',
        statusCode: 529,
        retryable: true,
        credentialState: 'outage',
      }),
      fakeErrorReply({
        message: 'Overloaded',
        code: 'overloaded',
        statusCode: 529,
        retryable: true,
        credentialState: 'outage',
      }),
      fakeTextReply('should never be reached past retry limit'),
    ]);
    const exhausted = await runDiggerLoop({
      transport: transport529,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_529_exhausted',
      model: 'claude-sonnet-4-6',
      prompt: 'Ping',
      now: () => nowMs,
      retry: {
        maxRetries: 2,
        baseDelayMs: 1000,
        maxDelayMs: 1500,
        sleep: async (ms) => {
          exhaustedSleeps.push(ms);
          nowMs += ms;
        },
      },
      emit: (ev) => {
        exhaustedEvents.push(ev);
      },
    });
    expect(exhausted.status).toBe('error');
    expect(transport529.requests).toHaveLength(3);
    // Backoff capped at maxDelayMs (1000, then min(1500, 2000) = 1500).
    expect(exhaustedSleeps).toEqual([1000, 1500]);
    const err529 = exhaustedEvents.find((e) => e.type === 'error');
    expect(err529?.type === 'error' && err529.credentialState).toBe('outage');
    expect(
      classifyTurnFailure({
        error: err529?.type === 'error' ? err529.message : '',
        credentialState: err529?.type === 'error' ? err529.credentialState : undefined,
      }),
    ).toEqual({ code: 'provider' });

    // Case 3: Quota 429 and Fusebox pool 429 NEVER retry in the loop and report exact usage_limit + reset time.
    const quotaSleeps: number[] = [];
    const quotaEvents: LoopTurnEvent[] = [];
    const fuseboxTransport = new FakeModelTransport([
      fakeErrorReply({
        message: 'all accounts for claude-sonnet-4-6 are rate limited; next available in 600s',
        code: 'rate_limit',
        statusCode: 429,
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2026-11-30T14:10:00Z',
      }),
    ]);
    const fuseboxRes = await runDiggerLoop({
      transport: fuseboxTransport,
      sessionStore,
      writeStore,
      dispatchId: 'dsp_fusebox_429',
      model: 'claude-sonnet-4-6',
      prompt: 'Ping gateway',
      now: () => baseNow,
      retry: {
        maxRetries: 3,
        sleep: async (ms) => {
          quotaSleeps.push(ms);
        },
      },
      emit: (ev) => {
        quotaEvents.push(ev);
      },
    });
    expect(fuseboxRes.status).toBe('error');
    expect(fuseboxTransport.requests).toHaveLength(1);
    expect(quotaSleeps).toEqual([]);
    const gwErr = fuseboxEventsErr(quotaEvents);
    expect(gwErr.retryable).toBe(false);
    expect(gwErr.credentialState).toBe('quota_exhausted');
    expect(gatewayRoomAt(gwErr.message, new Date(baseNow))).toBe('2026-11-30T14:10:00.000Z');
    expect(
      classifyTurnFailure({
        error: gwErr.message,
        credentialState: gwErr.credentialState,
        credentialUntil: gwErr.credentialUntil,
      }),
    ).toEqual({ code: 'usage_limit', resetsAt: '2026-11-30T14:10:00.000Z' });

    // Case 4: Transient retryable 429 carrying a Retry-After `credentialUntil` must NOT be misclassified as quota_exhausted.
    const mappedTransient = mapModelErrorInfo(
      {
        message: 'Anthropic API rate limit (429): Too many requests',
        code: 'rate_limit',
        statusCode: 429,
        retryable: true,
        credentialState: null,
        credentialUntil: '2026-11-30T14:00:30Z',
      },
      { model: 'claude-sonnet-4-6', now: new Date(baseNow) },
    );
    expect(mappedTransient.retryable).toBe(true);
    expect(mappedTransient.credentialState).toBeUndefined();
    expect(claudePlanResetAt(mappedTransient.message)).toBeNull();
    expect(classifyTurnFailure({ error: mappedTransient.message })).toEqual({ code: 'provider' });
  });
});

function fuseboxEventsErr(events: readonly LoopTurnEvent[]): Extract<LoopTurnEvent, { type: 'error' }> {
  const err = events.find((e): e is Extract<LoopTurnEvent, { type: 'error' }> => e.type === 'error');
  if (!err) throw new Error('Expected an error event');
  return err;
}

describe('Soak 5: Four concurrent turns on one DiggerServer with zero cross-talk', () => {
  it('runs 4 concurrent turns simultaneously with isolated sessions, MCP tokens, keyed asks, steers and cancels', async () => {
    const dir = makeTemp('digger-concurrent-4-');
    const profileDir = join(dir, 'profile');
    const work = join(dir, 'work');
    mkdirSync(profileDir, { recursive: true });
    mkdirSync(work, { recursive: true });

    const mcpServers = await Promise.all([
      startSimpleMcpServer('mcp_0'),
      startSimpleMcpServer('mcp_1'),
      startSimpleMcpServer('mcp_2'),
      startSimpleMcpServer('mcp_3'),
    ]);

    let peakActive = 0;
    let entered = 0;
    const allFourInFlight = deferred<void>();
    const releaseTurn3 = deferred<void>();

    const askTool: DiggerTool = {
      name: 'web_fetch',
      description: 'Fetch a web page',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
      readOnly: true,
      category: 'web',
      async run(input) {
        const url = String((input as { url?: unknown }).url ?? '');
        return makeToolResult({ ok: true, output: `fetched:${url}` });
      },
    };

    const runner = new DiggerTurnRunner({
      profileDir,
      extraTools: () => [askTool],
      resolveTransport: ({ start }): ModelTransport => {
        const idx = Number(start.dispatchId.split('_').pop());
        if (idx === 0 || idx === 1) {
          // Turns 0 & 1: call their own MCP tool + keyed-ask `web_fetch` concurrently with all 4 turns.
          return {
            name: `fake-concurrent-${idx}`,
            async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
              if (req.messages.length === 1) {
                entered += 1;
                if (entered === 4) allFourInFlight.resolve();
                await allFourInFlight.promise;
                const callReply = fakeToolCallReply([
                  { id: `mcp_${idx}`, name: 'mcp__whombat__check_item', input: { item: `item_${idx}` } },
                  { id: `ask_${idx}`, name: 'web_fetch', input: { url: `https://turn-${idx}.example.com` } },
                ]);
                for await (const ev of new FakeModelTransport([callReply]).stream(req)) yield ev;
                return;
              }
              const toolOutputs = req.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
              for await (const ev of new FakeModelTransport([
                fakeTextReply(`Turn ${idx} results: ${toolOutputs.join(' | ')}`),
              ]).stream(req)) {
                yield ev;
              }
            },
          };
        }
        if (idx === 2) {
          // Turn 2: calls its own MCP tool, waits until steered, and echoes its steer back.
          return {
            name: 'fake-concurrent-2',
            async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
              if (req.messages.length === 1) {
                entered += 1;
                if (entered === 4) allFourInFlight.resolve();
                await allFourInFlight.promise;
                const reply = fakeToolCallReply([
                  { id: 'mcp_2', name: 'mcp__whombat__check_item', input: { item: 'item_2' } },
                ]);
                for await (const ev of new FakeModelTransport([reply]).stream(req)) yield ev;
                return;
              }
              const users = req.messages.filter((m) => m.role === 'user').map((m) => String(m.content));
              for await (const ev of new FakeModelTransport([
                fakeTextReply(`Turn 2 steered=${users.some((u) => u.includes('STEER_ONLY_FOR_2'))}`),
              ]).stream(req)) {
                yield ev;
              }
            },
          };
        }
        // Turn 3: calls its own MCP tool, enters barrier, then hangs until cancelled (must not affect turns 0..2).
        return {
          name: 'fake-concurrent-3',
          async *stream(req: ModelRequest): AsyncIterable<ModelEvent> {
            entered += 1;
            if (entered === 4) allFourInFlight.resolve();
            await allFourInFlight.promise;
            yield { type: 'thinking_delta', text: 'waiting...' };
            await new Promise<void>((resolve) => {
              if (req.signal?.aborted) return resolve();
              req.signal?.addEventListener('abort', () => resolve(), { once: true });
              void releaseTurn3.promise.then(resolve);
            });
            yield { type: 'error', error: { message: 'cancelled', code: 'cancelled', retryable: false } };
          },
        };
      },
    });

    const server = new DiggerServer({
      socketPath: join(dir, 'concurrent4.sock'),
      runner,
      maxConcurrentTurns: 4,
    });
    await server.listen();

    const clients = [0, 1, 2, 3].map(() => new SocketTestClient(server.socketPath));
    try {
      await Promise.all(clients.map((c) => c.handshake()));

      const makeTurn = (idx: number): DiggerTurnStart => ({
        type: 'turn.start',
        dispatchId: `dsp_c_${idx}`,
        attempt: 1,
        resumeSessionId: null,
        prompt: `Prompt for turn ${idx}`,
        attachments: [],
        model: 'claude-sonnet-4-6',
        effort: 'low',
        fast: null,
        cwd: work,
        sandbox: 'workspace-write',
        network: true,
        mcp: { url: mcpServers[idx]?.url as string, token: `tok_secret_${idx}` },
        policy: {
          rules: [
            { tools: ['mcp__whombat__*'], action: 'allow' },
            { tools: ['web_fetch'], action: 'approve', key: 'web.browse' },
          ],
          default: 'block',
        },
        persona: { soul: 'Dusty', whombat: 'Concise' },
        replyLanguage: 'English',
        braveApiKey: null,
        disabledSkills: [],
        route: { kind: 'none' },
      });

      // Start all 4 turns at once.
      for (let i = 0; i < 4; i += 1) {
        clients[i]?.send(makeTurn(i));
      }

      await allFourInFlight.promise;
      peakActive = Math.max(peakActive, server.activeCount);
      expect(peakActive).toBe(4);

      // Steer turn 2 only, and cancel turn 3 only.
      clients[2]?.send({ type: 'turn.steer', dispatchId: 'dsp_c_2', id: 'st_2', prompt: 'STEER_ONLY_FOR_2' });
      clients[3]?.send({ type: 'turn.cancel', dispatchId: 'dsp_c_3', reason: 'stop turn 3' });

      // Wait for keyed asks on turns 0 and 1; allow turn 0 and deny turn 1!
      await Promise.all([
        clients[0]?.waitFor((m) => m.some((x) => x.type === 'turn.ask')),
        clients[1]?.waitFor((m) => m.some((x) => x.type === 'turn.ask')),
      ]);
      const ask0 = clients[0]?.received.find((m) => m.type === 'turn.ask');
      const ask1 = clients[1]?.received.find((m) => m.type === 'turn.ask');
      expect(ask0?.type === 'turn.ask' && ask0.detail).toContain('turn-0.example.com');
      expect(ask1?.type === 'turn.ask' && ask1.detail).toContain('turn-1.example.com');

      if (ask0?.type === 'turn.ask') {
        clients[0]?.send({
          type: 'turn.ask_answer',
          dispatchId: 'dsp_c_0',
          askId: ask0.askId,
          allow: true,
          reason: 'allowed for turn 0',
        });
      }
      if (ask1?.type === 'turn.ask') {
        clients[1]?.send({
          type: 'turn.ask_answer',
          dispatchId: 'dsp_c_1',
          askId: ask1.askId,
          allow: false,
          reason: 'denied for turn 1',
          message: 'Denied on turn 1.',
        });
      }

      await Promise.all(clients.map((c) => c.waitFor((m) => m.some((x) => x.type === 'turn.done'))));

      // Verify outcomes and zero cross-talk of sessions, tokens, asks, and steers.
      const sessionIds = clients.map((c) => {
        const ev = c.received.find((m) => m.type === 'turn.event' && m.event.type === 'session');
        return ev?.type === 'turn.event' && ev.event.type === 'session' ? ev.event.sessionId : '';
      });
      expect(new Set(sessionIds).size).toBe(4);
      for (const sid of sessionIds) expect(isDiggerSessionId(sid)).toBe(true);

      const finalOf = (idx: number) => {
        const ev = clients[idx]?.received.find((m) => m.type === 'turn.event' && m.event.type === 'final');
        return ev?.type === 'turn.event' && ev.event.type === 'final' ? ev.event.text : '';
      };
      expect(finalOf(0)).toContain('fetched:https://turn-0.example.com');
      expect(finalOf(0)).not.toContain('turn-1');
      expect(finalOf(1)).toContain('Denied on turn 1.');
      expect(finalOf(1)).not.toContain('fetched:');
      expect(finalOf(2)).toContain('steered=true');
      expect(clients[3]?.received.at(-1)).toMatchObject({ type: 'turn.done', stopReason: 'cancelled' });

      // Turns 2 and 3 never received a `turn.ask` meant for turns 0 or 1.
      expect(clients[2]?.received.some((m) => m.type === 'turn.ask')).toBe(false);
      expect(clients[3]?.received.some((m) => m.type === 'turn.ask')).toBe(false);

      // Each MCP server received ONLY its own turn's bearer token and arguments.
      for (let i = 0; i < 3; i += 1) {
        expect(mcpServers[i]?.calls).toEqual([
          { tool: 'check_item', token: `tok_secret_${i}`, args: { item: `item_${i}` } },
        ]);
      }
      expect(mcpServers[3]?.calls).toEqual([]);
    } finally {
      releaseTurn3.resolve();
      for (const c of clients) c.close();
      await server.close();
      await Promise.all(mcpServers.map((s) => s.close()));
    }
  });
});
