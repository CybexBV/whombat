/**
 * Which threads of the person's Chat and Feedback rooms, and of the channels, have something new for a viewer
 * (docs/decisions/thread-unread.md, members-channels.md): every person keeps their own markers.
 *
 * A message in a thread is new to a viewer when someone else wrote it, it isn't deleted, and it comes after the
 * viewer's marker for that thread (`thread_reads`). A thread's first message is also passed once the viewer read the
 * room past it (`read_states`), because the room shows it. Settled threads count for nothing: a new message opens them
 * again (chat-settle.md), and then counts.
 */
import { CODE_PROJECT_ROOM_PREFIX } from '@whombat/core';
import { type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { threadReads } from '../db/schema/index';

/** Most threads one room lists as having something new (`chats.unread`). */
export const UNREAD_THREADS_MAX = 200;

/**
 * The rooms whose badge counts threads: the person's Chat and Feedback, their project chats, and the channels
 * (`threadedRoom`, as SQL on `conversations`).
 */
const threadedRoomSql = sql`(c.kind = 'channel' or (c.kind = 'dm' and c.dm_agent_id is not null
  and c.dm_person_id is not null and (c.task_key is null or c.task_key = 'feedback'
  or c.task_key like 'code-project:%')))`;

/** Matches `threadedRoomSql` in code so multi-reader unread counts skip thread queries for flat rooms. */
export function isThreadedUnreadRoom(row: {
  kind: string;
  dmAgentId: string | null;
  dmPersonId: string | null;
  taskKey: string | null;
}): boolean {
  return (
    row.kind === 'channel' ||
    (row.kind === 'dm' &&
      row.dmAgentId !== null &&
      row.dmPersonId !== null &&
      (row.taskKey === null ||
        row.taskKey === 'feedback' ||
        row.taskKey.startsWith(CODE_PROJECT_ROOM_PREFIX)))
  );
}

function idList(ids: readonly string[]): SQL {
  return sql`array[${sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  )}]::text[]`;
}

/** Whether a thread's root message is itself unread by `viewer`. */
function rootNewSql(viewer: SQL): SQL {
  return sql`(r.deleted_at is null and not r.quiet and r.author_id <> ${viewer}
    and r.ord > coalesce(tr.last_read_ord, -1) and r.ord > coalesce(rs.last_read_ord, -1))`;
}

/** Whether a thread has any visible reply from someone else after `viewer`'s marker (stops at the first hit). */
function existsUnreadReplySql(viewer: SQL): SQL {
  return sql`exists (
    select 1 from messages m
     where m.thread_root_id = r.id
       and m.ord > coalesce(tr.last_read_ord, -1)
       and m.deleted_at is null
       and not m.quiet
       and m.author_id <> ${viewer})`;
}

/** Unread replies in thread `p` naming `viewer`, matching the partial `messages_thread_mentions_idx` predicate. */
function unreadMentionCountSql(viewer: SQL): SQL {
  return sql`(select count(*) from messages m
     where m.thread_root_id = p.id
       and m.deleted_at is null
       and not m.quiet
       and cardinality(m.mentions) > 0
       and ${viewer} = any(m.mentions)
       and m.author_id <> ${viewer}
       and m.ord > p.tmark)`;
}

type UnreadThreadRow = {
  conversation_id: string;
  root_id: string;
  unread: number;
};

/**
 * The open threads with something new for the viewer, in the given conversations that are threaded rooms (others give
 * nothing), newest activity first. `rootIds` narrows to those threads; `limit` caps the rows.
 */
async function unreadThreadRows(
  db: Db | Tx,
  viewerId: string,
  conversationIds: readonly string[],
  options: { rootIds?: readonly string[]; limit?: number } = {},
): Promise<UnreadThreadRow[]> {
  if (conversationIds.length === 0) return [];
  if (options.rootIds && options.rootIds.length === 0) return [];
  const roots = options.rootIds ? sql`and r.id = any(${idList(options.rootIds)})` : sql``;
  const limit = options.limit ? sql`limit ${options.limit}` : sql``;
  const v = sql`${viewerId}::text`;
  // Single-pass index-only range per open thread via `messages_thread_ord_idx`, avoiding a second scan after EXISTS.
  return db.execute<UnreadThreadRow>(sql`
    select r.conversation_id, r.id as root_id, (x.replies + (${rootNewSql(v)})::int)::int as unread
      from conversations c
      join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
      left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${v}
      left join thread_reads tr on tr.root_id = r.id and tr.principal_id = ${v}
      cross join lateral (
        select count(*)::int as replies
          from messages m
         where m.thread_root_id = r.id
           and m.deleted_at is null
           and not m.quiet
           and m.author_id <> ${v}
           and m.ord > coalesce(tr.last_read_ord, -1)) x
     where c.id = any(${idList([...new Set(conversationIds)])})
       and ${threadedRoomSql}
       ${roots}
       and (x.replies > 0 or ${rootNewSql(v)})
     order by coalesce(r.last_reply_at, r.created_at) desc, r.id desc
     ${limit}`);
}

/**
 * How many threads have something new, per conversation, for the conversations that are threaded rooms: their badge,
 * and how many new messages in them name the viewer. Conversations that aren't threaded rooms are left out of the map.
 * Pass `mentionConversationIds` to skip thread-mention probes for rooms whose badge only reads top-level mentions.
 */
export async function unreadThreadCounts(
  db: Db | Tx,
  viewerId: string,
  conversationIds: readonly string[],
  options: { mentionConversationIds?: ReadonlySet<string> } = {},
): Promise<Map<string, { threads: number; mentions: number }>> {
  if (conversationIds.length === 0) return new Map();
  const ids = [...new Set(conversationIds)];
  const rooms = await db.execute<{ id: string }>(sql`
    select c.id from conversations c where c.id = any(${idList(ids)}) and ${threadedRoomSql}`);
  if (rooms.length === 0) return new Map();
  const out = new Map(rooms.map((r) => [r.id, { threads: 0, mentions: 0 }]));
  const roomIds = rooms.map((r) => r.id);
  const v = sql`${viewerId}::text`;
  const mentionIds = options.mentionConversationIds
    ? roomIds.filter((id) => options.mentionConversationIds?.has(id))
    : roomIds;
  const rows =
    mentionIds.length === 0
      ? await db.execute<{ conversation_id: string; threads: number; mentions: number }>(sql`
          select r.conversation_id, count(*)::int as threads, 0::int as mentions
            from conversations c
            join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
            left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${v}
            left join thread_reads tr on tr.root_id = r.id and tr.principal_id = ${v}
           where c.id = any(${idList(roomIds)})
             and ${threadedRoomSql}
             and (${rootNewSql(v)} or ${existsUnreadReplySql(v)})
           group by r.conversation_id`)
      : await db.execute<{ conversation_id: string; threads: number; mentions: number }>(sql`
          with p as materialized (
            select r.conversation_id, r.id, r.mentions, coalesce(tr.last_read_ord, -1) as tmark,
                   ${rootNewSql(v)} as root_new
              from conversations c
              join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
              left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${v}
              left join thread_reads tr on tr.root_id = r.id and tr.principal_id = ${v}
             where c.id = any(${idList(roomIds)})
               and ${threadedRoomSql}
               and (${rootNewSql(v)} or ${existsUnreadReplySql(v)})
          )
          select p.conversation_id,
                 count(*)::int as threads,
                 coalesce(sum(${
                   mentionIds.length === roomIds.length
                     ? sql`${unreadMentionCountSql(v)} + (p.root_new and ${v} = any(p.mentions))::int`
                     : sql`case when p.conversation_id = any(${idList(mentionIds)})
                             then ${unreadMentionCountSql(v)} + (p.root_new and ${v} = any(p.mentions))::int
                             else 0 end`
                 }), 0)::int as mentions
            from p
           group by p.conversation_id`);
  for (const r of rows) {
    out.set(r.conversation_id, { threads: r.threads, mentions: r.mentions });
  }
  return out;
}

/**
 * Unread thread counts (and optional thread-mention counts) for every reader of one threaded conversation in a single
 * set-based query. Readers with no unread threads are omitted from the returned map.
 */
export async function unreadThreadCountsForReaders(
  db: Db | Tx,
  conversationId: string,
  readerIds: readonly string[],
  options: { includeMentions?: boolean } = {},
): Promise<Map<string, { threads: number; mentions: number }>> {
  const ids = [...new Set(readerIds)];
  if (ids.length === 0) return new Map();
  const includeMentions = options.includeMentions !== false;
  const v = sql`v.pid`;
  const rows = includeMentions
    ? await db.execute<{ pid: string; threads: number; mentions: number }>(sql`
        with p as materialized (
          select v.pid, r.id, r.mentions, coalesce(tr.last_read_ord, -1) as tmark, ${rootNewSql(v)} as root_new
            from unnest(${sql.param(ids)}::text[]) as v(pid)
            join conversations c on c.id = ${conversationId} and ${threadedRoomSql}
            join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
            left join read_states rs on rs.conversation_id = c.id and rs.principal_id = v.pid
            left join thread_reads tr on tr.root_id = r.id and tr.principal_id = v.pid
           where ${rootNewSql(v)} or ${existsUnreadReplySql(v)}
        )
        select p.pid,
               count(*)::int as threads,
               coalesce(sum(${unreadMentionCountSql(sql`p.pid`)} + (p.root_new and p.pid = any(p.mentions))::int), 0)::int as mentions
          from p
         group by p.pid`)
    : await db.execute<{ pid: string; threads: number; mentions: number }>(sql`
        select v.pid, count(*)::int as threads, 0::int as mentions
          from unnest(${sql.param(ids)}::text[]) as v(pid)
          join conversations c on c.id = ${conversationId} and ${threadedRoomSql}
          join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
          left join read_states rs on rs.conversation_id = c.id and rs.principal_id = v.pid
          left join thread_reads tr on tr.root_id = r.id and tr.principal_id = v.pid
         where ${rootNewSql(v)} or ${existsUnreadReplySql(v)}
         group by v.pid`);
  return new Map(rows.map((r) => [r.pid, { threads: r.threads, mentions: r.mentions }]));
}

/** One room's threads with something new for the viewer, newest activity first (`chats.unread`). */
export async function unreadThreads(
  db: Db | Tx,
  viewerId: string,
  conversationId: string,
): Promise<{ rootId: string; unread: number }[]> {
  const rows = await unreadThreadRows(db, viewerId, [conversationId], { limit: UNREAD_THREADS_MAX });
  return rows.map((r) => ({ rootId: r.root_id, unread: r.unread }));
}

/** Every open thread of one room with something new for the viewer, uncapped: what settling must leave open. */
export async function unreadRootIds(
  db: Db | Tx,
  viewerId: string,
  conversationId: string,
): Promise<Set<string>> {
  const v = sql`${viewerId}::text`;
  const rows = await db.execute<{ root_id: string }>(sql`
    select r.id as root_id
      from conversations c
      join messages r on r.conversation_id = c.id and r.thread_root_id is null and r.settled_at is null
      left join read_states rs on rs.conversation_id = c.id and rs.principal_id = ${v}
      left join thread_reads tr on tr.root_id = r.id and tr.principal_id = ${v}
     where c.id = ${conversationId}
       and ${threadedRoomSql}
       and (${rootNewSql(v)} or ${existsUnreadReplySql(v)})`);
  return new Set(rows.map((r) => r.root_id));
}

/** What is new to the viewer in one thread: 0 when nothing (or it is settled, or not in a threaded room). */
export async function unreadInThread(
  db: Db | Tx,
  viewerId: string,
  conversationId: string,
  rootId: string,
): Promise<number> {
  const [row] = await unreadThreadRows(db, viewerId, [conversationId], { rootIds: [rootId] });
  return row?.unread ?? 0;
}

/** Moves the viewer's marker in a thread to `ord`, never backwards. */
export async function moveThreadReadMark(
  tx: Tx,
  principalId: string,
  rootId: string,
  ord: number,
  now: Date,
): Promise<void> {
  await tx
    .insert(threadReads)
    .values({ rootId, principalId, lastReadOrd: ord, updatedAt: now })
    .onConflictDoUpdate({
      target: [threadReads.rootId, threadReads.principalId],
      set: { lastReadOrd: ord, updatedAt: now },
      setWhere: sql`${threadReads.lastReadOrd} < ${ord}`,
    });
}

/** The viewer read these threads to their newest message (they settled them by hand): nothing in them is new. */
export async function readThreadsToEnd(
  tx: Tx,
  principalId: string,
  rootIds: readonly string[],
  now: Date,
): Promise<void> {
  if (rootIds.length === 0) return;
  await tx.execute(sql`
    insert into thread_reads (root_id, principal_id, last_read_ord, updated_at)
    select r.id, ${principalId},
           greatest(r.ord, coalesce((select max(m.ord) from messages m where m.thread_root_id = r.id), r.ord)),
           ${now.toISOString()}::timestamptz
      from messages r
     where r.id = any(${idList(rootIds)})
    on conflict (root_id, principal_id) do update
       set last_read_ord = excluded.last_read_ord, updated_at = excluded.updated_at
     where thread_reads.last_read_ord < excluded.last_read_ord`);
}

/**
 * Marks a thread unread for the viewer (`chats.markUnread`, chat-inbox.md CIB-06): their marker moves back to just
 * before the newest message someone else wrote in it, so that message is new again (a quiet automation request, which
 * nobody sees, isn't one). The one way a marker moves back.
 * Nothing from someone else in it: nothing changes.
 */
export async function moveThreadReadMarkBack(
  tx: Tx,
  principalId: string,
  rootId: string,
  now: Date,
): Promise<void> {
  await tx.execute(sql`
    insert into thread_reads (root_id, principal_id, last_read_ord, updated_at)
    select ${rootId}, ${principalId}, m.ord - 1, ${now.toISOString()}::timestamptz
      from messages m
     where (m.id = ${rootId} or m.thread_root_id = ${rootId})
       and m.deleted_at is null
       and not m.quiet
       and m.author_id <> ${principalId}
     order by m.ord desc
     limit 1
    on conflict (root_id, principal_id) do update
       set last_read_ord = excluded.last_read_ord, updated_at = excluded.updated_at`);
}
