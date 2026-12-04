/**
 * Once after the update that brought dated VAT schemes: a business whose KOR or exempt answer an older release saved
 * still has the purchase drafts that release made, with the VAT split off and waiting for a look. Its untouched
 * purchase drafts are made again as if it had no scheme before (`redraftForSchemeChange`), so those on KOR or exempt
 * days come out at the full amount as new ones do, and its untouched purchase credit notes follow how their invoices
 * are booked. Its periods are stored when nothing stored them yet, and the business is marked done on its own row:
 * a Settings save before this ran stores periods too, which must not count as done. All of it happens in one
 * transaction per business, so a restart halfway leaves the businesses not done yet for the next start. Runs through
 * Finance's signer at startup, and for one box when Finance is switched on there, as a box with Finance off at startup
 * is passed over.
 */
import { FinanceAdministrationId, type VatFiling } from '@whombat/core';
import { vatFilingFromSchemes } from '@whombat/core/finance';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { financeAdministrations, financeModule, financeVatSchemes } from '../../db/schema/index';
import type { Services } from '../../services';
import { financeCommand } from '../module';
import { financeSigner } from '../principal';
import { loadAdminVatSchemes, replaceVatSchemes } from '../vat-schemes';
import { redraftAllCreditNotes, redraftForSchemeChange } from './vat-redraft';

export const financeRedraftForVatSchemes = financeCommand({
  name: 'finance_redraft_for_vat_schemes',
  schema: z.object({ administrationId: FinanceAdministrationId }),
  async apply(tx, ctx, input, { ownerId }) {
    const [admin] = await tx
      .select({
        id: financeAdministrations.id,
        startDate: financeAdministrations.startDate,
        vatFiling: financeAdministrations.vatFiling,
        caughtUpAt: financeAdministrations.vatSchemesCaughtUpAt,
      })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      )
      .for('update');
    if (!admin?.vatFiling || admin.caughtUpAt) return { made: 0 };
    // The periods as they stand: stored by a Settings save already, or rebuilt from the older release's answers.
    const periods = await loadAdminVatSchemes(tx, admin);
    const made =
      (await redraftForSchemeChange(
        tx,
        ctx,
        ownerId,
        admin.id,
        { schemes: [], vatFiling: null },
        { schemes: periods, vatFiling: vatFilingFromSchemes(admin.vatFiling as VatFiling, periods) },
      )) + (await redraftAllCreditNotes(tx, ctx, ownerId, admin.id));
    const [stored] = await tx
      .select({ startsOn: financeVatSchemes.startsOn })
      .from(financeVatSchemes)
      .where(eq(financeVatSchemes.adminId, admin.id))
      .limit(1);
    if (!stored && periods.length > 0) await replaceVatSchemes(tx, ctx.burrow.id, admin.id, periods, ctx.now);
    await tx
      .update(financeAdministrations)
      .set({ vatSchemesCaughtUpAt: ctx.now })
      .where(eq(financeAdministrations.id, admin.id));
    return { made };
  },
});

/**
 * Schedules `finance_redraft_for_vat_schemes` for every business not caught up yet with confirmed VAT filing on a box
 * with Finance on (only `burrowId`'s when given), one box's businesses after another on its serial Finance lane.
 * Returns how many it scheduled.
 */
export async function redraftForVatSchemesOnce(services: Services, burrowId?: string): Promise<number> {
  const rows = await services.db
    .select({ burrowId: financeAdministrations.burrowId, id: financeAdministrations.id })
    .from(financeAdministrations)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeAdministrations.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        isNotNull(financeAdministrations.vatFiling),
        isNull(financeAdministrations.vatSchemesCaughtUpAt),
        burrowId === undefined ? undefined : eq(financeAdministrations.burrowId, burrowId),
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
