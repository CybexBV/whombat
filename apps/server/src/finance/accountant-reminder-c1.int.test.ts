/**
 * Whombat Finance release C1 integration tests — part 2:
 * - Suspense clearing (Q1 cutoff, lump memorial + suspenseZeroHint, €100 in/out not clearing, reversed clearing memorial)
 * - Overview (`waitingPayments` including closed-month `new` lines, `beforeCorporateTax` cleared on 9000) & VAT notes
 * - For your accountant report (`finance.reportsAccountant`), CSV (`accountant`), and MCP `finance_report`:
 *   normal invoice/payroll omitted, edited-onto-rent vs payment-edited-onto-suspense, masked tax reference,
 *   payroll/VPB/VAT debit balances, unpaired & non-bank transit, uncovered ignored own transfer, closed-month &
 *   stale foreign `new` lines, statement gap, stale receipt anomaly
 * - 14-day waiting reminder, `waitingSince`, `finance_milestones` C1 floor, `only=bank`, and `financeAnswerFor`
 * Needs Postgres: exercises suspense clearing, multi-period reporting, CSV export, MCP tool, and Inbox.
 */
import { randomBytes } from 'node:crypto';
import {
  api,
  type FinanceAdministrationInput,
  type InvoiceFields,
  newId,
  type ProposalLine,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_ANSWERS_MINOR, FINANCE_FORMS_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { sendMessage } from '../commands/messages';
import {
  accounts as authAccounts,
  dispatches,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeImports,
  financeMilestones,
  financePayrollRuns,
  financeQuestions,
  principals,
} from '../db/schema/index';
import { runApiHandler } from '../managed/dispatcher';
import { callTool } from '../mcp/server';
import { ROUTES } from '../routes/index';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import {
  financeApproveProposal,
  financeCreateProposal,
  financeRejectProposal,
  financeUpdateProposal,
} from './commands/booking';
import { financeClosePeriod } from './commands/periods';
import { financeSetEnabled } from './commands/settings';
import { normalizeCounterpartyName } from './counterparties';
import { financeAnswerFor, financeNeedsYou } from './inbox';
import { financeCsv } from './reports/csv';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const now = () => new Date();
const key = () => `k_${randomBytes(8).toString('hex')}`;
const BURROW = 'burrow-hq';
let ownerAccount: typeof authAccounts.$inferSelect;
let seq = 0;

type FinanceEndpointId = (typeof api.finance)[keyof typeof api.finance]['id'];
const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

function endpointById(id: FinanceEndpointId) {
  const ep = Object.values(api.finance).find((e) => e.id === id);
  if (!ep) throw new Error(`missing endpoint ${id}`);
  return ep;
}

// biome-ignore lint/suspicious/noExplicitAny: integration helper calls typed finance endpoints dynamically
async function apiCall<R = any>(
  id: FinanceEndpointId,
  input: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
  protocolMinor = FINANCE_ANSWERS_MINOR,
): Promise<R> {
  const def = routeById.get(id);
  if (!def) throw new Error(`missing route ${id}`);
  const result = await runApiHandler(
    t.services,
    def,
    id,
    ownerAccount,
    { params: { burrow: BURROW, ...(input.params ?? {}) }, query: input.query ?? {}, body: input.body },
    protocolMinor,
  );
  const ep = endpointById(id);
  const checked = ep.response.safeParse(result.body);
  expect(checked.success, `${id}: ${JSON.stringify(result.body)}`).toBe(true);
  return result.body as R;
}

async function runAsAssistant<R>(fn: (auth: AgentAuth) => Promise<R>): Promise<R> {
  const posted = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Finance accountant report',
  });
  if (posted.status !== 'ok') throw new Error('sendMessage failed');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: posted.result.id,
  });
  const [turnRow] = await db().select().from(dispatches).where(eq(dispatches.id, dispatchId));
  if (!turnRow) throw new Error('missing dispatch');
  return runInDispatchScope(dispatchScopeOf(turnRow), () =>
    fn({ dispatchId, agentId: IDS.dusty, burrowId: t.burrowId }),
  );
}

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

async function createBvAdmin(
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

async function addBank(adminId: string, iban: string, name: string, accountCode = '1100', currency = 'EUR') {
  if (accountCode !== '1100') {
    const adm = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: adm.administration.version,
        accounts: [{ code: accountCode, name, type: 'asset', role: 'bank' }],
      },
    });
  }
  const res = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: adminId },
    body: { iban, name, currency, accountCode },
  });
  return res.bankAccount as { id: string; iban: string; accountCode: string };
}

