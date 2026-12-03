// SQLite-backed store (`node:sqlite`) for the house service: integration instances (with sealed configs),
// last-heard devices and capability states (surviving restarts before hubs answer), service token hash,
// restore pause state, and atomic `VACUUM INTO` backup exports.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type HouseCapabilityState,
  type HouseIntegrationId,
  type HouseServiceExportResult,
  HouseServiceNativeDevice,
} from '@whombat/core';
import type { InstanceStore } from '../integrations/integration.js';
import { applyStoreMigrations, STORE_MIGRATIONS, type StoreMigration } from './migrations.js';
import { sealJson, unsealJson } from './seal.js';
import { writeInstanceDataTar } from './tar.js';

export interface StoredInstance {
  id: string;
  integration: HouseIntegrationId;
  configVersion: number;
  title: string;
  uniqueKey: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface HouseStoreOptions {
  stateDir: string;
  sealingKey: Buffer;
  now?: () => number;
  migrations?: readonly StoreMigration[];
}

const META_SERVICE_TOKEN_HASH = 'service_token_hash';
const META_PAUSED = 'paused';
const META_EXPORTED_AT = 'exported_at';

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function writeFileFsync(path: string, data: Buffer | string, mode: number): void {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const fd = openSync(
    path,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW,
    mode,
  );
  try {
    let offset = 0;
    while (offset < buf.length) {
      const n = writeSync(fd, buf, offset, buf.length - offset);
      if (n <= 0) throw new Error(`Short write while writing ${path}.`);
      offset += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(path, mode);
}

function fsyncFile(path: string): void {
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function fsyncDir(dirPath: string): void {
  const fd = openSync(dirPath, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function instanceAad(id: string, integration: HouseIntegrationId): string {
  return `whombat:house:instance:${id}:${integration}`;
}

function instanceKvAad(instanceId: string, key: string): string {
  return `whombat:house:kv:v1:${instanceId}:${key}`;
}

function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

export class HouseStore {
  readonly stateDir: string;
  readonly dbPath: string;
  readonly storeVersion: number;
  readonly storeFloor: number;
  readonly appliedMigrations: readonly string[];

  readonly #db: DatabaseSync;
  readonly #sealingKey: Buffer;
  readonly #now: () => number;
  #closed = false;

  constructor(options: HouseStoreOptions) {
    mkdirSync(options.stateDir, { recursive: true, mode: 0o700 });
    this.stateDir = options.stateDir;
    this.dbPath = join(options.stateDir, 'house.db');
    this.#sealingKey = Buffer.from(options.sealingKey);
    this.#now = options.now ?? (() => Date.now());

    this.#db = new DatabaseSync(this.dbPath);
    try {
      this.#db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
      `);
      const mig = applyStoreMigrations(this.#db, this.#now(), options.migrations ?? STORE_MIGRATIONS);
      this.storeVersion = mig.version;
      this.storeFloor = mig.floor;
      this.appliedMigrations = mig.applied;
    } catch (err) {
      this.#db.close();
      throw err;
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Metadata: service token hash & restore/quarantine pause
  // -------------------------------------------------------------------------------------------------------------

  #getMeta(key: string): string | null {
    const row = this.#db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  #setMeta(key: string, value: string): void {
    this.#db
      .prepare(
        'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  #deleteMeta(key: string): void {
    this.#db.prepare('DELETE FROM schema_meta WHERE key = ?').run(key);
  }

  /** Hex SHA-256 of the bound server service token, or null on a fresh store. */
  getServiceTokenHash(): string | null {
    return this.#getMeta(META_SERVICE_TOKEN_HASH);
  }

  /**
   * Verifies a server hello token against the stored hash. On a fresh store (no hash yet), binds the
   * store to this token's SHA-256 hash and never keeps the plaintext token.
   */
  verifyOrBindServiceToken(token: string): { ok: boolean; bound: boolean } {
    if (token.length < 32 || token.length > 512) {
      return { ok: false, bound: false };
    }
    for (let i = 0; i < token.length; i += 1) {
      const code = token.charCodeAt(i);
      if (code <= 0x20 || code === 0x7f) return { ok: false, bound: false };
    }
    const candidate = sha256Hex(token);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.getServiceTokenHash();
      if (!existing) {
        this.#setMeta(META_SERVICE_TOKEN_HASH, candidate);
        this.#db.exec('COMMIT');
        return { ok: true, bound: true };
      }
      this.#db.exec('COMMIT');
      const a = Buffer.from(candidate, 'hex');
      const b = Buffer.from(existing, 'hex');
      const ok = a.length === b.length && timingSafeEqual(a, b);
      return { ok, bound: false };
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  /** True while paused after a restore or during box quarantine (nothing may be controlled). */
  isPaused(): boolean {
    const val = this.#getMeta(META_PAUSED);
    return val === 'restore' || val === 'quarantine' || val === '1';
  }

  setPaused(paused: boolean, reason: 'restore' | 'quarantine' = 'quarantine'): void {
    if (paused) this.#setMeta(META_PAUSED, reason);
    else this.#deleteMeta(META_PAUSED);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Integration instances (configs sealed with AES-256-GCM)
  // -------------------------------------------------------------------------------------------------------------

  listInstances(): StoredInstance[] {
    const rows = this.#db
      .prepare(
        `SELECT id, integration, config_version, title, unique_key, enabled, created_at, updated_at
         FROM instances ORDER BY created_at ASC, id ASC`,
      )
      .all() as {
      id: string;
      integration: string;
      config_version: number;
      title: string;
      unique_key: string;
      enabled: number;
      created_at: number;
      updated_at: number;
    }[];
    return rows.map(toStoredInstance);
  }

  getInstance(id: string): StoredInstance | null {
    const row = this.#db
      .prepare(
        `SELECT id, integration, config_version, title, unique_key, enabled, created_at, updated_at
         FROM instances WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          integration: string;
          config_version: number;
          title: string;
          unique_key: string;
          enabled: number;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    return row ? toStoredInstance(row) : null;
  }

  getInstanceByUniqueKey(integration: HouseIntegrationId, uniqueKey: string): StoredInstance | null {
    const row = this.#db
      .prepare(
        `SELECT id, integration, config_version, title, unique_key, enabled, created_at, updated_at
         FROM instances WHERE integration = ? AND unique_key = ?`,
      )
      .get(integration, uniqueKey) as
      | {
          id: string;
          integration: string;
          config_version: number;
          title: string;
          unique_key: string;
          enabled: number;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    return row ? toStoredInstance(row) : null;
  }

  createInstance(input: {
    id: string;
    integration: HouseIntegrationId;
    configVersion: number;
    config: unknown;
    title: string;
    uniqueKey: string;
    enabled?: boolean;
  }): StoredInstance {
    const now = this.#now();
    const enabled = input.enabled ?? true;
    const sealed = sealJson(this.#sealingKey, instanceAad(input.id, input.integration), input.config);
    this.#db
      .prepare(
        `INSERT INTO instances (id, integration, config_version, sealed_config, title, unique_key, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.integration,
        input.configVersion,
        sealed,
        input.title,
        input.uniqueKey,
        enabled ? 1 : 0,
        now,
        now,
      );
    return {
      id: input.id,
      integration: input.integration,
      configVersion: input.configVersion,
      title: input.title,
      uniqueKey: input.uniqueKey,
      enabled,
      createdAt: now,
      updatedAt: now,
    };
  }

  unsealInstanceConfig(id: string): { instance: StoredInstance; config: unknown } | null {
    const row = this.#db
      .prepare(
        `SELECT id, integration, config_version, sealed_config, title, unique_key, enabled, created_at, updated_at
         FROM instances WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          integration: string;
          config_version: number;
          sealed_config: string;
          title: string;
          unique_key: string;
          enabled: number;
          created_at: number;
          updated_at: number;
        }
      | undefined;
    if (!row) return null;
    const instance = toStoredInstance(row);
    const config = unsealJson(
      this.#sealingKey,
      instanceAad(instance.id, instance.integration),
      row.sealed_config,
    );
    return { instance, config };
  }

  updateInstanceConfig(id: string, configVersion: number, config: unknown): boolean {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.getInstance(id);
      if (!existing) {
        this.#db.exec('ROLLBACK');
        return false;
      }
      const sealed = sealJson(this.#sealingKey, instanceAad(existing.id, existing.integration), config);
      const res = this.#db
        .prepare('UPDATE instances SET config_version = ?, sealed_config = ?, updated_at = ? WHERE id = ?')
        .run(configVersion, sealed, this.#now(), id);
      this.#db.exec('COMMIT');
      return Number(res.changes) > 0;
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  setInstanceEnabled(id: string, enabled: boolean): StoredInstance | null {
    const res = this.#db
      .prepare('UPDATE instances SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, this.#now(), id);
    if (Number(res.changes) === 0) return null;
    return this.getInstance(id);
  }

  removeInstance(id: string): boolean {
    const res = this.#db.prepare('DELETE FROM instances WHERE id = ?').run(id);
    this.removeInstanceDataDir(id);
    return Number(res.changes) > 0;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Per-instance private data directory (`$WHOMBAT_HOUSE_STATE/data/<instanceId>`, mode 0700)
  // -------------------------------------------------------------------------------------------------------------

  instanceDataRoot(): string {
    return join(this.stateDir, 'data');
  }

  instanceDataDir(instanceId: string): string {
    if (!instanceId || !/^[A-Za-z0-9_-]+$/.test(instanceId)) {
      throw new Error(`Invalid instance id for dataDir: "${instanceId}".`);
    }
    return join(this.instanceDataRoot(), instanceId);
  }

  ensureInstanceDataDir(instanceId: string): string {
    const root = this.instanceDataRoot();
    mkdirSync(root, { recursive: true, mode: 0o700 });
    chmodSync(root, 0o700);
    const dir = this.instanceDataDir(instanceId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return dir;
  }

  removeInstanceDataDir(instanceId: string): void {
    if (!instanceId || !/^[A-Za-z0-9_-]+$/.test(instanceId)) return;
    rmSync(join(this.instanceDataRoot(), instanceId), { recursive: true, force: true });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Stable per-instance listener ports from `WHOMBAT_HOUSE_LISTEN_PORTS`
  // -------------------------------------------------------------------------------------------------------------

  getInstancePorts(instanceId: string): number[] {
    const rows = this.#db
      .prepare('SELECT port FROM instance_ports WHERE instance_id = ? ORDER BY idx ASC')
      .all(instanceId) as { port: number }[];
    return rows.map((r) => r.port);
  }

  /**
   * Ensures `instanceId` owns exactly `count` distinct ports inside `range`, keeping any already-stored
   * in-range ports in order so assignments stay stable across restarts.
   */
  ensureInstancePorts(
    instanceId: string,
    count: number,
    range: { first: number; last: number } | null,
  ): number[] {
    const wanted = Math.max(0, Math.floor(count));
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (wanted === 0 || !range) {
        if (wanted === 0) {
          this.#db.prepare('DELETE FROM instance_ports WHERE instance_id = ?').run(instanceId);
        }
        this.#db.exec('COMMIT');
        return [];
      }

      const existing = this.#db
        .prepare('SELECT idx, port FROM instance_ports WHERE instance_id = ? ORDER BY idx ASC')
        .all(instanceId) as { idx: number; port: number }[];

      const validExisting = existing
        .filter((r) => r.port >= range.first && r.port <= range.last)
        .slice(0, wanted)
        .map((r) => r.port);

      if (validExisting.length === wanted && existing.length === wanted) {
        this.#db.exec('COMMIT');
        return validExisting;
      }

      // Rewrite this instance's port rows while preserving already-valid ports in order.
      this.#db.prepare('DELETE FROM instance_ports WHERE instance_id = ?').run(instanceId);

      const usedRows = this.#db.prepare('SELECT port FROM instance_ports').all() as { port: number }[];
      const used = new Set<number>(usedRows.map((r) => r.port));
      const assigned: number[] = [];
      for (const p of validExisting) {
        if (!used.has(p)) {
          used.add(p);
          assigned.push(p);
        }
      }

      for (let port = range.first; port <= range.last && assigned.length < wanted; port += 1) {
        if (used.has(port)) continue;
        used.add(port);
        assigned.push(port);
      }

      if (assigned.length < wanted) {
        throw new Error(
          `Not enough free listener ports in ${range.first}-${range.last} (needed ${wanted}, got ${assigned.length}).`,
        );
      }

      const insert = this.#db.prepare('INSERT INTO instance_ports (instance_id, idx, port) VALUES (?, ?, ?)');
      for (let idx = 0; idx < assigned.length; idx += 1) {
        insert.run(instanceId, idx, assigned[idx] as number);
      }

      this.#db.exec('COMMIT');
      return assigned;
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Per-instance sealed key-value store (`ctx.store`)
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Returns a persistent `InstanceStore` for `instanceId` backed by `instance_kv` with AES-256-GCM sealed values.
   * Rows are isolated per instance (and bound via AAD to both `instanceId` and `key`) and removed on cascade when
   * the instance is deleted.
   */
  instanceStore(instanceId: string): InstanceStore {
    return {
      get: async (key: string): Promise<string | null> => {
        if (this.#closed) return null;
        const row = this.#db
          .prepare('SELECT sealed_value FROM instance_kv WHERE instance_id = ? AND key = ?')
          .get(instanceId, key) as { sealed_value: string } | undefined;
        if (!row) return null;
        const unsealed = unsealJson(this.#sealingKey, instanceKvAad(instanceId, key), row.sealed_value);
        return typeof unsealed === 'string' ? unsealed : null;
      },
      set: async (key: string, value: string): Promise<void> => {
        if (this.#closed) return;
        const sealed = sealJson(this.#sealingKey, instanceKvAad(instanceId, key), value);
        this.#db
          .prepare(
            `INSERT INTO instance_kv (instance_id, key, sealed_value, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(instance_id, key) DO UPDATE SET
               sealed_value = excluded.sealed_value,
               updated_at = excluded.updated_at`,
          )
          .run(instanceId, key, sealed, this.#now());
      },
      delete: async (key: string): Promise<void> => {
        if (this.#closed) return;
        this.#db.prepare('DELETE FROM instance_kv WHERE instance_id = ? AND key = ?').run(instanceId, key);
      },
      list: async (prefix?: string): Promise<string[]> => {
        if (this.#closed) return [];
        const rows = prefix
          ? (this.#db
              .prepare(
                'SELECT key FROM instance_kv WHERE instance_id = ? AND substr(key, 1, length(?)) = ? ORDER BY key ASC',
              )
              .all(instanceId, prefix, prefix) as { key: string }[])
          : (this.#db
              .prepare('SELECT key FROM instance_kv WHERE instance_id = ? ORDER BY key ASC')
              .all(instanceId) as { key: string }[]);
        return rows.map((r) => r.key);
      },
      clear: async (prefix?: string): Promise<void> => {
        if (this.#closed) return;
        if (prefix) {
          this.#db
            .prepare('DELETE FROM instance_kv WHERE instance_id = ? AND substr(key, 1, length(?)) = ?')
            .run(instanceId, prefix, prefix);
        } else {
          this.#db.prepare('DELETE FROM instance_kv WHERE instance_id = ?').run(instanceId);
        }
      },
    };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Cached devices & states (so restarts show last-reported devices before hubs answer)
  // -------------------------------------------------------------------------------------------------------------

  saveInstanceDevices(instanceId: string, devices: readonly HouseServiceNativeDevice[]): void {
    const now = this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('DELETE FROM cached_devices WHERE instance_id = ?').run(instanceId);
      const insert = this.#db.prepare(
        'INSERT INTO cached_devices (instance_id, device_key, device_json, updated_at) VALUES (?, ?, ?, ?)',
      );
      const validPairs = new Set<string>();
      for (const dev of devices) {
        insert.run(instanceId, dev.key, JSON.stringify(dev), now);
        for (const cap of dev.capabilities) {
          validPairs.add(`${dev.key}\0${cap.key}`);
        }
      }
      // Drop cached states for capabilities no longer on the device list.
      const existingStates = this.#db
        .prepare('SELECT device_key, capability_key FROM cached_states WHERE instance_id = ?')
        .all(instanceId) as { device_key: string; capability_key: string }[];
      const delState = this.#db.prepare(
        'DELETE FROM cached_states WHERE instance_id = ? AND device_key = ? AND capability_key = ?',
      );
      for (const st of existingStates) {
        if (!validPairs.has(`${st.device_key}\0${st.capability_key}`)) {
          delState.run(instanceId, st.device_key, st.capability_key);
        }
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  loadInstanceDevices(instanceId: string): HouseServiceNativeDevice[] {
    const rows = this.#db
      .prepare('SELECT device_json FROM cached_devices WHERE instance_id = ? ORDER BY device_key ASC')
      .all(instanceId) as { device_json: string }[];
    const out: HouseServiceNativeDevice[] = [];
    for (const row of rows) {
      try {
        const parsed = HouseServiceNativeDevice.safeParse(JSON.parse(row.device_json));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // Skip corrupted cache entry; the live instance will repopulate it.
      }
    }
    return out;
  }

  saveCapabilityState(
    instanceId: string,
    deviceKey: string,
    capabilityKey: string,
    state: HouseCapabilityState,
  ): void {
    this.#db
      .prepare(
        `INSERT INTO cached_states (instance_id, device_key, capability_key, state_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(instance_id, device_key, capability_key)
         DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
      )
      .run(instanceId, deviceKey, capabilityKey, JSON.stringify(state), this.#now());
  }

  loadInstanceStates(instanceId: string): Map<string, Map<string, HouseCapabilityState>> {
    const rows = this.#db
      .prepare('SELECT device_key, capability_key, state_json FROM cached_states WHERE instance_id = ?')
      .all(instanceId) as { device_key: string; capability_key: string; state_json: string }[];
    const byDevice = new Map<string, Map<string, HouseCapabilityState>>();
    for (const row of rows) {
      try {
        const state = JSON.parse(row.state_json) as HouseCapabilityState;
        let capMap = byDevice.get(row.device_key);
        if (!capMap) {
          capMap = new Map();
          byDevice.set(row.device_key, capMap);
        }
        capMap.set(row.capability_key, state);
      } catch {
        // Ignore corrupted cached state entry.
      }
    }
    return byDevice;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Checkpoint backup export (`VACUUM INTO` + sealing key)
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Writes a consistent SQLite snapshot (`VACUUM INTO`), the sealing key, optional `data.tar` (POSIX tar of
   * `data/` when any live instance has files), and `manifest.json` (`whombat.house-backup/1`) atomically into
   * `backupDir`: every file is staged in a temporary folder, fsynced, then renamed into `backupDir` with
   * `manifest.json` last. The exported DB copy is marked `paused = 'restore'` while the live store stays
   * untouched.
   */
  exportBackup(backupDir: string, checkpointId: string | null = null): HouseServiceExportResult {
    mkdirSync(backupDir, { recursive: true, mode: 0o750 });
    const suffix = randomBytes(6).toString('hex');
    const tmpDir = join(backupDir, `.export.tmp-${suffix}`);
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });

    const tmpDb = join(tmpDir, 'house.db');
    const tmpKey = join(tmpDir, 'house.key');
    const tmpData = join(tmpDir, 'data.tar');
    const tmpManifest = join(tmpDir, 'manifest.json');
    const finalDb = join(backupDir, 'house.db');
    const finalKey = join(backupDir, 'house.key');
    const finalData = join(backupDir, 'data.tar');
    const finalManifest = join(backupDir, 'manifest.json');
    const writtenAt = new Date(this.#now()).toISOString();
    const normalizedCheckpointId = checkpointId?.trim() || null;

    try {
      this.#db.exec(`VACUUM INTO '${escapeSqlString(tmpDb)}'`);

      // Mark only the exported copy paused for restore and switch it to single-file rollback journal mode.
      const copy = new DatabaseSync(tmpDb);
      try {
        copy.exec('PRAGMA journal_mode = DELETE;');
        copy
          .prepare(
            'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          )
          .run(META_PAUSED, 'restore');
        copy
          .prepare(
            'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          )
          .run(META_EXPORTED_AT, writtenAt);
      } finally {
        copy.close();
      }
      // Clean up any transient journal file next to tmpDb.
      rmSync(`${tmpDb}-wal`, { force: true });
      rmSync(`${tmpDb}-shm`, { force: true });
      rmSync(`${tmpDb}-journal`, { force: true });

      chmodSync(tmpDb, 0o640);
      fsyncFile(tmpDb);
      const dbSha256 = sha256Hex(readFileSync(tmpDb));

      writeFileFsync(tmpKey, this.#sealingKey, 0o640);
      const keySha256 = sha256Hex(this.#sealingKey);

      // Archive `<stateDir>/data/<instanceId>/...` into `data.tar` only when any live instance has files.
      const liveIds = this.listInstances().map((inst) => inst.id);
      const tarResult = writeInstanceDataTar(tmpData, this.instanceDataRoot(), liveIds, 0o640);
      const dataSha256 = tarResult ? tarResult.sha256 : null;

      const manifest: Record<string, unknown> = {
        format: 'whombat.house-backup/1',
        storeVersion: this.storeVersion,
        dbSha256,
        keySha256,
        ...(dataSha256 ? { dataSha256 } : {}),
        writtenAt,
        checkpointId: normalizedCheckpointId,
      };
      writeFileFsync(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, 0o640);
      fsyncDir(tmpDir);

      // Rename data files into place first, then `manifest.json` LAST so a visible manifest always names
      // already-whole, fsynced files.
      renameSync(tmpDb, finalDb);
      renameSync(tmpKey, finalKey);
      if (dataSha256) {
        renameSync(tmpData, finalData);
      }
      renameSync(tmpManifest, finalManifest);
      if (!dataSha256) {
        rmSync(finalData, { force: true });
      }
      rmSync(tmpDir, { recursive: true, force: true });
      fsyncDir(backupDir);

      return {
        path: backupDir,
        storeVersion: this.storeVersion,
        storeFloor: this.storeFloor,
        writtenAt,
        exportedAt: writtenAt,
        checkpointId: normalizedCheckpointId,
        dbSha256,
        keySha256,
        ...(dataSha256 ? { dataSha256 } : {}),
      };
    } catch (err) {
      rmSync(tmpDir, { recursive: true, force: true });
      throw err;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#db.close();
  }
}

function toStoredInstance(row: {
  id: string;
  integration: string;
  config_version: number;
  title: string;
  unique_key: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}): StoredInstance {
  return {
    id: row.id,
    integration: row.integration as HouseIntegrationId,
    configVersion: row.config_version,
    title: row.title,
    uniqueKey: row.unique_key,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
