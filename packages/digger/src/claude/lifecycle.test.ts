/**
 * Ported DirectSDK lifecycle, concurrency, tool-name repair, auth-retry, thinking-only,
 * and liveness/stall tests.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { collectCompletion, type ModelEvent } from '../model/index.js';
import {
  ClaudeModelTransport,
  ExtraUsageStore,
  offeredToolName,
  SlotCancelledError,
  SlotPool,
  SlotTimeoutError,
  TOOL_PREFIX,
  ToolStreamTracker,
} from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(here, 'testing', 'fake-claude.mjs');

const temps: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFakeConfig(dir: string, name: string, cfg: Record<string, unknown>): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(cfg), 'utf8');
  return path;
}

async function startScriptedPeer(
  answers: { status: number; headers?: Record<string, string>; body: string }[],
) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const next = answers[hits++] ?? { status: 500, body: '{}' };
      res.writeHead(next.status, {
        'Content-Type': next.headers?.['Content-Type'] ?? 'application/json',
        ...(next.headers ?? {}),
      });
      res.end(next.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/ai-gateway/claude`,
    hits: () => hits,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

describe('DirectSDK lifecycle, concurrency, and stream edge cases', () => {
  it('enforces SlotPool FIFO concurrency cap, yields beats, handles cancel, and releases after deadline', async () => {
    const pool = new SlotPool();
    const g1 = pool.acquire({ limit: 1, timeoutMs: 2000 });
    const s1Res = await g1.next();
    expect(s1Res.done).toBe(true);
    if (!s1Res.done) expect.unreachable();
    const slot1 = s1Res.value;
    expect(pool.held).toBe(1);

    // Waiter 2 waits and yields a liveness beat, then acquires when slot1 releases.
    const beats: string[] = [];
    const waiter2 = (async () => {
      const g2 = pool.acquire({ limit: 1, timeoutMs: 2000, beatMs: 25 });
      while (true) {
        const step = await g2.next();
        if (step.done) return step.value;
        beats.push(step.value);
        if (beats.length === 1) slot1.release();
      }
    })();
    const slot2 = await waiter2;
    expect(beats.length).toBeGreaterThanOrEqual(1);
    expect(pool.held).toBe(1);

    // Waiter 3 aborts while queued -> throws SlotCancelledError without leaking held count.
    const ac = new AbortController();
    const g3 = pool.acquire({ limit: 1, timeoutMs: 2000, signal: ac.signal, beatMs: 100 });
    const p3 = g3.next();
    ac.abort();
    await expect(p3).rejects.toBeInstanceOf(SlotCancelledError);

    // Waiter 4 times out -> throws SlotTimeoutError.
    const g4 = pool.acquire({ limit: 1, timeoutMs: 40, beatMs: 100 });
    await expect(g4.next()).rejects.toBeInstanceOf(SlotTimeoutError);

    slot2.release();
    slot2.release(); // Idempotent.
    expect(pool.held).toBe(0);
  });

  it('a call closed while it waits for a slot leaves no waiter behind to block later calls', async () => {
    const dir = makeTemp('digger-slot-close-');
    // Beat quickly so the call yields its first liveness tick at once instead of after a second.
    class QuickBeatPool extends SlotPool {
      override acquire(options: Parameters<SlotPool['acquire']>[0]) {
        return super.acquire({ ...options, beatMs: 1 });
      }
    }
    const pool = new QuickBeatPool();
    const busy = await pool.acquire({ limit: 1, timeoutMs: 1000 }).next();
    if (!busy.done) expect.unreachable();

    const client = new ClaudeModelTransport({
      mode: 'gateway',
      gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
      gatewayToken: 'whombat-pod',
      command: [process.execPath, FAKE_CLAUDE],
      env: { PATH: process.env.PATH, HOME: dir },
      tmpRoot: dir,
      slotPool: pool,
      maxConcurrent: 1,
      spare: false,
    });
    const iterator = client
      .stream({ model: 'sonnet', messages: [{ role: 'user', content: 'wait' }] })
      [Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.value).toEqual({ type: 'progress' });
    // The loop closes the stream this way when Stop arrives while it handles a liveness tick.
    await iterator.return?.();
    expect(pool.waitingCount).toBe(0);

    busy.value.release();
    const next = await pool.acquire({ limit: 1, timeoutMs: 200 }).next();
    expect(next.done).toBe(true);
  });

  it('repairs dropped mcp__digger__ / mcp__ prefixes on offered tools and streams {} for no-arg calls', () => {
    const reverse = new Map<string, string>([
      ['short_alias', 'very_long_original_tool_name'],
      ['read_file', 'read_file'],
    ]);
    expect(offeredToolName('read_file', reverse)).toEqual([`${TOOL_PREFIX}read_file`, 'read_file']);
    expect(offeredToolName('mcp__read_file', reverse)).toEqual([`${TOOL_PREFIX}read_file`, 'read_file']);
    expect(offeredToolName(`${TOOL_PREFIX}short_alias`, reverse)).toEqual([
      `${TOOL_PREFIX}short_alias`,
      'very_long_original_tool_name',
    ]);
    // Unoffered tool name stays untouched.
    expect(offeredToolName('other_tool', reverse)).toEqual(['other_tool', 'other_tool']);

    // Empty-argument tool call emits `{}` delta on content_block_stop.
    const tracker = new ToolStreamTracker(reverse);
    expect(
      tracker.eventsFor({
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'tu_empty', name: 'read_file', input: {} },
      }),
    ).toEqual([{ type: 'tool_call_start', index: 0, id: 'tu_empty', name: 'read_file' }]);
    expect(tracker.eventsFor({ type: 'content_block_stop', index: 0 })).toEqual([
      { type: 'tool_call_delta', index: 0, id: 'tu_empty', argumentsDelta: '{}' },
    ]);
  });

  it('allows one 401 authentication_error refresh retry end-to-end and denies a second 401 or non-auth 401', async () => {
    const dir = makeTemp('digger-auth-retry-');
    const sseOk =
      'data: {"type":"message_start","message":{"id":"m","role":"assistant","content":[],"usage":{"input_tokens":2,"output_tokens":0}}}\n\n' +
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"REFRESHED"}}\n\n' +
      'data: {"type":"content_block_stop","index":0}\n\n' +
      'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n' +
      'data: {"type":"message_stop"}\n\n';
    const auth401 = JSON.stringify({
      type: 'error',
      error: { type: 'authentication_error', message: 'OAuth access token has been revoked.' },
    });

    // Case 1: 401 auth error -> refresh retry succeeds.
    const peer1 = await startScriptedPeer([
      { status: 401, body: auth401 },
      { status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: sseOk },
    ]);
    try {
      const cfg = writeFakeConfig(dir, 'c1.json', { mode: 'relay', httpAttempts: 2, stopOnNon401: true });
      const client = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: peer1.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      try {
        const done = await collectCompletion(
          client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
        );
        expect(done.text).toBe('REFRESHED');
        expect(done.usage.admission?.upstreamRequests).toBe(1);
        expect(done.usage.admission?.blockedRequests).toBe(0);
        expect(peer1.hits()).toBe(2);
      } finally {
        await client.close();
      }
    } finally {
      await peer1.close();
    }

    // Case 2: two 401s -> third attempt denied, returns 401 auth_revoked with revocation text.
    const peer2 = await startScriptedPeer([
      { status: 401, body: auth401 },
      { status: 401, body: auth401 },
    ]);
    try {
      const cfg = writeFakeConfig(dir, 'c2.json', { mode: 'relay', httpAttempts: 3, stopOnNon401: true });
      const client = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: peer2.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      await expect(
        collectCompletion(client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] })),
      ).rejects.toMatchObject({
        code: 'authentication_failed',
        statusCode: 401,
        credentialState: 'auth_revoked',
      });
      expect(peer2.hits()).toBe(2);
    } finally {
      await peer2.close();
    }

    // Case 3: 401 with invalid_request_error -> never retried!
    const peer3 = await startScriptedPeer([
      {
        status: 401,
        body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }),
      },
      { status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: sseOk },
    ]);
    try {
      const cfg = writeFakeConfig(dir, 'c3.json', { mode: 'relay', httpAttempts: 3, stopOnNon401: true });
      const client = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: peer3.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      await expect(
        collectCompletion(client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] })),
      ).rejects.toMatchObject({ code: 'authentication_failed', statusCode: 401 });
      expect(peer3.hits()).toBe(1);
    } finally {
      await peer3.close();
    }
  });

  it('clears visible thinking on a thinking-only turn while preserving signed thinking in replayCarrier, and stays usable after close() before a call', async () => {
    const dir = makeTemp('digger-think-only-');
    const cfg = writeFakeConfig(dir, 'think.json', {
      thinking: 'Considering next step.',
      text: '',
      usage: { input_tokens: 5, output_tokens: 4 },
    });
    const client = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });

    // close() is a non-destructive no-op before a call; subsequent requests still succeed.
    await client.close();
    const events: ModelEvent[] = [];
    try {
      for await (const ev of client.stream({
        model: 'sonnet',
        messages: [{ role: 'user', content: 'go' }],
      })) {
        events.push(ev);
      }
    } finally {
      await client.close();
    }
    const done = events.find(
      (e): e is Extract<ModelEvent, { type: 'message_complete' }> => e.type === 'message_complete',
    );
    expect(done).toBeDefined();
    expect(done?.message.content).toBeNull();
    // Thinking-only turn hides visible thinking so empty-reply recovery nudges the model on.
    expect(done?.message.thinking).toBeNull();
    // Signed thinking block is still preserved inside the replay carrier.
    const carrierContent =
      (done?.message.replayCarrier?.messages[0]?.content as { type: string; signature?: string }[]) ?? [];
    expect(carrierContent[0]).toMatchObject({ type: 'thinking', signature: 'sig-fake' });
  });

  it('resets idle deadline on active stream chunks and times out a stalled child cleanly', async () => {
    const dir = makeTemp('digger-liveness-');
    // 5 chunks 250ms apart take 1.25 s, longer than the 1 s idle timeout: it succeeds only because each chunk resets
    // the deadline. The child's start and each gap may each run 750ms late on a busy machine before it fails.
    const liveCfg = writeFakeConfig(dir, 'live.json', {
      textChunks: ['a', 'b', 'c', 'd', 'e'],
      chunkDelayMs: 250,
    });
    const liveClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', liveCfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });
    try {
      const done = await collectCompletion(
        liveClient.stream({
          model: 'sonnet',
          messages: [{ role: 'user', content: 'stream' }],
          timeoutMs: 1_000,
        }),
      );
      expect(done.text).toBe('abcde');
    } finally {
      await liveClient.close();
    }

    // Hanging child exceeds short timeout -> cleanly times out and kills child.
    const stallCfg = writeFakeConfig(dir, 'stall.json', { hangAfterQuery: true });
    const stallClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', stallCfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });
    await expect(
      collectCompletion(
        stallClient.stream({
          model: 'sonnet',
          messages: [{ role: 'user', content: 'stall' }],
          timeoutMs: 120,
        }),
      ),
    ).rejects.toMatchObject({ code: 'timeout', retryable: true });
  });

  it('reports a child that stops reading its input as timed out, not as a Stop', async () => {
    const dir = makeTemp('digger-stdin-stall-');
    const cfg = writeFakeConfig(dir, 'deaf.json', { hangBeforeRead: true });
    const client = new ClaudeModelTransport({
      mode: 'gateway',
      gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
      gatewayToken: 'whombat-pod',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
      env: { PATH: process.env.PATH, HOME: dir },
      tmpRoot: dir,
      spare: false,
    });
    // Larger than a pipe's buffer, so the write waits for a reader that never comes.
    const big = 'x'.repeat(1024 * 1024);
    await expect(
      collectCompletion(
        client.stream({ model: 'sonnet', messages: [{ role: 'user', content: big }], timeoutMs: 150 }),
      ),
    ).rejects.toMatchObject({ code: 'timeout', retryable: true });
  });
});
