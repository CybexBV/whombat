/**
 * The documents a VAT return waits on and the late purchases it lists (docs/architecture/finance.md, “VAT return:
 * filed, settled, paid”), each by the day it is booked on (`arrival.ts`): a document not booked yet blocks *Filed* for
 * the period its booking day falls in, the same rule its draft follows, so the panel's note is true. Reads only.
 */
import type { PeriodKey } from '@whombat/core';
import { isCalendarDate, periodRange } from '@whombat/core/finance';
import { and, between, eq, gt, inArray, isNull, not, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeProposals,
} from '../../db/schema/index';
import type { RuleDating } from '../booking/drafts';
import { datedBeforeStartSql } from '../documents/before-start';
import { vatReturnWhole } from '../reports/vat';
import {
  arrivalFacts,
  arrivalWait,
  arrivedNextYear,
  type BookingDay,
  bookingDayOf,
  booksIn,
  DATED_BY_ARRIVAL_SQL,
  type DatingRules,
} from './arrival';
import { type FilingRow, REVERSED_SQL } from './facts';

type Reader = Db | Tx;

export interface DatingContext {
  timeZone: string;
  rules: DatingRules;
}

type DraftDay = RuleDating;

/** Each dossier's live draft: its day and who made it, by dossier id. */
async function draftDays(db: Reader, dossierIds: readonly string[]): Promise<Map<string, DraftDay>> {
  if (dossierIds.length === 0) return new Map();
  const rows = await db
    .select({
      dossierId: financeProposals.dossierId,
      entryDate: financeProposals.entryDate,
      madeBy: financeProposals.madeBy,
      edited: financeProposals.edited,
      ruleDay: financeProposals.ruleDay,
    })
    .from(financeProposals)
    .where(
      and(
        inArray(financeProposals.dossierId, [...dossierIds]),
        inArray(financeProposals.status, ['draft', 'approved']),
      ),
    );
  return new Map(rows.flatMap((r) => (r.dossierId ? [[r.dossierId, r] as const] : [])));
}

/** The day a document books on: its draft's, unless that draft waits on the day it arrived; else the rule's. */
function bookedOn(draft: DraftDay | undefined, day: BookingDay): BookingDay {
  return draft !== undefined && arrivalWait(draft, day) === null
    ? { kind: 'day', day: draft.entryDate, arrival: null }
    : day;
}

/**
 * Documents not booked yet (set aside and private ones aside) whose booking day falls in the period: by their draft's
 * day when they have one that doesn't wait on the day it arrived, else by the rule (their invoice date, a late
 * purchase's arrival, the arrival of one without an invoice date), and one whose arrival the owner still gives in every
 * period it may fall in. One dated before the business's first day never counts, also when a draft someone made keeps
 * it waiting: it can't be booked in these books, so it would hold the return up for good.
 */
export async function unbookedDocumentCount(
  db: Reader,
  admin: { id: string; startDate: string },
  period: PeriodKey,
  dating: DatingContext,
): Promise<number> {
  const { from, to } = periodRange(period);
  const rows = await db
    .select({
      id: financeDossiers.id,
      kind: financeDossiers.kind,
      issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
      arrivedOn: financeDossiers.arrivedOn,
    })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.adminId, admin.id),
        notInArray(financeDossiers.status, ['booked', 'duplicate', 'not_invoice']),
        isNull(financeDossiers.setAsideAt),
        isNull(financeDossiers.privateAt),
        not(datedBeforeStartSql(admin.startDate)),
        // A booking day is never before the invoice date.
        or(
          sql`${financeDossiers.fields}->>'issueDate' is null`,
          sql`${financeDossiers.fields}->>'issueDate' <= ${to}`,
        ),
      ),
    );
  if (rows.length === 0) return 0;
  const [facts, drafts] = await Promise.all([
    arrivalFacts(db, rows, dating.timeZone),
    draftDays(
      db,
      rows.map((r) => r.id),
    ),
  ]);
  return rows.filter((r) => {
    // A date that isn't one (an empty field) is no date: the document is dated by its arrival, as one without.
    const issueDate = isCalendarDate(r.issueDate) ? r.issueDate : null;
    const day = bookingDayOf({ kind: r.kind, issueDate }, facts.get(r.id), dating.rules);
    return booksIn(bookedOn(drafts.get(r.id), day), from, to);
  }).length;
}

