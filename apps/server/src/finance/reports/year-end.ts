/**
 * The year-end checklist's reads (`finance.yearEnd`, To do's `yearEnd`, the rows on *For your accountant*'s CSV;
 * docs/architecture/finance.md, plan item 18). A checklist is the owner's answers for one business and fiscal year,
 * stored in `finance_year_ends`, with what the books say about a BV's current account: its balance on 31 December and
 * the most owed each way at a day's end of the year, and the notes those give the accountant. No tax figure is computed.
 */
import type {
  FinanceTodoYearEnd,
  FinanceYearEnd,
  FormKind,
  YearEndAnswers,
  YearEndCurrentAccount,
} from '@whombat/core';
import {
  cleanYearEndAnswers,
  yearEndBalances,
  yearEndInRange,
  yearEndNotes,
  yearEndOpenFor,
  yearEndProgress,
  yearEndTopicsFor,
  yearEndWindow,
  yearEndYearsOpen,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, lt, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeEntries,
  financeLines,
  financeYearEnds,
} from '../../db/schema/index';
import { inSnapshot } from '../ledger/snapshot';
import type { AdministrationRow } from '../views';
import { exactCents } from './balances';

type Reader = Db | Tx;
export type YearEndRow = typeof financeYearEnds.$inferSelect;
type Cell = string | number | null;

/** The legal form the questions follow: the confirmed one, else none (only the questions every form gets). */
export function yearEndFormOf(admin: Pick<AdministrationRow, 'formKind'>): FormKind | null {
  return (admin.formKind as FormKind | null) ?? null;
}

/** The stored checklist of one business and fiscal year, if any. */
export async function yearEndRow(
  db: Reader,
  adminId: string,
  fiscalYear: number,
): Promise<YearEndRow | null> {
  const [row] = await db
    .select()
    .from(financeYearEnds)
    .where(and(eq(financeYearEnds.adminId, adminId), eq(financeYearEnds.fiscalYear, fiscalYear)));
  return row ?? null;
}

/**
 * A BV's current account in a fiscal year, from posted lines of every kind (a reversal nets out its entry on its own
 * day, an imported opening is where the books start): null for another form or a chart without the account.
 */
