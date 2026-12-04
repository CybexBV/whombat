// Additive-only SQLite migrations with a compatibility floor for the house service's store.
//
// Each migration records its own `floor` (the lowest binary store version that can still read/write the
// database after that migration). Additive migrations keep the floor unchanged so rollbacks remain safe;
// raising the floor must ship alongside a marker migration in the server's Postgres database for the
// release gate.
//
// Reserved for milestone 6 (not created yet):
// - raw_history (14-day retention for native state changes)
// - hourly_figures (2-year retention for hourly rollups and energy)
// - automations & automation_deadlines (native automations and crash-safe run-time limits)
import type { DatabaseSync } from 'node:sqlite';

export interface StoreMigration {
  readonly version: number;
  readonly name: string;
  /** Lowest store version a release must know to read/write after this migration applies. */
  readonly floor: number;
  readonly sql: string;
}

export const STORE_MIGRATIONS: readonly StoreMigration[] = [
  {
    version: 1,
    name: '0001_initial',
    floor: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS schema_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS instances (
        id TEXT PRIMARY KEY,
        integration TEXT NOT NULL,
        config_version INTEGER NOT NULL,
        sealed_config TEXT NOT NULL,
        title TEXT NOT NULL,
        unique_key TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(integration, unique_key)
      );

      CREATE INDEX IF NOT EXISTS instances_integration_idx ON instances(integration);

      CREATE TABLE IF NOT EXISTS cached_devices (
        instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
        device_key TEXT NOT NULL,
        device_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (instance_id, device_key)
      );

      CREATE TABLE IF NOT EXISTS cached_states (
        instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
        device_key TEXT NOT NULL,
        capability_key TEXT NOT NULL,
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (instance_id, device_key, capability_key)
      );

      CREATE TABLE IF NOT EXISTS integration_ports (
        integration TEXT NOT NULL,
        idx INTEGER NOT NULL,
        port INTEGER NOT NULL UNIQUE,
        PRIMARY KEY (integration, idx)
      );

      CREATE TABLE IF NOT EXISTS instance_kv (
        instance_id TEXT NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        sealed_value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (instance_id, key)
      );
    `,
  },
  {
    // Sealed values of the service's own parts (the Apple Home bridge's pairing keys and setup code), not tied to an
    // integration instance. Additive: an older binary never reads it, so the floor stays.
    version: 2,
    name: '0002_service_kv',
    floor: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS service_kv (
        scope TEXT NOT NULL,
        key TEXT NOT NULL,
        sealed_value TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (scope, key)
      );
    `,
  },
  {
    // The native automation engine's own state: definitions, deadlines, pending actions, helpers and runs. Additive.
    version: 3,
    name: '0003_automations',
    floor: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS automation_definitions (
        id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        entry_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_sequences (
        id TEXT PRIMARY KEY,
        sequence_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_scenes (
        id TEXT PRIMARY KEY,
        scene_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_capabilities (
        device_id TEXT NOT NULL,
        capability_id TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        device_key TEXT NOT NULL,
        capability_key TEXT NOT NULL,
        info_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (device_id, capability_id)
      );

      CREATE INDEX IF NOT EXISTS automation_capabilities_native_idx
        ON automation_capabilities(instance_id, device_key, capability_key);

      CREATE TABLE IF NOT EXISTS automation_deadlines (
        id TEXT PRIMARY KEY,
        deadline_json TEXT NOT NULL,
        deadline_at INTEGER NOT NULL,
        adopted INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_failed_deadlines (
        deadline_id TEXT PRIMARY KEY,
        alert_json TEXT NOT NULL,
        resolved_at INTEGER,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_pending_actions (
        run_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        action_json TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        PRIMARY KEY (run_id, step_index)
      );

      CREATE TABLE IF NOT EXISTS automation_helpers (
        id TEXT PRIMARY KEY,
        definition_json TEXT NOT NULL,
        state_json TEXT NOT NULL,
        changed_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_pending_notices (
        owner_key TEXT PRIMARY KEY,
        notice_json TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_schedule_anchors (
        anchor_key TEXT PRIMARY KEY,
        anchor_ms INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automation_runs (
        run_id TEXT PRIMARY KEY,
        automation_id TEXT,
        sequence_id TEXT,
        revision INTEGER NOT NULL,
        run_json TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        synced INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS automation_runs_synced_idx
        ON automation_runs(synced, started_at);
    `,
  },
];

/** Highest store version known to this build. */
export const HOUSE_STORE_VERSION = STORE_MIGRATIONS.at(-1)?.version ?? 1;

/** Lowest store version this build declares compatible with its schema. */
export const HOUSE_STORE_FLOOR = Math.max(...STORE_MIGRATIONS.map((m) => m.floor));

export class IncompatibleStoreError extends Error {
  constructor(
    readonly binaryVersion: number,
    readonly storeVersion: number,
    readonly storeFloor: number,
  ) {
    super(
      `House store floor ${storeFloor} (at version ${storeVersion}) is newer than this binary (version ${binaryVersion}).`,
    );
    this.name = 'IncompatibleStoreError';
  }
}

export interface MigrationResult {
  version: number;
  floor: number;
  applied: string[];
}

/**
 * Validates the store's recorded floor against this binary's version, then applies any pending additive
 * migrations in order inside transactions.
 */
export function applyStoreMigrations(
  db: DatabaseSync,
  nowMs: number,
  migrations: readonly StoreMigration[] = STORE_MIGRATIONS,
): MigrationResult {
  const latestBinaryVersion = migrations.at(-1)?.version ?? 0;

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      floor INTEGER NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const rows = db
    .prepare('SELECT version, name, floor FROM schema_migrations ORDER BY version ASC')
    .all() as { version: number; name: string; floor: number }[];

  const appliedVersions = new Set(rows.map((r) => r.version));
  let currentVersion = rows.length > 0 ? (rows.at(-1)?.version ?? 0) : 0;
  let currentFloor = rows.length > 0 ? Math.max(...rows.map((r) => r.floor)) : 1;

  if (currentFloor > latestBinaryVersion) {
    throw new IncompatibleStoreError(latestBinaryVersion, currentVersion, currentFloor);
  }

  const applied: string[] = [];
  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, floor, applied_at) VALUES (?, ?, ?, ?)',
  );

  for (const m of migrations) {
    if (appliedVersions.has(m.version)) continue;
    if (m.floor > m.version) {
      throw new Error(`Invalid house migration ${m.name}: floor ${m.floor} exceeds version ${m.version}.`);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      insertMigration.run(m.version, m.name, m.floor, nowMs);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    applied.push(m.name);
    currentVersion = Math.max(currentVersion, m.version);
    currentFloor = Math.max(currentFloor, m.floor);
  }

  return { version: currentVersion, floor: currentFloor, applied };
}