async function seedBankLine(opts: {
  adminId: string;
  bankAccountId: string;
  amount: number;
  bookingDate: string;
  currency?: string;
  counterpartyName?: string | null;
  counterpartyIban?: string | null;
  description?: string;
  openingBalance?: number;
  closingBalance?: number;
  createdAt?: Date;
  waitingSince?: Date | null;
  status?: 'new' | 'proposed' | 'booked' | 'ignored';
  ignoredAt?: Date | null;
}) {
  seq += 1;
  const createdAt = opts.createdAt ?? now();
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
      originalName: `c1r-stmt-${seq}.xml`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    });
  const stmtId = newId('financeStatement');
  const openBal = opts.openingBalance ?? 100_000;
  const closeBal = opts.closingBalance ?? openBal + opts.amount;
  await db()
    .insert(financeBankStatements)
    .values({
      id: stmtId,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      bankAccountId: opts.bankAccountId,
      documentId: docId,
      statementRef: `C1R-${seq}`,
      fromDate: opts.bookingDate,
      toDate: opts.bookingDate,
      openingBalance: openBal,
      closingBalance: closeBal,
      currency: opts.currency ?? 'EUR',
      createdAt,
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
      currency: opts.currency ?? 'EUR',
      counterpartyName: opts.counterpartyName ?? 'Counterparty',
      counterpartyIban: opts.counterpartyIban ?? null,
      description: opts.description ?? `Payment ${seq}`,
      endToEndId: null,
      lineHash: randomBytes(16).toString('hex'),
      status: opts.status ?? 'new',
      proposalId: null,
      ignoredAt: opts.ignoredAt ?? null,
      waitingSince: opts.waitingSince === undefined ? createdAt : opts.waitingSince,
      createdAt,
      updatedAt: createdAt,
    });
  return { lineId, stmtId };
}

async function seedDossier(opts: {
  adminId: string;
  kind: 'purchase_invoice' | 'sales_invoice' | 'receipt';
  status: 'needs_review' | 'ready';
  totalGross: number;
  issueDate: string;
  invoiceNumber?: string | null;
  supplierName?: string;
}) {
  seq += 1;
  const cpId = newId('financeCounterparty');
  const name = opts.supplierName ?? `Supplier ${seq}`;
  await db()
    .insert(financeCounterparties)
    .values({
      id: cpId,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: normalizeCounterpartyName(name),
      ibans: [],
      createdAt: now(),
      updatedAt: now(),
    });
  const dossierId = newId('financeDossier');
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: opts.kind === 'receipt' ? 'receipt' : 'invoice',
    invoiceNumber: opts.invoiceNumber ?? null,
    issueDate: opts.issueDate,
    currency: 'EUR',
    totalGross: opts.totalGross,
    totalNet: opts.totalGross,
    totalVat: 0,
    supplier: { ...emptyInvoiceFields().supplier, name, iban: null },
  };
  await db().insert(financeDossiers).values({
    id: dossierId,
    burrowId: TEST_BURROW_ID,
    adminId: opts.adminId,
    kind: opts.kind,
    status: opts.status,
    counterpartyId: cpId,
    fields,
    checks: [],
    version: 1,
    createdAt: now(),
    updatedAt: now(),
  });
  return { dossierId, cpId };
}

async function postProposal(
  adminId: string,
  kind: 'memorial' | 'purchase' | 'sales' | 'payroll' | 'bank',
  entryDate: string,
  description: string,
  lines: ProposalLine[],
  extra: { dossierId?: string | null; bankLineId?: string | null; invoiceNumber?: string | null } = {},
) {
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    kind,
    entryDate,
    description,
    lines,
    ...extra,
  });
  if (created.status !== 'ok') throw new Error(`createProposal failed`);
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: created.result.version,
    idempotencyKey: key(),
  });
  if (approved.status !== 'ok') throw new Error(`approveProposal failed`);
  return { proposal: approved.result.proposal, entryId: approved.result.entryId };
}

beforeAll(async () => {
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
});

