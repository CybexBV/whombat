/**
 * A backup opened for reading, in tests (backup-look.md): a copy of a test's database as it is now, named as the backup
 * service names a peek's (`whombat_peek_<12 hex>`), next to it on the test Postgres. The copy is made table by table
 * (`COPY`, with foreign keys off while it is filled) into a database of the same migrations; it is dropped by `drop`.
 */
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import postgres from 'postgres';
import { withDatabase } from '../db/url';
import { createTestDb } from './db-resource';

/** Tables copied at once: each COPY waits tens of milliseconds on the network whatever it carries. */
const COPIERS = 4;

export async function copyAsPeek(sourceUrl: string): Promise<{ name: string; drop(): Promise<void> }> {
  const made = await createTestDb(1);
  await made.sql.end({ timeout: 5 });
  const name = `whombat_peek_${randomBytes(6).toString('hex')}`;
  const admin = postgres(sourceUrl, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`alter database "${made.name}" rename to "${name}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }
  const source = postgres(sourceUrl, { max: COPIERS, onnotice: () => {} });
  // Foreign keys and triggers stay off on every connection that fills the copy.
  const target = postgres(withDatabase(sourceUrl, name), {
    max: COPIERS,
    onnotice: () => {},
    connection: { session_replication_role: 'replica' },
  });
  try {
    const tables = await source<{ table: string }[]>`
      select tablename as table from pg_tables where schemaname = 'public' order by tablename`;
    // Whatever the migrations put in first goes, all at once (one table at a time would cascade into copied ones).
    if (tables.length)
      await target.unsafe(`truncate table ${tables.map((t) => `"public"."${t.table}"`).join(', ')} cascade`);
    // Most tables are empty: ask once which have rows, and copy only those.
    const filled = tables.length
      ? await source.unsafe<{ table: string }[]>(
          tables
            .map(({ table }) => `select '${table}' as table where exists (select 1 from "public"."${table}")`)
            .join(' union all '),
        )
      : [];
    const queue = filled.map((t) => t.table);
    const copiers = Math.min(COPIERS, queue.length);
    // Every connection opened by a plain query first: reserve() then only takes open ones (see openPool in db-resource).
    await Promise.all(
      Array.from({ length: copiers }, () => Promise.all([source`select 1`, target`select 1`])),
    );
    const copier = async () => {
      const from = await source.reserve();
      const into = await target.reserve();
      try {
        for (let table = queue.shift(); table; table = queue.shift()) {
          const out = await from.unsafe(`copy "public"."${table}" to stdout`).readable();
          await pipeline(out, await into.unsafe(`copy "public"."${table}" from stdin`).writable());
        }
      } finally {
        from.release();
        into.release();
      }
    };
    await Promise.all(Array.from({ length: copiers }, copier));
  } finally {
    await source.end({ timeout: 5 });
    await target.end({ timeout: 5 });
  }
  return {
    name,
    async drop() {
      const a = postgres(sourceUrl, { max: 1, onnotice: () => {} });
      try {
        await a.unsafe(`drop database if exists "${name}" with (force)`);
      } finally {
        await a.end({ timeout: 5 });
      }
    },
  };
}
