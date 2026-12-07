/**
 * Whombat Finance release B integration tests (legal form, VAT filing, roles, own transfers):
 * - Legal form & VAT filing confirmation, free-text legalForm rule, DATED_FIELDS (`vatFiling`), unconfirmed VAT drafts
 *   holding with `vat_unconfirmed` (including a business whose only To do item is a held document draft showing the strip).
 * - `kor` / `exempt` / `unity` / `mixed` / `vatCashScheme` rules across draft `look`, Overview (minor 38 vs 39), VAT CSV,
 *   assistant `finance_report`, and `learnDefaults`.
 * - New roles (`transit`, `vat_settlement`, `vpb_payable`), template stripping per form, VAT-return asset role guard,
 *   amended closed-month rule, left-behind balances, skipped roles, answers following chart, assistant card facts & stale
 *   check, and the release gate (`NewerAutomationsGate`).
 * - Own transfers: owner-only `finance.bankAnswer` (no assistant MCP tool), `expectedDraft`, superseding unedited
 *   `fallback`, other-business IBAN refusal, `ignoredAt`, and "already booked through its other leg" both ways.
 * - Previous runtime (minor 38) on a seeded copy with B's roles: reads as none, preserves on saves, refuses replacement
 *   or type change, and drafts/approves bookings cleanly.
 * Needs Postgres: exercises administrations, accounts, proposals, entries, bank lines, approvals, and runtime releases.
 */
import { randomBytes } from 'node:crypto';
import {
  api,
  type FinanceAdministrationInput,
  type InvoiceFields,
  MCP_TOOLS,
  newId,
  type ProposalLine,
  type VatCode,
} from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_FORMS_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import {
  FINANCE_ROLES_SCHEMA,
  knownRelease,
  NewerAutomationsGate,
  recordRuntimeRelease,
  releaseSchema,
} from '../automations/release-gate';
import { decideApproval } from '../commands/approvals';
import { sendMessage } from '../commands/messages';
import {
  approvals,
  accounts as authAccounts,
  dispatches,
  financeAccounts,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
  financeReferenceVat,
  principals,
  runtimeReleases,
} from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { runApiHandler } from '../managed/dispatcher';
import { callTool } from '../mcp/server';
import { ROUTES } from '../routes/index';
import { dispatchScopeOf, runInDispatchScope } from '../runtime/dispatch-scope';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import { financeDraftDossiers } from './booking/dossiers';
import {
  financeApproveProposal,
  financeBankAct,
  financeBankAnswer,
  financeCreateProposal,
  financeUpdateProposal,
} from './commands/booking';
import { financeClosePeriod } from './commands/periods';
import { financeSetEnabled, financeUpsertAccounts } from './commands/settings';
import { normalizeCounterpartyName } from './counterparties';
import { financeCsv } from './reports/csv';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const now = () => new Date();
const key = () => `k_${randomBytes(8).toString('hex')}`;
const BURROW = 'burrow-hq';
/** A card line saying one draft answer no longer fits, in either of the box's languages. */
const freedOne = (l: string) =>
  ['en', 'nl'].some((locale) => l === tServer(locale, 'finance.card.freedAnswers', { count: 1 }));
let ownerAccount: typeof authAccounts.$inferSelect;

type FinanceEndpointId = (typeof api.finance)[keyof typeof api.finance]['id'];

function endpointById(id: FinanceEndpointId) {
  const ep = Object.values(api.finance).find((e) => e.id === id);
  if (!ep) throw new Error(`missing endpoint ${id}`);
  return ep;
}

const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

// biome-ignore lint/suspicious/noExplicitAny: integration test calls multiple typed endpoints dynamically
async function apiCall<R = any>(
  id: FinanceEndpointId,
  input: {
    params?: Record<string, string>;
    query?: Record<string, unknown>;
    body?: unknown;
  },
  protocolMinor = FINANCE_FORMS_MINOR,
): Promise<R> {
  const def = routeById.get(id);
  if (!def) throw new Error(`missing route ${id}`);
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
    text: 'Help with Finance',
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
    country: 'NL',
    registrationId: null,
    vatId: 'NL000099998B57',
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    startDate: '2027-01-01',
    vatPeriod: 'quarter' as const,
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

async function addBank(adminId: string, iban: string, name: string, accountCode: string) {
  const res = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: adminId },
    body: { iban, name, currency: 'EUR', accountCode },
  });
  return res.bankAccount as { id: string; iban: string; accountCode: string };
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
      originalName: `stmt-${seq}.xml`,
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
      statementRef: `S-${seq}`,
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

async function seedDossier(opts: {
  adminId: string;
  counterpartyId: string;
  issueDate: string;
  invoiceNumber: string;
  net: number;
  vat: number;
  vatRate: string | null;
  vatCode?: ProposalLine['vatCode'];
  kind?: 'purchase_invoice' | 'sales_invoice';
}) {
  const id = newId('financeDossier');
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    currency: 'EUR',
    issueDate: opts.issueDate,
    invoiceNumber: opts.invoiceNumber,
    supplier: { ...emptyInvoiceFields().supplier, name: 'Acme Supplies B.V.' },
    totalNet: opts.net,
    totalVat: opts.vat,
    totalGross: opts.net + opts.vat,
    amountDue: opts.net + opts.vat,
    vat:
      opts.vatRate !== null
        ? [{ rate: opts.vatRate, base: opts.net, vat: opts.vat, vatCode: opts.vatCode ?? 'nl_high' }]
        : [],
  };
  await db()
    .insert(financeDossiers)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      kind: opts.kind ?? 'purchase_invoice',
      status: 'ready',
      version: 1,
      fields,
      counterpartyId: opts.counterpartyId,
      checks: [{ id: 'sums', ok: true, fields: [] }],
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function seedParty(adminId: string, name: string, accountCode = '4100', vatCode: VatCode = 'nl_high') {
  const id = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: normalizeCounterpartyName(name),
      country: 'NL',
      ibans: [],
      defaultAccountCode: { [adminId]: accountCode },
      defaultVatCode: { [adminId]: vatCode },
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function versionOf(adminId: string): Promise<number> {
  const [row] = await db()
    .select({ version: financeAdministrations.version })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, adminId));
  if (!row) throw new Error(`missing admin ${adminId}`);
  return row.version;
}

async function accountsOf(adminId: string) {
  return db().select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId));
}

beforeAll(async () => {
  const [mara] = await db()
    .select({ accountId: principals.accountId })
    .from(principals)
    .where(eq(principals.id, IDS.mara));
  if (!mara?.accountId) throw new Error('missing mara principal');
  const [acc] = await db().select().from(authAccounts).where(eq(authAccounts.id, mara.accountId));
  if (!acc) throw new Error('missing mara account');
  ownerAccount = acc;
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
});

