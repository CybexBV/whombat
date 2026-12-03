/**
 * The bank link as the owner's apps see it (docs/architecture/finance.md, “The bank link”): each link with its accounts
 * and where they stand, and what needs the owner (To do and the Inbox). Never its credentials. Reads only.
 *
 * Where an account stands is what the last read recorded, set against the books as they are now: an account whose IBAN
 * and currency became one of a business's bank accounts since waits for the next read, and one that stopped being one is
 * out of the books. Its consent is weighed at the time of asking.
 */
import type { FinanceBankLink, FinanceDate, FinanceTodoBankLink } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { FINANCE_BANK_LINK_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray, min } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeBankAccounts,
  financeBankLinkAccounts,
  financeBankLinks,
  financeBankStatements,
} from '../../db/schema/index';
import { consentAt } from './schedule';

/** Whether a session at `minor` shows the bank link (its To do row and Settings); outside a session, it does. */
export const readsBankLink = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_BANK_LINK_MINOR;

/**
 * How long an account stays behind, or a provider doesn't answer, before To do and the Inbox say so (a read or two may
 * well catch it up).
 */
export const BEHIND_SAYS_AFTER_MS = 86_400_000;

type Bank = { id: string; adminId: string; firstEnds: string | null };

/** The key a bank account of the books goes by for the link: its IBAN and currency (one IBAN can hold two currencies). */
const bookKey = (iban: string | null, currency: string | null) => `${iban ?? ''}|${currency ?? ''}`;

type LinkRow = typeof financeBankLinks.$inferSelect;
type AccountRow = typeof financeBankLinkAccounts.$inferSelect;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

async function rowsOf(db: Db, burrowId: string, linkIds?: readonly string[]) {
  const links = await db
    .select()
    .from(financeBankLinks)
    .where(
      and(
        eq(financeBankLinks.burrowId, burrowId),
        ...(linkIds ? [inArray(financeBankLinks.id, [...linkIds])] : []),
      ),
    )
    .orderBy(asc(financeBankLinks.createdAt));
  if (links.length === 0) return { links, accounts: [], books: new Map() };
  const accounts = await db
    .select()
    .from(financeBankLinkAccounts)
    .where(
      inArray(
        financeBankLinkAccounts.linkId,
        links.map((l) => l.id),
      ),
    )
    .orderBy(asc(financeBankLinkAccounts.createdAt), asc(financeBankLinkAccounts.providerAccountId));
  const ibans = [...new Set(accounts.flatMap((a) => (a.iban ? [a.iban] : [])))];
  const bankRows =
    ibans.length === 0
      ? []
      : await db
          .select({
            id: financeBankAccounts.id,
            adminId: financeBankAccounts.adminId,
            iban: financeBankAccounts.iban,
            currency: financeBankAccounts.currency,
            firstEnds: min(financeBankStatements.toDate),
          })
          .from(financeBankAccounts)
          .leftJoin(financeBankStatements, eq(financeBankStatements.bankAccountId, financeBankAccounts.id))
          .where(and(eq(financeBankAccounts.burrowId, burrowId), inArray(financeBankAccounts.iban, ibans)))
          .groupBy(financeBankAccounts.id);
  const books = new Map<string, Bank>(bankRows.map((b) => [bookKey(b.iban, b.currency), b]));
  return { links, accounts, books };
}

function accountView(a: AccountRow, bank: Bank | undefined, now: Date): FinanceBankLink['accounts'][number] {
  const status = !bank ? 'not_in_books' : a.status === 'not_in_books' ? 'waiting' : a.status;
  // The link's first day, while no statement comes before it: the days before it come from a statement file.
  const from =
    bank && a.startDay && !(bank.firstEnds !== null && bank.firstEnds <= a.startDay)
      ? addDays(a.startDay as FinanceDate, 1)
      : null;
  return {
    iban: a.iban,
    name: a.name,
    subtype: a.subtype,
    bankAccountId: bank?.id ?? null,
    administrationId: bank?.adminId ?? null,
    status,
    behind: status === 'behind' ? a.behind : null,
    behindSince: status === 'behind' ? iso(a.behindSince) : null,
    consentEndsAt: iso(a.consentEndsAt),
    consent: consentAt(now, a.consentEndsAt, a.consentInvalid),
    through: bank ? a.through : null,
    from,
    fetchedAt: iso(a.fetchedAt),
  };
}

