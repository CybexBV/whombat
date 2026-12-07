/**
 * Finance's money picture, completeness, rough tax estimate and VAT-limit visibility (Whombat finance.md). Pure:
 * shared by the server, Overview on the web, the assistant and the phone so every surface shows the same sums and
 * never overstates what the owner can spend.
 */
import type { FinanceBusinessFigures } from '../domain/finance-figures.js';
import type { VatThresholdsReport } from '../domain/finance-icp-kor.js';
import type {
  FinanceCompleteBlocker,
  FinanceCompleteUpTo,
  FinanceForeignBankBalance,
} from '../domain/finance-money-picture.js';
import type { FinanceTaxAssessmentKind, FinanceTaxEstimate } from '../domain/finance-set-aside.js';
import type { CurrencyCode, FinanceDate, FormKind, PeriodKey } from '../domain/finance-types.js';
import { daysBetween } from './deadlines.js';
import { addDays, periodKind, periodRange, vatPeriodOf } from './periods.js';

/** A bank balance older than a week is flagged as stale. */
export const BANK_STALE_DAYS = 7;

/** Purchase invoices due within this many days come off *Yours to spend*. */
export const BILLS_DUE_SOON_DAYS = 30;

/** Overview shows a business's VAT-period readiness checklist when a return is due within this many days. */
export const READINESS_DUE_SOON_DAYS = 30;

/** VAT threshold cards show once turnover reaches this share of the limit (or once crossed). */
export const THRESHOLD_SHOW_PERCENT = 70;

/** Dutch corporate tax (VPB) lower bracket ceiling: €200,000 in cents. */
export const NL_VPB_BRACKET_LIMIT_CENTS = 20_000_000;
/** Dutch VPB lower-bracket rate in basis points (19 %). */
export const NL_VPB_LOW_RATE_BPS = 1900;
/** Dutch VPB upper-bracket rate in basis points (25.8 %). */
export const NL_VPB_HIGH_RATE_BPS = 2580;
/** Rough Dutch income-tax rule-of-thumb rate for an eenmanszaak in basis points (30 %). */
export const NL_IB_ESTIMATE_RATE_BPS = 3000;

/** Whether a calendar date is due within `days` of `today` (including overdue dates). */
export function isDueWithinDays(dueDate: FinanceDate, today: FinanceDate, days: number): boolean {
  return dueDate <= addDays(today, days);
}

/** Quarter or year key for downloading the accountant's period package for a VAT period. */
export function packagePeriodForVatPeriod(period: PeriodKey): string {
  const kind = periodKind(period);
  if (kind === 'quarter' || kind === 'year') return period;
  return vatPeriodOf(periodRange(period).from, 'quarter');
}

export interface EstimateTaxInput {
  formKind: FormKind | null;
  currency: CurrencyCode;
  /** The tax year covered by the estimate (fiscal year for BV, calendar year for eenmanszaak). */
  from: FinanceDate;
  to: FinanceDate;
  /** Result so far this year in cents (positive is profit). */
  resultCents: number;
  /** For a BV: false once corporate-tax expense (account 9000) is booked in the fiscal year. */
  beforeCorporateTax?: boolean | undefined;
  /** True when the owner has already entered a provisional tax bill for this tax year (even if paid in full). */
  hasAssessmentForCurrentYear: boolean;
  /** Payments already booked for this tax year (e.g. corporate-tax answers on the bank). */
  paidCents?: number | undefined;
  /** True when the business stopped before its books began. */
  stoppedBeforeBooks?: boolean | undefined;
}

/**
 * Rough estimate of this year's corporate or income tax from positive profit when no provisional tax bill has been
 * entered for the current year. Rounded to whole euros; returns null when nothing applies or payments cover it.
 */
