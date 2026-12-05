/**
 * What To do shows above its groups (docs/architecture/finance.md, “To do and the overview”): each business's next VAT
 * return with what of To do books in it, the filter to that period by the VAT return's own booking days, a payment that
 * only waits for its invoice counted on the invoice's row until the invoice is booked or set aside, the setup list from
 * facts and leaving one out for good, the overview bank's accounts without statements, and all of it left out for an
 * older app. Needs Postgres: the facts are rows in many tables (statements, filings, the accountant's figures, the
 * journal, dismissals) read together in To do's snapshot, and leaving a fact out goes through the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_TODO_SETUP_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import {
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeReferenceVat,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { financeOverview } from './overview';
import { financeTodo } from './todo';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const TODAY = '2026-12-05';
const MINOR = FINANCE_TODO_SETUP_MINOR;
let owner = '';
let memberCookie = '';

const call = (method: string, path: string, payload?: unknown, who = owner) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: who },
    ...(payload === undefined ? {} : { payload }),
  });

const db = () => t.services.db;
const now = () => new Date();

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
  startDate: '2026-01-01',
  vatPeriod: 'quarter',
  vatFiling: 'returns' as const,
  officialFiler: 'accountant',
  officialFilerNote: null,
};

let holding = '';
let mainBank = '';
let savingsBank = '';
let acme = '';
let statement = '';

const ids = { inQ4: '', lateIntoQ4: '', inQ3: '', invoice: '', payment: '', lineQ4: '', lineQ3: '' };

function invoice(over: Partial<InvoiceFields>): InvoiceFields {
  return {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    currency: 'EUR',
    supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
    ...over,
  };
}

async function seedDossier(
  fields: Partial<InvoiceFields>,
  over: Partial<typeof financeDossiers.$inferInsert> = {},
): Promise<string> {
  const id = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      kind: 'purchase_invoice',
      status: 'needs_review',
      fields: invoice(fields),
      counterpartyId: acme,
      checks: [{ id: 'sums', ok: true, fields: [] }],
      createdAt: now(),
      updatedAt: now(),
      ...over,
    });
  return id;
}

/** One statement of the main account for the whole year so far, opening at money that was there before the books. */
async function seedStatement(): Promise<string> {
  const id = newId('financeStatement');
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
  await db().insert(financeBankStatements).values({
    id,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    bankAccountId: mainBank,
    documentId,
    statementRef: id,
    fromDate: '2026-01-01',
    toDate: '2026-12-04',
    openingBalance: 250_000,
    closingBalance: 233_400,
    currency: 'EUR',
    createdAt: now(),
  });
  return id;
}

