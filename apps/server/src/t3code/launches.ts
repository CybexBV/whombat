/**
 * The agent's launches of T3 Code threads (docs/decisions/factory.md): each launch and message carries a deterministic
 * `clientRequestId` so a retried turn or call hits the thread T3 Code already started instead of making a second one.
 * Launches are recorded before the call goes out, marked answered once T3 Code returns the thread, and told to the
 * person once if the turn finishes without an answer.
 */
import { createHash } from 'node:crypto';
import {
  canonicalJson,
  type DispatchState,
  isTurnLive,
  JOB_REPORT_AGAIN,
  JOB_REPORT_MARK,
} from '@whombat/core';
import { and, asc, eq, isNull, lt, notInArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { CallResult } from '../connections/call';
import { CONNECTION_WITHHELD_TEXT } from '../connections/http';
import { catalogConnections, dispatches, type T3LaunchRow, t3Launches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { postMessage } from '../domain/messages';
import { tServer } from '../i18n/catalog';
import { accountLocale, burrowLocale } from '../i18n/locale';
import { forbidden, notFound } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import { loadPrincipalRow, shortName } from '../read/principals';
import type { DispatchRow } from '../runtime/context';
import type { Services } from '../services';
import { launchOfThread, PICTURES_MARK, pictureLinkLines } from './pictures';
import { pictureWays } from './ways';

/** T3 Code tools whose agent calls carry a Whombat-owned `clientRequestId`. */
export type T3IdempotentTool = 't3_thread_launch' | 't3_thread_send';

/** How long an unanswered launch waits before telling the person (once its turn is over). */
export const LAUNCH_UNANSWERED_MS = 15 * 60_000;

/** How long launch records stay in the table before housekeeping deletes them. */
export const LAUNCH_KEEP_MS = 7 * 86_400_000;

/** Growing waits before retrying a watch-arm or launch-answered commit (about 200 ms, 1 s, 3 s). */
export const ARM_RETRY_WAITS_MS = [200, 1000, 3000] as const;

/** At most this many unanswered launches are told in one watcher pass. */
const LAUNCH_SWEEP_PER_PASS = 20;

/** How many dispatch attempts are kept in memory for per-target call ordinals. */
const LAUNCH_ORDINAL_TURNS = 500;

const MAX_TITLE = 160;
const Id = z.string().min(1).max(64);
const RequestId = z.string().min(1).max(120);
const ThreadId = z.string().min(1).max(300);

/** Shown to the agent when a retried unanswered launch crosses a renewed T3 Code sign-in. */
export const RENEWED_SIGNIN_REFUSAL =
  'This job may already have started in T3 Code before its sign-in was renewed. Look for it with t3_thread_list; if it isn’t there, start it again.';

/** Whether `tool` gets a Whombat-generated `clientRequestId` when called by the agent. */
export function isT3IdempotentTool(tool: string): tool is T3IdempotentTool {
  return tool === 't3_thread_launch' || tool === 't3_thread_send';
}

/** What target a launch or send addresses, for scoping its per-attempt ordinal and request id. Pure. */
export function t3RequestTarget(tool: T3IdempotentTool, args: Readonly<Record<string, unknown>>): string {
  if (tool === 't3_thread_launch') {
    const projectId = typeof args.projectId === 'string' ? args.projectId.trim() : '';
    return projectId || 'scratch';
  }
  return typeof args.threadId === 'string' ? args.threadId.trim() : '';
}

/**
 * Deterministic `clientRequestId` for one agent call to T3 Code: `wb-` + the first 40 hex chars of sha256 over the
 * burrow, the first turn of the retry chain, tool, target and the call's place in its claim. A retried turn makes the
 * same calls in the same order, so it sends the same ids and T3 Code returns the thread it already started. Pure.
 */
export function t3ClientRequestId(input: {
  burrowId: string;
  dispatchId: string;
  tool: T3IdempotentTool;
  target: string;
  ordinal: number;
}): string {
  const hash = createHash('sha256')
    .update(`${input.burrowId}\0${input.dispatchId}\0${input.tool}\0${input.target}\0${input.ordinal}`)
    .digest('hex')
    .slice(0, 40);
  return `wb-${hash}`;
}

/**
 * Call counts in memory, keyed by dispatch id + claim time: each claim of a turn counts from 1 again and reproduces
 * the same request ids, also after a restart, which clears them.
 */
const attemptOrdinals = new Map<string, Map<string, number>>();

const attemptKey = (dispatchId: string, attempt: number) => `${dispatchId}\0${attempt}`;
const targetKey = (tool: T3IdempotentTool, target: string) => `${tool}\0${target}`;

function takeOrdinal(dispatchId: string, attempt: number, tool: T3IdempotentTool, target: string): number {
  const key = attemptKey(dispatchId, attempt);
  const counts = attemptOrdinals.get(key) ?? new Map<string, number>();
  // Move to the newest slot before capping, matching LRU eviction in `follow.ts`.
  attemptOrdinals.delete(key);
  attemptOrdinals.set(key, counts);
  if (attemptOrdinals.size > LAUNCH_ORDINAL_TURNS)
    attemptOrdinals.delete(attemptOrdinals.keys().next().value as string);
  const tk = targetKey(tool, target);
  const next = (counts.get(tk) ?? 0) + 1;
  counts.set(tk, next);
  return next;
}

/** Rolls back the ordinal when a launch was refused before going out, so the next try hits the same row. */
function releaseOrdinalIfLatest(
  dispatchId: string,
  attempt: number,
  tool: T3IdempotentTool,
  target: string,
  ordinal: number,
): void {
  const counts = attemptOrdinals.get(attemptKey(dispatchId, attempt));
  if (!counts) return;
  const tk = targetKey(tool, target);
  if (counts.get(tk) !== ordinal) return;
  if (ordinal <= 1) counts.delete(tk);
  else counts.set(tk, ordinal - 1);
}

/** Clears the in-memory per-attempt counters (used in tests to simulate a server restart). */
export function resetLaunchOrdinals(): void {
  attemptOrdinals.clear();
}

/** How far a retry chain is followed back to its first turn. */
const RETRY_CHAIN_MAX = 10;

/**
 * The turn a call belongs to, for its request id: when it was claimed (each claim counts its calls anew), and the first
 * turn of its retry chain. “Try again” and the requeue after a usage limit are new turns that carry the failed one on
 * (`retry_of_id`); hashing the first one gives their calls that turn's ids, so T3 Code returns the thread it started.
 */
async function turnOfCall(
  services: Services,
  dispatchId: string,
): Promise<{ firstId: string; claimedAt: number | null }> {
  const [row] = await services.db
    .select({ claimedAt: dispatches.claimedAt, retryOfId: dispatches.retryOfId })
    .from(dispatches)
    .where(eq(dispatches.id, dispatchId));
  let firstId = dispatchId;
  let previous = row?.retryOfId ?? null;
  for (let hops = 0; previous && hops < RETRY_CHAIN_MAX; hops++) {
    firstId = previous;
    const [earlier] = await services.db
      .select({ retryOfId: dispatches.retryOfId })
      .from(dispatches)
      .where(eq(dispatches.id, previous));
    previous = earlier?.retryOfId ?? null;
  }
  return { firstId, claimedAt: row?.claimedAt?.getTime() ?? null };
}

/**
 * Whether a failed launch call may succeed if sent once more right away with the same `clientRequestId`: T3 Code was
 * unreachable, timed out, or answered with a 5xx / transient service failure. Permanent refusals (4xx, reauth,
 * withheld secrets, oversized answers) are not retried. Pure.
 */
export function retryableLaunchFailure(result: CallResult): boolean {
  if (result.kind !== 'failed') return false;
  if (result.reason === 'unreachable' || result.reason === 'timeout') return true;
  if (result.reason !== 'service_error') return false;
  if (result.message === CONNECTION_WITHHELD_TEXT || result.message === 'Its answer was too large.')
    return false;
  const status = /\b([1-5]\d{2})\b/.exec(result.message)?.[1];
  return status !== undefined ? status.startsWith('5') : true;
}

/**
 * Runs a commit up to `waits.length` extra times with growing waits before rethrowing, so a brief database hiccup
 * doesn't leave a started T3 Code job unwatched or its launch row unanswered.
 */
export async function retryCommit<T>(
  run: () => Promise<T>,
  waits: readonly number[] = ARM_RETRY_WAITS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  let last: unknown;
  for (let i = 0; ; i++) {
    try {
      return await run();
    } catch (err) {
      last = err;
      const wait = waits[i];
      if (wait === undefined) throw last;
      await sleep(wait);
    }
  }
}

/**
 * Whether an unanswered launch should tell the person now: no answer yet, not told yet, sent more than
 * `LAUNCH_UNANSWERED_MS` ago, and its turn is over (or no longer in `dispatches`). Pure.
 */
export function launchDueToTell(
  launch: Pick<T3LaunchRow, 'answeredAt' | 'toldAt' | 'sentAt'>,
  dispatchState: DispatchState | null,
  now: Date,
): boolean {
  if (launch.answeredAt !== null || launch.toldAt !== null) return false;
  if (now.getTime() - launch.sentAt.getTime() <= LAUNCH_UNANSWERED_MS) return false;
  return dispatchState === null || !isTurnLive(dispatchState);
}

/**
 * Records a launch before it goes out to T3 Code, checking whether this `(connectionId, requestId)` was already sent.
 * If an unanswered row exists from an older sign-in (`credentialVersion`), refuses to send blind and updates the row's
 * version so the next try goes out after the agent checks T3 Code.
 */
export const launchSent = defineCommand({
  name: 't3code.launch_sent',
  schema: z.object({
    connectionId: Id,
    requestId: RequestId,
    requestHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    dispatchId: Id,
    conversationId: Id,
    threadRootId: Id.nullable(),
    personId: Id.nullable(),
    title: z.string().min(1).max(MAX_TITLE),
  }),
  async apply(
    tx,
    ctx,
    input,
  ): Promise<{ status: 'proceed'; retryId?: string } | { status: 'renewed'; message: string }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the agent hands work to T3 Code.');
    const [connection] = await tx
      .select({ id: catalogConnections.id, credentialVersion: catalogConnections.credentialVersion })
      .from(catalogConnections)
      .where(
        and(
          eq(catalogConnections.id, input.connectionId),
          eq(catalogConnections.burrowId, ctx.burrow.id),
          eq(catalogConnections.catalogId, 't3code'),
        ),
      );
    if (!connection) throw notFound('Connection');
    const conversation = await loadConversationRow(tx, input.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) throw notFound('Conversation');
    const [existing] = await tx
      .select()
      .from(t3Launches)
      .where(and(eq(t3Launches.connectionId, connection.id), eq(t3Launches.requestId, input.requestId)))
      .for('update');
    if (existing) {
      // Answered already, or still on the same sign-in: T3 Code dedupes by `clientRequestId`.
      if (existing.answeredAt !== null || existing.credentialVersion === connection.credentialVersion)
        return { status: 'proceed' };
      // Sign-in was renewed since an unanswered launch: T3 Code no longer knows the id. Refuse this try and move the
      // row to the current credential version so the agent's next try goes out once it checks `t3_thread_list`.
      await tx
        .update(t3Launches)
        .set({ credentialVersion: connection.credentialVersion })
        .where(and(eq(t3Launches.connectionId, connection.id), eq(t3Launches.requestId, input.requestId)));
      return { status: 'renewed', message: RENEWED_SIGNIN_REFUSAL };
    }
    // A lost response can make the agent repeat the same launch within one turn. Use
    // the original id so T3 Code returns its existing thread and there is only one receipt.
    if (input.requestHash) {
      const [pending] = await tx
        .select({ id: t3Launches.requestId })
        .from(t3Launches)
        .where(
          and(
            eq(t3Launches.burrowId, ctx.burrow.id),
            eq(t3Launches.agentId, ctx.actor.id),
            eq(t3Launches.connectionId, connection.id),
            eq(t3Launches.credentialVersion, connection.credentialVersion),
            eq(t3Launches.dispatchId, input.dispatchId),
            eq(t3Launches.requestHash, input.requestHash),
            isNull(t3Launches.answeredAt),
            isNull(t3Launches.toldAt),
          ),
        )
        .limit(1);
      if (pending) return { status: 'proceed', retryId: pending.id };
    }
    await tx.insert(t3Launches).values({
      burrowId: ctx.burrow.id,
      connectionId: connection.id,
      requestId: input.requestId,
      requestHash: input.requestHash,
      dispatchId: input.dispatchId,
      agentId: ctx.actor.id,
      conversationId: conversation.id,
      threadRootId: input.threadRootId,
      personId: input.personId,
      title: input.title,
      credentialVersion: connection.credentialVersion,
      sentAt: ctx.now,
    });
    return { status: 'proceed' };
  },
});

/**
 * Marks a recorded launch answered once T3 Code returns the thread it started, or refused it (no thread): either way
 * it is no launch that may not have started.
 */
export const launchAnswered = defineCommand({
  name: 't3code.launch_answered',
  schema: z.object({
    connectionId: Id,
    requestId: RequestId,
    threadId: ThreadId.nullable(),
  }),
  async apply(tx, ctx, input): Promise<{ answered: boolean }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the agent hands work to T3 Code.');
    const rows = await tx
      .update(t3Launches)
      .set({ threadId: input.threadId, answeredAt: ctx.now })
      .where(
        and(
          eq(t3Launches.burrowId, ctx.burrow.id),
          eq(t3Launches.connectionId, input.connectionId),
          eq(t3Launches.requestId, input.requestId),
          isNull(t3Launches.answeredAt),
        ),
      )
      .returning({ requestId: t3Launches.requestId });
    return { answered: rows.length > 0 };
  },
});

