/**
 * Integration tests for release A1 step 1's bank-line, matching and open-item guards:
 * - open items keep their document's kind, date, due date and entry date across earlier payments, earlier credit notes,
 *   overpayments, reversals and two documents on one item (and omit the new fields below session minor 36);
 * - numbered receipts match by reference only and never ask `paid_by_other`;
 * - short references (4 chars / 5-6 chars) require corroboration;
 * - settled items in the last two years (and open items pending drafts take in full) stop re-matching onto another
 *   invoice, another business or bank fees;
 * - own-account lines never match invoices, never ask `paid_by_other`, never relate to unbooked documents in To do,
 *   are drafted through transit on import, book suspense on Make a booking, and close existing `paid_by_other`
 *   questions through Finance's signer;
 * - CAMT batch `transaction_count` is stored without changing statement identity and blocks bank-fee drafting;
 * - batched counterparty IBAN lookup uses the GIN index;
 * - pre-start and closed-month lines are skipped and marked looked-at, Make a booking refuses them with words,
 *   reopening a month or moving the first day earlier re-queues eligible lines (not rejected/reversed ones), and
 *   1,200 pre-start lines never block a stranded open line or reopened-month line;
 * - Make a booking checks optional `expectedDraft`.
 *
 * Needs Postgres: open items, settled items, bank lines, statements, questions, periods, drafts and the commit
 * pipeline all run against real journal rows, indexes and triggers.
 */
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor } from '@whombat/core/finance';
import { FINANCE_GUARDS_MINOR } from '@whombat/protocol/session';
import { and, eq, gt } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  burrows,
  financeAcceptedTwinPairs,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
  principals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import {
  closeOwnAccountQuestions,
  isOwnAccountLine,
  otherOwnAccount,
  ownBankAccounts,
} from '../bank/own-accounts';
import { runImport } from '../imports/runner';
import { openItemsOf } from '../reads';
import { financeUploadTarget } from '../uploads';
import { listenForBankLines, matchStoredBankLines, matchStrandedBankLines } from './bank-lines';
import { counterpartiesByIbans, openItems, otherCounterpartyForIban } from './facts';
import { hitsOnlySettledItem, settledItems } from './settled';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let stopBankListener: (() => void) | null = null;

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const db = () => t.services.db;
const now = () => new Date();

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

let keySeq = 0;
const key = () => `guard_test_key_${String(++keySeq).padStart(8, '0')}`;

