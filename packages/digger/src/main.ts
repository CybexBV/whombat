/**
 * Entry point for the warm Digger engine process started inside the person's pod by `pod-init.mjs`.
 *
 *   node digger.mjs --socket /path/to/digger.sock [--profile /path/to/profile] [--max-turns 1..4]
 *
 * Prints one JSON readiness line on stdout (`{"ready":true,...}`) once the unix socket is listening; diagnostics go
 * to stderr. Shuts down gracefully on SIGTERM, SIGINT or SIGHUP.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  DEFAULT_MAX_CONCURRENT_TURNS,
  DIGGER_VERSION,
  DiggerServer,
  MAX_CONCURRENT_TURNS,
} from './server.js';
import { DiggerTurnRunner } from './turn-runner.js';

interface ParsedCli {
  socketPath: string | null;
  profileDir: string;
  maxConcurrentTurns: number;
}

function defaultProfileDir(): string {
  return (
    process.env.HERMES_HOME?.trim() || process.env.DIGGER_PROFILE_DIR?.trim() || join(homedir(), '.hermes')
  );
}

function parseCli(argv: string[]): ParsedCli {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        socket: { type: 'string' },
        profile: { type: 'string' },
        'max-turns': { type: 'string' },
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
    return { socketPath, profileDir, maxConcurrentTurns };
  } catch {
    return {
      socketPath: null,
      profileDir: defaultProfileDir(),
      maxConcurrentTurns: DEFAULT_MAX_CONCURRENT_TURNS,
    };
  }
}

async function main(): Promise<void> {
  const { socketPath, profileDir, maxConcurrentTurns } = parseCli(process.argv.slice(2));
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
  process.stdout.on('error', () => {});

  try {
    await server.listen();
  } catch (err) {
    process.stderr.write(
      `digger: couldn’t listen on ${socketPath} (${err instanceof Error ? err.message : String(err)})\n`,
    );
    process.exit(125);
  }
  process.stdout.write(`${JSON.stringify({ ready: true, socket: socketPath, version: DIGGER_VERSION })}\n`);
}

void main();
