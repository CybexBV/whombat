/**
 * Read paths that scanned (docs/decisions/server-efficiency.md SV-01, SV-09, SV-12): their indexes, and the
 * rewritten unread and open-question queries count exactly what the queries they replace counted.
 */

import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from '@whombat/core';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isThreadedUnreadRoom, unreadThreadCounts } from '../chats/unread';
import { hasOpenQuestion } from '../commands/agent-status';
import { loadConfig } from '../config';
import { checkSchema, MIGRATIONS_FOLDER, readMigrations, runMigrations } from '../db/migrate';
import { conversations, messages, readStates } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { personUnreadCounts, type UnreadCounts, unreadCounts } from './conversations';

const t = useTestServer({ seed: true });

/** The query `unreadCounts` ran before SV-01 (one viewer, any conversations): the reference. */
async function before(viewerId: string, ids: readonly string[]): Promise<Map<string, UnreadCounts>> {
  const rows = await t.services.db.execute<{ conversation_id: string; unread: number; mentions: number }>(sql`
    select m.conversation_id,
           count(*)::int as unread,
           count(*) filter (where ${viewerId} = any(m.mentions))::int as mentions
      from messages m
      left join read_states rs
        on rs.conversation_id = m.conversation_id and rs.principal_id = ${viewerId}
     where m.conversation_id in (${sql.join(
       ids.map((i) => sql`${i}`),
       sql`, `,
     )})
       and m.thread_root_id is null
       and m.deleted_at is null
       and m.author_id <> ${viewerId}
       and (rs.last_read_ord is null or m.ord > rs.last_read_ord)
     group by m.conversation_id`);
  const out = new Map<string, UnreadCounts>(ids.map((id) => [id, { unread: 0, mentions: 0 }]));
  for (const r of rows) out.set(r.conversation_id, { unread: r.unread, mentions: r.mentions });
  return out;
}

beforeAll(async () => {
  // #billing-v2 gets 60 more top-level messages by turns (some mention Mara or Dusty, some deleted) and thread replies
  // (never counted); Dusty has read up to the 20th, Mara has a marker without a position.
  const db = t.services.db;
  const authors = [IDS.dusty, IDS.mara, IDS.dusty];
  const base = Date.parse('2026-09-24T08:00:00Z');
  const ids: string[] = [];
  for (let i = 0; i < 60; i++) {
    const id = newId('message');
    ids.push(id);
    await db.insert(messages).values({
      id,
      burrowId: TEST_BURROW_ID,
      conversationId: IDS.billing,
      authorId: authors[i % authors.length] as string,
      createdAt: new Date(base + i * 60_000),
      text: `top ${i}`,
      mentions: i % 7 === 0 ? [IDS.mara] : i % 11 === 0 ? [IDS.dusty, IDS.mara] : [],
      deletedAt: i % 13 === 5 ? new Date(base + i * 60_000 + 1000) : null,
    });
    if (i % 9 === 0)
      await db.insert(messages).values({
        id: newId('message'),
        burrowId: TEST_BURROW_ID,
        conversationId: IDS.billing,
        authorId: IDS.dusty,
        createdAt: new Date(base + i * 60_000 + 30_000),
        text: `reply ${i}`,
        mentions: [IDS.mara],
        threadRootId: id,
      });
  }
  const ordOf = async (id: string) =>
    (await db.execute<{ ord: number }>(sql`select ord::int from messages where id = ${id}`))[0]?.ord ?? 0;
  const marker = async (principalId: string, messageId: string | null, ord: number | null) =>
    db
      .insert(readStates)
      .values({
        conversationId: IDS.billing,
        principalId,
        lastReadMessageId: messageId,
        lastReadAt: new Date(base),
        lastReadOrd: ord,
        updatedAt: new Date(base),
      })
      .onConflictDoUpdate({
        target: [readStates.conversationId, readStates.principalId],
        set: { lastReadMessageId: messageId, lastReadOrd: ord },
      });
  await marker(IDS.dusty, ids[20] as string, await ordOf(ids[20] as string));
  await marker(IDS.mara, null, null);
});

