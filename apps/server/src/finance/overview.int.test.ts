/**
 * How each business is doing, profit and loss as a file, and a posted line's VAT code changed by the owner
 * (docs/architecture/finance.md): the overview's bank, result, VAT and what is owed come from the books and the latest
 * statements on the box's day; the profit-and-loss file adds up to the result; changing a line's VAT code reverses the
 * entry and posts a corrected copy on its day, once per key, never in a closed month and never for an agent, and the
 * VAT return then counts the copy. Needs Postgres: postings go through the ledger's triggers, and every figure is a
 * sum over the journal and the statements.
 */
import { randomBytes } from 'node:crypto';
import { newId, type ProposalLine } from '@whombat/core';
import { itemRefFor } from '@whombat/core/finance';
import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeEntries,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeSetEntryVat } from './commands/booking';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const ADMINISTRATION = {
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
  startDate: '2026-01-01',
  vatPeriod: 'quarter',
  officialFiler: 'accountant',
  officialFilerNote: null,
};

const db = () => t.services.db;
const now = () => new Date();
let realClock: () => Date = () => new Date();

let holding = '';
let holdingBank = '';
let trading = '';
let studio = '';
let acme = '';
let customer = '';
/** Entries by what they book. */
const entry: Record<string, { id: string; lines: { id: string; accountCode: string }[] }> = {};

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

/** Books a memorial entry by hand: a draft, approved at once. */
async function book(name: string, administrationId: string, entryDate: string, lines: ProposalLine[]) {
  const made = await call('POST', '/proposals', {
    administrationId,
    kind: 'memorial',
    entryDate,
    description: name,
    lines,
  });
  expect(made.statusCode, made.body).toBe(201);
  const id = made.json().proposal.id;
  const approved = await call('POST', `/proposals/${id}/approve`, {
    expectedVersion: 1,
    idempotencyKey: `approve-${id}`,
  });
  expect(approved.statusCode, approved.body).toBe(200);
  entry[name] = approved.json().entry;
}

async function statement(from: string, to: string, opening: number, closing: number, bankAccountId: string) {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/xml',
      originalName: 'afschrift.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const id = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    bankAccountId,
    documentId,
    statementRef: id,
    fromDate: from,
    toDate: to,
    openingBalance: opening,
    closingBalance: closing,
    currency: 'EUR',
    createdAt: now(),
  });
}

const lineOf = (name: string, code: string) => {
  const found = entry[name]?.lines.find((l) => l.accountCode === code);
  if (!found) throw new Error(`no ${code} line in ${name}`);
  return found.id;
};

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  holding = (await call('POST', '/administrations', ADMINISTRATION)).json().administration.id;
  trading = (
    await call('POST', '/administrations', {
      ...ADMINISTRATION,
      name: 'Trading',
      legalName: 'Example Trading B.V.',
      startDate: '2027-01-01',
    })
  ).json().administration.id;
  const made = await call('POST', '/administrations', {
    ...ADMINISTRATION,
    name: 'Studio',
    legalName: 'Example Studio LLC',
    baseCurrency: 'USD',
  });
  expect(made.statusCode, made.body).toBe(201);
  studio = made.json().administration.id;
  const bankOf = async (adminId: string, iban: string) => {
    const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      iban,
      name: 'Zakelijke rekening',
      accountCode: '1100',
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().bankAccount.id as string;
  };
  holdingBank = await bankOf(holding, 'NL91ABNA0417164300');
  await bankOf(trading, 'NL02RABO0123456789');
  acme = newId('financeCounterparty');
  customer = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values([
      {
        id: acme,
        burrowId: TEST_BURROW_ID,
        name: 'Acme Supplies B.V.',
        nameNorm: 'acme supplies',
        createdAt: now(),
        updatedAt: now(),
      },
      {
        id: customer,
        burrowId: TEST_BURROW_ID,
        name: 'Example Trading B.V.',
        nameNorm: 'example trading',
        createdAt: now(),
        updatedAt: now(),
      },
    ]);
  const vat21 = (base: number) => ({ vatCode: 'nl_high' as const, vatRate: '21', vatBase: base });
  await book('last year', holding, '2026-03-01', [line('1100', 50_000, 0), line('8900', 0, 50_000)]);
  await book('purchase', holding, '2027-04-10', [
    line('4220', 10_000, 0, vat21(10_000)),
    line('1520', 2_100, 0, vat21(10_000)),
    line('1600', 0, 12_100, { counterpartyId: acme, itemRef: itemRefFor(acme, '2027-001') }),
  ]);
  await book('sale', holding, '2027-04-20', [
    line('1300', 24_200, 0, { counterpartyId: customer, itemRef: itemRefFor(customer, 'S-1') }),
    line('8000', 0, 20_000, vat21(20_000)),
    line('1500', 0, 4_200, vat21(20_000)),
  ]);
  // Turnover without a VAT code: the return waits on it.
  await book('other income', holding, '2027-04-25', [line('1300', 3_000, 0), line('8900', 0, 3_000)]);
  await book('capital', trading, '2027-02-01', [line('1100', 7_700, 0), line('0500', 0, 7_700)]);
  // April's statement closed at 900, May's opened at 950: 50 the statements leave unexplained.
  await statement('2027-04-01', '2027-04-30', 0, 90_000, holdingBank);
  await statement('2027-05-01', '2027-05-10', 95_000, 100_000, holdingBank);
  realClock = t.services.clock;
  t.services.clock = () => new Date('2027-05-15T10:00:00Z');
});

