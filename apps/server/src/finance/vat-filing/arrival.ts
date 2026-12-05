/**
 * The day a purchase document reached the business, and the day it is booked on (docs/architecture/finance.md, “VAT
 * return: filed, settled, paid”). Input VAT counts in the return of the period the invoice was received in, never
 * before, whether or not the earlier return is marked filed yet. What says when it came in: the day the owner gave on
 * the document's page, the mailbox's own date for a mail (backfilled mail too) unless Whombat had the document before
 * that day, and otherwise the day Whombat stored it,
 * which the business may have had earlier: an upload or photo stored only after its period ended asks the owner. Until
 * they say, it is drafted on the day it was stored, and that draft waits for the answer (`arrivalWait`). A mail stored
 * before Finance kept the mailbox's date has it looked up again (`../mail/received-days.ts`): until then nobody is asked,
 * its draft is dated on its invoice date and waits, and once the mailbox couldn't say, the owner is asked with no day
 * filled in, as the day a mail was stored says nothing of when it came. A till receipt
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
import { and, eq, inArray, isNotNull, or, type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  connections,
  financeAdministrations,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeEntries,
  financeMailSources,
  financeProposals,
} from '../../db/schema/index';
import { type RuleDating, ruleDated } from '../booking/drafts';
import { dayIn } from '../dates';
import { loadAdminVatSchemes } from '../vat-schemes';
import { readsFinanceArrivalLookup } from '../views';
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
  /** The days its documents were stored from a mail whose own date isn't known. */
  mailStoredDays: FinanceDate[];
  /** Whether a mail it came in still has its own date looked up in the mailbox. */
  lookingUp: boolean;
}

/**
 * A mail's source row whose own date Finance looks up again: stored without it, not yet found missing, and still read
 * from a mail source that is on, through the same connection and the same folder, signed in. One whose source or
 * connection went, is paused or signed out, or whose source now reads another folder, is left as it is: nothing can say
 * its day now, and a folder the owner took out of Finance isn't read.
 */
export function mailDayToLookUp(): SQL {
  return mailDayWaits(
    sql`and ${financeMailSources.enabled} and ${connections.status} = 'active' and 'mail' = any(${connections.services})`,
  );
}

/**
 * A mail's source row whose own date may still be looked up: as `mailDayToLookUp`, also while its source is paused or
 * its connection signed out or without mail, as the owner can turn those back on. A message is found missing only once
 * every such place of it answered.
 */
export function mailDayAwaited(): SQL {
  return mailDayWaits(sql``);
}

function mailDayWaits(now: SQL): SQL {
  const ref = financeDocumentSources.sourceRef;
  return sql`(${financeDocumentSources.source} = 'mail'
    and ${ref}->>'receivedAt' is null
    and ${ref}->>'receivedAtMissing' is null
    and exists (
      select 1 from ${financeMailSources}
      inner join ${connections} on ${connections.id} = ${financeMailSources.connectionId}
      where ${financeMailSources.id} = ${ref}->>'mailSourceId'
        and ${financeMailSources.burrowId} = ${financeDocumentSources.burrowId}
        and ${financeMailSources.connectionId} = ${ref}->>'connectionId'
        and ${financeMailSources.folderId} = ${ref}->>'folderId'
        ${now}
    ))`;
}

