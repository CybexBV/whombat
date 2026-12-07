/**
 * What the threads of a person's Chat or Feedback room are doing, as the Threads list and settling read it
 * (docs/decisions/chat-settle.md): whether the agent works on a thread, whether something in it waits for the person,
 * whether a message of it is pinned, and when the pull request its work opened merged or closed.
 *
 * A thread is its first message (a top-level message of the room) and its replies, so a message belongs to the thread
 * `coalesce(thread_root_id, id)`.
 */
import { type ChatThreadJob, QUESTION_LATER_AFTER_MS } from '@whombat/core';
import { and, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { dispatches, t3Watches } from '../db/schema/index';
import { iso } from '../lib/time';
import { jobEndOf } from '../t3code/status';

/** The room the threads are in, and whose it is. */
export interface ThreadRoom {
  burrowId: string;
  conversationId: string;
  agentId: string;
  personId: string;
}

/** `rootIds` null: every thread of the room. */
type Roots = readonly string[] | null;

/** SQL: the thread `root` is one of `rootIds` (always, when null). */
const among = (root: SQL, rootIds: Roots): SQL =>
  rootIds
    ? sql`${root} in (${sql.join(
        rootIds.map((id) => sql`${id}`),
        sql`, `,
      )})`
    : sql`true`;

/** The states of a turn that count as the assistant working in its thread. */
const WORKING_STATES = ['queued', 'claimed', 'running'] as const;

/**
 * The conversations among `conversationIds` where a turn is queued, claimed or running in one of their threads, as a
 * thread's `working` counts it: a channel's sign that the assistant works there.
 */
export async function workingRooms(db: Db, conversationIds: readonly string[]): Promise<Set<string>> {
  if (!conversationIds.length) return new Set();
  const rows = await db
    .selectDistinct({ conversationId: dispatches.conversationId })
    .from(dispatches)
    .where(
      and(
        inArray(dispatches.conversationId, [...new Set(conversationIds)]),
        inArray(dispatches.state, [...WORKING_STATES]),
        isNotNull(dispatches.threadRootId),
      ),
    );
  return new Set(rows.map((r) => r.conversationId));
}

/**
 * The threads a turn of the agent is queued, claimed or running in; with `handedOver`, also those it handed work to T3
 * Code from that still goes on there (t3code.md T3-27) and those with a council or a delegation at work: settling
 * doesn't put those away.
 */
export async function workingThreads(
  db: Db,
  room: Pick<ThreadRoom, 'conversationId' | 'agentId'>,
  rootIds: Roots,
  opts: { handedOver?: boolean } = {},
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  if (opts.handedOver) return (await threadActivity(db, room, rootIds)).held;
  const rows = await db
    .select({ threadRootId: dispatches.threadRootId })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.agentId, room.agentId),
        eq(dispatches.conversationId, room.conversationId),
        inArray(dispatches.state, [...WORKING_STATES]),
        rootIds ? inArray(dispatches.threadRootId, [...rootIds]) : isNotNull(dispatches.threadRootId),
      ),
    );
  return new Set(rows.flatMap((r) => (r.threadRootId ? [r.threadRootId] : [])));
}

/**
 * Both of `workingThreads`' answers in one query: `working`, the threads a turn of the agent is at work in, and `held`,
 * those plus every thread whose work goes on elsewhere: a T3 Code job still watched, a council at work (also while it
 * waits for the person's go-ahead, council.md), a delegation's checklist waiting for the person or its tasks at
 * work (delegate.md), and a running project while projects are switched on (projects.md). Paused, interview and roadmap
 * projects aren't working in the background (`openProjectThreads` still keeps them from auto-settling).
 */
