/**
 * The agent's own schedules, write side (docs/decisions/resourceful-agents.md RA-30, RA-DC12…RA-DC15; RA-DS34…RA-DS38):
 * the agent makes one (`schedule.create`, the MCP `schedule` tool) or cancels one it may see (`schedule.cancel`); people
 * pause, resume and remove one (`schedules.pause|resume|remove`, only the person it is for, one-agent.md OA-S13);
 * Whombat ends one (`endSchedule`: a one-off ran, a repeating one ran its 90 days, its person left). A recurring report
 * gets a thread of its own, made with it (`report` on create) or later (`schedule.report`), and has no 90 days; its
 * runs send their numbers (`schedule.record`), which Whombat draws as the chart on its card
 * (docs/decisions/report-threads.md). Every change is one
 * signed `schedule.*` event (System) carrying ids, `when` and status, never the prompt, and republishes the room card. A
 * paused schedule's queued turn is cancelled, and so is a stopped one's (cancelled, removed, its person left); one that
 * ran its course keeps the turn it queued last (RA-DS43).
 */
import {
  AgentScheduleId,
  DispatchId,
  describeScheduleWhen,
  mergeReportNumbers,
  messageTextFits,
  newId,
  nextScheduleRun,
  REPORT_RECORD_POINTS_MAX,
  type ReportNumbers,
  ReportPoint,
  ReportSeries,
  reportChartPage,
  reportMonthFinished,
  reportMonthWords,
  reportSummaryLine,
  reportWindow,
  SCHEDULE_PROMPT_MAX,
  SCHEDULE_REPORT_TITLE_MAX,
  SCHEDULES_ACTIVE_MAX,
  ScheduleCheck,
  type ScheduleEndReason,
  ScheduleWhen,
  scheduleEndsAt,
  scheduleLimitProblem,
  scheduleReportProblem,
  scheduleReportTitle,
  scheduleWhenProblem,
  topics,
} from '@whombat/core';
import { LANGUAGE_DEFAULT_LOCALE, resolveLanguage } from '@whombat/core/i18n';
import { and, asc, eq, isNull, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import { channelsHiddenInTurn } from '../channels/access';
import type { ApplyContext, TxSession } from '../commit/types';
import { defineCommand } from '../commit/types';
import { agentSchedules, dispatches, messageColumns, messages } from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { indexMessage } from '../domain/search-index';
import { putScheduleCardOn, turnReplyForCard } from '../domain/turn-post';
import { tServer } from '../i18n/catalog';
import { configuredAccountLocale } from '../i18n/locale';
import { conflict, forbidden, notFound } from '../lib/errors';
import { iso } from '../lib/time';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow, loadMessages } from '../read/messages';
import { accountInBurrow, loadAgentRow, loadPrincipalRow, type PrincipalRow } from '../read/principals';
import { publishDispatch } from '../runtime/activity';
import type { DispatchRow } from '../runtime/context';
import { dispatchRun } from '../runtime/dispatch-scope';
import { dispatchReplyLanguage } from '../runtime/reply-language';
import type { CheckState } from './check';
import { activeScheduleCount, lockSchedule, mayChangeSchedule, type ScheduleRow } from './store';

/** Why a turn can't schedule (`unavailable`). */
export const NOT_FOR_A_PERSON =
  'A scheduled turn runs for the person this turn is for, and this turn isn’t for anyone. Schedule it in a turn someone asked for.';
export const NOT_HERE = 'You can’t post in this conversation any more, so nothing can be scheduled here.';

export type CreateOutcome =
  | { status: 'ok'; schedule: ScheduleRow }
  | { status: 'invalid'; problems: string[] }
  | { status: 'unavailable'; message: string };

/** The room card's words (RA-DS35): when it runs, never the prompt (the card itself shows it to the room). */
export function scheduleMessageText(
  when: z.output<typeof ScheduleWhen>,
  timeZone: string,
  now: Date,
  locale?: string | null,
): string {
  const described = describeScheduleWhen(when, timeZone, now, locale);
  return tServer(locale, 'chat.scheduleCard', {
    when: `${described.charAt(0).toLowerCase()}${described.slice(1)}`,
  });
}

/**
 * The locale a turn's card speaks: the language the turn answers in (dusty-replies.md), formatted the person's way
 * when that is the language of their setting.
 */