export function estimateTax(input: EstimateTaxInput): FinanceTaxEstimate | null {
  if (input.currency !== 'EUR') return null;
  if (input.stoppedBeforeBooks) return null;
  if (input.hasAssessmentForCurrentYear) return null;
  if (input.resultCents <= 0) return null;

  let kind: FinanceTaxAssessmentKind;
  let rawCents: number;
  if (input.formKind === 'bv') {
    if (input.beforeCorporateTax === false) return null;
    kind = 'vpb';
    const low = Math.min(input.resultCents, NL_VPB_BRACKET_LIMIT_CENTS);
    const high = Math.max(0, input.resultCents - NL_VPB_BRACKET_LIMIT_CENTS);
    rawCents = Math.round((low * NL_VPB_LOW_RATE_BPS + high * NL_VPB_HIGH_RATE_BPS) / 10_000);
  } else if (input.formKind === 'eenmanszaak') {
    kind = 'income_tax';
    rawCents = Math.round((input.resultCents * NL_IB_ESTIMATE_RATE_BPS) / 10_000);
  } else {
    return null;
  }

  const grossWholeCents = Math.round(rawCents / 100) * 100;
  const paid = Math.max(0, input.paidCents ?? 0);
  const amount = Math.max(0, grossWholeCents - paid);
  if (amount <= 0) return null;

  return {
    kind,
    from: input.from,
    to: input.to,
    profit: input.resultCents,
    amount,
    paid,
  };
}

export interface CompleteUpToInput {
  startDate: FinanceDate;
  /** Today, or `endedOn` when the business stopped earlier. */
  horizon: FinanceDate;
  bankAccountCount: number;
  /** Last day continuously covered by every bank account's statements from `startDate`; null if any account lacks coverage from start. */
  statementCeiling: FinanceDate | null;
  /** What stops statement coverage from reaching `horizon` (or from starting at all). */
  statementBlocker: FinanceCompleteBlocker | null;
  /** Earliest unexplained bank line date on or after `startDate` (and on or before `horizon`), or null. */
  earliestUnexplainedPayment: FinanceDate | null;
  unexplainedPaymentsCount: number;
  /** Earliest waiting document date on or after `startDate` (and on or before `horizon`), or null. */
  earliestWaitingDocument: FinanceDate | null;
  waitingDocumentsCount: number;
  /** Earliest payment still on suspense as of `horizon` (*For my accountant*, *Decide later*), in the same span, or null. */
  earliestSetAsidePayment?: FinanceDate | null;
  setAsidePaymentsCount?: number;
  /** Earliest document still asking “Which business?”, in the same span, or null. */
  earliestUnroutedDocument?: FinanceDate | null;
  unroutedDocumentsCount?: number;
}

/**
 * Pure calculation of “Complete up to {day}”: the last day in `[startDate, horizon]` up to which statements cover
 * every bank account, every payment is explained, and no document dated on or before it waits.
 */
export function computeCompleteUpTo(input: CompleteUpToInput): FinanceCompleteUpTo {
  if (input.horizon < input.startDate) {
    return { upTo: null, blocker: { kind: 'before_start' } };
  }
  if (input.bankAccountCount === 0) {
    return { upTo: null, blocker: { kind: 'no_bank_account' } };
  }
  if (input.statementCeiling === null || input.statementCeiling < input.startDate) {
    return {
      upTo: null,
      blocker: input.statementBlocker ?? { kind: 'no_statements' },
    };
  }

  let cap: FinanceDate = input.statementCeiling < input.horizon ? input.statementCeiling : input.horizon;
  let blocker: FinanceCompleteBlocker | null =
    input.statementCeiling < input.horizon ? input.statementBlocker : null;

  // Each thing that waits stops the books the day before its first one; the earliest wins, the first named on a tie.
  const waits = [
    ['unexplained_payments', input.earliestUnexplainedPayment, input.unexplainedPaymentsCount],
    ['set_aside_payments', input.earliestSetAsidePayment ?? null, input.setAsidePaymentsCount ?? 0],
    ['waiting_documents', input.earliestWaitingDocument, input.waitingDocumentsCount],
    ['unrouted_documents', input.earliestUnroutedDocument ?? null, input.unroutedDocumentsCount ?? 0],
  ] as const;
  for (const [kind, firstDay, count] of waits) {
    if (firstDay === null) continue;
    const waitCap = addDays(firstDay, -1);
    if (waitCap < cap || (waitCap === cap && blocker === null)) {
      cap = waitCap;
      blocker = { kind, count: Math.max(1, count), firstDay };
    }
  }

  if (cap < input.startDate) {
    return { upTo: null, blocker };
  }
  return { upTo: cap, blocker };
}

