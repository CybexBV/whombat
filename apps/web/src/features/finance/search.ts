/**
 * Finance's addresses on the web (Whombat finance.md): `/finance` and `/finance/<page>` with the business they show
 * (`?admin=fad_…`, or `staging` for what waits for one), To do's reason from an Inbox item (`&reason=`), Documents'
 * filter and search, To do's VAT period (`&needs=`), the report, its period and the account opened in the trial balance,
 * the kind of import, and where a document's page was opened from. Anything else is dropped, so a stale or hand-made
 * link still opens the page. The old tabs' addresses (`/finance/questions`, `/finance/journal`) still open what took
 * their place (`financeAlias`).
 */
import { notFound, redirect } from '@tanstack/react-router';
import { FINANCE_VIEWS, type FinanceView } from '@whombat/client/finance/views';
import {
  AccountCode,
  FinanceAccountantBatchId,
  FinanceAccountantFileId,
  FinanceAdministrationId,
  FinanceBankAccountId,
  FinanceBankLineId,
  FinanceDate,
  ImportKind,
  PeriodKey,
  QuestionReason,
} from '@whombat/core';
import { FINANCE_SEARCH_MAX } from '@whombat/core/contracts';

type Raw = Record<string, unknown>;

export const DOCUMENT_FILTERS = ['all', 'todo', 'booked', 'not', 'aside'] as const;
export type DocumentFilter = (typeof DOCUMENT_FILTERS)[number];

/** Reports' segments, in their order; without `report` the address shows the first, Profit and loss. */
export const FINANCE_REPORTS = [
  'profit_loss',
  'vat',
  'icp',
  'open',
  'trial',
  'bookings',
  'compare',
  'accountant',
  'from_accountant',
] as const;
export type FinanceReport = (typeof FINANCE_REPORTS)[number];

/** Staging: the documents nobody could place yet. */
export const STAGING = 'staging';

export interface FinanceSearch {
  /** One business (`fad_…`) or `staging`; every business without. */
  admin?: string;
  /** To do: only this reason's questions (an Inbox item's group). */
  reason?: QuestionReason;
  /** To do: subset filter from an Inbox reminder (`bank`, `overdue` sales invoices, or `deadlines`). */
  only?: 'bank' | 'overdue' | 'deadlines';
  /** To do: only what the VAT return of this period needs (a period key). */
  needs?: string;
  /** A payment opened from the business status, or a statement requested by a checklist. */
  payment?: string;
  bank?: string;
  since?: string;
  until?: string;
  /** Documents: the filter chip (All without). */
  filter?: Exclude<DocumentFilter, 'all'>;
  /** Documents: what was typed in the search box. */
  q?: string;
  /** Reports: which one (Profit and loss without). */
  report?: FinanceReport;
  /** Reports: a month, a quarter or a year. */
  period?: string;
  /**
   * Reports → the accountant's list: the year in `period` is a yearly VAT return's, January to December, not the fiscal
   * year of the same number (they differ for a fiscal year that doesn't start in January).
   */
  vatYear?: true;
  /** Reports: the account opened in the trial balance. */
  account?: string;
  /** Reports → From your accountant: one fiscal year of the documents (every year without). */
  year?: number;
  /** Reports → From your accountant: one document's page (`faf_…`). */
  file?: string;
  /** Reports → From your accountant: a ZIP's review (`fab_…`). */
  batch?: string;
  /** Import: the kind chosen. */
  kind?: ImportKind;
  /** A document's page opened from To do: its back link and stepper go through To do. */
  from?: 'todo';
}

/**
 * The accountant's list for a VAT period's checklist, on the days it counts: a yearly return's year says it is one, so
 * the list doesn't read it as the fiscal year of the same number.
 */
export function accountantListOf(admin: string, period: string): FinanceSearch {
  return {
    admin,
    report: 'accountant',
    period,
    ...(/^\d{4}$/.test(period) ? { vatYear: true as const } : {}),
  };
}

