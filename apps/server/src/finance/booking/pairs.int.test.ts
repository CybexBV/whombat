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
import {
  type FinanceProposal,
  type FinanceReceiptFacts,
  type InvoiceFields,
  newId,
  type ProposalLine,
} from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import {
  FINANCE_ANSWERS_MINOR,
  FINANCE_COST_ANSWERS_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_REMATCH_MINOR,
} from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  accounts as authAccounts,
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeLines,
  financeProposals,
  principals,
} from '../../db/schema/index';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import {
  financeApproveProposal,
  financeBankAnswer,
  financeCreateProposal,
  financeRejectProposal,
  financeReverseEntry,
  financeSetEntryVat,
  financeUpdateProposal,
} from '../commands/booking';
import { normalizeCounterpartyName } from '../counterparties';
import { financeUpdateDossierFields } from '../documents/commands';
import { financeSigner } from '../principal';
import { accountantReport } from '../reports/accountant';
import { purchasePairItems } from '../reports/accountant-pairs';
import { readBankLineAnswers } from './answers-read';
import { listenForBookedItems } from './items-booked';
import { paidDocuments, pairDocumentsByAmount } from './pairs';
import { financePurchasePair } from './pairs-command';
import { proposalView } from './proposals';
import { financeRematchItems, rematchCandidateLines } from './rematch';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
const db = () => t.services.db;
const key = () => `k_${randomBytes(8).toString('hex')}`;
let owner = '';
let adminId = '';
let bankAccountId = '';
let statementId = '';
let expenseCode = '';
let otherExpenseCode = '';
let payablesCode = '';
let suspenseCode = '';
let loanCode = '';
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
const FERN_IBAN = 'NL54BANK0778899001';
const DELTA_IBAN = 'NL77BANK0779900112';
const NIMBUS_IBAN = 'NL12BANK0123456789';
const THISTLE_IBAN = 'NL08BANK0888999000';
const WEBSHOP_IBAN = 'NL04BANK0246813579';
const MOLLIE_IBAN = 'NL50BANK0135792468';
const RENT_IBAN = 'NL69BANK0112233445';
const LUMEN_IBAN = 'NL61BANK0556677889';
const ASPEN_IBAN = 'NL79BANK0889900113';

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
  /** Another business on the box; PairCo's when left out. */
  adminId?: string;
  kind?: 'purchase_invoice' | 'receipt' | 'purchase_credit_note';
  totalGross: number;
  issueDate: string;
  invoiceNumber?: string | null;
  paymentReference?: string | null;
  status?: string;
  /** Only an amount due: no total with VAT, as some invoices print it. */
  amountDueOnly?: boolean;
  supplierIban?: string;
  /** A credit note's invoice: its number, and the document it is linked to. */
  credits?: { invoiceNumber: string; dossierId: string };
}): Promise<string> {
  const id = newId('financeDossier');
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType:
      opts.kind === 'receipt' ? 'receipt' : opts.kind === 'purchase_credit_note' ? 'credit_note' : 'invoice',
    invoiceNumber: opts.invoiceNumber ?? null,
    creditedInvoiceNumber: opts.credits?.invoiceNumber ?? null,
    paymentReference: opts.paymentReference ?? null,
    issueDate: opts.issueDate,
    currency: 'EUR',
    totalGross: opts.amountDueOnly ? null : opts.totalGross,
    amountDue: opts.amountDueOnly ? opts.totalGross : null,
    totalNet: opts.amountDueOnly ? null : opts.totalGross,
    totalVat: opts.amountDueOnly ? null : 0,
    supplier: { ...emptyInvoiceFields().supplier, name: opts.name, iban: opts.supplierIban ?? null },
  };
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId ?? adminId,
      kind: opts.kind ?? 'purchase_invoice',
      status: opts.status ?? 'ready',
      counterpartyId: opts.cpId,
      relatedDossierId: opts.credits?.dossierId ?? null,
      fields,
      checks: [],
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return id;
}

async function create(input: {
  kind: 'bank' | 'purchase' | 'credit_note' | 'memorial';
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

const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));
let ownerAccount: typeof authAccounts.$inferSelect;

/** Approves through the route as an app at `minor` would, over its session. */
async function approveAt(minor: number, p: { id: string; version: number }) {
  const def = routeById.get('finance.proposalsApprove');
  if (!def) throw new Error('no approve route');
  return runApiHandler(
    t.services,
    def,
    'finance.proposalsApprove',
    ownerAccount,
    {
      params: { burrow: 'burrow-hq', proposalId: p.id },
      body: { expectedVersion: p.version, idempotencyKey: key() },
    },
    minor,
  );
}

/** The pair's answer through its route, as an app at the feature's minor sends it. */
async function pairAnswerAtRoute(reason: Parameters<typeof pairAnswer>[0], answer: 'different' | 'same') {
  const def = routeById.get('finance.purchasePair');
  if (!def) throw new Error('no pair route');
  return runApiHandler(
    t.services,
    def,
    'finance.purchasePair',
    ownerAccount,
    {
      params: { burrow: 'burrow-hq' },
      body: {
        administrationId: adminId,
        dossierId: reason.dossierId,
        dossierVersion: reason.dossierVersion,
        bankLineId: reason.bankLineId,
        cost: { proposalId: reason.costProposalId, version: reason.costVersion },
        answer,
      },
    },
    FINANCE_REMATCH_MINOR,
  );
}

/** A receipt the owner added to a line (*Add receipt*), still to be typed: it holds the line without a payment draft. */
async function receiptHolding(
  lineId: string,
  cpId: string,
  name: string,
  totalGross: number,
  issueDate: string,
) {
  const id = await dossier({ cpId, name, kind: 'receipt', totalGross, issueDate, status: 'needs_review' });
  await db()
    .update(financeDossiers)
    .set({ receipt: { bankLineId: lineId } as unknown as FinanceReceiptFacts })
    .where(eq(financeDossiers.id, id));
  return id;
}