export interface LateDocumentRow {
  dossierId: string;
  counterpartyName: string | null;
  invoiceNumber: string | null;
  issueDate: string;
  /** The day it arrived, or while the owner is still asked, the day Whombat stored it (an upload's first). */
  arrivedOn: string;
  /** Whether the owner is still asked which day it arrived. */
  asked: boolean;
  /** Arrived in a later fiscal year: it stays in its own on its invoice date, and the accountant places its VAT. */
  nextYear: boolean;
  status: string;
  /**
   * The day it is booked on (a posting not reversed), or would be (its draft's when that doesn't wait on the day it
   * arrived, or the rule's); null while the owner is still asked.
   */
  entryDate: string | null;
}

/**
 * Purchase documents that arrived after the VAT period of their invoice date ended, or whose arrival the owner is
 * still asked for until it is booked: those dated in `issued`, or those that arrived in `arrived` (either range, each
 * `[from, to]`). Once booked nothing asks any more, and one whose arrival nobody gave isn't known to be late.
 */
export async function lateDocuments(
  db: Reader,
  adminId: string,
  dating: DatingContext,
  range: { issued?: { from: string; to: string }; arrived?: { from: string; to: string } },
  limit = 200,
): Promise<LateDocumentRow[]> {
  const issued = range.issued;
  const rows = await db
    .select({
      id: financeDossiers.id,
      kind: financeDossiers.kind,
      status: financeDossiers.status,
      fields: financeDossiers.fields,
      arrivedOn: financeDossiers.arrivedOn,
      cpName: financeCounterparties.name,
    })
    .from(financeDossiers)
    .leftJoin(financeCounterparties, eq(financeCounterparties.id, financeDossiers.counterpartyId))
    .where(
      and(
        eq(financeDossiers.adminId, adminId),
        DATED_BY_ARRIVAL_SQL,
        notInArray(financeDossiers.status, ['duplicate', 'not_invoice']),
        isNull(financeDossiers.privateAt),
        sql`${financeDossiers.fields}->>'issueDate' is not null`,
        issued
          ? sql`${financeDossiers.fields}->>'issueDate' between ${issued.from} and ${issued.to}`
          : range.arrived
            ? sql`${financeDossiers.fields}->>'issueDate' <= ${range.arrived.to}`
            : sql`true`,
      ),
    );
  const facts = await arrivalFacts(db, rows, dating.timeZone);
  const dayOf = new Map<string, BookingDay>();
  const late = rows.flatMap((r) => {
    const issueDate = r.fields.issueDate;
    if (!issueDate) return [];
    const day = bookingDayOf({ kind: r.kind, issueDate }, facts.get(r.id), dating.rules);
    // Until the mailbox says when its mail came in, it isn't known to be late.
    if (day === null || day.arrival === null) return [];
    const arrival = day.arrival;
    if (arrival.kind === 'on_time' || arrival.kind === 'looking_up') return [];
    dayOf.set(r.id, day);
    const asked = arrival.kind === 'ask';
    if (asked && r.status === 'booked') return [];
    const arrivedOn = arrival.kind === 'ask' ? (arrival.suggested ?? arrival.latest) : arrival.day;
    if (range.arrived && (arrivedOn < range.arrived.from || arrivedOn > range.arrived.to)) return [];
    return [
      {
        dossierId: r.id,
        counterpartyName: r.cpName ?? r.fields.supplier?.name ?? null,
        invoiceNumber: r.fields.invoiceNumber ?? null,
        issueDate,
        arrivedOn,
        asked,
        nextYear: arrivedNextYear(day, issueDate, dating.rules),
        status: r.status,
        entryDate: day.kind === 'day' ? day.day : null,
      },
    ];
  });
  late.sort((a, b) => (a.arrivedOn < b.arrivedOn ? -1 : a.arrivedOn > b.arrivedOn ? 1 : 0));
  const page = late.slice(0, limit);
  if (page.length === 0) return page;
  const ids = page.map((p) => p.dossierId);
  const [posted, drafts] = await Promise.all([
    db
      .select({ dossierId: financeProposals.dossierId, entryDate: financeEntries.entryDate })
      .from(financeProposals)
      .innerJoin(financeEntries, eq(financeEntries.id, financeProposals.entryId))
      .where(
        and(
          inArray(financeProposals.dossierId, ids),
          eq(financeProposals.status, 'posted'),
          // A posting reversed since books it no more.
          sql`not ${REVERSED_SQL}`,
        ),
      ),
    draftDays(db, ids),
  ]);
  const postedOn = new Map(posted.map((p) => [p.dossierId, p.entryDate]));
  return page.map((p) => {
    const drafted = bookedOn(drafts.get(p.dossierId), dayOf.get(p.dossierId) ?? null);
    return {
      ...p,
      entryDate: postedOn.get(p.dossierId) ?? (drafted?.kind === 'day' ? drafted.day : null),
    };
  });
}

