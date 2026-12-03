/**
 * Integration tests for re-matching after bookings (release A2) and the double check on costs (release C2's check):
 * - a payment that names an invoice booked after it is drafted against it (and supersedes an unedited *For my
 *   accountant* answer), and not when it pays more than is open, is dated before the invoice, is contested by another
 *   payment (by its reference, also in full-width characters, or by the IBAN and exact amount), names a short
 *   reference without the IBAN, once had a draft of that item the owner rejected or reversed, or its item has two
 *   documents; a payment reference names it too; the lines are found before the write lock and only those are read
 *   under it; only a line that could take the item contests it (not one drafted for another invoice, also in the same
 *   run, nor one in another currency);
 * - a cost draft waits while a document of the same supplier has exactly its amount (`look` and approval agree), the
 *   document's draft waits while the payment's cost booking stands, *Different purchase* frees both for that cost
 *   booking only, *Same purchase* puts a pending cost aside (drafting the payment of a booked document when what is
 *   open takes it, else saying the payment waits) or reverses a posted one and frees nothing, a booking that carries
 *   its own document is never held against it nor undone by *Same purchase*, two suppliers sharing an invoice number
 *   never hold, a booking that isn't simple can't be undone, stale answers are refused, an amount-only pair holds
 *   nothing, every hold and pair is listed for the accountant (the report and its CSV), and a session below the minor
 *   never sees the hold.
 *
 * Needs Postgres: open items, reservations, the write lock, approval and reversal run against real journal rows and
 * the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type FinanceProposal, type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import {
  FINANCE_COST_ANSWERS_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_REMATCH_MINOR,
} from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  financeAccounts,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import {
  financeApproveProposal,
  financeBankAnswer,
  financeCreateProposal,
  financeRejectProposal,
  financeReverseEntry,
} from '../commands/booking';
import { normalizeCounterpartyName } from '../counterparties';
import { financeSigner } from '../principal';
import { purchasePairItems } from '../reports/accountant-pairs';
import { readBankLineAnswers } from './answers-read';
import { financePurchasePair } from './pairs-command';
import { proposalView } from './proposals';
import { financeRematchItems, listenForBookedItems, rematchCandidateLines } from './rematch';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const db = () => t.services.db;
const key = () => `k_${randomBytes(8).toString('hex')}`;
let owner = '';
let adminId = '';
let bankAccountId = '';
let statementId = '';
let expenseCode = '';
let payablesCode = '';
let suspenseCode = '';
let seq = 0;
const names = new Map<string, string>();

const OWN_IBAN = 'NL91ABNA0417164300';
const SUPPLIER_IBAN = 'NL29BANK0101010101';
const OTHER_IBAN = 'NL48BANK0999888777';
const QUILL_IBAN = 'NL25BANK0111222333';
const HOST_IBAN = 'NL23BANK0222333444';
const GUARD_IBAN = 'NL21BANK0333444555';
const ALPHA_IBAN = 'NL19BANK0444555666';
const BETA_IBAN = 'NL17BANK0555666777';
const GRANITE_IBAN = 'NL15BANK0666777888';
const SHOP_IBAN = 'NL56BANK0555444333';
const HARBOUR_IBAN = 'NL74BANK0777111222';
const SAVINGS_IBAN = 'NL93BANK0777222333';
const SISTER_IBAN = 'NL15BANK0777333444';
const RIDGE_IBAN = 'NL34BANK0777444555';
const TAX_OFFICE_IBAN = 'NL04RABO0200112244';

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

function pLine(
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine {
  return {
    accountCode,
    debit,
    credit,
    description: '',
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

async function counterparty(name: string, ibans: string[] = []): Promise<string> {
  const id = newId('financeCounterparty');
  names.set(id, name);
  await db()
    .insert(financeCounterparties)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: normalizeCounterpartyName(name),
      ibans,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return id;
}

/** A purchase invoice booked the way the owner books one (its draft approved, `invoiceNumber` as written). */
async function openItem(
  cpId: string,
  invoiceNumber: string,
  open: number,
  entryDate = '2026-04-01',
  paymentReference: string | null = null,
): Promise<string> {
  const doc = await dossier({
    cpId,
    name: names.get(cpId) ?? 'Supplier',
    totalGross: open,
    issueDate: entryDate,
    invoiceNumber,
    paymentReference,
  });
  const out = await approve(await documentDraft(doc, cpId, invoiceNumber, open, entryDate));
  if (out.status !== 'ok') throw new Error(`booking failed: ${JSON.stringify(out)}`);
  return itemRefFor(cpId, invoiceNumber) as string;
}

async function bankLine(opts: {
  amount: number;
  bookingDate?: string;
  counterpartyName?: string | null;
  counterpartyIban?: string | null;
  description?: string;
  transactionCount?: number | null;
  currency?: string;
}): Promise<string> {
  const id = newId('financeBankLine');
  const now = new Date();
  seq += 1;
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId,
      bookingDate: opts.bookingDate ?? '2026-04-10',
      amount: opts.amount,
      currency: opts.currency ?? 'EUR',
      counterpartyName: opts.counterpartyName === undefined ? 'Paperclip Supplies' : opts.counterpartyName,
      counterpartyIban: opts.counterpartyIban === undefined ? SUPPLIER_IBAN : opts.counterpartyIban,
      description: opts.description ?? `Card payment ${seq}`,
      transactionCount: opts.transactionCount ?? null,
      lineHash: `pairs-line-${seq}`,
      status: 'new',
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

async function dossier(opts: {
  cpId: string;
  name: string;
  kind?: 'purchase_invoice' | 'receipt';
  totalGross: number;
  issueDate: string;
  invoiceNumber?: string | null;
  paymentReference?: string | null;
  status?: string;
}): Promise<string> {
  const id = newId('financeDossier');
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: opts.kind === 'receipt' ? 'receipt' : 'invoice',
    invoiceNumber: opts.invoiceNumber ?? null,
    paymentReference: opts.paymentReference ?? null,
    issueDate: opts.issueDate,
    currency: 'EUR',
    totalGross: opts.totalGross,
    totalNet: opts.totalGross,
    totalVat: 0,
    supplier: { ...emptyInvoiceFields().supplier, name: opts.name },
  };
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      kind: opts.kind ?? 'purchase_invoice',
      status: opts.status ?? 'ready',
      counterpartyId: opts.cpId,
      fields,
      checks: [],
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return id;
}

