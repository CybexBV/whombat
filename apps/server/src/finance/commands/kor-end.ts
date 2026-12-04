/**
 * Ending KOR from the sale that passes €20,000 (`finance.korEnd`). The tax office's rule (Afmelden KOR, read
 * 2026-12-04: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/afmelden-kor): that sale carries VAT and
 * KOR stops from it. The command checks the crossing again as it stands now (booked sales and pending drafts), sets
 * KOR to end the day before and standard VAT from that day in the dated schemes, whatever `vatFiling` says, keeps that
 * day (`kor_ended_on`) so a crossing on KOR's first day, with no KOR day left before it, still holds later sales
 * without VAT, and
 * refuses with a reason when it can't apply: KOR doesn't apply that day, a later VAT period follows, a month from that
 * day on is closed, or the crossing moved. It never answers success for a change that did nothing.
 */
import { FinanceAdministrationId, FinanceDate, type VatFiling, type VatSchemePeriod } from '@whombat/core';
import { addDays, vatSchemeOn } from '@whombat/core/finance';
import { and, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { financeAdministrations, financePeriods } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { korCrossingNow } from '../booking/look-kor';
import { dayIn } from '../dates';
import { financeCommand, financeError, staleError } from '../module';
import { loadAdminVatSchemes } from '../vat-schemes';
import { type AdministrationRow, toFinanceAdministration } from '../views';
import { financeUpdateAdministration, lockAdministration } from './settings';

/** The dated schemes with KOR ending the day before `day` and standard VAT from `day`, or why that can't be. */
export function schemesEndingKor(
  schemes: readonly VatSchemePeriod[],
  admin: Pick<AdministrationRow, 'startDate' | 'vatFiling'>,
  day: FinanceDate,
): { periods: VatSchemePeriod[] } | { why: 'not_kor' | 'later_period' } {
  const filing = (admin.vatFiling as VatFiling | null) ?? null;
  if (vatSchemeOn(schemes, day, filing) !== 'kor') return { why: 'not_kor' };
  // Without dated periods the books were KOR from their first day.
  const periods: VatSchemePeriod[] =
    schemes.length > 0 ? [...schemes] : [{ startsOn: admin.startDate, endsOn: null, scheme: 'kor' }];
  const out: VatSchemePeriod[] = [];
  let standardUntil: FinanceDate | null | undefined;
  for (const p of periods) {
    if (p.endsOn !== null && p.endsOn < day) {
      out.push(p);
    } else if (p.startsOn <= day) {
      if (p.startsOn < day) out.push({ ...p, endsOn: addDays(day, -1) });
      standardUntil = p.endsOn;
    } else if (p.scheme !== 'standard') {
      // A later KOR or exempt period: the owner changes the VAT settings by hand.
      return { why: 'later_period' };
    } else {
      // A later standard period joins the one that starts on the crossing day.
      standardUntil = p.endsOn;
    }
  }
  out.push({ startsOn: day, endsOn: standardUntil ?? null, scheme: 'standard' });
  return { periods: out };
}

export const financeKorEnd = financeCommand({
  name: 'finance_kor_end',
  schema: z.object({
    administrationId: FinanceAdministrationId,
    expectedVersion: z.number().int().min(1),
    crossingDay: FinanceDate,
    protocolMinor: z.number().int().min(0).optional(),
  }),
  async apply(tx, ctx, input) {
    const row = await lockAdministration(tx, ctx.burrow.id, input.administrationId);
    const schemes = await loadAdminVatSchemes(tx, row);
    if (row.version !== input.expectedVersion) {
      throw staleError(toFinanceAdministration(row, input.protocolMinor, schemes) as never);
    }
    if (row.baseCurrency !== 'EUR') throw financeError('vat_not_eur', 'KOR is for books kept in euros.');
    const day = input.crossingDay;
    if (day > dayIn(ctx.now, ctx.burrow.timeZone)) {
      throw badRequest('KOR ends from the day of a sale that already happened.');
    }

    const next = schemesEndingKor(schemes, row, day);
    if ('why' in next) {
      throw financeError(
        'kor_end_refused',
        next.why === 'not_kor'
          ? 'KOR doesn’t apply on that day, so there is nothing to end.'
          : 'A later VAT period follows that day: change the VAT settings in Settings instead.',
        { reason: next.why },
      );
    }

    const facts = {
      formKind: null,
      vatFiling: (row.vatFiling as VatFiling | null) ?? null,
      vatCashScheme: false,
      vatSchemes: schemes,
      startDate: row.startDate,
      korEndedOn: row.korEndedOn,
    };
    const crossing = await korCrossingNow(tx, ctx.burrow.id, row.id, Number(day.slice(0, 4)), facts);
    if (!crossing || crossing.entryDate !== day) {
      throw financeError(
        'kor_end_refused',
        'The sale that takes turnover past €20,000 changed. Look at it again.',
        { reason: 'crossing_changed', crossingDay: crossing?.entryDate ?? null },
      );
    }

    const [closed] = await tx
      .select({ startsOn: financePeriods.startsOn })
      .from(financePeriods)
      .where(
        and(
          eq(financePeriods.adminId, row.id),
          eq(financePeriods.status, 'closed'),
          gte(financePeriods.endsOn, day),
        ),
      )
      .limit(1);
    if (closed) {
      throw financeError('closed_period', 'A month from that day on is closed. Reopen it first.', {
        from: closed.startsOn,
      });
    }

    const out = await financeUpdateAdministration.apply(tx, ctx, {
      administrationId: row.id,
      expectedVersion: row.version,
      changes: { vatSchemes: next.periods },
      ...(input.protocolMinor !== undefined ? { protocolMinor: input.protocolMinor } : {}),
    });
    await tx
      .update(financeAdministrations)
      .set({ korEndedOn: day })
      .where(eq(financeAdministrations.id, row.id));
    return out;
  },
});
