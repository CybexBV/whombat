/**
 * The booking day of a purchase invoice or credit note (docs/architecture/finance.md, “VAT return: filed, settled,
 * paid”). Input VAT counts in the return of the period the invoice was received in, never before, so one that arrived
 * after the VAT period of its invoice date ended is drafted on the day it arrived (the first open day after, when that
 * month is closed), whether or not the earlier return is marked filed yet. When only the day Whombat stored it says when
 * it came in, nothing is drafted until the owner gives the day on the document's page (`arrival.ts`).
 */
import type { Tx } from '../../db/client';
import { arrivalFacts, bookingDayOf, LATE_DOSSIER_KINDS } from './arrival';
import { closedMonths } from './facts';
import { vatCadence } from './movement';

/** The day the draft is dated, or null while the owner is still asked which day it arrived. */
export async function lateInvoiceEntryDate(
  tx: Tx,
  timeZone: string,
  admin: { id: string; vatPeriod: string },
  dossier: { id: string; kind: string; arrivedOn: string | null },
  entryDate: string,
): Promise<string | null> {
  if (!LATE_DOSSIER_KINDS.includes(dossier.kind)) return entryDate;
  const [cadenceOn, closed, facts] = await Promise.all([
    vatCadence(tx, admin),
    closedMonths(tx, admin.id),
    arrivalFacts(tx, [dossier], timeZone),
  ]);
  const day = bookingDayOf(
    { kind: dossier.kind, issueDate: entryDate },
    facts.get(dossier.id),
    cadenceOn,
    closed,
  );
  if (day === null) return entryDate;
  return day.kind === 'ask' ? null : day.day;
}