export type MoneyBankStatus =
  | 'fresh'
  | 'stale'
  | 'partial_statements'
  | 'unexplained_gap'
  | 'no_statements'
  | 'foreign_only'
  | 'no_bank';

export type MoneyCaveat =
  | { kind: 'no_bank'; businessName?: string }
  | { kind: 'foreign_only'; businessName?: string; currencies: FinanceForeignBankBalance[] }
  | { kind: 'no_statements'; businessName?: string }
  | { kind: 'missing_statements'; businessName?: string; count: number }
  | { kind: 'stale_bank'; businessName?: string; at: FinanceDate; daysOld: number }
  | { kind: 'bank_gap'; businessName?: string; amount: number }
  | { kind: 'tax_estimated'; businessName?: string; taxKind: FinanceTaxAssessmentKind; amount: number }
  | { kind: 'waiting_payments'; businessName?: string; count: number }
  | { kind: 'vat_to_decide'; businessName?: string; count: number };

export interface BusinessMoneyPicture {
  administrationId: string;
  name?: string | undefined;
  currency: CurrencyCode;
  /** Latest statement bank balance in `currency`; null when no base-currency statement balance is known. */
  bankAmount: number | null;
  bankAt: FinanceDate | null;
  bankStatus: MoneyBankStatus;
  bankStale: boolean;
  bankDaysOld: number | null;
  bankUnexplained: number | null;
  otherCurrencies: FinanceForeignBankBalance[];
  /** Total to keep aside for tax: VAT owed + open provisional tax bills + rough tax estimate (if any). */
  keepAside: number;
  vatOwed: number;
  /** VAT to claim back (informational only; never subtracted from keepAside or added to spendable). */
  vatRefund: number;
  taxBills: number;
  taxEstimate: FinanceTaxEstimate | null;
  /** Purchase invoices due within 30 days (including overdue/undated open bills; positive amounts only). */
  billsDueSoon: number;
  billsDueSoonInvoices: number;
  /** True when the box supplied `payableDueSoon`; false when falling back to all open payables on an older box. */
  billsDueSoonExact: boolean;
  billsTotal: number;
  billsLater: number;
  /** `bankAmount - keepAside - billsDueSoon`, or null when `bankAmount` is unknown. Never adds receivables or refunds. */
  spendable: number | null;
  /** Open sales invoices (positive amounts only). */
  comingIn: number;
  comingInInvoices: number;
  comingInCounterparties: number;
  lateSalesCount: number;
  caveats: MoneyCaveat[];
}

/** What *Yours to spend* is worked out from: the businesses whose bank balance is known, and what comes off it. */
export interface MoneySpendableFrom {
  businesses: BusinessMoneyPicture[];
  vatOwed: number;
  taxBills: number;
  taxEstimateTotal: number;
  billsDueSoon: number;
  billsDueSoonExact: boolean;
  /** Those businesses' VAT to claim back and bills due later, never part of the sum but said beside it. */
  vatRefund: number;
  billsLater: number;
  /** Those businesses' caveats, and why each business left out isn't in the sum. */
  caveats: MoneyCaveat[];
}

