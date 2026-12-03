/**
 * Once after the update that brought dated VAT schemes: a business whose KOR or exempt answer an older release saved
 * still has the purchase drafts that release made, with the VAT split off and waiting for a look. Its untouched
 * purchase drafts are made again as if it had no scheme before (`redraftForSchemeChange`), so those on KOR or exempt
 * days come out at the full amount as new ones do, and its periods are stored, which marks it done. Both happen in one
 * transaction per business: a restart halfway leaves the businesses not done yet for the next start. Runs through
 * Finance's signer at startup.
 */
import { FinanceAdministrationId, type VatFiling } from '@whombat/core';
import { vatFilingFromSchemes } from '@whombat/core/finance';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { financeAdministrations, financeModule, financeVatSchemes } from '../../db/schema/index';
import type { Services } from '../../services';
import { financeCommand } from '../module';
import { financeSigner } from '../principal';
import { loadAdminVatSchemes, replaceVatSchemes } from '../vat-schemes';
import { redraftForSchemeChange } from './vat-redraft';

export const financeRedraftForVatSchemes = financeCommand({
  name: 'finance_redraft_for_vat_schemes',
  schema: z.object({ administrationId: FinanceAdministrationId }),
  async apply(tx, ctx, input, { ownerId }) {
    const [admin] = await tx
      .select({
        id: financeAdministrations.id,
        startDate: financeAdministrations.startDate,
        vatFiling: financeAdministrations.vatFiling,
      })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!admin?.vatFiling) return { made: 0 };
    // Stored periods: done already, or saved since in Settings, which made its drafts again then.
    const [stored] = await tx
      .select({ startsOn: financeVatSchemes.startsOn })
      .from(financeVatSchemes)
      .where(eq(financeVatSchemes.adminId, admin.id))
      .limit(1);
    if (stored) return { made: 0 };
    const periods = await loadAdminVatSchemes(tx, admin);
    if (periods.length === 0) return { made: 0 };
    const made = await redraftForSchemeChange(
      tx,
      ctx,
      ownerId,
      admin.id,
      { schemes: [], vatFiling: null },
      { schemes: periods, vatFiling: vatFilingFromSchemes(admin.vatFiling as VatFiling, periods) },
    );
    await replaceVatSchemes(tx, ctx.burrow.id, admin.id, periods, ctx.now);
    return { made };
  },
});

/**
 * Schedules `finance_redraft_for_vat_schemes` for every business with confirmed VAT filing and no stored periods on a
 * box with Finance on, one box's businesses after another on its serial Finance lane. Returns how many it scheduled.
 */
export async function redraftForVatSchemesOnce(services: Services): Promise<number> {
  const rows = await services.db
    .select({ burrowId: financeAdministrations.burrowId, id: financeAdministrations.id })
    .from(financeAdministrations)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeAdministrations.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        isNotNull(financeAdministrations.vatFiling),
        sql`not exists (select 1 from finance_vat_schemes s where s.admin_id = ${financeAdministrations.id})`,
      ),
    );
  const byBox = new Map<string, string[]>();
  for (const r of rows) byBox.set(r.burrowId, [...(byBox.get(r.burrowId) ?? []), r.id]);
  for (const [box, ids] of byBox) {
    services.background.serial(`finance-hook:${box}`, 'finance drafts after dated VAT schemes', async () => {
      const signer = await financeSigner(services, box);
      for (const administrationId of ids)
        await services.pipeline.commit(
          financeRedraftForVatSchemes,
          { administrationId },
          { burrowId: box, actorId: signer },
        );
    });
  }
  return rows.length;
}
