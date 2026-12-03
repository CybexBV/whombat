/**
 * The bank link's words (Whombat finance.md, “The bank link”): where each account stands, why one is behind and what
 * fills it, and To do's rows for a link that needs the owner. Pure, so the words are tested without a screen.
 */
import type {
  BankLinkBehind,
  FinanceBankLink,
  FinanceBankLinkAccount,
  FinanceTodoBankLink,
} from '@whombat/core';
import { today } from './parts';

/**
 * Ponto's own site, where the owner links banks, makes the integration and renews consent. The setup link opens the
 * form for a new custom integration with its name filled in (Ponto, Custom integrations,
 * https://documentation.myponto.com/developers/custom-integrations, read 3 December 2026).
 */
export const PONTO_DASHBOARD = 'https://dashboard.myponto.com';
export const PONTO_NEW_INTEGRATION = `${PONTO_DASHBOARD}/new-custom-integration?customIntegrationName=Whombat`;

export interface LinkWords {
  t: (key: string, values?: Record<string, string | number>) => string;
  day: (date: string) => string;
}

/** An instant as this device's own calendar day, for the words. */
function dayOf(at: string): string {
  return today(new Date(at));
}

export type LinkTone = 'ok' | 'warn' | 'off';

/** How one account's dot looks: amber when it waits for the owner, grey when it is left alone or not read yet. */
export function accountTone(a: FinanceBankLinkAccount): LinkTone {
  if (a.status === 'behind' || a.consent === 'ended') return 'warn';
  if (a.status === 'current') return a.consent === 'ending' ? 'warn' : 'ok';
  return 'off';
}

/** Why an account is behind and what fills its days: one or two short sentences. */
export function behindWords(behind: BankLinkBehind, through: string | null, w: LinkWords): string {
  const why = w.t(`fin.link.why.${behind}`);
  if (behind === 'consent') return why;
  const fix = through ? w.t('fin.link.fix', { date: w.day(through) }) : w.t('fin.link.fixNoDate');
  return `${why} ${fix}`;
}

/** Where one account stands, as its row's line. */
export function accountWords(a: FinanceBankLinkAccount, w: LinkWords): string {
  switch (a.status) {
    case 'current':
      return a.through
        ? w.t('fin.link.acct.current', { date: w.day(a.through) })
        : w.t('fin.link.acct.currentSoon');
    case 'behind':
      return a.behind ? behindWords(a.behind, a.through, w) : w.t('fin.link.acct.behind');
    case 'waiting':
      return w.t('fin.link.acct.waiting');
    case 'not_in_books':
      return w.t('fin.link.acct.not_in_books');
  }
}

/** The bank's consent, when it ends soon or ended; nothing while it is far off. */
export function consentWords(a: Pick<FinanceBankLinkAccount, 'consent' | 'consentEndsAt'>, w: LinkWords) {
  if (!a.consentEndsAt) return null;
  if (a.consent === 'ending') return w.t('fin.link.consentEnds', { date: w.day(dayOf(a.consentEndsAt)) });
  if (a.consent === 'ended') return w.t('fin.link.consentEnded', { date: w.day(dayOf(a.consentEndsAt)) });
  return null;
}

/** The account in the books a link covers for this bank account, if any. */
export function linkedAccount(
  links: readonly FinanceBankLink[] | undefined,
  bankAccountId: string,
): FinanceBankLinkAccount | null {
  for (const link of links ?? []) {
    const a = link.accounts.find((x) => x.bankAccountId === bankAccountId);
    if (a) return a;
  }
  return null;
}

/** What a To do row's button does: open the link in Settings, open Ponto, or import a statement. */
export type LinkTodoAction = 'settings' | 'ponto' | 'import';

export interface LinkTodoRow {
  key: string;
  title: string;
  line: string;
  action: LinkTodoAction;
}

/** To do's rows for one link that needs the owner: what keeps it from reading, its consent, each account behind. */
export function linkTodoRows(
  link: FinanceTodoBankLink,
  w: LinkWords & { iban: (iban: string) => string },
): LinkTodoRow[] {
  const rows: LinkTodoRow[] = [];
  if (link.problem === 'refused' || link.problem === 'can_pay')
    rows.push({
      key: `${link.linkId}:problem`,
      title: w.t(`fin.todo.link.${link.problem}`),
      line: w.t(`fin.todo.link.${link.problem}Line`),
      action: 'settings',
    });
  if (link.consent && link.consentEndsAt) {
    const date = w.day(dayOf(link.consentEndsAt));
    rows.push({
      key: `${link.linkId}:consent`,
      title: w.t(`fin.todo.link.${link.consent}`, { date }),
      line: w.t(`fin.todo.link.${link.consent}Line`, { date }),
      action: 'ponto',
    });
  }
  for (const b of link.behind)
    rows.push({
      key: `${link.linkId}:${b.bankAccountId}`,
      title: w.t('fin.todo.link.behind', { account: [w.iban(b.iban), b.name].filter(Boolean).join(' · ') }),
      line: behindWords(b.behind, b.through, w),
      action: 'import',
    });
  return rows;
}
