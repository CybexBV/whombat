/**
 * Receipts with their payment and own money: a photo added as a receipt becomes a receipt dossier in its business (a
 * HEIC photo is refused before it is kept), typing it decides its VAT and drafts it (adding the template's account the
 * chart lacks), typing it from a money-out bank line drafts the line's payment too, which waits for the receipt and books
 * right after it; a booked receipt or invoice nobody paid from the bank asks how it was paid once statements cover it,
 * and each answer (own money, the cash box, not a receipt, later) does what it says; the accountant's list names the
 * receipts to check, and an app before session minor 45 sees none of it. Needs Postgres: the dossiers, drafts, journal,
 * open items and statements' coverage are rows the commands and To do read together under the commit pipeline.
 */
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { type FinanceReceiptTyped, type FinanceTodoItem, newId } from '@whombat/core';
import { FINANCE_RECEIPTS_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  burrows,
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeDocuments,
  financeDossiers,
  financeEntries,
  principals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { startFinance } from '../start';
import { financeTodo } from '../todo';
import { financeUploadTarget } from '../uploads';

const t = useTestServer({ seed: true, app: true });
const BASE = '/api/v1/burrows/burrow-hq/finance';
let owner = '';
let adminId = '';
let bankAccountId = '';
let statementId = '';
let stop: () => void = () => {};

const db = () => t.services.db;

const call = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: owner },
    ...(payload === undefined ? {} : { payload }),
  });

/** A made-up JPEG: a JFIF header and nothing to read. */
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
  0x00, 0x00, 0xff, 0xd9,
]);
/** The start of an iPhone photo (HEIC): an `ftyp` box naming the `heic` brand. */
const HEIC = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypheic'),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
  Buffer.from('mif1heic'),
  randomBytes(32),
]);

async function access() {
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
  const [person] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  if (!burrow || !person) throw new Error('seed');
  return { burrow, principal: person };
}

/** Uploads `bytes` as a receipt in the business; the stored document's id (or the refusal). */
async function uploadReceipt(name: string, bytes: Buffer): Promise<string> {
  const reserved = await call('POST', '/document-uploads', {
    name,
    size: bytes.length,
    purpose: 'receipt',
    administrationId: adminId,
  });
  expect(reserved.statusCode, reserved.body).toBe(201);
  const target = await financeUploadTarget(t.services, await access(), reserved.json().upload.id, {
    size: bytes.length,
  });
  await writeFile(target.path, bytes);
  const stored = await target.complete(undefined);
  await t.services.background.settle();
  return stored.document.id;
}

/** A photo's document, stored as if uploaded, without a dossier yet. */
async function photoDocument(): Promise<string> {
  const id = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  await db()
    .insert(financeDocuments)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 2048,
      mediaType: 'image/jpeg',
      originalName: 'bon.jpg',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: new Date(),
      textExtracted: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return id;
}

const typed = (over: Partial<FinanceReceiptTyped> = {}): FinanceReceiptTyped => ({
  shop: 'Kantoorhandel Voorbeeld',
  date: '2026-03-05',
  total: 4840,
  vat: { kind: 'amounts', parts: [{ rate: '21', vat: 840 }] },
  bought: 'office',
  shopAddress: true,
  abroad: false,
  typingSeconds: 40,
  ...over,
});

