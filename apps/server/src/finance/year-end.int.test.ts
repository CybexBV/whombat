/**
 * Finance's year-end checklist (docs/architecture/finance.md, session minor 44): it opens in a fiscal year's last
 * quarter with the questions of the business's legal form, keeps the owner's answers (merged, cleared with null, a
 * save made against another version, legal form, currency or fiscal year refused as stale, a dividend's day outside the
 * year refused, answers outside the form untouched across a form switch), refuses a year not open, a member, the
 * assistant and an app from before it, reads a BV's current account from the books entry by entry (an opening balance
 * first on its day, reversed entries left out, the balance so far until 31 December has ended, none for a day before
 * the books) with its two notes, or from the owner's own figure once 31 December has ended when the books have none for
 * it, keeps a year not handed over after the year rolls over and a year with saved answers however old (an empty save
 * pins none), keeps the settings its saved answers belong to, and goes on the accountant's CSV as the screen shows it,
 * for an app that shows it; its signed event carries counts only. Needs Postgres: the answers are a stored row written through the
 * commit pipeline, and the current account's figures are sums over the posted journal.
 */
import { api, newId, type ProposalLine } from '@whombat/core';
import { FINANCE_YEAR_END_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addTestMember } from '../channels/testing';
import { accounts as authAccounts, events, financeYearEnds, principals } from '../db/schema/index';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { storeDraftProposal } from './booking/drafts';
import { financeYearEndSave } from './commands/year-end';
import { approveAndPost } from './ledger/approve';
import { financeCommand } from './module';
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

/** Posts an opening balance as an import does (only for this test): the books' start, numbered after what came first. */
const postOpening = financeCommand({
  name: 'test_year_end_opening',
  schema: z.object({ adminId: z.string(), entryDate: z.string(), lines: z.array(z.custom<ProposalLine>()) }),
  async apply(tx, ctx, input, finance) {
    const draft = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId: input.adminId,
        kind: 'opening',
        entryDate: input.entryDate,
        description: 'Opening balance',
        lines: input.lines,
        madeBy: 'import',
      },
      ctx.now,
    );
    const posted = await approveAndPost(
      tx,
      ctx,
      {
        proposalId: draft.id,
        expectedVersion: draft.version,
        idempotencyKey: `opening-${draft.id}`,
        importId: newId('financeImport'),
      },
      finance.ownerId,
    );
    return posted.entryId;
  },
});

/** Undoes a posted entry with a reversal on a later day. */
async function reverse(entryId: string, entryDate: string) {
  const res = await call('POST', `/entries/${entryId}/reverse`, {
    entryDate,
    reason: 'Booked by mistake',
    idempotencyKey: `reverse-${entryId}`,
  });
  expect(res.statusCode, res.body).toBe(200);
}

/** Changes a business's settings, as Settings does. */
async function patchAdmin(administrationId: string, changes: Record<string, unknown>) {
  const got = await call('GET', `/administrations/${administrationId}`);
  return call('PATCH', `/administrations/${administrationId}`, {
    expectedVersion: got.json().administration.version,
    changes,
  });
}

