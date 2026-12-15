/**
 * Path 8 prototypes: unread counts and full-text search on Postgres.
 *
 * - 8a: shaped covering / partial indexes, `EXISTS` filters before any counting, and one set-based query for every
 *   reader of a conversation (`personUnreadCounts` over `unnest($readers)`).
 * - 8b: a per-thread "last two authors" tracker on the root row (replies only), kept by a trigger in the throwaway
 *   database, so "anything new from someone else after my marker" reads one row instead of scanning replies.
 * - 8s-a: exact search with literal unsearchable constants (partial index under generic plans), a parallel preamble,
 *   and one materialized narrow pass for the chip counts and the first page.
 * (8s-c, the in-process inverted index ceiling experiment, lives with its worker in `paths/`.)
 *
 * Everything here runs only against a disposable perf database; nothing changes production code.
 */
import { createHash } from 'node:crypto';
import {
  AnswerId,
  type Approval,
  daysAgo,
  formatClock,
  formatDate,
  resolveLanguage,
  type SearchCounts,
  type SearchFilter,
  type SearchResponse,
  type SearchResult,
  SearchResultType,
  type SupportedLanguage,
  searchFilterOf,
} from '@whombat/core';
import { and, desc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { channelAudience } from '../../../apps/server/src/channels/access.ts';
import type { BurrowRow } from '../../../apps/server/src/commit/types.ts';
import type { Db } from '../../../apps/server/src/db/client.ts';
import {
  approvals,
  conversations,
  principals,
  searchAnswers,
} from '../../../apps/server/src/db/schema/index.ts';
import { thePerson } from '../../../apps/server/src/domain/the-person.ts';
import { hiddenConversationIds } from '../../../apps/server/src/github/visibility.ts';
import { tServer } from '../../../apps/server/src/i18n/catalog.ts';
import { ApiError } from '../../../apps/server/src/lib/errors.ts';
import { iso } from '../../../apps/server/src/lib/time.ts';
import { burrowConversationIds, loadConversationRow } from '../../../apps/server/src/read/conversations.ts';
import type { PrincipalRow } from '../../../apps/server/src/read/principals.ts';
import {
  combinedTsQuery,
  dayStart,
  inSearchLanguage,
  SEARCH_SCAN_BUDGET,
  type SearchInput,
  sameSearchWords,
  toSearchAnswer,
  withoutStopwords,
} from '../../../apps/server/src/read/search.ts';
import { toApproval } from '../../../apps/server/src/read/work.ts';
import { approvalVisible } from '../../../apps/server/src/read/work-views.ts';

export interface UnreadCountsRow {
  unread: number;
  mentions: number;
}

/* Shared SQL pieces (identical predicates to chats/unread.ts) --------------------------------------- */

const threadedRoomSql = sql`(c.kind = 'channel' or (c.kind = 'dm' and c.dm_agent_id is not null
  and c.dm_person_id is not null and (c.task_key is null or c.task_key = 'feedback')))`;

function idList(ids: readonly string[]): SQL {
  return sql`array[${sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  )}]::text[]`;
}

/** The root is new to the viewer (the same expression the production query repeats). */
function rootNew(viewer: SQL): SQL {
  return sql`(r.deleted_at is null and not r.quiet and r.author_id <> ${viewer}
    and r.ord > coalesce(tr.last_read_ord, -1) and r.ord > coalesce(rs.last_read_ord, -1))`;
}

/** Something from someone else after the viewer's marker in the thread, per variant. */
type ReplyFilter = (viewer: SQL) => SQL;

const existsReply: ReplyFilter = (viewer) => sql`exists (
  select 1 from messages m
   where m.thread_root_id = r.id and m.ord > coalesce(tr.last_read_ord, -1)
     and m.deleted_at is null and not m.quiet and m.author_id <> ${viewer})`;

/** 8b: the root row knows its newest visible reply and the newest one by anyone other than that author. */
const trackedReply: ReplyFilter = (viewer) => sql`(case when r.thread_last_author <> ${viewer}
    then r.thread_last_ord else r.thread_other_ord end) > coalesce(tr.last_read_ord, -1)`;

function mentionCount(viewer: SQL): SQL {
  return sql`(select count(*) from messages m
     where m.thread_root_id = p.id and m.deleted_at is null and not m.quiet and cardinality(m.mentions) > 0
       and ${viewer} = any(m.mentions) and m.author_id <> ${viewer} and m.ord > p.tmark)`;
}

type ThreadRow = {
  conversation_id: string;
  root_id: string;
  unread: number;
  mentions: number;
};

/** Open threads with something new: filter first (no counting), then count only what passed, then order. */
async function threadRows(
  db: Db,
  filter: ReplyFilter,
  viewerId: string,
  conversationIds: readonly string[],
  options: { limit?: number; counts: boolean },
): Promise<ThreadRow[]> {
  if (conversationIds.length === 0) return [];
  const v = sql`${viewerId}::text`;
  const limit = options.limit ? sql`limit ${options.limit}` : sql``;
  // Both counts in one pass over the thread's replies after the marker (one index range, index-only with 8a).
  const counts = options.counts
    ? sql`(x.replies + p.root_new::int)::int as unread,
          (x.mentions + (p.root_new and ${v} = any(p.mentions))::int)::int as mentions
      from p cross join lateral (
        select count(*)::int as replies, count(*) filter (where ${v} = any(m.mentions))::int as mentions
          from messages m
         where m.thread_root_id = p.id and m.deleted_at is null and not m.quiet
           and m.author_id <> ${v} and m.ord > p.tmark) x`
    : sql`0 as unread, 0 as mentions from p`;
  return db.execute<ThreadRow>(sql`
    with cand as materialized (
      select r.id, r.conversation_id, r.mentions, coalesce(r.last_reply_at, r.created_at) as at,
             coalesce(tr.last_read_ord, -1) as tmark, ${rootNew(v)} as root_new
        from conversations c
        join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
        left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${v}
        left join thread_reads tr on tr.root_id = r.id and tr.principal_id = ${v}
       where c.id = any(${idList([...new Set(conversationIds)])})
         and ${threadedRoomSql}
         and (${rootNew(v)} or ${filter(v)})
    ), p as (select * from cand order by at desc, id desc ${limit})
    select p.conversation_id, p.id as root_id, ${counts}
     order by p.at desc, p.id desc`);
}

export interface UnreadImpl {
  name: string;
  unreadThreads(
    db: Db,
    viewerId: string,
    conversationId: string,
  ): Promise<{ rootId: string; unread: number }[]>;
  unreadRootIds(db: Db, viewerId: string, conversationId: string): Promise<Set<string>>;
  personUnreadCounts(
    db: Db,
    burrowId: string,
    conversationId: string,
    exceptId: string | null,
  ): Promise<Map<string, UnreadCountsRow>>;
}

/** Thread badges of every reader in one statement (`unnest($readers)`), mentions through the partial index. */
async function threadsForReaders(
  db: Db,
  filter: ReplyFilter,
  conversationId: string,
  readers: readonly string[],
): Promise<Map<string, { threads: number; mentions: number }>> {
  const v = sql`v.pid`;
  const rows = await db.execute<{ pid: string; threads: number; mentions: number }>(sql`
    with p as materialized (
      select v.pid, r.id, r.mentions, coalesce(tr.last_read_ord, -1) as tmark, ${rootNew(v)} as root_new
        from unnest(${idList(readers)}) as v(pid)
        join conversations c on c.id = ${conversationId} and ${threadedRoomSql}
        join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
        left join read_states rs on rs.conversation_id = c.id and rs.principal_id = v.pid
        left join thread_reads tr on tr.root_id = r.id and tr.principal_id = v.pid
       where ${rootNew(v)} or ${filter(v)}
    )
    select p.pid, count(*)::int as threads,
           coalesce(sum(${mentionCount(sql`p.pid`)} + (p.root_new and p.pid = any(p.mentions))::int), 0)::int as mentions
      from p group by p.pid`);
  return new Map(rows.map((r) => [r.pid, { threads: r.threads, mentions: r.mentions }]));
}

/** Top-level unread and mentions of every reader in one statement (non-channel conversations). */
async function topLevelForReaders(
  db: Db,
  conversationId: string,
  readers: readonly string[],
): Promise<Map<string, UnreadCountsRow>> {
  const rows = await db.execute<{ pid: string; unread: number; mentions: number }>(sql`
    select v.pid, x.unread, x.mentions
      from unnest(${idList(readers)}) as v(pid)
      left join read_states rs on rs.conversation_id = ${conversationId} and rs.principal_id = v.pid
      cross join lateral (
        select count(*)::int as unread, count(*) filter (where v.pid = any(m.mentions))::int as mentions
          from messages m
         where m.conversation_id = ${conversationId} and m.thread_root_id is null and m.deleted_at is null
           and not m.quiet and m.author_id <> v.pid and m.ord > coalesce(rs.last_read_ord, -1)) x`);
  return new Map(rows.map((r) => [r.pid, { unread: r.unread, mentions: r.mentions }]));
}

function unreadImpl(name: string, filter: ReplyFilter): UnreadImpl {
  return {
    name,
    async unreadThreads(db, viewerId, conversationId) {
      const rows = await threadRows(db, filter, viewerId, [conversationId], { limit: 200, counts: true });
      return rows.map((r) => ({ rootId: r.root_id, unread: r.unread }));
    },
    async unreadRootIds(db, viewerId, conversationId) {
      const rows = await threadRows(db, filter, viewerId, [conversationId], { counts: false });
      return new Set(rows.map((r) => r.root_id));
    },
    async personUnreadCounts(db, burrowId, conversationId, exceptId) {
      const row = await loadConversationRow(db, conversationId);
      const people =
        row?.kind === 'channel'
          ? await channelAudience(db, row)
          : [await thePerson(db, burrowId)].filter((p) => p !== null);
      const readers = people.map((p) => p.id).filter((id) => id !== exceptId);
      const out = new Map<string, UnreadCountsRow>();
      if (readers.length === 0 || !row) {
        for (const id of readers) out.set(id, { unread: 0, mentions: 0 });
        return out;
      }
      const channel = row.kind === 'channel';
      const [top, threads] = await Promise.all([
        channel ? null : topLevelForReaders(db, conversationId, readers),
        threadsForReaders(db, filter, conversationId, readers),
      ]);
      const threaded =
        channel ||
        (row.kind === 'dm' &&
          row.dmAgentId !== null &&
          row.dmPersonId !== null &&
          (row.taskKey === null || row.taskKey === 'feedback'));
      for (const id of readers) {
        const t = threads.get(id) ?? { threads: 0, mentions: 0 };
        const tl = top?.get(id) ?? { unread: 0, mentions: 0 };
        if (channel) out.set(id, { unread: t.threads, mentions: t.mentions });
        else if (threaded) out.set(id, { unread: t.threads, mentions: tl.mentions });
        else out.set(id, tl);
      }
      return out;
    },
  };
}

export const unread8a = unreadImpl('8a', existsReply);
export const unread8b = unreadImpl('8b', trackedReply);

/** The 8a indexes (throwaway database only). */
export const INDEXES_8A = [
  `create index if not exists messages_thread_ord_idx on messages (thread_root_id, ord)
     include (author_id, deleted_at, quiet, mentions) where thread_root_id is not null`,
  `create index if not exists messages_thread_mentions_idx on messages (thread_root_id, ord)
     include (author_id, mentions)
     where thread_root_id is not null and deleted_at is null and not quiet and cardinality(mentions) > 0`,
  `create index if not exists messages_top_level2_idx on messages (conversation_id, ord)
     include (author_id, mentions, deleted_at, quiet, settled_at) where thread_root_id is null`,
];

/** The 8b tracker: three columns on the root row, a recompute function and a trigger (throwaway database only). */
export const TRACKER_8B = [
  `alter table messages add column if not exists thread_last_ord bigint,
     add column if not exists thread_last_author text, add column if not exists thread_other_ord bigint`,
  `create or replace function perf_thread_tracker_recompute(root text) returns void language sql as $$
     update messages r set (thread_last_ord, thread_last_author, thread_other_ord) = (
       select l.ord, l.author_id,
              (select max(o.ord) from messages o
                where o.thread_root_id = root and o.deleted_at is null and not o.quiet and o.author_id <> l.author_id)
         from (select m.ord, m.author_id from messages m
                where m.thread_root_id = root and m.deleted_at is null and not m.quiet
                order by m.ord desc limit 1) l)
      where r.id = root
   $$`,
  `create or replace function perf_thread_tracker() returns trigger language plpgsql as $$
   begin
     if tg_op = 'INSERT' then
       if new.thread_root_id is not null and new.deleted_at is null and not new.quiet then
         update messages r
            set thread_other_ord = case when r.thread_last_author is distinct from new.author_id
                                        then r.thread_last_ord else r.thread_other_ord end,
                thread_last_author = new.author_id,
                thread_last_ord = new.ord
          where r.id = new.thread_root_id and (r.thread_last_ord is null or r.thread_last_ord < new.ord);
       end if;
     elsif tg_op = 'UPDATE' then
       if old.thread_root_id is not null then perform perf_thread_tracker_recompute(old.thread_root_id); end if;
       if new.thread_root_id is not null and new.thread_root_id is distinct from old.thread_root_id then
         perform perf_thread_tracker_recompute(new.thread_root_id);
       end if;
     elsif old.thread_root_id is not null then
       perform perf_thread_tracker_recompute(old.thread_root_id);
     end if;
     return null;
   end $$`,
  `drop trigger if exists perf_thread_tracker on messages`,
  `create trigger perf_thread_tracker after insert or delete or update of deleted_at, quiet, author_id, thread_root_id
     on messages for each row execute function perf_thread_tracker()`,
  `update messages r set (thread_last_ord, thread_last_author, thread_other_ord) = (x.lo, x.la, x.oo)
     from (select l.root, l.ord as lo, l.author_id as la,
                  (select max(o.ord) from messages o where o.thread_root_id = l.root and o.deleted_at is null
                      and not o.quiet and o.author_id <> l.author_id) as oo
             from (select distinct on (m.thread_root_id) m.thread_root_id as root, m.ord, m.author_id
                     from messages m where m.thread_root_id is not null and m.deleted_at is null and not m.quiet
                    order by m.thread_root_id, m.ord desc) l) x
    where r.id = x.root`,
];

/** The 8s-a partial index: exactly the unsearchable predicate the literal `NOT EXISTS` names. */
export const INDEX_8SA = `create index if not exists messages_unsearchable_idx on messages (id)
  where outsiders_run or finance or provenance = 'feedback_assessment'`;

/* 8s-a: exact search ------------------------------------------------------------------------------- */

export const ZERO_COUNTS: SearchCounts = {
  all: 0,
  threads: 0,
  patches: 0,
  runs: 0,
  canvases: 0,
  plans: 0,
  decisions: 0,
  automations: 0,
};
const CURSOR_VERSION = 2;
const KeyTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
  .refine((at) => {
    if (at.startsWith('0000')) return false;
    const ms = Date.parse(`${at.slice(0, 23)}Z`);
    return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 23) === at.slice(0, 23);
  });
