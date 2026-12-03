/**
 * Integration tests for Finance release A1b (documents without a number, cross-kind twins, rebook rule, approval
 * twin checks, credit notes with receipts, and keeping receipt items apart from unpaid bills).
 *
 * Needs Postgres: verifies migration 0076 (`finance_accepted_twin_pairs`), journal open-item aggregation, rebook
 * reversal checks, commit-pipeline write locks, `look.ts` live snapshots, bank matching, overview, CSV export and
 * assistant `finance_report` against real SQL queries and triggers.
 */
import { randomBytes } from 'node:crypto';
import { type InvoiceFields, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields, itemRefFor, normalizeInvoiceNumber } from '@whombat/core/finance';
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { sendMessage } from '../../commands/messages';
import {
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { callTool } from '../../mcp/server';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { agentTokenFor, sessionFor } from '../../test/tokens';
import { financeApproveProposal, financeCreateProposal } from '../commands/booking';
import { normalizeCounterpartyName } from '../counterparties';
import { financeActOnDossier, financeRouteDossier, financeUpdateDossierFields } from '../documents/commands';
import { financeOverview } from '../overview';
import { financeCsv } from '../reports/csv';
import { financeMatchBankLines } from './bank-lines';
import { financeDraftDossiers } from './dossiers';
import { openItems } from './facts';
import { evaluateDraftLook, loadLookSnapshot } from './look';
import { dossierPayment } from './payment';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let holding = '';
let trading = '';
let holdingBank = '';
let tradingBank = '';

const db = () => t.services.db;
const now = () => new Date();
const key = () => `k_${randomBytes(8).toString('hex')}`;

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

const line = (
  accountCode: string,
  debit: number,
  credit: number,
  extra: Partial<ProposalLine> = {},
): ProposalLine => ({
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
});

function supplier(name: string, extra: Partial<InvoiceFields['supplier']> = {}): InvoiceFields['supplier'] {
  return { ...emptyInvoiceFields().supplier, name, ...extra };
}

function docFields(over: Partial<InvoiceFields> = {}): InvoiceFields {
  const gross = over.totalGross ?? 1210;
  const net = over.totalNet ?? Math.round((gross * 100) / 121);
  const vat = over.totalVat ?? gross - net;
  return {
    ...emptyInvoiceFields(),
    documentType: 'receipt',
    supplier: supplier('Shop Alpha B.V.', {
      vatId: 'NL000099998B57',
      iban: null,
      address: { street: null, city: 'Utrecht', postcode: null, country: 'NL' },
    }),
    issueDate: '2026-04-10',
    currency: 'EUR',
    totalNet: net,
    totalVat: vat,
    totalGross: gross,
    amountDue: gross,
    vat: [{ rate: '21', base: net, vat, vatCode: 'nl_high' }],
    ...over,
  };
}

async function createParty(name: string, ibans: string[] = []): Promise<string> {
  const id = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: normalizeCounterpartyName(name),
      country: 'NL',
      ibans,
      defaultAccountCode: { [holding]: '4220', [trading]: '4220' },
      defaultVatCode: { [holding]: 'nl_high', [trading]: 'nl_high' },
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function seedDossier(opts: {
  adminId?: string | null;
  kind: 'purchase_invoice' | 'receipt' | 'purchase_credit_note' | 'sales_invoice' | 'sales_credit_note';
  status?: 'new' | 'needs_review' | 'ready' | 'proposed' | 'booked' | 'duplicate';
  counterpartyId?: string | null;
  fields: InvoiceFields;
  relatedDossierId?: string | null;
  duplicateOf?: string | null;
  createdAt?: Date;
}): Promise<string> {
  const id = newId('financeDossier');
  const ts = opts.createdAt ?? now();
  const adminId = opts.adminId === undefined ? holding : opts.adminId;
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId,
      kind: opts.kind,
      status: opts.status ?? 'ready',
      version: 1,
      fields: opts.fields,
      counterpartyId: opts.counterpartyId ?? null,
      invoiceNumberNorm: normalizeInvoiceNumber(opts.fields.invoiceNumber),
      routing: adminId
        ? { decision: 'assigned', rule: 'person', evidence: [], candidates: [adminId], reason: null }
        : null,
      relatedDossierId: opts.relatedDossierId ?? null,
      duplicateOf: opts.duplicateOf ?? null,
      createdAt: ts,
      updatedAt: ts,
    });
  return id;
}

async function getDossier(id: string) {
  const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, id));
  if (!row) throw new Error(`missing dossier ${id}`);
  return row;
}

async function latestProposalFor(dossierId: string) {
  const [row] = await db()
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')))
    .orderBy(desc(financeProposals.createdAt), desc(financeProposals.id))
    .limit(1);
  return row ?? null;
}

async function draftAndApprove(
  dossierId: string,
): Promise<{ proposalId: string; entryId: string; itemRef: string | null }> {
  const drafted = await t.commit(IDS.mara, financeDraftDossiers, { dossierIds: [dossierId] });
  expect(drafted.status).toBe('ok');
  if (drafted.status !== 'ok') throw new Error('draft failed');
  const prop = await latestProposalFor(dossierId);
  expect(prop).not.toBeNull();
  if (!prop) throw new Error('missing proposal');
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: prop.id,
    expectedVersion: prop.version,
    idempotencyKey: key(),
  });
  expect(approved.status).toBe('ok');
  if (approved.status !== 'ok') throw new Error('approve failed');
  const itemRef =
    prop.lines.find((l) => l.accountCode === '1600' || l.accountCode === '1300')?.itemRef ?? null;
  return { proposalId: prop.id, entryId: approved.result.entryId, itemRef };
}

let lineSeq = 0;

