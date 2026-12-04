/**
 * The day a purchase document reached the business, and the day it is booked on (docs/architecture/finance.md, “VAT
 * return: filed, settled, paid”). Input VAT counts in the return of the period the invoice was received in, never
 * before, whether or not the earlier return is marked filed yet. What says when it came in: the day the owner gave on
 * the document's page, the mailbox's own date for a mail (backfilled mail too), and otherwise the day Whombat stored it,
 * which the business may have had earlier: an upload or photo stored only after its period ended asks the owner. Until
 * they say, it is drafted on the day it was stored, and that draft waits for the answer (`arrivalWait`). A till receipt
 * is received at the till, on its own date (or the next open month's first day, as it is drafted); one typed only after
 * the return of that day was marked filed reached the books the day it was typed (`arrived_on`, `receiptArrival`), and
 * is booked as a late purchase. One that arrived in a later fiscal year keeps its invoice date, so its cost
 * stays in its year, and is listed for the accountant to place its VAT; on a day the business reclaims no VAT (KOR,
 * exemption, books in another currency) the day it arrived changes nothing. Core's `documentArrival` holds the rule;
 * this reads its facts.
 */
import type { FinanceDate, FinanceDossierArrival, PeriodKey, VatFiling } from '@whombat/core';
import {
  type DocumentArrival,
  documentArrival,
  fiscalYearOf,
  fiscalYearRange,
  isNoVatScheme,
  lateInvoiceDay,
  periodRange,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeProposals,
} from '../../db/schema/index';
import { type RuleDating, ruleDated } from '../booking/drafts';
import { dayIn } from '../dates';
import { loadAdminVatSchemes } from '../vat-schemes';
import { closedMonths, REVERSED_SQL } from './facts';
import { type CadenceOn, periodOn, vatCadence } from './movement';

type Reader = Db | Tx;

/** Purchase documents whose input VAT follows the day they arrived. */
export const LATE_DOSSIER_KINDS: readonly string[] = ['purchase_invoice', 'purchase_credit_note'];

/**
 * Whether a document is dated by the day it arrived: a purchase invoice or credit note, and a till receipt that has an
 * arrival day, which it gets when it is typed only after the VAT return of its day was marked filed.
 */
export const datedByArrival = (dossier: { kind: string; arrivedOn: FinanceDate | null }): boolean =>
  LATE_DOSSIER_KINDS.includes(dossier.kind) || (dossier.kind === 'receipt' && dossier.arrivedOn !== null);

/** `datedByArrival` as a filter on dossiers. */
export const DATED_BY_ARRIVAL_SQL = or(
  inArray(financeDossiers.kind, [...LATE_DOSSIER_KINDS]),
  and(eq(financeDossiers.kind, 'receipt'), isNotNull(financeDossiers.arrivedOn)),
);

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

/** What dates a business's documents: its cadence by day, its closed months, its fiscal year and its VAT by day. */
export interface DatingRules {
  cadenceOn: CadenceOn;
  closed: ReadonlySet<PeriodKey>;
  fiscalYearStartMonth: number;
  /** Whether the business reclaims no input VAT on that day: under KOR or exemption, or keeping books in another currency. */
  noVatOn: (day: FinanceDate) => boolean;
}

/** The business fields `datingRules` reads. */
export interface DatingAdmin {
  id: string;
  vatPeriod: string;
  startDate: string;
  vatFiling: string | null;
  baseCurrency: string;
  fiscalYearStartMonth: number;
}

export async function datingRules(
  db: Reader,
  admin: DatingAdmin,
  known: { cadenceOn?: CadenceOn; closed?: ReadonlySet<PeriodKey> } = {},
): Promise<DatingRules> {
  const euro = admin.baseCurrency === 'EUR';
  const [cadenceOn, closed, schemes] = await Promise.all([
    known.cadenceOn ?? vatCadence(db, admin),
    known.closed ?? closedMonths(db, admin.id),
    euro ? loadAdminVatSchemes(db, admin) : Promise.resolve([]),
  ]);
  const filing = (admin.vatFiling as VatFiling | null) ?? null;
  return {
    cadenceOn,
    closed,
    fiscalYearStartMonth: admin.fiscalYearStartMonth,
    noVatOn: (day) => !euro || isNoVatScheme(vatSchemeOn(schemes, day, filing)),
  };
}