async function createAdmin(name: string, startDate = '2027-01-01'): Promise<string> {
  const res = await call('POST', '/administrations', {
    name,
    legalName: `${name} B.V.`,
    legalForm: 'B.V.',
    country: 'NL',
    registrationId: null,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [{ street: 'Voorbeeldstraat 1', postcode: '1234 AB', city: 'Utrecht', country: 'NL' }],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate,
    vatPeriod: 'quarter',
    officialFiler: 'accountant',
    officialFilerNote: null,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().administration.id;
}

async function addBankAccount(
  adminId: string,
  iban: string,
  name: string,
  accountCode = '1100',
): Promise<string> {
  const res = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    iban,
    name,
    currency: 'EUR',
    accountCode,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().bankAccount.id;
}

async function seedCounterparty(name: string, ibans: string[] = []): Promise<string> {
  const id = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim(),
      ibans,
      country: 'NL',
      defaultAccountCode: {},
      defaultVatCode: {},
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function seedDocument(name = 'factuur.pdf'): Promise<string> {
  const id = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 100,
      mediaType: 'application/pdf',
      originalName: name,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

function invoiceFields(over: Partial<InvoiceFields>): InvoiceFields {
  return { ...emptyInvoiceFields(), documentType: 'invoice', currency: 'EUR', ...over };
}

async function seedDossier(
  adminId: string,
  kind: 'purchase_invoice' | 'sales_invoice' | 'purchase_credit_note' | 'receipt',
  counterpartyId: string,
  fields: InvoiceFields,
  status: 'ready' | 'needs_review' = 'ready',
): Promise<{ dossierId: string; documentId: string }> {
  const documentId = await seedDocument(`${kind}.pdf`);
  const dossierId = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId,
      kind,
      status,
      fields,
      counterpartyId,
      invoiceNumberNorm: fields.invoiceNumber
        ? fields.invoiceNumber.toUpperCase().replace(/[^A-Z0-9]/g, '')
        : null,
      createdAt: now(),
      updatedAt: now(),
    });
  await db().insert(financeDossierDocuments).values({
    burrowId: TEST_BURROW_ID,
    dossierId,
    documentId,
    role: 'original',
    createdAt: now(),
  });
  return { dossierId, documentId };
}

async function postProposal(body: Record<string, unknown>): Promise<{ proposalId: string; entryId: string }> {
  const created = await call('POST', '/proposals', body);
  expect(created.statusCode, created.body).toBe(201);
  const proposal = created.json().proposal;
  const approved = await call('POST', `/proposals/${proposal.id}/approve`, {
    expectedVersion: proposal.version,
    idempotencyKey: key(),
  });
  expect(approved.statusCode, approved.body).toBe(200);
  return { proposalId: proposal.id, entryId: approved.json().entry.id };
}

async function seedBankLine(
  adminId: string,
  bankAccountId: string,
  fields: {
    amount: number;
    bookingDate: string;
    description: string;
    counterpartyIban?: string | null;
    counterpartyName?: string | null;
    endToEndId?: string | null;
    transactionCount?: number | null;
    createdAt?: Date;
  },
): Promise<string> {
  const docId = await seedDocument('stmt.xml');
  const statementId = newId('financeStatement');
  const at = fields.createdAt ?? now();
  await db()
    .insert(financeBankStatements)
    .values({
      id: statementId,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId,
      documentId: docId,
      statementRef: `ST-${statementId}`,
      fromDate: fields.bookingDate,
      toDate: fields.bookingDate,
      openingBalance: 100000,
      closingBalance: 100000 + fields.amount,
      currency: 'EUR',
      createdAt: at,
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
      bookingDate: fields.bookingDate,
      valueDate: fields.bookingDate,
      amount: fields.amount,
      currency: 'EUR',
      counterpartyName: fields.counterpartyName ?? null,
      counterpartyIban: fields.counterpartyIban ?? null,
      description: fields.description,
      endToEndId: fields.endToEndId ?? null,
      transactionCount: fields.transactionCount ?? null,
      lineHash: randomBytes(32).toString('hex'),
      status: 'new',
      createdAt: at,
      updatedAt: at,
    });
  return id;
}

async function uploadImportFile(name: string, bytes: Buffer, administrationId: string): Promise<string> {
  const reserved = await call('POST', '/document-uploads', {
    name,
    size: bytes.length,
    purpose: 'import',
    administrationId,
  });
  expect(reserved.statusCode, reserved.body).toBe(201);
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  if (!burrow || !person) throw new Error('seed missing');
  const target = await financeUploadTarget(
    t.services,
    { burrow, principal: person },
    reserved.json().upload.id,
    { size: bytes.length },
  );
  await writeFile(target.path, bytes);
  return (await target.complete(undefined)).document.id;
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const on = await call('PUT', '/enabled', { enabled: true });
  expect(on.statusCode, on.body).toBe(200);
  stopBankListener = listenForBankLines();
});

afterAll(() => {
  stopBankListener?.();
});

describe('1. Open items keep document details, reversals left out, two documents on one item', () => {
  it('keeps the invoice’s dossier, kind, date, due date and entry date ahead of earlier payments, credit notes and reversals', async () => {
    const adminId = await createAdmin('OpenItemAdmin', '2026-01-01');
    const supplier = await seedCounterparty('Supplier One', ['NL02RABO0123456701']);
    const ref = itemRefFor(supplier, 'INV-2026-100') as string;

    // 1) Payment made BEFORE the invoice (2026-11-05)
    await postProposal({
      administrationId: adminId,
      kind: 'memorial',
      entryDate: '2026-11-05',
      description: 'Prepayment',
      counterpartyId: supplier,
      lines: [line('1600', 3000, 0, { counterpartyId: supplier, itemRef: ref }), line('1100', 0, 3000)],
    });

    // 2) Credit note booked BEFORE the invoice (2026-11-08)
    const cn = await seedDossier(
      adminId,
      'purchase_credit_note',
      supplier,
      invoiceFields({
        documentType: 'credit_note',
        invoiceNumber: 'CRED-2026-100',
        issueDate: '2026-11-08',
        totalNet: 1000,
        totalVat: 0,
        totalGross: 1000,
      }),
    );
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2026-11-08',
      description: 'Credit note',
      dossierId: cn.dossierId,
      counterpartyId: supplier,
      invoiceNumber: 'CRED-2026-100',
      lines: [line('1600', 1000, 0, { counterpartyId: supplier, itemRef: ref }), line('4100', 0, 1000)],
    });

    // As of 2026-11-09: standalone credit note beats earlier payment.
    const beforeInv = await openItems(db(), [adminId], { at: '2026-11-09', side: 'payable' });
    expect(beforeInv).toHaveLength(1);
    expect(beforeInv[0]).toMatchObject({
      itemRef: ref,
      dossierId: cn.dossierId,
      documentKind: 'purchase_credit_note',
      documentDate: '2026-11-08',
      entryDate: '2026-11-08',
      documentCount: 0,
    });

    // 3) Invoice booked on 2026-11-12, then reversed on 2026-11-15, then rebooked on 2026-11-18
    const inv = await seedDossier(
      adminId,
      'purchase_invoice',
      supplier,
      invoiceFields({
        invoiceNumber: 'INV-2026-100',
        issueDate: '2026-11-10',
        dueDate: '2026-12-10',
        paymentReference: 'PAYREF-100',
        supplier: { ...emptyInvoiceFields().supplier, name: 'Supplier One' },
        totalNet: 8264,
        totalVat: 1736,
        totalGross: 10000,
        vat: [{ vatCode: null, rate: '21', base: 8264, vat: 1736 }],
      }),
    );
    const firstPost = await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2026-11-12',
      description: 'Invoice v1',
      dossierId: inv.dossierId,
      counterpartyId: supplier,
      invoiceNumber: 'INV-2026-100',
      lines: [line('4100', 10000, 0), line('1600', 0, 10000, { counterpartyId: supplier, itemRef: ref })],
    });
    const rev = await call('POST', `/entries/${firstPost.entryId}/reverse`, {
      entryDate: '2026-11-15',
      reason: 'Rebook with right date',
      idempotencyKey: key(),
    });
    expect(rev.statusCode, rev.body).toBe(200);
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2026-11-18',
      description: 'Invoice v2',
      dossierId: inv.dossierId,
      counterpartyId: supplier,
      invoiceNumber: 'INV-2026-100',
      lines: [line('4100', 10000, 0), line('1600', 0, 10000, { counterpartyId: supplier, itemRef: ref })],
    });

    // As of 2026-11-13 (before reversal): first posting is active (entryDate 2026-11-12).
    const beforeRev = await openItems(db(), [adminId], { at: '2026-11-13', side: 'payable' });
    expect(beforeRev[0]).toMatchObject({
      dossierId: inv.dossierId,
      entryDate: '2026-11-12',
      documentKind: 'purchase_invoice',
      documentDate: '2026-11-10',
      dueDate: '2026-12-10',
      paymentReference: 'PAYREF-100',
      documentCount: 1,
    });

    // As of 2026-11-20 (after reversal + rebook): reversed entry and reversal are excluded → entryDate 2026-11-18,
    // and documentCount is still 1 (credit note does not count as a second opening document).
    const afterRebook = await openItems(db(), [adminId], { at: '2026-11-20', side: 'payable' });
    expect(afterRebook[0]).toMatchObject({
      dossierId: inv.dossierId,
      entryDate: '2026-11-18',
      documentKind: 'purchase_invoice',
      documentDate: '2026-11-10',
      dueDate: '2026-12-10',
      paymentReference: 'PAYREF-100',
      documentCount: 1,
      open: 6000,
    });

    // 4) Overpayment still keeps the invoice's details
    await postProposal({
      administrationId: adminId,
      kind: 'memorial',
      entryDate: '2026-11-22',
      description: 'Overpay',
      counterpartyId: supplier,
      lines: [line('1600', 8000, 0, { counterpartyId: supplier, itemRef: ref }), line('1100', 0, 8000)],
    });
    const overpaid = await openItems(db(), [adminId], { at: '2026-11-25', side: 'payable' });
    expect(overpaid[0]).toMatchObject({
      dossierId: inv.dossierId,
      documentKind: 'purchase_invoice',
      documentDate: '2026-11-10',
      open: -2000,
      documentCount: 1,
    });

    // 5) Two documents on one item: a numbered receipt of the same supplier with the same number (accepted pair).
    const rcpt = await seedDossier(
      adminId,
      'receipt',
      supplier,
      invoiceFields({
        documentType: 'receipt',
        invoiceNumber: 'INV-2026-100',
        issueDate: '2026-11-26',
        totalNet: 5000,
        totalVat: 0,
        totalGross: 5000,
      }),
    );
    const [pairA, pairB] =
      inv.dossierId < rcpt.dossierId ? [inv.dossierId, rcpt.dossierId] : [rcpt.dossierId, inv.dossierId];
    const [kindA, kindB] =
      inv.dossierId < rcpt.dossierId ? ['purchase_invoice', 'receipt'] : ['receipt', 'purchase_invoice'];
    await db().insert(financeAcceptedTwinPairs).values({
      burrowId: TEST_BURROW_ID,
      adminId,
      dossierAId: pairA,
      dossierBId: pairB,
      kindA,
      kindB,
      counterpartyId: supplier,
      invoiceNumberNormA: 'INV2026100',
      invoiceNumberNormB: 'INV2026100',
      currency: null,
      totalGross: null,
      issueDate: null,
      ordinaryDossierId: inv.dossierId,
      createdAt: now(),
      createdBy: IDS.mara,
    });
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2026-11-26',
      description: 'Receipt sharing number',
      dossierId: rcpt.dossierId,
      counterpartyId: supplier,
      invoiceNumber: 'INV-2026-100',
      lines: [line('4100', 5000, 0), line('1600', 0, 5000, { counterpartyId: supplier, itemRef: ref })],
    });
    const shared = await openItems(db(), [adminId], { at: '2026-11-30', side: 'payable' });
    expect(shared[0]?.documentCount).toBe(2);

    // 6) Session minor gating on OpenItem: below 36 omits documentKind/documentDate; 36+ includes them.
    const adminRow = (await call('GET', `/administrations/${adminId}`)).json().administration;
    const oldApp = await openItemsOf(
      db(),
      adminRow,
      { at: '2026-11-30', limit: 50 },
      FINANCE_GUARDS_MINOR - 1,
    );
    expect('documentKind' in (oldApp.items[0] ?? {})).toBe(false);
    expect('documentDate' in (oldApp.items[0] ?? {})).toBe(false);
    const newApp = await openItemsOf(db(), adminRow, { at: '2026-11-30', limit: 50 }, FINANCE_GUARDS_MINOR);
    expect(newApp.items[0]).toMatchObject({
      documentKind: 'purchase_invoice',
      documentDate: '2026-11-10',
    });
  });
});

