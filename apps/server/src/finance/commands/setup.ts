/**
 * The owner leaves a fact of To do's setup list out for good, or puts it off for four weeks with *Later*
 * (`finance.setupDismiss`, docs/architecture/finance.md, “To do and the overview”): a bank account without statements,
 * statements that stop before the next return's period ends, the opening balance, earlier returns. Kept per business by
 * the fact's key; To do shows it no more, or not before the day the box picked. Owner only, no assistant form: what
 * the list asks is the owner's to answer. The event names the business and the kind of fact only.
 */
import { FinanceAdministrationId, FinanceSetupKey } from '@whombat/core';
import { setupLaterUntil } from '@whombat/core/finance';
import { and, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { financeAdministrations, financeSetupDismissals } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { dayIn } from '../dates';
import { financeCommand, publishFinanceChanged } from '../module';

export const financeSetupDismiss = financeCommand({
  name: 'finance_setup_dismiss',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    key: FinanceSetupKey,
    later: z.literal(true).optional(),
  }),
  async apply(tx, ctx, input, { ownerId }) {
    const [admin] = await tx
      .select({ id: financeAdministrations.id })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      );
    if (!admin) throw notFound('Administration');
    // The box picks the day *Later* asks again, on its own calendar.
    const until = input.later ? setupLaterUntil(dayIn(ctx.now, ctx.burrow.timeZone)) : null;
    // Left out for good stays so: the same press again changes nothing, and *Later* never turns it back into a
    // question. A fact put off is put off again from today, or left out for good by a *No*.
    await tx
      .insert(financeSetupDismissals)
      .values({
        burrowId: ctx.burrow.id,
        adminId: admin.id,
        key: input.key,
        dismissedAt: ctx.now,
        dismissedBy: ctx.actor.id,
        until,
      })
      .onConflictDoUpdate({
        target: [financeSetupDismissals.adminId, financeSetupDismissals.key],
        set: { dismissedAt: ctx.now, dismissedBy: ctx.actor.id, until },
        setWhere: isNotNull(financeSetupDismissals.until),
      });
    const [stored] = await tx
      .select({ until: financeSetupDismissals.until })
      .from(financeSetupDismissals)
      .where(and(eq(financeSetupDismissals.adminId, admin.id), eq(financeSetupDismissals.key, input.key)));
    const putOffUntil = stored?.until ?? null;
    await ctx.emit({
      type: 'finance.setup_dismissed',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: admin.id,
        fact: input.key.split(':')[0] ?? input.key,
        ...(putOffUntil ? { later: true } : {}),
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['administrations']);
    return { administrationId: admin.id, key: input.key, ...(putOffUntil ? { until: putOffUntil } : {}) };
  },
});

export const FINANCE_SETUP_COMMANDS = [financeSetupDismiss];
