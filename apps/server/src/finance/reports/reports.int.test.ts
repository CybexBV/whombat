/**
 * Finance's reports (docs/architecture/finance.md) over a made-up first quarter posted through proposals: the VAT
 * return per rubric as worked out by hand (cents added up, what is owed rounded down and what is claimed back rounded
 * up), the trial balance and an account's ledger with its running balance, and a new year starting its result
 * accounts at zero. The comparison with the accountant's figures keeps each difference until it is explained, opens
 * it again when an amount changes and drops an open one that went away, and leaves a figure the accountant's leave out
 * not compared, never matched. The accountant's return can be typed in, and
 * every report comes out as CSV. Only the owner gets in, and events carry no amounts. Needs Postgres: reports add up
 * journal lines in SQL, and differences are rows kept through the commit pipeline.
 */
import { newId, type ProposalLine } from '@whombat/core';
import { and, eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addTestMember } from '../../channels/testing';
import { events, financeDifferences, financeReferenceBalances } from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { storeDraftProposal } from '../booking/drafts';
import { approveAndPost } from '../ledger/approve';
import { financeCommand } from '../module';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let others: string[] = [];
let admin = '';

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

function line(
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine {
  return {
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
    ...extra,
  };
}

/** Makes a proposal and approves it; the entry's id. */
async function post(entryDate: string, lines: ProposalLine[], kind = 'memorial'): Promise<string> {
  const made = await call('POST', '/proposals', {
    administrationId: admin,
    kind,
    entryDate,
    description: 'Test',
    lines,
  });
  expect(made.statusCode, made.body).toBeLessThan(300);
  const id = made.json().proposal.id as string;
  const posted = await call('POST', `/proposals/${id}/approve`, {
    expectedVersion: 1,
    idempotencyKey: `approve-${id}`,
  });
  expect(posted.statusCode, posted.body).toBe(200);
  return posted.json().entry.id as string;
}

const vat = (code: ProposalLine['vatCode'], base: number) => ({ vatCode: code, vatBase: base });

/**
 * Posts an entry labelled an opening balance (only for this test): as an import does when `imported`, else as one
 * posted by hand before such labels were refused.
 */
const postOpening = financeCommand({
  name: 'test_post_opening',
  schema: z.object({
    adminId: z.string(),
    entryDate: z.string(),
    lines: z.array(z.custom<ProposalLine>()),
    imported: z.boolean(),
  }),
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
        madeBy: input.imported ? 'import' : 'person',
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
        importId: input.imported ? newId('financeImport') : null,
      },
      finance.ownerId,
    );
    return posted.entryId;
  },
});

/** The accountant's return for the first quarter: all as Whombat has it, but 3b €10 lower. */
const THEIR_RETURN = [
  { rubric: '1a', base: 104900, vat: 22000 },
  { rubric: '1b', base: 10000, vat: 900 },
  { rubric: '3b', base: 49000, vat: null },
  { rubric: '4b', base: 30000, vat: 6300 },
  { rubric: '5a', base: null, vat: 29200 },
  { rubric: '5b', base: null, vat: 10600 },
  { rubric: '5c', base: null, vat: 18600 },
  { rubric: '5g', base: null, vat: 18600 },
];

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const member = await addTestMember(t, 'Noor', 'work', IDS.mara);
  const boardAdmin = await addTestMember(t, 'Ada', 'work', IDS.mara);
  await t.services.sql`update principals set member_role = 'admin' where id = ${boardAdmin}`;
  others = [(await sessionFor(t.services, member)).cookie, (await sessionFor(t.services, boardAdmin)).cookie];
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const made = await call('POST', '/administrations', {
    name: 'Holding',
    legalName: 'Voorbeeld Holding B.V.',
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: '12345678',
    vatId: 'NL000099998B57',
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2027-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  admin = made.json().administration.id;

  // The quarter: sales at 21% and 9%, services to an EU business, a purchase at 21% and an EU service bought with
  // the VAT shifted to us, and a last sale with cents.
  await post('2027-01-10', [
    line('1300', 121000, 0),
    line('8000', 0, 100000, vat('nl_high', 100000)),
    line('1500', 0, 21000, vat('nl_high', 100000)),
  ]);
  await post('2027-02-05', [
    line('1300', 10900, 0),
    line('8010', 0, 10000, vat('nl_low', 10000)),
    line('1500', 0, 900, vat('nl_low', 10000)),
  ]);
  await post('2027-02-20', [line('1300', 50000, 0), line('8040', 0, 50000, vat('eu_services', 50000))]);
  await post('2027-03-01', [
    line('4220', 20001, 0, vat('nl_high', 20001)),
    line('1520', 4201, 0, vat('nl_high', 20001)),
    line('1600', 0, 24202),
  ]);
  await post('2027-03-10', [
    line('4600', 30000, 0, vat('eu_services', 30000)),
    line('1520', 6300, 0, vat('eu_services', 30000)),
    line('1530', 0, 6300, vat('eu_services', 30000)),
    line('1600', 0, 30000),
  ]);
  await post('2027-03-20', [
    line('1300', 6049, 0),
    line('8000', 0, 4999, vat('nl_high', 4999)),
    line('1500', 0, 1050, vat('nl_high', 4999)),
  ]);
});