/**
 * The postings made since a return was filed of purchases dated in it that arrived in a later fiscal year, and their
 * reversals: such a purchase stays in its year on its invoice date and the accountant places its VAT, so it is no
 * change to the filed return.
 */
export async function laterYearEntries(
  db: Reader,
  adminId: string,
  dating: DatingContext,
  filing: Pick<FilingRow, 'periodKey' | 'cutoffEntryNumber'>,
): Promise<Set<string>> {
  const { from, to } = periodRange(filing.periodKey);
  const rows = await db
    .select({
      id: financeDossiers.id,
      kind: financeDossiers.kind,
      issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
      arrivedOn: financeDossiers.arrivedOn,
      entryId: financeEntries.id,
    })
    .from(financeProposals)
    .innerJoin(financeDossiers, eq(financeDossiers.id, financeProposals.dossierId))
    .innerJoin(financeEntries, eq(financeEntries.id, financeProposals.entryId))
    .where(
      and(
        eq(financeDossiers.adminId, adminId),
        DATED_BY_ARRIVAL_SQL,
        eq(financeProposals.status, 'posted'),
        gt(financeEntries.number, filing.cutoffEntryNumber),
        between(financeEntries.entryDate, from, to),
      ),
    );
  if (rows.length === 0) return new Set();
  const facts = await arrivalFacts(db, rows, dating.timeZone);
  const ids = rows.flatMap((r) => {
    if (r.issueDate === null) return [];
    const day = bookingDayOf({ kind: r.kind, issueDate: r.issueDate }, facts.get(r.id), dating.rules);
    return arrivedNextYear(day, r.issueDate, dating.rules) ? [r.entryId] : [];
  });
  if (ids.length === 0) return new Set();
  const reversals = await db
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .where(inArray(financeEntries.reversesEntryId, ids));
  return new Set([...ids, ...reversals.map((r) => r.id)]);
}

type Rubrics = Awaited<ReturnType<typeof vatReturnWhole>>['report']['rubrics'];

/**
 * A filed return's boxes as the books give them now, without what `laterYearEntries` names. `known` are the boxes
 * already read for the period, used when nothing is left out.
 */
export async function filedRubricsNow(
  db: Reader,
  admin: Parameters<typeof vatReturnWhole>[1],
  dating: DatingContext,
  filing: Pick<FilingRow, 'periodKey' | 'cutoffEntryNumber'>,
  known?: Rubrics,
): Promise<Rubrics> {
  const leaveOut = await laterYearEntries(db, admin.id, dating, filing);
  if (leaveOut.size === 0 && known) return known;
  return (await vatReturnWhole(db, admin, filing.periodKey, undefined, leaveOut)).report.rubrics;
}

/** The 5g of a return's boxes, in whole euros. */
export const fiveGWholeOf = (rubrics: Rubrics): number | null =>
  rubrics.find((r) => r.rubric === '5g')?.vatWhole ?? null;