describe('1. Legal form, VAT filing, free-text legalForm, and assistant settings', () => {
  it('omits B fields below minor 39, follows the free-text legalForm rule, and updates via assistant with stale check', async () => {
    // Older app (minor 38) creates a business without formKind / vatFiling.
    const createdPre = await apiCall(
      'finance.administrationsCreate',
      { body: adminBody('LegacyBiz') },
      FINANCE_FORMS_MINOR - 1,
    );
    expect(createdPre.administration.formKind).toBeUndefined();
    expect(createdPre.administration.vatFiling).toBeUndefined();
    const legacyId = createdPre.administration.id as string;

    // Minor 39 reads null for both, and untouched 'B.V.' takes 'Eenmanszaak' on formKind: 'eenmanszaak'.
    const got39 = await apiCall('finance.administrationsGet', { params: { administrationId: legacyId } });
    expect(got39.administration.formKind).toBeNull();
    expect(got39.administration.vatFiling).toBeNull();

    const toEz = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: legacyId },
      body: {
        expectedVersion: got39.administration.version,
        changes: { formKind: 'eenmanszaak', vatFiling: 'returns' },
      },
    });
    expect(toEz.administration.formKind).toBe('eenmanszaak');
    expect(toEz.administration.legalForm).toBe('Eenmanszaak');

    // Untouched 'Eenmanszaak' clears to null for 'other', whereas a typed 'V.O.F.' stays.
    const vof = await apiCall('finance.administrationsCreate', {
      body: adminBody('VofBiz', { legalForm: 'V.O.F.', formKind: null, vatFiling: null }),
    });
    const vofUpdated = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: vof.administration.id },
      body: {
        expectedVersion: vof.administration.version,
        changes: { formKind: 'other', vatFiling: 'returns' },
      },
    });
    expect(vofUpdated.administration.legalForm).toBe('V.O.F.');

    const cleared = await apiCall('finance.administrationsCreate', {
      body: adminBody('ClearFormBiz', { legalForm: 'B.V.', formKind: null, vatFiling: null }),
    });
    const clearedUpdated = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: cleared.administration.id },
      body: {
        expectedVersion: cleared.administration.version,
        changes: { formKind: 'other', vatFiling: 'returns' },
      },
    });
    expect(clearedUpdated.administration.legalForm).toBeNull();

    // Assistant add_administration sets formKind/vatFiling, picks template, and names template on card.
    const auth = await ownerTurn();
    const addedAsk = await callTool(t.services, auth, 'finance_settings', {
      setting: {
        change: 'add_administration',
        administration: {
          name: 'DustyBV',
          legalName: 'Dusty B.V.',
          legalForm: 'B.V.',
          formKind: 'bv',
          vatFiling: 'returns',
          startDate: '2027-01-01',
          vatPeriod: 'quarter',
          officialFiler: 'accountant',
        },
      },
    });
    expect(addedAsk.isError, JSON.stringify(addedAsk)).not.toBe(true);
    const addCardId = (addedAsk.structuredContent as { approvalId: string }).approvalId;
    const [addCard] = await db().select().from(approvals).where(eq(approvals.id, addCardId));
    if (!addCard) throw new Error('missing addCard');
    expect(addCard.whatHappens?.some((l) => /small-business/i.test(l))).toBe(true);
    const addDecided = await t.commit(IDS.mara, decideApproval, {
      number: addCard.number,
      decision: 'approve',
    });
    expect(addDecided.status).toBe('ok');
    await t.services.background.settle();

    const [dustyRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.name, 'DustyBV'));
    if (!dustyRow) throw new Error('missing DustyBV');
    expect(dustyRow.formKind).toBe('bv');
    expect(dustyRow.vatFiling).toBe('returns');

    // Assistant update_administration counts freedAnswerDrafts in facts and goes stale if another draft appears.
    const dustyBank = await addBank(dustyRow.id, 'NL02ABNA0123456701', 'Main', '1100');
    const bl1 = await seedBankLine({
      adminId: dustyRow.id,
      bankAccountId: dustyBank.id,
      amount: -5000,
      bookingDate: '2027-02-01',
      description: 'VPB 1',
    });
    const vpbDraft1 = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: dustyRow.id,
      bankLineId: bl1,
      kind: 'bank',
      entryDate: '2027-02-01',
      description: 'VPB payment',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1100', 0, 5000, { bankLineId: bl1, vatCode: 'none' }),
        line('1800', 5000, 0, { vatCode: 'none' }),
      ],
    });
    expect(vpbDraft1.status).toBe('ok');
    if (vpbDraft1.status === 'ok') {
      await db()
        .update(financeProposals)
        .set({
          origin: { kind: 'answer', answer: 'vpb', fiscalYear: { from: '2026-01-01', to: '2026-12-31' } },
        })
        .where(eq(financeProposals.id, vpbDraft1.result.id));
    }

    const updAsk = await callTool(t.services, auth, 'finance_settings', {
      setting: {
        change: 'update_administration',
        administrationId: dustyRow.id,
        expectedVersion: await versionOf(dustyRow.id),
        changes: { formKind: 'eenmanszaak' },
      },
    });
    expect(updAsk.isError, JSON.stringify(updAsk)).not.toBe(true);
    const updCardId = (updAsk.structuredContent as { approvalId: string }).approvalId;
    const [updCard] = await db().select().from(approvals).where(eq(approvals.id, updCardId));
    if (!updCard) throw new Error('missing updCard');
    expect(updCard.whatHappens?.some(freedOne)).toBe(true);

    // Another answer draft appears before the owner says yes -> card is stale.
    const bl2 = await seedBankLine({
      adminId: dustyRow.id,
      bankAccountId: dustyBank.id,
      amount: -4000,
      bookingDate: '2027-02-02',
      description: 'VPB 2',
    });
    const vpbDraft2 = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: dustyRow.id,
      bankLineId: bl2,
      kind: 'bank',
      entryDate: '2027-02-02',
      description: 'VPB payment 2',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1100', 0, 4000, { bankLineId: bl2, vatCode: 'none' }),
        line('1800', 4000, 0, { vatCode: 'none' }),
      ],
    });
    if (vpbDraft2.status === 'ok') {
      await db()
        .update(financeProposals)
        .set({
          origin: { kind: 'answer', answer: 'vpb', fiscalYear: { from: '2026-01-01', to: '2026-12-31' } },
        })
        .where(eq(financeProposals.id, vpbDraft2.result.id));
    }

    const staleApprove = await t.commit(IDS.mara, decideApproval, {
      number: updCard.number,
      decision: 'approve',
    });
    expect(staleApprove.status).toBe('ok');
    await t.services.background.settle();
    // Stale refusal leaves formKind unchanged as 'bv'.
    const [afterStale] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, dustyRow.id));
    expect(afterStale?.formKind).toBe('bv');
  });
});