function linkView(
  link: LinkRow,
  accounts: readonly AccountRow[],
  books: Map<string, Bank>,
  now: Date,
): FinanceBankLink {
  return {
    id: link.id,
    provider: link.provider,
    clientIdEnd: link.clientIdEnd,
    createdAt: link.createdAt.toISOString(),
    lastReadAt: iso(link.lastReadAt),
    nextReadAt: iso(link.nextReadAt),
    problem: link.problem,
    problemSince: iso(link.problemSince),
    accounts: accounts
      .filter((a) => a.linkId === link.id)
      .slice(0, 50)
      .map((a) => accountView(a, a.iban ? books.get(bookKey(a.iban, a.currency)) : undefined, now)),
    lastStored: link.lastStored
      ? { at: link.lastStored.at, statements: link.lastStored.statements, lines: link.lastStored.lines }
      : null,
  };
}

/** Every link of a box, oldest first. */
export async function bankLinkViews(db: Db, burrowId: string, now: Date): Promise<FinanceBankLink[]> {
  const { links, accounts, books } = await rowsOf(db, burrowId);
  return links.map((l) => linkView(l, accounts, books, now));
}

/** One link, or null when the box has no such link. */
export async function bankLinkView(
  db: Db,
  burrowId: string,
  linkId: string,
  now: Date,
): Promise<FinanceBankLink | null> {
  const { links, accounts, books } = await rowsOf(db, burrowId, [linkId]);
  const [link] = links;
  return link ? linkView(link, accounts, books, now) : null;
}

/** Whether a provider that doesn't answer has kept a link from reading long enough to need the owner. */
export const unavailableTooLong = (link: Pick<FinanceBankLink, 'problem' | 'problemSince'>, now: Date) =>
  link.problem === 'unavailable' &&
  link.problemSince !== null &&
  now.getTime() - Date.parse(link.problemSince) > BEHIND_SAYS_AFTER_MS;

/** Accounts in the books that have been behind for over a day (a consent that ended speaks for itself). */
export const behindTooLong = (accounts: readonly FinanceBankLink['accounts'][number][], now: Date) =>
  accounts.filter(
    (a) =>
      a.status === 'behind' &&
      a.behind !== 'consent' &&
      a.behindSince !== null &&
      now.getTime() - Date.parse(a.behindSince) > BEHIND_SAYS_AFTER_MS,
  );

/**
 * The date a consent that ended goes by: its end, unless it ended without one or before it (the bank ended it early),
 * when it has none.
 */
export const endedOn = (a: Pick<FinanceBankLink['accounts'][number], 'consentEndsAt'>, now: Date) =>
  a.consentEndsAt !== null && Date.parse(a.consentEndsAt) <= now.getTime() ? a.consentEndsAt : null;

/**
 * The links that need the owner, as To do shows them: one that can't read (its credentials refused, able to pay, or the
 * provider not answering for over a day), one whose consent ends within 15 days or ended, and the accounts in the books
 * that have been behind for over a day. Only accounts in the books count, and only the asked business's when one is.
 */
export function linkNeeds(
  views: readonly FinanceBankLink[],
  now: Date,
  administrationId?: string,
): FinanceTodoBankLink[] {
  const out: FinanceTodoBankLink[] = [];
  for (const link of views) {
    const inBooks = link.accounts.filter(
      (a) =>
        a.bankAccountId &&
        a.administrationId &&
        (administrationId === undefined || a.administrationId === administrationId),
    );
    if (inBooks.length === 0) continue;
    const problem = link.problem === 'unavailable' && !unavailableTooLong(link, now) ? null : link.problem;
    const ending = inBooks.filter((a) => a.consent === 'ending' || a.consent === 'ended');
    const ended = ending.filter((a) => a.consent === 'ended');
    // An ended consent goes by its date only when every ended one has a date that passed.
    const dates = ended.length > 0 ? ended.map((a) => endedOn(a, now)) : ending.map((a) => a.consentEndsAt);
    const first = dates.includes(null) ? null : (dates as string[]).sort()[0];
    const behind = behindTooLong(inBooks, now);
    if (!problem && ending.length === 0 && behind.length === 0) continue;
    out.push({
      linkId: link.id,
      provider: link.provider,
      administrationIds: [...new Set(inBooks.map((a) => a.administrationId as string))],
      problem,
      problemSince: problem ? link.problemSince : null,
      consent: ending.length === 0 ? null : ended.length > 0 ? 'ended' : 'ending',
      consentEndsAt: first ?? null,
      behind: behind.flatMap((a) =>
        a.bankAccountId && a.administrationId && a.iban && a.behind
          ? [
              {
                bankAccountId: a.bankAccountId,
                administrationId: a.administrationId,
                iban: a.iban,
                name: a.name,
                behind: a.behind,
                through: a.through,
              },
            ]
          : [],
      ),
    });
  }
  return out;
}

/** What needs the owner, read from the box: for one business when `administrationId` is given. */
export async function bankLinkNeeds(
  db: Db,
  burrowId: string,
  now: Date,
  administrationId?: string,
): Promise<FinanceTodoBankLink[]> {
  return linkNeeds(await bankLinkViews(db, burrowId, now), now, administrationId);
}