const KeyId = z.string().regex(/^[a-z]{1,8}_[A-Za-z0-9_-]{1,72}$/);
const Position = z.union([
  z.tuple([z.literal('c'), z.number().int().nonnegative()]),
  z.tuple([z.literal('r'), z.number().nullable(), KeyTime, KeyId]),
]);
type Position = z.infer<typeof Position>;
type RankedPosition = Extract<Position, { 0: 'r' }>;
const SearchCursor = z.strictObject({
  v: z.literal(CURSOR_VERSION),
  s: z.string().length(22),
  a: AnswerId.nullable(),
  p: Position,
});
type SearchCursor = z.infer<typeof SearchCursor>;

const notThisSearch = () =>
  new ApiError('validation_failed', 'The request query is not valid.', {
    fields: {
      cursor: ['This cursor belongs to another search, or is out of date. Search again without it.'],
    },
  });

function scopeKey(
  parts: SearchInput & { burrowId: string; viewerId: string; zone: string; lang: SupportedLanguage },
) {
  const dated = !!(parts.after || parts.before);
  return createHash('sha256')
    .update(
      JSON.stringify([
        CURSOR_VERSION,
        parts.burrowId,
        parts.viewerId,
        parts.q,
        parts.type,
        parts.from ?? null,
        parts.in ?? null,
        parts.after ?? null,
        parts.before ?? null,
        dated ? parts.zone : null,
        ...(parts.authorId || parts.types?.length
          ? [parts.authorId ?? null, [...(parts.types ?? [])].sort()]
          : []),
        ...(parts.lang && parts.lang !== 'en' ? [parts.lang] : []),
      ]),
    )
    .digest('base64url')
    .slice(0, 22);
}

