/**
 * Finance's year-end checklist in fixture mode (Whombat finance.md, session minor 48), over the real contract: the
 * checklists Reports shows, saving the owner's answers, and To do's rows. The answers live in memory beside the world;
 * a BV's current account comes from the world's journal like the box reads it.
 */
import type {
  FinanceAdministration,
  FinanceTodoYearEnd,
  FinanceYearEnd,
  FinanceYearEndSaveBody,
  YearEndAnswers,
  YearEndCurrentAccount,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  cleanYearEndAnswers,
  mergeYearEndAnswers,
  yearEndBalances,
  yearEndBeforeBooks,
  yearEndDecember31Ended,
  yearEndDividendDayWrong,
  yearEndHasAnswers,
  yearEndInRange,
  yearEndMeasure,
  yearEndNotes,
  yearEndOpenFor,
  yearEndOpensOn,
  yearEndOtherFormTopics,
  yearEndProgress,
  yearEndTopicsFor,
  yearEndWindow,
  yearEndYearsAsked,
  yearEndYearsOpen,
} from '@whombat/core/finance';
import type { World } from './financeFixtureWorld';

interface Stored {
  answers: YearEndAnswers;
  handedOverAt: string | null;
  version: number;
  updatedAt: string;
}

const STORE = new WeakMap<World, Map<string, Stored>>();

function storeOf(world: World): Map<string, Stored> {
  let s = STORE.get(world);
  if (!s) {
    s = new Map();
    STORE.set(world, s);
  }
  return s;
}

const key = (admin: string, year: number) => `${admin}|${year}`;

/**
 * As the box reads it: posted entries one by one in order (an opening balance first on its day), a reversed entry and
 * its reversal left out, and no balance for a day before the books start.
 */
function currentAccountOf(
  world: World,
  admin: FinanceAdministration,
  year: number,
  today: string,
): YearEndCurrentAccount | null {
  if (admin.formKind !== 'bv') return null;
  const account = world.accounts.find((a) => a.administrationId === admin.id && a.role === 'current_account');
  if (!account) return null;
  const m = yearEndMeasure(year, admin.fiscalYearStartMonth, today, admin.startDate);
  let opening = 0;
  const steps: { day: string; opening: number; number: number; net: number }[] = [];
  for (const e of world.entries) {
    if (e.administrationId !== admin.id || e.entryDate > m.upTo) continue;
    if (e.reversesEntryId || e.reversedByEntryId) continue;
    let net = 0;
    for (const l of e.lines) if (l.accountCode === account.code) net += l.debit - l.credit;
    if (e.entryDate < m.from) opening += net;
    else steps.push({ day: e.entryDate, opening: e.kind === 'opening' ? 0 : 1, number: e.number, net });
  }
  steps.sort((a, b) => a.day.localeCompare(b.day) || a.opening - b.opening || a.number - b.number);
  const figures = yearEndBalances(opening, steps, m.balanceOn);
  return {
    accountCode: account.code,
    accountName: account.name,
    december31: m.december31,
    final: m.final,
    balanceOn: m.balanceOn,
    ...figures,
    balance: m.balanceKnown ? figures.balance : null,
  };
}

function viewOf(world: World, admin: FinanceAdministration, year: number, today: string): FinanceYearEnd {
  const formKind = admin.formKind ?? null;
  const w = yearEndWindow(year, admin.fiscalYearStartMonth);
  const row = storeOf(world).get(key(admin.id, year));
  const answers = cleanYearEndAnswers(row?.answers ?? {}, formKind);
  const currentAccount = currentAccountOf(world, admin, year, today);
  const otherFormTopics = yearEndOtherFormTopics(row?.answers ?? {}, formKind);
  return {
    administrationId: admin.id,
    fiscalYear: year,
    from: w.from,
    to: w.to,
    opensOn: yearEndOpensOn(year, admin),
    formKind,
    topics: yearEndTopicsFor(formKind),
    answers,
    ...(otherFormTopics.length > 0 ? { otherFormTopics } : {}),
    ...yearEndProgress(answers, formKind),
    handedOverAt: row?.handedOverAt ?? null,
    // The fixture world's box keeps UTC.
    handedOverOn: row?.handedOverAt?.slice(0, 10) ?? null,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt ?? null,
    currency: admin.baseCurrency,
    december31Ended: yearEndDecember31Ended(year, today),
    currentAccount,
    notes: yearEndNotes({
      formKind,
      currency: admin.baseCurrency,
      fiscalYear: year,
      today,
      currentAccount,
      answers,
    }),
  };
}

/**
 * The open years of a business not yet handed to the accountant, however old, those with saved answers included; for
 * To do (`asked`) only those whose year is over.
 */