async function create(input: {
  kind: 'bank' | 'purchase' | 'memorial';
  entryDate: string;
  lines: ProposalLine[];
  bankLineId?: string;
  dossierId?: string;
  counterpartyId?: string;
  invoiceNumber?: string;
}) {
  const out = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    description: 'Test',
    ...input,
  });
  if (out.status !== 'ok') throw new Error(`create failed: ${JSON.stringify(out)}`);
  return out.result;
}

const costDraft = (lineId: string, amount: number, entryDate = '2026-04-10') =>
  create({
    kind: 'bank',
    entryDate,
    bankLineId: lineId,
    lines: [
      pLine('1100', 0, amount, { bankLineId: lineId }),
      pLine(expenseCode, amount, 0, { bankLineId: lineId, vatCode: 'none' }),
    ],
  });

const documentDraft = (dossierId: string, cpId: string, number: string, amount: number, entryDate: string) =>
  create({
    kind: 'purchase',
    entryDate,
    dossierId,
    counterpartyId: cpId,
    invoiceNumber: number,
    lines: [
      pLine(expenseCode, amount, 0, { vatCode: 'none' }),
      pLine(payablesCode, 0, amount, { counterpartyId: cpId, itemRef: itemRefFor(cpId, number) }),
    ],
  });

const approve = (p: { id: string; version: number }) =>
  t.commit(IDS.mara, financeApproveProposal, {
    proposalId: p.id,
    expectedVersion: p.version,
    idempotencyKey: key(),
  });

async function view(proposalId: string, minor?: number): Promise<FinanceProposal> {
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  if (!row) throw new Error('no proposal');
  return proposalView(db(), row, minor);
}

/** The pair's answer, as To do sends it. */
const pairAnswer = (
  reason: {
    dossierId: string;
    dossierVersion: number;
    bankLineId: string;
    costProposalId: string;
    costVersion: number;
  },
  answer: 'different' | 'same',
) =>
  t.commit(IDS.mara, financePurchasePair, {
    administrationId: adminId,
    dossierId: reason.dossierId,
    dossierVersion: reason.dossierVersion,
    bankLineId: reason.bankLineId,
    cost: { proposalId: reason.costProposalId, version: reason.costVersion },
    answer,
  });

async function heldBy(proposalId: string) {
  const reason = (await view(proposalId)).lookReasons?.find((r) => r.code === 'same_purchase');
  return reason?.code === 'same_purchase' ? reason : null;
}

async function reverse(proposalId: string) {
  const [row] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
  const out = await t.commit(IDS.mara, financeReverseEntry, {
    entryId: row?.entryId as string,
    entryDate: row?.entryDate as string,
    reason: 'Test',
    idempotencyKey: key(),
  });
  if (out.status !== 'ok') throw new Error(`reversal failed: ${JSON.stringify(out)}`);
}

async function lineRow(id: string) {
  const [row] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, id));
  if (!row) throw new Error('no line');
  return row;
}

/** Re-matches as the listener does: the lines found before the lock, or only `lineIds` when given. */
async function rematch(itemRefs: string[], lineIds?: string[]): Promise<string[]> {
  const found = lineIds ?? (await rematchCandidateLines(db(), TEST_BURROW_ID, adminId, itemRefs)) ?? [];
  if (found.length === 0) return [];
  const signer = await financeSigner(t.services, TEST_BURROW_ID);
  const out = await t.services.pipeline.commit(
    financeRematchItems,
    { adminId, itemRefs, lineIds: found },
    { burrowId: TEST_BURROW_ID, actorId: signer },
  );
  if (out.status !== 'ok') throw new Error(`rematch failed: ${JSON.stringify(out)}`);
  return out.result.proposalIds;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const created = await call('POST', '/administrations', {
    name: 'PairCo',
    legalName: 'PairCo Example B.V.',
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: 'NL000099998B57',
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2026-01-01',
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(created.statusCode, created.body).toBe(201);
  adminId = created.json().administration.id as string;
  const accounts = (await call('GET', `/administrations/${adminId}/accounts`)).json().accounts as Array<{
    id: string;
    code: string;
    type: string;
    role: string | null;
  }>;
  const expense = accounts.find((a) => a.type === 'expense' && !a.role);
  const payables = accounts.find((a) => a.role === 'payables');
  const suspense = accounts.find((a) => a.role === 'suspense');
  if (!expense || !payables || !suspense) throw new Error('chart incomplete');
  expenseCode = expense.code;
  payablesCode = payables.code;
  suspenseCode = suspense.code;
  const bank = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    name: 'Main Bank',
    iban: OWN_IBAN,
    currency: 'EUR',
    accountCode: '1100',
  });
  expect(bank.statusCode, bank.body).toBe(200);
  bankAccountId = bank.json().bankAccount.id as string;
  const docId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const now = new Date();
  await db()
    .insert(financeDocuments)
    .values({
      id: docId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 64,
      mediaType: 'application/xml',
      originalName: 'stmt.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now,
      textExtracted: false,
      createdAt: now,
      updatedAt: now,
    });
  statementId = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId,
    documentId: docId,
    statementRef: 'STMT-PAIRS-1',
    fromDate: '2026-01-01',
    toDate: '2026-12-31',
    openingBalance: 0,
    closingBalance: 0,
    currency: 'EUR',
    createdAt: now,
  });
});