async function seedLine(amount: number, bookingDate: string, description: string): Promise<string> {
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId: statement,
      bankAccountId: mainBank,
      adminId: holding,
      bookingDate,
      amount,
      currency: 'EUR',
      counterpartyName: 'Acme Supplies B.V.',
      counterpartyIban: null,
      description,
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

const todo = (query: Record<string, unknown> = {}, minor: number = MINOR) =>
  financeTodo(db(), TEST_BURROW_ID, { limit: 100, ...query }, minor, true, TODAY);

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  memberCookie = (await sessionFor(t.services, await addTestMember(t, 'Noor', 'work', IDS.mara))).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const created = await call('POST', '/administrations', ADMINISTRATION);
  expect(created.statusCode, created.body).toBe(201);
  holding = created.json().administration.id;
  const addBank = async (name: string, iban: string) => {
    // Both on the chart's one bank account, as two accounts at one bank may be.
    const bank = await call('PUT', `/administrations/${holding}/bank-accounts`, {
      iban,
      name,
      accountCode: '1100',
    });
    expect(bank.statusCode, bank.body).toBe(200);
    return bank.json().bankAccount.id as string;
  };
  mainBank = await addBank('Zakelijke rekening', 'NL91ABNA0417164300');
  savingsBank = await addBank('Spaarrekening', 'NL20INGB0001234567');
  acme = newId('financeCounterparty');
  await db().insert(financeCounterparties).values({
    id: acme,
    burrowId: TEST_BURROW_ID,
    name: 'Acme Supplies B.V.',
    nameNorm: 'acme supplies',
    country: 'NL',
    createdAt: now(),
    updatedAt: now(),
  });
  statement = await seedStatement();

  ids.inQ4 = await seedDossier({ invoiceNumber: 'Q4-1', issueDate: '2026-11-03', totalGross: 4_840 });
  // Dated in Q3, but the owner said it arrived in October: its input VAT, and so its booking, falls in Q4.
  ids.lateIntoQ4 = await seedDossier(
    { invoiceNumber: 'Q3-LATE', issueDate: '2026-09-20', totalGross: 2_420 },
    { arrivedOn: '2026-10-02' },
  );
  ids.inQ3 = await seedDossier(
    { invoiceNumber: 'Q3-1', issueDate: '2026-08-14', totalGross: 3_630 },
    { kind: 'sales_invoice' },
  );
  // An invoice and the one payment of it: the payment waits under the invoice's row.
  ids.invoice = await seedDossier({
    invoiceNumber: '2026-0412',
    issueDate: '2026-11-20',
    totalGross: 12_100,
  });
  ids.payment = await seedLine(-12_100, '2026-11-25', 'Factuur 2026-0412');
  ids.lineQ4 = await seedLine(-4_500, '2026-11-10', 'Huur november');
  ids.lineQ3 = await seedLine(-4_500, '2026-08-10', 'Huur augustus');
  // The accountant's figures for Q2 are in: that return needs no question.
  await db().insert(financeReferenceVat).values({
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    periodKey: '2026-Q2',
    rubric: '5g',
    vat: 125_000,
    source: 'manual',
    updatedAt: now(),
  });
});

describe('the next return and its period', () => {
  it('names the next return with what of To do books in it, by the VAT return’s own days', async () => {
    const list = await todo();
    expect(list.vatLines).toEqual([
      // Q4-1, the late Q3 invoice and the invoice its payment waits under; one rent line.
      {
        administrationId: holding,
        period: '2026-Q4',
        due: '2027-01-31',
        documents: 3,
        bankLines: 1,
        others: 0,
      },
    ]);
  });

  it('narrows To do to what the period needs, a late purchase by the day it arrived', async () => {
    const q4 = await todo({ period: '2026-Q4' });
    const keys = q4.items.map((i) => i.key);
    expect(keys).toEqual(
      expect.arrayContaining([`d:${ids.inQ4}`, `d:${ids.lateIntoQ4}`, `d:${ids.invoice}`, `b:${ids.lineQ4}`]),
    );
    expect(keys).not.toContain(`d:${ids.inQ3}`);
    expect(keys).not.toContain(`b:${ids.lineQ3}`);
    // The counts stay over everything.
    expect(q4.counts).toEqual((await todo()).counts);
    const q3 = (await todo({ period: '2026-Q3' })).items.map((i) => i.key);
    expect(q3).toEqual(expect.arrayContaining([`d:${ids.inQ3}`, `b:${ids.lineQ3}`]));
    expect(q3).not.toContain(`d:${ids.lateIntoQ4}`);
  });
});

describe('a payment that only waits for its invoice', () => {
  it('waits under the invoice’s row while the invoice waits in To do', async () => {
    const list = await todo();
    const keys = list.items.map((i) => i.key);
    expect(keys).not.toContain(`b:${ids.payment}`);
    expect(list.items.find((i) => i.key === `d:${ids.invoice}`)?.paymentsHere).toBe(1);
    // It stays on the Bank tab.
    const bank = await call('GET', `/bank/lines?administrationId=${holding}&open=true`);
    expect(bank.statusCode, bank.body).toBe(200);
    expect(bank.json().lines.map((l: { id: string }) => l.id)).toContain(ids.payment);
    // The bank lines' own list keeps it in a row, with the invoice it probably pays (the Bank tab's hint).
    const lines = await todo({ only: 'bank' });
    expect(lines.items.find((i) => i.key === `b:${ids.payment}`)?.related?.dossier?.id).toBe(ids.invoice);
  });

  it('comes back once the invoice is set aside or booked', async () => {
    await db().update(financeDossiers).set({ setAsideAt: now() }).where(eq(financeDossiers.id, ids.invoice));
    expect((await todo()).items.map((i) => i.key)).toContain(`b:${ids.payment}`);
    await db()
      .update(financeDossiers)
      .set({ setAsideAt: null, status: 'booked' })
      .where(eq(financeDossiers.id, ids.invoice));
    expect((await todo()).items.map((i) => i.key)).toContain(`b:${ids.payment}`);
    await db()
      .update(financeDossiers)
      .set({ status: 'needs_review' })
      .where(eq(financeDossiers.id, ids.invoice));
    expect((await todo()).items.map((i) => i.key)).not.toContain(`b:${ids.payment}`);
  });
});

