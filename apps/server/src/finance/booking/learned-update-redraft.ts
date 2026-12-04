/**
 * Once after the update that taught waiting suspense drafts from learned supplier accounts: a supplier whose account
 * was learned before the update may still have earlier untouched rule drafts parked on the suspense account. For each
 * business not caught up yet (marked per business in `finance_milestones`), this makes those suspense placeholder
 * drafts again through the draft builder while leaving drafts already on a real account and any edited, person-made or
 * assistant-made drafts untouched. All of it happens in one transaction per business, so a restart halfway leaves the
 * remaining businesses for the next start. Runs through Finance's signer at startup, and for one box when Finance is
 * switched on there, as a box with Finance off at startup is passed over.
 */
import { FinanceAdministrationId } from '@whombat/core';
import { and, eq, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeAdministrations, financeMilestones, financeModule } from '../../db/schema/index';
import type { Services } from '../../services';
import { financeCommand } from '../module';
import { financeSigner } from '../principal';
import { redraftAllSuspenseForLearnedDefaults } from './vat-redraft';
import { redraftForVatSchemesOnce } from './vat-update-redraft';

export const LEARNED_DRAFTS_MILESTONE_PREFIX = 'learned_drafts:';

/** The `finance_milestones.key` marking that a business's waiting suspense drafts were caught up after the update. */
export const learnedDraftsMilestoneKey = (adminId: string): string =>
  `${LEARNED_DRAFTS_MILESTONE_PREFIX}${adminId}`;

/** Records that a business has no pre-update suspense drafts left to catch up (called on creation and after catch-up). */
export async function markLearnedDefaultsCaughtUp(tx: Tx, adminId: string, now: Date): Promise<void> {
  await tx
    .insert(financeMilestones)
    .values({ key: learnedDraftsMilestoneKey(adminId), at: now })
    .onConflictDoNothing();
}

export const financeRedraftForLearnedDefaults = financeCommand({
  name: 'finance_redraft_for_learned_defaults',
  schema: z.object({ administrationId: FinanceAdministrationId }),
  async apply(tx, ctx, input, { ownerId }) {
    const [admin] = await tx
      .select({ id: financeAdministrations.id })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!admin) return { made: 0 };
    const [done] = await tx
      .select({ key: financeMilestones.key })
      .from(financeMilestones)
      .where(eq(financeMilestones.key, learnedDraftsMilestoneKey(admin.id)))
      .limit(1);
    if (done) return { made: 0 };
    const made = await redraftAllSuspenseForLearnedDefaults(tx, ctx, ownerId, admin.id);
    await markLearnedDefaultsCaughtUp(tx, admin.id, ctx.now);
    return { made };
  },
});

/**
 * Schedules `finance_redraft_for_learned_defaults` for every business not caught up yet on a box with Finance on
 * (only `burrowId`'s when given), one box's businesses after another on its serial Finance lane. Returns how many
 * businesses it scheduled.
 */
export async function redraftForLearnedDefaultsOnce(services: Services, burrowId?: string): Promise<number> {
  const rows = await services.db
    .select({ burrowId: financeAdministrations.burrowId, id: financeAdministrations.id })
    .from(financeAdministrations)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeAdministrations.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        notExists(
          services.db
            .select({ one: sql`1` })
            .from(financeMilestones)
            .where(
              eq(
                financeMilestones.key,
                sql`${LEARNED_DRAFTS_MILESTONE_PREFIX} || ${financeAdministrations.id}`,
              ),
            ),
        ),
        burrowId === undefined ? undefined : eq(financeAdministrations.burrowId, burrowId),
      ),
    );
  const byBox = new Map<string, string[]>();
  for (const r of rows) byBox.set(r.burrowId, [...(byBox.get(r.burrowId) ?? []), r.id]);
  for (const [box, ids] of byBox) {
    services.background.serial(
      `finance-hook:${box}`,
      'finance suspense drafts for learned accounts',
      async () => {
        const signer = await financeSigner(services, box);
        for (const administrationId of ids)
          await services.pipeline.commit(
            financeRedraftForLearnedDefaults,
            { administrationId },
            { burrowId: box, actorId: signer },
          );
      },
    );
  }
  return rows.length;
}

/** Schedules the one-time startup draft catch-ups for a box whose Finance was just switched on. */
export function catchUpDraftsOnEnable(ctx: Pick<ApplyContext, 'services' | 'burrow' | 'background'>): void {
  const { services } = ctx;
  const burrowId = ctx.burrow.id;
  ctx.background('finance drafts after dated VAT schemes', async () => {
    await redraftForVatSchemesOnce(services, burrowId);
  });
  ctx.background('finance suspense drafts for learned accounts', async () => {
    await redraftForLearnedDefaultsOnce(services, burrowId);
  });
}
