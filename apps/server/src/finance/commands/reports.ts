/**
 * Reports' changes (docs/architecture/finance.md): keeping the differences with the accountant's figures up to date
 * when the comparison is read, explaining one (against the amounts the owner saw: a difference whose amounts changed
 * since is refused as stale, with the difference as it is now), and setting the accountant's VAT return for a period
 * by hand.
 */
import {
  FinanceAdministrationId,
  FinanceDifferenceExplainBody,
  FinanceDifferenceId,
  FinanceReferenceVatBody,
  type JsonObject,
  PeriodKey,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeDifferences, financeReferenceVat } from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { askExplain } from '../assistant/cards';
import { referenceVatPeriodProblems } from '../imports/reference-vat';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import {
  compareFigures,
  storedDifferences,
  toFinanceDifference,
  trackDifferences,
} from '../reports/comparison';
import { vatCadence } from '../vat-filing/cadence';
import type { AdministrationRow } from '../views';

async function administration(tx: Tx, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await tx
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

/**
 * Keeps the differences of a period in line with the figures the comparison just read. The figures come from the
 * read that preceded it; they are worked out again here, inside the lock, so nothing written in between is missed.
 */
export const financeTrackDifferences = financeCommand({
  name: 'finance_track_differences',
  schema: z.object({ administrationId: FinanceAdministrationId, period: PeriodKey }),
  // Reading the comparison keeps its differences, for the assistant as for the owner's screen.
  assistant: 'direct',
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    const figures = await compareFigures(tx, admin, input.period);
    // Half the accountant's figures compare with nothing: the differences wait until their import is done.
    if (figures.waiting) return { figures, differences: await storedDifferences(tx, admin.id, input.period) };
    const rows = await trackDifferences(
      tx,
      { burrowId: ctx.burrow.id, now: ctx.now },
      admin.id,
      input.period,
      figures.rows,
    );
    publishFinanceChanged(ctx, ownerId, admin.id, ['reports']);
    return { figures, differences: rows };
  },
});

export const financeExplainDifference = financeCommand({
  name: 'finance_explain_difference',
  schema: FinanceDifferenceExplainBody.extend({ differenceId: FinanceDifferenceId }),
  // Explaining closes a difference: the owner says yes to the assistant's words first.
  assistant: askExplain,
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .select()
      .from(financeDifferences)
      .where(
        and(eq(financeDifferences.id, input.differenceId), eq(financeDifferences.burrowId, ctx.burrow.id)),
      )
      .for('update');
    if (!row) throw notFound('Difference');
    // The books or the accountant's figures may have moved since the owner looked: explain only what they saw.
    const admin = await administration(tx, ctx.burrow.id, row.adminId);
    const figures = await compareFigures(tx, admin, row.periodKey);
    if (figures.waiting) throw staleError(toFinanceDifference(row) as unknown as JsonObject);
    const now = figures.rows.find((f) => f.scope === row.scope && f.key === row.key);
    const current = { ours: now?.ours ?? 0, theirs: now?.theirs ?? 0 };
    if (
      current.ours !== input.ours ||
      current.theirs !== input.theirs ||
      row.ours !== input.ours ||
      row.theirs !== input.theirs
    ) {
      throw staleError({
        ...toFinanceDifference(row),
        ours: current.ours,
        theirs: current.theirs,
        status: current.ours === current.theirs ? row.status : 'open',
      } as unknown as JsonObject);
    }
    const [updated] = await tx
      .update(financeDifferences)
      .set({
        status: 'explained',
        explanation: input.explanation,
        explainedOurs: input.ours,
        explainedTheirs: input.theirs,
        explainedAt: ctx.now,
        explainedBy: ctx.actor.id,
        updatedAt: ctx.now,
      })
      .where(eq(financeDifferences.id, row.id))
      .returning();
    if (!updated) throw notFound('Difference');
    await ctx.emit({
      type: 'finance.difference_explained',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: row.adminId, differenceId: row.id },
    });
    publishFinanceChanged(ctx, ownerId, row.adminId, ['reports']);
    return updated;
  },
});

/** The accountant's return for a period, as the owner types it: it replaces what was there for that period. */
export const financeSetReferenceVat = financeCommand({
  name: 'finance_set_reference_vat',
  schema: FinanceReferenceVatBody,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    // A Dutch return in euros, for one of the business's own VAT periods: by the cadence it had then, so a quarter from
    // before it went monthly can still take its accountant's figures.
    const wrong = referenceVatPeriodProblems(admin, input.period, await vatCadence(tx, admin));
    if (wrong.some((p) => p.code === 'other_currency'))
      throw financeError(
        'vat_not_eur',
        'The VAT return is in euros; these books are kept in another currency.',
      );
    if (wrong.length > 0)
      throw badRequest('That isn’t one of this business’s VAT periods since its books start.');
    await tx
      .delete(financeReferenceVat)
      .where(and(eq(financeReferenceVat.adminId, admin.id), eq(financeReferenceVat.periodKey, input.period)));
    const rows = [...new Map(input.rubrics.map((r) => [r.rubric, r])).values()].filter(
      (r) => r.base !== null || r.vat !== null,
    );
    if (rows.length > 0)
      await tx.insert(financeReferenceVat).values(
        rows.map((r) => ({
          burrowId: ctx.burrow.id,
          adminId: admin.id,
          periodKey: input.period,
          rubric: r.rubric,
          base: r.base,
          vat: r.vat,
          source: 'manual' as const,
          importId: null,
          updatedAt: ctx.now,
          updatedBy: ctx.actor.id,
        })),
      );
    await ctx.emit({
      type: 'finance.reference_set',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, rubricCount: rows.length },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['reports']);
    return { administrationId: admin.id, period: input.period, rubrics: rows };
  },
});

export const FINANCE_REPORTS_COMMANDS = [
  financeTrackDifferences,
  financeExplainDifference,
  financeSetReferenceVat,
];