describe('the VAT return', () => {
  it('matches the quarter worked out by hand, with a coverage note on every rubric', async () => {
    const res = await call('GET', `/reports/vat?administrationId=${admin}&period=2027-Q1`);
    expect(res.statusCode, res.body).toBe(200);
    const report = res.json();
    expect(report).toMatchObject({ from: '2027-01-01', to: '2027-03-31', toReview: [], closed: false });
    const by = new Map(report.rubrics.map((r: { rubric: string }) => [r.rubric, r]));
    const figures = (rubric: string) => {
      const r = by.get(rubric) as { base: number; vat: number; baseWhole: number; vatWhole: number };
      return [r.base, r.vat, r.baseWhole, r.vatWhole];
    };
    // Turnover and VAT due round down per rubric; input VAT rounds up; 5a adds the rounded rubrics.
    expect(figures('1a')).toEqual([104999, 22050, 1049, 220]);
    expect(figures('1b')).toEqual([10000, 900, 100, 9]);
    expect(figures('3b')).toEqual([50000, null, 500, null]);
    expect(figures('4b')).toEqual([30000, 6300, 300, 63]);
    expect(figures('5a')).toEqual([null, 29250, null, 292]);
    expect(figures('5b')).toEqual([null, 10501, null, 106]);
    expect(figures('5c')).toEqual([null, 18749, null, 186]);
    expect(figures('5g')).toEqual([null, 18749, null, 186]);
    expect(figures('1e')).toEqual([0, null, 0, null]);
    for (const r of report.rubrics) expect(['computed', 'partial', 'not_covered']).toContain(r.coverage);
    expect(by.get('1a')).toMatchObject({ coverage: 'computed' });
    expect(by.get('3c')).toMatchObject({ coverage: 'not_covered' });
  });

  it('leaves opening balances and a settlement of the VAT accounts out of the return', async () => {
    // The VAT accounts as the books start them, a sale, and the last quarter settled: what was due and what was paid
    // cleared against each other, the rest to get back from the tax office.
    const opening = await t.commit(IDS.mara, postOpening, {
      adminId: admin,
      entryDate: '2027-07-01',
      lines: [line('1520', 5000, 0), line('1500', 0, 3000), line('0999', 0, 2000)],
      imported: true,
    });
    expect(opening.status).toBe('ok');
    await post('2027-08-10', [
      line('1000', 12100, 0),
      line('8000', 0, 10000, vat('nl_high', 10000)),
      line('1500', 0, 2100, vat('nl_high', 10000)),
    ]);
    const none = { vatCode: 'none' as const };
    await post('2027-08-31', [
      line('1500', 3000, 0, none),
      line('1520', 0, 5000, none),
      line('1540', 2000, 0),
    ]);
    const report = (await call('GET', `/reports/vat?administrationId=${admin}&period=2027-Q3`)).json();
    expect(report.toReview).toEqual([]);
    const by = new Map(report.rubrics.map((r: { rubric: string }) => [r.rubric, r]));
    expect(by.get('1a')).toMatchObject({ base: 10000, vat: 2100 });
    expect(by.get('5b')).toMatchObject({ vat: 0 });
    expect(by.get('5g')).toMatchObject({ vat: 2100 });
  });

  it('counts an entry merely called an opening balance like any other, and makes none by hand', async () => {
    const made = await call('POST', '/proposals', {
      administrationId: admin,
      kind: 'opening',
      entryDate: '2027-10-01',
      description: 'Test',
      lines: [line('1520', 5000, 0), line('0999', 0, 5000)],
    });
    expect(made.statusCode).toBe(400);
    // One from before, posted under the label by no import, is a sale like any other.
    const labelled = await t.commit(IDS.mara, postOpening, {
      adminId: admin,
      entryDate: '2027-10-01',
      lines: [
        line('1000', 12100, 0),
        line('8000', 0, 10000, vat('nl_high', 10000)),
        line('1500', 0, 2100, vat('nl_high', 10000)),
      ],
      imported: false,
    });
    expect(labelled.status).toBe('ok');
    const report = (await call('GET', `/reports/vat?administrationId=${admin}&period=2027-Q4`)).json();
    const by = new Map(report.rubrics.map((r: { rubric: string }) => [r.rubric, r]));
    expect(by.get('1a')).toMatchObject({ base: 10000, vat: 2100 });
  });

  it('lists turnover without a VAT code to review, with the entry it is in', async () => {
    const entryId = await post('2027-04-05', [line('1000', 500, 0), line('8900', 0, 500)]);
    const report = (await call('GET', `/reports/vat?administrationId=${admin}&period=2027-Q2`)).json();
    expect(report.toReview).toEqual([{ lineId: expect.any(String), entryId, reason: 'no_code' }]);
  });
});