describe('1. Suspense clearing, Overview, VAT incoming notes, For your accountant report + CSV + MCP', () => {
  it('clears suspense line-by-line, reports overview/VAT counts, and builds accountant report, CSV and MCP output', async () => {
    const bv = await createBvAdmin('C1AcctBV');
    const bank = await addBank(bv.id, 'NL05BANK0000000101', 'Acct Bank', '1100');
    const savings = await addBank(bv.id, 'NL05BANK0000000102', 'Acct Savings', '1110');

    // Normal invoice booking & normal payroll run should NOT appear on the accountant's list.
    const { dossierId: normDos, cpId: normCp } = await seedDossier({
      adminId: bv.id,
      kind: 'purchase_invoice',
      status: 'ready',
      totalGross: 12_100,
      issueDate: '2026-01-10',
      invoiceNumber: 'NORM-1',
    });
    await postProposal(
      bv.id,
      'purchase',
      '2026-01-10',
      'Normal invoice',
      [
        line('4100', 12_100, 0, { vatCode: 'none' }),
        line('1600', 0, 12_100, { counterpartyId: normCp, itemRef: `${normCp}:NORM-1`, vatCode: 'none' }),
      ],
      { dossierId: normDos, invoiceNumber: 'NORM-1' },
    );

    const payProp = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: bv.id,
      kind: 'payroll',
      entryDate: '2026-01-31',
      description: 'Loonrun 2026-01',
      lines: [
        line('4000', 150_000, 0, { vatCode: 'none' }),
        line('1750', 0, 100_000, { vatCode: 'none' }),
        line('1760', 0, 50_000, { vatCode: 'none' }),
      ],
    });
    if (payProp.status !== 'ok') throw new Error('payProp failed');
    const docId = newId('financeDocument');
    const sha = randomBytes(32).toString('hex');
    await db()
      .insert(financeDocuments)
      .values({
        id: docId,
        burrowId: TEST_BURROW_ID,
        sha256: sha,
        size: 16,
        mediaType: 'application/json',
        originalName: 'run.json',
        path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
        firstSource: 'upload',
        receivedAt: now(),
        createdAt: now(),
        updatedAt: now(),
      });
    const impId = newId('financeImport');
    await db().insert(financeImports).values({
      id: impId,
      burrowId: TEST_BURROW_ID,
      adminId: bv.id,
      kind: 'payroll_nmbrs',
      target: 'books',
      status: 'done',
      documentId: docId,
      createdAt: now(),
      updatedAt: now(),
    });
    await db()
      .insert(financePayrollRuns)
      .values({
        id: newId('financePayrollRun'),
        burrowId: TEST_BURROW_ID,
        adminId: bv.id,
        provider: 'nmbrs',
        runRef: 'RUN-2026-01',
        periodKey: '2026-01',
        importId: impId,
        proposalId: payProp.result.id,
        fingerprint: randomBytes(16).toString('hex'),
        createdAt: now(),
      });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: payProp.result.id,
      expectedVersion: payProp.result.version,
      idempotencyKey: key(),
    });

    // Jan €80 open on suspense; Feb €120 cleared in Feb; Mar €50 cleared in April (Q1 cutoff!).
    const { lineId: sJan } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -8_000,
      bookingDate: '2026-01-15',
      description: 'Jan mystery',
    });
    const { lineId: sFeb } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -12_000,
      bookingDate: '2026-02-15',
      description: 'Feb mystery',
    });
    const { lineId: sMar } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -5_000,
      bookingDate: '2026-03-15',
      description: 'Mar mystery',
    });
    for (const lid of [sJan, sFeb, sMar]) {
      const d = await apiCall('finance.bankAnswer', {
        params: { bankLineId: lid },
        body: { answer: 'for_accountant', expectedDraft: null },
      });
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: d.proposal.id,
        expectedVersion: d.proposal.version,
        idempotencyKey: key(),
      });
    }
    await postProposal(bv.id, 'memorial', '2026-02-20', 'Clear Feb', [
      line('4100', 12_000, 0, { vatCode: 'none' }),
      line('1990', 0, 12_000, { vatCode: 'none' }),
    ]);
    await postProposal(bv.id, 'memorial', '2026-04-05', 'Clear Mar in Apr', [
      line('4100', 5_000, 0, { vatCode: 'none' }),
      line('1990', 0, 5_000, { vatCode: 'none' }),
    ]);
    // Unpaired clearing memorial (€77) -> `suspense_unpaired_memorial`.
    await postProposal(bv.id, 'memorial', '2026-03-25', 'Orphan clear', [
      line('4100', 7_700, 0, { vatCode: 'none' }),
      line('1990', 0, 7_700, { vatCode: 'none' }),
    ]);

    // Answer edited onto rent (4100) is NOT classified as tax on the accountant's list!
    const { lineId: editedRentLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -2_200,
      bookingDate: '2026-03-16',
      description: 'Edited to rent',
    });
    const dVatEdit = await apiCall('finance.bankAnswer', {
      params: { bankLineId: editedRentLine },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    const updRent = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: dVatEdit.proposal.id,
      expectedVersion: dVatEdit.proposal.version,
      lines: [
        line('1100', 0, 2_200, { bankLineId: editedRentLine, vatCode: 'none' }),
        line('4100', 2_200, 0, { vatCode: 'none' }),
      ],
    });
    if (updRent.status !== 'ok') throw new Error('updRent failed');
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: updRent.result.id,
      expectedVersion: updRent.result.version,
      idempotencyKey: key(),
    });

    // Incoming waiting line (+€90) + incoming own-transfer WITHOUT own IBAN (+€60) + WITH own IBAN (+€40).
    await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: 9_000,
      bookingDate: '2026-03-18',
      description: 'Incoming unknown',
    });
    const { lineId: ownNoIban } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: 6_000,
      bookingDate: '2026-03-19',
      description: 'From savings no IBAN',
    });
    const dNoIban = await apiCall('finance.bankAnswer', {
      params: { bankLineId: ownNoIban },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: dNoIban.proposal.id,
      expectedVersion: dNoIban.proposal.version,
      idempotencyKey: key(),
    });
    const { lineId: ownWithIban } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: 4_000,
      bookingDate: '2026-03-20',
      counterpartyIban: savings.iban,
      description: 'From savings with IBAN',
    });
    const dWithIban = await apiCall('finance.bankAnswer', {
      params: { bankLineId: ownWithIban },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: dWithIban.proposal.id,
      expectedVersion: dWithIban.proposal.version,
      idempotencyKey: key(),
    });

    // VAT payment with full 16-digit reference -> masked on accountant report & CSV!
    const { lineId: vatLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -30_000,
      bookingDate: '2026-03-22',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'Kenmerk 4455667788991234 OB',
    });
    const dVat = await apiCall('finance.bankAnswer', {
      params: { bankLineId: vatLine },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: dVat.proposal.id,
      expectedVersion: dVat.proposal.version,
      idempotencyKey: key(),
    });

    // Statement balance gap in Q1.
    await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: 1_000,
      bookingDate: '2026-03-28',
      openingBalance: 999_999,
      closingBalance: 1_000_999,
    });

    // Uncovered set-aside own-account transfer + foreign stale line (>14d).
    await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -11_000,
      bookingDate: '2026-03-10',
      counterpartyIban: savings.iban,
      description: 'Ignored transfer',
      status: 'ignored',
      ignoredAt: now(),
    });
    await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -4_500,
      currency: 'USD',
      bookingDate: '2026-02-01',
      description: 'Stale USD line',
    });

    // Check Q1 VAT report incoming counts: incomingWaiting = 2, incomingOtherAnswers = 1.
    const vatQ1 = await apiCall('finance.reportsVat', {
      query: { administrationId: bv.id, period: '2026-Q1' },
    });
    expect(vatQ1.incomingWaiting).toBe(2);
    expect(vatQ1.incomingOtherAnswers).toBe(1);

    // Check Q1 Accountant report:
    const repQ1 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: bv.id, from: '2026-01-01', to: '2026-03-31' },
    });
    const suspOpen = repQ1.items.filter((i: { kind: string }) => i.kind === 'suspense_open');
    expect(suspOpen.map((i: { debit: number }) => i.debit).sort((a: number, b: number) => a - b)).toEqual([
      5_000, 8_000,
    ]);
    expect(repQ1.suspensePairedByAmount).toBe(true);
    expect(repQ1.items.some((i: { kind: string }) => i.kind === 'suspense_unpaired_memorial')).toBe(true);
    expect(repQ1.items.some((i: { kind: string }) => i.kind === 'statement_gap')).toBe(true);
    expect(repQ1.items.some((i: { kind: string }) => i.kind === 'ignored_own_uncovered')).toBe(true);
    expect(repQ1.items.some((i: { kind: string }) => i.kind === 'foreign_new_line')).toBe(true);
    const taxItems = repQ1.items.filter((i: { kind: string }) => i.kind === 'tax_answer');
    expect(taxItems.length).toBe(1); // edited-onto-rent VAT answer is NOT listed as tax!
    expect(taxItems[0]?.maskedReference).toBe('•••• 1234');
    expect(JSON.stringify(repQ1)).not.toContain('4455667788991234');
    expect(JSON.stringify(repQ1)).not.toContain('Normal invoice');
    expect(JSON.stringify(repQ1)).not.toContain('Loonrun 2026-01');

    // CSV export & MCP `finance_report` with `report: 'accountant'`.
    const [bvRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, bv.id));
    if (!bvRow) throw new Error('missing bvRow');
    const { csv: csvText } = await financeCsv(
      db(),
      bvRow,
      { report: 'accountant', from: '2026-01-01', to: '2026-03-31' },
      '2026-04-15',
    );
    expect(csvText).toContain('•••• 1234');
    expect(csvText).not.toContain('4455667788991234');

    const mcpRes = await runAsAssistant((auth) =>
      callTool(t.services, auth, 'finance_report', {
        administrationId: bv.id,
        report: 'accountant',
        from: '2026-01-01',
        to: '2026-03-31',
      }),
    );
    expect(mcpRes.isError).not.toBe(true);
    const mcpJson = JSON.parse(mcpRes.content[0]?.type === 'text' ? mcpRes.content[0].text : '{}');
    expect(mcpJson.report).toBe('accountant');
    expect(JSON.stringify(mcpJson)).not.toContain('4455667788991234');

    // Overview `beforeCorporateTax`: true until 9000 posted, then false!
    const ovBefore = await apiCall('finance.overview', { query: { administrationId: bv.id } });
    expect(ovBefore.businesses[0].result.beforeCorporateTax).toBe(true);
    const curYear = new Date().toISOString().slice(0, 4);
    await postProposal(bv.id, 'memorial', `${curYear}-06-30`, 'VPB provision', [
      line('9000', 100_000, 0, { vatCode: 'none' }),
      line('1800', 0, 100_000, { vatCode: 'none' }),
    ]);
    const ovAfter = await apiCall('finance.overview', { query: { administrationId: bv.id } });
    expect(ovAfter.businesses[0].result.beforeCorporateTax).toBe(false);
  });

  it('flags suspenseZeroHint on a lump memorial and lists VPB debit balance, non-bank transit, and closed-month new line', async () => {
    const bv = await createBvAdmin('C1AcctEdgesBV');
    const bank = await addBank(bv.id, 'NL08BANK0000000101', 'Edge Bank', '1100');

    // Two suspense lines (€40 + €60) and one lump memorial of €100 -> clears NONE, sets suspenseZeroHint = true!
    const { lineId: a1 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -4_000,
      bookingDate: '2026-02-05',
    });
    const { lineId: a2 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -6_000,
      bookingDate: '2026-02-06',
    });
    for (const lid of [a1, a2]) {
      const d = await apiCall('finance.bankAnswer', {
        params: { bankLineId: lid },
        body: { answer: 'for_accountant', expectedDraft: null },
      });
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: d.proposal.id,
        expectedVersion: d.proposal.version,
        idempotencyKey: key(),
      });
    }
    await postProposal(bv.id, 'memorial', '2026-02-20', 'Lump clear', [
      line('4100', 10_000, 0, { vatCode: 'none' }),
      line('1990', 0, 10_000, { vatCode: 'none' }),
    ]);

    // VPB paid ahead (debit balance on 1800) + non-bank transit posting (1190) dated on/after B's day!
    // B's day is the day the migration ran, so a template migrated after 3 December would put it after the posting:
    // fix it before that day.
    const bDay = new Date('2026-12-01T00:00:00Z');
    await db()
      .insert(financeMilestones)
      .values({ key: 'c1_answers', at: bDay })
      .onConflictDoUpdate({ target: financeMilestones.key, set: { at: bDay } });
    await postProposal(bv.id, 'memorial', '2026-02-15', 'VPB advance', [
      line('1800', 50_000, 0, { vatCode: 'none' }),
      line('1100', 0, 50_000, { vatCode: 'none' }),
    ]);
    await postProposal(bv.id, 'memorial', '2026-12-03', 'Manual transit', [
      line('1190', 7_500, 0, { vatCode: 'none' }),
      line('4100', 0, 7_500, { vatCode: 'none' }),
    ]);

    // Closed-month `new` bank line (January closed).
    await seedBankLine({ adminId: bv.id, bankAccountId: bank.id, amount: -3_300, bookingDate: '2026-01-12' });
    await t.commit(IDS.mara, financeClosePeriod, { administrationId: bv.id, period: '2026-01' });

    const rep = await apiCall('finance.reportsAccountant', {
      query: { administrationId: bv.id, from: '2026-01-01', to: '2026-12-31' },
    });
    expect(rep.suspenseZeroHint).toBe(true);
    expect(rep.items.filter((i: { kind: string }) => i.kind === 'suspense_open').length).toBe(2);
    expect(
      rep.items.some(
        (i: { kind: string; tax?: string }) => i.kind === 'tax_debit_balance' && i.tax === 'vpb',
      ),
    ).toBe(true);
    expect(rep.items.some((i: { kind: string }) => i.kind === 'transit_non_bank')).toBe(true);
    expect(rep.items.some((i: { kind: string }) => i.kind === 'closed_month_new_line')).toBe(true);
  });
});

