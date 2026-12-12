/**
 * Integration tests for Finance's money picture, completeness, period readiness, foreign bank balances, rough tax
 * estimate, zero-net P&L omission, minor 109 gating, and the period package's missing-invoices seam. Needs Postgres:
 * reads real journal lines, bank statements, bank lines, dossiers, assessments and comparisons.
 */
import { randomBytes } from 'node:crypto';
import {
  FinanceBusinessFigures,
  FinancePackageManifest,
  FinanceVatFilingView,
  newId,
  type ProposalLine,
} from '@whombat/core';
import { businessMoneyPicture, emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { FINANCE_MONEY_PICTURE_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { eq, inArray } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDeadlines,
  financeDocuments,
  financeDossiers,
  financeReferenceVat,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { readZipEntries } from '../test/zip';
import { financeArchive } from './archive';
import { moneySummary } from './assistant/money';
import { financeOverview } from './overview';
import { financeCsv } from './reports/csv';
import { streamPeriodPackage } from './reports/package';
import { financeTaxAssessmentSet } from './vat-filing/commands';
import { vatFilingView } from './vat-filing/view';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';

const db = () => t.services.db;

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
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

async function book(
  name: string,
  administrationId: string,
  entryDate: string,
  lines: ProposalLine[],
  extra: Record<string, unknown> = {},
) {
  const made = await call('POST', '/proposals', {
    administrationId,
    kind: 'memorial',
    entryDate,
    description: name,
    lines,
    ...extra,
  });
  expect(made.statusCode, made.body).toBe(201);
  const id = made.json().proposal.id as string;
  const approved = await call('POST', `/proposals/${id}/approve`, {
    expectedVersion: 1,
    idempotencyKey: `k-${id}`,
  });
  expect(approved.statusCode, approved.body).toBe(200);
  return approved.json().entry as { id: string; number: number };
}

async function createBusiness(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await call('POST', '/administrations', {
    name,
    legalName: `${name} B.V.`,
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
    formKind: 'bv',
    vatFiling: 'returns',
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().administration.id as string;
}

async function addBank(adminId: string, iban: string, name: string, currency = 'EUR'): Promise<string> {
  const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    iban,
    name,
    currency,
    accountCode: '1100',
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().bankAccount.id as string;
}

async function insertStatement(
  adminId: string,
  bankAccountId: string,
  fromDate: string,
  toDate: string,
  openingBalance: number,
  closingBalance: number,
  currency = 'EUR',
): Promise<string> {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const now = new Date();
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/xml',
      originalName: `st-${fromDate}.xml`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  const id = newId('financeStatement');
  await db()
    .insert(financeBankStatements)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId,
      documentId,
      statementRef: `ST-${fromDate}-${toDate}`,
      fromDate,
      toDate,
      openingBalance,
      closingBalance,
      currency,
      createdAt: now,
    });
  return id;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
});

describe('Overview money picture, foreign bank balances, tax estimates, complete-up-to and readiness', () => {
  it('shows foreign-currency bank accounts on a EUR business instead of pretending €0.00', async () => {
    const admin = await createBusiness('ForeignOnly');
    const usdBank = await addBank(admin, 'NL91ABNA0417164300', 'USD Account', 'USD');
    await insertStatement(admin, usdBank, '2026-01-01', '2026-04-08', 0, 125_000, 'USD');

    const overview = await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin);
    const biz = overview.businesses[0];
    expect(biz?.bank).toMatchObject({
      accounts: 0,
      amount: 0,
      at: null,
      otherCurrencies: [
        { currency: 'USD', amount: 125_000, at: '2026-04-08', accounts: 1, withoutStatements: 0 },
      ],
    });

    // Older apps below minor 109 omit otherCurrencies.
    const older = await financeOverview(
      db(),
      TEST_BURROW_ID,
      '2026-04-10',
      admin,
      FINANCE_MONEY_PICTURE_MINOR - 1,
    );
    expect(older.businesses[0]?.bank?.otherCurrencies).toBeUndefined();
  });

  it('never adds the books’ balance of a ledger account a statement already covers, and says what comes from the books', async () => {
    // Two bank accounts on one ledger account, only the first with statements: the ledger already holds its money.
    const shared = await createBusiness('SharedLedger');
    const checking = await addBank(shared, 'NL02ABNA0123456789', 'Checking');
    await addBank(shared, 'NL44RABO0123456789', 'Savings');
    await book('Opening', shared, '2026-01-02', [line('1100', 1_000_000, 0), line('0500', 0, 1_000_000)]);
    await insertStatement(shared, checking, '2026-01-01', '2026-04-08', 0, 1_000_000);
    const one = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', shared)).businesses[0];
    expect(one?.bank).toMatchObject({ amount: 1_000_000, accounts: 2, withoutStatements: 1 });
    expect(one?.bank?.fromBooks).toBeUndefined();
    expect(one && businessMoneyPicture(one, { today: '2026-04-10' }).bankAmount).toBe(1_000_000);

    // The savings account on a ledger account of its own: its books' balance shows in the bank, not in what you can spend.
    const own = await createBusiness('OwnLedger');
    const current = await addBank(own, 'NL69INGB0123456789', 'Current');
    const res = await call('PUT', `/administrations/${own}/bank-accounts`, {
      iban: 'NL36INGB0007654321',
      name: 'Savings',
      currency: 'EUR',
      accountCode: '1000',
    });
    expect(res.statusCode, res.body).toBe(200);
    await book('Opening', own, '2026-01-02', [
      line('1100', 1_000_000, 0),
      line('1000', 500_000, 0),
      line('0500', 0, 1_500_000),
    ]);
    await insertStatement(own, current, '2026-01-01', '2026-04-08', 0, 1_000_000);
    const two = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', own)).businesses[0];
    expect(two?.bank).toMatchObject({
      amount: 1_500_000,
      accounts: 2,
      withoutStatements: 1,
      fromBooks: 500_000,
    });
    expect(two && businessMoneyPicture(two, { today: '2026-04-10' }).bankAmount).toBe(1_000_000);
    const older = await financeOverview(
      db(),
      TEST_BURROW_ID,
      '2026-04-10',
      own,
      FINANCE_MONEY_PICTURE_MINOR - 1,
    );
    expect(older.businesses[0]?.bank?.fromBooks).toBeUndefined();
  });

  it('gives the assistant the figures the owner’s screen shows, on the owner’s day', async () => {
    const admin = await createBusiness('TimeZoneBV');
    const bank = await addBank(admin, 'NL51ABNA0987654321', 'Main account');
    await insertStatement(admin, bank, '2026-01-01', '2026-03-31', 0, 100_000);
    // A document without a date of its own, in late on 10 March in UTC: 11 March in Amsterdam.
    const late = new Date('2026-03-10T23:30:00Z');
    await db()
      .insert(financeDossiers)
      .values({
        id: newId('financeDossier'),
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        kind: 'purchase_invoice',
        status: 'needs_review',
        fields: emptyInvoiceFields(),
        createdAt: late,
        updatedAt: late,
      });
    const screen = await financeOverview(
      db(),
      TEST_BURROW_ID,
      '2026-04-10',
      admin,
      SESSION_PROTOCOL.minor,
      'Europe/Amsterdam',
    );
    expect(screen.businesses[0]?.completeUpTo?.blocker).toMatchObject({ firstDay: '2026-03-11' });
    const told = await moneySummary(
      db(),
      TEST_BURROW_ID,
      '2026-04-10',
      { administrationId: admin },
      'Europe/Amsterdam',
    );
    expect(told.businesses[0]?.figures).toEqual(screen.businesses[0]);
  });

  it('computes rough corporate-tax estimate, replaces it when a tax bill is entered, and separates bills due within 30 days', async () => {
    const admin = await createBusiness('EstimateBV');
    const bank = await addBank(admin, 'NL02RABO0123456789', 'Business account', 'EUR');
    await insertStatement(admin, bank, '2026-01-01', '2026-04-08', 0, 2_000_000, 'EUR');

    const now = new Date('2026-04-01T10:00:00Z');
    const supplier = newId('financeCounterparty');
    await db().insert(financeCounterparties).values({
      id: supplier,
      burrowId: TEST_BURROW_ID,
      name: 'Acme Supplier B.V.',
      nameNorm: 'acme supplier b.v.',
      createdAt: now,
      updatedAt: now,
    });

    // Sales €10,000 + €2,100 VAT -> profit €10,000 (rough VPB 19% = €1,900).
    await book('Sale Q1', admin, '2026-03-10', [
      line('1100', 1_210_000, 0),
      line('8000', 0, 1_000_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 1_000_000 }),
      line('1500', 0, 210_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 1_000_000 }),
    ]);

    // Bill due in 10 days (€1,000 open) vs bill due in 60 days (€2,500 open).
    const dueSoonDossier = newId('financeDossier');
    const dueLaterDossier = newId('financeDossier');
    await db()
      .insert(financeDossiers)
      .values([
        {
          id: dueSoonDossier,
          burrowId: TEST_BURROW_ID,
          adminId: admin,
          kind: 'purchase_invoice',
          status: 'ready',
          fields: {
            ...emptyInvoiceFields(),
            invoiceNumber: 'SOON-1',
            issueDate: '2026-03-20',
            dueDate: '2026-04-20',
            totalGross: 100_000,
          },
          createdAt: now,
          updatedAt: now,
        },
        {
          id: dueLaterDossier,
          burrowId: TEST_BURROW_ID,
          adminId: admin,
          kind: 'purchase_invoice',
          status: 'ready',
          fields: {
            ...emptyInvoiceFields(),
            invoiceNumber: 'LATER-1',
            issueDate: '2026-03-25',
            dueDate: '2026-06-15',
            totalGross: 250_000,
          },
          createdAt: now,
          updatedAt: now,
        },
      ]);

    await book(
      'Due soon bill',
      admin,
      '2026-03-20',
      [
        line('1100', 100_000, 0),
        line('1600', 0, 100_000, { counterpartyId: supplier, itemRef: itemRefFor(supplier, 'SOON-1') }),
      ],
      { dossierId: dueSoonDossier },
    );
    await book(
      'Due later bill',
      admin,
      '2026-03-25',
      [
        line('1100', 250_000, 0),
        line('1600', 0, 250_000, { counterpartyId: supplier, itemRef: itemRefFor(supplier, 'LATER-1') }),
      ],
      { dossierId: dueLaterDossier },
    );

    const first = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(first?.payable.amount).toBe(350_000);
    expect(first?.payableDueSoon).toEqual({ amount: 100_000, invoices: 1, counterparties: 1 });
    expect(first?.setAside?.vat).toBe(210_000);
    expect(first?.setAside?.estimate).toEqual({
      kind: 'vpb',
      from: '2026-01-01',
      to: '2026-12-31',
      profit: 1_000_000,
      amount: 190_000,
      paid: 0,
    });
    expect(first?.setAside?.amount).toBe(400_000);

    // Below minor 109: estimate is omitted and setAside.amount counts only VAT + assessments.
    const older = (
      await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin, FINANCE_MONEY_PICTURE_MINOR - 1)
    ).businesses[0];
    expect(older?.setAside?.estimate).toBeUndefined();
    expect(older?.setAside?.amount).toBe(210_000);
    expect(older?.payableDueSoon).toBeUndefined();
    expect(older?.completeUpTo).toBeUndefined();
    expect(older?.periodReadiness).toBeUndefined();
    expect(older?.hasEuB2bSales).toBeUndefined();

    // Entering a provisional tax bill for 2026 replaces the rough estimate.
    const setBill = await t.commit(IDS.mara, financeTaxAssessmentSet, {
      administrationId: admin,
      kind: 'vpb',
      from: '2026-01-01',
      to: '2026-12-31',
      amount: 250_000,
    });
    expect(setBill.status).toBe('ok');
    const afterBill = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(afterBill?.setAside?.estimate).toBeNull();
    expect(afterBill?.setAside?.amount).toBe(210_000 + 250_000);

    // Eenmanszaak gets a 30 % rough income-tax estimate on positive profit.
    const ez = await createBusiness('EstimateEZ', {
      legalName: 'EstimateEZ',
      legalForm: 'Eenmanszaak',
      formKind: 'eenmanszaak',
    });
    await book('EZ sale', ez, '2026-03-10', [
      line('1100', 605_000, 0),
      line('8000', 0, 500_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 500_000 }),
      line('1500', 0, 105_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 500_000 }),
    ]);
    const ezBiz = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', ez)).businesses[0];
    expect(ezBiz?.setAside?.estimate).toEqual({
      kind: 'income_tax',
      from: '2026-01-01',
      to: '2026-12-31',
      profit: 500_000,
      amount: 150_000,
      paid: 0,
    });
    expect(ezBiz?.setAside?.amount).toBe(105_000 + 150_000);
  });

  it('tracks completeUpTo, periodReadiness on Overview and VAT return, hasEuB2bSales, and omits €0.00 P&L lines', async () => {
    const admin = await createBusiness('ReadinessBV');
    const bank = await addBank(admin, 'NL20INGB0001234567', 'Main account', 'EUR');
    const stId = await insertStatement(admin, bank, '2026-01-01', '2026-03-31', 0, 500_000, 'EUR');
    const now = new Date('2026-03-21T10:00:00Z');

    // One unexplained bank line on 2026-03-15 caps completeUpTo at 2026-03-14 and shows in Q1 readiness.
    const paymentId = newId('financeBankLine');
    await db()
      .insert(financeBankLines)
      .values({
        id: paymentId,
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        bankAccountId: bank,
        statementId: stId,
        lineHash: randomBytes(16).toString('hex'),
        bookingDate: '2026-03-15',
        amount: -4_500,
        currency: 'EUR',
        counterpartyName: 'Unknown Vendor',
        description: 'Card payment',
        status: 'new',
        createdAt: now,
        updatedAt: now,
      });

    // One waiting document on 2026-03-20 shows in Q1 readiness.
    await db()
      .insert(financeDossiers)
      .values({
        id: newId('financeDossier'),
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        kind: 'purchase_invoice',
        status: 'needs_review',
        fields: {
          ...emptyInvoiceFields(),
          invoiceNumber: 'WAIT-1',
          issueDate: '2026-03-20',
          totalGross: 12_100,
        },
        createdAt: now,
        updatedAt: now,
      });

    // Accountant's VAT figure for Q1 differs from ours -> differencesOpen >= 1.
    await db().insert(financeReferenceVat).values({
      burrowId: TEST_BURROW_ID,
      adminId: admin,
      periodKey: '2026-Q1',
      rubric: '1a',
      base: 100_000,
      vat: 21_000,
      source: 'import',
      updatedAt: now,
    });

    // EU B2B sale + zero-net reversed expense.
    const rev = await book('Reversed cost', admin, '2026-02-10', [
      line('4500', 15_000, 0, { vatCode: 'none' }),
      line('1100', 0, 15_000),
    ]);
    await book('Undo reversed cost', admin, '2026-02-11', [
      line('1100', 15_000, 0),
      line('4500', 0, 15_000, { vatCode: 'none' }),
    ]);
    expect(rev.id).toBeTruthy();

    await book('EU B2B service', admin, '2026-03-05', [
      line('1100', 200_000, 0),
      line('8000', 0, 200_000, { vatCode: 'eu_services', vatRate: '0', vatBase: 200_000 }),
    ]);

    // On 2026-04-10, 2026-Q1 VAT return is due 2026-04-30 (within 30 days!).
    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(ov).toBeDefined();
    expect(FinanceBusinessFigures.parse(ov)).toBeTruthy();
    expect(ov?.completeUpTo).toEqual({
      upTo: '2026-03-14',
      blocker: { kind: 'unexplained_payments', count: 1, firstDay: '2026-03-15' },
    });
    expect(ov?.nextAction).toEqual({ kind: 'payment', bankLineId: paymentId });
    expect(ov?.hasEuB2bSales).toBe(true);
    expect(ov?.periodReadiness).toMatchObject({
      period: '2026-Q1',
      packagePeriod: '2026-Q1',
      due: '2026-04-30',
      filed: false,
      statementsCovered: true,
      unexplainedPayments: 1,
      waitingDocuments: 1,
      hasAccountantFigures: true,
      differencesOpen: 3,
      vatGuesses: 0,
      ready: false,
    });

    // `vatFilingView` carries the same readiness checklist at minor 109 and omits it at minor 108.
    const [adminRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, admin));
    if (!adminRow) throw new Error('missing admin');
    const vf = await vatFilingView(
      db(),
      { burrowId: TEST_BURROW_ID, timeZone: 'Europe/Amsterdam', today: '2026-04-10' },
      adminRow,
      '2026-Q1',
    );
    expect(FinanceVatFilingView.parse(vf).readiness).toMatchObject({
      period: '2026-Q1',
      statementsCovered: true,
      unexplainedPayments: 1,
      waitingDocuments: 1,
      differencesOpen: 3,
      ready: false,
    });
    const vfOlder = await vatFilingView(
      db(),
      {
        burrowId: TEST_BURROW_ID,
        timeZone: 'Europe/Amsterdam',
        today: '2026-04-10',
        protocolMinor: FINANCE_MONEY_PICTURE_MINOR - 1,
      },
      adminRow,
      '2026-Q1',
    );
    expect(vfOlder.readiness).toBeUndefined();

    // Profit and loss CSV leaves out 4500 which netted to €0.00.
    const plCsv = await financeCsv(
      db(),
      adminRow,
      { report: 'profit_loss', from: '2026-01-01', to: '2026-04-10' },
      '2026-04-10',
    );
    expect(plCsv.csv).not.toContain('4500');
    expect(plCsv.csv).toContain('8000');

    // Period package seam: when `readMissingInvoices` returns rows, writes `accountant/missing-invoices.csv`.
    const chunks: Buffer[] = [];
    for await (const chunk of streamPeriodPackage(
      db(),
      financeArchive(t.services),
      TEST_BURROW_ID,
      adminRow,
      '2026-Q1',
      '2026-04-10',
      'Europe/Amsterdam',
      {
        readMissingInvoices: async () => [
          {
            bookingDate: '2026-03-15',
            counterpartyName: 'Acme Supplier B.V.',
            amount: -4_500,
            currency: 'EUR',
            description: 'Monthly hosting',
            daysWaiting: 26,
            bankLineId: 'fbl_test0001',
          },
        ],
      },
    )) {
      chunks.push(Buffer.from(chunk));
    }
    const zip = readZipEntries(Buffer.concat(chunks));
    const missingCsv = zip.get('accountant/missing-invoices.csv')?.bytes.toString('utf8');
    expect(missingCsv).toContain('Acme Supplier B.V.');
    expect(missingCsv).toContain('-45.00');
    const manifest = FinancePackageManifest.parse(
      JSON.parse(zip.get('manifest.json')?.bytes.toString('utf8') ?? '{}'),
    );
    expect(manifest.files.some((f) => f.path === 'accountant/missing-invoices.csv')).toBe(true);
  });
});

