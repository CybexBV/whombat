/**
 * The day a purchase document reached the business, and the day it is booked on (docs/architecture/finance.md, “VAT
 * return: filed, settled, paid”). Input VAT counts in the return of the period the invoice was received in, never
 * before, whether or not the earlier return is marked filed yet. What says when it came in: the day the owner gave on
 * the document's page, the mailbox's own date for a mail (backfilled mail too), and otherwise the day Whombat stored it,
 * which the business may have had earlier: an upload or photo stored only after its period ended asks the owner, and is
 * never booked on the day it happened to be stored. A till receipt is received at the till, on its own date. Core's
 * `documentArrival` holds the rule; this reads its facts.
 */
import type { FinanceDate, FinanceDossierArrival, PeriodKey } from '@whombat/core';
import { type DocumentArrival, documentArrival, lateInvoiceDay, periodRange } from '@whombat/core/finance';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeEntries,
  financeProposals,
} from '../../db/schema/index';
import { dayIn } from '../dates';
import { closedMonths } from './facts';
import { type CadenceOn, periodOn, vatCadence } from './movement';

type Reader = Db | Tx;

/** Purchase documents whose input VAT follows the day they arrived. */
export const LATE_DOSSIER_KINDS: readonly string[] = ['purchase_invoice', 'purchase_credit_note'];

export interface ArrivalFacts {
  ownerDay: FinanceDate | null;
  mailDays: FinanceDate[];
  storedDays: FinanceDate[];
}

/** What says when each dossier came in (see the header), by dossier id. */
export async function arrivalFacts(
  db: Reader,
  dossiers: readonly { id: string; arrivedOn: FinanceDate | null }[],
  timeZone: string,
): Promise<Map<string, ArrivalFacts>> {
  const out = new Map<string, ArrivalFacts>(
    dossiers.map((d) => [d.id, { ownerDay: d.arrivedOn, mailDays: [], storedDays: [] }]),
  );
  if (dossiers.length === 0) return out;
  const ids = dossiers.map((d) => d.id);
  const [stored, mail] = await Promise.all([
    db
      .select({ dossierId: financeDossierDocuments.dossierId, at: financeDocuments.receivedAt })
      .from(financeDossierDocuments)
      .innerJoin(financeDocuments, eq(financeDocuments.id, financeDossierDocuments.documentId))
      .where(inArray(financeDossierDocuments.dossierId, ids)),
    db
      .select({
        dossierId: financeDossierDocuments.dossierId,
        at: sql<string | null>`${financeDocumentSources.sourceRef}->>'receivedAt'`,
      })
      .from(financeDossierDocuments)
      .innerJoin(
        financeDocumentSources,
        eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
      )
      .where(
        and(
          inArray(financeDossierDocuments.dossierId, ids),
          eq(financeDocumentSources.source, 'mail'),
          sql`${financeDocumentSources.sourceRef}->>'receivedAt' is not null`,
        ),
      ),
  ]);
  for (const r of stored) out.get(r.dossierId)?.storedDays.push(dayIn(r.at, timeZone));
  for (const r of mail) {
    const at = r.at ? Date.parse(r.at) : Number.NaN;
    if (Number.isFinite(at)) out.get(r.dossierId)?.mailDays.push(dayIn(new Date(at), timeZone));
  }
  return out;
}

/** The end of the VAT period a day fell in, under that day's cadence. */
export const periodEndOn = (day: FinanceDate, cadenceOn: CadenceOn): FinanceDate =>
  periodRange(periodOn(day, cadenceOn)).to;

export interface DossierDating {
  kind: string;
  issueDate: FinanceDate | null;
}

/**
 * When a document is booked: `day`, or `ask` while the owner still gives the day a late purchase arrived (it can fall
 * anywhere from its invoice date to the day Whombat stored it), or null when nothing dates it yet.
 */
export type BookingDay =
  | { kind: 'day'; day: FinanceDate; arrival: DocumentArrival | null }
  | { kind: 'ask'; from: FinanceDate; to: FinanceDate; arrival: DocumentArrival }
  | null;

