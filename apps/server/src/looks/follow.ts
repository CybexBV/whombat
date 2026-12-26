/** A follow-up belongs to the reported fix, including when its look and the original incident have ended. */
import { parseThingId, type RecurringProblem } from '@whombat/core';
import { and, desc, eq, gt, gte, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db } from '../db/client';
import {
  catalogConnections,
  conversations,
  type LookResearchRow,
  lookResearches,
  messages,
} from '../db/schema/index';
import { postMessage } from '../domain/messages';
import { thePerson } from '../domain/the-person';
import { publishHomeChanged } from '../home/notify';
import { tServer } from '../i18n/catalog';
import { accountLocale } from '../i18n/locale';
import { incidentsSince } from '../incidents/store';
import { forbidden } from '../lib/errors';
import { loadConversationRow } from '../read/conversations';
import { MONTH_MS } from '../recurring/detection';
import { recurringForThing } from '../recurring/history';
import { type FollowUp, followProgress, WEEK_MS } from '../recurring/progress';
import { quietNow } from '../things/quiet/defaults';
import { type ThingQuiet, thingQuiet } from '../things/quiet/store';
import { holdOf } from '../things/quiet/windows';

function matches(row: LookResearchRow, p: RecurringProblem): boolean {
  return (
    row.lookKey === p.thingId &&
    row.checkId === p.check &&
    row.subject === p.subject &&
    row.rank === (p.nature === 'down' ? 0 : 1)
  );
}

export function keptQuiet(problem: RecurringProblem, quiet: ThingQuiet, now: Date): boolean {
  return problem.check ? quietNow(quiet, problem.check, problem.subject, now) : !!holdOf(quiet, now);
}

/** Called inside look.report. A second report of the same fix doesn't restart the clock or repeat a reply. */
export async function beginFollowUp(ctx: ApplyContext, row: LookResearchRow): Promise<FollowUp | null> {
  if (row.state === 'fixed') return row.followUp;
  if (!row.personId || !row.threadRootId || !row.conversationId || row.rank > 1 || !parseThingId(row.lookKey))
    return null;
  // A manual look, or one already running when the box updated, may not have had the history yet.
  const problem =
    row.lines.find((l) => l.recurring)?.recurring ??
    (await recurringForThing(ctx.tx, ctx.burrow.id, ctx.now, row.lookKey)).find((p) => matches(row, p));
  if (!problem || !matches(row, problem) || (await thePerson(ctx.tx, ctx.burrow.id))?.id !== row.personId)
    return null;
  // A later fix of exactly this problem takes over the watch. Other items on the same check keep theirs.
  await ctx.tx
    .update(lookResearches)
    .set({ followUp: null })
    .where(
      and(
        eq(lookResearches.burrowId, ctx.burrow.id),
        eq(lookResearches.lookKey, row.lookKey),
        ne(lookResearches.id, row.id),
        eq(lookResearches.rank, row.rank),
        eq(lookResearches.subject, row.subject),
        row.checkId === null ? isNull(lookResearches.checkId) : eq(lookResearches.checkId, row.checkId),
        isNotNull(lookResearches.followUp),
      ),
    );
  // The watch outlives the evidence. A peer can be removed or muted before the week ends.
  const { shared: _shared, ...watchedProblem } = problem;
  return {
    problem: watchedProblem,
    progress: {
      state: 'watching',
      startedAt: ctx.now.toISOString(),
      until: new Date(ctx.now.getTime() + WEEK_MS).toISOString(),
    },
  };
}