describe('re-matching after bookings', () => {
  it('drafts the payment that names an invoice booked after it, superseding an unedited parked answer', async () => {
    const cp = await counterparty('Lantern Tools', [OTHER_IBAN]);
    const lineA = await bankLine({
      amount: -12100,
      counterpartyName: 'Lantern Tools',
      counterpartyIban: null,
      description: 'Invoice LT-2026-0815',
    });
    const lineB = await bankLine({
      amount: -5000,
      counterpartyName: 'Lantern Tools',
      counterpartyIban: null,
      description: 'Ref LT-2026-0816',
    });
    // Line B waits with Finance's unedited *For my accountant* answer.
    const [answer] = await db()
      .insert(financeProposals)
      .values({
        id: newId('financeProposal'),
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: lineB,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-04-10',
        description: 'For my accountant',
        lines: [
          pLine('1100', 0, 5000, { bankLineId: lineB }),
          pLine(suspenseCode, 5000, 0, { bankLineId: lineB }),
        ],
        madeBy: 'person',
        origin: { kind: 'answer', answer: 'for_accountant' },
        edited: false,
        linesBy: 'person',
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: answer?.id })
      .where(eq(financeBankLines.id, lineB));

    // Booking each invoice hands its item to the listener, which drafts the payment that came first.
    const stop = listenForBookedItems();
    let refA = '';
    let refB = '';
    try {
      refA = await openItem(cp, 'LT-2026-0815', 12100);
      refB = await openItem(cp, 'LT-2026-0816', 5000);
      await t.services.background.settle();
    } finally {
      stop();
    }
    for (const [line, ref] of [
      [lineA, refA],
      [lineB, refB],
    ] as const) {
      const row = await lineRow(line);
      expect(row.status).toBe('proposed');
      const p = await view(row.proposalId as string);
      expect(p.origin).toEqual({ kind: 'match' });
      expect(p.madeBy).toBe('rule');
      expect(p.lines.some((l) => l.itemRef === ref)).toBe(true);
    }
    const [old] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, answer?.id as string));
    expect(old?.status).toBe('superseded');
    // Running again drafts nothing new.
    expect(await rematch([refA, refB])).toEqual([]);
  });

  it('drafts nothing when the payment pays more than is open, came first, is a batch or names a short reference', async () => {
    const cp = await counterparty('Copper Kettle');
    const over = await bankLine({
      amount: -9000,
      counterpartyName: 'Copper Kettle',
      description: 'CK-2026-0001',
    });
    const early = await bankLine({
      amount: -3000,
      bookingDate: '2026-03-20',
      counterpartyName: 'Copper Kettle',
      description: 'CK-2026-0002',
    });
    const batch = await bankLine({
      amount: -4000,
      counterpartyName: 'Copper Kettle',
      description: 'CK-2026-0003',
      transactionCount: 3,
    });
    const short = await bankLine({
      amount: -2500,
      counterpartyName: 'Copper Kettle',
      counterpartyIban: null,
      description: 'nr 4411',
    });
    const refs = [
      await openItem(cp, 'CK-2026-0001', 8000),
      await openItem(cp, 'CK-2026-0002', 3000),
      await openItem(cp, 'CK-2026-0003', 4000),
      await openItem(cp, '4411', 2500),
    ];
    expect(await rematch(refs)).toEqual([]);
    for (const id of [over, early, batch, short]) expect((await lineRow(id)).status).toBe('new');
  });

  it('leaves an item two payments name, and one whose draft the owner rejected before', async () => {
    const cp = await counterparty('Birch Lane Print');
    const first = await bankLine({
      amount: -2000,
      counterpartyName: 'Birch Lane Print',
      description: 'BLP-2026-0100',
    });
    const second = await bankLine({
      amount: -2000,
      counterpartyName: 'Birch Lane Print',
      description: 'BLP-2026-0100 again',
    });
    const ref = await openItem(cp, 'BLP-2026-0100', 2000);
    expect(await rematch([ref])).toEqual([]);
    expect((await lineRow(first)).status).toBe('new');
    expect((await lineRow(second)).status).toBe('new');

    const rejected = await bankLine({
      amount: -1500,
      counterpartyName: 'Birch Lane Print',
      description: 'BLP-2026-0200',
    });
    const ref2 = await openItem(cp, 'BLP-2026-0200', 1500);
    expect(await rematch([ref2])).toHaveLength(1);
    const draft = await view((await lineRow(rejected)).proposalId as string);
    const out = await t.commit(IDS.mara, financeRejectProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
    });
    expect(out.status).toBe('ok');
    expect(await rematch([ref2])).toEqual([]);
  });
  it('finds the lines before the write lock by the reference as the matcher reads it, and reads only those under it', async () => {
    const cp = await counterparty('Quill Works', [QUILL_IBAN]);
    // A backlog whose words hold “12” and “2026” over and over.
    for (let i = 0; i < 30; i += 1) {
      await bankLine({
        amount: -(1000 + i),
        counterpartyName: 'Someone Else',
        counterpartyIban: null,
        description: `Order 12-${i} of 12-03-2026 ref 2026${i}12`,
      });
    }
    // A number too short to be named finds no line by its words; the IBAN with exactly what is open finds one, which
    // could contest the item but never drafts on its own.
    const shortRef = await openItem(cp, 'F-12', 7700);
    expect(await rematchCandidateLines(db(), TEST_BURROW_ID, adminId, [shortRef])).toEqual([]);
    const byIban = await bankLine({
      amount: -7700,
      counterpartyName: 'Quill Works',
      counterpartyIban: QUILL_IBAN,
      description: 'Payment',
    });
    expect(await rematchCandidateLines(db(), TEST_BURROW_ID, adminId, [shortRef])).toEqual([byIban]);
    expect(await rematch([shortRef])).toEqual([]);

    // The same number written in full-width characters is the same reference: both lines name it, so neither drafts.
    const plain = await bankLine({
      amount: -4400,
      counterpartyName: 'Quill Works',
      counterpartyIban: null,
      description: 'Invoice QW-2026-0412',
    });
    const wide = await bankLine({
      amount: -4400,
      counterpartyName: 'Quill Works',
      counterpartyIban: null,
      description: 'Factuur ＱＷ－２０２６－０４１２',
    });
    const ref = await openItem(cp, 'QW-2026-0412', 4400);
    expect([...((await rematchCandidateLines(db(), TEST_BURROW_ID, adminId, [ref])) ?? [])].sort()).toEqual(
      [plain, wide].sort(),
    );
    expect(await rematch([ref])).toEqual([]);
    // Under the lock only the lines handed over are read: without the second, nothing contests the first.
    expect(await rematch([ref], [plain])).toHaveLength(1);
    expect((await lineRow(wide)).status).toBe('new');
  });

  it('lets only a line that could take the item contest it: a recurring invoice, the same run, another currency', async () => {
    const cp = await counterparty('Hosting Example', [HOST_IBAN]);
    const pays = (description: string, bookingDate: string, currency = 'EUR') =>
      bankLine({
        amount: -10000,
        bookingDate,
        counterpartyName: 'Hosting Example',
        counterpartyIban: HOST_IBAN,
        description,
        currency,
      });
    // January's payment is drafted against January's invoice and waits for the owner's yes.
    const jan = await pays('HMW-2026-0001', '2026-02-03');
    const janRef = await openItem(cp, 'HMW-2026-0001', 10000, '2026-02-01');
    expect(await rematch([janRef])).toHaveLength(1);
    expect((await lineRow(jan)).status).toBe('proposed');
    // February's payment names February's invoice. January's line has the IBAN and the amount, and a payment in
    // dollars names the invoice too, but neither can take it.
    const feb = await pays('HMW-2026-0002', '2026-03-03');
    const dollars = await pays('HMW-2026-0002', '2026-03-04', 'USD');
    const febRef = await openItem(cp, 'HMW-2026-0002', 10000, '2026-03-01');
    expect(await rematch([febRef])).toHaveLength(1);
    expect((await lineRow(feb)).status).toBe('proposed');
    expect((await lineRow(dollars)).status).toBe('new');

    // Two invoices booked together: the line drafted for the first doesn't stop the second.
    const mar = await pays('HMW-2026-0003', '2026-04-03');
    const apr = await pays('HMW-2026-0004', '2026-04-04');
    const marRef = await openItem(cp, 'HMW-2026-0003', 10000, '2026-04-01');
    const aprRef = await openItem(cp, 'HMW-2026-0004', 10000, '2026-04-01');
    expect(await rematch([marRef, aprRef])).toHaveLength(2);
    for (const line of [mar, apr]) expect((await lineRow(line)).status).toBe('proposed');
  });

  it('keeps its guards: a payment reference, a reversal, two documents on one item, an IBAN and amount contending', async () => {
    const cp = await counterparty('Guardian Supplies', [GUARD_IBAN]);
    // A payment reference names the item too, however short its invoice number.
    const byReference = await bankLine({
      amount: -2600,
      counterpartyName: 'Guardian Supplies',
      counterpartyIban: null,
      description: 'Betalingskenmerk 1234 5678 9012 3456',
    });
    const refItem = await openItem(cp, 'G-7', 2600, '2026-04-01', '1234 5678 9012 3456');
    expect(await rematch([refItem])).toHaveLength(1);
    // Approved, then reversed: the owner undid that payment of it, so it is never drafted again.
    const drafted = await view((await lineRow(byReference)).proposalId as string);
    expect((await approve(drafted)).status).toBe('ok');
    await reverse(drafted.id);
    expect((await lineRow(byReference)).status).toBe('new');
    expect(await rematch([refItem])).toEqual([]);

    // Two documents on one item wait for the owner.
    const twice = await bankLine({
      amount: -6000,
      counterpartyName: 'Guardian Supplies',
      counterpartyIban: null,
      description: 'GS-2026-0501',
    });
    await openItem(cp, 'GS-2026-0501', 3000);
    const both = await openItem(cp, 'GS-2026-0501', 3000);
    expect(await rematch([both])).toEqual([]);
    expect((await lineRow(twice)).status).toBe('new');

    // A line with the IBAN and exactly what is open contends with the line that names the item.
    const named = await bankLine({
      amount: -2900,
      counterpartyName: 'Guardian Supplies',
      counterpartyIban: null,
      description: 'GS-2026-0777',
    });
    const contender = await bankLine({
      amount: -2900,
      counterpartyName: 'Guardian Supplies',
      counterpartyIban: GUARD_IBAN,
      description: 'Transfer',
    });
    const contended = await openItem(cp, 'GS-2026-0777', 2900);
    expect(await rematch([contended])).toEqual([]);
    for (const line of [named, contender]) expect((await lineRow(line)).status).toBe('new');
  });
});

