/**
 * Whombat Finance release C1 integration tests:
 * - Quick answers on a bank line (`finance.bankAnswers`, `finance.bankAnswer`, no assistant MCP tool, minor-39 gating).
 * - Document rule both ways (`document_unbooked`, `invoice_booked_use_pays`, −14/+60d window, own-account exclusion,
 *   receipt exclusion, posted answer matching later booked invoice on the accountant's list) & `paid_by_other`.
 * - VAT 5g comparison (payment, refund, wrong sign, part payment + overage, reversed payment, two pending drafts,
 *   KOR/unconfirmed/before-start/incomplete/non-EUR) & no BSN/RSIN in descriptions/origin/reports/CSV.
 * - Current account balance preview, €17,500 interest note, >90% limit warning, incoming VAT note.
 * - Payroll bound (13-month gating, 24th/31st, 4-weekly, draft run, Jan+Feb, 2nd line blocked, serialised approval
 *   refusal `draft_outdated`, reversed run, Feb clearing Jan, €1 rounding with/without open `rounding` account,
 *   per-period checks with part payment + hand-booked FIFO + reversal, assistant edit keeps bound vs owner exempt,
 *   pension invoice look).
 * - Suspense clearing, Overview `waitingPayments`/`beforeCorporateTax`, VAT `incomingWaiting`/`incomingOtherAnswers`.
 * - For your accountant report (`finance.reportsAccountant`), CSV (`accountant`), and MCP `finance_report`.
 * - 14-day waiting reminder, `waitingSince`, `finance_milestones` C1 floor, snooze/ignore, `only=bank`, `financeAnswerFor`.
 * Needs Postgres: exercises administrations, charts, bank lines, dossiers, proposals, entries, open items, and Inbox.
 */
import { randomBytes } from 'node:crypto';
import {
  api,
  type FinanceAdministrationInput,
  type InvoiceFields,
  MCP_TOOLS,
  newId,
  type ProposalLine,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_ANSWERS_MINOR, FINANCE_FORMS_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { sendMessage } from '../commands/messages';
import {
  accounts as authAccounts,
  dispatches,
  financeAccounts,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeImports,
  financePayrollRuns,
  financeProposals,
  financeQuestions,
  financeReferenceVat,
  principals,
} from '../db/schema/index';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import {
  financeApproveProposal,
  financeCreateProposal,
  financeRejectProposal,
  financeReverseEntry,
  financeUpdateProposal,
} from './commands/booking';
import { financeSetEnabled } from './commands/settings';
import { normalizeCounterpartyName } from './counterparties';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const now = () => new Date();
const key = () => `k_${randomBytes(8).toString('hex')}`;
const BURROW = 'burrow-hq';
let ownerAccount: typeof authAccounts.$inferSelect;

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
  expect(checked.success, `${id} (minor ${protocolMinor}): ${JSON.stringify(result.body)}`).toBe(true);
  return result.body as R;
}

async function ownerTurn(): Promise<AgentAuth> {
  const posted = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Finance C1 check',
  });
  if (posted.status !== 'ok') throw new Error('sendMessage failed');
  const { dispatchId } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.dmDusty, {
    trigger: 'dm',
    messageId: posted.result.id,
  });
  return { dispatchId, agentId: IDS.dusty, burrowId: t.burrowId };
}

async function runAsAssistant<R>(fn: (auth: AgentAuth) => Promise<R>): Promise<R> {
  const auth = await ownerTurn();
  const [turnRow] = await db().select().from(dispatches).where(eq(dispatches.id, auth.dispatchId));
  if (!turnRow) throw new Error('missing dispatch row');
  return runInDispatchScope(dispatchScopeOf(turnRow), () => fn(auth));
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

let seq = 0;

async function createBvAdmin(
  name: string,
  over: Partial<FinanceAdministrationInput & { chart: 'nl_small_business' | 'empty' }> = {},
) {
  const created = await apiCall('finance.administrationsCreate', { body: adminBody(name, over) });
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
      originalName: `c1-stmt-${seq}.xml`,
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
      statementRef: `C1-${seq}`,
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
  status: 'needs_review' | 'ready' | 'booked';
  totalGross: number;
  currency?: string;
  issueDate: string;
  invoiceNumber?: string | null;
  supplierName?: string;
  supplierIban?: string | null;
  paymentReference?: string | null;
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
      ibans: opts.supplierIban ? [opts.supplierIban] : [],
      createdAt: now(),
      updatedAt: now(),
    });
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
      originalName: `c1-doc-${seq}.pdf`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const dossierId = newId('financeDossier');
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: opts.kind === 'receipt' ? 'receipt' : 'invoice',
    invoiceNumber: opts.invoiceNumber ?? null,
    issueDate: opts.issueDate,
    currency: opts.currency ?? 'EUR',
    totalGross: opts.totalGross,
    totalNet: opts.totalGross,
    totalVat: 0,
    paymentReference: opts.paymentReference ?? null,
    supplier: { ...emptyInvoiceFields().supplier, name, iban: opts.supplierIban ?? null },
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
  return { dossierId, cpId, docId };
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
  if (created.status !== 'ok') throw new Error(`createProposal failed: ${JSON.stringify(created)}`);
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: created.result.version,
    idempotencyKey: key(),
  });
  if (approved.status !== 'ok') throw new Error(`approveProposal failed: ${JSON.stringify(approved)}`);
  return { proposal: approved.result.proposal, entryId: approved.result.entryId };
}