/** A payment booked by a cost answer, as the owner's answer drafts it (`origin` `receipt_lost`, Finance's lines). */
async function costAnswerDraft(lineId: string, amount: number, entryDate: string) {
  const [row] = await db()
    .insert(financeProposals)
    .values({
      id: newId('financeProposal'),
      burrowId: TEST_BURROW_ID,
      adminId,
      bankLineId: lineId,
      kind: 'bank',
      status: 'draft',
      version: 1,
      entryDate,
      description: 'Receipt lost',
      lines: [
        pLine('1100', 0, amount, { bankLineId: lineId, vatCode: 'none' }),
        pLine(expenseCode, amount, 0, { vatCode: 'none' }),
      ],
      madeBy: 'person',
      origin: { kind: 'answer', answer: 'receipt_lost' },
      edited: false,
      linesBy: 'rule',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning();
  if (!row) throw new Error('no draft');
  await db()
    .update(financeBankLines)
    .set({ status: 'proposed', proposalId: row.id })
    .where(eq(financeBankLines.id, lineId));
  return row;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const [mara] = await db()
    .select({ accountId: principals.accountId })
    .from(principals)
    .where(eq(principals.id, IDS.mara));
  const [acc] = mara?.accountId
    ? await db().select().from(authAccounts).where(eq(authAccounts.id, mara.accountId))
    : [];
  if (!acc) throw new Error('missing owner account');
  ownerAccount = acc;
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
  const otherExpense = accounts.find((a) => a.type === 'expense' && !a.role && a.code !== expense?.code);
  const payables = accounts.find((a) => a.role === 'payables');
  const suspense = accounts.find((a) => a.role === 'suspense');
  const loan = accounts.find((a) => a.type === 'liability' && !a.role);
  if (!expense || !otherExpense || !payables || !suspense || !loan) throw new Error('chart incomplete');
  loanCode = loan.code;
  expenseCode = expense.code;
  otherExpenseCode = otherExpense.code;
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
  it('finds the lines before the write lock by the reference as the matcher reads it, and again under it', async () => {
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
    // Under the lock the same search runs again: a line the listener didn't hand over still contests the first.
    expect(await rematch([ref], [plain])).toEqual([]);
    for (const line of [plain, wide]) expect((await lineRow(line)).status).toBe('new');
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

  it('Same purchase drafts no more than is open: with less open than the payment, the payment waits', async () => {
    const cp = await counterparty('Granite Cafe', [GRANITE_IBAN]);
    const doc = await dossier({
      cpId: cp,
      name: 'Granite Cafe',
      totalGross: 2300,
      issueDate: '2026-10-01',
      invoiceNumber: 'GC-5501',
    });
    expect((await approve(await documentDraft(doc, cp, 'GC-5501', 2300, '2026-10-01'))).status).toBe('ok');
    // Part of it is settled another way: less than the payment stays open.
    const part = await create({
      kind: 'memorial',
      entryDate: '2026-10-02',
      lines: [
        pLine(payablesCode, 1500, 0, { counterpartyId: cp, itemRef: itemRefFor(cp, 'GC-5501') }),
        pLine(expenseCode, 0, 1500, { vatCode: 'none' }),
      ],
    });
    expect((await approve(part)).status).toBe('ok');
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
        edited: false,
        lines: [expect.objectContaining({ accountCode: expenseCode, debit: 350, credit: 0 })],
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

  it('quiets C1’s note on the document the owner answered Different purchase for, before and after it is booked', async () => {
    const cp = await counterparty('Aspen Supplies', [ASPEN_IBAN]);
    const doc = await dossier({
      cpId: cp,
      name: 'Aspen Supplies',
      totalGross: 6215,
      issueDate: '2026-09-08',
      invoiceNumber: 'ASP-6215',
    });
    const line = await bankLine({
      amount: -6215,
      bookingDate: '2026-09-14',
      counterpartyName: 'Aspen Supplies',
      counterpartyIban: ASPEN_IBAN,
    });
    const out = await answer(line, { answer: 'receipt_lost', accountCode: expenseCode });
    const hold = await heldBy(out.proposal.id);
    expect(hold?.dossierId).toBe(doc);
    if (!hold) throw new Error('not held');
    expect((await pairAnswer(hold, 'different')).status).toBe('ok');
    const codes = async () => (await view(out.proposal.id)).lookReasons?.map((r) => r.code) ?? [];
    expect(await codes()).not.toContain('same_purchase');
    expect(await codes()).not.toContain('document_unbooked');

    // Booked, with its item open: no *Pays an invoice* for it either.
    const ref = itemRefFor(cp, 'ASP-6215') as string;
    expect((await approve(await documentDraft(doc, cp, 'ASP-6215', 6215, '2026-09-08'))).status).toBe('ok');
    expect(await codes()).not.toContain('same_purchase');
    expect(await codes()).not.toContain('invoice_booked_use_pays');

    // The invoice's own payment arrives and is drafted on its own line, taking all that is open: still no note.
    const paying = await bankLine({
      amount: -6215,
      bookingDate: '2026-09-16',
      counterpartyName: 'Aspen Supplies',
      counterpartyIban: ASPEN_IBAN,
      description: 'ASP-6215',
    });
    expect(await rematch([ref])).toHaveLength(1);
    expect((await lineRow(paying)).status).toBe('proposed');
    expect(await codes()).not.toContain('same_purchase');
    expect(await codes()).not.toContain('invoice_booked_use_pays');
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

  it('gives C1’s note way only to the check’s own hold, an invoice with only an amount due among them', async () => {
    const cp = await counterparty('Fern Supplies', [FERN_IBAN]);
    const pays = (amount: number, bookingDate: string, description: string) =>
      bankLine({
        amount: -amount,
        bookingDate,
        counterpartyName: 'Fern Supplies',
        counterpartyIban: FERN_IBAN,
        description,
      });
    const bookDueOnly = async (amount: number, number: string, issueDate: string) => {
      const doc = await dossier({
        cpId: cp,
        name: 'Fern Supplies',
        totalGross: amount,
        amountDueOnly: true,
        issueDate,
        invoiceNumber: number,
      });
      expect((await approve(await documentDraft(doc, cp, number, amount, issueDate))).status).toBe('ok');
      return doc;
    };
    // Booked and open, in the check's window: the check holds the answer, and C1's note gives way to it.
    const dated = await bookDueOnly(4257, 'FRN-4257', '2026-08-03');
    const held = await view(
      (
        await answer(await pays(4257, '2026-08-10', 'FRN-4257'), {
          answer: 'receipt_lost',
          accountCode: expenseCode,
        })
      ).proposal.id,
    );
    expect(held.lookReasons?.find((r) => r.code === 'same_purchase')).toMatchObject({ dossierId: dated });
    expect(held.lookReasons?.some((r) => r.code === 'invoice_booked_use_pays')).toBe(false);

    // Booked without a date of its own, so the check dates it by the day it came, long after the payment: the check
    // doesn't reach it, and C1's note stays.
    const undated = await bookDueOnly(4268, 'FRN-4268', '2026-08-04');
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, undated));
    if (!row) throw new Error('no dossier');
    await db()
      .update(financeDossiers)
      .set({ fields: { ...row.fields, issueDate: null } })
      .where(eq(financeDossiers.id, undated));
    const noted = await view(
      (
        await answer(await pays(4268, '2026-08-11', 'FRN-4268'), {
          answer: 'receipt_lost',
          accountCode: expenseCode,
        })
      ).proposal.id,
    );
    expect(noted.lookReasons?.some((r) => r.code === 'same_purchase')).toBe(false);
    expect(noted.lookReasons).toContainEqual(
      expect.objectContaining({ code: 'invoice_booked_use_pays', dossierId: undated }),
    );
  });

  it('links a posted cost answer to an invoice booked after it, when the check doesn’t pair them', async () => {
    const cp = await counterparty('Delta Paper', [DELTA_IBAN]);
    const pays = (amount: number, bookingDate: string, description: string) =>
      bankLine({
        amount: -amount,
        bookingDate,
        counterpartyName: 'Delta Paper',
        counterpartyIban: DELTA_IBAN,
        description,
      });
    const late = await pays(9691, '2026-09-26', 'Invoice DP-77311');
    expect(
      (await approve((await answer(late, { answer: 'receipt_lost', accountCode: expenseCode })).proposal))
        .status,
    ).toBe('ok');
    // The invoice, dated 77 days before the payment, turns up and is booked.
    const lateRef = await openItem(cp, 'DP-77311', 9691, '2026-07-11');

    // Within the check's window the pair is the check's: the owner answered it, and this note never repeats it.
    const inWindow = await pays(9702, '2026-09-20', 'Invoice DP-77322');
    expect(
      (await approve((await answer(inWindow, { answer: 'receipt_lost', accountCode: expenseCode })).proposal))
        .status,
    ).toBe('ok');
    const doc = await dossier({
      cpId: cp,
      name: 'Delta Paper',
      totalGross: 9702,
      issueDate: '2026-09-15',
      invoiceNumber: 'DP-77322',
    });
    const docDraft = await documentDraft(doc, cp, 'DP-77322', 9702, '2026-09-15');
    const hold = await heldBy(docDraft.id);
    if (!hold) throw new Error('not held');
    expect((await pairAnswer(hold, 'different')).status).toBe('ok');
    expect((await approve(docDraft)).status).toBe('ok');

    const [admin] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!admin) throw new Error('no administration');
    const fits = async (line: string, minor?: number) =>
      (
        await accountantReport(db(), TEST_BURROW_ID, admin, '2026-09-01', '2026-09-30', '2026-10-15', minor)
      ).items.find((i) => i.kind === 'answer_fits_document' && i.bankLineId === line);
    expect(await fits(late)).toMatchObject({ answer: 'receipt_lost', itemRef: lateRef });
    // An app below the double check's minor doesn't know the answer's name.
    expect(await fits(late, FINANCE_REMATCH_MINOR - 1)).toMatchObject({ answer: null, itemRef: lateRef });
    expect(await fits(inWindow)).toBeUndefined();
  });

  it('lets a cost answer post only while its account can take a cost', async () => {
    const saveAccount = async (type: 'expense' | 'liability') => {
      const adm = (await call('GET', `/administrations/${adminId}`)).json().administration as {
        version: number;
      };
      const res = await call('PUT', `/administrations/${adminId}/accounts`, {
        expectedVersion: adm.version,
        accounts: [{ code: '4995', name: 'Proefkosten', type, role: null }],
      });
      expect(res.statusCode, res.body).toBe(200);
    };
    const pays = (amount: number) =>
      bankLine({
        amount: -amount,
        bookingDate: '2026-09-08',
        counterpartyName: 'Kiosk Example',
        counterpartyIban: null,
      });
    await saveAccount('expense');
    // The account became a liability after the answer, by a way that left the draft: look and approval refuse it.
    const first = await answer(await pays(1311), { answer: 'receipt_lost', accountCode: '4995' });
    await db()
      .update(financeAccounts)
      .set({ type: 'liability' })
      .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, '4995')));
    expect((await view(first.proposal.id)).lookReasons).toContainEqual(
      expect.objectContaining({ code: 'draft_outdated' }),
    );
    await expect(approve(first.proposal)).rejects.toMatchObject({
      extra: { details: { code: 'draft_outdated' } },
    });
    await db()
      .update(financeAccounts)
      .set({ type: 'expense' })
      .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, '4995')));

    // Made a liability in Settings: the waiting answer is put aside and its line waits again, as every answer's does.
    const line = await pays(1322);
    const second = await answer(line, { answer: 'no_receipt_kind', accountCode: '4995' });
    await saveAccount('liability');
    expect((await view(second.proposal.id)).status).toBe('superseded');
    expect((await lineRow(line)).status).toBe('new');
  });
});

