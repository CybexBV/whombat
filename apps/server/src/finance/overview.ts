/**
 * `finance.overview` (docs/architecture/finance.md, The overview): how each business is doing, from its own books, on
 * the box's day in the owner's time zone. Per business, in the administrations list's order: the money in the bank (each
 * bank account's latest statement, as the Bank tab shows it, or the books' balance of its account while no statement is
 * in), the result of the fiscal year so far beside the same days a year earlier, the VAT of the period that holds today,
 * what is owed both ways and what to set aside for the tax office. Reads only.
 */
import type {
  FinanceBusinessFigures,
  FinanceDeadlineItem,
  FinanceOwed,
  OverviewThresholdNote,
  VatFiling,
  VatSchemePeriod,
} from '@whombat/core';
import {
  dateOf,
  isCalendarDate,
  isNoVatReturns,
  isNoVatScheme,
  periodRange,
  profitAndLoss,
  sumMinor,
  vatFilingFromSchemes,
  vatPeriodOf,
  vatSchemeForRange,
  vatSchemeRefDay,
} from '@whombat/core/finance';
import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { financeAdministrations, financeBankAccounts } from '../db/schema/index';
import { notFound } from '../lib/errors';
import { type OpenItemRow, openItems } from './booking/facts';
import { applyReservations, loadItemReservations, type ReservationResult } from './booking/reservations';
import { overviewResultNotes } from './booking/suspense-clearing';
import {
  type LoadedBusiness,
  loadBusinessDeadlines,
  overdueSalesFromOpenItems,
  pickNextDeadline,
} from './deadlines';
import { inSnapshot } from './ledger/snapshot';
import { accountMovements, exact, fiscalYearStart, toRow } from './reports/balances';
import { overviewThresholdsForAdmins } from './reports/thresholds';
import { vatReport } from './reports/vat';
import { latestStatements, statementViews } from './routes/bank';
import { liveFilings } from './vat-filing/facts';
import { setAsideOf } from './vat-filing/set-aside';
import { loadVatSchemes } from './vat-schemes';
import {
  type AdministrationRow,
  readsFinanceAnswers,
  readsFinanceDeadlines,
  readsFinanceForms,
  readsFinanceIcp,
  readsFinanceTodoSetup,
  readsFinanceVatFiled,
  readsFinanceVatScheme,
} from './views';

/** The same day a year earlier; 29 February becomes the 28th. */
function yearEarlier(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return dateOf(y - 1, m, d) ?? (dateOf(y - 1, m, d - 1) as string);
}

/** Revenue less expenses over a span of one fiscal year. */
async function resultOver(db: Db, admin: AdministrationRow, from: string, to: string): Promise<number> {
  const movements = await accountMovements(db, admin, from, to);
  return profitAndLoss({ rows: movements.map(toRow) }).result;
}

/** What is open on one side, added up: the items, and the parties they are with (an item without one counts alone). */
function owed(items: readonly OpenItemRow[]): FinanceOwed {
  const parties = new Set(items.map((i) => i.counterpartyId ?? `item:${i.itemRef}`));
  return {
    amount: exact(() => sumMinor(items.map((i) => i.open))),
    invoices: items.length,
    counterparties: parties.size,
  };
}

