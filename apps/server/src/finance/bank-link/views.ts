/**
 * The bank link as the owner's apps see it (docs/architecture/finance.md, “The bank link”): each link with its accounts
 * and where they stand, and what needs the owner (To do and the Inbox). Never its credentials. Reads only.
 *
 * Where an account stands is what the last read recorded, set against the books as they are now: an account whose IBAN
 * became one of a business's bank accounts since waits for the next read, and one that stopped being one is out of the
 * books. Its consent is weighed at the time of asking.
 */
import type { FinanceBankLink, FinanceTodoBankLink } from '@whombat/core';
import { FINANCE_BANK_LINK_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeBankAccounts, financeBankLinkAccounts, financeBankLinks } from '../../db/schema/index';
import { consentAt } from './schedule';

/** Whether a session at `minor` shows the bank link (its To do row and Settings); outside a session, it does. */
export const readsBankLink = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_BANK_LINK_MINOR;

/** How long an account stays behind before To do and the Inbox say so (a read or two may well catch it up). */
export const BEHIND_SAYS_AFTER_MS = 86_400_000;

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
          })
          .from(financeBankAccounts)
          .where(and(eq(financeBankAccounts.burrowId, burrowId), inArray(financeBankAccounts.iban, ibans)));
  return { links, accounts, books: new Map(bankRows.map((b) => [b.iban, b])) };
}

function accountView(
  a: AccountRow,
  bank: { id: string; adminId: string } | undefined,
  now: Date,
): FinanceBankLink['accounts'][number] {
  const status = !bank ? 'not_in_books' : a.status === 'not_in_books' ? 'waiting' : a.status;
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
  };
}

function linkView(
  link: LinkRow,
  accounts: readonly AccountRow[],
  books: Map<string, { id: string; adminId: string }>,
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
    accounts: accounts
      .filter((a) => a.linkId === link.id)
      .slice(0, 50)
      .map((a) => accountView(a, a.iban ? books.get(a.iban) : undefined, now)),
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

/**
 * The links that need the owner, as To do shows them: one that can't read (its credentials refused, or able to pay),
 * one whose consent ends within 15 days or ended, and the accounts in the books that have been behind for over a day.
 * A link that only had the provider not answer waits for its next read. Only accounts in the books count.
 */
export function linkNeeds(views: readonly FinanceBankLink[], now: Date): FinanceTodoBankLink[] {
  const out: FinanceTodoBankLink[] = [];
  for (const link of views) {
    const inBooks = link.accounts.filter((a) => a.bankAccountId && a.administrationId);
    if (inBooks.length === 0) continue;
    const problem = link.problem === 'unavailable' ? null : link.problem;
    const ending = inBooks.filter((a) => a.consent === 'ending' || a.consent === 'ended');
    const ended = ending.some((a) => a.consent === 'ended');
    const first = ending
      .filter((a) => !ended || a.consent === 'ended')
      .map((a) => a.consentEndsAt)
      .filter((d): d is string => d !== null)
      .sort()[0];
    const behind = inBooks.filter(
      (a) =>
        a.status === 'behind' &&
        a.behind !== 'consent' &&
        a.behindSince !== null &&
        now.getTime() - Date.parse(a.behindSince) > BEHIND_SAYS_AFTER_MS,
    );
    if (!problem && ending.length === 0 && behind.length === 0) continue;
    out.push({
      linkId: link.id,
      provider: link.provider,
      administrationIds: [...new Set(inBooks.map((a) => a.administrationId as string))],
      problem,
      consent: ending.length === 0 ? null : ended ? 'ended' : 'ending',
      consentEndsAt: first ?? null,
      behind: behind.flatMap((a) =>
        a.bankAccountId && a.iban && a.behind
          ? [
              {
                bankAccountId: a.bankAccountId,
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

/** What needs the owner, read from the box. */
export async function bankLinkNeeds(db: Db, burrowId: string, now: Date): Promise<FinanceTodoBankLink[]> {
  return linkNeeds(await bankLinkViews(db, burrowId, now), now);
}