async function typeReceipt(receipt: FinanceReceiptTyped, extra: Record<string, unknown> = {}) {
  const res = await call('POST', '/receipts', {
    administrationId: adminId,
    documentId: await photoDocument(),
    receipt,
    ...extra,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

async function approve(proposal: { id: string; version: number }) {
  const res = await call('POST', `/proposals/${proposal.id}/approve`, {
    expectedVersion: proposal.version,
    idempotencyKey: `rc${randomBytes(10).toString('hex')}`,
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

async function seedBankLine(amount: number, bookingDate: string): Promise<string> {
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      statementId,
      bankAccountId,
      adminId,
      bookingDate,
      amount,
      currency: 'EUR',
      counterpartyName: 'Kantoorhandel Voorbeeld',
      counterpartyIban: null,
      description: 'Betaalautomaat',
      lineHash: `receipt-line-${randomBytes(6).toString('hex')}`,
      status: 'new',
      proposalId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  return id;
}

async function accountByCode(code: string) {
  const [row] = await db()
    .select()
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, code)));
  return row;
}

const todo = (minor?: number) =>
  financeTodo(db(), TEST_BURROW_ID, { administrationId: adminId, limit: 100 }, minor);
const askFor = (items: readonly FinanceTodoItem[], dossierId: string) =>
  items.find((i) => i.kind === 'item' && i.itemAsk?.dossierId === dossierId);

async function answer(dossierId: string, body: Record<string, unknown>) {
  const ask = askFor((await todo()).items, dossierId)?.itemAsk;
  expect(ask, 'the receipt asks how it was paid').toBeTruthy();
  return call('POST', '/items/answer', {
    administrationId: adminId,
    dossierId,
    itemRef: ask?.itemRef,
    open: ask?.open,
    ...body,
  });
}

beforeAll(async () => {
  owner = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
  const created = await call('POST', '/administrations', {
    name: 'BonCo',
    legalName: 'BonCo Example B.V.',
    legalForm: 'B.V.',
    formKind: 'bv',
    vatFiling: 'returns',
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
  adminId = created.json().administration.id;
  const bank = await call('PUT', `/administrations/${adminId}/bank-accounts`, {
    name: 'Main Bank',
    iban: 'NL91ABNA0417164300',
    currency: 'EUR',
    accountCode: '1100',
  });
  expect(bank.statusCode, bank.body).toBe(200);
  bankAccountId = bank.json().bankAccount.id;
  const statementDoc = await photoDocument();
  statementId = newId('financeStatement');
  await db().insert(financeBankStatements).values({
    id: statementId,
    burrowId: TEST_BURROW_ID,
    adminId,
    bankAccountId,
    documentId: statementDoc,
    statementRef: 'STMT-RECEIPTS-1',
    fromDate: '2026-01-01',
    toDate: '2026-04-30',
    openingBalance: 0,
    closingBalance: 0,
    currency: 'EUR',
    createdAt: new Date(),
  });
  stop = startFinance(t.services);
});

afterAll(() => stop());

describe('adding a receipt', () => {
  it('makes a photo added as a receipt a receipt dossier in its business, waiting to be typed', async () => {
    const documentId = await uploadReceipt('bon.jpg', JPEG);
    const [dossier] = await db()
      .select()
      .from(financeDossiers)
      .innerJoin(financeDocuments, eq(financeDocuments.id, documentId))
      .where(eq(financeDossiers.adminId, adminId));
    expect(dossier?.finance_dossiers).toMatchObject({ kind: 'receipt', adminId });
    expect(dossier?.finance_dossiers.routing).toMatchObject({ decision: 'assigned', rule: 'person' });
  });

  it('refuses an iPhone photo before it is kept', async () => {
    await expect(uploadReceipt('IMG_0001.heic', HEIC)).rejects.toMatchObject({
      extra: { details: { code: 'unsupported_photo' } },
    });
  });
});

describe('typing a receipt', () => {
  it('drafts it with its VAT and the template’s account for what was bought', async () => {
    const out = await typeReceipt(typed());
    expect(out.dossier).toMatchObject({ kind: 'receipt', administrationId: adminId });
    expect(out.dossier.receipt).toMatchObject({ deductible: true, checks: [], typingSeconds: 40 });
    expect(out.proposal).toBeTruthy();
    const cost = out.proposal.lines.find((l: { accountCode: string }) => l.accountCode === '4200');
    expect(cost).toMatchObject({ debit: 4000, vatCode: 'nl_high' });
    expect(out.payment).toBeNull();
  });

  it('keeps the VAT of a meal in a restaurant out, on an account it adds when the chart has none', async () => {
    await db()
      .update(financeAccounts)
      .set({ name: 'Diverse kosten' })
      .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, '4410')));
    const out = await typeReceipt(
      typed({
        shop: 'Eetcafe Voorbeeld',
        total: 6050,
        vat: { kind: 'amounts', parts: [{ rate: '9', vat: 500 }] },
        bought: 'food_drink',
        horeca: true,
      }),
    );
    expect(out.dossier.receipt).toMatchObject({ deductible: false });
    const added = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.name, 'Representatiekosten')));
    expect(added).toHaveLength(1);
    expect(added[0]?.code).not.toBe('4410');
    const cost = out.proposal.lines.find((l: { accountCode: string }) => l.accountCode === added[0]?.code);
    expect(cost).toMatchObject({ debit: 6050 });
    expect(out.proposal.lines.some((l: { vatCode: string | null }) => l.vatCode === 'nl_low')).toBe(false);
  });

  it('refuses VAT the total can’t hold', async () => {
    const res = await call('POST', '/receipts', {
      administrationId: adminId,
      documentId: await photoDocument(),
      receipt: typed({ total: 500, vat: { kind: 'amounts', parts: [{ rate: '21', vat: 400 }] } }),
    });
    expect(res.statusCode).toBe(400);
  });

  it('drafts a money-out line’s payment with it, booked right after the receipt', async () => {
    const lineId = await seedBankLine(-2420, '2026-03-06');
    const picker = await call('GET', `/bank/lines/${lineId}/pay-items?receipts=true`);
    expect(picker.statusCode, picker.body).toBe(200);

    const out = await typeReceipt(
      typed({ total: 2420, vat: { kind: 'amounts', parts: [{ rate: '21', vat: 420 }] } }),
      { bankLineId: lineId, expectedDraft: null },
    );
    expect(out.payment).toMatchObject({ bankLineId: lineId, origin: { kind: 'pays_item' } });
    const waiting = out.payment.lookReasons?.find((r: { code: string }) => r.code === 'item_not_in_books');
    expect(waiting?.waitsFor).toBe(out.proposal.id);

    await approve(out.proposal);
    const again = await call('GET', `/proposals/${out.payment.id}`);
    expect(again.statusCode, again.body).toBe(200);
    const after = again.json().proposal;
    expect(after.lookReasons?.some((r: { code: string }) => r.code === 'item_not_in_books') ?? false).toBe(
      false,
    );
    await approve(after);
    // Paid from the bank: nothing asks how it was paid.
    expect(askFor((await todo()).items, out.dossier.id)).toBeUndefined();
  });

  it('lists a typed receipt of the line’s amount in the line’s picker of receipts', async () => {
    const lineId = await seedBankLine(-1210, '2026-03-12');
    const booked = await typeReceipt(
      typed({ date: '2026-03-11', total: 1210, vat: { kind: 'amounts', parts: [{ rate: '21', vat: 210 }] } }),
    );
    await approve(booked.proposal);
    const picker = await call('GET', `/bank/lines/${lineId}/pay-items?receipts=true`);
    expect(picker.statusCode, picker.body).toBe(200);
    const kinds = picker.json().items.map((i: { documentKind: string | null }) => i.documentKind);
    expect(kinds.length).toBeGreaterThan(0);
    expect(new Set(kinds)).toEqual(new Set(['receipt']));
  });
});

