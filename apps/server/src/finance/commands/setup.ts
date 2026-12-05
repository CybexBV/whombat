/**
 * The owner leaves a fact of To do's setup list out for good (`finance.setupDismiss`, docs/architecture/finance.md, “To
 * do and the overview”): a bank account without statements, statements that stop before the next return's period ends,
 * the opening balance, earlier returns. Kept per business by the fact's key; To do shows it no more. Owner only, no
 * assistant form: what the list asks is the owner's to answer. The event names the business and the kind of fact only.
 */
import { FinanceAdministrationId, FinanceSetupKey } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { financeAdministrations, financeSetupDismissals } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { financeCommand, publishFinanceChanged } from '../module';

export const financeSetupDismiss = financeCommand({
  name: 'finance_setup_dismiss',
  schema: z.object({ administrationId: FinanceAdministrationId, key: FinanceSetupKey }),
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
    // Left out once is left out: the same press again changes nothing.
    await tx
      .insert(financeSetupDismissals)
      .values({
        burrowId: ctx.burrow.id,
        adminId: admin.id,
        key: input.key,
        dismissedAt: ctx.now,
        dismissedBy: ctx.actor.id,
      })
      .onConflictDoNothing();
    await ctx.emit({
      type: 'finance.setup_dismissed',
      kind: 'System',
      text: null,
      where: null,
      payload: { administrationId: admin.id, fact: input.key.split(':')[0] ?? input.key },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['administrations']);
    return { administrationId: admin.id, key: input.key };
  },
});

export const FINANCE_SETUP_COMMANDS = [financeSetupDismiss];
