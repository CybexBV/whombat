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
  yearEndBalances,
  yearEndFieldsFor,
  yearEndInRange,
  yearEndNotes,
  yearEndOpenFor,
  yearEndProgress,
  yearEndTopicsFor,
  yearEndWindow,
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

function currentAccountOf(
  world: World,
  admin: FinanceAdministration,
  year: number,
): YearEndCurrentAccount | null {
  if (admin.formKind !== 'bv') return null;
  const account = world.accounts.find((a) => a.administrationId === admin.id && a.role === 'current_account');
  if (!account) return null;
  const w = yearEndWindow(year, admin.fiscalYearStartMonth);
  let opening = 0;
  const byDay = new Map<string, number>();
  for (const e of world.entries) {
    if (e.administrationId !== admin.id || e.entryDate > w.to) continue;
    for (const l of e.lines) {
      if (l.accountCode !== account.code) continue;
      if (e.entryDate < w.from) opening += l.debit - l.credit;
      else byDay.set(e.entryDate, (byDay.get(e.entryDate) ?? 0) + l.debit - l.credit);
    }
  }
  const days = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, net]) => ({ day, net }));
  return {
    accountCode: account.code,
    accountName: account.name,
    december31: w.december31,
    ...yearEndBalances(opening, days, w.december31),
  };
}

function viewOf(world: World, admin: FinanceAdministration, year: number): FinanceYearEnd {
  const formKind = admin.formKind ?? null;
  const w = yearEndWindow(year, admin.fiscalYearStartMonth);
  const row = storeOf(world).get(key(admin.id, year));
  const answers = cleanYearEndAnswers(row?.answers ?? {}, formKind);
  const currentAccount = currentAccountOf(world, admin, year);
  return {
    administrationId: admin.id,
    fiscalYear: year,
    from: w.from,
    to: w.to,
    opensOn: w.opensOn,
    formKind,
    topics: yearEndTopicsFor(formKind),
    answers,
    ...yearEndProgress(answers, formKind),
    handedOverAt: row?.handedOverAt ?? null,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt ?? null,
    currency: admin.baseCurrency,
    currentAccount,
    notes: yearEndNotes({ formKind, currency: admin.baseCurrency, currentAccount }),
  };
}

/** The open years of a business not yet handed to the accountant. */
function openYears(world: World, admin: FinanceAdministration, today: string): number[] {
  return yearEndYearsOpen(today, admin).filter((y) => !storeOf(world).get(key(admin.id, y))?.handedOverAt);
}

/** To do's `yearEnd`: counts only, one row per business and open year not yet handed over. */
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
      openYears(world, a, today).map((y) => {
        const v = viewOf(world, a, y);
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
    if (from && to) {
      const current = Number(today.slice(0, 4));
      for (let y = current; y >= Number(from.slice(0, 4)) - 1; y--)
        if (yearEndInRange(y, admin.fiscalYearStartMonth, { from, to }) && yearEndOpenFor(y, today, admin))
          years.add(y);
    }
    const checklists = [...years].sort((a, b) => b - a).map((y) => viewOf(world, admin, y));
    return json({ checklists });
  }
  if (id !== api.finance.yearEndSave.id) return null;
  const b = JSON.parse(await req.text()) as FinanceYearEndSaveBody;
  const admin = world.admins.find((a) => a.id === b.administrationId);
  if (!admin) return refuse(404, 'not_found', 'Not here.');
  if (!yearEndOpenFor(b.fiscalYear, today, admin)) return refuse(400, 'bad_request', 'not_open');
  const store = storeOf(world);
  const row = store.get(key(admin.id, b.fiscalYear));
  if ((row?.version ?? 0) !== b.expectedVersion) {
    return refuse(409, 'conflict', 'stale', { code: 'stale', current: viewOf(world, admin, b.fiscalYear) });
  }
  const merged: Record<string, unknown> = { ...row?.answers, ...b.answers };
  for (const [k, v] of Object.entries(merged))
    if (v === null || v === undefined || v === '') delete merged[k];
  const own = yearEndFieldsFor(admin.formKind ?? null);
  const kept = Object.fromEntries(Object.entries(merged).filter(([k]) => !own.has(k)));
  const now = new Date().toISOString();
  store.set(key(admin.id, b.fiscalYear), {
    answers: { ...kept, ...cleanYearEndAnswers(merged as YearEndAnswers, admin.formKind ?? null) },
    handedOverAt:
      b.handedOver === undefined
        ? (row?.handedOverAt ?? null)
        : b.handedOver
          ? (row?.handedOverAt ?? now)
          : null,
    version: (row?.version ?? 0) + 1,
    updatedAt: now,
  });
  return json({ checklist: viewOf(world, admin, b.fiscalYear) });
}
