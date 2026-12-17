/**
 * The VAT return as Whombat's books give it (docs/architecture/finance.md): every journal line of the period counted
 * by core's Dutch rules (`vat-nl.ts`): input VAT on the VAT receivable account, VAT due on the VAT payable and
 * reverse-charge accounts, turnover on revenue lines and the base of a purchase on expense and asset lines with a VAT
 * code. An account a bank account books on is the bank, which counts nowhere. Cents are added up, then shown in whole
 * euros the way the return takes them (what is owed rounded down, what is claimed back rounded up). Each rubric says
 * how much of it the books cover; a line Whombat can't place is listed to review and counts nowhere, so the return
 * isn't complete while any stay. Opening balances an import brought forward and settlements (lines on the VAT accounts
 * marked `none`) carry VAT an earlier return counted, so they stay out; what makes an entry an opening balance is the
 * import that posted it, never the label alone.
 */
import type {
  AccountRole,
  AccountType,
  PeriodKey,
  VatCode,
  VatFiling,
  VatReport,
  VatReturnSplit,
  VatRubricRow,
} from '@whombat/core';
import {
  addDays,
  dutchVatMisfits,
  isNoVatScheme,
  MoneyRangeError,
  monthsOfPeriod,
  periodRange,
  type VatAccountFacts,
  type VatReturnItem,
  vatItemFromLedgerLine,
  vatLineMisfits,
  vatReturn,
  vatSchemeForRange,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, lte, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeEntries, financeLines, financePeriods } from '../../db/schema/index';
import { vatGuessCount, vatIncomingPaymentCounts } from '../booking/suspense-clearing';
import { bankLedgerAccountIds, checkedRole } from '../ledger/bank-accounts';
import { entryInvoiceLines, type InvoiceLines } from '../ledger/invoice-lines';
import { inSnapshot } from '../ledger/snapshot';
import { financeError } from '../module';
import { loadAdminVatSchemes } from '../vat-schemes';
import {
  type AdministrationRow,
  readsFinanceAnswers,
  readsFinanceDocumentGuesses,
  readsFinanceVatScheme,
} from '../views';

type Reader = Db | Tx;

/** The most lines to review one report lists; `toReviewNext` reads the ones after them, `toReviewCount` counts all. */
export const REVIEW_PAGE = 500;

/** A line the return waits on, with where it stands in the journal: its day, its entry's number and its own. */
export interface VatReviewLine {
  lineId: string;
  entryId: string;
  reason: string;
  entryDate: string;
  entryNumber: number;
  lineNo: number;
}

/** A place among the lines to review: `day|entry number|line number`, in the journal's order. */
function reviewCursor(line: VatReviewLine): string {
  return `${line.entryDate}|${line.entryNumber}|${line.lineNo}`;
}

function afterReviewCursor(lines: readonly VatReviewLine[], cursor: string | undefined): VatReviewLine[] {
  const m = cursor ? /^(\d{4}-\d{2}-\d{2})\|(\d+)\|(\d+)$/.exec(cursor) : null;
  if (!m) return [...lines];
  const [day, number, lineNo] = [m[1] as string, Number(m[2]), Number(m[3])];
  return lines.filter(
    (l) =>
      l.entryDate > day ||
      (l.entryDate === day && (l.entryNumber > number || (l.entryNumber === number && l.lineNo > lineNo))),
  );
}

/** The return, refused rather than rounded when its sums pass what a number holds to the cent. */
function exactReturn<T>(work: () => T): T {
  try {
    return work();
  } catch (err) {
    if (err instanceof MoneyRangeError)
      throw financeError('too_large', 'These figures add up past what Whombat counts to the cent.');
    throw err;
  }
}

/**
 * The Dutch return is in euros, and its figures are the journal's cents as they are: books kept in another currency
 * would give a return in that currency read as euros, so it is refused, with the comparison and the exports built on it.
 */
export function requireEuroBooks(administration: Pick<AdministrationRow, 'baseCurrency'>): void {
  if (administration.baseCurrency !== 'EUR')
    throw financeError(
      'vat_not_eur',
      'The VAT return is in euros, and this business keeps its books in another currency.',
    );
}

