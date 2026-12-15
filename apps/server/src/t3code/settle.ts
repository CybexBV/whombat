/**
 * Settling T3 Code threads (docs/decisions/t3code.md, docs/decisions/projects-place.md). Settling ends a thread's session
 * in T3 Code, which stops any command it left running in the background. Every settle Whombat makes goes through one
 * function (`code-projects/settle.ts` `settleThread`), which asks `settleCheck` here first and records it. A thread a
 * step, a council or a checklist started is only marked here, and the watcher settles it once it has been quiet
 * (`watch.ts` `#settleQuiet`). A thread handed over for the person is settled by the agent once the job is finished, and
 * `settleRefusal` keeps it from settling one still at work.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import { t3Watches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { AT_WORK, callT3, T3Failure } from '../things/kinds/business/t3code';
import { list, rec, str } from '../things/words';
import { isPlanWait } from './brief';
import { planWaiting } from './go-ahead';
import {
  ANSWER_REST_PAGES,
  answerArgs,
  answerPartOf,
  answerRestArgs,
  stateArgs,
  type T3ThreadState,
  threadStateOf,
  waitOf,
  watchedPullRequestsOf,
} from './threads';

/**
 * How long a thread whose work completed stays quiet (no run, nothing it waits for) before Whombat settles it in T3 Code:
 * longer than a command it may have left running in the background (a test suite, a build, a deploy), which settling
 * would stop.
 */
export const T3_SETTLE_QUIET_MS = 2 * 3_600_000;

/** How long the check waits for a thread's delegated work: only to ask whether it is still running. */
const PROBE_MS = 1000;
/** How much of a message at the thread's end is read to see whether it ends waiting for a go-ahead. */
const LAST_MESSAGE_CHARS = 4000;
/** How much of a cut-off answer's end is kept while its rest is read: its last lines, where the marker would be. */
const ANSWER_END_KEPT = 8000;

/**
 * Why a thread may not be settled now: T3 Code no longer has it, it couldn't be read (fail closed: settling blind could
 * stop work), it is at work, it waits for an answer or a permission, a plan at its end waits for the person's go-ahead,
 * a message waits in its queue, its helpers or a command it waits for still run, or T3 Code watches a pull request for it.
 */
export type SettleWait =
  | 'gone'
  | 'unreadable'
  | 'at_work'
  | 'asks'
  | 'plan'
  | 'queued'
  | 'helpers'
  | 'pull_request';

export type SettleCheck = { ok: true; state: T3ThreadState; body: unknown } | { ok: false; wait: SettleWait };

/** What the agent hears when its settle has to wait, in words it acts on. */
export const SETTLE_WAIT_WORDS: Record<SettleWait, string> = {
  gone: 'T3 Code doesn’t have that thread any more, so there is nothing to settle.',
  unreadable:
    'T3 Code couldn’t be asked about that thread just now, so it isn’t settled: settling blind could stop work it still runs. Try again later.',
  at_work: 'That thread is still at work in T3 Code. Settle it once its job is finished.',
  asks: 'That thread waits for an answer or a permission in T3 Code. Leave it open until it is answered.',
  plan: 'That thread’s plan waits for the person’s go-ahead. Leave it open until they answer.',
  queued: 'That thread has a message waiting for its next turn. Settle it once that turn is over.',
  helpers:
    'That thread still waits for its helpers or a command it started. Settle it once its job is finished.',
  pull_request:
    'T3 Code still watches a pull request for that thread. Settle it once the pull request is merged or closed.',
};

/** Whether a read shows a thread's newest items: its last item is among them, or the thread has none. Pure. */
export function readsTail(body: unknown, items: number): boolean {
  if (items <= 0) return true;
  return list(rec(body).items).some((i) => rec(i).position === items - 1);
}

/**
 * The thread's state and its newest items. One read when T3 Code answers a read without a position with the newest
 * items (it does from 0.1.17); an older T3 Code answers with the first ones, so the newest are read from the item count.
 */