describe('the double check on costs', () => {
  it('holds a cost draft while a document of the same supplier has its amount, until Different purchase', async () => {
    const cp = await counterparty('Paperclip Supplies', [SUPPLIER_IBAN]);
    const line = await bankLine({ amount: -4235, bookingDate: '2026-05-10' });
    const doc = await dossier({
      cpId: cp,
      name: 'Paperclip Supplies',
      totalGross: 4235,
      issueDate: '2026-05-08',
      invoiceNumber: 'PST-0042',
    });
    const cost = await costDraft(line, 4235, '2026-05-10');
    const held = await view(cost.id);
    expect(held.refuses).toBe(true);
    const reason = held.lookReasons?.find((r) => r.code === 'same_purchase');
    expect(reason).toMatchObject({
      dossierId: doc,
      bankLineId: line,
      costProposalId: cost.id,
      canSame: true,
    });
    await expect(approve(cost)).rejects.toMatchObject({ extra: { details: { code: 'same_purchase' } } });

    // Below the minor the hold isn't named.
    const older = await view(cost.id, FINANCE_RECEIPTS_MINOR);
    expect(older.lookReasons?.some((r) => r.code === 'same_purchase')).toBe(false);

    await expect(
      t.commit(IDS.mara, financePurchasePair, {
        administrationId: adminId,
        dossierId: doc,
        dossierVersion: 1,
        bankLineId: line,
        cost: { proposalId: cost.id, version: cost.version + 1 },
        answer: 'different',
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'stale' } } });
    // The assistant can't answer it.
    await expect(
      t.commit(IDS.dusty, financePurchasePair, {
        administrationId: adminId,
        dossierId: doc,
        dossierVersion: 1,
        bankLineId: line,
        cost: { proposalId: cost.id, version: cost.version },
        answer: 'different',
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });
    const answered = await t.commit(IDS.mara, financePurchasePair, {
      administrationId: adminId,
      dossierId: doc,
      dossierVersion: 1,
      bankLineId: line,
      cost: { proposalId: cost.id, version: cost.version },
      answer: 'different',
    });
    expect(answered.status, JSON.stringify(answered)).toBe('ok');
    expect((await view(cost.id)).lookReasons?.some((r) => r.code === 'same_purchase')).toBe(false);
    expect((await approve(cost)).status).toBe('ok');
  });

  it('Same purchase puts a pending cost aside and drafts the payment of the booked document', async () => {
    const cp = await counterparty('Harbor Coffee', ['NL20INGB0001234567']);
    const doc = await dossier({
      cpId: cp,
      name: 'Harbor Coffee',
      totalGross: 1890,
      issueDate: '2026-06-01',
      invoiceNumber: 'HCO-7781',
    });
    const docDraft = await documentDraft(doc, cp, 'HCO-7781', 1890, '2026-06-01');
    expect((await approve(docDraft)).status).toBe('ok');
    const line = await bankLine({
      amount: -1890,
      bookingDate: '2026-06-03',
      counterpartyName: 'Harbor Coffee',
      counterpartyIban: null,
    });
    const cost = await costDraft(line, 1890, '2026-06-03');
    const reason = (await view(cost.id)).lookReasons?.find((r) => r.code === 'same_purchase');
    expect(reason).toMatchObject({ documentBooked: true, canSame: true });
    const out = await t.commit(IDS.mara, financePurchasePair, {
      administrationId: adminId,
      dossierId: doc,
      dossierVersion: (reason as { dossierVersion: number }).dossierVersion,
      bankLineId: line,
      cost: { proposalId: cost.id, version: cost.version },
      answer: 'same',
    });
    expect(out.status, JSON.stringify(out)).toBe('ok');
    if (out.status !== 'ok') return;
    expect(out.result.reversalEntryId).toBeNull();
    expect(out.result.payment?.origin).toEqual({ kind: 'pays_item' });
    const [old] = await db().select().from(financeProposals).where(eq(financeProposals.id, cost.id));
    expect(old?.status).toBe('superseded');
    expect((await lineRow(line)).proposalId).toBe(out.result.payment?.id);
  });

  it('holds the document’s draft while a posted cost stands, and Same purchase reverses that cost', async () => {
    const cp = await counterparty('Willow Stationers', ['NL69INGB0123456789']);
    const line = await bankLine({
      amount: -2750,
      bookingDate: '2026-07-02',
      counterpartyName: 'Willow Stationers',
      counterpartyIban: null,
    });
    const cost = await costDraft(line, 2750, '2026-07-02');
    expect((await approve(cost)).status).toBe('ok');
    const doc = await dossier({
      cpId: cp,
      name: 'Willow Stationers',
      totalGross: 2750,
      issueDate: '2026-06-30',
      invoiceNumber: 'WS-31',
    });
    const docDraft = await documentDraft(doc, cp, 'WS-31', 2750, '2026-06-30');
    const reason = (await view(docDraft.id)).lookReasons?.find((r) => r.code === 'same_purchase');
    expect(reason).toMatchObject({ costPosted: true, canSame: true, documentBooked: false });
    await expect(approve(docDraft)).rejects.toMatchObject({ extra: { details: { code: 'same_purchase' } } });
    // The accountant's list and its CSV show the hold while the document's draft waits.
    const report = await call(
      'GET',
      `/reports/accountant?administrationId=${adminId}&from=2026-07-01&to=2026-07-31`,
    );
    expect(report.statusCode, report.body).toBe(200);
    expect(report.json().items).toContainEqual(
      expect.objectContaining({
        kind: 'possibly_same_purchase',
        partyMatch: true,
        held: true,
        documentBooked: false,
        bankLineId: line,
        dossierId: doc,
      }),
    );
    const csv = await call(
      'GET',
      `/exports/csv?administrationId=${adminId}&report=accountant&from=2026-07-01&to=2026-07-31`,
    );
    expect(csv.statusCode, csv.body).toBe(200);
    expect(csv.body).toContain('possibly the same purchase');
    const [posted] = await db().select().from(financeProposals).where(eq(financeProposals.id, cost.id));
    const out = await t.commit(IDS.mara, financePurchasePair, {
      administrationId: adminId,
      dossierId: doc,
      dossierVersion: (reason as { dossierVersion: number }).dossierVersion,
      bankLineId: line,
      cost: { proposalId: cost.id, version: posted?.version as number },
      answer: 'same',
    });
    expect(out.status, JSON.stringify(out)).toBe('ok');
    if (out.status === 'ok') expect(out.result.reversalEntryId).toBeTruthy();
    expect((await lineRow(line)).status).toBe('new');
    const fresh = await view(docDraft.id);
    expect(fresh.lookReasons?.some((r) => r.code === 'same_purchase')).toBe(false);
    expect((await approve(fresh)).status).toBe('ok');
  });

  it('holds nothing on an amount-only pair and lists it for the accountant', async () => {
    const cp = await counterparty('Maple Office');
    const line = await bankLine({
      amount: -6620,
      bookingDate: '2026-08-04',
      counterpartyName: 'Some Market',
      counterpartyIban: OTHER_IBAN,
    });
    const doc = await dossier({
      cpId: cp,
      name: 'Maple Office',
      totalGross: 6620,
      issueDate: '2026-08-01',
      invoiceNumber: 'MO-1',
    });
    const docDraft = await documentDraft(doc, cp, 'MO-1', 6620, '2026-08-01');
    expect((await approve(docDraft)).status).toBe('ok');
    const cost = await costDraft(line, 6620, '2026-08-04');
    expect((await view(cost.id)).lookReasons?.some((r) => r.code === 'same_purchase')).toBe(false);
    expect((await approve(cost)).status).toBe('ok');
    const items = await purchasePairItems(db(), adminId, '2026-08-01', '2026-08-31');
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: 'possibly_same_purchase',
        partyMatch: false,
        dossierId: doc,
        bankLineId: line,
      }),
    );
  });
  it('frees a pair only by Different purchase, and only for the cost booking it answered', async () => {
    const cp = await counterparty('Saffron Paper', ['NL13BANK0777888999']);
    const line = await bankLine({
      amount: -3150,
      bookingDate: '2026-11-05',
      counterpartyName: 'Saffron Paper',
      counterpartyIban: 'NL13BANK0777888999',
    });
    const doc = await dossier({
      cpId: cp,
      name: 'Saffron Paper',
      totalGross: 3150,
      issueDate: '2026-11-04',
      invoiceNumber: 'SAF-3150',
    });
    // Same purchase while the invoice waits unbooked: the cost draft goes aside and the line waits again.
    const first = await costDraft(line, 3150, '2026-11-05');
    const firstHold = await heldBy(first.id);
    if (!firstHold) throw new Error('not held');
    expect((await pairAnswer(firstHold, 'same')).status).toBe('ok');
    expect((await lineRow(line)).status).toBe('new');

    // A new cost booking of that line is held again: Same purchase freed nothing.
    const second = await costDraft(line, 3150, '2026-11-05');
    const secondHold = await heldBy(second.id);
    expect(secondHold).toMatchObject({ dossierId: doc, costProposalId: second.id });
    await expect(approve(second)).rejects.toMatchObject({ extra: { details: { code: 'same_purchase' } } });
    // The accountant sees the hold while the draft waits.
    expect(await purchasePairItems(db(), adminId, '2026-11-01', '2026-11-30')).toContainEqual(
      expect.objectContaining({
        kind: 'possibly_same_purchase',
        partyMatch: true,
        held: true,
        entryId: null,
        documentBooked: false,
        bankLineId: line,
        dossierId: doc,
      }),
    );

    // Different purchase on this booking replaces the earlier answer and frees it.
    if (!secondHold) throw new Error('not held');
    expect((await pairAnswer(secondHold, 'different')).status).toBe('ok');
    expect(await heldBy(second.id)).toBeNull();
    expect((await approve(second)).status).toBe('ok');
    expect(
      (await purchasePairItems(db(), adminId, '2026-11-01', '2026-11-30')).some(
        (i) => i.kind === 'possibly_same_purchase' && i.bankLineId === line,
      ),
    ).toBe(false);

    // Reversed and booked as a cost once more: a new booking, checked again.
    await reverse(second.id);
    const third = await costDraft(line, 3150, '2026-11-05');
    expect(await heldBy(third.id)).toMatchObject({ dossierId: doc, costProposalId: third.id });
  });

  it('never holds a booking against its own document, and Same purchase leaves a booking that carries one alone', async () => {
    const cp = await counterparty('Juniper Market');
    const line = await bankLine({
      amount: -4180,
      bookingDate: '2026-11-12',
      counterpartyName: 'Juniper Market',
      counterpartyIban: null,
    });
    const own = await dossier({
      cpId: cp,
      name: 'Juniper Market',
      kind: 'receipt',
      totalGross: 4180,
      issueDate: '2026-11-12',
    });
    // One draft books the receipt straight against the payment.
    const both = await create({
      kind: 'bank',
      entryDate: '2026-11-12',
      bankLineId: line,
      dossierId: own,
      lines: [
        pLine('1100', 0, 4180, { bankLineId: line }),
        pLine(expenseCode, 4180, 0, { bankLineId: line, vatCode: 'none' }),
      ],
    });
    expect(await heldBy(both.id)).toBeNull();

    // A second receipt of the same shop and amount: that is a question, but the booking also books its own receipt,
    // so Same purchase can't undo it.
    const other = await dossier({
      cpId: cp,
      name: 'Juniper Market',
      kind: 'receipt',
      totalGross: 4180,
      issueDate: '2026-11-11',
    });
    const hold = await heldBy(both.id);
    expect(hold).toMatchObject({ dossierId: other, canSame: false });
    if (!hold) throw new Error('not held');
    await expect(pairAnswer(hold, 'same')).rejects.toMatchObject({ code: 'conflict' });
    expect((await pairAnswer(hold, 'different')).status).toBe('ok');
    expect((await approve(both)).status).toBe('ok');
    // Posted, it is never listed against its own receipt.
    expect(
      (await purchasePairItems(db(), adminId, '2026-11-01', '2026-11-30')).some(
        (i) => i.kind === 'possibly_same_purchase' && i.dossierId === own,
      ),
    ).toBe(false);
  });

  it('never holds two suppliers that use the same invoice number', async () => {
    await counterparty('Supplier Alpha', [ALPHA_IBAN]);
    const beta = await counterparty('Supplier Beta', [BETA_IBAN]);
    const line = await bankLine({
      amount: -12000,
      bookingDate: '2026-12-02',
      counterpartyName: 'Supplier Alpha',
      counterpartyIban: ALPHA_IBAN,
      description: 'Invoice INV-2026-0099',
    });
    const doc = await dossier({
      cpId: beta,
      name: 'Supplier Beta',
      totalGross: 12000,
      issueDate: '2026-12-01',
      invoiceNumber: 'INV-2026-0099',
    });
    const cost = await costDraft(line, 12000, '2026-12-02');
    expect(await heldBy(cost.id)).toBeNull();
    expect((await approve(cost)).status).toBe('ok');
    const docDraft = await documentDraft(doc, beta, 'INV-2026-0099', 12000, '2026-12-01');
    expect(await heldBy(docDraft.id)).toBeNull();
    expect((await approve(docDraft)).status).toBe('ok');
    // Only the amount is shared: a note for the accountant.
    expect(await purchasePairItems(db(), adminId, '2026-12-01', '2026-12-31')).toContainEqual(
      expect.objectContaining({
        kind: 'possibly_same_purchase',
        partyMatch: false,
        bankLineId: line,
        dossierId: doc,
      }),
    );
  });

  it('Same purchase drafts no more than is open: with nothing open, or open the other way, the payment waits', async () => {
    const cp = await counterparty('Granite Cafe', [GRANITE_IBAN]);
    const doc = await dossier({
      cpId: cp,
      name: 'Granite Cafe',
      totalGross: 2300,
      issueDate: '2026-10-01',
      invoiceNumber: 'GC-5501',
    });
    expect((await approve(await documentDraft(doc, cp, 'GC-5501', 2300, '2026-10-01'))).status).toBe('ok');
    // Another payment's draft takes all of it.
    const other = await bankLine({
      amount: -2300,
      bookingDate: '2026-10-02',
      counterpartyName: 'Granite Cafe',
      counterpartyIban: null,
      description: 'GC-5501',
    });
    expect(await rematch([itemRefFor(cp, 'GC-5501') as string])).toHaveLength(1);
    expect((await lineRow(other)).status).toBe('proposed');
    const line = await bankLine({
      amount: -2300,
      bookingDate: '2026-10-03',
      counterpartyName: 'Granite Cafe',
      counterpartyIban: null,
    });
    const cost = await costDraft(line, 2300, '2026-10-03');
    const hold = await heldBy(cost.id);
    if (!hold) throw new Error('not held');
    const out = await pairAnswer(hold, 'same');
    expect(out.status).toBe('ok');
    if (out.status === 'ok') expect(out.result).toMatchObject({ payment: null, paymentWaits: true });
    expect((await lineRow(line)).status).toBe('new');

    // An invoice paid more than it came to is open the other way.
    const over = await dossier({
      cpId: cp,
      name: 'Granite Cafe',
      totalGross: 1700,
      issueDate: '2026-10-05',
      invoiceNumber: 'GC-5502',
    });
    expect((await approve(await documentDraft(over, cp, 'GC-5502', 1700, '2026-10-05'))).status).toBe('ok');
    const correction = await create({
      kind: 'memorial',
      entryDate: '2026-10-06',
      lines: [
        pLine(payablesCode, 2400, 0, { counterpartyId: cp, itemRef: itemRefFor(cp, 'GC-5502') }),
        pLine(expenseCode, 0, 2400, { vatCode: 'none' }),
      ],
    });
    expect((await approve(correction)).status).toBe('ok');
    const line2 = await bankLine({
      amount: -1700,
      bookingDate: '2026-10-07',
      counterpartyName: 'Granite Cafe',
      counterpartyIban: null,
    });
    const cost2 = await costDraft(line2, 1700, '2026-10-07');
    const hold2 = await heldBy(cost2.id);
    if (!hold2) throw new Error('not held');
    const out2 = await pairAnswer(hold2, 'same');
    if (out2.status === 'ok') expect(out2.result).toMatchObject({ payment: null, paymentWaits: true });
    expect((await lineRow(line2)).status).toBe('new');
  });

  it('can’t undo a booking that isn’t simple with Same purchase', async () => {
    const cp = await counterparty('Cobalt Office', []);
    const line = await bankLine({
      amount: -5000,
      bookingDate: '2026-10-20',
      counterpartyName: 'Cobalt Office',
      counterpartyIban: null,
    });
    await dossier({
      cpId: cp,
      name: 'Cobalt Office',
      totalGross: 5000,
      issueDate: '2026-10-19',
      invoiceNumber: 'CO-1',
    });
    const split = await create({
      kind: 'bank',
      entryDate: '2026-10-20',
      bankLineId: line,
      lines: [
        pLine('1100', 0, 5000, { bankLineId: line }),
        pLine(expenseCode, 3000, 0, { bankLineId: line, vatCode: 'none' }),
        pLine(expenseCode, 2000, 0, { bankLineId: line, vatCode: 'none' }),
      ],
    });
    const hold = await heldBy(split.id);
    expect(hold).toMatchObject({ canSame: false });
    if (!hold) throw new Error('not held');
    await expect(pairAnswer(hold, 'same')).rejects.toMatchObject({ code: 'conflict' });
    expect((await view(split.id)).status).toBe('draft');
  });
});

