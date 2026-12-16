/**
 * T3 Code threads the agent handed work to and Whombat watches for it (docs/decisions/t3code.md): one
 * row per connection and thread, with where the work was handed over (the conversation, its thread, the agent and the
 * person) and what the agent already knows of the thread, so it is woken once for each thing that happens there, and the thread is settled in T3 Code once its work completed. Written by the agent's own calls (`t3code.follow_thread`) and the watcher's wakes
 * (`t3code.thread_moved`); the watcher's bookkeeping (when it last read a thread, its length) is a plain update.
 */
import type { HandoffStep, T3FinishLine, T3FinishState, T3ThreadUpdate } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import type { ReviewEvidence } from '../../t3code/review-evidence';
import { ts, withoutLeftovers } from './common';
import { catalogConnections } from './connections-catalog';
import { conversations } from './conversations';
import { councils } from './councils';
import { delegationTasks } from './delegations';
import { principals } from './principals';
import { burrows } from './tenancy';

/** Where a prompt's merge stands (`t3_watches.merge`). */
export interface T3WatchMerge {
  state: 'wanted' | 'merged' | 'left';
  /** A waiting job gives other jobs a turn until this time. */
  nextCheck?: string;
  /** When it was merged or left. */
  at?: string;
}

/**
 * Where a job with a finish line stands (`t3_watches.finish`, docs/decisions/factory.md), as `t3code/finish.ts` checked
 * it: null until the thread's run ended with its work.
 */
export interface T3WatchFinish {
  state: T3FinishState;
  /** Only a merge verified against this repository's default branch can be reused for a later Beta check. */
  verifiedRepo?: string;
  /** The merge on the repository's default branch (a full commit id), once found. */
  commit?: string;
  /** When it was found to land. */
  landedAt?: string;
  /** `release_waits`: when this Whombat's update window lets it take the release. */
  until?: string;
  /** When Whombat last looked (GitHub, this Whombat's build), so a job is looked at every few minutes, not every pass. */
  checkedAt: string;
  /** The last state the agent was woken for (`finish` wakes), so each is told once. */
  told?: T3FinishState;
}

/** `watching`: read every pass; `idle`: its work ended (or the agent stopped it), until the agent sends it more. */
export type T3WatchState = 'watching' | 'idle';

