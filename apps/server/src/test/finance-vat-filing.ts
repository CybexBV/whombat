/**
 * What the VAT return integration tests share (docs/architecture/finance.md, “VAT return: filed, settled, paid”): the
 * owner's API calls at a session minor, entries posted through Finance's own path, a business with a bank account and
 * statements, purchase documents with the day they were stored or mailed, and the *Filed* panel's acts. Made once per
 * test file around its own test server (`vatFilingKit(t)`), with `init()` in its `beforeAll`.
 */
import { randomBytes } from 'node:crypto';
import { api, type DraftOrigin, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_VAT_FILED_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { expect } from 'vitest';
import { z } from 'zod';
import {
  accounts as authAccounts,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocumentSources,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  principals,
} from '../db/schema/index';
import { buildDossierDraft, draftFromDossier } from '../finance/booking/dossiers';
import { storeDraftProposal } from '../finance/booking/drafts';
import { financeApproveProposal, financeReverseEntry } from '../finance/commands/booking';
import { financeSetEnabled } from '../finance/commands/settings';
import { normalizeCounterpartyName } from '../finance/counterparties';
import { approveAndPost } from '../finance/ledger/approve';
import { financeCommand } from '../finance/module';
import { financeVatFile } from '../finance/vat-filing/commands';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import type { TestServer } from './harness';

const BURROW = 'burrow-hq';
export const MINOR = FINANCE_VAT_FILED_MINOR;

type FinanceEndpointId = (typeof api.finance)[keyof typeof api.finance]['id'];
const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

export const vat = (code: ProposalLine['vatCode'], base: number) => ({ vatCode: code, vatBase: base });

/** The base that gives this VAT at 21%. */
export const baseOf = (vatCents: number) => Math.round(vatCents / 0.21);

/** What a preview or settlement moves on one account, debit positive. */
export const net = (lines: readonly { accountCode: string; debit: number; credit: number }[], code: string) =>
  lines.filter((l) => l.accountCode === code).reduce((s, l) => s + l.debit - l.credit, 0);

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

/** Posts an entry through Finance's own path, with an origin (a quick answer) or as an imported opening balance. */
export const postWith = financeCommand({
  name: 'test_vat_filing_post',
  schema: z.object({
    adminId: z.string(),
    entryDate: z.string(),
    kind: z.enum(['memorial', 'opening', 'bank']),
    lines: z.array(z.custom<ProposalLine>()),
    origin: z.custom<DraftOrigin>().nullable(),
    imported: z.boolean(),
  }),
  async apply(tx, ctx, input, finance) {
    const draft = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId: input.adminId,
        kind: input.kind,
        entryDate: input.entryDate,
        description: 'Test',
        lines: input.lines,
        madeBy: input.imported ? 'import' : 'person',
        origin: input.origin,
      },
      ctx.now,
    );
    // Marked as the owner's own work, so approval doesn't hold it to the one-counter-line shape of an answer's draft.
    if (input.origin)
      await tx.update(financeProposals).set({ edited: true }).where(eq(financeProposals.id, draft.id));
    const posted = await approveAndPost(
      tx,
      ctx,
      {
        proposalId: draft.id,
        expectedVersion: draft.version,
        idempotencyKey: `test-${draft.id}`,
        importId: input.imported ? newId('financeImport') : null,
      },
      finance.ownerId,
    );
    return posted.entryId;
  },
});

/** Builds a dossier's draft without storing it: the booking day it would get, or why it can't be made. */
export const draftDay = financeCommand({
  name: 'test_vat_filing_draft_day',
  schema: z.object({ dossierId: z.string() }),
  async apply(tx, ctx, input) {
    const [dossier] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, input.dossierId));
    if (!dossier) throw new Error('missing dossier');
    const built = await buildDossierDraft(tx, ctx, dossier, 'rule');
    return 'draft' in built ? built.draft.entryDate : `missing:${built.missing.join(',')}`;
  },
});

/** Drafts a dossier as intake would, and says the draft's day or why none could be made. */
export const draftDossier = financeCommand({
  name: 'test_vat_filing_draft_dossier',
  schema: z.object({ dossierId: z.string() }),
  async apply(tx, ctx, input) {
    const [dossier] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, input.dossierId));
    if (!dossier) throw new Error('missing dossier');
    const out = await draftFromDossier(tx, ctx, dossier, 'rule');
    return 'proposal' in out ? { id: out.proposal.id, entryDate: out.proposal.entryDate } : null;
  },
});