export async function readTail(
  read: (args: Record<string, unknown>) => Promise<unknown>,
  threadId: string,
): Promise<unknown> {
  const first = await read(stateArgs(threadId, 0));
  const items = threadStateOf(first)?.items ?? 0;
  return readsTail(first, items) ? first : read(stateArgs(threadId, items));
}

/** `readTail` through the connection. */
export const readThreadTail = (services: Services, connection: CatalogConnectionRow, threadId: string) =>
  readTail((args) => callT3(services, connection, 't3_thread_read', args), threadId);

/** A read's items, oldest first by position; one without a position counts as the newest. */
function byPosition(read: unknown): Record<string, unknown>[] {
  const at = (i: Record<string, unknown>) =>
    typeof i.position === 'number' ? i.position : Number.POSITIVE_INFINITY;
  return list(rec(read).items)
    .map(rec)
    .sort((a, b) => (at(a) > at(b) ? 1 : at(a) < at(b) ? -1 : 0));
}

/** The items after the last message sent to the thread (by the person or an agent): what its latest turn did. */
function latestTurn(read: unknown): Record<string, unknown>[] {
  const items = byPosition(read);
  return items.slice(items.findLastIndex((i) => str(i.type) === 'user_message') + 1);
}

/** Whether T3 Code's own proposed plan came after the last message sent to the thread: it waits for the go-ahead. Pure. */
export function proposedPlanAtEnd(read: unknown): boolean {
  return latestTurn(read).some((i) => str(i.type) === 'proposed_plan');
}

/** A plan at a thread's end, none, or a last answer cut off before its end (where its rest goes on). */
export type PlanAtEnd =
  | { kind: 'plan' }
  | { kind: 'none' }
  | { kind: 'cut'; itemId: string | null; text: string; more: number | null };

/**
 * Whether a read of the thread's messages ends with a plan waiting for the person's go-ahead: T3 Code's own proposed
 * plan, or a last answer ending with Whombat's go-ahead marker, after the last message sent to it. `cut`: that answer
 * was cut off, so its end, where the marker would be, is still to be read (`cutAnswerWaits`). Pure.
 */
export function planAtEnd(messages: unknown): PlanAtEnd {
  const turn = latestTurn(messages);
  if (turn.some((i) => str(i.type) === 'proposed_plan')) return { kind: 'plan' };
  const last = turn.filter((i) => str(i.type) === 'assistant_message' && str(i.text)?.trim()).at(-1);
  if (!last) return { kind: 'none' };
  const text = rawText(last);
  if (last.textTruncated === true)
    return { kind: 'cut', itemId: str(last.itemId), text, more: answerPartOf(last).more };
  return isPlanWait(text) ? { kind: 'plan' } : { kind: 'none' };
}

/** An item's text as T3 Code sent it: a page of a cut-off message keeps the line break it starts or ends with. */
const rawText = (item: Record<string, unknown>) => (typeof item.text === 'string' ? item.text : '');

/**
 * Whether a cut-off last answer ends with the go-ahead marker: its rest is read on to its end, keeping only its last
 * lines. Null when its end can't be read (nowhere to read on from, the rest missing, or longer than the reads allow):
 * the settle then waits, as for a thread that can't be read.
 */
export async function cutAnswerWaits(
  read: (args: Record<string, unknown>) => Promise<unknown>,
  threadId: string,
  cut: Extract<PlanAtEnd, { kind: 'cut' }>,
): Promise<boolean | null> {
  const itemId = cut.itemId;
  if (!itemId || cut.more === null) return null;
  let end = cut.text.slice(-ANSWER_END_KEPT);
  let offset = cut.more;
  for (let page = 0; page < ANSWER_REST_PAGES; page++) {
    const item = list(rec(await read(answerRestArgs(threadId, itemId, offset))).items)
      .map(rec)
      .find((i) => str(i.itemId) === itemId);
    if (!item) return null;
    const rest = answerPartOf(item);
    end = (end + rawText(item)).slice(-ANSWER_END_KEPT);
    if (item.textTruncated !== true) return isPlanWait(end);
    if (rest.more === null || rest.more <= offset) return null;
    offset = rest.more;
  }
  return null;
}

