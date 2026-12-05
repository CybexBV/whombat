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
  yearEndDecember31Ended,
  yearEndHasAnswers,
  yearEndInRange,
  yearEndMeasure,
  yearEndNotes,
  yearEndOpenFor,
  yearEndOpensOn,
  yearEndOtherFormTopics,
  yearEndProgress,
  yearEndTopicsFor,
  yearEndTypedBalance,
  yearEndWindow,
  yearEndYearsAsked,
  yearEndYearsOpen,
} from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  burrows,
  financeAccounts,
  financeAdministrations,
  financeEntries,
  financeLines,
  financeYearEnds,
} from '../../db/schema/index';
import { NOT_REVERSED_ENTRY_SQL } from '../booking/answers-payroll';
import { dayIn } from '../dates';
import { inSnapshot } from '../ledger/snapshot';
import type { AdministrationRow } from '../views';
import { exactCents } from './balances';

type Reader = Db | Tx;
export type YearEndRow = typeof financeYearEnds.$inferSelect;
type Cell = string | number | null;

/** The box's day and time zone, which say what “so far” and a handover's day are. */
export interface YearEndAt {
  today: string;
  timeZone: string;
}

/** The legal form the questions follow: the confirmed one, else none (only the questions every form gets). */
export function yearEndFormOf(admin: Pick<AdministrationRow, 'formKind'>): FormKind | null {
  return (admin.formKind as FormKind | null) ?? null;
}

/**
 * What `yearEndYearsOpen` reads of a business: its fiscal year, its books' first day and the day it was added, in the
 * box's time zone.
 */
const yearsOf = (admin: AdministrationRow, timeZone: string) => ({
  fiscalYearStartMonth: admin.fiscalYearStartMonth,
  startDate: admin.startDate,
  addedOn: dayIn(admin.createdAt, timeZone),
  endedOn: admin.endedOn ?? null,
});

/**
 * A business's open checklists from its stored rows: the years `yearEndYearsOpen` keeps, with every year the owner saved
 * answers for and didn't hand over (a row without answers counts as nothing saved, as in Settings). For To do
 * (`asked`), only those whose year is over (`yearEndYearsAsked`).
 */
function openYearsOf(
  admin: AdministrationRow,
  at: YearEndAt,
  stored: readonly Pick<YearEndRow, 'fiscalYear' | 'handedOverAt' | 'answers'>[],
  asked = false,
): number[] {
  const handed = new Set(stored.filter((r) => r.handedOverAt).map((r) => r.fiscalYear));
  const saved = stored
    .filter((r) => !r.handedOverAt && yearEndHasAnswers(r.answers))
    .map((r) => r.fiscalYear);
  return (asked ? yearEndYearsAsked : yearEndYearsOpen)(at.today, yearsOf(admin, at.timeZone), handed, saved);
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
 * A BV's current account in a fiscal year, from posted lines (an opening balance is where the books start, so it goes
 * before anything else posted on its day), entry by entry in posting order: null for another form or a chart without the
 * account. A reversed entry and its reversal are
 * both left out, as on the list for your accountant, so a mistake undone on a later day (or in the next year) never
 * shows as money owed. Until the year's end only entries to today count, and until 31 December has ended the balance
 * is the balance so far; a day before the books' first day has none.
 */