describe('2 & 3. Numbered receipts and short references in matching', () => {
  it('matches numbered receipts by reference only, never on IBAN+amount or paid_by_other', async () => {
    const adminA = await createAdmin('ReceiptAdminA');
    const adminB = await createAdmin('ReceiptAdminB');
    const bankA = await addBankAccount(adminA, 'NL01ABNA0000000101', 'A Bank');
    const bankB = await addBankAccount(adminB, 'NL01ABNA0000000102', 'B Bank');
    const shop = await seedCounterparty('Corner Shop', ['NL91ABNA0417164300']);
    const ref = itemRefFor(shop, 'BON-2027-01') as string;
    const rcpt = await seedDossier(
      adminA,
      'receipt',
      shop,
      invoiceFields({
        documentType: 'receipt',
        invoiceNumber: 'BON-2027-01',
        issueDate: '2027-02-01',
        totalNet: 2500,
        totalVat: 0,
        totalGross: 2500,
      }),
    );
    await postProposal({
      administrationId: adminA,
      kind: 'purchase',
      entryDate: '2027-02-01',
      description: 'Receipt',
      dossierId: rcpt.dossierId,
      counterpartyId: shop,
      invoiceNumber: 'BON-2027-01',
      lines: [line('4100', 2500, 0), line('1600', 0, 2500, { counterpartyId: shop, itemRef: ref })],
    });

    // IBAN + exact amount without reference: must NOT draft.
    const byIbanOnly = await seedBankLine(adminA, bankA, {
      amount: -2500,
      bookingDate: '2027-02-02',
      description: 'Pinbetaling',
      counterpartyIban: 'NL91ABNA0417164300',
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [byIbanOnly] }),
    ).toEqual({ drafts: 0, questions: 0 });

    // Other business naming the receipt number: must NOT ask paid_by_other.
    const otherBiz = await seedBankLine(adminB, bankB, {
      amount: -2500,
      bookingDate: '2027-02-02',
      description: 'Bon BON-2027-01',
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [otherBiz] }),
    ).toEqual({ drafts: 0, questions: 0 });

    // Own business naming the receipt number: DOES match and draft.
    const byRef = await seedBankLine(adminA, bankA, {
      amount: -2500,
      bookingDate: '2027-02-03',
      description: 'Betaling BON-2027-01',
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [byRef] }),
    ).toEqual({ drafts: 1, questions: 0 });
  });

  it('does not match "Huur 2026" from a landlord against another supplier’s invoice 2026', async () => {
    const adminId = await createAdmin('ShortRefAdmin');
    const bank = await addBankAccount(adminId, 'NL01ABNA0000000103', 'Main');
    const supplier = await seedCounterparty('Short Invoice Supplier', ['NL20INGB0001234501']);
    const ref = itemRefFor(supplier, '2026') as string;
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-02-01',
      description: 'Invoice 2026',
      counterpartyId: supplier,
      invoiceNumber: '2026',
      lines: [line('4100', 100000, 0), line('1600', 0, 100000, { counterpartyId: supplier, itemRef: ref })],
    });
    const landlord = await seedBankLine(adminId, bank, {
      amount: -100000,
      bookingDate: '2027-02-05',
      description: 'Huur 2026',
      counterpartyName: 'Verhuurder B.V.',
      counterpartyIban: 'NL20INGB0009999999',
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [landlord] }),
    ).toEqual({ drafts: 0, questions: 0 });
  });
});