function isDataError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && /^22[0-9A-Z]{3}$/.test(code)) return true;
  }
  return false;
}

function encodeCursor(scope: string, answerId: string | null, p: Position): string {
  const cursor: SearchCursor = { v: CURSOR_VERSION, s: scope, a: answerId, p };
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string, scope: string, ranked: boolean): SearchCursor {
  let value: unknown = null;
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {}
  const parsed = SearchCursor.safeParse(value);
  if (!parsed.success || parsed.data.s !== scope) throw notThisSearch();
  const p = parsed.data.p;
  if (p[0] === 'r' && (p[1] !== null) !== ranked) throw notThisSearch();
  return parsed.data;
}

/** The production search's tsquery, unchanged (it reads stopwords from the database, so it is never cached). */
export async function tsQueryOf(db: Db, q: string, lang: SupportedLanguage = 'en'): Promise<string | null> {
  if (lang === 'nl') {
    const [dutch] = await db.execute<{ stop: string[] | null }>(
      sql`select array_agg(distinct lower(d.token)) as stop from ts_debug('dutch', ${q}) d where d.lexemes = '{}'`,
    );
    const dutchStop = dutch?.stop ?? [];
    const english = withoutStopwords(q, dutchStop);
    const [row] = await db.execute<{ e: string; s: string; stop: string[] | null }>(
      sql`select websearch_to_tsquery('english', ${english})::text as e, websearch_to_tsquery('simple', ${q})::text as s,
        (select array_agg(distinct lower(d.token)) from ts_debug('english', ${q}) d where d.lexemes = '{}') as stop`,
    );
    return combinedTsQuery(q, row?.e ?? '', row?.s ?? '', [...(row?.stop ?? []), ...dutchStop]);
  }
  const [row] = await db.execute<{ e: string; s: string; stop: string[] | null }>(
    sql`select websearch_to_tsquery('english', ${q})::text as e, websearch_to_tsquery('simple', ${q})::text as s,
      (select array_agg(distinct lower(d.token)) from ts_debug('english', ${q}) d where d.lexemes = '{}') as stop`,
  );
  return combinedTsQuery(q, row?.e ?? '', row?.s ?? '', row?.stop ?? []);
}