async function turnCardLocale(ctx: ApplyContext, turn: DispatchRow): Promise<string> {
  const setting =
    (turn.onBehalfOfAccountId
      ? await configuredAccountLocale(ctx.services, turn.onBehalfOfAccountId)
      : null) ?? LANGUAGE_DEFAULT_LOCALE.en;
  const language = await dispatchReplyLanguage(ctx.tx, turn, resolveLanguage(setting));
  return language === resolveLanguage(setting) ? setting : LANGUAGE_DEFAULT_LOCALE[language];
}

/** A report's card words: its title, set in bold as the thread's first line (its name in Chat), then when it posts. */
export function reportMessageText(
  title: string,
  when: z.output<typeof ScheduleWhen>,
  timeZone: string,
  now: Date,
  locale?: string | null,
): string {
  const described = describeScheduleWhen(when, timeZone, now, locale);
  return tServer(locale, 'chat.reportCard', {
    title,
    when: `${described.charAt(0).toLowerCase()}${described.slice(1)}`,
  });
}

/** A fenced page for a message. */
const pageBlock = (page: string) => `\`\`\`html\n${page}\n\`\`\``;

/**
 * A report's card words once it has numbers (report-threads.md): its title, when it is updated, the newest day's values
 * and the chart Whombat draws from what its runs recorded. Without numbers, as it was posted (`reportMessageText`).
 */
export function reportCardText(
  title: string,
  when: z.output<typeof ScheduleWhen>,
  numbers: ReportNumbers | null,
  timeZone: string,
  now: Date,
  locale?: string | null,
): string {
  const chart = numbers ? reportChartPage(numbers, { locale }) : null;
  if (!numbers || !chart) return reportMessageText(title, when, timeZone, now, locale);
  const described = describeScheduleWhen(when, timeZone, now, locale);
  const head = tServer(locale, 'chat.reportCardLive', {
    title,
    when: `${described.charAt(0).toLowerCase()}${described.slice(1)}`,
  });
  const line = reportSummaryLine(numbers, locale);
  return [head, ...(line ? [line] : []), '', pageBlock(chart)].join('\n');
}

/** A daily report's finished month: its name, its last day's values and its chart, as a reply in the report's thread. */
function finishedMonthText(numbers: ReportNumbers, month: string, locale?: string | null): string | null {
  const shown = reportWindow(numbers, month);
  const chart = reportChartPage(numbers, { locale, month });
  if (!chart || !shown.points.length) return null;
  const line = reportSummaryLine({ ...numbers, points: shown.points }, locale);
  return [`**${reportMonthWords(month, locale)}**`, ...(line ? [line] : []), '', pageBlock(chart)].join('\n');
}

/**
 * Starts a report's own thread (report-threads.md): its card as the first message of a new thread in the schedule's
 * room, by the agent, telling nobody (the reply that made it says so), and points the schedule there: its turns run
 * and post in that thread from now on, and its card is that message.
 */
async function startReportThread(
  ctx: ApplyContext,
  row: Pick<ScheduleRow, 'id' | 'when'>,
  title: string,
  conversation: NonNullable<Awaited<ReturnType<typeof loadConversationRow>>>,
  locale: string,
): Promise<ScheduleRow> {
  const posted = await postMessage(ctx, {
    conversation,
    text: reportMessageText(title, row.when, ctx.burrow.timeZone, ctx.now, locale),
    card: { kind: 'schedule', scheduleId: row.id },
    threadRootId: null,
    mentions: [],
    dispatch: false,
    notify: false,
    notifyMentions: false,
  });
  const [moved] = await ctx.tx
    .update(agentSchedules)
    .set({
      threadRootId: posted.id,
      messageId: posted.id,
      reportTitle: title,
      endsAt: null,
      updatedAt: ctx.now,
    })
    .where(eq(agentSchedules.id, row.id))
    .returning();
  if (!moved) throw conflict('The report wasn’t saved.');
  return moved;
}

/** A report's title from the agent's words, or the problems that keep it from being one. */
function reportOf(
  raw: string,
  when: z.output<typeof ScheduleWhen>,
): { title: string } | { problems: string[] } {
  const title = scheduleReportTitle(raw);
  const problems = [
    ...(title ? [] : ['Give the report a title of a few words.']),
    ...[scheduleReportProblem(when)].filter((p): p is string => p !== null),
  ];
  return problems.length ? { problems } : { title };
}