export interface CombinedMoneyPicture {
  currency: CurrencyCode;
  /** True when businesses in the scope keep books in more than one currency (other currencies listed separately). */
  mixedCurrencies: boolean;
  /** Businesses summed into the primary currency row. */
  businesses: BusinessMoneyPicture[];
  /** Businesses in another base currency, never added to the primary currency's totals. */
  otherCurrencyBusinesses: BusinessMoneyPicture[];
  /** The statements' balance of the businesses in `spendableFrom`; null when no business's bank is known. */
  bankAmount: number | null;
  bankAt: FinanceDate | null;
  bankStale: boolean;
  /** Businesses in the primary currency whose bank balance isn't known: their money, tax and bills aren't in `spendable`. */
  notCounted: BusinessMoneyPicture[];
  /** Bank accounts without statements in the businesses that are counted: their money isn't in `bankAmount`. */
  accountsNotCounted: number;
  /**
   * True when no business in the primary currency has a bank account in it and at least one holds only foreign ones (the
   * others none): there is no balance in it, and no statements to ask for.
   */
  foreignOnly: boolean;
  /** True when no business in the primary currency has a bank account at all. */
  noBankAccounts: boolean;
  otherCurrencies: FinanceForeignBankBalance[];
  keepAside: number;
  vatOwed: number;
  vatRefund: number;
  taxBills: number;
  taxEstimateTotal: number;
  hasTaxEstimate: boolean;
  billsDueSoon: number;
  billsDueSoonInvoices: number;
  billsDueSoonExact: boolean;
  billsTotal: number;
  billsLater: number;
  /**
   * The bank less what to keep aside and the bills due soon, per business whose bank is known, added up: one business's
   * tax and bills never come off another's bank. Null when no business's bank is known.
   */
  spendable: number | null;
  spendableFrom: MoneySpendableFrom;
  comingIn: number;
  comingInInvoices: number;
  comingInCounterparties: number;
  lateSalesCount: number;
  caveats: MoneyCaveat[];
}

/**
 * Computes the money row for one business from its overview figures. Never adds open sales invoices, supplier
 * refunds or VAT to claim back to *Yours to spend*.
 */
