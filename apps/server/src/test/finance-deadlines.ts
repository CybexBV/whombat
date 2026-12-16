/**
 * Helpers for Finance's deadline and overdue-invoice integration tests (`finance/deadlines*.int.test.ts`): typed
 * finance endpoints called as the owner at a protocol minor, a made-up business, sales and purchase invoices booked
 * with their dossier, payments, and an opening file run as the Import tab runs it. Made-up names only.
 */
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { api, type FinanceAdministrationInput, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_DEADLINES_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import type { z } from 'zod';
import {
  accounts as authAccounts,
  burrowColumns,
  burrows,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  principals,
} from '../db/schema/index';
import { financeApproveProposal, financeCreateProposal } from '../finance/commands/booking';
import { financeRunImport } from '../finance/commands/imports';
import { normalizeCounterpartyName } from '../finance/counterparties';
import { runImport } from '../finance/imports/runner';
import { financeUploadTarget } from '../finance/uploads';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import type { TestServer } from './harness';

export type FinanceEndpointId = (typeof api.finance)[keyof typeof api.finance]['id'];

const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

function endpointById(id: FinanceEndpointId) {
  const ep = Object.values(api.finance).find((e) => e.id === id);
  if (!ep) throw new Error(`missing endpoint ${id}`);
  return ep;
}

/** A proposal line with every optional field empty. */
export function line(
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

export const idempotencyKey = () => `k_${randomBytes(8).toString('hex')}`;

/** The kit for one suite: `now` is the suite's clock, read whenever a row is written. */
export function financeDeadlinesKit(t: TestServer, now: () => Date) {
  const db = () => t.services.db;
  let ownerAccount: typeof authAccounts.$inferSelect | undefined;
  let seq = 0;

  async function owner() {
    if (ownerAccount) return ownerAccount;
    const [principal] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
    if (!principal?.accountId) throw new Error('missing owner account');
    const [acct] = await db().select().from(authAccounts).where(eq(authAccounts.id, principal.accountId));
    if (!acct) throw new Error('missing auth account');
    ownerAccount = acct;
    return acct;
  }

  /** A finance endpoint called as the owner at `protocolMinor`, its answer checked against the contract. */
  // biome-ignore lint/suspicious/noExplicitAny: integration helper calls typed finance endpoints dynamically
  async function apiCall<R = any>(
    id: FinanceEndpointId,
    input: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
    protocolMinor = FINANCE_DEADLINES_MINOR,
  ): Promise<R> {
    const def = routeById.get(id);
    if (!def) throw new Error(`missing route ${id}`);
    const result = await runApiHandler(
      t.services,
      def,
      id,
      await owner(),
      {
        params: { burrow: 'burrow-hq', ...(input.params ?? {}) },
        query: input.query ?? {},
        body: input.body,
      },
      protocolMinor,
    );
    const checked = endpointById(id).response.safeParse(result.body);
    expect(checked.success, `${id}: ${JSON.stringify(result.body)}`).toBe(true);
    return result.body as R;
  }

  async function createAdmin(
    name: string,
    over: Partial<FinanceAdministrationInput & { chart: 'nl_small_business' | 'empty' }> = {},
  ) {
    const created = await apiCall('finance.administrationsCreate', {
      body: {
        name,
        legalName: `${name} B.V.`,
        legalForm: 'B.V.',
        formKind: 'bv' as const,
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
        vatPeriod: 'quarter' as const,
        vatFiling: 'returns' as const,
        officialFiler: 'accountant' as const,
        officialFilerNote: null,
        chart: 'nl_small_business' as const,
        ...over,
      },
    });
    return created.administration as { id: string; version: number; name: string };
  }

  async function seedCounterparty(name: string) {
    const id = newId('financeCounterparty');
    await db()
      .insert(financeCounterparties)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        name,
        nameNorm: normalizeCounterpartyName(name),
        createdAt: now(),
        updatedAt: now(),
      });
    return id;
  }

  /** An archived document and a dossier of `kind` for it, with the invoice's fields. */
  async function seedDossier(
    adminId: string,
    kind: 'sales_invoice' | 'purchase_invoice' | 'sales_credit_note',
    fields: Record<string, unknown>,
  ) {
    seq += 1;
    const docId = newId('financeDocument');
    const sha = randomBytes(32).toString('hex');
    await db()
      .insert(financeDocuments)
      .values({
        id: docId,
        burrowId: TEST_BURROW_ID,
        sha256: sha,
        size: 16,
        mediaType: 'application/pdf',
        originalName: `inv-${seq}.pdf`,
        path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
        firstSource: 'upload',
        receivedAt: now(),
        createdAt: now(),
        updatedAt: now(),
      });
    const dossierId = newId('financeDossier');
    await db()
      .insert(financeDossiers)
      .values({
        id: dossierId,
        burrowId: TEST_BURROW_ID,
        adminId,
        kind,
        status: 'ready',
        version: 1,
        fields: { ...emptyInvoiceFields(), ...fields } as never,
        checks: [],
        routing: { decision: 'assigned', rule: 'person', evidence: [], candidates: [adminId], reason: null },
        createdAt: now(),
        updatedAt: now(),
      });
    return dossierId;
  }

  /** Creates and approves a proposal as the owner. */
  async function post(input: z.input<typeof financeCreateProposal.schema>) {
    const created = await t.commit(IDS.mara, financeCreateProposal, input);
    if (created.status !== 'ok') throw new Error(`create proposal failed: ${JSON.stringify(created)}`);
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: created.result.id,
      expectedVersion: created.result.version,
      idempotencyKey: idempotencyKey(),
    });
    if (approved.status !== 'ok') throw new Error(`approve proposal failed: ${JSON.stringify(approved)}`);
    return approved.result;
  }

  async function bookInvoice(opts: {
    adminId: string;
    side: 'sales' | 'purchase';
    counterpartyName: string;
    invoiceNumber: string;
    issueDate: string;
    dueDate: string;
    gross: number;
  }) {
    const cpId = await seedCounterparty(opts.counterpartyName);
    const party = {
      ...emptyInvoiceFields()[opts.side === 'sales' ? 'buyer' : 'supplier'],
      name: opts.counterpartyName,
    };
    const dossierId = await seedDossier(
      opts.adminId,
      opts.side === 'sales' ? 'sales_invoice' : 'purchase_invoice',
      {
        invoiceNumber: opts.invoiceNumber,
        issueDate: opts.issueDate,
        dueDate: opts.dueDate,
        currency: 'EUR',
        totalGross: opts.gross,
        totalNet: opts.gross,
        totalVat: 0,
        ...(opts.side === 'sales' ? { buyer: party } : { supplier: party }),
      },
    );
    const itemRef = `${cpId}:${opts.invoiceNumber}`;
    const isSale = opts.side === 'sales';
    await post({
      administrationId: opts.adminId,
      dossierId,
      kind: isSale ? 'sales' : 'purchase',
      entryDate: opts.issueDate,
      description: `${opts.counterpartyName} ${opts.invoiceNumber}`,
      counterpartyId: cpId,
      invoiceNumber: opts.invoiceNumber,
      lines: isSale
        ? [
            line('1300', opts.gross, 0, { counterpartyId: cpId, itemRef }),
            line('8000', 0, opts.gross, { vatCode: 'none' }),
          ]
        : [
            line('4100', opts.gross, 0, { vatCode: 'none' }),
            line('1600', 0, opts.gross, { counterpartyId: cpId, itemRef }),
          ],
    });
    return { cpId, dossierId, itemRef };
  }

  async function bookCustomerPayment(
    adminId: string,
    cpId: string,
    itemRef: string,
    amount: number,
    date: string,
  ) {
    await post({
      administrationId: adminId,
      kind: 'bank',
      entryDate: date,
      description: `Payment ${itemRef}`,
      counterpartyId: cpId,
      lines: [line('1100', amount, 0), line('1300', 0, amount, { counterpartyId: cpId, itemRef })],
    });
  }

  /** Uploads an opening file for a business and previews it into its books, as the Import tab does. */
  async function previewOpeningFile(
    adminId: string,
    name: string,
    bytes: Buffer,
    kind: 'opening_csv' | 'xaf',
  ) {
    const reserved = await apiCall('finance.documentsUpload', {
      body: { name, size: bytes.length, purpose: 'import', administrationId: adminId },
    });
    const [burrow] = await db().select(burrowColumns).from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const [person] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
    if (!burrow || !person) throw new Error('missing seed');
    const target = await financeUploadTarget(t.services, { burrow, principal: person }, reserved.upload.id, {
      size: bytes.length,
    });
    await writeFile(target.path, bytes);
    const uploaded = await target.complete(undefined);
    const previewed = await apiCall('finance.importsPreview', {
      body: { administrationId: adminId, kind, target: 'books', documentId: uploaded.document.id },
    });
    expect(previewed.import.preview.problems.filter((p: { blocking: boolean }) => p.blocking)).toEqual([]);
    return previewed.import.id as string;
  }

  /** Uploads an opening-balance CSV for a business and previews it, as the Import tab does. */
  async function previewOpeningCsv(adminId: string, name: string, rows: readonly string[]) {
    const csv = Buffer.from(
      ['Relatie;Factuurnummer;Factuurdatum;Vervaldatum;Bedrag;Soort', ...rows].join('\n'),
      'utf8',
    );
    return previewOpeningFile(adminId, name, csv, 'opening_csv');
  }

  /** Starts a previewed import and runs it to the end: `done`, `failed`, or the refusal to start. */
  async function runPreviewed(importId: string): Promise<'done' | 'failed' | 'refused'> {
    const started = await t.commit(IDS.mara, financeRunImport, { importId, start: false }).catch(() => null);
    if (started?.status !== 'ok') return 'refused';
    return (await runImport(t.services, TEST_BURROW_ID, importId)) === 'done' ? 'done' : 'failed';
  }

  return {
    db,
    owner,
    apiCall,
    createAdmin,
    seedCounterparty,
    seedDossier,
    post,
    bookInvoice,
    bookCustomerPayment,
    previewOpeningFile,
    previewOpeningCsv,
    runPreviewed,
  };
}
