/**
 * Proactive monitoring findings (docs/decisions/report-trackers.md): mirroring findings from a tracker's
 * `findings` endpoint, firing `tracker.item_opened` once per new open finding or reopened count increase, and
 * posting a one-line notice in a waiting run's thread if the finding resolves while its "Fix it" card still waits.
 */
import { cleanText, randomIdBody } from '@whombat/core';
import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { findingRunBlocksSetupSettle, isFindingSetupVerdict } from '../automations/steps/state';
import { postInRunThread } from '../automations/steps/thread';
import { ACTIVE_RUN_STATUSES } from '../automations/store';
import { settleableResolvedThreads, settleResolvedThreads } from '../chats/settle';
import { applyContext } from '../commit/pipeline';
import { type ApplyContext, defineCommand } from '../commit/types';
import {
  approvals,
  automationRunSteps,
  automationRuns,
  automations,
  messages,
  trackerFixes,
  trackerItems,
} from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { forbidden, notFound } from '../lib/errors';
import { loadPrincipalRow, toActor } from '../read/principals';
import { trackerConnectionRow } from './connection';
import { TrackerFinding } from './driver';
import { MIRROR_DESCRIPTION_MAX } from './items';
import { isTrackerPrincipal } from './principal';

/** Open findings the first read starts runs for at most; the rest are kept as seen. */
export const FINDING_FIRST_READ_CAP = 10;
/** Pages of findings one poll cycle reads at most. */
export const FINDING_PAGES_PER_CYCLE = 20;
/** Posted once in a waiting run's thread when its finding resolves before the person decides the card. */
export const FINDING_RESOLVED_LINE = 'This has stopped for now.';

function findingRowId(): string {
  return `trp_${randomIdBody(12)}`;
}

/** Finding severity mapped to the tracker item priority column. */
export function findingPriority(severity: string): string {
  if (severity === 'critical') return 'urgent';
  if (severity === 'warning') return 'high';
  return 'normal';
}

function parseDate(value: string, fallback: Date): Date {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? fallback : new Date(ms);
}

/**
 * Finds active runs waiting on a pending approval card for this finding and posts a single line in each run's
 * thread ("This has stopped for now."). The approval card stays pending so the person can still choose to fix it.
 */
async function notifyResolvedWaitingRuns(
  ctx: ApplyContext,
  connectionId: string,
  findingId: string,
): Promise<number> {
  const waiting = await ctx.tx
    .select({
      run: automationRuns,
      approvalId: approvals.id,
      approvalCreatedAt: approvals.createdAt,
      approvalMessageId: approvals.messageId,
    })
    .from(automationRuns)
    .innerJoin(
      automationRunSteps,
      and(
        eq(automationRunSteps.runId, automationRuns.id),
        eq(automationRunSteps.state, 'waiting'),
        sql`${automationRunSteps.approvalId} is not null`,
      ),
    )
    .innerJoin(
      approvals,
      and(eq(approvals.id, automationRunSteps.approvalId), eq(approvals.state, 'pending')),
    )
    .where(
      and(
        eq(automationRuns.burrowId, ctx.burrow.id),
        eq(automationRuns.status, 'waiting'),
        sql`${automationRuns.scope}->>'kind' = 'tracker'`,
        sql`${automationRuns.scope}->>'connectionId' = ${connectionId}`,
        sql`${automationRuns.scope}->>'reportId' = ${findingId}`,
      ),
    );
  if (!waiting.length) return 0;

  let notified = 0;
  const seenRuns = new Set<string>();
  for (const row of waiting) {
    if (seenRuns.has(row.run.id)) continue;
    seenRuns.add(row.run.id);
    const threadRootId = row.run.threadRootId ?? row.approvalMessageId;
    const already = await ctx.tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, row.run.conversationId),
          threadRootId ? eq(messages.threadRootId, threadRootId) : isNull(messages.threadRootId),
          eq(messages.text, FINDING_RESOLVED_LINE),
          gte(messages.createdAt, row.approvalCreatedAt),
          isNull(messages.deletedAt),
        ),
      )
      .limit(1);
    if (already.length) continue;

    const [automation] = await ctx.tx
      .select({ principalId: automations.principalId })
      .from(automations)
      .where(eq(automations.id, row.run.automationId));
    const principal = automation ? await loadPrincipalRow(ctx.tx, automation.principalId) : undefined;
    const postCtx = principal
      ? applyContext(ctx, { ...ctx, actor: toActor(principal), decision: null, requirement: null })
      : ctx;
    const posted = await postInRunThread(postCtx, row.run, FINDING_RESOLVED_LINE);
    if (posted) notified++;
  }
  return notified;
}

