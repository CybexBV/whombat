// Entry point for the house service (`whombat-house`): loads configuration and sealing key from the
// environment, opens the SQLite store, binds the Unix socket, reports systemd READY=1 once open and
// listening, starts enabled integration instances, and stops gracefully on SIGTERM/SIGINT.
import { loadHouseConfig } from './config.js';
import { keepRunningOnStrayErrors } from './crash-guard.js';
import { HouseHost } from './host/host.js';
import { INTEGRATIONS } from './integrations/index.js';
import { sdNotifier } from './sd-notify.js';
import { HouseSocketServer } from './socket/server.js';
import { loadSealingKey } from './store/seal.js';
import { HouseStore } from './store/store.js';

function log(level: 'info' | 'warn' | 'error', msg: string, fields?: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify(fields ? { level, msg, ...fields } : { level, msg })}\n`);
}

async function run(): Promise<void> {
  keepRunningOnStrayErrors(process, (msg, fields) => log('error', msg, fields));
  const config = loadHouseConfig(process.env);
  const sealingKey = loadSealingKey(config.keyFile, { createIfMissing: config.createKeyIfMissing });
  const store = new HouseStore({ stateDir: config.stateDir, sealingKey });
  const host = new HouseHost({
    store,
    integrations: INTEGRATIONS,
    backupDir: config.backupDir,
    listenPorts: config.listenPorts,
    bridgePorts: config.bridgePorts,
    initialPaused: config.initialPaused,
  });
  const server = new HouseSocketServer({ host });
  const notify = sdNotifier(process.env, { log: (msg) => log('warn', msg) });
  let stopWatchdog = () => {};

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log('info', 'whombat-house stopping', { signal });
    stopWatchdog();
    await notify?.stopping();
    await server.close().catch((err) => log('warn', 'socket close failed', { err: String(err) }));
    await host.stop().catch((err) => log('warn', 'host stop failed', { err: String(err) }));
    store.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await server.listen(config.socketPath);
  host.setReady(true);

  log('info', 'whombat-house ready', {
    socket: config.socketPath,
    storeVersion: store.storeVersion,
    storeFloor: store.storeFloor,
    paused: host.paused,
    integrations: INTEGRATIONS.map((i) => i.id),
    listenPorts: config.listenPorts ? `${config.listenPorts.first}-${config.listenPorts.last}` : null,
    bridgePorts: `${config.bridgePorts.first}-${config.bridgePorts.last}`,
  });

  // Notify systemd only once the SQLite store is open and the Unix socket is listening.
  await notify?.ready();
  stopWatchdog = notify?.watchdog(() => host.ready) ?? (() => {});

  // Start enabled integration instances in the background so a slow hub never delays readiness.
  void host.start().catch((err) => {
    log('error', 'house host startup failed', { err: err instanceof Error ? err.message : String(err) });
  });
}

run().catch((err) => {
  log('error', 'whombat-house failed to start', { err: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