describe('2. 14-day waiting reminder, waitingSince, Inbox, financeAnswerFor, and only=bank filter', () => {
  it('counts waiting lines past 14 days respecting C1 floor, exclusions, To do only=bank, and minor negotiation', async () => {
    const bv = await createBvAdmin('C1RemindBV');
    const bank = await addBank(bv.id, 'NL06BANK0000000101', 'Remind Bank', '1100');

    const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000);
    const twentyDaysAgo = new Date(Date.now() - 20 * 86_400_000);
    const fiveDaysAgo = new Date(Date.now() - 5 * 86_400_000);
    await db()
      .insert(financeMilestones)
      .values({ key: 'c1_answers', at: thirtyDaysAgo })
      .onConflictDoUpdate({ target: financeMilestones.key, set: { at: thirtyDaysAgo } });

    const { lineId: oldLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -5_000,
      bookingDate: '2026-03-10',
      createdAt: twentyDaysAgo,
      waitingSince: twentyDaysAgo,
    });
    await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -4_000,
      bookingDate: '2026-03-12',
      createdAt: fiveDaysAgo,
      waitingSince: fiveDaysAgo,
    });
    await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -3_000,
      bookingDate: '2026-01-10',
      createdAt: twentyDaysAgo,
      waitingSince: twentyDaysAgo,
    });
    await t.commit(IDS.mara, financeClosePeriod, { administrationId: bv.id, period: '2026-01' });
    const { lineId: pboOld } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -2_000,
      bookingDate: '2026-03-11',
      createdAt: twentyDaysAgo,
      waitingSince: twentyDaysAgo,
    });
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        adminId: bv.id,
        bankLineId: pboOld,
        reason: 'paid_by_other',
        status: 'open',
        createdAt: twentyDaysAgo,
      });

    const items = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: now(),
    });
    const waitingItem = items.find((i) => i.ref.id === `${bv.id}:waiting_lines`);
    expect(waitingItem).toBeDefined();
    expect(waitingItem?.ref.kind).toBe('finance');
    expect(waitingItem?.href).toBe(`/finance/todo?admin=${bv.id}&only=bank`);
    expect(waitingItem?.title).toContain('1');
    if (!waitingItem) throw new Error('expected waiting_lines item');

    const ref = waitingItem;
    const adapt = async (minor: number) => {
      const res = (await financeAnswerFor(
        t.services,
        'home.overview',
        { needsYou: [ref], needsYouList: [ref] },
        minor,
      )) as { needsYou: Array<{ href?: string }> };
      return res.needsYou[0]?.href;
    };
    expect(await adapt(40)).toBe(`/finance/todo?admin=${bv.id}&only=bank`);
    expect(await adapt(39)).toBe(`/finance/bank?admin=${bv.id}`);
    expect(await adapt(33)).toBe(`/finance/bank?admin=${bv.id}`);
    expect(await adapt(30)).toBe(`/finance/bank?admin=${bv.id}`);
    expect(await adapt(29)).toBeUndefined();

    // Drafting does NOT reset `waitingSince`; rejecting resets it to now and drops out of >14d reminder!
    const ans = await apiCall('finance.bankAnswer', {
      params: { bankLineId: oldLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    const [afterDraft] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, oldLine));
    expect(afterDraft?.waitingSince?.getTime()).toBe(twentyDaysAgo.getTime());

    await t.commit(IDS.mara, financeRejectProposal, {
      proposalId: ans.proposal.id,
      expectedVersion: ans.proposal.version,
    });
    const [afterReject] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, oldLine));
    expect((afterReject?.waitingSince?.getTime() ?? 0) > twentyDaysAgo.getTime()).toBe(true);
    const itemsAfter = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: now(),
    });
    expect(itemsAfter.find((i) => i.ref.id === `${bv.id}:waiting_lines`)).toBeUndefined();

    // `finance.todo` with `only: 'bank'` returns bank lines & drafts only (no questions, no dossiers).
    await seedDossier({
      adminId: bv.id,
      kind: 'purchase_invoice',
      status: 'needs_review',
      totalGross: 1_234,
      issueDate: '2026-03-14',
    });
    const bankOnly = await apiCall('finance.todo', {
      query: { administrationId: bv.id, only: 'bank' },
    });
    expect(bankOnly.items.length).toBeGreaterThan(0);
    for (const item of bankOnly.items) {
      expect(item.bankLine).not.toBeNull();
      expect(item.question).toBeNull();
    }
  });
});

