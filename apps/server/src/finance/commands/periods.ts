/**
 * Closing and reopening a month of Finance's books, as commands (docs/architecture/finance.md). Kept apart from the
 * other settings in `settings.ts` so that file stays under the file-size cap.
 */
import { FinanceAdministrationId, MonthKey } from '@whombat/core';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { financePeriods, financeProposals } from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { conflict } from '../../lib/errors';
import { askCloseMonth, askReopenMonth } from '../assistant/cards';
import { linkBehindMonth } from '../bank-link/close';
import { reopenBankLinesForMatching } from '../booking/bank-lines';
import { monthRange } from '../dates';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import { afterVatBooksChanged } from '../vat-filing/refresh';
import { lockAdministration, refuseWhileOpeningUnfinished } from './settings';

/* Closed months ------------------------------------------------------------------------------------------------- */

const PeriodInput = z.object({ administrationId: FinanceAdministrationId, period: MonthKey });

export const financeClosePeriod = financeCommand({
  name: 'finance_close_period',
  schema: PeriodInput.extend({
    /** The owner confirmed closing while the bank link may still bring lines into the month. */
    evenIfLinkBehind: z.boolean().optional(),
  }),
  assistant: askCloseMonth,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    const month = monthRange(input.period);
    const [before] = await tx
      .select()
      .from(financePeriods)
      .where(and(eq(financePeriods.adminId, admin.id), eq(financePeriods.startsOn, month.startsOn)));
    if (before?.status === 'closed') return { month, row: before };
    // Late lines the bank link may still bring would land in a closed month: the owner confirms first. A yes to the
    // assistant's card is that confirmation: the card says when the link is behind, and holds only while it still does.
    if (!input.evenIfLinkBehind && !ctx.approvalId) {
      const through = await linkBehindMonth(tx, ctx.burrow.id, admin.id, month.endsOn);
      if (through !== undefined)
        throw financeError(
          'bank_link_behind_month',
          'The bank link hasn’t brought in every line of this month yet.',
          { through },
        );
    }
    // A closed month keeps what it shows. While an opening balance is half imported, every month would keep half of it
    // (the opening month its lines, the later ones what they carry), and the rest could no longer be posted.
    await refuseWhileOpeningUnfinished(tx, admin.id);
    const values = { status: 'closed' as const, closedAt: ctx.now, closedBy: ctx.actor.id };
    const [row] = before
      ? await tx
          .update(financePeriods)
          .set(values)
          .where(and(eq(financePeriods.adminId, admin.id), eq(financePeriods.startsOn, month.startsOn)))
          .returning()
      : await tx
          .insert(financePeriods)
          .values({ burrowId: ctx.burrow.id, adminId: admin.id, ...month, ...values })
          .returning();
    if (!row) throw new Error('period not stored');
    await ctx.emit({
      type: 'finance.period_closed',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, period: input.period },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['periods', 'reports']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    // A VAT settlement waiting for approval moves to the first open day after the closed month.
    await afterVatBooksChanged(tx, ctx, ownerId, admin.id, []);
    return { month, row };
  },
});

export const financeReopenPeriod = financeCommand({
  name: 'finance_reopen_period',
  schema: PeriodInput.extend({ reason: z.string().trim().min(1).max(300) }),
  assistant: askReopenMonth,
  async apply(tx, ctx, input, { ownerId }) {
    const admin = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    const month = monthRange(input.period);
    const where = and(eq(financePeriods.adminId, admin.id), eq(financePeriods.startsOn, month.startsOn));
    const [before] = await tx.select().from(financePeriods).where(where);
    if (before?.status !== 'closed') throw conflict('That month isn’t closed.');
    const [row] = await tx
      .update(financePeriods)
      .set({ status: 'reopened', reopenedAt: ctx.now, reopenedBy: ctx.actor.id, reason: input.reason })
      .where(where)
      .returning();
    if (!row) throw new Error('period not stored');
    // Approved but not posted bookings dated in the month are looked at again: they go back to draft.
    const back = await tx
      .update(financeProposals)
      .set({
        status: 'draft',
        version: sql`${financeProposals.version} + 1`,
        approvedSnapshot: null,
        approvedAt: null,
        approvedBy: null,
        decisionRef: null,
        updatedAt: ctx.now,
      })
      .where(
        and(
          eq(financeProposals.adminId, admin.id),
          eq(financeProposals.status, 'approved'),
          gte(financeProposals.entryDate, month.startsOn),
          lte(financeProposals.entryDate, month.endsOn),
        ),
      )
      .returning({ id: financeProposals.id });
    // `new` bank lines in the reopened month (on or after the books' first day, and on or before a stopped business's
    // stop day) that never had a rejected or reversed draft have their looked-at mark cleared and go back to matching.
    await reopenBankLinesForMatching(tx, ctx, admin.id, {
      from: month.startsOn > admin.startDate ? month.startsOn : admin.startDate,
      to: admin.endedOn && admin.endedOn < month.endsOn ? admin.endedOn : month.endsOn,
    });
    await ctx.emit({
      type: 'finance.period_reopened',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, period: input.period, proposalsToDraft: back.length },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['periods', 'proposals', 'reports']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
    await afterVatBooksChanged(tx, ctx, ownerId, admin.id, []);
    return { month, row, proposalsToDraft: back.length };
  },
});

export const FINANCE_PERIOD_COMMANDS = [financeClosePeriod, financeReopenPeriod];
