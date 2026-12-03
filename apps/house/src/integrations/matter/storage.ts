// Matter.js storage adapter backed by the house service's per-instance store (`InstanceStore`) and sealed config.
// Removes `Filesystem` from the controller's child environment so matter.js never writes loose files on disk.
import {
  Environment,
  Filesystem,
  fromJson,
  Instant,
  MemoryBlobStorageDriver,
  StorageDriver,
  StorageError,
  StorageService,
  type SupportedStorageTypes,
  toJson,
} from '@matter/main';
import { z } from 'zod';
import type { InstanceStore } from '../integration.js';

/** Serialized matter.js KV snapshot (contextPath -> key -> matter.js JSON string) stored sealed in instance config. */
export const MatterStorageSnapshotSchema = z.record(z.string(), z.record(z.string(), z.string()));
export type MatterStorageSnapshot = z.infer<typeof MatterStorageSnapshotSchema>;

const STORE_PREFIX = 'matter:kv:';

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

/**
 * Custom matter.js `StorageDriver` backed by an in-memory map mirrored through the host's `InstanceStore`.
 *
 * - On `initialize()`, loads any existing entries from `InstanceStore`. If `InstanceStore` is empty (first boot
 *   after setup, or after a backup restore where only the sealed config arrived), seeds from `seedSnapshot` and
 *   writes those entries into `InstanceStore`.
 * - Every mutation writes through to `InstanceStore` using matter.js's lossless `toJson`/`fromJson` codec
 *   (preserving `bigint`, `Uint8Array`/`Bytes`, `Map`, and `Duration`).
 * - When `InstanceStore` is omitted (for example during setup before an instance exists, or on a host without a
 *   store), runs purely in memory and can export its full state via `exportSnapshot()` for sealed storage in config.
 */
export class WhombatMatterStorageDriver extends StorageDriver {
  static readonly id = 'whombat-store';

  #initialized = false;
  #data = new Map<string, Map<string, SupportedStorageTypes>>();
  #store: InstanceStore | null;
  #seedSnapshot: MatterStorageSnapshot | null;

  constructor(options: { store?: InstanceStore | null; seedSnapshot?: MatterStorageSnapshot | null } = {}) {
    super();
    this.#store = options.store ?? null;
    this.#seedSnapshot = options.seedSnapshot ?? null;
  }

  override get initialized(): boolean {
    return this.#initialized;
  }

  override get writeCoalescingInterval(): typeof Instant {
    return Instant;
  }

  override async initialize(): Promise<void> {
    if (this.#initialized) return;
    let loadedFromStore = false;

    if (this.#store) {
      const storeKeys = await this.#store.list(STORE_PREFIX);
      for (const storeKey of storeKeys) {
        const parsed = decodeStoreKey(storeKey);
        if (!parsed) continue;
        const raw = await this.#store.get(storeKey);
        if (raw === null) continue;
        this.#putLocal(parsed.contextKey, parsed.key, fromJson(raw));
        loadedFromStore = true;
      }
    }

    if (!loadedFromStore && this.#seedSnapshot) {
      for (const [contextKey, entries] of Object.entries(this.#seedSnapshot)) {
        for (const [key, rawJson] of Object.entries(entries)) {
          this.#putLocal(contextKey, key, fromJson(rawJson));
          if (this.#store) {
            await this.#store.set(encodeStoreKey(contextKey, key), rawJson);
          }
        }
      }
    }

    this.#initialized = true;
  }

  override async close(): Promise<void> {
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
      if (this.#store) {
        await this.#store.set(encodeStoreKey(contextKey, keyOrValues), toJson(value));
      }
      return;
    }
    for (const [key, entryValue] of Object.entries(keyOrValues)) {
      if (!key.length) throw new StorageError('Key must not be empty.');
      this.#putLocal(contextKey, key, entryValue);
      if (this.#store) {
        await this.#store.set(encodeStoreKey(contextKey, key), toJson(entryValue));
      }
    }
  }

  override async delete(contexts: readonly string[], key: string): Promise<void> {
    this.#assertInitialized();
    if (!key.length) throw new StorageError('Key must not be empty.');
    const contextKey = validateContextPath(contexts);
    const bucket = this.#data.get(contextKey);
    if (bucket) {
      bucket.delete(key);
      if (bucket.size === 0) this.#data.delete(contextKey);
    }
    if (this.#store) {
      await this.#store.delete(encodeStoreKey(contextKey, key));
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
    for (const item of toRemove) {
      this.#data.delete(item.contextKey);
      if (this.#store) {
        for (const k of item.keys) {
          await this.#store.delete(encodeStoreKey(item.contextKey, k));
        }
      }
    }
  }

  /**
   * Exports every stored context/key as matter.js JSON strings so fabric credentials, operational certificates,
   * and peer records can be persisted inside the sealed instance config.
   */
  exportSnapshot(): MatterStorageSnapshot {
    const out: MatterStorageSnapshot = {};
    for (const [contextKey, bucket] of this.#data) {
      if (bucket.size === 0) continue;
      const entries: Record<string, string> = {};
      for (const [k, v] of bucket) {
        entries[k] = toJson(v);
      }
      out[contextKey] = entries;
    }
    return out;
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
 * Builds an isolated child `Environment` for one Matter controller instance:
 * - removes `Filesystem` so matter.js never touches `~/.matter` or writes loose files on disk;
 * - installs a dedicated `StorageService` backed exclusively by `driver` (plus in-memory blob storage).
 */
export function createMatterEnvironment(
  name: string,
  driver: WhombatMatterStorageDriver,
  parent: Environment = Environment.default,
): Environment {
  const env = new Environment(name, parent);
  // Install StorageService first so the child environment allocates its own service map before `delete(Filesystem)`
  // records the null tombstone that blocks inheriting NodeJsFilesystem from `Environment.default`.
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
