/**
 * Finance's To do and a document's payment (docs/architecture/finance.md): every subject that waits lands once in the
 * group of the effort it asks, a bank line whose invoice waits points to it (and the invoice to the line), the counts
 * cover every page, the list pages, narrows to a business, staging or an Inbox item's reason, and only the owner gets
 * in; a document's page names the bank line that pays it. Needs Postgres: what waits is rows in several tables, read
 * together in one snapshot, and drafts come from the booking commands.
 */
import { randomBytes } from 'node:crypto';
import { type InvoiceFields, newId } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { beforeAll, describe, expect, it } from 'vitest';
import { addTestMember } from '../channels/testing';
import {
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDifferences,
  financeDocuments,
  financeDossiers,
  financePeriods,
  financeQuestions,
} from '../db/schema/index';
import { FINANCE_TODO_SETUP_MINOR } from '@whombat/protocol/session';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { draftReadyDossiers } from './booking/dossiers';
import { financeCreateProposal } from './commands/booking';
import { financeTodo } from './todo';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let memberCookie = '';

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
  startDate: '2027-01-01',
  vatPeriod: 'quarter',
  vatFiling: 'returns' as const,
  officialFiler: 'accountant',
  officialFilerNote: null,
};

let holding = '';
let trading = '';
let holdingBank = '';
let acme = '';

const db = () => t.services.db;
const now = () => new Date();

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
  status: string,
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
      status,
      fields: invoice(fields),
      counterpartyId: acme,
      checks: [{ id: 'sums', ok: true, fields: [] }],
      createdAt: now(),
      updatedAt: now(),
      ...over,
    });
  return id;
}

async function ask(
  dossierId: string | null,
  reason: string,
  adminId: string | null = holding,
): Promise<string> {
  const id = newId('financeQuestion');
  await db().insert(financeQuestions).values({
    id,
    burrowId: TEST_BURROW_ID,
    dossierId,
    adminId,
    reason,
    status: 'open',
    dossierVersion: 1,
    createdAt: now(),
  });
  return id;
}

async function seedBankLine(line: {
  amount: number;
  bookingDate: string;
  description: string;
  counterpartyName?: string;
  counterpartyIban?: string | null;
  transactionCount?: number | null;
  adminId?: string;
  bankAccountId?: string;
}): Promise<string> {
  const adminId = line.adminId ?? holding;
  const bankAccountId = line.bankAccountId ?? holdingBank;
  const statementId = newId('financeStatement');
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
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId,
    documentId,
    statementRef: statementId,
    fromDate: line.bookingDate,
    toDate: line.bookingDate,
    openingBalance: 0,
    closingBalance: line.amount,
    currency: 'EUR',
    createdAt: now(),
  });
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId,
      bookingDate: line.bookingDate,
      amount: line.amount,
      currency: 'EUR',
      counterpartyName: line.counterpartyName ?? null,
      counterpartyIban: line.counterpartyIban ?? null,
      description: line.description,
      transactionCount: line.transactionCount ?? null,
      lineHash: randomBytes(16).toString('hex'),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

interface Item {
  key: string;
  group: string;
  kind: string;
  administrationId: string | null;
  date: string | null;
  checksOk: boolean | null;
  suggestedAdministrationId: string | null;
  duplicateOf: { id: string } | null;
  related: { dossier: { id: string } | null; bankLine: { id: string } | null } | null;
  proposal: { id: string; problems: string[] } | null;
  question: { reason: string } | null;
  paymentsHere?: number;
}

