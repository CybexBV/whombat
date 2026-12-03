/**
 * Owner-only commands for Finance tax, KVK and accountant-handover dates (item 13).
 *
 * Every write goes through the commit pipeline (`financeCommand`, no assistant tool). Signed events carry only ids,
 * obligation kind, period and booleans/filer — never free-text notes, amounts or personal data. Whombat files nothing.
 */
import {
  DeadlineKind,
  FinanceAdministrationId,
  FinanceDate,
  newId,
  OfficialFiler,
  PeriodKey,
} from '@whombat/core';
import {
  isAllowedDeadlineYear,
  isCalendarDate,
  obligationApplicability,
  periodKind,
  vatCadenceForPeriod,
  vatPeriodChangesFrom,
  vatReturnAppliesForPeriod,
} from '@whombat/core/finance';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  financeAdminChanges,
  financeAdministrations,
  financeDeadlineFilers,
  financeDeadlines,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, badRequest, notFound } from '../../lib/errors';
import { dayIn } from '../dates';
import { loadBusinessDeadlines, toDeadlineAdminFacts } from '../deadlines';
import { financeCommand, publishFinanceChanged } from '../module';

const ANNUAL_KINDS: ReadonlySet<string> = new Set(['ib', 'vpb', 'kvk']);

export const financeDeadlineSet = financeCommand({
  name: 'finance_deadline_set',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    kind: DeadlineKind,
    period: PeriodKey,
    dueDate: FinanceDate.nullable().optional(),
    note: z.string().trim().min(1).max(200).nullable().optional(),
    done: z.boolean().optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [admin] = await tx
      .select()
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      );
    if (!admin) throw notFound('Administration');

    const pKind = periodKind(input.period);
    if (!pKind) throw badRequest('Not a valid period.');
    const periodYear = Number(input.period.slice(0, 4));
    if (!isAllowedDeadlineYear(periodYear)) {
      throw badRequest('Year must be between 1900 and 2999.');
    }
    if (ANNUAL_KINDS.has(input.kind) && pKind !== 'year') {
      throw badRequest('Annual tax and KVK dates take a calendar or fiscal year (YYYY).');
    }
    if (input.dueDate !== undefined && input.dueDate !== null) {
      if (!isCalendarDate(input.dueDate)) throw badRequest('Not a real calendar date.');
      const dueYear = Number(input.dueDate.slice(0, 4));
      if (!isAllowedDeadlineYear(dueYear)) {
        throw badRequest('Year must be between 1900 and 2999.');
      }
    }

    const [existing] = await tx
      .select()
      .from(financeDeadlines)
      .where(
        and(
          eq(financeDeadlines.adminId, admin.id),
          eq(financeDeadlines.kind, input.kind),
          eq(financeDeadlines.period, input.period),
        ),
      );

    const nextDueDate = input.dueDate !== undefined ? input.dueDate : (existing?.dueDate ?? null);
    const nextNote = input.note !== undefined ? input.note : (existing?.note ?? null);
    const nextDoneAt =
      input.done !== undefined
        ? input.done
          ? (existing?.doneAt ?? ctx.now)
          : null
        : (existing?.doneAt ?? null);

    // Clearing a stored row (Remove) is always allowed so owners can clear stale rows after form/filing changes.
    const isClearingAll = nextDueDate === null && nextNote === null && nextDoneAt === null;
    if (!isClearingAll) {
      const adminFacts = toDeadlineAdminFacts(admin);
      if (
        ANNUAL_KINDS.has(input.kind) &&
        obligationApplicability(adminFacts, input.kind) === 'not_applicable'
      ) {
        throw new ApiError('bad_request', 'This filing does not apply to this business.', {
          details: { code: 'not_applicable', reason: 'obligation_not_applicable', kind: input.kind },
        });
      }
      if (input.kind === 'vat') {
        if (!vatReturnAppliesForPeriod(adminFacts, input.period)) {
          throw new ApiError('bad_request', 'This filing does not apply to this business.', {
            details: { code: 'not_applicable', reason: 'obligation_not_applicable', kind: 'vat' },
          });
        }
        // New VAT dates must match the cadence in force for that period (dated vatPeriod changes, else today's).
        if (!existing) {
          const periodChangeRows = await tx
            .select({
              version: financeAdminChanges.version,
              effectiveFrom: financeAdminChanges.effectiveFrom,
              changed: financeAdminChanges.changed,
            })
            .from(financeAdminChanges)
            .where(
              and(
                eq(financeAdminChanges.adminId, admin.id),
                sql`${financeAdminChanges.changed} ? 'vatPeriod'`,
              ),
            )
            .orderBy(asc(financeAdminChanges.version));
          const expected = vatCadenceForPeriod(
            admin.vatPeriod,
            vatPeriodChangesFrom(periodChangeRows),
            input.period,
          );
          if (pKind !== expected) {
            throw new ApiError('bad_request', 'That isn’t one of this business’s VAT periods.', {
              details: {
                code: 'invalid_period',
                reason: 'vat_period_mismatch',
                period: input.period,
                expected,
              },
            });
          }
        }
      }
    }

    if (isClearingAll) {
      if (existing) {
        await tx.delete(financeDeadlines).where(eq(financeDeadlines.id, existing.id));
      }
    } else if (existing) {
      await tx
        .update(financeDeadlines)
        .set({
          dueDate: nextDueDate,
          note: nextNote,
          doneAt: nextDoneAt,
          updatedAt: ctx.now,
        })
        .where(eq(financeDeadlines.id, existing.id));
    } else {
      await tx.insert(financeDeadlines).values({
        id: newId('financeDeadline'),
        burrowId: ctx.burrow.id,
        adminId: admin.id,
        kind: input.kind,
        period: input.period,
        dueDate: nextDueDate,
        note: nextNote,
        doneAt: nextDoneAt,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
    }

    await ctx.emit({
      type: 'finance.deadline_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: admin.id,
        kind: input.kind,
        period: input.period,
        hasDate: nextDueDate !== null,
        done: nextDoneAt !== null,
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['administrations']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);

    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    const loaded = await loadBusinessDeadlines(tx, ctx.burrow.id, today, admin.id);
    const found = loaded.byAdmin
      .get(admin.id)
      ?.deadlines.find((d) => d.kind === input.kind && d.period === input.period);
    if (found) return { deadline: found };
    const obligation = loaded.byAdmin.get(admin.id)?.obligations.find((o) => o.kind === input.kind);
    return {
      deadline: {
        id: null,
        administrationId: admin.id,
        kind: input.kind,
        period: input.period,
        dueDate: null,
        standardDueDate: null,
        noticeDueDate: null,
        dateSource: 'none' as const,
        filer: obligation?.filer ?? admin.officialFiler,
        weekend: false,
        payByDate: null,
        note: null,
        doneAt: null,
        reminded: false,
        overdue: false,
        daysUntil: null,
      },
    };
  },
});

export const financeDeadlineFilerSet = financeCommand({
  name: 'finance_deadline_filer_set',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    kind: DeadlineKind,
    filer: OfficialFiler.nullable(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [admin] = await tx
      .select()
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      );
    if (!admin) throw notFound('Administration');

    if (input.filer === null) {
      await tx
        .delete(financeDeadlineFilers)
        .where(and(eq(financeDeadlineFilers.adminId, admin.id), eq(financeDeadlineFilers.kind, input.kind)));
    } else {
      await tx
        .insert(financeDeadlineFilers)
        .values({
          burrowId: ctx.burrow.id,
          adminId: admin.id,
          kind: input.kind,
          filer: input.filer,
          updatedAt: ctx.now,
        })
        .onConflictDoUpdate({
          target: [financeDeadlineFilers.adminId, financeDeadlineFilers.kind],
          set: { filer: input.filer, updatedAt: ctx.now },
        });
    }

    await ctx.emit({
      type: 'finance.deadline_filer_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: admin.id,
        kind: input.kind,
        filer: input.filer,
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['administrations']);
    publishHomeChanged(ctx, [ownerId], ['needsYou']);

    const today = dayIn(ctx.now, ctx.burrow.timeZone);
    const loaded = await loadBusinessDeadlines(tx, ctx.burrow.id, today, admin.id);
    const obligation = loaded.byAdmin.get(admin.id)?.obligations.find((o) => o.kind === input.kind);
    if (!obligation) throw notFound('Obligation');
    return { obligation };
  },
});

export const FINANCE_DEADLINE_COMMANDS = [financeDeadlineSet, financeDeadlineFilerSet];
