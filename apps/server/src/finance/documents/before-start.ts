/**
 * Documents dated before a business's first day (docs/architecture/finance.md): they can never be booked in these
 * books, so booking drafts nothing for them and To do groups them once per business with *Set aside*. One tap sets
 * aside every eligible pre-start document in that business (`status = 'not_invoice'`, `before_start_at = now`,
 * `set_aside_at = null` so they stay in the archive and Files marked as before the books) and supersedes any untouched
 * rule-made draft of them, while leaving any edited, person-made or assistant-made draft untouched. A receipt's payment
 * that waited for such a draft goes with it, as when any change lets a draft go. When the business's first day moves
 * earlier, those now inside the books come back by themselves (`reopenBeforeStartDossiers`).
 */
import {
  FINANCE_BEFORE_START_MAX,
  FinanceAdministrationId,
  type FinanceBeforeStartSetAsideDone,
  FinanceDate,
} from '@whombat/core';
import { and, asc, count, eq, inArray, isNotNull, isNull, not, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeDossiers, financeProposals } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { dayIn } from '../dates';
import { financeCommand, publishFinanceChanged, staleError } from '../module';
import { followReceiptPayment, withoutLine } from '../receipts/follow';
import { saveDossier } from './save';

/** Dossier statuses that wait for the owner or booking (settled statuses never wait). */
export const BEFORE_START_WAITING_STATUSES = ['new', 'needs_review', 'ready', 'proposed', 'error'] as const;

/**
 * Whether a live proposal is an untouched rule-made draft that *Set aside* supersedes along with its pre-start
 * document. Anything the owner or assistant made, edited, or approved stays untouched.
 */
export function isUntouchedRuleDraft(proposal: {
  status: string;
  madeBy: string;
  edited: boolean;
  version: number;
}): boolean {
  return (
    proposal.status === 'draft' && proposal.madeBy === 'rule' && !proposal.edited && proposal.version === 1
  );
}

/** Whether a calendar date string is strictly before `startDate`. */
export function isDateBeforeStart(issueDate: string | null | undefined, startDate: string): boolean {
  return typeof issueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(issueDate) && issueDate < startDate;
}

/** SQL: the dossier's invoice date is a day before `startDate`; false when it has none (`isDateBeforeStart`). */
export const datedBeforeStartSql = (startDate: string) =>
  sql`coalesce((${financeDossiers.fields}->>'issueDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and (${financeDossiers.fields}->>'issueDate') < ${startDate}, false)`;

/** SQL predicate: the dossier has a live proposal that is NOT an untouched rule-made draft (stays untouched). */
const HAS_PROTECTED_PROPOSAL = sql`exists (
  select 1 from ${financeProposals} p
  where p.dossier_id = ${financeDossiers.id}
    and p.status in ('draft', 'approved')
    and not (p.status = 'draft' and p.made_by = 'rule' and p.edited = false and p.version = 1)
)`;

