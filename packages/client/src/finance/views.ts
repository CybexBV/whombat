/**
 * Lightweight Finance route constants and helpers kept free of domain/client barrel imports so the web router
 * can validate `/finance` routes without pulling Finance client logic into initial chunks.
 */

/** Finance's place on the web. */
export const FINANCE_PATH = '/finance';

/** Finance's tabs, in the place's order: the overview is the place's own address. */
export const FINANCE_TABS = ['overview', 'todo', 'documents', 'bank', 'reports'] as const;
export type FinanceTab = (typeof FINANCE_TABS)[number];

/** Finance's pages: its tabs, Import, and the guided start (Setup), pages of their own without a tab. */
export const FINANCE_VIEWS = [...FINANCE_TABS, 'import', 'setup'] as const;
export type FinanceView = (typeof FINANCE_VIEWS)[number];

export function isFinanceTab(value: unknown): value is FinanceTab {
  return typeof value === 'string' && (FINANCE_TABS as readonly string[]).includes(value);
}

export function isFinanceView(value: unknown): value is FinanceView {
  return typeof value === 'string' && (FINANCE_VIEWS as readonly string[]).includes(value);
}

/** A page's address: the overview is `/finance`, every other page `/finance/<page>`. */
export function financeTabPath(tab: FinanceView): string {
  return tab === 'overview' ? FINANCE_PATH : `${FINANCE_PATH}/${tab}`;
}