describe('2. vatFiling rules: unconfirmed strip, KOR/exempt/unity/cash-scheme, DATED_FIELDS, CSV, Overview, learnDefaults', () => {
  it('holds VAT drafts when vatFiling is null, shows strip when only held doc draft exists, and releases after confirmation', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('UnconfBiz', { formKind: null, vatFiling: null }),
    });
    const adminId = biz.administration.id as string;
    const partyId = await seedParty(adminId, 'Supplier Unconf');
    const dossierId = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2027-02-10',
      invoiceNumber: 'INV-UNCONF-1',
      net: 10000,
      vat: 2100,
      vatRate: '21',
    });
    await t.commit(IDS.mara, financeDraftDossiers, { dossierIds: [dossierId] });

    // Business has ONLY a held document draft -> To do puts it in look with vat_unconfirmed AND shows the strip!
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
    expect(todo.counts.ready).toBe(0);
    expect(todo.counts.look).toBe(1);
    const draftItem = todo.items.find((i: { kind: string }) => i.kind === 'draft');
    expect(draftItem?.proposal?.lookReasons).toEqual([{ code: 'vat_unconfirmed' }]);
    expect(todo.strips).toEqual([
      expect.objectContaining({ administrationId: adminId, needsForm: true, vatHeldCount: 1 }),
    ]);

    // Book all skips it with needs_look; confirming vatFiling = returns moves it back to ready!
    const prop = draftItem.proposal as { id: string; version: number };
    await expect(
      apiCall('finance.proposalsApprove', {
        params: { proposalId: prop.id },
        body: { expectedVersion: prop.version, idempotencyKey: key(), bookAll: { pressId: 'press_vat_1' } },
      }),
    ).rejects.toMatchObject({ code: 'conflict', extra: { details: { code: 'needs_look' } } });

    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: { expectedVersion: await versionOf(adminId), changes: { formKind: 'bv', vatFiling: 'returns' } },
    });
    const todoAfter = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
    expect(todoAfter.counts.ready).toBe(1);
    expect(todoAfter.counts.look).toBe(0);
    // Confirming legal form assigns the template's standard accounts for BV roles automatically, so no roles strip waits.
    expect(todoAfter.strips).toEqual([]);
    const chartAfter = await accountsOf(adminId);
    expect(chartAfter.find((a) => a.code === '1800')?.role).toBe('vpb_payable');
    expect(chartAfter.find((a) => a.code === '0700')?.role).toBe('current_account');
  });

  it('applies KOR/exempt draft look rules for all 10 cases, Overview, VAT CSV, assistant report, DATED_FIELDS, and learnDefaults', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('KorBiz', { startDate: '2026-01-01', formKind: 'eenmanszaak', vatFiling: 'kor' }),
    });
    const adminId = biz.administration.id as string;
    await addBank(adminId, 'NL11ABNA0123456702', 'Main', '1100');

    const makeDraft = async (desc: string, lines: ProposalLine[], date = '2026-02-15') => {
      const res = await t.commit(IDS.mara, financeCreateProposal, {
        administrationId: adminId,
        kind: 'memorial',
        entryDate: date,
        description: desc,
        counterpartyId: null,
        invoiceNumber: null,
        lines,
      });
      if (res.status !== 'ok') throw new Error(`draft ${desc} failed`);
      return res.result.id;
    };

    // 6 cases that MUST pass (ready): none, nl_exempt, 0% purchase, payment, payroll draft, uncoded bank fee.
    const passIds = [
      await makeDraft('Pass none', [line('4100', 5000, 0, { vatCode: 'none' }), line('1600', 0, 5000)]),
      await makeDraft('Pass exempt', [
        line('4100', 5000, 0, { vatCode: 'nl_exempt' }),
        line('1600', 0, 5000),
      ]),
      await makeDraft('Pass 0% buy', [
        line('4100', 5000, 0, { vatCode: 'nl_zero', vatRate: '0' }),
        line('1600', 0, 5000),
      ]),
      await makeDraft('Pass payment', [line('1600', 5000, 0), line('1100', 0, 5000)]),
      await makeDraft('Pass payroll', [line('4000', 10000, 0), line('1750', 0, 10000)]),
      await makeDraft('Pass uncoded bank fee', [line('4610', 450, 0), line('1100', 0, 450)]),
    ];

    // 4 cases that MUST wait (look with vat_no_returns): 21% buy, eu_services buy, EU supply, sale with VAT.
    const waitIds = [
      await makeDraft('Wait 21% buy', [
        line('4100', 10000, 0, { vatCode: 'nl_high', vatRate: '21' }),
        line('1520', 2100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        line('1600', 0, 12100),
      ]),
      await makeDraft('Wait eu_services buy', [
        line('4100', 10000, 0, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        line('1520', 2100, 0, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        line('1530', 0, 2100, { vatCode: 'eu_services', vatRate: '21', vatBase: 10000 }),
        line('1600', 0, 10000),
      ]),
      await makeDraft('Wait EU supply', [
        line('1300', 10000, 0),
        line('8000', 0, 10000, { vatCode: 'eu_goods', vatRate: '0' }),
      ]),
      await makeDraft('Wait VAT sale', [
        line('1300', 12100, 0),
        line('8000', 0, 10000, { vatCode: 'nl_high', vatRate: '21' }),
        line('1510', 0, 2100, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
      ]),
    ];

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 50 } });
    const byProp = new Map<string, { group: string; lookReasons?: { code: string }[] }>(
      todo.items
        .filter((i: { proposal: unknown }) => i.proposal)
        .map((i: { group: string; proposal: { id: string; lookReasons?: { code: string }[] } }) => [
          i.proposal.id,
          { group: i.group, lookReasons: i.proposal.lookReasons },
        ]),
    );
    for (const id of passIds) {
      expect(byProp.get(id)?.group, id).toBe('ready');
    }
    for (const id of waitIds) {
      expect(byProp.get(id)?.group, id).toBe('look');
      expect(byProp.get(id)?.lookReasons, id).toContainEqual({ code: 'vat_no_returns', vatFiling: 'kor' });
    }

    // Overview returns vat: null for KOR (at both minor 38 and minor 39).
    const ov39 = await apiCall('finance.overview', { query: { administrationId: adminId } });
    expect(ov39.businesses[0]?.vat).toBeNull();
    const ov38 = await apiCall(
      'finance.overview',
      { query: { administrationId: adminId } },
      FINANCE_FORMS_MINOR - 1,
    );
    expect(ov38.businesses[0]?.vat).toBeNull();

    // VAT CSV keeps the 7-column header and carries vat filing row with note.
    const [korAdminRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!korAdminRow) throw new Error('missing korAdminRow');
    const csv = await financeCsv(db(), korAdminRow, { report: 'vat', period: '2026-Q1' }, '2026-03-31');
    const csvLines = csv.csv.split('\r\n');
    expect(csvLines[0]).toBe('rubric,base,vat,base whole euros,vat whole euros,lines,coverage');
    expect(csvLines.some((l) => l.startsWith('vat filing,kor,'))).toBe(true);

    // Assistant finance_report (vat) carries vatFiling & note.
    const auth = await ownerTurn();
    const rep = await callTool(t.services, auth, 'finance_report', {
      administrationId: adminId,
      report: 'vat',
      period: '2026-Q1',
    });
    expect(rep.isError, JSON.stringify(rep)).not.toBe(true);
    const repOut = rep.structuredContent as { vatFiling?: string | null; note?: string };
    expect(repOut.vatFiling).toBe('kor');
    expect(repOut.note).toContain('€20,000');

    // learnDefaults does NOT store 'none' when approving a KOR purchase booked gross with vatCode: 'none'.
    const partyId = await seedParty(adminId, 'Kor Supplier', '4100', 'nl_high');
    const dosId = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2026-02-20',
      invoiceNumber: 'INV-KOR-GROSS',
      net: 12100,
      vat: 0,
      vatRate: null,
    });
    const grossDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      dossierId: dosId,
      kind: 'purchase',
      entryDate: '2026-02-20',
      description: 'Gross KOR purchase',
      counterpartyId: partyId,
      invoiceNumber: 'INV-KOR-GROSS',
      lines: [
        line('4100', 12100, 0, { vatCode: 'none' }),
        line('1600', 0, 12100, { counterpartyId: partyId, itemRef: `${partyId}:INV-KOR-GROSS` }),
      ],
    });
    expect(grossDraft.status).toBe('ok');
    if (grossDraft.status === 'ok') {
      const approved = await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: grossDraft.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
      expect(approved.status).toBe('ok');
    }
    const [partyAfter] = await db()
      .select({ defaultVatCode: financeCounterparties.defaultVatCode })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, partyId));
    expect((partyAfter?.defaultVatCode as Record<string, string>)?.[adminId]).toBe('nl_high');

    // DATED_FIELDS: leaving KOR on 2026-04-01 holds February VAT draft (`vat_before_returns`), releases April draft,
    // and a later returns -> mixed edit keeps the 2026-04-01 boundary!
    const aprilDraft = await makeDraft(
      'April 21% buy',
      [
        line('4100', 10000, 0, { vatCode: 'nl_high', vatRate: '21' }),
        line('1520', 2100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        line('1600', 0, 12100),
      ],
      '2026-04-10',
    );
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'returns' },
        effectiveFrom: '2026-04-01',
      },
    });
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'mixed' },
        effectiveFrom: '2026-06-01',
      },
    });
    const afterLeave = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 50 } });
    const febItem = afterLeave.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === waitIds[0],
    );
    const aprItem = afterLeave.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === aprilDraft,
    );
    expect(febItem?.group).toBe('look');
    expect(febItem?.proposal?.lookReasons).toContainEqual({
      code: 'vat_before_returns',
      effectiveFrom: '2026-04-01',
    });
    expect(aprItem?.group).toBe('ready');

    // "It was always so": switching back to kor then leaving with effectiveFrom = startDate frees February draft!
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'kor' },
        effectiveFrom: '2026-01-01',
      },
    });
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: { vatFiling: 'returns' },
        effectiveFrom: '2026-01-01',
      },
    });
    const afterAlways = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 50 } });
    const febAfterAlways = afterAlways.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === waitIds[0],
    );
    expect(febAfterAlways?.group).toBe('ready');
  });

  it('handles unity (Overview share without due at 39+, vat: null below 39, VAT answer look) and vatCashScheme', async () => {
    const uBiz = await apiCall('finance.administrationsCreate', {
      body: adminBody('UnityBiz', { formKind: 'bv', vatFiling: 'unity' }),
    });
    const uId = uBiz.administration.id as string;
    const uBank = await addBank(uId, 'NL12ABNA0123456703', 'Main', '1100');

    // Overview: minor 39 gets vat without due; minor 38 gets vat: null!
    const ov39 = await apiCall('finance.overview', { query: { administrationId: uId } });
    expect(ov39.businesses[0]?.vat).toBeTruthy();
    expect(ov39.businesses[0]?.vat?.due).toBeUndefined();
    const ov38 = await apiCall(
      'finance.overview',
      { query: { administrationId: uId } },
      FINANCE_FORMS_MINOR - 1,
    );
    expect(ov38.businesses[0]?.vat).toBeNull();

    // VAT answer draft waits in look with vat_unity.
    const uLine = await seedBankLine({
      adminId: uId,
      bankAccountId: uBank.id,
      amount: -10000,
      bookingDate: '2027-04-20',
      description: 'BTW Q1',
    });
    const uDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: uId,
      bankLineId: uLine,
      kind: 'bank',
      entryDate: '2027-04-20',
      description: 'VAT payment',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1100', 0, 10000, { bankLineId: uLine, vatCode: 'none' }),
        line('1540', 10000, 0, { vatCode: 'none' }),
      ],
    });
    expect(uDraft.status).toBe('ok');
    if (uDraft.status === 'ok') {
      await db()
        .update(financeProposals)
        .set({ origin: { kind: 'answer', answer: 'vat', vatPeriod: '2027-Q1' } })
        .where(eq(financeProposals.id, uDraft.result.id));
    }
    const uTodo = await apiCall('finance.todo', { query: { administrationId: uId, limit: 20 } });
    expect(uTodo.items[0]?.group).toBe('look');
    expect(uTodo.items[0]?.proposal?.lookReasons).toContainEqual({ code: 'vat_unity' });

    // vatCashScheme: VAT answer waits in look with vat_cash_scheme until accountant's 5g exists.
    const cBiz = await apiCall('finance.administrationsCreate', {
      body: adminBody('CashSchemeBiz', { formKind: 'bv', vatFiling: 'returns', vatCashScheme: true }),
    });
    const cId = cBiz.administration.id as string;
    const cBank = await addBank(cId, 'NL13ABNA0123456704', 'Main', '1100');
    const cLine = await seedBankLine({
      adminId: cId,
      bankAccountId: cBank.id,
      amount: -10000,
      bookingDate: '2027-04-20',
      description: 'BTW Q1',
    });
    const cDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: cId,
      bankLineId: cLine,
      kind: 'bank',
      entryDate: '2027-04-20',
      description: 'VAT payment cash',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1100', 0, 10000, { bankLineId: cLine, vatCode: 'none' }),
        line('1540', 10000, 0, { vatCode: 'none' }),
      ],
    });
    if (cDraft.status === 'ok') {
      await db()
        .update(financeProposals)
        .set({ origin: { kind: 'answer', answer: 'vat', vatPeriod: '2027-Q1' } })
        .where(eq(financeProposals.id, cDraft.result.id));
    }
    const cTodo1 = await apiCall('finance.todo', { query: { administrationId: cId, limit: 20 } });
    expect(cTodo1.items[0]?.group).toBe('look');
    expect(cTodo1.items[0]?.proposal?.lookReasons).toContainEqual({ code: 'vat_cash_scheme' });

    // Once accountant's reference 5g is present matching the €100 payment, vat_cash_scheme clears.
    await db().insert(financeReferenceVat).values({
      burrowId: TEST_BURROW_ID,
      adminId: cId,
      periodKey: '2027-Q1',
      rubric: '5g',
      base: null,
      vat: 10000,
      source: 'manual',
      importId: null,
      updatedAt: now(),
    });
    const cTodo2 = await apiCall('finance.todo', { query: { administrationId: cId, limit: 20 } });
    expect(cTodo2.items[0]?.group).toBe('ready');
  });
});