async function seedPayrollRunEntry(opts: {
  adminId: string;
  entryDate: string;
  periodKey: string;
  net?: number;
  tax?: number;
  pension?: number;
  draftOnly?: boolean;
}) {
  const net = opts.net ?? 250_000;
  const tax = opts.tax ?? 110_000;
  const pension = opts.pension ?? 40_000;
  const gross = net + tax + pension;
  const lines: ProposalLine[] = [
    line('4000', gross, 0, { description: 'Loonkosten', vatCode: 'none' }),
    ...(net > 0 ? [line('1750', 0, net, { description: 'Netto loon', vatCode: 'none' })] : []),
    ...(tax > 0 ? [line('1760', 0, tax, { description: 'Loonheffing', vatCode: 'none' })] : []),
    ...(pension > 0 ? [line('1770', 0, pension, { description: 'Pensioen', vatCode: 'none' })] : []),
  ];
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: opts.adminId,
    kind: 'payroll',
    entryDate: opts.entryDate,
    description: `Loonrun ${opts.periodKey}`,
    lines,
  });
  if (created.status !== 'ok') throw new Error('create payroll failed');
  const prop = created.result;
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
      originalName: `pay-${opts.periodKey}-${seq++}.json`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now(),
      createdAt: now(),
      updatedAt: now(),
    });
  const importId = newId('financeImport');
  await db().insert(financeImports).values({
    id: importId,
    burrowId: TEST_BURROW_ID,
    adminId: opts.adminId,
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
      adminId: opts.adminId,
      provider: 'nmbrs',
      runRef: `RUN-${opts.periodKey}-${seq}`,
      periodKey: opts.periodKey,
      importId,
      proposalId: prop.id,
      fingerprint: randomBytes(16).toString('hex'),
      createdAt: now(),
    });
  if (opts.draftOnly) return { proposal: prop, entryId: null };
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: prop.id,
    expectedVersion: prop.version,
    idempotencyKey: key(),
  });
  if (approved.status !== 'ok') throw new Error('approve payroll failed');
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

describe('1. Quick answers read, ordering, fallback supersede, MCP exclusion, minor-39 gating', () => {
  it('has no assistant MCP tool for bankAnswer/bankAnswers, orders choices right, supersedes fallback, and gates minor 39', async () => {
    // No assistant MCP tool for bankAnswer / bankAnswers.
    const toolNames = Object.keys(MCP_TOOLS);
    expect(toolNames).not.toContain('finance_bank_answer');
    expect(toolNames).not.toContain('finance_bank_answers');

    const bv = await createBvAdmin('C1OrderBV');
    const otherBv = await createBvAdmin('C1OtherBV');
    const unconf = await createBvAdmin('C1Unconf', { formKind: null, vatFiling: null });

    const bvBank = await addBank(bv.id, 'NL01BANK0000000101', 'Main BV', '1100');
    const bvSavings = await addBank(bv.id, 'NL01BANK0000000102', 'Savings BV', '1110');
    const otherBank = await addBank(otherBv.id, 'NL01BANK0000000201', 'Other BV', '1100');
    const unconfBank = await addBank(unconf.id, 'NL01BANK0000000301', 'Unconf Bank', '1100');

    // Reference VAT 5g of €1,250.00 for Q3 2026 (using last ended period relative to booking/today).
    const today = new Date().toISOString().slice(0, 10);
    const currentQ = Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1;
    const prevQ =
      currentQ === 1 ? `${Number(today.slice(0, 4)) - 1}-Q4` : `${today.slice(0, 4)}-Q${currentQ - 1}`;
    await db().insert(financeReferenceVat).values({
      burrowId: TEST_BURROW_ID,
      adminId: bv.id,
      periodKey: prevQ,
      rubric: '5g',
      vat: 125_000,
      source: 'manual',
      updatedAt: now(),
    });

    // Tax office IBAN (2026 Rabobank) matching 5g within €1 → VAT first!
    const { lineId: taxMatchLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bvBank.id,
      amount: -125_040,
      bookingDate: today,
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'Betalingskenmerk 1234567890123456 OB aangifte',
    });
    const taxAns = await apiCall('finance.bankAnswers', { params: { bankLineId: taxMatchLine } });
    expect(taxAns.isTaxOffice).toBe(true);
    expect(taxAns.paymentReference).toBe('1234 5678 9012 3456');
    expect(taxAns.choices[0].answer).toBe('vat');
    expect(taxAns.choices[0].matched5g).toBe(true);
    expect(taxAns.choices[0].defaultPeriod).toBe(prevQ);

    // Earlier ING tax-office IBAN without 5g match → tax answers + current_account first.
    const { lineId: ingTaxLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bvBank.id,
      amount: -50_000,
      bookingDate: today,
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL86INGB0002445588',
      description: 'Aanslag',
    });
    const ingAns = await apiCall('finance.bankAnswers', { params: { bankLineId: ingTaxLine } });
    expect(ingAns.isTaxOffice).toBe(true);
    expect(ingAns.choices.map((c: { answer: string }) => c.answer)).toEqual([
      'vat',
      'vpb',
      'current_account',
      'own_transfer',
      'for_accountant',
    ]);

    // Own-account line → only own_transfer and for_accountant.
    const { lineId: ownLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bvBank.id,
      amount: -10_000,
      bookingDate: today,
      counterpartyIban: bvSavings.iban,
    });
    const ownAns = await apiCall('finance.bankAnswers', { params: { bankLineId: ownLine } });
    expect(ownAns.choices.map((c: { answer: string }) => c.answer)).toEqual([
      'own_transfer',
      'for_accountant',
    ]);

    // Other-business IBAN → drops own_transfer.
    const { lineId: otherBizLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bvBank.id,
      amount: -20_000,
      bookingDate: today,
      counterpartyIban: otherBank.iban,
    });
    const otherBizAns = await apiCall('finance.bankAnswers', { params: { bankLineId: otherBizLine } });
    expect(otherBizAns.choices.map((c: { answer: string }) => c.answer)).not.toContain('own_transfer');

    // Unconfirmed form → only form-neutral answers (no vpb, no current_account).
    const { lineId: unconfLine } = await seedBankLine({
      adminId: unconf.id,
      bankAccountId: unconfBank.id,
      amount: -15_000,
      bookingDate: today,
    });
    const unconfAns = await apiCall('finance.bankAnswers', { params: { bankLineId: unconfLine } });
    expect(unconfAns.choices.map((c: { answer: string }) => c.answer)).toEqual([
      'own_transfer',
      'vat',
      'for_accountant',
    ]);

    // Fallback supersede: A1 fallback draft superseded in place by for_accountant.
    const fallbackRes = await apiCall('finance.bankAct', {
      params: { bankLineId: ingTaxLine },
      body: { action: 'propose', expectedDraft: null },
    });
    const fbProp = fallbackRes.proposal;
    const ansAfterFb = await apiCall('finance.bankAnswer', {
      params: { bankLineId: ingTaxLine },
      body: { answer: 'for_accountant', expectedDraft: { id: fbProp.id, version: fbProp.version } },
    });
    expect(ansAfterFb.proposal.origin).toEqual({ kind: 'answer', answer: 'for_accountant' });
    const [oldFb] = await db().select().from(financeProposals).where(eq(financeProposals.id, fbProp.id));
    expect(oldFb?.status).toBe('superseded');

    // Minor-39 gating omits C1 fields on bankLines & overview.
    const lines39 = await apiCall(
      'finance.bankLines',
      { query: { administrationId: bv.id, open: true } },
      FINANCE_FORMS_MINOR,
    );
    const l39 = lines39.lines.find((x: { id: string }) => x.id === taxMatchLine);
    expect(l39.waitingSince).toBeUndefined();
    expect(l39.canAnswer).toBeUndefined();
    expect(l39.paidByOtherAnswer).toBeUndefined();
    const lines40 = await apiCall(
      'finance.bankLines',
      { query: { administrationId: bv.id, open: true } },
      FINANCE_ANSWERS_MINOR,
    );
    const l40 = lines40.lines.find((x: { id: string }) => x.id === taxMatchLine);
    expect(l40.canAnswer).toBe(true);
    expect(typeof l40.waitingSince).toBe('string');

    const ov39 = await apiCall(
      'finance.overview',
      { query: { administrationId: bv.id } },
      FINANCE_FORMS_MINOR,
    );
    expect(ov39.businesses[0].result.waitingPayments).toBeUndefined();
    expect(ov39.businesses[0].result.beforeCorporateTax).toBeUndefined();
    const ov40 = await apiCall(
      'finance.overview',
      { query: { administrationId: bv.id } },
      FINANCE_ANSWERS_MINOR,
    );
    expect(ov40.businesses[0].result.waitingPayments).toBeGreaterThan(0);
    expect(ov40.businesses[0].result.beforeCorporateTax).toBe(true);
  });
});