async function todo(
  query = '',
): Promise<{ items: Item[]; nextCursor: string | null; counts: Record<string, number> }> {
  const res = await call('GET', `/todo${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

/** What waits, by subject. */
const ids = {
  fieldsRight: '',
  fieldsWrong: '',
  staged: '',
  stagedQuestion: '',
  drafted: '',
  original: '',
  copy: '',
  copyQuestion: '',
  mismatch: '',
  mismatchQuestion: '',
  reading: '',
  freeLine: '',
  paysLine: '',
  difference: '',
};

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  memberCookie = (await sessionFor(t.services, await addTestMember(t, 'Noor', 'work', IDS.mara))).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  holding = (await call('POST', '/administrations', ADMINISTRATION)).json().administration.id;
  trading = (
    await call('POST', '/administrations', {
      ...ADMINISTRATION,
      name: 'Trading',
      legalName: 'Example Trading B.V.',
    })
  ).json().administration.id;
  const bank = await call('PUT', `/administrations/${holding}/bank-accounts`, {
    iban: 'NL91ABNA0417164300',
    name: 'Zakelijke rekening',
    accountCode: '1100',
  });
  expect(bank.statusCode, bank.body).toBe(200);
  holdingBank = bank.json().bankAccount.id;
  acme = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id: acme,
      burrowId: TEST_BURROW_ID,
      name: 'Acme Supplies B.V.',
      nameNorm: 'acme supplies',
      country: 'NL',
      defaultAccountCode: { [holding]: '4220' },
      createdAt: now(),
      updatedAt: now(),
    });

  ids.fieldsRight = await seedDossier('needs_review', {
    invoiceNumber: '2027-0412',
    issueDate: '2027-02-03',
    totalGross: 12_100,
  });
  ids.fieldsWrong = await seedDossier(
    'needs_review',
    { invoiceNumber: '2027-0413', issueDate: '2027-02-04', totalGross: 5_000 },
    { checks: [{ id: 'sums', ok: false, fields: ['totalGross'] }] },
  );
  ids.staged = await seedDossier(
    'needs_review',
    { invoiceNumber: 'S-1', issueDate: '2027-02-01', totalGross: 999 },
    {
      adminId: null,
      routing: {
        decision: 'ask',
        rule: null,
        evidence: [],
        candidates: [holding],
        reason: 'weak_only',
      },
    },
  );
  ids.stagedQuestion = await ask(ids.staged, 'choose_administration', null);
  ids.drafted = await seedDossier('ready', {
    invoiceNumber: '2027-0001',
    issueDate: '2027-01-10',
    totalNet: 10_000,
    totalVat: 2_100,
    totalGross: 12_100,
    vat: [{ vatCode: null, rate: '21', base: 10_000, vat: 2_100 }],
  });
  expect(
    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [ids.drafted] }),
  ).toEqual({ drafts: 1 });
  ids.original = await seedDossier('booked', { invoiceNumber: '2027-0200', issueDate: '2027-01-05' });
  ids.copy = await seedDossier(
    'duplicate',
    { invoiceNumber: '2027-0200', issueDate: '2027-01-05' },
    { duplicateOf: ids.original },
  );
  ids.copyQuestion = await ask(ids.copy, 'possible_duplicate');
  ids.mismatch = await seedDossier(
    'needs_review',
    { invoiceNumber: '2027-0300', issueDate: '2027-03-01', totalGross: 700 },
    { checks: [{ id: 'sums', ok: false, fields: [] }] },
  );
  ids.mismatchQuestion = await ask(ids.mismatch, 'amounts_mismatch');
  ids.reading = await seedDossier('new', { invoiceNumber: '2027-0500' });
  ids.freeLine = await seedBankLine({
    amount: -4_500,
    bookingDate: '2027-02-10',
    description: 'Huur februari',
  });
  ids.paysLine = await seedBankLine({
    amount: -12_100,
    bookingDate: '2027-02-12',
    description: 'Factuur 2027-0412',
  });
  ids.difference = newId('financeDifference');
  await db().insert(financeDifferences).values({
    id: ids.difference,
    burrowId: TEST_BURROW_ID,
    adminId: holding,
    periodKey: '2027-Q1',
    scope: 'vat_rubric',
    key: '5b',
    ours: 2_100,
    theirs: 2_000,
    status: 'open',
    createdAt: now(),
    updatedAt: now(),
  });
});

describe('To do', () => {
  it('puts every subject once in the group of the effort it asks, in the list’s order', async () => {
    const list = await todo();
    const placed = list.items.map((i) => [i.key.slice(0, 2), i.group]);
    expect(list.items.map((i) => i.group)).toEqual(
      [...list.items.map((i) => i.group)].sort(
        (a, b) => ['ready', 'choice', 'look'].indexOf(a) - ['ready', 'choice', 'look'].indexOf(b),
      ),
    );
    const at = (key: string) => list.items.find((i) => i.key === key);
    const [draft] = list.items.filter((i) => i.kind === 'draft');
    expect(draft).toMatchObject({ group: 'ready', proposal: { problems: [] } });
    expect(at(`d:${ids.fieldsRight}`)).toMatchObject({ group: 'choice', kind: 'dossier', checksOk: true });
    expect(at(`d:${ids.fieldsWrong}`)).toMatchObject({ group: 'look', checksOk: false });
    expect(at(`q:${ids.stagedQuestion}`)).toMatchObject({
      group: 'choice',
      administrationId: null,
      suggestedAdministrationId: holding,
      date: '2027-02-01',
    });
    expect(at(`q:${ids.copyQuestion}`)).toMatchObject({ group: 'choice', duplicateOf: { id: ids.original } });
    expect(at(`q:${ids.mismatchQuestion}`)).toMatchObject({
      group: 'look',
      question: { reason: 'amounts_mismatch' },
    });
    expect(at(`b:${ids.freeLine}`)).toMatchObject({ group: 'choice', kind: 'bank_line', related: null });
    expect(at(`f:${ids.difference}`)).toMatchObject({
      group: 'look',
      kind: 'difference',
      date: '2027-03-31',
    });
    // Nothing shows twice: a question stands for its dossier, a draft for its dossier, and settled things never show.
    for (const hidden of [ids.mismatch, ids.drafted, ids.original, ids.copy, ids.reading])
      expect(at(`d:${hidden}`), hidden).toBeUndefined();
    expect(new Set(list.items.map((i) => i.key)).size).toBe(list.items.length);
    // The payment of an invoice that waits waits under the invoice's row.
    expect(at(`b:${ids.paysLine}`)).toBeUndefined();
    expect(placed).toHaveLength(8);
    expect(list.counts).toEqual({ ready: 1, choice: 4, look: 3, reading: 1 });
  });

  it('pairs a bank line with the invoice it pays: the invoice’s row names it, the line waits under it', async () => {
    const list = await todo();
    expect(list.items.find((i) => i.key === `b:${ids.paysLine}`)).toBeUndefined();
    expect(list.items.find((i) => i.key === `d:${ids.fieldsRight}`)).toMatchObject({
      related: { dossier: null, bankLine: { id: ids.paysLine } },
      paymentsHere: 1,
    });
    // An app from before keeps the line's own row, asking a look and pointing to the invoice.
    const older = await financeTodo(db(), TEST_BURROW_ID, { limit: 50 }, FINANCE_TODO_SETUP_MINOR - 1);
    expect(older.items.find((i) => i.key === `b:${ids.paysLine}`)).toMatchObject({
      group: 'look',
      related: { dossier: { id: ids.fieldsRight }, bankLine: null },
    });
  });

  it('pages through every item with the same counts, and narrows by group, business, staging and reason', async () => {
    const all = (await todo()).items.map((i) => i.key);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await todo(`?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(page.counts).toEqual({ ready: 1, choice: 4, look: 3, reading: 1 });
      seen.push(...page.items.map((i) => i.key));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all);
    expect((await todo('?group=look')).items.every((i) => i.group === 'look')).toBe(true);
    const staging = await todo('?staging=true');
    expect(staging.items.map((i) => i.key)).toEqual([`q:${ids.stagedQuestion}`]);
    expect(staging.counts).toEqual({ ready: 0, choice: 1, look: 0, reading: 0 });
    expect((await todo(`?administrationId=${trading}`)).items).toEqual([]);
    expect((await todo(`?administrationId=${holding}`)).items).toHaveLength(7);
    const reason = await todo('?reason=amounts_mismatch');
    expect(reason.items.map((i) => i.key)).toEqual([`q:${ids.mismatchQuestion}`]);
    expect(reason.counts.look).toBe(3);
  });

  it('lets only the owner in', async () => {
    const res = await call('GET', '/todo', undefined, memberCookie);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.details.code).toBe('owner_only');
  });
});