describe('0084 read indexes (SV-01, SV-09, SV-12)', () => {
  it('creates the top-level messages index and the listed-events index with their included columns', async () => {
    const rows = await t.services.db.execute<{ indexname: string; indexdef: string }>(sql`
      select indexname, indexdef from pg_indexes
       where indexname in ('messages_top_level_idx', 'events_listed_kind_idx') order by indexname`);
    expect(rows.map((r) => r.indexname)).toEqual(['events_listed_kind_idx', 'messages_top_level_idx']);
    expect(rows[0]?.indexdef).toContain(
      '(burrow_id, kind) INCLUDE (actor_id, about_id) WHERE (text IS NOT NULL)',
    );
    expect(rows[1]?.indexdef).toContain(
      '(conversation_id, ord) INCLUDE (author_id, mentions, deleted_at) WHERE (thread_root_id IS NULL)',
    );
  });

  it('counts the person’s badge as the query it replaced did, and none when they wrote the message', async () => {
    const all = await personUnreadCounts(t.services.db, TEST_BURROW_ID, IDS.billing, null);
    expect([...all.keys()]).toEqual([IDS.mara]);
    expect(all.get(IDS.mara)).toEqual((await before(IDS.mara, [IDS.billing])).get(IDS.billing));
    // Something to count: Mara (no position) everything by others.
    expect(all.get(IDS.mara)?.mentions).toBeGreaterThan(5);
    // The author is left out; the agent keeps no badge.
    expect((await personUnreadCounts(t.services.db, TEST_BURROW_ID, IDS.billing, IDS.mara)).size).toBe(0);
    expect([
      ...(await personUnreadCounts(t.services.db, TEST_BURROW_ID, IDS.billing, IDS.dusty)).keys(),
    ]).toEqual([IDS.mara]);
  });

  it('counts the same per conversation for a viewer (bootstrap) as before', async () => {
    const ids = [IDS.billing, IDS.general, IDS.incidents, IDS.pr482, IDS.dmDusty, IDS.billing];
    for (const viewer of [IDS.mara, IDS.dusty])
      expect(await unreadCounts(t.services.db, viewer, ids)).toEqual(await before(viewer, ids));
  });

  it('finds an agent’s open question by the place it was asked, as before (SV-12)', async () => {
    const db = t.services.db;
    const base = Date.parse('2026-09-25T08:00:00Z');
    const now = new Date(base + 100_000);
    const post = async (authorId: string, at: number, extra: Partial<typeof messages.$inferInsert> = {}) => {
      const id = newId('message');
      await db.insert(messages).values({
        id,
        burrowId: TEST_BURROW_ID,
        conversationId: IDS.incidents,
        authorId,
        createdAt: new Date(base + at * 1000),
        text: `m ${at}`,
        ...extra,
      });
      return id;
    };
    // Dusty asks at the top: open until a person speaks at the top or in the question's thread, not in another thread
    // or before the question; an agent's answer doesn't count.
    const other = await post(IDS.mara, 0);
    const q = await post(IDS.dusty, 10, { asks: true });
    await post(IDS.dusty, 20);
    await post(IDS.mara, 30, { threadRootId: other });
    expect(await hasOpenQuestion(db, IDS.dusty, now)).toBe(true);
    await post(IDS.mara, 40, { threadRootId: q });
    expect(await hasOpenQuestion(db, IDS.dusty, now)).toBe(false);
    // In a thread: open until a person replies in that thread after it; top-level messages don't answer it.
    const q2 = await post(IDS.dusty, 50, { asks: true, threadRootId: other });
    await post(IDS.mara, 60);
    expect(await hasOpenQuestion(db, IDS.dusty, now)).toBe(true);
    await post(IDS.mara, 70, { threadRootId: other });
    expect(await hasOpenQuestion(db, IDS.dusty, now)).toBe(false);
    // A deleted reply by a person still answers it (as before).
    await post(IDS.dusty, 80, { asks: true });
    await post(IDS.mara, 90, { deletedAt: new Date(base + 95_000) });
    expect(await hasOpenQuestion(db, IDS.dusty, now)).toBe(false);
    void q2;
  });
});

