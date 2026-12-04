// Pure helpers for HouseHost: staging KV store during setup, checks on what integrations report (devices, states,
// configs), error and logger types.
import {
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseNativeDeviceIdentifiers,
  type HouseServiceErrorCode,
  type HouseServiceInstanceDevices,
  type HouseServiceInstanceInfo,
  HouseServiceNativeCapability,
  HouseServiceNativeDevice,
} from '@whombat/core';
import type { AnyIntegration, InstanceStore, IntegrationInstance } from '../integrations/integration.js';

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

/** Trims a string and cuts it to `max` characters, or null when nothing is left. */
function clip(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, max);
}

/**
 * Checks an integration's device list before it is stored or sent on: names and labels that are too long are cut, a
 * capability or device that still doesn't fit the contract is left out (and counted), and a key seen twice keeps its
 * first. One bad item never costs the rest of the list.
 */
export function sanitizeDevices(raw: unknown): { devices: HouseServiceNativeDevice[]; dropped: number } {
  const devices: HouseServiceNativeDevice[] = [];
  let dropped = 0;
  if (!Array.isArray(raw)) return { devices, dropped: 1 };
  const deviceKeys = new Set<string>();
  for (const item of raw) {
    const dev = isPlainRecord(item) ? item : null;
    const key = typeof dev?.key === 'string' ? dev.key : '';
    if (
      !dev ||
      key.length === 0 ||
      key.length > 200 ||
      deviceKeys.has(key) ||
      !Array.isArray(dev.capabilities)
    ) {
      dropped += 1;
      continue;
    }
    const capabilities: HouseServiceNativeCapability[] = [];
    const capabilityKeys = new Set<string>();
    for (const rawCap of dev.capabilities) {
      const cap = isPlainRecord(rawCap) ? rawCap : null;
      const meta = HouseCapabilityMeta.safeParse(cap?.meta ?? {});
      const capKey = typeof cap?.key === 'string' ? cap.key : '';
      const parsed =
        cap && meta.success
          ? HouseServiceNativeCapability.safeParse({
              key: capKey,
              kind: cap.kind,
              name: clip(cap.name, 120) ?? capKey.slice(0, 120),
              readOnly: cap.readOnly,
              meta: { ...meta.data, matter: meta.data.matter ?? true },
              ...(cap.haUniqueIds !== undefined ? { haUniqueIds: cap.haUniqueIds } : {}),
              ...(cap.channel !== undefined ? { channel: cap.channel } : {}),
              ...(cap.registerAddress !== undefined ? { registerAddress: cap.registerAddress } : {}),
            })
          : null;
      if (!parsed?.success || capabilityKeys.has(parsed.data.key)) {
        dropped += 1;
        continue;
      }
      capabilityKeys.add(parsed.data.key);
      capabilities.push(parsed.data);
    }
    const identifiers =
      dev.identifiers === undefined ? null : HouseNativeDeviceIdentifiers.safeParse(dev.identifiers);
    const parsed = HouseServiceNativeDevice.safeParse({
      key,
      name: clip(dev.name, 120) ?? key.slice(0, 120),
      manufacturer: clip(dev.manufacturer, 120),
      model: clip(dev.model, 120),
      suggestedRoom: clip(dev.suggestedRoom, 120),
      // Hardware ids are how a Home Assistant device is matched for a move; ids that don't fit are left out, the device stays.
      ...(identifiers?.success ? { identifiers: identifiers.data } : {}),
      capabilities,
    });
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    deviceKeys.add(key);
    devices.push(parsed.data);
  }
  return { devices, dropped };
}

/** A state an integration reported, checked against the contract; null when it doesn't fit. */
export function sanitizeState(raw: unknown): HouseCapabilityState | null {
  const parsed = HouseCapabilityState.safeParse(raw);
  return parsed.success ? parsed.data : null;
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
  onStateError?: (err: unknown) => void,
): HouseServiceInstanceDevices {
  // One capability whose `stateOf` throws or answers nonsense falls back to its cached reading; it never costs the
  // whole list.
  const liveState = (deviceKey: string, capabilityKey: string): HouseCapabilityState | null => {
    if (!instance) return null;
    try {
      return sanitizeState(instance.stateOf(deviceKey, capabilityKey));
    } catch (err) {
      onStateError?.(err);
      return null;
    }
  };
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
        const live = liveState(dev.key, cap.key);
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

export function jsonValuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Checks a config an integration sent (`events.config`, an instance setup's `done.config`) against its schema,
 * migrating it first when it names an older `configVersion`. The config is the integration's own and is stored whole:
 * nothing in it is guessed to be identity or a secret by its key's name. What identifies the instance, its id and
 * `uniqueKey`, lives beside the config and can't change through it. Never exposes config values.
 */
export function parseLiveConfigUpdate(
  def: AnyIntegration,
  rawConfig: unknown,
): { ok: true; config: unknown } | { ok: false } {
  let candidate: unknown = rawConfig;
  if (def.migrateConfig && isPlainRecord(rawConfig)) {
    const maybeVer = rawConfig.configVersion;
    if (typeof maybeVer === 'number' && Number.isInteger(maybeVer) && maybeVer < def.configVersion) {
      try {
        candidate = def.migrateConfig(maybeVer, rawConfig);
      } catch {
        return { ok: false };
      }
    }
  }
  const parsed = def.configSchema.safeParse(candidate);
  return parsed.success ? { ok: true, config: parsed.data } : { ok: false };
}
