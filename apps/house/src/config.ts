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

/**
 * Default fixed loopback TCP block for USB serial bridges (`WHOMBAT_HOUSE_BRIDGE_PORTS`):
 * `127.0.0.1:21100–21131`, reachable only by the house service's uid under the appliance firewall.
 */
export const DEFAULT_BRIDGE_PORTS: ListenPortRange = { first: 21100, last: 21131 };

export interface HouseServiceConfig {
  readonly production: boolean;
  readonly stateDir: string;
  readonly socketPath: string;
  readonly backupDir: string | null;
  readonly keyFile: string;
  readonly createKeyIfMissing: boolean;
  readonly listenPorts: ListenPortRange | null;
  readonly bridgePorts: ListenPortRange;
  readonly initialPaused: boolean;
}

function parsePortRange(raw: string | undefined, envName: string): ListenPortRange | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const match = /^(\d{1,5})-(\d{1,5})$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid ${envName} "${trimmed}": expected "<first>-<last>".`);
  }
  const first = Number.parseInt(match[1] as string, 10);
  const last = Number.parseInt(match[2] as string, 10);
  if (first < 1024 || last > 65535 || first > last) {
    throw new Error(
      `Invalid ${envName} "${trimmed}": ports must be between 1024 and 65535 with first <= last.`,
    );
  }
  return { first, last };
}

/** Parses `first-last` (e.g. `21000-21049`) for `WHOMBAT_HOUSE_LISTEN_PORTS`. */
export function parseListenPorts(raw: string | undefined): ListenPortRange | null {
  return parsePortRange(raw, 'WHOMBAT_HOUSE_LISTEN_PORTS');
}

/** Parses `first-last` (e.g. `21100-21131`) for `WHOMBAT_HOUSE_BRIDGE_PORTS`. */
export function parseBridgePorts(raw: string | undefined): ListenPortRange | null {
  return parsePortRange(raw, 'WHOMBAT_HOUSE_BRIDGE_PORTS');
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
  const bridgePorts = parseBridgePorts(env.WHOMBAT_HOUSE_BRIDGE_PORTS) ?? DEFAULT_BRIDGE_PORTS;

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
    bridgePorts,
    initialPaused,
  };
}