export function businessMoneyPicture(
  figures: FinanceBusinessFigures,
  options: { today: FinanceDate; name?: string | undefined },
): BusinessMoneyPicture {
  const { today, name } = options;
  const caveats: MoneyCaveat[] = [];
  const tag = name ? { businessName: name } : {};
  const bank = figures.bank;
  const otherCurrencies = bank?.otherCurrencies ?? [];

  let bankAmount: number | null = null;
  let bankAt: FinanceDate | null = null;
  let bankStatus: MoneyBankStatus = 'fresh';
  let bankStale = false;
  let bankDaysOld: number | null = null;
  let bankUnexplained: number | null = null;

  if (!bank) {
    bankStatus = 'no_bank';
    caveats.push({ kind: 'no_bank', ...tag });
  } else if (bank.accounts === 0) {
    bankStatus = 'foreign_only';
    caveats.push({ kind: 'foreign_only', ...tag, currencies: otherCurrencies });
  } else {
    const without = bank.withoutStatements ?? 0;
    const allWithout = without >= bank.accounts || (bank.at === null && bank.withoutStatements === undefined);
    if (allWithout) {
      bankStatus = 'no_statements';
      caveats.push({ kind: 'no_statements', ...tag });
    } else {
      // Only the statements' balance: what the books say about an account without statements isn't proved money.
      bankAmount = bank.amount - (bank.fromBooks ?? 0);
      bankAt = bank.at;
      bankUnexplained = bank.unexplained;
      if (bankAt !== null) {
        const age = daysBetween(bankAt, today);
        bankDaysOld = age;
        if (age > BANK_STALE_DAYS) {
          bankStale = true;
          caveats.push({ kind: 'stale_bank', ...tag, at: bankAt, daysOld: age });
        }
      }
      if (without > 0) {
        caveats.push({ kind: 'missing_statements', ...tag, count: without });
      }
      if (bankUnexplained !== null && bankUnexplained !== 0) {
        caveats.push({ kind: 'bank_gap', ...tag, amount: bankUnexplained });
      }
      if (bankUnexplained !== null && bankUnexplained !== 0) bankStatus = 'unexplained_gap';
      else if (without > 0) bankStatus = 'partial_statements';
      else if (bankStale) bankStatus = 'stale';
      else bankStatus = 'fresh';
    }
  }

  const aside = figures.setAside ?? null;
  const vatOwed = Math.max(0, aside?.vat ?? 0);
  const vatRefund = Math.max(0, aside?.vatRefund ?? 0);
  const taxBills = (aside?.assessments ?? []).reduce((sum, a) => sum + Math.max(0, a.open), 0);
  const taxEstimate = aside?.estimate && aside.estimate.amount > 0 ? aside.estimate : null;
  const keepAside = vatOwed + taxBills + (taxEstimate?.amount ?? 0);
  if (taxEstimate) {
    caveats.push({ kind: 'tax_estimated', ...tag, taxKind: taxEstimate.kind, amount: taxEstimate.amount });
  }

  const billsDueSource = figures.payableDueSoon ?? figures.payable;
  const billsDueSoon = Math.max(0, billsDueSource.amount);
  const billsDueSoonInvoices = billsDueSource.invoices;
  const billsDueSoonExact = figures.payableDueSoon !== undefined;
  const billsTotal = Math.max(0, figures.payable.amount);
  const billsLater = Math.max(0, billsTotal - billsDueSoon);

  const spendable = bankAmount === null ? null : bankAmount - keepAside - billsDueSoon;

  const comingIn = Math.max(0, figures.receivable.amount);
  const comingInInvoices = figures.receivable.invoices;
  const comingInCounterparties = figures.receivable.counterparties;
  const lateSalesCount = figures.overdueSalesCount ?? 0;

  if ((figures.result.waitingPayments ?? 0) > 0) {
    caveats.push({ kind: 'waiting_payments', ...tag, count: figures.result.waitingPayments as number });
  }
  if ((figures.vat?.toReview ?? 0) > 0) {
    caveats.push({ kind: 'vat_to_decide', ...tag, count: figures.vat?.toReview as number });
  }

  return {
    administrationId: figures.administrationId,
    name,
    currency: figures.currency,
    bankAmount,
    bankAt,
    bankStatus,
    bankStale,
    bankDaysOld,
    bankUnexplained,
    otherCurrencies,
    keepAside,
    vatOwed,
    vatRefund,
    taxBills,
    taxEstimate,
    billsDueSoon,
    billsDueSoonInvoices,
    billsDueSoonExact,
    billsTotal,
    billsLater,
    spendable,
    comingIn,
    comingInInvoices,
    comingInCounterparties,
    lateSalesCount,
    caveats,
  };
}

