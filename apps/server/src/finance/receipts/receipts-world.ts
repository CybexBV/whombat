/**
 * The receipt integration tests' world: one business with a bank account and its statements, and the calls they make
 * (type a receipt, approve, answer how it was paid, read To do). Test-only.
 */
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { type FinanceReceiptTyped, type FinanceTodoItem, type FormKind, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { expect } from 'vitest';
import {
  burrowColumns,
  burrows,
  financeAccounts,
  financeBankLines,
  financeBankStatements,
  financeDocuments,
  financeLines,
  principals,
} from '../../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import type { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { financeTodo } from '../todo';
import { financeUploadTarget } from '../uploads';
import { bookedEntryOf } from './items';

type TestServer = ReturnType<typeof useTestServer>;

const BASE = '/api/v1/burrows/burrow-hq/finance';

export const typed = (over: Partial<FinanceReceiptTyped> = {}): FinanceReceiptTyped => ({
  shop: 'Kantoorhandel Voorbeeld',
  date: '2026-03-05',
  total: 4840,
  currency: 'EUR',
  vat: { kind: 'amounts', parts: [{ rate: '21', vat: 840 }] },
  bought: 'office',
  shopAddress: true,
  abroad: false,
  typingSeconds: 40,
  ...over,
});

export const askFor = (items: readonly FinanceTodoItem[], dossierId: string) =>
  items.find((i) => i.kind === 'item' && i.itemAsk?.dossierId === dossierId);

export function receiptsWorld(t: TestServer) {
  const db = () => t.services.db;
  const w = {
    owner: '',
    adminId: '',
    bankAccountId: '',
    statementId: '',
    db,
  };

  const call = (method: string, path: string, payload?: unknown) =>
    t.api.inject({
      method,
      url: `${BASE}${path}`,
      headers: { cookie: w.owner },
      ...(payload === undefined ? {} : { payload }),
    });

  async function access() {
    const [burrow] = await db().select(burrowColumns).from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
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
      administrationId: w.adminId,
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

  /** A photo's document (or a PDF's), stored as if uploaded, without a dossier yet and before Finance read it. */
  async function photoDocument(mediaType: 'image/jpeg' | 'application/pdf' = 'image/jpeg'): Promise<string> {
    const id = newId('financeDocument');
    const sha = randomBytes(32).toString('hex');
    await db()
      .insert(financeDocuments)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        sha256: sha,
        size: 2048,
        mediaType,
        originalName: mediaType === 'image/jpeg' ? 'bon.jpg' : 'bon.pdf',
        path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
        firstSource: 'upload',
        receivedAt: new Date(),
        textExtracted: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    return id;
  }

  const typeRaw = async (receipt: FinanceReceiptTyped, extra: Record<string, unknown> = {}) =>
    call('POST', '/receipts', {
      administrationId: w.adminId,
      ...(extra.dossierId ? {} : { documentId: extra.documentId ?? (await photoDocument()) }),
      receipt,
      ...extra,
    });

  async function typeReceipt(receipt: FinanceReceiptTyped, extra: Record<string, unknown> = {}) {
    const res = await typeRaw(receipt, extra);
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }

  async function approve(proposal: { id: string; version: number }, extra: Record<string, unknown> = {}) {
    const res = await call('POST', `/proposals/${proposal.id}/approve`, {
      expectedVersion: proposal.version,
      idempotencyKey: `rc${randomBytes(10).toString('hex')}`,
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }

  async function proposal(id: string) {
    const res = await call('GET', `/proposals/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().proposal;
  }

  async function seedBankLine(
    amount: number,
    bookingDate: string,
    bankAccountId = w.bankAccountId,
    words: { counterpartyName?: string | null; description?: string } = {},
  ) {
    const id = newId('financeBankLine');
    await db()
      .insert(financeBankLines)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        statementId: w.statementId,
        bankAccountId,
        adminId: w.adminId,
        bookingDate,
        amount,
        currency: 'EUR',
        counterpartyName:
          words.counterpartyName === undefined ? 'Kantoorhandel Voorbeeld' : words.counterpartyName,
        counterpartyIban: null,
        description: words.description ?? 'Betaalautomaat',
        lineHash: `receipt-line-${randomBytes(6).toString('hex')}`,
        status: 'new',
        proposalId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    return id;
  }

  /**
   * A statement of the account between these days. `opening`: the balance it opens with, one the account had before
   * (by default), so it doesn't read as newly opened; `'new'`: it opens at zero and its one line brings the money in, as
   * a new account's first statement does.
   */
  async function statement(
    fromDate: string,
    toDate: string,
    bankAccountId = w.bankAccountId,
    opening: number | 'new' = 250_000,
  ) {
    const id = newId('financeStatement');
    const balances =
      opening === 'new'
        ? { openingBalance: 0, closingBalance: 10_000, linesInFile: 1, linesTotal: 10_000 }
        : { openingBalance: opening, closingBalance: opening, linesInFile: 0, linesTotal: 0 };
    await db()
      .insert(financeBankStatements)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        adminId: w.adminId,
        bankAccountId,
        documentId: await photoDocument(),
        statementRef: `STMT-${randomBytes(4).toString('hex')}`,
        fromDate,
        toDate,
        ...balances,
        currency: 'EUR',
        createdAt: new Date(),
      });
    return id;
  }

  async function accountByCode(code: string) {
    const [row] = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, w.adminId), eq(financeAccounts.code, code)));
    return row;
  }

  /** To do as an app of `minor` reads it, on the business's day `today` (default: the real one). */
  const todo = (minor?: number, today?: string) =>
    financeTodo(db(), TEST_BURROW_ID, { administrationId: w.adminId, limit: 100 }, minor, true, today);

  /**
   * A receipt's or invoice's question as To do shows it: its own row, in its business's receipts' group or in its
   * supplier's invoices' group.
   */
  async function askOf(dossierId: string, today?: string) {
    const list = await todo(undefined, today);
    return (
      askFor(list.items, dossierId)?.itemAsk ??
      list.receiptGroups?.flatMap((g) => g.receipts).find((r) => r.dossierId === dossierId) ??
      list.invoiceGroups?.flatMap((g) => g.invoices).find((r) => r.dossierId === dossierId)
    );
  }

  async function answer(dossierId: string, body: Record<string, unknown>) {
    const ask = await askOf(dossierId);
    expect(ask, 'the receipt asks how it was paid').toBeTruthy();
    return call('POST', '/items/answer', {
      administrationId: w.adminId,
      dossierId,
      itemRef: ask?.itemRef,
      open: ask?.open,
      ...body,
    });
  }

  /** Types a receipt and books it; its dossier's id. */
  async function book(over: Partial<FinanceReceiptTyped>) {
    const out = await typeReceipt(typed({ vat: { kind: 'rate', rate: '21' }, ...over }));
    await approve(out.proposal);
    return out.dossier.id as string;
  }

  /** The lines of the entry that books a dossier now. */
  async function bookedLines(dossierId: string) {
    const entry = await bookedEntryOf(db() as never, dossierId);
    if (!entry) return [];
    return db().select().from(financeLines).where(eq(financeLines.entryId, entry.id));
  }

  /** Finance on, one business with a bank account and a statement covering January to April 2026. */
  async function setup(
    options: {
      name?: string;
      formKind?: FormKind | null;
      startDate?: string;
      statement?: boolean;
      iban?: string;
    } = {},
  ) {
    if (!w.owner) {
      w.owner = (await sessionFor(t.services, IDS.mara)).cookie;
      expect((await call('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);
    }
    const created = await call('POST', '/administrations', {
      name: options.name ?? 'BonCo',
      legalName: `${options.name ?? 'BonCo'} Example B.V.`,
      legalForm: 'B.V.',
      formKind: options.formKind === undefined ? 'bv' : options.formKind,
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
      startDate: options.startDate ?? '2026-01-01',
      vatPeriod: 'quarter',
      officialFiler: 'accountant',
      officialFilerNote: null,
    });
    expect(created.statusCode, created.body).toBe(201);
    w.adminId = created.json().administration.id;
    const bank = await call('PUT', `/administrations/${w.adminId}/bank-accounts`, {
      name: 'Main Bank',
      iban: options.iban ?? 'NL91ABNA0417164300',
      currency: 'EUR',
      accountCode: '1100',
    });
    expect(bank.statusCode, bank.body).toBe(200);
    w.bankAccountId = bank.json().bankAccount.id;
    if (options.statement !== false) w.statementId = await statement('2026-01-01', '2026-04-30');
  }

  return {
    w,
    call,
    setup,
    uploadReceipt,
    photoDocument,
    typeRaw,
    typeReceipt,
    approve,
    proposal,
    seedBankLine,
    statement,
    accountByCode,
    todo,
    askOf,
    answer,
    book,
    bookedLines,
  };
}