describe('a document’s payment', () => {
  it('names the bank line still to book that pays it, and none for an invoice nothing pays', async () => {
    const paid = await call('GET', `/dossiers/${ids.fieldsRight}`);
    expect(paid.statusCode, paid.body).toBe(200);
    expect(paid.json().payment).toMatchObject({ bankLine: { id: ids.paysLine }, proposal: null });
    expect((await call('GET', `/dossiers/${ids.fieldsWrong}`)).json().payment).toBeNull();
  });

  it('names the bank line whose draft settles its item once the invoice is booked', async () => {
    const [draft] = (await todo()).items.filter((i) => i.kind === 'draft');
    const approved = await call('POST', `/proposals/${draft?.proposal?.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: `approve-${draft?.proposal?.id}`,
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const line = await seedBankLine({
      amount: -12_100,
      bookingDate: '2027-02-20',
      description: 'Factuur 2027-0001',
    });
    const asked = await call('POST', `/bank/lines/${line}/act`, { action: 'propose' });
    expect(asked.statusCode, asked.body).toBe(200);
    const payment = (await call('GET', `/dossiers/${ids.drafted}`)).json().payment;
    expect(payment).toMatchObject({
      bankLine: { id: line, status: 'proposed' },
      proposal: { status: 'draft' },
    });
    // The draft payment is To do's now, ready to book, and the line isn't a line to choose for any more.
    const list = await todo();
    expect(list.items.find((i) => i.key === `b:${line}`)).toBeUndefined();
    expect(list.items.find((i) => i.proposal?.id === payment.proposal.id)?.group).toBe('ready');
  });
});

describe('live look reasons, bank-line notes, draftAccount and minor-35 gating', () => {
  it('surfaces draft lookReasons/refuses/items, draftAccount and bank-line notes across todo, bankLines and proposals, omitting them below minor 36', async () => {
    const tradingBankRes = await call('PUT', `/administrations/${trading}/bank-accounts`, {
      iban: 'NL44RABO0123456789',
      name: 'Trading Bank',
      accountCode: '1100',
    });
    expect(tradingBankRes.statusCode, tradingBankRes.body).toBe(200);
    const tradingBank = tradingBankRes.json().bankAccount.id as string;

    // 1. Pre-start line on Trading (nothing booked yet -> canChangeStartDate: true) vs Holding (already booked -> false).
    const tradingBeforeStart = await seedBankLine({
      amount: -2_000,
      bookingDate: '2026-12-20',
      description: 'Old trading payment',
      adminId: trading,
      bankAccountId: tradingBank,
    });
    const holdingBeforeStart = await seedBankLine({
      amount: -2_000,
      bookingDate: '2026-12-20',
      description: 'Old holding payment',
    });

    // 2. Closed month line on Trading (2027-01 closed).
    await db().insert(financePeriods).values({
      burrowId: TEST_BURROW_ID,
      adminId: trading,
      startsOn: '2027-01-01',
      endsOn: '2027-01-31',
      status: 'closed',
      closedAt: now(),
      closedBy: IDS.mara,
    });
    const tradingClosed = await seedBankLine({
      amount: -3_000,
      bookingDate: '2027-01-15',
      description: 'In closed month',
      adminId: trading,
      bankAccountId: tradingBank,
    });

    // 3. Batch line (3 payments) and a line whose reference hits only a settled item (2027-0001 on Holding, paid for 8_800
    //    via a different amount so it doesn't collide with the unbooked 12_100 dossier).
    const batchLine = await seedBankLine({
      amount: -9_000,
      bookingDate: '2027-02-22',
      description: 'Batch salaries',
      transactionCount: 3,
      adminId: trading,
      bankAccountId: tradingBank,
    });
    const settledRefLine = await seedBankLine({
      amount: -7_777,
      bookingDate: '2027-02-23',
      description: 'Tweede betaling Factuur 2027-0001',
      counterpartyName: 'Acme Supplies B.V.',
    });

    // 4. Draft naming an item not in the books yet (refused by checkDraftFits -> look + refuses + items inBooks: false).
    const missingLine = await seedBankLine({
      amount: -5_000,
      bookingDate: '2027-02-24',
      description: 'Deposit 2027-NOTBOOKED',
      adminId: trading,
      bankAccountId: tradingBank,
    });
    const missingRef = itemRefFor(acme, '2027-NOTBOOKED') as string;
    const missingDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: trading,
      bankLineId: missingLine,
      kind: 'bank',
      entryDate: '2027-02-24',
      description: 'Deposit',
      counterpartyId: acme,
      invoiceNumber: '2027-NOTBOOKED',
      lines: [
        {
          accountCode: '1100',
          debit: 0,
          credit: 5_000,
          description: 'Bank',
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
          bankLineId: missingLine,
        },
        {
          accountCode: '1600',
          debit: 5_000,
          credit: 0,
          description: 'Payables',
          vatCode: null,
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: acme,
          itemRef: missingRef,
          documentId: null,
          bankLineId: null,
        },
      ],
    });
    expect(missingDraft.status).toBe('ok');
    if (missingDraft.status !== 'ok') return;

    // Check To do at minor 36 (default).
    const tradingTodo = await financeTodo(db(), TEST_BURROW_ID, { administrationId: trading, limit: 50 }, 36);
    const byKey = (k: string) => tradingTodo.items.find((i) => i.key === k);
    expect(byKey(`b:${tradingBeforeStart}`)).toMatchObject({
      group: 'look',
      bankLine: { notes: [{ code: 'before_start', canChangeStartDate: true }] },
    });
    expect(byKey(`b:${tradingClosed}`)).toMatchObject({
      group: 'look',
      bankLine: { notes: [{ code: 'closed_period' }] },
    });
    expect(byKey(`b:${batchLine}`)).toMatchObject({
      group: 'choice',
      bankLine: { transactionCount: 3, notes: [{ code: 'batch_line', transactionCount: 3 }] },
    });
    expect(byKey(`p:${missingDraft.result.id}`)).toMatchObject({
      group: 'look',
      draftAccount: { code: '1600' },
      proposal: {
        refuses: true,
        lookReasons: [{ code: 'item_not_in_books', itemRef: missingRef, side: 'payable' }],
        items: [
          { itemRef: missingRef, side: 'payable', counterpartyName: 'Acme Supplies B.V.', inBooks: false },
        ],
      },
    });

    // Holding already has a posted entry -> before_start says canChangeStartDate: false, and settledRefLine gets settled_reference.
    const holdingTodo = await financeTodo(db(), TEST_BURROW_ID, { administrationId: holding, limit: 50 }, 36);
    expect(holdingTodo.items.find((i) => i.key === `b:${holdingBeforeStart}`)).toMatchObject({
      group: 'look',
      bankLine: { notes: [{ code: 'before_start', canChangeStartDate: false }] },
    });
    expect(holdingTodo.items.find((i) => i.key === `b:${settledRefLine}`)).toMatchObject({
      group: 'choice',
      bankLine: { notes: [{ code: 'settled_reference', itemRef: itemRefFor(acme, '2027-0001') }] },
    });

    // At minor 35, placement still puts blocked lines & refused drafts in `look`, yet every new field is omitted.
    const minor35 = await financeTodo(db(), TEST_BURROW_ID, { administrationId: trading, limit: 50 }, 35);
    const m35Before = minor35.items.find((i) => i.key === `b:${tradingBeforeStart}`);
    expect(m35Before?.group).toBe('look');
    expect(m35Before?.bankLine).not.toHaveProperty('notes');
    expect(m35Before?.bankLine).not.toHaveProperty('transactionCount');
    expect(m35Before).not.toHaveProperty('draftAccount');
    const m35Draft = minor35.items.find((i) => i.key === `p:${missingDraft.result.id}`);
    expect(m35Draft?.group).toBe('look');
    expect(m35Draft?.proposal).not.toHaveProperty('lookReasons');
    expect(m35Draft?.proposal).not.toHaveProperty('refuses');
    expect(m35Draft?.proposal).not.toHaveProperty('items');
    expect(m35Draft?.proposal).not.toHaveProperty('origin');

    // `finance.bankLines` returns the same line notes and draft lookReasons/refuses/items in one snapshot.
    const bankLinesRes = await call('GET', `/bank/lines?administrationId=${trading}&open=true`);
    expect(bankLinesRes.statusCode, bankLinesRes.body).toBe(200);
    const bankBody = bankLinesRes.json();
    expect(bankBody.lines.find((l: { id: string }) => l.id === batchLine)).toMatchObject({
      transactionCount: 3,
      notes: [{ code: 'batch_line', transactionCount: 3 }],
    });
    expect(bankBody.lines.find((l: { id: string }) => l.id === tradingBeforeStart)).toMatchObject({
      notes: [{ code: 'before_start', canChangeStartDate: true }],
    });
    expect(bankBody.proposals.find((p: { id: string }) => p.id === missingDraft.result.id)).toMatchObject({
      refuses: true,
      lookReasons: [{ code: 'item_not_in_books', itemRef: missingRef, side: 'payable' }],
      items: [{ itemRef: missingRef, inBooks: false }],
    });

    // `finance.proposalsGet` and `finance.proposalsList` return live lookReasons, refuses and items.
    const propGet = await call('GET', `/proposals/${missingDraft.result.id}`);
    expect(propGet.statusCode, propGet.body).toBe(200);
    expect(propGet.json().proposal).toMatchObject({
      refuses: true,
      lookReasons: [{ code: 'item_not_in_books', itemRef: missingRef, side: 'payable' }],
      items: [{ itemRef: missingRef, inBooks: false }],
    });

    const propList = await call('GET', `/proposals?administrationId=${trading}&status=draft`);
    expect(propList.statusCode, propList.body).toBe(200);
    expect(
      propList.json().proposals.find((p: { id: string }) => p.id === missingDraft.result.id),
    ).toMatchObject({
      refuses: true,
      lookReasons: [{ code: 'item_not_in_books', itemRef: missingRef, side: 'payable' }],
      items: [{ itemRef: missingRef, inBooks: false }],
    });
  });
});