export async function yearEndCurrentAccount(
  db: Reader,
  admin: AdministrationRow,
  fiscalYear: number,
): Promise<YearEndCurrentAccount | null> {
  if (yearEndFormOf(admin) !== 'bv') return null;
  const [account] = await db
    .select({ id: financeAccounts.id, code: financeAccounts.code, name: financeAccounts.name })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, admin.id), eq(financeAccounts.role, 'current_account')));
  if (!account) return null;
  const w = yearEndWindow(fiscalYear, admin.fiscalYearStartMonth);
  const net = sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`;
  const onAccount = and(eq(financeLines.adminId, admin.id), eq(financeLines.accountId, account.id));
  const [[before], days] = await Promise.all([
    db
      .select({ net })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(and(onAccount, lt(financeEntries.entryDate, w.from))),
    db
      .select({ day: financeEntries.entryDate, net })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(and(onAccount, gte(financeEntries.entryDate, w.from), lte(financeEntries.entryDate, w.to)))
      .groupBy(financeEntries.entryDate)
      .orderBy(asc(financeEntries.entryDate)),
  ]);
  const figures = yearEndBalances(
    exactCents(before?.net ?? '0'),
    days.map((d) => ({ day: d.day, net: exactCents(d.net) })),
    w.december31,
  );
  return { accountCode: account.code, accountName: account.name, december31: w.december31, ...figures };
}

/** The checklist as the apps show it: the form's own questions and answers, what is answered, the books' notes. */
export function yearEndView(
  admin: AdministrationRow,
  fiscalYear: number,
  row: YearEndRow | null,
  currentAccount: YearEndCurrentAccount | null,
): FinanceYearEnd {
  const formKind = yearEndFormOf(admin);
  const w = yearEndWindow(fiscalYear, admin.fiscalYearStartMonth);
  const answers = cleanYearEndAnswers(row?.answers ?? {}, formKind);
  return {
    administrationId: admin.id as FinanceYearEnd['administrationId'],
    fiscalYear,
    from: w.from,
    to: w.to,
    opensOn: w.opensOn,
    formKind,
    topics: yearEndTopicsFor(formKind),
    answers,
    ...yearEndProgress(answers, formKind),
    handedOverAt: row?.handedOverAt?.toISOString() ?? null,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    currency: admin.baseCurrency,
    currentAccount,
    notes: yearEndNotes({ formKind, currency: admin.baseCurrency, currentAccount }),
  };
}

/** One business's checklist for a fiscal year, read with its books. */
export async function yearEndOf(
  db: Reader,
  admin: AdministrationRow,
  fiscalYear: number,
): Promise<FinanceYearEnd> {
  const [row, currentAccount] = await Promise.all([
    yearEndRow(db, admin.id, fiscalYear),
    yearEndCurrentAccount(db, admin, fiscalYear),
  ]);
  return yearEndView(admin, fiscalYear, row, currentAccount);
}

/**
 * The checklists Reports shows for a business, newest first: the open ones not yet handed to the accountant, and
 * those whose fiscal year's last quarter `[from, to]` reaches into (handed over or not, once opened). One snapshot.
 */
export async function yearEndList(
  db: Reader,
  admin: AdministrationRow,
  today: string,
  range: { from?: string | undefined; to?: string | undefined },
): Promise<FinanceYearEnd[]> {
  return inSnapshot(db, async (snapshot) => {
    const stored = await snapshot.select().from(financeYearEnds).where(eq(financeYearEnds.adminId, admin.id));
    const byYear = new Map(stored.map((r) => [r.fiscalYear, r]));
    const years = new Set(yearEndYearsOpen(today, admin).filter((y) => !byYear.get(y)?.handedOverAt));
    const { from, to } = range;
    if (from && to) {
      const last = Number(to.slice(0, 4));
      // A fiscal year ends in the year it starts in or the next; a span of decades shows its latest years.
      const first = Math.max(Number(from.slice(0, 4)) - 1, last - 17);
      for (let y = first; y <= last; y++) {
        if (yearEndInRange(y, admin.fiscalYearStartMonth, { from, to }) && yearEndOpenFor(y, today, admin))
          years.add(y);
      }
    }
    const ordered = [...years].sort((a, b) => b - a);
    return Promise.all(
      ordered.map(async (y) =>
        yearEndView(admin, y, byYear.get(y) ?? null, await yearEndCurrentAccount(snapshot, admin, y)),
      ),
    );
  });
}

/** To do's year-end rows: each business's open checklists not yet handed to the accountant, with counts only. */
export async function yearEndTodo(
  db: Reader,
  burrowId: string,
  administrationId: string | undefined,
  today: string,
): Promise<FinanceTodoYearEnd[]> {
  const admins = await db
    .select()
    .from(financeAdministrations)
    .where(
      administrationId
        ? and(eq(financeAdministrations.burrowId, burrowId), eq(financeAdministrations.id, administrationId))
        : eq(financeAdministrations.burrowId, burrowId),
    )
    .orderBy(asc(financeAdministrations.name), asc(financeAdministrations.id));
  const wanted = admins.flatMap((a) => yearEndYearsOpen(today, a).map((y) => ({ admin: a, year: y })));
  if (wanted.length === 0) return [];
  const stored = await db
    .select()
    .from(financeYearEnds)
    .where(
      inArray(
        financeYearEnds.adminId,
        wanted.map((w) => w.admin.id),
      ),
    );
  const rowOf = new Map(stored.map((r) => [`${r.adminId}|${r.fiscalYear}`, r]));
  return wanted.flatMap(({ admin, year }) => {
    const row = rowOf.get(`${admin.id}|${year}`);
    if (row?.handedOverAt) return [];
    const formKind = yearEndFormOf(admin);
    const answers: YearEndAnswers = cleanYearEndAnswers(row?.answers ?? {}, formKind);
    return [
      {
        administrationId: admin.id as FinanceTodoYearEnd['administrationId'],
        fiscalYear: year,
        to: yearEndWindow(year, admin.fiscalYearStartMonth).to,
        ...yearEndProgress(answers, formKind),
      },
    ];
  });
}

const yes = (v: boolean | null | undefined) => (v === true ? 'yes' : v === false ? 'no' : null);
/** Whole euros as a sentence writes them (`€500,000`); the notes are only made for books in euros. */
const euros = (cents: number) =>
  `€${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(cents / 100)}`;
const CARS = {
  none: 'no car',
  business: 'a car of the business',
  own: 'own car used for the business',
} as const;

/**
 * The checklists of the fiscal years whose last quarter the period reaches into, as rows of the accountant's CSV (its 11 columns: section,
 * date, entry, account, period, debit, credit, amount, reference, description, note). English, as every CSV is.
 */
export async function yearEndCsvRows(
  db: Reader,
  admin: AdministrationRow,
  from: string,
  to: string,
  today: string,
  money: (n: number | null) => string | null,
): Promise<Cell[][]> {
  const checklists = (await yearEndList(db, admin, today, { from, to })).filter((c) =>
    yearEndInRange(c.fiscalYear, admin.fiscalYearStartMonth, { from, to }),
  );
  const rows: Cell[][] = [];
  for (const c of checklists) {
    const a = c.answers;
    const row = (
      description: string,
      note: Cell,
      amount: string | null = null,
      account: string | null = null,
    ) =>
      rows.push([
        'year end',
        c.to,
        null,
        account,
        String(c.fiscalYear),
        null,
        null,
        amount,
        null,
        description,
        note,
      ]);
    const topics = new Set(c.topics);
    if (topics.has('hours')) {
      row('Hours worked for the business', a.hours ?? null);
      row('More time on the business than on other work', yes(a.moreThanOtherWork));
    }
    row('Car', a.car ? CARS[a.car] : null);
    if (a.car === 'business') {
      row('Private kilometres this year', a.carPrivateKm ?? null);
      row('Trip log kept', yes(a.carTripLog));
    }
    if (a.car === 'own') row('Business kilometres with own car', a.carBusinessKm ?? null);
    row('Works from a room at home', yes(a.homeOffice));
    if (a.homeOffice) row('Room has its own entrance and toilet', yes(a.homeOfficeSelfContained));
    row('Bought something lasting more than a year for €450 or more', yes(a.assets));
    if (a.assets) row('What, when and for how much', a.assetsList ?? null);
    if (topics.has('dga_salary')) row('Gross salary from the BV this year', null, money(a.dgaSalary ?? null));
    if (topics.has('dividend')) {
      row('Dividend made available this year', yes(a.dividend));
      if (a.dividend) {
        row('Dividend made available on', a.dividendDate ?? null);
        row('Dividend amount', null, money(a.dividendAmount ?? null));
        row('Dividend tax return filed', yes(a.dividendReturnFiled));
      }
    }
    if (topics.has('current_account')) {
      row('Written loan agreement for the current account', yes(a.currentAccountLoan));
      const ca = c.currentAccount;
      if (ca) {
        row(
          `Current account on ${ca.december31} (above zero: you owe the BV)`,
          null,
          money(ca.balance),
          ca.accountCode,
        );
        row('Most you owed the BV at a day’s end', null, money(ca.largestOwedByYou), ca.accountCode);
        row('Most the BV owed you at a day’s end', null, money(ca.largestOwedToYou), ca.accountCode);
      }
    }
    for (const n of c.notes) {
      row(
        'Note',
        n.code === 'current_account_limit'
          ? `On 31 December you owed the BV more than ${euros(n.limit)} (the standard limit; yours can be higher). The limit counts every debt to all your and your partner’s BVs together, less a home loan, so this figure only prompts the question: your accountant decides.`
          : `The current account between you and the BV was above ${euros(n.threshold)} at some point this year: the tax office then expects arm’s-length interest on it for the whole year, and a written loan needs interest at any size. Check with your accountant.`,
      );
    }
    if (a.note) row('Note from the owner', a.note);
    row('Handed to the accountant', c.handedOverAt ? c.handedOverAt.slice(0, 10) : 'not yet');
  }
  return rows;
}
