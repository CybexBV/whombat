/**
 * Isolated Postgres 17 helper for database benchmarks and integration equivalence tests.
 *
 * Strictly requires `PERF_DATABASE_URL` pointing to a dedicated disposable Postgres 17+ instance
 * (never falls back to shared `DATABASE_URL` or port 55432), asserts production-equivalent durability
 * (`fsync=on`, `synchronous_commit=on`, `full_page_writes=on`), supports Unix domain socket connections,
 * and exposes `pg_stat_wal` snapshots + `EXPLAIN (ANALYZE, BUFFERS)`.
 */
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { createDb, type Database, type Sql } from '../../../apps/server/src/db/client.ts';
import { MIGRATIONS_FOLDER, runMigrations } from '../../../apps/server/src/db/migrate.ts';
import { postgresConnection, withDatabase } from '../../../apps/server/src/db/url.ts';

export interface PgDurabilitySettings {
  fsync: string;
  synchronousCommit: string;
  fullPageWrites: string;
  sharedBuffers: string;
  trackWalIoTiming: string;
  serverVersion: string;
  transport: 'unix-socket' | 'tcp';
}

export interface PgWalSnapshot {
  walRecords: bigint;
  walFpi: bigint;
  walBytes: bigint;
  walSync: bigint;
  walSyncTimeMs: number;
}

export interface PgWalDelta {
  walRecords: number;
  walFpi: number;
  walBytes: number;
  walSync: number;
  walSyncTimeMs: number;
}

export interface PerfDbHandle {
  name: string;
  url: string;
  sql: Sql;
  db: Database;
  durability: PgDurabilitySettings;
  vacuumAnalyze: () => Promise<void>;
  explainAnalyze: (query: string, params?: readonly unknown[]) => Promise<string[]>;
  walSnapshot: () => Promise<PgWalSnapshot>;
  drop: () => Promise<void>;
}

/** Returns the required disposable Postgres URL, refusing shared development instances. */
export function perfBaseDatabaseUrl(): string {
  const url = process.env.PERF_DATABASE_URL;
  if (!url) {
    throw new Error(
      'PERF_DATABASE_URL must be set to a dedicated disposable Postgres 17+ instance (never shared DATABASE_URL)',
    );
  }
  const target = postgresConnection(url);
  const parsed = new URL(target.url);
  if (!target.host && parsed.port === '55432') {
    throw new Error('Refusing port 55432: perf harness requires a dedicated disposable Postgres instance');
  }
  return url;
}

function buildPostgresClient(url: string, max: number): postgres.Sql {
  const target = postgresConnection(url);
  return postgres(target.url, {
    ...(target.host ? { host: target.host } : {}),
    max,
    onnotice: () => {},
  });
}

export async function inspectDurability(
  sql: Sql,
  transport: 'unix-socket' | 'tcp',
): Promise<PgDurabilitySettings> {
  const [row] = await sql<
    {
      fsync: string;
      synchronous_commit: string;
      full_page_writes: string;
      shared_buffers: string;
      track_wal_io_timing: string;
      server_version: string;
    }[]
  >`
    SELECT
      current_setting('fsync') AS fsync,
      current_setting('synchronous_commit') AS synchronous_commit,
      current_setting('full_page_writes') AS full_page_writes,
      current_setting('shared_buffers') AS shared_buffers,
      current_setting('track_wal_io_timing') AS track_wal_io_timing,
      current_setting('server_version') AS server_version
  `;
  const settings: PgDurabilitySettings = {
    fsync: row?.fsync ?? 'unknown',
    synchronousCommit: row?.synchronous_commit ?? 'unknown',
    fullPageWrites: row?.full_page_writes ?? 'unknown',
    sharedBuffers: row?.shared_buffers ?? 'unknown',
    trackWalIoTiming: row?.track_wal_io_timing ?? 'unknown',
    serverVersion: row?.server_version ?? 'unknown',
    transport,
  };
  const major = Number.parseInt(settings.serverVersion.split('.')[0] ?? '0', 10);
  if (Number.isNaN(major) || major < 17) {
    throw new Error(`Expected Postgres >= 17, got ${settings.serverVersion}`);
  }
  if (settings.fsync !== 'on' || settings.synchronousCommit !== 'on' || settings.fullPageWrites !== 'on') {
    throw new Error(
      `Refusing non-durable Postgres settings: fsync=${settings.fsync}, synchronous_commit=${settings.synchronousCommit}, full_page_writes=${settings.fullPageWrites}`,
    );
  }
  return settings;
}

