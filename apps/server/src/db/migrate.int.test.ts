/**
 * The migration lock (docs/decisions/bp-distribution.md BP-F05): a held lock makes the next migrator wait and then
 * give up with the holder named (two at once over a newer schema is compat.int.test.ts'); a failing migration changes
 * nothing; drizzle's bookkeeping stays interchangeable with drizzle's own migrator; a backup from before the unused
 * tables were dropped migrates on without a checkpoint. Refused histories are migrate.security.int.test.ts'.
 */
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { createTestDb } from '../test/db-resource';
import {
  appliedMigrations,
  MIGRATION_LOCK,
  MIGRATIONS_FOLDER,
  MigrationLockTimeout,
  readMigrations,
  runMigrations,
} from './migrate';

const base = loadConfig().DATABASE_URL;
const names: string[] = [];
const pools: postgres.Sql[] = [];
const dirs: string[] = [];
const copies: Awaited<ReturnType<typeof createTestDb>>[] = [];

async function admin(statement: string) {
  const conn = postgres(base, { max: 1, onnotice: () => {} });
  try {
    await conn.unsafe(statement);
  } finally {
    await conn.end({ timeout: 5 });
  }
}

async function freshDb(): Promise<string> {
  const name = `whombat_test_mig_${randomBytes(5).toString('hex')}`;
  await admin(`create database "${name}"`);
  names.push(name);
  const url = new URL(base);
  url.pathname = `/${name}`;
  return url.toString();
}

/** A database already migrated by this build: a copy of the suite's migrated template, much quicker than migrating. */
async function migratedDb(): Promise<string> {
  const made = await createTestDb(1);
  copies.push(made);
  return made.url;
}

function pool(url: string, max = 1): postgres.Sql {
  const sql = postgres(url, { max, onnotice: () => {} });
  pools.push(sql);
  return sql;
}

/** A promise and the function that resolves it. */
function signal(): { gate: Promise<void>; done: () => void } {
  let done: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    done = resolve;
  });
  return { gate, done };
}

/** A copy of the migrations folder, changed by `edit(journal entries, dir)`. */
function folderWith(edit: (dir: string, journal: { entries: Record<string, unknown>[] }) => void): string {
  const dir = mkdtempSync(join(tmpdir(), 'whombat-migrations-'));
  dirs.push(dir);
  cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
  const path = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(path, 'utf8'));
  edit(dir, journal);
  writeFileSync(path, JSON.stringify(journal));
  return dir;
}

/** Two small additive migrations after this build's (a later build). */
const MORE = [
  { tag: '9001_mig_note', sql: 'ALTER TABLE "accounts" ADD COLUMN "mig_note" text;' },
  { tag: '9002_mig_index', sql: 'CREATE INDEX "accounts_mig_note_idx" ON "accounts" ("mig_note");' },
];

/** This build's migrations followed by `MORE`, each with its journal and compat.json entry. */
function withMore(): string {
  return folderWith((dir, journal) => {
    const compatPath = join(dir, 'compat.json');
    const compat = JSON.parse(readFileSync(compatPath, 'utf8'));
    const base = all.at(-1)?.tag;
    for (const [i, m] of MORE.entries()) {
      const last = journal.entries.at(-1) as { idx: number; when: number };
      journal.entries.push({
        idx: last.idx + 1,
        version: '7',
        when: last.when + 1000,
        tag: m.tag,
        breakpoints: true,
      });
      writeFileSync(join(dir, `${m.tag}.sql`), m.sql);
      compat.migrations[m.tag] = { class: 'expand', readers: base, writers: base };
      if (i === MORE.length - 1) compat.runtime = { readsFrom: m.tag, writesFrom: m.tag };
    }
    writeFileSync(compatPath, JSON.stringify(compat));
  });
}