/** Whether any coding run or T3 Code watch in this thread opened or tracked a pull request. */
async function threadHasPullRequest(
  tx: ApplyContext['tx'],
  burrowId: string,
  conversationId: string,
  threadRootId: string,
): Promise<boolean> {
  const rows = await tx.execute<{ found: number }>(sql`
    select 1 as found from runs u
      join messages m on m.id = u.message_id
     where u.burrow_id = ${burrowId} and m.conversation_id = ${conversationId}
       and coalesce(m.thread_root_id, m.id) = ${threadRootId}
       and u.pr_number is not null
    union all
    select 1 from runs u
      join dispatches d on d.id = u.dispatch_id
     where u.burrow_id = ${burrowId} and d.conversation_id = ${conversationId}
       and d.thread_root_id = ${threadRootId}
       and u.pr_number is not null
    union all
    select 1 from t3_watches w
     where w.burrow_id = ${burrowId} and w.conversation_id = ${conversationId}
       and w.thread_root_id = ${threadRootId}
       and (case when jsonb_typeof(w.prs) = 'array' then jsonb_array_length(w.prs) else 0 end) > 0
    limit 1`);
  return rows.length > 0;
}

/**
 * When a non-checkup finding resolves and its run finished with a setup verdict (not nothing-to-do, not a bug,
 * no pending card, no fix started, no pull request), posts localized “It’s sorted now.” in its thread and settles
 * the thread as `resolved`.
 */
export async function settleResolvedSetupRuns(
  ctx: ApplyContext,
  connectionId: string,
  findingId: string,
): Promise<number> {
  const findingRuns = await ctx.tx
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.burrowId, ctx.burrow.id),
        isNotNull(automationRuns.threadRootId),
        sql`${automationRuns.scope}->>'kind' = 'tracker'`,
        sql`${automationRuns.scope}->>'connectionId' = ${connectionId}`,
        sql`${automationRuns.scope}->>'reportId' = ${findingId}`,
      ),
    )
    .orderBy(desc(automationRuns.createdAt));
  if (!findingRuns.length) return 0;

  // Never settle if any fix exists for this finding (including a hand-opened PR followed in tracker_fixes).
  const [findingFix] = await ctx.tx
    .select({ id: trackerFixes.id })
    .from(trackerFixes)
    .where(
      and(
        eq(trackerFixes.burrowId, ctx.burrow.id),
        eq(trackerFixes.connectionId, connectionId),
        eq(trackerFixes.reportId, findingId),
      ),
    )
    .limit(1);
  if (findingFix) return 0;

  // Group by thread (conversationId + threadRootId); take the latest finding run per thread.
  const byThread = new Map<string, (typeof findingRuns)[number]>();
  for (const run of findingRuns) {
    const key = `${run.conversationId}:${run.threadRootId}`;
    if (!byThread.has(key)) byThread.set(key, run);
  }

  let settledCount = 0;
  let sortedLine: string | null = null;
  for (const latest of byThread.values()) {
    const threadRootId = latest.threadRootId as string;
    const threadRuns = await ctx.tx
      .select()
      .from(automationRuns)
      .where(
        and(
          eq(automationRuns.burrowId, ctx.burrow.id),
          eq(automationRuns.conversationId, latest.conversationId),
          eq(automationRuns.threadRootId, threadRootId),
        ),
      );
    if (threadRuns.some((r) => (ACTIVE_RUN_STATUSES as readonly string[]).includes(r.status))) continue;

    const threadRunIds = threadRuns.map((r) => r.id);
    const [threadFix] = await ctx.tx
      .select({ id: trackerFixes.id })
      .from(trackerFixes)
      .where(and(eq(trackerFixes.burrowId, ctx.burrow.id), inArray(trackerFixes.runId, threadRunIds)))
      .limit(1);
    if (threadFix) continue;

    if (await threadHasPullRequest(ctx.tx, ctx.burrow.id, latest.conversationId, threadRootId)) continue;

    const allSteps = await ctx.tx
      .select()
      .from(automationRunSteps)
      .where(inArray(automationRunSteps.runId, threadRunIds));
    const stepsByRun = new Map<string, typeof allSteps>();
    for (const s of allSteps) {
      const list = stepsByRun.get(s.runId) ?? [];
      list.push(s);
      stepsByRun.set(s.runId, list);
    }

    if (!isFindingSetupVerdict(latest, stepsByRun.get(latest.id) ?? [])) continue;
    if (threadRuns.some((r) => findingRunBlocksSetupSettle(r, stepsByRun.get(r.id) ?? []))) continue;

    // Confirm thread-level settle guards before posting so we never post into an already-settled, kept-open,
    // pinned, working or waiting thread.
    const free = await settleableResolvedThreads(
      ctx.tx,
      ctx.burrow.id,
      latest.conversationId,
      [threadRootId],
      ctx.now,
    );
    if (!free.length) continue;

    const [automation] = await ctx.tx
      .select({ principalId: automations.principalId })
      .from(automations)
      .where(eq(automations.id, latest.automationId));
    const principal = automation ? await loadPrincipalRow(ctx.tx, automation.principalId) : undefined;
    const postCtx = principal
      ? applyContext(ctx, { ...ctx, actor: toActor(principal), decision: null, requirement: null })
      : ctx;
    sortedLine ??= tServer(await burrowLocale(ctx.services, ctx.burrow.id), 'automations.finding.sortedNow');
    const posted = await postInRunThread(postCtx, latest, sortedLine, { notify: false });
    if (!posted) continue;
    settledCount += await settleResolvedThreads(postCtx, latest.conversationId, [threadRootId]);
  }
  return settledCount;
}

