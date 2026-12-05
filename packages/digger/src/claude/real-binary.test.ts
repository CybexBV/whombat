/**
 * Offline verification against the real pinned Claude Code binary (wired into the latest-tested
 * clients job so a Claude Code release that breaks Digger's protocol is caught before shipping).
 * Skipped when no pinned Claude binary is present or when mount-namespace isolation is unavailable.
 */
import { spawnSync } from 'node:child_process';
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
  watch,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectCompletion } from '../model/index.js';
import {
  applyTrafficPolicy,
  buildSanitizedEnvForSpare,
  bundledClaudeBinary,
  type ClaudeCallMetrics,
  ClaudeModelTransport,
  ClaudeSparePool,
  cliEnv,
  computeSpareKey,
  ExtraUsageStore,
  hashSubscriptionCredentials,
  isPidAlive,
  killProcessTree,
  liveTreePids,
  nativeModel,
  probeClaudeUsage,
  SPARE_PLACEHOLDER_TOKEN,
  type SpareSpawnSpec,
  TOOL_PREFIX,
  withLoginIdentity,
} from './index.js';
import { waitForExit } from './process-io.js';
import { drainingProcessCount } from './process-tree.js';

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

/** Our processes whose environment names `home` as HOME: a test's Claude Code and whatever it started. */
function processesWithHome(home: string): number[] {
  const out: number[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0').includes(`HOME=${home}`))
        out.push(Number(entry));
    } catch {
      // Gone already, or not ours to read.
    }
  }
  return out;
}

/** Waits for a JSON file to appear and parse cleanly using event-driven fs.watch (no blind sleep). */
async function waitForJsonFile<T>(filePath: string, timeoutMs = 15_000): Promise<T> {
  const tryRead = (): T | null => {
    if (!existsSync(filePath)) return null;
    try {
      const raw = readFileSync(filePath, 'utf8');
      if (!raw.trim()) return null;
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  };
  const immediate = tryRead();
  if (immediate !== null) return immediate;

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    const done = (val: T | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      watcher.close();
      if (val instanceof Error) reject(val);
      else resolve(val);
    };
    const watcher = watch(dirname(filePath), () => {
      const parsed = tryRead();
      if (parsed !== null) done(parsed);
    });
    const timer = setTimeout(() => done(new Error(`Timed out waiting for ${filePath}`)), timeoutMs);
    timer.unref?.();
    const afterWatch = tryRead();
    if (afterWatch !== null) done(afterWatch);
  });
}

/**
 * Waits until the Claude Code processes the transport left to exit by themselves have ended. A turn returns as soon as
 * its answer is in, and Claude Code then still writes its logs in its home, a test's folder: removing the folder while
 * it does so fails with “Directory not empty”.
 */
