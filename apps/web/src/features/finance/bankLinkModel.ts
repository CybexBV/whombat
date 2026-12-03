/**
 * The bank link's words (Whombat finance.md, “The bank link”): where each account stands, why one is behind and what
 * fills it, and To do's rows for a link that needs the owner. Pure, so the words are tested without a screen.
 */
import type {
  BankLinkBehind,
  FinanceBankLink,
  FinanceBankLinkAccount,
  FinanceBankLinks,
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

/**
 * What Settings → Finance shows of the bank link: its group while there is a link or the box is in the pilot, and Link
 * your bank only in the pilot. Links made already show either way.
 */
export function settingsShows(links: Pick<FinanceBankLinks, 'links' | 'pilot'> | undefined) {
  const pilot = links?.pilot === true;
  return { group: pilot || (links?.links.length ?? 0) > 0, add: pilot };
}

/** The disk warning's words: none once the disk is known to be encrypted, and a warning while it can't be told. */
export function diskWarning(
  diskEncrypted: boolean | null | undefined,
): 'fin.link.disk' | 'fin.link.diskUnknown' | null {
  if (diskEncrypted === true) return null;
  return diskEncrypted === false ? 'fin.link.disk' : 'fin.link.diskUnknown';
}

export type LinkTone = 'ok' | 'warn' | 'off';

/** How one account's dot looks: amber when it waits for the owner, grey when it is left alone or not read yet. */
export function accountTone(a: FinanceBankLinkAccount): LinkTone {
  if (a.status === 'behind' || a.consent === 'ended') return 'warn';
  if (a.status === 'current') return a.consent === 'ending' ? 'warn' : 'ok';
  return 'off';
}

/**
 * Why an account is behind and what fills its days: one or two short sentences. A statement file fills the days after
 * the last one in, except where the fix is elsewhere: a consent to renew, Ponto's own connection to the bank, an
 * import that didn't finish, or an account Ponto no longer gives, which the owner takes off the link.
 */
export function behindWords(behind: BankLinkBehind, through: string | null, w: LinkWords): string {
  const why = w.t(`fin.link.why.${behind}`);
  if (behind === 'consent' || behind === 'stale' || behind === 'unfinished' || behind === 'partial')
    return why;
  if (behind === 'gone') return `${why} ${w.t('fin.link.fixGone')}`;
  const fix = through ? w.t('fin.link.fix', { date: w.day(through) }) : w.t('fin.link.fixNoDate');
  return `${why} ${fix}`;
}

/**
 * What a behind account's To do row offers: Ponto for what is fixed there, taking an account Ponto no longer gives off
 * the link, the statement import for the rest.
 */
function behindAction(behind: BankLinkBehind): LinkTodoAction {
  if (behind === 'gone') return 'forget';
  return behind === 'consent' || behind === 'stale' ? 'ponto' : 'import';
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

/**
 * Whether a consent ended on the date given: a bank can end one before the date Ponto expected, and then it ended
 * without a date the words can name.
 */
function endedOn(consentEndsAt: string | null, now: number): string | null {
  return consentEndsAt && Date.parse(consentEndsAt) <= now ? consentEndsAt : null;
}

/** The bank's consent, when it ends soon or ended; nothing while it is far off. */
export function consentWords(
  a: Pick<FinanceBankLinkAccount, 'consent' | 'consentEndsAt'>,
  w: LinkWords,
  now = Date.now(),
): string | null {
  if (a.consent === 'ended') {
    const ended = endedOn(a.consentEndsAt, now);
    return ended
      ? w.t('fin.link.consentEnded', { date: w.day(dayOf(ended)) })
      : w.t('fin.link.consentEndedNoDate');
  }
  if (a.consent === 'ending' && a.consentEndsAt)
    return w.t('fin.link.consentEnds', { date: w.day(dayOf(a.consentEndsAt)) });
  return null;
}

/** The first day the link brings in when it started without a statement before it: the days before come from a file. */
export function fromWords(a: Pick<FinanceBankLinkAccount, 'from' | 'status'>, w: LinkWords): string | null {
  if (!a.from || a.status === 'not_in_books') return null;
  return w.t('fin.link.acct.from', { date: w.day(a.from) });
}

/**
 * A key for each account a link gives, as a list shows them: its account in the books, else its IBAN, else its name;
 * one IBAN can have an account per currency, so a key that comes again gets its count.
 */
export function accountKeys(accounts: readonly FinanceBankLinkAccount[]): string[] {
  const seen = new Map<string, number>();
  return accounts.map((a) => {
    const base = a.bankAccountId ?? a.iban ?? a.name;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}:${n}`;
  });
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

/**
 * What a To do row's button does: open the link in Settings, open Ponto, import a statement, or take the account off
 * the link.
 */
export type LinkTodoAction = 'settings' | 'ponto' | 'import' | 'forget';

export interface LinkTodoRow {
  key: string;
  title: string;
  line: string;
  action: LinkTodoAction;
  /** The business a statement imported from this row goes to. */
  administrationId?: string;
  /** The link and the account in the books an account's row is about. */
  account?: { linkId: string; bankAccountId: string };
}

/** To do's rows for one link that needs the owner: what keeps it from reading, its consent, each account behind. */
export function linkTodoRows(
  link: FinanceTodoBankLink,
  w: LinkWords & { iban: (iban: string) => string },
): LinkTodoRow[] {
  const rows: LinkTodoRow[] = [];
  if (link.problem)
    rows.push({
      key: `${link.linkId}:problem`,
      title: w.t(`fin.todo.link.${link.problem}`),
      line: w.t(`fin.todo.link.${link.problem}Line`),
      action: link.problem === 'unavailable' ? 'ponto' : 'settings',
    });
  if (link.consent === 'ended' || (link.consent === 'ending' && link.consentEndsAt)) {
    const date = link.consentEndsAt ? w.day(dayOf(link.consentEndsAt)) : null;
    rows.push({
      key: `${link.linkId}:consent`,
      title: w.t(`fin.todo.link.${link.consent}`, date ? { date } : undefined),
      line: date ? w.t(`fin.todo.link.${link.consent}Line`, { date }) : w.t('fin.todo.link.endedLineNoDate'),
      action: 'ponto',
    });
  }
  for (const b of link.behind)
    rows.push({
      key: `${link.linkId}:${b.bankAccountId}`,
      title: w.t('fin.todo.link.behind', { account: [w.iban(b.iban), b.name].filter(Boolean).join(' · ') }),
      line: behindWords(b.behind, b.through, w),
      action: behindAction(b.behind),
      administrationId: b.administrationId,
      account: { linkId: link.linkId, bankAccountId: b.bankAccountId },
    });
  return rows;
}
