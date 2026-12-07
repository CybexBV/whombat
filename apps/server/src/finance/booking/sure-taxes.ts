/**
 * What Whombat books by itself among the tax payments (docs/architecture/finance.md, “Quick answers”): a waiting payment
 * to or from the tax office whose own words make its answer sure (`sureAnswerOf`, To do's first button) and whose answer
 * is a tax's (`booksByItself`: VAT of its period paid or refunded, corporate tax of its year, payroll tax a payroll run
 * covers, dividend tax or payroll tax for the accountant) is answered and booked as the owner's press and *Book* would
 * book it (`applyBankLineAnswer`, then *Book all*'s checks), its draft saying Whombat booked it (`madeBy: 'rule'`,
 * origin `bookedBy: 'whombat'`). *Decide later*, a net salary and anything without a sure answer wait for the owner.
 *
 * Payroll tax goes to the accountant by itself only for a business that runs no payroll in Whombat (no run in the 13
 * months before): one that does may book this month's run still, and then the payment pays that run off.
 *
 * It runs with the pairs (`sure-pairs.ts`), after them: in matching's transaction before the owner's rules
 * (`finance_match_bank_lines`), and in matching's hourly catch-up and at the server's start (`bookSureEverywhere`), so
 * the tax payments that waited on a box before this release book too. A payment answered before (taken back with
 * *Undo*, a draft the owner rejected) is the owner's; one a document or open invoice fits, or a receipt or invoice may be
 * paid by, is the pairing's; a closed month or a day before the books waits. Each payment in a savepoint: one a check
 * refuses stays in To do with its one-press offer, and the others go on.
 */
import {
  booksByItself,
  DUTCH_DIVIDEND_TAX_IBANS,
  DUTCH_TAX_OFFICE_IBANS,
  isTaxOfficeLine,
  sureAnswerBody,
} from '@whombat/core/finance';
import { and, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeBankLines } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError } from '../../lib/errors';
import type { BankLineRow } from '../bank/views';
import { dayIn } from '../dates';
import { publishFinanceChanged } from '../module';
import { claimedLines } from '../receipts/asks';
import { applyBankLineAnswer } from './answers-command';
import { hasRecentPayroll } from './answers-payroll';
import { approveDraft } from './approve-draft';
import { dayBlockedReason, postingBounds } from './facts';
import { answeredBefore } from './payment-facts';
import { answerFacts } from './same-way';
import { sureAnswerBusinesses, sureAnswerOf } from './sure-answers';

/** The tax office's accounts, as a line's account reads with its spaces taken out. */
const TAX_OFFICE_IBANS = [...DUTCH_TAX_OFFICE_IBANS, ...DUTCH_DIVIDEND_TAX_IBANS];

/** Whether a line is the tax office's, by its account or its name (a dividend tax payment may be by name only). */
const isTaxOfficePayment = (row: BankLineRow): boolean =>
  isTaxOfficeLine(row) || /\bbelastingdienst\b/i.test(row.counterpartyName ?? '');

/** The tax office's payments of a box that wait with no draft: those matching looked at, or every one. */
async function waitingTaxLines(
  tx: Tx,
  burrowId: string,
  lineIds: readonly string[] | undefined,
): Promise<BankLineRow[]> {
  const l = financeBankLines;
  const rows = await tx
    .select()
    .from(l)
    .where(
      and(
        eq(l.burrowId, burrowId),
        eq(l.status, 'new'),
        isNull(l.proposalId),
        ne(l.amount, 0),
        ...(lineIds ? [inArray(l.id, [...lineIds])] : []),
        or(
          inArray(sql`upper(regexp_replace(${l.counterpartyIban}, '\\s', '', 'g'))`, TAX_OFFICE_IBANS),
          ilike(l.counterpartyName, '%belastingdienst%'),
        ),
      ),
    )
    .orderBy(l.bookingDate, l.id);
  return rows.filter(isTaxOfficePayment);
}

/** Books the tax payments in `scope` whose sure answer is certain (see the header), in the caller's transaction. */
export async function bookSureTaxes(
  tx: Tx,
  ctx: ApplyContext,
  scope: { lineIds?: readonly string[] },
  ownerId: string,
): Promise<string[]> {
  if (scope.lineIds?.length === 0) return [];
  const burrowId = ctx.burrow.id;
  const lines = await waitingTaxLines(tx, burrowId, scope.lineIds);
  if (lines.length === 0) return [];
  const today = dayIn(ctx.now, ctx.burrow.timeZone);
  const adminIds = [...new Set(lines.map((l) => l.adminId))];
  const [before, bounds, answerable, claimed, businesses] = await Promise.all([
    answeredBefore(
      tx,
      lines.map((l) => l.id),
    ),
    postingBounds(tx, adminIds),
    Promise.all(
      adminIds.map((a) =>
        answerFacts(
          tx,
          burrowId,
          a,
          lines.filter((l) => l.adminId === a),
        ),
      ),
    ),
    // A payment a receipt or invoice may be paid by is that document's first, as the rules leave it.
    claimedLines(tx, burrowId, lines, today),
    sureAnswerBusinesses(tx, adminIds),
  ]);
  const can = new Map(answerable.flatMap((m) => [...m]));
  const booked: string[] = [];
  const admins = new Set<string>();
  for (const line of lines) {
    const f = can.get(line.id);
    const biz = businesses.get(line.adminId);
    if (before.has(line.id) || claimed.has(line.id) || !f?.canAnswer || f.drafted || f.documentFits || !biz)
      continue;
    const lineBounds = bounds.get(line.adminId);
    if (lineBounds && dayBlockedReason(line.bookingDate, lineBounds)) continue;
    const sure = await sureAnswerOf(tx, burrowId, line, biz, today);
    if (!sure || !booksByItself(sure)) continue;
    // Payroll tax no run covers is the accountant's by itself only where the payroll isn't run in Whombat at all: else
    // this month's run may be booked still, and the payment then pays it off.
    if ('tax' in sure && sure.tax === 'payroll_tax') {
      const refDay = line.bookingDate > today ? line.bookingDate : today;
      if (await hasRecentPayroll(tx, biz.id, refDay, biz.chart)) continue;
    }
    try {
      // Answered and booked as the owner's press and *Book* would, in one savepoint: a check that refuses takes both
      // back, and the payment waits in To do with its one-press offer.
      await ctx.attempt(async () => {
        const { proposal } = await applyBankLineAnswer(
          tx,
          ctx,
          { bankLineId: line.id, body: sureAnswerBody(sure) },
          ownerId,
          { bookedBy: 'whombat' },
        );
        await approveDraft(
          tx,
          ctx,
          {
            proposalId: proposal.id,
            expectedVersion: proposal.version,
            idempotencyKey: `sure_${proposal.id}`,
            checkAsBookAll: true,
          },
          ownerId,
        );
      });
    } catch (error) {
      if (error instanceof ApiError) continue;
      throw error;
    }
    booked.push(line.id);
    admins.add(line.adminId);
  }
  for (const adminId of admins)
    publishFinanceChanged(ctx, ownerId, adminId, ['bank', 'proposals', 'entries']);
  if (booked.length > 0) publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return booked;
}