describe('4. Settled-item read and matcher guard', () => {
  it('drafts nothing when a reference hits only a paid or pending-settled item, and computes net original after credit notes', async () => {
    const adminId = await createAdmin('SettledAdmin');
    const otherAdmin = await createAdmin('SettledOtherAdmin');
    const bank = await addBankAccount(adminId, 'NL01ABNA0000000201', 'Main');
    const supplier = await seedCounterparty('Monthly Supplier', ['NL02RABO0123456201']);

    // Paid January invoice INV-2027-001 (€120 - €20 credit note = €100 paid)
    const janRef = itemRefFor(supplier, 'INV-2027-001') as string;
    const janDossier = await seedDossier(
      adminId,
      'purchase_invoice',
      supplier,
      invoiceFields({
        invoiceNumber: 'INV-2027-001',
        issueDate: '2027-01-05',
        totalNet: 12000,
        totalVat: 0,
        totalGross: 12000,
      }),
    );
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-01-05',
      description: 'Jan invoice',
      dossierId: janDossier.dossierId,
      counterpartyId: supplier,
      invoiceNumber: 'INV-2027-001',
      lines: [line('4100', 12000, 0), line('1600', 0, 12000, { counterpartyId: supplier, itemRef: janRef })],
    });
    const janCn = await seedDossier(
      adminId,
      'purchase_credit_note',
      supplier,
      invoiceFields({
        documentType: 'credit_note',
        invoiceNumber: 'CRED-2027-001',
        issueDate: '2027-01-06',
        totalNet: 2000,
        totalVat: 0,
        totalGross: 2000,
      }),
    );
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-01-06',
      description: 'Jan credit',
      dossierId: janCn.dossierId,
      counterpartyId: supplier,
      invoiceNumber: 'CRED-2027-001',
      lines: [line('1600', 2000, 0, { counterpartyId: supplier, itemRef: janRef }), line('4100', 0, 2000)],
    });
    await postProposal({
      administrationId: adminId,
      kind: 'bank',
      entryDate: '2027-01-15',
      description: 'Pay Jan',
      counterpartyId: supplier,
      lines: [line('1600', 10000, 0, { counterpartyId: supplier, itemRef: janRef }), line('1100', 0, 10000)],
    });

    // Reversed-only invoice (booked and reversed, never paid): must NOT show up as settled!
    const revRef = itemRefFor(supplier, 'INV-2027-999') as string;
    const revPost = await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-01-10',
      description: 'Mistake',
      counterpartyId: supplier,
      invoiceNumber: 'INV-2027-999',
      lines: [line('4100', 5000, 0), line('1600', 0, 5000, { counterpartyId: supplier, itemRef: revRef })],
    });
    await call('POST', `/entries/${revPost.entryId}/reverse`, {
      entryDate: '2027-01-11',
      reason: 'Mistake',
      idempotencyKey: key(),
    });

    // Open February invoice INV-2027-002 for the SAME amount €100 from the SAME supplier
    const febRef = itemRefFor(supplier, 'INV-2027-002') as string;
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-02-05',
      description: 'Feb invoice',
      counterpartyId: supplier,
      invoiceNumber: 'INV-2027-002',
      lines: [line('4100', 10000, 0), line('1600', 0, 10000, { counterpartyId: supplier, itemRef: febRef })],
    });
    // Another business also has an open INV-2027-001 (settled check must fire BEFORE other-business check)
    await postProposal({
      administrationId: otherAdmin,
      kind: 'purchase',
      entryDate: '2027-02-05',
      description: 'Other biz Jan',
      counterpartyId: supplier,
      invoiceNumber: 'INV-2027-001',
      lines: [line('4100', 10000, 0), line('1600', 0, 10000, { counterpartyId: supplier, itemRef: janRef })],
    });

    // Verify batched settledItems read
    const readSettled = await settledItems(db(), [adminId], { since: '2025-02-01' });
    expect(readSettled.map((s) => s.itemRef)).toEqual([janRef]);
    expect(readSettled[0]).toMatchObject({ original: 10000, lastDate: '2027-01-15', side: 'payable' });

    // Duplicate payment of January's invoice: same IBAN, same €100, mentions INV-2027-001 → must draft NOTHING
    // (must NOT settle February's invoice by IBAN+amount, nor ask paid_by_other).
    const dupLine = await seedBankLine(adminId, bank, {
      amount: -10000,
      bookingDate: '2027-02-10',
      counterpartyIban: 'NL02RABO0123456201',
      description: 'Factuur INV-2027-001',
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [dupLine] }),
    ).toEqual({ drafts: 0, questions: 0 });
    const [dupRow] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, dupLine));
    expect(dupRow?.status).toBe('new');

    // Predicate for Z's row note confirms it hits only a settled item.
    const open = await openItems(db(), [adminId]);
    expect(
      hitsOnlySettledItem(
        {
          id: dupLine,
          amount: -10000,
          currency: 'EUR',
          bookingDate: '2027-02-10',
          counterpartyIban: 'NL02RABO0123456201',
          counterpartyName: null,
          description: 'Factuur INV-2027-001',
          endToEndId: null,
        },
        open,
        readSettled,
      )?.itemRef,
    ).toBe(janRef);

    // Two lines in one batch both naming open Feb invoice while March invoice (€100) is also open:
    // line 1 takes Feb in full, line 2 sees Feb as pending-settled and does NOT spill onto March!
    const marRef = itemRefFor(supplier, 'INV-2027-003') as string;
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-03-05',
      description: 'Mar invoice',
      counterpartyId: supplier,
      invoiceNumber: 'INV-2027-003',
      lines: [line('4100', 10000, 0), line('1600', 0, 10000, { counterpartyId: supplier, itemRef: marRef })],
    });
    const febPay1 = await seedBankLine(adminId, bank, {
      amount: -10000,
      bookingDate: '2027-03-06',
      counterpartyIban: 'NL02RABO0123456201',
      description: 'Factuur INV-2027-002',
    });
    const febPay2 = await seedBankLine(adminId, bank, {
      amount: -10000,
      bookingDate: '2027-03-07',
      counterpartyIban: 'NL02RABO0123456201',
      description: 'Factuur INV-2027-002',
    });
    expect(
      await matchStoredBankLines(t.services, {
        burrowId: TEST_BURROW_ID,
        bankLineIds: [febPay1, febPay2],
      }),
    ).toEqual({ drafts: 1, questions: 0 });
  });
});