export async function yearEndCurrentAccount(
  db: Reader,
  admin: AdministrationRow,
  fiscalYear: number,
  today: string,
): Promise<YearEndCurrentAccount | null> {
  if (yearEndFormOf(admin) !== 'bv') return null;
  const [account] = await db
    .select({ id: financeAccounts.id, code: financeAccounts.code, name: financeAccounts.name })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, admin.id), eq(financeAccounts.role, 'current_account')));
  if (!account) return null;
  const m = yearEndMeasure(fiscalYear, admin.fiscalYearStartMonth, today, admin.startDate);
  const net = sql<string>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)::text`;
  const counted = and(
    eq(financeLines.adminId, admin.id),
    eq(financeLines.accountId, account.id),
    isNull(financeEntries.reversesEntryId),
    NOT_REVERSED_ENTRY_SQL,
  );
  const [[before], steps] = await Promise.all([
    db
      .select({ net })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(and(counted, lt(financeEntries.entryDate, m.from))),
    db
      .select({ day: financeEntries.entryDate, net })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(and(counted, gte(financeEntries.entryDate, m.from), lte(financeEntries.entryDate, m.upTo)))
      .groupBy(financeEntries.id, financeEntries.entryDate, financeEntries.kind, financeEntries.number)
      .orderBy(
        asc(financeEntries.entryDate),
        sql`case when ${financeEntries.kind} = 'opening' then 0 else 1 end`,
        asc(financeEntries.number),
      ),
  ]);
  const figures = yearEndBalances(
    exactCents(before?.net ?? '0'),
    steps.map((d) => ({ day: d.day, net: exactCents(d.net) })),
    m.balanceOn,
  );
  return {
    accountCode: account.code,
    accountName: account.name,
    december31: m.december31,
    final: m.final,
    balanceOn: m.balanceOn,
    ...figures,
    // A day before the books start has no balance in them, not even zero.
    balance: m.balanceKnown ? figures.balance : null,
  };
}

/** The checklist as the apps show it: the form's own questions and answers, what is answered, the books' notes. */
export function yearEndView(
  admin: AdministrationRow,
  fiscalYear: number,
  row: YearEndRow | null,
  currentAccount: YearEndCurrentAccount | null,
  at: YearEndAt,
): FinanceYearEnd {
  const formKind = yearEndFormOf(admin);
  const w = yearEndWindow(fiscalYear, admin.fiscalYearStartMonth);
  const answers = cleanYearEndAnswers(row?.answers ?? {}, formKind);
  const otherFormTopics = yearEndOtherFormTopics(row?.answers ?? {}, formKind);
  return {
    administrationId: admin.id as FinanceYearEnd['administrationId'],
    fiscalYear,
    from: w.from,
    to: w.to,
    opensOn: yearEndOpensOn(fiscalYear, admin),
    formKind,
    topics: yearEndTopicsFor(formKind),
    answers,
    ...(otherFormTopics.length > 0 ? { otherFormTopics } : {}),
    ...yearEndProgress(answers, formKind),
    handedOverAt: row?.handedOverAt?.toISOString() ?? null,
    handedOverOn: row?.handedOverAt ? dayIn(row.handedOverAt, at.timeZone) : null,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    currency: admin.baseCurrency,
    december31Ended: yearEndDecember31Ended(fiscalYear, at.today),
    currentAccount,
    notes: yearEndNotes({
      formKind,
      currency: admin.baseCurrency,
      fiscalYear,
      today: at.today,
      currentAccount,
      answers,
    }),
  };
}

/**
 * The checklists Reports shows for a business, newest first: the open ones not yet handed to the accountant (however
 * old, those with saved answers included), and those whose fiscal year's last quarter `[from, to]` reaches into (handed
 * over or not, once opened). One snapshot.
 */
export async function yearEndList(
  db: Reader,
  admin: AdministrationRow,
  at: YearEndAt,
  range: { from?: string | undefined; to?: string | undefined },
): Promise<FinanceYearEnd[]> {
  const { today } = at;
  return inSnapshot(db, async (snapshot) => {
    const stored = await snapshot.select().from(financeYearEnds).where(eq(financeYearEnds.adminId, admin.id));
    const byYear = new Map(stored.map((r) => [r.fiscalYear, r]));
    const years = new Set(openYearsOf(admin, at, stored));
    const { from, to } = range;
    if (from && to && from <= to) {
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
        yearEndView(
          admin,
          y,
          byYear.get(y) ?? null,
          await yearEndCurrentAccount(snapshot, admin, y, today),
          at,
        ),
      ),
    );
  });
}

/**
 * To do's year-end rows: each business's open checklists not yet handed to the accountant, however old (those with
 * saved answers included), once their year is over (the day after it ends, or after the day the business stopped),
 * with counts only.
 */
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
  if (admins.length === 0) return [];
  const at = { today, timeZone: await timeZoneOf(db, burrowId) };
  const stored = await db
    .select()
    .from(financeYearEnds)
    .where(
      inArray(
        financeYearEnds.adminId,
        admins.map((a) => a.id),
      ),
    );
  const rowOf = new Map(stored.map((r) => [`${r.adminId}|${r.fiscalYear}`, r]));
  const wanted = admins.flatMap((admin) =>
    openYearsOf(
      admin,
      at,
      stored.filter((r) => r.adminId === admin.id),
      true,
    ).map((year) => ({ admin, year })),
  );
  return wanted.flatMap(({ admin, year }) => {
    const row = rowOf.get(`${admin.id}|${year}`);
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

/** The box's time zone, for the day a checklist went to the accountant. */
async function timeZoneOf(db: Reader, burrowId: string): Promise<string> {
  const [row] = await db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId));
  return row?.timeZone ?? 'UTC';
}

/** What the CSV says of a signed current-account balance's direction, as the screen does. */
const owedWay = (balance: number) =>
  balance > 0 ? 'you owe the BV' : balance < 0 ? 'the BV owes you' : 'nothing either way';

/**
 * The checklists *For your accountant* shows for the period (the open ones not yet handed over, and those whose last
 * quarter the period reaches into), as rows of the accountant's CSV (its 11 columns: section, date, entry, account,
 * period, debit, credit, amount, reference, description, note). The period column names each row's fiscal year.
 * English, as every CSV is.
 */
export async function yearEndCsvRows(
  db: Reader,
  admin: AdministrationRow,
  from: string,
  to: string,
  today: string,
  money: (n: number | null) => string | null,
): Promise<Cell[][]> {
  const timeZone = await timeZoneOf(db, admin.burrowId);
  const checklists = await yearEndList(db, admin, { today, timeZone }, { from, to });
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
    row(
      'Bought something lasting more than a year for €450 or more (without VAT the business can reclaim, with VAT it can’t)',
      yes(a.assets),
    );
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
      if (ca && ca.balance !== null) {
        row(
          ca.final
            ? `Current account on ${ca.balanceOn} (above zero: you owe the BV)`
            : `Current account so far, on ${ca.balanceOn} (above zero: you owe the BV)`,
          null,
          money(ca.balance),
          ca.accountCode,
        );
      } else if (c.december31Ended) {
        // No figure in the books for 31 December (the chart has no account for it, or the books start after it): the
        // owner's own, when they gave one, once that day has ended.
        const typed = yearEndTypedBalance(a);
        row(
          `Current account on ${yearEndWindow(c.fiscalYear, admin.fiscalYearStartMonth).december31}, as you gave it (above zero: you owe the BV)`,
          typed === null ? null : owedWay(typed),
          money(typed),
        );
      }
      if (ca) {
        row('Most you owed the BV this year', null, money(ca.largestOwedByYou), ca.accountCode);
        row('Most the BV owed you this year', null, money(ca.largestOwedToYou), ca.accountCode);
      }
    }
    for (const n of c.notes) {
      row(
        'Note',
        n.code === 'current_account_limit'
          ? `On 31 December you owed the BV more than ${euros(n.limit)} (the standard limit; yours can be higher). The limit counts every debt to all your and your partner’s BVs together, not netted, less a home loan (one from 2023 on only with a mortgage right), so this figure only prompts the question: your accountant decides.`
          : `The current account between you and the BV was above ${euros(n.threshold)} at some point this year: the tax office then expects arm’s-length interest on it for the whole year, and a written loan needs interest at any size. Check with your accountant.`,
      );
    }
    if (a.note) row('Note from the owner', a.note);
    row('Handed to the accountant', c.handedOverOn ?? 'not yet');
  }
  return rows;
}
