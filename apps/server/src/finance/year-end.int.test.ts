/**
 * Finance's year-end checklist (docs/architecture/finance.md, session minor 48): it opens in a fiscal year's last
 * quarter with the questions of the business's legal form, keeps the owner's answers (merged, cleared with null, a
 * stale save refused), refuses a year not open, a member and the assistant, reads a BV's current account from the
 * books with its two notes, leaves To do once handed over while Reports still shows it by its period, and goes on
 * the accountant's CSV; its signed event carries counts only. Needs Postgres: the answers are a stored row written
 * through the commit pipeline, and the current account's figures are sums over the posted journal.
 */
import { api } from '@whombat/core';
import { FINANCE_YEAR_END_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import { events } from '../db/schema/index';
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

/** Books money between the owner and the BV by hand: positive when the owner takes it, negative when it comes back. */
async function currentAccount(entryDate: string, cents: number) {
  const lines =
    cents > 0
      ? [line('0700', cents, 0), line('1100', 0, cents)]
      : [line('1100', -cents, 0), line('0700', 0, -cents)];
  const made = await call('POST', '/proposals', {
    administrationId: holding,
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
    currentAccount: { balance: number; largestOwedByYou: number; largestOwedToYou: number } | null;
    notes: { code: string }[];
  }[];
};

const save = (body: Record<string, unknown>, who = owner) =>
  call('POST', '/year-end', { administrationId: holding, ...body }, who);

beforeAll(async () => {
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
  realClock = t.services.clock;
  t.services.clock = () => new Date(`${TODAY}T10:00:00Z`);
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

  it('refuses a year that hasn’t opened and a year before the books', async () => {
    expect((await save({ fiscalYear: 2027, answers: { car: 'none' }, expectedVersion: 0 })).statusCode).toBe(
      400,
    );
    expect((await save({ fiscalYear: 2024, answers: { car: 'none' }, expectedVersion: 0 })).statusCode).toBe(
      400,
    );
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
      balance: 60_000_000,
      largestOwedByYou: 60_000_000,
      largestOwedToYou: 0,
    });
    expect(last?.notes.map((n) => n.code)).toEqual(['current_account_limit', 'current_account_interest']);
    // 2026 opens owing €600,000 (above the threshold at its start) and ends at zero: the interest note only.
    expect(now?.currentAccount).toMatchObject({ balance: 0, largestOwedByYou: 60_000_000 });
    expect(now?.notes.map((n) => n.code)).toEqual(['current_account_interest']);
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

  it('puts the answers and the books’ figures on the accountant’s CSV', async () => {
    const res = await call(
      'GET',
      `/exports/csv?administrationId=${holding}&report=accountant&from=2025-01-01&to=2025-12-31`,
    );
    expect(res.statusCode, res.body).toBe(200);
    const rows = res.body
      .trim()
      .split('\r\n')
      .filter((r: string) => r.startsWith('year end,'));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r: string) => r.includes(',2025,'))).toBe(true);
    expect(rows.some((r: string) => r.includes(',0700,') && r.includes('600000.00'))).toBe(true);
    expect(rows.at(-1)).toContain(TODAY);
    const without = await call(
      'GET',
      `/exports/csv?administrationId=${holding}&report=accountant&from=2025-01-01&to=2025-06-30`,
    );
    expect(without.body).not.toContain('year end,');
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