describe('the double check and re-matching, kept to the facts', () => {
  it('checks a cost saved as a memorial with its bank line like a bank draft, the receipt before or after it', async () => {
    const cp = await counterparty('Pebble Bakery');
    const memorial = (line: string, amount: number, entryDate: string) =>
      create({
        kind: 'memorial',
        entryDate,
        bankLineId: line,
        lines: [
          pLine('1100', 0, amount, { bankLineId: line }),
          pLine(expenseCode, amount, 0, { bankLineId: line, vatCode: 'none' }),
        ],
      });
    // The receipt first, then the payment booked as a cost on a memorial that carries its line.
    const receipt = await dossier({
      cpId: cp,
      name: 'Pebble Bakery',
      kind: 'receipt',
      totalGross: 7311,
      issueDate: '2026-02-03',
    });
    const line = await bankLine({
      amount: -7311,
      bookingDate: '2026-02-04',
      counterpartyName: 'Pebble Bakery',
      counterpartyIban: null,
    });
    const memo = await memorial(line, 7311, '2026-02-04');
    expect(await heldBy(memo.id)).toMatchObject({ dossierId: receipt, costProposalId: memo.id });
    await expect(approve(memo)).rejects.toMatchObject({ extra: { details: { code: 'same_purchase' } } });

    // The memorial posted first, the receipt after it: the receipt's draft waits, and the accountant sees the pair.
    const line2 = await bankLine({
      amount: -7322,
      bookingDate: '2026-02-10',
      counterpartyName: 'Pebble Bakery',
      counterpartyIban: null,
    });
    const memo2 = await memorial(line2, 7322, '2026-02-10');
    expect((await approve(memo2)).status).toBe('ok');
    const receipt2 = await dossier({
      cpId: cp,
      name: 'Pebble Bakery',
      kind: 'receipt',
      totalGross: 7322,
      issueDate: '2026-02-09',
    });
    const draft2 = await documentDraft(receipt2, cp, 'PB-7322', 7322, '2026-02-09');
    expect(await heldBy(draft2.id)).toMatchObject({
      dossierId: receipt2,
      costProposalId: memo2.id,
      costPosted: true,
    });
    expect(await purchasePairItems(db(), adminId, '2026-02-01', '2026-02-28')).toContainEqual(
      expect.objectContaining({
        kind: 'possibly_same_purchase',
        partyMatch: true,
        held: true,
        bankLineId: line2,
        dossierId: receipt2,
      }),
    );
  });

  it('checks an invoice that has only an amount due, the invoice before or after the cost', async () => {
    const cp = await counterparty('Nimbus Tools', [NIMBUS_IBAN]);
    const doc = await dossier({
      cpId: cp,
      name: 'Nimbus Tools',
      totalGross: 7333,
      amountDueOnly: true,
      issueDate: '2026-03-02',
      invoiceNumber: 'NMB-7333',
    });
    const line = await bankLine({
      amount: -7333,
      bookingDate: '2026-03-05',
      counterpartyName: 'Nimbus Tools',
      counterpartyIban: NIMBUS_IBAN,
    });
    const cost = await costDraft(line, 7333, '2026-03-05');
    expect(await heldBy(cost.id)).toMatchObject({ dossierId: doc });

    const line2 = await bankLine({
      amount: -7344,
      bookingDate: '2026-03-12',
      counterpartyName: 'Nimbus Tools',
      counterpartyIban: NIMBUS_IBAN,
    });
    const cost2 = await costDraft(line2, 7344, '2026-03-12');
    expect((await approve(cost2)).status).toBe('ok');
    const doc2 = await dossier({
      cpId: cp,
      name: 'Nimbus Tools',
      totalGross: 7344,
      amountDueOnly: true,
      issueDate: '2026-03-10',
      invoiceNumber: 'NMB-7344',
    });
    const draft2 = await documentDraft(doc2, cp, 'NMB-7344', 7344, '2026-03-10');
    expect(await heldBy(draft2.id)).toMatchObject({ dossierId: doc2, costPosted: true });
    expect(await purchasePairItems(db(), adminId, '2026-03-01', '2026-03-31')).toContainEqual(
      expect.objectContaining({
        kind: 'possibly_same_purchase',
        partyMatch: true,
        bankLineId: line2,
        dossierId: doc2,
      }),
    );
  });

  it('frees a pair by Different purchase only while the facts the owner answered stay as they were', async () => {
    const cp = await counterparty('Thistle Print', [THISTLE_IBAN]);
    const doc = await dossier({
      cpId: cp,
      name: 'Thistle Print',
      totalGross: 7355,
      issueDate: '2026-04-02',
      invoiceNumber: 'INV-7355-B',
    });
    const line = await bankLine({
      amount: -7355,
      bookingDate: '2026-04-06',
      counterpartyName: 'Thistle Print',
      counterpartyIban: THISTLE_IBAN,
      description: 'Invoice INV-7355-A',
    });
    const cost = await costDraft(line, 7355, '2026-04-06');
    const hold = await heldBy(cost.id);
    if (!hold) throw new Error('not held');
    expect((await pairAnswer(hold, 'different')).status).toBe('ok');
    // Posting the same facts bumps the counters and keeps the answer.
    expect((await approve(cost)).status).toBe('ok');
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, doc));
    if (!row) throw new Error('no dossier');
    // The owner corrects the invoice's number to the one the payment names: the pair is checked again.
    const corrected = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId: doc,
      expectedVersion: row.version,
      fields: { ...row.fields, invoiceNumber: 'INV-7355-A' },
    });
    expect(corrected.status, JSON.stringify(corrected)).toBe('ok');
    const docDraft = await documentDraft(doc, cp, 'INV-7355-A', 7355, '2026-04-02');
    expect(await heldBy(docDraft.id)).toMatchObject({
      dossierId: doc,
      costProposalId: cost.id,
      costPosted: true,
    });

    // A cost draft edited in place: new words keep the answer, another account is another fact.
    const doc2 = await dossier({
      cpId: cp,
      name: 'Thistle Print',
      totalGross: 7366,
      issueDate: '2026-04-12',
      invoiceNumber: 'THP-7366',
    });
    const line2 = await bankLine({
      amount: -7366,
      bookingDate: '2026-04-14',
      counterpartyName: 'Thistle Print',
      counterpartyIban: THISTLE_IBAN,
    });
    const cost2 = await costDraft(line2, 7366, '2026-04-14');
    const hold2 = await heldBy(cost2.id);
    if (!hold2) throw new Error('not held');
    expect((await pairAnswer(hold2, 'different')).status).toBe('ok');
    const reworded = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: cost2.id,
      expectedVersion: cost2.version,
      description: 'Toner',
    });
    if (reworded.status !== 'ok') throw new Error('save failed');
    expect(await heldBy(cost2.id)).toBeNull();
    const moved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: cost2.id,
      expectedVersion: reworded.result.version,
      lines: [
        pLine('1100', 0, 7366, { bankLineId: line2 }),
        pLine(otherExpenseCode, 7366, 0, { bankLineId: line2, vatCode: 'none' }),
      ],
    });
    expect(moved.status).toBe('ok');
    expect(await heldBy(cost2.id)).toMatchObject({ dossierId: doc2, costProposalId: cost2.id });
  });

  it('holds a payment collected by a payment provider that names the shop’s invoice in full', async () => {
    const shop = await counterparty('Example Webshop', [WEBSHOP_IBAN]);
    const doc = await dossier({
      cpId: shop,
      name: 'Example Webshop B.V.',
      totalGross: 12995,
      issueDate: '2026-05-03',
      invoiceNumber: 'WSH-2026-104411',
      supplierIban: WEBSHOP_IBAN,
    });
    const line = await bankLine({
      amount: -12995,
      bookingDate: '2026-05-04',
      counterpartyName: 'Stichting Mollie Payments',
      counterpartyIban: MOLLIE_IBAN,
      description: 'Order 4410 Factuur WSH-2026-104411 Example Webshop',
    });
    const cost = await costDraft(line, 12995, '2026-05-04');
    expect(await heldBy(cost.id)).toMatchObject({ dossierId: doc });
  });

  it('holds no new cost against a document that has its payment', async () => {
    const cp = await counterparty('Rentwise Offices', [RENT_IBAN]);
    const pays = (amount: number, bookingDate: string, description: string) =>
      bankLine({
        amount: -amount,
        bookingDate,
        counterpartyName: 'Rentwise Offices',
        counterpartyIban: RENT_IBAN,
        description,
      });
    // January's invoice is booked and paid by January's payment.
    const jan = await openItem(cp, 'RW-2026-0101', 7377, '2026-01-15');
    const janLine = await pays(7377, '2026-01-20', 'RW-2026-0101');
    expect(await rematch([jan])).toHaveLength(1);
    expect((await approve(await view((await lineRow(janLine)).proposalId as string))).status).toBe('ok');
    // February's payment of the same amount to the same IBAN, booked as a cost: January's invoice has its payment.
    const feb = await costDraft(await pays(7377, '2026-02-14', 'Rent February'), 7377, '2026-02-14');
    expect(await heldBy(feb.id)).toBeNull();
    expect((await approve(feb)).status).toBe('ok');

    // A pending payment draft on another line that takes an invoice in full: no hold either.
    const mar = await openItem(cp, 'RW-2026-0301', 7388, '2026-03-15');
    const marLine = await pays(7388, '2026-03-18', 'RW-2026-0301');
    expect(await rematch([mar])).toHaveLength(1);
    expect((await lineRow(marLine)).status).toBe('proposed');
    const other = await costDraft(await pays(7388, '2026-03-20', 'Rent'), 7388, '2026-03-20');
    expect(await heldBy(other.id)).toBeNull();
  });

  it('remembers Same purchase on a document not booked yet, and drafts the payment once it is booked', async () => {
    const cp = await counterparty('Corner Cafe');
    const receipt = await dossier({
      cpId: cp,
      name: 'Corner Cafe',
      kind: 'receipt',
      totalGross: 7399,
      issueDate: '2026-06-02',
    });
    const line = await bankLine({
      amount: -7399,
      bookingDate: '2026-06-02',
      counterpartyName: 'Corner Cafe',
      counterpartyIban: null,
    });
    const cost = await costDraft(line, 7399, '2026-06-02');
    const hold = await heldBy(cost.id);
    expect(hold).toMatchObject({ documentBooked: false, canSame: true });
    if (!hold) throw new Error('not held');
    // The app hears that the payment is drafted once the receipt is booked.
    expect((await pairAnswerAtRoute(hold, 'same')).body).toMatchObject({
      payment: null,
      paymentWhenBooked: true,
    });
    expect((await lineRow(line)).status).toBe('new');

    // The receipt is booked: the payment the owner said it is gets its draft.
    const stop = listenForBookedItems();
    try {
      expect((await approve(await documentDraft(receipt, cp, 'CCF-7399', 7399, '2026-06-02'))).status).toBe(
        'ok',
      );
      await t.services.background.settle();
    } finally {
      stop();
    }
    const row = await lineRow(line);
    expect(row.status).toBe('proposed');
    const payment = await view(row.proposalId as string);
    expect(payment.origin).toEqual({ kind: 'pays_item' });
    expect(payment.lines.some((l) => l.itemRef === itemRefFor(cp, 'CCF-7399'))).toBe(true);
  });

  it('counts a line restored between the search and the command as a contender', async () => {
    const cp = await counterparty('Orchard Supplies');
    const first = await bankLine({
      amount: -7411,
      bookingDate: '2026-06-10',
      counterpartyName: 'Orchard Supplies',
      counterpartyIban: null,
      description: 'Invoice ORS-2026-0071',
    });
    const second = await bankLine({
      amount: -7411,
      bookingDate: '2026-06-11',
      counterpartyName: 'Orchard Supplies',
      counterpartyIban: null,
      description: 'ORS-2026-0071',
    });
    const act = (id: string, action: 'ignore' | 'restore') =>
      call('POST', `/bank/lines/${id}/act`, { action }).then((r) => expect(r.statusCode, r.body).toBe(200));
    await act(second, 'ignore');
    const ref = await openItem(cp, 'ORS-2026-0071', 7411, '2026-06-01');
    const found = (await rematchCandidateLines(db(), TEST_BURROW_ID, adminId, [ref])) ?? [];
    expect(found).toEqual([first]);
    // The owner restores the other line before the command takes the lock: two lines name the invoice.
    await act(second, 'restore');
    expect(await rematch([ref], found)).toEqual([]);
    for (const line of [first, second]) expect((await lineRow(line)).status).toBe('new');
  });

  it('finds a reference written with ß in the database as the matcher reads it', async () => {
    const cp = await counterparty('Strasse Moebel');
    const upper = await bankLine({
      amount: -7422,
      bookingDate: '2026-06-15',
      counterpartyName: 'Strasse Moebel',
      counterpartyIban: null,
      description: 'STRASSE-2026-0028',
    });
    const sharp = await bankLine({
      amount: -7422,
      bookingDate: '2026-06-16',
      counterpartyName: 'Strasse Moebel',
      counterpartyIban: null,
      description: 'Straße-2026-0028',
    });
    const ref = await openItem(cp, 'STRASSE-2026-0028', 7422, '2026-06-12');
    expect([...((await rematchCandidateLines(db(), TEST_BURROW_ID, adminId, [ref])) ?? [])].sort()).toEqual(
      [upper, sharp].sort(),
    );
    expect(await rematch([ref])).toEqual([]);
  });

  it('refuses a held draft to an app below the minor with a refusal it knows, and keeps the hold', async () => {
    const cp = await counterparty('Lumen Lamps', [LUMEN_IBAN]);
    const pays = (amount: number, bookingDate: string) =>
      bankLine({
        amount: -amount,
        bookingDate,
        counterpartyName: 'Lumen Lamps',
        counterpartyIban: LUMEN_IBAN,
      });
    // The document waits unbooked: C1's words say to book it first.
    const doc = await dossier({
      cpId: cp,
      name: 'Lumen Lamps',
      totalGross: 7433,
      issueDate: '2026-07-01',
      invoiceNumber: 'LL-7433',
    });
    const cost = await costDraft(await pays(7433, '2026-07-02'), 7433, '2026-07-02');
    await expect(approveAt(FINANCE_REMATCH_MINOR - 1, cost)).rejects.toMatchObject({
      extra: { details: { code: 'needs_look', reason: { code: 'document_unbooked', dossierId: doc } } },
    });
    // Older still, without C1's reasons: the code alone.
    const oldest = await approveAt(FINANCE_ANSWERS_MINOR - 1, cost).catch((e: unknown) => e);
    expect(oldest).toMatchObject({ extra: { details: { code: 'needs_look' } } });
    expect((oldest as { extra: { details: { reason?: unknown } } }).extra.details.reason).toBeUndefined();
    // The app that knows the hold gets it as it is.
    await expect(approveAt(FINANCE_REMATCH_MINOR, cost)).rejects.toMatchObject({
      extra: { details: { code: 'same_purchase' } },
    });
    expect((await view(cost.id)).status).toBe('draft');

    // A booked invoice still open: use Pays an invoice.
    const booked = await openItem(cp, 'LL-7444', 7444, '2026-07-05');
    const cost2 = await costDraft(await pays(7444, '2026-07-06'), 7444, '2026-07-06');
    await expect(approveAt(FINANCE_REMATCH_MINOR - 1, cost2)).rejects.toMatchObject({
      extra: {
        details: { code: 'needs_look', reason: { code: 'invoice_booked_use_pays', itemRef: booked } },
      },
    });
  });

  it('lists every posted cost answer for the accountant, marked when changed before posting', async () => {
    const pays = (amount: number) =>
      bankLine({
        amount: -amount,
        bookingDate: '2026-08-20',
        counterpartyName: 'Kiosk Example',
        counterpartyIban: null,
      });
    // As Finance drafted it.
    const plain = await costAnswerDraft(await pays(7455), 7455, '2026-08-20');
    expect((await approve(plain)).status).toBe('ok');
    // Another account chosen by hand before posting.
    const movedLine = await pays(7466);
    const moved = await costAnswerDraft(movedLine, 7466, '2026-08-20');
    const movedSaved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: moved.id,
      expectedVersion: moved.version,
      lines: [
        pLine('1100', 0, 7466, { bankLineId: movedLine, vatCode: 'none' }),
        pLine(otherExpenseCode, 7466, 0, { bankLineId: movedLine, vatCode: 'none' }),
      ],
    });
    if (movedSaved.status !== 'ok') throw new Error('save failed');
    expect((await approve(movedSaved.result)).status).toBe('ok');
    // Only its words changed: posted from a later version, so not as Finance answered it either.
    const words = await costAnswerDraft(await pays(7477), 7477, '2026-08-20');
    const wordsSaved = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: words.id,
      expectedVersion: words.version,
      description: 'Parking',
    });
    if (wordsSaved.status !== 'ok') throw new Error('save failed');
    expect((await approve(wordsSaved.result)).status).toBe('ok');

    const items = await purchasePairItems(db(), adminId, '2026-08-20', '2026-08-20');
    const costs = items.flatMap((i) => (i.kind === 'cost_answer' ? [i] : []));
    expect(
      costs.map((c) => [c.entryId === null, c.lines.map((l) => [l.accountCode, l.debit]), c.edited]),
    ).toEqual([
      [false, [[expenseCode, 7455]], false],
      [false, [[otherExpenseCode, 7466]], true],
      [false, [[expenseCode, 7477]], true],
    ]);
  });

  it('says on the accountant’s list whether an amount-only pair’s parties differ or are unknown', async () => {
    const cp = await counterparty('Quiet Goods');
    const doc = await dossier({
      cpId: cp,
      name: 'Quiet Goods',
      totalGross: 7488,
      issueDate: '2026-09-01',
      invoiceNumber: 'QG-7488',
    });
    expect((await approve(await documentDraft(doc, cp, 'QG-7488', 7488, '2026-09-01'))).status).toBe('ok');
    // A card payment without a name or IBAN: nothing tells who was paid.
    const line = await bankLine({
      amount: -7488,
      bookingDate: '2026-09-03',
      counterpartyName: null,
      counterpartyIban: null,
    });
    const cost = await costDraft(line, 7488, '2026-09-03');
    expect(await heldBy(cost.id)).toBeNull();
    expect((await approve(cost)).status).toBe('ok');
    const items = await purchasePairItems(db(), adminId, '2026-09-01', '2026-09-30');
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: 'possibly_same_purchase',
        partyMatch: false,
        partiesDiffer: false,
        bankLineId: line,
      }),
    );
  });
});