/** Posts a schedule's card on its own and records the message on the schedule. */
async function postScheduleCard(
  ctx: ApplyContext,
  row: Pick<ScheduleRow, 'id' | 'when' | 'threadRootId'>,
  conversation: NonNullable<Awaited<ReturnType<typeof loadConversationRow>>>,
  locale: string,
  runId: string | null,
): Promise<string> {
  const posted = await postMessage(ctx, {
    conversation,
    text: scheduleMessageText(row.when, ctx.burrow.timeZone, ctx.now, locale),
    card: { kind: 'schedule', scheduleId: row.id, ...(runId ? { runId } : {}) },
    threadRootId: row.threadRootId,
    mentions: [],
    dispatch: false,
    notifyMentions: false,
  });
  await ctx.tx.update(agentSchedules).set({ messageId: posted.id }).where(eq(agentSchedules.id, row.id));
  return posted.id;
}

/** The turn a tool call comes from, as `schedule` needs it; null when it isn't this agent's. */
async function turnOf(ctx: ApplyContext, dispatchId: string) {
  const [d] = await ctx.tx.select().from(dispatches).where(eq(dispatches.id, dispatchId));
  if (!d || d.agentId !== ctx.actor.id || d.burrowId !== ctx.burrow.id) return null;
  return d;
}

/** Re-sends the schedule's room card, resolved per recipient by the hub (`schedules/frames.ts`). */
export async function republishScheduleCard(
  session: Pick<TxSession, 'tx' | 'publish'>,
  row: Pick<ScheduleRow, 'messageId'>,
  eventId: string | null,
): Promise<void> {
  const message = row.messageId ? await loadMessageRow(session.tx, row.messageId) : undefined;
  if (!message) return;
  const [loaded] = await loadMessages(session.tx, [message], null);
  if (loaded)
    session.publish(
      topics.conversation(message.conversationId),
      { type: 'message.updated', message: loaded },
      { eventId },
    );
}

/** Cancels a schedule's queued turn (it was paused or ended before the turn started). */
export async function cancelQueuedRuns(
  session: Pick<TxSession, 'tx' | 'publish'>,
  scheduleId: string,
  at: Date,
) {
  const cancelled = await session.tx
    .update(dispatches)
    .set({ state: 'cancelled', finishedAt: at, error: 'schedule_stopped' })
    .where(and(eq(dispatches.scheduleId, scheduleId), eq(dispatches.state, 'queued')))
    .returning();
  for (const row of cancelled) publishDispatch(session, row);
  return cancelled.length;
}

/** The signed fields every `schedule.*` event shares (RA-DC12: ids, `when`, status; never the prompt). */
function eventPayload(row: ScheduleRow, extra: Record<string, string | number | null> = {}) {
  return {
    scheduleId: row.id,
    agentId: row.agentId,
    conversationId: row.conversationId,
    threadRootId: row.threadRootId,
    when: row.when,
    status: row.status,
    runs: row.runs,
    ...extra,
  };
}

/**
 * The ends that stop what a schedule queued (RA-DS43): the person or the agent cancelled or removed it. A schedule that
 * ran its course — a one-off after its run (`done`), a repeating one at its 90 days
 * (`expired`) — keeps the turn it queued last: that run was due, and the ticker ends the schedule in the very commit
 * that queues it.
 */
const STOPPING_ENDS: ReadonlySet<ScheduleEndReason> = new Set(['cancelled']);

/**
 * Ends a schedule for good (RA-30): `ended` with its reason, no next run, its queued turn cancelled when the end stops
 * it (`STOPPING_ENDS`), a signed `schedule.ended` by `signerId` (`text` null: Whombat's own bookkeeping, hidden from the
 * log) and the card republished.
 */
export async function endSchedule(
  session: TxSession,
  row: ScheduleRow,
  reason: ScheduleEndReason,
  by: { signerId: string; text: string | null; at: Date },
): Promise<{ eventId: string }> {
  const [ended] = await session.tx
    .update(agentSchedules)
    .set({ status: 'ended', endedReason: reason, nextAt: null, updatedAt: by.at })
    .where(eq(agentSchedules.id, row.id))
    .returning();
  if (STOPPING_ENDS.has(reason)) await cancelQueuedRuns(session, row.id, by.at);
  const agent = await loadPrincipalRow(session.tx, row.agentId);
  const event = await session.append(by.signerId, {
    type: 'schedule.ended',
    kind: 'System',
    text: by.text,
    where: agent ? `Agent · ${agent.name}` : null,
    aboutId: row.agentId,
    ...(agent ? { ref: { type: 'agent' as const } } : {}),
    payload: eventPayload(ended ?? { ...row, status: 'ended' }, { reason }),
    createdAt: iso(by.at),
  });
  await republishScheduleCard(session, row, event.id);
  return { eventId: event.id };
}

