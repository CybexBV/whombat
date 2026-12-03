// Pure helpers for HouseHost: staging KV store during setup, device normalization, error/logger types,
// and untrusted live `events.config` validation + identity-preservation checks.
import { HouseCapabilityMeta, type HouseServiceErrorCode, HouseServiceNativeDevice } from '@whombat/core';
import type { AnyIntegration, InstanceStore, NativeDevice } from '../integrations/integration.js';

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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Config keys treated as immutable instance identity or credentials during live `events.config` updates,
 * so a running instance can update a hub's DHCP host without ever altering its MAC, id, serial, or secret key.
 */
export function isImmutableIdentityKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (
    lower === 'id' ||
    lower === 'mac' ||
    lower === 'key' ||
    lower === 'psk' ||
    lower === 'token' ||
    lower === 'secret' ||
    lower === 'password' ||
    lower === 'passphrase' ||
    lower === 'username' ||
    lower === 'serial' ||
    lower === 'uniquekey'
  ) {
    return true;
  }
  return (
    lower.endsWith('mac') ||
    lower.endsWith('key') ||
    lower.endsWith('secret') ||
    lower.endsWith('token') ||
    lower.endsWith('password') ||
    lower.endsWith('serial') ||
    lower.endsWith('serialnumber') ||
    lower.endsWith('bridgeid') ||
    lower.endsWith('deviceid') ||
    lower.endsWith('fabricid') ||
    lower.endsWith('nodeid') ||
    lower.endsWith('gatewayid')
  );
}

export function jsonValuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function normalizeIdentityToken(value: string): string {
  return value.trim().toLowerCase().replace(/[:-]/g, '');
}

/**
 * Ensures a live `events.config` update does not change the instance's identity (`uniqueKey` or immutable
 * identity/credential fields such as MAC, serial, id, or key/token/password).
 */
export function configPreservesIdentity(current: unknown, next: unknown, uniqueKey: string): boolean {
  if (!isPlainRecord(current) || !isPlainRecord(next)) return false;

  const uniqueLower = uniqueKey.trim().toLowerCase();
  const uniqueNorm = normalizeIdentityToken(uniqueKey);
  const uniqueSuffix = uniqueKey.includes(':')
    ? normalizeIdentityToken(uniqueKey.slice(uniqueKey.lastIndexOf(':') + 1))
    : null;

  const allKeys = new Set([...Object.keys(current), ...Object.keys(next)]);
  for (const k of allKeys) {
    if (isImmutableIdentityKey(k)) {
      if (!jsonValuesEqual(current[k], next[k])) return false;
      continue;
    }
    const curVal = current[k];
    if (typeof curVal === 'string' && curVal.trim().length > 0) {
      const curLower = curVal.trim().toLowerCase();
      const curNorm = normalizeIdentityToken(curVal);
      const matchesUnique =
        curLower === uniqueLower ||
        (uniqueNorm.length >= 4 && curNorm === uniqueNorm) ||
        (uniqueSuffix !== null && uniqueSuffix.length >= 4 && curNorm === uniqueSuffix);
      if (matchesUnique && !jsonValuesEqual(curVal, next[k])) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Parses an untrusted live `events.config` candidate against `def.configSchema` (migrating first if an older
 * `configVersion` was supplied). Returns `{ ok: true, config }` or `{ ok: false }` without exposing values.
 */
export function parseLiveConfigUpdate(
  def: AnyIntegration,
  rawConfig: unknown,
): { ok: true; config: unknown } | { ok: false } {
  const direct = def.configSchema.safeParse(rawConfig);
  if (direct.success) return { ok: true, config: direct.data };

  if (def.migrateConfig && isPlainRecord(rawConfig)) {
    const maybeVer = rawConfig.configVersion;
    if (typeof maybeVer === 'number' && Number.isInteger(maybeVer) && maybeVer < def.configVersion) {
      try {
        const migrated = def.migrateConfig(maybeVer, rawConfig);
        const reparsed = def.configSchema.safeParse(migrated);
        if (reparsed.success) return { ok: true, config: reparsed.data };
      } catch {
        return { ok: false };
      }
    }
  }
  return { ok: false };
}