function whereOf(
  doc: { type: string; createdAt: Date; where: string },
  now: Date,
  timeZone: string,
  lang: SupportedLanguage,
): string {
  if (doc.type !== 'THREAD' && doc.type !== 'MESSAGE') return doc.where;
  const days = daysAgo(doc.createdAt, now, timeZone);
  const time = formatClock(doc.createdAt, timeZone);
  const when =
    days === 0
      ? tServer(lang, 'search.todayAt', { time })
      : days === 1
        ? tServer(lang, 'search.yesterdayAt', { time })
        : formatDate(doc.createdAt, timeZone, { year: 'always' }, lang);
  return doc.where ? `${doc.where} · ${when}` : when;
}

const PERSON_CONDITION = 'strict $[*] ? (@.kind == "person_approves")';
/** The DECISION's approval, joined laterally exactly as production does it. */
export const DECISION_JOIN = sql`left join lateral (
  select a.id, a.requester_id, a.conversation_id,
         jsonb_path_query_first(a.conditions, ${PERSON_CONDITION}::jsonpath, '{}', true) as search_person_condition
    from approvals a where a.id = sd.id and sd.type = 'DECISION') search_decision on true`;

interface Scope8 {
  where: SQL;
  rank: SQL | null;
  visible: ReadonlySet<string>;
}