/* An agent's own: create and cancel (the `schedule` tool) ----------------------------------------- */

export const createSchedule = defineCommand({
  name: 'schedule.create',
  // The turn it is made in (the MCP handler passes its dispatch): its room, thread and person.
  schema: z.object({
    dispatchId: DispatchId,
    when: ScheduleWhen,
    prompt: z.string().trim().min(1).max(SCHEDULE_PROMPT_MAX),
    /** A recurring report's title: it gets a thread of its own (report-threads.md). */
    report: z.string().trim().min(1).max(SCHEDULE_REPORT_TITLE_MAX).optional(),
    /** What Whombat reads first at each run, tried by the tool (`readyCheck`), and what that look read. */
    check: ScheduleCheck.optional(),
    checkState: z.custom<CheckState>().optional(),
  }),
  // No key: every agent schedules its own turns (RA-30); what a scheduled turn does is decided by its keys then.
  async apply(tx, ctx, input): Promise<CreateOutcome> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Agents schedule their own turns.');
    const turn = await turnOf(ctx, input.dispatchId);
    if (!turn) throw notFound('Turn');
    // A turn for the person (their keys and passes, RA-30): not a search answer, nor an outsiders' turn (OP-17).
    const person = turn.onBehalfOfAccountId;
    if (!person || turn.search || turn.mode === 'answer' || turn.trigger === 'feedback')
      return { status: 'unavailable', message: NOT_FOR_A_PERSON };
    if (!(await accountInBurrow(tx, ctx.burrow.id, person)))
      return { status: 'unavailable', message: NOT_FOR_A_PERSON };
    const conversation = await loadConversationRow(tx, turn.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id)
      return { status: 'unavailable', message: NOT_HERE };
    const now = ctx.now;
    const problems: string[] = [];
    const whenProblem = scheduleWhenProblem(input.when, now);
    if (whenProblem) problems.push(whenProblem);
    const limit = scheduleLimitProblem(await activeScheduleCount(tx, ctx.actor.id));
    if (limit) problems.push(limit);
    const next = whenProblem ? null : nextScheduleRun(input.when, now, { anchor: now });
    if (!whenProblem && !next) problems.push('That schedule never runs. Pick another time.');
    const report = input.report === undefined ? null : reportOf(input.report, input.when);
    if (report && 'problems' in report) problems.push(...report.problems);
    if (problems.length || !next) return { status: 'invalid', problems };
    // A report runs until someone stops it (report-threads.md); any other repeating one for 90 days.
    const ends = report ? null : scheduleEndsAt(input.when, now);
    const id = newId('agentSchedule');
    const [row] = await tx
      .insert(agentSchedules)
      .values({
        id,
        burrowId: ctx.burrow.id,
        agentId: ctx.actor.id,
        conversationId: conversation.id,
        threadRootId: turn.threadRootId,
        forAccountId: person,
        prompt: input.prompt,
        check: input.check ?? null,
        checkState: input.check ? (input.checkState ?? null) : null,
        when: input.when,
        status: 'active',
        endedReason: null,
        nextAt: new Date(next),
        endsAt: ends ? new Date(ends) : null,
        anchorAt: now,
        runs: 0,
        lastRunAt: null,
        createdByDispatchId: turn.id,
        messageId: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!row) throw conflict('The schedule wasn’t saved.');
    if (report && 'title' in report) {
      // A report's card starts its own thread now, whatever turn made it; the reply here says where it went.
      const moved = await startReportThread(
        ctx,
        row,
        report.title,
        conversation,
        await turnCardLocale(ctx, turn),
      );
      await ctx.emit({
        type: 'schedule.created',
        kind: 'System',
        text: 'Scheduled a turn',
        where: `Agent · ${ctx.actor.name}`,
        aboutId: ctx.actor.id,
        ref: { type: 'agent' },
        payload: eventPayload(moved, { nextAt: next, endsAt: null, report: 1 }),
      });
      return { status: 'ok', schedule: moved };
    }
    // The card in the room: server-made, by reference, wakes nobody. A reply turn's card comes with its reply, as one
    // message (dusty-replies.md): the turn's next post here carries it, and when the turn ends a card still waiting
    // goes onto its reply there, or on its own when it has none (`postWaitingScheduleCards`). Scheduled from a run's
    // turn, it carries that run and goes now: a chat shows it inside the run's line.
    const runId = await dispatchRun(tx, turn);
    const saved =
      turn.mode === 'reply' && !runId
        ? row
        : {
            ...row,
            messageId: await postScheduleCard(ctx, row, conversation, await turnCardLocale(ctx, turn), runId),
          };
    await ctx.emit({
      type: 'schedule.created',
      kind: 'System',
      text: 'Scheduled a turn',
      where: `Agent · ${ctx.actor.name}`,
      aboutId: ctx.actor.id,
      ref: { type: 'agent' },
      payload: eventPayload(saved, { nextAt: next, endsAt: ends }),
    });
    return { status: 'ok', schedule: saved };
  },
});