/** What says when each dossier came in (see the header), by dossier id. */
export async function arrivalFacts(
  db: Reader,
  dossiers: readonly { id: string; arrivedOn: FinanceDate | null }[],
  timeZone: string,
): Promise<Map<string, ArrivalFacts>> {
  const out = new Map<string, ArrivalFacts>(
    dossiers.map((d) => [
      d.id,
      { ownerDay: d.arrivedOn, mailDays: [], storedDays: [], mailStoredDays: [], lookingUp: false },
    ]),
  );
  if (dossiers.length === 0) return out;
  const ids = dossiers.map((d) => d.id);
  const [stored, mail, lookingUp] = await Promise.all([
    db
      .select({
        dossierId: financeDossierDocuments.dossierId,
        at: financeDocuments.receivedAt,
        first: financeDocuments.firstSource,
      })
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
    db
      .selectDistinct({ dossierId: financeDossierDocuments.dossierId })
      .from(financeDossierDocuments)
      .innerJoin(
        financeDocumentSources,
        eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
      )
      .where(and(inArray(financeDossierDocuments.dossierId, ids), mailDayToLookUp())),
  ]);
  for (const r of stored) {
    const facts = out.get(r.dossierId);
    // The day a mail was stored says only that it had come in by then; an upload's says when the business had it.
    if (r.first === 'mail') facts?.mailStoredDays.push(dayIn(r.at, timeZone));
    else facts?.storedDays.push(dayIn(r.at, timeZone));
  }
  for (const r of mail) {
    const at = r.at ? Date.parse(r.at) : Number.NaN;
    if (Number.isFinite(at)) out.get(r.dossierId)?.mailDays.push(dayIn(new Date(at), timeZone));
  }
  for (const r of lookingUp) {
    const facts = out.get(r.dossierId);
    if (facts) facts.lookingUp = true;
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
 * When a document is booked: `day`, or `ask` while the day a late purchase arrived is still to be given or looked up:
 * it can fall anywhere from its invoice date to the day Whombat first had it (within its fiscal year), and is drafted
 * on `draftDay` meanwhile: the day the rule gives for the day an upload was stored, else its invoice date (a mail's
 * stored day says nothing of when it came). Null when nothing dates it yet.
 */
export type BookingDay =
  | { kind: 'day'; day: FinanceDate; arrival: DocumentArrival | null }
  | {
      kind: 'ask';
      from: FinanceDate;
      to: FinanceDate;
      draftDay: FinanceDate;
      arrival: Extract<DocumentArrival, { kind: 'ask' | 'looking_up' }>;
    }
  | null;

const NO_FACTS: ArrivalFacts = {
  ownerDay: null,
  mailDays: [],
  storedDays: [],
  mailStoredDays: [],
  lookingUp: false,
};

export function bookingDayOf(
  dossier: DossierDating,
  facts: ArrivalFacts | undefined,
  rules: DatingRules,
): BookingDay {
  const known = facts ?? NO_FACTS;
  const receipt = dossier.kind === 'receipt';
  if (dossier.issueDate === null) {
    // Without an invoice date a document is dated by its arrival, as Finance does elsewhere.
    const arrival = documentArrival({ ...known, periodEnd: null });
    return arrival?.kind === 'on_time' || arrival?.kind === 'late'
      ? { kind: 'day', day: arrival.day, arrival }
      : null;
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
    ...(receipt ? { ...NO_FACTS, ownerDay: known.ownerDay } : known),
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
  const suggested = arrival.kind === 'ask' ? arrival.suggested : null;
  return {
    kind: 'ask',
    from: issue,
    to: arrival.latest < yearEnd ? arrival.latest : yearEnd,
    // Never a later return than the evidence gives: without a day that says when they had it, its own period's.
    draftDay: suggested !== null ? dayFor(suggested) : issue,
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
export type ArrivalWait = 'ask' | 'stale' | 'lookup';

/**
 * Whether a draft dated by the rule for a purchase waits on the day it arrived: `ask` while the owner is still asked (it
 * is drafted on the rule's `draftDay`), `lookup` while Finance still looks up in the mailbox when its mail came in,
 * `stale` when the draft's day isn't the one the rule gives now (a draft made before this rule, before its month was
 * closed, or before the day was known). Null when it books as drafted. New words or lines leave the rule's day in
 * charge; a day the owner or the assistant picked is theirs.
 */
export function arrivalWait(draft: RuleDating, day: BookingDay): ArrivalWait | null {
  if (day === null || !ruleDated(draft)) return null;
  // Whatever day the draft is on, nothing books while the mailbox is still asked: also a December invoice stored in
  // January, booked on its invoice date either way, waits, as its page says (it goes to the accountant when it came in
  // the next year).
  if (day.arrival?.kind === 'looking_up') return 'lookup';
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
 * dates the draft again. `looking_up` while Finance still looks up in the mailbox when its mail came in. Once booked
 * nothing asks: a day nobody gave stays unknown. An app below the lookup minor reads `looking_up` as `unknown` and is
 * offered the day Whombat stored it, as before.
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
  protocolMinor?: number,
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
  const known = arrival?.kind === 'on_time' || arrival?.kind === 'late' ? arrival.day : null;
  const unsure = arrival?.kind === 'ask' || arrival?.kind === 'looking_up';
  const lookup = readsFinanceArrivalLookup(protocolMinor);
  const state: FinanceDossierArrival['state'] =
    arrival === null || (posted && unsure)
      ? 'unknown'
      : stale
        ? 'ask'
        : arrival.kind === 'looking_up' && !lookup
          ? 'unknown'
          : arrival.kind;
  // An app from before is offered the day Whombat first had it when nothing says more, as it always was.
  const offered = arrival?.kind === 'ask' ? (arrival.suggested ?? (lookup ? null : arrival.latest)) : known;
  return {
    dossierId: dossier.id,
    applies: true,
    state,
    arrivedOn: state === 'late' || state === 'on_time' ? known : null,
    suggested: state === 'ask' ? offered : null,
    byOwner: dossier.arrivedOn !== null,
    periodEnd: periodEndOn(issueDate, rules.cadenceOn),
    bookingDay: posted?.postedOn ?? drafted?.entryDate ?? (day?.kind === 'day' ? day.day : null),
  };
}