describe('3. Roles, templates, VAT-return guard, amended closed-month rule, answers following chart, and release gate', () => {
  it('assigns BV roles, strips form-specific roles for eenmanszaak/unconfirmed, enforces type/form/VAT guard/closed-month/left-behind/skip', async () => {
    // BV template gives 1190 transit, 1540 vat_settlement, 1800 vpb_payable, 0700 current_account.
    const bv = await apiCall('finance.administrationsCreate', {
      body: adminBody('RolesBV', { formKind: 'bv', vatFiling: 'returns' }),
    });
    const bvId = bv.administration.id as string;
    const bvChart = await accountsOf(bvId);
    expect(bvChart.find((a) => a.code === '1190')?.role).toBe('transit');
    expect(bvChart.find((a) => a.code === '1540')?.role).toBe('vat_settlement');
    expect(bvChart.find((a) => a.code === '1800')?.role).toBe('vpb_payable');
    expect(bvChart.find((a) => a.code === '0700')?.role).toBe('current_account');

    // New eenmanszaak resolves nl_eenmanszaak on Apply template, leaving off BV accounts (1800, 0700).
    const ez = await apiCall('finance.administrationsCreate', {
      body: adminBody('RolesEz', { formKind: 'eenmanszaak', vatFiling: 'returns', chart: 'empty' }),
    });
    const ezId = ez.administration.id as string;
    await apiCall('finance.accountsApplyTemplate', {
      params: { administrationId: ezId },
      body: { expectedVersion: await versionOf(ezId), template: 'nl_small_business' },
    });
    const ezChart = await accountsOf(ezId);
    expect(ezChart.find((a) => a.code === '1190')?.role).toBe('transit');
    expect(ezChart.find((a) => a.code === '1540')?.role).toBe('vat_settlement');
    expect(ezChart.find((a) => a.code === '1800')).toBeUndefined();
    expect(ezChart.find((a) => a.code === '0700')).toBeUndefined();

    // Unconfirmed form strips form-specific roles and refuses explicit vpb_payable/current_account.
    const unconf = await apiCall('finance.administrationsCreate', {
      body: adminBody('UnconfRoles', { formKind: null, vatFiling: null }),
    });
    const unconfId = unconf.administration.id as string;
    const unconfChart = await accountsOf(unconfId);
    expect(unconfChart.find((a) => a.code === '1800')?.role).toBeNull();
    expect(unconfChart.find((a) => a.code === '0700')?.role).toBeNull();
    await expect(
      apiCall('finance.accountsUpsert', {
        params: { administrationId: unconfId },
        body: {
          expectedVersion: await versionOf(unconfId),
          accounts: [
            {
              code: '1800',
              name: 'Vennootschapsbelasting',
              type: 'liability',
              rgsCode: null,
              defaultVatCode: null,
              role: 'vpb_payable',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'form_unconfirmed' } } });

    // Type mismatch & form mismatch refused on BV / eenmanszaak.
    await expect(
      apiCall('finance.accountsUpsert', {
        params: { administrationId: bvId },
        body: {
          expectedVersion: await versionOf(bvId),
          accounts: [
            {
              code: '4901',
              name: 'Bad transit',
              type: 'expense',
              rgsCode: null,
              defaultVatCode: null,
              role: 'transit',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'role_account_type' } } });
    await expect(
      apiCall('finance.accountsUpsert', {
        params: { administrationId: ezId },
        body: {
          expectedVersion: await versionOf(ezId),
          accounts: [
            {
              code: '1800',
              name: 'VPB',
              type: 'liability',
              rgsCode: null,
              defaultVatCode: null,
              role: 'vpb_payable',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'role_not_for_form' } } });

    // VAT-return asset role guard: giving transit to an asset with posted VAT-coded line is refused (`vat_role_in_use`).
    const vatDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: bvId,
      kind: 'memorial',
      entryDate: '2027-02-05',
      description: 'Asset with VAT',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1400', 10000, 0, { vatCode: 'nl_high', vatRate: '21' }),
        line('1520', 2100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
        line('1100', 0, 12100),
      ],
    });
    expect(vatDraft.status).toBe('ok');
    if (vatDraft.status === 'ok') {
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: vatDraft.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
    }
    await expect(
      apiCall('finance.accountsUpsert', {
        params: { administrationId: bvId },
        body: {
          expectedVersion: await versionOf(bvId),
          accounts: [
            {
              code: '1190',
              name: 'Kruisposten',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
            {
              code: '1400',
              name: 'Vooruitbetaalde bedragen',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: 'transit',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'in_use', reason: 'vat_role_in_use' } } });

    // Amended closed-month rule: assigning transit from null to an asset booked in a closed month (without VAT) SUCCEEDS!
    // Also moving transit off 1190 with a balance reports leftBehindBalances!
    const janDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: bvId,
      kind: 'memorial',
      entryDate: '2027-01-15',
      description: 'Closed month asset move',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [line('1450', 7500, 0), line('1190', 2500, 0), line('1100', 0, 10000)],
    });
    if (janDraft.status === 'ok') {
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: janDraft.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
    }
    const closed = await t.commit(IDS.mara, financeClosePeriod, {
      administrationId: bvId,
      period: '2027-01',
    });
    expect(closed.status).toBe('ok');

    // Clear transit on 1190 (wait: 1190 is booked in closed Jan, so first move on a fresh business for clean closed-month
    // assignment from null on 1450; let's test assigning transit from null on 1450 on ezId where 1190 isn't booked!).
    const ezJan = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: ezId,
      kind: 'memorial',
      entryDate: '2027-01-15',
      description: 'Ez closed month',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [line('1450', 5000, 0), line('1100', 0, 5000)],
    });
    if (ezJan.status === 'ok') {
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: ezJan.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
    }
    await t.commit(IDS.mara, financeClosePeriod, { administrationId: ezId, period: '2027-01' });
    const movedClosed = await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '1190',
            name: 'Kruisposten',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '1450',
            name: 'Nog te ontvangen bedragen',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: 'transit',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    expect(movedClosed.accounts.find((a: { code: string }) => a.code === '1450')?.role).toBe('transit');

    // Moving transit off an account with a balance in open month names leftBehindBalances!
    const lbDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: ezId,
      kind: 'memorial',
      entryDate: '2027-02-10',
      description: 'Open balance on 1190',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [line('1450', 4000, 0), line('1100', 0, 4000)],
    });
    if (lbDraft.status === 'ok') {
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: lbDraft.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
    }
    // Wait: 1450 has closed-month entries so clearing it would hit closed month; test leftBehind on an open-month account 1191!
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: unconfId },
      body: {
        expectedVersion: await versionOf(unconfId),
        accounts: [
          {
            code: '1191',
            name: 'Nieuwe kruisposten',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    const uOpen = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: unconfId,
      kind: 'memorial',
      entryDate: '2027-02-10',
      description: 'Open transit balance',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [line('1190', 3300, 0), line('1100', 0, 3300)],
    });
    if (uOpen.status === 'ok') {
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: uOpen.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
    }
    const movedLb = await apiCall('finance.accountsUpsert', {
      params: { administrationId: unconfId },
      body: {
        expectedVersion: await versionOf(unconfId),
        accounts: [
          {
            code: '1190',
            name: 'Kruisposten',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '1191',
            name: 'Nieuwe kruisposten',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: 'transit',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    expect(movedLb.leftBehindBalances).toEqual([
      { role: 'transit', accountCode: '1190', accountName: 'Kruisposten', balance: 3300 },
    ]);

    // Pre-B eenmanszaak account 0700 keeping stored current_account can be renamed without refusal.
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0700',
            name: 'Rekening-courant directie',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    await db()
      .update(financeAccounts)
      .set({ role: 'current_account' })
      .where(and(eq(financeAccounts.adminId, ezId), eq(financeAccounts.code, '0700')));
    const acc0700 = (await accountsOf(ezId)).find((a) => a.code === '0700');
    if (!acc0700) throw new Error('missing 0700');
    const renamedOdd = await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0700',
            name: 'Oude RC',
            type: acc0700.type,
            rgsCode: null,
            defaultVatCode: null,
            role: 'current_account',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    expect(renamedOdd.accounts[0]?.name).toBe('Oude RC');
    expect(renamedOdd.accounts[0]?.role).toBe('current_account');

    // Skipped roles cleared on form change and when role is assigned.
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: unconfId },
      body: {
        expectedVersion: await versionOf(unconfId),
        changes: { formKind: 'bv', vatFiling: 'returns', skippedRoles: ['vpb_payable'] },
      },
    });
    const afterSkip = await apiCall('finance.administrationsGet', {
      params: { administrationId: unconfId },
    });
    expect(afterSkip.administration.skippedRoles).toEqual(['vpb_payable']);
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: unconfId },
      body: {
        expectedVersion: await versionOf(unconfId),
        accounts: [
          {
            code: '1800',
            name: 'Vennootschapsbelasting',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: 'vpb_payable',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    const afterSet = await apiCall('finance.administrationsGet', {
      params: { administrationId: unconfId },
    });
    expect(afterSet.administration.skippedRoles).toEqual([]);
  });

  it('answers follow the chart (transit move frees unedited own_transfer, keeps edited; 1760 close frees payroll; assistant card stale)', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('FollowChartBV', { formKind: 'bv', vatFiling: 'returns' }),
    });
    const adminId = biz.administration.id as string;
    const bank = await addBank(adminId, 'NL14ABNA0123456705', 'Main', '1100');

    // Add an extra asset 1191 and payroll fallback account 1760 (without wage_tax_payable role).
    const chart = await accountsOf(adminId);
    const wageTaxAcc = chart.find((a) => a.role === 'wage_tax_payable');
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        accounts: [
          {
            code: '1191',
            name: 'Kruisposten 2',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          ...(wageTaxAcc && wageTaxAcc.code !== '1760'
            ? [
                {
                  code: wageTaxAcc.code,
                  name: wageTaxAcc.name,
                  type: wageTaxAcc.type as 'liability',
                  rgsCode: null,
                  defaultVatCode: null,
                  role: null,
                  activeFrom: null,
                  activeUntil: null,
                },
              ]
            : []),
          {
            code: '1760',
            name: 'Te betalen loonheffing',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });

    // Two own_transfer drafts: one unedited, one edited by the owner.
    const l1 = await seedBankLine({
      adminId,
      bankAccountId: bank.id,
      amount: -2000,
      bookingDate: '2027-03-01',
      description: 'Transfer 1',
    });
    const l2 = await seedBankLine({
      adminId,
      bankAccountId: bank.id,
      amount: -3000,
      bookingDate: '2027-03-02',
      description: 'Transfer 2',
    });
    const a1 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: l1 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    const a2 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: l2 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    // Owner edits draft 2 -> edited = true, must stay!
    await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: a2.proposal.id,
      expectedVersion: a2.proposal.version,
      description: 'Edited transfer',
    });

    // Moving transit from 1190 -> 1191 supersedes draft 1 (freedAnswerDrafts: 1, l1 back to new) and keeps draft 2!
    const moved = await apiCall('finance.accountsUpsert', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        accounts: [
          {
            code: '1190',
            name: 'Kruisposten',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '1191',
            name: 'Kruisposten 2',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: 'transit',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    expect(moved.freedAnswerDrafts).toBe(1);
    const [l1After] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, l1));
    const [p1After] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, a1.proposal.id));
    const [p2After] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, a2.proposal.id));
    expect(l1After?.status).toBe('new');
    expect(l1After?.proposalId).toBeNull();
    expect(p1After?.status).toBe('superseded');
    expect(p2After?.status).toBe('draft');

    // Closing 1760 supersedes an unedited payroll_tax answer draft that resolved to 1760!
    const lPay = await seedBankLine({
      adminId,
      bankAccountId: bank.id,
      amount: -8000,
      bookingDate: '2027-03-10',
      description: 'Loonheffing',
    });
    const payDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      bankLineId: lPay,
      kind: 'bank',
      entryDate: '2027-03-10',
      description: 'Payroll tax',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1100', 0, 8000, { bankLineId: lPay, vatCode: 'none' }),
        line('1760', 8000, 0, { vatCode: 'none' }),
      ],
    });
    expect(payDraft.status).toBe('ok');
    if (payDraft.status === 'ok') {
      await db()
        .update(financeProposals)
        .set({
          origin: { kind: 'answer', answer: 'payroll', payroll: { part: 'payroll_tax', period: '2027-02' } },
        })
        .where(eq(financeProposals.id, payDraft.result.id));
    }
    const closed1760 = await apiCall('finance.accountsUpsert', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        accounts: [
          {
            code: '1760',
            name: 'Te betalen loonheffing',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: '2027-03-01',
          },
        ],
      },
    });
    expect(closed1760.freedAnswerDrafts).toBe(1);

    // Assistant upsert_accounts card includes leftBehindBalances & freedAnswerDrafts in whatHappens & facts,
    // and goes stale when another unfitting answer draft appears before approval!
    const lbPost = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      kind: 'memorial',
      entryDate: '2027-03-11',
      description: 'Transit balance before assistant move',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [line('1191', 4400, 0), line('1100', 0, 4400)],
    });
    if (lbPost.status === 'ok') {
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: lbPost.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
    }
    const lStale1 = await seedBankLine({
      adminId,
      bankAccountId: bank.id,
      amount: -900,
      bookingDate: '2027-03-11',
      description: 'Transfer before card',
    });
    await apiCall('finance.bankAnswer', {
      params: { bankLineId: lStale1 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    const auth = await ownerTurn();
    const [turnRow] = await db().select().from(dispatches).where(eq(dispatches.id, auth.dispatchId));
    if (!turnRow) throw new Error('missing turnRow');
    const accAsk = await runInDispatchScope(dispatchScopeOf(turnRow), async () =>
      t.commit(
        IDS.dusty,
        financeUpsertAccounts,
        {
          administrationId: adminId,
          expectedVersion: await versionOf(adminId),
          accounts: [
            {
              code: '1191',
              name: 'Kruisposten 2',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
            {
              code: '1190',
              name: 'Kruisposten',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: 'transit',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
        { onBehalfOf: { principalId: IDS.mara } },
      ),
    );
    expect(accAsk.status).toBe('pending_approval');
    const accCardId = accAsk.status === 'pending_approval' ? accAsk.approvalId : '';
    const [accCard] = await db().select().from(approvals).where(eq(approvals.id, accCardId));
    if (!accCard) throw new Error('missing accCard');
    expect(accCard.whatHappens?.some((l) => l.includes('1191') && /44/.test(l))).toBe(true);
    expect(accCard.whatHappens?.some(freedOne)).toBe(true);

    // Another own_transfer draft appears before owner approves -> card goes stale and 1191 keeps transit!
    const lStale2 = await seedBankLine({
      adminId,
      bankAccountId: bank.id,
      amount: -800,
      bookingDate: '2027-03-11',
      description: 'Transfer after card',
    });
    await apiCall('finance.bankAnswer', {
      params: { bankLineId: lStale2 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    await t.commit(IDS.mara, decideApproval, { number: accCard.number, decision: 'approve' });
    await t.services.background.settle();
    expect((await accountsOf(adminId)).find((a) => a.code === '1191')?.role).toBe('transit');

    // Unedited own_transfer draft is refused with draft_outdated at approval if transit changes directly underneath.
    const l3 = await seedBankLine({
      adminId,
      bankAccountId: bank.id,
      amount: -1500,
      bookingDate: '2027-03-12',
      description: 'Transfer 3',
    });
    const a3 = await apiCall('finance.bankAnswer', {
      params: { bankLineId: l3 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    await db()
      .update(financeAccounts)
      .set({ role: null })
      .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.code, '1191')));
    await expect(
      apiCall('finance.proposalsApprove', {
        params: { proposalId: a3.proposal.id },
        body: { expectedVersion: a3.proposal.version, idempotencyKey: key() },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'draft_outdated' } } });
  });

  it('respects the release gate when rollback release lacks 0075_finance_roles_marker', async () => {
    const prev = 'whombat-20261202.1';
    const b0 = 'whombat-20261203.1';
    const b = 'whombat-20261204.1';
    await db()
      .insert(runtimeReleases)
      .values([
        {
          releaseId: prev,
          version: '0.1.0',
          schema: '0074_finance_draft_origin',
          firstStartedAt: new Date('2026-12-02T06:00:00Z'),
        },
        {
          releaseId: b,
          version: '0.2.0',
          schema: FINANCE_ROLES_SCHEMA,
          firstStartedAt: new Date('2026-12-04T06:00:00Z'),
        },
      ])
      .onConflictDoNothing();
    const gateFor = (from: string) => {
      const g = new NewerAutomationsGate(
        { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: b },
        (id) => knownRelease(db(), id),
        (id) => releaseSchema(db(), id),
      );
      g.follow(() => ({
        state: 'Healthy',
        current: b,
        candidate: null,
        lastCheckedAt: null,
        deferredReason: null,
        failure: null,
        lastUpdate: { release: b, from, at: '2026-12-04T06:00:00Z' },
      }));
      return g;
    };
    const gated = gateFor(prev);
    expect(await gated.financeRolesReady()).toBe(false);

    const prevGate = t.services.newerAutomations;
    (t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = gated;
    try {
      // Creating a BV on a gated box adds accounts WITHOUT new B roles!
      const biz = await apiCall('finance.administrationsCreate', {
        body: adminBody('GatedBV', { formKind: 'bv', vatFiling: 'returns' }),
      });
      const adminId = biz.administration.id as string;
      const chart = await accountsOf(adminId);
      expect(chart.find((a) => a.code === '1190')?.role).toBeNull();
      expect(chart.find((a) => a.code === '1540')?.role).toBeNull();
      expect(chart.find((a) => a.code === '1800')?.role).toBeNull();
      expect(chart.find((a) => a.code === '0700')?.role).toBe('current_account');

      // Explicit upsert of a new B role is refused with not_built / roles_not_ready (owner and assistant)!
      await expect(
        apiCall('finance.accountsUpsert', {
          params: { administrationId: adminId },
          body: {
            expectedVersion: await versionOf(adminId),
            accounts: [
              {
                code: '1190',
                name: 'Kruisposten',
                type: 'asset',
                rgsCode: null,
                defaultVatCode: null,
                role: 'transit',
                activeFrom: null,
                activeUntil: null,
              },
            ],
          },
        }),
      ).rejects.toMatchObject({ extra: { details: { code: 'not_built', reason: 'roles_not_ready' } } });
      const gatedAuth = await ownerTurn();
      const [gatedTurn] = await db().select().from(dispatches).where(eq(dispatches.id, gatedAuth.dispatchId));
      if (!gatedTurn) throw new Error('missing gatedTurn');
      await expect(
        runInDispatchScope(dispatchScopeOf(gatedTurn), async () =>
          t.commit(
            IDS.dusty,
            financeUpsertAccounts,
            {
              administrationId: adminId,
              expectedVersion: await versionOf(adminId),
              accounts: [
                {
                  code: '1190',
                  name: 'Kruisposten',
                  type: 'asset',
                  rgsCode: null,
                  defaultVatCode: null,
                  role: 'transit',
                  activeFrom: null,
                  activeUntil: null,
                },
              ],
            },
            { onBehalfOf: { principalId: IDS.mara } },
          ),
        ),
      ).rejects.toMatchObject({ extra: { details: { code: 'not_built', reason: 'roles_not_ready' } } });

      // To do strip reports rolesReady: false while gated!
      const bank = await addBank(adminId, 'NL15ABNA0123456706', 'Main', '1100');
      await seedBankLine({
        adminId,
        bankAccountId: bank.id,
        amount: -1000,
        bookingDate: '2027-02-01',
        description: 'Gated line',
      });
      const todoGated = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
      expect(todoGated.strips[0]).toMatchObject({
        administrationId: adminId,
        needsForm: false,
        rolesReady: false,
      });
      expect(todoGated.strips[0]?.missingRoles).toEqual(
        expect.arrayContaining(['transit', 'vat_settlement', 'vpb_payable']),
      );

      // Once rollback release has B0's schema, gate opens and strip offers the roles!
      await recordRuntimeRelease(db(), { WHOMBAT_RELEASE_ID: b0 }, new Date('2026-12-03T06:00:00Z'));
      const openGate = gateFor(b0);
      expect(await openGate.financeRolesReady()).toBe(true);
      (t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = openGate;
      const todoOpen = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
      expect(todoOpen.strips[0]?.rolesReady).toBe(true);
    } finally {
      (t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = prevGate;
    }
  });
});

describe('4. Own transfers: owner-only Own transfer answer, ignoredAt, and already-booked both ways', () => {
  it('has no assistant tool, enforces owner-only, handles expectedDraft/fallback/other-business/missing-transit, and sets ignoredAt', async () => {
    // No assistant MCP tool for bank answers.
    expect(Object.keys(MCP_TOOLS).filter((k) => /bank_answer|own_transfer/i.test(k))).toEqual([]);

    const bizA = await apiCall('finance.administrationsCreate', {
      body: adminBody('OwnA', { formKind: 'bv', vatFiling: 'returns' }),
    });
    const bizB = await apiCall('finance.administrationsCreate', {
      body: adminBody('OwnB', { formKind: 'bv', vatFiling: 'returns' }),
    });
    const idA = bizA.administration.id as string;
    const idB = bizB.administration.id as string;
    const bankA1 = await addBank(idA, 'NL20ABNA0123456710', 'Checking A', '1100');
    await addBank(idB, 'NL21ABNA0123456711', 'Checking B', '1100');

    // Line naming another business's bank account: carries other_business_account note and refuses own_transfer.
    const crossLine = await seedBankLine({
      adminId: idA,
      bankAccountId: bankA1.id,
      amount: -5000,
      bookingDate: '2027-02-10',
      counterpartyName: 'OwnB',
      counterpartyIban: 'NL21ABNA0123456711',
      description: 'To other business',
    });
    const blList = await apiCall('finance.bankLines', { query: { administrationId: idA, open: true } });
    expect(blList.lines.find((l: { id: string }) => l.id === crossLine)?.notes).toContainEqual({
      code: 'other_business_account',
      administrationName: 'OwnB',
    });
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: crossLine },
        body: { answer: 'own_transfer', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'other_business_account' } } });

    // Agent principal is refused owner_only on financeBankAnswer.
    const [agent] = await db()
      .select({ id: principals.id })
      .from(principals)
      .where(eq(principals.kind, 'agent'))
      .limit(1);
    if (!agent) throw new Error('missing agent');
    const lNormal = await seedBankLine({
      adminId: idA,
      bankAccountId: bankA1.id,
      amount: -2500,
      bookingDate: '2027-02-11',
      description: 'Savings sweep',
    });
    await expect(
      t.commit(agent.id, financeBankAnswer, {
        bankLineId: lNormal,
        body: { answer: 'own_transfer', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'owner_only' } } });

    // Supersedes unedited fallback draft and refuses stale expectedDraft.
    const proposed = await t.commit(IDS.mara, financeBankAct, {
      bankLineId: lNormal,
      act: { action: 'propose', expectedDraft: null },
    });
    expect(proposed.status).toBe('ok');
    const fbPropId = proposed.status === 'ok' ? (proposed.result.proposal?.id ?? null) : null;
    if (!fbPropId) throw new Error('missing fallback proposal');

    // Passing expectedDraft: null when fallback exists is refused as stale.
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: lNormal },
        body: { answer: 'own_transfer', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ code: 'conflict', extra: { details: { code: 'stale' } } });

    // Passing matching expectedDraft supersedes fallback and makes own_transfer draft on 1190 with vatCode: 'none'.
    const answered = await apiCall('finance.bankAnswer', {
      params: { bankLineId: lNormal },
      body: { answer: 'own_transfer', expectedDraft: { id: fbPropId, version: 1 } },
    });
    expect(answered.proposal.origin).toEqual({ kind: 'answer', answer: 'own_transfer' });
    expect(answered.proposal.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountCode: '1100', credit: 2500, vatCode: 'none' }),
        expect.objectContaining({ accountCode: '1190', debit: 2500, vatCode: 'none' }),
      ]),
    );
    const [fbAfter] = await db().select().from(financeProposals).where(eq(financeProposals.id, fbPropId));
    expect(fbAfter?.status).toBe('superseded');

    // ignore sets ignoredAt, restore clears ignoredAt.
    const lIgn = await seedBankLine({
      adminId: idA,
      bankAccountId: bankA1.id,
      amount: -100,
      bookingDate: '2027-02-12',
      description: 'Ignore test',
    });
    await apiCall('finance.bankAct', { params: { bankLineId: lIgn }, body: { action: 'ignore' } });
    const [ignRow] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, lIgn));
    expect(ignRow?.ignoredAt).not.toBeNull();
    await apiCall('finance.bankAct', { params: { bankLineId: lIgn }, body: { action: 'restore' } });
    const [restRow] = await db().select().from(financeBankLines).where(eq(financeBankLines.id, lIgn));
    expect(restRow?.ignoredAt).toBeNull();

    // Missing transit role emits missing_transit_role note and refuses own_transfer.
    await db()
      .update(financeAccounts)
      .set({ role: null })
      .where(and(eq(financeAccounts.adminId, idA), eq(financeAccounts.code, '1190')));
    const blMissing = await apiCall('finance.bankLines', { query: { administrationId: idA, open: true } });
    expect(blMissing.lines.find((l: { id: string }) => l.id === lIgn)?.notes).toContainEqual({
      code: 'missing_transit_role',
      skipped: false,
    });
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: lIgn },
        body: { answer: 'own_transfer', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'missing_transit_role' } } });
  });

  it('catches already-booked transfers both ways: old-style 1-to-1 (all 3 plan cases) and Direction 2', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('TransfersBV', { formKind: 'bv', vatFiling: 'returns' }),
    });
    const adminId = biz.administration.id as string;
    // Give savings account its own ledger account 1110 (asset, role: bank).
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        accounts: [
          {
            code: '1110',
            name: 'Spaarrekening',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: 'bank',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    const checking = await addBank(adminId, 'NL30ABNA0123456720', 'Checking', '1100');
    const savings = await addBank(adminId, 'NL31ABNA0123456721', 'Savings', '1110');

    // Case 1 + Case 2: Two equal €500 sweeps 3 days apart, only the first booked the old way (two bank accounts).
    const out1 = await seedBankLine({
      adminId,
      bankAccountId: checking.id,
      amount: -50_000,
      bookingDate: '2027-03-01',
      counterpartyIban: savings.iban,
      description: 'Sweep 1 out',
    });
    const in1 = await seedBankLine({
      adminId,
      bankAccountId: savings.id,
      amount: 50_000,
      bookingDate: '2027-03-01',
      counterpartyIban: checking.iban,
      description: 'Sweep 1 in',
    });
    const out2 = await seedBankLine({
      adminId,
      bankAccountId: checking.id,
      amount: -50_000,
      bookingDate: '2027-03-04',
      counterpartyIban: savings.iban,
      description: 'Sweep 2 out',
    });
    const in2 = await seedBankLine({
      adminId,
      bankAccountId: savings.id,
      amount: 50_000,
      bookingDate: '2027-03-04',
      counterpartyIban: checking.iban,
      description: 'Sweep 2 in',
    });

    // Book out1 the old way (lines on both 1100 and 1110).
    const oldDraft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      bankLineId: out1,
      kind: 'bank',
      entryDate: '2027-03-01',
      description: 'Old transfer 1',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1100', 0, 50_000, { bankLineId: out1, vatCode: 'none' }),
        line('1110', 50_000, 0, { vatCode: 'none' }),
      ],
    });
    if (oldDraft.status !== 'ok') throw new Error('oldDraft failed');
    const oldPosted = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: oldDraft.result.id,
      expectedVersion: 1,
      idempotencyKey: key(),
    });
    expect(oldPosted.status).toBe('ok');

    // Now in1 (oldest!) carries transfer_already_booked, while in2 (second sweep) does NOT!
    const lines = await apiCall('finance.bankLines', { query: { administrationId: adminId, open: true } });
    const in1View = lines.lines.find((l: { id: string }) => l.id === in1);
    const in2View = lines.lines.find((l: { id: string }) => l.id === in2);
    expect(in1View?.notes).toContainEqual(
      expect.objectContaining({ code: 'transfer_already_booked', bankAccountName: 'Checking' }),
    );
    expect(in2View?.notes.some((n: { code: string }) => n.code === 'transfer_already_booked')).toBe(false);

    // If owner still chooses Own transfer on in1, it waits in look and Book all skips it; in2 is ready!
    const in1Ans = await apiCall('finance.bankAnswer', {
      params: { bankLineId: in1 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    const in2Ans = await apiCall('finance.bankAnswer', {
      params: { bankLineId: in2 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 50 } });
    const in1Todo = todo.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === in1Ans.proposal.id,
    );
    const in2Todo = todo.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === in2Ans.proposal.id,
    );
    expect(in1Todo?.group).toBe('look');
    expect(in1Todo?.proposal?.lookReasons).toContainEqual(
      expect.objectContaining({ code: 'transfer_already_booked' }),
    );
    expect(in2Todo?.group).toBe('ready');
    await expect(
      apiCall('finance.proposalsApprove', {
        params: { proposalId: in1Ans.proposal.id },
        body: {
          expectedVersion: in1Ans.proposal.version,
          idempotencyKey: key(),
          bookAll: { pressId: 'press_tr_1' },
        },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'needs_look' } } });

    // Case 3: Pending transit draft on out3 whose partner in3 is then booked the old way -> out3 moves to look!
    const out3 = await seedBankLine({
      adminId,
      bankAccountId: checking.id,
      amount: -77_000,
      bookingDate: '2027-03-20',
      counterpartyIban: savings.iban,
      description: 'Sweep 3 out',
    });
    const in3 = await seedBankLine({
      adminId,
      bankAccountId: savings.id,
      amount: 77_000,
      bookingDate: '2027-03-20',
      counterpartyIban: checking.iban,
      description: 'Sweep 3 in',
    });
    const out3Ans = await apiCall('finance.bankAnswer', {
      params: { bankLineId: out3 },
      body: { answer: 'own_transfer', expectedDraft: null },
    });
    // Now book in3 the old way (two bank accounts).
    const in3Old = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      bankLineId: in3,
      kind: 'bank',
      entryDate: '2027-03-20',
      description: 'Old transfer 3',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1110', 77_000, 0, { bankLineId: in3, vatCode: 'none' }),
        line('1100', 0, 77_000, { vatCode: 'none' }),
      ],
    });
    if (in3Old.status === 'ok') {
      await t.commit(IDS.mara, financeApproveProposal, {
        proposalId: in3Old.result.id,
        expectedVersion: 1,
        idempotencyKey: key(),
      });
    }
    const todo3 = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 50 } });
    const out3Todo = todo3.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === out3Ans.proposal.id,
    );
    expect(out3Todo?.group).toBe('look');
    expect(out3Todo?.proposal?.lookReasons).toContainEqual(
      expect.objectContaining({ code: 'transfer_already_booked', bankAccountName: 'Savings' }),
    );

    // Direction 2: Two-bank-account draft on out2 when in2 is already posted through transit -> waits in look
    // (`transfer_other_leg_booked`), Book all skips, explicit approve posts!
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: in2Ans.proposal.id },
      body: { expectedVersion: in2Ans.proposal.version, idempotencyKey: key() },
    });
    const out2Old = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: adminId,
      bankLineId: out2,
      kind: 'bank',
      entryDate: '2027-03-04',
      description: 'Old way on second leg',
      counterpartyId: null,
      invoiceNumber: null,
      lines: [
        line('1100', 0, 50_000, { bankLineId: out2, vatCode: 'none' }),
        line('1110', 50_000, 0, { vatCode: 'none' }),
      ],
    });
    if (out2Old.status !== 'ok') throw new Error('out2Old failed');
    const todoDir2 = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 50 } });
    const dir2Item = todoDir2.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === out2Old.result.id,
    );
    expect(dir2Item?.group).toBe('look');
    expect(dir2Item?.proposal?.lookReasons).toContainEqual(
      expect.objectContaining({ code: 'transfer_other_leg_booked', bankAccountName: 'Savings' }),
    );
    await expect(
      apiCall('finance.proposalsApprove', {
        params: { proposalId: out2Old.result.id },
        body: { expectedVersion: 1, idempotencyKey: key(), bookAll: { pressId: 'press_dir2' } },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'needs_look' } } });
    // Explicit approve still succeeds!
    const dir2Approved = await apiCall('finance.proposalsApprove', {
      params: { proposalId: out2Old.result.id },
      body: { expectedVersion: 1, idempotencyKey: key() },
    });
    expect(dir2Approved.entry.id).toBeTruthy();
  });
});