/**
 * How reversals count in one return's list of entries to look at. A reversal and the entry it undoes cancel out only
 * when the return holds both, and then neither is listed. When the return holds only one of them, that one is judged
 * on its own: an earlier quarter keeps its warning when the reversal lands in a later one, and the reversal is listed
 * where it lands when what it undoes didn't fit. A reversal copies its original's lines, codes and currencies one for
 * one but books no invoice of its own, so its rounding is measured by the original's invoice (`evidence`): undoing an
 * invoice whose lines were each rounded is no misfit either.
 */
export function reversalPairs<Entry>(
  entries: ReadonlyMap<string, Entry>,
  reverses: (entry: Entry) => string | null,
): { cancelled: Set<string>; evidence: (entryId: string) => string } {
  const cancelled = new Set<string>();
  for (const [entryId, entry] of entries) {
    const original = reverses(entry);
    if (original === null || !entries.has(original)) continue;
    cancelled.add(entryId);
    cancelled.add(original);
  }
  const evidence = (entryId: string) => {
    const entry = entries.get(entryId);
    return (entry === undefined ? null : reverses(entry)) ?? entryId;
  };
  return { cancelled, evidence };
}

/**
 * The return for a period, read in one snapshot: its figures and whether its months are closed come from the same
 * moment, so a posting between the two reads can't make an open figure look final. Its lines to review come a page
 * at a time from `cursor` (the page before's `toReviewNext`), with how many there are in all.
 */
export async function vatReport(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'baseCurrency'> & {
    startDate?: string | undefined;
    vatFiling?: string | null | undefined;
  },
  period: PeriodKey,
  cursor?: string,
  protocolMinor?: number,
): Promise<VatReport> {
  const { report, review } = await vatReturnWhole(db, administration, period, protocolMinor);
  const rest = afterReviewCursor(review, cursor);
  const page = rest.slice(0, REVIEW_PAGE);
  const last = page.at(-1);
  // The bookings whose VAT the accountant still has to check, for the return's one line about them.
  const vatGuesses = readsFinanceDocumentGuesses(protocolMinor)
    ? await vatGuessCount(db, administration.id, report.from, report.to)
    : undefined;
  return {
    ...report,
    ...(vatGuesses !== undefined ? { vatGuesses } : {}),
    toReview: page.map(({ lineId, entryId, reason }) => ({ lineId, entryId, reason })),
    toReviewCount: review.length,
    toReviewNext: rest.length > page.length && last ? reviewCursor(last) : null,
  };
}

/** An opening balance an import posted, or its reversal, carries what earlier returns already counted. */
const NOT_OPENING_IMPORT_SQL = sql`not (${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
  select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId}
    and brought.import_id is not null)))`;

const EMPTY_VAT_RUBRICS: readonly VatRubricRow[] = vatReturn([]).rubrics;

interface VatItemLine {
  lineId: string;
  vatCode: VatCode | null;
  debit: number;
  credit: number;
  accountId: string;
  type: AccountType;
  role: string | null;
}

function vatItemsOfEntries<L extends VatItemLine>(
  entries: Iterable<readonly L[]>,
  accountOf: (l: L) => VatAccountFacts,
  looks?: ReadonlyMap<string, ReadonlySet<number>>,
  entryIdOf?: (entry: readonly L[]) => string,
): VatReturnItem<string>[] {
  const items: VatReturnItem<string>[] = [];
  for (const entry of entries) {
    const misfits = new Set(vatLineMisfits(entry, accountOf));
    const look = looks && entryIdOf ? looks.get(entryIdOf(entry)) : undefined;
    for (let i = 0; i < entry.length; i++) {
      const l = entry[i] as L;
      const line = { ref: l.lineId, vatCode: l.vatCode, debit: l.debit, credit: l.credit };
      if (misfits.has(i)) {
        items.push({ ...line, side: 'sale', part: 'base', amount: 0, review: 'unexpected_vat' });
        continue;
      }
      const item = vatItemFromLedgerLine(line, accountOf(l));
      if (!item) continue;
      items.push(look?.has(i) ? { ...item, look: 'vat_mismatch' } : item);
    }
  }
  return items;
}

/**
 * The books' VAT rubrics for many `(adminId, period)` pairs in one read (for callers like accountant findings that
 * compare only `rubrics` and need none of `toReview`, `closed`, `incomingWaiting` or `vatScheme`). Keyed by
 * `${adminId}:${period}`.
 */