export function decisionReadable(viewer: PrincipalRow, rooms: ReadonlySet<string>): SQL {
  const pc = sql`search_decision.search_person_condition`;
  const isPrivate = sql`coalesce((${pc} -> 'private') not in ('false', 'null', '0', '""'), false)`;
  const approver = (id: SQL) => sql`coalesce((${pc} -> 'approverIds') @> jsonb_build_array(${id}), false)`;
  const me = sql`${viewer.id}::text`;
  const privateOk = sql`(not ${isPrivate} or search_decision.requester_id = ${me} or ${approver(me)})`;
  const decides = viewer.kind !== 'person' ? sql`false` : sql`(not ${isPrivate} or ${approver(me)})`;
  const inRoom = sql`search_decision.conversation_id = any(${sql.param([...rooms])}::text[])`;
  return sql`(search_decision.id is not null and (search_decision.requester_id = ${me}
    or (${privateOk} and (${decides} or ${inRoom}))))`;
}

const typesOf = (filter: Exclude<SearchFilter, 'all'>) =>
  SearchResultType.options.filter((type) => searchFilterOf(type) === filter);

interface Row8 {
  id: string;
  type: SearchResultType;
  conversationId: string | null;
  where: string;
  authorId: string;
  snippet: string;
  link: SearchResult['link'];
  createdAt: Date;
  status: SearchResult['status'];
  rank: number | null;
  at: string;
}

type NarrowRow = {
  id: string;
  type: SearchResultType;
  rank: number | null;
  at: string;
};