describe('the cost answers', () => {
  const answers = (lineId: string, minor = FINANCE_COST_ANSWERS_MINOR, ready = true) =>
    readBankLineAnswers(db(), TEST_BURROW_ID, lineId, '2026-09-30', minor, ready);
  const answer = async (
    bankLineId: string,
    body: { answer: 'receipt_lost' | 'no_receipt_kind'; accountCode?: string },
  ) => {
    const out = await t.commit(IDS.mara, financeBankAnswer, {
      bankLineId,
      body: { expectedDraft: null, ...body },
    });
    if (out.status !== 'ok') throw new Error(`answer failed: ${JSON.stringify(out)}`);
    return out.result;
  };

  it('offers both on money out from their minor, before the suspense answer, at the party’s usual account', async () => {
    const cp = await counterparty('Corner Shop', [SHOP_IBAN]);
    await db()
      .update(financeCounterparties)
      .set({ defaultAccountCode: { [adminId]: expenseCode } })
      .where(eq(financeCounterparties.id, cp));
    const out = await bankLine({
      amount: -1899,
      bookingDate: '2026-09-02',
      counterpartyName: 'Corner Shop',
      counterpartyIban: SHOP_IBAN,
    });
    const read = await answers(out);
    const order = read.choices.map((c) => c.answer);
    expect(order).toEqual(expect.arrayContaining(['receipt_lost', 'no_receipt_kind']));
    expect(order.indexOf('no_receipt_kind')).toBeLessThan(order.indexOf('for_accountant'));
    const lost = read.choices.find((c) => c.answer === 'receipt_lost');
    expect(lost).toMatchObject({ available: true, accountCode: expenseCode });
    const codes = lost && 'accounts' in lost ? lost.accounts.map((a) => a.code) : [];
    expect(codes).toContain(expenseCode);
    for (const never of ['1100', suspenseCode, payablesCode]) expect(codes).not.toContain(never);

    // An older app, a release gate still closed, and money in see neither.
    for (const older of [await answers(out, FINANCE_REMATCH_MINOR), await answers(out, undefined, false)]) {
      expect(older.choices.map((c) => c.answer)).not.toContain('receipt_lost');
    }
    const incoming = await bankLine({ amount: 1899, bookingDate: '2026-09-02', counterpartyIban: SHOP_IBAN });
    expect((await answers(incoming)).choices.map((c) => c.answer)).not.toContain('no_receipt_kind');
  });

  it('books the payment on the account picked, without VAT, and lists it for the accountant once posted', async () => {
    const line = await bankLine({
      amount: -350,
      bookingDate: '2026-09-03',
      counterpartyName: 'City Parking',
      counterpartyIban: null,
      description: 'Parking meter',
    });
    // Nobody's usual account to start from: the owner picks one, and only one that can take a cost.
    await expect(answer(line, { answer: 'no_receipt_kind' })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      answer(line, { answer: 'no_receipt_kind', accountCode: suspenseCode }),
    ).rejects.toMatchObject({
      code: 'bad_request',
    });
    await expect(
      answer(await bankLine({ amount: 350, bookingDate: '2026-09-03' }), {
        answer: 'receipt_lost',
        accountCode: expenseCode,
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    const out = await answer(line, { answer: 'no_receipt_kind', accountCode: expenseCode });
    const draft = await view(out.proposal.id);
    expect(draft.origin).toEqual({ kind: 'answer', answer: 'no_receipt_kind' });
    expect(draft.lines.map((l) => [l.accountCode, l.debit, l.credit, l.vatCode])).toEqual([
      ['1100', 0, 350, 'none'],
      [expenseCode, 350, 0, 'none'],
    ]);
    // A session that doesn't know the answers' names reads no origin.
    expect((await view(draft.id, FINANCE_RECEIPTS_MINOR)).origin ?? null).toBeNull();
    expect((await approve(draft)).status).toBe('ok');
    const items = await purchasePairItems(db(), adminId, '2026-09-01', '2026-09-30');
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: 'cost_answer',
        answer: 'no_receipt_kind',
        bankLineId: line,
        debit: 350,
      }),
    );
  });

  it('is held by the double check, not C1’s document note, while a receipt of the same shop has its amount', async () => {
    const cp = await counterparty('Lindenhof Bakery', [SHOP_IBAN]);
    const line = await bankLine({
      amount: -1250,
      bookingDate: '2026-09-12',
      counterpartyName: 'Lindenhof Bakery',
      counterpartyIban: SHOP_IBAN,
    });
    const doc = await dossier({
      cpId: cp,
      name: 'Lindenhof Bakery',
      kind: 'receipt',
      totalGross: 1250,
      issueDate: '2026-09-11',
    });
    const out = await answer(line, { answer: 'receipt_lost', accountCode: expenseCode });
    const held = await view(out.proposal.id);
    expect(held.refuses).toBe(true);
    expect(held.lookReasons?.map((r) => r.code)).toContain('same_purchase');
    expect(held.lookReasons?.some((r) => r.code === 'document_unbooked')).toBe(false);
    expect(held.lookReasons?.find((r) => r.code === 'same_purchase')).toMatchObject({
      dossierId: doc,
      canSame: true,
    });
  });

  it('offers only cost accounts, and finds the party’s usual account by name when nobody holds its IBAN', async () => {
    const cp = await counterparty('Harbour Stationers');
    await db()
      .update(financeCounterparties)
      .set({ defaultAccountCode: { [adminId]: expenseCode } })
      .where(eq(financeCounterparties.id, cp));
    const line = await bankLine({
      amount: -2450,
      bookingDate: '2026-09-04',
      counterpartyName: 'Harbour Stationers',
      counterpartyIban: HARBOUR_IBAN,
    });
    const lost = (await answers(line)).choices.find((c) => c.answer === 'receipt_lost');
    expect(lost).toMatchObject({ available: true, accountCode: expenseCode });
    const codes = lost && 'accounts' in lost ? lost.accounts.map((a) => a.code) : [];
    const chart = await db()
      .select({ code: financeAccounts.code, type: financeAccounts.type, role: financeAccounts.role })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, adminId));
    const typeOf = new Map(chart.map((a) => [a.code, a.type]));
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.filter((code) => typeOf.get(code) !== 'expense')).toEqual([]);
    // Cash, accumulated depreciation and prepaid costs have no role, and are still never a cost.
    for (const never of ['1000', '0110', '1400']) expect(codes).not.toContain(never);
  });

  it('hides the answers and refuses them through the route and the command while the release gate is closed', async () => {
    const line = await bankLine({
      amount: -780,
      bookingDate: '2026-09-05',
      counterpartyName: 'Market Stall',
      counterpartyIban: null,
    });
    const offered = async () => {
      const res = await call('GET', `/bank/lines/${line}/answers`);
      expect(res.statusCode, res.body).toBe(200);
      return (res.json().choices as Array<{ answer: string }>).map((c) => c.answer);
    };
    expect(await offered()).toContain('receipt_lost');
    const gate = vi.spyOn(t.services.newerAutomations, 'financeCostAnswersReady').mockResolvedValue(false);
    try {
      expect(await offered()).not.toContain('receipt_lost');
      expect(await offered()).not.toContain('no_receipt_kind');
      const posted = await call('POST', `/bank/lines/${line}/answer`, {
        answer: 'receipt_lost',
        accountCode: expenseCode,
        expectedDraft: null,
      });
      expect(posted.statusCode, posted.body).toBe(409);
      await expect(
        answer(line, { answer: 'no_receipt_kind', accountCode: expenseCode }),
      ).rejects.toMatchObject({
        code: 'conflict',
      });
      expect((await lineRow(line)).proposalId).toBeNull();
    } finally {
      gate.mockRestore();
    }
    expect(
      (await answer(line, { answer: 'receipt_lost', accountCode: expenseCode })).proposal.id,
    ).toBeTruthy();
  });

  it('refuses a cost answer to the tax office, between own accounts and to another business on the box', async () => {
    const adm = (await call('GET', `/administrations/${adminId}`)).json().administration as {
      version: number;
    };
    const chart = await call('PUT', `/administrations/${adminId}/accounts`, {
      expectedVersion: adm.version,
      accounts: [{ code: '1110', name: 'Spaarrekening', type: 'asset', role: 'bank' }],
    });
    expect(chart.statusCode, chart.body).toBe(200);
    const savings = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
      name: 'Savings',
      iban: SAVINGS_IBAN,
      currency: 'EUR',
      accountCode: '1110',
    });
    expect(savings.statusCode, savings.body).toBe(200);
    const sister = await call('POST', '/administrations', {
      name: 'PairCo Two',
      legalName: 'PairCo Two Example B.V.',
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
      startDate: '2026-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(sister.statusCode, sister.body).toBe(201);
    const sisterBank = await call(
      'PUT',
      `/administrations/${sister.json().administration.id as string}/bank-accounts`,
      { name: 'Sister Bank', iban: SISTER_IBAN, currency: 'EUR', accountCode: '1100' },
    );
    expect(sisterBank.statusCode, sisterBank.body).toBe(200);

    for (const iban of [TAX_OFFICE_IBAN, SAVINGS_IBAN, SISTER_IBAN]) {
      const line = await bankLine({ amount: -1500, bookingDate: '2026-09-06', counterpartyIban: iban });
      const offered = (await answers(line)).choices.map((c) => c.answer);
      expect(offered, iban).not.toContain('receipt_lost');
      expect(offered, iban).not.toContain('no_receipt_kind');
      for (const which of ['receipt_lost', 'no_receipt_kind'] as const) {
        await expect(answer(line, { answer: which, accountCode: expenseCode }), iban).rejects.toMatchObject({
          code: 'conflict',
        });
      }
      expect((await lineRow(line)).proposalId, iban).toBeNull();
    }
  });

  it('holds Receipt lost again after Same purchase put an earlier cost booking of the line aside', async () => {
    const cp = await counterparty('Copper Kettle');
    const line = await bankLine({
      amount: -2875,
      bookingDate: '2026-09-15',
      counterpartyName: 'Copper Kettle',
      counterpartyIban: null,
    });
    const doc = await dossier({
      cpId: cp,
      name: 'Copper Kettle',
      kind: 'receipt',
      totalGross: 2875,
      issueDate: '2026-09-14',
    });
    const first = await answer(line, { answer: 'receipt_lost', accountCode: expenseCode });
    const hold = await heldBy(first.proposal.id);
    if (!hold) throw new Error('not held');
    expect((await pairAnswer(hold, 'same')).status).toBe('ok');
    expect((await lineRow(line)).status).toBe('new');
    // The receipt can't be found after all: the owner answers again, and the check holds that booking too.
    const again = await answer(line, { answer: 'receipt_lost', accountCode: expenseCode });
    expect(await heldBy(again.proposal.id)).toMatchObject({
      dossierId: doc,
      costProposalId: again.proposal.id,
    });
    expect((await view(again.proposal.id)).refuses).toBe(true);
  });

  it('keeps C1’s document note on a cost answer paid after the double check’s window', async () => {
    const cp = await counterparty('Ridge Supplies', [RIDGE_IBAN]);
    const doc = await dossier({
      cpId: cp,
      name: 'Ridge Supplies',
      totalGross: 9680,
      issueDate: '2026-07-10',
      invoiceNumber: 'RDG-77310',
    });
    // Paid 77 days after the invoice, naming it: too late for the check, not for C1's reference rule.
    const line = await bankLine({
      amount: -9680,
      bookingDate: '2026-09-25',
      counterpartyName: 'Ridge Supplies',
      counterpartyIban: RIDGE_IBAN,
      description: 'Invoice RDG-77310',
    });
    const out = await answer(line, { answer: 'receipt_lost', accountCode: expenseCode });
    const draft = await view(out.proposal.id);
    expect(draft.lookReasons?.some((r) => r.code === 'same_purchase')).toBe(false);
    expect(draft.lookReasons).toContainEqual(
      expect.objectContaining({ code: 'document_unbooked', dossierId: doc }),
    );
  });
});