async function adminRowOf(id: string) {
  const [row] = await db().select().from(financeAdministrations).where(eq(financeAdministrations.id, id));
  if (!row) throw new Error('missing admin');
  return row;
}

async function bankLine(
  adminId: string,
  bankAccountId: string,
  statementId: string,
  day: string,
  amount: number,
) {
  const id = newId('financeBankLine');
  const now = new Date();
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId,
      statementId,
      lineHash: randomBytes(16).toString('hex'),
      bookingDate: day,
      amount,
      currency: 'EUR',
      counterpartyName: 'Voorbeeld Leverancier',
      description: 'Betaling',
      status: 'new',
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

/** The owner answers *For my accountant* (or *Decide later*) and posts it: the payment goes onto suspense. */
async function setAsideForAccountant(
  bankLineId: string,
  answer: 'for_accountant' | 'decide_later' = 'for_accountant',
) {
  const answered = await call('POST', `/bank/lines/${bankLineId}/answer`, {
    answer,
    expectedDraft: null,
  });
  expect(answered.statusCode, answered.body).toBe(200);
  const proposal = answered.json().proposal as { id: string; version: number };
  const approved = await call('POST', `/proposals/${proposal.id}/approve`, {
    expectedVersion: proposal.version,
    idempotencyKey: `k-${proposal.id}`,
  });
  expect(approved.statusCode, approved.body).toBe(200);
}

/** A document still asking “Which business?” (no business yet), stored on `storedOn`. */
async function unroutedDocument(issueDate: string, storedOn: string): Promise<string> {
  const id = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: null,
      kind: 'purchase_invoice',
      status: 'needs_review',
      fields: { ...emptyInvoiceFields(), invoiceNumber: `WB-${randomBytes(3).toString('hex')}`, issueDate },
      createdAt: new Date(storedOn),
      updatedAt: new Date(storedOn),
    });
  return id;
}