export const financeSetAsideBeforeStart = financeCommand({
  name: 'finance_set_aside_before_start',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    expectedStartDate: FinanceDate,
  }),
  async apply(tx, ctx, input, { ownerId }): Promise<FinanceBeforeStartSetAsideDone> {
    const [admin] = await tx
      .select({ id: financeAdministrations.id, startDate: financeAdministrations.startDate })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!admin) throw notFound('Administration');
    if (admin.startDate !== input.expectedStartDate) {
      throw staleError({ startDate: admin.startDate });
    }

    const baseWhere = and(
      eq(financeDossiers.burrowId, ctx.burrow.id),
      eq(financeDossiers.adminId, admin.id),
      inArray(financeDossiers.status, [...BEFORE_START_WAITING_STATUSES]),
      datedBeforeStartSql(admin.startDate),
      isNull(financeDossiers.setAsideAt),
      isNull(financeDossiers.beforeStartAt),
    );

    const [[skippedRow], eligibleRows] = await Promise.all([
      tx.select({ n: count() }).from(financeDossiers).where(and(baseWhere, HAS_PROTECTED_PROPOSAL)),
      tx
        .select()
        .from(financeDossiers)
        .where(and(baseWhere, not(HAS_PROTECTED_PROPOSAL)))
        .orderBy(
          asc(sql`${financeDossiers.fields}->>'issueDate'`),
          asc(financeDossiers.createdAt),
          asc(financeDossiers.id),
        )
        .limit(FINANCE_BEFORE_START_MAX + 1)
        .for('update'),
    ]);

    const hasMore = eligibleRows.length > FINANCE_BEFORE_START_MAX;
    const batch = eligibleRows.slice(0, FINANCE_BEFORE_START_MAX);
    let skippedEdited = Number(skippedRow?.n ?? 0);
    let remaining = 0;
    if (hasMore) {
      const [totalEligible] = await tx
        .select({ n: count() })
        .from(financeDossiers)
        .where(and(baseWhere, not(HAS_PROTECTED_PROPOSAL)));
      remaining = Math.max(0, Number(totalEligible?.n ?? batch.length) - batch.length);
    }

    const batchIds = batch.map((r) => r.id);
    const liveProposals =
      batchIds.length > 0
        ? await tx
            .select({
              id: financeProposals.id,
              dossierId: financeProposals.dossierId,
              status: financeProposals.status,
              madeBy: financeProposals.madeBy,
              edited: financeProposals.edited,
              version: financeProposals.version,
            })
            .from(financeProposals)
            .where(
              and(
                inArray(financeProposals.dossierId, batchIds),
                inArray(financeProposals.status, ['draft', 'approved']),
              ),
            )
            .for('update')
        : [];
    const proposalsByDossier = new Map<string, (typeof liveProposals)[number][]>();
    for (const p of liveProposals) {
      if (!p.dossierId) continue;
      const list = proposalsByDossier.get(p.dossierId) ?? [];
      list.push(p);
      proposalsByDossier.set(p.dossierId, list);
    }

    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    let setAside = 0;
    let supersededDrafts = 0;
    for (const row of batch) {
      const live = proposalsByDossier.get(row.id) ?? [];
      if (live.some((p) => !isUntouchedRuleDraft(p))) {
        skippedEdited += 1;
        continue;
      }
      if (live.length > 0) {
        await tx
          .update(financeProposals)
          .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
          .where(
            inArray(
              financeProposals.id,
              live.map((p) => p.id),
            ),
          );
        supersededDrafts += live.length;
        // A receipt's payment drafted for that draft goes too, before the receipt lets its bank line go.
        await followReceiptPayment(tx, ctx, row.id, ownerId);
      }
      await saveDossier(
        tx,
        ctx,
        {
          ...row,
          version: row.version + 1,
          status: 'not_invoice',
          duplicateOf: null,
          setAsideAt: null,
          privateAt: null,
          beforeStartAt: ctx.now,
          receipt: withoutLine(row.receipt),
        },
        {
          ownerId,
          plan: { today, promote: false, duplicates: 'keep' },
          settled: { by: ctx.actor.id, answer: { action: 'before_start' } },
          from: row.adminId,
        },
      );
      setAside += 1;
    }

    if (setAside > 0 || supersededDrafts > 0) {
      await ctx.emit({
        type: 'finance.before_start_set_aside',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          administrationId: admin.id,
          startDate: admin.startDate,
          setAside,
          supersededDrafts,
          skippedEdited,
          remaining,
        },
      });
      publishFinanceChanged(ctx, ownerId, admin.id, [
        'dossiers',
        'proposals',
        'questions',
        'documents',
        ...(supersededDrafts > 0 ? (['bank'] as const) : []),
      ]);
    }

    return { setAside, supersededDrafts, skippedEdited, remaining };
  },
});

/**
 * When a business's first day moves earlier, the documents set aside as before the books that are dated on or after the
 * new first day come back: the mark goes and each is planned again as on arrival, so one with nothing missing is ready
 * and booking drafts it as it drafts the others, and one that needs the owner waits in *Needs a look*. Those still
 * before the new first day stay set aside. In a business that stopped (`endedOn`), one dated after its stop day isn't
 * that business's to draft: it comes back without becoming ready, for routing to place again. Says how many came back,
 * and how many of them after the stop day.
 */
export async function reopenBeforeStartDossiers(
  tx: Tx,
  ctx: ApplyContext,
  ownerId: string,
  adminId: string,
  startDate: string,
  endedOn: string | null = null,
): Promise<{ back: number; afterStop: number }> {
  const rows = await tx
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, ctx.burrow.id),
        eq(financeDossiers.adminId, adminId),
        eq(financeDossiers.status, 'not_invoice'),
        isNotNull(financeDossiers.beforeStartAt),
        sql`(${financeDossiers.fields}->>'issueDate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
        sql`(${financeDossiers.fields}->>'issueDate') >= ${startDate}`,
      ),
    )
    .orderBy(
      asc(sql`${financeDossiers.fields}->>'issueDate'`),
      asc(financeDossiers.createdAt),
      asc(financeDossiers.id),
    )
    .for('update');
  const today = dayIn(ctx.now, ctx.burrow.timeZone);
  let afterStop = 0;
  for (const row of rows) {
    const pastStop = endedOn !== null && (row.fields.issueDate as string) > endedOn;
    if (pastStop) afterStop++;
    await saveDossier(
      tx,
      ctx,
      { ...row, version: row.version + 1, status: 'new', duplicateOf: null, beforeStartAt: null },
      {
        ownerId,
        plan: { today, promote: !pastStop, duplicates: 'keep' },
        settled: { by: null },
        from: row.adminId,
      },
    );
  }
  return { back: rows.length, afterStop };
}
