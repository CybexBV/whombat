#!/usr/bin/env node
/**
 * CLI entry point for Digger's Phase 0 Claude gate tool.
 * Runs inside the owner's pod on a Claude route and prints a JSON report to stdout (or `--out`).
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelEffort } from '../model/index.js';
import { type GateOptions, runClaudeGate } from './runner.js';

const USAGE = `Usage: digger-claude-gate --route <subscription|gateway> [options]

Checks the four Claude gate conditions live and measures fresh vs prewarmed spare claude latency.

Options:
  --route <subscription|gateway>  Pilot route to test (default: gateway if WHOMBAT_MCP_TOKEN is set and no CLAUDE_CONFIG_DIR, else subscription)
  --model <id>                    Claude model or alias (default: sonnet)
  --effort <level>                Effort level: none|low|medium|high|xhigh|max (default: low)
  --runs <n>                      Measured samples per mode (default: 3)
  --prewarm-ms <ms>               How long the spare warms before use (default: 500)
  --timeout-ms <ms>               Per-call timeout in ms (default: 60000)
  --claude-bin <path>             Path to Claude Code binary (default: pinned binary or PATH)
  --claude-config-dir <dir>       Personal CLAUDE_CONFIG_DIR (subscription route)
  --gateway-url <url>             Loopback gateway URL (default: http://127.0.0.1:47104/ai-gateway/claude)
  --gateway-token <token>         Gateway turn token (default: WHOMBAT_MCP_TOKEN or whombat-pod)
  --skip-spare                    Skip the spare-claude experiment
  --out <file>                    Write JSON report to <file> instead of stdout
  -h, --help                      Show this help text
`;

export function parseGateArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { help: true } | { help: false; options: GateOptions; outFile: string | null } {
  let route: 'subscription' | 'gateway' | undefined;
  let model: string | undefined;
  let effort: ModelEffort | undefined;
  let runs: number | undefined;
  let prewarmWaitMs: number | undefined;
  let timeoutMs: number | undefined;
  let command: string | undefined;
  let claudeConfigDir: string | undefined;
  let gatewayBaseUrl: string | undefined;
  let gatewayToken: string | undefined;
  let skipSpare = false;
  let outFile: string | null = null;

  const nextVal = (i: number, flag: string): string => {
    const v = argv[i + 1];
    if (!v) throw new Error(`${flag} requires a value`);
    return v;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--route') {
      const val = nextVal(i++, arg);
      if (val !== 'subscription' && val !== 'gateway') {
        throw new Error(`--route must be 'subscription' or 'gateway' (got '${val}')`);
      }
      route = val;
    } else if (arg === '--model') {
      model = nextVal(i++, arg);
    } else if (arg === '--effort') {
      effort = nextVal(i++, arg) as ModelEffort;
    } else if (arg === '--runs') {
      runs = Number(nextVal(i++, arg));
      if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer');
    } else if (arg === '--prewarm-ms') {
      prewarmWaitMs = Number(nextVal(i++, arg));
      if (!Number.isFinite(prewarmWaitMs) || prewarmWaitMs < 0) {
        throw new Error('--prewarm-ms must be a non-negative number');
      }
    } else if (arg === '--timeout-ms') {
      timeoutMs = Number(nextVal(i++, arg));
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error('--timeout-ms must be positive');
      }
    } else if (arg === '--claude-bin') {
      command = nextVal(i++, arg);
    } else if (arg === '--claude-config-dir') {
      claudeConfigDir = nextVal(i++, arg);
    } else if (arg === '--gateway-url') {
      gatewayBaseUrl = nextVal(i++, arg);
    } else if (arg === '--gateway-token') {
      gatewayToken = nextVal(i++, arg);
    } else if (arg === '--skip-spare') {
      skipSpare = true;
    } else if (arg === '--out') {
      outFile = nextVal(i++, arg);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const resolvedRoute: 'subscription' | 'gateway' =
    route ??
    (gatewayBaseUrl || gatewayToken
      ? 'gateway'
      : env.WHOMBAT_MCP_TOKEN && !claudeConfigDir && !env.CLAUDE_CONFIG_DIR
        ? 'gateway'
        : 'subscription');

  return {
    help: false,
    outFile,
    options: {
      route: resolvedRoute,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(runs !== undefined ? { runs } : {}),
      ...(prewarmWaitMs !== undefined ? { prewarmWaitMs } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(command ? { command } : {}),
      ...(claudeConfigDir ? { claudeConfigDir } : {}),
      ...(gatewayBaseUrl ? { gatewayBaseUrl } : {}),
      ...(gatewayToken ? { gatewayToken } : {}),
      skipSpare,
      env,
    },
  };
}

async function main(): Promise<void> {
  const parsed = parseGateArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  const report = await runClaudeGate(parsed.options);
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (parsed.outFile) {
    writeFileSync(parsed.outFile, json, 'utf8');
  } else {
    process.stdout.write(json);
  }
  process.exit(report.passed ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`claude-gate: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  });
}