const AT_SQL = sql`to_char(sd.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

function orderSql(scope: Scope8, prefix: SQL = sql`sd.`): SQL {
  const id = sql`${prefix}id collate "C" desc`;
  const time = sql`${prefix}created_at desc`;
  return scope.rank ? sql`rank desc, ${time}, ${id}` : sql`${time}, ${id}`;
}

function afterSql(p: RankedPosition, rankExpr: SQL | null, prefix: SQL = sql`sd.`): SQL {
  const [, rank, at, id] = p;
  return rankExpr
    ? sql`(${rankExpr}, ${prefix}created_at, ${prefix}id collate "C") < (${rank}::float8, ${at}::timestamptz, ${id} collate "C")`
    : sql`(${prefix}created_at, ${prefix}id collate "C") < (${at}::timestamptz, ${id} collate "C")`;
}

/** Full rows for a page's ids, in the page's order (only the returned page goes back to the wide table). */
async function fullRows(db: Db, narrow: readonly NarrowRow[]): Promise<Row8[]> {
  if (narrow.length === 0) return [];
  const rows = await db.execute<{
    id: string;
    type: SearchResultType;
    conversation_id: string | null;
    where: string;
    author_id: string;
    snippet: string;
    link: SearchResult['link'];
    created_at: Date;
    status: SearchResult['status'];
  }>(sql`select sd.id, sd.type, sd.conversation_id, sd."where", sd.author_id, left(sd.text, 1000) as snippet,
           sd.link, sd.created_at, sd.status
      from search_documents sd where sd.id = any(${sql.param(narrow.map((n) => n.id))}::text[])`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return narrow.map((n) => {
    const r = byId.get(n.id);
    if (!r) throw new Error(`search document ${n.id} vanished between reads`);
    return {
      id: r.id,
      type: r.type,
      conversationId: r.conversation_id,
      where: r.where,
      authorId: r.author_id,
      snippet: r.snippet,
      link: r.link,
      createdAt: new Date(r.created_at),
      status: r.status ?? null,
      rank: n.rank === null ? null : Number(n.rank),
      at: n.at,
    };
  });
}

async function readable8(
  db: Db,
  viewer: PrincipalRow,
  scope: Scope8,
  rows: readonly Row8[],
): Promise<Set<string>> {
  const ids = rows.filter((r) => r.type === 'DECISION').map((r) => r.id);
  const decisions = new Map<string, Approval>();
  if (ids.length) {
    const found = await db.select().from(approvals).where(inArray(approvals.id, ids));
    for (const r of found) decisions.set(r.id, toApproval(r));
  }
  const ok = new Set<string>();
  for (const r of rows) {
    if (r.conversationId && !scope.visible.has(r.conversationId)) continue;
    if (r.type === 'DECISION') {
      const approval = decisions.get(r.id);
      if (!approval || !(await approvalVisible(db, viewer, approval))) continue;
    }
    ok.add(r.id);
  }
  return ok;
}

/** One narrow pass: chip counts (optional) and the first `size` ranked rows, from one materialized match set. */
async function firstPass(
  db: Db,
  scope: Scope8,
  filter: SQL,
  size: number,
  withCounts: boolean,
): Promise<{ counts: SearchCounts | null; narrow: NarrowRow[] }> {
  const rankCol = scope.rank ? sql`${scope.rank}` : sql`null::float8`;
  if (!withCounts) {
    const narrow = await db.execute<NarrowRow>(sql`
      select sd.id, sd.type, ${rankCol} as rank, ${AT_SQL} as at
        from search_documents sd ${DECISION_JOIN}
       where ${scope.where} and ${filter}
       order by ${orderSql(scope)} limit ${size}`);
    return { counts: null, narrow: [...narrow] };
  }
  const rows = await db.execute<{
    kind: string;
    id: string | null;
    type: SearchResultType;
    n: number;
    rank: number | null;
    at: string | null;
  }>(sql`
    with hits as materialized (
      select sd.id, sd.type, sd.created_at, ${rankCol} as rank, ${AT_SQL} as at
        from search_documents sd ${DECISION_JOIN}
       where ${scope.where})
    select 'c' as kind, null::text as id, h.type, count(*)::int as n, null::float8 as rank, null::text as at
      from hits h group by h.type
    union all
    (select 'p', sd.id, sd.type, 0, sd.rank, sd.at from hits sd
      where ${filter} order by ${orderSql(scope)} limit ${size})`);
  const counts = { ...ZERO_COUNTS };
  const narrow: NarrowRow[] = [];
  for (const r of rows) {
    if (r.kind === 'c') {
      counts.all += r.n;
      counts[searchFilterOf(r.type)] += r.n;
    } else narrow.push({ id: r.id as string, type: r.type, rank: r.rank, at: r.at as string });
  }
  return { counts, narrow };
}

/** 8s-a: `search()` with the same answers, ids, order, counts and cursors, and fewer, narrower scans. */
export async function search8sa(
  db: Db,
  viewer: PrincipalRow,
  burrow: BurrowRow,
  input: SearchInput,
  now: Date,
): Promise<SearchResponse> {
  const q = input.q.trim();
  const filtered = !!(input.from || input.in || input.after || input.before || input.authorId);
  if (!q && !filtered) return { query: q, results: [], counts: { ...ZERO_COUNTS }, answer: null, next: null };
  const lang = resolveLanguage(input.locale);
  // The preamble's independent reads side by side on the pool.
  const [answerRows, tsq, roomIds, author, channelIds, agentHidden] = await Promise.all([
    q
      ? db
          .select()
          .from(searchAnswers)
          .where(
            and(
              eq(searchAnswers.burrowId, burrow.id),
              eq(searchAnswers.askedById, viewer.id),
              sameSearchWords(searchAnswers.query, q),
              inSearchLanguage(lang),
            ),
          )
          .orderBy(desc(searchAnswers.createdAt))
          .limit(1)
      : Promise.resolve([]),
    q ? tsQueryOf(db, q, lang) : Promise.resolve(null),
    burrowConversationIds(db, burrow.id),
    input.from
      ? db
          .select({ id: principals.id })
          .from(principals)
          .where(and(eq(principals.burrowId, burrow.id), eq(principals.handle, input.from)))
      : Promise.resolve(null),
    input.withoutChannels
      ? db
          .select({ id: conversations.id })
          .from(conversations)
          .where(and(eq(conversations.burrowId, burrow.id), eq(conversations.kind, 'channel')))
      : Promise.resolve([]),
    viewer.kind === 'agent' ? hiddenConversationIds(db, viewer.burrowId) : Promise.resolve(new Set<string>()),
  ]);
  const answerRow = answerRows[0];
  const answer = answerRow ? toSearchAnswer(answerRow) : null;
  if (q && !tsq) return { query: q, results: [], counts: { ...ZERO_COUNTS }, answer, next: null };
  const zone = input.timeZone ?? burrow.timeZone;
  const key = scopeKey({ ...input, burrowId: burrow.id, viewerId: viewer.id, q, zone, lang });
  const cursor = input.cursor ? decodeCursor(input.cursor, key, !!tsq) : null;
  const withCursor = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      if (cursor && isDataError(err)) throw notThisSearch();
      throw err;
    }
  };
  const pinned = cursor ? cursor.a : answer?.citations.length ? answer.id : null;
  let citations: NonNullable<typeof answer>['citations'] = [];
  if (pinned && cursor) {
    const [row] = await withCursor(() =>
      db
        .select({ citations: searchAnswers.citations })
        .from(searchAnswers)
        .where(
          and(
            eq(searchAnswers.id, pinned),
            eq(searchAnswers.burrowId, burrow.id),
            eq(searchAnswers.askedById, viewer.id),
            sameSearchWords(searchAnswers.query, q),
          ),
        ),
    );
    if (!row) throw notThisSearch();
    citations = row.citations;
  } else if (pinned) citations = answer?.citations ?? [];
  const cited = new Map(citations.map((c) => [c.resultId, c.n]));

  const rooms = new Set(roomIds);
  const visible = new Set(rooms);
  for (const id of agentHidden) visible.delete(id);
  for (const r of channelIds) visible.delete(r.id);
  for (const id of input.hiddenChannelIds ?? []) visible.delete(id);
  // Literal constants: the planner proves the partial unsearchable index's predicate even for a generic plan.
  const where: SQL[] = [
    sql`sd.burrow_id = ${burrow.id}`,
    sql`not exists (select 1 from messages m where m.id = sd.id
          and (m.outsiders_run or m.finance or m.provenance = 'feedback_assessment'))`,
  ];
  if (tsq) where.push(sql`sd.tsv @@ ${tsq}::tsquery`);
  if (author) where.push(sql`sd.author_id = ${author[0]?.id ?? ''}`);
  if (input.authorId) where.push(sql`sd.author_id = ${input.authorId}`);
  if (input.types?.length) where.push(sql`sd.type = any(${sql.param([...input.types])}::text[])`);
  if (input.in) where.push(sql`sd.conversation_id = ${input.in}`);
  if (input.after)
    where.push(sql`sd.created_at >= ${dayStart(input.after, zone).toISOString()}::timestamptz`);
  if (input.before)
    where.push(sql`sd.created_at < ${dayStart(input.before, zone, true).toISOString()}::timestamptz`);
  if (input.in) {
    if (!visible.has(input.in)) where.push(sql`false`);
  } else {
    where.push(
      sql`(sd.conversation_id is null or sd.conversation_id = any(${sql.param([...visible])}::text[]))`,
    );
  }
  where.push(sql`(sd.type <> 'DECISION' or ${decisionReadable(viewer, rooms)})`);
  const scope: Scope8 = {
    where: sql.join(where, sql` and `),
    rank: tsq ? sql`ts_rank(sd.tsv, ${tsq}::tsquery)::float8` : null,
    visible,
  };

  const page = await withCursor(() =>
    readPage8(db, viewer, scope, {
      type: input.type,
      limit: input.limit,
      position: cursor?.p ?? null,
      cited,
      budget: input.scanBudget ?? SEARCH_SCAN_BUDGET,
      counts: input.counts !== false,
    }),
  );
  if (page.refused.length)
    (input.log ?? { error: (obj: unknown, msg?: string) => console.error(msg ?? '', obj) }).error(
      { viewerId: viewer.id, documents: page.refused.map((r) => ({ id: r.id, type: r.type })) },
      'search: the query allowed documents the code check refused',
    );
  const results: SearchResult[] = page.rows.map((doc) => ({
    id: doc.id,
    type: doc.type,
    where: whereOf(doc, now, burrow.timeZone, lang).slice(0, 200),
    authorId: doc.authorId,
    snippet: doc.snippet.slice(0, 1000),
    citedAs: cited.get(doc.id) ?? null,
    link: doc.link,
    createdAt: iso(doc.createdAt),
    status: doc.status ?? null,
  }));
  return {
    query: q,
    results,
    counts: page.counts ?? { ...ZERO_COUNTS },
    answer,
    next: page.next ? encodeCursor(key, pinned, page.next) : null,
  };
}

async function readPage8(
  db: Db,
  viewer: PrincipalRow,
  scope: Scope8,
  opts: {
    type: SearchFilter;
    limit: number;
    position: Position | null;
    cited: ReadonlyMap<string, number>;
    budget: number;
    counts: boolean;
  },
): Promise<{ rows: Row8[]; next: Position | null; refused: Row8[]; counts: SearchCounts | null }> {
  const refused: Row8[] = [];
  const typed =
    opts.type === 'all' ? sql`true` : sql`sd.type = any(${sql.param(typesOf(opts.type))}::text[])`;
  const rows: Row8[] = [];
  const ranked: RankedPosition | null = opts.position?.[0] === 'r' ? opts.position : null;
  let citedAfter = opts.position?.[0] === 'c' ? opts.position[1] : 0;
  const citedIds = [...opts.cited.keys()];
  const notCited = citedIds.length ? sql`sd.id <> all(${sql.param(citedIds)}::text[])` : sql`true`;
  let counts: SearchCounts | null = null;

  if (!ranked && citedIds.length) {
    const narrow = await db.execute<NarrowRow>(sql`
      select sd.id, sd.type, ${scope.rank ?? sql`null::float8`} as rank, ${AT_SQL} as at
        from search_documents sd ${DECISION_JOIN}
       where ${scope.where} and ${typed} and sd.id = any(${sql.param(citedIds)}::text[])`);
    const found = await fullRows(db, [...narrow]);
    const ok = await readable8(db, viewer, scope, found);
    refused.push(...found.filter((r) => !ok.has(r.id)));
    const receipts = found
      .filter((r) => ok.has(r.id))
      .map((r) => ({ r, n: opts.cited.get(r.id) as number }))
      .filter((x) => x.n > citedAfter)
      .sort((a, b) => a.n - b.n);
    for (const { r, n } of receipts) {
      if (rows.length === opts.limit) {
        if (opts.counts) counts = (await firstPass(db, scope, sql`false`, 0, true)).counts;
        return { rows, next: ['c', citedAfter], refused, counts };
      }
      rows.push(r);
      citedAfter = n;
    }
  }

  let budget = Math.max(1, opts.budget);
  let last: Row8 | null = null;
  let more = false;
  let exhausted = false;
  for (let batchNo = 0; !exhausted && !more && budget > 0; batchNo++) {
    const need = opts.limit - rows.length;
    const size = Math.min(budget, batchNo === 0 ? need + 1 : Math.max(need + 1, 100));
    const from: RankedPosition | null = last ? ['r', last.rank, last.at, last.id] : ranked;
    // Over the materialized matches the rank is a column; over the table it is the expression again.
    const onHits = batchNo === 0 && opts.counts;
    const rankRef = scope.rank ? (onHits ? sql`rank` : scope.rank) : null;
    const filter = sql`${typed} and ${notCited} and ${from ? afterSql(from, rankRef) : sql`true`}`;
    const pass = await firstPass(db, scope, filter, size, onHits);
    if (onHits) counts = pass.counts;
    const narrow = pass.narrow;
    const batch = await fullRows(db, narrow);
    budget -= batch.length;
    exhausted = batch.length < size;
    const ok = await readable8(db, viewer, scope, batch);
    for (const r of batch) {
      if (rows.length === opts.limit) {
        more = true;
        break;
      }
      last = r;
      if (ok.has(r.id)) rows.push(r);
      else refused.push(r);
    }
    if (rows.length === opts.limit && !exhausted) more = true;
  }
  if (exhausted && !more) return { rows, next: null, refused, counts };
  return {
    rows,
    next: last ? ['r', last.rank, last.at, last.id] : (ranked ?? ['c', citedAfter]),
    refused,
    counts,
  };
}