export const t3Watches = pgTable(
  't3_watches',
  {
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    /** T3 Code's own id of the thread (`mcp:…`). */
    threadId: text('thread_id').notNull(),
    /** Its title, as the agent named it or T3 Code renamed it. */
    title: text('title').notNull(),
    /** Where the work was handed over: the wake's conversation and thread (null: the top of a flat conversation). */
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    threadRootId: text('thread_root_id'),
    /** The agent woken, and the person its turn is for (null: nobody, never woken). */
    agentId: text('agent_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    personId: text('person_id').references(() => principals.id, { onDelete: 'set null' }),
    /**
     * The Chat thread of the customer's report whose own turn started this thread: its conversation
     * and thread root (null: the top of a flat conversation). It stays when someone hands the thread more work from
     * that Chat thread, so the report's turns keep reading the thread they started (`connections/report-turn.ts`);
     * a hand-over from anywhere else clears it. Null conversation: no report's turn started it, or it is a person's
     * now.
     */
    reportConversationId: text('report_conversation_id'),
    reportThreadRootId: text('report_thread_root_id'),
    state: text('state').$type<T3WatchState>().notNull().default('watching'),
    /**
     * Whether the agent is woken when the thread moves on. False for a thread an automation's step (or another turn that waits for its
     * thread itself) handed work to: that turn waits for it itself, and the watch only settles the thread once its work completed.
     */
    wakes: boolean('wakes').notNull().default(true),
    /**
     * What the agent knows of the thread already, in the watcher's words: `done:<run>` (that run ended), `asks:<hash>`
     * (those questions), `approval:<run>:<n>` (that permission request): told in a wake, or seen in its own calls.
     */
    seenKey: text('seen_key'),
    /** What the last wake told (the turn's `t3Threads` entry); null before one. */
    told: jsonb('told').$type<T3ThreadUpdate>(),
    /** The `t3_thread` turn that tells it; null before one. */
    dispatchId: text('dispatch_id'),
    /**
     * The turn that last handed it work: who asked for that turn, and whether it was capped, is who the watch's wakes
     * are for. Null on a watch from before members (its last turn in the thread says).
     */
    originDispatchId: text('origin_dispatch_id'),
    /** When the agent last handed it work (started, messaged or answered it). */
    armedAt: ts('armed_at').notNull(),
    /** When the watcher last read it, and the length of its timeline then (to read its latest items). */
    checkedAt: ts('checked_at'),
    items: integer('items').notNull().default(0),
    /**
     * What the person sees of it (t3code.md T3-24, `t3code/handoff.ts`), as the watcher last read it: T3 Code's word
     * for its state, what it waits on (`question`, `approval`, null), the question or the permission's subject, its
     * latest steps in plain words, its AI program, its page in T3 Code, the pull requests it waits for and when its run
     * started and ended. Null before the first read and after the agent hands it new work.
     */
    status: text('status'),
    pending: text('pending').$type<'question' | 'approval'>(),
    asks: text('asks'),
    steps: jsonb('steps').$type<(HandoffStep & { id: string })[]>(),
    program: text('program'),
    url: text('url'),
    prs: jsonb('prs').$type<string[]>(),
    runStartedAt: ts('run_started_at'),
    runEndedAt: ts('run_ended_at'),
    /**
     * The job's progress (t3code.md T3-30…T3-41, `t3code/progress.ts`): its stage track, plan, pull request with its
     * changes and checks, the question it waits on, its receipt and its answer, as the watcher last read them.
     * Bookkeeping like the parts above; a new hand-over keeps it, so the track goes on.
     */
    progress: jsonb('progress'),
    /**
     * The council this thread is a member or the builder of (archive/council.md): its end goes to the council, which reads its
     * answer and wakes the agent, and it doesn't show as a hand-over. Null for every other thread.
     */
    councilId: text('council_id').references(() => councils.id, { onDelete: 'set null' }),
    /**
     * The delegation task this thread works on (archive/delegate.md): its end goes to the delegation, which starts the next task
     * and wakes the agent, and it doesn't show as a hand-over (the card shows it). Null for every other thread.
     */
    delegationTaskId: text('delegation_task_id').references(() => delegationTasks.id, {
      onDelete: 'set null',
    }),
    /**
     * The message in the Whombat thread that is this job's result (`Message.jobResult`): the next end
     * updates it in place while it is still the thread's latest word or the person's answers on it started the run.
     */
    resultMessageId: text('result_message_id'),
    /** Required reviewers for this job and the lead's last report on the commit they reviewed. */
    reviews: jsonb('reviews').$type<{ required: string[]; proof?: ReviewEvidence | null }>(),
    /**
     * A prompt's “Merge into main when it’s done” (prompts.md): Whombat merges the job's pull request once the thread
     * is done and its checks pass (`t3code/merge.ts`). `wanted` until then; `merged` or `left` (for the person, and
     * why) after. Null for every other thread.
     */
    merge: jsonb('merge').$type<T3WatchMerge>(),
    /**
     * The GitHub repository (`owner/name`) of the T3 Code project the thread works in, as T3 Code knows it from the
     * checkout's origin: its Whombat thread shows that repository's icon before, or without, a pull request
     * (`chats/thread-repo.ts`). Empty once looked for when the project has none; null before it was looked for
     * (`t3code/project-repo.ts`).
     */
    repo: text('repo'),
    /**
     * How far the job goes (docs/decisions/factory.md): the agent's `finishLine` when it handed the work over (`pr`,
     * `landed`, `beta`; a `beta` line in a repository this Whombat can't check is kept as `landed`). Null: no finish
     * line (a question, a council's or a checklist's thread, a watch from before it).
     */
    finishLine: text('finish_line').$type<T3FinishLine>(),
    /** Where the finish line stands, as Whombat checked it itself (`t3code/finish.ts`); null before the run's end. */
    finish: jsonb('finish').$type<T3WatchFinish>(),
    /**
     * Since when the job's lead waits with its plan for the person's go-ahead (its last answer ended with the plan's
     * marker): nothing is settled, the watch doesn't lapse, and only a turn the person's own message started may send
     * the thread on. Null: not waiting.
     */
    goAheadSince: ts('go_ahead_since'),
    /**
     * A prompt's “Go on with its recommendations” (prompts.md): the person gave the go-ahead in advance, so the agent
     * answers the job's plan or question itself with what it recommends. False for every other thread.
     */
    goOn: boolean('go_on').notNull().default(false),
    /**
     * One of the person's own threads they handed to the agent in the Projects place (archive/projects-place.md), watched from
     * the project's chat while it is handed: no finish line, no result message, and its wakes say it is still theirs.
     * Taking it back deletes the watch. False for every thread Whombat started.
     */
    handed: boolean('handed').notNull().default(false),
  },
  (t) => [
    primaryKey({ name: 't3_watches_pk', columns: [t.connectionId, t.threadId] }),
    index('t3_watches_watching_idx').on(t.armedAt).where(sql`${t.state} = 'watching'`),
    index('t3_watches_dispatch_idx').on(t.dispatchId).where(sql`${t.dispatchId} is not null`),
    // A conversation's hand-overs (`conversations.handoffs`).
    index('t3_watches_conversation_idx').on(t.conversationId),
  ],
);

/**
 * A council's, a checklist's and a handed-over thread's marks: those watches are gone, so nothing reads or writes these
 * any more. Left out of every read and insert until a later release drops them.
 */
const WATCH_LEFTOVERS = ['councilId', 'delegationTaskId', 'handed'] as const;
export const t3WatchColumns = withoutLeftovers(t3Watches, WATCH_LEFTOVERS);
export type T3WatchRow = Omit<typeof t3Watches.$inferSelect, (typeof WATCH_LEFTOVERS)[number]>;

/**
 * The agent's launches of T3 Code threads (docs/decisions/factory.md): each is written before the call goes out, with
 * the `clientRequestId` it carries, so a retried turn or call starts the same thread again instead of a second one
 * (T3 Code returns the thread it started for that id). T3 Code keeps the id per sign-in: a launch that never had an
 * answer and whose sign-in was renewed since is never sent again blind; the person is told once that it may not have
 * started. Written through `t3code/launches.ts`'s commands; rows go a week after they were sent.
 */
export const t3Launches = pgTable(
  't3_launches',
  {
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    /** The `clientRequestId` the launch carries. */
    requestId: text('request_id').notNull(),
    requestHash: text('request_hash'),
    /** The turn that launched it, and where: its conversation and thread (null: the top of a flat conversation). */
    dispatchId: text('dispatch_id').notNull(),
    agentId: text('agent_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    threadRootId: text('thread_root_id'),
    /** The person the turn is for (told when it may not have started); null: nobody. */
    personId: text('person_id').references(() => principals.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    /** The connection's `credential_version` when it was sent: another one now means another sign-in. */
    credentialVersion: integer('credential_version').notNull(),
    sentAt: ts('sent_at').notNull(),
    /** T3 Code's answer: the thread it started (null: no answer yet). */
    threadId: text('thread_id'),
    answeredAt: ts('answered_at'),
    /** When the person was told it may not have started (null: not told). */
    toldAt: ts('told_at'),
  },
  (t) => [
    primaryKey({ name: 't3_launches_pk', columns: [t.connectionId, t.requestId] }),
    index('t3_launches_unanswered_idx')
      .on(t.sentAt)
      .where(sql`${t.answeredAt} is null and ${t.toldAt} is null`),
  ],
);
export type T3LaunchRow = typeof t3Launches.$inferSelect;