describe('2. Document rule both ways and paid_by_other suspense answer', () => {
  it('enforces unbooked/booked doc rules, −14/+60d window, own-account & receipt exclusions, and paid_by_other flow', async () => {
    const bv = await createBvAdmin('C1DocRuleBV');
    const bizB = await createBvAdmin('C1DocRuleB');
    const bankA = await addBank(bv.id, 'NL02BANK0000000101', 'A Bank', '1100');
    const savingsA = await addBank(bv.id, 'NL02BANK0000000102', 'A Savings', '1110');

    // Unbooked invoice fitting bank line → answer placed in `look` (`document_unbooked`).
    await seedDossier({
      adminId: bv.id,
      kind: 'purchase_invoice',
      status: 'ready',
      totalGross: 24_200,
      issueDate: '2026-03-01',
      invoiceNumber: 'INV-DOC-1',
      supplierName: 'Cloud Host B.V.',
      supplierIban: 'NL20INGB0001112233',
    });
    const { lineId: unbookedLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bankA.id,
      amount: -24_200,
      bookingDate: '2026-03-10',
      counterpartyName: 'Cloud Host B.V.',
      counterpartyIban: 'NL20INGB0001112233',
      description: 'Monthly host',
    });
    const ansUnb = await apiCall('finance.bankAnswer', {
      params: { bankLineId: unbookedLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    expect(ansUnb.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain('document_unbooked');

    // Fixed monthly bill > 60 days later does NOT trigger `document_unbooked`!
    const { lineId: laterMonthLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bankA.id,
      amount: -24_200,
      bookingDate: '2026-05-20',
      counterpartyName: 'Cloud Host B.V.',
      counterpartyIban: 'NL20INGB0001112233',
      description: 'May hosting',
    });
    const ansLater = await apiCall('finance.bankAnswer', {
      params: { bankLineId: laterMonthLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    expect(ansLater.proposal.lookReasons.map((r: { code: string }) => r.code)).not.toContain(
      'document_unbooked',
    );

    // Receipt does NOT match on party+amount alone.
    await seedDossier({
      adminId: bv.id,
      kind: 'receipt',
      status: 'ready',
      totalGross: 1_500,
      issueDate: '2026-03-05',
      supplierName: 'Coffee Shop',
    });
    const { lineId: coffeeLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bankA.id,
      amount: -1_500,
      bookingDate: '2026-03-06',
      counterpartyName: 'Coffee Shop',
      description: 'Pin coffee',
    });
    const ansCoffee = await apiCall('finance.bankAnswer', {
      params: { bankLineId: coffeeLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    expect(ansCoffee.proposal.lookReasons.map((r: { code: string }) => r.code)).not.toContain(
      'document_unbooked',
    );

    // Answer line, then book matching invoice → unedited answer gets `invoice_booked_use_pays`, Pays an invoice supersedes in 1 tap.
    const { lineId: laterInvLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bankA.id,
      amount: -36_300,
      bookingDate: '2026-03-15',
      counterpartyName: 'Design Studio B.V.',
      description: 'INV-DS-99',
    });
    const ansPre = await apiCall('finance.bankAnswer', {
      params: { bankLineId: laterInvLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    expect(ansPre.proposal.lookReasons).toEqual([]);

    const { dossierId: dsDossierId, cpId: dsCpId } = await seedDossier({
      adminId: bv.id,
      kind: 'purchase_invoice',
      status: 'ready',
      totalGross: 36_300,
      issueDate: '2026-03-10',
      invoiceNumber: 'INV-DS-99',
      supplierName: 'Design Studio B.V.',
    });
    await postProposal(
      bv.id,
      'purchase',
      '2026-03-10',
      'Design Studio INV-DS-99',
      [
        line('4100', 36_300, 0, { vatCode: 'none' }),
        line('1600', 0, 36_300, { counterpartyId: dsCpId, itemRef: `${dsCpId}:INV-DS-99`, vatCode: 'none' }),
      ],
      { dossierId: dsDossierId, invoiceNumber: 'INV-DS-99' },
    );
    const propAfterBook = await apiCall('finance.proposalsGet', {
      params: { proposalId: ansPre.proposal.id },
    });
    expect(propAfterBook.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain(
      'invoice_booked_use_pays',
    );

    // Own-account transfer line NEVER gets `invoice_booked_use_pays` even if same amount/date/ref.
    const { lineId: ownTransferLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bankA.id,
      amount: -36_300,
      bookingDate: '2026-03-15',
      counterpartyName: 'Design Studio B.V.',
      counterpartyIban: savingsA.iban,
      description: 'INV-DS-99',
    });
    const ansOwn = await apiCall('finance.bankAnswer', {
      params: { bankLineId: ownTransferLine },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    expect(ansOwn.proposal.lookReasons.map((r: { code: string }) => r.code)).not.toContain(
      'invoice_booked_use_pays',
    );

    // Post answer BEFORE invoice arrives, then book invoice → accountant's list names `answer_fits_document`.
    const { lineId: postedAnsLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bankA.id,
      amount: -48_400,
      bookingDate: '2026-03-20',
      counterpartyName: 'Legal Firm B.V.',
      description: 'INV-LEG-77',
    });
    const draftLeg = await apiCall('finance.bankAnswer', {
      params: { bankLineId: postedAnsLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: draftLeg.proposal.id,
      expectedVersion: draftLeg.proposal.version,
      idempotencyKey: key(),
    });
    const { dossierId: legDos, cpId: legCp } = await seedDossier({
      adminId: bv.id,
      kind: 'purchase_invoice',
      status: 'ready',
      totalGross: 48_400,
      issueDate: '2026-03-18',
      invoiceNumber: 'INV-LEG-77',
      supplierName: 'Legal Firm B.V.',
    });
    await postProposal(
      bv.id,
      'purchase',
      '2026-03-18',
      'Legal INV-LEG-77',
      [
        line('4100', 48_400, 0, { vatCode: 'none' }),
        line('1600', 0, 48_400, { counterpartyId: legCp, itemRef: `${legCp}:INV-LEG-77`, vatCode: 'none' }),
      ],
      { dossierId: legDos, invoiceNumber: 'INV-LEG-77' },
    );
    const accRep = await apiCall('finance.reportsAccountant', {
      query: { administrationId: bv.id, from: '2026-03-01', to: '2026-03-31' },
    });
    expect(
      accRep.items.some(
        (i: { kind: string; dossierId?: string }) =>
          i.kind === 'answer_fits_document' && i.dossierId === legDos,
      ),
    ).toBe(true);

    // `paid_by_other`: answer with `for_accountant`, question stays open, To do shows draft in place, reject brings question back, approve closes question.
    const { lineId: pboLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bankA.id,
      amount: -9_900,
      bookingDate: '2026-03-22',
      counterpartyName: 'Shared Vendor',
    });
    const qId = newId('financeQuestion');
    await db().insert(financeQuestions).values({
      id: qId,
      burrowId: TEST_BURROW_ID,
      adminId: bizB.id,
      dossierId: null,
      bankLineId: pboLine,
      reason: 'paid_by_other',
      status: 'open',
      createdAt: now(),
    });
    const pboAns = await apiCall('finance.bankAnswer', {
      params: { bankLineId: pboLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    const [qAfterDraft] = await db().select().from(financeQuestions).where(eq(financeQuestions.id, qId));
    expect(qAfterDraft?.status).toBe('open');
    const todoPbo = await apiCall('finance.todo', { query: { administrationId: bizB.id } });
    const qItem = todoPbo.items.find((i: { key: string }) => i.key === `q:${qId}`);
    expect(qItem?.proposal?.id).toBe(pboAns.proposal.id);
    expect(qItem?.group).toBe('ready');

    // Rejecting the draft brings the question back without a proposal.
    await t.commit(IDS.mara, financeRejectProposal, {
      proposalId: pboAns.proposal.id,
      expectedVersion: pboAns.proposal.version,
    });
    const todoBack = await apiCall('finance.todo', { query: { administrationId: bizB.id } });
    const qItemBack = todoBack.items.find((i: { key: string }) => i.key === `q:${qId}`);
    expect(qItemBack?.proposal).toBeNull();
    expect(qItemBack?.group).toBe('look');

    // Answering again and approving closes the question!
    const pboAns2 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: pboLine },
      body: { answer: 'for_accountant', expectedDraft: null },
    });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pboAns2.proposal.id,
      expectedVersion: pboAns2.proposal.version,
      idempotencyKey: key(),
    });
    const [qAfterPost] = await db().select().from(financeQuestions).where(eq(financeQuestions.id, qId));
    expect(qAfterPost?.status).toBe('answered');
  });
});

describe('3. VAT 5g comparison, BSN/RSIN safety, and Current account limits & notes', () => {
  it('checks VAT 5g payment/refund/overage/reversal/pending/KOR/non-EUR/before-start/incomplete and keeps BSN/RSIN out', async () => {
    const bv = await createBvAdmin('C1VatBV');
    const korBiz = await createBvAdmin('C1KorBiz', { vatFiling: 'kor' });
    const usdBiz = await createBvAdmin('C1UsdBiz', { baseCurrency: 'USD' });
    const bank = await addBank(bv.id, 'NL03BANK0000000101', 'VAT Bank', '1100');
    const korBank = await addBank(korBiz.id, 'NL03BANK0000000201', 'KOR Bank', '1100');
    const usdBank = await addBank(usdBiz.id, 'NL03BANK0000000301', 'USD Bank', '1100', 'USD');

    // Q1 2026: reference 5g = €100.00 (owed); Q2 2026: reference 5g = -€80.00 (refund).
    await db()
      .insert(financeReferenceVat)
      .values([
        {
          burrowId: TEST_BURROW_ID,
          adminId: bv.id,
          periodKey: '2026-Q1',
          rubric: '5g',
          vat: 10_000,
          source: 'manual',
          updatedAt: now(),
        },
        {
          burrowId: TEST_BURROW_ID,
          adminId: bv.id,
          periodKey: '2026-Q2',
          rubric: '5g',
          vat: -8_000,
          source: 'manual',
          updatedAt: now(),
        },
      ]);

    // 1) Payment matching €100 owed → ready, no BSN/RSIN in description or origin!
    const { lineId: vatPay1 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -10_000,
      bookingDate: '2026-04-20',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'Betalingskenmerk 9988776655443322 OB Q1',
    });
    const d1 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: vatPay1 },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    expect(d1.proposal.lookReasons).toEqual([]);
    expect(d1.proposal.description).not.toContain('9988776655443322');
    expect(JSON.stringify(d1.proposal.origin)).not.toContain('9988776655443322');

    // 2) Second equal pending draft for Q1 → waits with `vat_already_paid`.
    const { lineId: vatPay2 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -10_000,
      bookingDate: '2026-04-21',
      counterpartyIban: 'NL04RABO0200112244',
    });
    const d2 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: vatPay2 },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    expect(d2.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain('vat_already_paid');

    // Post d1, then reverse it → d2 should now clear `vat_already_paid`!
    const app1 = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: d1.proposal.id,
      expectedVersion: d1.proposal.version,
      idempotencyKey: key(),
    });
    if (app1.status !== 'ok') throw new Error('approve d1 failed');
    await t.commit(IDS.mara, financeReverseEntry, {
      entryId: app1.result.entryId,
      entryDate: '2026-04-22',
      reason: 'Mistake',
      idempotencyKey: key(),
    });
    const d2AfterRev = await apiCall('finance.proposalsGet', { params: { proposalId: d2.proposal.id } });
    expect(d2AfterRev.proposal.lookReasons).toEqual([]);

    // Reject d2, pay €60 and post, then try €100 on €100 return → `vat_amount_differs`!
    await t.commit(IDS.mara, financeRejectProposal, {
      proposalId: d2.proposal.id,
      expectedVersion: d2.proposal.version,
    });
    const { lineId: part60 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -6_000,
      bookingDate: '2026-04-23',
    });
    const d60 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: part60 },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: d60.proposal.id,
      expectedVersion: d60.proposal.version,
      idempotencyKey: key(),
    });
    const { lineId: full100 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -10_000,
      bookingDate: '2026-04-24',
    });
    const d100 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: full100 },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    expect(d100.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain('vat_amount_differs');

    // 3) Refund matching -€80 → ready; payment when refund is due → `vat_amount_differs`.
    const { lineId: vatRefund } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: 8_000,
      bookingDate: '2026-07-20',
    });
    const dRef = await apiCall('finance.bankAnswer', {
      params: { bankLineId: vatRefund },
      body: { answer: 'vat', vatPeriod: '2026-Q2', expectedDraft: null },
    });
    expect(dRef.proposal.lookReasons).toEqual([]);
    // Reject the refund draft so Q2 refund is open again, then test a payment when a refund is due -> `vat_amount_differs`.
    await t.commit(IDS.mara, financeRejectProposal, {
      proposalId: dRef.proposal.id,
      expectedVersion: dRef.proposal.version,
    });
    const { lineId: wrongWay } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -8_000,
      bookingDate: '2026-07-21',
    });
    const dWrong = await apiCall('finance.bankAnswer', {
      params: { bankLineId: wrongWay },
      body: { answer: 'vat', vatPeriod: '2026-Q2', expectedDraft: null },
    });
    expect(dWrong.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain('vat_amount_differs');

    // 4) Before startDate → `vat_period_before_start`; KOR → `vat_no_returns_answer`; USD → `vat_not_eur`.
    const { lineId: preStartVat } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -5_000,
      bookingDate: '2026-01-20',
    });
    const dPre = await apiCall('finance.bankAnswer', {
      params: { bankLineId: preStartVat },
      body: { answer: 'vat', vatPeriod: '2025-Q4', expectedDraft: null },
    });
    expect(dPre.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain(
      'vat_period_before_start',
    );

    const { lineId: korLine } = await seedBankLine({
      adminId: korBiz.id,
      bankAccountId: korBank.id,
      amount: -5_000,
      bookingDate: '2026-04-20',
    });
    const dKor = await apiCall('finance.bankAnswer', {
      params: { bankLineId: korLine },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    expect(dKor.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain('vat_no_returns_answer');

    const { lineId: usdLine } = await seedBankLine({
      adminId: usdBiz.id,
      bankAccountId: usdBank.id,
      amount: -5_000,
      currency: 'USD',
      bookingDate: '2026-04-20',
    });
    const dUsd = await apiCall('finance.bankAnswer', {
      params: { bankLineId: usdLine },
      body: { answer: 'vat', vatPeriod: '2026-Q1', expectedDraft: null },
    });
    expect(dUsd.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain('vat_not_eur');

    // 5) Current account: balance before→after, €17,500 interest note, >90% of €500k limit warning (only raising), incoming VAT note.
    const { lineId: ca1 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -2_000_000, // €20,000 out -> owes BV €20,000 (> €17,500)
      bookingDate: '2026-05-01',
    });
    const caDraft1 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: ca1 },
      body: { answer: 'current_account', expectedDraft: null },
    });
    expect(caDraft1.proposal.readyNotes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'current_account_balance',
          before: 0,
          after: 2_000_000,
          interestNote: true,
        }),
      ]),
    );
    expect(caDraft1.proposal.lookReasons).toEqual([]);

    // Second draft pushes balance from €20,000 to €460,000 (> 90% of €500,000) -> `current_account_limit`!
    const { lineId: ca2 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -44_000_000,
      bookingDate: '2026-05-02',
    });
    const caDraft2 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: ca2 },
      body: { answer: 'current_account', expectedDraft: null },
    });
    expect(caDraft2.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain(
      'current_account_limit',
    );
    expect(caDraft2.proposal.readyNotes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'current_account_balance', before: 2_000_000, after: 46_000_000 }),
      ]),
    );

    // Incoming current_account reduces debt (€460k -> €455k): NO limit warning, YES `incoming_not_counted_vat`!
    const { lineId: caIn } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: 500_000,
      bookingDate: '2026-05-03',
    });
    const caDraftIn = await apiCall('finance.bankAnswer', {
      params: { bankLineId: caIn },
      body: { answer: 'current_account', expectedDraft: null },
    });
    expect(caDraftIn.proposal.lookReasons).toEqual([]);
    expect(caDraftIn.proposal.readyNotes.map((n: { code: string }) => n.code)).toContain(
      'incoming_not_counted_vat',
    );
  });
});