describe('5. Own-account lines and closing paid_by_other questions', () => {
  it('keeps own-account lines off invoices, To do related, paid_by_other, books suspense on Make a booking, and withdraws existing paid_by_other questions', async () => {
    const bizA = await createAdmin('OwnAccBizA');
    const bizB = await createAdmin('OwnAccBizB');
    const checkingA = await addBankAccount(bizA, 'NL01RABO0000000301', 'A Checking');
    const supplier = await seedCounterparty('Reserve Supplier');
    const ref = itemRefFor(supplier, 'RESERVE-2027-01') as string;

    // Biz B has an open invoice RESERVE-2027-01.
    await postProposal({
      administrationId: bizB,
      kind: 'purchase',
      entryDate: '2027-02-01',
      description: 'Reserve invoice',
      counterpartyId: supplier,
      invoiceNumber: 'RESERVE-2027-01',
      lines: [line('4100', 50000, 0), line('1600', 0, 50000, { counterpartyId: supplier, itemRef: ref })],
    });

    // Before Biz A adds its savings account, a transfer from A Checking to NL02RABO0000000302 mentioning
    // RESERVE-2027-01 triggers paid_by_other in Biz B!
    const lineId = await seedBankLine(bizA, checkingA, {
      amount: -50000,
      bookingDate: '2027-02-05',
      counterpartyIban: 'NL02RABO0000000302',
      description: 'Overboeking RESERVE-2027-01',
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [lineId] }),
    ).toEqual({ drafts: 0, questions: 1 });
    const [qBefore] = await db()
      .select()
      .from(financeQuestions)
      .where(and(eq(financeQuestions.bankLineId, lineId), eq(financeQuestions.reason, 'paid_by_other')));
    expect(qBefore?.status).toBe('open');
    expect(qBefore?.adminId).toBe(bizB);

    // Adding Biz A's second bank account (savings, NL02RABO0000000302) triggers Finance's signer to withdraw that
    // open paid_by_other question in Biz B!
    await addBankAccount(bizA, 'NL02RABO0000000302', 'A Savings');
    await t.services.background.settle();

    const [qAfter] = await db()
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.id, qBefore?.id ?? ''));
    expect(qAfter?.status).toBe('withdrawn');
    expect(qAfter?.answer).toEqual({ bankLine: 'own_account' });

    // Batched ownBankAccounts reports hasStatements accurately (checking has 1, savings has 0).
    const accounts = await ownBankAccounts(db(), [bizA]);
    const ownList = accounts.get(bizA) ?? [];
    expect(ownList.find((a) => a.id === checkingA)?.hasStatements).toBe(true);
    const other = otherOwnAccount(
      { administrationId: bizA, bankAccountId: checkingA, counterpartyIban: 'NL02RABO0000000302' },
      accounts,
    );
    expect(other).toMatchObject({ name: 'A Savings', hasStatements: false });
    expect(
      isOwnAccountLine(
        { administrationId: bizA, bankAccountId: checkingA, counterpartyIban: 'NL02RABO0000000302' },
        accounts,
      ),
    ).toBe(true);

    // Unbooked invoice in Biz A with exact amount and matching text: To do must NOT relate the own-account line to it.
    await seedDossier(
      bizA,
      'purchase_invoice',
      supplier,
      invoiceFields({
        invoiceNumber: 'RESERVE-2027-01',
        issueDate: '2027-02-04',
        totalNet: 50000,
        totalVat: 0,
        totalGross: 50000,
      }),
      'needs_review',
    );
    const todoRes = await call('GET', `/todo?administrationId=${bizA}`);
    expect(todoRes.statusCode, todoRes.body).toBe(200);
    const bankItem = (
      todoRes.json().items as Array<{ bankLine?: { id: string } | null; group: string; related?: unknown }>
    ).find((i) => i.bankLine?.id === lineId);
    expect(bankItem).toBeDefined();
    expect(bankItem?.related ?? null).toBeNull();

    // New own-account line naming an open invoice in Biz A: never matched on import/catch-up, and Make a booking
    // books a suspense placeholder (not the invoice).
    await postProposal({
      administrationId: bizA,
      kind: 'purchase',
      entryDate: '2027-02-01',
      description: 'Own biz invoice',
      counterpartyId: supplier,
      invoiceNumber: 'RESERVE-2027-02',
      lines: [
        line('4100', 20000, 0),
        line('1600', 0, 20000, {
          counterpartyId: supplier,
          itemRef: itemRefFor(supplier, 'RESERVE-2027-02'),
        }),
      ],
    });
    const line2 = await seedBankLine(bizA, checkingA, {
      amount: -20000,
      bookingDate: '2027-02-06',
      counterpartyIban: 'NL02RABO0000000302',
      description: 'RESERVE-2027-02',
    });
    // Matching drafts it as a transfer between the business's own accounts, through transit, never as the invoice.
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [line2] }),
    ).toEqual({ drafts: 1, questions: 0 });
    const [own] = await db().select().from(financeProposals).where(eq(financeProposals.bankLineId, line2));
    expect(own?.origin).toEqual({ kind: 'own_transfer' });
    expect((own?.lines ?? []).map((l) => [l.accountCode, l.itemRef])).toEqual([
      ['1100', null],
      ['1190', null],
    ]);
    const rejected = await call('POST', `/proposals/${own?.id}/reject`, { expectedVersion: own?.version });
    expect(rejected.statusCode, rejected.body).toBe(200);
    const made = await call('POST', `/bank/lines/${line2}/act`, { action: 'propose' });
    expect(made.statusCode, made.body).toBe(200);
    const prop = made.json().proposal;
    expect(prop.lines.some((l: ProposalLine) => l.placeholder === true)).toBe(true);
    expect(prop.lines.some((l: ProposalLine) => l.itemRef !== null)).toBe(false);

    // Startup helper `closeOwnAccountQuestions` also closes any remaining open paid_by_other question on own-account lines.
    const manualQId = newId('financeQuestion');
    await db().insert(financeQuestions).values({
      id: manualQId,
      burrowId: TEST_BURROW_ID,
      adminId: bizB,
      reason: 'paid_by_other',
      status: 'open',
      bankLineId: line2,
      createdAt: now(),
    });
    await closeOwnAccountQuestions(t.services, TEST_BURROW_ID);
    await t.services.background.settle();
    const [closedStartup] = await db()
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.id, manualQId));
    expect(closedStartup?.status).toBe('withdrawn');
    expect(closedStartup?.answer).toEqual({ bankLine: 'own_account' });

    // Changing a bank account's IBAN also withdraws any open paid_by_other question on lines to the new IBAN.
    const thirdAccountId = await addBankAccount(bizA, 'NL03RABO0000000303', 'A Reserve');
    const lineToNewIban = await seedBankLine(bizA, checkingA, {
      amount: -10000,
      bookingDate: '2027-02-07',
      counterpartyIban: 'NL04RABO0000000304',
      description: 'Transfer before IBAN change',
    });
    const ibanChangeQId = newId('financeQuestion');
    await db().insert(financeQuestions).values({
      id: ibanChangeQId,
      burrowId: TEST_BURROW_ID,
      adminId: bizB,
      reason: 'paid_by_other',
      status: 'open',
      bankLineId: lineToNewIban,
      createdAt: now(),
    });
    const ibanChanged = await call('PUT', `/administrations/${bizA}/bank-accounts`, {
      id: thirdAccountId,
      iban: 'NL04RABO0000000304',
      name: 'A Reserve',
      currency: 'EUR',
      accountCode: '1100',
    });
    expect(ibanChanged.statusCode, ibanChanged.body).toBe(200);
    await t.services.background.settle();
    const [closedIbanChange] = await db()
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.id, ibanChangeQId));
    expect(closedIbanChange?.status).toBe('withdrawn');
    expect(closedIbanChange?.answer).toEqual({ bankLine: 'own_account' });

    // Switching Finance off and back on also withdraws any open paid_by_other question on own-account lines.
    const enableQId = newId('financeQuestion');
    await db().insert(financeQuestions).values({
      id: enableQId,
      burrowId: TEST_BURROW_ID,
      adminId: bizB,
      reason: 'paid_by_other',
      status: 'open',
      bankLineId: lineToNewIban,
      createdAt: now(),
    });
    expect((await call('PUT', '/enabled', { enabled: false })).statusCode).toBe(200);
    expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    await t.services.background.settle();
    const [closedEnable] = await db()
      .select()
      .from(financeQuestions)
      .where(eq(financeQuestions.id, enableQId));
    expect(closedEnable?.status).toBe('withdrawn');
    expect(closedEnable?.answer).toEqual({ bankLine: 'own_account' });
  });
});

