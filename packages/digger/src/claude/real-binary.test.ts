/**
 * Offline verification against the real pinned Claude Code binary (wired into the latest-tested
 * clients job so a Claude Code release that breaks Digger's protocol is caught before shipping).
 * Skipped when no pinned Claude binary is present or when mount-namespace isolation is unavailable.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectCompletion } from '../model/index.js';
import {
  bundledClaudeBinary,
  ClaudeModelTransport,
  liveTreePids,
  probeClaudeUsage,
  TOOL_PREFIX,
} from './index.js';

const pinnedBin = process.env.WHOMBAT_CLAUDE_PATH?.trim() || bundledClaudeBinary();
const hasBinary = Boolean(pinnedBin && existsSync(pinnedBin));
const hasHostPolicy = existsSync('/etc/claude-code');
const canIsolate = !hasHostPolicy || spawnSync('unshare', ['-rm', 'true']).status === 0;

const temps: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Wraps the real Claude binary with an empty read-only `/etc/claude-code` when host policy exists. */
function isolatedClaudeCommand(dir: string, binary: string): string[] {
  if (!hasHostPolicy) return [binary];
  const wrapper = join(dir, 'without-host-policy.sh');
  writeFileSync(
    wrapper,
    '#!/bin/sh\nif [ -d /etc/claude-code ]; then mount -t tmpfs -o ro none /etc/claude-code || exit 97; fi\nexec "$@"\n',
    'utf8',
  );
  chmodSync(wrapper, 0o755);
  return ['unshare', '-rm', wrapper, binary];
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

describe.skipIf(!hasBinary || !canIsolate)(
  'real pinned Claude Code binary offline compatibility (clients channel gate)',
  () => {
    it('drives real Claude Code through history replay, inert MCP tools, tool_use stop, and one-call admission', async () => {
      const dir = makeTemp('digger-real-bin-');
      const receivedBodies: Record<string, unknown>[] = [];
      let callIdx = 0;

      const peer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) {
            res.writeHead(404);
            res.end();
            return;
          }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          receivedBodies.push(body);
          const idx = callIdx++;

          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'request-id': `req_realbin_${idx}`,
          });

          const events =
            idx === 0
              ? [
                  {
                    type: 'message_start',
                    message: {
                      id: 'msg_real_0',
                      type: 'message',
                      role: 'assistant',
                      model: body.model,
                      content: [],
                      stop_reason: null,
                      stop_sequence: null,
                      usage: {
                        input_tokens: 40,
                        output_tokens: 0,
                        cache_read_input_tokens: 120,
                        cache_creation_input_tokens: 30,
                      },
                    },
                  },
                  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                  {
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'text_delta', text: 'Checking code.' },
                  },
                  { type: 'content_block_stop', index: 0 },
                  {
                    type: 'content_block_start',
                    index: 1,
                    content_block: {
                      type: 'tool_use',
                      id: 'toolu_real_01',
                      name: `${TOOL_PREFIX}lookup_code`,
                      input: {},
                    },
                  },
                  {
                    type: 'content_block_delta',
                    index: 1,
                    delta: { type: 'input_json_delta', partial_json: '{"key":"alpha"}' },
                  },
                  { type: 'content_block_stop', index: 1 },
                  {
                    type: 'message_delta',
                    delta: { stop_reason: 'tool_use', stop_sequence: null },
                    usage: { output_tokens: 12 },
                  },
                  { type: 'message_stop' },
                ]
              : [
                  {
                    type: 'message_start',
                    message: {
                      id: 'msg_real_1',
                      type: 'message',
                      role: 'assistant',
                      model: body.model,
                      content: [],
                      stop_reason: null,
                      stop_sequence: null,
                      usage: {
                        input_tokens: 15,
                        output_tokens: 0,
                        cache_read_input_tokens: 170,
                        cache_creation_input_tokens: 0,
                      },
                    },
                  },
                  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
                  {
                    type: 'content_block_delta',
                    index: 0,
                    delta: { type: 'text_delta', text: 'REPLAY_VERIFIED' },
                  },
                  { type: 'content_block_stop', index: 0 },
                  {
                    type: 'message_delta',
                    delta: { stop_reason: 'end_turn', stop_sequence: null },
                    usage: { output_tokens: 5 },
                  },
                  { type: 'message_stop' },
                ];

          for (const ev of events) res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          res.end();
        });
      });

      await new Promise<void>((r) => peer.listen(0, '127.0.0.1', r));
      const port = (peer.address() as { port: number }).port;

      try {
        const cmd = isolatedClaudeCommand(dir, pinnedBin as string);
        const client = new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: `http://127.0.0.1:${port}/ai-gateway/claude`,
          gatewayToken: 'offline-test-token',
          command: cmd,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
          tmpRoot: dir,
          timeoutMs: 30_000,
        });

        const tools = [
          {
            name: 'lookup_code',
            description: 'Looks up a verification code.',
            inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
          },
        ];

        // Turn 1: model responds with a tool call -> real Claude stops at --max-turns 1 and returns tool_use.
        const turn1 = await collectCompletion(
          client.stream({
            model: 'sonnet',
            effort: 'low',
            system: 'You are an offline test assistant.',
            tools,
            messages: [{ role: 'user', content: 'Look up alpha.' }],
          }),
        );

        expect(turn1.stopReason).toBe('tool_use');
        expect(turn1.text).toBe('Checking code.');
        expect(turn1.toolCalls).toEqual([
          { id: 'toolu_real_01', name: 'lookup_code', input: { key: 'alpha' } },
        ]);
        expect(turn1.usage.inputTokens).toBe(190);
        expect(turn1.usage.cacheReadTokens).toBe(120);
        expect(turn1.usage.cacheWriteTokens).toBe(30);
        expect(turn1.usage.admission?.upstreamRequests).toBe(1);
        expect(turn1.usage.admission?.blockedRequests).toBe(0);

        // Verify the advertised tool reached the fake Messages API with eager_input_streaming enabled.
        const wireTools =
          (receivedBodies[0]?.tools as { name: string; eager_input_streaming?: boolean }[]) ?? [];
        const advertised = wireTools.find((t) => t.name === `${TOOL_PREFIX}lookup_code`);
        expect(advertised).toBeDefined();
        expect(advertised?.eager_input_streaming).toBe(true);

        // Turn 2: replay turn 1 + tool_result through real Claude Code -> upstream receives full history!
        const turn2 = await collectCompletion(
          client.stream({
            model: 'sonnet',
            effort: 'low',
            system: 'You are an offline test assistant.',
            tools,
            messages: [
              { role: 'user', content: 'Look up alpha.' },
              turn1.message,
              { role: 'tool', toolCallId: 'toolu_real_01', content: '{"code":"ALPHA-99"}' },
            ],
          }),
        );

        expect(turn2.stopReason).toBe('end_turn');
        expect(turn2.text).toBe('REPLAY_VERIFIED');
        expect(turn2.usage.admission?.upstreamRequests).toBe(1);
        expect(receivedBodies).toHaveLength(2);
        const replayedJson = JSON.stringify(receivedBodies[1]?.messages ?? []);
        expect(replayedJson).toContain('toolu_real_01');
        expect(replayedJson).toContain('ALPHA-99');
      } finally {
        await new Promise<void>((r) => peer.close(() => r()));
      }
    }, 60_000);

    it('handles zero-inference get_usage protocol and clean AbortSignal process-tree kill on real Claude Code', async () => {
      const dir = makeTemp('digger-real-ctrl-');
      const cmd = isolatedClaudeCommand(dir, pinnedBin as string);

      // 1. Zero-inference get_usage on an empty config dir returns a clean "no subscription login" refusal (no crash).
      const emptyCfg = join(dir, 'empty-cfg');
      const usageRes = await probeClaudeUsage({
        command: cmd,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, CLAUDE_CONFIG_DIR: emptyCfg },
        upstreamUrl: 'http://127.0.0.1:1',
        timeoutMs: 15_000,
        tmpRoot: dir,
      });
      expect(usageRes.limits).toBeNull();
      expect(usageRes.reason).toBeTruthy();

      // 2. AbortSignal cancels an in-flight call (with inert-mcp.mjs running) and leaves zero surviving PIDs.
      let releaseHang!: () => void;
      const hangGate = new Promise<void>((r) => {
        releaseHang = r;
      });
      const hangingPeer = http.createServer((req, res) => {
        req.resume();
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) {
          res.writeHead(404);
          res.end();
          return;
        }
        // Hold response open until aborted.
        void hangGate.then(() => {
          if (!res.destroyed) res.end();
        });
      });
      await new Promise<void>((r) => hangingPeer.listen(0, '127.0.0.1', r));
      const port = (hangingPeer.address() as { port: number }).port;

      try {
        let childPid: number | null = null;
        const ac = new AbortController();
        const client = new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: `http://127.0.0.1:${port}/ai-gateway/claude`,
          gatewayToken: 'offline-cancel-token',
          command: cmd,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
          tmpRoot: dir,
          timeoutMs: 20_000,
          onMetrics: (m) => {
            childPid = m.childPid;
          },
        });

        let sawCancel = false;
        const stream = client.stream({
          model: 'sonnet',
          tools: [{ name: 'noop', description: 'Noop', inputSchema: { type: 'object', properties: {} } }],
          messages: [{ role: 'user', content: 'Wait forever' }],
          signal: ac.signal,
        });
        const cancelTimer = setTimeout(() => ac.abort(), 350);
        cancelTimer.unref?.();
        try {
          for await (const ev of stream) {
            if (ev.type === 'error' && ev.error.code === 'cancelled') sawCancel = true;
          }
        } finally {
          clearTimeout(cancelTimer);
        }

        expect(sawCancel).toBe(true);
        if (childPid !== null) {
          expect(liveTreePids(childPid).filter((p) => p !== process.pid)).toEqual([]);
        }
      } finally {
        releaseHang();
        await new Promise<void>((r) => hangingPeer.close(() => r()));
      }
    }, 60_000);
  },
);