/** A business's id or `staging`, as `?admin=` takes it. */
export function adminParam(value: unknown): string | undefined {
  if (value === STAGING) return STAGING;
  return FinanceAdministrationId.safeParse(value).success ? (value as string) : undefined;
}

export function validateFinanceSearch(raw: Raw): FinanceSearch {
  const out: FinanceSearch = {};
  const admin = adminParam(raw.admin);
  if (admin) out.admin = admin;
  const reason = QuestionReason.safeParse(raw.reason);
  if (reason.success) out.reason = reason.data;
  if (raw.only === 'bank' || raw.only === 'overdue' || raw.only === 'deadlines') out.only = raw.only;
  if (admin && admin !== STAGING) {
    if (FinanceBankLineId.safeParse(raw.payment).success) out.payment = raw.payment as string;
    if (FinanceBankAccountId.safeParse(raw.bank).success) {
      out.bank = raw.bank as string;
      if (
        FinanceDate.safeParse(raw.since).success &&
        FinanceDate.safeParse(raw.until).success &&
        String(raw.since) <= String(raw.until)
      ) {
        out.since = raw.since as string;
        out.until = raw.until as string;
      }
    }
  }
  if (PeriodKey.safeParse(raw.needs).success) out.needs = raw.needs as string;
  if (raw.filter === 'todo' || raw.filter === 'booked' || raw.filter === 'not' || raw.filter === 'aside')
    out.filter = raw.filter;
  if (typeof raw.q === 'string' && raw.q.trim()) out.q = raw.q.slice(0, FINANCE_SEARCH_MAX);
  if ((FINANCE_REPORTS as readonly unknown[]).includes(raw.report)) out.report = raw.report as FinanceReport;
  if (PeriodKey.safeParse(raw.period).success) out.period = raw.period as string;
  if (raw.vatYear === true || raw.vatYear === 'true') out.vatYear = true;
  if (AccountCode.safeParse(raw.account).success) out.account = raw.account as string;
  const year = Number(raw.year);
  if (Number.isInteger(year) && year >= 1900 && year <= 2999) out.year = year;
  if (FinanceAccountantFileId.safeParse(raw.file).success) out.file = raw.file as string;
  else if (FinanceAccountantBatchId.safeParse(raw.batch).success) out.batch = raw.batch as string;
  const kind = ImportKind.safeParse(raw.kind);
  if (kind.success) out.kind = kind.data;
  if (raw.from === 'todo') out.from = 'todo';
  return out;
}

/** Whether `/finance/<page>` names a page of its own (the overview is `/finance`). */
export function isFinanceTabParam(raw: string): raw is Exclude<FinanceView, 'overview'> {
  return raw !== 'overview' && (FINANCE_VIEWS as readonly string[]).includes(raw);
}

/**
 * Where an old tab's address goes now, with what it carried: Questions became To do, the Journal became Reports' All
 * bookings. Null for any other address. Inbox items and links saved before keep working.
 */
export function financeAlias(
  raw: string,
  search: FinanceSearch,
): { tab: Exclude<FinanceView, 'overview'>; search: FinanceSearch } | null {
  if (raw === 'questions') return { tab: 'todo', search };
  if (raw === 'journal') return { tab: 'reports', search: { ...search, report: 'bookings' } };
  return null;
}

/**
 * Before `/finance/<page>` opens: an old tab's address (an Inbox item, a saved link) goes to what took its place, with
 * what it carried, and a name that is no page is not found.
 */
export function guardFinanceTab(raw: string, search: FinanceSearch): void {
  const alias = financeAlias(raw, search);
  if (alias)
    throw redirect({
      to: '/finance/$tab',
      params: { tab: alias.tab },
      search: alias.search,
      replace: true,
    } as never);
  if (!isFinanceTabParam(raw)) throw notFound();
}