afterAll(async () => {
  for (const p of pools) await p.end({ timeout: 5 }).catch(() => {});
  for (const n of names) await admin(`drop database if exists "${n}" with (force)`);
  for (const c of copies) await c.drop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const all = readMigrations();

describe('runMigrations', () => {
  it('waits for a held lock, tells who holds it, then gives up with a clear message', async () => {
    const url = await migratedDb();
    const more = withMore();
    const holder = pool(url);
    const release = signal();
    const locked = signal();
    const held = holder.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${MIGRATION_LOCK})`;
      locked.done();
      await release.gate;
    });
    await locked.gate;
    const waits: string[] = [];
    const err = await runMigrations(pool(url), {
      folder: more,
      timeoutMs: 400,
      onWait: (l) => waits.push(l),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationLockTimeout);
    expect((err as Error).message).toMatch(/locked by another migration \(Postgres backend pid \d+/);
    expect(waits[0]).toMatch(/^waiting for another migration \(Postgres backend pid \d+/);
    expect(await appliedMigrations(pool(url))).toHaveLength(all.length);

    // Once the holder commits, the waiting migrator goes ahead.
    const queued = signal();
    const waiting = runMigrations(pool(url), {
      folder: more,
      timeoutMs: 10_000,
      onWait: () => queued.done(),
    });
    await queued.gate;
    release.done();
    await held;
    expect((await waiting).applied).toEqual(MORE.map((m) => m.tag));
  });

  it('a failing migration leaves the database as it was', async () => {
    const sql = pool(await migratedDb());
    expect(await appliedMigrations(sql)).toHaveLength(all.length);
    const broken = folderWith((dir, journal) => {
      writeFileSync(
        join(dir, '9999_broken.sql'),
        'CREATE TABLE "fine" (id int);--> statement-breakpoint\nSELEC 1;',
      );
      journal.entries.push({
        idx: 9999,
        version: '7',
        when: 9_999_999_999_999,
        tag: '9999_broken',
        breakpoints: true,
      });
      const compatPath = join(dir, 'compat.json');
      const compat = JSON.parse(readFileSync(compatPath, 'utf8'));
      const latest = all.at(-1)?.tag;
      compat.migrations['9999_broken'] = { class: 'expand', readers: latest, writers: latest };
      writeFileSync(compatPath, JSON.stringify(compat));
    });
    await expect(runMigrations(sql, { folder: broken })).rejects.toThrow(/syntax error/);
    expect(await appliedMigrations(sql)).toHaveLength(all.length);
    const [t] = await sql`select to_regclass('public.fine') as t, to_regclass('public.burrows') as b`;
    expect(t).toEqual({ t: null, b: 'burrows' });
  });

  it('keeps drizzle’s bookkeeping: drizzle’s migrator and this one take over from each other', async () => {
    const url = await freshDb();
    const sql = pool(url, 2);
    const more = withMore();
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS_FOLDER });
    const result = await runMigrations(sql, { folder: more });
    expect(result.applied).toEqual(MORE.map((m) => m.tag));
    const rows = await appliedMigrations(sql);
    expect(rows.map((r) => r.hash)).toEqual(readMigrations(more).map((m) => m.hash));
    // And drizzle's migrator sees nothing left to do.
    await migrate(drizzle(sql), { migrationsFolder: more });
    expect(await appliedMigrations(sql)).toHaveLength(all.length + MORE.length);
  });
});

describe('a backup from before the unused tables were dropped', () => {
  const DROPPED = [
    'check_server_computers',
    'server_runner_facts',
    'briefs',
    'personal_schedules',
    'thread_places',
  ];

  it('restored with rows in them, migrates on without a checkpoint: they go again, the rest stays', async () => {
    const drop = all.findIndex((m) => m.tag === '0050_drop_unused_tables');
    expect(drop).toBeGreaterThan(0);
    const url = await freshDb();
    const sql = pool(url, 2);
    // A restore rebuilds the backup's schema first, then loads its rows. The SQL is the backup's schema as it was.
    await runMigrations(sql, { upTo: drop });
    await sql.unsafe(`
      insert into accounts (id, email) values ('acc_old', 'old@example.com');
      insert into burrows (id, name, slug) values ('bur_old', 'Old', 'old');
      insert into principals (id, burrow_id, kind, name, handle, public_key, fingerprint, secret_key_enc, account_id)
        values ('prn_old', 'bur_old', 'person', 'Old', 'old', 'pk', 'fp', 'sk', 'acc_old'),
               ('prn_agent', 'bur_old', 'agent', 'Agent', 'agent', 'pk2', 'fp2', 'sk2', null);
      insert into conversations (id, burrow_id, kind, slug, title) values ('cnv_old', 'bur_old', 'channel', 'old', 'Old');
      insert into messages (id, burrow_id, conversation_id, author_id, created_at, text)
        values ('msg_old', 'bur_old', 'cnv_old', 'prn_old', now(), 'Kept');
      insert into briefs (id, burrow_id, person_id, kind, day, window_from, window_to, time_zone, content, facts, state)
        values ('brf_old', 'bur_old', 'prn_old', 'morning', '2026-11-01', now(), now(), 'UTC', '{}', '{}', 'posted');
      insert into personal_schedules (id, burrow_id, account_id, person_id, agent_id, kind, cron, time_zone)
        values ('psc_old', 'bur_old', 'acc_old', 'prn_old', 'prn_agent', 'briefing', '0 8 * * 1-5', 'UTC');
      insert into thread_places (root_id, burrow_id, conversation_id, place, title, placed_by, moved_at)
        values ('msg_old', 'bur_old', 'cnv_old', 'code', 'Old work', 'work', now());
      insert into check_servers (id, burrow_id, name, mode, state, command, created_at, updated_at)
        values ('cks_old', 'bur_old', 'Old', 'own', 'ready', 'true', now(), now());
      insert into check_server_computers (id, burrow_id, check_server_id, name, slug, created_at)
        values ('csc_old', 'bur_old', 'cks_old', 'Laptop', 'laptop', now());
    `);

    // No checkpoint: dropping tables nothing in the field uses is an expand migration.
    const result = await runMigrations(sql);
    expect(result.applied).toEqual(all.slice(drop).map((m) => m.tag));
    expect(result.check.verdict).toBe('current');
    const left = await sql<{ name: string }[]>`
      select table_name as name from information_schema.tables
      where table_schema = 'public' and table_name in ${sql(DROPPED)}`;
    expect(left).toEqual([]);
    const [kept] = await sql<{ text: string }[]>`select text from messages where id = 'msg_old'`;
    expect(kept?.text).toBe('Kept');
    const [server] = await sql<{ n: number }[]>`select count(*)::int as n from check_servers`;
    expect(server?.n).toBe(1);
  });
});
