/**
 * The booking day of a purchase document that arrives after its VAT period was filed (docs/architecture/finance.md,
 * “VAT return: filed, settled, paid”). Input VAT counts in the return of the period the invoice is received in, never
 * before, so a purchase invoice, credit note or receipt whose invoice date falls in a period already marked *Filed*,
 * and that reached Whombat after that period ended, drafts on the day it arrived (the first open day after, when that
 * month is closed). One that arrived on time but is booked only now keeps its invoice date: it changes the filed return,
 * which shows as a correction. Both are listed for the accountant with their invoice and arrival dates.
 */

import type { VatPeriod } from '@whombat/core';
import { arrivedAfterItsPeriod, lateInvoiceDay, vatPeriodOf } from '@whombat/core/finance';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../../db/client';
import { financeVatFilings } from '../../db/schema/index';
import { closedMonths, dossierArrivedOn, PURCHASE_DOSSIER_KINDS } from './facts';

export async function lateInvoiceEntryDate(
  tx: Tx,
  timeZone: string,
  admin: { id: string; vatPeriod: string },
  dossier: { id: string; kind: string },
  entryDate: string,
): Promise<string> {
  if (!(PURCHASE_DOSSIER_KINDS as readonly string[]).includes(dossier.kind)) return entryDate;
  const cadence = admin.vatPeriod as VatPeriod;
  const [filed] = await tx
    .select({ id: financeVatFilings.id })
    .from(financeVatFilings)
    .where(
      and(
        eq(financeVatFilings.adminId, admin.id),
        eq(financeVatFilings.periodKey, vatPeriodOf(entryDate, cadence)),
        isNull(financeVatFilings.withdrawnAt),
      ),
    );
  if (!filed) return entryDate;
  const arrivedOn = await dossierArrivedOn(tx, dossier.id, timeZone);
  if (arrivedOn === null || !arrivedAfterItsPeriod(entryDate, arrivedOn, cadence)) return entryDate;
  return lateInvoiceDay(arrivedOn, await closedMonths(tx, admin.id));
}