/** The money in the bank: see the header. Null when the business has no bank account. */
async function bankFigures(
  db: Db,
  burrowId: string,
  admin: AdministrationRow,
  ledgerClosing: ReadonlyMap<string, number>,
  protocolMinor?: number,
): Promise<FinanceBusinessFigures['bank']> {
  const accounts = await db
    .select({
      id: financeBankAccounts.id,
      currency: financeBankAccounts.currency,
      accountId: financeBankAccounts.accountId,
    })
    .from(financeBankAccounts)
    .where(eq(financeBankAccounts.adminId, admin.id));
  if (accounts.length === 0) return null;
  // Only accounts in the books' currency add up to one amount.
  const counted = accounts.filter((a) => a.currency === admin.baseCurrency);
  const latest = await statementViews(
    db,
    await latestStatements(db, burrowId, { administrationId: admin.id }),
  );
  const statementOf = new Map(latest.map((s) => [s.bankAccountId, s]));
  const withStatement = counted.flatMap((a) => {
    const s = statementOf.get(a.id);
    return s ? [s] : [];
  });
  // Two bank accounts booked on one ledger account have one balance there between them.
  const fromBooks = new Set(counted.filter((a) => !statementOf.has(a.id)).map((a) => a.accountId));
  // Statement gaps after a business stopped are not an alarm on Overview.
  const gaps = withStatement.flatMap((s) =>
    s.gap && (!admin.endedOn || s.toDate <= admin.endedOn) ? [s.gap.amount] : [],
  );
  const days = withStatement.map((s) => s.toDate).sort();
  return {
    amount: exact(() =>
      sumMinor([
        ...withStatement.map((s) => s.closingBalance),
        ...[...fromBooks].map((id) => ledgerClosing.get(id) ?? 0),
      ]),
    ),
    at: days[0] ?? null,
    accounts: counted.length,
    unexplained: gaps.length > 0 ? exact(() => sumMinor(gaps)) : null,
    // So the tile says an account has no statements yet rather than showing the books' balance as the bank's.
    ...(readsFinanceTodoSetup(protocolMinor)
      ? { withoutStatements: counted.filter((a) => !statementOf.has(a.id)).length }
      : {}),
  };
}

