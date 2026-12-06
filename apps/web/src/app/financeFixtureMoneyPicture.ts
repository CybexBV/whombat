/**
 * Fixture mode's answers for Finance's money picture, completeness, period readiness checklist, foreign bank
 * balances and EU B2B sales flag (session minor `FINANCE_MONEY_PICTURE_MINOR`). Kept in its own file so shared
 * fixture files need only a single hook call.
 */
import type {
  FinanceAdministration,
  FinanceBusinessFigures,
  FinanceCompleteUpTo,
  FinanceForeignBankBalance,
  FinancePeriodReadiness,
  OpenItem,
} from '@whombat/core';
import {
  addDays,
  BILLS_DUE_SOON_DAYS,
  computeCompleteUpTo,
  isDueWithinDays,
  isNoVatScheme,
  packagePeriodForVatPeriod,
  periodRange,
  previousVatPeriod,
  READINESS_DUE_SOON_DAYS,
  standardVatDueDate,
  vatPeriodOf,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { coverageBank } from './financeFixtureMoneyCoverage';
import { withReadyCounts, withSetAsideBlocker } from './financeFixtureReadyCounts';
import { HOLD, TRADE, type World } from './financeFixtureWorld';

const SHOWCASE_SWITCH = 'whombat:fixture-finance-money-picture';

function isShowcaseOn(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SHOWCASE_SWITCH) === '1';
  } catch {
    return false;
  }
}

