/**
 * Saving the owner's year-end checklist (`finance.yearEndSave`; docs/architecture/finance.md, plan item 18). Owner only,
 * with no assistant form: these are facts only the owner can state. A save carries the fields its screen shows and
 * keeps the others; null clears one. It is checked against the version the owner read, so two screens never overwrite
 * each other unseen. The signed event carries ids and counts only, never an answer.
 */
import { FinanceYearEndSaveBody, type JsonObject, type YearEndAnswers } from '@whombat/core';
import {
  cleanYearEndAnswers,
  yearEndFieldsFor,
  yearEndOpenFor,
  yearEndProgress,
  yearEndWindow,
} from '@whombat/core/finance';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeYearEnds } from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { dayIn } from '../dates';
import { financeCommand, publishFinanceChanged, staleError } from '../module';
import { yearEndCurrentAccount, yearEndFormOf, yearEndView } from '../reports/year-end';
import type { AdministrationRow } from '../views';

async function administration(tx: Tx, burrowId: string, id: string): Promise<AdministrationRow> {
  const [row] = await tx
    .select()
    .from(financeAdministrations)
    .where(and(eq(financeAdministrations.id, id), eq(financeAdministrations.burrowId, burrowId)));
  if (!row) throw notFound('Administration');
  return row;
}

export const financeYearEndSave = financeCommand({
  name: 'finance_year_end_save',
  schema: FinanceYearEndSaveBody,
  // No `assistant`: every agent is refused, the owner answers these themselves.
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await administration(tx, ctx.burrow.id, input.administrationId);
    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    // Only a year whose checklist has opened: from its last quarter, never before the books' first year.
    if (!yearEndOpenFor(input.fiscalYear, today, admin)) {
      const { opensOn } = yearEndWindow(input.fiscalYear, admin.fiscalYearStartMonth);
      throw badRequest(`This year’s questions open on ${opensOn}.`);
    }
    const [row] = await tx
      .select()
      .from(financeYearEnds)
      .where(and(eq(financeYearEnds.adminId, admin.id), eq(financeYearEnds.fiscalYear, input.fiscalYear)))
      .for('update');
    if ((row?.version ?? 0) !== input.expectedVersion) {
      const current = yearEndView(
        admin,
        input.fiscalYear,
        row ?? null,
        await yearEndCurrentAccount(tx, admin, input.fiscalYear),
      );
      throw staleError(current as unknown as JsonObject);
    }
    const formKind = yearEndFormOf(admin);
    // The fields sent replace theirs and null clears one; the form's own are then cleaned (a follow-up only under its
    // answer), and the rest (another form's, a newer app's) stay as they were for the day they count again.
    const merged: Record<string, unknown> = { ...(row?.answers ?? {}), ...input.answers };
    for (const [k, v] of Object.entries(merged))
      if (v === null || v === undefined || v === '') delete merged[k];
    const own = yearEndFieldsFor(formKind);
    const answers: YearEndAnswers = {
      ...Object.fromEntries(Object.entries(merged).filter(([k]) => !own.has(k))),
      ...cleanYearEndAnswers(merged, formKind),
    };
    const handedOverAt =
      input.handedOver === undefined
        ? (row?.handedOverAt ?? null)
        : input.handedOver
          ? (row?.handedOverAt ?? ctx.now)
          : null;
    const version = (row?.version ?? 0) + 1;
    const [saved] = row
      ? await tx
          .update(financeYearEnds)
          .set({ answers, handedOverAt, version, updatedAt: ctx.now, updatedBy: ctx.actor.id })
          .where(and(eq(financeYearEnds.adminId, admin.id), eq(financeYearEnds.fiscalYear, input.fiscalYear)))
          .returning()
      : await tx
          .insert(financeYearEnds)
          .values({
            burrowId: ctx.burrow.id,
            adminId: admin.id,
            fiscalYear: input.fiscalYear,
            answers,
            handedOverAt,
            version,
            createdAt: ctx.now,
            updatedAt: ctx.now,
            updatedBy: ctx.actor.id,
          })
          .returning();
    if (!saved) throw notFound('Year-end checklist');
    const { answered, total } = yearEndProgress(cleanYearEndAnswers(answers, formKind), formKind);
    await ctx.emit({
      type: 'finance.year_end_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: admin.id,
        fiscalYear: input.fiscalYear,
        answered,
        total,
        handedOver: handedOverAt !== null,
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['reports']);
    return {
      checklist: yearEndView(
        admin,
        input.fiscalYear,
        saved,
        await yearEndCurrentAccount(tx, admin, input.fiscalYear),
      ),
    };
  },
});

export const FINANCE_YEAR_END_COMMANDS = [financeYearEndSave];
