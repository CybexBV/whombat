/**
 * Integration tests for re-matching after bookings (release A2) and the double check on costs (release C2's check):
 * - a payment that names an invoice booked after it is drafted against it (and supersedes an unedited *For my
 *   accountant* answer), and not when it pays more than is open, is dated before the invoice, is contested by another
 *   payment, names a short reference without the IBAN, or once had a draft of that item the owner rejected;
 * - a cost draft waits while a document of the same supplier has exactly its amount (`look` and approval agree), the
 *   document's draft waits while the payment's cost booking stands, *Different purchase* frees both, *Same purchase*
 *   puts a pending cost aside (drafting the payment of a booked document) or reverses a posted one, stale answers are
 *   refused, an amount-only pair holds nothing and is listed for the accountant, and a session below the minor never
 *   sees the hold.
 *
 * Needs Postgres: open items, reservations, the write lock, approval and reversal run against real journal rows and
 * the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { type FinanceProposal, type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { FINANCE_RECEIPTS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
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
import { financeApproveProposal, financeCreateProposal, financeRejectProposal } from '../commands/booking';
import { normalizeCounterpartyName } from '../counterparties';
import { financeSigner } from '../principal';
import { purchasePairItems } from '../reports/accountant-pairs';
import { financePurchasePair } from './pairs-command';
import { proposalView } from './proposals';
import { financeRematchItems, listenForBookedItems } from './rematch';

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
): Promise<string> {
  const doc = await dossier({
    cpId,
    name: names.get(cpId) ?? 'Supplier',
    totalGross: open,
    issueDate: entryDate,
    invoiceNumber,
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
      currency: 'EUR',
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
  status?: string;
}): Promise<string> {
  const id = newId('financeDossier');
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: opts.kind === 'receipt' ? 'receipt' : 'invoice',
    invoiceNumber: opts.invoiceNumber ?? null,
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
  kind: 'bank' | 'purchase';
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

async function lineRow(id: string) {
  const [row] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, id));
  if (!row) throw new Error('no line');
  return row;
}

async function rematch(itemRefs: string[]): Promise<string[]> {
  const signer = await financeSigner(t.services, TEST_BURROW_ID);
  const out = await t.services.pipeline.commit(
    financeRematchItems,
    { adminId, itemRefs },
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
});