async function figuresOf(
  db: Db,
  burrowId: string,
  admin: AdministrationRow,
  today: string,
  open: readonly OpenItemRow[],
  schemes: readonly VatSchemePeriod[],
  thresholds: readonly OverviewThresholdNote[] | undefined,
  loaded: Pick<LoadedBusiness, 'deadlines' | 'vatPeriodToday' | 'vatPeriodAtEnd' | 'finalVat'> | undefined,
  receivableReservations: ReservationResult | null,
  protocolMinor?: number,
): Promise<FinanceBusinessFigures> {
  const adminDeadlines = loaded?.deadlines ?? [];
  const stopped = admin.endedOn !== null && today > admin.endedOn;
  const resultEnd = stopped ? (admin.endedOn as string) : today;
  const stoppedBeforeBooks = stopped && resultEnd < admin.startDate;
  // The fiscal year that holds `resultEnd` (or the books' first day when later; zero result when stopped before books).
  const yearStart = fiscalYearStart(resultEnd, admin.fiscalYearStartMonth);
  const from = stoppedBeforeBooks
    ? resultEnd
    : admin.startDate > yearStart
      ? admin.startDate > resultEnd
        ? resultEnd
        : admin.startDate
      : yearStart;
  const movements = stoppedBeforeBooks
    ? admin.startDate <= today
      ? await accountMovements(db, admin, admin.startDate, today)
      : []
    : await accountMovements(db, admin, from, resultEnd);
  const ledgerClosing = new Map(movements.map((m) => [m.account.id, m.closing]));
  const lastFrom = yearEarlier(from);
  const lastYear =
    !stoppedBeforeBooks && admin.startDate <= lastFrom
      ? await resultOver(db, admin, lastFrom, yearEarlier(resultEnd))
      : null;
  // Today's status read from the dated schemes, so the Overview never shows one that fell behind them.
  const filing = vatFilingFromSchemes((admin.vatFiling as VatFiling | null) ?? null, schemes);
  const knowsVatScheme = readsFinanceVatScheme(protocolMinor);
  // Today's period by the dated cadence: a cadence change saved mid-period starts later (`vatCadenceChangeStart`). A
  // business set up ahead of its first day shows the VAT period its books open with: an earlier one holds none of
  // their days. Once stopped past its final period without an open VAT return, Overview hides the VAT tile calmly. A
  // return is done when its deadline is marked done or when it is marked filed, as the VAT filing reads it. The final
  // return (the period holding the stop day, by the cadence in force then) stays until then, however late it is.
  const filed = stopped ? await liveFilings(db, admin.id) : null;
  const openVat = (d: FinanceDeadlineItem): d is FinanceDeadlineItem & { dueDate: string } =>
    d.kind === 'vat' &&
    d.doneAt === null &&
    !filed?.has(d.period) &&
    d.dueDate !== null &&
    d.dateSource !== 'none';
  const finalVat = stopped && !stoppedBeforeBooks ? (loaded?.finalVat ?? null) : null;
  const openStoppedVat = stopped
    ? (adminDeadlines.find((d) => openVat(d) && (d.reminded || d.dueDate >= today)) ??
      (finalVat && openVat(finalVat) ? finalVat : undefined))
    : undefined;
  const stoppedEndPeriod =
    stopped && !stoppedBeforeBooks
      ? (loaded?.vatPeriodAtEnd ?? vatPeriodOf(resultEnd, admin.vatPeriod))
      : null;
  const stoppedVatDone =
    stopped &&
    (stoppedBeforeBooks ||
      (!openStoppedVat && (stoppedEndPeriod === null || today > periodRange(stoppedEndPeriod).to)));
  const refDay = stopped ? resultEnd : vatSchemeRefDay(today, admin.startDate);
  const period = openStoppedVat
    ? openStoppedVat.period
    : ((stopped ? stoppedEndPeriod : refDay === today ? loaded?.vatPeriodToday : undefined) ??
      vatPeriodOf(refDay, admin.vatPeriod));
  const span = periodRange(period);
  const periodScheme = vatSchemeForRange(schemes, span.from, span.to, filing, admin.startDate);
  const hideVat =
    stoppedVatDone ||
    admin.baseCurrency !== 'EUR' ||
    (!knowsVatScheme &&
      (isNoVatReturns(filing) || (filing === 'unity' && !readsFinanceForms(protocolMinor))));
  const answersOn = readsFinanceAnswers(protocolMinor);
  const omitDue = filing === 'unity' || isNoVatScheme(periodScheme);
  const deadlinesOn = readsFinanceDeadlines(protocolMinor);
  const [resultNotes, vat] = await Promise.all([
    answersOn && !stoppedBeforeBooks
      ? overviewResultNotes(db, admin, from, resultEnd)
      : Promise.resolve(null),
    hideVat
      ? Promise.resolve(null)
      : (async () => {
          const report = await vatReport(db, admin, period, undefined, protocolMinor);
          const due = report.rubrics.find((r) => r.rubric === '5g');
          // The resolved row of today's period: the owner's notice date, else the standard date of the cadence and
          // filing in force for it; none when the period has no return (the seam, `vatReturnAppliesForPeriod`).
          const vatDue =
            [...adminDeadlines, ...(finalVat ? [finalVat] : [])].find(
              (d) => d.kind === 'vat' && d.period === period,
            )?.dueDate ?? undefined;
          return {
            period,
            amount: due?.vat ?? 0,
            // A period with no return of its own (KOR or exempt on all its days, or a VAT unity) shows no due day.
            ...(vatDue && !omitDue ? { due: vatDue } : {}),
            toReview: report.toReviewCount ?? report.toReview.length,
            ...(answersOn
              ? {
                  incomingWaiting: report.incomingWaiting ?? 0,
                  incomingOtherAnswers: report.incomingOtherAnswers ?? 0,
                }
              : {}),
            ...(knowsVatScheme && periodScheme ? { scheme: periodScheme } : {}),
            // What a period without returns deducts: bookings to check, not an incidental return.
            ...(knowsVatScheme && isNoVatScheme(periodScheme)
              ? { inputVat: report.rubrics.find((r) => r.rubric === '5b')?.vat ?? 0 }
              : {}),
            // Where the scheme changed, what is due by the due day is the regular return's alone.
            ...(report.split ? { split: report.split } : {}),
          };
        })(),
  ]);
  const receivableItems = open.filter(
    (i) => i.administrationId === admin.id && i.side === 'receivable' && i.documentKind !== 'receipt',
  );
  const receivableAfterPending = receivableReservations
    ? applyReservations(receivableItems, receivableReservations)
    : receivableItems;
  return {
    administrationId: admin.id,
    currency: admin.baseCurrency,
    bank: await bankFigures(db, burrowId, admin, ledgerClosing, protocolMinor),
    result: {
      from,
      to: resultEnd,
      amount: stoppedBeforeBooks ? 0 : profitAndLoss({ rows: movements.map(toRow) }).result,
      lastYear,
      ...(resultNotes
        ? {
            waitingPayments: resultNotes.waitingPayments,
            beforeCorporateTax: resultNotes.beforeCorporateTax,
          }
        : {}),
    },
    vat,
    // Receipt items stay apart from “owed” until private/cash settlement is wired (they may already be paid in cash).
    receivable: owed(receivableItems),
    payable: owed(
      open.filter(
        (i) => i.administrationId === admin.id && i.side === 'payable' && i.documentKind !== 'receipt',
      ),
    ),
    ...(thresholds && thresholds.length > 0 ? { thresholds: [...thresholds] } : {}),
    ...(deadlinesOn
      ? {
          overdueSalesCount: overdueSalesFromOpenItems(receivableAfterPending, today).length,
          nextDeadline: pickNextDeadline(adminDeadlines, today),
        }
      : {}),
    ...(readsFinanceVatFiled(protocolMinor) ? { setAside: await setAsideOf(db, admin, today) } : {}),
  };
}