describe('5. Previous runtime (minor 38) on a seeded copy with release B roles', () => {
  it('reads B roles as none, keeps them on saves, refuses replacement or type change, and drafts/approves cleanly', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('RollbackCopyBV', { formKind: 'bv', vatFiling: 'returns' }),
    });
    const adminId = biz.administration.id as string;

    // Pre-B caller (minor 38) reads 1190, 1540, 1800 as role: null while Postgres holds B's roles.
    const list38 = await apiCall(
      'finance.accountsList',
      { params: { administrationId: adminId }, query: { limit: 200 } },
      FINANCE_FORMS_MINOR - 1,
    );
    for (const code of ['1190', '1540', '1800']) {
      expect(list38.accounts.find((a: { code: string }) => a.code === code)?.role).toBeNull();
    }

    // Saving a rename with role: null from minor 38 keeps all three roles in Postgres!
    const saved = await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: adminId },
        body: {
          expectedVersion: list38.administrationVersion,
          accounts: [
            {
              code: '1190',
              name: 'Kruisposten B0',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
            {
              code: '1540',
              name: 'Afdracht btw B0',
              type: 'liability',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
            {
              code: '1800',
              name: 'VPB B0',
              type: 'liability',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      FINANCE_FORMS_MINOR - 1,
    );
    expect(saved.accounts.every((a: { role: string | null }) => a.role === null)).toBe(true);
    const stored = await accountsOf(adminId);
    expect(stored.find((a) => a.code === '1190')?.role).toBe('transit');
    expect(stored.find((a) => a.code === '1540')?.role).toBe('vat_settlement');
    expect(stored.find((a) => a.code === '1800')?.role).toBe('vpb_payable');

    // Replacing a hidden B role or changing its type from minor 38 is refused with role_hidden.
    await expect(
      apiCall(
        'finance.accountsUpsert',
        {
          params: { administrationId: adminId },
          body: {
            expectedVersion: saved.administrationVersion,
            accounts: [
              {
                code: '1190',
                name: 'Kruisposten B0',
                type: 'expense',
                rgsCode: null,
                defaultVatCode: null,
                role: null,
                activeFrom: null,
                activeUntil: null,
              },
            ],
          },
        },
        FINANCE_FORMS_MINOR - 1,
      ),
    ).rejects.toMatchObject({
      extra: { details: { code: 'role_hidden', accountCode: '1190', field: 'type' } },
    });

    // Drafting and approving normal bookings works cleanly on the seeded copy!
    const created = await apiCall(
      'finance.proposalsCreate',
      {
        body: {
          administrationId: adminId,
          kind: 'memorial',
          entryDate: '2027-02-15',
          description: 'Pre-B booking on seeded copy',
          lines: [
            line('4100', 10000, 0, { vatCode: 'nl_high', vatRate: '21' }),
            line('1520', 2100, 0, { vatCode: 'nl_high', vatRate: '21', vatBase: 10000 }),
            line('1100', 0, 12100),
          ],
        },
      },
      FINANCE_FORMS_MINOR - 1,
    );
    const posted = await apiCall(
      'finance.proposalsApprove',
      {
        params: { proposalId: created.proposal.id },
        body: { expectedVersion: created.proposal.version, idempotencyKey: key() },
      },
      FINANCE_FORMS_MINOR - 1,
    );
    expect(posted.entry.number).toBeGreaterThan(0);

    // Ensure non-purchase B roles don't appear in VAT return when booked with plain lines.
    const tDraft = await apiCall(
      'finance.proposalsCreate',
      {
        body: {
          administrationId: adminId,
          kind: 'memorial',
          entryDate: '2027-02-16',
          description: 'Transit line',
          lines: [line('1190', 5000, 0), line('1100', 0, 5000)],
        },
      },
      FINANCE_FORMS_MINOR - 1,
    );
    await apiCall(
      'finance.proposalsApprove',
      {
        params: { proposalId: tDraft.proposal.id },
        body: { expectedVersion: tDraft.proposal.version, idempotencyKey: key() },
      },
      FINANCE_FORMS_MINOR - 1,
    );
    const vat38 = await apiCall(
      'finance.reportsVat',
      { query: { administrationId: adminId, period: '2027-Q1' } },
      FINANCE_FORMS_MINOR - 1,
    );
    const vat39 = await apiCall(
      'finance.reportsVat',
      { query: { administrationId: adminId, period: '2027-Q1' } },
      FINANCE_FORMS_MINOR,
    );
    expect(vat38.rubrics).toEqual(vat39.rubrics);
    expect(vat38.toReview).toEqual([]);
  });
});