/** A deleted or cleared conversation never comes back. Always require the owner's original private thread. */
export async function followRows(
  db: Db,
  burrowId: string,
  ownerId: string,
  now: Date,
  options: { pending?: boolean; id?: string } = {},
) {
  const rows = await db
    .select({
      id: lookResearches.id,
      agentId: lookResearches.agentId,
      summary: lookResearches.summary,
      conversationId: conversations.id,
      root: messages.id,
      follow: lookResearches.followUp,
    })
    .from(lookResearches)
    .innerJoin(conversations, eq(conversations.id, lookResearches.conversationId))
    .innerJoin(messages, eq(messages.id, lookResearches.threadRootId))
    .where(
      and(
        eq(lookResearches.burrowId, burrowId),
        eq(lookResearches.personId, ownerId),
        eq(lookResearches.state, 'fixed'),
        isNotNull(lookResearches.followUp),
        gte(lookResearches.reportedAt, new Date(now.getTime() - MONTH_MS)),
        options.pending ? sql`${lookResearches.followUp}->'progress'->>'state' = 'watching'` : undefined,
        options.id ? eq(lookResearches.id, options.id) : undefined,
        eq(conversations.burrowId, burrowId),
        eq(conversations.kind, 'dm'),
        eq(conversations.dmPersonId, ownerId),
        eq(conversations.dmAgentId, lookResearches.agentId),
        isNull(conversations.taskKey),
        eq(messages.burrowId, burrowId),
        eq(messages.conversationId, conversations.id),
        isNull(messages.threadRootId),
        isNull(messages.deletedAt),
        or(isNull(conversations.roomClearedAt), gt(messages.createdAt, conversations.roomClearedAt)),
      ),
    )
    .orderBy(desc(lookResearches.reportedAt));
  return rows.flatMap(({ follow, ...row }) => (follow ? [{ ...row, follow }] : []));
}

/** The incident pass already read the target outside the lock. Commit the result and the reply together. */
export const checkFollowUp = defineCommand({
  name: 'look.follow_up',
  schema: z.object({
    id: z.string().min(1).max(64),
    startedAt: z.iso.datetime(),
    at: z.date(),
    readAt: z.date().nullable(),
    gone: z.boolean(),
    held: z.boolean(),
    disabled: z.boolean(),
    interrupted: z.boolean(),
    catalog: z.boolean(),
  }),
  async apply(tx, ctx, input) {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant follows up on a fix.');
    if (ctx.services.maintenance.paused) return;
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner?.accountId) return;
    const [row] = await followRows(tx, ctx.burrow.id, owner.id, ctx.now, { id: input.id, pending: true });
    if (!row || row.agentId !== ctx.actor.id || row.follow.progress.startedAt !== input.startedAt) return;
    const { problem } = row.follow;
    const start = new Date(input.startedAt);
    const target = parseThingId(problem.thingId);
    let removed = input.gone;
    if (input.catalog && target) {
      // An edited address check is a different target even though its connection id didn't change.
      const [current] = await tx
        .select({ changed: catalogConnections.hubCheckChangedAt })
        .from(catalogConnections)
        .where(and(eq(catalogConnections.burrowId, ctx.burrow.id), eq(catalogConnections.id, target.id)));
      if (!current || (current.changed && current.changed.getTime() > Date.parse(problem.firstAt)))
        removed = true;
    }
    const quiet = await thingQuiet(tx, ctx.burrow.id, problem.thingId);
    const held = input.held || keptQuiet(problem, quiet, ctx.now);
    // Stop silently when the person switches off this check or ignores the item.
    const stopped =
      problem.check &&
      quietNow(
        { ...quiet, windows: [], cause: null, quiets: quiet.quiets.filter((q) => !q.until) },
        problem.check,
        problem.subject,
        ctx.now,
      );
    let follow: FollowUp | null = null;
    if (!removed && !input.disabled && !stopped) {
      const history = await incidentsSince(tx, ctx.burrow.id, start, problem.thingId, 2000);
      follow = followProgress(row.follow, input.at, {
        readAt: input.readAt,
        held,
        interrupted: input.interrupted || history.length === 2000,
        incidents: history,
      });
      if (follow === row.follow) return;
    }
    await tx.update(lookResearches).set({ followUp: follow }).where(eq(lookResearches.id, row.id));
    const state = follow?.progress.state;
    if (state === 'watching') return;
    if (state) {
      const conversation = await loadConversationRow(tx, row.conversationId);
      if (!conversation) return;
      const locale = await accountLocale({ db: tx }, owner.accountId);
      await postMessage(ctx, {
        conversation,
        threadRootId: row.root,
        clientId: `look-follow:${row.id}:${start.getTime().toString(36)}`,
        text: tServer(locale, `chat.follow.${state}`, { name: problem.name }),
        mentions: [],
        dispatch: false,
        notify: false,
      });
    }
    await ctx.emit({
      type: 'look.followed',
      kind: 'System',
      text: null,
      where: null,
      payload: { lookResearchId: row.id, state: state ?? 'stopped' },
    });
    publishHomeChanged(ctx, [owner.id], ['things']);
  },
});