async function seedBankLine(opts: {
  adminId?: string;
  bankAccountId?: string;
  amount: number;
  bookingDate?: string;
  counterpartyName?: string | null;
  counterpartyIban?: string | null;
  description?: string;
  endToEndId?: string | null;
}): Promise<string> {
  lineSeq += 1;
  const adminId = opts.adminId ?? holding;
  const bankAccountId = opts.bankAccountId ?? (adminId === holding ? holdingBank : tradingBank);
  const docId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id: docId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 16,
      mediaType: 'application/xml',
      originalName: `stmt-${lineSeq}.xml`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      textExtracted: false,
      createdAt: now(),
      updatedAt: now(),
    });
  const stmtId = newId('financeStatement');
  const bookingDate = opts.bookingDate ?? '2026-04-12';
  await db()
    .insert(financeBankStatements)
    .values({
      id: stmtId,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId,
      documentId: docId,
      statementRef: `STMT-${lineSeq}`,
      fromDate: bookingDate,
      toDate: bookingDate,
      openingBalance: 100_000,
      closingBalance: 100_000 + opts.amount,
      currency: 'EUR',
      createdAt: now(),
    });
  const lineId = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id: lineId,
      burrowId: TEST_BURROW_ID,
      adminId,
      bankAccountId,
      statementId: stmtId,
      bookingDate,
      valueDate: bookingDate,
      amount: opts.amount,
      currency: 'EUR',
      counterpartyName: opts.counterpartyName ?? null,
      counterpartyIban: opts.counterpartyIban ?? null,
      description: opts.description ?? '',
      endToEndId: opts.endToEndId ?? null,
      lineHash: randomBytes(16).toString('hex'),
      status: 'new',
      createdAt: now(),
      updatedAt: now(),
    });
  return lineId;
}

async function payItem(opts: {
  adminId?: string;
  bankAccountId?: string;
  amount: number;
  itemRef: string;
  counterpartyId: string;
  bookingDate?: string;
}): Promise<{ bankLineId: string; entryId: string }> {
  const adminId = opts.adminId ?? holding;
  const bookingDate = opts.bookingDate ?? '2026-04-15';
  const bankLineId = await seedBankLine({
    adminId,
    bankAccountId: opts.bankAccountId,
    amount: -opts.amount,
    bookingDate,
    description: 'Manual payment',
  });
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    bankLineId,
    kind: 'bank',
    entryDate: bookingDate,
    description: 'Payment',
    counterpartyId: opts.counterpartyId,
    invoiceNumber: null,
    lines: [
      line('1100', 0, opts.amount, { bankLineId }),
      line('1600', opts.amount, 0, { counterpartyId: opts.counterpartyId, itemRef: opts.itemRef }),
    ],
  });
  expect(created.status).toBe('ok');
  if (created.status !== 'ok') throw new Error('payment create failed');
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: 1,
    idempotencyKey: key(),
  });
  expect(approved.status).toBe('ok');
  if (approved.status !== 'ok') throw new Error('payment approve failed');
  return { bankLineId, entryId: approved.result.entryId };
}