describe('everything counted before the books are complete or ready', () => {
  it('counts payments set aside for the accountant: they stop *Complete up to* and are named on the checklist', async () => {
    const admin = await createBusiness('SetAsideBV');
    const bank = await addBank(admin, 'NL61INGB0001234568', 'Main account');
    const st = await insertStatement(admin, bank, '2026-01-01', '2026-03-31', 0, 0);
    const line = await bankLine(admin, bank, st, '2026-02-10', -12_100);
    await setAsideForAccountant(line);

    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(FinanceBusinessFigures.parse(ov)).toBeTruthy();
    expect(ov?.completeUpTo).toEqual({
      upTo: '2026-02-09',
      blocker: { kind: 'set_aside_payments', count: 1, firstDay: '2026-02-10' },
    });
    // The accountant gets them in the package: they don't hold the checklist up.
    expect(ov?.periodReadiness).toMatchObject({
      period: '2026-Q1',
      unexplainedPayments: 0,
      setAsidePayments: 1,
      statementsCovered: true,
      ready: true,
    });
  });

  it('holds the checklist up while an owner who keeps their own books still has payments to decide', async () => {
    const admin = await createBusiness('OwnBooksBV', { officialFiler: 'whombat' });
    const bank = await addBank(admin, 'NL07INGB0001234573', 'Main account');
    const st = await insertStatement(admin, bank, '2026-01-01', '2026-03-31', 0, 0);
    const line = await bankLine(admin, bank, st, '2026-02-10', -12_100);
    await setAsideForAccountant(line, 'decide_later');

    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(ov?.periodReadiness).toMatchObject({
      unexplainedPayments: 0,
      setAsidePayments: 1,
      statementsCovered: true,
      ready: false,
    });
  });

  it('counts documents asking “Which business?” for every business, by their date or the day they came', async () => {
    const admin = await createBusiness('UnroutedBV');
    const bank = await addBank(admin, 'NL86INGB0001234569', 'Main account');
    await insertStatement(admin, bank, '2026-01-01', '2026-04-10', 0, 0);
    // An empty invoice date is no date: that one counts on the day it was stored.
    const ids = [
      await unroutedDocument('', '2026-03-03T09:00:00Z'),
      await unroutedDocument('2026-03-20', '2026-03-21T09:00:00Z'),
    ];

    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(ov?.completeUpTo).toEqual({
      upTo: '2026-03-02',
      blocker: { kind: 'unrouted_documents', count: 2, firstDay: '2026-03-03' },
    });
    expect(ov?.nextAction).toEqual({ kind: 'document', dossierId: ids[0] });
    expect(ov?.periodReadiness).toMatchObject({ waitingDocuments: 0, unroutedDocuments: 2, ready: false });
    // They count apart from the business's own documents, and leave the other tests' businesses alone.
    await db().delete(financeDossiers).where(inArray(financeDossiers.id, ids));
  });

  it('says statements stop on their last day rather than calling it a gap', async () => {
    const admin = await createBusiness('StopsBV');
    const bank = await addBank(admin, 'NL15INGB0001234570', 'Main account');
    await insertStatement(admin, bank, '2026-01-01', '2026-02-28', 0, 10_000);
    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(ov?.nextAction).toEqual({
      kind: 'statement',
      bankAccountId: bank,
      from: '2026-03-01',
      to: '2026-04-09',
    });
    expect(ov?.periodReadiness?.missingStatement).toEqual({
      bankAccountId: bank,
      name: 'Main account',
      from: '2026-03-01',
      to: '2026-03-31',
    });
    expect(ov?.completeUpTo).toEqual({
      upTo: '2026-02-28',
      blocker: { kind: 'statements_end', accountName: 'Main account', day: '2026-02-28' },
    });
  });

  it('waits for recent statements until the period has ended, then names only the missing days', async () => {
    const admin = await createBusiness('RecentStatement');
    const bank = await addBank(admin, 'NL26INGB0001234560', 'Current');
    await insertStatement(admin, bank, '2026-01-01', '2026-03-24', 0, 100);
    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-03-28', admin)).businesses[0];
    expect(ov?.nextAction).toEqual({ kind: 'wait_bank' });
    const later = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-01', admin)).businesses[0];
    expect(later?.periodReadiness).toMatchObject({
      ready: false,
      missingStatement: { bankAccountId: bank, from: '2026-03-25', to: '2026-03-31' },
    });
  });

  it('lets a business that starts within the quarter be ready from its own first day', async () => {
    const admin = await createBusiness('MidQuarterBV', { startDate: '2026-02-01' });
    const bank = await addBank(admin, 'NL37INGB0001234571', 'Main account');
    await insertStatement(admin, bank, '2026-02-01', '2026-03-31', 50_000, 50_000);
    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-10', admin)).businesses[0];
    expect(ov?.periodReadiness).toMatchObject({
      period: '2026-Q1',
      statementsCovered: true,
      statementGapsCount: 0,
    });
  });

  it('gives Reports the checklist Overview shows, for the cash scheme too, with the owner’s own due day', async () => {
    const admin = await createBusiness('CashSchemeBV', { vatCashScheme: true });
    const bank = await addBank(admin, 'NL59INGB0001234572', 'Main account');
    await insertStatement(admin, bank, '2026-01-01', '2026-03-31', 0, 0);
    const now = new Date();
    await db()
      .insert(financeDeadlines)
      .values({
        id: newId('financeDeadline'),
        burrowId: TEST_BURROW_ID,
        adminId: admin,
        kind: 'vat',
        period: '2026-Q1',
        dueDate: '2026-05-15',
        note: null,
        doneAt: null,
        createdAt: now,
        updatedAt: now,
      });
    const ctx = { burrowId: TEST_BURROW_ID, timeZone: 'Europe/Amsterdam', today: '2026-04-20' };
    const vf = FinanceVatFilingView.parse(await vatFilingView(db(), ctx, await adminRowOf(admin), '2026-Q1'));
    expect(vf.unavailable).toBe('cash_scheme');
    const ov = (await financeOverview(db(), TEST_BURROW_ID, '2026-04-20', admin)).businesses[0];
    expect(ov?.periodReadiness?.due).toBe('2026-05-15');
    expect(vf.readiness).toEqual(ov?.periodReadiness);
  });
});
