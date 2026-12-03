// Pure helpers for HouseHost: staging KV store during setup, device normalization, error/logger types,
// and untrusted live `events.config` validation + identity-preservation checks.
import {
  HouseCapabilityMeta,
  type HouseCapabilityState,
  type HouseServiceErrorCode,
  type HouseServiceInstanceDevices,
  type HouseServiceInstanceInfo,
  HouseServiceNativeDevice,
} from '@whombat/core';
import type {
  AnyIntegration,
  InstanceStore,
  IntegrationInstance,
  NativeDevice,
} from '../integrations/integration.js';

export interface StagingStore extends InstanceStore {
  readonly entries: Map<string, string>;
}

/** In-memory staging store used during multi-step setup and flushed into sealed SQLite once the instance is saved. */
export function createStagingStore(): StagingStore {
  const entries = new Map<string, string>();
  return {
    entries,
    async get(key) {
      return entries.get(key) ?? null;
    },
    async set(key, value) {
      entries.set(key, value);
    },
    async delete(key) {
      entries.delete(key);
    },
    async list(prefix) {
      const keys = [...entries.keys()].sort();
      return prefix ? keys.filter((k) => k.startsWith(prefix)) : keys;
    },
    async clear(prefix) {
      if (!prefix) {
        entries.clear();
        return;
      }
      for (const k of [...entries.keys()]) {
        if (k.startsWith(prefix)) entries.delete(k);
      }
    },
  };
}

export class HouseHostError extends Error {
  constructor(
    readonly code: HouseServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'HouseHostError';
  }
}