async function processesEnded(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (drainingProcessCount() > 0) {
    if (Date.now() > deadline) throw new Error('Claude Code processes were still exiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

afterEach(async () => {
  await processesEnded();
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
}, 20_000);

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
        const callMetrics: ClaudeCallMetrics[] = [];
        const client = new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: `http://127.0.0.1:${port}/ai-gateway/claude`,
          gatewayToken: 'offline-test-token',
          command: cmd,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
          tmpRoot: dir,
          timeoutMs: 30_000,
          onMetrics: (m) => callMetrics.push(m),
        });
        const pool = client.sparePool as ClaudeSparePool;

        const tools = [
          {
            name: 'lookup_code',
            description: 'Looks up a verification code.',
            inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
          },
        ];

        try {
          // Turn 1: model responds with a tool call -> real Claude stops at --max-turns 1 and warms a spare.
          const warmedPromise = pool.waitForEvent((ev) => ev.type === 'warmed', 15_000);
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
          expect(turn1.usage.admission?.usedSpare).toBe(false);

          // Wait for the prewarmed real Claude spare and verify it holds only the placeholder token while idle.
          const warmed = await warmedPromise;
          const sparePid = warmed.type === 'warmed' ? warmed.pid : -1;
          const idleSnap = pool.inspect();
          if (!idleSnap) throw new Error('expected prewarmed idle spare');
          expect(idleSnap.bound).toBe(false);
          expect(idleSnap.env.ANTHROPIC_AUTH_TOKEN).toBe(SPARE_PLACEHOLDER_TOKEN);

          // Verify the advertised tool reached the fake Messages API with eager_input_streaming enabled.
          const wireTools =
            (receivedBodies[0]?.tools as { name: string; eager_input_streaming?: boolean }[]) ?? [];
          const advertised = wireTools.find((t) => t.name === `${TOOL_PREFIX}lookup_code`);
          expect(advertised).toBeDefined();
          expect(advertised?.eager_input_streaming).toBe(true);

          // Turn 2: takes the prewarmed real Claude Code spare, replays turn 1 + tool_result!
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
          expect(turn2.usage.admission?.usedSpare).toBe(true);
          expect(callMetrics[1]?.usedSpare).toBe(true);
          expect(callMetrics[1]?.childPid).toBe(sparePid);
          expect(receivedBodies).toHaveLength(2);
          const replayedJson = JSON.stringify(receivedBodies[1]?.messages ?? []);
          expect(replayedJson).toContain('toolu_real_01');
          expect(replayedJson).toContain('ALPHA-99');
        } finally {
          const remainingSparePid = pool.inspect()?.pid ?? null;
          await client.close();
          if (remainingSparePid !== null) {
            expect(isPidAlive(remainingSparePid)).toBe(false);
            expect(liveTreePids(remainingSparePid).filter((p) => p !== process.pid)).toEqual([]);
          }
        }
      } finally {
        await new Promise<void>((r) => peer.close(() => r()));
      }
    }, 60_000);

    it('prewarms a credential-free subscription spare on real Claude Code, binds login at use, and cleans up on close', async () => {
      const dir = makeTemp('digger-real-sub-spare-');
      const realLoginDir = join(dir, 'real-login');
      mkdirSync(realLoginDir, { recursive: true, mode: 0o700 });
      const credsFile = join(realLoginDir, '.credentials.json');
      const fakeAccessToken = 'sk-ant-oat01-real-binary-offline-test';
      const credsJson = JSON.stringify({
        claudeAiOauth: {
          accessToken: fakeAccessToken,
          refreshToken: 'sk-ant-ort01-real-binary-offline-refresh',
          expiresAt: Date.now() + 3_600_000,
          scopes: ['user:inference', 'user:profile'],
          subscriptionType: 'max',
        },
      });
      writeFileSync(credsFile, credsJson, { mode: 0o600 });

      const seenAuth: (string | undefined)[] = [];
      const peer = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) {
            res.writeHead(404);
            res.end();
            return;
          }
          const idx = seenAuth.length;
          seenAuth.push(req.headers.authorization);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'request-id': `req_realsub_${idx}`,
          });
          const events = [
            {
              type: 'message_start',
              message: {
                id: `msg_sub_${idx}`,
                type: 'message',
                role: 'assistant',
                model: 'claude-sonnet-5-5',
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 10, output_tokens: 0 },
              },
            },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: `SUB_REAL_${idx}` },
            },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 4 },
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
          mode: 'subscription',
          claudeConfigDir: realLoginDir,
          upstreamUrl: `http://127.0.0.1:${port}`,
          telemetry: false,
          command: cmd,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
          tmpRoot: dir,
          timeoutMs: 30_000,
          extraUsageStore: new ExtraUsageStore(),
          usageProbe: async () => ({
            limits: { extra_usage: { is_enabled: false }, limits: [] },
            reason: null,
          }),
        });
        const pool = client.sparePool as ClaudeSparePool;

        try {
          const warmed1Promise = pool.waitForEvent((ev) => ev.type === 'warmed', 15_000);
          const turn1 = await collectCompletion(
            client.stream({
              model: 'sonnet',
              effort: 'low',
              system: 'Offline subscription spare test.',
              messages: [{ role: 'user', content: 'First' }],
            }),
          );
          expect(turn1.text).toBe('SUB_REAL_0');
          expect(turn1.usage.admission?.usedSpare).toBe(false);

          const warmed1 = await warmed1Promise;
          const sparePid1 = warmed1.type === 'warmed' ? warmed1.pid : -1;
          const snap = pool.inspect();
          if (!snap) throw new Error('expected prewarmed idle subscription spare');
          expect(snap.bound).toBe(false);
          // While idle, CLAUDE_CONFIG_DIR is an owned symlink pointing at an empty 0700 idle folder (no credentials).
          expect(lstatSync(snap.configDir).isSymbolicLink()).toBe(true);
          expect(realpathSync(snap.configDir)).toBe(realpathSync(snap.idleConfigDir));
          expect(statSync(snap.idleConfigDir).mode & 0o777).toBe(0o700);
          expect(readdirSync(snap.idleConfigDir)).not.toContain('.credentials.json');
          expect(snap.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
          expect(snap.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();

          const warmed2Promise = pool.waitForEvent((ev) => ev.type === 'warmed', 15_000);
          const turn2 = await collectCompletion(
            client.stream({
              model: 'sonnet',
              effort: 'low',
              system: 'Offline subscription spare test.',
              messages: [
                { role: 'user', content: 'First' },
                turn1.message,
                { role: 'user', content: 'Second' },
              ],
            }),
          );
          expect(turn2.text).toBe('SUB_REAL_1');
          expect(turn2.usage.admission?.usedSpare).toBe(true);
          expect(seenAuth).toEqual([`Bearer ${fakeAccessToken}`, `Bearer ${fakeAccessToken}`]);
          expect(sparePid1).toBeGreaterThan(0);

          const warmed2 = await warmed2Promise;
          const sparePid2 = warmed2.type === 'warmed' ? warmed2.pid : -1;
          await client.close();
          expect(isPidAlive(sparePid2)).toBe(false);
          expect(liveTreePids(sparePid2).filter((p) => p !== process.pid)).toEqual([]);
          // Owner's real login file remains a regular file and completely untouched after spare cleanup.
          expect(lstatSync(credsFile).isFile()).toBe(true);
          expect(lstatSync(credsFile).isSymbolicLink()).toBe(false);
          expect(readFileSync(credsFile, 'utf8')).toBe(credsJson);
        } finally {
          await client.close();
        }
      } finally {
        await new Promise<void>((r) => peer.close(() => r()));
      }
    }, 60_000);

    it('swaps an idle real Claude Code spare onto a test login folder: sends the swapped token through the relay and writes .claude.json into the swapped folder, not the idle folder', async () => {
      const dir = makeTemp('digger-real-sub-swap-');
      const swappedLoginDir = join(dir, 'swapped-login');
      mkdirSync(swappedLoginDir, { recursive: true, mode: 0o700 });
      const credsFile = join(swappedLoginDir, '.credentials.json');
      const fakeAccessToken = 'sk-ant-oat01-real-binary-folder-swap-proof';
      const credsJson = JSON.stringify({
        claudeAiOauth: {
          accessToken: fakeAccessToken,
          refreshToken: 'sk-ant-ort01-real-binary-folder-swap-refresh',
          expiresAt: Date.now() + 2 * 3_600_000,
          scopes: ['user:inference', 'user:profile'],
          subscriptionType: 'max',
        },
      });
      writeFileSync(credsFile, credsJson, { mode: 0o600 });
      expect(readdirSync(swappedLoginDir)).toEqual(['.credentials.json']);

      const seenAuth: (string | undefined)[] = [];
      const peer = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1');
          if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) {
            res.writeHead(404);
            res.end();
            return;
          }
          seenAuth.push(req.headers.authorization);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'request-id': 'req_realsub_swap_proof',
          });
          const events = [
            {
              type: 'message_start',
              message: {
                id: 'msg_sub_swap_0',
                type: 'message',
                role: 'assistant',
                model: 'claude-sonnet-5-5',
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 10, output_tokens: 0 },
              },
            },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'SWAP_PROOF_OK' } },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 4 },
            },
            { type: 'message_stop' },
          ];
          for (const ev of events) res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
          res.end();
        });
      });
      await new Promise<void>((r) => peer.listen(0, '127.0.0.1', r));
      const port = (peer.address() as { port: number }).port;

      const pool = new ClaudeSparePool();
      try {
        const baseEnv = withLoginIdentity(
          cliEnv({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir }),
          process.env,
        );
        applyTrafficPolicy(baseEnv, { telemetry: false });
        baseEnv.ENABLE_TOOL_SEARCH = 'false';
        baseEnv.CLAUDE_CODE_MAX_RETRIES = '0';
        baseEnv.DISABLE_AUTO_COMPACT = '1';
        baseEnv.DISABLE_COMPACT = '1';
        baseEnv.CLAUDE_CODE_TOTAL_TOKENS_REMINDER = 'off';
        baseEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
        baseEnv.CLAUDE_CODE_DISABLE_CLAUDE_MDS = '1';

        const spec: SpareSpawnSpec = {
          mode: 'subscription',
          upstreamUrl: `http://127.0.0.1:${port}`,
          realConfigDir: swappedLoginDir,
          credentialDigest: hashSubscriptionCredentials(swappedLoginDir),
          telemetry: false,
          proxy: null,
          ca: undefined,
          resolvedCmd: isolatedClaudeCommand(dir, pinnedBin as string),
          cwd: dir,
          tmpRoot: dir,
          resolvedNativeModel: nativeModel('sonnet'),
          effort: 'low',
          sessionId: '11111111-1111-4111-8111-111111111111',
          systemPrompt: 'Offline folder swap proof.',
          extraBodyEncoded: '{}',
          manifest: [],
          sanitizedEnv: buildSanitizedEnvForSpare(baseEnv),
        };
        const key = computeSpareKey(spec);

        await pool.warm(spec);
        const snap = pool.inspect();
        if (!snap) throw new Error('expected idle subscription spare');
        expect(snap.bound).toBe(false);
        expect(lstatSync(snap.configDir).isSymbolicLink()).toBe(true);
        expect(realpathSync(snap.configDir)).toBe(realpathSync(snap.idleConfigDir));
        expect(statSync(snap.idleConfigDir).mode & 0o777).toBe(0o700);
        expect(readdirSync(snap.idleConfigDir)).not.toContain('.credentials.json');

        // Wait until the idle Claude Code process has booted and initialized its idle config folder.
        const idleClaudeJsonPath = join(snap.idleConfigDir, '.claude.json');
        await waitForJsonFile<Record<string, unknown>>(idleClaudeJsonPath);

        const claimed = await pool.take(key);
        if (!claimed) throw new Error('expected to claim the idle subscription spare');

        try {
          // Atomically swap CLAUDE_CONFIG_DIR symlink from idleConfigDir -> swappedLoginDir.
          claimed.bindSubscriptionConfig(swappedLoginDir);
          expect(lstatSync(claimed.stagingConfigDir).isSymbolicLink()).toBe(true);
          expect(realpathSync(claimed.stagingConfigDir)).toBe(realpathSync(swappedLoginDir));

          claimed.relay.bind({ timeoutMs: 30_000 });
          claimed.child.stdin.write(
            `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Ping' }] } })}\n`,
          );
          claimed.child.stdin.end();

          const exitCode = await waitForExit(claimed.child, 30_000);
          expect(exitCode).toBe(0);

          // Proof 1: the request reaching the relay/fake upstream carries the swapped-in fake token.
          expect(claimed.relay.used).toBe(true);
          expect(claimed.relay.status).toBe(200);
          expect(seenAuth).toEqual([`Bearer ${fakeAccessToken}`]);

          // Proof 2: `.claude.json` written during the call lands in the swapped-in folder, not the idle folder.
          const swappedClaudeJsonPath = join(swappedLoginDir, '.claude.json');
          expect(existsSync(swappedClaudeJsonPath)).toBe(true);
          expect(lstatSync(swappedClaudeJsonPath).isFile()).toBe(true);
          expect(lstatSync(swappedClaudeJsonPath).isSymbolicLink()).toBe(false);
          const swappedClaudeJson = JSON.parse(readFileSync(swappedClaudeJsonPath, 'utf8')) as Record<
            string,
            unknown
          >;
          const idleClaudeJson = JSON.parse(readFileSync(idleClaudeJsonPath, 'utf8')) as Record<
            string,
            unknown
          >;
          expect(swappedClaudeJson).toHaveProperty('pluginUsage');
          expect(swappedClaudeJson).toHaveProperty('cachedExtraUsageDisabledReason');
          expect(idleClaudeJson).not.toHaveProperty('pluginUsage');
          expect(idleClaudeJson).not.toHaveProperty('cachedExtraUsageDisabledReason');
          expect(readdirSync(claimed.idleConfigDir)).not.toContain('.credentials.json');

          // `.credentials.json` in the swapped-in folder stayed a regular file and untouched.
          expect(lstatSync(credsFile).isFile()).toBe(true);
          expect(lstatSync(credsFile).isSymbolicLink()).toBe(false);
          expect(readFileSync(credsFile, 'utf8')).toBe(credsJson);
        } finally {
          if (claimed.child.exitCode === null && claimed.child.signalCode === null) {
            await killProcessTree(claimed.child, { graceMs: 0, hardWaitMs: 2000 });
          }
          await claimed.relay.close();
          claimed.cleanupReqDir();
          claimed.cleanupStagingDir();
        }

        // Cleanup removed our symlink and empty/idle folder without touching anything in swappedLoginDir.
        expect(() => lstatSync(claimed.stagingConfigDir)).toThrow();
        expect(existsSync(claimed.idleConfigDir)).toBe(false);
        expect(existsSync(swappedLoginDir)).toBe(true);
        expect(readFileSync(credsFile, 'utf8')).toBe(credsJson);
        expect(existsSync(join(swappedLoginDir, '.claude.json'))).toBe(true);
      } finally {
        await pool.close();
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
      let onInFlight = (): void => {};
      const hangingPeer = http.createServer((req, res) => {
        req.resume();
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) {
          res.writeHead(404);
          res.end();
          return;
        }
        // The call is in flight now: note its processes, press Stop, and hold the response open.
        onInFlight();
        void hangGate.then(() => {
          if (!res.destroyed) res.end();
        });
      });
      await new Promise<void>((r) => hangingPeer.listen(0, '127.0.0.1', r));
      const port = (hangingPeer.address() as { port: number }).port;

      try {
        const ac = new AbortController();
        // The call's processes are the ones running with this test's home: the probe above already ended.
        const earlier = new Set(processesWithHome(dir));
        let inFlight: number[] = [];
        onInFlight = () => {
          inFlight = processesWithHome(dir).filter((pid) => !earlier.has(pid));
          ac.abort();
        };
        const client = new ClaudeModelTransport({
          mode: 'gateway',
          gatewayBaseUrl: `http://127.0.0.1:${port}/ai-gateway/claude`,
          gatewayToken: 'offline-cancel-token',
          command: cmd,
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir },
          tmpRoot: dir,
          timeoutMs: 20_000,
          spare: false,
        });

        let sawCancel = false;
        const stream = client.stream({
          model: 'sonnet',
          tools: [{ name: 'noop', description: 'Noop', inputSchema: { type: 'object', properties: {} } }],
          messages: [{ role: 'user', content: 'Wait forever' }],
          signal: ac.signal,
        });
        for await (const ev of stream) {
          if (ev.type === 'error' && ev.error.code === 'cancelled') sawCancel = true;
        }

        expect(sawCancel).toBe(true);
        expect(inFlight.length).toBeGreaterThan(0);
        expect(inFlight.filter((pid) => isPidAlive(pid))).toEqual([]);
      } finally {
        releaseHang();
        await new Promise<void>((r) => hangingPeer.close(() => r()));
      }
    }, 60_000);
  },
);