export async function vatRubricsForPeriods(
  db: Reader,
  requests: readonly { adminId: string; period: PeriodKey }[],
): Promise<Map<string, readonly VatRubricRow[]>> {
  const out = new Map<string, readonly VatRubricRow[]>();
  if (requests.length === 0) return out;

  const seen = new Set<string>();
  const periodsByAdmin = new Map<string, { period: PeriodKey; from: string; to: string }[]>();
  for (const req of requests) {
    const key = `${req.adminId}:${req.period}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const { from, to } = periodRange(req.period);
    let list = periodsByAdmin.get(req.adminId);
    if (!list) {
      list = [];
      periodsByAdmin.set(req.adminId, list);
    }
    list.push({ period: req.period, from, to });
  }

  // Merge contiguous or overlapping period ranges per business so consecutive quarters scan the journal once.
  const spans: { adminId: string; from: string; to: string }[] = [];
  for (const [adminId, periods] of periodsByAdmin) {
    periods.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1));
    for (const p of periods) {
      const prev = spans.at(-1);
      if (prev && prev.adminId === adminId && p.from <= addDays(prev.to, 1)) {
        if (p.to > prev.to) prev.to = p.to;
      } else {
        spans.push({ adminId, from: p.from, to: p.to });
      }
    }
  }

  const adminIds = [...periodsByAdmin.keys()];
  const fetchSpanChunk = (chunk: typeof spans) => {
    const chunkAdmins = [...new Set(chunk.map((s) => s.adminId))];
    return db
      .select({
        lineId: financeLines.id,
        adminId: financeLines.adminId,
        entryId: financeLines.entryId,
        entryDate: financeEntries.entryDate,
        vatCode: financeLines.vatCode,
        debit: financeLines.debit,
        credit: financeLines.credit,
        accountId: financeAccounts.id,
        type: financeAccounts.type,
        role: financeAccounts.role,
      })
      .from(financeEntries)
      .innerJoin(financeLines, eq(financeLines.entryId, financeEntries.id))
      .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
      .where(
        and(
          inArray(financeEntries.adminId, chunkAdmins),
          or(
            ...chunk.map((s) =>
              and(
                eq(financeEntries.adminId, s.adminId),
                gte(financeEntries.entryDate, s.from),
                lte(financeEntries.entryDate, s.to),
              ),
            ),
          ),
          NOT_OPENING_IMPORT_SQL,
        ),
      );
  };

  const spanChunks: (typeof spans)[] = [];
  for (let i = 0; i < spans.length; i += 50) spanChunks.push(spans.slice(i, i + 50));
  const [bank, ...lineChunks] = await Promise.all([
    bankLedgerAccountIds(db, adminIds),
    ...spanChunks.map(fetchSpanChunk),
  ]);

  type Row = Awaited<ReturnType<typeof fetchSpanChunk>>[number];
  const entriesByAdmin = new Map<string, Map<string, Row[]>>();
  for (const chunk of lineChunks) {
    for (const l of chunk) {
      let byEntry = entriesByAdmin.get(l.adminId);
      if (!byEntry) {
        byEntry = new Map();
        entriesByAdmin.set(l.adminId, byEntry);
      }
      let entry = byEntry.get(l.entryId);
      if (!entry) {
        entry = [];
        byEntry.set(l.entryId, entry);
      }
      entry.push(l);
    }
  }

  const accountOf = (l: Row): VatAccountFacts => ({
    type: l.type,
    role: checkedRole({ id: l.accountId, role: l.role as AccountRole | null }, bank),
  });

  for (const [adminId, periods] of periodsByAdmin) {
    const byEntry = entriesByAdmin.get(adminId);
    if (!byEntry || byEntry.size === 0) {
      for (const p of periods) out.set(`${adminId}:${p.period}`, EMPTY_VAT_RUBRICS);
      continue;
    }
    const buckets: Row[][][] = periods.map(() => []);
    for (const entry of byEntry.values()) {
      const day = (entry[0] as Row).entryDate;
      for (let i = 0; i < periods.length; i++) {
        const p = periods[i] as (typeof periods)[number];
        if (p.from > day) break;
        if (day <= p.to) (buckets[i] as Row[][]).push(entry);
      }
    }
    for (let i = 0; i < periods.length; i++) {
      const p = periods[i] as (typeof periods)[number];
      const bucket = buckets[i] as Row[][];
      out.set(
        `${adminId}:${p.period}`,
        bucket.length === 0
          ? EMPTY_VAT_RUBRICS
          : exactReturn(() => vatReturn(vatItemsOfEntries(bucket, accountOf)).rubrics),
      );
    }
  }
  return out;
}

/**
 * The return with every line it waits on, for a file that holds them all. Read in one snapshot. `leaveOut` names
 * entries a filed return doesn't take (a purchase that arrived in a later fiscal year, `vat-filing/documents.ts`).
 */
export async function vatReturnWhole(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'baseCurrency'> & {
    startDate?: string | undefined;
    vatFiling?: string | null | undefined;
  },
  period: PeriodKey,
  protocolMinor?: number,
  leaveOut: ReadonlySet<string> = new Set(),
): Promise<{ report: Omit<VatReport, 'toReview'>; review: VatReviewLine[] }> {
  requireEuroBooks(administration);
  return inSnapshot(db, (snapshot) =>
    readVatReport(snapshot, administration, period, protocolMinor, leaveOut),
  );
}

async function readVatReport(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'baseCurrency'> & {
    startDate?: string | undefined;
    vatFiling?: string | null | undefined;
  },
  period: PeriodKey,
  protocolMinor: number | undefined,
  leaveOut: ReadonlySet<string>,
): Promise<{ report: Omit<VatReport, 'toReview'>; review: VatReviewLine[] }> {
  const { from, to } = periodRange(period);
  const lines = await db
    .select({
      lineId: financeLines.id,
      entryId: financeLines.entryId,
      entryDate: financeEntries.entryDate,
      entryNumber: financeEntries.number,
      lineNo: financeLines.lineNo,
      vatCode: financeLines.vatCode,
      debit: financeLines.debit,
      credit: financeLines.credit,
      sourceCurrency: financeLines.sourceCurrency,
      reverses: financeEntries.reversesEntryId,
      accountId: financeAccounts.id,
      type: financeAccounts.type,
      role: financeAccounts.role,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, administration.id),
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
        // An opening balance an import posted, or its reversal, carries what earlier returns already counted; an entry
        // merely called one is booked like any other.
        NOT_OPENING_IMPORT_SQL,
        leaveOut.size > 0 ? notInArray(financeLines.entryId, [...leaveOut]) : undefined,
      ),
    )
    // In the journal's order, so the lines to review are listed as the journal has them.
    .orderBy(financeEntries.entryDate, financeEntries.number, financeLines.lineNo);
  // A bank account's ledger account is the bank, whatever role the chart gives it: its lines are never a purchase.
  const bank = await bankLedgerAccountIds(db, [administration.id]);
  const lineOf = new Map(lines.map((l) => [l.lineId, l]));
  const byEntry = new Map<string, typeof lines>();
  for (const l of lines) {
    let list = byEntry.get(l.entryId);
    if (!list) {
      list = [];
      byEntry.set(l.entryId, list);
    }
    list.push(l);
  }
  const accountOf = (l: (typeof lines)[number]): VatAccountFacts => ({
    type: l.type,
    role: checkedRole({ id: l.accountId, role: l.role as AccountRole | null }, bank),
  });
  // A sale or a purchase at 21% or 9% whose VAT isn't that share of what it is on (as posting tells a sale's) counts as
  // booked and is listed to look at. A seller may round each line of its invoice, so an entry that doesn't fit by its
  // own lines is measured again by the lines of the invoice it books.
  const { cancelled, evidence } = reversalPairs(byEntry, (entry) => entry[0]?.reverses ?? null);
  const mismatched = (entryId: string, entry: typeof lines, invoiceLines?: InvoiceLines) =>
    cancelled.has(entryId)
      ? []
      : [
          ...dutchVatMisfits(entry, accountOf, 'sale', invoiceLines),
          ...dutchVatMisfits(entry, accountOf, 'purchase', invoiceLines),
        ];
  const unfit = [...byEntry.entries()].filter(([entryId, entry]) => mismatched(entryId, entry).length > 0);
  const invoiceLines = await entryInvoiceLines(
    db,
    unfit.map(([entryId]) => evidence(entryId)),
  );
  const looks = new Map(
    unfit.map(([entryId, entry]) => [
      entryId,
      new Set(mismatched(entryId, entry, invoiceLines.get(evidence(entryId)))),
    ]),
  );
  // A line whose code doesn't fit where it stands (as posting tells it) is listed for review and counted nowhere.
  const items = vatItemsOfEntries(byEntry.values(), accountOf, looks, (entry) => entry[0]?.entryId ?? '');
  const result = exactReturn(() => vatReturn(items));
  const months = monthsOfPeriod(period);
  const closed = await db
    .select({ startsOn: financePeriods.startsOn })
    .from(financePeriods)
    .where(
      and(
        eq(financePeriods.adminId, administration.id),
        eq(financePeriods.status, 'closed'),
        inArray(
          financePeriods.startsOn,
          months.map((m) => `${m}-01`),
        ),
      ),
    );
  // In the journal's order, the order the cursor pages them in. An entry and its reversal both in the return add up
  // to nothing, so neither waits on the owner: a line corrected by reversing it (a VAT code changed) leaves the list.
  const review = result.toReview
    .flatMap((r): VatReviewLine[] => {
      const l = r.ref ? lineOf.get(r.ref) : undefined;
      return l && !cancelled.has(l.entryId)
        ? [
            {
              lineId: l.lineId,
              entryId: l.entryId,
              reason: r.reason,
              entryDate: l.entryDate,
              entryNumber: l.entryNumber,
              lineNo: l.lineNo,
            },
          ]
        : [];
    })
    .sort(
      (a, b) =>
        (a.entryDate < b.entryDate ? -1 : a.entryDate > b.entryDate ? 1 : 0) ||
        a.entryNumber - b.entryNumber ||
        a.lineNo - b.lineNo,
    );
  const [incoming, schemes] = await Promise.all([
    readsFinanceAnswers(protocolMinor) && administration.startDate
      ? vatIncomingPaymentCounts(db, { id: administration.id, startDate: administration.startDate }, from, to)
      : Promise.resolve(null),
    readsFinanceVatScheme(protocolMinor)
      ? loadAdminVatSchemes(db, {
          id: administration.id,
          startDate: administration.startDate ?? from,
          vatFiling: administration.vatFiling ?? null,
        })
      : Promise.resolve(null),
  ]);
  const filing = (administration.vatFiling as VatFiling | null) ?? null;
  const periodScheme = schemes
    ? vatSchemeForRange(schemes, from, to, filing, administration.startDate)
    : undefined;
  // Where standard days and KOR or exempt days meet, 5g adds up two returns: the regular one counts its standard days,
  // and what the other days owe goes on an incidental return.
  let split: VatReturnSplit | undefined;
  if (schemes && periodScheme === 'changed') {
    // A reversal undoes what its original booked, so it counts on its original's side, also from an earlier period.
    const dayOf = new Map(lines.map((l) => [l.entryId, l.entryDate]));
    const earlier = [
      ...new Set(lines.flatMap((l) => (l.reverses && !dayOf.has(l.reverses) ? [l.reverses] : []))),
    ];
    if (earlier.length > 0) {
      const originals = await db
        .select({ id: financeEntries.id, entryDate: financeEntries.entryDate })
        .from(financeEntries)
        .where(inArray(financeEntries.id, earlier));
      for (const o of originals) dayOf.set(o.id, o.entryDate);
    }
    const noReturnsDay = (item: VatReturnItem<string>) => {
      const line = item.ref ? lineOf.get(item.ref) : undefined;
      if (!line) return false;
      const day = (line.reverses ? dayOf.get(line.reverses) : undefined) ?? line.entryDate;
      return isNoVatScheme(vatSchemeOn(schemes, day, filing));
    };
    const vatIn = (part: VatReturnItem<string>[], rubric: string) =>
      exactReturn(() => vatReturn(part)).rubrics.find((r) => r.rubric === rubric)?.vat ?? 0;
    const noReturns = items.filter(noReturnsDay);
    // Input VAT booked on those days (before their dates were set back, say) is no deduction: the owner checks it.
    const inputVat = vatIn(noReturns, '5b');
    split = {
      regular: vatIn(
        items.filter((i) => !noReturnsDay(i)),
        '5g',
      ),
      incidental: vatIn(noReturns, '5a'),
      ...(inputVat !== 0 ? { inputVat } : {}),
    };
  }
  return {
    report: {
      administrationId: administration.id,
      period,
      from,
      to,
      rubrics: result.rubrics,
      closed: closed.length === months.length,
      ...(incoming
        ? {
            incomingWaiting: incoming.incomingWaiting,
            incomingOtherAnswers: incoming.incomingOtherAnswers,
          }
        : {}),
      ...(periodScheme !== undefined ? { vatScheme: periodScheme } : {}),
      ...(split ? { split } : {}),
    },
    review,
  };
}
