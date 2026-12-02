/**
 * Finance's addresses on the web (Whombat finance.md): `/finance` and `/finance/<tab>` with the business they show
 * (`?admin=fad_…`, or `staging` for what waits for one), Questions' group (`&reason=`), Documents' filter and search,
 * the report, its period and the account opened in the trial balance, and the kind of import. Anything else is dropped,
 * so a stale or hand-made link still opens the page.
 */
import { FINANCE_TABS, type FinanceTab } from '@whombat/client/finance';
import { AccountCode, FinanceAdministrationId, ImportKind, PeriodKey, QuestionReason } from '@whombat/core';
import { FINANCE_SEARCH_MAX } from '@whombat/core/contracts';

type Raw = Record<string, unknown>;

export const DOCUMENT_FILTERS = ['all', 'todo', 'booked', 'not', 'aside'] as const;
export type DocumentFilter = (typeof DOCUMENT_FILTERS)[number];

export const FINANCE_REPORTS = ['trial', 'open', 'vat', 'compare'] as const;
export type FinanceReport = (typeof FINANCE_REPORTS)[number];

/** Staging: the documents nobody could place yet. */
export const STAGING = 'staging';

export interface FinanceSearch {
  /** One business (`fad_…`) or `staging`; every business without. */
  admin?: string;
  /** Questions: one reason within the business. */
  reason?: QuestionReason;
  /** Documents: the filter chip (All without). */
  filter?: Exclude<DocumentFilter, 'all'>;
  /** Documents: what was typed in the search box. */
  q?: string;
  /** Reports: which one (the trial balance without). */
  report?: Exclude<FinanceReport, 'trial'>;
  /** Reports: a month, a quarter or a year. */
  period?: string;
  /** Reports: the account opened in the trial balance. */
  account?: string;
  /** Import: the kind chosen. */
  kind?: ImportKind;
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
  if (raw.filter === 'todo' || raw.filter === 'booked' || raw.filter === 'not' || raw.filter === 'aside')
    out.filter = raw.filter;
  if (typeof raw.q === 'string' && raw.q.trim()) out.q = raw.q.slice(0, FINANCE_SEARCH_MAX);
  if (raw.report === 'open' || raw.report === 'vat' || raw.report === 'compare') out.report = raw.report;
  if (PeriodKey.safeParse(raw.period).success) out.period = raw.period as string;
  if (AccountCode.safeParse(raw.account).success) out.account = raw.account as string;
  const kind = ImportKind.safeParse(raw.kind);
  if (kind.success) out.kind = kind.data;
  return out;
}

/** Whether `/finance/<tab>` names a tab of its own (the overview is `/finance`). */
export function isFinanceTabParam(raw: string): raw is Exclude<FinanceTab, 'overview'> {
  return raw !== 'overview' && (FINANCE_TABS as readonly string[]).includes(raw);
}
