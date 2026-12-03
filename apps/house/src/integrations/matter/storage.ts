// Matter.js storage adapter that separates sealed fabric & peer-address state, durable counters,
// volatile session tickets, and unsealed runtime caches:
// - Sealed contexts (`certificates`, `fabrics`, `root.controller`, `root.operationalCredentials`,
//   `root.groupKeyManagement`, `root.accessControl`, `nodes.<peer>.endpoints.0.commissioning`) always load
//   exclusively from the sealed instance config and are never written to `ctx.store`.
// - Durable protocol counters (`events/lastEventNumber`, `sessions/groupDataCounter`, per-peer
//   `maxEventNumber`) write straight to `ctx.store` immediately (never delayed by the 30 s cache buffer).
// - Session resumption tickets (`sessions.*`) stay volatile in memory so shared session secrets never land
//   unsealed in `ctx.store` or bloat the sealed config.
// - Attribute/subscription caches persist in `ctx.store` with 30-second write coalescing and are never
//   exported into the sealed config.
import './bootstrap.js';
import {
  type Duration,
  Environment,
  Filesystem,
  fromJson,
  MemoryBlobStorageDriver,
  Seconds,
  StorageDriver,
  StorageError,
  StorageService,
  type SupportedStorageTypes,
  toJson,
} from '@matter/main';
import { z } from 'zod';
import type { InstanceStore } from '../integration.js';

/** Serialized matter.js KV snapshot (contextPath -> key -> matter.js JSON string) stored sealed in config. */
export const MatterStorageSnapshotSchema = z.record(z.string(), z.record(z.string(), z.string()));
export type MatterStorageSnapshot = z.infer<typeof MatterStorageSnapshotSchema>;

/** Upper bound on serialized `fabricStorage` inside the sealed instance config (fabric + peer addresses only). */
export const MAX_FABRIC_STORAGE_BYTES = 256 * 1024;
/** Minimum free headroom required in `fabricStorage` before allowing a new peer to be commissioned. */
export const MAX_FABRIC_STORAGE_PAIRING_HEADROOM_BYTES = 8 * 1024;
/** Coalescing window for non-secret runtime cache writes into `ctx.store`. */
export const MATTER_STORE_COALESCE_MS = 30_000;

export type MatterStoragePartition = 'sealed' | 'counter' | 'volatile' | 'cache';

const STORE_PREFIX = 'matter:kv:';
const PEER_COMMISSIONING_CONTEXT_RE = /^nodes\.[^.]+\.endpoints\.0\.commissioning$/;
const PEER_NETWORK_CONTEXT_RE = /^nodes\.[^.]+\.endpoints\.0\.network$/;

/**
 * Classifies a dot-joined matter.js storage context path (without key-level counter overrides) into
 * `sealed`, `volatile`, or `cache`.
 */
export function classifyMatterStorageContext(contextKey: string): Exclude<MatterStoragePartition, 'counter'> {
  if (
    contextKey === 'certificates' ||
    contextKey.startsWith('certificates.') ||
    contextKey === 'fabrics' ||
    contextKey.startsWith('fabrics.') ||
    contextKey === 'root.controller' ||
    contextKey === 'root.operationalCredentials' ||
    contextKey.startsWith('root.operationalCredentials.') ||
    contextKey === 'root.groupKeyManagement' ||
    contextKey.startsWith('root.groupKeyManagement.') ||
    contextKey === 'root.accessControl' ||
    contextKey.startsWith('root.accessControl.') ||
    PEER_COMMISSIONING_CONTEXT_RE.test(contextKey)
  ) {
    return 'sealed';
  }
  if (
    contextKey === 'sessions' ||
    contextKey.startsWith('sessions.') ||
    contextKey === 'root.commissioning' ||
    contextKey.startsWith('root.commissioning.')
  ) {
    return 'volatile';
  }
  return 'cache';
}