/**
 * When a document is booked: `day`, or `ask` while the owner still gives the day a late purchase arrived: it can fall
 * anywhere from its invoice date to the day Whombat stored it (within its fiscal year), and is drafted on `draftDay`
 * meanwhile, the day the rule gives for the day it was stored. Null when nothing dates it yet.
 */
export type BookingDay =
  | { kind: 'day'; day: FinanceDate; arrival: DocumentArrival | null }
  | { kind: 'ask'; from: FinanceDate; to: FinanceDate; draftDay: FinanceDate; arrival: DocumentArrival }
  | null;

export function bookingDayOf(
  dossier: DossierDating,
  facts: ArrivalFacts | undefined,
  rules: DatingRules,
): BookingDay {
  const known = facts ?? { ownerDay: null, mailDays: [], storedDays: [] };
  const receipt = dossier.kind === 'receipt';
  if (dossier.issueDate === null) {
    // Without an invoice date a document is dated by its arrival, as Finance does elsewhere.
    const arrival = documentArrival({ ...known, periodEnd: null });
    return arrival && arrival.kind !== 'ask' ? { kind: 'day', day: arrival.day, arrival } : null;
  }
  // A till receipt's own day is the one it is drafted on: its date, or the next open month's first day.
  const issue = receipt ? lateInvoiceDay(dossier.issueDate, rules.closed) : dossier.issueDate;
  // Without VAT to reclaim on its day, the day it arrived moves nothing between returns; a till receipt arrived on its
  // own day unless it was typed only after that day's return was marked filed.
  if (
    (!receipt && !LATE_DOSSIER_KINDS.includes(dossier.kind)) ||
    (receipt && known.ownerDay === null) ||
    rules.noVatOn(issue)
  )
    return { kind: 'day', day: issue, arrival: null };
  const periodEnd = periodEndOn(issue, rules.cadenceOn);
  // A receipt's arrival is only the day it was typed: the day it was stored says nothing of the till.
  const arrival = documentArrival({
    ...(receipt ? { ownerDay: known.ownerDay, mailDays: [], storedDays: [] } : known),
    periodEnd,
  });
  if (arrival === null || arrival.kind === 'on_time') return { kind: 'day', day: issue, arrival };
  // Arrived in a later fiscal year, its cost stays in its own: booked on its invoice date, its VAT placed by the
  // accountant.
  const yearEnd = fiscalYearEndOf(issue, rules.fiscalYearStartMonth);
  const dayFor = (arrived: FinanceDate) =>
    arrived > yearEnd ? issue : lateInvoiceDay(arrived, rules.closed);
  if (arrival.kind === 'late') return { kind: 'day', day: dayFor(arrival.day), arrival };
  // Its period ends with the year: whatever day it came, it is booked on its invoice date.
  if (periodEnd >= yearEnd) return { kind: 'day', day: issue, arrival };
  return {
    kind: 'ask',
    from: issue,
    to: arrival.suggested < yearEnd ? arrival.suggested : yearEnd,
    draftDay: dayFor(arrival.suggested),
    arrival,
  };
}

const fiscalYearEndOf = (day: FinanceDate, startMonth: number): FinanceDate =>
  fiscalYearRange(fiscalYearOf(day, startMonth), startMonth).to;

/**
 * Whether a late purchase is known to have arrived in a fiscal year after its invoice date's: its cost stays in its
 * year on its invoice date and the accountant places its VAT, so it is no change to a return already filed.
 */
export function arrivedNextYear(day: BookingDay, issueDate: FinanceDate, rules: DatingRules): boolean {
  return (
    day?.arrival?.kind === 'late' && day.arrival.day > fiscalYearEndOf(issueDate, rules.fiscalYearStartMonth)
  );
}