describe('0136 unread and search indexes (upgrade safety and reversibility)', () => {
  const tempDbs: string[] = [];
  const tempDirs: string[] = [];
  const ADDED_INDEXES = [
    'messages_thread_mentions_idx',
    'messages_thread_ord_idx',
    'messages_top_level2_idx',
    'messages_unsearchable_idx',
  ] as const;

  afterAll(async () => {
    const base = loadConfig().DATABASE_URL;
    if (tempDbs.length) {
      const admin = postgres(base, { max: 1, onnotice: () => {} });
      try {
        for (const name of tempDbs) await admin.unsafe(`drop database if exists "${name}" with (force)`);
      } finally {
        await admin.end({ timeout: 5 });
      }
    }
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  it('creates all four additive partial indexes with INCLUDE columns while keeping messages_top_level_idx', async () => {
    const rows = await t.services.db.execute<{ indexname: string; indexdef: string }>(sql`
      select indexname, indexdef from pg_indexes
       where indexname in (
         'messages_top_level_idx',
         'messages_thread_ord_idx',
         'messages_thread_mentions_idx',
         'messages_top_level2_idx',
         'messages_unsearchable_idx'
       )
       order by indexname`);
    const byName = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    expect(byName.get('messages_top_level_idx')).toContain(
      '(conversation_id, ord) INCLUDE (author_id, mentions, deleted_at) WHERE (thread_root_id IS NULL)',
    );
    expect(byName.get('messages_thread_ord_idx')).toContain(
      '(thread_root_id, ord) INCLUDE (author_id, deleted_at, quiet, mentions) WHERE (thread_root_id IS NOT NULL)',
    );
    expect(byName.get('messages_thread_mentions_idx')).toContain(
      '(thread_root_id, ord) INCLUDE (author_id, mentions)',
    );
    expect(byName.get('messages_thread_mentions_idx')).toContain('cardinality(mentions) > 0');
    expect(byName.get('messages_top_level2_idx')).toContain(
      '(conversation_id, ord) INCLUDE (author_id, mentions, deleted_at, quiet, settled_at) WHERE (thread_root_id IS NULL)',
    );
    expect(byName.get('messages_unsearchable_idx')).toContain('(id)');
    expect(byName.get('messages_unsearchable_idx')).toContain('outsiders_run');
    expect(byName.get('messages_unsearchable_idx')).toContain('finance');
    expect(byName.get('messages_unsearchable_idx')).toContain('feedback_assessment');
  });

  it('upgrades from 0135 without a checkpoint, stays read-write for older binaries, and reverses cleanly', async () => {
    const all = readMigrations(MIGRATIONS_FOLDER);
    const idx = all.findIndex((m) => m.tag === '0136_unread_search_indexes');
    expect(idx).toBeGreaterThan(0);

    // 0142 raises the floors to 0141 on purpose (its own test checks that), so the upgrade here stops before it.
    const end = all.findIndex((m) => m.tag === '0142_drop_projects');
    expect(end).toBeGreaterThan(idx);

    /** A migration folder with only the first `count` migrations, as a release binary from then has it. */
    const folderOf = (count: number) => {
      const dir = mkdtempSync(join(tmpdir(), 'whombat-release-'));
      tempDirs.push(dir);
      cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
      const journalPath = join(dir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
      journal.entries = journal.entries.slice(0, count);
      writeFileSync(journalPath, JSON.stringify(journal));
      const compatPath = join(dir, 'compat.json');
      const compat = JSON.parse(readFileSync(compatPath, 'utf8')) as {
        migrations: Record<string, unknown>;
      };
      const allowed = new Set(journal.entries.map((e) => e.tag));
      compat.migrations = Object.fromEntries(
        Object.entries(compat.migrations).filter(([k]) => allowed.has(k)),
      );
      writeFileSync(compatPath, JSON.stringify(compat));
      return dir;
    };
    // The prior release binary (before 0136), and a binary of the release before 0142.
    const prevDir = folderOf(idx);
    const nextDir = folderOf(end);

    const name = `whombat_test_0136_${randomBytes(5).toString('hex')}`;
    const base = loadConfig().DATABASE_URL;
    const admin = postgres(base, { max: 1, onnotice: () => {} });
    try {
      await admin.unsafe(`create database "${name}"`);
    } finally {
      await admin.end({ timeout: 5 });
    }
    tempDbs.push(name);
    const url = new URL(base);
    url.pathname = `/${name}`;
    const conn = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      await runMigrations(conn, { folder: prevDir });
      await conn.unsafe(`
        insert into burrows (id, name, slug) values ('bur_u', 'U', 'u');
        insert into principals (id, burrow_id, kind, name, handle, public_key, fingerprint, secret_key_enc)
          values ('prn_u', 'bur_u', 'person', 'U', 'u', 'pk', 'fp', 'sk');
        insert into conversations (id, burrow_id, kind, slug, title)
          values ('cnv_u', 'bur_u', 'channel', 'u', 'U');
        insert into messages (id, burrow_id, conversation_id, author_id, created_at, text, mentions, finance, outsiders_run, provenance)
          values ('msg_r', 'bur_u', 'cnv_u', 'prn_u', now(), 'root', array['prn_u'], false, false, null),
                 ('msg_f', 'bur_u', 'cnv_u', 'prn_u', now(), 'fin', '{}', true, false, null),
                 ('msg_o', 'bur_u', 'cnv_u', 'prn_u', now(), 'out', '{}', false, true, null),
                 ('msg_a', 'bur_u', 'cnv_u', 'prn_u', now(), 'ass', '{}', false, false, 'feedback_assessment');
        insert into messages (id, burrow_id, conversation_id, author_id, created_at, text, mentions, thread_root_id)
          values ('msg_c', 'bur_u', 'cnv_u', 'prn_u', now(), 'reply', array['prn_u'], 'msg_r');
      `);
      const indexList = async () =>
        (
          await conn<{ indexname: string }[]>`
            select indexname from pg_indexes where schemaname = 'public' and tablename = 'messages' order by indexname`
        ).map((r) => r.indexname);
      const beforeIndexes = await indexList();
      for (const added of ADDED_INDEXES) expect(beforeIndexes).not.toContain(added);

      const pendingCheck = await checkSchema(conn, { folder: nextDir });
      expect(pendingCheck).toMatchObject({
        verdict: 'migration_required',
        pending: all.slice(idx, end).map((m) => m.tag),
        needsCheckpoint: [],
        target: { readers: 77, writers: 77 },
      });

      // Runs cleanly without a checkpoint and is idempotent on repeat.
      const migrated = await runMigrations(conn, { folder: nextDir });
      expect(migrated.applied).toEqual(all.slice(idx, end).map((m) => m.tag));
      expect((await runMigrations(conn, { folder: nextDir })).applied).toEqual([]);

      const afterIndexes = await indexList();
      for (const added of ADDED_INDEXES) expect(afterIndexes).toContain(added);
      const [countRow] = await conn<{ n: number }[]>`select count(*)::int as n from messages`;
      expect(countRow?.n).toBe(5);

      // The prior release binary stays read-write compatible on the migrated schema.
      expect(await checkSchema(conn, { folder: prevDir })).toMatchObject({
        verdict: 'newer_compatible',
        access: 'read-write',
      });

      // Dropping the four indexes restores the exact pre-0136 index set.
      for (const added of ADDED_INDEXES) await conn.unsafe(`drop index if exists "${added}"`);
      expect(await indexList()).toEqual(beforeIndexes);
    } finally {
      await conn.end({ timeout: 5 });
    }
  });

  it('agrees between isThreadedUnreadRoom and SQL threadedRoomSql across room shapes', async () => {
    const db = t.services.db;
    const shapes = [
      { id: 'cnv_shp_ch', kind: 'channel' as const, dmAgentId: null, dmPersonId: null, taskKey: null },
      {
        id: 'cnv_shp_fb',
        kind: 'dm' as const,
        dmAgentId: IDS.dusty,
        dmPersonId: IDS.mara,
        taskKey: 'feedback',
      },
      {
        id: 'cnv_shp_cp',
        kind: 'dm' as const,
        dmAgentId: IDS.dusty,
        dmPersonId: IDS.mara,
        taskKey: 'code-project:cdp_test1',
      },
      {
        id: 'cnv_shp_tk',
        kind: 'dm' as const,
        dmAgentId: IDS.dusty,
        dmPersonId: IDS.mara,
        taskKey: 'task-1',
      },
      { id: 'cnv_shp_na', kind: 'dm' as const, dmAgentId: null, dmPersonId: IDS.mara, taskKey: 'task-2' },
    ];
    for (const s of shapes) {
      await db.insert(conversations).values({
        id: s.id,
        burrowId: TEST_BURROW_ID,
        kind: s.kind,
        slug: s.id,
        title: s.id,
        dmAgentId: s.dmAgentId,
        dmPersonId: s.dmPersonId,
        taskKey: s.taskKey,
      });
    }
    const sqlThreaded = await unreadThreadCounts(
      db,
      IDS.mara,
      shapes.map((s) => s.id),
    );
    for (const s of shapes) {
      expect(sqlThreaded.has(s.id), s.id).toBe(isThreadedUnreadRoom(s));
    }
  });
});