afterAll(() => {
  t.services.clock = realClock;
});

describe('the overview', () => {
  it('says how each business is doing, from its own books, on the box’s day', async () => {
    const res = await call('GET', '/overview');
    expect(res.statusCode, res.body).toBe(200);
    const [h, s, tr] = res.json().businesses;
    expect([h.administrationId, s.administrationId, tr.administrationId]).toEqual([holding, studio, trading]);
    expect(h).toEqual({
      administrationId: holding,
      currency: 'EUR',
      bank: { amount: 100_000, at: '2027-05-10', accounts: 1, unexplained: 5_000, withoutStatements: 0 },
      result: {
        from: '2027-01-01',
        to: '2027-05-15',
        amount: 13_000,
        lastYear: 50_000,
        waitingPayments: 0,
        beforeCorporateTax: false,
      },
      vat: {
        period: '2027-Q2',
        amount: 2_100,
        due: '2027-07-31',
        toReview: 1,
        incomingWaiting: 0,
        incomingOtherAnswers: 0,
      },
      receivable: { amount: 24_200, invoices: 1, counterparties: 1 },
      payable: { amount: 12_100, invoices: 1, counterparties: 1 },
      payableDueSoon: { amount: 12_100, invoices: 1, counterparties: 1 },
      completeUpTo: {
        upTo: '2027-04-30',
        blocker: { kind: 'statement_gap', accountName: 'Zakelijke rekening', day: '2027-04-30' },
      },
      nextAction: {
        kind: 'statement',
        bankAccountId: holdingBank,
        from: '2027-04-30',
        to: '2027-05-01',
        checkBalances: true,
      },
      periodReadiness: null,
      hasEuB2bSales: false,
      overdueSalesCount: 0,
      nextDeadline: {
        kind: 'vat',
        period: '2027-Q2',
        dueDate: '2027-07-31',
        dateSource: 'standard',
        filer: 'accountant',
        weekend: true,
        payByDate: '2027-07-30',
        overdue: false,
        daysUntil: 77,
      },
      // The open quarter's VAT owed, and no provisional assessment entered.
      setAside: { amount: 2_100, vat: 2_100, vatRefund: 0, assessments: [], estimate: null },
    });
    // No statement yet: the books' balance, and that its one account has none; books from this year only: no last year
    // to compare with.
    expect(tr).toMatchObject({
      bank: { amount: 7_700, at: null, accounts: 1, unexplained: null, withoutStatements: 1 },
      result: { from: '2027-01-01', amount: 0, lastYear: null },
      vat: { amount: 0, toReview: 0 },
    });
    // No bank account, and books not kept in euros: no VAT return.
    expect(s).toMatchObject({ currency: 'USD', bank: null, vat: null });
    const one = await call('GET', `/overview?administrationId=${trading}`);
    expect(one.json().businesses.map((b: { administrationId: string }) => b.administrationId)).toEqual([
      trading,
    ]);
  });
});

describe('profit and loss as a file', () => {
  it('lists what moved on revenue and expenses, then the totals and the result', async () => {
    const res = await call(
      'GET',
      `/exports/csv?administrationId=${holding}&report=profit_loss&from=2027-01-01&to=2027-05-15`,
    );
    expect(res.statusCode, res.body).toBe(200);
    const rows = res.body.trim().split('\r\n');
    expect(rows[0]).toBe('account,name,type,amount');
    expect(rows.map((r) => r.split(',')[0])).toEqual([
      'account',
      '8000',
      '8900',
      '4220',
      'total revenue',
      'total expenses',
      'result',
    ]);
    expect(rows.at(-1)).toBe('result,,,130.00');
  });
});