/**
 * Whether a thread may be settled now, read live from T3 Code: nothing at work, nothing it waits for, no plan waiting for
 * the person, no queued message, no helpers or commands still running, no pull request watched. Fails closed: when T3
 * Code can't be asked, or answers with something Whombat can't read, the settle waits. `tail`: a read of the thread the
 * caller just made, used when it shows the thread's newest items.
 */
export async function settleCheck(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  opts: { tail?: unknown } = {},
): Promise<SettleCheck> {
  const no = (wait: SettleWait): SettleCheck => ({ ok: false, wait });
  const call = (tool: string, args: Record<string, unknown>) => callT3(services, connection, tool, args);
  try {
    if (await planWaiting(services, connection, threadId)) return no('plan');
    const given = opts.tail !== undefined ? threadStateOf(opts.tail) : null;
    const body =
      given && readsTail(opts.tail, given.items)
        ? opts.tail
        : await readThreadTail(services, connection, threadId);
    const state = threadStateOf(body);
    if (!state) return no('unreadable');
    if (state.activeRunId !== null || AT_WORK.includes(state.status)) return no('at_work');
    if (state.activity.pending > 0 || state.activity.asks || state.activity.approval) return no('asks');
    if (proposedPlanAtEnd(body)) return no('plan');
    const plan = planAtEnd(
      await call('t3_thread_read', answerArgs(threadId, state.items, LAST_MESSAGE_CHARS)),
    );
    const waits =
      plan.kind === 'cut'
        ? await cutAnswerWaits((args) => call('t3_thread_read', args), threadId, plan)
        : plan.kind === 'plan';
    // An answer whose end can't be read might end waiting for the go-ahead: settling it would drop the plan.
    if (waits === null) return no('unreadable');
    if (waits) return no('plan');
    if (list(rec(await call('t3_queue', { action: 'list', threadId })).items).length) return no('queued');
    const wait = await call('t3_thread_wait', {
      threadId,
      timeoutMs: PROBE_MS,
      untilDelegatedWorkSettled: true,
    });
    if (waitOf(wait).timedOut) return no('helpers');
    if (watchedPullRequestsOf(await call('list_thread_pull_requests', { threadId })).length)
      return no('pull_request');
    return { ok: true, state, body };
  } catch (err) {
    if (err instanceof T3Failure && /not_found/i.test(err.code)) return no('gone');
    services.log.debug(
      { err: err instanceof Error ? err.message : String(err), connectionId: connection.id },
      't3code: a thread to settle could not be read',
    );
    return no('unreadable');
  }
}

/**
 * Why the agent's `t3_thread_organize` settle of a thread must wait, in words it acts on; null when it may go ahead (or
 * the call is no settle). Settling a thread still at work would stop that work, and a thread T3 Code can't show now
 * isn't settled blind.
 */
export async function settleRefusal(
  services: Services,
  connection: CatalogConnectionRow,
  args: Record<string, unknown>,
): Promise<string | null> {
  if (args.action !== 'settle') return null;
  if (typeof args.threadId !== 'string' || !args.threadId)
    return 'Name the thread to settle (threadId): Whombat settles only a thread it can check first.';
  const check = await settleCheck(services, connection, args.threadId);
  return check.ok ? null : SETTLE_WAIT_WORDS[check.wait];
}

/**
 * Marks a watched thread to be settled once it has been quiet since `now` (`progress.settle`). Whatever else the watch's
 * progress holds stays. False when Whombat doesn't watch the thread.
 */
export async function settleLater(
  db: Db | Tx,
  connectionId: string,
  threadId: string,
  now: Date,
): Promise<boolean> {
  const at = now.toISOString();
  const rows = await dbWrite(db, (w) =>
    w
      .update(t3Watches)
      .set({
        progress: sql`jsonb_set(coalesce(${t3Watches.progress}, '{}'::jsonb), '{settle}', ${JSON.stringify({ from: at, at })}::jsonb)`,
      })
      .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)))
      .returning({ threadId: t3Watches.threadId }),
  );
  return rows.length > 0;
}