describe('6 & 8. CAMT batch count, re-import identity, and batched counterparty IBAN lookup', () => {
  it('stores transaction_count from CAMT without changing statement identity, and never drafts a batch as bank costs', async () => {
    const adminId = await createAdmin('BatchCamtAdmin');
    const iban = 'NL39RABO0300065264';
    const bankId = await addBankAccount(adminId, iban, 'Main');
    const xml = Buffer.from(
      `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
        <Stmt><Id>BATCH-1</Id><FrToDt><FrDt>2027-02-01</FrDt><ToDt>2027-02-01</ToDt></FrToDt>
        <Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>
        <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
        <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">700.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
        <Ntry><Amt Ccy="EUR">300.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
          <BookgDt><Dt>2027-02-01</Dt></BookgDt><AddtlNtryInf>Kosten salaris batch</AddtlNtryInf>
          <NtryDtls><Btch><NbOfTxs>3</NbOfTxs></Btch></NtryDtls></Ntry></Stmt>
      </BkToCstmrStmt></Document>`,
    );
    const docId = await uploadImportFile('batch.xml', xml, adminId);
    const prev = await call('POST', '/imports', {
      administrationId: adminId,
      kind: 'camt053',
      documentId: docId,
    });
    expect(prev.statusCode, prev.body).toBe(201);
    const impId = prev.json().import.id;
    const started = await call('POST', `/imports/${impId}/run`, {});
    expect(started.statusCode, started.body).toBe(200);
    await runImport(t.services, TEST_BURROW_ID, impId);
    await t.services.background.settle();

    const stored = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.bankAccountId, bankId));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.transactionCount).toBe(3);
    // Known batch with "Kosten" in text must NOT be drafted as bank costs!
    expect(stored[0]?.status).toBe('new');
    expect(stored[0]?.proposalId).toBeNull();

    // Simulate the file having been imported before `transaction_count` existed (`transaction_count = null`):
    // re-importing the same statement as a new upload reads as the exact same statement with 0 new lines and no
    // duplicate problem.
    await db()
      .update(financeBankLines)
      .set({ transactionCount: null })
      .where(eq(financeBankLines.bankAccountId, bankId));
    const docId2 = await uploadImportFile(
      'batch-copy.xml',
      Buffer.concat([xml, Buffer.from('\n<!-- copy -->')]),
      adminId,
    );
    const prev2 = await call('POST', '/imports', {
      administrationId: adminId,
      kind: 'camt053',
      documentId: docId2,
    });
    expect(prev2.statusCode, prev2.body).toBe(201);
    expect(prev2.json().import.preview.problems).toEqual([]);
    expect(prev2.json().import.preview.counts).toMatchObject({
      statements: 1,
      bankLines: 1,
      bankLinesNew: 0,
      bankLinesImportedBefore: 1,
    });
  });

  it('looks up counterparties by IBAN in one batch, and names another only for an IBAN it alone holds', async () => {
    const sharedIban = 'NL91ABNA0417164991';
    const otherOnlyIban = 'NL91ABNA0417164992';
    const supA = await seedCounterparty('IBAN Supplier A', [sharedIban]);
    const supB = await seedCounterparty('IBAN Supplier B', [sharedIban, otherOnlyIban]);

    const holders = await counterpartiesByIbans(db(), TEST_BURROW_ID, [
      sharedIban,
      otherOnlyIban,
      'NL91ABNA0417164999',
      null,
    ]);
    expect(otherCounterpartyForIban(otherOnlyIban, supA, holders)).toEqual({
      id: supB,
      name: 'IBAN Supplier B',
    });
    expect(otherCounterpartyForIban(sharedIban, supA, holders)).toBeNull();
    expect(otherCounterpartyForIban('NL91ABNA0417164999', supA, holders)).toBeNull();
  });
});