export function vatFilingKit(t: TestServer) {
  const db = () => t.services.db;
  let ownerAccount: typeof authAccounts.$inferSelect | null = null;
  let seq = 0;

  /** Mara's account, and Finance switched on. */
  async function init() {
    const [mara] = await db()
      .select({ accountId: principals.accountId })
      .from(principals)
      .where(eq(principals.id, IDS.mara));
    const [acc] = mara?.accountId
      ? await db().select().from(authAccounts).where(eq(authAccounts.id, mara.accountId))
      : [];
    if (!acc) throw new Error('missing owner account');
    ownerAccount = acc;
    await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
  }

  // biome-ignore lint/suspicious/noExplicitAny: the helper calls typed finance endpoints by id
  async function apiCall<R = any>(
    id: FinanceEndpointId,
    input: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
    protocolMinor = MINOR,
  ): Promise<R> {
    const def = routeById.get(id);
    if (!def) throw new Error(`missing route ${id}`);
    if (!ownerAccount) throw new Error('vatFilingKit: call init() first');
    const result = await runApiHandler(
      t.services,
      def,
      id,
      ownerAccount,
      { params: { burrow: BURROW, ...(input.params ?? {}) }, query: input.query ?? {}, body: input.body },
      protocolMinor,
    );
    const ep = Object.values(api.finance).find((e) => e.id === id);
    const checked = ep?.response.safeParse(result.body);
    expect(checked?.success, `${id}: ${JSON.stringify(result.body)}`).toBe(true);
    return result.body as R;
  }

  async function post(
    adminId: string,
    entryDate: string,
    lines: ProposalLine[],
    origin: DraftOrigin | null = null,
  ): Promise<string> {
    const r = await t.commit(IDS.mara, postWith, {
      adminId,
      entryDate,
      kind: 'memorial',
      lines,
      origin,
      imported: false,
    });
    if (r.status !== 'ok') throw new Error(`post failed: ${JSON.stringify(r)}`);
    return r.result;
  }

  async function createBv(name: string, over: Record<string, unknown> = {}): Promise<string> {
    const created = await apiCall('finance.administrationsCreate', {
      body: {
        name,
        legalName: `${name} B.V.`,
        legalForm: 'B.V.',
        formKind: 'bv',
        country: 'NL',
        registrationId: null,
        vatId: 'NL000099998B57',
        vatTaxNumber: null,
        tradeNames: [],
        addresses: [],
        formerNames: [],
        baseCurrency: 'EUR',
        fiscalYearStartMonth: 1,
        startDate: '2025-01-01',
        vatPeriod: 'quarter',
        vatFiling: 'returns',
        officialFiler: 'accountant',
        officialFilerNote: null,
        chart: 'nl_small_business',
        ...over,
      },
    });
    return created.administration.id as string;
  }

  async function addBank(adminId: string, iban: string, accountCode = '1100'): Promise<string> {
    const res = await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: adminId },
      body: { iban, name: 'Bank', currency: 'EUR', accountCode },
    });
    return res.bankAccount.id as string;
  }

  async function storedDocument(receivedAt: Date, mailedAt: Date | null = null): Promise<string> {
    seq += 1;
    const id = newId('financeDocument');
    const sha = randomBytes(32).toString('hex');
    await db()
      .insert(financeDocuments)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        sha256: sha,
        size: 16,
        mediaType: 'application/pdf',
        originalName: `vat-filing-${seq}.pdf`,
        path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
        firstSource: mailedAt ? 'mail' : 'upload',
        receivedAt,
        createdAt: receivedAt,
        updatedAt: receivedAt,
      });
    await db()
      .insert(financeDocumentSources)
      .values({
        burrowId: TEST_BURROW_ID,
        documentId: id,
        source: mailedAt ? 'mail' : 'upload',
        sourceRef: mailedAt ? { messageId: `m-${seq}`, receivedAt: mailedAt.toISOString() } : {},
        seenAt: receivedAt,
      });
    return id;
  }

  /** A statement of a bank account, from one balance to another (zero to zero by default). */
  async function statement(
    adminId: string,
    bankAccountId: string,
    fromDate: string,
    toDate: string,
    balances: { opening?: number; closing?: number; fromAt?: Date; toAt?: Date } = {},
  ): Promise<string> {
    const documentId = await storedDocument(new Date());
    const id = newId('financeStatement');
    await db()
      .insert(financeBankStatements)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankAccountId,
        documentId,
        statementRef: `VF-${seq}`,
        fromDate,
        toDate,
        fromAt: balances.fromAt ?? null,
        toAt: balances.toAt ?? null,
        openingBalance: balances.opening ?? 0,
        closingBalance: balances.closing ?? 0,
        currency: 'EUR',
        createdAt: new Date(),
      });
    return id;
  }

  /** A purchase invoice of €1,000 and €210 VAT, stored on `receivedAt` (and mailed on `mailedAt`, when given). */
  async function purchaseDossier(
    adminId: string,
    issueDate: string,
    receivedAt: Date,
    status = 'ready',
    mailedAt: Date | null = null,
  ): Promise<string> {
    seq += 1;
    const cpId = newId('financeCounterparty');
    const name = `Voorbeeld Leverancier ${seq}`;
    await db()
      .insert(financeCounterparties)
      .values({
        id: cpId,
        burrowId: TEST_BURROW_ID,
        name,
        nameNorm: normalizeCounterpartyName(name),
        ibans: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const id = newId('financeDossier');
    await db()
      .insert(financeDossiers)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        adminId,
        kind: 'purchase_invoice',
        status,
        counterpartyId: cpId,
        fields: {
          ...emptyInvoiceFields(),
          documentType: 'invoice',
          invoiceNumber: `VF-${seq}`,
          issueDate,
          currency: 'EUR',
          totalGross: 1210,
          totalNet: 1000,
          totalVat: 210,
          supplier: { ...emptyInvoiceFields().supplier, name },
        },
        checks: [],
        version: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    const documentId = await storedDocument(receivedAt, mailedAt);
    await db().insert(financeDossierDocuments).values({
      burrowId: TEST_BURROW_ID,
      dossierId: id,
      documentId,
      role: 'original',
      createdAt: new Date(),
    });
    return id;
  }

  async function view(adminId: string, period: string, minor = MINOR) {
    return apiCall('finance.vatFiling', { query: { administrationId: adminId, period } }, minor);
  }

  async function file(
    adminId: string,
    period: string,
    fiveG: number | null,
    figuresKey: string,
    more: { filedOn?: string; quietAccounts?: string[] } = {},
  ) {
    return t.commit(IDS.mara, financeVatFile, {
      administrationId: adminId,
      period,
      filedOn: more.filedOn ?? '2025-12-20',
      filedBy: 'accountant',
      fiveG,
      manual: [],
      figuresKey,
      ...(more.quietAccounts ? { quietAccounts: more.quietAccounts } : {}),
    });
  }

  /** A bank line on a statement, as an import stores it. */
  async function bankLine(
    adminId: string,
    bankAccountId: string,
    statementId: string,
    bookingDate: string,
    amount: number,
    description = 'Test',
  ): Promise<string> {
    const id = newId('financeBankLine');
    await db()
      .insert(financeBankLines)
      .values({
        id,
        burrowId: TEST_BURROW_ID,
        adminId,
        bankAccountId,
        statementId,
        bookingDate,
        valueDate: bookingDate,
        amount,
        currency: 'EUR',
        counterpartyName: 'Belastingdienst',
        counterpartyIban: 'NL04RABO0200112244',
        description,
        endToEndId: null,
        lineHash: randomBytes(16).toString('hex'),
        status: 'new',
        proposalId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    return id;
  }

  /** Reverses a posted entry through the owner's own command. */
  async function reverse(entryId: string, entryDate: string) {
    const r = await t.commit(IDS.mara, financeReverseEntry, {
      entryId,
      entryDate,
      reason: 'Test',
      idempotencyKey: `reverse-${entryId}`,
    });
    if (r.status !== 'ok') throw new Error(`reverse failed: ${JSON.stringify(r)}`);
  }

  /** Changes a business's settings as the owner does in Settings. */
  async function update(adminId: string, changes: Record<string, unknown>, effectiveFrom?: string) {
    const [row] = await db()
      .select({ version: financeAdministrations.version })
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    return apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: { expectedVersion: row?.version, changes, ...(effectiveFrom ? { effectiveFrom } : {}) },
    });
  }

  /** The proposal a filed return's settlement waits in, as stored now. */
  async function settlementOf(adminId: string, period: string) {
    const v = await view(adminId, period);
    const id = v.filing?.settlement.proposalId as string | null;
    if (!id) return null;
    const [p] = await db().select().from(financeProposals).where(eq(financeProposals.id, id));
    return p ?? null;
  }

  /** A refused command: the pipeline throws the error a client would get. */
  async function refused(run: Promise<unknown>, code: string) {
    await expect(run).rejects.toMatchObject({ extra: { details: expect.objectContaining({ code }) } });
  }

  async function balance(adminId: string, code: string): Promise<number> {
    const rows = await t.services.sql<{ b: string }[]>`
      select coalesce(sum(l.debit - l.credit), 0)::text as b from finance_lines l
      join finance_accounts a on a.id = l.account_id where a.admin_id = ${adminId} and a.code = ${code}`;
    return Number(rows[0]?.b ?? 0);
  }

  async function approve(proposalId: string) {
    const [p] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
    if (!p) throw new Error('missing proposal');
    const r = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId,
      expectedVersion: p.version,
      idempotencyKey: `approve-${proposalId}`,
    });
    if (r.status !== 'ok') throw new Error(`approve failed: ${JSON.stringify(r)}`);
  }

  /** Runs `work` with the server's clock at `at`, then puts the clock back. */
  async function at<T>(when: string, work: () => Promise<T>): Promise<T> {
    const real = t.services.clock;
    t.services.clock = () => new Date(when);
    try {
      return await work();
    } finally {
      t.services.clock = real;
    }
  }

  let ibans = 0;
  /** A made-up Dutch IBAN with a valid check: one per bank account the tests add. */
  function iban(): string {
    ibans += 1;
    const account = `01234${String(56000 + ibans).padStart(5, '0')}`;
    const numeric = `${[...'EXMP'].map((c) => c.charCodeAt(0) - 55).join('')}${account}232100`;
    const check = 98 - Number(BigInt(numeric) % 97n);
    return `NL${String(check).padStart(2, '0')}EXMP${account}`;
  }

  /** A sale with VAT at 21%, on account. */
  function sale(admin: string, day: string, vatCents: number) {
    const base = baseOf(vatCents);
    return post(admin, day, [
      line('1300', base + vatCents, 0),
      line('8000', 0, base, vat('nl_high', base)),
      line('1500', 0, vatCents, vat('nl_high', base)),
    ]);
  }

  /** A purchase with VAT at 21%, on account. */
  function purchase(admin: string, day: string, vatCents: number) {
    const base = baseOf(vatCents);
    return post(admin, day, [
      line('4200', base, 0, vat('nl_high', base)),
      line('1520', vatCents, 0, vat('nl_high', base)),
      line('1600', 0, base + vatCents),
    ]);
  }

  /** A settlement booked by hand: VAT owed moved to `vat_settlement`, coded `none`. */
  const handSettlement = (admin: string, day: string, vatCents: number) =>
    post(admin, day, [line('1500', vatCents, 0, vat('none', 0)), line('1540', 0, vatCents, vat('none', 0))]);

  /** A business with a bank account whose statement covers every day the tests use. */
  async function covered(name: string, over: Record<string, unknown> = {}) {
    const admin = await createBv(name, over);
    const bank = await addBank(admin, iban());
    const statementId = await statement(admin, bank, '2025-01-01', '2026-06-30');
    return { admin, bank, statementId };
  }

  /** Marks the period filed at the 5g the books give, and says the settlement draft it made (or null). */
  async function fileAsComputed(admin: string, period: string): Promise<string | null> {
    const v = await view(admin, period);
    const filed = await file(admin, period, v.fiveGWhole, v.figuresKey);
    if (filed.status !== 'ok') throw new Error(JSON.stringify(filed));
    return filed.result.settlementProposalId as string | null;
  }

  /** *Keep aside* as the Overview shows it for the business. */
  const setAside = async (admin: string) =>
    (await apiCall('finance.overview', { query: { administrationId: admin } })).businesses[0].setAside;

  return {
    db,
    init,
    apiCall,
    iban,
    sale,
    purchase,
    handSettlement,
    covered,
    fileAsComputed,
    setAside,
    post,
    createBv,
    addBank,
    storedDocument,
    statement,
    purchaseDossier,
    view,
    file,
    bankLine,
    reverse,
    update,
    settlementOf,
    refused,
    balance,
    approve,
    at,
  };
}