export async function threadActivity(
  db: Db,
  room: Pick<ThreadRoom, 'conversationId' | 'agentId'>,
  rootIds: Roots,
): Promise<{ working: Set<string>; held: Set<string> }> {
  const working = new Set<string>();
  const held = new Set<string>();
  if (rootIds && !rootIds.length) return { working, held };
  const rows = await db.execute<{ root_id: string; turn: boolean }>(sql`
    select thread_root_id as root_id, true as turn from dispatches
     where agent_id = ${room.agentId} and conversation_id = ${room.conversationId}
       and state in (${sql.join(
         WORKING_STATES.map((s) => sql`${s}`),
         sql`, `,
       )})
       and thread_root_id is not null and ${among(sql`thread_root_id`, rootIds)}
    union
    select thread_root_id, false from t3_watches
     where conversation_id = ${room.conversationId} and agent_id = ${room.agentId} and state = 'watching'
       and thread_root_id is not null and ${among(sql`thread_root_id`, rootIds)}
    union
    select thread_root_id, false from councils
     where conversation_id = ${room.conversationId} and state = 'active'
       and thread_root_id is not null and ${among(sql`thread_root_id`, rootIds)}
    union
    select thread_root_id, false from delegations
     where conversation_id = ${room.conversationId} and stage in ('offer', 'working')
       and thread_root_id is not null and ${among(sql`thread_root_id`, rootIds)}
    union
    select p.thread_root_id, false from projects p
      join burrows b on b.id = p.burrow_id
     where p.conversation_id = ${room.conversationId}
       and p.ended_at is null and p.state = 'running' and b.projects = true
       and p.thread_root_id is not null and ${among(sql`p.thread_root_id`, rootIds)}`);
  for (const r of rows) {
    held.add(r.root_id);
    if (r.turn) working.add(r.root_id);
  }
  return { working, held };
}

/**
 * Threads that hold an open project (`ended_at is null`), including paused, interview and roadmap projects: automatic
 * and bulk settling leave them alone so the project's conversation stays open while the project is open.
 */
export async function openProjectThreads(
  db: Db,
  room: Pick<ThreadRoom, 'conversationId'>,
  rootIds: Roots,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const rows = await db.execute<{ root_id: string }>(sql`
    select distinct thread_root_id as root_id from projects
     where conversation_id = ${room.conversationId} and ended_at is null
       and thread_root_id is not null and ${among(sql`thread_root_id`, rootIds)}`);
  return new Set(rows.map((r) => r.root_id));
}

/**
 * How the latest job each thread handed to T3 Code ended (`ChatThread.job`), for threads nobody has written in since
 * (the person, or in a channel anyone in it): its row then says Done, Didn’t finish or Stopped. A council's or a checklist's threads are their cards'.
 * A thread whose latest job still goes on, or that has none, isn't in the map. One query: each job comes with when a
 * person last wrote in its thread.
 */
export async function endedJobs(
  db: Db,
  room: Pick<ThreadRoom, 'conversationId' | 'agentId' | 'personId'>,
  rootIds: readonly string[],
): Promise<Map<string, ChatThreadJob>> {
  if (!rootIds.length) return new Map();
  const watches = await db
    .select({
      threadRootId: t3Watches.threadRootId,
      state: t3Watches.state,
      status: t3Watches.status,
      prs: t3Watches.prs,
      progress: t3Watches.progress,
      runEndedAt: t3Watches.runEndedAt,
      wroteAt: sql<string | Date | null>`(
        select max(m.created_at) from messages m join principals p on p.id = m.author_id
         where m.conversation_id = ${room.conversationId} and p.kind = 'person' and m.deleted_at is null
           and (m.id = ${t3Watches.threadRootId} or m.thread_root_id = ${t3Watches.threadRootId}))`,
    })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.conversationId, room.conversationId),
        eq(t3Watches.agentId, room.agentId),
        inArray(t3Watches.threadRootId, [...rootIds]),
        isNull(t3Watches.councilId),
        isNull(t3Watches.delegationTaskId),
      ),
    )
    .orderBy(desc(t3Watches.armedAt));
  const out = new Map<string, ChatThreadJob>();
  const seen = new Set<string>();
  for (const w of watches) {
    // Newest hand-over first: only each thread's latest job counts.
    if (!w.threadRootId || seen.has(w.threadRootId)) continue;
    seen.add(w.threadRootId);
    const end = jobEndOf(w);
    if (!end) continue;
    if (w.wroteAt !== null && new Date(w.wroteAt).getTime() > end.endedAt.getTime()) continue;
    out.set(w.threadRootId, { outcome: end.outcome, endedAt: iso(end.endedAt) });
  }
  return out;
}

