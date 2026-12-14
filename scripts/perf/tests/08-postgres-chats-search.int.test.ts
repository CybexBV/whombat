/**
 * Path 8 equivalence: the 8a and 8b unread queries and the 8s-a search give production's answers exactly, and the 8s-c
 * in-process index never shows a document the viewer may not open. Needs `PERF_DATABASE_URL` (a disposable Postgres
 * 17): the queries under test are Postgres queries over a seeded, lived-in world.
 */
import type { SearchResponse } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  moveThreadReadMark,
  moveThreadReadMarkBack,
  unreadRootIds,
  unreadThreads,
} from '../../../apps/server/src/chats/unread.ts';
import type { BurrowRow } from '../../../apps/server/src/commit/types.ts';
import type { Db } from '../../../apps/server/src/db/client.ts';
import { personUnreadCounts } from '../../../apps/server/src/read/conversations.ts';
import { loadPrincipalRow, type PrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { type SearchInput, search } from '../../../apps/server/src/read/search.ts';
import { IDS } from '../../../apps/server/src/seed/test-world.ts';
import { createPerfDb, type PerfDbHandle } from '../lib/pg-lease.ts';
import { SeededRng } from '../lib/prng.ts';
import {
  addVisibility,
  buildInProcessIndex,
  burrowRow,
  type ChatsWorld,
  queryInProcess,
  seedBaseWorld,
  seedChatsWorld,
  visibleDocIds,
} from '../paths/08-postgres-chats-search.ts';
import {
  INDEX_8SA,
  INDEXES_8A,
  search8sa,
  TRACKER_8B,
  tsQueryOf,
  type UnreadImpl,
  unread8a,
  unread8b,
} from '../prototypes/08-postgres-chats-search.ts';

// Production search reaches the agent runtime, two of whose `@whombat/digger/…` imports name exports the perf config's
// source alias can't resolve. Nothing here signs in or runs the assistant, so those two modules are stubbed.
vi.mock('../../../packages/agent-runtime/src/providers/login/chatgpt-own.ts', () => ({}));
vi.mock('../../../packages/agent-runtime/src/digger/index.ts', () => ({}));

let handle: PerfDbHandle;
let db: Db;
let world: ChatsWorld;
let burrow: BurrowRow;
let owner: PrincipalRow;
let member: PrincipalRow;
let agent: PrincipalRow;
const NOW = new Date();

beforeAll(async () => {
  handle = await createPerfDb('wb_perf08_test', 10);
  db = handle.db;
  await seedBaseWorld(handle.sql);
  world = await seedChatsWorld(handle.sql, { scale: 0.2, seed: 81 });
  for (const stmt of [...INDEXES_8A, ...TRACKER_8B, INDEX_8SA]) await handle.sql.unsafe(stmt);
  await handle.vacuumAnalyze();
  burrow = (await burrowRow(db, world.burrowId)) as BurrowRow;
  owner = (await loadPrincipalRow(db, world.owner)) as PrincipalRow;
  member = (await loadPrincipalRow(db, world.member)) as PrincipalRow;
  agent = (await loadPrincipalRow(db, world.agent)) as PrincipalRow;
}, 180_000);

afterAll(async () => {
  await handle?.drop();
});

const production: UnreadImpl = { name: 'baseline', unreadThreads, unreadRootIds, personUnreadCounts };

/** Every reader's view of every room, as comparable plain data. */
async function snapshot(impl: UnreadImpl): Promise<unknown> {
  const out: Record<string, unknown> = {};
  for (const room of [world.team, world.board, world.chat]) {
    for (const reader of [...world.readers, world.agent]) {
      out[`${room}/${reader}/threads`] = await impl.unreadThreads(db, reader, room);
      out[`${room}/${reader}/roots`] = [...(await impl.unreadRootIds(db, reader, room))].sort();
    }
    for (const except of [null, world.owner]) {
      out[`${room}/counts/${except}`] = [
        ...(await impl.personUnreadCounts(db, world.burrowId, room, except)),
      ];
    }
  }
  // A branch room (not threaded): top-level counts only.
  out.general = [...(await impl.personUnreadCounts(db, world.burrowId, IDS.general, null))];
  return out;
}

describe('the seeded world', () => {
  it('is lived-in and skewed', async () => {
    const [chat] = await handle.sql<{ agent: string | null }[]>`
      select dm_agent_id as agent from conversations where id = ${world.chat}`;
    expect(chat?.agent).toBe(world.agent);
    expect(world.messages).toBeGreaterThan(4000);
    const [settled] = await handle.sql<{ open: number; settled: number }[]>`
      select count(*) filter (where settled_at is null)::int as open, count(*) filter (where settled_at is not null)::int
        as settled from messages where id like 'msg_perf-%' and thread_root_id is null`;
    expect(settled?.open).toBeGreaterThan(30);
    expect(settled?.settled).toBeGreaterThan(30);
    const behind = await unreadThreads(db, world.behind, world.team);
    const caught = await unreadThreads(db, world.caughtUp, world.team);
    expect(behind.length).toBeGreaterThan(caught.length);
  });
});

describe('8a: covering indexes, EXISTS and one query per conversation', () => {
  it('matches production for every reader, room and marker', async () => {
    expect(await snapshot(unread8a)).toEqual(await snapshot(production));
  });

  it('still matches after markers move back, and after quiet and deleted replies', async () => {
    const rng = new SeededRng(808);
    const roots = [...(world.openRoots.get(world.team) ?? []), ...(world.openRoots.get(world.chat) ?? [])];
    for (let i = 0; i < 40; i++) {
      const root = rng.pick(roots);
      const reader = rng.pick(world.readers);
      await db.transaction((tx) => moveThreadReadMarkBack(tx, reader, root, NOW));
    }
    await handle.sql`update messages set quiet = true where id in (select id from messages
      where thread_root_id like 'msg_perf-%' and not quiet order by id limit 15)`;
    await handle.sql`update messages set deleted_at = now() where id in (select id from messages
      where thread_root_id like 'msg_perf-%' and deleted_at is null order by id desc limit 15)`;
    expect(await snapshot(unread8a)).toEqual(await snapshot(production));
  });
});

describe('8s-a: exact search', () => {
  const cases = (): { name: string; viewer: PrincipalRow; input: SearchInput }[] => {
    const si = (q: string, locale = 'en-US', extra: Partial<SearchInput> = {}): SearchInput => ({
      q,
      type: 'all',
      limit: 20,
      locale,
      ...extra,
    });
    return [
      { name: 'en selective', viewer: owner, input: si('kubernetes cluster') },
      { name: 'nl selective', viewer: owner, input: si('de factuur en betaling', 'nl-NL') },
      { name: 'en broad', viewer: owner, input: si('team') },
      { name: 'nl broad', viewer: owner, input: si('het team overleg', 'nl-NL') },
      { name: 'zero', viewer: owner, input: si('xylofoonkwarts') },
      { name: 'stopwords only', viewer: owner, input: si('the and of') },
      { name: 'filtered in', viewer: owner, input: si('kubernetes', 'en-US', { in: world.team }) },
      { name: 'threads chip', viewer: owner, input: si('team', 'en-US', { type: 'threads' }) },
      { name: 'decisions chip', viewer: owner, input: si('gateway', 'en-US', { type: 'decisions' }) },
      { name: 'from a handle', viewer: owner, input: si('team', 'en-US', { from: 'member3' }) },
      {
        name: 'dated',
        viewer: owner,
        input: si('team', 'en-US', { after: '2026-01-01', before: '2099-01-01' }),
      },
      { name: 'no words, in a room', viewer: owner, input: si('', 'en-US', { in: world.chat }) },
      { name: 'counts off', viewer: owner, input: si('kubernetes cluster', 'en-US', { counts: false }) },
      { name: 'advanced syntax', viewer: owner, input: si('"team kubernetes" -cluster') },
      {
        name: 'private approvals for a member',
        viewer: member,
        input: si('gateway rollout', 'en-US', { hiddenChannelIds: [world.board] }),
      },
      {
        name: 'hidden channel named by a member',
        viewer: member,
        input: si('team', 'en-US', { in: world.board, hiddenChannelIds: [world.board] }),
      },
      { name: 'the agent', viewer: agent, input: si('gateway rollout team') },
      {
        name: 'small scan budget',
        viewer: member,
        input: si('gateway', 'en-US', { scanBudget: 3, limit: 5 }),
      },
    ];
  };

  /** Every page of a walk, as both implementations return them. */
  async function walk(
    fn: typeof search,
    on: Db,
    viewer: PrincipalRow,
    input: SearchInput,
    pages: number,
  ): Promise<SearchResponse[]> {
    const out: SearchResponse[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < pages; i++) {
      const page = await fn(on, viewer, burrow, { ...input, ...(cursor ? { cursor } : {}) }, NOW);
      out.push(page);
      if (!page.next) break;
      cursor = page.next;
    }
    return out;
  }

  it('has private approvals, hidden-channel and unsearchable documents to leave out', async () => {
    const input: SearchInput = { q: 'gateway rollout team', type: 'all', limit: 20, locale: 'en-US' };
    const mine = await search(db, owner, burrow, input, NOW);
    const theirs = await search(db, member, burrow, { ...input, hiddenChannelIds: [world.board] }, NOW);
    expect(theirs.counts.decisions).toBeGreaterThan(0);
    expect(theirs.counts.decisions).toBeLessThan(mine.counts.decisions);
    expect(theirs.counts.all).toBeLessThan(mine.counts.all);
    const [hidden] = await handle.sql<{ n: number }[]>`
      select count(*)::int as n from search_documents sd join messages m on m.id = sd.id
       where m.outsiders_run or m.finance or m.provenance = 'feedback_assessment'`;
    expect(hidden?.n).toBeGreaterThan(5);
  });

  it('returns the same ids, order, counts and cursors, page after page', async () => {
    for (const c of cases()) {
      const expected = await walk(search, db, c.viewer, c.input, 6);
      const actual = await walk(search8sa, db, c.viewer, c.input, 6);
      expect(actual, c.name).toEqual(expected);
    }
  });

  it('puts an answer’s receipts first, as production does', async () => {
    const first = await search(db, owner, burrow, { q: 'kubernetes cluster', type: 'all', limit: 20 }, NOW);
    const cited = first.results.slice(3, 6).map((r, i) => ({ n: i + 1, resultId: r.id }));
    await handle.sql`insert into search_answers (id, burrow_id, query, agent_id, asked_by_id, status, citations,
        language, created_at)
      values ('ans_perf-1', ${world.burrowId}, 'kubernetes cluster', ${world.agent}, ${world.owner}, 'done',
        ${JSON.stringify(cited)}::jsonb, 'en', now())`;
    const input: SearchInput = { q: 'Kubernetes  Cluster', type: 'all', limit: 2, locale: 'en-US' };
    expect(await walk(search8sa, db, owner, input, 5)).toEqual(await walk(search, db, owner, input, 5));
    await handle.sql`delete from search_answers where id = 'ans_perf-1'`;
  });

  it('matches under a forced generic plan too', async () => {
    for (const c of cases()) {
      const inGeneric = (fn: typeof search) =>
        db.transaction(async (tx) => {
          await tx.execute(sql`set local plan_cache_mode = force_generic_plan`);
          return walk(fn, tx, c.viewer, c.input, 3);
        });
      expect(await inGeneric(search8sa), c.name).toEqual(await inGeneric(search));
    }
    const plan = await handle.sql.unsafe(`explain (generic_plan) select count(*) from search_documents sd
      where not exists (select 1 from messages m where m.id = sd.id
        and (m.outsiders_run or m.finance or m.provenance = 'feedback_assessment')) and sd.burrow_id = $1`);
    const text = plan.map((r) => String((r as Record<string, unknown>)['QUERY PLAN'])).join('\n');
    expect(text).toContain('messages_unsearchable_idx');
  });
});

describe('8s-c: in-process index (ceiling experiment)', () => {
  it('never shows a hidden-channel, private-approval or unsearchable document, and counts as Postgres does', async () => {
    const index = await buildInProcessIndex(db, world.burrowId);
    await addVisibility(db, index, 'owner', owner, burrow);
    await addVisibility(db, index, 'member', member, burrow, [world.board]);
    const forbidden = new Set(
      (
        await handle.sql<{ id: string }[]>`
          select id from messages where outsiders_run or finance or provenance = 'feedback_assessment'
          union all select id from approvals where id like 'apr_perf-%' and conditions @> '[{"private": true}]'
          union all select id from search_documents where conversation_id = ${world.board}`
      ).map((r) => r.id),
    );
    const memberVisible = await visibleDocIds(db, member, burrow, [world.board]);
    const report: Record<string, unknown>[] = [];
    for (const [q, lang] of [
      ['kubernetes cluster', 'en'],
      ['de factuur en betaling', 'nl'],
      ['team', 'en'],
      ['het team overleg', 'nl'],
      ['gateway rollout', 'en'],
      ['xylofoonkwarts', 'en'],
    ] as const) {
      for (const who of ['owner', 'member'] as const) {
        const viewer = who === 'owner' ? owner : member;
        const input: SearchInput = {
          q,
          type: 'all',
          limit: 20,
          locale: lang === 'nl' ? 'nl-NL' : 'en-US',
          ...(who === 'member' ? { hiddenChannelIds: [world.board] } : {}),
        };
        const base = await search(db, viewer, burrow, input, NOW);
        const mine = queryInProcess(index, who, await tsQueryOf(db, q, lang), { limit: 200 });
        expect(mine.fallback).toBe(false);
        expect(mine.counts, `${who}: ${q}`).toEqual(base.counts);
        if (who === 'member') {
          for (const id of mine.ids) {
            expect(forbidden.has(id), id).toBe(false);
            expect(memberVisible.has(id), id).toBe(true);
          }
        }
        const top = mine.ids.slice(0, 20);
        const ids = base.results.map((r) => r.id);
        report.push({
          who,
          q,
          overlapAt20: ids.length ? ids.filter((id) => top.includes(id)).length / ids.length : 1,
        });
      }
    }
    console.info('8s-c top-20 overlap with ts_rank', JSON.stringify(report));
  });
});

describe('8b: last-two-authors reply tracker', () => {
  it('matches production through 500 random replies, deletes, restores, quiets, settles and marker moves', async () => {
    const rng = new SeededRng(8080);
    const rooms = [world.team, world.board, world.chat];
    const roots = await handle.sql<{ id: string; conv: string }[]>`
      select id, conversation_id as conv from messages
       where thread_root_id is null and conversation_id in (select jsonb_array_elements_text(${JSON.stringify(rooms)}::jsonb)) and deleted_at is null order by id`;
    const authors = [...world.readers, world.agent];
    let lastAuthor = world.owner;
    let n = 0;
    const reply = async (root: { id: string; conv: string }, author: string) => {
      n += 1;
      const mention = rng.next() < 0.2 ? [rng.pick(world.readers)] : [];
      await handle.sql`insert into messages (id, burrow_id, conversation_id, author_id, created_at, text, mentions,
          thread_root_id)
        values (${`msg_perf-mut-${n}`}, ${world.burrowId}, ${root.conv}, ${author}, now(), 'team reply',
          array(select jsonb_array_elements_text(${JSON.stringify(mention)}::jsonb)), ${root.id})`;
      await handle.sql`update messages set reply_count = reply_count + 1, last_reply_at = now(),
          settled_at = null, settled_how = null where id = ${root.id}`;
    };
    const anyReply = async (where: string) =>
      (
        await handle.sql.unsafe<{ id: string }[]>(
          `select id from messages where thread_root_id like 'msg_perf-%' and ${where} order by random() limit 1`,
        )
      )[0]?.id;
    for (let step = 1; step <= 500; step++) {
      const root = rng.pick(roots);
      const op = rng.int(0, 8);
      if (op === 0) {
        lastAuthor = rng.pick(authors);
        await reply(root, lastAuthor);
      } else if (op === 1) {
        await reply(root, lastAuthor);
        await reply(root, lastAuthor);
      } else if (op === 2) {
        const id = await anyReply('deleted_at is null');
        if (id) await handle.sql`update messages set deleted_at = now() where id = ${id}`;
      } else if (op === 3) {
        const id = await anyReply('deleted_at is not null');
        if (id) await handle.sql`update messages set deleted_at = null where id = ${id}`;
      } else if (op === 4) {
        const id = await anyReply('not quiet');
        if (id) await handle.sql`update messages set quiet = true where id = ${id}`;
      } else if (op === 5) {
        await handle.sql`update messages set settled_at = now(), settled_how = 'person' where id = ${root.id}`;
      } else if (op === 6) {
        const [last] = await handle.sql<{ ord: string }[]>`
          select max(ord)::text as ord from messages where id = ${root.id} or thread_root_id = ${root.id}`;
        const reader = rng.pick(world.readers);
        await db.transaction((tx) => moveThreadReadMark(tx, reader, root.id, Number(last?.ord ?? 0), NOW));
      } else {
        const reader = rng.pick(world.readers);
        await db.transaction((tx) => moveThreadReadMarkBack(tx, reader, root.id, NOW));
      }
      if (step % 25 === 0)
        expect(await snapshot(unread8b), `after step ${step}`).toEqual(await snapshot(production));
    }
    // The tracker itself equals a from-scratch recount on every root.
    const [mismatch] = await handle.sql<{ n: number }[]>`
      select count(*)::int as n from messages r
       left join lateral (select m.ord, m.author_id from messages m
              where m.thread_root_id = r.id and m.deleted_at is null and not m.quiet order by m.ord desc limit 1) l on true
       where r.thread_root_id is null
         and (r.thread_last_ord is distinct from l.ord or r.thread_last_author is distinct from l.author_id
           or r.thread_other_ord is distinct from (select max(o.ord) from messages o where o.thread_root_id = r.id
                and o.deleted_at is null and not o.quiet and o.author_id <> l.author_id))`;
    expect(mismatch?.n).toBe(0);
  });
});
