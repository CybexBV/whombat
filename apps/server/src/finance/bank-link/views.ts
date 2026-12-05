/**
 * The bank link as the owner's apps see it (docs/architecture/finance.md, “The bank link”): each link with its accounts
 * and where they stand, and what needs the owner (To do and the Inbox). Never its credentials. Reads only.
 *
 * Where an account stands is what the last read recorded, set against the books as they are now: an account whose IBAN
 * and currency became one of a business's bank accounts since waits for the next read, and one that stopped being one is
 * out of the books. Its consent is weighed at the time of asking. And one check holds whatever the reads did or failed
 * to write: an account in the books whose last day in them hasn't moved on for two days past when a working feed would
 * have moved it (the link waiting every read, a read that keeps failing, no read at all, one waiting for its first read
 * since it came into the books) is behind (`stalled`). An account behind only because the link can't read it whole
 * (`too_many`, `unreadable`) says so in Settings, but To do and the Inbox speak of it only while the statement files
 * don't keep its days up either: importing them, as the row asks, clears it.
 */
import type { FinanceBankLink, FinanceDate, FinanceTodoBankLink } from '@whombat/core';
import { zonedInstant } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { FINANCE_BANK_LINK_MINOR } from '@whombat/protocol/session';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLinkAccounts,
  financeBankLinks,
  financeBankStatements,
} from '../../db/schema/index';
import { dayIn } from '../dates';
import { lastWholeDay } from './close';
import { BRUSSELS, consentAt, PONTO_LOOKBACK_DAYS } from './schedule';

/** Whether a session at `minor` shows the bank link (its To do row and Settings); outside a session, it does. */
export const readsBankLink = (minor: number | undefined) =>
  minor === undefined || minor >= FINANCE_BANK_LINK_MINOR;

/**
 * How long an account stays behind, or a provider doesn't answer, before To do and the Inbox say so (a read or two may
 * well catch it up).
 */
export const BEHIND_SAYS_AFTER_MS = 86_400_000;

/** How long an account's last day in the books may stay where a working feed would have moved it on from. */
export const STALL_MS = 2 * 86_400_000;

type Bank = {
  id: string;
  adminId: string;
  /** The last whole day its finished statements cover (`lastWholeDay`): a file still being imported says nothing. */
  lastEnds: string | null;
  startDate: string;
  endedOn: string | null;
  /** When the business added it: an account the link saw before it is watched from then. */
  createdAt: Date;
  /** Its statements around the days links started from: `[from, to]`. */
  spans: [string, string][];
};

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
  const accountRows =
    ibans.length === 0
      ? []
      : await db
          .select({
            id: financeBankAccounts.id,
            adminId: financeBankAccounts.adminId,
            iban: financeBankAccounts.iban,
            currency: financeBankAccounts.currency,
            startDate: financeAdministrations.startDate,
            endedOn: financeAdministrations.endedOn,
            createdAt: financeBankAccounts.createdAt,
          })
          .from(financeBankAccounts)
          .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankAccounts.adminId))
          .where(and(eq(financeBankAccounts.burrowId, burrowId), inArray(financeBankAccounts.iban, ibans)));
  const bankRows = await Promise.all(
    accountRows.map(async (b) => ({ ...b, lastEnds: await lastWholeDay(db, b.id) })),
  );
  // The statements that hold a day a link started from, if any: only then do the days before it come from a file.
  const starts = accounts.flatMap((a) => (a.startDay ? [a.startDay] : [])).sort();
  const spans =
    starts.length === 0 || bankRows.length === 0
      ? []
      : await db
          .select({
            bankAccountId: financeBankStatements.bankAccountId,
            fromDate: financeBankStatements.fromDate,
            toDate: financeBankStatements.toDate,
          })
          .from(financeBankStatements)
          .where(
            and(
              inArray(
                financeBankStatements.bankAccountId,
                bankRows.map((b) => b.id),
              ),
              lte(financeBankStatements.fromDate, starts.at(-1) as string),
              gte(financeBankStatements.toDate, starts[0] as string),
            ),
          );
  const books = new Map<string, Bank>(
    bankRows.map((b) => [
      bookKey(b.iban, b.currency),
      {
        ...b,
        spans: spans
          .filter((s) => s.bankAccountId === b.id)
          .map((s): [string, string] => [s.fromDate, s.toDate]),
      },
    ]),
  );
  return { links, accounts, books };
}

/** When a working feed moves past `day`: at the start of the sixth day after it, which settles it (`schedule.ts`). */
function movesPast(day: FinanceDate): number {
  const [year, month, date] = addDays(day, PONTO_LOOKBACK_DAYS + 2)
    .split('-')
    .map(Number) as [number, number, number];
  return zonedInstant({ year, month, day: date }, '00:00', BRUSSELS).getTime();
}

const latestDay = (...days: (string | null)[]) =>
  days.reduce<string | null>((a, d) => (d !== null && (a === null || d > a) ? d : a), null);

/**
 * Since when an account in the books has stood still: its last day in the books (the link's last settled day, the day
 * it started from, or the last statement) two days past when a working feed would have moved on from it, and never
 * sooner than two days after both the link first saw it and the business added it (an account added weeks after the
 * link is new to it then). Without any such day, from when the business's first day could have started it. Null while
 * it hasn't.
 */
export function stalledSince(
  a: Pick<AccountRow, 'through' | 'startDay' | 'createdAt'>,
  bank: Pick<Bank, 'lastEnds' | 'startDate' | 'createdAt'> & { endedOn?: string | null },
  now: Date,
): Date | null {
  if (bank.endedOn && dayIn(now, BRUSSELS) > bank.endedOn) return null;
  const upTo = latestDay(a.through, a.startDay, bank.lastEnds);
  const due = Math.max(
    upTo ? movesPast(upTo as FinanceDate) : movesPast(addDays(bank.startDate as FinanceDate, -2)),
    a.createdAt.getTime(),
    bank.createdAt.getTime(),
  );
  return now.getTime() - due > STALL_MS ? new Date(due + STALL_MS) : null;
}

