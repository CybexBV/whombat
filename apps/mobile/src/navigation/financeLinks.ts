/**
 * Where a Finance link opens on the phone (docs/decisions/finance.md, “Finance on the phone”): To do's links — what a
 * Finance Inbox item opens, `/finance/todo?admin=…&reason=…` and the old `/finance/questions?…` — open the phone's own
 * questions, one at a time, while the phone shows Finance; every other Finance page (a document, the bank, the reports,
 * a deadline, an overdue invoice) stays on the web. Whether the phone shows Finance is set by the owner's bridge in the
 * navigator, as the box's version and Finance's status are known; until then, and on an older box, links go to the web.
 */
import { splitBurrowPath } from '@whombat/client';
import { PeriodKey, QuestionReason } from '@whombat/core';
import { APP_SCHEME } from './routes';

let shown = false;

/** Whether the phone shows Finance itself: set by the navigator's bridge, off until it knows. */
export function setPhoneFinance(on: boolean): void {
  shown = on;
}

export function phoneFinance(): boolean {
  return shown;
}

/** What the phone's questions screen takes from a link: the business (or `staging`), the reason, payments only. */
export interface FinanceQuestionsParams {
  admin?: string;
  reason?: QuestionReason;
  only?: 'bank';
  needs?: string;
}

const ADMIN = /^(fad_[A-Za-z0-9_-]{1,64}|staging)$/;

/** The questions a To do link asks for, as the screen's params; null for a page the phone doesn't show. */
export function financeQuestionsOf(path: string): FinanceQuestionsParams | null {
  const [beforeHash = ''] = path.split('#');
  const [pathname = '', search = ''] = beforeHash.split('?');
  const split = splitBurrowPath(pathname);
  if (!split || !/^\/finance\/(todo|questions)\/?$/.test(split.path)) return null;
  const query = new URLSearchParams(search);
  const only = query.get('only');
  // Overdue invoices and deadlines are followed up on the web.
  if (only && only !== 'bank') return null;
  const admin = query.get('admin');
  const needs = PeriodKey.safeParse(query.get('needs'));
  if (query.has('needs') && (!needs.success || !admin || admin === 'staging' || !ADMIN.test(admin)))
    return null;
  const reason = QuestionReason.safeParse(query.get('reason'));
  return {
    ...(needs.success ? { needs: needs.data } : {}),
    ...(admin && ADMIN.test(admin) ? { admin } : {}),
    ...(reason.success ? { reason: reason.data } : {}),
    ...(only === 'bank' ? { only } : {}),
  };
}

/** The phone's address of the questions a To do link asks for (`whombat://finance/questions?…`); null otherwise. */
export function financeAppUrl(path: string): string | null {
  const params = financeQuestionsOf(path);
  if (!params) return null;
  const query = new URLSearchParams(params as Record<string, string>).toString();
  return `${APP_SCHEME}://finance/questions${query ? `?${query}` : ''}`;
}

/** Where `openHref` sends a Finance link: the phone's questions while the phone shows Finance, else null (the web). */
export function phoneFinanceUrl(path: string): string | null {
  return shown ? financeAppUrl(path) : null;
}

/** A document or the selected list when the phone hands a VAT question to the web. */
export function reviewWebPath(path: string, admin?: string, needs?: string) {
  if (!needs) return path;
  const [base, query] = path.split('?');
  const document = base?.startsWith('/finance/documents/');
  const bank = base === '/finance/bank' && !!new URLSearchParams(query).get('payment');
  const params = new URLSearchParams(document || bank ? query : undefined);
  if (document) params.set('from', 'todo');
  if (admin) params.set('admin', admin);
  params.set('needs', needs);
  return `${document || bank ? base : '/finance/todo'}?${params}`;
}
