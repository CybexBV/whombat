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
  answerArgs,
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

/**
 * Whether the thread's newest message is a plan that waits for the person's go-ahead: T3 Code's own proposed plan as
 * its last item, or a last answer that ends with Whombat's go-ahead marker. Pure.
 */
export function planAtEnd(messages: unknown, items: number): boolean {
  const read = list(rec(messages).items).map(rec);
  const last = read.at(-1);
  if (!last) return false;
  if (str(last.type) === 'proposed_plan' && (items <= 0 || last.position === items - 1)) return true;
  return str(last.type) === 'assistant_message' && last.textTruncated !== true && isPlanWait(str(last.text));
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
    if (
      planAtEnd(
        await call('t3_thread_read', answerArgs(threadId, state.items, LAST_MESSAGE_CHARS)),
        state.items,
      )
    )
      return no('plan');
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