describe('a VAT return with more lines to review than one page', () => {
  it('counts every one, gives the rest a page further on and puts them all in its file', async () => {
    // 501 lines of turnover without a VAT code in the fourth quarter, in two entries.
    const turnover = (n: number) => Array.from({ length: n }, () => line('8900', 0, 100));
    const firstEntry = await post('2027-10-05', [line('1000', 25100, 0), ...turnover(251)]);
    const secondEntry = await post('2027-11-05', [line('1000', 25000, 0), ...turnover(250)]);
    const vatPage = async (cursor?: string) => {
      const res = await call(
        'GET',
        `/reports/vat?administrationId=${admin}&period=2027-Q4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const first = await vatPage();
    expect(first.toReviewCount).toBe(501);
    expect(first.toReview).toHaveLength(500);
    expect(first.toReviewNext).toBeTruthy();
    const rest = await vatPage(first.toReviewNext);
    expect(rest.toReviewCount).toBe(501);
    expect(rest.toReview).toEqual([{ lineId: expect.any(String), entryId: secondEntry, reason: 'no_code' }]);
    expect(rest.toReviewNext).toBeNull();
    // The figures are the return's on every page.
    expect(rest.rubrics).toEqual(first.rubrics);
    const ids = new Set([...first.toReview, ...rest.toReview].map((r: { lineId: string }) => r.lineId));
    expect(ids.size).toBe(501);
    expect(first.toReview[0].entryId).toBe(firstEntry);

    const file = await call('GET', `/exports/csv?administrationId=${admin}&report=vat&period=2027-Q4`);
    expect(file.statusCode, file.body).toBe(200);
    const reviewed = file.body
      .trim()
      .split(/\r?\n/)
      .filter((r) => r.startsWith('to review,'));
    expect(reviewed).toHaveLength(501);
  });
});

describe('balances', () => {
  it('gives a trial balance that balances, and an account’s ledger with its running balance', async () => {
    const tb = await call(
      'GET',
      `/reports/trial-balance?administrationId=${admin}&from=2027-01-01&to=2027-03-31`,
    );
    expect(tb.statusCode, tb.body).toBe(200);
    const { rows, totals } = tb.json();
    expect(totals.debit).toBe(totals.credit);
    const closing = (code: string) => rows.find((r: { code: string }) => r.code === code)?.closing;
    expect(closing('1300')).toBe(187949);
    expect(closing('8000')).toBe(-104999);
    expect(closing('1520')).toBe(10501);

    const page = (cursor?: string) =>
      call(
        'GET',
        `/reports/ledger?administrationId=${admin}&accountCode=1300&from=2027-01-01&to=2027-03-31&limit=2${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
        }`,
      );
    const first = (await page()).json();
    expect(first).toMatchObject({ account: { code: '1300' }, opening: 0 });
    expect(first.rows.map((r: { balance: number }) => r.balance)).toEqual([121000, 131900]);
    expect(first.nextCursor).toBeTruthy();
    const second = (await page(first.nextCursor)).json();
    expect(second.rows.map((r: { balance: number }) => r.balance)).toEqual([181900, 187949]);
    expect(second.nextCursor).toBeNull();
    const later = await call(
      'GET',
      `/reports/ledger?administrationId=${admin}&accountCode=1300&from=2027-03-01&to=2027-03-31`,
    );
    expect(later.json()).toMatchObject({ opening: 181900, rows: [{ debit: 6049, balance: 187949 }] });
  });

  it('reaches every line of an account past one page, each with the entry it came from', async () => {
    // 201 movements on the cash account in July, in two entries: a page boundary falls inside the first.
    const cash = (n: number) => Array.from({ length: n }, () => line('1000', 100, 0));
    const firstEntry = await post('2027-07-01', [...cash(150), line('1600', 0, 15000)]);
    const secondEntry = await post('2027-07-02', [...cash(51), line('1600', 0, 5100)]);
    const ledger = (cursor?: string) =>
      call(
        'GET',
        `/reports/ledger?administrationId=${admin}&accountCode=1000&from=2027-07-01&to=2027-07-31&limit=200${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
        }`,
      );
    const first = (await ledger()).json();
    expect(first.rows).toHaveLength(200);
    expect(first.nextCursor).toBeTruthy();
    const rest = (await ledger(first.nextCursor)).json();
    expect(rest.rows).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    // What came before July (an earlier test's cash) is the opening; the last line's balance adds all 201 to it.
    expect(rest.rows[0]).toMatchObject({ entryId: secondEntry, balance: first.opening + 20100 });
    const ids = new Set([...first.rows, ...rest.rows].map((r: { lineId: string }) => r.lineId));
    expect(ids.size).toBe(201);
    expect(first.rows[0]).toMatchObject({ entryId: firstEntry, entryNumber: expect.any(Number) });
  });

  it('starts a new year’s result accounts at zero, last year’s result in retained earnings', async () => {
    const year = (
      await call('GET', `/reports/trial-balance?administrationId=${admin}&from=2027-01-01&to=2027-12-31`)
    ).json();
    const result = year.rows
      .filter((r: { type: string }) => r.type === 'revenue' || r.type === 'expense')
      .reduce((sum: number, r: { closing: number }) => sum + r.closing, 0);
    expect(result).not.toBe(0);
    const next = (
      await call('GET', `/reports/trial-balance?administrationId=${admin}&from=2028-01-01&to=2028-01-31`)
    ).json();
    const codes = next.rows.map((r: { code: string }) => r.code);
    expect(codes).not.toContain('8000');
    expect(next.rows.find((r: { code: string }) => r.code === '0550')).toMatchObject({ opening: result });
    expect(next.rows.find((r: { code: string }) => r.code === '1300')).toMatchObject({ opening: 187949 });
  });
});

describe('a trial balance it won’t give', () => {
  /** A business of its own with a bare chart: what a chart imported without roles looks like. */
  async function bareBusiness(name: string): Promise<string> {
    const made = await call('POST', '/administrations', {
      name,
      legalName: `${name} B.V.`,
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: null,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
      chart: 'empty',
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().administration.id as string;
    const chart = await call('PUT', `/administrations/${id}/accounts`, {
      expectedVersion: made.json().administration.version,
      accounts: [
        { code: '1000', name: 'Kas', type: 'asset' },
        { code: '0500', name: 'Kapitaal', type: 'equity' },
        { code: '8900', name: 'Opbrengsten', type: 'revenue' },
      ],
    });
    expect(chart.statusCode, chart.body).toBe(200);
    return id;
  }

  async function postTo(administrationId: string, entryDate: string, lines: ProposalLine[]) {
    const made = await call('POST', '/proposals', {
      administrationId,
      kind: 'memorial',
      entryDate,
      description: 'Test',
      lines,
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const id = made.json().proposal.id as string;
    const posted = await call('POST', `/proposals/${id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `approve-${id}`,
    });
    expect(posted.statusCode, posted.body).toBe(200);
  }

  const trial = (id: string, from: string, to: string) =>
    call('GET', `/reports/trial-balance?administrationId=${id}&from=${from}&to=${to}`);

  it('refuses a span across the start of a fiscal year', async () => {
    const res = await trial(admin, '2027-07-01', '2028-06-30');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('bad_request');
  });

  it('refuses while earlier years’ result has no retained earnings account, and gives it there once it has', async () => {
    const id = await bareBusiness('Bare');
    await postTo(id, '2027-05-01', [line('1000', 10000, 0), line('8900', 0, 10000)]);
    expect((await trial(id, '2027-01-01', '2027-12-31')).statusCode).toBe(200);
    const refused = await trial(id, '2028-01-01', '2028-12-31');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details.code).toBe('no_retained_earnings');
    const version = (await call('GET', `/administrations/${id}/accounts?limit=1`)).json()
      .administrationVersion;
    const role = await call('PUT', `/administrations/${id}/accounts`, {
      expectedVersion: version,
      accounts: [{ code: '0500', name: 'Kapitaal', type: 'equity', role: 'retained_earnings' }],
    });
    expect(role.statusCode, role.body).toBe(200);
    const given = await trial(id, '2028-01-01', '2028-12-31');
    expect(given.statusCode, given.body).toBe(200);
    expect(given.json().rows.find((r: { code: string }) => r.code === '0500')).toMatchObject({
      opening: -10000,
    });
  });

  it('refuses sums past what a number holds to the cent, rather than round them', async () => {
    const id = await bareBusiness('Big');
    // Each entry is exact on its own; together the cash account's debits pass 2^53 cents.
    for (const day of ['2027-02-01', '2027-02-02'])
      await postTo(id, day, [line('1000', 5_000_000_000_000_001, 0), line('0500', 0, 5_000_000_000_000_001)]);
    const res = await trial(id, '2027-01-01', '2027-12-31');
    expect(res.statusCode).toBe(413);
    expect(res.json().error.details.code).toBe('too_large');
  });

  it('refuses a VAT return past what a number holds to the cent, rather than fail', async () => {
    const id = await bareBusiness('Bigger');
    for (const day of ['2027-02-01', '2027-02-02'])
      await postTo(id, day, [
        line('1000', 5_000_000_000_000_001, 0),
        line('8900', 0, 5_000_000_000_000_001, vat('nl_zero', 5_000_000_000_000_001)),
      ]);
    const res = await call('GET', `/reports/vat?administrationId=${id}&period=2027-Q1`);
    expect(res.statusCode).toBe(413);
    expect(res.json().error.details.code).toBe('too_large');
  });
});

describe('books kept in another currency', () => {
  it('refuses the VAT return, the comparison and their exports, which are in euros', async () => {
    const made = await call('POST', '/administrations', {
      name: 'Dollars',
      legalName: 'Example Trading B.V.',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: null,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'USD',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().administration.id as string;
    for (const path of [
      `/reports/vat?administrationId=${id}&period=2027-Q1`,
      `/reports/comparison?administrationId=${id}&period=2027-Q1`,
      `/exports/csv?administrationId=${id}&report=vat&period=2027-Q1`,
      `/exports/csv?administrationId=${id}&report=comparison&period=2027-Q1`,
    ]) {
      const res = await call('GET', path);
      expect(res.statusCode, path).toBe(409);
      expect(res.json().error.details.code, path).toBe('vat_not_eur');
    }
    // The trial balance has no currency of its own to keep to.
    const trial = await call(
      'GET',
      `/reports/trial-balance?administrationId=${id}&from=2027-01-01&to=2027-03-31`,
    );
    expect(trial.statusCode, trial.body).toBe(200);
  });
});

describe('the comparison with the accountant', () => {
  const differences = () =>
    t.services.db
      .select()
      .from(financeDifferences)
      .where(and(eq(financeDifferences.adminId, admin), eq(financeDifferences.periodKey, '2027-Q1')));
  const compare = async (scope?: string) => {
    const res = await call(
      'GET',
      `/reports/comparison?administrationId=${admin}&period=2027-Q1${scope ? `&scope=${scope}` : ''}`,
    );
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
      hasReference: { balances: boolean; vat: boolean };
      vatToReview?: number;
      rows: {
        scope: string;
        key: string;
        ours: number;
        theirs: number | null;
        status: string;
        differenceId: string | null;
        explanation?: string | null;
        explainedAt?: string | null;
      }[];
    };
  };
  const row = (view: Awaited<ReturnType<typeof compare>>, scope: string, key: string) =>
    view.rows.find((r) => r.scope === scope && r.key === key);

  it('says there is nothing to compare with before the accountant’s figures are in', async () => {
    const view = await compare();
    expect(view.hasReference).toEqual({ balances: false, vat: false });
    // The books' return's lines to review, counted as the VAT report counts them.
    const vat = await call('GET', `/reports/vat?administrationId=${admin}&period=2027-Q1`);
    expect(vat.statusCode, vat.body).toBe(200);
    expect(view.vatToReview).toBe(vat.json().toReviewCount);
    expect(new Set(view.rows.map((r) => r.status))).toEqual(new Set(['no_reference']));
    expect(await differences()).toEqual([]);
  });

  it('takes the accountant’s return as typed, replacing what was there', async () => {
    const first = await call('PUT', '/reference/vat', {
      administrationId: admin,
      period: '2027-Q1',
      rubrics: [{ rubric: '1a', base: 1, vat: 1 }],
    });
    expect(first.statusCode, first.body).toBe(200);
    const set = await call('PUT', '/reference/vat', {
      administrationId: admin,
      period: '2027-Q1',
      rubrics: THEIR_RETURN,
    });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({ administrationId: admin, period: '2027-Q1' });
    expect(set.json().rubrics).toHaveLength(THEIR_RETURN.length);
  });

  it('lists each difference and keeps it until it is explained', async () => {
    // The accountant's balances at the quarter's end: all as Whombat has them, but 4600 €10 lower.
    const balances: [string, number][] = [
      ['1300', 187949],
      ['1500', -22950],
      ['1520', 10501],
      ['1530', -6300],
      ['1600', -54202],
      ['4220', 20001],
      ['4600', 29000],
      ['8000', -104999],
      ['8010', -10000],
      ['8040', -50000],
    ];
    await t.services.db.insert(financeReferenceBalances).values(
      balances.map(([accountCode, balance]) => ({
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        periodEnd: '2027-03-31',
        accountCode,
        balance,
        createdAt: new Date(),
      })),
    );
    const view = await compare();
    expect(view.hasReference).toEqual({ balances: true, vat: true });
    const open = view.rows.filter((r) => r.status === 'open').map((r) => `${r.scope} ${r.key}`);
    expect(open.sort()).toEqual(['account 4600', 'vat_rubric 3b']);
    expect(view.rows.filter((r) => r.status !== 'open').every((r) => r.status === 'same')).toBe(true);
    expect(row(view, 'vat_rubric', '3b')).toMatchObject({ ours: 50000, theirs: 49000 });
    const kept = await differences();
    expect(kept.map((d) => [d.scope, d.key, d.status]).sort()).toEqual([
      ['account', '4600', 'open'],
      ['vat_rubric', '3b', 'open'],
    ]);
    // Reading again changes nothing.
    await compare();
    expect((await differences()).map((d) => d.id).sort()).toEqual(kept.map((d) => d.id).sort());
    const vatOnly = await compare('vat_rubric');
    expect(vatOnly.rows.every((r) => r.scope === 'vat_rubric')).toBe(true);
  });

  it('explains a difference only against the amounts the owner saw', async () => {
    const id = row(await compare(), 'vat_rubric', '3b')?.differenceId as string;
    const stale = await call('POST', `/differences/${id}/explain`, {
      ours: 40000,
      theirs: 49000,
      explanation: 'A credit note the accountant booked later',
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.details).toMatchObject({
      code: 'stale',
      current: { ours: 50000, theirs: 49000 },
    });
    const explained = await call('POST', `/differences/${id}/explain`, {
      ours: 50000,
      theirs: 49000,
      explanation: 'A credit note the accountant booked later',
    });
    expect(explained.statusCode, explained.body).toBe(200);
    expect(explained.json().difference).toMatchObject({ id, status: 'explained' });
    // The row carries the explanation, so the screen shows it beside the figures.
    expect(row(await compare(), 'vat_rubric', '3b')).toMatchObject({
      status: 'explained',
      differenceId: id,
      explanation: 'A credit note the accountant booked later',
    });
    expect(row(await compare(), 'vat_rubric', '3b')?.explainedAt).toEqual(expect.any(String));
  });

  it('opens an explained difference again when an amount changes, and drops one that went away', async () => {
    const id = row(await compare(), 'vat_rubric', '3b')?.differenceId as string;
    await post('2027-03-25', [line('1300', 1000, 0), line('8040', 0, 1000, vat('eu_services', 1000))]);
    const view = await compare();
    expect(row(view, 'vat_rubric', '3b')).toMatchObject({ status: 'open', differenceId: id, ours: 51000 });
    const [again] = (await differences()).filter((d) => d.id === id);
    expect(again).toMatchObject({
      status: 'open',
      ours: 51000,
      explainedAt: null,
      explanation: 'A credit note the accountant booked later',
    });
    // The same posting moved two balances away from the accountant's.
    expect(row(view, 'account', '1300')).toMatchObject({ status: 'open', ours: 188949, theirs: 187949 });
    expect(row(view, 'account', '8040')).toMatchObject({ status: 'open' });

    // The accountant corrects 3b: the open difference has nothing left to explain.
    const corrected = THEIR_RETURN.map((r) => (r.rubric === '3b' ? { ...r, base: 51000 } : r));
    await call('PUT', '/reference/vat', { administrationId: admin, period: '2027-Q1', rubrics: corrected });
    expect(row(await compare(), 'vat_rubric', '3b')).toMatchObject({ status: 'same', differenceId: null });
    expect((await differences()).some((d) => d.id === id)).toBe(false);
  });
});

describe('the comparison of a box’s two columns', () => {
  it('compares a box’s turnover and its VAT each on its own', async () => {
    // The accountant has the same VAT in 1b, and €1 more turnover.
    const rubrics = THEIR_RETURN.map((r) =>
      r.rubric === '3b' ? { ...r, base: 51000 } : r.rubric === '1b' ? { ...r, base: 10100 } : r,
    );
    await call('PUT', '/reference/vat', { administrationId: admin, period: '2027-Q1', rubrics });
    const view = (await call('GET', `/reports/comparison?administrationId=${admin}&period=2027-Q1`)).json();
    const at = (key: string) =>
      view.rows.find((r: { scope: string; key: string }) => r.scope === 'vat_rubric' && r.key === key);
    // The rubric's own key stays with its VAT, so what was explained for it before still applies there.
    expect(at('1b')).toMatchObject({ column: 'vat', status: 'same', ours: 900, theirs: 900 });
    expect(at('1b.base')).toMatchObject({ column: 'base', status: 'open', ours: 10000, theirs: 10100 });
    expect(at('3b')).toMatchObject({ column: 'base', status: 'same' });
    expect(at('3b.base')).toBeUndefined();
    const kept = await t.services.db
      .select({ key: financeDifferences.key })
      .from(financeDifferences)
      .where(and(eq(financeDifferences.adminId, admin), eq(financeDifferences.periodKey, '2027-Q1')));
    expect(kept.map((d) => d.key)).toContain('1b.base');
  });
});

describe('the comparison with a return of the VAT only', () => {
  it('compares the VAT and leaves the turnover the accountant didn’t give alone', async () => {
    const rubrics = THEIR_RETURN.flatMap((r) => (r.vat === null ? [] : [{ ...r, base: null }]));
    const set = await call('PUT', '/reference/vat', { administrationId: admin, period: '2027-Q1', rubrics });
    expect(set.statusCode, set.body).toBe(200);
    const view = (await call('GET', `/reports/comparison?administrationId=${admin}&period=2027-Q1`)).json();
    const vatRows = view.rows.filter((r: { scope: string }) => r.scope === 'vat_rubric');
    const at = (key: string) => vatRows.find((r: { key: string }) => r.key === key);
    expect(at('1b')).toMatchObject({ column: 'vat', theirs: 900 });
    for (const key of ['1a.base', '1b.base', '4b.base', '3b']) expect(at(key)?.theirs ?? null).toBeNull();
    const kept = await t.services.db
      .select({ key: financeDifferences.key })
      .from(financeDifferences)
      .where(and(eq(financeDifferences.adminId, admin), eq(financeDifferences.periodKey, '2027-Q1')));
    expect(kept.filter((d) => d.key.endsWith('.base') || d.key === '3b')).toEqual([]);
  });
});

describe('the comparison of a sale with a return of the VAT only', () => {
  it('leaves the turnover not compared rather than matched, and names no import for figures typed in', async () => {
    const made = await call('POST', '/administrations', {
      name: 'Turnover',
      legalName: 'Example Trading B.V.',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: null,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2027-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().administration.id as string;
    // A €100 sale with €21 VAT.
    const sale = await call('POST', '/proposals', {
      administrationId: id,
      kind: 'memorial',
      entryDate: '2027-02-01',
      description: 'Test',
      lines: [
        line('1300', 12100, 0),
        line('8000', 0, 10000, vat('nl_high', 10000)),
        line('1500', 0, 2100, vat('nl_high', 10000)),
      ],
    });
    expect(sale.statusCode, sale.body).toBeLessThan(300);
    const posted = await call('POST', `/proposals/${sale.json().proposal.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `approve-${sale.json().proposal.id}`,
    });
    expect(posted.statusCode, posted.body).toBe(200);
    // The accountant's balances alike, and their return with the VAT and its totals only.
    await t.services.db.insert(financeReferenceBalances).values(
      (
        [
          ['1300', 12100],
          ['8000', -10000],
          ['1500', -2100],
        ] as const
      ).map(([accountCode, balance]) => ({
        burrowId: TEST_BURROW_ID,
        adminId: id,
        periodEnd: '2027-03-31',
        accountCode,
        balance,
        createdAt: new Date(),
      })),
    );
    const typed = await call('PUT', '/reference/vat', {
      administrationId: id,
      period: '2027-Q1',
      rubrics: ['1a', '5a', '5c', '5g'].map((rubric) => ({ rubric, base: null, vat: 2100 })),
    });
    expect(typed.statusCode, typed.body).toBe(200);
    const view = (await call('GET', `/reports/comparison?administrationId=${id}&period=2027-Q1`)).json();
    expect(view.hasReference).toEqual({ balances: true, vat: true });
    expect(view.vatToReview).toBe(0);
    const statuses = Object.fromEntries(
      view.rows.map((r: { scope: string; key: string; status: string }) => [`${r.scope} ${r.key}`, r.status]),
    );
    // Everything given agrees; the turnover the return leaves out is no match.
    expect(statuses['vat_rubric 1a.base']).toBe('no_reference');
    expect(Object.values(statuses).filter((s) => s !== 'same')).toEqual(['no_reference']);
    expect(view.rows.find((r: { key: string }) => r.key === '1a.base')).toMatchObject({
      ours: 10000,
      theirs: null,
      differenceId: null,
    });
    // The return was typed in and the balances stored by no import: no file to name.
    expect(view.sources).toEqual({ vat: null, balances: null });
  });
});

describe('CSV', () => {
  it('exports the VAT return, the journal and the trial balance as files', async () => {
    const res = await call('GET', `/exports/csv?administrationId=${admin}&report=vat&period=2027-Q1`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="finance-vat-2027-Q1.csv"');
    const rows = res.body.trim().split(/\r?\n/);
    expect(rows[0]).toBe('rubric,base,vat,base whole euros,vat whole euros,lines,coverage');
    expect(rows.find((r) => r.startsWith('1a,'))).toMatch(/^1a,1049\.99,220\.50,1049,220,\d+,computed$/);

    const journal = await call(
      'GET',
      `/exports/csv?administrationId=${admin}&report=journal&from=2027-01-01&to=2027-03-31`,
    );
    const lines = journal.body.trim().split(/\r?\n/);
    expect(lines[0]?.startsWith('entry,date,kind')).toBe(true);
    // Six entries of the quarter plus the later one in March: 3 + 3 + 2 + 3 + 4 + 3 + 2 lines.
    expect(lines).toHaveLength(1 + 20);
    const tb = await call(
      'GET',
      `/exports/csv?administrationId=${admin}&report=trial_balance&from=2027-01-01&to=2027-03-31`,
    );
    expect(tb.body).toContain('1300,Debiteuren,asset,');
    const ledger = await call('GET', `/exports/csv?administrationId=${admin}&report=ledger`);
    expect(ledger.statusCode).toBe(400);
  });
});

describe('a ledger across a fiscal year’s start', () => {
  it('starts a revenue account’s running balance again at zero, page by page and in its file', async () => {
    // Two sales in February of the next year, beside those of this one.
    await post('2028-02-10', [line('1000', 1000, 0), line('8000', 0, 1000)]);
    await post('2028-02-11', [line('1000', 1000, 0), line('8000', 0, 1000)]);
    const span = `administrationId=${admin}&accountCode=8000&from=2027-01-01&to=2028-02-28`;
    const balances: { day: string; balance: number }[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const res = await call(
        'GET',
        `/reports/ledger?${span}&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(res.statusCode, res.body).toBe(200);
      balances.push(
        ...res.json().rows.map((r: { entryDate: string; balance: number }) => ({
          day: r.entryDate,
          balance: r.balance,
        })),
      );
      cursor = res.json().nextCursor;
      if (!cursor) break;
    }
    // This year's sales add up as they did; the next year's start from nothing.
    expect(
      balances
        .filter((b) => b.day < '2028-01-01')
        .slice(0, 2)
        .map((b) => b.balance),
    ).toEqual([-100000, -104999]);
    expect(balances.filter((b) => b.day >= '2028-01-01').map((b) => b.balance)).toEqual([-1000, -2000]);

    const file = await call('GET', `/exports/csv?${span}&report=ledger`);
    expect(file.statusCode, file.body).toBe(200);
    const rows = file.body
      .trim()
      .split(/\r?\n/)
      .filter((r) => r.startsWith('2028-'))
      // A cell that starts with a minus is kept from reading as a formula by a leading quote.
      .map((r) => r.split(',')[5]?.replace(/^'/, ''));
    expect(rows).toEqual(['-10.00', '-20.00']);
  });
});

describe('closing and who may look', () => {
  it('marks a period’s return closed once all its months are', async () => {
    for (const month of ['2027-04', '2027-05', '2027-06'])
      expect((await call('POST', `/administrations/${admin}/periods/${month}/close`)).statusCode).toBe(200);
    const q2 = (await call('GET', `/reports/vat?administrationId=${admin}&period=2027-Q2`)).json();
    expect(q2.closed).toBe(true);
    const q1 = (await call('GET', `/reports/vat?administrationId=${admin}&period=2027-Q1`)).json();
    expect(q1.closed).toBe(false);
  });

  it('refuses a member and an admin', async () => {
    const difference = newId('financeDifference');
    for (const who of others)
      for (const [method, path, body] of [
        ['GET', `/reports/vat?administrationId=${admin}&period=2027-Q1`, undefined],
        ['GET', `/reports/trial-balance?administrationId=${admin}&from=2027-01-01&to=2027-03-31`, undefined],
        ['GET', `/reports/comparison?administrationId=${admin}&period=2027-Q1`, undefined],
        ['GET', `/exports/csv?administrationId=${admin}&report=vat&period=2027-Q1`, undefined],
        ['PUT', '/reference/vat', { administrationId: admin, period: '2027-Q1', rubrics: [] }],
        ['POST', `/differences/${difference}/explain`, { ours: 1, theirs: 2, explanation: 'x' }],
      ] as const) {
        const res = await call(method, path, body, who);
        expect(res.statusCode, `${method} ${path}`).toBe(403);
        expect(res.json().error.details.code).toBe('owner_only');
      }
  });

  it('signs no amounts or explanations', async () => {
    const rows = await t.services.db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), like(events.type, 'finance.%')));
    const types = new Set(rows.map((r) => r.type));
    expect(types).toContain('finance.reference_set');
    expect(types).toContain('finance.difference_explained');
    const said = JSON.stringify(rows.map((r) => r.payload));
    expect(said).not.toContain('credit note');
    const numbers: number[] = [];
    const walk = (v: unknown) => {
      if (typeof v === 'number') numbers.push(v);
      else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x);
    };
    for (const r of rows) walk(r.payload);
    for (const amount of [49000, 50000, 51000, 22000, 29200, 18600, 104999, 187949])
      expect(numbers).not.toContain(amount);
  });
});