/**
 * A turn ended: each card of a schedule it made that no reply of its carried goes onto the turn's latest reply in the
 * schedule's place that has no card yet, or, when it posted none there (`NO_REPLY`), out on its own in the language
 * the turn answered in. One cancelled before anyone saw it needs none.
 */
export const postWaitingScheduleCards = defineCommand({
  name: 'schedule.post_waiting_cards',
  schema: z.object({ dispatchId: DispatchId }),
  async apply(tx, ctx, input): Promise<{ posted: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Agents post their own schedules’ cards.');
    const turn = await turnOf(ctx, input.dispatchId);
    if (!turn) return { posted: 0 };
    const waiting = await tx
      .select()
      .from(agentSchedules)
      .where(
        and(
          eq(agentSchedules.createdByDispatchId, turn.id),
          isNull(agentSchedules.messageId),
          or(ne(agentSchedules.status, 'ended'), ne(agentSchedules.endedReason, 'cancelled')),
        ),
      )
      .orderBy(asc(agentSchedules.createdAt));
    if (!waiting.length) return { posted: 0 };
    let locale: string | null = null;
    let posted = 0;
    for (const row of waiting) {
      const conversation = await loadConversationRow(tx, row.conversationId);
      if (!conversation || conversation.burrowId !== ctx.burrow.id) continue;
      const reply = await turnReplyForCard(ctx, {
        turnId: turn.id,
        conversationId: row.conversationId,
        threadRootId: row.threadRootId,
      });
      if (reply) {
        await putScheduleCardOn(ctx, reply, row);
      } else {
        locale ??= await turnCardLocale(ctx, turn);
        await postScheduleCard(ctx, row, conversation, locale, null);
      }
      posted++;
    }
    return { posted };
  },
});

export const cancelScheduleByAgent = defineCommand({
  name: 'schedule.cancel',
  schema: z.object({ dispatchId: DispatchId, scheduleId: AgentScheduleId }),
  async apply(tx, ctx, input): Promise<{ schedule: ScheduleRow; eventId: string }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Agents cancel their own schedules here.');
    const turn = await turnOf(ctx, input.dispatchId);
    if (!turn) throw notFound('Turn');
    const row = await lockSchedule(tx, input.scheduleId);
    // Only one of the schedules this turn may see (RA-DC15): its agent's, in this room or for this turn's person, and
    // not in a channel hidden from the turn.
    const visible =
      row &&
      row.agentId === ctx.actor.id &&
      row.status !== 'ended' &&
      (row.conversationId === turn.conversationId ||
        (turn.onBehalfOfAccountId !== null && row.forAccountId === turn.onBehalfOfAccountId)) &&
      !(await channelsHiddenInTurn(tx, turn)).includes(row.conversationId);
    if (!row || !visible) throw notFound('Schedule');
    const { eventId } = await endSchedule(ctx, row, 'cancelled', {
      signerId: ctx.actor.id,
      text: 'Cancelled a schedule',
      at: ctx.now,
    });
    return { schedule: (await lockSchedule(tx, row.id)) ?? row, eventId };
  },
});

export type ReportOutcome =
  | { status: 'ok'; schedule: ScheduleRow }
  | { status: 'invalid'; problems: string[] };

/**
 * The agent makes one of its repeating schedules a report (report-threads.md): a schedule that already posts a
 * recurring report in the thread it was made in gets a thread of its own, as `report` on create would have given it,
 * and its 90 days go. Its earlier card stays where it was and shows the same schedule. One that is a report already
 * keeps its thread.
 */
