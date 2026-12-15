/**
 * Frozen pre-step-7 baseline for Path 08 (unread counts and exact full-text search).
 *
 * Mirrors `apps/server/src/chats/unread.ts`, `apps/server/src/read/conversations.ts`, and
 * `apps/server/src/read/search.ts` immediately before integrating the Path 08 speedups (including
 * `code-project:%` threaded rooms, per-reader loops in `personUnreadCounts`, sequential search preamble,
 * Drizzle-parameterized `notExists`, and wide ranked page reads) so before/after benchmarks and
 * differential equivalence suites compare the real production implementation directly against the
 * prior build.
 */
import { createHash } from 'node:crypto';
import {
  AnswerId,
  type Approval,
  daysAgo,
  formatClock,
  formatDate,
  resolveLanguage,
  type SearchAnswer,
  type SearchCounts,
  type SearchFilter,
  type SearchResponse,
  type SearchResult,
  SearchResultType,
  type SupportedLanguage,
  searchFilterOf,
} from '@whombat/core';
import { and, desc, eq, gte, inArray, lt, notExists, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { channelAudience } from '../../../apps/server/src/channels/access.ts';
import type { BurrowRow } from '../../../apps/server/src/commit/types.ts';
import type { Db, Sql, Tx } from '../../../apps/server/src/db/client.ts';
import {
  approvals,
  conversations,
  messages,
  principals,
  searchAnswers,
  searchDocuments,
} from '../../../apps/server/src/db/schema/index.ts';
import { UNSEARCHABLE_PROVENANCE } from '../../../apps/server/src/domain/search-index.ts';
import { thePerson } from '../../../apps/server/src/domain/the-person.ts';
import { hiddenConversationIds } from '../../../apps/server/src/github/visibility.ts';
import { tServer } from '../../../apps/server/src/i18n/catalog.ts';
import { ApiError } from '../../../apps/server/src/lib/errors.ts';
import { iso } from '../../../apps/server/src/lib/time.ts';
import {
  burrowConversationIds,
  loadConversationRow,
  type UnreadCounts,
} from '../../../apps/server/src/read/conversations.ts';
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
import type { Logger } from '../../../apps/server/src/services.ts';

/** Indexes added by `0136_unread_search_indexes.sql`. Dropping them restores the exact pre-step-7 index set. */
export const UNREAD_STEP7_INDEXES = [
  'messages_thread_ord_idx',
  'messages_thread_mentions_idx',
  'messages_top_level2_idx',
] as const;

export const SEARCH_STEP7_INDEX = 'messages_unsearchable_idx' as const;

export const ALL_STEP7_INDEXES = [...UNREAD_STEP7_INDEXES, SEARCH_STEP7_INDEX] as const;

export async function dropIndexes(q: Sql, names: readonly string[]): Promise<void> {
  for (const name of names) {
    await q.unsafe(`drop index if exists "${name}"`);
  }
}

/* Frozen unread queries ------------------------------------------------------------------------------ */

const UNREAD_THREADS_MAX = 200;

const threadedRoomSql = sql`(c.kind = 'channel' or (c.kind = 'dm' and c.dm_agent_id is not null
  and c.dm_person_id is not null and (c.task_key is null or c.task_key = 'feedback'
  or c.task_key like 'code-project:%')))`;

function idList(ids: readonly string[]): SQL {
  return sql`array[${sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  )}]::text[]`;
}

type UnreadThreadRow = {
  conversation_id: string;
  root_id: string;
  unread: number;
  mentions: number;
};

async function unreadThreadRowsBaseline(
  db: Db | Tx,
  viewerId: string,
  conversationIds: readonly string[],
  options: { rootIds?: readonly string[]; limit?: number } = {},
): Promise<UnreadThreadRow[]> {
  if (conversationIds.length === 0) return [];
  if (options.rootIds && options.rootIds.length === 0) return [];
  const roots = options.rootIds ? sql`and r.id = any(${idList(options.rootIds)})` : sql``;
  const limit = options.limit ? sql`limit ${options.limit}` : sql``;
  return db.execute<UnreadThreadRow>(sql`
    select r.conversation_id, r.id as root_id, (x.replies + case
             when r.deleted_at is null and not r.quiet and r.author_id <> ${viewerId}
              and r.ord > coalesce(tr.last_read_ord, -1)
              and r.ord > coalesce(rs.last_read_ord, -1) then 1 else 0 end)::int as unread,
           (x.mentions + case
             when r.deleted_at is null and not r.quiet and r.author_id <> ${viewerId} and ${viewerId} = any(r.mentions)
              and r.ord > coalesce(tr.last_read_ord, -1)
              and r.ord > coalesce(rs.last_read_ord, -1) then 1 else 0 end)::int as mentions
      from conversations c
      join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
      left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${viewerId}
      left join thread_reads tr on tr.root_id = r.id and tr.principal_id = ${viewerId}
      cross join lateral (
        select count(*)::int as replies,
               count(*) filter (where ${viewerId} = any(m.mentions))::int as mentions
          from messages m
         where m.thread_root_id = r.id
           and m.deleted_at is null
           and not m.quiet
           and m.author_id <> ${viewerId}
           and m.ord > coalesce(tr.last_read_ord, -1)) x
     where c.id = any(${idList([...new Set(conversationIds)])})
       and ${threadedRoomSql}
       ${roots}
       and (x.replies > 0 or (r.deleted_at is null and not r.quiet and r.author_id <> ${viewerId}
            and r.ord > coalesce(tr.last_read_ord, -1) and r.ord > coalesce(rs.last_read_ord, -1)))
     order by coalesce(r.last_reply_at, r.created_at) desc, r.id desc
     ${limit}`);
}

export async function unreadThreadCountsBaseline(
  db: Db | Tx,
  viewerId: string,
  conversationIds: readonly string[],
): Promise<Map<string, { threads: number; mentions: number }>> {
  if (conversationIds.length === 0) return new Map();
  const ids = [...new Set(conversationIds)];
  const rooms = await db.execute<{ id: string }>(sql`
    select c.id from conversations c where c.id = any(${idList(ids)}) and ${threadedRoomSql}`);
  if (rooms.length === 0) return new Map();
  const out = new Map(rooms.map((r) => [r.id, { threads: 0, mentions: 0 }]));
  const roomIds = rooms.map((r) => r.id);
  const rows = await db.execute<{ conversation_id: string; threads: number; mentions: number }>(sql`
    select r.conversation_id,
           count(*)::int as threads,
           coalesce(sum(x.mentions + case
             when r.deleted_at is null and not r.quiet and r.author_id <> ${viewerId} and ${viewerId} = any(r.mentions)
              and r.ord > coalesce(tr.last_read_ord, -1)
              and r.ord > coalesce(rs.last_read_ord, -1) then 1 else 0 end), 0)::int as mentions
      from conversations c
      join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
      left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${viewerId}
      left join thread_reads tr on tr.root_id = r.id and tr.principal_id = ${viewerId}
      cross join lateral (
        select count(*)::int as replies,
               count(*) filter (where ${viewerId} = any(m.mentions))::int as mentions
          from messages m
         where m.thread_root_id = r.id
           and m.deleted_at is null
           and not m.quiet
           and m.author_id <> ${viewerId}
           and m.ord > coalesce(tr.last_read_ord, -1)) x
     where c.id = any(${idList(roomIds)})
       and ${threadedRoomSql}
       and (x.replies > 0 or (r.deleted_at is null and not r.quiet and r.author_id <> ${viewerId}
            and r.ord > coalesce(tr.last_read_ord, -1) and r.ord > coalesce(rs.last_read_ord, -1)))
     group by r.conversation_id`);
  for (const r of rows) {
    out.set(r.conversation_id, { threads: r.threads, mentions: r.mentions });
  }
  return out;
}

export async function unreadThreadsBaseline(
  db: Db | Tx,
  viewerId: string,
  conversationId: string,
): Promise<{ rootId: string; unread: number }[]> {
  const rows = await unreadThreadRowsBaseline(db, viewerId, [conversationId], { limit: UNREAD_THREADS_MAX });
  return rows.map((r) => ({ rootId: r.root_id, unread: r.unread }));
}

export async function unreadRootIdsBaseline(
  db: Db | Tx,
  viewerId: string,
  conversationId: string,
): Promise<Set<string>> {
  const rows = await unreadThreadRowsBaseline(db, viewerId, [conversationId]);
  return new Set(rows.map((r) => r.root_id));
}

export async function unreadInThreadBaseline(
  db: Db | Tx,
  viewerId: string,
  conversationId: string,
  rootId: string,
): Promise<number> {
  const [row] = await unreadThreadRowsBaseline(db, viewerId, [conversationId], { rootIds: [rootId] });
  return row?.unread ?? 0;
}

export async function unreadCountsBaseline(
  db: Db,
  viewerId: string,
  conversationIds: readonly string[],
): Promise<Map<string, UnreadCounts>> {
  const out = new Map<string, UnreadCounts>();
  for (const id of conversationIds) out.set(id, { unread: 0, mentions: 0 });
  if (conversationIds.length === 0) return out;
  const ids = [...new Set(conversationIds)];
  const channelIds = new Set(
    (
      await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(inArray(conversations.id, ids), eq(conversations.kind, 'channel')))
    ).map((r) => r.id),
  );
  const topLevel = ids.filter((id) => !channelIds.has(id));
  const rows = topLevel.length
    ? await db.execute<{ conversation_id: string; unread: number; mentions: number }>(sql`
    select c.id as conversation_id, x.unread, x.mentions
      from unnest(array[${sql.join(
        topLevel.map((i) => sql`${i}`),
        sql`, `,
      )}]::text[]) as c(id)
      left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${viewerId}
      cross join lateral (
        select count(*)::int as unread,
               count(*) filter (where ${viewerId} = any(m.mentions))::int as mentions
          from messages m
         where m.conversation_id = c.id
           and m.thread_root_id is null
           and m.deleted_at is null
           and not m.quiet
           and m.author_id <> ${viewerId}
           and m.ord > coalesce(rs.last_read_ord, -1)) x`)
    : [];
  for (const r of rows) out.set(r.conversation_id, { unread: r.unread, mentions: r.mentions });
  const threads = await unreadThreadCountsBaseline(db, viewerId, ids);
  for (const [id, n] of threads) {
    const channel = channelIds.has(id);
    out.set(id, { unread: n.threads, mentions: channel ? n.mentions : (out.get(id)?.mentions ?? 0) });
  }
  return out;
}