/**
 * `tracker.finding_seen` (the burrow's tracker principal): upserts one mirrored finding from the tracker.
 * Emits `tracker.item_opened` (kind `finding`) when `fire` is true and the finding is newly seen as `open`
 * or its `reopened` count grew since the last seen value. When `state` is `resolved`, tells any run waiting
 * on a pending approval card that the problem has stopped for now while leaving the card pending.
 */
export const mirrorTrackerFinding = defineCommand({
  name: 'tracker.finding_seen',
  schema: z.object({
    connectionId: z.string(),
    product: z.string().trim().min(1).max(40).default('the tracker'),
    finding: TrackerFinding,
    /** False for first-read overflow beyond the cap and for resolved findings: keeps the row as seen without firing. */
    fire: z.boolean().default(true),
  }),
  async apply(tx, ctx, input) {
    if (!isTrackerPrincipal(await loadPrincipalRow(tx, ctx.actor.id)))
      throw forbidden('Only Whombat’s tracker signer records monitoring findings.');
    const connection = await trackerConnectionRow(tx, ctx.burrow.id, input.connectionId);
    if (!connection) throw notFound('Tracker connection');
    const f = input.finding;
    const title = cleanText(f.title, 300) || `Finding #${f.number}`;
    const summary = cleanText(f.summary, MIRROR_DESCRIPTION_MAX);
    const orgName = f.organization?.name ? cleanText(f.organization.name, 200) || null : null;
    const orgId = f.organization?.id ? cleanText(f.organization.id, 200) || null : null;
    const version = f.version ? cleanText(f.version, 64) || null : null;
    const firstSeenAt = parseDate(f.firstSeenAt, ctx.now);
    const lastSeenAt = parseDate(f.lastSeenAt, firstSeenAt);
    const updatedAt = parseDate(f.updatedAt, lastSeenAt);
    const status = f.state === 'open' ? 'new' : 'closed';
    const priority = findingPriority(f.severity);

    const [existing] = await tx
      .select()
      .from(trackerItems)
      .where(and(eq(trackerItems.connectionId, connection.id), eq(trackerItems.externalId, f.id)))
      .for('update');

    let rowId: string;
    let shouldFire = false;
    let reopened = false;

    if (!existing) {
      rowId = findingRowId();
      await tx.insert(trackerItems).values({
        id: rowId,
        burrowId: ctx.burrow.id,
        connectionId: connection.id,
        externalId: f.id,
        product: input.product,
        number: f.number,
        kind: 'finding',
        title,
        organization: orgName,
        organizationId: orgId,
        environment: f.environment,
        version,
        page: null,
        browser: null,
        status,
        priority,
        hasScreenshot: false,
        hasDiagnostics: true,
        description: summary,
        expected: '',
        reportedAt: firstSeenAt,
        mirroredAt: ctx.now,
        seenStatus: f.state,
        seenUpdatedAt: updatedAt,
        findingSeverity: f.severity,
        findingSource: f.source,
        findingState: f.state,
        findingFirstSeenAt: firstSeenAt,
        findingLastSeenAt: lastSeenAt,
        findingOccurrences: f.occurrences,
        findingReopened: f.reopened,
      });
      shouldFire = input.fire && f.state === 'open';
    } else {
      rowId = existing.id;
      const prevReopened = existing.findingReopened ?? 0;
      reopened = f.reopened > prevReopened;
      shouldFire = input.fire && f.state === 'open' && reopened;
      await tx
        .update(trackerItems)
        .set({
          product: input.product,
          number: f.number,
          title,
          organization: orgName,
          organizationId: orgId,
          environment: f.environment,
          version,
          status,
          priority,
          description: summary,
          seenStatus: f.state,
          seenUpdatedAt: updatedAt,
          findingSeverity: f.severity,
          findingSource: f.source,
          findingState: f.state,
          findingFirstSeenAt: firstSeenAt,
          findingLastSeenAt: lastSeenAt,
          findingOccurrences: f.occurrences,
          findingReopened: Math.max(prevReopened, f.reopened),
        })
        .where(eq(trackerItems.id, existing.id));
    }

    if (shouldFire) {
      await ctx.emit({
        type: 'tracker.item_opened',
        kind: 'System',
        text: `${reopened ? 'Reopened' : 'New'} finding #${f.number} in ${connection.label}`,
        where: connection.label,
        payload: {
          rowId,
          connectionId: connection.id,
          reportId: f.id,
          number: f.number,
          type: 'finding',
          reopened: f.reopened,
        },
      });
    }

    const resolvedNotified =
      f.state === 'resolved' ? await notifyResolvedWaitingRuns(ctx, connection.id, f.id) : 0;
    const resolvedSettled =
      f.state === 'resolved' && f.source !== 'checkup' && existing?.findingSource !== 'checkup'
        ? await settleResolvedSetupRuns(ctx, connection.id, f.id)
        : 0;

    return { rowId, fired: shouldFire, resolvedNotified, resolvedSettled };
  },
});