export const reportSchedule = defineCommand({
  name: 'schedule.report',
  schema: z.object({
    dispatchId: DispatchId,
    scheduleId: AgentScheduleId,
    report: z.string().trim().min(1).max(SCHEDULE_REPORT_TITLE_MAX),
  }),
  async apply(tx, ctx, input): Promise<ReportOutcome> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Agents make their own schedules reports.');
    const turn = await turnOf(ctx, input.dispatchId);
    if (!turn) throw notFound('Turn');
    const row = await lockSchedule(tx, input.scheduleId);
    // Only one of the schedules this turn may see, as cancel (RA-DC15).
    const visible =
      row &&
      row.agentId === ctx.actor.id &&
      row.status !== 'ended' &&
      (row.conversationId === turn.conversationId ||
        (turn.onBehalfOfAccountId !== null && row.forAccountId === turn.onBehalfOfAccountId)) &&
      !(await channelsHiddenInTurn(tx, turn)).includes(row.conversationId);
    if (!row || !visible) throw notFound('Schedule');
    if (row.reportTitle) return { status: 'ok', schedule: row };
    if (row.check)
      return {
        status: 'invalid',
        problems: ['It only starts a turn when its check says so, and a report posts at every run.'],
      };
    const report = reportOf(input.report, row.when);
    if ('problems' in report) return { status: 'invalid', problems: report.problems };
    const conversation = await loadConversationRow(tx, row.conversationId);
    if (!conversation || conversation.burrowId !== ctx.burrow.id) throw notFound('Schedule');
    const moved = await startReportThread(
      ctx,
      row,
      report.title,
      conversation,
      await turnCardLocale(ctx, turn),
    );
    const event = await ctx.emit({
      type: 'schedule.moved',
      kind: 'System',
      text: 'Gave a report its own thread',
      where: `Agent · ${ctx.actor.name}`,
      aboutId: ctx.actor.id,
      ref: { type: 'agent' },
      payload: eventPayload(moved, { fromThreadRootId: row.threadRootId, report: 1 }),
    });
    // The earlier card shows the schedule as it is now.
    await republishScheduleCard(ctx, row, event.id);
    return { status: 'ok', schedule: moved };
  },
});

/**
 * The agent has Whombat look first at one of its repeating schedules (schedule-checks.md): from now on a run starts a
 * turn only when the check says so. The tool tried it (`readyCheck`); a schedule that has one gets the new one instead.
 */
export const checkSchedule = defineCommand({
  name: 'schedule.check',
  schema: z.object({
    dispatchId: DispatchId,
    scheduleId: AgentScheduleId,
    check: ScheduleCheck,
    checkState: z.custom<CheckState>(),
  }),
  async apply(tx, ctx, input): Promise<{ schedule: ScheduleRow }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Agents give their own schedules a check.');
    const turn = await turnOf(ctx, input.dispatchId);
    if (!turn) throw notFound('Turn');
    const row = await lockSchedule(tx, input.scheduleId);
    // Only one of the schedules this turn may see, as cancel (RA-DC15).
    const visible =
      row &&
      row.agentId === ctx.actor.id &&
      row.status !== 'ended' &&
      (row.conversationId === turn.conversationId ||
        (turn.onBehalfOfAccountId !== null && row.forAccountId === turn.onBehalfOfAccountId)) &&
      !(await channelsHiddenInTurn(tx, turn)).includes(row.conversationId);
    if (!row || !visible) throw notFound('Schedule');
    const [checked] = await tx
      .update(agentSchedules)
      .set({ check: input.check, checkState: input.checkState, updatedAt: ctx.now })
      .where(eq(agentSchedules.id, row.id))
      .returning();
    if (!checked) throw conflict('The check wasn’t saved.');
    const event = await ctx.emit({
      type: 'schedule.checked',
      kind: 'System',
      text: 'Gave a schedule a check',
      where: `Agent · ${ctx.actor.name}`,
      aboutId: ctx.actor.id,
      ref: { type: 'agent' },
      payload: eventPayload(checked, { connectionId: input.check.connectionId }),
    });
    await republishScheduleCard(ctx, checked, event.id);
    return { schedule: checked };
  },
});

export type RecordOutcome =
  | { status: 'ok'; schedule: ScheduleRow; monthFinished: string | null }
  | { status: 'invalid'; problems: string[] };

/**
 * A report run's numbers (report-threads.md): Whombat keeps them on the schedule and draws the report's card again with
 * the chart, in place (`message.updated`, nobody notified, not marked edited). When a daily report's numbers start a
 * new month, the finished month's chart stays in the thread as a reply of the agent's, telling nobody: the agent's own
 * words about the month come after it. Only one of the agent's reports this turn may see.
 */
