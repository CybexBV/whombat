import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { collectCompletion, type ModelEvent, ModelTransportError } from '../model/index.js';
import {
  ClaudeModelTransport,
  ExtraUsageStore,
  RECHECK_MS,
  resetBufferedToolInputSessions,
  SlotPool,
  TOOL_PREFIX,
} from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(here, 'testing', 'fake-claude.mjs');

const temps: string[] = [];
const clients: ClaudeModelTransport[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function trackClient(client: ClaudeModelTransport): ClaudeModelTransport {
  clients.push(client);
  return client;
}

function writeFakeConfig(dir: string, name: string, cfg: Record<string, unknown>): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(cfg), 'utf8');
  return path;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
  // A killed process whose new parent hasn't reaped it yet (a zombie, state Z) runs nothing any more; on a busy machine
  // PID 1 can take a moment to reap the grandchildren it inherited.
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.[0] !== 'Z';
  } catch {
    return false;
  }
}

async function waitForFile(path: string, timeoutMs = 4000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const content = readFileSync(path, 'utf8');
      if (content.length > 0) return content;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

interface MockUpstream {
  url: string;
  bodies: Record<string, unknown>[];
  headers: http.IncomingHttpHeaders[];
  close(): Promise<void>;
}

async function startUpstream(
  handler: (
    body: Record<string, unknown>,
    req: http.IncomingMessage,
    index: number,
  ) => {
    status: number;
    headers?: Record<string, string>;
    sseEvents?: Record<string, unknown>[];
    rawBody?: string;
  },
): Promise<MockUpstream> {
  const bodies: Record<string, unknown>[] = [];
  const headers: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const idx = bodies.length;
      const text = Buffer.concat(chunks).toString('utf8');
      const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      bodies.push(parsed);
      headers.push(req.headers);
      const reply = handler(parsed, req, idx);
      if (reply.sseEvents) {
        res.writeHead(reply.status, {
          'Content-Type': 'text/event-stream',
          ...(reply.headers ?? {}),
        });
        for (const ev of reply.sseEvents) res.write(`data: ${JSON.stringify(ev)}\n\n`);
        res.end();
      } else {
        const buf = Buffer.from(reply.rawBody ?? '{}', 'utf8');
        res.writeHead(reply.status, {
          'Content-Type': 'application/json',
          'Content-Length': String(buf.length),
          ...(reply.headers ?? {}),
        });
        res.end(buf);
      }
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
  await Promise.allSettled(clients.splice(0).map((c) => c.close()));
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

describe('ClaudeModelTransport end-to-end with fake claude executable', () => {
  it('gate 1: replays history with tool calls using zero-turn acks and preserves signed thinking carrier', async () => {
    const dir = makeTemp('digger-replay-');
    const record1 = join(dir, 'rec1.json');
    const cfg1 = writeFakeConfig(dir, 'cfg1.json', {
      recordPath: record1,
      thinking: 'Checking file first.',
      text: 'Calling tool.',
      toolCalls: [{ id: 'toolu_abc1', name: `${TOOL_PREFIX}read_file`, input: { path: 'notes.txt' } }],
      usage: {
        input_tokens: 20,
        output_tokens: 15,
        cache_read_input_tokens: 80,
        cache_creation_input_tokens: 10,
      },
    });
    const store = new ExtraUsageStore();
    const client1 = trackClient(
      new ClaudeModelTransport({
        mode: 'subscription',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg1],
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          CLAUDE_CONFIG_DIR: join(dir, 'login'),
          WHOMBAT_MCP_TOKEN: 'secret',
        },
        extraUsageStore: store,
        usageProbe: async () => ({
          limits: { extra_usage: { is_enabled: false }, limits: [] },
          reason: null,
        }),
      }),
    );

    const tools = [
      {
        name: 'read_file',
        description: 'Read a file',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ];
    const turn1 = await collectCompletion(
      client1.stream({
        model: 'sonnet',
        effort: 'medium',
        system: 'Be helpful.',
        tools,
        messages: [{ role: 'user', content: 'Read notes.txt' }],
      }),
    );

    expect(turn1.stopReason).toBe('tool_use');
    expect(turn1.text).toBe('Calling tool.');
    expect(turn1.thinking).toBe('Checking file first.');
    expect(turn1.toolCalls).toEqual([{ id: 'toolu_abc1', name: 'read_file', input: { path: 'notes.txt' } }]);
    expect(turn1.usage.inputTokens).toBe(110);
    expect(turn1.usage.cacheReadTokens).toBe(80);
    expect(turn1.usage.cacheWriteTokens).toBe(10);
    expect(turn1.message.replayCarrier).toBeTruthy();

    // Verify environment hygiene and CLI flags recorded on spawn #1.
    const rec1 = JSON.parse(readFileSync(record1, 'utf8'));
    expect(rec1.env.WHOMBAT_MCP_TOKEN).toBeUndefined();
    expect(rec1.env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(rec1.env.DISABLE_AUTOUPDATER).toBe('1');
    expect(rec1.env.DISABLE_UPDATES).toBe('1');
    expect(rec1.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBeUndefined();
    expect(rec1.argv).toContain('--max-turns');
    expect(rec1.argv[rec1.argv.indexOf('--effort') + 1]).toBe('medium');
    expect(rec1.argv[rec1.argv.indexOf('--model') + 1]).toBe('claude-sonnet-5-5[1m]');

    // Turn 2 replays turn 1's user frame (with shouldQuery: false), signed assistant carrier, and tool result!
    const record2 = join(dir, 'rec2.json');
    const cfg2 = writeFakeConfig(dir, 'cfg2.json', { recordPath: record2, text: 'The file says hello.' });
    const client2 = trackClient(
      new ClaudeModelTransport({
        mode: 'subscription',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg2],
        env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'login') },
        extraUsageStore: store,
        usageProbe: async () => {
          throw new Error('should have hit 15-minute cache');
        },
      }),
    );

    const turn2 = await collectCompletion(
      client2.stream({
        model: 'sonnet',
        effort: 'medium',
        system: 'Be helpful.',
        tools,
        messages: [
          { role: 'user', content: 'Read notes.txt' },
          turn1.message,
          { role: 'tool', toolCallId: 'toolu_abc1', content: 'hello' },
        ],
      }),
    );

    expect(turn2.text).toBe('The file says hello.');
    const rec2 = JSON.parse(readFileSync(record2, 'utf8'));
    expect(rec2.stdinFrames).toHaveLength(3);
    expect(rec2.stdinFrames[0].shouldQuery).toBe(false);
    expect(rec2.stdinFrames[1].type).toBe('assistant');
    // Signed thinking block survived replay verbatim!
    expect(rec2.stdinFrames[1].message.content[0]).toEqual({
      type: 'thinking',
      thinking: 'Checking file first.',
      signature: 'sig-fake',
    });
    expect(rec2.stdinFrames[2].shouldQuery).toBeUndefined();
    expect(rec2.stdinFrames[2].message.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: 'toolu_abc1',
      content: 'hello',
    });
    // Both turns kept the same deterministic session ID.
    expect(rec2.argv[rec2.argv.indexOf('--session-id') + 1]).toBe(
      rec1.argv[rec1.argv.indexOf('--session-id') + 1],
    );
  });

  it('gate 2: enforces exactly one upstream model call per request and denies retries through admission relay', async () => {
    const dir = makeTemp('digger-onecall-');
    const upstream = await startUpstream(() => ({
      status: 200,
      headers: { 'request-id': 'req_onecall01' },
      sseEvents: [
        {
          type: 'message_start',
          message: {
            id: 'msg_1',
            role: 'assistant',
            content: [],
            usage: {
              input_tokens: 10,
              output_tokens: 0,
              cache_read_input_tokens: 5,
              cache_creation_input_tokens: 3,
            },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'FIRST_ONLY' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
        { type: 'message_stop' },
      ],
    }));

    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', {
        mode: 'relay',
        httpAttempts: 3,
        alwaysRetryEvenAfter200: true,
        injectDateTrailer: true,
      });
      const client = trackClient(
        new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: upstream.url,
          gatewayToken: 'turn-token-123',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
        }),
      );

      const done = await collectCompletion(
        client.stream({
          model: 'sonnet',
          messages: [{ role: 'user', content: 'hi' }],
        }),
      );
      expect(upstream.bodies).toHaveLength(1);
      expect(done.text).toBe('FIRST_ONLY');
      expect(done.usage.inputTokens).toBe(18);
      expect(done.usage.admission).toEqual({
        upstreamRequests: 1,
        blockedRequests: 2,
        requestId: 'req_onecall01',
        usedSpare: false,
      });
      // Auth token from gateway config reached upstream.
      expect(upstream.headers[0]?.authorization).toBe('Bearer turn-token-123');
    } finally {
      await upstream.close();
    }
  });

  it('gate 3: AbortSignal kills the entire process tree including detached grandchildren', async () => {
    const dir = makeTemp('digger-kill-');
    const pidsFile = join(dir, 'pids.json');
    const readyFile = join(dir, 'ready');
    const cfg = writeFakeConfig(dir, 'cfg.json', {
      spawnGrandchildren: true,
      pidsFile,
      waitForPidsFile: true,
      hangAfterQuery: true,
      readyFile,
    });

    const client = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });

    const ac = new AbortController();
    const pending = collectCompletion(
      client.stream({
        model: 'sonnet',
        messages: [{ role: 'user', content: 'hang' }],
        signal: ac.signal,
      }),
    );

    await waitForFile(readyFile);
    const pids = JSON.parse(await waitForFile(pidsFile)) as {
      parent: number;
      child: number;
      grandchild: number;
    };
    expect(isPidAlive(pids.parent)).toBe(true);
    expect(isPidAlive(pids.child)).toBe(true);
    expect(isPidAlive(pids.grandchild)).toBe(true);

    ac.abort();

    await expect(pending).rejects.toMatchObject({ code: 'cancelled', retryable: false });
    expect(isPidAlive(pids.parent)).toBe(false);
    expect(isPidAlive(pids.child)).toBe(false);
    expect(isPidAlive(pids.grandchild)).toBe(false);
  });

  it('Stop while a large message is still being written to Claude Code does not crash the engine', async () => {
    const dir = makeTemp('digger-stop-write-');
    const readyFile = join(dir, 'ready');
    const cfg = writeFakeConfig(dir, 'deaf.json', { hangBeforeRead: true, readyFile });
    const client = trackClient(
      new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'whombat-pod',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
        tmpRoot: dir,
        spare: false,
      }),
    );
    const crashes: unknown[] = [];
    const onCrash = (err: unknown) => crashes.push(err);
    process.on('uncaughtException', onCrash);
    try {
      const ac = new AbortController();
      // Larger than a pipe's buffer: the write stays queued until the child reads, which it never does.
      const pending = collectCompletion(
        client.stream({
          model: 'sonnet',
          messages: [{ role: 'user', content: 'x'.repeat(1024 * 1024) }],
          signal: ac.signal,
        }),
      );
      const pid = Number(await waitForFile(readyFile));
      ac.abort();
      await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
      expect(isPidAlive(pid)).toBe(false);
      // The queued write fails once the killed child's pipe closes; let that failure arrive.
      await new Promise((resolve) => setImmediate(resolve));
      expect(crashes).toEqual([]);
    } finally {
      process.off('uncaughtException', onCrash);
    }
  });

  it('gate 4: refuses before spawning on unknown billing and extra usage, and respects 15-min cache', async () => {
    const dir = makeTemp('digger-billing-');
    const record = join(dir, 'never-spawned.json');
    const cfg = writeFakeConfig(dir, 'cfg.json', { recordPath: record, text: 'should not run' });

    // Unknown billing state -> refuses before spawn.
    let nowMs = Date.parse('2026-11-30T12:00:00Z');
    const unknownClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore({ now: () => nowMs }),
      usageProbe: async () => ({ limits: null, reason: 'probe offline' }),
    });
    await expect(
      collectCompletion(
        unknownClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toMatchObject({
      code: 'extra_usage_unknown',
      retryable: true,
    });
    expect(existsSync(record)).toBe(false);

    // Extra usage spilling -> refuses with quota_exhausted and reset timestamp.
    const resetIso = '2026-11-30T15:00:00Z';
    const spillingClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore({ now: () => nowMs }),
      usageProbe: async () => ({
        limits: {
          extra_usage: { is_enabled: true },
          limits: [{ kind: 'session', percent: 100, resets_at: resetIso }],
        },
        reason: null,
      }),
    });
    await expect(
      collectCompletion(
        spillingClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toMatchObject({
      code: 'extra_usage_blocked',
      statusCode: 429,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: resetIso,
    });
    expect(existsSync(record)).toBe(false);

    // 15-minute cache: probe once, run twice within 15 min, re-probe after 15 min.
    let probes = 0;
    const cacheStore = new ExtraUsageStore({ now: () => nowMs });
    const okClient = trackClient(
      new ClaudeModelTransport({
        mode: 'subscription',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: { PATH: process.env.PATH, HOME: dir },
        extraUsageStore: cacheStore,
        usageProbe: async () => {
          probes += 1;
          return { limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null };
        },
      }),
    );
    await collectCompletion(okClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: '1' }] }));
    nowMs += RECHECK_MS - 5_000;
    await collectCompletion(okClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: '2' }] }));
    expect(probes).toBe(1);
    nowMs += 10_000;
    await collectCompletion(okClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: '3' }] }));
    expect(probes).toBe(2);
  });

  it('finds Claude Code through CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND when it is not on PATH (as in a pod)', async () => {
    const dir = makeTemp('digger-claude-path-');
    const record = join(dir, 'rec.json');
    const cfg = writeFakeConfig(dir, 'cfg.json', { recordPath: record, text: 'Found it.' });
    // The pod's Claude Code is an executable at an absolute path the runner names; nothing called `claude` is on PATH.
    const bin = join(dir, 'installed-claude');
    writeFileSync(
      bin,
      `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" --fake-config "${cfg}" "$@"\n`,
      { mode: 0o755 },
    );
    const client = new ClaudeModelTransport({
      mode: 'subscription',
      env: {
        PATH: dirname(process.execPath),
        HOME: dir,
        CLAUDE_CONFIG_DIR: join(dir, 'login'),
        CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND: bin,
      },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });
    const result = await collectCompletion(
      client.stream({
        model: 'sonnet',
        effort: 'low',
        system: 'Be brief.',
        tools: [],
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    );
    expect(result.text).toBe('Found it.');
    expect(existsSync(record)).toBe(true);
  });

  it('gateway form creates a private empty CLAUDE_CONFIG_DIR, sets quiet traffic, skips extra usage, and cleans up', async () => {
    const dir = makeTemp('digger-gw-');
    const record = join(dir, 'gw-rec.json');
    const personalDir = join(dir, 'personal-login');
    const cfg = writeFakeConfig(dir, 'cfg.json', { recordPath: record, text: 'gateway ok' });

    const client = trackClient(
      new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'whombat-pod',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          CLAUDE_CONFIG_DIR: personalDir,
          WHOMBAT_MCP_TOKEN: 'leaked-mcp-token',
          ANTHROPIC_API_KEY: 'leaked-api-key',
        },
        tmpRoot: dir,
      }),
    );

    const done = await collectCompletion(
      client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hello gateway' }] }),
    );
    expect(done.text).toBe('gateway ok');

    const rec = JSON.parse(readFileSync(record, 'utf8'));
    expect(rec.env.ANTHROPIC_AUTH_TOKEN).toBe('whombat-pod');
    expect(rec.env.CLAUDE_CONFIG_DIR).not.toBe(personalDir);
    expect(rec.env.CLAUDE_CONFIG_DIR).toContain('digger-claude-gateway-');
    expect(rec.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
    expect(rec.env.DISABLE_TELEMETRY).toBe('1');
    expect(rec.env.DISABLE_ERROR_REPORTING).toBe('1');
    expect(rec.env.WHOMBAT_MCP_TOKEN).toBeUndefined();
    expect(rec.env.ANTHROPIC_API_KEY).toBeUndefined();
    // Private temporary gateway config dir was cleaned up after the call finished.
    expect(existsSync(rec.env.CLAUDE_CONFIG_DIR)).toBe(false);
  });

  it('streams tool headers before arguments, handles cut/broken tool JSON and buffered retry, refusals, and fast return', async () => {
    const dir = makeTemp('digger-stream-');
    const replies = [
      // Reply 0: invalid JSON tool arguments -> finish max_tokens, mark conversation buffered!
      [
        {
          type: 'message_start',
          message: { id: 'm0', role: 'assistant', content: [], usage: { input_tokens: 3, output_tokens: 0 } },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu_bad', name: `${TOOL_PREFIX}read_file`, input: {} },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"path": /bad}' },
        },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 3 } },
        { type: 'message_stop' },
      ],
      // Reply 1: retry -> eager_input_streaming is now omitted (buffered), valid tool call!
      [
        {
          type: 'message_start',
          message: { id: 'm1', role: 'assistant', content: [], usage: { input_tokens: 3, output_tokens: 0 } },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu_ok', name: `${TOOL_PREFIX}read_file`, input: {} },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"path":' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '"a.txt"}' },
        },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 3 } },
        { type: 'message_stop' },
      ],
      // Reply 2: refusal mid-tool-call -> stopReason refusal, tool call omitted from visible calls, request_id included!
      [
        {
          type: 'message_start',
          message: { id: 'm2', role: 'assistant', content: [], usage: { input_tokens: 3, output_tokens: 0 } },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tu_ref', name: `${TOOL_PREFIX}read_file`, input: {} },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"path": "/cut' },
        },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'refusal', stop_details: { category: 'cyber', explanation: 'Flagged' } },
          usage: { output_tokens: 2 },
        },
        { type: 'message_stop' },
      ],
    ];

    const upstream = await startUpstream((_body, _req, idx) => ({
      status: 200,
      headers: { 'request-id': `req_stream_${idx}` },
      sseEvents: replies[idx],
    }));

    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay' });
      const client = trackClient(
        new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: upstream.url,
          gatewayToken: 'tok',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
        }),
      );

      const req = {
        model: 'sonnet',
        tools: [
          {
            name: 'read_file',
            description: 'Read',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          },
        ],
        messages: [{ role: 'user' as const, content: 'read a.txt' }],
      };

      const bad = await collectCompletion(client.stream(req));
      expect(bad.stopReason).toBe('max_tokens');
      expect(bad.toolCalls).toEqual([
        { id: 'tu_bad', name: 'read_file', input: {}, rawArguments: '{"path": /bad}', unparsed: true },
      ]);

      const streamEvents: ModelEvent[] = [];
      for await (const ev of client.stream(req)) streamEvents.push(ev);
      const startIdx = streamEvents.findIndex((e) => e.type === 'tool_call_start');
      const deltaIdx = streamEvents.findIndex((e) => e.type === 'tool_call_delta');
      expect(startIdx).toBeGreaterThanOrEqual(0);
      expect(deltaIdx).toBeGreaterThan(startIdx);

      // Call 0 asked for eager_input_streaming; Call 1 (after invalid JSON) switched to buffered!
      expect(
        (upstream.bodies[0]?.tools as { eager_input_streaming?: boolean }[] | undefined)?.[0]
          ?.eager_input_streaming,
      ).toBe(true);
      expect(
        (upstream.bodies[1]?.tools as { eager_input_streaming?: boolean }[] | undefined)?.[0]
          ?.eager_input_streaming,
      ).toBeUndefined();

      const refusedEvents: ModelEvent[] = [];
      for await (const ev of client.stream(req)) refusedEvents.push(ev);
      const repairedArgs = refusedEvents
        .filter((e): e is Extract<ModelEvent, { type: 'tool_call_delta' }> => e.type === 'tool_call_delta')
        .map((e) => e.argumentsDelta)
        .join('');
      expect(JSON.parse(repairedArgs)).toEqual({ path: '/cut' });
      const finalRefused = refusedEvents.find(
        (e): e is Extract<ModelEvent, { type: 'message_complete' }> => e.type === 'message_complete',
      );
      expect(finalRefused?.stopReason).toBe('refusal');
      expect(finalRefused?.refusal).toBe('Flagged (request_id=req_stream_2)');
      expect(finalRefused?.message.toolCalls).toBeUndefined();
    } finally {
      await upstream.close();
    }
  });

  it('fast-returns on clean admitted result while draining and grace-killing a hanging child in background', async () => {
    const dir = makeTemp('digger-fast-');
    const readyFile = join(dir, 'hanging.pid');
    const upstream = await startUpstream(() => ({
      status: 200,
      sseEvents: [
        {
          type: 'message_start',
          message: { id: 'm', role: 'assistant', content: [], usage: { input_tokens: 1, output_tokens: 0 } },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'FAST' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ],
    }));

    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay', hangAfterResult: true, readyFile });
      const pool = new SlotPool();
      const client = trackClient(
        new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: upstream.url,
          gatewayToken: 'tok',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
          drainGraceMs: 120,
          slotPool: pool,
        }),
      );

      const started = performance.now();
      const done = await collectCompletion(
        client.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'fast' }] }),
      );
      expect(done.text).toBe('FAST');
      // Returned immediately without waiting for the hanging child!
      expect(performance.now() - started).toBeLessThan(1500);

      const childPid = Number((await waitForFile(readyFile)).trim());
      // Background drain kills it after drainGraceMs and releases the slot.
      const deadline = Date.now() + 3000;
      while ((isPidAlive(childPid) || pool.held > 0) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(isPidAlive(childPid)).toBe(false);
      expect(pool.held).toBe(0);
    } finally {
      await upstream.close();
    }
  });

  it('classifies native errors, missing CLI, logged-out CLI, 429 unified reset, and replay ack failures', async () => {
    const dir = makeTemp('digger-errs-');

    // Missing CLI -> 503 cli_missing.
    const missingClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: join(dir, 'no-such-claude'),
      env: { PATH: '/usr/bin:/bin', HOME: dir },
    });
    await expect(
      collectCompletion(
        missingClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] }),
      ),
    ).rejects.toMatchObject({ code: 'cli_missing', statusCode: 503 });

    // Logged out before upstream -> 401 logged_out + auth_revoked.
    const loggedOutCfg = writeFakeConfig(dir, 'lo.json', {
      nativeError: { code: 'authentication_failed', text: 'Not logged in' },
    });
    const loClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', loggedOutCfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });
    await expect(
      collectCompletion(loClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] })),
    ).rejects.toMatchObject({ code: 'logged_out', statusCode: 401, credentialState: 'auth_revoked' });

    // Upstream 429 with rejected unified window -> quota_exhausted + credentialUntil ISO.
    const resetEpoch = Math.floor(Date.parse('2032-05-01T10:00:00Z') / 1000);
    const upstream429 = await startUpstream(() => ({
      status: 429,
      headers: {
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-reset': String(resetEpoch),
      },
      rawBody: JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'limit hit' } }),
    }));
    try {
      const relayCfg = writeFakeConfig(dir, 'r429.json', { mode: 'relay' });
      const rlClient = new ClaudeModelTransport({
        mode: 'gateway',
        gatewayBaseUrl: upstream429.url,
        gatewayToken: 'tok',
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', relayCfg],
        env: { PATH: process.env.PATH, HOME: dir },
      });
      await expect(
        collectCompletion(rlClient.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'hi' }] })),
      ).rejects.toMatchObject({
        code: 'rate_limit',
        statusCode: 429,
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2032-05-01T10:00:00Z',
      });
    } finally {
      await upstream429.close();
    }

    // Native exit before replay acknowledgment includes stderr and exit code.
    const badAckCfg = writeFakeConfig(dir, 'ack.json', {
      exitBeforeAck: true,
      exitCode: 7,
      stderrLines: ['boom on replay'],
    });
    const ackClient = new ClaudeModelTransport({
      mode: 'subscription',
      command: [process.execPath, FAKE_CLAUDE, '--fake-config', badAckCfg],
      env: { PATH: process.env.PATH, HOME: dir },
      extraUsageStore: new ExtraUsageStore(),
      usageProbe: async () => ({ limits: { extra_usage: { is_enabled: false }, limits: [] }, reason: null }),
    });
    try {
      await collectCompletion(
        ackClient.stream({
          model: 'sonnet',
          messages: [
            { role: 'user', content: 'first' },
            { role: 'assistant', content: 'reply' },
            { role: 'user', content: 'second' },
          ],
        }),
      );
      expect.unreachable('should have failed on replay ack');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelTransportError);
      expect((err as Error).message).toContain('exit=7');
      expect((err as Error).message).toContain('boom on replay');
    }

    // Verify no leftover temp dirs from `createGatewayConfigDir` remain.
    expect(readdirSync(dir).filter((f) => f.startsWith('digger-claude-gateway-'))).toEqual([]);
  });

  it('sends `--model default` for the account default and names the model that answered', async () => {
    const dir = makeTemp('digger-answered-');
    const subscription = (cfg: string) =>
      trackClient(
        new ClaudeModelTransport({
          mode: 'subscription',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'login') },
          extraUsageStore: new ExtraUsageStore(),
          usageProbe: async () => ({
            limits: { extra_usage: { is_enabled: false }, limits: [] },
            reason: null,
          }),
        }),
      );
    const completeOf = async (client: ClaudeModelTransport) => {
      const events: ModelEvent[] = [];
      for await (const ev of client.stream({
        model: 'default',
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        events.push(ev);
      }
      return events.find((e) => e.type === 'message_complete');
    };

    // The answer's own model wins over the init line's.
    const record = join(dir, 'rec.json');
    const both = writeFakeConfig(dir, 'both.json', {
      recordPath: record,
      initModel: 'claude-opus-5-5[1m]',
      assistantModel: 'claude-opus-5-5',
    });
    const done = await completeOf(subscription(both));
    expect(done).toMatchObject({ type: 'message_complete', model: 'claude-opus-5-5' });
    const rec = JSON.parse(readFileSync(record, 'utf8'));
    expect(rec.argv[rec.argv.indexOf('--model') + 1]).toBe('default');

    // Only the init line names it; a synthetic answer's name is never reported.
    const initOnly = writeFakeConfig(dir, 'init.json', {
      initModel: 'claude-sonnet-5-5[1m]',
      assistantModel: '<synthetic>',
    });
    expect(await completeOf(subscription(initOnly))).toMatchObject({ model: 'claude-sonnet-5-5[1m]' });

    // Nothing names a model: none is reported.
    const silent = writeFakeConfig(dir, 'silent.json', {});
    expect(await completeOf(subscription(silent))).not.toHaveProperty('model');
  });

  it('names the model of the upstream reply the admission relay captured', async () => {
    const dir = makeTemp('digger-answered-relay-');
    const upstream = await startUpstream(() => ({
      status: 200,
      sseEvents: [
        {
          type: 'message_start',
          message: {
            id: 'msg_1',
            role: 'assistant',
            model: 'claude-opus-5-5',
            content: [],
            usage: { input_tokens: 3, output_tokens: 0 },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ],
    }));
    try {
      const cfg = writeFakeConfig(dir, 'cfg.json', { mode: 'relay', initModel: 'claude-sonnet-5-5' });
      const client = trackClient(
        new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: upstream.url,
          gatewayToken: 'turn-token-1',
          command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfg],
          env: { PATH: process.env.PATH, HOME: dir },
        }),
      );
      const events: ModelEvent[] = [];
      for await (const ev of client.stream({
        model: 'default',
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        events.push(ev);
      }
      expect(events.find((e) => e.type === 'message_complete')).toMatchObject({ model: 'claude-opus-5-5' });
    } finally {
      await upstream.close();
    }
  });
});
