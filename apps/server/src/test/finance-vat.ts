/**
 * What the dated VAT scheme integration tests share: the owner's API calls at a session minor, the assistant's turn, a
 * business's details, and seeded parties, documents, drafts and bank lines. Made once per test file around its own
 * test server (`financeVatKit(t)`), with `init()` in its `beforeAll`.
 */
import { randomBytes } from 'node:crypto';
import {
  api,
  type FinanceAdministrationInput,
  type InvoiceFields,
  newId,
  type ProposalLine,
  type VatCode,
} from '@whombat/core';
import { emptyInvoiceFields, normalizeInvoiceNumber } from '@whombat/core/finance';
import { FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { sendMessage } from '../commands/messages';
import {
  accounts as authAccounts,
  burrows,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
  principals,
} from '../db/schema/index';
import { financeDraftDossiers } from '../finance/booking/dossiers';
import { financeSetEnabled } from '../finance/commands/settings';
import { normalizeCounterpartyName } from '../finance/counterparties';
import { dayIn } from '../finance/dates';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import type { TestServer } from './harness';
import { agentTokenFor } from './tokens';

type FinanceEndpointId = (typeof api.finance)[keyof typeof api.finance]['id'];

const BURROW = 'burrow-hq';
const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

function endpointById(id: FinanceEndpointId) {
  const ep = Object.values(api.finance).find((e) => e.id === id);
  if (!ep) throw new Error(`missing endpoint ${id}`);
  return ep;
}

export function financeVatKit(t: TestServer) {
  const db = () => t.services.db;
  const now = () => new Date();
  const key = () => `k_${randomBytes(8).toString('hex')}`;
  let ownerAccount: typeof authAccounts.$inferSelect | null = null;
  let seq = 0;

  /** Mara's account, and Finance switched on. */
  async function init() {
    const [mara] = await db()
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, IDS.mara));
    if (!mara?.accountId) throw new Error('missing mara principal');
    const [acc] = await db().select().from(authAccounts).where(eq(authAccounts.id, mara.accountId));
    if (!acc) throw new Error('missing mara account');
    ownerAccount = acc;
    await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
  }

  /** Today on the box's clock, as the server reads it (the burrow's time zone). */
  async function serverToday(): Promise<string> {
    const [row] = await db()
      .select({ timeZone: burrows.timeZone })
      .from(burrows)
      .where(eq(burrows.id, TEST_BURROW_ID));
    return dayIn(new Date(), row?.timeZone ?? 'UTC');
  }

  // biome-ignore lint/suspicious/noExplicitAny: integration test calls multiple typed endpoints dynamically
  async function apiCall<R = any>(
    id: FinanceEndpointId,
    input: {
      params?: Record<string, string>;
      query?: Record<string, unknown>;
      body?: unknown;
    },
    protocolMinor = FINANCE_VAT_SCHEME_MINOR,
  ): Promise<R> {
    const def = routeById.get(id);
    if (!def) throw new Error(`missing route ${id}`);
    if (!ownerAccount) throw new Error('financeVatKit: call init() first');
    const result = await runApiHandler(
      t.services,
      def,
      id,
      ownerAccount,
      {
        params: { burrow: BURROW, ...(input.params ?? {}) },
        query: input.query ?? {},
        body: input.body,
      },
      protocolMinor,
    );
    const ep = endpointById(id);
    const checked = ep.response.safeParse(result.body);
    expect(checked.success, `${id} (minor ${protocolMinor}): ${JSON.stringify(result.body)}`).toBe(true);
    return result.body as R;
  }

  async function ownerTurn(): Promise<AgentAuth> {
    const posted = await t.commit(IDS.mara, sendMessage, {
      conversationId: IDS.dmDusty,
      text: 'Check Finance VAT scheme',
    });
    if (posted.status !== 'ok') throw new Error('sendMessage failed');
    const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
      trigger: 'dm',
      messageId: posted.result.id,
    });
    return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
  }

  function adminBody(
    name: string,
    over: Partial<FinanceAdministrationInput & { chart: 'nl_small_business' | 'empty' }> = {},
  ) {
    return {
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
    };
  }

  async function versionOf(adminId: string): Promise<number> {
    const [row] = await db()
      .select({ version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!row) throw new Error(`missing admin ${adminId}`);
    return row.version;
  }

  async function seedParty(
    adminId: string,
    name: string,
    opts: {
      accountCode?: string | null;
      vatCode?: VatCode | null;
      country?: string;
      vatId?: string | null;
    } = {},
  ) {
    const id = newId('financeCounterparty');
    await db()
      .insert(financeCounterparties)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        name,
        nameNorm: normalizeCounterpartyName(name),
        country: opts.country ?? 'NL',
        vatId: opts.vatId ?? null,
        ibans: [],
        defaultAccountCode: opts.accountCode ? { [adminId]: opts.accountCode } : {},
        defaultVatCode: opts.vatCode ? { [adminId]: opts.vatCode } : {},
        createdAt: now(),
        updatedAt: now(),
      });
    return id;
  }

  async function seedDossier(opts: {
    adminId: string;
    counterpartyId?: string | null;
    kind?: 'purchase_invoice' | 'purchase_credit_note' | 'sales_invoice' | 'sales_credit_note' | 'receipt';
    issueDate: string;
    /** When the goods or services were supplied, when the document says so. */
    supplyDate?: string | null;
    invoiceNumber: string;
    creditedInvoiceNumber?: string | null;
    net: number;
    vat: number;
    vatRate: string | null;
    vatCode?: ProposalLine['vatCode'];
    supplierName?: string;
    supplierVatId?: string | null;
    buyerName?: string;
    buyerVatId?: string | null;
    lineDescription?: string;
    relatedDossierId?: string | null;
  }) {
    const id = newId('financeDossier');
    const kind = opts.kind ?? 'purchase_invoice';
    const isCredit = kind === 'purchase_credit_note' || kind === 'sales_credit_note';
    const net = Math.abs(opts.net);
    const vat = Math.abs(opts.vat);
    const gross = net + vat;
    const fields: InvoiceFields = {
      ...emptyInvoiceFields(),
      documentType: isCredit ? 'credit_note' : 'invoice',
      currency: 'EUR',
      issueDate: opts.issueDate,
      ...(opts.supplyDate ? { supplyDate: opts.supplyDate } : {}),
      invoiceNumber: opts.invoiceNumber,
      creditedInvoiceNumber: opts.creditedInvoiceNumber ?? null,
      supplier: {
        ...emptyInvoiceFields().supplier,
        name: opts.supplierName ?? 'Voorbeeld Leverancier B.V.',
        vatId: opts.supplierVatId ?? null,
      },
      buyer: {
        ...emptyInvoiceFields().buyer,
        name: opts.buyerName ?? 'Voorbeeld Klant B.V.',
        vatId: opts.buyerVatId ?? null,
      },
      totalNet: net,
      totalVat: vat,
      totalGross: gross,
      amountDue: gross,
      lines: opts.lineDescription
        ? [
            {
              description: opts.lineDescription,
              quantity: '1',
              net,
              rate: opts.vatRate,
            },
          ]
        : [],
      vat:
        opts.vatRate !== null || opts.vatCode !== undefined
          ? [{ rate: opts.vatRate, base: net, vat, vatCode: opts.vatCode ?? null }]
          : [],
    };
    await db()
      .insert(financeDossiers)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        adminId: opts.adminId,
        kind,
        status: 'ready',
        version: 1,
        fields,
        invoiceNumberNorm: normalizeInvoiceNumber(opts.invoiceNumber),
        counterpartyId: opts.counterpartyId ?? null,
        relatedDossierId: opts.relatedDossierId ?? null,
        checks: [{ id: 'sums', ok: true, fields: [] }],
        createdAt: now(),
        updatedAt: now(),
      });
    return id;
  }

  async function draftForDossier(dossierId: string) {
    await t.commit(IDS.mara, financeDraftDossiers, { dossierIds: [dossierId] });
    const [prop] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.dossierId, dossierId));
    if (!prop) throw new Error(`no proposal created for dossier ${dossierId}`);
    return prop;
  }

  /** The dossier's pending draft as it is now (a redraft replaces the row). */
  async function pendingDraftOf(dossierId: string) {
    const rows = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId));
    return rows.find((r) => r.status === 'draft') ?? null;
  }

  async function seedBankLine(opts: {
    adminId: string;
    bankAccountId: string;
    amount: number;
    bookingDate: string;
    counterpartyName?: string | null;
    counterpartyIban?: string | null;
    description?: string;
  }) {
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
        mediaType: 'application/xml',
        originalName: `vat-stmt-${seq}.xml`,
        path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
        firstSource: 'upload',
        receivedAt: now(),
        createdAt: now(),
        updatedAt: now(),
      });
    const stmtId = newId('financeStatement');
    await db()
      .insert(financeBankStatements)
      .values({
        id: stmtId,
        burrowId: TEST_BURROW_ID,
        adminId: opts.adminId,
        bankAccountId: opts.bankAccountId,
        documentId: docId,
        statementRef: `VS-${seq}`,
        fromDate: opts.bookingDate,
        toDate: opts.bookingDate,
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
        adminId: opts.adminId,
        bankAccountId: opts.bankAccountId,
        statementId: stmtId,
        bookingDate: opts.bookingDate,
        valueDate: opts.bookingDate,
        amount: opts.amount,
        currency: 'EUR',
        counterpartyName: opts.counterpartyName ?? null,
        counterpartyIban: opts.counterpartyIban ?? null,
        description: opts.description ?? `Line ${seq}`,
        endToEndId: null,
        lineHash: randomBytes(16).toString('hex'),
        status: 'new',
        createdAt: now(),
        updatedAt: now(),
      });
    return lineId;
  }

  return {
    db,
    now,
    key,
    init,
    serverToday,
    apiCall,
    ownerTurn,
    adminBody,
    versionOf,
    seedParty,
    seedDossier,
    draftForDossier,
    pendingDraftOf,
    seedBankLine,
  };
}
