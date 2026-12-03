/**
 * Finance's year-end checklist (docs/architecture/finance.md, session minor 48): it opens in a fiscal year's last
 * quarter with the questions of the business's legal form, keeps the owner's answers (merged, cleared with null, a
 * stale save refused, answers outside the form untouched across a form switch), refuses a year not open, a member, the
 * assistant and an app from before it, reads a BV's current account from the books entry by entry (reversed entries
 * left out, the balance so far until 31 December has ended) with its two notes, or from the owner's own figure when
 * the chart has no account for it, keeps a year not handed over after the year rolls over, and goes on the
 * accountant's CSV as the screen shows it; its signed event carries counts only. Needs Postgres: the answers are a
 * stored row written through the commit pipeline, and the current account's figures are sums over the posted journal.
 */
import { api } from '@whombat/core';
import { FINANCE_YEAR_END_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { accounts as authAccounts, events, financeYearEnds, principals } from '../db/schema/index';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeYearEndSave } from './commands/year-end';
import { financeTodo } from './todo';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const TODAY = '2026-11-15';
let owner = '';
let memberCookie = '';
let realClock: () => Date = () => new Date();

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const ADMINISTRATION = {
  name: 'Holding',
  legalName: 'Voorbeeld Holding B.V.',
  legalForm: 'B.V.',
  formKind: 'bv' as const,
  country: 'NL',
  registrationId: '12345678',
  vatId: 'NL000099998B57',
  vatTaxNumber: null,
  tradeNames: [],
  addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
  formerNames: [],
  baseCurrency: 'EUR',
  fiscalYearStartMonth: 1,
  startDate: '2025-01-01',
  vatPeriod: 'quarter',
  vatFiling: 'returns' as const,
  officialFiler: 'accountant',
  officialFilerNote: null,
};

let holding = '';
let studio = '';
let unconfirmed = '';
let ventures = '';
const at = (iso: string) => {
  t.services.clock = () => new Date(iso);
};
const onToday = () => at(`${TODAY}T10:00:00Z`);

const line = (accountCode: string, debit: number, credit: number) => ({
  accountCode,
  debit,
  credit,
  description: 'Test',
  vatCode: null,
  vatRate: null,
  vatBase: null,
  sourceCurrency: null,
  sourceAmount: null,
  fxRate: null,
  fxSource: null,
  counterpartyId: null,
  itemRef: null,
  documentId: null,
  bankLineId: null,
});

/**
 * Books money between the owner and the BV by hand: positive when the owner takes it, negative when it comes back.
 * Gives the posted entry's id.
 */
async function currentAccount(entryDate: string, cents: number, administrationId = holding): Promise<string> {
  const lines =
    cents > 0
      ? [line('0700', cents, 0), line('1100', 0, cents)]
      : [line('1100', -cents, 0), line('0700', 0, -cents)];
  const made = await call('POST', '/proposals', {
    administrationId,
    kind: 'memorial',
    entryDate,
    description: 'Current account',
    lines,
  });
  expect(made.statusCode, made.body).toBe(201);
  const id = made.json().proposal.id;
  const approved = await call('POST', `/proposals/${id}/approve`, {
    expectedVersion: 1,
    idempotencyKey: `approve-${id}`,
  });
  expect(approved.statusCode, approved.body).toBe(200);
  return approved.json().entry.id as string;
}

/** Undoes a posted entry with a reversal on a later day. */
async function reverse(entryId: string, entryDate: string) {
  const res = await call('POST', `/entries/${entryId}/reverse`, {
    entryDate,
    reason: 'Booked by mistake',
    idempotencyKey: `reverse-${entryId}`,
  });
  expect(res.statusCode, res.body).toBe(200);
}

/** Changes a business's legal form, as Settings does. */
async function setForm(administrationId: string, formKind: 'bv' | 'eenmanszaak') {
  const got = await call('GET', `/administrations/${administrationId}`);
  const res = await call('PATCH', `/administrations/${administrationId}`, {
    expectedVersion: got.json().administration.version,
    changes: { formKind, vatFiling: 'returns' },
  });
  expect(res.statusCode, res.body).toBe(200);
}