export interface HouseLogger {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export function defaultLogger(): HouseLogger {
  const write = (level: string, msg: string, fields?: Record<string, unknown>) => {
    const entry = fields ? { level, msg, ...fields } : { level, msg };
    process.stderr.write(`${JSON.stringify(entry)}\n`);
  };
  return {
    info: (msg, fields) => write('info', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    error: (msg, fields) => write('error', msg, fields),
  };
}

export function normalizeDevice(dev: NativeDevice): HouseServiceNativeDevice {
  return HouseServiceNativeDevice.parse({
    key: dev.key,
    name: dev.name,
    manufacturer: dev.manufacturer ?? null,
    model: dev.model ?? null,
    suggestedRoom: dev.suggestedRoom ?? null,
    capabilities: dev.capabilities.map((cap) => {
      const parsedMeta = HouseCapabilityMeta.parse(cap.meta ?? {});
      return {
        key: cap.key,
        kind: cap.kind,
        name: cap.name,
        readOnly: cap.readOnly,
        meta: { ...parsedMeta, matter: parsedMeta.matter ?? true },
      };
    }),
  });
}

export function pruneStaleStates(
  states: Map<string, Map<string, HouseCapabilityState>>,
  normalized: readonly HouseServiceNativeDevice[],
): void {
  const valid = new Set<string>();
  for (const dev of normalized) {
    for (const cap of dev.capabilities) valid.add(`${dev.key}\0${cap.key}`);
  }
  for (const [devKey, capMap] of states) {
    for (const capKey of capMap.keys()) {
      if (!valid.has(`${devKey}\0${capKey}`)) capMap.delete(capKey);
    }
    if (capMap.size === 0) states.delete(devKey);
  }
}

export function parseStoredInstanceConfig(
  def: AnyIntegration,
  storedVersion: number,
  rawConfig: unknown,
): { config: unknown; migrated: boolean } {
  if (storedVersion < def.configVersion && def.migrateConfig) {
    const migrated = def.migrateConfig(storedVersion, rawConfig);
    return { config: def.configSchema.parse(migrated), migrated: true };
  }
  return { config: def.configSchema.parse(rawConfig), migrated: false };
}

export function buildInstanceDevicesEntry(
  info: HouseServiceInstanceInfo,
  devices: readonly HouseServiceNativeDevice[],
  states: ReadonlyMap<string, ReadonlyMap<string, HouseCapabilityState>>,
  instance: IntegrationInstance | null,
): HouseServiceInstanceDevices {
  return {
    instanceId: info.id,
    integration: info.integration,
    title: info.title,
    enabled: info.enabled,
    answering: info.answering,
    downSince: info.downSince,
    ...(info.reason ? { reason: info.reason } : {}),
    devices: devices.map((dev) => {
      const capStates: Record<string, HouseCapabilityState> = {};
      const cachedCapMap = states.get(dev.key);
      for (const cap of dev.capabilities) {
        const live = instance?.stateOf(dev.key, cap.key) ?? null;
        const cached = cachedCapMap?.get(cap.key) ?? null;
        const picked = live ?? cached;
        if (picked) {
          capStates[cap.key] = {
            ...picked,
            stale: !info.answering ? true : picked.stale,
          };
        }
      }
      return { ...dev, states: capStates };
    }),
  };
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const NON_SECRET_KEY_SUFFIX_NAMES = new Set([
  'uniquekey',
  'devicekey',
  'entitykey',
  'capabilitykey',
  'namekey',
  'roomkey',
  'sortkey',
]);

/**
 * Config keys treated as sealed secrets/credentials during live `events.config` updates.
 * Values for these keys are always taken from the stored sealed config, never from untrusted `events.config`.
 */
export function isSecretConfigKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (NON_SECRET_KEY_SUFFIX_NAMES.has(lower)) return false;
  if (
    lower === 'key' ||
    lower === 'psk' ||
    lower === 'token' ||
    lower === 'secret' ||
    lower === 'password' ||
    lower === 'passphrase' ||
    lower === 'passcode' ||
    lower === 'pairingcode' ||
    lower === 'setupcode' ||
    lower === 'pin' ||
    lower === 'username' ||
    lower === 'cert' ||
    lower === 'certificate' ||
    lower === 'cookie' ||
    lower === 'credentials'
  ) {
    return true;
  }
  return (
    lower.endsWith('key') ||
    lower.endsWith('secret') ||
    lower.endsWith('token') ||
    lower.endsWith('password') ||
    lower.endsWith('passphrase') ||
    lower.endsWith('passcode') ||
    lower.endsWith('psk') ||
    lower.endsWith('pin') ||
    lower.endsWith('cert') ||
    lower.endsWith('certificate') ||
    lower.endsWith('cookie') ||
    lower.endsWith('credential') ||
    lower.endsWith('credentials')
  );
}

/**
 * Config keys treated as immutable instance identity or credentials during live `events.config` updates,
 * so a running instance can update a hub's DHCP host without ever altering its MAC, id, serial, or secret key.
 */
export function isImmutableIdentityKey(key: string): boolean {
  if (isSecretConfigKey(key)) return true;
  const lower = key.toLowerCase();
  if (lower === 'id' || lower === 'mac' || lower === 'serial' || lower === 'uniquekey') {
    return true;
  }
  return (
    lower.endsWith('mac') ||
    lower.endsWith('serial') ||
    lower.endsWith('serialnumber') ||
    lower.endsWith('bridgeid') ||
    lower.endsWith('deviceid') ||
    lower.endsWith('fabricid') ||
    lower.endsWith('nodeid') ||
    lower.endsWith('gatewayid') ||
    lower.endsWith('panid')
  );
}

export function jsonValuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function normalizeIdentityToken(value: string): string {
  return value.trim().toLowerCase().replace(/[:-]/g, '');
}

/**
 * Builds a candidate config from untrusted `rawConfig` while guaranteeing sealed secret fields are always
 * taken from the stored sealed `current` config (restoring omitted secret fields, and refusing any candidate
 * that supplies a different or new secret value).
 */
export function preserveStoredSecrets(
  current: unknown,
  rawConfig: unknown,
): { ok: true; config: Record<string, unknown> } | { ok: false } {
  if (!isPlainRecord(current) || !isPlainRecord(rawConfig)) return { ok: false };

  const out: Record<string, unknown> = {};
  const allKeys = new Set([...Object.keys(current), ...Object.keys(rawConfig)]);
  for (const k of allKeys) {
    const inCurrent = Object.hasOwn(current, k) && current[k] !== undefined;
    const inRaw = Object.hasOwn(rawConfig, k) && rawConfig[k] !== undefined;

    if (isSecretConfigKey(k)) {
      if (inCurrent) {
        if (inRaw && !jsonValuesEqual(current[k], rawConfig[k])) {
          return { ok: false };
        }
        out[k] = structuredClone(current[k]);
      } else if (inRaw) {
        return { ok: false };
      }
      continue;
    }

    if (inRaw) {
      if (inCurrent && isPlainRecord(current[k]) && isPlainRecord(rawConfig[k])) {
        const nested = preserveStoredSecrets(current[k], rawConfig[k]);
        if (!nested.ok) return { ok: false };
        out[k] = nested.config;
      } else {
        out[k] = rawConfig[k];
      }
    }
  }
  return { ok: true, config: out };
}

/**
 * Ensures a live `events.config` update does not change the instance's identity (`uniqueKey` or immutable
 * identity/credential fields such as MAC, serial, id, or key/token/password), including nested objects.
 */
export function configPreservesIdentity(current: unknown, next: unknown, uniqueKey: string): boolean {
  if (!isPlainRecord(current) || !isPlainRecord(next)) return false;

  const uniqueLower = uniqueKey.trim().toLowerCase();
  const uniqueNorm = normalizeIdentityToken(uniqueKey);
  const firstColon = uniqueKey.indexOf(':');
  const lastColon = uniqueKey.lastIndexOf(':');
  const uniqueAfterFirstColon =
    firstColon >= 0 ? normalizeIdentityToken(uniqueKey.slice(firstColon + 1)) : null;
  const uniqueAfterLastColon = lastColon >= 0 ? normalizeIdentityToken(uniqueKey.slice(lastColon + 1)) : null;

  const allKeys = new Set([...Object.keys(current), ...Object.keys(next)]);
  for (const k of allKeys) {
    if (isImmutableIdentityKey(k)) {
      if (!jsonValuesEqual(current[k], next[k])) return false;
      continue;
    }
    const curVal = current[k];
    const nextVal = next[k];
    if (isPlainRecord(curVal) && isPlainRecord(nextVal)) {
      if (!configPreservesIdentity(curVal, nextVal, uniqueKey)) return false;
      continue;
    }
    if (typeof curVal === 'string' && curVal.trim().length > 0) {
      const curLower = curVal.trim().toLowerCase();
      const curNorm = normalizeIdentityToken(curVal);
      const matchesUnique =
        curLower === uniqueLower ||
        (uniqueNorm.length >= 4 && curNorm === uniqueNorm) ||
        (uniqueAfterFirstColon !== null &&
          uniqueAfterFirstColon.length >= 4 &&
          curNorm === uniqueAfterFirstColon) ||
        (uniqueAfterLastColon !== null &&
          uniqueAfterLastColon.length >= 4 &&
          curNorm === uniqueAfterLastColon);
      if (matchesUnique && !jsonValuesEqual(curVal, nextVal)) {
        return false;
      }
    }
  }
  return true;
}

function fillOmittedStoredSecrets(current: unknown, rawConfig: unknown): unknown {
  if (!isPlainRecord(current) || !isPlainRecord(rawConfig)) return rawConfig;
  const out: Record<string, unknown> = { ...rawConfig };
  for (const k of Object.keys(current)) {
    const inCurrent = Object.hasOwn(current, k) && current[k] !== undefined;
    if (!inCurrent) continue;
    const inRaw = Object.hasOwn(rawConfig, k) && rawConfig[k] !== undefined;
    if (isSecretConfigKey(k)) {
      if (!inRaw) {
        out[k] = structuredClone(current[k]);
      }
    } else if (inRaw && isPlainRecord(current[k]) && isPlainRecord(rawConfig[k])) {
      out[k] = fillOmittedStoredSecrets(current[k], rawConfig[k]);
    }
  }
  return out;
}

/**
 * Parses an untrusted live `events.config` candidate against `def.configSchema` (migrating first if an older
 * `configVersion` was supplied) while strictly keeping sealed secrets from `currentConfig` when provided:
 * omitted secret fields are restored before schema validation, and any candidate that alters or adds a secret
 * key is refused with `reason: 'secret_changed'`. Never exposes config values.
 */
export function parseLiveConfigUpdate(
  def: AnyIntegration,
  rawConfig: unknown,
  currentConfig?: unknown,
): { ok: true; config: unknown } | { ok: false; reason: 'invalid' | 'secret_changed' } {
  let candidate: unknown = rawConfig;
  if (def.migrateConfig && isPlainRecord(rawConfig)) {
    const maybeVer = rawConfig.configVersion;
    if (typeof maybeVer === 'number' && Number.isInteger(maybeVer) && maybeVer < def.configVersion) {
      try {
        candidate = def.migrateConfig(maybeVer, rawConfig);
      } catch {
        return { ok: false, reason: 'invalid' };
      }
    }
  }

  const withRestoredOmitted =
    currentConfig !== undefined ? fillOmittedStoredSecrets(currentConfig, candidate) : candidate;

  const parsed = def.configSchema.safeParse(withRestoredOmitted);
  if (!parsed.success) return { ok: false, reason: 'invalid' };

  if (currentConfig !== undefined) {
    const preserved = preserveStoredSecrets(currentConfig, parsed.data);
    if (!preserved.ok) {
      return {
        ok: false,
        reason: isPlainRecord(currentConfig) && isPlainRecord(parsed.data) ? 'secret_changed' : 'invalid',
      };
    }
    return { ok: true, config: preserved.config };
  }

  return { ok: true, config: parsed.data };
}