/** Reasons statement files make up for: the link can't read the account whole, but the files fill its days. */
const FILES_FILL: ReadonlySet<string> = new Set(['too_many', 'unreadable']);

function accountView(a: AccountRow, bank: Bank | undefined, now: Date): FinanceBankLink['accounts'][number] {
  const stored = !bank ? 'not_in_books' : a.status === 'not_in_books' ? 'waiting' : a.status;
  const consent = consentAt(now, a.consentEndsAt, a.consentInvalid);
  // An account standing still is behind whatever the reads recorded, one waiting for its first read in the books too;
  // one behind already keeps its reason, since the earlier of the two. An ended consent speaks for itself.
  const stall = bank && a.behind !== 'consent' && consent !== 'ended' ? stalledSince(a, bank, now) : null;
  const status = stall ? 'behind' : stored;
  const behind = stored === 'behind' ? a.behind : stall ? 'stalled' : null;
  // One the files make up for is behind for To do and the Inbox only while they stand still too, from then.
  const since =
    stored === 'behind' && a.behind && FILES_FILL.has(a.behind)
      ? stall
      : stored === 'behind' && a.behindSince
        ? stall && stall < a.behindSince
          ? stall
          : a.behindSince
        : stall;
  // The link's first day, until a statement holds the day it started from: the days up to it come from a file.
  const start = a.startDay;
  const from =
    bank && start && !bank.spans.some(([lo, hi]) => lo <= start && hi >= start)
      ? addDays(start as FinanceDate, 1)
      : null;
  return {
    iban: a.iban,
    name: a.name,
    subtype: a.subtype,
    bankAccountId: bank?.id ?? null,
    administrationId: bank?.adminId ?? null,
    status,
    behind: status === 'behind' ? behind : null,
    behindSince: status === 'behind' ? iso(since) : null,
    consentEndsAt: iso(a.consentEndsAt),
    consent,
    through: bank ? a.through : null,
    from,
    fetchedAt: iso(a.fetchedAt),
  };
}

/** A link's own account rows, as its view lists them (the first 50). */
const rowsOfLink = (link: LinkRow, accounts: readonly AccountRow[]) =>
  accounts.filter((a) => a.linkId === link.id).slice(0, 50);

function linkView(
  link: LinkRow,
  rows: readonly AccountRow[],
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
    accounts: rows.map((a) =>
      accountView(a, a.iban ? books.get(bookKey(a.iban, a.currency)) : undefined, now),
    ),
    lastStored: link.lastStored
      ? { at: link.lastStored.at, statements: link.lastStored.statements, lines: link.lastStored.lines }
      : null,
  };
}

/** Every link of a box, oldest first. */
export async function bankLinkViews(db: Db, burrowId: string, now: Date): Promise<FinanceBankLink[]> {
  return (await bankLinkViewsWithRows(db, burrowId, now)).map((l) => l.view);
}

/** Every link of a box, oldest first, beside the rows its accounts were read from (in the view's order): for support. */
export async function bankLinkViewsWithRows(
  db: Db,
  burrowId: string,
  now: Date,
): Promise<{ view: FinanceBankLink; rows: AccountRow[] }[]> {
  const { links, accounts, books } = await rowsOf(db, burrowId);
  return links.map((l) => {
    const rows = rowsOfLink(l, accounts);
    return { view: linkView(l, rows, books, now), rows };
  });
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
  return link ? linkView(link, rowsOfLink(link, accounts), books, now) : null;
}

/** A problem that may pass by itself: the provider not answering, or a read failing on an error of Whombat's own. */
export const passing = (problem: FinanceBankLink['problem']) =>
  problem === 'unavailable' || problem === 'failed';

/** Whether a problem that may pass by itself has kept a link from reading long enough to need the owner. */
export const unavailableTooLong = (link: Pick<FinanceBankLink, 'problem' | 'problemSince'>, now: Date) =>
  passing(link.problem) &&
  link.problemSince !== null &&
  now.getTime() - Date.parse(link.problemSince) > BEHIND_SAYS_AFTER_MS;

/**
 * Accounts in the books that have been behind for over a day (a consent that ended speaks for itself; one the statement
 * files make up for has no time while they keep up).
 */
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
 * provider not answering or its reads failing for over a day), one whose consent ends within 15 days or ended, and the accounts in the books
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
    const problem = passing(link.problem) && !unavailableTooLong(link, now) ? null : link.problem;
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

/** What needs the owner, read from the box: for one business when `administrationId` is given (stopped businesses stay calm). */
export async function bankLinkNeeds(
  db: Db,
  burrowId: string,
  now: Date,
  administrationId?: string,
): Promise<FinanceTodoBankLink[]> {
  const views = await bankLinkViews(db, burrowId, now);
  if (views.length === 0) return [];
  const today = dayIn(now, BRUSSELS);
  const stoppedRows = await db
    .select({ id: financeAdministrations.id, endedOn: financeAdministrations.endedOn })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId));
  const stopped = new Set(stoppedRows.filter((a) => a.endedOn && today > a.endedOn).map((a) => a.id));
  const activeViews =
    stopped.size === 0
      ? views
      : views.map((v) => ({
          ...v,
          accounts: v.accounts.filter((a) => !a.administrationId || !stopped.has(a.administrationId)),
        }));
  return linkNeeds(activeViews, now, administrationId);
}