/**
 * Tells the person once that a launch never had an answer from T3 Code, posting as the agent in the conversation and
 * thread it came from and mentioning the person so a room set to Mentions still notifies them.
 */
export const launchTold = defineCommand({
  name: 't3code.launch_told',
  schema: z.object({
    connectionId: Id,
    requestId: RequestId,
  }),
  async apply(tx, ctx, input): Promise<{ posted: string | null }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the agent posts its own launch notices.');
    const [row] = await tx
      .select()
      .from(t3Launches)
      .where(
        and(
          eq(t3Launches.burrowId, ctx.burrow.id),
          eq(t3Launches.connectionId, input.connectionId),
          eq(t3Launches.requestId, input.requestId),
          eq(t3Launches.agentId, ctx.actor.id),
        ),
      )
      .for('update');
    if (!row || row.answeredAt !== null || row.toldAt !== null) return { posted: null };
    const [dispatch] = await tx
      .select({ state: dispatches.state })
      .from(dispatches)
      .where(eq(dispatches.id, row.dispatchId));
    if (!launchDueToTell(row, dispatch?.state ?? null, ctx.now)) return { posted: null };
    await tx
      .update(t3Launches)
      .set({ toldAt: ctx.now })
      .where(and(eq(t3Launches.connectionId, row.connectionId), eq(t3Launches.requestId, row.requestId)));
    const conversation = await loadConversationRow(tx, row.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) return { posted: null };
    // Post in the thread the launch came from while it is there; else at the top of the conversation.
    const root = row.threadRootId ? await loadMessageRow(tx, row.threadRootId) : undefined;
    const threadRootId = root && root.conversationId === conversation.id ? root.id : null;
    const personRow = row.personId ? await loadPrincipalRow(tx, row.personId) : undefined;
    const person =
      personRow &&
      personRow.burrowId === ctx.burrow.id &&
      personRow.kind === 'person' &&
      !personRow.memberRemovedAt
        ? personRow
        : null;
    const locale = person?.accountId
      ? await accountLocale(ctx.services, person.accountId).catch(() =>
          burrowLocale(ctx.services, ctx.burrow.id),
        )
      : await burrowLocale(ctx.services, ctx.burrow.id);
    const notice = tServer(locale, 'chat.t3LaunchUnanswered', { title: row.title });
    const prefix = conversation.kind === 'channel' && person ? `@${shortName(person)} ` : '';
    const posted = await postMessage(ctx, {
      conversation,
      text: `${prefix}${notice}`,
      threadRootId,
      mentions: person ? [person.id] : [],
      // News for the person, not a request for the agent.
      dispatch: false,
    });
    return { posted: posted.id };
  },
});

