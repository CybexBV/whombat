/** Shared transaction helper for turning the Finance module on with signed event, realtime publish, and hooks. */
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeModule } from '../../db/schema/index';
import { closeOwnAccountQuestionsNow } from '../bank/own-accounts';
import { draftStrandedDossiers } from '../booking/dossiers';
import { catchUpDraftsOnEnable } from '../booking/learned-update-redraft';
import { putAsideAfterUpdate } from '../documents/aside-after-update';
import { resumeImportsWhenOn } from '../imports/runner';
import { publishFinanceChanged } from '../module';

/**
 * Turns Finance on inside an existing owner-authorized transaction: writes `finance_module`, signs `finance.enabled`,
 * publishes the realtime module change, and starts the resume/catch-up hooks. Shared by `finance.setEnabled`,
 * `burrows.setPurpose`, and `burrows.create` for Finance-purpose Whombats so every enable path behaves identically.
 */
export async function enableFinanceModuleInTx(tx: Tx, ctx: ApplyContext, ownerId: string): Promise<void> {
  await tx
    .insert(financeModule)
    .values({
      burrowId: ctx.burrow.id,
      enabled: true,
      changedAt: ctx.now,
      changedBy: ctx.actor.id,
    })
    .onConflictDoUpdate({
      target: financeModule.burrowId,
      set: { enabled: true, changedAt: ctx.now, changedBy: ctx.actor.id },
    });
  await ctx.emit({
    type: 'finance.enabled',
    kind: 'System',
    text: null,
    where: null,
    payload: { enabled: true },
  });
  publishFinanceChanged(ctx, ownerId, null, ['module']);
  resumeImportsWhenOn(ctx, ctx.burrow.id);
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.background('finance stranded dossiers', async () => {
    await draftStrandedDossiers(services, burrowId);
  });
  ctx.background(
    'finance own-account questions',
    async () => {
      await closeOwnAccountQuestionsNow(services, burrowId);
    },
    `finance-hook:${burrowId}`,
  );
  catchUpDraftsOnEnable(ctx);
  ctx.background('finance mail judged again after the update', async () => {
    await putAsideAfterUpdate(services, burrowId);
  });
}