export async function personUnreadCountsBaseline(
  db: Db,
  burrowId: string,
  conversationId: string,
  exceptId: string | null,
): Promise<Map<string, UnreadCounts>> {
  const row = await loadConversationRow(db, conversationId);
  const readers =
    row?.kind === 'channel'
      ? await channelAudience(db, row)
      : [await thePerson(db, burrowId)].filter((p) => p !== null);
  const out = new Map<string, UnreadCounts>();
  for (const person of readers) {
    if (person.id === exceptId) continue;
    const counts = await unreadCountsBaseline(db, person.id, [conversationId]);
    out.set(person.id, counts.get(conversationId) ?? { unread: 0, mentions: 0 });
  }
  return out;
}

/* Frozen search implementation ----------------------------------------------------------------------- */

const ZERO_COUNTS: SearchCounts = {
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

function scopeKey(parts: {
  burrowId: string;
  viewerId: string;
  q: string;
  type: SearchFilter;
  from?: string | undefined;
  in?: string | undefined;
  after?: string | undefined;
  before?: string | undefined;
  zone: string;
  lang?: SupportedLanguage | undefined;
  authorId?: string | undefined;
  types?: readonly SearchResultType[] | undefined;
}): string {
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

async function tsQueryBaseline(db: Db, q: string, lang: SupportedLanguage = 'en'): Promise<string | null> {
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
  doc: Pick<typeof searchDocuments.$inferSelect, 'type' | 'createdAt' | 'where'>,
  now: Date,
  timeZone: string,
  lang: SupportedLanguage = 'en',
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
const DECISION = 'search_decision';
const PERSON = 'search_person_condition';

function decisionApproval(db: Db) {
  return db
    .select({
      id: approvals.id,
      requesterId: approvals.requesterId,
      conversationId: approvals.conversationId,
      pc: sql`jsonb_path_query_first(${approvals.conditions}, ${PERSON_CONDITION}::jsonpath, '{}', true)`.as(
        PERSON,
      ),
    })
    .from(approvals)
    .where(and(eq(approvals.id, searchDocuments.id), eq(searchDocuments.type, 'DECISION')))
    .as(DECISION);
}
type DecisionApproval = ReturnType<typeof decisionApproval>;

function decisionReadable(a: DecisionApproval, viewer: PrincipalRow, rooms: ReadonlySet<string>): SQL {
  const pc = sql`${sql.identifier(DECISION)}.${sql.identifier(PERSON)}`;
  const isPrivate = sql`coalesce((${pc} -> 'private') not in ('false', 'null', '0', '""'), false)`;
  const approver = (id: SQL) => sql`coalesce((${pc} -> 'approverIds') @> jsonb_build_array(${id}), false)`;
  const me = sql`${viewer.id}::text`;
  const privateOk = sql`(not ${isPrivate} or ${a.requesterId} = ${me} or ${approver(me)})`;
  const decides = viewer.kind !== 'person' ? sql`false` : sql`(not ${isPrivate} or ${approver(me)})`;
  const inRoom = sql`${a.conversationId} = any(${sql.param([...rooms])}::text[])`;
  return sql`(${a.id} is not null and (${a.requesterId} = ${me} or (${privateOk} and (${decides} or ${inRoom}))))`;
}

interface Scope {
  where: SQL;
  decision: DecisionApproval;
  rank: SQL | null;
  visible: ReadonlySet<string>;
}

const typesOf = (filter: Exclude<SearchFilter, 'all'>) =>
  SearchResultType.options.filter((type) => searchFilterOf(type) === filter);

function columns(scope: Scope) {
  return {
    id: searchDocuments.id,
    type: searchDocuments.type,
    conversationId: searchDocuments.conversationId,
    where: searchDocuments.where,
    authorId: searchDocuments.authorId,
    snippet: sql<string>`left(${searchDocuments.text}, 1000)`,
    link: searchDocuments.link,
    createdAt: searchDocuments.createdAt,
    status: searchDocuments.status,
    rank: scope.rank ? sql<number | null>`${scope.rank}` : sql<number | null>`null::float8`,
    at: sql<string>`to_char(${searchDocuments.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  };
}
type Row = Pick<
  typeof searchDocuments.$inferSelect,
  'id' | 'type' | 'conversationId' | 'where' | 'authorId' | 'link' | 'createdAt' | 'status'
> & { snippet: string; rank: number | null; at: string };

function orderOf(scope: Scope): SQL[] {
  const id = sql`${searchDocuments.id} collate "C" desc`;
  const time = sql`${searchDocuments.createdAt} desc`;
  return scope.rank ? [sql`${scope.rank} desc`, time, id] : [time, id];
}

function after(scope: Scope, p: RankedPosition): SQL {
  const [, rank, at, id] = p;
  return scope.rank
    ? sql`(${scope.rank}, ${searchDocuments.createdAt}, ${searchDocuments.id} collate "C") < (${rank}::float8, ${at}::timestamptz, ${id} collate "C")`
    : sql`(${searchDocuments.createdAt}, ${searchDocuments.id} collate "C") < (${at}::timestamptz, ${id} collate "C")`;
}

async function approvalsOf(db: Db, ids: readonly string[]): Promise<Map<string, Approval>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select()
    .from(approvals)
    .where(inArray(approvals.id, [...ids]));
  return new Map(rows.map((r) => [r.id, toApproval(r)]));
}

async function readable(
  db: Db,
  viewer: PrincipalRow,
  scope: Scope,
  rows: readonly Row[],
): Promise<Set<string>> {
  const decisions = await approvalsOf(
    db,
    rows.filter((r) => r.type === 'DECISION').map((r) => r.id),
  );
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

const consoleErrors: Pick<Logger, 'error'> = { error: (obj, msg) => console.error(msg ?? '', obj) };

export async function searchBaseline(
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
  const [answerRow] = q
    ? await db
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
    : [];
  const answer = answerRow ? toSearchAnswer(answerRow) : null;

  const tsq = q ? await tsQueryBaseline(db, q, lang) : null;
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
  let citations: SearchAnswer['citations'] = [];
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

  const where: SQL[] = [
    eq(searchDocuments.burrowId, burrow.id),
    notExists(
      db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.id, searchDocuments.id),
            or(
              inArray(messages.provenance, [...UNSEARCHABLE_PROVENANCE]),
              eq(messages.outsidersRun, true),
              eq(messages.finance, true),
            ),
          ),
        ),
    ),
  ];
  if (tsq) where.push(sql`${searchDocuments.tsv} @@ ${tsq}::tsquery`);
  if (input.from) {
    const [author] = await db
      .select({ id: principals.id })
      .from(principals)
      .where(and(eq(principals.burrowId, burrow.id), eq(principals.handle, input.from)));
    where.push(eq(searchDocuments.authorId, author?.id ?? ''));
  }
  if (input.authorId) where.push(eq(searchDocuments.authorId, input.authorId));
  if (input.types?.length) where.push(inArray(searchDocuments.type, [...input.types]));
  if (input.in) where.push(eq(searchDocuments.conversationId, input.in));
  if (input.after) where.push(gte(searchDocuments.createdAt, dayStart(input.after, zone)));
  if (input.before) where.push(lt(searchDocuments.createdAt, dayStart(input.before, zone, true)));

  const rooms = new Set(await burrowConversationIds(db, burrow.id));
  const visible = new Set(rooms);
  if (viewer.kind === 'agent')
    for (const id of await hiddenConversationIds(db, viewer.burrowId)) visible.delete(id);
  if (input.withoutChannels)
    for (const r of await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(eq(conversations.burrowId, burrow.id), eq(conversations.kind, 'channel'))))
      visible.delete(r.id);
  for (const id of input.hiddenChannelIds ?? []) visible.delete(id);
  if (input.in) {
    if (!visible.has(input.in)) where.push(sql`false`);
  } else {
    where.push(
      sql`(${searchDocuments.conversationId} is null or ${searchDocuments.conversationId} = any(${sql.param([...visible])}::text[]))`,
    );
  }
  const decision = decisionApproval(db);
  where.push(sql`(${searchDocuments.type} <> 'DECISION' or ${decisionReadable(decision, viewer, rooms)})`);
  const scope: Scope = {
    where: and(...where) as SQL,
    decision,
    rank: tsq ? sql`ts_rank(${searchDocuments.tsv}, ${tsq}::tsquery)::float8` : null,
    visible,
  };

  const readCounts = async (): Promise<SearchCounts> => {
    const rows = await db
      .select({ type: searchDocuments.type, n: sql<number>`count(*)::int` })
      .from(searchDocuments)
      .leftJoinLateral(scope.decision, sql`true`)
      .where(scope.where)
      .groupBy(searchDocuments.type);
    const counts = { ...ZERO_COUNTS };
    for (const r of rows) {
      counts.all += r.n;
      counts[searchFilterOf(r.type)] += r.n;
    }
    return counts;
  };

  const readPage = async () => {
    const cols = columns(scope);
    const refused: Row[] = [];
    const typed = input.type === 'all' ? undefined : inArray(searchDocuments.type, typesOf(input.type));
    const rows: Row[] = [];
    const position = cursor?.p ?? null;
    const ranked: RankedPosition | null = position?.[0] === 'r' ? position : null;
    let citedAfter = position?.[0] === 'c' ? position[1] : 0;
    const citedIds = [...cited.keys()];
    if (!ranked && citedIds.length) {
      const found = await db
        .select(cols)
        .from(searchDocuments)
        .leftJoinLateral(scope.decision, sql`true`)
        .where(and(scope.where, typed, inArray(searchDocuments.id, citedIds)));
      const ok = await readable(db, viewer, scope, found);
      refused.push(...found.filter((r) => !ok.has(r.id)));
      const receipts = found
        .filter((r) => ok.has(r.id))
        .map((r) => ({ r, n: cited.get(r.id) as number }))
        .filter((x) => x.n > citedAfter)
        .sort((a, b) => a.n - b.n);
      for (const { r, n } of receipts) {
        if (rows.length === input.limit) return { rows, next: ['c', citedAfter] as Position, refused };
        rows.push(r);
        citedAfter = n;
      }
    }
    let budget = Math.max(1, input.scanBudget ?? SEARCH_SCAN_BUDGET);
    let last: Row | null = null;
    let more = false;
    let exhausted = false;
    for (let batchNo = 0; !exhausted && !more && budget > 0; batchNo++) {
      const need = input.limit - rows.length;
      const size = Math.min(budget, batchNo === 0 ? need + 1 : Math.max(need + 1, 100));
      const from: RankedPosition | null = last ? ['r', last.rank, last.at, last.id] : ranked;
      const batch: Row[] = await db
        .select(cols)
        .from(searchDocuments)
        .leftJoinLateral(scope.decision, sql`true`)
        .where(
          and(
            scope.where,
            typed,
            citedIds.length ? sql`${searchDocuments.id} <> all(${sql.param(citedIds)}::text[])` : undefined,
            from ? after(scope, from) : undefined,
          ),
        )
        .orderBy(...orderOf(scope))
        .limit(size);
      budget -= batch.length;
      exhausted = batch.length < size;
      const ok = await readable(db, viewer, scope, batch);
      for (const r of batch) {
        if (rows.length === input.limit) {
          more = true;
          break;
        }
        last = r;
        if (ok.has(r.id)) rows.push(r);
        else refused.push(r);
      }
      if (rows.length === input.limit && !exhausted) more = true;
    }
    if (exhausted && !more) return { rows, next: null as Position | null, refused };
    return {
      rows,
      next: (last ? ['r', last.rank, last.at, last.id] : (ranked ?? ['c', citedAfter])) as Position,
      refused,
    };
  };

  const [counts, page] = await Promise.all([
    input.counts === false ? { ...ZERO_COUNTS } : readCounts(),
    withCursor(readPage),
  ]);
  if (page.refused.length)
    (input.log ?? consoleErrors).error(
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
    counts,
    answer,
    next: page.next ? encodeCursor(key, pinned, page.next) : null,
  };
}