/** Merges foreign-currency balances across businesses by currency code. */
function mergeForeignBalances(list: readonly FinanceForeignBankBalance[]): FinanceForeignBankBalance[] {
  const byCur = new Map<CurrencyCode, FinanceForeignBankBalance>();
  for (const item of list) {
    const prev = byCur.get(item.currency);
    if (!prev) {
      byCur.set(item.currency, { ...item });
      continue;
    }
    const amount =
      prev.amount === null && item.amount === null ? null : (prev.amount ?? 0) + (item.amount ?? 0);
    const at =
      prev.at === null ? item.at : item.at === null ? prev.at : prev.at < item.at ? prev.at : item.at;
    byCur.set(item.currency, {
      currency: item.currency,
      amount,
      at,
      accounts: prev.accounts + item.accounts,
      withoutStatements: prev.withoutStatements + item.withoutStatements,
    });
  }
  return [...byCur.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

/** The caveats that say why a business's bank balance isn't known, and so why it is left out of *Yours to spend*. */
const LEFT_OUT_CAVEATS: ReadonlySet<MoneyCaveat['kind']> = new Set([
  'no_statements',
  'no_bank',
  'foreign_only',
]);

/**
 * Combines one or more businesses into the single money row shown above Overview's cards. Different base currencies
 * are never summed together: the primary currency (EUR when present, else the first) is summed and businesses in
 * another currency are kept in `otherCurrencyBusinesses`. *Keep aside*, the bills and *Coming in* count every business
 * in that currency; *Yours to spend* only those whose bank balance is known (`notCounted` names the others).
 */
export function combinedMoneyPicture(pictures: readonly BusinessMoneyPicture[]): CombinedMoneyPicture {
  const currency =
    pictures.find((p) => p.currency === 'EUR')?.currency ?? pictures[0]?.currency ?? ('EUR' as CurrencyCode);
  const businesses = pictures.filter((p) => p.currency === currency);
  const otherCurrencyBusinesses = pictures.filter((p) => p.currency !== currency);

  const knownBank = businesses.filter((b) => b.bankAmount !== null);
  const notCounted = businesses.filter((b) => b.bankAmount === null);
  const bankAmount =
    knownBank.length > 0 ? knownBank.reduce((sum, b) => sum + (b.bankAmount as number), 0) : null;
  const accountsNotCounted = knownBank.reduce(
    (sum, b) => sum + b.caveats.reduce((n, c) => n + (c.kind === 'missing_statements' ? c.count : 0), 0),
    0,
  );
  const bankAt = knownBank.reduce<FinanceDate | null>(
    (earliest, b) =>
      b.bankAt === null ? earliest : earliest === null || b.bankAt < earliest ? b.bankAt : earliest,
    null,
  );
  const bankStale = businesses.some((b) => b.bankStale);
  // No business has an account in the currency, and some hold foreign ones: there's no balance to add statements for.
  const foreignOnly =
    businesses.some((b) => b.bankStatus === 'foreign_only') &&
    businesses.every((b) => b.bankStatus === 'foreign_only' || b.bankStatus === 'no_bank');
  const noBankAccounts = businesses.length > 0 && businesses.every((b) => b.bankStatus === 'no_bank');
  const otherCurrencies = mergeForeignBalances(businesses.flatMap((b) => b.otherCurrencies));

  const vatOwed = businesses.reduce((sum, b) => sum + b.vatOwed, 0);
  const vatRefund = businesses.reduce((sum, b) => sum + b.vatRefund, 0);
  const taxBills = businesses.reduce((sum, b) => sum + b.taxBills, 0);
  const taxEstimateTotal = businesses.reduce((sum, b) => sum + (b.taxEstimate?.amount ?? 0), 0);
  const keepAside = vatOwed + taxBills + taxEstimateTotal;

  const billsDueSoon = businesses.reduce((sum, b) => sum + b.billsDueSoon, 0);
  const billsDueSoonInvoices = businesses.reduce((sum, b) => sum + b.billsDueSoonInvoices, 0);
  const billsDueSoonExact = businesses.every((b) => b.billsDueSoonExact);
  const billsTotal = businesses.reduce((sum, b) => sum + b.billsTotal, 0);
  const billsLater = businesses.reduce((sum, b) => sum + b.billsLater, 0);

  const spendableFrom: MoneySpendableFrom = {
    businesses: knownBank,
    vatOwed: knownBank.reduce((sum, b) => sum + b.vatOwed, 0),
    taxBills: knownBank.reduce((sum, b) => sum + b.taxBills, 0),
    taxEstimateTotal: knownBank.reduce((sum, b) => sum + (b.taxEstimate?.amount ?? 0), 0),
    billsDueSoon: knownBank.reduce((sum, b) => sum + b.billsDueSoon, 0),
    billsDueSoonExact: knownBank.every((b) => b.billsDueSoonExact),
    vatRefund: knownBank.reduce((sum, b) => sum + b.vatRefund, 0),
    billsLater: knownBank.reduce((sum, b) => sum + b.billsLater, 0),
    // A business left out is described only by why it is left out: its refund, bills and waits aren't in the sum.
    caveats: businesses.flatMap((b) =>
      b.bankAmount !== null ? b.caveats : b.caveats.filter((c) => LEFT_OUT_CAVEATS.has(c.kind)),
    ),
  };
  const spendable =
    bankAmount === null
      ? null
      : bankAmount -
        spendableFrom.vatOwed -
        spendableFrom.taxBills -
        spendableFrom.taxEstimateTotal -
        spendableFrom.billsDueSoon;

  const comingIn = businesses.reduce((sum, b) => sum + b.comingIn, 0);
  const comingInInvoices = businesses.reduce((sum, b) => sum + b.comingInInvoices, 0);
  const comingInCounterparties = businesses.reduce((sum, b) => sum + b.comingInCounterparties, 0);
  const lateSalesCount = businesses.reduce((sum, b) => sum + b.lateSalesCount, 0);

  return {
    currency,
    mixedCurrencies: otherCurrencyBusinesses.length > 0,
    businesses,
    otherCurrencyBusinesses,
    bankAmount,
    bankAt,
    bankStale,
    notCounted,
    accountsNotCounted,
    foreignOnly,
    noBankAccounts,
    otherCurrencies,
    keepAside,
    vatOwed,
    vatRefund,
    taxBills,
    taxEstimateTotal,
    hasTaxEstimate: taxEstimateTotal > 0,
    billsDueSoon,
    billsDueSoonInvoices,
    billsDueSoonExact,
    billsTotal,
    billsLater,
    spendable,
    spendableFrom,
    comingIn,
    comingInInvoices,
    comingInCounterparties,
    lateSalesCount,
    caveats: businesses.flatMap((b) => b.caveats),
  };
}

/** Whether turnover reached at least 70 % of a limit (exact integer math). */
export function atThresholdShowLevel(amount: number, limit: number): boolean {
  return limit > 0 && amount * 100 >= limit * THRESHOLD_SHOW_PERCENT;
}

/**
 * Which VAT threshold cards show on the VAT return: only from 70 % of the limit or once crossed (plus active EU-KOR
 * quarterly filings and bookings needing a check so legal obligations and warnings are never hidden).
 */
export function visibleVatThresholds(
  report: Pick<VatThresholdsReport, 'kor' | 'euKor' | 'distanceSales'>,
  options?: { korJustEnded?: boolean },
): { kor: boolean; euKor: boolean; distanceSales: boolean; any: boolean } {
  const { kor, euKor, distanceSales } = report;
  const showKor =
    atThresholdShowLevel(kor.thisYear, kor.limit) ||
    kor.status === 'exceeded' ||
    kor.thisYearExceeded ||
    kor.previousYearExceeded ||
    kor.crossingSale !== null ||
    kor.needsVat.count > 0 ||
    kor.exemptToCheck.count > 0 ||
    kor.incomeToCheck.count > 0 ||
    kor.toReview.count > 0 ||
    Boolean(options?.korJustEnded) ||
    Boolean(kor.korEndedOn && !kor.korActiveToday);

  const showEuKor =
    euKor.enabled ||
    euKor.appliedQuarters.length > 0 ||
    atThresholdShowLevel(euKor.thisYear, euKor.limit) ||
    euKor.status === 'exceeded' ||
    euKor.thisYearExceeded ||
    euKor.previousYearExceeded;

  const showDistance =
    atThresholdShowLevel(distanceSales.thisYear, distanceSales.limit) ||
    distanceSales.status === 'exceeded' ||
    distanceSales.thisYearExceeded ||
    distanceSales.previousYearExceeded ||
    distanceSales.toCheck.count > 0 ||
    distanceSales.optedForeign ||
    distanceSales.foreignVat;

  return {
    kor: showKor,
    euKor: showEuKor,
    distanceSales: showDistance,
    any: showKor || showEuKor || showDistance,
  };
}
