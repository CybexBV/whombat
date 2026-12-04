// SQLite-backed store (`node:sqlite`) for the house service: integration instances (with sealed configs),
// last-heard devices and capability states (surviving restarts before hubs answer), service token hash,
// restore pause state, and atomic `VACUUM INTO` backup exports.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  constants as fsConstants,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type HouseAutomationDeadline,
  HouseAutomationEntry,
  type HouseAutomationPendingAction,
  type HouseCapabilityState,
  type HouseClimateLimits,
  HouseHelperDefinition,
  HouseHelperState,
  type HouseIntegrationId,
  type HousePresenceState,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  type HouseServiceAutomationNoticeRecord,
  HouseServiceAutomationRunRecord,
  HouseServiceCapabilityMapping,
  type HouseServiceExportResult,
  HouseServiceNativeDevice,
  type HouseSpot,
  type HouseTempUnit,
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
  /**
   * Called once an export's folder is whole on disk and before `manifest.json` names it: lets a test stand in for a
   * power cut at the one moment the backup must still see the previous export.
   */
  onExportFolderWritten?: (exportDir: string) => void;
}

const META_SERVICE_TOKEN_HASH = 'service_token_hash';
const META_PAUSED = 'paused';
const META_EXPORTED_AT = 'exported_at';
/** A valve or siren that didn't go off at its time, as the house service tells Whombat. */
export interface HouseFailedDeadline {
  deadlineId: HouseAutomationDeadline['id'];
  kindOfDeadline: 'watering' | 'siren';
  deviceId: HouseAutomationDeadline['deviceId'];
  capabilityId: HouseAutomationDeadline['capabilityId'];
  automationId: HouseAutomationDeadline['automationId'];
  at: number;
}