/**
 * The threads that wait for the person: a pending approval whose card is in it (a yes or no, a key the agent asked for,
 * a Vault entry it wants to use), a customer's feature request still waiting for their decision, a question of the agent's in it that nobody (the person, or in a channel anyone in it) has answered in the thread since
 * (the same rule as Home's Needs you: a week unanswered, it waits no more, and a settled thread waits for nothing),
 * or a guide card still open there that nobody has written under since (the card keeps its buttons, but a person who
 * wrote on has moved past it). With `questions: false` the agent's questions don't count: only what the person must
 * answer before the thread may settle by their hand.
 */
export async function waitingThreads(
  db: Db,
  room: ThreadRoom,
  rootIds: Roots,
  now: Date = new Date(),
  opts: { questions?: boolean } = {},
): Promise<Set<string>> {
  const found = await waitingThreadSets(db, room, rootIds, now, opts);
  return opts.questions === false ? found.answerDue : found.waiting;
}

/**
 * `waitingThreads` with and without the agent's questions in one query: `waiting`, every thread that waits for the
 * person, and `answerDue`, those that wait for something besides a question of the agent's.
 */
export async function waitingThreadSets(
  db: Db,
  room: ThreadRoom,
  rootIds: Roots,
  now: Date = new Date(),
  opts: { questions?: boolean } = {},
): Promise<{ waiting: Set<string>; answerDue: Set<string> }> {
  const waiting = new Set<string>();
  const answerDue = new Set<string>();
  if (rootIds && !rootIds.length) return { waiting, answerDue };
  const asked = new Date(now.getTime() - QUESTION_LATER_AFTER_MS);
  const questions =
    opts.questions === false
      ? sql``
      : sql`
    union
    select coalesce(q.thread_root_id, q.id), true
      from messages q
     where q.conversation_id = ${room.conversationId} and q.author_id = ${room.agentId} and q.asks
       and q.deleted_at is null and ${among(sql`coalesce(q.thread_root_id, q.id)`, rootIds)}
       and q.created_at > ${asked.toISOString()}::timestamptz
       and not exists (select 1 from messages t
             where t.id = coalesce(q.thread_root_id, q.id) and t.settled_at is not null)
       and not exists (select 1 from messages r join principals p on p.id = r.author_id
             where r.conversation_id = q.conversation_id and p.kind = 'person' and r.ord > q.ord
               and r.deleted_at is null and r.thread_root_id = coalesce(q.thread_root_id, q.id))`;
  const rows = await db.execute<{ root_id: string; question: boolean }>(sql`
    select coalesce(m.thread_root_id, m.id) as root_id, false as question
      from approvals a join messages m on m.id = a.message_id
     where a.burrow_id = ${room.burrowId} and a.state = 'pending' and m.conversation_id = ${room.conversationId}
       and ${among(sql`coalesce(m.thread_root_id, m.id)`, rootIds)}
    ${questions}
    union
    select coalesce(f.thread_root_id, f.id), false
      from feature_requests r join messages f on f.id = r.message_id
     where r.burrow_id = ${room.burrowId} and r.state = 'waiting' and f.conversation_id = ${room.conversationId}
       and ${among(sql`coalesce(f.thread_root_id, f.id)`, rootIds)}
    union
    select coalesce(g.thread_root_id, g.id), false
      from messages g
     where g.conversation_id = ${room.conversationId}
       and g.card->>'kind' = 'guide' and g.card->>'state' = 'open'
       and coalesce((g.card->>'standing')::boolean, false) = false
       and ${among(sql`coalesce(g.thread_root_id, g.id)`, rootIds)}
       and not exists (select 1 from messages r join principals p on p.id = r.author_id
             where r.conversation_id = g.conversation_id and p.kind = 'person' and r.ord > g.ord
               and r.deleted_at is null and r.thread_root_id = coalesce(g.thread_root_id, g.id))`);
  for (const r of rows) {
    waiting.add(r.root_id);
    if (!r.question) answerDue.add(r.root_id);
  }
  return { waiting, answerDue };
}

/** The threads with a pinned message, their first one or a reply. */
export async function pinnedThreads(
  db: Db,
  room: Pick<ThreadRoom, 'conversationId'>,
  rootIds: Roots,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const rows = await db.execute<{ root_id: string }>(sql`
    select distinct coalesce(thread_root_id, id) as root_id from messages
     where conversation_id = ${room.conversationId} and pinned_at is not null
       and ${among(sql`coalesce(thread_root_id, id)`, rootIds)}`);
  return new Set(rows.map((r) => r.root_id));
}