const list = async (administrationId: string, range = '') => {
  const res = await call('GET', `/year-end?administrationId=${administrationId}${range}`);
  expect(res.statusCode, res.body).toBe(200);
  expect(api.finance.yearEnd.response.safeParse(res.json()).success).toBe(true);
  return res.json().checklists as {
    fiscalYear: number;
    formKind: string | null;
    topics: string[];
    answers: Record<string, unknown>;
    answered: number;
    total: number;
    version: number;
    handedOverAt: string | null;
    handedOverOn: string | null;
    currentAccount: {
      balance: number;
      largestOwedByYou: number;
      largestOwedToYou: number;
      final: boolean;
      balanceOn: string;
    } | null;
    notes: { code: string }[];
  }[];
};

const csvRows = async (administrationId: string, from: string, to: string) => {
  const res = await call(
    'GET',
    `/exports/csv?administrationId=${administrationId}&report=accountant&from=${from}&to=${to}`,
  );
  expect(res.statusCode, res.body).toBe(200);
  return (res.body as string)
    .trim()
    .split('\r\n')
    .filter((r) => r.startsWith('year end,'));
};

const save = (body: Record<string, unknown>, who = owner) =>
  call('POST', '/year-end', { administrationId: holding, ...body }, who);

beforeAll(async () => {
  realClock = t.services.clock;
  // The businesses come into Whombat on the test's day, which says how far back unfinished years reach.
  onToday();
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  memberCookie = (await sessionFor(t.services, await addTestMember(t, 'Noor', 'work', IDS.mara))).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  holding = (await call('POST', '/administrations', ADMINISTRATION)).json().administration.id;
  const one = await call('POST', '/administrations', {
    ...ADMINISTRATION,
    name: 'Studio',
    legalName: 'Studio Voorbeeld',
    legalForm: 'Eenmanszaak',
    formKind: 'eenmanszaak',
    startDate: '2026-02-01',
  });
  expect(one.statusCode, one.body).toBe(201);
  studio = one.json().administration.id;
  const { formKind: _, vatFiling: __, ...withoutForm } = ADMINISTRATION;
  unconfirmed = (await call('POST', '/administrations', { ...withoutForm, name: 'Unconfirmed' })).json()
    .administration.id;
  // 2025: €20,000 out and back in spring (above the interest threshold, zero at the year's end), then €600,000 out in
  // December (above the limit on 31 December). 2026 starts with what 2025 ended with.
  await currentAccount('2025-03-01', 2_000_000);
  await currentAccount('2025-06-01', -2_000_000);
  await currentAccount('2025-12-20', 60_000_000);
  await currentAccount('2026-02-01', -60_000_000);

  // A second BV whose books test the figures: €10,000 owed from January 2025; on 1 May a €10,000 draw and its
  // repayment on the same day (€20,000 between them); €600,000 booked on 20 December 2025 by mistake and reversed on
  // 5 January 2026; €25,000 booked in March 2026 and reversed in April; then €600,000 drawn on 1 November 2026.
  ventures = (await call('POST', '/administrations', { ...ADMINISTRATION, name: 'Ventures' })).json()
    .administration.id;
  await currentAccount('2025-01-10', 1_000_000, ventures);
  await currentAccount('2025-05-01', 1_000_000, ventures);
  await currentAccount('2025-05-01', -1_000_000, ventures);
  await reverse(await currentAccount('2025-12-20', 60_000_000, ventures), '2026-01-05');
  await reverse(await currentAccount('2026-03-10', 2_500_000, ventures), '2026-04-05');
  await currentAccount('2026-11-01', 60_000_000, ventures);
});

afterAll(() => {
  t.services.clock = realClock;
});