function openYears(world: World, admin: FinanceAdministration, today: string, asked = false): number[] {
  const handed = new Set<number>();
  const saved: number[] = [];
  for (const [k, row] of storeOf(world)) {
    const [id, year] = k.split('|');
    if (id !== admin.id) continue;
    if (row.handedOverAt) handed.add(Number(year));
    else if (yearEndHasAnswers(row.answers)) saved.push(Number(year));
  }
  return (asked ? yearEndYearsAsked : yearEndYearsOpen)(
    today,
    {
      fiscalYearStartMonth: admin.fiscalYearStartMonth,
      startDate: admin.startDate,
      addedOn: admin.createdAt.slice(0, 10),
      endedOn: admin.endedOn ?? null,
    },
    handed,
    saved,
  );
}

/** To do's `yearEnd`: counts only, one row per business and open year not yet handed over, once the year is over. */
export function fixtureYearEndTodo(
  world: World,
  only: string | null,
  staging: boolean,
  today: string,
): FinanceTodoYearEnd[] {
  if (staging) return [];
  return world.admins
    .filter((a) => !only || a.id === only)
    .flatMap((a) =>
      openYears(world, a, today, true).map((y) => {
        const v = viewOf(world, a, y, today);
        return { administrationId: a.id, fiscalYear: y, to: v.to, answered: v.answered, total: v.total };
      }),
    );
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refuse = (status: number, code: string, message: string, details: Record<string, unknown> = {}) =>
  json({ error: { code, message, details } }, status);

/** Answers `finance.yearEnd` and `finance.yearEndSave`; null for every other endpoint. */
export async function fixtureYearEnd(
  world: World,
  id: string,
  query: URLSearchParams,
  req: Request,
  today: string,
): Promise<Response | null> {
  if (id === api.finance.yearEnd.id) {
    const admin = world.admins.find((a) => a.id === query.get('administrationId'));
    if (!admin) return refuse(404, 'not_found', 'Not here.');
    const from = query.get('from');
    const to = query.get('to');
    const years = new Set(openYears(world, admin, today));
    if (from && to && from <= to) {
      const current = Number(today.slice(0, 4));
      for (let y = current; y >= Number(from.slice(0, 4)) - 1; y--)
        if (yearEndInRange(y, admin.fiscalYearStartMonth, { from, to }) && yearEndOpenFor(y, today, admin))
          years.add(y);
    }
    const checklists = [...years].sort((a, b) => b - a).map((y) => viewOf(world, admin, y, today));
    return json({ checklists });
  }
  if (id !== api.finance.yearEndSave.id) return null;
  const b = JSON.parse(await req.text()) as FinanceYearEndSaveBody;
  const admin = world.admins.find((a) => a.id === b.administrationId);
  if (!admin) return refuse(404, 'not_found', 'Not here.');
  const store = storeOf(world);
  const row = store.get(key(admin.id, b.fiscalYear));
  if (
    (row?.version ?? 0) !== b.expectedVersion ||
    (admin.formKind ?? null) !== b.expectedFormKind ||
    admin.baseCurrency !== b.expectedCurrency ||
    yearEndWindow(b.fiscalYear, admin.fiscalYearStartMonth).from !== b.expectedFrom
  ) {
    return refuse(409, 'conflict', 'stale', {
      code: 'stale',
      current: viewOf(world, admin, b.fiscalYear, today),
    });
  }
  // As the box: staleness first, so a fiscal year moved meanwhile answers with the checklist as it is now.
  if (yearEndBeforeBooks(b.fiscalYear, admin)) return refuse(400, 'bad_request', 'before_books');
  if (!yearEndOpenFor(b.fiscalYear, today, admin)) return refuse(400, 'bad_request', 'not_open');
  const typed = b.answers.currentAccountEnd ?? b.answers.currentAccountEndAmount ?? null;
  if (typed !== null && !yearEndDecember31Ended(b.fiscalYear, today))
    return refuse(400, 'bad_request', 'december31_not_ended');
  const answers = mergeYearEndAnswers(
    row?.answers ?? {},
    b.answers,
    admin.formKind ?? null,
    b.clearOtherForms === true,
  );
  if (yearEndDividendDayWrong(answers.dividendDate, yearEndWindow(b.fiscalYear, admin.fiscalYearStartMonth)))
    return refuse(400, 'bad_request', 'dividend_outside_year');
  const now = new Date().toISOString();
  store.set(key(admin.id, b.fiscalYear), {
    answers,
    handedOverAt:
      b.handedOver === undefined
        ? (row?.handedOverAt ?? null)
        : b.handedOver
          ? (row?.handedOverAt ?? now)
          : null,
    version: (row?.version ?? 0) + 1,
    updatedAt: now,
  });
  return json({ checklist: viewOf(world, admin, b.fiscalYear, today) });
}