describe('the double check and re-matching, kept to their own facts', () => {
  it('keeps a booked document with no item of its own in the check: a receipt booked without one, a credit note on its invoice', async () => {
    const bakery = await counterparty('Corner Bakery');
    const bakeryLine = (amount: number, bookingDate: string) =>
      bankLine({ amount, bookingDate, counterpartyName: 'Corner Bakery', counterpartyIban: null });
    // A receipt booked as an earlier runtime booked one without a number: its payable has no item.
    const receipt = await dossier({
      cpId: bakery,
      name: 'Corner Bakery',
      kind: 'receipt',
      totalGross: 7611,
      issueDate: '2026-10-02',
    });
    const booking = await create({
      kind: 'purchase',
      entryDate: '2026-10-02',
      dossierId: receipt,
      counterpartyId: bakery,
      lines: [
        pLine(expenseCode, 7611, 0, { vatCode: 'none' }),
        pLine(payablesCode, 0, 7611, { counterpartyId: bakery }),
      ],
    });
    expect((await approve(booking)).status).toBe('ok');
    const cost = await costDraft(await bakeryLine(-7611, '2026-10-05'), 7611, '2026-10-05');
    expect(await heldBy(cost.id)).toMatchObject({ dossierId: receipt, documentBooked: true });
    await expect(approve(cost)).rejects.toMatchObject({ extra: { details: { code: 'same_purchase' } } });

    // A receipt booked with its own payment has it: another payment of its amount at the shop is another purchase.
    const paid = await dossier({
      cpId: bakery,
      name: 'Corner Bakery',
      kind: 'receipt',
      totalGross: 7622,
      issueDate: '2026-10-08',
    });
    const paidLine = await bakeryLine(-7622, '2026-10-08');
    const withPayment = await create({
      kind: 'bank',
      entryDate: '2026-10-08',
      bankLineId: paidLine,
      dossierId: paid,
      lines: [
        pLine('1100', 0, 7622, { bankLineId: paidLine }),
        pLine(expenseCode, 7622, 0, { bankLineId: paidLine, vatCode: 'none' }),
      ],
    });
    expect((await approve(withPayment)).status).toBe('ok');
    const next = await costDraft(await bakeryLine(-7622, '2026-10-12'), 7622, '2026-10-12');
    expect(await heldBy(next.id)).toBeNull();

    // A credit note booked on the invoice it corrects: the item is the invoice's, the refund booked as a cost is held.
    const lamps = await counterparty('Harbor Lamps');
    const invoice = await dossier({
      cpId: lamps,
      name: 'Harbor Lamps',
      totalGross: 20000,
      issueDate: '2026-10-10',
      invoiceNumber: 'HL-2026-0310',
    });
    expect(
      (await approve(await documentDraft(invoice, lamps, 'HL-2026-0310', 20000, '2026-10-10'))).status,
    ).toBe('ok');
    const note = await dossier({
      cpId: lamps,
      name: 'Harbor Lamps',
      kind: 'purchase_credit_note',
      totalGross: 7633,
      issueDate: '2026-10-14',
      invoiceNumber: 'HL-CN-0310',
      credits: { invoiceNumber: 'HL-2026-0310', dossierId: invoice },
    });
    const noteBooking = await create({
      kind: 'credit_note',
      entryDate: '2026-10-14',
      dossierId: note,
      counterpartyId: lamps,
      invoiceNumber: 'HL-CN-0310',
      lines: [
        pLine(payablesCode, 7633, 0, { counterpartyId: lamps, itemRef: itemRefFor(lamps, 'HL-2026-0310') }),
        pLine(expenseCode, 0, 7633, { vatCode: 'none' }),
      ],
    });
    expect((await approve(noteBooking)).status).toBe('ok');
    const refundLine = await bankLine({
      amount: 7633,
      bookingDate: '2026-10-20',
      counterpartyName: 'Harbor Lamps',
      counterpartyIban: null,
    });
    const refund = await create({
      kind: 'bank',
      entryDate: '2026-10-20',
      bankLineId: refundLine,
      lines: [
        pLine('1100', 7633, 0, { bankLineId: refundLine }),
        pLine(expenseCode, 0, 7633, { bankLineId: refundLine, vatCode: 'none' }),
      ],
    });
    expect(await heldBy(refund.id)).toMatchObject({ dossierId: note, documentBooked: true });
    // Its invoice paid, the item settles; the item is still the invoice's, so the credit note stays in the check.
    const rest = await bankLine({
      amount: -12367,
      bookingDate: '2026-10-22',
      counterpartyName: 'Harbor Lamps',
      counterpartyIban: null,
      description: 'HL-2026-0310',
    });
    expect(await rematch([itemRefFor(lamps, 'HL-2026-0310') as string])).toHaveLength(1);
    expect((await approve(await view((await lineRow(rest)).proposalId as string))).status).toBe('ok');
    expect(await heldBy(refund.id)).toMatchObject({ dossierId: note, documentBooked: true });
    expect(await purchasePairItems(db(), adminId, '2026-10-01', '2026-10-31')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'possibly_same_purchase', held: true, dossierId: receipt }),
        expect.objectContaining({ kind: 'possibly_same_purchase', held: true, dossierId: note }),
      ]),
    );
  });

  it('drafts no payment on a line a receipt holds, by re-matching or by a remembered Same purchase', async () => {
    const shop = await counterparty('Webshop Example');
    const line = await bankLine({
      amount: -7644,
      bookingDate: '2026-10-21',
      counterpartyName: 'Webshop Example',
      counterpartyIban: null,
      description: 'Factuur WS2026-104411',
    });
    // The owner added the webshop's receipt to the line; it waits to be typed, so the line has no payment draft yet.
    await receiptHolding(line, shop, 'Webshop Example', 7644, '2026-10-20');
    const ref = await openItem(shop, 'WS2026-104411', 7644, '2026-10-20');
    expect(await rematchCandidateLines(db(), TEST_BURROW_ID, adminId, [ref])).toEqual([line]);
    expect(await rematch([ref])).toEqual([]);
    expect(await lineRow(line)).toMatchObject({ status: 'new', proposalId: null });

    // Same purchase on a receipt not booked yet; before it is booked, the owner adds another receipt to the line.
    const cafe = await counterparty('Lantern Cafe');
    const first = await dossier({
      cpId: cafe,
      name: 'Lantern Cafe',
      kind: 'receipt',
      totalGross: 7655,
      issueDate: '2026-10-22',
    });
    const cafeLine = await bankLine({
      amount: -7655,
      bookingDate: '2026-10-22',
      counterpartyName: 'Lantern Cafe',
      counterpartyIban: null,
    });
    const hold = await heldBy((await costDraft(cafeLine, 7655, '2026-10-22')).id);
    if (!hold) throw new Error('not held');
    expect((await pairAnswer(hold, 'same')).status).toBe('ok');
    await receiptHolding(cafeLine, cafe, 'Lantern Cafe', 7655, '2026-10-22');
    const stop = listenForBookedItems();
    try {
      expect((await approve(await documentDraft(first, cafe, 'LC-7655', 7655, '2026-10-22'))).status).toBe(
        'ok',
      );
      await t.services.background.settle();
    } finally {
      stop();
    }
    expect(await lineRow(cafeLine)).toMatchObject({ status: 'new', proposalId: null });
  });

  it('drafts a remembered Same purchase only for the purchase answered, past a parked answer the line got since', async () => {
    const stall = await counterparty('Market Stall Example');
    /** An invoice not booked yet and a payment of its amount booked as a cost, answered *Same purchase*. */
    const answered = async (number: string, amount: number, day: string) => {
      const doc = await dossier({
        cpId: stall,
        name: 'Market Stall Example',
        totalGross: amount,
        issueDate: day,
        invoiceNumber: number,
      });
      const line = await bankLine({
        amount: -amount,
        bookingDate: day,
        counterpartyName: 'Market Stall Example',
        counterpartyIban: null,
      });
      const hold = await heldBy((await costDraft(line, amount, day)).id);
      if (!hold) throw new Error('not held');
      expect((await pairAnswer(hold, 'same')).status).toBe('ok');
      expect((await lineRow(line)).status).toBe('new');
      return { doc, line };
    };
    const correct = async (doc: string, change: (fields: InvoiceFields) => InvoiceFields) => {
      const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, doc));
      if (!row) throw new Error('no dossier');
      const out = await t.commit(IDS.mara, financeUpdateDossierFields, {
        dossierId: doc,
        expectedVersion: row.version,
        fields: change(row.fields),
      });
      expect(out.status, JSON.stringify(out)).toBe('ok');
      const [after] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, doc));
      return after?.counterpartyId as string;
    };
    const book = async (doc: string, cpId: string, number: string, amount: number, day: string) => {
      const stop = listenForBookedItems();
      try {
        expect((await approve(await documentDraft(doc, cpId, number, amount, day))).status).toBe('ok');
        await t.services.background.settle();
      } finally {
        stop();
      }
    };

    // Corrected to a larger total: the payment would be a part payment the owner never linked to it.
    const larger = await answered('MSE-7666', 7666, '2026-10-24');
    await correct(larger.doc, (f) => ({ ...f, totalGross: 9000, totalNet: 9000 }));
    await book(larger.doc, stall, 'MSE-7666', 9000, '2026-10-24');
    expect(await lineRow(larger.line)).toMatchObject({ status: 'new', proposalId: null });

    // Corrected to another supplier.
    const moved = await answered('MSE-7677', 7677, '2026-10-25');
    const otherStall = await correct(moved.doc, (f) => ({
      ...f,
      supplier: { ...f.supplier, name: 'Willow Stall Example' },
    }));
    expect(otherStall).not.toBe(stall);
    await book(moved.doc, otherStall, 'MSE-7677', 7677, '2026-10-25');
    expect(await lineRow(moved.line)).toMatchObject({ status: 'new', proposalId: null });

    // Unchanged, while the line got Finance's unedited *Decide later* answer: the payment supersedes it.
    const parked = await answered('MSE-7688', 7688, '2026-10-26');
    const [later] = await db()
      .insert(financeProposals)
      .values({
        id: newId('financeProposal'),
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: parked.line,
        kind: 'bank',
        status: 'draft',
        version: 1,
        entryDate: '2026-10-26',
        description: 'Decide later',
        lines: [
          pLine('1100', 0, 7688, { bankLineId: parked.line }),
          pLine(suspenseCode, 7688, 0, { bankLineId: parked.line }),
        ],
        madeBy: 'person',
        origin: { kind: 'answer', answer: 'decide_later' },
        edited: false,
        linesBy: 'person',
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: later?.id })
      .where(eq(financeBankLines.id, parked.line));
    await book(parked.doc, stall, 'MSE-7688', 7688, '2026-10-26');
    const row = await lineRow(parked.line);
    expect(row.proposalId).not.toBe(later?.id);
    expect(await view(row.proposalId as string)).toMatchObject({ origin: { kind: 'pays_item' } });
    expect((await view(later?.id as string)).status).toBe('superseded');
  });

  it('drafts no remembered Same purchase when the document’s booking was changed to another amount', async () => {
    const stall = await counterparty('Canal Stall Example');
    const doc = await dossier({
      cpId: stall,
      name: 'Canal Stall Example',
      totalGross: 7399,
      issueDate: '2026-11-02',
      invoiceNumber: 'CSE-7399',
    });
    const line = await bankLine({
      amount: -7399,
      bookingDate: '2026-11-02',
      counterpartyName: 'Canal Stall Example',
      counterpartyIban: null,
    });
    const hold = await heldBy((await costDraft(line, 7399, '2026-11-02')).id);
    if (!hold) throw new Error('not held');
    expect((await pairAnswer(hold, 'same')).status).toBe('ok');
    // The owner puts €90 on the payable in the booking's editor; the document's fields stay as they were.
    const draft = await documentDraft(doc, stall, 'CSE-7399', 7399, '2026-11-02');
    const edited = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      lines: [
        pLine(expenseCode, 9000, 0, { vatCode: 'none' }),
        pLine(payablesCode, 0, 9000, { counterpartyId: stall, itemRef: itemRefFor(stall, 'CSE-7399') }),
      ],
    });
    if (edited.status !== 'ok') throw new Error(`save failed: ${JSON.stringify(edited)}`);
    const stop = listenForBookedItems();
    try {
      expect((await approve(edited.result)).status).toBe('ok');
      await t.services.background.settle();
    } finally {
      stop();
    }
    expect(await lineRow(line)).toMatchObject({ status: 'new', proposalId: null });
  });

  it('counts a standalone credit note as paid once its refund posts', async () => {
    const desk = await counterparty('Return Desk Example');
    const refundLine = (bookingDate: string) =>
      bankLine({
        amount: 4995,
        bookingDate,
        counterpartyName: 'Return Desk Example',
        counterpartyIban: null,
      });
    // A credit note on an item of its own, not linked to an invoice: its booking debits the payable.
    const note = await dossier({
      cpId: desk,
      name: 'Return Desk Example',
      kind: 'purchase_credit_note',
      totalGross: 4995,
      issueDate: '2026-11-03',
      invoiceNumber: 'RDE-CN-4995',
    });
    const ref = itemRefFor(desk, 'RDE-CN-4995') as string;
    const noteBooking = await create({
      kind: 'credit_note',
      entryDate: '2026-11-03',
      dossierId: note,
      counterpartyId: desk,
      invoiceNumber: 'RDE-CN-4995',
      lines: [
        pLine(payablesCode, 4995, 0, { counterpartyId: desk, itemRef: ref }),
        pLine(expenseCode, 0, 4995, { vatCode: 'none' }),
      ],
    });
    expect((await approve(noteBooking)).status).toBe('ok');
    // The supplier's refund of it, booked as *Pays an invoice* books it.
    const first = await refundLine('2026-11-05');
    const refund = await create({
      kind: 'bank',
      entryDate: '2026-11-05',
      bankLineId: first,
      lines: [
        pLine('1100', 4995, 0, { bankLineId: first }),
        pLine(payablesCode, 0, 4995, { bankLineId: first, counterpartyId: desk, itemRef: ref }),
      ],
    });
    expect((await approve(refund)).status).toBe('ok');
    // Another refund of the same amount for another return, booked as a cost: the note has its refund.
    const second = await refundLine('2026-11-09');
    const cost = await create({
      kind: 'bank',
      entryDate: '2026-11-09',
      bankLineId: second,
      lines: [
        pLine('1100', 4995, 0, { bankLineId: second }),
        pLine(expenseCode, 0, 4995, { bankLineId: second, vatCode: 'none' }),
      ],
    });
    expect(await heldBy(cost.id)).toBeNull();
    expect(
      (await purchasePairItems(db(), adminId, '2026-11-01', '2026-11-30')).filter(
        (i) => 'dossierId' in i && i.dossierId === note,
      ),
    ).toEqual([]);
  });

  it('reads whether a booked invoice is paid in its own business, when another has the same party and number', async () => {
    const made = await call('POST', '/administrations', {
      name: 'PairCo Works',
      legalName: 'PairCo Works Example B.V.',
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
    expect(made.statusCode, made.body).toBe(201);
    const works = made.json().administration.id as string;
    const chart = (await call('GET', `/administrations/${works}/accounts`)).json().accounts as Array<{
      code: string;
      type: string;
      role: string | null;
    }>;
    const worksExpense = chart.find((a) => a.type === 'expense' && !a.role)?.code as string;
    const worksPayables = chart.find((a) => a.role === 'payables')?.code as string;
    const shared = await counterparty('Shared Supplier Example');
    const number = 'SSE-2026-5011';
    // PairCo books the invoice and pays it.
    const paid = await dossier({
      cpId: shared,
      name: 'Shared Supplier Example',
      totalGross: 5011,
      issueDate: '2026-11-04',
      invoiceNumber: number,
    });
    expect((await approve(await documentDraft(paid, shared, number, 5011, '2026-11-04'))).status).toBe('ok');
    const payment = await bankLine({
      amount: -5011,
      bookingDate: '2026-11-06',
      counterpartyName: 'Shared Supplier Example',
      counterpartyIban: null,
      description: number,
    });
    expect(await rematch([itemRefFor(shared, number) as string])).toHaveLength(1);
    expect((await approve(await view((await lineRow(payment)).proposalId as string))).status).toBe('ok');
    // The other business books its own invoice of that party and number, not paid yet.
    const open = await dossier({
      adminId: works,
      cpId: shared,
      name: 'Shared Supplier Example',
      totalGross: 5011,
      issueDate: '2026-11-04',
      invoiceNumber: number,
    });
    const booking = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: works,
      description: 'Test',
      kind: 'purchase',
      entryDate: '2026-11-04',
      dossierId: open,
      counterpartyId: shared,
      invoiceNumber: number,
      lines: [
        pLine(worksExpense, 5011, 0, { vatCode: 'none' }),
        pLine(worksPayables, 0, 5011, { counterpartyId: shared, itemRef: itemRefFor(shared, number) }),
      ],
    });
    if (booking.status !== 'ok') throw new Error(`create failed: ${JSON.stringify(booking)}`);
    expect((await approve(booking.result)).status).toBe('ok');
    // Both businesses read together, as To do does for all of them.
    const found = (await pairDocumentsByAmount(db(), [adminId, works], [-5011])).filter(
      (d) => d.id === paid || d.id === open,
    );
    expect(found).toHaveLength(2);
    const { paid: paidIds } = await paidDocuments(db(), found);
    expect([...paidIds].filter((id) => id === paid || id === open)).toEqual([paid]);
  });

  it('lets a line a receipt holds for another document contest no invoice it names', async () => {
    const office = await counterparty('Slate Office Example');
    const pays = (bookingDate: string) =>
      bankLine({
        amount: -7733,
        bookingDate,
        counterpartyName: 'Slate Office Example',
        counterpartyIban: null,
        description: 'Factuur SOE2026-7733',
      });
    const first = await pays('2026-11-06');
    const second = await pays('2026-11-07');
    // The owner added a receipt to the second payment; it waits to be typed, so that line pays only the receipt.
    await receiptHolding(second, office, 'Slate Office Example', 7733, '2026-11-07');
    const ref = await openItem(office, 'SOE2026-7733', 7733, '2026-11-05');
    const drafted = await rematch([ref]);
    expect(drafted).toHaveLength(1);
    expect(await lineRow(first)).toMatchObject({ status: 'proposed', proposalId: drafted[0] });
    expect(await lineRow(second)).toMatchObject({ status: 'new', proposalId: null });
  });

  it('lists every cost answer whole: split across costs, partly a loan, or with its VAT corrected after posting', async () => {
    const pays = (amount: number) =>
      bankLine({
        amount: -amount,
        bookingDate: '2026-11-20',
        counterpartyName: 'Parking Example',
        counterpartyIban: null,
      });
    const save = async (draft: { id: string; version: number }, lines: ProposalLine[]) => {
      const out = await t.commit(IDS.mara, financeUpdateProposal, {
        proposalId: draft.id,
        expectedVersion: draft.version,
        lines,
      });
      if (out.status !== 'ok') throw new Error(`save failed: ${JSON.stringify(out)}`);
      expect((await approve(out.result)).status).toBe('ok');
    };
    // €100 split before posting into a €60 fee and €40 of loan principal: no cost shape, still a cost answer.
    const loanLine = await pays(10000);
    await save(await costAnswerDraft(loanLine, 10000, '2026-11-20'), [
      pLine('1100', 0, 10000, { bankLineId: loanLine, vatCode: 'none' }),
      pLine(expenseCode, 6000, 0, { bankLineId: loanLine, vatCode: 'none' }),
      pLine(loanCode, 4000, 0, { bankLineId: loanLine }),
    ]);
    // Split across two costs.
    const splitLine = await pays(7699);
    await save(await costAnswerDraft(splitLine, 7699, '2026-11-20'), [
      pLine('1100', 0, 7699, { bankLineId: splitLine, vatCode: 'none' }),
      pLine(expenseCode, 5000, 0, { bankLineId: splitLine, vatCode: 'none' }),
      pLine(otherExpenseCode, 2699, 0, { bankLineId: splitLine, vatCode: 'none' }),
    ]);
    // Posted as Finance drafted it, then its VAT corrected; and one changed before posting, then corrected too.
    const corrected: string[] = [];
    for (const [amount, edit] of [
      [7711, false],
      [7722, true],
    ] as const) {
      const line = await pays(amount);
      const draft = await costAnswerDraft(line, amount, '2026-11-20');
      if (edit) {
        const worded = await t.commit(IDS.mara, financeUpdateProposal, {
          proposalId: draft.id,
          expectedVersion: draft.version,
          description: 'Parking garage',
        });
        if (worded.status !== 'ok') throw new Error('save failed');
        expect((await approve(worded.result)).status).toBe('ok');
      } else expect((await approve(draft)).status).toBe('ok');
      const [posted] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
      const [costLine] = await db()
        .select()
        .from(financeLines)
        .where(eq(financeLines.entryId, posted?.entryId as string))
        .then((rows) => rows.filter((r) => r.debit === amount));
      const fixed = await t.commit(IDS.mara, financeSetEntryVat, {
        entryId: posted?.entryId as string,
        lineId: costLine?.id as string,
        vatCode: 'nl_exempt',
        idempotencyKey: key(),
        reason: 'Test',
      });
      expect(fixed.status, JSON.stringify(fixed)).toBe('ok');
      if (fixed.status === 'ok') corrected.push(fixed.result.correctionId);
    }

    const costs = (await purchasePairItems(db(), adminId, '2026-11-20', '2026-11-20')).flatMap((i) =>
      i.kind === 'cost_answer' ? [i] : [],
    );
    const byLine = (line: string) => costs.find((c) => c.bankLineId === line);
    expect(byLine(loanLine)).toMatchObject({
      edited: true,
      lines: [
        { accountCode: expenseCode, debit: 6000 },
        { accountCode: loanCode, debit: 4000 },
      ],
    });
    expect(byLine(splitLine)).toMatchObject({
      edited: true,
      lines: [
        { accountCode: expenseCode, debit: 5000 },
        { accountCode: otherExpenseCode, debit: 2699 },
      ],
    });
    // The corrected copies keep their answer and count as changed; the reversed originals are gone.
    expect(costs.filter((c) => corrected.includes(c.entryId)).map((c) => [c.answer, c.edited])).toEqual([
      ['receipt_lost', true],
      ['receipt_lost', true],
    ]);
    expect(costs).toHaveLength(4);
    // Its CSV has a row for each of those lines.
    const csv = await call(
      'GET',
      `/exports/csv?administrationId=${adminId}&report=accountant&from=2026-11-20&to=2026-11-20`,
    );
    expect(csv.statusCode, csv.body).toBe(200);
    expect(csv.body.split('\n').filter((row) => row.includes('cost without receipt'))).toHaveLength(6);
  });
});