describe('the year-end checklist', () => {
  it('opens this year in its last quarter and keeps last year, with the questions of a BV', async () => {
    const checklists = await list(holding);
    expect(checklists.map((c) => c.fiscalYear)).toEqual([2026, 2025]);
    const [now] = checklists;
    expect(now?.formKind).toBe('bv');
    expect(now?.topics).toContain('dga_salary');
    expect(now?.topics).toContain('current_account');
    expect(now?.topics).not.toContain('hours');
    expect(now).toMatchObject({ version: 0, answered: 0, total: 6, handedOverAt: null });
  });

  it('asks an eenmanszaak about hours, and an unconfirmed form only what every form gets', async () => {
    const [one] = await list(studio);
    expect(one?.topics).toContain('hours');
    expect(one?.topics).not.toContain('dividend');
    expect(one?.currentAccount).toBeNull();
    // Its books start in 2026, so there is no 2025 checklist.
    expect((await list(studio)).map((c) => c.fiscalYear)).toEqual([2026]);
    const [none] = await list(unconfirmed);
    expect(none?.formKind).toBeNull();
    expect(none?.topics).toEqual(['car', 'home_office', 'assets']);
  });

  it('keeps the owner’s answers: merged, cleared with null, follow-ups only under their answer', async () => {
    const first = await save({
      fiscalYear: 2026,
      answers: { car: 'own', carPrivateKm: 100, carBusinessKm: 8_000, dgaSalary: 5_800_000, hours: 1_400 },
      expectedVersion: 0,
    });
    expect(first.statusCode, first.body).toBe(200);
    const saved = first.json().checklist;
    expect(saved.answers).toEqual({ car: 'own', carBusinessKm: 8_000, dgaSalary: 5_800_000 });
    expect(saved).toMatchObject({ version: 1, answered: 2 });

    const second = await save({
      fiscalYear: 2026,
      answers: { car: null, dividend: false, note: 'Moved office in May' },
      expectedVersion: 1,
    });
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().checklist.answers).toEqual({
      dgaSalary: 5_800_000,
      dividend: false,
      note: 'Moved office in May',
    });
    expect(second.json().checklist.version).toBe(2);
  });

  it('refuses a stale save with the checklist as it is, and fields it doesn’t know', async () => {
    const stale = await save({ fiscalYear: 2026, answers: { car: 'none' }, expectedVersion: 1 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details.code).toBe('stale');
    expect(stale.json().error.details.current.version).toBe(2);
    const unknown = await save({ fiscalYear: 2026, answers: { cat: true }, expectedVersion: 2 });
    expect(unknown.statusCode).toBe(400);
    const [now] = await list(holding);
    expect(now?.version).toBe(2);
  });

  it('refuses a year that hasn’t opened and a year before the books, saying which', async () => {
    const early = await save({ fiscalYear: 2027, answers: { car: 'none' }, expectedVersion: 0 });
    expect(early.statusCode).toBe(400);
    expect(early.json().error.message).toContain('2027-10-01');
    const before = await save({ fiscalYear: 2024, answers: { car: 'none' }, expectedVersion: 0 });
    expect(before.statusCode).toBe(400);
    // The books' first day, not a day the year's questions would open on.
    expect(before.json().error.message).toContain(ADMINISTRATION.startDate);
    expect(before.json().error.message).not.toContain('2024-10-01');
  });

  it('refuses an app from before the checklist, both reading and saving', async () => {
    const [mara] = await t.services.db
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, IDS.mara));
    const [account] = await t.services.db
      .select()
      .from(authAccounts)
      .where(eq(authAccounts.id, mara?.accountId ?? ''));
    const run = (id: string, input: { query?: unknown; body?: unknown }, minor: number) => {
      const def = ROUTES.find((r) => r.endpoint.id === id);
      if (!def) throw new Error(`missing route ${id}`);
      return runApiHandler(
        t.services,
        def,
        id,
        account ?? null,
        { params: { burrow: 'burrow-hq' }, ...input },
        minor,
      );
    };
    const read = { query: { administrationId: holding } };
    const write = {
      body: { administrationId: holding, fiscalYear: 2026, answers: { car: 'none' }, expectedVersion: 99 },
    };
    await expect(run('finance.yearEnd', read, FINANCE_YEAR_END_MINOR - 1)).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(run('finance.yearEndSave', write, FINANCE_YEAR_END_MINOR - 1)).rejects.toMatchObject({
      code: 'unavailable',
    });
    // From its minor the read answers, and the save reaches the version check.
    expect((await run('finance.yearEnd', read, FINANCE_YEAR_END_MINOR)).body).toHaveProperty('checklists');
    await expect(run('finance.yearEndSave', write, FINANCE_YEAR_END_MINOR)).rejects.toMatchObject({
      extra: { details: { code: 'stale' } },
    });
  });

  it('answers the owner only: a member and the assistant are refused', async () => {
    const asMember = await save(
      { fiscalYear: 2026, answers: { car: 'none' }, expectedVersion: 2 },
      memberCookie,
    );
    expect(asMember.statusCode).toBe(403);
    expect(asMember.json().error.details.code).toBe('owner_only');
    await expect(
      t.commit(
        IDS.dusty,
        financeYearEndSave,
        { administrationId: holding, fiscalYear: 2026, answers: { car: 'none' }, expectedVersion: 2 },
        { onBehalfOf: { principalId: IDS.mara } },
      ),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });
    const [now] = await list(holding);
    expect(now?.version).toBe(2);
  });

  it('reads a BV’s current account from the books, with both notes for the accountant', async () => {
    const [now, last] = await list(holding);
    expect(last?.currentAccount).toMatchObject({
      final: true,
      balanceOn: '2025-12-31',
      balance: 60_000_000,
      largestOwedByYou: 60_000_000,
      largestOwedToYou: 0,
    });
    expect(last?.notes.map((n) => n.code)).toEqual(['current_account_limit', 'current_account_interest']);
    // 2026 opens owing €600,000 (above the threshold at its start) and is at zero so far: the interest note only.
    expect(now?.currentAccount).toMatchObject({
      final: false,
      balanceOn: TODAY,
      balance: 0,
      largestOwedByYou: 60_000_000,
    });
    expect(now?.notes.map((n) => n.code)).toEqual(['current_account_interest']);
  });

  it('follows each entry in order and leaves reversed entries out, also across a year end', async () => {
    const [now, last] = await list(ventures);
    // 2025: the same-day draw and repayment pass €17,500; the €600,000 reversed in January counts nowhere.
    expect(last?.currentAccount).toMatchObject({
      final: true,
      balance: 1_000_000,
      largestOwedByYou: 2_000_000,
      largestOwedToYou: 0,
    });
    expect(last?.notes.map((n) => n.code)).toEqual(['current_account_interest']);
    // 2026 starts at €10,000; March's €25,000 was reversed; November's €600,000 is real.
    expect(now?.currentAccount).toMatchObject({
      balance: 61_000_000,
      largestOwedByYou: 61_000_000,
      largestOwedToYou: 0,
    });
  });

  it('gives the balance so far until 31 December has ended, and only then its note', async () => {
    const [now] = await list(ventures);
    expect(now?.currentAccount).toMatchObject({ final: false, balanceOn: TODAY });
    expect(now?.notes.map((n) => n.code)).toEqual(['current_account_interest']);
    const before = await csvRows(ventures, '2026-01-01', '2026-12-31');
    expect(before.some((r) => r.includes('so far') && r.includes(TODAY))).toBe(true);
    expect(before.some((r) => r.includes('€500,000'))).toBe(false);
    at('2027-01-02T10:00:00Z');
    try {
      const [after] = await list(ventures);
      expect(after?.currentAccount).toMatchObject({
        final: true,
        balanceOn: '2026-12-31',
        balance: 61_000_000,
      });
      expect(after?.notes.map((n) => n.code)).toEqual(['current_account_limit', 'current_account_interest']);
      const rows = await csvRows(ventures, '2026-01-01', '2026-12-31');
      expect(rows.some((r) => r.includes('2026-12-31') && r.includes('610000.00'))).toBe(true);
      expect(rows.some((r) => r.includes('€500,000') && r.includes('not netted'))).toBe(true);
    } finally {
      onToday();
    }
  });

  it('keeps a year not handed over on To do and Reports after the year rolls over, until it is', async () => {
    at('2027-01-02T10:00:00Z');
    try {
      const years = async () => ({
        reports: (await list(ventures)).map((c) => c.fiscalYear),
        todo: (await call('GET', `/todo?administrationId=${ventures}`))
          .json()
          .yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear),
      });
      expect(await years()).toEqual({ reports: [2026, 2025], todo: [2026, 2025] });
      const handed = await call('POST', '/year-end', {
        administrationId: ventures,
        fiscalYear: 2025,
        answers: {},
        handedOver: true,
        expectedVersion: 0,
      });
      expect(handed.statusCode, handed.body).toBe(200);
      expect(await years()).toEqual({ reports: [2026], todo: [2026] });
    } finally {
      onToday();
    }
  });

  it('keeps answers outside the legal form untouched in the database across a form switch', async () => {
    const saveStudio = (answers: Record<string, unknown>, expectedVersion: number) =>
      call('POST', '/year-end', { administrationId: studio, fiscalYear: 2026, answers, expectedVersion });
    const stored = async () => {
      const [row] = await t.services.db
        .select({ answers: financeYearEnds.answers })
        .from(financeYearEnds)
        .where(and(eq(financeYearEnds.adminId, studio), eq(financeYearEnds.fiscalYear, 2026)));
      return row?.answers;
    };
    expect((await saveStudio({ hours: 1_400, car: 'none' }, 0)).statusCode).toBe(200);
    await setForm(studio, 'bv');
    try {
      // As a BV, hours aren't its question: neither clearing them nor a new figure reaches the stored row.
      const cleared = await saveStudio({ hours: null, dgaSalary: 1_000_00 }, 1);
      expect(cleared.statusCode, cleared.body).toBe(200);
      expect((await saveStudio({ hours: 999 }, 2)).statusCode).toBe(200);
      expect(await stored()).toEqual({ hours: 1_400, car: 'none', dgaSalary: 1_000_00 });
    } finally {
      await setForm(studio, 'eenmanszaak');
    }
    const [back] = await list(studio);
    expect(back?.answers).toEqual({ hours: 1_400, car: 'none' });
  });

  it('lets a BV without a current-account account give its 31 December figure, with the same notes', async () => {
    await setForm(unconfirmed, 'bv');
    const [open] = await list(unconfirmed);
    expect(open?.topics).toContain('current_account');
    expect(open?.currentAccount).toBeNull();
    const typed = await call('POST', '/year-end', {
      administrationId: unconfirmed,
      fiscalYear: 2026,
      answers: { currentAccountEnd: 'owner_owes', currentAccountEndAmount: 60_000_000 },
      expectedVersion: 0,
    });
    expect(typed.statusCode, typed.body).toBe(200);
    expect(typed.json().checklist.answers).toMatchObject({ currentAccountEndAmount: 60_000_000 });
    // 31 December hasn't ended yet: no note from the owner's figure.
    expect(typed.json().checklist.notes).toEqual([]);
    at('2027-01-02T10:00:00Z');
    try {
      const [after] = await list(unconfirmed);
      expect(after?.notes.map((n) => n.code)).toEqual(['current_account_limit', 'current_account_interest']);
      const rows = await csvRows(unconfirmed, '2026-01-01', '2026-12-31');
      expect(rows.some((r) => r.includes('600000.00') && r.includes('you owe the BV'))).toBe(true);
    } finally {
      onToday();
    }
  });

  it('leaves To do once handed to the accountant, and Reports still shows it for its period', async () => {
    const todo = await call('GET', `/todo?administrationId=${holding}`);
    expect(todo.statusCode, todo.body).toBe(200);
    expect(todo.json().yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear)).toEqual([2026, 2025]);
    expect(todo.json().yearEnd[0]).toMatchObject({ answered: 2, total: 6 });

    const handed = await save({
      fiscalYear: 2025,
      answers: { dividend: false },
      handedOver: true,
      expectedVersion: 0,
    });
    expect(handed.statusCode, handed.body).toBe(200);
    expect(handed.json().checklist.handedOverAt?.slice(0, 10)).toBe(TODAY);

    const after = await call('GET', `/todo?administrationId=${holding}`);
    expect(after.json().yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear)).toEqual([2026]);
    expect((await list(holding)).map((c) => c.fiscalYear)).toEqual([2026]);
    // The open one shows whatever the period; a handed-over one only for a period that reaches its last quarter.
    const byPeriod = await list(holding, '&from=2025-01-01&to=2025-12-31');
    expect(byPeriod.map((c) => c.fiscalYear)).toEqual([2026, 2025]);
    expect(byPeriod[1]?.handedOverAt).not.toBeNull();
    expect((await list(holding, '&from=2025-01-01&to=2025-06-30')).map((c) => c.fiscalYear)).toEqual([2026]);
  });

  it('names year end on To do from its session minor only', async () => {
    const query = { administrationId: holding, limit: 50 } as Parameters<typeof financeTodo>[2];
    const before = await financeTodo(
      t.services.db,
      TEST_BURROW_ID,
      query,
      FINANCE_YEAR_END_MINOR - 1,
      true,
      TODAY,
    );
    expect(before.yearEnd).toBeUndefined();
    const from = await financeTodo(t.services.db, TEST_BURROW_ID, query, FINANCE_YEAR_END_MINOR, true, TODAY);
    expect(from.yearEnd?.map((r) => r.fiscalYear)).toEqual([2026]);
  });

  it('puts on the accountant’s CSV the checklists the report shows, with the answers and the books’ figures', async () => {
    const rows = await csvRows(holding, '2025-01-01', '2025-12-31');
    // 2025 for its period, and 2026 because it is still open, as the screen shows both.
    const of = (year: number) => rows.filter((r) => r.includes(`,${year},`));
    expect(of(2025).length).toBeGreaterThan(0);
    expect(of(2026).length).toBeGreaterThan(0);
    expect(of(2025).some((r) => r.includes(',0700,') && r.includes('600000.00'))).toBe(true);
    expect(of(2025).at(-1)).toContain(TODAY);
    // The owner's own answers: the salary and the note.
    expect(of(2026).some((r) => r.includes('58000.00'))).toBe(true);
    expect(of(2026).some((r) => r.includes('Moved office in May'))).toBe(true);
    expect(of(2026).at(-1)).toContain('not yet');
    // A period short of 2025's last quarter: only the open year.
    const spring = await csvRows(holding, '2025-01-01', '2025-06-30');
    expect(spring.length).toBeGreaterThan(0);
    expect(spring.every((r) => r.includes(',2026,'))).toBe(true);
  });

  it('names the handover day in the box’s time zone, on the screen and in the CSV', async () => {
    // Half past midnight on 1 January in Amsterdam is still 31 December in UTC.
    at('2026-12-31T23:30:00Z');
    try {
      const [now] = await list(holding);
      const handed = await save({
        fiscalYear: 2026,
        answers: {},
        handedOver: true,
        expectedVersion: now?.version,
      });
      expect(handed.statusCode, handed.body).toBe(200);
      expect(handed.json().checklist.handedOverAt.slice(0, 10)).toBe('2026-12-31');
      expect(handed.json().checklist.handedOverOn).toBe('2027-01-01');
      const rows = await csvRows(holding, '2026-01-01', '2026-12-31');
      expect(rows.filter((r) => r.includes(',2026,')).at(-1)).toContain('2027-01-01');
    } finally {
      onToday();
    }
  });

  it('signs each save with counts only, never an amount or the owner’s words', async () => {
    const saved = await t.services.db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'finance.year_end_saved')));
    expect(saved.length).toBeGreaterThanOrEqual(3);
    for (const { payload } of saved) {
      expect(Object.keys(payload).sort()).toEqual(
        ['administrationId', 'answered', 'fiscalYear', 'handedOver', 'total'].sort(),
      );
      expect(JSON.stringify(payload)).not.toContain('5800000');
      expect(JSON.stringify(payload)).not.toContain('Moved office');
    }
  });
});
