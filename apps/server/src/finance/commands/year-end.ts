/**
 * Saving the owner's year-end checklist (`finance.yearEndSave`; docs/architecture/finance.md, plan item 18). Owner only,
 * with no assistant form: these are facts only the owner can state. A save carries the fields the owner changed and
 * keeps the others; null clears one. Only the legal form's own fields are taken from it, and stored answers outside
 * them stay as they are. It is checked against the version, the legal form, the currency and the fiscal year's first
 * day the owner read, so two screens never overwrite each other unseen and a change in Settings never drops an answer
 * being typed or puts it in other money or another year. The owner's own figure for 31 December is taken only once
 * that day has ended. The signed event carries ids and counts only, never an answer.
 */
import { FinanceYearEndSaveBody, type JsonObject, type YearEndAnswers } from '@whombat/core';
import {
  cleanYearEndAnswers,
  mergeYearEndAnswers,
  yearEndAfterBusiness,
  yearEndBeforeBooks,
  yearEndDecember31Ended,
  yearEndDividendDayWrong,
  yearEndOpenFor,
  yearEndOtherFormTopics,
  yearEndProgress,
  yearEndWindow,
} from '@whombat/core/finance';
import { and, eq, isNotNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeYearEnds } from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { dayIn } from '../dates';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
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
    const at = { today: dayIn(ctx.now, ctx.burrow.timeZone), timeZone: ctx.burrow.timeZone };
    const { today } = at;
    const [row] = await tx
      .select()
      .from(financeYearEnds)
      .where(and(eq(financeYearEnds.adminId, admin.id), eq(financeYearEnds.fiscalYear, input.fiscalYear)))
      .for('update');
    const formKind = yearEndFormOf(admin);
    const { from, to } = yearEndWindow(input.fiscalYear, admin.fiscalYearStartMonth);
    // Another version, or another legal form, currency or fiscal year than the owner answered under: refused with the
    // checklist as it is now, so their typing is kept and they save again knowingly.
    if (
      (row?.version ?? 0) !== input.expectedVersion ||
      formKind !== input.expectedFormKind ||
      admin.baseCurrency !== input.expectedCurrency ||
      from !== input.expectedFrom
    ) {
      const current = yearEndView(
        admin,
        input.fiscalYear,
        row ?? null,
        await yearEndCurrentAccount(tx, admin, input.fiscalYear, today),
        at,
      );
      throw staleError(current as unknown as JsonObject);
    }
    // Only a year whose checklist has opened: from its last quarter, never before the books' first year. Checked after
    // staleness, so a fiscal year moved in Settings while the owner typed answers with the checklist as it is now.
    if (yearEndBeforeBooks(input.fiscalYear, admin))
      throw badRequest(
        `This business’s books start on ${admin.startDate}, so there are no questions for an earlier year.`,
      );
    if (yearEndAfterBusiness(input.fiscalYear, admin))
      throw badRequest(
        `This business stopped on ${admin.endedOn}, so there are no questions for a later year.`,
      );
    if (!yearEndOpenFor(input.fiscalYear, today, admin)) {
      const { opensOn } = yearEndWindow(input.fiscalYear, admin.fiscalYearStartMonth);
      throw badRequest(`This year’s questions open on ${opensOn}.`);
    }
    // No figure for a day that hasn't ended: what the account stands at on 31 December is known only after it.
    const typed = input.answers.currentAccountEnd ?? input.answers.currentAccountEndAmount ?? null;
    if (typed !== null && !yearEndDecember31Ended(input.fiscalYear, today))
      throw badRequest('The current account on 31 December can be given once that day has passed.');
    // The form's own fields sent replace theirs and null clears one, then they are cleaned (a follow-up only under its
    // answer); stored answers outside the form (another form's, a newer app's) stay as they were for the day they
    // count again, and a field outside the form is never taken from the save.
    const answers: YearEndAnswers = mergeYearEndAnswers(
      row?.answers ?? {},
      input.answers,
      formKind,
      input.clearOtherForms === true,
    );
    // A dividend is asked about the year it was made available in, so the day kept lies inside that fiscal year; one
    // sent under a *No* is dropped above, not checked.
    if (yearEndDividendDayWrong(answers.dividendDate, { from, to }))
      throw badRequest(`The dividend’s day is a day inside this fiscal year, from ${from} to ${to}.`);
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
        await yearEndCurrentAccount(tx, admin, input.fiscalYear, today),
        at,
      ),
    };
  },
});

/**
 * A settings change that would move saved year-end answers is refused: the answers are stored per fiscal year (named by
 * the year it starts in) and their amounts in the books' currency, so another currency or another month the year starts
 * in would put them on other days or in other money, and a later first day would leave their year before the books.
 * Answers count while any are stored, or the year went to the accountant (`yearEndHasAnswers`, the rule the open years
 * follow too). The refusal names the years, and whether some answers are another legal form's, which Reports names
 * with a way to clear them.
 */
export async function refuseWhileYearEndSaved(
  tx: Tx,
  admin: Pick<AdministrationRow, 'id' | 'fiscalYearStartMonth' | 'formKind'>,
  changed: { baseCurrency?: boolean; fiscalYearStartMonth?: boolean; startDate?: string | undefined },
): Promise<void> {
  const saved = await tx
    .select({ fiscalYear: financeYearEnds.fiscalYear, answers: financeYearEnds.answers })
    .from(financeYearEnds)
    .where(
      and(
        eq(financeYearEnds.adminId, admin.id),
        or(isNotNull(financeYearEnds.handedOverAt), sql`${financeYearEnds.answers} <> '{}'::jsonb`),
      ),
    );
  if (saved.length === 0) return;
  const first = Math.min(...saved.map((r) => r.fiscalYear));
  const field = changed.baseCurrency
    ? 'baseCurrency'
    : changed.fiscalYearStartMonth
      ? 'fiscalYearStartMonth'
      : changed.startDate !== undefined &&
          yearEndBeforeBooks(first, {
            fiscalYearStartMonth: admin.fiscalYearStartMonth,
            startDate: changed.startDate,
          })
        ? 'startDate'
        : null;
  if (!field) return;
  // The years in the way: every saved one, or for a later first day those it would leave before the books.
  const blocking =
    field === 'startDate'
      ? saved.filter((r) =>
          yearEndBeforeBooks(r.fiscalYear, {
            fiscalYearStartMonth: admin.fiscalYearStartMonth,
            startDate: changed.startDate ?? '',
          }),
        )
      : saved;
  const fiscalYears = [...new Set(blocking.map((r) => r.fiscalYear))].sort((a, b) => a - b);
  const formKind = yearEndFormOf(admin);
  const otherForm = blocking.some((r) => yearEndOtherFormTopics(r.answers, formKind).length > 0);
  throw financeError(
    'in_use',
    `Year-end answers are saved for ${fiscalYears.join(', ')}${otherForm ? ', some from another legal form' : ''}. Clear them in Reports → For your accountant first (reopen a year handed over), then change this.`,
    { field, reason: 'year_end_saved', fiscalYears, otherForm },
  );
}

export const FINANCE_YEAR_END_COMMANDS = [financeYearEndSave];
