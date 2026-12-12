/**
 * A job of the agent's tells the agent what happened privately. An event handed over twice wakes it once.
 * Only work for a person may wake the agent, in the thread and with the limits of the turn that started it.
 */
import { createHash } from 'node:crypto';
import {
  type DispatchContext,
  type Message,
  NOTIFY_PER_HOUR_MAX,
  NOTIFY_TEXT_MAX,
  NOTIFY_TURN_MAX_AGE_DAYS,
} from '@whombat/core';
import { and, count, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import { dispatches, messages, principals, runs } from '../db/schema/index';
import { wakeQuietly } from '../domain/wake';
import { forbidden } from '../lib/errors';
import type { Services } from '../services';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** Why a notify isn't taken (logged, never shown: the job printed “Sent” already). */
export const NOTIFY_REFUSALS = {
  unknown_turn: 'it names no turn of this Whombat',
  other_agent: 'it names another agent’s turn',
  too_old: `its turn is older than ${NOTIFY_TURN_MAX_AGE_DAYS} days`,
  too_many: `the agent was woken by ${NOTIFY_PER_HOUR_MAX} notifies in the last hour`,
  empty: 'it says nothing',
  gone: 'the agent can’t be woken there any more',
  outside: 'it names an outsiders’ turn',
} as const;
export type NotifyRefusal = keyof typeof NOTIFY_REFUSALS;

export type NotifyOutcome =
  | { outcome: 'woken'; dispatchId: string; created: boolean }
  | { outcome: 'duplicate'; dispatchId: string }
  | { outcome: 'refused'; reason: NotifyRefusal };

const CLIENT_PREFIX = 'notify:';

/** Keep the same event key as older releases so redelivery after an update is harmless. */
export function notifyClientId(fromDispatchId: string, eventId: string): string {
  return `${CLIENT_PREFIX}${fromDispatchId}:${createHash('sha256').update(eventId).digest('hex').slice(0, 12)}`;
}

/** The turn that started the job, from a post's client id; null for any other message. */
export function notifyOrigin(clientId: string | null | undefined): string | null {
  return /^notify:([A-Za-z0-9_-]{1,48}):[0-9a-f]{12}$/.exec(clientId ?? '')?.[1] ?? null;
}

/** At most `max` UTF-16 units, never half a character. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

type Notice = NonNullable<typeof dispatches.$inferSelect.jobNotices>;

/** Also understand turns queued by releases that stored the job's words as a message. */
export function notifyContextOf(
  row: { trigger: string; jobNotices?: Notice | null },
  trigger: Pick<Message, 'text' | 'clientId'> | null,
): NonNullable<DispatchContext['notify']> | null {
  if (row.jobNotices && (row.trigger === 'notify' || row.trigger === 'retry')) {
    const { text, fromDispatchId } = row.jobNotices;
    return { text, fromDispatchId };
  }
  if (row.trigger !== 'notify' || !trigger) return null;
  const fromDispatchId = notifyOrigin(trigger.clientId);
  return fromDispatchId ? { text: cut(trigger.text, NOTIFY_TEXT_MAX), fromDispatchId } : null;
}

async function liveRun(tx: Tx, runId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.id, runId), eq(runs.status, 'live')));
  return row?.id ?? null;
}