describe('9 & 10. Pre-start lines, closed months, reopening, 1,200 pre-start lines and expectedDraft', () => {
  it('refuses Make a booking on pre-start/closed lines, checks expectedDraft, ignores pre-start drafts in reservations, and matches stranded + reopened lines past 1,200 pre-start lines', async () => {
    const adminId = await createAdmin('BoundsAdmin', '2027-02-01');
    const bankId = await addBankAccount(adminId, 'NL01ABNA0000000501', 'Main');
    const supplier = await seedCounterparty('Bounds Supplier', ['NL20INGB0001234505']);

    // Open invoices: one in Feb (which we'll close), one in Mar (open).
    const febRef = itemRefFor(supplier, 'INV-2027-FEB') as string;
    const marRef = itemRefFor(supplier, 'INV-2027-MAR') as string;
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-02-05',
      description: 'Feb inv',
      counterpartyId: supplier,
      invoiceNumber: 'INV-2027-FEB',
      lines: [line('4100', 8000, 0), line('1600', 0, 8000, { counterpartyId: supplier, itemRef: febRef })],
    });
    await postProposal({
      administrationId: adminId,
      kind: 'purchase',
      entryDate: '2027-03-05',
      description: 'Mar inv',
      counterpartyId: supplier,
      invoiceNumber: 'INV-2027-MAR',
      lines: [line('4100', 9000, 0), line('1600', 0, 9000, { counterpartyId: supplier, itemRef: marRef })],
    });

    // A draft dated before startDate (2027-01-15) targeting Mar inv must reserve NOTHING!
    const preStartDraft = await call('POST', '/proposals', {
      administrationId: adminId,
      kind: 'bank',
      entryDate: '2027-01-15',
      description: 'Old pre-start draft',
      counterpartyId: supplier,
      lines: [line('1600', 9000, 0, { counterpartyId: supplier, itemRef: marRef }), line('1100', 0, 9000)],
    });
    expect(preStartDraft.statusCode, preStartDraft.body).toBe(201);

    // Close February (2027-02).
    const closed = await call('POST', `/administrations/${adminId}/periods/2027-02/close`, {});
    expect(closed.statusCode, closed.body).toBe(200);

    // Bulk-seed 1,200 unmarked lines before startDate (2027-01-10) created EARLIER than the stranded line!
    const earlyAt = new Date(Date.now() - 60_000);
    const stmtDoc = await seedDocument('old-1200.xml');
    const oldStmtId = newId('financeStatement');
    await db()
      .insert(financeBankStatements)
      .values({
        id: oldStmtId,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankAccountId: bankId,
        documentId: stmtDoc,
        statementRef: `OLD-${oldStmtId}`,
        fromDate: '2027-01-01',
        toDate: '2027-01-31',
        openingBalance: 1000000,
        closingBalance: 880000,
        currency: 'EUR',
        createdAt: earlyAt,
      });
    const preStartIds: string[] = [];
    const batchRows = Array.from({ length: 1200 }, (_, i) => {
      const id = newId('financeBankLine');
      preStartIds.push(id);
      return {
        id,
        burrowId: TEST_BURROW_ID,
        statementId: oldStmtId,
        bankAccountId: bankId,
        adminId,
        bookingDate: '2027-01-10',
        valueDate: '2027-01-10',
        amount: -100,
        currency: 'EUR',
        description: `Pre-start ${i}`,
        lineHash: randomBytes(32).toString('hex'),
        status: 'new' as const,
        createdAt: earlyAt,
        updatedAt: earlyAt,
      };
    });
    for (let i = 0; i < batchRows.length; i += 300) {
      await db()
        .insert(financeBankLines)
        .values(batchRows.slice(i, i + 300));
    }

    // One line in closed month (2027-02-10), plus another in 2027-02-11 that already had a rejected draft.
    const febLineId = await seedBankLine(adminId, bankId, {
      amount: -8000,
      bookingDate: '2027-02-10',
      description: 'Factuur INV-2027-FEB',
    });
    const febRejectedLineId = await seedBankLine(adminId, bankId, {
      amount: -8000,
      bookingDate: '2027-02-11',
      description: 'Factuur INV-2027-FEB',
    });
    await db()
      .insert(financeProposals)
      .values({
        id: newId('financeProposal'),
        burrowId: TEST_BURROW_ID,
        adminId,
        bankLineId: febRejectedLineId,
        kind: 'bank',
        status: 'rejected',
        version: 2,
        entryDate: '2027-02-11',
        description: 'Previously rejected',
        lines: [line('1100', 0, 8000), line('1600', 8000, 0)],
        madeBy: 'rule',
        createdAt: now(),
        updatedAt: now(),
      });
    // One stranded open-day line in March (created AFTER the 1,200 pre-start lines!) matching Mar inv.
    const marLineId = await seedBankLine(adminId, bankId, {
      amount: -9000,
      bookingDate: '2027-03-10',
      description: 'Factuur INV-2027-MAR',
    });

    // Make a booking refuses pre-start line and closed-month line with structured refusal codes + words.
    const preRefused = await call('POST', `/bank/lines/${preStartIds[0]}/act`, { action: 'propose' });
    expect(preRefused.statusCode).toBe(409);
    expect(preRefused.json().error.details).toMatchObject({
      code: 'proposal_problems',
      reason: 'before_start',
      problems: ['before_start'],
    });
    const closedRefused = await call('POST', `/bank/lines/${febLineId}/act`, { action: 'propose' });
    expect(closedRefused.statusCode).toBe(409);
    expect(closedRefused.json().error.details).toMatchObject({
      code: 'closed_period',
      reason: 'closed_period',
      problems: ['closed_period'],
    });

    // Catch-up runs ONCE: must match the March stranded line (even past 1,200 earlier pre-start lines, and even
    // though a pre-start draft targeted INV-2027-MAR!), skip + mark looked-at the 1,200 pre-start lines and the
    // closed-month lines!
    await matchStrandedBankLines(t.services, TEST_BURROW_ID);
    await t.services.background.settle();

    const [marAfter] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, marLineId));
    expect(marAfter?.status).toBe('proposed');
    expect(marAfter?.proposalId).toBeTruthy();

    const [febClosedAfter] = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.id, febLineId));
    expect(febClosedAfter?.status).toBe('new');
    expect(febClosedAfter?.updatedAt.getTime()).toBeGreaterThan(febClosedAfter?.createdAt.getTime() ?? 0);

    const stampedPre = await db()
      .select({ id: financeBankLines.id })
      .from(financeBankLines)
      .where(
        and(
          eq(financeBankLines.statementId, oldStmtId),
          gt(financeBankLines.updatedAt, financeBankLines.createdAt),
        ),
      );
    expect(stampedPre).toHaveLength(1200);

    // Reopen February: clears looked-at mark and matches `febLineId`, while leaving `febRejectedLineId` alone!
    const reopened = await call('POST', `/administrations/${adminId}/periods/2027-02/reopen`, {
      reason: 'Need to book Feb payment',
    });
    expect(reopened.statusCode, reopened.body).toBe(200);
    await t.services.background.settle();

    const [febReopenedAfter] = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.id, febLineId));
    expect(febReopenedAfter?.status).toBe('proposed');
    const [febRejectedAfter] = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.id, febRejectedLineId));
    expect(febRejectedAfter?.status).toBe('new');
    expect(febRejectedAfter?.proposalId).toBeNull();

    // Test expectedDraft on Make a booking (Item 10):
    const freeLine = await seedBankLine(adminId, bankId, {
      amount: -3333,
      bookingDate: '2027-03-12',
      description: 'Random unmatchable payment',
    });
    // expectedDraft: null succeeds when no draft exists yet.
    const firstMake = await call('POST', `/bank/lines/${freeLine}/act`, {
      action: 'propose',
      expectedDraft: null,
    });
    expect(firstMake.statusCode, firstMake.body).toBe(200);
    const draft1 = firstMake.json().proposal;
    expect(draft1.version).toBe(1);

    // expectedDraft: null now refuses as stale because a draft appeared.
    const staleNull = await call('POST', `/bank/lines/${freeLine}/act`, {
      action: 'propose',
      expectedDraft: null,
    });
    expect(staleNull.statusCode).toBe(409);
    expect(staleNull.json().error.details.code).toBe('stale');

    // expectedDraft with wrong version refuses as stale.
    const staleVersion = await call('POST', `/bank/lines/${freeLine}/act`, {
      action: 'propose',
      expectedDraft: { id: draft1.id, version: 2 },
    });
    expect(staleVersion.statusCode).toBe(409);
    expect(staleVersion.json().error.details.code).toBe('stale');

    // expectedDraft with exact { id, version } succeeds and supersedes draft1.
    const matchedExpected = await call('POST', `/bank/lines/${freeLine}/act`, {
      action: 'propose',
      expectedDraft: { id: draft1.id, version: draft1.version },
    });
    expect(matchedExpected.statusCode, matchedExpected.body).toBe(200);
    const draft2 = matchedExpected.json().proposal;
    expect(draft2.id).not.toBe(draft1.id);

    // Absent expectedDraft skips the check and supersedes draft2.
    const absentExpected = await call('POST', `/bank/lines/${freeLine}/act`, {
      action: 'propose',
    });
    expect(absentExpected.statusCode, absentExpected.body).toBe(200);
    expect(absentExpected.json().proposal.id).not.toBe(draft2.id);
  });

  it('hands newly open bank lines to matching when the business’s first day moves earlier', async () => {
    const adminId = await createAdmin('StartMoveAdmin', '2027-03-01');
    const bankId = await addBankAccount(adminId, 'NL01ABNA0000000601', 'Main');
    // Line in Feb 2027 (before startDate 2027-03-01) with bank fee words: skipped and marked looked-at initially.
    const febFee = await seedBankLine(adminId, bankId, {
      amount: -1200,
      bookingDate: '2027-02-15',
      description: 'Kosten betaalverkeer februari',
    });
    expect(
      await matchStoredBankLines(t.services, { burrowId: TEST_BURROW_ID, bankLineIds: [febFee] }),
    ).toEqual({ drafts: 0, questions: 0 });
    const [before] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, febFee));
    expect(before?.status).toBe('new');
    expect(before?.updatedAt.getTime()).toBeGreaterThan(before?.createdAt.getTime() ?? 0);

    // Move startDate earlier to 2027-02-01 (nothing booked yet, so Settings allows it).
    const admin = (await call('GET', `/administrations/${adminId}`)).json().administration;
    const moved = await call('PATCH', `/administrations/${adminId}`, {
      expectedVersion: admin.version,
      changes: { startDate: '2027-02-01' },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    await t.services.background.settle();

    const [after] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, febFee));
    expect(after?.status).toBe('proposed');
    expect(after?.proposalId).toBeTruthy();
  });
});