async function reverseBooking(entryId: string, entryDate = '2026-04-16'): Promise<void> {
  const res = await call('POST', `/entries/${entryId}/reverse`, {
    entryDate,
    reason: 'Correction',
    idempotencyKey: key(),
  });
  expect(res.statusCode, res.body).toBe(200);
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  const on = await call('PUT', '/enabled', { enabled: true });
  expect(on.statusCode).toBe(200);
  const makeAdmin = async (name: string, legalName: string, vatId: string) => {
    const res = await call('POST', '/administrations', {
      name,
      legalName,
      legalForm: 'B.V.',
      formKind: 'bv',
      country: 'NL',
      registrationId: null,
      vatId,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate: '2026-01-01',
      vatPeriod: 'quarter',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().administration.id as string;
  };
  holding = await makeAdmin('Holding', 'Voorbeeld Holding B.V.', 'NL000099998B57');
  trading = await makeAdmin('Trading', 'Example Trading B.V.', 'NL000099981B01');

  const ba1 = await call('PUT', `/administrations/${holding}/bank-accounts`, {
    name: 'Holding Bank',
    iban: 'NL91ABNA0417164300',
    accountCode: '1100',
  });
  expect(ba1.statusCode, ba1.body).toBeLessThan(300);
  holdingBank = ba1.json().bankAccount.id;

  const ba2 = await call('PUT', `/administrations/${trading}/bank-accounts`, {
    name: 'Trading Bank',
    iban: 'NL20INGB0001234567',
    accountCode: '1100',
  });
  expect(ba2.statusCode, ba2.body).toBeLessThan(300);
  tradingBank = ba2.json().bankAccount.id;
});

describe('1 & 2. Rebook rule for ~ keys and single-business isolation (five tests)', () => {
  it('rebooks an invoice with a corrected number onto the new key', async () => {
    const party = await createParty('Numbered Vendor B.V.');
    const dossierId = await seedDossier({
      kind: 'purchase_invoice',
      counterpartyId: party,
      fields: docFields({ documentType: 'invoice', invoiceNumber: 'TYPO-1', totalGross: 2420 }),
    });
    const first = await draftAndApprove(dossierId);
    expect(first.itemRef).toBe(`${party}:TYPO1`);
    await payItem({ amount: 2420, itemRef: first.itemRef as string, counterpartyId: party });
    await reverseBooking(first.entryId);

    const row = await getDossier(dossierId);
    const updated = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId,
      expectedVersion: row.version,
      fields: { ...row.fields, invoiceNumber: 'FIXED-1' },
    });
    expect(updated.status).toBe('ok');
    const second = await draftAndApprove(dossierId);
    expect(second.itemRef).toBe(`${party}:FIXED1`);
  });

  it('rebooks a paid receipt under another shop onto a new key and leaves the old payment listed as overpaid', async () => {
    const shopA = await createParty('Shop One B.V.');
    const shopB = await createParty('Shop Two B.V.');
    const dossierId = await seedDossier({
      kind: 'receipt',
      counterpartyId: shopA,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 1210,
        supplier: {
          name: 'Shop One B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const first = await draftAndApprove(dossierId);
    expect(first.itemRef).toBe(`${shopA}:~${dossierId}`);
    await payItem({ amount: 1210, itemRef: first.itemRef as string, counterpartyId: shopA });
    await reverseBooking(first.entryId);

    const row = await getDossier(dossierId);
    const updated = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId,
      expectedVersion: row.version,
      fields: {
        ...row.fields,
        supplier: {
          name: 'Shop Two B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      },
    });
    expect(updated.status).toBe('ok');
    const second = await draftAndApprove(dossierId);
    expect(second.itemRef).toBe(`${shopB}:~${dossierId}`);

    // The old shop's ~ item still holds the overpaid payment (-1210), and the new shop's item is open (+1210).
    const open = await openItems(db(), [holding], { side: 'payable' });
    expect(open.find((i) => i.itemRef === `${shopA}:~${dossierId}`)?.open).toBe(-1210);
    expect(open.find((i) => i.itemRef === `${shopB}:~${dossierId}`)?.open).toBe(1210);
  });

  it('keeps the ~ key when a paid receipt gains a number, so its payment stays attached', async () => {
    const shop = await createParty('Coffee Paid B.V.');
    const dossierId = await seedDossier({
      kind: 'receipt',
      counterpartyId: shop,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 1815,
        supplier: {
          name: 'Coffee Paid B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const first = await draftAndApprove(dossierId);
    expect(first.itemRef).toBe(`${shop}:~${dossierId}`);
    const paid = await payItem({ amount: 1815, itemRef: first.itemRef as string, counterpartyId: shop });
    await reverseBooking(first.entryId);

    const row = await getDossier(dossierId);
    const updated = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId,
      expectedVersion: row.version,
      fields: { ...row.fields, invoiceNumber: 'BON-GAIN-1' },
    });
    expect(updated.status).toBe('ok');
    const second = await draftAndApprove(dossierId);
    expect(second.itemRef).toBe(`${shop}:~${dossierId}`);

    // Net open is zero and dossierPayment finds the payment.
    const open = await openItems(db(), [holding], { side: 'payable' });
    expect(open.find((i) => i.itemRef === `${shop}:~${dossierId}`)).toBeUndefined();
    const payment = await dossierPayment(db(), await getDossier(dossierId));
    expect(payment?.bankLine.id).toBe(paid.bankLineId);
  });

  it('takes the number’s key when an unpaid receipt gains a number', async () => {
    const shop = await createParty('Coffee Unpaid B.V.');
    const dossierId = await seedDossier({
      kind: 'receipt',
      counterpartyId: shop,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 1452,
        supplier: {
          name: 'Coffee Unpaid B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const first = await draftAndApprove(dossierId);
    expect(first.itemRef).toBe(`${shop}:~${dossierId}`);
    await reverseBooking(first.entryId);

    const row = await getDossier(dossierId);
    const updated = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId,
      expectedVersion: row.version,
      fields: { ...row.fields, invoiceNumber: 'BON-UNPAID-1' },
    });
    expect(updated.status).toBe('ok');
    const second = await draftAndApprove(dossierId);
    expect(second.itemRef).toBe(`${shop}:BONUNPAID1`);
  });

  it('opens a reversed numberless receipt in another business on its ~ key with no payment from the first', async () => {
    const shop = await createParty('Cross Business Shop B.V.');
    const dossierId = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      counterpartyId: shop,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 3025,
        supplier: {
          name: 'Cross Business Shop B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const first = await draftAndApprove(dossierId);
    expect(first.itemRef).toBe(`${shop}:~${dossierId}`);
    await payItem({ adminId: holding, amount: 3025, itemRef: first.itemRef as string, counterpartyId: shop });
    await reverseBooking(first.entryId);

    const row = await getDossier(dossierId);
    const routed = await t.commit(IDS.mara, financeRouteDossier, {
      dossierId,
      expectedVersion: row.version,
      administrationId: trading,
    });
    expect(routed.status).toBe('ok');
    const second = await draftAndApprove(dossierId);
    expect(second.itemRef).toBe(`${shop}:~${dossierId}`);

    // Trading shows the item open and no payment from Holding.
    const tradingOpen = await openItems(db(), [trading], { side: 'payable' });
    expect(tradingOpen.find((i) => i.itemRef === `${shop}:~${dossierId}`)?.open).toBe(3025);
    expect(await dossierPayment(db(), await getDossier(dossierId))).toBeNull();
  });
});

describe('3. Receipt items aren’t matched on amount alone (numberless too)', () => {
  it('never matches a numberless receipt on IBAN+amount or paid_by_other, only on a strong payment reference', async () => {
    const shopIban = 'NL55ABNA0555555555';
    const shop = await createParty('Bakery NoMatch B.V.', [shopIban]);
    const dossierId = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      counterpartyId: shop,
      fields: docFields({
        invoiceNumber: null,
        paymentReference: 'REF88776655',
        totalGross: 2299,
        supplier: {
          name: 'Bakery NoMatch B.V.',
          vatId: null,
          registrationId: null,
          iban: shopIban,
          email: null,
          address: null,
        },
      }),
    });
    const posted = await draftAndApprove(dossierId);
    expect(posted.itemRef).toBe(`${shop}:~${dossierId}`);

    // Same-business bank line with exact IBAN + amount (no reference): matcher drafts nothing.
    const ibanLine = await seedBankLine({
      adminId: holding,
      amount: -2299,
      counterpartyName: 'Bakery NoMatch B.V.',
      counterpartyIban: shopIban,
      description: 'PIN betaling',
    });
    const matched = await t.commit(IDS.mara, financeMatchBankLines, { bankLineIds: [ibanLine] });
    expect(matched.status).toBe('ok');
    if (matched.status === 'ok') {
      expect(matched.result.proposalIds).toEqual([]);
      expect(matched.result.questionIds).toEqual([]);
    }

    // Make a booking falls back to suspense (not the receipt item).
    const fallback = await call('POST', `/bank/lines/${ibanLine}/act`, { action: 'propose' });
    expect(fallback.statusCode, fallback.body).toBe(200);
    const fbLines = fallback.json().proposal.lines as ProposalLine[];
    expect(fbLines.some((l) => l.itemRef === posted.itemRef)).toBe(false);

    // Another business's bank line with exact IBAN + amount + strong reference: never asks paid_by_other for a receipt!
    const otherBizLine = await seedBankLine({
      adminId: trading,
      amount: -2299,
      counterpartyName: 'Bakery NoMatch B.V.',
      counterpartyIban: shopIban,
      description: 'Betaling REF88776655',
    });
    const otherMatch = await t.commit(IDS.mara, financeMatchBankLines, { bankLineIds: [otherBizLine] });
    expect(otherMatch.status).toBe('ok');
    if (otherMatch.status === 'ok') {
      expect(otherMatch.result.proposalIds).toEqual([]);
      expect(otherMatch.result.questionIds).toEqual([]);
    }

    // Same-business bank line mentioning the strong paymentReference: matches!
    const refLine = await seedBankLine({
      adminId: holding,
      amount: -2299,
      counterpartyName: 'Bakery NoMatch B.V.',
      counterpartyIban: shopIban,
      description: 'Ref REF88776655',
    });
    const strongMatch = await t.commit(IDS.mara, financeMatchBankLines, { bankLineIds: [refLine] });
    expect(strongMatch.status).toBe('ok');
    if (strongMatch.status === 'ok') {
      expect(strongMatch.result.proposalIds).toHaveLength(1);
    }
  });
});

describe('4 & 5. Twins checked at approval + pending pre-A1b drafts', () => {
  it('holds two twins pending at upgrade in look (pending_twin), lets explicit first post, and refuses second with draft_outdated', async () => {
    const party = await createParty('Upgrade Twin B.V.');
    const photoId = await seedDossier({
      kind: 'receipt',
      status: 'proposed',
      counterpartyId: party,
      fields: docFields({ invoiceNumber: null, totalGross: 4840, issueDate: '2026-04-18' }),
    });
    const pdfId = await seedDossier({
      kind: 'purchase_invoice',
      status: 'proposed',
      counterpartyId: party,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'UPG-4840',
        totalGross: 4840,
        issueDate: '2026-04-18',
      }),
    });
    // Both already have pending drafts (simulating state at upgrade before A1b).
    const makeDraft = async (dossierId: string, invoiceNumber: string | null, ref: string | null) => {
      const created = await t.commit(IDS.mara, financeCreateProposal, {
        administrationId: holding,
        dossierId,
        kind: 'purchase',
        entryDate: '2026-04-18',
        description: 'Upgrade twin',
        counterpartyId: party,
        invoiceNumber,
        lines: [
          line('4220', 4000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 4000 }),
          line('1520', 840, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 4000 }),
          line('1600', 0, 4840, { counterpartyId: party, itemRef: ref }),
        ],
      });
      expect(created.status).toBe('ok');
      if (created.status !== 'ok') throw new Error('draft failed');
      return created.result;
    };
    const pPhoto = await makeDraft(photoId, null, null);
    const pPdf = await makeDraft(pdfId, 'UPG-4840', itemRefFor(party, 'UPG-4840'));

    // Both wait in look with pending_twin (non-refusal).
    const rows = await db().select().from(financeProposals).where(eq(financeProposals.adminId, holding));
    const photoRow = rows.find((r) => r.id === pPhoto.id);
    const pdfRow = rows.find((r) => r.id === pPdf.id);
    if (!photoRow || !pdfRow) throw new Error('expected both draft rows');
    const snap = await loadLookSnapshot(db(), TEST_BURROW_ID, [photoRow, pdfRow]);
    expect(evaluateDraftLook(photoRow, snap)).toEqual({
      refuses: false,
      reasons: [{ code: 'pending_twin', twinDossierId: pdfId }],
      readyNotes: [],
    });
    expect(evaluateDraftLook(pdfRow, snap)).toEqual({
      refuses: false,
      reasons: [{ code: 'pending_twin', twinDossierId: photoId }],
      readyNotes: [],
    });

    // Book all refuses both with needs_look (`pending_twin`).
    const ba1 = await call('POST', `/proposals/${pPhoto.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: key(),
      bookAll: { pressId: 'press_twin_1' },
    });
    expect(ba1.statusCode).toBe(409);
    expect(ba1.json().error.details.code).toBe('needs_look');
    expect(ba1.json().error.details.reason).toEqual({ code: 'pending_twin', twinDossierId: pdfId });

    // Explicit approval of the first posts.
    const post1 = await call('POST', `/proposals/${pPhoto.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: key(),
    });
    expect(post1.statusCode, post1.body).toBe(200);

    // Second is now refused under the write lock with draft_outdated (`twin_booked`).
    const post2 = await call('POST', `/proposals/${pPdf.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: key(),
    });
    expect(post2.statusCode).toBe(409);
    expect(post2.json().error.details.code).toBe('draft_outdated');
    expect(post2.json().error.details.reason).toBe('twin_booked');

    // look now agrees with checkDraftFits: refuses: true, draft_outdated.
    const snapAfter = await loadLookSnapshot(db(), TEST_BURROW_ID, [pdfRow]);
    expect(evaluateDraftLook(pdfRow, snapAfter)).toEqual({
      refuses: true,
      reasons: [{ code: 'draft_outdated' }],
      readyNotes: [],
    });
  });

  it('keeps pre-A1b pending drafts with itemRef: null postable, and opens a ~ item after reject + Propose a booking', async () => {
    const party = await createParty('Pre-A1b Shop B.V.');
    // Case A: pre-A1b pending draft still posts without an item.
    const dKeep = await seedDossier({
      kind: 'receipt',
      status: 'proposed',
      counterpartyId: party,
      fields: docFields({ invoiceNumber: null, totalGross: 1210, issueDate: '2026-04-19' }),
    });
    const oldDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      dossierId: dKeep,
      kind: 'purchase',
      entryDate: '2026-04-19',
      description: 'Pre-A1b receipt',
      counterpartyId: party,
      invoiceNumber: null,
      lines: [
        line('4220', 1000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 1000 }),
        line('1520', 210, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 1000 }),
        line('1600', 0, 1210, { counterpartyId: party, itemRef: null }),
      ],
    });
    expect(oldDraft.status).toBe('ok');
    if (oldDraft.status !== 'ok') return;
    const posted = await call('POST', `/proposals/${oldDraft.result.id}/approve`, {
      expectedVersion: 1,
      idempotencyKey: key(),
    });
    expect(posted.statusCode, posted.body).toBe(200);
    const itemsKeep = await openItems(db(), [holding], { side: 'payable' });
    expect(itemsKeep.some((i) => i.dossierId === dKeep)).toBe(false);

    // Case B: rejecting a pre-A1b draft and pressing Propose a booking (ready -> draft) opens its ~ item.
    const dRedraft = await seedDossier({
      kind: 'receipt',
      status: 'proposed',
      counterpartyId: party,
      fields: docFields({ invoiceNumber: null, totalGross: 2420, issueDate: '2026-04-20' }),
    });
    const oldDraft2 = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: holding,
      dossierId: dRedraft,
      kind: 'purchase',
      entryDate: '2026-04-20',
      description: 'Pre-A1b receipt 2',
      counterpartyId: party,
      invoiceNumber: null,
      lines: [
        line('4220', 2000, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 2000 }),
        line('1520', 420, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 2000 }),
        line('1600', 0, 2420, { counterpartyId: party, itemRef: null }),
      ],
    });
    expect(oldDraft2.status).toBe('ok');
    if (oldDraft2.status !== 'ok') return;
    const rej = await call('POST', `/proposals/${oldDraft2.result.id}/reject`, { expectedVersion: 1 });
    expect(rej.statusCode, rej.body).toBe(200);

    const redrafted = await draftAndApprove(dRedraft);
    expect(redrafted.itemRef).toBe(`${party}:~${dRedraft}`);
  });
});

describe('6. Numberless & cross-kind twins, accepted pairs, ordering and ordinary key stability', () => {
  it('marks a numbered PDF arriving after a booked photo, and a photo typed after a booked PDF; keeps two same-day fares and distant dates apart', async () => {
    const party = await createParty('Rail & Cafe B.V.');
    // Photo booked first -> numbered PDF arriving later is marked duplicate of the booked photo.
    const photo = await seedDossier({
      kind: 'receipt',
      counterpartyId: party,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 3630,
        issueDate: '2026-05-01',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await draftAndApprove(photo);
    expect((await getDossier(photo)).status).toBe('booked');

    const pdf = await seedDossier({
      kind: 'purchase_invoice',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: null,
        totalGross: 3630,
        issueDate: '2026-05-01',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const pdfEdited = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId: pdf,
      expectedVersion: 1,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'PDF-3630',
        totalGross: 3630,
        issueDate: '2026-05-01',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    expect(pdfEdited.status).toBe('ok');
    expect((await getDossier(pdf)).status).toBe('duplicate');
    expect((await getDossier(pdf)).duplicateOf).toBe(photo);
    expect((await getDossier(photo)).status).toBe('booked');

    // Numbered PDF booked first -> numberless photo whose fields are typed later is marked duplicate of the PDF.
    const pdfFirst = await seedDossier({
      kind: 'purchase_invoice',
      counterpartyId: party,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'PDF-FIRST-44',
        totalGross: 4400,
        issueDate: '2026-05-03',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await draftAndApprove(pdfFirst);
    const photoLater = await seedDossier({
      kind: 'receipt',
      status: 'needs_review',
      counterpartyId: null,
      fields: emptyInvoiceFields(),
    });
    const typed = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId: photoLater,
      expectedVersion: 1,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 4400,
        issueDate: '2026-05-03',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    expect(typed.status).toBe('ok');
    expect((await getDossier(photoLater)).status).toBe('duplicate');
    expect((await getDossier(photoLater)).duplicateOf).toBe(pdfFirst);
    expect((await getDossier(pdfFirst)).status).toBe('booked');

    // Two numberless same-day fares: both booked and open separately.
    const fare1 = await seedDossier({
      kind: 'receipt',
      counterpartyId: party,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 1452,
        issueDate: '2026-05-02',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const fare2 = await seedDossier({
      kind: 'receipt',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 1452,
        issueDate: '2026-05-02',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await draftAndApprove(fare1);
    const fare2Ready = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: fare2,
      act: { action: 'ready', expectedVersion: 1 },
    });
    expect(fare2Ready.status).toBe('ok');
    expect((await getDossier(fare2)).status).toBe('ready');
    await draftAndApprove(fare2);
    const open = await openItems(db(), [holding], { side: 'payable' });
    expect(open.find((i) => i.itemRef === `${party}:~${fare1}`)?.open).toBe(1452);
    expect(open.find((i) => i.itemRef === `${party}:~${fare2}`)?.open).toBe(1452);

    // Numbered + numberless a few days apart: never held.
    const numbered = await seedDossier({
      kind: 'purchase_invoice',
      counterpartyId: party,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'DAYS-APART-1',
        totalGross: 6050,
        issueDate: '2026-05-05',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await draftAndApprove(numbered);
    const laterPhoto = await seedDossier({
      kind: 'receipt',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 6050,
        issueDate: '2026-05-08',
        supplier: {
          name: 'Rail & Cafe B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const laterReady = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: laterPhoto,
      act: { action: 'ready', expectedVersion: 1 },
    });
    expect(laterReady.status).toBe('ok');
    expect((await getDossier(laterPhoto)).status).toBe('ready');
  });

  it('walks two numberless look-alikes in turn without rollback, supports Reopen after Duplicate, ends pair on kind change, and keeps duplicate_number for same-kind numbered twins', async () => {
    const party = await createParty('Parking Corp B.V.');
    const t1 = new Date('2026-05-10T08:00:00Z');
    const t2 = new Date('2026-05-10T09:00:00Z');
    const look1 = await seedDossier({
      kind: 'receipt',
      counterpartyId: party,
      createdAt: t1,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 2420,
        issueDate: '2026-05-10',
        supplier: {
          name: 'Parking Corp B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const look2 = await seedDossier({
      kind: 'receipt',
      counterpartyId: party,
      createdAt: t2,
      fields: docFields({
        invoiceNumber: null,
        totalGross: 2420,
        issueDate: '2026-05-10',
        supplier: {
          name: 'Parking Corp B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    // Numbered doc arrives against BOTH look-alikes.
    const numbered = await seedDossier({
      kind: 'purchase_invoice',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: null,
        totalGross: 2420,
        issueDate: '2026-05-10',
        supplier: {
          name: 'Parking Corp B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId: numbered,
      expectedVersion: 1,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'PARK-1',
        totalGross: 2420,
        issueDate: '2026-05-10',
        supplier: {
          name: 'Parking Corp B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    let row = await getDossier(numbered);
    expect(row.status).toBe('duplicate');
    expect(row.duplicateOf).toBe(look1);

    // First Not a duplicate records (numbered, look1) and marks numbered against look2 without rolling back.
    const nd1 = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: numbered,
      act: { action: 'not_duplicate', expectedVersion: row.version },
    });
    expect(nd1.status).toBe('ok');
    row = await getDossier(numbered);
    expect(row.status).toBe('duplicate');
    expect(row.duplicateOf).toBe(look2);

    // Confirm Duplicate on look2, then Reopen -> records (numbered, look2) and reopens cleanly to needs_review.
    const dup = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: numbered,
      act: { action: 'duplicate', expectedVersion: row.version, of: look2 },
    });
    expect(dup.status).toBe('ok');
    row = await getDossier(numbered);
    expect(row.status).toBe('duplicate');

    const reopened = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: numbered,
      act: { action: 'reopen', expectedVersion: row.version },
    });
    expect(reopened.status).toBe('ok');
    row = await getDossier(numbered);
    expect(row.status).toBe('needs_review');
    expect(row.duplicateOf).toBeNull();

    // Kind change ends the accepted pair: changing look1 from receipt to purchase_invoice catches it as a duplicate again.
    const look1Row = await getDossier(look1);
    const kindChange = await t.commit(IDS.mara, financeUpdateDossierFields, {
      dossierId: look1,
      expectedVersion: look1Row.version,
      kind: 'purchase_invoice',
      fields: look1Row.fields,
    });
    expect(kindChange.status).toBe('ok');
    expect((await getDossier(look1)).status).toBe('duplicate');
    expect((await getDossier(look1)).duplicateOf).toBe(numbered);

    // Same-kind numbered twin still refuses Not a duplicate with duplicate_number.
    const sameCopy = await seedDossier({
      kind: 'purchase_invoice',
      status: 'duplicate',
      duplicateOf: numbered,
      counterpartyId: party,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'PARK-1',
        totalGross: 9999,
        issueDate: '2026-05-11',
        supplier: {
          name: 'Parking Corp B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const refused = await call('POST', `/dossiers/${sameCopy}/act`, {
      action: 'not_duplicate',
      expectedVersion: 1,
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.details.code).toBe('duplicate_number');
  });

  it('books the later-stored receipt of a cross-kind numbered pair first, gives the invoice a ~ key, and keeps the receipt’s ordinary key and payment across reversal', async () => {
    const party = await createParty('Hardware Store B.V.');
    // Invoice is stored FIRST (in staging, before routing).
    const invId = await seedDossier({
      adminId: null,
      kind: 'purchase_invoice',
      status: 'needs_review',
      counterpartyId: party,
      createdAt: new Date('2026-05-15T08:00:00Z'),
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'SHOP-2026-9',
        totalGross: 5000,
        issueDate: '2026-05-15',
        supplier: {
          name: 'Hardware Store B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    // Receipt is stored LATER and booked FIRST in holding.
    const rcptId = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      status: 'ready',
      counterpartyId: party,
      createdAt: new Date('2026-05-15T10:00:00Z'),
      fields: docFields({
        documentType: 'receipt',
        invoiceNumber: 'SHOP-2026-9',
        totalGross: 5000,
        issueDate: '2026-05-15',
        supplier: {
          name: 'Hardware Store B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const rcptPosted = await draftAndApprove(rcptId);
    expect(rcptPosted.itemRef).toBe(`${party}:SHOP20269`);

    // Route the earlier-stored invoice into holding -> marked duplicate of the booked receipt.
    const routed = await t.commit(IDS.mara, financeRouteDossier, {
      dossierId: invId,
      expectedVersion: 1,
      administrationId: holding,
    });
    expect(routed.status).toBe('ok');
    let invRow = await getDossier(invId);
    expect(invRow.status).toBe('duplicate');
    expect(invRow.duplicateOf).toBe(rcptId);

    // Accept the pair: because receipt is already booked, receipt keeps ordinary key and invoice gets ~ key!
    const accepted = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: invId,
      act: { action: 'not_duplicate', expectedVersion: invRow.version },
    });
    expect(accepted.status).toBe('ok');
    invRow = await getDossier(invId);
    expect(invRow.status).toBe('ready');
    const invPosted = await draftAndApprove(invId);
    expect(invPosted.itemRef).toBe(`${party}:~${invId}`);

    // Pay the receipt (ordinary key), reverse the receipt, and rebook it: ordinary side NEVER swaps to ~ key!
    const paid = await payItem({ amount: 5000, itemRef: `${party}:SHOP20269`, counterpartyId: party });
    await reverseBooking(rcptPosted.entryId);
    const rebooked = await draftAndApprove(rcptId);
    expect(rebooked.itemRef).toBe(`${party}:SHOP20269`);

    // Receipt's payment stays attached; invoice's separate ~ item is still open for 5000.
    const payment = await dossierPayment(db(), await getDossier(rcptId));
    expect(payment?.bankLine.id).toBe(paid.bankLineId);
    const open = await openItems(db(), [holding], { side: 'payable' });
    expect(open.find((i) => i.itemRef === `${party}:SHOP20269`)).toBeUndefined();
    expect(open.find((i) => i.itemRef === `${party}:~${invId}`)?.open).toBe(5000);
  });
});

describe('8. Credit notes and receipts (two-fit ask, waiting link, clearing credited number, numberless receipt)', () => {
  it('asks credit_link when a credit note names an accepted cross-kind pair’s number, links on owner choice, and books from web when credited number is cleared', async () => {
    const party = await createParty('Credit Pair Supplier B.V.');
    const invId = await seedDossier({
      kind: 'purchase_invoice',
      counterpartyId: party,
      createdAt: new Date('2026-06-01T08:00:00Z'),
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'PAIR-55',
        totalGross: 6050,
        issueDate: '2026-06-01',
        supplier: {
          name: 'Credit Pair Supplier B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await draftAndApprove(invId);

    // Cross-kind receipt with same number, accepted via Not a duplicate -> opens on ~ key.
    const rcptId = await seedDossier({
      adminId: null,
      kind: 'receipt',
      status: 'needs_review',
      counterpartyId: party,
      createdAt: new Date('2026-06-01T09:00:00Z'),
      fields: docFields({
        documentType: 'receipt',
        invoiceNumber: 'PAIR-55',
        totalGross: 6050,
        issueDate: '2026-06-01',
        supplier: {
          name: 'Credit Pair Supplier B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await t.commit(IDS.mara, financeRouteDossier, {
      dossierId: rcptId,
      expectedVersion: 1,
      administrationId: holding,
    });
    const rcptDup = await getDossier(rcptId);
    expect(rcptDup.status).toBe('duplicate');
    await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: rcptId,
      act: { action: 'not_duplicate', expectedVersion: rcptDup.version },
    });
    const rcptBooked = await draftAndApprove(rcptId);
    expect(rcptBooked.itemRef).toBe(`${party}:~${rcptId}`);

    // Credit note 1 naming PAIR-55 -> fits both invId and rcptId -> asks credit_link!
    const cn1 = await seedDossier({
      adminId: null,
      kind: 'purchase_credit_note',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-PAIR-1',
        creditedInvoiceNumber: 'PAIR-55',
        totalGross: 1210,
        issueDate: '2026-06-02',
        supplier: {
          name: 'Credit Pair Supplier B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await t.commit(IDS.mara, financeRouteDossier, {
      dossierId: cn1,
      expectedVersion: 1,
      administrationId: holding,
    });
    let cn1Row = await getDossier(cn1);
    expect(cn1Row.relatedDossierId).toBeNull();
    expect(cn1Row.status).toBe('needs_review');
    const cn1Questions = await db()
      .select()
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, cn1), eq(financeQuestions.status, 'open')));
    expect(cn1Questions.map((q) => q.reason)).toContain('credit_link');

    // Linking cn1 to the secondary receipt settles the receipt's ~ item!
    const linked = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: cn1,
      act: { action: 'link', expectedVersion: cn1Row.version, relatedDossierId: rcptId },
    });
    expect(linked.status).toBe('ok');
    cn1Row = await getDossier(cn1);
    expect(cn1Row.status).toBe('ready');
    const cn1Booked = await draftAndApprove(cn1);
    expect(cn1Booked.itemRef).toBe(`${party}:~${rcptId}`);

    // Credit note 2 naming PAIR-55 -> booked from web alone by clearing creditedInvoiceNumber.
    const cn2 = await seedDossier({
      adminId: null,
      kind: 'purchase_credit_note',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-PAIR-2',
        creditedInvoiceNumber: 'PAIR-55',
        totalGross: 1210,
        issueDate: '2026-06-03',
        supplier: {
          name: 'Credit Pair Supplier B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await t.commit(IDS.mara, financeRouteDossier, {
      dossierId: cn2,
      expectedVersion: 1,
      administrationId: holding,
    });
    const cn2Asking = await getDossier(cn2);
    expect(cn2Asking.status).toBe('needs_review');

    const cleared = await call('PATCH', `/dossiers/${cn2}/fields`, {
      expectedVersion: cn2Asking.version,
      fields: { ...cn2Asking.fields, creditedInvoiceNumber: null },
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect((await getDossier(cn2)).status).toBe('ready');
    const cn2Booked = await draftAndApprove(cn2);
    expect(cn2Booked.itemRef).toBe(`${party}:CNPAIR2`);
  });

  it('links a waiting credit note when its numbered receipt arrives, and lets a credit note link to a numberless receipt', async () => {
    const party = await createParty('Receipt Credit B.V.');
    // Waiting credit note arrives before the numbered receipt.
    const waitingCn = await seedDossier({
      kind: 'purchase_credit_note',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-WAIT-1',
        creditedInvoiceNumber: 'RCPT-77',
        totalGross: 1210,
        issueDate: '2026-06-05',
        supplier: {
          name: 'Receipt Credit B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    expect((await getDossier(waitingCn)).relatedDossierId).toBeNull();

    // Numbered receipt arrives via route -> linkWaitingCreditNotes links waitingCn to it.
    const numberedRcpt = await seedDossier({
      adminId: null,
      kind: 'receipt',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        documentType: 'receipt',
        invoiceNumber: 'RCPT-77',
        totalGross: 2420,
        issueDate: '2026-06-04',
        supplier: {
          name: 'Receipt Credit B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await t.commit(IDS.mara, financeRouteDossier, {
      dossierId: numberedRcpt,
      expectedVersion: 1,
      administrationId: holding,
    });
    expect((await getDossier(waitingCn)).relatedDossierId).toBe(numberedRcpt);

    // Numberless receipt credited via link action.
    const noNumRcpt = await seedDossier({
      kind: 'receipt',
      counterpartyId: party,
      fields: docFields({
        documentType: 'receipt',
        invoiceNumber: null,
        totalGross: 3630,
        issueDate: '2026-06-06',
        supplier: {
          name: 'Receipt Credit B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await draftAndApprove(noNumRcpt);

    const cnNoNum = await seedDossier({
      kind: 'purchase_credit_note',
      status: 'needs_review',
      counterpartyId: party,
      fields: docFields({
        documentType: 'credit_note',
        invoiceNumber: 'CN-NONUM-1',
        creditedInvoiceNumber: null,
        totalGross: 1210,
        issueDate: '2026-06-07',
        supplier: {
          name: 'Receipt Credit B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const linkRes = await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: cnNoNum,
      act: { action: 'link', expectedVersion: 1, relatedDossierId: noNumRcpt },
    });
    expect(linkRes.status).toBe('ok');
    const cnRow = await getDossier(cnNoNum);
    await t.commit(IDS.mara, financeActOnDossier, {
      dossierId: cnNoNum,
      act: { action: 'ready', expectedVersion: cnRow.version },
    });
    const cnBooked = await draftAndApprove(cnNoNum);
    expect(cnBooked.itemRef).toBe(`${party}:~${noNumRcpt}`);
    const open = await openItems(db(), [holding], { side: 'payable' });
    expect(open.find((i) => i.itemRef === `${party}:~${noNumRcpt}`)?.open).toBe(2420);
  });
});

describe('7. Receipt items stay apart in Overview, open-items CSV and assistant open_items report', () => {
  it('excludes receipts from Overview owed, separates them in CSV without ~ keys, and annotates them in finance_report', async () => {
    // Use a dedicated fresh business so balances are isolated from earlier tests.
    const res = await call('POST', '/administrations', {
      name: 'Cafe',
      legalName: 'Cafe Example B.V.',
      legalForm: 'B.V.',
      country: 'NL',
      registrationId: null,
      vatId: 'NL000099972B99',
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
    expect(res.statusCode, res.body).toBe(201);
    const cafeId = res.json().administration.id as string;

    const party = newId('financeCounterparty');
    await db()
      .insert(financeCounterparties)
      .values({
        id: party,
        burrowId: TEST_BURROW_ID,
        name: 'Roaster B.V.',
        nameNorm: 'roaster b.v.',
        country: 'NL',
        ibans: [],
        defaultAccountCode: { [cafeId]: '4220' },
        defaultVatCode: { [cafeId]: 'nl_high' },
        createdAt: now(),
        updatedAt: now(),
      });

    // Book one purchase invoice (€100) and one numberless receipt (€25).
    const invId = await seedDossier({
      adminId: cafeId,
      kind: 'purchase_invoice',
      counterpartyId: party,
      fields: docFields({
        documentType: 'invoice',
        invoiceNumber: 'ROAST-1',
        totalGross: 10_000,
        issueDate: '2026-07-01',
        supplier: {
          name: 'Roaster B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    const rcptId = await seedDossier({
      adminId: cafeId,
      kind: 'receipt',
      counterpartyId: party,
      fields: docFields({
        documentType: 'receipt',
        invoiceNumber: null,
        totalGross: 2_500,
        issueDate: '2026-07-02',
        supplier: {
          name: 'Roaster B.V.',
          vatId: null,
          registrationId: null,
          iban: null,
          email: null,
          address: null,
        },
      }),
    });
    await draftAndApprove(invId);
    await draftAndApprove(rcptId);

    // 1. Overview owed excludes the receipt (€100 only, 1 invoice).
    const ov = await financeOverview(db(), TEST_BURROW_ID, '2026-07-10', cafeId);
    expect(ov.businesses[0]?.payable).toEqual({ amount: 10_000, invoices: 1, counterparties: 1 });

    // 2. Open-items CSV puts the receipt under "receipts without a payment yet", shows "Receipt · 2026-07-02", no ~ key.
    const adminRow = (await call('GET', `/administrations/${cafeId}`)).json().administration;
    const { csv } = await financeCsv(
      db(),
      { ...adminRow, id: cafeId, burrowId: TEST_BURROW_ID },
      { report: 'open_items', to: '2026-07-10' },
      '2026-07-10',
    );
    expect(csv).toContain('you owe');
    expect(csv).toContain('receipts without a payment yet');
    expect(csv).toContain('Receipt · 2026-07-02');
    expect(csv).not.toContain(`~${rcptId}`);

    // 3. Assistant finance_report (open_items) returns documentKind: 'receipt' and includes the receipt note.
    const sent = await t.commit(IDS.mara, sendMessage, { conversationId: IDS.dmDusty, text: 'Open items?' });
    if (sent.status !== 'ok') throw new Error('sendMessage failed');
    const { dispatchId } = await agentTokenFor(t.services, TEST_BURROW_ID, IDS.dusty, IDS.dmDusty, {
      trigger: 'dm',
      messageId: sent.result.id,
    });
    const reportRes = await callTool(
      t.services,
      { dispatchId, agentId: IDS.dusty, burrowId: TEST_BURROW_ID },
      'finance_report',
      { administrationId: cafeId, report: 'open_items', at: '2026-07-10' },
    );
    expect(reportRes.isError, JSON.stringify(reportRes)).not.toBe(true);
    const out = reportRes.structuredContent as {
      report: string;
      openItems: {
        items: Array<{ documentKind?: string | null; itemRef: string; invoiceNumber: string | null }>;
      };
      note?: string;
    };
    const rcptOpen = out.openItems.items.find((i) => i.documentKind === 'receipt');
    expect(rcptOpen?.itemRef).toBe(`${party}:~${rcptId}`);
    expect(rcptOpen?.invoiceNumber).toBeNull();
    expect(out.note).toContain('receipt');

    // On a date before the receipt (only the bill is open), `note` is omitted.
    const beforeReceipt = await callTool(
      t.services,
      { dispatchId, agentId: IDS.dusty, burrowId: TEST_BURROW_ID },
      'finance_report',
      { administrationId: cafeId, report: 'open_items', at: '2026-07-01' },
    );
    expect(beforeReceipt.isError, JSON.stringify(beforeReceipt)).not.toBe(true);
    expect((beforeReceipt.structuredContent as { note?: string }).note).toBeUndefined();
  });
});
