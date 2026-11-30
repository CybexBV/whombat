/**
 * Entry point for the warm Digger engine process started inside the person's pod by `pod-init.mjs`.
 *
 *   node digger.mjs --socket /path/to/digger.sock [--max-turns 1..4]
 *
 * Prints one JSON readiness line on stdout (`{"ready":true,...}`) once the unix socket is listening; diagnostics go
 * to stderr. Shuts down gracefully on SIGTERM, SIGINT or SIGHUP.
 */
import { parseArgs } from 'node:util';
import { DEFAULT_MAX_CONCURRENT_TURNS, DIGGER_VERSION, DiggerServer, MAX_CONCURRENT_TURNS } from './server';

function parseStartupOptions(argv: string[]): { socketPath: string | null; maxConcurrentTurns: number } {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        socket: { type: 'string' },
        'max-turns': { type: 'string' },
      },
      allowPositionals: true,
    });
    const socketPath = values.socket?.trim() || process.env.DIGGER_SOCKET?.trim() || null;
    const rawMax = values['max-turns']?.trim() || process.env.DIGGER_MAX_TURNS?.trim();
    const parsedMax = rawMax !== undefined ? Number(rawMax) : Number.NaN;
    const maxConcurrentTurns = Number.isFinite(parsedMax)
      ? Math.min(MAX_CONCURRENT_TURNS, Math.max(1, Math.floor(parsedMax)))
      : DEFAULT_MAX_CONCURRENT_TURNS;
    return { socketPath, maxConcurrentTurns };
  } catch {
    return { socketPath: null, maxConcurrentTurns: DEFAULT_MAX_CONCURRENT_TURNS };
  }
}

async function main(): Promise<void> {
  const { socketPath, maxConcurrentTurns } = parseStartupOptions(process.argv.slice(2));
  if (!socketPath) {
    process.stderr.write('digger: --socket <path> (or DIGGER_SOCKET) is required\n');
    process.exit(2);
  }
  const server = new DiggerServer({
    socketPath,
    maxConcurrentTurns,
    log: (msg) => process.stderr.write(`digger: ${msg}\n`),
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
