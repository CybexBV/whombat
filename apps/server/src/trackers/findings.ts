/**
 * Proactive monitoring findings (docs/decisions/report-trackers.md): mirroring findings from a tracker's
 * `findings` endpoint, firing `tracker.item_opened` once per new open finding or reopened count increase, and
 * posting a one-line notice in a waiting run's thread if the finding resolves while its "Fix it" card still waits.
 */
import { cleanText, randomIdBody } from '@whombat/core';
import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { postInRunThread } from '../automations/steps/thread';
import { applyContext } from '../commit/pipeline';
import { type ApplyContext, defineCommand } from '../commit/types';
import {
  approvals,
  automationRunSteps,
  automationRuns,
  automations,
  messages,
  trackerItems,
} from '../db/schema/index';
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

    return { rowId, fired: shouldFire, resolvedNotified };
  },
});