/** Changes a business's legal form, as Settings does. */
async function setForm(administrationId: string, formKind: 'bv' | 'eenmanszaak') {
  const res = await patchAdmin(administrationId, { formKind, vatFiling: 'returns' });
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
    december31Ended: boolean;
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

/** What a save says the owner saw besides the legal form: the books' currency and the fiscal year's first day. */
const seen = (fiscalYear: number) => ({ expectedCurrency: 'EUR', expectedFrom: `${fiscalYear}-01-01` });

const save = (body: Record<string, unknown>, who = owner) =>
  call(
    'POST',
    '/year-end',
    { administrationId: holding, expectedFormKind: 'bv', ...seen(Number(body.fiscalYear)), ...body },
    who,
  );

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
    // The right version, but the questions of another legal form than the business has now: stale as well.
    const otherForm = await save({
      fiscalYear: 2026,
      answers: { dgaSalary: 100 },
      expectedVersion: 2,
      expectedFormKind: 'eenmanszaak',
    });
    expect(otherForm.statusCode, otherForm.body).toBe(409);
    expect(otherForm.json().error.details).toMatchObject({
      code: 'stale',
      current: { version: 2, formKind: 'bv' },
    });
    const unknown = await save({ fiscalYear: 2026, answers: { cat: true }, expectedVersion: 2 });
    expect(unknown.statusCode).toBe(400);
    const [now] = await list(holding);
    expect(now?.version).toBe(2);
  });

  it('refuses a save under a currency or fiscal year changed in Settings since it was read, as stale', async () => {
    // Nothing booked and nothing saved yet, so Settings lets both change while the owner is typing.
    const id = (
      await call('POST', '/administrations', { ...ADMINISTRATION, name: 'Unsaved', startDate: '2026-01-01' })
    ).json().administration.id as string;
    const typed = {
      administrationId: id,
      fiscalYear: 2026,
      answers: { dgaSalary: 5_800_000 },
      expectedVersion: 0,
      expectedFormKind: 'bv',
      ...seen(2026),
    };
    expect((await patchAdmin(id, { baseCurrency: 'JPY' })).statusCode).toBe(200);
    const otherMoney = await call('POST', '/year-end', typed);
    expect(otherMoney.statusCode, otherMoney.body).toBe(409);
    expect(otherMoney.json().error.details).toMatchObject({
      code: 'stale',
      current: { version: 0, currency: 'JPY' },
    });
    expect((await patchAdmin(id, { baseCurrency: 'EUR', fiscalYearStartMonth: 2 })).statusCode).toBe(200);
    const otherYear = await call('POST', '/year-end', typed);
    expect(otherYear.statusCode, otherYear.body).toBe(409);
    expect(otherYear.json().error.details).toMatchObject({
      code: 'stale',
      current: { version: 0, from: '2026-02-01' },
    });
    // Saved knowingly, as the checklist is now.
    const again = await call('POST', '/year-end', { ...typed, expectedFrom: '2026-02-01' });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().checklist).toMatchObject({ version: 1, currency: 'EUR', from: '2026-02-01' });
  });

  it('answers a save under a fiscal year moved past its opening day as stale, with the checklist as it is now', async () => {
    const id = (
      await call('POST', '/administrations', {
        ...ADMINISTRATION,
        name: 'Moved year',
        startDate: '2026-01-01',
      })
    ).json().administration.id as string;
    const typed = {
      administrationId: id,
      fiscalYear: 2026,
      answers: { note: 'Moved office in May' },
      expectedVersion: 0,
      expectedFormKind: 'bv',
      ...seen(2026),
    };
    // From July, the year named 2026 runs to June 2027 and its questions open in April 2027: not yet.
    expect((await patchAdmin(id, { fiscalYearStartMonth: 7 })).statusCode).toBe(200);
    const moved = await call('POST', '/year-end', typed);
    expect(moved.statusCode, moved.body).toBe(409);
    expect(moved.json().error.details).toMatchObject({
      code: 'stale',
      current: { version: 0, from: '2026-07-01', to: '2027-06-30', opensOn: '2027-04-01' },
    });
    // Saved with the year as it is now, it is refused for the day it opens.
    const early = await call('POST', '/year-end', { ...typed, expectedFrom: '2026-07-01' });
    expect(early.statusCode, early.body).toBe(400);
    expect(early.json().error.message).toContain('2027-04-01');
  });

  it('refuses a dividend day outside the checklist’s fiscal year', async () => {
    const [now] = await list(holding);
    const dividendOn = (dividendDate: string) =>
      save({
        fiscalYear: 2026,
        answers: { dividend: true, dividendDate },
        expectedVersion: now?.version,
      });
    // Outside the year, and a day no calendar has inside it.
    for (const wrong of ['2027-01-15', '2025-12-31', '2026-02-30']) {
      const refused = await dividendOn(wrong);
      expect(refused.statusCode, refused.body).toBe(400);
      expect(refused.json().error.message).toContain('2026-12-31');
    }
    expect((await list(holding))[0]?.version).toBe(now?.version);
    // A day left under a *No* isn't kept, so it isn't checked: the save goes through without it.
    const other = (
      await call('POST', '/administrations', { ...ADMINISTRATION, name: 'Dividend', startDate: '2026-01-01' })
    ).json().administration.id as string;
    const no = await call('POST', '/year-end', {
      administrationId: other,
      fiscalYear: 2026,
      answers: { dividend: false, dividendDate: '2027-01-15' },
      expectedVersion: 0,
      expectedFormKind: 'bv',
      ...seen(2026),
    });
    expect(no.statusCode, no.body).toBe(200);
    expect(no.json().checklist.answers.dividend).toBe(false);
    expect(no.json().checklist.answers).not.toHaveProperty('dividendDate');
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
      body: {
        administrationId: holding,
        fiscalYear: 2026,
        answers: { car: 'none' },
        expectedVersion: 99,
        expectedFormKind: 'bv',
        ...seen(2026),
      },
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
        {
          administrationId: holding,
          fiscalYear: 2026,
          answers: { car: 'none' },
          expectedVersion: 2,
          expectedFormKind: 'bv',
          ...seen(2026),
        },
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
    // In October, before November's draw: March's €25,000 and its reversal in April count nowhere, so the most owed is
    // the €10,000 the year started with, below the interest threshold.
    at('2026-10-15T10:00:00Z');
    try {
      const [october] = await list(ventures);
      expect(october?.fiscalYear).toBe(2026);
      expect(october?.currentAccount).toMatchObject({
        balance: 1_000_000,
        largestOwedByYou: 1_000_000,
        largestOwedToYou: 0,
      });
      expect(october?.notes).toEqual([]);
    } finally {
      onToday();
    }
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
        expectedFormKind: 'bv',
        ...seen(2025),
      });
      expect(handed.statusCode, handed.body).toBe(200);
      expect(await years()).toEqual({ reports: [2026], todo: [2026] });
    } finally {
      onToday();
    }
  });

  it('keeps answers outside the legal form untouched in the database across a form switch', async () => {
    const saveStudio = (
      answers: Record<string, unknown>,
      expectedVersion: number,
      expectedFormKind: 'bv' | 'eenmanszaak' = 'bv',
    ) =>
      call('POST', '/year-end', {
        administrationId: studio,
        fiscalYear: 2026,
        answers,
        expectedVersion,
        expectedFormKind,
        ...seen(2026),
      });
    const stored = async () => {
      const [row] = await t.services.db
        .select({ answers: financeYearEnds.answers })
        .from(financeYearEnds)
        .where(and(eq(financeYearEnds.adminId, studio), eq(financeYearEnds.fiscalYear, 2026)));
      return row?.answers;
    };
    expect((await saveStudio({ hours: 1_400, car: 'none' }, 0, 'eenmanszaak')).statusCode).toBe(200);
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

  it('lets a BV without a current-account account give its 31 December figure once that day has ended', async () => {
    await setForm(unconfirmed, 'bv');
    const [open] = await list(unconfirmed);
    expect(open?.topics).toContain('current_account');
    expect(open?.currentAccount).toBeNull();
    const give = (answers: Record<string, unknown>, expectedVersion: number) =>
      call('POST', '/year-end', {
        administrationId: unconfirmed,
        fiscalYear: 2026,
        answers,
        expectedVersion,
        expectedFormKind: 'bv',
        ...seen(2026),
      });
    // In November there is no 31 December figure yet: the screen doesn't ask it, a save is refused, and the CSV has no
    // row for it.
    expect(open?.december31Ended).toBe(false);
    const early = await give({ currentAccountEnd: 'owner_owes', currentAccountEndAmount: 60_000_000 }, 0);
    expect(early.statusCode, early.body).toBe(400);
    expect(early.json().error.message).toContain('31 December');
    expect((await give({ currentAccountEndAmount: 60_000_000 }, 0)).statusCode).toBe(400);
    // 2026's rows: last year's 31 December has passed, so 2025 has the question.
    const before = await csvRows(unconfirmed, '2026-01-01', '2026-12-31');
    const of = (rows: string[], year: number) => rows.filter((r) => r.includes(`,${year},`));
    expect(of(before, 2026).length).toBeGreaterThan(0);
    expect(of(before, 2026).some((r) => r.includes('as you gave it'))).toBe(false);
    expect(of(before, 2025).some((r) => r.includes('as you gave it'))).toBe(true);
    at('2027-01-02T10:00:00Z');
    try {
      const [ended] = await list(unconfirmed);
      expect(ended?.december31Ended).toBe(true);
      const typed = await give({ currentAccountEnd: 'owner_owes', currentAccountEndAmount: 60_000_000 }, 0);
      expect(typed.statusCode, typed.body).toBe(200);
      expect(typed.json().checklist.answers).toMatchObject({ currentAccountEndAmount: 60_000_000 });
      expect(typed.json().checklist.notes.map((n: { code: string }) => n.code)).toEqual([
        'current_account_limit',
        'current_account_interest',
      ]);
      const rows = await csvRows(unconfirmed, '2026-01-01', '2026-12-31');
      expect(rows.some((r) => r.includes('600000.00') && r.includes('you owe the BV'))).toBe(true);
    } finally {
      onToday();
    }
  });

  it('gives no balance for a 31 December before the books start, and asks the owner’s own figure instead', async () => {
    // A July fiscal year whose books start in February 2027: 2026–27's checklist opens in April, and its 31 December
    // comes before the books.
    at('2027-04-15T10:00:00Z');
    try {
      const late = (
        await call('POST', '/administrations', {
          ...ADMINISTRATION,
          name: 'Late books',
          fiscalYearStartMonth: 7,
          startDate: '2027-02-01',
        })
      ).json().administration.id as string;
      await currentAccount('2027-03-01', 2_000_000, late);
      const [open] = await list(late);
      expect(open?.fiscalYear).toBe(2026);
      // The most owed comes from the days the books cover; 31 December has no figure, not even zero.
      expect(open?.currentAccount).toMatchObject({ final: true, balance: null, largestOwedByYou: 2_000_000 });
      expect(open?.notes.map((n) => n.code)).toEqual(['current_account_interest']);
      const of = (rows: string[]) => ({
        books: rows.some((r) => r.includes('Current account on 2026-12-31 (above')),
        typed: rows.find((r) => r.includes('as you gave it')),
        most: rows.some((r) => r.includes('20000.00')),
      });
      const before = of(await csvRows(late, '2026-07-01', '2027-06-30'));
      expect(before).toMatchObject({ books: false, most: true });
      expect(before.typed).toBeDefined();
      const typed = await call('POST', '/year-end', {
        administrationId: late,
        fiscalYear: 2026,
        answers: { currentAccountEnd: 'owner_owes', currentAccountEndAmount: 60_000_000 },
        expectedVersion: 0,
        expectedFormKind: 'bv',
        expectedCurrency: 'EUR',
        expectedFrom: '2026-07-01',
      });
      expect(typed.statusCode, typed.body).toBe(200);
      expect(typed.json().checklist.notes.map((n: { code: string }) => n.code)).toEqual([
        'current_account_limit',
        'current_account_interest',
      ]);
      expect(of(await csvRows(late, '2026-07-01', '2027-06-30')).typed).toContain('600000.00');
    } finally {
      onToday();
    }
  });

  it('asks in To do only once the year is over, while Reports shows it from its last quarter', async () => {
    const todoYears = async () =>
      (await call('GET', `/todo?administrationId=${holding}`))
        .json()
        .yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear);
    // 2026 is still running on 15 November: Reports has it, To do only 2025.
    expect((await list(holding)).map((c) => c.fiscalYear)).toEqual([2026, 2025]);
    expect(await todoYears()).toEqual([2025]);
    try {
      // Its last day is still 2026's; the next day it is asked for, with what is answered so far.
      at('2026-12-31T22:30:00Z');
      expect(await todoYears()).toEqual([2025]);
      at('2026-12-31T23:30:00Z');
      const todo = await call('GET', `/todo?administrationId=${holding}`);
      expect(todo.json().yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear)).toEqual([2026, 2025]);
      expect(todo.json().yearEnd[0]).toMatchObject({ answered: 2, total: 6 });
    } finally {
      onToday();
    }
  });

  it('leaves To do once handed to the accountant, and Reports still shows it for its period', async () => {
    const todo = await call('GET', `/todo?administrationId=${holding}`);
    expect(todo.statusCode, todo.body).toBe(200);
    expect(todo.json().yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear)).toEqual([2025]);

    const handed = await save({
      fiscalYear: 2025,
      answers: { dividend: false },
      handedOver: true,
      expectedVersion: 0,
    });
    expect(handed.statusCode, handed.body).toBe(200);
    expect(handed.json().checklist.handedOverAt?.slice(0, 10)).toBe(TODAY);

    const after = await call('GET', `/todo?administrationId=${holding}`);
    expect(after.json().yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear)).toEqual([]);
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
    const from = await financeTodo(
      t.services.db,
      TEST_BURROW_ID,
      query,
      FINANCE_YEAR_END_MINOR,
      true,
      '2027-01-01',
    );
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

  it('keeps a year with saved answers on To do and Reports, however long before the business came in', async () => {
    // Added in November 2026 with books from 2022: To do starts with last year, Reports reaches 2023 by its period.
    const archive = (
      await call('POST', '/administrations', { ...ADMINISTRATION, name: 'Archive', startDate: '2022-01-01' })
    ).json().administration.id as string;
    const years = async () => ({
      reports: (await list(archive)).map((c) => c.fiscalYear),
      todo: (await call('GET', `/todo?administrationId=${archive}`))
        .json()
        .yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear),
    });
    expect(await years()).toEqual({ reports: [2026, 2025], todo: [2025] });
    expect((await list(archive, '&from=2023-01-01&to=2023-12-31')).map((c) => c.fiscalYear)).toContain(2023);
    const saved = await call('POST', '/year-end', {
      administrationId: archive,
      fiscalYear: 2023,
      answers: { car: 'none' },
      expectedVersion: 0,
      expectedFormKind: 'bv',
      ...seen(2023),
    });
    expect(saved.statusCode, saved.body).toBe(200);
    // Started, not handed over: it stays whatever period Reports shows, and on To do.
    expect(await years()).toEqual({ reports: [2026, 2025, 2023], todo: [2025, 2023] });
    const handed = await call('POST', '/year-end', {
      administrationId: archive,
      fiscalYear: 2023,
      answers: {},
      handedOver: true,
      expectedVersion: 1,
      expectedFormKind: 'bv',
      ...seen(2023),
    });
    expect(handed.statusCode, handed.body).toBe(200);
    expect(await years()).toEqual({ reports: [2026, 2025], todo: [2025] });
  });

  it('keeps an old year open only with answers or a handover: an empty save or cleared answers pin nothing', async () => {
    const id = (
      await call('POST', '/administrations', {
        ...ADMINISTRATION,
        name: 'Old books',
        startDate: '2022-01-01',
      })
    ).json().administration.id as string;
    const years = async () => ({
      reports: (await list(id)).map((c) => c.fiscalYear),
      todo: (await call('GET', `/todo?administrationId=${id}`))
        .json()
        .yearEnd.map((r: { fiscalYear: number }) => r.fiscalYear),
    });
    const save2023 = (answers: Record<string, unknown>, expectedVersion: number) =>
      call('POST', '/year-end', {
        administrationId: id,
        fiscalYear: 2023,
        answers,
        expectedVersion,
        expectedFormKind: 'bv',
        ...seen(2023),
      });
    const usual = { reports: [2026, 2025], todo: [2025] };
    expect((await save2023({}, 0)).statusCode).toBe(200);
    expect(await years()).toEqual(usual);
    expect((await save2023({ car: 'none' }, 1)).statusCode).toBe(200);
    expect(await years()).toEqual({ reports: [2026, 2025, 2023], todo: [2025, 2023] });
    expect((await save2023({ car: null }, 2)).statusCode).toBe(200);
    expect(await years()).toEqual(usual);
    // Settings counts the same way: nothing is saved, so the currency can still change.
    expect((await patchAdmin(id, { baseCurrency: 'USD' })).statusCode).toBe(200);
  });

  it('counts the day a business came in on the box’s day, not UTC’s', async () => {
    // Half past midnight on 1 January 2027 in Amsterdam, still 31 December in UTC: last year is 2026, not 2025.
    at('2026-12-31T23:30:00Z');
    let late = '';
    try {
      late = (await call('POST', '/administrations', { ...ADMINISTRATION, name: 'New Year' })).json()
        .administration.id;
    } finally {
      onToday();
    }
    at('2027-01-02T10:00:00Z');
    try {
      expect((await list(late)).map((c) => c.fiscalYear)).toEqual([2026]);
    } finally {
      onToday();
    }
  });

  it('counts an opening balance before anything else posted on its day', async () => {
    // A €25,000 repayment booked on the first day, and the opening balance it repays imported afterwards.
    const opened = (
      await call('POST', '/administrations', { ...ADMINISTRATION, name: 'Opened', startDate: '2026-01-01' })
    ).json().administration.id as string;
    await currentAccount('2026-01-01', -2_500_000, opened);
    const posted = await t.commit(IDS.mara, postOpening, {
      adminId: opened,
      entryDate: '2026-01-01',
      lines: [line('0700', 2_500_000, 0), line('0999', 0, 2_500_000)],
    });
    expect(posted.status).toBe('ok');
    const [now] = await list(opened);
    expect(now?.currentAccount).toMatchObject({
      balance: 0,
      largestOwedByYou: 2_500_000,
      largestOwedToYou: 0,
    });
  });

  it('keeps the years and currency saved answers belong to: Settings refuses to move them, saying why', async () => {
    // Studio has nothing booked, only its saved checklist for 2026.
    for (const changes of [
      { fiscalYearStartMonth: 7 },
      { baseCurrency: 'USD' },
      { startDate: '2027-01-01' },
    ]) {
      const refused = await patchAdmin(studio, changes);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().error.details).toMatchObject({
        code: 'in_use',
        reason: 'year_end_saved',
        field: Object.keys(changes)[0],
        // Named, with the salary Studio keeps from its days as a BV (an earlier test).
        fiscalYears: [2026],
        otherForm: true,
      });
    }
    // An earlier first day leaves the saved year where it is.
    const earlier = await patchAdmin(studio, { startDate: '2026-01-01' });
    expect(earlier.statusCode, earlier.body).toBe(200);
    const back = await patchAdmin(studio, { startDate: '2026-02-01' });
    expect(back.statusCode, back.body).toBe(200);
    // A business without saved answers changes as before.
    const fresh = (
      await call('POST', '/administrations', { ...ADMINISTRATION, name: 'Fresh', startDate: '2026-01-01' })
    ).json().administration.id as string;
    expect((await patchAdmin(fresh, { fiscalYearStartMonth: 7 })).statusCode).toBe(200);
  });

  it('names answers from an earlier legal form, in Reports and in Settings’ refusal, and lets the owner clear them', async () => {
    const id = (
      await call('POST', '/administrations', { ...ADMINISTRATION, name: 'Formerly', startDate: '2026-01-01' })
    ).json().administration.id as string;
    const typed = {
      administrationId: id,
      fiscalYear: 2026,
      expectedFormKind: 'bv',
      ...seen(2026),
    };
    expect(
      (await call('POST', '/year-end', { ...typed, answers: { dgaSalary: 100 }, expectedVersion: 0 }))
        .statusCode,
    ).toBe(200);
    await setForm(id, 'eenmanszaak');
    // The eenmanszaak's checklist names the salary kept from the BV; Settings names the year and where it came from.
    const [now] = await list(id);
    expect(now?.answers).toEqual({});
    expect(now).toMatchObject({ otherFormTopics: ['dga_salary'] });
    const refused = await patchAdmin(id, { baseCurrency: 'USD' });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error.details).toMatchObject({
      reason: 'year_end_saved',
      fiscalYears: [2026],
      otherForm: true,
    });
    // Cleared from Reports: nothing is saved any more, so the currency can change.
    const cleared = await call('POST', '/year-end', {
      ...typed,
      expectedFormKind: 'eenmanszaak',
      answers: {},
      clearOtherForms: true,
      expectedVersion: 1,
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json().checklist).not.toHaveProperty('otherFormTopics');
    const [row] = await t.services.db
      .select({ answers: financeYearEnds.answers })
      .from(financeYearEnds)
      .where(and(eq(financeYearEnds.adminId, id), eq(financeYearEnds.fiscalYear, 2026)));
    expect(row?.answers).toEqual({});
    expect((await patchAdmin(id, { baseCurrency: 'USD' })).statusCode).toBe(200);
  });

  it('puts the checklist rows in the accountant’s CSV only for an app that shows the checklist', async () => {
    const [mara] = await t.services.db
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, IDS.mara));
    const [account] = await t.services.db
      .select()
      .from(authAccounts)
      .where(eq(authAccounts.id, mara?.accountId ?? ''));
    const def = ROUTES.find((r) => r.endpoint.id === 'finance.exportsCsv');
    if (!def) throw new Error('missing route finance.exportsCsv');
    const csvAt = async (minor: number) => {
      const out = await runApiHandler(
        t.services,
        def,
        'finance.exportsCsv',
        account ?? null,
        {
          params: { burrow: 'burrow-hq' },
          query: { administrationId: holding, report: 'accountant', from: '2026-01-01', to: '2026-12-31' },
        },
        minor,
      );
      return String(out.body)
        .split('\r\n')
        .filter((r) => r.startsWith('year end,'));
    };
    expect((await csvAt(FINANCE_YEAR_END_MINOR)).length).toBeGreaterThan(0);
    expect(await csvAt(FINANCE_YEAR_END_MINOR - 1)).toEqual([]);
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