/** Every business's figures, or one's (`administrationId`), on `today`. */
export async function financeOverview(
  db: Db,
  burrowId: string,
  today: string,
  administrationId?: string,
  protocolMinor?: number,
): Promise<{ businesses: FinanceBusinessFigures[] }> {
  const admins = await db
    .select()
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.burrowId, burrowId),
        ...(administrationId ? [eq(financeAdministrations.id, administrationId)] : []),
      ),
    )
    .orderBy(asc(financeAdministrations.name));
  if (administrationId && admins.length === 0) throw notFound('Administration');
  if (!isCalendarDate(today)) throw new RangeError('today is not a day');
  // Open items as the reports read them: every one of them, on today. The drafts reserving receivables are read in
  // the same snapshot, so an approval in between never counts a settled invoice as overdue.
  const [{ open, receivableReservations }, loadedDeadlines, schemesByAdmin] = await Promise.all([
    inSnapshot(db, async (snapshot) => {
      const items = await openItems(
        snapshot,
        admins.map((a) => a.id),
        { at: today },
      );
      const openReceivables = items.filter((i) => i.side === 'receivable');
      const reservations =
        readsFinanceDeadlines(protocolMinor) && openReceivables.length > 0
          ? await loadItemReservations(snapshot, burrowId, openReceivables)
          : null;
      return { open: items, receivableReservations: reservations };
    }),
    loadBusinessDeadlines(db, burrowId, today, administrationId, { allowMissing: true }),
    loadVatSchemes(db, admins),
  ]);
  const thresholdsByAdmin = readsFinanceIcp(protocolMinor)
    ? await overviewThresholdsForAdmins(db, admins, schemesByAdmin, today)
    : new Map<string, OverviewThresholdNote[]>();
  const businesses: FinanceBusinessFigures[] = [];
  for (const admin of admins) {
    businesses.push(
      await figuresOf(
        db,
        burrowId,
        admin,
        today,
        open,
        schemesByAdmin.get(admin.id) ?? [],
        thresholdsByAdmin.get(admin.id),
        loadedDeadlines.byAdmin.get(admin.id),
        receivableReservations,
        protocolMinor,
      ),
    );
  }
  return { businesses };
}