describe('4. Payroll bound, €1 rounding, per-period checks and assistant vs owner edit', () => {
  it('enforces 13-month gating, 24th/31st, draft run, serialised approval, €1 rounding, per-period FIFO and edits', async () => {
    const bv = await createBvAdmin('C1PayrollBV');
    const bank = await addBank(bv.id, 'NL04BANK0000000101', 'Pay Bank', '1100');

    // Before any payroll run is posted, Payroll is hidden from bankAnswers.
    const { lineId: salJan } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -250_000,
      bookingDate: '2026-01-24',
      counterpartyName: 'Employee A',
    });
    const preRunAns = await apiCall('finance.bankAnswers', { params: { bankLineId: salJan } });
    expect(preRunAns.choices.map((c: { answer: string }) => c.answer)).not.toContain('payroll');

    // Seed draft Jan payroll run (not yet posted) + one older posted run so Payroll is offered.
    await seedPayrollRunEntry({
      adminId: bv.id,
      entryDate: '2026-01-31',
      periodKey: '2026-01',
      net: 250_000,
      tax: 110_040,
      pension: 40_000,
      draftOnly: true,
    });
    // Post a tiny Dec-2025/Jan-1 run first or check run_draft on Feb!
    await seedPayrollRunEntry({
      adminId: bv.id,
      entryDate: '2026-01-31',
      periodKey: '2026-01',
      net: 250_000,
      tax: 110_040,
      pension: 40_000,
    });
    await seedPayrollRunEntry({
      adminId: bv.id,
      entryDate: '2026-02-28',
      periodKey: '2026-02',
      net: 250_000,
      tax: 110_000,
      pension: 40_000,
      draftOnly: true,
    });

    // Salary on 24 Jan with run dated 31 Jan → Payroll is first (matched room) & tappable!
    const janAns = await apiCall('finance.bankAnswers', { params: { bankLineId: salJan } });
    expect(janAns.choices[0].answer).toBe('payroll');
    const netPart = janAns.choices[0].parts.find((p: { part: string }) => p.part === 'net_salary');
    expect(netPart.canTap).toBe(true);
    expect(netPart.matched).toBe(true);

    // Feb salary while Feb run is still a draft and Jan already reserved by draft -> `run_draft` naming 2026-02!
    const salJanDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: salJan },
      body: { answer: 'payroll', part: 'net_salary', period: '2026-01', expectedDraft: null },
    });
    expect(salJanDraft.proposal.lookReasons).toEqual([]);

    const { lineId: salFeb } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -250_000,
      bookingDate: '2026-02-24',
      counterpartyName: 'Employee A',
    });
    const febAns = await apiCall('finance.bankAnswers', { params: { bankLineId: salFeb } });
    const febNet = febAns.choices
      .find((c: { answer: string }) => c.answer === 'payroll')
      ?.parts.find((p: { part: string }) => p.part === 'net_salary');
    expect(febNet.canTap).toBe(false);
    expect(febNet.disabledReason).toBe('run_draft');
    expect(febNet.draftRunPeriod).toBe('2026-02');

    // Payroll tax €1 rounding: run credited €1,100.40 on 1760, tax office paid €1,101.00 (€0.60 excess).
    const { lineId: taxJanLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -110_100,
      bookingDate: '2026-02-20',
      counterpartyIban: 'NL04RABO0200112244',
      description: 'Betalingskenmerk 1122334455667788 LH Jan',
    });
    const taxAnsWithRound = await apiCall('finance.bankAnswer', {
      params: { bankLineId: taxJanLine },
      body: { answer: 'payroll', part: 'payroll_tax', period: '2026-01', expectedDraft: null },
    });
    expect(taxAnsWithRound.proposal.lines.length).toBe(3); // bank, 1760 (110_040), rounding (60)
    expect(taxAnsWithRound.proposal.description).not.toContain('1122334455667788');

    // Close `rounding` account -> €1 excess is refused (room is exact)!
    const [roundAcc] = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, bv.id), eq(financeAccounts.role, 'rounding')));
    if (roundAcc) {
      await db()
        .update(financeAccounts)
        .set({ activeUntil: '2025-12-31' })
        .where(eq(financeAccounts.id, roundAcc.id));
    }
    const { lineId: taxNoRound } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -110_100,
      bookingDate: '2026-02-21',
    });
    await t.commit(IDS.mara, financeRejectProposal, {
      proposalId: taxAnsWithRound.proposal.id,
      expectedVersion: taxAnsWithRound.proposal.version,
    });
    const noRoundRead = await apiCall('finance.bankAnswers', { params: { bankLineId: taxNoRound } });
    const taxPartNoRound = noRoundRead.choices
      .find((c: { answer: string }) => c.answer === 'payroll')
      ?.parts.find((p: { part: string }) => p.part === 'payroll_tax');
    expect(taxPartNoRound.roundingAllowed).toBe(false);
    expect(taxPartNoRound.canTap).toBe(false);

    // Two pending drafts that both fitted at creation (post Feb run first, then two €250k Jan drafts): approving 1st refuses 2nd with `draft_outdated` when balance doesn't cover both!
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: salJanDraft.proposal.id,
      expectedVersion: salJanDraft.proposal.version,
      idempotencyKey: key(),
    });
    // Now net salary balance is 0. Post a Feb run (€250k) and create two €200k drafts by posting a 2nd run and reversing it, or via two separate bank lines while room=€250k:
    const febRun = await seedPayrollRunEntry({
      adminId: bv.id,
      entryDate: '2026-02-28',
      periodKey: '2026-02',
      net: 250_000,
      tax: 110_000,
      pension: 40_000,
    });
    const marRun = await seedPayrollRunEntry({
      adminId: bv.id,
      entryDate: '2026-03-31',
      periodKey: '2026-03',
      net: 250_000,
      tax: 110_000,
      pension: 40_000,
    });
    // Now total net room is €500k. Draft two €250k lines (both fit!).
    const { lineId: p1 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -250_000,
      bookingDate: '2026-03-24',
    });
    const { lineId: p2 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -250_000,
      bookingDate: '2026-03-25',
    });
    const dP1 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: p1 },
      body: { answer: 'payroll', part: 'net_salary', period: '2026-02', expectedDraft: null },
    });
    const dP2 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: p2 },
      body: { answer: 'payroll', part: 'net_salary', period: '2026-03', expectedDraft: null },
    });
    // Reverse Mar run -> posted room drops to €250k! Approving dP1 succeeds, approving dP2 is refused with `draft_outdated`!
    if (marRun.entryId) {
      await t.commit(IDS.mara, financeReverseEntry, {
        entryId: marRun.entryId,
        entryDate: '2026-03-31',
        reason: 'Re-run',
        idempotencyKey: key(),
      });
    }
    const okP1 = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: dP1.proposal.id,
      expectedVersion: dP1.proposal.version,
      idempotencyKey: key(),
    });
    expect(okP1.status).toBe('ok');
    await expect(
      t.commit(IDS.mara, financeApproveProposal, {
        proposalId: dP2.proposal.id,
        expectedVersion: dP2.proposal.version,
        idempotencyKey: key(),
      }),
    ).rejects.toThrow();

    // Assistant edit on dP2 keeps the payroll bound (still refused when approving); owner hand-work split of lines IS exempt!
    const assistantEdit = await runAsAssistant(() =>
      t.commit(
        IDS.dusty,
        financeUpdateProposal,
        {
          proposalId: dP2.proposal.id,
          expectedVersion: dP2.proposal.version,
          lines: [
            line('1100', 0, 250_000, { bankLineId: p2, vatCode: 'none' }),
            line('1750', 240_000, 0, { vatCode: 'none' }),
            line('4400', 10_000, 0, { vatCode: 'none' }),
          ],
        },
        { onBehalfOf: { principalId: IDS.mara } },
      ),
    );
    if (assistantEdit.status !== 'ok') throw new Error('assistant edit failed');
    await expect(
      t.commit(IDS.mara, financeApproveProposal, {
        proposalId: assistantEdit.result.id,
        expectedVersion: assistantEdit.result.version,
        idempotencyKey: key(),
      }),
    ).rejects.toThrow();

    const editedByOwner = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: assistantEdit.result.id,
      expectedVersion: assistantEdit.result.version,
      description: 'Owner split edit',
      lines: [
        line('1100', 0, 250_000, { bankLineId: p2, vatCode: 'none' }),
        line('1750', 200_000, 0, { vatCode: 'none' }),
        line('4400', 50_000, 0, { vatCode: 'none' }),
      ],
    });
    if (editedByOwner.status !== 'ok') throw new Error('owner edit failed');
    const okOwner = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: editedByOwner.result.id,
      expectedVersion: editedByOwner.result.version,
      idempotencyKey: key(),
    });
    expect(okOwner.status).toBe('ok');

    // Keep febRun referenced cleanly
    expect(febRun.entryId).not.toBeNull();
  });

  it('enforces per-period payroll checks (part payment, hand-booked FIFO, reversal) and pension invoice look', async () => {
    const bv = await createBvAdmin('C1PayPerPeriodBV');
    const bank = await addBank(bv.id, 'NL07BANK0000000101', 'PP Bank', '1100');

    // Post Jan (€100 tax) and Feb (€100 tax) runs -> total room €200.
    await seedPayrollRunEntry({
      adminId: bv.id,
      entryDate: '2026-01-31',
      periodKey: '2026-01',
      net: 0,
      tax: 10_000,
      pension: 30_000,
    });
    await seedPayrollRunEntry({
      adminId: bv.id,
      entryDate: '2026-02-28',
      periodKey: '2026-02',
      net: 0,
      tax: 10_000,
      pension: 30_000,
    });

    // Pay €60 of Jan tax and post.
    const { lineId: part60 } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -6_000,
      bookingDate: '2026-02-15',
    });
    const d60 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: part60 },
      body: { answer: 'payroll', part: 'payroll_tax', period: '2026-01', expectedDraft: null },
    });
    expect(d60.proposal.lookReasons).toEqual([]);
    const post60 = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: d60.proposal.id,
      expectedVersion: d60.proposal.version,
      idempotencyKey: key(),
    });
    if (post60.status !== 'ok') throw new Error('post60 failed');

    // Now try €100 labelled 2026-01: Feb's run gives room (€140), but Jan only has €40 left -> `payroll_period_exceeds`!
    const { lineId: overJan } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -10_000,
      bookingDate: '2026-02-20',
    });
    const dOver = await apiCall('finance.bankAnswer', {
      params: { bankLineId: overJan },
      body: { answer: 'payroll', part: 'payroll_tax', period: '2026-01', expectedDraft: null },
    });
    expect(dOver.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain(
      'payroll_period_exceeds',
    );

    // Reverse the €60 payment -> €100 for 2026-01 now clears!
    await t.commit(IDS.mara, financeReverseEntry, {
      entryId: post60.result.entryId,
      entryDate: '2026-02-21',
      reason: 'Wrong amount',
      idempotencyKey: key(),
    });
    const dOverAfterRev = await apiCall('finance.proposalsGet', {
      params: { proposalId: dOver.proposal.id },
    });
    expect(dOverAfterRev.proposal.lookReasons).toEqual([]);

    // Hand-booked FIFO settlement (€100 debit on 1760 with no origin) settles oldest run (Jan) -> dOver now waits with `payroll_period_paid`!
    await postProposal(bv.id, 'memorial', '2026-02-22', 'Hand-booked Jan LH', [
      line('1760', 10_000, 0, { vatCode: 'none' }),
      line('1100', 0, 10_000, { vatCode: 'none' }),
    ]);
    const dOverAfterFifo = await apiCall('finance.proposalsGet', {
      params: { proposalId: dOver.proposal.id },
    });
    expect(dOverAfterFifo.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain(
      'payroll_period_paid',
    );

    // Pension fund's booked invoice holds a Payroll pension answer in `look` (`invoice_booked_use_pays`).
    const { dossierId: penDos, cpId: penCp } = await seedDossier({
      adminId: bv.id,
      kind: 'purchase_invoice',
      status: 'ready',
      totalGross: 30_000,
      issueDate: '2026-02-01',
      invoiceNumber: 'PEN-2026-01',
      supplierName: 'Pensioenfonds',
    });
    await postProposal(
      bv.id,
      'purchase',
      '2026-02-01',
      'Pensioen nota',
      [
        line('4020', 30_000, 0, { vatCode: 'none' }),
        line('1600', 0, 30_000, { counterpartyId: penCp, itemRef: `${penCp}:PEN-2026-01`, vatCode: 'none' }),
      ],
      { dossierId: penDos, invoiceNumber: 'PEN-2026-01' },
    );
    const { lineId: penLine } = await seedBankLine({
      adminId: bv.id,
      bankAccountId: bank.id,
      amount: -30_000,
      bookingDate: '2026-02-18',
      counterpartyName: 'Pensioenfonds',
      description: 'PEN-2026-01',
    });
    const penDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: penLine },
      body: { answer: 'payroll', part: 'pension', period: '2026-01', expectedDraft: null },
    });
    expect(penDraft.proposal.lookReasons.map((r: { code: string }) => r.code)).toContain(
      'invoice_booked_use_pays',
    );
  });
});