/**
 * Classifies one `(contextKey, key)` entry:
 * - `counter`: `events/lastEventNumber`, `sessions/groupDataCounter`, and per-peer `maxEventNumber` write
 *   immediately straight to `ctx.store` (never delayed by the 30 s cache buffer).
 * - `sealed`: fabric keys, operational certs, group keys, ACLs, and peer addresses (sealed config only).
 * - `volatile`: session resumption tickets and disabled server commissioning passcode (memory only).
 * - `cache`: remote cluster attribute caches and runtime metadata (coalesced 30 s writes to `ctx.store`).
 */
export function classifyMatterStorageEntry(contextKey: string, key: string): MatterStoragePartition {
  if (
    (contextKey === 'events' && key === 'lastEventNumber') ||
    (contextKey === 'sessions' && key === 'groupDataCounter') ||
    (PEER_NETWORK_CONTEXT_RE.test(contextKey) && key === 'maxEventNumber')
  ) {
    return 'counter';
  }
  return classifyMatterStorageContext(contextKey);
}

/** Measures the serialized UTF-8 byte size of a `MatterStorageSnapshot`. */
export function estimateSnapshotBytes(snapshot: MatterStorageSnapshot): number {
  return Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
}

/** True when `snapshot` has enough room below `MAX_FABRIC_STORAGE_BYTES` to safely add another peer. */
export function hasFabricStorageHeadroom(snapshot: MatterStorageSnapshot): boolean {
  return (
    estimateSnapshotBytes(snapshot) + MAX_FABRIC_STORAGE_PAIRING_HEADROOM_BYTES <= MAX_FABRIC_STORAGE_BYTES
  );
}

function validateContextPath(contexts: readonly string[]): string {
  for (const segment of contexts) {
    if (!segment.length || segment.includes('.')) {
      throw new StorageError('Context must not contain empty segments or dots.');
    }
  }
  return contexts.join('.');
}

function encodeStoreKey(contextKey: string, key: string): string {
  return `${STORE_PREFIX}${encodeURIComponent(contextKey)}/${encodeURIComponent(key)}`;
}

function decodeStoreKey(storeKey: string): { contextKey: string; key: string } | null {
  if (!storeKey.startsWith(STORE_PREFIX)) return null;
  const rest = storeKey.slice(STORE_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash < 0) return null;
  try {
    return {
      contextKey: decodeURIComponent(rest.slice(0, slash)),
      key: decodeURIComponent(rest.slice(slash + 1)),
    };
  } catch {
    return null;
  }
}

export interface WhombatMatterStorageOptions {
  store?: InstanceStore | null;
  /** Authoritative sealed snapshot (fabric keys + peer addresses) from the host's sealed instance config. */
  sealedSnapshot?: MatterStorageSnapshot | null;
  /** Timer scheduler used for cache write coalescing (pass `ctx.setTimeout` so tests can drive the clock). */
  scheduleTimer?: (fn: () => void, ms: number) => { cancel(): void };
  /** Coalescing delay in milliseconds (defaults to `MATTER_STORE_COALESCE_MS`, 30 s). */
  coalesceMs?: number;
  /** Called whenever a sealed context changes so the running controller can re-emit sealed config. */
  onSealedChange?: () => void;
}

/**
 * Custom matter.js `StorageDriver` with strict separation between sealed fabric keys, immediate counters,
 * volatile session tickets, and coalesced runtime caches:
 *
 * - Sealed contexts ALWAYS load from `sealedSnapshot` (never from `ctx.store`), and mutations to sealed
 *   contexts are NEVER written into `ctx.store`.
 * - Durable protocol counters (`events/lastEventNumber`, `sessions/groupDataCounter`, per-peer `maxEventNumber`)
 *   write immediately straight to `ctx.store`.
 * - Cache contexts load from `ctx.store` and flush back through a coalesced 30-second buffer (and on `close()`),
 *   matching matter.js's own `writeCoalescingInterval` (`Seconds(30)`).
 * - `exportFabricSnapshot()` exports ONLY sealed contexts and enforces `MAX_FABRIC_STORAGE_BYTES`.
 */
export class WhombatMatterStorageDriver extends StorageDriver {
  static readonly id = 'whombat-store';