/**
 * How long after its event ended (or the day a mail finding is about) a Looks ahead finding's thread is still its
 * finding's: it settles by Looks ahead's own tidy, never earlier by quiet days.
 */
export const FINDING_SETTLE_AFTER_MS = 2 * 3600_000;

/**
 * The threads holding a Looks ahead finding whose time hasn't passed yet (its check's `end_at`, plus the grace): a
 * finding about next month's bill is read today, but it is still what the person needs to see until then.
 */
export async function dueFindingThreads(
  db: Db,
  room: Pick<ThreadRoom, 'burrowId' | 'conversationId'>,
  now: Date,
): Promise<Set<string>> {
  const since = new Date(now.getTime() - FINDING_SETTLE_AFTER_MS);
  const rows = await db.execute<{ root_id: string }>(sql`
    select distinct coalesce(m.thread_root_id, m.id) as root_id
      from ahead_checks c join messages m on m.id = c.thread_root_id
     where c.burrow_id = ${room.burrowId} and c.state = 'told' and c.settled_at is null
       and c.end_at >= ${since.toISOString()}::timestamptz and m.conversation_id = ${room.conversationId}`);
  return new Set(rows.map((r) => r.root_id));
}

/**
 * When the work of each thread ended, after the person's last message in the thread (a later question from the person
 * means it isn't over): the latest time a pull request of its runs (a run whose card is in the thread, or that a turn in
 * the thread started) merged or closed, as the GitHub mirror saw it; or, for a customer's report, when the last of its
 * fixes went live where the customer is (and the customer was told), once every fix of the report automation's runs in
 * the thread is live (or closed unmerged, one at least live) and none of those runs still goes on. A closed pull request
 * has no time of its own: its row's last change is when the mirror saw it close.
 */
export async function endedThreads(db: Db, room: ThreadRoom, rootIds: Roots): Promise<Map<string, Date>> {
  if (rootIds && !rootIds.length) return new Map();
  const rows = await db.execute<{ root_id: string; ended_at: string | Date }>(sql`
    select x.root_id, max(x.ended_at) as ended_at from (
      select coalesce(cm.thread_root_id, cm.id) as root_id, coalesce(p.merged_at, p.updated_at) as ended_at
        from runs u
        join pull_requests p on p.repo_id = u.repo_id and p.number = u.pr_number
        join messages cm on cm.id = u.message_id
       where u.burrow_id = ${room.burrowId} and cm.conversation_id = ${room.conversationId}
         and p.state in ('merged', 'closed')
      union all
      select d.thread_root_id, coalesce(p.merged_at, p.updated_at)
        from runs u
        join pull_requests p on p.repo_id = u.repo_id and p.number = u.pr_number
        join dispatches d on d.id = u.dispatch_id
       where u.burrow_id = ${room.burrowId} and d.conversation_id = ${room.conversationId}
         and d.thread_root_id is not null and p.state in ('merged', 'closed')
      union all
      select f.root_id, f.ended_at from (
        select r.thread_root_id as root_id,
               max(coalesce(t.production_at, t.development_at, t.merged_at, t.updated_at)) as ended_at,
               bool_and(t.state in ('live', 'confirmed', 'closed')) as over,
               bool_or(t.state in ('live', 'confirmed')) as live
          from tracker_fixes t
          join automation_runs r on r.id = t.run_id
         where t.burrow_id = ${room.burrowId} and r.conversation_id = ${room.conversationId}
           and r.thread_root_id is not null
         group by r.thread_root_id
      ) f
       where f.over and f.live
         and not exists (select 1 from automation_runs g
               where g.thread_root_id = f.root_id
                 and g.status not in ('succeeded', 'failed', 'cancelled', 'skipped'))
    ) x
     where ${among(sql`x.root_id`, rootIds)}
       and x.ended_at > coalesce((select max(pm.created_at) from messages pm join principals pp on pp.id = pm.author_id
             where pm.conversation_id = ${room.conversationId} and pp.kind = 'person'
               and (pm.id = x.root_id or pm.thread_root_id = x.root_id)), '-infinity'::timestamptz)
     group by x.root_id`);
  return new Map(rows.map((r) => [r.root_id, new Date(r.ended_at)]));
}