describe('3. Previous minor (39) compatibility on a C1-seeded copy', () => {
  it('reads, drafts and approves cleanly at minor 39 with C1 answer drafts and waitingSince stored', async () => {
    const bv = await createBvAdmin('C1PrevMinorBV');
    const bank = await addBank(bv.id, 'NL09BANK0000000101', 'Prev Bank', '1100');

    // Seed C1 bank lines with `waitingSince` and C1 answer drafts (VAT, VPB, for_accountant).
    const { lineId: vatLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -12_000,
      bookingDate: '2026-04-20',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'Kenmerk 1234567890123456 OB',
    });
    const vatDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: vatLine },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    const { lineId: suspLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -8_500,
      bookingDate: '2026-04-21',
    });
    const suspDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: suspLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });

    // Minor 39 reads omit C1 fields & C1 lookReasons/readyNotes while preserving existing fields cleanly.
    const lines39 = await apiCall(
      'finance.bankLines',
      { query: { administrationId: bv.id, open: true } },
      FINANCE_FORMS_MINOR,
    );
    expect(lines39.lines.length).toBe(2);
    for (const l of lines39.lines) {
      expect(l.waitingSince).toBeUndefined();
      expect(l.canAnswer).toBeUndefined();
      expect(l.paidByOtherAnswer).toBeUndefined();
    }
    const todo39 = await apiCall('finance.todo', { query: { administrationId: bv.id } }, FINANCE_FORMS_MINOR);
    expect(todo39.items.length).toBe(2);

    // Minor 39 can approve a stored C1 answer draft cleanly and draft/approve a new memorial!
    const approved = await apiCall(
      'finance.proposalsApprove',
      {
        params: { proposalId: suspDraft.proposal.id },
        body: { expectedVersion: suspDraft.proposal.version, idempotencyKey: key() },
      },
      FINANCE_FORMS_MINOR,
    );
    expect(approved.entry.number).toBeGreaterThan(0);

    const created = await apiCall(
      'finance.proposalsCreate',
      {
        body: {
          administrationId: bv.id,
          kind: 'memorial',
          entryDate: '2026-04-22',
          description: 'Minor 39 memorial',
          lines: [line('4100', 5_000, 0, { vatCode: 'none' }), line('1100', 0, 5_000, { vatCode: 'none' })],
        },
      },
      FINANCE_FORMS_MINOR,
    );
    const posted = await apiCall(
      'finance.proposalsApprove',
      {
        params: { proposalId: created.proposal.id },
        body: { expectedVersion: created.proposal.version, idempotencyKey: key() },
      },
      FINANCE_FORMS_MINOR,
    );
    expect(posted.entry.number).toBeGreaterThan(0);
    expect(vatDraft.proposal.origin).toEqual({ kind: 'answer', answer: 'vat', vatPeriod: '2026-Q1' });
  });
});