  #initialized = false;
  #data = new Map<string, Map<string, SupportedStorageTypes>>();
  #store: InstanceStore | null;
  #sealedSnapshot: MatterStorageSnapshot | null;
  #scheduleTimer: (fn: () => void, ms: number) => { cancel(): void };
  #coalesceMs: number;
  #onSealedChange: (() => void) | null;
  #pendingStoreOps = new Map<string, string | null>();
  #flushTimer: { cancel(): void } | null = null;
  #flushChain: Promise<void> = Promise.resolve();

  constructor(options: WhombatMatterStorageOptions = {}) {
    super();
    this.#store = options.store ?? null;
    this.#sealedSnapshot = options.sealedSnapshot ?? null;
    this.#coalesceMs = options.coalesceMs ?? MATTER_STORE_COALESCE_MS;
    this.#onSealedChange = options.onSealedChange ?? null;
    this.#scheduleTimer =
      options.scheduleTimer ??
      ((fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref?.();
        return { cancel: () => clearTimeout(handle) };
      });
  }

  override get initialized(): boolean {
    return this.#initialized;
  }

  override get writeCoalescingInterval(): Duration {
    return Seconds(Math.max(1, Math.round(this.#coalesceMs / 1000)));
  }

  override async initialize(): Promise<void> {
    if (this.#initialized) return;

    // 1. Load non-secret runtime caches and durable counters from `ctx.store` — never read sealed keys from it.
    if (this.#store) {
      const storeKeys = await this.#store.list(STORE_PREFIX);
      for (const storeKey of storeKeys) {
        const parsed = decodeStoreKey(storeKey);
        if (!parsed) continue;
        const partition = classifyMatterStorageEntry(parsed.contextKey, parsed.key);
        if (partition !== 'cache' && partition !== 'counter') continue;
        const raw = await this.#store.get(storeKey);
        if (raw === null) continue;
        this.#putLocal(parsed.contextKey, parsed.key, fromJson(raw));
      }
    }

    // 2. Always load fabric keys and peer addresses authoritatively from the sealed config snapshot.
    if (this.#sealedSnapshot) {
      for (const [contextKey, entries] of Object.entries(this.#sealedSnapshot)) {
        if (classifyMatterStorageContext(contextKey) !== 'sealed') continue;
        for (const [key, rawJson] of Object.entries(entries)) {
          this.#putLocal(contextKey, key, fromJson(rawJson));
        }
      }
    }

    this.#initialized = true;
  }

  /** Flushes any buffered cache mutations to `ctx.store` immediately. */
  async flush(): Promise<void> {
    if (this.#flushTimer) {
      this.#flushTimer.cancel();
      this.#flushTimer = null;
    }
    await this.#enqueueFlush();
  }

  override async close(): Promise<void> {
    await this.flush();
    this.#initialized = false;
  }

  override get(contexts: string[], key: string): SupportedStorageTypes | undefined {
    this.#assertInitialized();
    if (!key.length) throw new StorageError('Key must not be empty.');
    return this.#data.get(validateContextPath(contexts))?.get(key);
  }

  override has(contexts: string[], key: string): boolean {
    this.#assertInitialized();
    if (!key.length) throw new StorageError('Key must not be empty.');
    return this.#data.get(validateContextPath(contexts))?.has(key) ?? false;
  }

  override set(contexts: string[], values: Record<string, SupportedStorageTypes>): Promise<void>;
  override set(contexts: string[], key: string, value: SupportedStorageTypes): Promise<void>;
  override async set(
    contexts: string[],
    keyOrValues: string | Record<string, SupportedStorageTypes>,
    value?: SupportedStorageTypes,
  ): Promise<void> {
    this.#assertInitialized();
    const contextKey = validateContextPath(contexts);
    if (typeof keyOrValues === 'string') {
      if (!keyOrValues.length) throw new StorageError('Key must not be empty.');
      this.#putLocal(contextKey, keyOrValues, value);
      await this.#persistEntry(contextKey, keyOrValues, value);
      return;
    }
    let sealedChanged = false;
    for (const [key, entryValue] of Object.entries(keyOrValues)) {
      if (!key.length) throw new StorageError('Key must not be empty.');
      this.#putLocal(contextKey, key, entryValue);
      const partition = classifyMatterStorageEntry(contextKey, key);
      if (partition === 'counter') {
        await this.#writeCounterImmediate(encodeStoreKey(contextKey, key), toJson(entryValue));
      } else if (partition === 'cache') {
        this.#queueStoreOp(encodeStoreKey(contextKey, key), toJson(entryValue));
      } else if (partition === 'sealed') {
        sealedChanged = true;
      }
    }
    if (sealedChanged) {
      this.#onSealedChange?.();
    }
  }

  override async delete(contexts: readonly string[], key: string): Promise<void> {
    this.#assertInitialized();
    if (!key.length) throw new StorageError('Key must not be empty.');
    const contextKey = validateContextPath(contexts);
    const partition = classifyMatterStorageEntry(contextKey, key);
    const bucket = this.#data.get(contextKey);
    let existed = false;
    if (bucket) {
      existed = bucket.delete(key);
      if (bucket.size === 0) this.#data.delete(contextKey);
    }
    if (partition === 'counter') {
      await this.#writeCounterImmediate(encodeStoreKey(contextKey, key), null);
    } else if (partition === 'cache') {
      this.#queueStoreOp(encodeStoreKey(contextKey, key), null);
    } else if (partition === 'sealed' && existed) {
      this.#onSealedChange?.();
    }
  }

  override keys(contexts: readonly string[]): string[] {
    this.#assertInitialized();
    const bucket = this.#data.get(validateContextPath(contexts));
    return bucket ? [...bucket.keys()] : [];
  }

  override values(contexts: string[]): Record<string, SupportedStorageTypes> {
    this.#assertInitialized();
    const bucket = this.#data.get(validateContextPath(contexts));
    const out: Record<string, SupportedStorageTypes> = {};
    if (bucket) {
      for (const [k, v] of bucket) out[k] = v;
    }
    return out;
  }

  override contexts(contexts: readonly string[]): string[] {
    this.#assertInitialized();
    const contextKey = contexts.length ? validateContextPath(contexts) : '';
    const prefix = contextKey.length ? `${contextKey}.` : '';
    const found = new Set<string>();
    for (const key of this.#data.keys()) {
      if (!key.startsWith(prefix)) continue;
      const tail = key.slice(prefix.length);
      const dot = tail.indexOf('.');
      const child = dot >= 0 ? tail.slice(0, dot) : tail;
      if (child.length) found.add(child);
    }
    return [...found];
  }

  override async clearAll(contexts: readonly string[]): Promise<void> {
    this.#assertInitialized();
    const contextKey = contexts.length ? validateContextPath(contexts) : '';
    const prefix = contextKey.length ? `${contextKey}.` : '';
    const toRemove: { contextKey: string; keys: string[] }[] = [];
    for (const [existingContext, bucket] of this.#data) {
      if (!contextKey || existingContext === contextKey || existingContext.startsWith(prefix)) {
        toRemove.push({ contextKey: existingContext, keys: [...bucket.keys()] });
      }
    }
    let sealedChanged = false;
    for (const item of toRemove) {
      this.#data.delete(item.contextKey);
      for (const k of item.keys) {
        const partition = classifyMatterStorageEntry(item.contextKey, k);
        if (partition === 'counter') {
          await this.#writeCounterImmediate(encodeStoreKey(item.contextKey, k), null);
        } else if (partition === 'cache') {
          this.#queueStoreOp(encodeStoreKey(item.contextKey, k), null);
        } else if (partition === 'sealed') {
          sealedChanged = true;
        }
      }
    }
    if (sealedChanged) {
      this.#onSealedChange?.();
    }
  }

  /**
   * Exports ONLY the sealed fabric, CA, operational credentials, group keys, ACLs, controller, and
   * peer-address contexts for storage inside the sealed instance config (excluding all attribute caches,
   * counters, and session tickets), enforcing `MAX_FABRIC_STORAGE_BYTES`.
   */
  exportFabricSnapshot(): MatterStorageSnapshot {
    const out: MatterStorageSnapshot = {};
    for (const [contextKey, bucket] of this.#data) {
      if (bucket.size === 0) continue;
      if (classifyMatterStorageContext(contextKey) !== 'sealed') continue;
      const entries: Record<string, string> = {};
      for (const [k, v] of bucket) {
        entries[k] = toJson(v);
      }
      out[contextKey] = entries;
    }
    const bytes = estimateSnapshotBytes(out);
    if (bytes > MAX_FABRIC_STORAGE_BYTES) {
      throw new StorageError(
        `Matter fabric storage snapshot exceeds limit (${bytes} > ${MAX_FABRIC_STORAGE_BYTES} bytes).`,
      );
    }
    return out;
  }

  async #persistEntry(contextKey: string, key: string, value: SupportedStorageTypes): Promise<void> {
    const partition = classifyMatterStorageEntry(contextKey, key);
    if (partition === 'counter') {
      await this.#writeCounterImmediate(encodeStoreKey(contextKey, key), toJson(value));
    } else if (partition === 'cache') {
      this.#queueStoreOp(encodeStoreKey(contextKey, key), toJson(value));
    } else if (partition === 'sealed') {
      this.#onSealedChange?.();
    }
  }

  async #writeCounterImmediate(storeKey: string, serialized: string | null): Promise<void> {
    if (!this.#store) return;
    // Remove any stale buffered op for the same key and write straight to `ctx.store`.
    this.#pendingStoreOps.delete(storeKey);
    if (serialized === null) {
      await this.#store.delete(storeKey);
    } else {
      await this.#store.set(storeKey, serialized);
    }
  }

  #queueStoreOp(storeKey: string, serialized: string | null): void {
    if (!this.#store) return;
    this.#pendingStoreOps.set(storeKey, serialized);
    if (!this.#flushTimer) {
      this.#flushTimer = this.#scheduleTimer(() => {
        this.#flushTimer = null;
        void this.#enqueueFlush();
      }, this.#coalesceMs);
    }
  }

  #enqueueFlush(): Promise<void> {
    if (!this.#store || this.#pendingStoreOps.size === 0) return this.#flushChain;
    const batch = [...this.#pendingStoreOps.entries()];
    this.#pendingStoreOps.clear();
    const store = this.#store;
    this.#flushChain = this.#flushChain
      .then(async () => {
        for (const [storeKey, serialized] of batch) {
          if (serialized === null) {
            await store.delete(storeKey);
          } else {
            await store.set(storeKey, serialized);
          }
        }
      })
      .catch(() => {
        for (const [storeKey, serialized] of batch) {
          if (!this.#pendingStoreOps.has(storeKey)) {
            this.#pendingStoreOps.set(storeKey, serialized);
          }
        }
      });
    return this.#flushChain;
  }

  #putLocal(contextKey: string, key: string, value: SupportedStorageTypes): void {
    let bucket = this.#data.get(contextKey);
    if (!bucket) {
      bucket = new Map();
      this.#data.set(contextKey, bucket);
    }
    bucket.set(key, value);
  }

  #assertInitialized(): void {
    if (!this.#initialized) {
      throw new StorageError('Storage is not initialized.');
    }
  }
}

/**
 * Builds an isolated child `Environment` for the Matter controller:
 * - ensures `Filesystem` is absent so matter.js never touches `~/.matter` or writes loose files on disk;
 * - installs a dedicated `StorageService` backed exclusively by `driver` (plus in-memory blob storage).
 */
export function createMatterEnvironment(
  name: string,
  driver: WhombatMatterStorageDriver,
  parent: Environment = Environment.default,
): Environment {
  const env = new Environment(name, parent);
  const storageService = new StorageService(env);
  env.delete(Filesystem);
  storageService.registerDriver({
    id: WhombatMatterStorageDriver.id,
    create: () => driver,
  });
  storageService.defaultDriver = WhombatMatterStorageDriver.id;
  storageService.configuredDriver = WhombatMatterStorageDriver.id;
  storageService.registerBlobDriver({
    id: 'whombat-blob',
    create: () => new MemoryBlobStorageDriver(),
  });
  storageService.defaultBlobDriver = 'whombat-blob';
  storageService.configuredBlobDriver = 'whombat-blob';
  return env;
}