export const T3_LAUNCH_COMMANDS = [launchSent, launchAnswered, launchTold];

/**
 * Prepares an agent's T3 Code `t3_thread_launch` or `t3_thread_send` call right before execution: stamps Whombat's
 * `clientRequestId` (replacing any the agent passed) and, for launches, writes the launch record through the commit
 * pipeline. Returns `{ ok: false, message }` when an unanswered launch crosses a renewed sign-in.
 */
export async function prepareT3Call(
  services: Services,
  call: {
    burrowId: string;
    agentId: string;
    connectionId: string;
    /** T3 Code's address: the picture link names the box's address nearest to it. */
    baseUrl: string;
    dispatch: Pick<DispatchRow, 'id' | 'conversationId' | 'threadRootId'> & { attempts?: number };
    personId: string | null;
    tool: string;
    args: Record<string, unknown>;
  },
): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; message: string }> {
  if (!isT3IdempotentTool(call.tool)) return { ok: true, args: call.args };
  const turn = await turnOfCall(services, call.dispatch.id);
  // Counted per claim: a requeued turn may get its attempt number back, but every claim has a time of its own.
  const attempt = turn.claimedAt ?? call.dispatch.attempts ?? 0;
  const target = t3RequestTarget(call.tool, call.args);
  const ordinal = takeOrdinal(call.dispatch.id, attempt, call.tool, target);
  const requestId = t3ClientRequestId({
    burrowId: call.burrowId,
    dispatchId: turn.firstId,
    tool: call.tool,
    target,
    ordinal,
  });
  const args: Record<string, unknown> = { ...call.args, clientRequestId: requestId };
  if (call.tool !== 't3_thread_launch') {
    // More work for a thread that reports to the person: its picture link again, as its first message may be long ago.
    const launched =
      typeof args.message === 'string' && args.message.includes(JOB_REPORT_AGAIN)
        ? await launchOfThread(services.db, call.connectionId, target)
        : null;
    return { ok: true, args: launched ? withPictureLink(services, call.baseUrl, args, launched) : args };
  }
  const rawTitle = typeof args.title === 'string' ? args.title.trim() : '';
  const title = (rawTitle || 'A T3 Code thread').slice(0, MAX_TITLE);
  let res: Awaited<ReturnType<typeof services.pipeline.commit<typeof launchSent.schema, unknown>>>;
  try {
    res = await services.pipeline.commit(
      launchSent,
      {
        connectionId: call.connectionId,
        requestId,
        requestHash: createHash('sha256')
          .update(canonicalJson({ ...args, clientRequestId: null }))
          .digest('hex'),
        dispatchId: call.dispatch.id,
        conversationId: call.dispatch.conversationId,
        threadRootId: call.dispatch.threadRootId ?? null,
        personId: call.personId,
        title,
      },
      { burrowId: call.burrowId, actorId: call.agentId },
    );
  } catch (err) {
    releaseOrdinalIfLatest(call.dispatch.id, attempt, call.tool, target, ordinal);
    throw err;
  }
  if (res.status === 'ok') {
    const outcome = res.result as
      | { status: 'proceed'; retryId?: string }
      | { status: 'renewed'; message: string };
    if (outcome.status === 'proceed' && outcome.retryId) args.clientRequestId = outcome.retryId;
    if (outcome.status === 'renewed') {
      releaseOrdinalIfLatest(call.dispatch.id, attempt, call.tool, target, ordinal);
      return { ok: false, message: outcome.message };
    }
  }
  // Added last: the link names the id the launch really carries, and the launch's own hash stays the agent's words.
  const reports = typeof args.message === 'string' && args.message.includes(JOB_REPORT_MARK);
  return {
    ok: true,
    args: reports ? withPictureLink(services, call.baseUrl, args, String(args.clientRequestId)) : args,
  };
}