export const recordReport = defineCommand({
  name: 'schedule.record',
  schema: z.object({
    dispatchId: DispatchId,
    scheduleId: AgentScheduleId,
    bars: ReportSeries,
    line: ReportSeries.nullable().optional(),
    points: z.array(ReportPoint).min(1).max(REPORT_RECORD_POINTS_MAX),
  }),
  async apply(tx, ctx, input): Promise<RecordOutcome> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Agents record their own reports.');
    const turn = await turnOf(ctx, input.dispatchId);
    if (!turn) throw notFound('Turn');
    const row = await lockSchedule(tx, input.scheduleId);
    const visible =
      row &&
      row.agentId === ctx.actor.id &&
      row.status !== 'ended' &&
      (row.conversationId === turn.conversationId ||
        (turn.onBehalfOfAccountId !== null && row.forAccountId === turn.onBehalfOfAccountId)) &&
      !(await channelsHiddenInTurn(tx, turn)).includes(row.conversationId);
    if (!row || !visible) throw notFound('Schedule');
    if (!row.reportTitle)
      return {
        status: 'invalid',
        problems: ['Only a report keeps numbers. Make it one first: schedule with action "report".'],
      };
    const numbers = mergeReportNumbers(
      row.reportNumbers,
      { bars: input.bars, ...(input.line === undefined ? {} : { line: input.line }), points: input.points },
      ctx.now,
    );
    const [saved] = await tx
      .update(agentSchedules)
      .set({ reportNumbers: numbers, updatedAt: ctx.now })
      .where(eq(agentSchedules.id, row.id))
      .returning();
    if (!saved) throw conflict('The numbers weren’t saved.');
    const locale = await turnCardLocale(ctx, turn);
    const monthFinished = reportMonthFinished(row.reportNumbers, numbers);
    const conversation = await loadConversationRow(tx, row.conversationId);
    if (monthFinished && conversation && conversation.burrowId === ctx.burrow.id && row.threadRootId) {
      const text = finishedMonthText(numbers, monthFinished, locale);
      if (text && messageTextFits(text))
        await postMessage(ctx, {
          conversation,
          text,
          card: null,
          threadRootId: row.threadRootId,
          mentions: [],
          dispatch: false,
          notify: false,
          notifyMentions: false,
        });
    }
    await redrawReportCard(ctx, saved, locale);
    await ctx.emit({
      type: 'schedule.recorded',
      kind: 'System',
      text: null,
      where: `Agent · ${ctx.actor.name}`,
      aboutId: ctx.actor.id,
      ref: { type: 'agent' },
      payload: eventPayload(saved, { points: input.points.length }),
    });
    return { status: 'ok', schedule: saved, monthFinished };
  },
});

/** The report's card with its numbers, in place: its text drawn again, `editedAt` kept, nobody notified. */
async function redrawReportCard(ctx: ApplyContext, row: ScheduleRow, locale: string): Promise<void> {
  if (!row.reportTitle || !row.messageId) return;
  const message = await loadMessageRow(ctx.tx, row.messageId);
  if (!message || message.deletedAt) return;
  const text = reportCardText(
    row.reportTitle,
    row.when,
    row.reportNumbers,
    ctx.burrow.timeZone,
    ctx.now,
    locale,
  );
  if (text === message.text || !messageTextFits(text)) return;
  const [updated] = await ctx.tx
    .update(messages)
    .set({ text })
    .where(eq(messages.id, message.id))
    .returning(messageColumns);
  if (!updated) return;
  for (const loaded of await loadMessages(ctx.tx, [updated], null))
    ctx.publish(topics.conversation(loaded.conversationId), { type: 'message.updated', message: loaded });
  const { services } = ctx;
  ctx.after(async () => {
    await indexMessage(services.db, message.id);
  });
}

/* People's: pause, resume, remove (the Schedules tab and the card's Cancel) ---------------------- */

const PersonInput = z.object({ scheduleId: AgentScheduleId });

/** The agent and its schedule for a person who may change it (else 404 / 403). */
async function changeable(
  ctx: ApplyContext,
  input: z.output<typeof PersonInput>,
): Promise<{ agent: PrincipalRow; row: ScheduleRow }> {
  if (ctx.actor.kind !== 'person') throw forbidden('Only you can change the agent’s schedules here.');
  const agent = await loadAgentRow(ctx.tx, ctx.burrow.id);
  if (!agent) throw notFound('Agent');
  const row = await lockSchedule(ctx.tx, input.scheduleId);
  if (!row || row.agentId !== agent.id || row.burrowId !== ctx.burrow.id) throw notFound('Schedule');
  if (!mayChangeSchedule(ctx.actor)) throw forbidden('Only you change the agent’s schedules.');
  return { agent, row };
}