describe('a posted line’s VAT code', () => {
  const setVat = (entryId: string, body: Record<string, unknown>) =>
    call('POST', `/entries/${entryId}/vat`, body);
  const entries = async () =>
    Number(
      (await db().select({ n: count() }).from(financeEntries).where(eq(financeEntries.adminId, holding)))[0]
        ?.n,
    );

  it('reverses the entry and posts its copy with the VAT folded into the cost, once per key', async () => {
    const before = await entries();
    const purchase = entry.purchase as { id: string };
    const body = {
      lineId: lineOf('purchase', '4220'),
      vatCode: 'none',
      idempotencyKey: 'set-vat-purchase-0001',
    };
    const res = await setVat(purchase.id, body);
    expect(res.statusCode, res.body).toBe(200);
    const out = res.json();
    expect(out.entry).toMatchObject({ id: purchase.id, reversedByNumber: out.reversal.number });
    expect(out.reversal).toMatchObject({ entryDate: '2027-04-10', reason: 'VAT code changed' });
    expect(out.correction).toMatchObject({ entryDate: '2027-04-10', description: 'purchase' });
    expect(
      out.correction.lines.map((l: ProposalLine) => [l.accountCode, l.debit, l.credit, l.vatCode, l.itemRef]),
    ).toEqual([
      ['4220', 12_100, 0, 'none', null],
      ['1600', 0, 12_100, null, itemRefFor(acme, '2027-001')],
    ]);
    expect(await entries()).toBe(before + 2);
    // The same key again answers the first correction and books nothing.
    const again = await setVat(purchase.id, body);
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().correction.id).toBe(out.correction.id);
    expect(await entries()).toBe(before + 2);
    // The corrected entry leads to its booking, made by the owner.
    const trail = (await call('GET', `/entries/${out.correction.id}`)).json().trail;
    expect(trail.proposal).toMatchObject({ status: 'posted', madeBy: 'person', entryId: out.correction.id });
    // A reversed entry takes no second change.
    const twice = await setVat(purchase.id, { ...body, idempotencyKey: 'set-vat-purchase-0002' });
    expect(twice.statusCode).toBe(409);
  });

  it('takes the line off the VAT return’s list, and the return counts the copy', async () => {
    const vat = async () =>
      (await call('GET', `/reports/vat?administrationId=${holding}&period=2027-Q2`)).json();
    const income = entry['other income'] as { id: string };
    const lineId = lineOf('other income', '8900');
    expect((await vat()).toReview.map((r: { lineId: string }) => r.lineId)).toEqual([lineId]);
    const res = await setVat(income.id, { lineId, vatCode: 'none', idempotencyKey: 'set-vat-income-00001' });
    expect(res.statusCode, res.body).toBe(200);
    const after = await vat();
    expect(after.toReview).toEqual([]);
    // The purchase's VAT went into its cost: nothing to claim back, the sale's VAT to pay.
    expect(after.rubrics.find((r: { rubric: string }) => r.rubric === '5b').vat).toBe(0);
    expect(after.rubrics.find((r: { rubric: string }) => r.rubric === '5g').vat).toBe(4_200);
  });

  it('refuses a closed month, another rate beside booked VAT, and an agent', async () => {
    const sale = entry.sale as { id: string };
    const other = await setVat(sale.id, {
      lineId: lineOf('sale', '8000'),
      vatCode: 'nl_low',
      idempotencyKey: 'set-vat-sale-rate-001',
    });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.details.code).toBe('proposal_problems');
    expect((await call('POST', `/administrations/${holding}/periods/2026-03/close`)).statusCode).toBe(200);
    const closed = await setVat((entry['last year'] as { id: string }).id, {
      lineId: lineOf('last year', '8900'),
      vatCode: 'none',
      idempotencyKey: 'set-vat-closed-00001',
    });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().error.details.code).toBe('closed_period');
    await expect(
      t.services.pipeline.commit(
        financeSetEntryVat,
        {
          entryId: sale.id,
          lineId: lineOf('sale', '8000'),
          vatCode: 'none',
          idempotencyKey: 'set-vat-agent-000001',
          reason: 'VAT code changed',
        },
        { burrowId: TEST_BURROW_ID, actorId: IDS.dusty },
      ),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });
    const left = await db()
      .select({ id: financeEntries.id })
      .from(financeEntries)
      .where(and(eq(financeEntries.adminId, holding), eq(financeEntries.reversesEntryId, sale.id)));
    expect(left).toEqual([]);
  });
});