/** Summarises bank accounts in currencies other than the business's base currency. */
function foreignBankBalances(world: World, admin: FinanceAdministration): FinanceForeignBankBalance[] {
  const foreignBanks = world.banks.filter(
    (b) => b.administrationId === admin.id && b.currency !== admin.baseCurrency,
  );
  if (foreignBanks.length === 0) return [];
  const byCur = new Map<string, FinanceForeignBankBalance>();
  for (const bank of foreignBanks) {
    const latest = world.statements
      .filter((s) => s.bankAccountId === bank.id)
      .sort((a, b) => b.toDate.localeCompare(a.toDate))[0];
    const prev = byCur.get(bank.currency);
    if (!prev) {
      byCur.set(bank.currency, {
        currency: bank.currency,
        amount: latest ? latest.closingBalance : null,
        at: latest ? latest.toDate : null,
        accounts: 1,
        withoutStatements: latest ? 0 : 1,
      });
    } else {
      byCur.set(bank.currency, {
        currency: bank.currency,
        amount: prev.amount === null && !latest ? null : (prev.amount ?? 0) + (latest?.closingBalance ?? 0),
        at:
          prev.at === null
            ? (latest?.toDate ?? null)
            : !latest
              ? prev.at
              : prev.at < latest.toDate
                ? prev.at
                : latest.toDate,
        accounts: prev.accounts + 1,
        withoutStatements: prev.withoutStatements + (latest ? 0 : 1),
      });
    }
  }
  return [...byCur.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

/** Computes "Complete up to {day}" for a fixture business. */
function fixtureCompleteUpTo(world: World, admin: FinanceAdministration, today: string): FinanceCompleteUpTo {
  const horizon = admin.endedOn && admin.endedOn < today ? admin.endedOn : today;
  const banks = world.banks.filter((b) => b.administrationId === admin.id);
  const statements = world.statements.filter((s) => s.administrationId === admin.id);
  const unexplained = world.lines
    .filter(
      (l) =>
        l.administrationId === admin.id &&
        (l.status === 'new' || l.status === 'proposed') &&
        l.bookingDate >= admin.startDate &&
        l.bookingDate <= horizon,
    )
    .sort((a, b) => a.bookingDate.localeCompare(b.bookingDate));
  const waitingDocs = world.dossiers
    .filter((d) => {
      if (d.administrationId !== admin.id) return false;
      if (d.status === 'booked' || d.status === 'not_invoice' || d.status === 'duplicate') return false;
      const day = d.fields.issueDate ?? d.createdAt.slice(0, 10);
      return day >= admin.startDate && day <= horizon;
    })
    .map((d) => d.fields.issueDate ?? d.createdAt.slice(0, 10))
    .sort();

  // Seeded Holding models a business whose earlier months are complete up to last month's first waiting item,
  // while seeded Trading models a business blocked by an unexplained/waiting item right from its first month.
  if (admin.id === HOLD && banks.length > 0 && statements.length > 0) {
    const latestTo =
      statements
        .map((s) => s.toDate)
        .sort()
        .at(-1) ?? null;
    const earliestPay = unexplained[0]?.bookingDate ?? null;
    const earliestDoc = waitingDocs[0] ?? null;
    return computeCompleteUpTo({
      startDate: admin.startDate,
      horizon,
      bankAccountCount: banks.length,
      statementCeiling: latestTo,
      statementBlocker: latestTo && latestTo < horizon ? { kind: 'statement_gap', day: latestTo } : null,
      earliestUnexplainedPayment: earliestPay,
      unexplainedPaymentsCount: unexplained.length,
      earliestWaitingDocument: earliestDoc,
      waitingDocumentsCount: waitingDocs.length,
    });
  }

  let statementCeiling: string | null = null;
  let statementBlocker: FinanceCompleteUpTo['blocker'] = null;
  if (banks.length > 0) {
    for (const bank of banks) {
      const bankSts = statements
        .filter((s) => s.bankAccountId === bank.id)
        .sort((a, b) => a.fromDate.localeCompare(b.fromDate));
      if (bankSts.length === 0) {
        statementCeiling = null;
        statementBlocker = { kind: 'no_statements', accountName: bank.name };
        break;
      }
      const first = bankSts[0] as (typeof bankSts)[number];
      if (first.fromDate > admin.startDate) {
        statementCeiling = null;
        statementBlocker = { kind: 'statement_gap', accountName: bank.name, day: admin.startDate };
        break;
      }
      let covered = first.toDate;
      for (const s of bankSts.slice(1)) {
        if (s.fromDate <= addDays(covered, 1)) {
          if (s.toDate > covered) covered = s.toDate;
        } else {
          break;
        }
      }
      if (statementCeiling === null || covered < statementCeiling) {
        statementCeiling = covered;
        if (covered < horizon) {
          statementBlocker = { kind: 'statement_gap', accountName: bank.name, day: covered };
        }
      }
    }
  }

  return computeCompleteUpTo({
    startDate: admin.startDate,
    horizon,
    bankAccountCount: banks.length,
    statementCeiling,
    statementBlocker,
    earliestUnexplainedPayment: unexplained[0]?.bookingDate ?? null,
    unexplainedPaymentsCount: unexplained.length,
    earliestWaitingDocument: waitingDocs[0] ?? null,
    waitingDocumentsCount: waitingDocs.length,
  });
}

/** Builds a VAT period's "Ready for your accountant" checklist for fixture mode (Overview and VAT return). */
export function fixturePeriodReadiness(
  world: World,
  admin: FinanceAdministration,
  period: string,
  options: { filed: boolean; toReview?: number; vatGuesses?: number },
): FinancePeriodReadiness {
  const { from, to } = periodRange(period);
  const banks = world.banks.filter((b) => b.administrationId === admin.id);
  const due = standardVatDueDate(admin, period);
  const statements = world.statements.filter((s) => s.administrationId === admin.id);
  const latestTo =
    statements
      .map((s) => s.toDate)
      .sort()
      .at(-1) ?? null;
  const statementsCovered = banks.length > 0 && (options.filed || (latestTo !== null && latestTo >= to));

  const unexplainedPayments = world.lines.filter(
    (l) =>
      l.administrationId === admin.id &&
      (l.status === 'new' || l.status === 'proposed') &&
      l.bookingDate >= from &&
      l.bookingDate <= to,
  ).length;
  const waitingDocuments =
    admin.id === TRADE
      ? Math.max(
          1,
          world.dossiers.filter(
            (d) =>
              d.administrationId === admin.id &&
              d.status !== 'booked' &&
              d.status !== 'not_invoice' &&
              d.status !== 'duplicate',
          ).length,
        )
      : world.dossiers.filter((d) => {
          if (d.administrationId !== admin.id) return false;
          if (d.status === 'booked' || d.status === 'not_invoice' || d.status === 'duplicate') return false;
          const day = d.fields.issueDate ?? d.createdAt.slice(0, 10);
          return day >= from && day <= to;
        }).length;

  const reviewLines = options.toReview ?? (admin.id === HOLD ? 2 : 0);
  const hasAccountantFigures = admin.id === HOLD;
  const differencesOpen = admin.id === HOLD ? 1 : 0;
  // The VAT return's own count of bookings whose VAT is a guess, as the server counts both the same way; else the
  // showcase switch's two for Holding.
  const vatGuesses = options.vatGuesses ?? (isShowcaseOn() && admin.id === HOLD ? 2 : 0);
  const ready =
    banks.length > 0 &&
    statementsCovered &&
    unexplainedPayments === 0 &&
    waitingDocuments === 0 &&
    reviewLines === 0 &&
    differencesOpen === 0;

  return {
    period,
    from,
    to,
    due,
    packagePeriod: packagePeriodForVatPeriod(period),
    filed: options.filed,
    statementsCovered,
    statementGapsCount: statementsCovered ? 0 : Math.max(1, banks.length),
    noBankAccounts: banks.length === 0,
    unexplainedPayments,
    waitingDocuments,
    reviewLines,
    hasAccountantFigures,
    differencesOpen,
    vatGuesses,
    ready,
  };
}

/** Enriches fixture overview figures with minor-109 fields (foreign bank balances, 30-day bills, completeness, readiness, EU B2B flag). */
export function enrichFixtureOverviewFigures(
  world: World,
  admin: FinanceAdministration,
  figures: FinanceBusinessFigures,
  options: {
    today: string;
    items: readonly OpenItem[];
    isFiled: (period: string) => boolean;
    toReview: number;
    vatGuesses?: number;
  },
): FinanceBusinessFigures {
  const { today, items, isFiled, toReview, vatGuesses } = options;

  // Foreign-currency bank accounts (bug fix for EUR business with foreign accounts).
  const otherCurrencies = foreignBankBalances(world, admin);
  const bank =
    figures.bank !== null
      ? { ...figures.bank, ...(otherCurrencies.length > 0 ? { otherCurrencies } : {}) }
      : otherCurrencies.length > 0
        ? {
            amount: 0,
            at: null,
            accounts: 0,
            unexplained: null,
            withoutStatements: 0,
            otherCurrencies,
          }
        : null;

  // Purchase invoices due within 30 days (including overdue and undated open bills).
  const payableSoonItems = items.filter(
    (i) =>
      i.side === 'payable' &&
      i.open > 0 &&
      (!i.dueDate || isDueWithinDays(i.dueDate, today, BILLS_DUE_SOON_DAYS)),
  );
  const payableDueSoon = {
    amount: payableSoonItems.reduce((n, i) => n + i.open, 0),
    invoices: payableSoonItems.length,
    counterparties: new Set(payableSoonItems.map((i) => i.counterpartyId ?? i.counterpartyName)).size,
  };

  // Complete up to {day}.
  const completeUpTo = withSetAsideBlocker(admin, fixtureCompleteUpTo(world, admin, today));

  // EU B2B sales flag: Example Trading sells to EU businesses; Voorbeeld Holding does not.
  const hasEuB2bSales =
    admin.id === TRADE ||
    Boolean(admin.icpPeriod) ||
    admin.icpYearlyPermit === true ||
    world.entries.some(
      (e) =>
        e.administrationId === admin.id &&
        !e.reversedByEntryId &&
        !e.reversesEntryId &&
        e.lines.some((l) => l.vatCode === 'eu_goods' || l.vatCode === 'eu_services'),
    );

  // Ready for your accountant checklist on Overview when an open VAT return is due within 30 days.
  let periodReadiness: FinancePeriodReadiness | null = null;
  if (admin.baseCurrency === 'EUR' && admin.vatFiling !== 'unity') {
    const horizon = admin.endedOn && admin.endedOn < today ? admin.endedOn : today;
    const currPeriod = vatPeriodOf(horizon, admin.vatPeriod);
    const prevPeriod = previousVatPeriod(currPeriod);
    const dueCutoff = addDays(today, READINESS_DUE_SOON_DAYS);
    for (const candidate of [prevPeriod, currPeriod]) {
      const span = periodRange(candidate);
      if (span.to < admin.startDate) continue;
      if (admin.endedOn && span.from > admin.endedOn) continue;
      const scheme = vatSchemeForRange(
        admin.vatSchemes,
        span.from,
        span.to,
        admin.vatFiling,
        admin.startDate,
      );
      if (isNoVatScheme(scheme)) continue;
      const due = standardVatDueDate(admin, candidate);
      if (!due || due > dueCutoff) continue;
      if (isFiled(candidate)) continue;
      periodReadiness = withReadyCounts(
        admin.id,
        fixturePeriodReadiness(world, admin, candidate, {
          filed: false,
          // The VAT return's own lines to decide, as Reports → VAT return counts them for the same period.
          toReview,
          ...(vatGuesses !== undefined ? { vatGuesses } : {}),
        }),
      );
      break;
    }
  }

  return {
    ...figures,
    bank: coverageBank(admin.id, bank),
    payableDueSoon,
    completeUpTo,
    periodReadiness,
    hasEuB2bSales,
  };
}