export async function readWalSnapshot(sql: Sql): Promise<PgWalSnapshot> {
  const [row] = await sql<
    {
      wal_records: string;
      wal_fpi: string;
      wal_bytes: string;
      wal_sync: string;
      wal_sync_time: number;
    }[]
  >`SELECT wal_records::text, wal_fpi::text, wal_bytes::text, wal_sync::text, wal_sync_time FROM pg_stat_wal`;
  return {
    walRecords: BigInt(row?.wal_records ?? '0'),
    walFpi: BigInt(row?.wal_fpi ?? '0'),
    walBytes: BigInt(row?.wal_bytes ?? '0'),
    walSync: BigInt(row?.wal_sync ?? '0'),
    walSyncTimeMs: Number(row?.wal_sync_time ?? 0),
  };
}

export function diffWalSnapshots(before: PgWalSnapshot, after: PgWalSnapshot): PgWalDelta {
  return {
    walRecords: Number(after.walRecords - before.walRecords),
    walFpi: Number(after.walFpi - before.walFpi),
    walBytes: Number(after.walBytes - before.walBytes),
    walSync: Number(after.walSync - before.walSync),
    walSyncTimeMs: after.walSyncTimeMs - before.walSyncTimeMs,
  };
}

/** Creates an isolated migrated throwaway database on the disposable Postgres 17 instance. */
export async function createPerfDb(prefix = 'whombat_perf', poolSize = 10): Promise<PerfDbHandle> {
  const baseUrl = perfBaseDatabaseUrl();
  const suffix = randomBytes(6).toString('hex');
  const name = `${prefix}_${suffix}`;
  const admin = buildPostgresClient(baseUrl, 1);
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }

  const url = withDatabase(baseUrl, name);
  const transport: 'unix-socket' | 'tcp' = postgresConnection(url).host ? 'unix-socket' : 'tcp';

  const { sql, db } = createDb(url, { max: poolSize });
  try {
    await runMigrations(sql, { folder: MIGRATIONS_FOLDER });
    const durability = await inspectDurability(sql, transport);

    return {
      name,
      url,
      sql,
      db,
      durability,
      vacuumAnalyze: async () => {
        await sql.unsafe('VACUUM ANALYZE');
      },
      explainAnalyze: async (query: string, params: readonly unknown[] = []) => {
        const rows = await sql.unsafe(`EXPLAIN (ANALYZE, BUFFERS) ${query}`, params as never[]);
        return rows.map((r) => String((r as Record<string, unknown>)['QUERY PLAN'] ?? ''));
      },
      walSnapshot: () => readWalSnapshot(sql),
      drop: async () => {
        await sql.end({ timeout: 5 }).catch(() => {});
        const dropAdmin = buildPostgresClient(baseUrl, 1);
        try {
          await dropAdmin.unsafe(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()`,
          );
          await dropAdmin.unsafe(`DROP DATABASE IF EXISTS "${name}"`);
        } finally {
          await dropAdmin.end({ timeout: 5 }).catch(() => {});
        }
      },
    };
  } catch (err) {
    await sql.end({ timeout: 2 }).catch(() => {});
    const dropAdmin = buildPostgresClient(baseUrl, 1);
    await dropAdmin.unsafe(`DROP DATABASE IF EXISTS "${name}"`).catch(() => {});
    await dropAdmin.end({ timeout: 2 }).catch(() => {});
    throw err;
  }
}