export const pauseSchedule = defineCommand({
  name: 'schedules.pause',
  schema: PersonInput,
  async apply(tx, ctx, input): Promise<{ scheduleId: string; eventId: string | null }> {
    const { agent, row } = await changeable(ctx, input);
    if (row.status === 'paused') return { scheduleId: row.id, eventId: null };
    if (row.status !== 'active') throw conflict('This schedule has ended.');
    const [paused] = await tx
      .update(agentSchedules)
      .set({ status: 'paused', nextAt: null, updatedAt: ctx.now })
      .where(eq(agentSchedules.id, row.id))
      .returning();
    await cancelQueuedRuns(ctx, row.id, ctx.now);
    const event = await ctx.emit({
      type: 'schedule.paused',
      kind: 'System',
      text: `Paused ${agent.name}’s schedule`,
      where: `Agent · ${agent.name}`,
      aboutId: agent.id,
      ref: { type: 'agent' },
      payload: eventPayload(paused ?? row),
    });
    await republishScheduleCard(ctx, row, event.id);
    return { scheduleId: row.id, eventId: event.id };
  },
});

/**
 * Resume (RA-30, RA-DC14): a paused schedule runs again from now (an `every` one counts its interval from now); one
 * that ran its 90 days is renewed for 90 more. The agent's 20 active hold; a one-off whose time passed while it was
 * paused can't come back.
 */
export const resumeSchedule = defineCommand({
  name: 'schedules.resume',
  schema: PersonInput,
  async apply(tx, ctx, input): Promise<{ scheduleId: string; eventId: string | null }> {
    const { agent, row } = await changeable(ctx, input);
    if (row.status === 'active') return { scheduleId: row.id, eventId: null };
    const now = ctx.now;
    // Ran its 90 days (or they passed while it was paused): renewed for 90 more.
    const renew =
      (row.status === 'ended' && row.endedReason === 'expired') ||
      (row.status === 'paused' && row.endsAt !== null && row.endsAt <= now);
    if (row.status === 'ended' && !renew) throw conflict('This schedule has ended.');
    if ((await activeScheduleCount(tx, agent.id)) >= SCHEDULES_ACTIVE_MAX)
      throw conflict(
        `${agent.name} has ${SCHEDULES_ACTIVE_MAX} active schedules, the most an agent keeps. Pause or remove one first.`,
      );
    const next = nextScheduleRun(row.when, now, { anchor: now });
    if (!next) throw conflict('Its time has passed. Ask the agent to schedule it again.');
    // A report has no 90 days (report-threads.md); any other repeating one is renewed for 90 more.
    const ends = row.reportTitle
      ? null
      : renew
        ? scheduleEndsAt(row.when, now)
        : row.endsAt
          ? iso(row.endsAt)
          : null;
    if (ends && Date.parse(next) >= Date.parse(ends))
      throw conflict('It ran its 90 days. Ask the agent to schedule it again.');
    const [resumed] = await tx
      .update(agentSchedules)
      .set({
        status: 'active',
        endedReason: null,
        nextAt: new Date(next),
        endsAt: ends ? new Date(ends) : null,
        anchorAt: now,
        updatedAt: now,
      })
      .where(eq(agentSchedules.id, row.id))
      .returning();
    const event = await ctx.emit({
      type: 'schedule.resumed',
      kind: 'System',
      text: renew ? `Renewed ${agent.name}’s schedule` : `Resumed ${agent.name}’s schedule`,
      where: `Agent · ${agent.name}`,
      aboutId: agent.id,
      ref: { type: 'agent' },
      payload: eventPayload(resumed ?? row, { nextAt: next, endsAt: ends, renewed: renew ? 1 : 0 }),
    });
    await republishScheduleCard(ctx, row, event.id);
    return { scheduleId: row.id, eventId: event.id };
  },
});

export const removeSchedule = defineCommand({
  name: 'schedules.remove',
  schema: PersonInput,
  async apply(_tx, ctx, input): Promise<{ scheduleId: string; eventId: string | null }> {
    const { agent, row } = await changeable(ctx, input);
    if (row.status === 'ended') throw conflict('This schedule has ended already.');
    const { eventId } = await endSchedule(ctx, row, 'cancelled', {
      signerId: ctx.actor.id,
      text: `Removed ${agent.name}’s schedule`,
      at: ctx.now,
    });
    return { scheduleId: row.id, eventId };
  },
});