const META_AUTO_SPOT = 'automation_spot';
const META_AUTO_PRESENCE = 'automation_presence';
const META_AUTO_PRESENCE_VERSION = 'automation_presence_version';
const META_AUTO_CLIMATE = 'automation_climate_limits';
const META_AUTO_ALARM_FIRING = 'automation_alarm_firing_started_at';
const META_AUTO_LAST_ACTIVE = 'automation_last_active_at';
const MAX_STORED_SYNCED_RUNS = 500;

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
  readonly #onExportFolderWritten: ((exportDir: string) => void) | undefined;
  #closed = false;

  constructor(options: HouseStoreOptions) {
    mkdirSync(options.stateDir, { recursive: true, mode: 0o700 });
    this.stateDir = options.stateDir;
    this.dbPath = join(options.stateDir, 'house.db');
    this.#sealingKey = Buffer.from(options.sealingKey);
    this.#now = options.now ?? (() => Date.now());
    this.#onExportFolderWritten = options.onExportFolderWritten;

    this.#db = new DatabaseSync(this.dbPath);
    try {
      this.#db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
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

  /**
   * Config, keys, the service token, ports and the pause flag are written with `synchronous = FULL`: on disk before
   * the call returns. Everything else is the cache of devices and readings, written with NORMAL, which in WAL mode
   * skips an fsync per reading and can lose only the last readings on a power cut (the hubs send them again).
   */
  #durably<T>(write: () => T): T {
    this.#db.exec('PRAGMA synchronous = FULL');
    try {
      return write();
    } finally {
      this.#db.exec('PRAGMA synchronous = NORMAL');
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
    return this.#durably(() => {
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
    });
  }

  /** True while paused after a restore or during box quarantine (nothing may be controlled). */
  isPaused(): boolean {
    const val = this.#getMeta(META_PAUSED);
    return val === 'restore' || val === 'quarantine' || val === '1';
  }

  setPaused(paused: boolean, reason: 'restore' | 'quarantine' = 'quarantine'): void {
    this.#durably(() => {
      if (paused) this.#setMeta(META_PAUSED, reason);
      else this.#deleteMeta(META_PAUSED);
    });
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
    this.#durably(() =>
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
        ),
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
    return this.#durably(() => this.#updateInstanceConfig(id, configVersion, config));
  }

  #updateInstanceConfig(id: string, configVersion: number, config: unknown): boolean {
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
    const res = this.#durably(() =>
      this.#db
        .prepare('UPDATE instances SET enabled = ?, updated_at = ? WHERE id = ?')
        .run(enabled ? 1 : 0, this.#now(), id),
    );
    if (Number(res.changes) === 0) return null;
    return this.getInstance(id);
  }

  removeInstance(id: string): boolean {
    const res = this.#durably(() => this.#db.prepare('DELETE FROM instances WHERE id = ?').run(id));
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
  // Stable per-integration listener ports from `WHOMBAT_HOUSE_LISTEN_PORTS` (never reused by another integration)
  // -------------------------------------------------------------------------------------------------------------

  getIntegrationPorts(integration: HouseIntegrationId): number[] {
    const rows = this.#db
      .prepare('SELECT port FROM integration_ports WHERE integration = ? ORDER BY idx ASC')
      .all(integration) as { port: number }[];
    return rows.map((r) => r.port);
  }

  /**
   * Ensures `integration` owns at least `count` distinct ports persisted permanently in SQLite so setup and
   * every instance of that integration always receive the exact same ports across restarts and updates.
   * Rows are never deleted, so a port once assigned to an integration is never reused by another integration.
   */
  ensureIntegrationPorts(
    integration: HouseIntegrationId,
    count: number,
    range: { first: number; last: number } | null,
  ): number[] {
    return this.#durably(() => this.#ensureIntegrationPorts(integration, count, range));
  }

  #ensureIntegrationPorts(
    integration: HouseIntegrationId,
    count: number,
    range: { first: number; last: number } | null,
  ): number[] {
    const wanted = Math.max(0, Math.floor(count));
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (wanted === 0) {
        this.#db.exec('COMMIT');
        return [];
      }

      const existing = this.#db
        .prepare('SELECT idx, port FROM integration_ports WHERE integration = ? ORDER BY idx ASC')
        .all(integration) as { idx: number; port: number }[];

      if (existing.length >= wanted) {
        this.#db.exec('COMMIT');
        return existing.slice(0, wanted).map((r) => r.port);
      }

      if (!range) {
        this.#db.exec('COMMIT');
        return existing.map((r) => r.port);
      }

      const usedRows = this.#db.prepare('SELECT port FROM integration_ports').all() as { port: number }[];
      const used = new Set<number>(usedRows.map((r) => r.port));
      const added: number[] = [];

      for (let port = range.first; port <= range.last && existing.length + added.length < wanted; port += 1) {
        if (used.has(port)) continue;
        used.add(port);
        added.push(port);
      }

      if (existing.length + added.length < wanted) {
        throw new Error(
          `Not enough free listener ports in ${range.first}-${range.last} (needed ${wanted}, got ${existing.length + added.length}).`,
        );
      }

      const insert = this.#db.prepare(
        'INSERT INTO integration_ports (integration, idx, port) VALUES (?, ?, ?)',
      );
      let nextIdx = existing.length > 0 ? (existing[existing.length - 1] as { idx: number }).idx + 1 : 0;
      for (const port of added) {
        insert.run(integration, nextIdx, port);
        nextIdx += 1;
      }

      this.#db.exec('COMMIT');
      return [...existing.map((r) => r.port), ...added];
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
        this.#durably(() =>
          this.#db
            .prepare(
              `INSERT INTO instance_kv (instance_id, key, sealed_value, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(instance_id, key) DO UPDATE SET
               sealed_value = excluded.sealed_value,
               updated_at = excluded.updated_at`,
            )
            .run(instanceId, key, sealed, this.#now()),
        );
      },
      delete: async (key: string): Promise<void> => {
        if (this.#closed) return;
        this.#durably(() =>
          this.#db.prepare('DELETE FROM instance_kv WHERE instance_id = ? AND key = ?').run(instanceId, key),
        );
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
        this.#durably(() => {
          if (prefix) {
            this.#db
              .prepare('DELETE FROM instance_kv WHERE instance_id = ? AND substr(key, 1, length(?)) = ?')
              .run(instanceId, prefix, prefix);
          } else {
            this.#db.prepare('DELETE FROM instance_kv WHERE instance_id = ?').run(instanceId);
          }
        });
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
  // Native house automations persistence (migration 0002_automations)
  // -------------------------------------------------------------------------------------------------------------

  listAutomations(): HouseAutomationEntry[] {
    const rows = this.#db.prepare('SELECT entry_json FROM automation_definitions ORDER BY id ASC').all() as {
      entry_json: string;
    }[];
    const out: HouseAutomationEntry[] = [];
    for (const row of rows) {
      try {
        const parsed = HouseAutomationEntry.safeParse(JSON.parse(row.entry_json));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  saveAutomation(entry: HouseAutomationEntry): void {
    this.#db
      .prepare(
        `INSERT INTO automation_definitions (id, enabled, revision, entry_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           enabled = excluded.enabled,
           revision = excluded.revision,
           entry_json = excluded.entry_json,
           updated_at = excluded.updated_at`,
      )
      .run(entry.id, entry.enabled ? 1 : 0, entry.program.revision, JSON.stringify(entry), this.#now());
  }

  replaceAutomations(entries: readonly HouseAutomationEntry[]): void {
    const now = this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('DELETE FROM automation_definitions').run();
      const stmt = this.#db.prepare(
        `INSERT INTO automation_definitions (id, enabled, revision, entry_json, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const entry of entries) {
        stmt.run(entry.id, entry.enabled ? 1 : 0, entry.program.revision, JSON.stringify(entry), now);
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  deleteAutomation(id: string): boolean {
    const res = this.#db.prepare('DELETE FROM automation_definitions WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  listSequences(): HouseSequenceDefinition[] {
    const rows = this.#db.prepare('SELECT sequence_json FROM automation_sequences ORDER BY id ASC').all() as {
      sequence_json: string;
    }[];
    const out: HouseSequenceDefinition[] = [];
    for (const row of rows) {
      try {
        const parsed = HouseSequenceDefinition.safeParse(JSON.parse(row.sequence_json));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  replaceSequences(sequences: readonly HouseSequenceDefinition[]): void {
    const now = this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('DELETE FROM automation_sequences').run();
      const stmt = this.#db.prepare(
        'INSERT INTO automation_sequences (id, sequence_json, updated_at) VALUES (?, ?, ?)',
      );
      for (const seq of sequences) {
        stmt.run(seq.id, JSON.stringify(seq), now);
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  listScenes(): HouseSceneDefinition[] {
    const rows = this.#db.prepare('SELECT scene_json FROM automation_scenes ORDER BY id ASC').all() as {
      scene_json: string;
    }[];
    const out: HouseSceneDefinition[] = [];
    for (const row of rows) {
      try {
        const parsed = HouseSceneDefinition.safeParse(JSON.parse(row.scene_json));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  replaceScenes(scenes: readonly HouseSceneDefinition[]): void {
    const now = this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('DELETE FROM automation_scenes').run();
      const stmt = this.#db.prepare(
        'INSERT INTO automation_scenes (id, scene_json, updated_at) VALUES (?, ?, ?)',
      );
      for (const scene of scenes) {
        stmt.run(scene.id, JSON.stringify(scene), now);
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  listCapabilityMappings(): HouseServiceCapabilityMapping[] {
    const rows = this.#db
      .prepare(
        `SELECT instance_id, device_key, capability_key, info_json
         FROM automation_capabilities ORDER BY device_id ASC, capability_id ASC`,
      )
      .all() as {
      instance_id: string;
      device_key: string;
      capability_key: string;
      info_json: string;
    }[];
    const out: HouseServiceCapabilityMapping[] = [];
    for (const row of rows) {
      try {
        const parsed = HouseServiceCapabilityMapping.safeParse({
          instanceId: row.instance_id,
          deviceKey: row.device_key,
          capabilityKey: row.capability_key,
          info: JSON.parse(row.info_json),
        });
        if (parsed.success) out.push(parsed.data);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  upsertCapabilityMappings(mappings: readonly HouseServiceCapabilityMapping[]): void {
    if (mappings.length === 0) return;
    const now = this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const stmt = this.#db.prepare(
        `INSERT INTO automation_capabilities
           (device_id, capability_id, instance_id, device_key, capability_key, info_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, capability_id) DO UPDATE SET
           instance_id = excluded.instance_id,
           device_key = excluded.device_key,
           capability_key = excluded.capability_key,
           info_json = excluded.info_json,
           updated_at = excluded.updated_at`,
      );
      for (const m of mappings) {
        stmt.run(
          m.info.deviceId,
          m.info.capabilityId,
          m.instanceId,
          m.deviceKey,
          m.capabilityKey,
          JSON.stringify(m.info),
          now,
        );
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  replaceCapabilityMappings(mappings: readonly HouseServiceCapabilityMapping[]): void {
    const now = this.#now();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('DELETE FROM automation_capabilities').run();
      const stmt = this.#db.prepare(
        `INSERT INTO automation_capabilities
           (device_id, capability_id, instance_id, device_key, capability_key, info_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of mappings) {
        stmt.run(
          m.info.deviceId,
          m.info.capabilityId,
          m.instanceId,
          m.deviceKey,
          m.capabilityKey,
          JSON.stringify(m.info),
          now,
        );
      }
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  listDeadlines(): HouseAutomationDeadline[] {
    const rows = this.#db
      .prepare('SELECT deadline_json FROM automation_deadlines ORDER BY deadline_at ASC')
      .all() as { deadline_json: string }[];
    const out: HouseAutomationDeadline[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.deadline_json) as HouseAutomationDeadline);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  /** `adopted`: the server's engine set it and handed it over with the action that turned the device on. */
  saveDeadline(deadline: HouseAutomationDeadline, adopted = false): void {
    this.#db
      .prepare(
        `INSERT INTO automation_deadlines (id, deadline_json, deadline_at, adopted, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           deadline_json = excluded.deadline_json,
           deadline_at = excluded.deadline_at,
           adopted = excluded.adopted,
           updated_at = excluded.updated_at`,
      )
      .run(deadline.id, JSON.stringify(deadline), deadline.deadlineAt, adopted ? 1 : 0, this.#now());
  }

  listAdoptedDeadlineIds(): string[] {
    const rows = this.#db.prepare('SELECT id FROM automation_deadlines WHERE adopted = 1').all() as {
      id: string;
    }[];
    return rows.map((r) => r.id);
  }

  deleteDeadline(id: string): void {
    this.#db.prepare('DELETE FROM automation_deadlines WHERE id = ?').run(id);
  }

  /** A valve or siren that didn't go off at its time; true when this opens it (it wasn't failing already). */
  saveFailedDeadline(alert: HouseFailedDeadline): boolean {
    const before = this.#db
      .prepare('SELECT resolved_at FROM automation_failed_deadlines WHERE deadline_id = ?')
      .get(alert.deadlineId) as { resolved_at: number | null } | undefined;
    this.#db
      .prepare(
        `INSERT INTO automation_failed_deadlines (deadline_id, alert_json, resolved_at, updated_at)
         VALUES (?, ?, NULL, ?)
         ON CONFLICT(deadline_id) DO UPDATE SET
           alert_json = excluded.alert_json, resolved_at = NULL, updated_at = excluded.updated_at`,
      )
      .run(alert.deadlineId, JSON.stringify(alert), this.#now());
    return !before || before.resolved_at !== null;
  }

  /** It is off (or no longer this engine's to switch off): the open alert, now settled, or null when none was open. */
  resolveFailedDeadline(deadlineId: string, at: number): HouseFailedDeadline | null {
    const row = this.#db
      .prepare(
        'SELECT alert_json FROM automation_failed_deadlines WHERE deadline_id = ? AND resolved_at IS NULL',
      )
      .get(deadlineId) as { alert_json: string } | undefined;
    if (!row) return null;
    this.#db
      .prepare('UPDATE automation_failed_deadlines SET resolved_at = ?, updated_at = ? WHERE deadline_id = ?')
      .run(at, this.#now(), deadlineId);
    return JSON.parse(row.alert_json) as HouseFailedDeadline;
  }

  /** Every valve and siren alert the server hasn't confirmed yet, open or settled. */
  listFailedDeadlines(): Array<HouseFailedDeadline & { resolvedAt: number | null }> {
    const rows = this.#db
      .prepare('SELECT alert_json, resolved_at FROM automation_failed_deadlines ORDER BY updated_at ASC')
      .all() as { alert_json: string; resolved_at: number | null }[];
    return rows.map((r) => ({
      ...(JSON.parse(r.alert_json) as HouseFailedDeadline),
      resolvedAt: r.resolved_at,
    }));
  }

  /** The server recorded these: settled ones go, open ones stay until they settle. */
  deleteSettledFailedDeadlines(deadlineIds: readonly string[]): number {
    const stmt = this.#db.prepare(
      'DELETE FROM automation_failed_deadlines WHERE deadline_id = ? AND resolved_at IS NOT NULL',
    );
    let deleted = 0;
    for (const id of deadlineIds) deleted += Number(stmt.run(id).changes);
    return deleted;
  }

  listPendingActions(): HouseAutomationPendingAction[] {
    const rows = this.#db
      .prepare('SELECT action_json FROM automation_pending_actions ORDER BY started_at ASC')
      .all() as { action_json: string }[];
    const out: HouseAutomationPendingAction[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.action_json) as HouseAutomationPendingAction);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  savePendingAction(action: HouseAutomationPendingAction): void {
    this.#db
      .prepare(
        `INSERT INTO automation_pending_actions (run_id, step_index, action_json, started_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(run_id, step_index) DO UPDATE SET
           action_json = excluded.action_json,
           started_at = excluded.started_at`,
      )
      .run(action.runId, action.stepIndex, JSON.stringify(action), action.startedAt);
  }

  deletePendingAction(runId: string, stepIndex: number): void {
    this.#db
      .prepare('DELETE FROM automation_pending_actions WHERE run_id = ? AND step_index = ?')
      .run(runId, stepIndex);
  }

  listHelpers(): Array<{ definition: HouseHelperDefinition; state: HouseHelperState }> {
    const rows = this.#db
      .prepare('SELECT definition_json, state_json FROM automation_helpers ORDER BY id ASC')
      .all() as { definition_json: string; state_json: string }[];
    const out: Array<{ definition: HouseHelperDefinition; state: HouseHelperState }> = [];
    for (const row of rows) {
      try {
        const def = HouseHelperDefinition.safeParse(JSON.parse(row.definition_json));
        const st = HouseHelperState.safeParse(JSON.parse(row.state_json));
        if (def.success && st.success) out.push({ definition: def.data, state: st.data });
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  saveHelper(definition: HouseHelperDefinition, state: HouseHelperState): void {
    this.#db
      .prepare(
        `INSERT INTO automation_helpers (id, definition_json, state_json, changed_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           definition_json = excluded.definition_json,
           state_json = excluded.state_json,
           changed_at = excluded.changed_at,
           updated_at = excluded.updated_at`,
      )
      .run(definition.id, JSON.stringify(definition), JSON.stringify(state), state.changedAt, this.#now());
  }

  updateHelperState(helperId: string, state: HouseHelperState, changedAt: number): void {
    this.#db
      .prepare(
        `UPDATE automation_helpers
         SET state_json = ?, changed_at = ?, updated_at = ?
         WHERE id = ? AND changed_at <= ?`,
      )
      .run(JSON.stringify(state), changedAt, this.#now(), helperId, changedAt);
  }

  deleteHelper(helperId: string): void {
    this.#db.prepare('DELETE FROM automation_helpers WHERE id = ?').run(helperId);
  }

  listPendingNotices(): HouseServiceAutomationNoticeRecord[] {
    const rows = this.#db
      .prepare('SELECT notice_json FROM automation_pending_notices ORDER BY occurred_at ASC')
      .all() as { notice_json: string }[];
    const out: HouseServiceAutomationNoticeRecord[] = [];
    for (const row of rows) {
      try {
        out.push(JSON.parse(row.notice_json) as HouseServiceAutomationNoticeRecord);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  savePendingNotice(ownerKey: string, notice: HouseServiceAutomationNoticeRecord): void {
    this.#db
      .prepare(
        `INSERT INTO automation_pending_notices (owner_key, notice_json, occurred_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_key) DO UPDATE SET
           notice_json = excluded.notice_json,
           occurred_at = excluded.occurred_at,
           updated_at = excluded.updated_at`,
      )
      .run(ownerKey, JSON.stringify(notice), notice.occurredAt, this.#now());
  }

  deletePendingNotice(ownerKey: string): boolean {
    const res = this.#db.prepare('DELETE FROM automation_pending_notices WHERE owner_key = ?').run(ownerKey);
    return Number(res.changes) > 0;
  }

  loadScheduleAnchors(): Record<string, number> {
    const rows = this.#db.prepare('SELECT anchor_key, anchor_ms FROM automation_schedule_anchors').all() as {
      anchor_key: string;
      anchor_ms: number;
    }[];
    const out: Record<string, number> = {};
    for (const row of rows) out[row.anchor_key] = row.anchor_ms;
    return out;
  }

  saveScheduleAnchor(anchorKey: string, anchorMs: number): void {
    this.#db
      .prepare(
        `INSERT INTO automation_schedule_anchors (anchor_key, anchor_ms, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(anchor_key) DO UPDATE SET
           anchor_ms = excluded.anchor_ms,
           updated_at = excluded.updated_at`,
      )
      .run(anchorKey, anchorMs, this.#now());
  }

  saveAutomationRun(record: HouseServiceAutomationRunRecord, synced = false): void {
    this.#db
      .prepare(
        `INSERT INTO automation_runs (run_id, automation_id, sequence_id, revision, run_json, started_at, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           revision = excluded.revision,
           run_json = excluded.run_json,
           synced = CASE WHEN automation_runs.synced = 1 AND excluded.synced = 1 THEN 1 ELSE excluded.synced END`,
      )
      .run(
        record.runId,
        record.automationId,
        record.sequenceId,
        record.revision,
        JSON.stringify(record),
        record.startedAt,
        synced ? 1 : 0,
      );
  }

  /**
   * Runs the service was in the middle of when it stopped: they ended then, as stopped. Without this they'd stay
   * “running” for ever and never reach Whombat.
   */
  closeOrphanedAutomationRuns(at: number): number {
    const rows = this.#db
      .prepare(
        "SELECT run_json FROM automation_runs WHERE synced = 0 AND json_extract(run_json, '$.finishedAt') IS NULL",
      )
      .all() as { run_json: string }[];
    for (const row of rows) {
      const run = JSON.parse(row.run_json) as HouseServiceAutomationRunRecord;
      this.saveAutomationRun(
        { ...run, status: 'stopped', stopReason: 'house_restarted', finishedAt: Math.max(at, run.startedAt) },
        false,
      );
    }
    return rows.length;
  }

  /** Finished runs Whombat hasn't recorded yet, oldest first, one page. */
  listUnsyncedAutomationRuns(limit = 200): HouseServiceAutomationRunRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT run_json FROM automation_runs
         WHERE synced = 0 AND json_extract(run_json, '$.finishedAt') IS NOT NULL
         ORDER BY started_at ASC LIMIT ?`,
      )
      .all(limit) as { run_json: string }[];
    const out: HouseServiceAutomationRunRecord[] = [];
    for (const row of rows) {
      try {
        const parsed = HouseServiceAutomationRunRecord.safeParse(JSON.parse(row.run_json));
        if (parsed.success) out.push(parsed.data);
      } catch {
        // Skip corrupted row.
      }
    }
    return out;
  }

  markAutomationRunsSynced(runIds: readonly string[]): number {
    if (runIds.length === 0) return 0;
    let acked = 0;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const stmt = this.#db.prepare('UPDATE automation_runs SET synced = 1 WHERE run_id = ?');
      for (const id of runIds) {
        const res = stmt.run(id);
        acked += Number(res.changes);
      }
      // Keep bounded synced history so SQLite cannot grow unbounded.
      this.#db
        .prepare(
          `DELETE FROM automation_runs
           WHERE synced = 1 AND run_id NOT IN (
             SELECT run_id FROM automation_runs WHERE synced = 1 ORDER BY started_at DESC LIMIT ?
           )`,
        )
        .run(MAX_STORED_SYNCED_RUNS);
      this.#db.exec('COMMIT');
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
    return acked;
  }

  getAutomationSpot(): HouseSpot | null {
    const raw = this.#getMeta(META_AUTO_SPOT);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as HouseSpot;
    } catch {
      return null;
    }
  }

  setAutomationSpot(spot: HouseSpot | null): void {
    if (spot) this.#setMeta(META_AUTO_SPOT, JSON.stringify(spot));
    else this.#deleteMeta(META_AUTO_SPOT);
  }

  getAutomationPresence(): Record<string, HousePresenceState> {
    const raw = this.#getMeta(META_AUTO_PRESENCE);
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Record<string, HousePresenceState>;
    } catch {
      return {};
    }
  }

  /** `version`: when the server changed it, so an older copy never replaces a newer one. */
  setAutomationPresence(presence: Readonly<Record<string, HousePresenceState>>, version?: number): void {
    this.#setMeta(META_AUTO_PRESENCE, JSON.stringify(presence));
    if (version !== undefined) this.#setMeta(META_AUTO_PRESENCE_VERSION, String(version));
  }

  getAutomationPresenceVersion(): number {
    const n = Number(this.#getMeta(META_AUTO_PRESENCE_VERSION) ?? 0);
    return Number.isFinite(n) ? n : 0;
  }

  getAutomationClimateLimits(): { limits: HouseClimateLimits | null; tempUnit: HouseTempUnit } {
    const raw = this.#getMeta(META_AUTO_CLIMATE);
    if (!raw) return { limits: null, tempUnit: 'C' };
    try {
      const parsed = JSON.parse(raw) as { limits?: HouseClimateLimits | null; tempUnit?: HouseTempUnit };
      return { limits: parsed.limits ?? null, tempUnit: parsed.tempUnit ?? 'C' };
    } catch {
      return { limits: null, tempUnit: 'C' };
    }
  }

  setAutomationClimateLimits(limits: HouseClimateLimits | null, tempUnit: HouseTempUnit = 'C'): void {
    this.#setMeta(META_AUTO_CLIMATE, JSON.stringify({ limits, tempUnit }));
  }

  getAutomationAlarmFiringStartedAt(): number | null {
    const raw = this.#getMeta(META_AUTO_ALARM_FIRING);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  setAutomationAlarmFiringStartedAt(at: number | null): void {
    if (at === null) this.#deleteMeta(META_AUTO_ALARM_FIRING);
    else this.#setMeta(META_AUTO_ALARM_FIRING, String(at));
  }

  getAutomationLastActiveAt(): number | null {
    const raw = this.#getMeta(META_AUTO_LAST_ACTIVE);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  setAutomationLastActiveAt(at: number): void {
    this.#setMeta(META_AUTO_LAST_ACTIVE, String(at));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Checkpoint backup export (`VACUUM INTO` + sealing key)
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Writes a consistent SQLite snapshot (`VACUUM INTO`), the sealing key, and optional `data.tar` (POSIX tar
   * of `data/` when any live instance has files) into a new 16-hex subfolder `<exportId>/` under `backupDir`,
   * fsyncs the files and `<exportId>/`, then swaps `manifest.json` (`whombat.house-backup/1`, naming `dir`)
   * in atomically and only afterwards deletes older folders. Any snapshot taken mid-export sees a manifest
   * pointing to a complete folder. The exported DB copy is marked `paused = 'restore'` while the live store
   * stays untouched.
   */
  exportBackup(backupDir: string, checkpointId: string | null = null): HouseServiceExportResult {
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    let exportId = randomBytes(8).toString('hex');
    while (existsSync(join(backupDir, exportId))) {
      exportId = randomBytes(8).toString('hex');
    }
    const exportDir = join(backupDir, exportId);
    mkdirSync(exportDir, { recursive: true, mode: 0o700 });
    chmodSync(exportDir, 0o700);

    const exportDb = join(exportDir, 'house.db');
    const exportKey = join(exportDir, 'house.key');
    const exportData = join(exportDir, 'data.tar');
    const tmpManifest = join(backupDir, `.manifest.json.tmp-${randomBytes(6).toString('hex')}`);
    const finalManifest = join(backupDir, 'manifest.json');
    const writtenAt = new Date(this.#now()).toISOString();
    const normalizedCheckpointId = checkpointId?.trim() || null;

    let swapped = false;
    try {
      this.#db.exec(`VACUUM INTO '${escapeSqlString(exportDb)}'`);

      // Mark only the exported copy paused for restore and switch it to single-file rollback journal mode.
      const copy = new DatabaseSync(exportDb);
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
      // Clean up any transient journal file next to exportDb.
      rmSync(`${exportDb}-wal`, { force: true });
      rmSync(`${exportDb}-shm`, { force: true });
      rmSync(`${exportDb}-journal`, { force: true });

      chmodSync(exportDb, 0o600);
      fsyncFile(exportDb);
      const dbSha256 = sha256Hex(readFileSync(exportDb));

      writeFileFsync(exportKey, this.#sealingKey, 0o600);
      const keySha256 = sha256Hex(this.#sealingKey);

      // Archive `<stateDir>/data/<instanceId>/...` into `<exportId>/data.tar` only when any live instance has files.
      const liveIds = this.listInstances().map((inst) => inst.id);
      const tarResult = writeInstanceDataTar(exportData, this.instanceDataRoot(), liveIds, 0o600);
      const dataSha256 = tarResult ? tarResult.sha256 : null;

      // Flush the new export folder whole before swapping manifest.json in.
      fsyncDir(exportDir);
      this.#onExportFolderWritten?.(exportDir);

      const manifest: Record<string, unknown> = {
        format: 'whombat.house-backup/1',
        dir: exportId,
        storeVersion: this.storeVersion,
        dbSha256,
        keySha256,
        ...(dataSha256 ? { dataSha256 } : {}),
        writtenAt,
        checkpointId: normalizedCheckpointId,
      };
      writeFileFsync(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
      renameSync(tmpManifest, finalManifest);
      fsyncDir(backupDir);
      swapped = true;

      // Delete older export folders and any leftovers only after manifest.json names the new folder on disk.
      for (const entry of readdirSync(backupDir)) {
        if (entry === 'manifest.json' || entry === exportId) continue;
        rmSync(join(backupDir, entry), { recursive: true, force: true });
      }
      fsyncDir(backupDir);

      return {
        path: backupDir,
        dir: exportId,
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
      if (!swapped) {
        rmSync(exportDir, { recursive: true, force: true });
        rmSync(tmpManifest, { force: true });
      }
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
