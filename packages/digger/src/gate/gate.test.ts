import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseGateArgs, runClaudeGate, SPARE_DROP_THRESHOLD_MS } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(here, '..', 'claude', 'testing', 'fake-claude.mjs');

const temps: string[] = [];
function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

async function startMockGateway() {
  const seenAuth: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seenAuth.push(req.headers.authorization);
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const nonceMatch = /GATE_[A-F0-9]{8}/.exec(bodyText);
      const replyText = nonceMatch ? nonceMatch[0] : 'OK';
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'request-id': 'req_gate_mock' });
      const events = [
        {
          type: 'message_start',
          message: {
            id: 'msg_g',
            role: 'assistant',
            content: [],
            usage: {
              input_tokens: 10,
              output_tokens: 0,
              cache_read_input_tokens: 5,
              cache_creation_input_tokens: 0,
            },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: replyText } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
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
    seenAuth,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop() as string, { recursive: true, force: true });
  }
});

describe('Claude gate runner and CLI parser', () => {
  it('passes all four gate conditions on gateway route and recommends keep when spare saves >= 100 ms', async () => {
    const dir = makeTemp('digger-gate-gw-');
    const gw = await startMockGateway();
    try {
      // Simulate 180 ms cold-start work before first query: fresh pays it, prewarmed spare skips it!
      const cfgPath = join(dir, 'fake.json');
      writeFileSync(cfgPath, JSON.stringify({ mode: 'relay', startupDelayMs: 180 }), 'utf8');

      const report = await runClaudeGate({
        route: 'gateway',
        gatewayBaseUrl: gw.url,
        gatewayToken: 'gate-real-token',
        model: 'sonnet',
        effort: 'low',
        runs: 2,
        prewarmWaitMs: 220,
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgPath],
        env: { PATH: process.env.PATH, HOME: dir },
        tmpRoot: dir,
      });

      expect(report.passed).toBe(true);
      expect(report.conditions.historyReplay.passed).toBe(true);
      expect(report.conditions.oneCallPerRequest.passed).toBe(true);
      expect(report.conditions.stopKillsTree.passed).toBe(true);
      expect(report.conditions.extraUsageRefusal.passed).toBe(true);
      expect(report.fresh.runs).toHaveLength(2);
      expect(report.fresh.summary.toFirstTextMs.medianMs).not.toBeNull();
      expect(report.spare.compatible).toBe(true);
      expect(report.spare.heldNoLoginUntilUsed).toBe(true);
      expect(report.spare.dropThresholdMs).toBe(SPARE_DROP_THRESHOLD_MS);
      expect((report.spare.savingFirstTextMs ?? 0) >= SPARE_DROP_THRESHOLD_MS).toBe(true);
      expect(report.spare.keepSpare).toBe(true);
      expect(report.spare.recommendation).toBe('keep');
      // Spare substituted the real gateway token onto the relay only on use (never sent placeholder upstream).
      expect(gw.seenAuth.every((a) => a === 'Bearer gate-real-token')).toBe(true);
    } finally {
      await gw.close();
    }
  }, 30_000);

  it('passes all four gate conditions on subscription route and recommends drop when spare saves < 100 ms', async () => {
    const dir = makeTemp('digger-gate-sub-');
    const gw = await startMockGateway();
    try {
      const cfgPath = join(dir, 'fake-fast.json');
      writeFileSync(
        cfgPath,
        JSON.stringify({
          mode: 'relay',
          startupDelayMs: 0,
          usageResponse: {
            rate_limits_available: true,
            rate_limits: { extra_usage: { is_enabled: false }, limits: [{ kind: 'session', percent: 10 }] },
          },
        }),
        'utf8',
      );
      const loginDir = join(dir, 'login');
      const report = await runClaudeGate({
        route: 'subscription',
        claudeConfigDir: loginDir,
        upstreamUrl: gw.url,
        model: 'sonnet',
        effort: 'low',
        runs: 2,
        prewarmWaitMs: 40,
        command: [process.execPath, FAKE_CLAUDE, '--fake-config', cfgPath],
        env: { PATH: process.env.PATH, HOME: dir },
        tmpRoot: dir,
      });

      expect(report.passed).toBe(true);
      expect(report.conditions.extraUsageRefusal.passed).toBe(true);
      expect(report.spare.compatible).toBe(true);
      expect(report.spare.keepSpare).toBe(false);
      expect(report.spare.recommendation).toBe('drop');
    } finally {
      await gw.close();
    }
  }, 30_000);

  it('parses CLI arguments and rejects unknown options', () => {
    const parsed = parseGateArgs([
      '--route',
      'gateway',
      '--model',
      'opus',
      '--effort',
      'medium',
      '--runs',
      '5',
      '--prewarm-ms',
      '300',
      '--gateway-url',
      'http://127.0.0.1:47104/ai-gateway/claude',
      '--gateway-token',
      'whombat-pod',
      '--out',
      'report.json',
    ]);
    expect(parsed.help).toBe(false);
    if (!parsed.help) {
      expect(parsed.outFile).toBe('report.json');
      expect(parsed.options.route).toBe('gateway');
      expect(parsed.options.model).toBe('opus');
      expect(parsed.options.effort).toBe('medium');
      expect(parsed.options.runs).toBe(5);
      expect(parsed.options.prewarmWaitMs).toBe(300);
    }

    expect(parseGateArgs(['--help'])).toEqual({ help: true });
    expect(parseGateArgs(['--', '--help'])).toEqual({ help: true });
    const autoGw = parseGateArgs([], { WHOMBAT_MCP_TOKEN: 'pod-tok' });
    expect(autoGw.help).toBe(false);
    if (!autoGw.help) expect(autoGw.options.route).toBe('gateway');
    const autoSub = parseGateArgs([], { WHOMBAT_MCP_TOKEN: 'pod-tok', CLAUDE_CONFIG_DIR: '/tmp/claude' });
    expect(autoSub.help).toBe(false);
    if (!autoSub.help) expect(autoSub.options.route).toBe('subscription');
    expect(() => parseGateArgs(['--route', 'unknown'])).toThrow(/--route/);
    expect(() => parseGateArgs(['--bogus'])).toThrow(/Unknown option/);
  });
});