/** The call with the launch's picture link in its message, when the box has an address T3 Code may reach. */
function withPictureLink(
  services: Services,
  t3Address: string,
  args: Record<string, unknown>,
  requestId: string,
): Record<string, unknown> {
  const message = String(args.message);
  const lines = pictureLinkLines(services, pictureWays(services, t3Address), requestId);
  if (!lines.length || message.includes(PICTURES_MARK)) return args;
  return { ...args, message: `${message.trimEnd()}\n\n${lines.join('\n')}` };
}

/**
 * Records that a launch got its thread back from T3 Code. Retried briefly so a database hiccup doesn't leave a live
 * job looking unanswered; never throws so the call's answer still reaches the agent and the watch still arms.
 */
export async function recordLaunchAnswered(
  services: Services,
  call: {
    burrowId: string;
    agentId: string;
    connectionId: string;
    requestId: string;
    /** Null: T3 Code refused the launch. */
    threadId: string | null;
  },
  waits: readonly number[] = ARM_RETRY_WAITS_MS,
  sleep?: (ms: number) => Promise<void>,
): Promise<void> {
  try {
    await retryCommit(
      () =>
        services.pipeline.commit(
          launchAnswered,
          {
            connectionId: call.connectionId,
            requestId: call.requestId,
            threadId: call.threadId,
          },
          { burrowId: call.burrowId, actorId: call.agentId },
        ),
      waits,
      sleep,
    );
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.name : 'error', connectionId: call.connectionId },
      't3 launch: could not mark a launch answered',
    );
  }
}