/** Why a draft the rule made for a purchase waits on the day it arrived (`arrivalWait`). */
export type ArrivalWait = 'ask' | 'stale';

/**
 * Whether a draft dated by the rule for a purchase waits on the day it arrived: `ask` while the owner is still asked (it
 * is drafted on the day the rule gives for the day it was stored), `stale` when it arrived late and the draft's day
 * isn't the one the rule gives now (a draft made before this rule, or before its month was closed). Null when it books
 * as drafted. New words or lines leave the rule's day in charge; a day the owner or the assistant picked is theirs.
 */
export function arrivalWait(draft: RuleDating, day: BookingDay): ArrivalWait | null {
  if (day === null || !ruleDated(draft)) return null;
  if (day.kind === 'ask') return draft.entryDate === day.draftDay ? 'ask' : 'stale';
  return day.arrival?.kind !== 'on_time' && day.arrival !== null && draft.entryDate !== day.day
    ? 'stale'
    : null;
}

/** Whether a document's booking day falls in `[from, to]`, or may while the owner still gives its arrival. */
export function booksIn(day: BookingDay, from: FinanceDate, to: FinanceDate): boolean {
  if (day === null) return false;
  if (day.kind === 'day') return day.day >= from && day.day <= to;
  return day.from <= to && day.to >= from;
}

/**
 * `finance.dossierArrival`: the day a purchase document arrived as Whombat knows it, and the day it is (or would be)
 * booked on. `ask` when only the day it was stored says when it came in, after its invoice's period ended, and when
 * the rule's draft waits on a day already known (made before this rule, or before its month was closed): the answer
 * dates the draft again. Once booked nothing asks: a day nobody gave stays unknown.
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
    .select({
      id: financeAdministrations.id,
      vatPeriod: financeAdministrations.vatPeriod,
      startDate: financeAdministrations.startDate,
      vatFiling: financeAdministrations.vatFiling,
      baseCurrency: financeAdministrations.baseCurrency,
      fiscalYearStartMonth: financeAdministrations.fiscalYearStartMonth,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, dossier.adminId));
  if (!admin) return none;
  const [rules, facts, proposals] = await Promise.all([
    datingRules(db, admin),
    arrivalFacts(db, [dossier], timeZone),
    db
      .select({
        status: financeProposals.status,
        entryDate: financeProposals.entryDate,
        madeBy: financeProposals.madeBy,
        edited: financeProposals.edited,
        ruleDay: financeProposals.ruleDay,
        postedOn: financeEntries.entryDate,
        // A posting reversed since books it no more.
        reversed: sql<boolean>`coalesce(${REVERSED_SQL}, false)`,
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
  if (rules.noVatOn(issueDate)) return none;
  const day = bookingDayOf({ kind: dossier.kind, issueDate }, facts.get(dossier.id), rules);
  const arrival = day?.arrival ?? null;
  const posted = proposals.find((p) => p.status === 'posted' && p.postedOn !== null && !p.reversed);
  const drafted = proposals.find((p) => p.status !== 'posted' && arrivalWait(p, day) === null);
  const stale =
    arrival?.kind === 'late' &&
    proposals.some((p) => p.status === 'draft' && arrivalWait(p, day) === 'stale');
  const known = arrival !== null && arrival.kind !== 'ask' ? arrival.day : null;
  const state: FinanceDossierArrival['state'] =
    arrival === null || (posted && arrival.kind === 'ask') ? 'unknown' : stale ? 'ask' : arrival.kind;
  return {
    dossierId: dossier.id,
    applies: true,
    state,
    arrivedOn: state === 'late' || state === 'on_time' ? known : null,
    suggested: state !== 'ask' ? null : arrival?.kind === 'ask' ? arrival.suggested : known,
    byOwner: dossier.arrivedOn !== null,
    periodEnd: periodEndOn(issueDate, rules.cadenceOn),
    bookingDay: posted?.postedOn ?? drafted?.entryDate ?? (day?.kind === 'day' ? day.day : null),
  };
}
