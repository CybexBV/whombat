/**
 * Pure rules for Finance's guided first-hour start (docs/architecture/finance.md, docs/decisions/finance.md):
 * - the books' first day from the last day the accountant finished (next day, or 1 Jan of this year when unknown);
 * - the four setup steps' states (done, now, later) from live business, mail, bank and accountant facts;
 * - what the ready-to-copy email to the accountant asks for (starting figures opening on the books' first day,
 *   already-filed VAT returns since then, and how VAT is filed when left to the accountant).
 * Pure, so web screens, fixtures and tests decide alike.
 */
import type { FinanceDate, PeriodKey, VatFiling } from '../domain/finance.js';
import { addDays, isCalendarDate, periodRange } from './periods.js';
import { isNoVatReturns } from './vat-nl.js';

/** The four steps of Finance's guided start, in order. */
export const GUIDED_START_STEPS = ['business', 'mail', 'bank', 'accountant'] as const;
export type GuidedStartStepId = (typeof GUIDED_START_STEPS)[number];

/** How one step appears in the guided start. */
export type GuidedStartStepState = 'done' | 'now' | 'later';

/** Live facts that decide which guided-start steps are done or still open. */
export interface GuidedStartFacts {
  /** At least one business exists in Finance. */
  hasBusiness: boolean;
  /** At least one mail source is connected. */
  hasMailSource: boolean;
  /** The owner chose to add files themselves instead of connecting a mailbox. */
  mailSelf: boolean;
  /** At least one bank statement has been imported. */
  hasBankStatement: boolean;
  /** At least one bank link is connected. */
  hasBankLink: boolean;
  /** Starting figures or earlier filed VAT returns are still open (neither imported nor dismissed). */
  needsAccountantFiles: boolean;
}

/** One step of the guided start as the screen draws it. */
export interface GuidedStartStep {
  id: GuidedStartStepId;
  state: GuidedStartStepState;
  done: boolean;
  /** Steps 2–4 unlock once the first business exists. */
  unlocked: boolean;
}

/**
 * The books' first day from the last day the accountant finished everything:
 * the next calendar day when a valid date is given, else 1 January of `today`'s year.
 */
export function startDateFromAccountantDay(
  accountantDoneUpTo: FinanceDate | null | undefined,
  today: FinanceDate,
): FinanceDate {
  if (accountantDoneUpTo && isCalendarDate(accountantDoneUpTo)) {
    return addDays(accountantDoneUpTo, 1);
  }
  return `${today.slice(0, 4)}-01-01`;
}

/** The day before the books' first day (the last day covered by the accountant's earlier work). */
export function accountantDoneUpToOf(startDate: FinanceDate): FinanceDate {
  return addDays(startDate, -1);
}

/** Quick-fill dates for “Up to which day has your accountant done everything?”: last completed quarter and last year. */
export function accountantCutoffPresets(
  today: FinanceDate,
): { kind: 'last_quarter' | 'last_year'; date: FinanceDate }[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const lastYear: FinanceDate = `${year - 1}-12-31`;
  const lastQuarter: FinanceDate =
    month <= 3 ? lastYear : month <= 6 ? `${year}-03-31` : month <= 9 ? `${year}-06-30` : `${year}-09-30`;
  if (lastQuarter === lastYear) return [{ kind: 'last_year', date: lastYear }];
  return [
    { kind: 'last_quarter', date: lastQuarter },
    { kind: 'last_year', date: lastYear },
  ];
}

/**
 * Resolves each guided-start step's state (`done`, `now`, `later`) and which step is active.
 * Before a business exists, `business` is always active and `now` while steps 2–4 are `later` and locked.
 * Once a business exists, any step may be opened; the active unfinished step is `now`, finished steps stay `done`,
 * and other unfinished steps are `later`.
 */
export function guidedStartSteps(
  facts: GuidedStartFacts,
  selectedStep?: GuidedStartStepId | null,
): {
  steps: GuidedStartStep[];
  active: GuidedStartStepId | null;
  allDone: boolean;
  openCount: number;
} {
  const doneById: Record<GuidedStartStepId, boolean> = {
    business: facts.hasBusiness,
    mail: facts.hasBusiness && (facts.hasMailSource || facts.mailSelf),
    bank: facts.hasBusiness && (facts.hasBankStatement || facts.hasBankLink),
    accountant: facts.hasBusiness && !facts.needsAccountantFiles,
  };
  const firstOpen = GUIDED_START_STEPS.find((id) => !doneById[id]) ?? null;
  const active: GuidedStartStepId | null = !facts.hasBusiness
    ? 'business'
    : selectedStep
      ? selectedStep
      : firstOpen;
  const steps: GuidedStartStep[] = GUIDED_START_STEPS.map((id) => {
    const done = doneById[id];
    const state: GuidedStartStepState = done ? 'done' : id === active ? 'now' : 'later';
    return {
      id,
      state,
      done,
      unlocked: id === 'business' || facts.hasBusiness,
    };
  });
  const openCount = steps.filter((s) => !s.done).length;
  return {
    steps,
    active,
    allDone: openCount === 0,
    openCount,
  };
}

/** Whether `startDate` falls on the first day of the business's fiscal year (default January 1). */
export function isFiscalYearStart(startDate: FinanceDate, fiscalYearStartMonth = 1): boolean {
  const month = Number(startDate.slice(5, 7));
  const day = Number(startDate.slice(8, 10));
  return month === fiscalYearStartMonth && day === 1;
}

/** Structured facts carried by the ready-to-copy email to the accountant (step 4 and To do's setup row). */
export interface AccountantEmailSpec {
  businessName: string;
  /** The books' first day: starting figures and auditfile must open on this day. */
  startDate: FinanceDate;
  /** True when `startDate` is the first day of the fiscal year (a year's auditfile opens on this day). */
  isYearStart: boolean;
  /** Earlier filed VAT return periods since `startDate`, when any are still open. */
  earlierPeriods: { first: PeriodKey; last: PeriodKey; count: number } | null;
  /** True when the owner left VAT filing to ask the accountant. */
  askVatFiling: boolean;
  /** False under KOR or wholly exempt: there are no VAT returns to ask for. */
  filesVatReturns: boolean;
}

/** Builds the structured facts for the ready-to-copy email to the accountant. */
export function accountantEmailSpec(input: {
  businessName: string;
  startDate: FinanceDate;
  fiscalYearStartMonth?: number;
  vatFiling?: VatFiling | null;
  earlierPeriods?: readonly PeriodKey[];
}): AccountantEmailSpec {
  const uniquePeriods = [...new Set(input.earlierPeriods ?? [])].sort((a, b) =>
    periodRange(a).from < periodRange(b).from ? -1 : periodRange(a).from > periodRange(b).from ? 1 : 0,
  );
  const first = uniquePeriods[0];
  const last = uniquePeriods.at(-1);
  return {
    businessName: input.businessName,
    startDate: input.startDate,
    isYearStart: isFiscalYearStart(input.startDate, input.fiscalYearStartMonth ?? 1),
    earlierPeriods: first && last ? { first, last, count: uniquePeriods.length } : null,
    askVatFiling: input.vatFiling === null,
    filesVatReturns: !isNoVatReturns(input.vatFiling),
  };
}