/** Marks a launch T3 Code refused for good as answered without a thread, so nobody is told it may not have started. */
export async function launchRefused(
  services: Services,
  call: { burrowId: string; agentId: string; connectionId: string },
  args: Record<string, unknown>,
): Promise<void> {
  if (typeof args.clientRequestId !== 'string' || !args.clientRequestId) return;
  await recordLaunchAnswered(services, { ...call, requestId: args.clientRequestId, threadId: null });
}

/**
 * Each watcher pass: deletes week-old launch records, then tells the person once about any launch that never had an
 * answer, was sent more than 15 minutes ago, and whose turn is over.
 */
export async function sweepLaunches(services: Services): Promise<void> {
  const { db } = services;
  const now = services.clock();
  // Plain bookkeeping delete for week-old records, matching how old watches are pruned.
  await dbWrite(db, (w) =>
    w.delete(t3Launches).where(lt(t3Launches.sentAt, new Date(now.getTime() - LAUNCH_KEEP_MS))),
  );
  const cutoff = new Date(now.getTime() - LAUNCH_UNANSWERED_MS);
  const rows = await db
    .select({
      launch: t3Launches,
      dispatchState: dispatches.state,
    })
    .from(t3Launches)
    .leftJoin(dispatches, eq(dispatches.id, t3Launches.dispatchId))
    .where(
      and(
        isNull(t3Launches.answeredAt),
        isNull(t3Launches.toldAt),
        lt(t3Launches.sentAt, cutoff),
        or(isNull(dispatches.state), notInArray(dispatches.state, ['queued', 'claimed', 'running'])),
      ),
    )
    .orderBy(asc(t3Launches.sentAt))
    .limit(LAUNCH_SWEEP_PER_PASS);
  for (const row of rows) {
    if (!launchDueToTell(row.launch, row.dispatchState, now)) continue;
    try {
      await services.pipeline.commit(
        launchTold,
        { connectionId: row.launch.connectionId, requestId: row.launch.requestId },
        { burrowId: row.launch.burrowId, actorId: row.launch.agentId },
      );
    } catch (err) {
      services.log.warn(
        {
          err: err instanceof Error ? err.message : String(err),
          connectionId: row.launch.connectionId,
          requestId: row.launch.requestId,
        },
        't3 launch: could not tell the person about an unanswered launch',
      );
    }
  }
}