export function bookingDayOf(
  dossier: DossierDating,
  facts: ArrivalFacts | undefined,
  cadenceOn: CadenceOn,
  closed: ReadonlySet<PeriodKey>,
): BookingDay {
  const known = facts ?? { ownerDay: null, mailDays: [], storedDays: [] };
  const issue = dossier.issueDate;
  if (issue === null) {
    // Without an invoice date a document is dated by its arrival, as Finance does elsewhere.
    const arrival = documentArrival({ ...known, periodEnd: null });
    return arrival && arrival.kind !== 'ask' ? { kind: 'day', day: arrival.day, arrival } : null;
  }
  if (!LATE_DOSSIER_KINDS.includes(dossier.kind)) return { kind: 'day', day: issue, arrival: null };
  const arrival = documentArrival({ ...known, periodEnd: periodEndOn(issue, cadenceOn) });
  if (arrival === null || arrival.kind === 'on_time') return { kind: 'day', day: issue, arrival };
  if (arrival.kind === 'late') return { kind: 'day', day: lateInvoiceDay(arrival.day, closed), arrival };
  return { kind: 'ask', from: issue, to: arrival.suggested, arrival };
}

/** Whether a document's booking day falls in `[from, to]`, or may while the owner still gives its arrival. */
export function booksIn(day: BookingDay, from: FinanceDate, to: FinanceDate): boolean {
  if (day === null) return false;
  if (day.kind === 'day') return day.day >= from && day.day <= to;
  return day.from <= to && day.to >= from;
}

/**
 * `finance.dossierArrival`: the day a purchase document arrived as Whombat knows it, and the day it is (or would be)
 * booked on. `ask` when only the day it was stored says when it came in, after its invoice's period ended.
 */
export async function dossierArrivalOf(
  db: Reader,
  dossier: {
    id: string;
    adminId: string | null;
    kind: string;
    arrivedOn: FinanceDate | null;
    fields: { issueDate?: string | null };
  },
  timeZone: string,
): Promise<FinanceDossierArrival> {
  const issueDate = dossier.fields.issueDate ?? null;
  const none: FinanceDossierArrival = {
    dossierId: dossier.id,
    applies: false,
    state: 'unknown',
    arrivedOn: null,
    suggested: null,
    byOwner: false,
    periodEnd: null,
    bookingDay: null,
  };
  if (!dossier.adminId || !LATE_DOSSIER_KINDS.includes(dossier.kind) || issueDate === null) return none;
  const [admin] = await db
    .select({ id: financeAdministrations.id, vatPeriod: financeAdministrations.vatPeriod })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, dossier.adminId));
  if (!admin) return none;
  const [cadenceOn, closed, facts, proposals] = await Promise.all([
    vatCadence(db, admin),
    closedMonths(db, admin.id),
    arrivalFacts(db, [dossier], timeZone),
    db
      .select({
        status: financeProposals.status,
        entryDate: financeProposals.entryDate,
        postedOn: financeEntries.entryDate,
      })
      .from(financeProposals)
      .leftJoin(financeEntries, eq(financeEntries.id, financeProposals.entryId))
      .where(
        and(
          eq(financeProposals.dossierId, dossier.id),
          inArray(financeProposals.status, ['draft', 'approved', 'posted']),
        ),
      ),
  ]);
  const day = bookingDayOf({ kind: dossier.kind, issueDate }, facts.get(dossier.id), cadenceOn, closed);
  const arrival = day?.arrival ?? null;
  const posted = proposals.find((p) => p.status === 'posted' && p.postedOn !== null);
  const drafted = proposals.find((p) => p.status !== 'posted');
  return {
    dossierId: dossier.id,
    applies: true,
    state: arrival === null ? 'unknown' : arrival.kind,
    arrivedOn: arrival !== null && arrival.kind !== 'ask' ? arrival.day : null,
    suggested: arrival?.kind === 'ask' ? arrival.suggested : null,
    byOwner: dossier.arrivedOn !== null,
    periodEnd: periodEndOn(issueDate, cadenceOn),
    bookingDay: posted?.postedOn ?? drafted?.entryDate ?? (day?.kind === 'day' ? day.day : null),
  };
}
