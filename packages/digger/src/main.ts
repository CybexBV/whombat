/**
 * Entry point for the warm Digger engine process started inside the person's pod by `pod-init.mjs`.
 *
 *   node digger.mjs --socket /path/to/digger.sock [--profile /path/to/profile] [--max-turns 1..16] [--no-claude-spare]
 *
 * Prints one JSON readiness line on stdout (`{"ready":true,...}`) once the unix socket is listening; diagnostics go
 * to stderr. Shuts down gracefully on SIGTERM, SIGINT or SIGHUP.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkInstalledDigger } from './activation.js';
import { isClaudeSpareEnabled } from './claude/spare.js';
import { installLastResort } from './last-resort.js';
import {
  DEFAULT_MAX_CONCURRENT_TURNS,
  DIGGER_VERSION,
  DiggerServer,
  MAX_CONCURRENT_TURNS,
} from './server.js';
import { DiggerTurnRunner } from './turn-runner.js';
import { unwritableFolders } from './writable.js';

interface ParsedCli {
  socketPath: string | null;
  profileDir: string;
  maxConcurrentTurns: number;
  claudeSpare: boolean;
}

function defaultProfileDir(): string {
  return (
    process.env.HERMES_HOME?.trim() || process.env.DIGGER_PROFILE_DIR?.trim() || join(homedir(), '.hermes')
  );
}

function parseCli(argv: string[]): ParsedCli {
  const defaultSpare = isClaudeSpareEnabled(undefined, process.env);
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        socket: { type: 'string' },
        profile: { type: 'string' },
        'max-turns': { type: 'string' },
        'no-claude-spare': { type: 'boolean' },
      },
      allowPositionals: true,
    });
    const socketPath = values.socket?.trim() || process.env.DIGGER_SOCKET?.trim() || null;
    const profileDir = values.profile?.trim() || defaultProfileDir();
    const rawMax = values['max-turns']?.trim() || process.env.DIGGER_MAX_TURNS?.trim();
    const parsedMax = rawMax !== undefined ? Number(rawMax) : Number.NaN;
    const maxConcurrentTurns = Number.isFinite(parsedMax)
      ? Math.min(MAX_CONCURRENT_TURNS, Math.max(1, Math.floor(parsedMax)))
      : DEFAULT_MAX_CONCURRENT_TURNS;
    const claudeSpare = values['no-claude-spare'] ? false : defaultSpare;
    return { socketPath, profileDir, maxConcurrentTurns, claudeSpare };
  } catch {
    return {
      socketPath: null,
      profileDir: defaultProfileDir(),
      maxConcurrentTurns: DEFAULT_MAX_CONCURRENT_TURNS,
      claudeSpare: defaultSpare,
    };
  }
}

async function main(): Promise<void> {
  if (process.argv.length === 3 && process.argv[2] === '--check') {
    await checkInstalledDigger();
    process.stdout.write(`Digger ${DIGGER_VERSION} ready\n`);
    return;
  }
  const { socketPath, profileDir, maxConcurrentTurns, claudeSpare } = parseCli(process.argv.slice(2));
  if (!socketPath) {
    process.stderr.write('digger: --socket <path> (or DIGGER_SOCKET) is required\n');
    process.exit(2);
  }
  const log = (msg: string) => process.stderr.write(`digger: ${msg}\n`);
  const allowScriptedFake =
    process.env.NODE_ENV !== 'production' && process.env.WHOMBAT_DIGGER_ALLOW_SCRIPTED === '1';

  const runner = new DiggerTurnRunner({
    profileDir,
    allowScriptedFake,
    claudeSpare,
    log,
  });
  const server = new DiggerServer({
    socketPath,
    runner,
    maxConcurrentTurns,
    log,
  });

  let stopping = false;
  const shutdown = (code: number) => {
    if (stopping) return;
    stopping = true;
    void server.close().finally(() => process.exit(code));
  };
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => shutdown(0));
  installLastResort(process, { log, shutdown, exit: (code) => process.exit(code) });
  process.stdout.on('error', () => {});

  try {
    await server.listen();
  } catch (err) {
    process.stderr.write(
      `digger: couldn’t listen on ${socketPath} (${err instanceof Error ? err.message : String(err)})\n`,
    );
    process.exit(125);
  }
  // What it learns goes in these two: one mounted read-only kept every skill from being saved, and nothing said so.
  for (const line of await unwritableFolders(profileDir)) log(line);
  process.stdout.write(`${JSON.stringify({ ready: true, socket: socketPath, version: DIGGER_VERSION })}\n`);
}

void main();