describe('how a receipt was paid', () => {
  let ownMoney = '';
  let cash = '';
  let cashAgain = '';
  let notReceipt = '';
  let later = '';
  let fuel = '';

  beforeAll(async () => {
    const book = async (over: Partial<FinanceReceiptTyped>) => {
      const out = await typeReceipt(typed({ vat: { kind: 'rate', rate: '21' }, ...over }));
      await approve(out.proposal);
      return out.dossier.id as string;
    };
    ownMoney = await book({ shop: 'Boekhandel Voorbeeld', date: '2026-03-20', total: 3630 });
    cash = await book({ shop: 'Bakkerij Voorbeeld', date: '2026-03-21', total: 1815 });
    cashAgain = await book({ shop: 'Slagerij Voorbeeld', date: '2026-03-25', total: 1210 });
    notReceipt = await book({ shop: 'Winkel Voorbeeld', date: '2026-03-22', total: 2178 });
    later = await book({ shop: 'Markt Voorbeeld', date: '2026-03-23', total: 968 });
    fuel = await book({
      shop: 'Tankstation Voorbeeld',
      date: '2026-03-24',
      total: 6050,
      vat: { kind: 'amounts', parts: [{ rate: '21', vat: 1050 }] },
      bought: 'fuel',
    });
  });

  it('asks once statements cover the receipt, and not an app before minor 45', async () => {
    const asks = (await todo()).items.filter((i) => i.kind === 'item');
    for (const id of [ownMoney, cash, cashAgain, notReceipt, later, fuel])
      expect(askFor(asks, id)).toBeTruthy();
    expect(askFor(asks, ownMoney)?.itemAsk).toMatchObject({
      documentKind: 'receipt',
      open: 3630,
      ownMoney: { role: 'current_account' },
      canNotReceipt: true,
      fuelVat: null,
    });
    expect(askFor(asks, fuel)?.itemAsk?.fuelVat).toBe(1050);
    const old = await todo(FINANCE_RECEIPTS_MINOR - 1);
    expect(old.items.some((i) => (i.kind as string) === 'item')).toBe(false);
  });

  it('drafts own money against the owner’s current account', async () => {
    const res = await answer(ownMoney, { answer: 'own_money' });
    expect(res.statusCode, res.body).toBe(200);
    const proposal = res.json().proposal;
    expect(proposal.origin).toEqual({ kind: 'item_answer', answer: 'own_money' });
    expect(proposal.lines.map((l: { accountCode: string }) => l.accountCode)).toContain('0700');
    // The draft reserves the item: the question is gone.
    expect(askFor((await todo()).items, ownMoney)).toBeUndefined();
    await approve(proposal);
  });

  it('gives the cash role to the chart’s Kas on the first cash answer', async () => {
    expect((await accountByCode('1000'))?.role).toBeNull();
    const res = await answer(cash, { answer: 'cash' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await accountByCode('1000'))?.role).toBe('cash');
    expect(res.json().proposal.lines.map((l: { accountCode: string }) => l.accountCode)).toContain('1000');
  });

  it('adds a Kas of its own when a bank account books on the chart’s Kas', async () => {
    const kas = await accountByCode('1000');
    await db()
      .update(financeAccounts)
      .set({ role: null })
      .where(eq(financeAccounts.id, kas?.id ?? ''));
    const other = newId('financeBankAccount');
    await db()
      .insert(financeBankAccounts)
      .values({
        id: other,
        burrowId: TEST_BURROW_ID,
        adminId,
        iban: 'NL02RABO0123456789',
        name: 'Savings',
        currency: 'EUR',
        accountId: kas?.id ?? '',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    try {
      const res = await answer(cashAgain, { answer: 'cash' });
      expect(res.statusCode, res.body).toBe(200);
      expect((await accountByCode('1000'))?.role).toBeNull();
      const [added] = await db()
        .select()
        .from(financeAccounts)
        .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.role, 'cash')));
      expect(added?.code).not.toBe('1000');
      expect(res.json().proposal.lines.map((l: { accountCode: string }) => l.accountCode)).toContain(
        added?.code,
      );
    } finally {
      await db().delete(financeBankAccounts).where(eq(financeBankAccounts.id, other));
    }
  });

  it('takes back a receipt that wasn’t one', async () => {
    const res = await answer(notReceipt, { answer: 'not_receipt' });
    expect(res.statusCode, res.body).toBe(200);
    const [row] = await db().select().from(financeDossiers).where(eq(financeDossiers.id, notReceipt));
    expect(row?.status).toBe('not_invoice');
    const reversals = await db().select().from(financeEntries).where(eq(financeEntries.adminId, adminId));
    expect(reversals.some((e) => e.reversesEntryId !== null)).toBe(true);
    expect(askFor((await todo()).items, notReceipt)).toBeUndefined();
  });

  it('puts the question off when asked later', async () => {
    const res = await answer(later, { answer: 'later' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().proposal).toBeNull();
    expect(askFor((await todo()).items, later)).toBeUndefined();
  });

  it('takes fuel’s VAT out when paid with own money, unless kept', async () => {
    const before = await db().select().from(financeEntries).where(eq(financeEntries.adminId, adminId));
    const res = await answer(fuel, { answer: 'own_money' });
    expect(res.statusCode, res.body).toBe(200);
    const after = await db().select().from(financeEntries).where(eq(financeEntries.adminId, adminId));
    // The VAT correction reverses the booking and posts it again without VAT.
    expect(after.length - before.length).toBe(2);
  });

  it('refuses an answer when what is open changed', async () => {
    const res = await call('POST', '/items/answer', {
      administrationId: adminId,
      dossierId: cash,
      itemRef: 'x'.repeat(16),
      answer: 'own_money',
      open: 1815,
    });
    expect(res.statusCode).toBe(409);
  });
});

describe('the accountant’s list', () => {
  it('names a receipt to check', async () => {
    const out = await typeReceipt(
      typed({
        shop: 'Cadeauwinkel Voorbeeld',
        date: '2026-04-02',
        total: 3025,
        vat: { kind: 'amounts', parts: [{ rate: '21', vat: 525 }] },
        bought: 'gift',
        giftFor: 'relation',
        deduct: true,
      }),
    );
    expect(out.dossier.receipt.checks).toContain('gift_threshold');
    await approve(out.proposal);
    const res = await call(
      'GET',
      `/reports/accountant?administrationId=${adminId}&from=2026-04-01&to=2026-06-30`,
    );
    expect(res.statusCode, res.body).toBe(200);
    const item = res.json().items.find((i: { kind: string }) => i.kind === 'receipt_check');
    expect(item).toMatchObject({ dossierId: out.dossier.id, checks: ['gift_threshold'] });
  });
});