describe('the setup list', () => {
  it('names what stands in the next return’s way, from facts', async () => {
    const setup = (await todo()).setup ?? [];
    expect(setup.map((f) => f.key)).toEqual([
      `no_statements:${savingsBank}`,
      `statements_stop:${mainBank}:2026-Q4`,
      'opening_balance',
      'earlier_returns:2026-Q3',
    ]);
    expect(setup.find((f) => f.kind === 'statements_stop')).toMatchObject({
      lastDay: '2026-12-04',
      periodEnd: '2026-12-31',
    });
    // Q2's figures are in: Q1 and Q3 are asked about.
    expect(setup.find((f) => f.kind === 'earlier_returns')).toMatchObject({
      first: '2026-Q1',
      last: '2026-Q3',
      count: 2,
    });
  });

  it('leaves a fact out for good when the owner says so, and only the owner', async () => {
    const path = `/administrations/${holding}/setup/dismiss`;
    expect((await call('POST', path, { key: 'opening_balance' }, memberCookie)).statusCode).toBe(403);
    expect((await call('POST', path, { key: 'something else' })).statusCode).toBe(400);
    const res = await call('POST', path, { key: 'opening_balance' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ administrationId: holding, key: 'opening_balance' });
    // The same press again changes nothing.
    expect((await call('POST', path, { key: 'opening_balance' })).statusCode).toBe(200);
    expect((await call('POST', path, { key: `no_statements:${savingsBank}` })).statusCode).toBe(200);
    const keys = ((await todo()).setup ?? []).map((f) => f.key);
    expect(keys).toEqual([`statements_stop:${mainBank}:2026-Q4`, 'earlier_returns:2026-Q3']);
  });

  it('rides on the first page of a business, not on later pages or staging', async () => {
    const first = await todo({ administrationId: holding, limit: 1 });
    expect(first.setup).toBeDefined();
    expect(first.nextCursor).not.toBeNull();
    const second = await todo({ administrationId: holding, limit: 1, cursor: first.nextCursor });
    expect(second.setup).toBeUndefined();
    expect(second.vatLines).toBeUndefined();
    expect((await todo({ staging: true })).setup).toBeUndefined();
  });
});

describe('an older app', () => {
  it('gets none of it, and every payment in a row of its own', async () => {
    const older = await todo({}, MINOR - 1);
    expect(older.setup).toBeUndefined();
    expect(older.vatLines).toBeUndefined();
    expect(older.items.some((i) => 'paymentsHere' in i)).toBe(false);
    const payment = older.items.find((i) => i.key === `b:${ids.payment}`);
    expect(payment?.related?.dossier?.id).toBe(ids.invoice);
    // A period it can't send is no filter.
    expect((await todo({ period: '2026-Q4' }, MINOR - 1)).items.length).toBe(older.items.length);
  });

  it('sees the overview bank without the count of accounts lacking statements', async () => {
    const [now91] = (await financeOverview(db(), TEST_BURROW_ID, TODAY, holding, MINOR)).businesses;
    expect(now91?.bank).toMatchObject({ accounts: 2, withoutStatements: 1 });
    const [older] = (await financeOverview(db(), TEST_BURROW_ID, TODAY, holding, MINOR - 1)).businesses;
    expect(older?.bank).not.toHaveProperty('withoutStatements');
  });
});
