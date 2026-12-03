// Configuration for the house service (`whombat-house`), parsed from environment variables.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export interface ListenPortRange {
  readonly first: number;
  readonly last: number;
}

/**
 * Default fixed listener block matching the appliance (`WHOMBAT_HOUSE_LISTEN_PORTS`):
 * first port (`21000`) is reserved for shared SSDP M-SEARCH replies; `21001–21049` go to integration instances.
 */
export const DEFAULT_LISTEN_PORTS: ListenPortRange = { first: 21000, last: 21049 };

export interface HouseServiceConfig {
  readonly production: boolean;
  readonly stateDir: string;
  readonly socketPath: string;
  readonly backupDir: string | null;
  readonly keyFile: string;
  readonly createKeyIfMissing: boolean;
  readonly listenPorts: ListenPortRange | null;
  readonly initialPaused: boolean;
}

/** Parses `first-last` (e.g. `44900-44999`) for `WHOMBAT_HOUSE_LISTEN_PORTS`. */
export function parseListenPorts(raw: string | undefined): ListenPortRange | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const match = /^(\d{1,5})-(\d{1,5})$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid WHOMBAT_HOUSE_LISTEN_PORTS "${trimmed}": expected "<first>-<last>".`);
  }
  const first = Number.parseInt(match[1] as string, 10);
  const last = Number.parseInt(match[2] as string, 10);
  if (first < 1024 || last > 65535 || first > last) {
    throw new Error(
      `Invalid WHOMBAT_HOUSE_LISTEN_PORTS "${trimmed}": ports must be between 1024 and 65535 with first <= last.`,
    );
  }
  return { first, last };
}

function resolveEnvPath(raw: string | undefined, name: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (!isAbsolute(trimmed)) {
    throw new Error(`${name} must be an absolute path (got "${trimmed}").`);
  }
  return resolve(trimmed);
}

/** Loads house service configuration from `env`, defaulting folders under `WHOMBAT_HOME` outside production. */
export function loadHouseConfig(env: NodeJS.ProcessEnv = process.env): HouseServiceConfig {
  const production = env.NODE_ENV === 'production';
  const whombatHome =
    resolveEnvPath(env.WHOMBAT_HOME, 'WHOMBAT_HOME') ?? (production ? null : join(homedir(), '.whombat'));
  const devHouseRoot = whombatHome ? join(whombatHome, 'house') : null;

  const stateDir =
    resolveEnvPath(env.WHOMBAT_HOUSE_STATE, 'WHOMBAT_HOUSE_STATE') ??
    (devHouseRoot ? join(devHouseRoot, 'state') : null);
  if (!stateDir) {
    throw new Error('WHOMBAT_HOUSE_STATE is required.');
  }

  const socketPath =
    resolveEnvPath(env.WHOMBAT_HOUSE_SOCKET, 'WHOMBAT_HOUSE_SOCKET') ??
    (devHouseRoot ? join(devHouseRoot, 'api.sock') : null);
  if (!socketPath) {
    throw new Error('WHOMBAT_HOUSE_SOCKET is required.');
  }

  const backupDir =
    resolveEnvPath(env.WHOMBAT_HOUSE_BACKUP, 'WHOMBAT_HOUSE_BACKUP') ??
    (devHouseRoot ? join(devHouseRoot, 'backup') : null);

  const credDir = resolveEnvPath(env.CREDENTIALS_DIRECTORY, 'CREDENTIALS_DIRECTORY');
  const explicitKey = resolveEnvPath(env.WHOMBAT_HOUSE_KEY_FILE, 'WHOMBAT_HOUSE_KEY_FILE');
  const credKey = credDir ? join(credDir, 'house.key') : null;
  const devKey = !production ? join(devHouseRoot ?? stateDir, 'house.key') : null;
  const keyFile = explicitKey ?? credKey ?? devKey;
  if (!keyFile) {
    throw new Error(
      'House sealing key path is required (CREDENTIALS_DIRECTORY/house.key or WHOMBAT_HOUSE_KEY_FILE).',
    );
  }

  // Never auto-generate a systemd credential in production; in development, create the key under WHOMBAT_HOME.
  const createKeyIfMissing = !production && keyFile !== credKey;
  const listenPorts = parseListenPorts(env.WHOMBAT_HOUSE_LISTEN_PORTS) ?? DEFAULT_LISTEN_PORTS;

  const quarantineFile = resolveEnvPath(env.WHOMBAT_QUARANTINE_FILE, 'WHOMBAT_QUARANTINE_FILE');
  const pausedFlag = ['1', 'true', 'yes', 'on'].includes(
    (env.WHOMBAT_HOUSE_PAUSED ?? '').trim().toLowerCase(),
  );
  const initialPaused = pausedFlag || Boolean(quarantineFile && existsSync(quarantineFile));

  return {
    production,
    stateDir,
    socketPath,
    backupDir,
    keyFile,
    createKeyIfMissing,
    listenPorts,
    initialPaused,
  };
}