/** Wake the agent in the original thread (run by the pipeline as the agent). */
export const wakeFromJob = defineCommand({
  name: 'agent.job_notify',
  schema: z.object({
    fromDispatchId: z.string().min(1).max(80),
    eventId: z.string().min(1).max(40),
    text: z.string().max(16_000),
  }),
  async apply(tx, ctx, input): Promise<NotifyOutcome> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the agent’s own jobs wake it.');
    const agentId = ctx.actor.id;
    const refused = (reason: NotifyRefusal): NotifyOutcome => ({ outcome: 'refused', reason });
    const [origin] = await tx.select().from(dispatches).where(eq(dispatches.id, input.fromDispatchId));
    if (!origin || origin.burrowId !== ctx.burrow.id) return refused('unknown_turn');
    // The runner names the agent; the turn is whatever the job's environment said (RA-DK12).
    if (origin.agentId !== agentId) return refused('other_agent');
    // Only the person's own work wakes the agent: a job of an outsiders' turn stays quiet (OP-17).
    if (!origin.onBehalfOfAccountId) return refused('outside');
    if (ctx.now.getTime() - origin.createdAt.getTime() > NOTIFY_TURN_MAX_AGE_DAYS * DAY)
      return refused('too_old');
    const text = input.text.trim();
    if (!text) return refused('empty');
    // Taken already (the runner handed it over again: it didn't hear the answer).
    const clientId = notifyClientId(origin.id, input.eventId);
    const [taken] = await tx
      .select({ id: dispatches.id })
      .from(dispatches)
      .leftJoin(messages, eq(messages.id, dispatches.messageId))
      .where(
        and(
          eq(dispatches.agentId, agentId),
          eq(dispatches.conversationId, origin.conversationId),
          eq(dispatches.trigger, 'notify'),
          sql`(${dispatches.jobNotices} @> ${JSON.stringify({ eventIds: [clientId] })}::jsonb OR ${messages.clientId} = ${clientId})`,
        ),
      )
      .limit(1);
    if (taken) return { outcome: 'duplicate', dispatchId: taken.id };
    // Enforce the hourly limit across all of this agent’s jobs.
    const [recent] = await tx
      .select({ n: count() })
      .from(dispatches)
      .where(
        and(
          eq(dispatches.agentId, agentId),
          eq(dispatches.trigger, 'notify'),
          gte(dispatches.createdAt, new Date(ctx.now.getTime() - HOUR)),
        ),
      );
    if ((recent?.n ?? 0) >= NOTIFY_PER_HOUR_MAX) return refused('too_many');
    const runId = origin.mode === 'run' && origin.runId ? await liveRun(tx, origin.runId) : null;
    const words = cut(text, NOTIFY_TEXT_MAX);
    // Only the same originating turn can share a wake. Lock it against a claim while appending.
    const [waiting] = await tx
      .select({ id: dispatches.id, notices: dispatches.jobNotices })
      .from(dispatches)
      .where(
        and(
          eq(dispatches.agentId, agentId),
          eq(dispatches.trigger, 'notify'),
          eq(dispatches.state, 'queued'),
          isNull(dispatches.requeuedFor),
          runId ? eq(dispatches.runId, runId) : isNull(dispatches.runId),
          sql`${dispatches.jobNotices} ->> 'fromDispatchId' = ${origin.id}`,
        ),
      )
      .orderBy(desc(dispatches.createdAt))
      .limit(1)
      .for('update');
    if (waiting?.notices) {
      const joined = `${waiting.notices.text}\n${words}`;
      // If the two won't fit, give the next result a turn of its own.
      if (joined.length <= NOTIFY_TEXT_MAX) {
        const jobNotices = {
          ...waiting.notices,
          text: joined,
          eventIds: [...waiting.notices.eventIds, clientId],
        };
        await tx.update(dispatches).set({ jobNotices }).where(eq(dispatches.id, waiting.id));
        return { outcome: 'woken', dispatchId: waiting.id, created: false };
      }
    }
    const woken = await wakeQuietly(ctx, {
      agentId,
      conversationId: origin.conversationId,
      threadRootId: origin.threadRootId,
      person: origin.onBehalfOfAccountId,
      trigger: 'notify',
      own: true,
      coalesce: false,
      runId,
      jobNotices: { fromDispatchId: origin.id, eventIds: [clientId], text: words },
      // A job a capped turn started wakes a capped turn, for the same asker.
      asked: { askedById: origin.askedById, capped: origin.capped },
    });
    if (!woken) return refused('gone');
    return { outcome: 'woken', dispatchId: woken.dispatchId, created: woken.created };
  },
});

type Log = Pick<Services['log'], 'info' | 'warn'>;

/** A job's `whombat notify` as the runner hands it over (`runner.notify`). */
export interface JobNotify {
  /** The turn that started the job (`WHOMBAT_TURN` in its environment). */
  fromDispatchId: string;
  /** The event's own id: the same one twice is taken once. */
  eventId: string;
  text: string;
}

/** One job's notify (RA-31): it wakes the agent of the turn it names, or is refused. Never throws. */
export async function takeJobNotify(
  services: Services,
  notify: JobNotify,
  log: Log = services.log,
): Promise<NotifyOutcome | null> {
  // Never the text in a log: anything a job printed may be in it.
  const where = { turn: notify.fromDispatchId, event: notify.eventId };
  const [origin] = await services.db
    .select({ agentId: dispatches.agentId, burrowId: dispatches.burrowId })
    .from(dispatches)
    .where(eq(dispatches.id, notify.fromDispatchId));
  const [agent] = origin
    ? await services.db
        .select({ id: principals.id, burrowId: principals.burrowId, kind: principals.kind })
        .from(principals)
        .where(eq(principals.id, origin.agentId))
    : [];
  if (!origin || agent?.kind !== 'agent') {
    log.info(where, `a notify wasn’t taken: ${NOTIFY_REFUSALS.unknown_turn}`);
    return { outcome: 'refused', reason: 'unknown_turn' };
  }
  try {
    const res = await services.pipeline.commit(
      wakeFromJob,
      { fromDispatchId: notify.fromDispatchId, eventId: notify.eventId, text: notify.text },
      { burrowId: agent.burrowId, actorId: agent.id },
    );
    if (res.status !== 'ok') {
      log.warn({ ...where, status: res.status }, 'a notify wasn’t taken');
      return null;
    }
    const out = res.result;
    if (out.outcome === 'refused') log.info(where, `a notify wasn’t taken: ${NOTIFY_REFUSALS[out.reason]}`);
    else if (out.outcome === 'woken')
      log.info({ ...where, dispatchId: out.dispatchId }, 'a background job woke its agent');
    return out;
  } catch (err) {
    log.warn({ ...where, err: err instanceof Error ? err.message : String(err) }, 'a notify wasn’t taken');
    return null;
  }
}
