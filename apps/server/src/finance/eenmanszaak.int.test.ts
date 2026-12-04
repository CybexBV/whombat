/**
 * Whombat Finance eenmanszaak integration tests (releases B + C1 eenmanszaak parts):
 * - `nl_eenmanszaak` chart template, new eenmanszaak default, Apply template, assistant card, and release gate.
 * - Pre-B eenmanszaak (keeps BV chart, never moves postings, strip asks for private roles + names 0700 balance,
 *   renaming/closing odd-role 0700 never refused), role validation, closed-month private role assignment, and
 *   minor-40 masking / `role_hidden` preservation.
 * - Quick answers `money_to_you` and `money_from_you`: tax-office ordering (first unless VAT 5g match), direction &
 *   form refusals, minor-40 omission, BSN-safe tax descriptions, fallback supersede, incoming VAT readyNote + Book all,
 *   document rule both ways (`document_unbooked`, `invoice_booked_use_pays` + one-tap Pays an invoice), and answers
 *   following chart (`freedAnswerDrafts`, edited draft kept).
 * - For your accountant (`private_movement`, CSV, later-booked invoice `answer_fits_document`, pre-B BV accounts
 *   `bv_account_on_eenmanszaak`) and Overview (`beforeCorporateTax: false`, `incomingOtherAnswers`).
 * Needs Postgres: exercises administrations, charts, bank lines, dossiers, proposals, entries, approvals, and reports.
 */
import { randomBytes } from 'node:crypto';
import {
  api,
  type FinanceAdministrationInput,
  type InvoiceFields,
  newId,
  type ProposalLine,
} from '@whombat/core';
import { DUTCH_TAX_OFFICE_IBANS, emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_ANSWERS_MINOR, FINANCE_EENMANSZAAK_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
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
  burrows,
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
import { runApiHandler } from '../managed/dispatcher';
import { callTool } from '../mcp/server';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import { storeDraftProposal } from './booking/drafts';
import {
  financeApproveProposal,
  financeCreateProposal,
  financeReverseEntry,
  financeUpdateProposal,
} from './commands/booking';
import { financeClosePeriod } from './commands/periods';
import { financeSetEnabled } from './commands/settings';
import { normalizeCounterpartyName } from './counterparties';
import { dayIn } from './dates';
import { approveAndPost } from './ledger/approve';
import { cardFactsDigest, financeCommand } from './module';
import { financeCsv } from './reports/csv';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const now = () => new Date();
const key = () => `k_${randomBytes(8).toString('hex')}`;
const BURROW = 'burrow-hq';
const TAX_IBAN = DUTCH_TAX_OFFICE_IBANS[0] as string;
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
  protocolMinor = FINANCE_EENMANSZAAK_MINOR,
): Promise<R> {
  const def = routeById.get(id);
  if (!def) throw new Error(`missing route ${id}`);
  const ep = endpointById(id);
  if (ep.body && input.body !== undefined) {
    const parsedBody = ep.body.safeParse(input.body);
    expect(parsedBody.success, `${id} request body: ${JSON.stringify(input.body)}`).toBe(true);
  }
  const result = await runApiHandler(
    t.services,
    def,
    id,
    ownerAccount,
    { params: { burrow: BURROW, ...(input.params ?? {}) }, query: input.query ?? {}, body: input.body },
    protocolMinor,
  );
  const checked = ep.response.safeParse(result.body);
  expect(checked.success, `${id} (minor ${protocolMinor}): ${JSON.stringify(result.body)}`).toBe(true);
  return result.body as R;
}

async function ownerTurn(): Promise<AgentAuth> {
  const posted = await t.commit(IDS.mara, sendMessage, {
    conversationId: IDS.dmDusty,
    text: 'Finance eenmanszaak check',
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
  over: Partial<
    FinanceAdministrationInput & { chart?: 'nl_small_business' | 'nl_eenmanszaak' | 'empty' }
  > = {},
) {
  return {
    name,
    legalName: name,
    legalForm: 'Eenmanszaak',
    formKind: 'eenmanszaak' as const,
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

async function versionOf(adminId: string): Promise<number> {
  const got = await apiCall('finance.administrationsGet', { params: { administrationId: adminId } });
  return got.administration.version as number;
}

async function accountsOf(adminId: string) {
  return db().select().from(financeAccounts).where(eq(financeAccounts.adminId, adminId));
}

let seq = 0;

async function addBank(adminId: string, iban: string, name: string, accountCode = '1100') {
  const got = await apiCall('finance.bankAccountsUpsert', {
    params: { administrationId: adminId },
    body: {
      name,
      iban,
      currency: 'EUR',
      accountCode,
    },
  });
  return got.bankAccount as { id: string; iban: string; accountCode: string };
}

async function seedBankLine(opts: {
  adminId: string;
  bankAccountId: string;
  amount: number;
  bookingDate: string;
  description: string;
  counterpartyName?: string | null;
  counterpartyIban?: string | null;
  currency?: string;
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
      currency: opts.currency ?? 'EUR',
      createdAt: now(),
    });
  const id = newId('financeBankLine');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      bankAccountId: opts.bankAccountId,
      statementId: stmtId,
      bookingDate: opts.bookingDate,
      valueDate: opts.bookingDate,
      amount: opts.amount,
      currency: opts.currency ?? 'EUR',
      counterpartyName: opts.counterpartyName ?? null,
      counterpartyIban: opts.counterpartyIban ?? null,
      description: opts.description,
      endToEndId: null,
      lineHash: randomBytes(16).toString('hex'),
      status: 'new',
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

const postImportedOpening = financeCommand({
  name: 'test_post_imported_opening',
  schema: z.object({
    adminId: z.string(),
    entryDate: z.string(),
    lines: z.array(z.custom<ProposalLine>()),
  }),
  async apply(tx, ctx, input, finance) {
    const draft = await storeDraftProposal(
      tx,
      {
        burrowId: ctx.burrow.id,
        adminId: input.adminId,
        kind: 'opening',
        entryDate: input.entryDate,
        description: 'Imported opening balance',
        lines: input.lines,
        madeBy: 'import',
      },
      ctx.now,
    );
    const posted = await approveAndPost(
      tx,
      ctx,
      {
        proposalId: draft.id,
        expectedVersion: draft.version,
        idempotencyKey: `opening-${draft.id}`,
        importId: newId('financeImport'),
      },
      finance.ownerId,
    );
    return posted.entryId;
  },
});

async function postJournal(
  adminId: string,
  entryDate: string,
  lines: ProposalLine[],
  opts: {
    kind?: 'memorial' | 'purchase' | 'sales' | 'bank';
    description?: string;
    counterpartyId?: string | null;
    invoiceNumber?: string | null;
    dossierId?: string | null;
    bankLineId?: string | null;
  } = {},
) {
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    kind: opts.kind ?? 'memorial',
    entryDate,
    description: opts.description ?? 'Seed entry',
    counterpartyId: opts.counterpartyId ?? null,
    invoiceNumber: opts.invoiceNumber ?? null,
    dossierId: opts.dossierId ?? null,
    bankLineId: opts.bankLineId ?? null,
    lines,
  });
  if (created.status !== 'ok') throw new Error(`createProposal failed: ${JSON.stringify(created)}`);
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: created.result.version,
    idempotencyKey: key(),
  });
  if (approved.status !== 'ok') throw new Error(`approveProposal failed: ${JSON.stringify(approved)}`);
  return approved.result;
}

async function seedCounterparty(adminId: string, name: string, iban?: string) {
  const id = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      name,
      nameNorm: normalizeCounterpartyName(name),
      country: 'NL',
      ibans: iban ? [iban] : [],
      defaultAccountCode: { [adminId]: '4200' },
      defaultVatCode: { [adminId]: 'none' },
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function seedDossier(opts: {
  adminId: string;
  counterpartyId: string;
  supplierName: string;
  invoiceNumber: string;
  issueDate: string;
  totalGross: number;
  status?: 'ready' | 'proposed' | 'booked';
}) {
  const dossierId = newId('financeDossier');
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: 'invoice',
    supplier: { ...emptyInvoiceFields().supplier, name: opts.supplierName },
    invoiceNumber: opts.invoiceNumber,
    issueDate: opts.issueDate,
    currency: 'EUR',
    totalNet: opts.totalGross,
    totalVat: 0,
    totalGross: opts.totalGross,
    amountDue: opts.totalGross,
  };
  await db()
    .insert(financeDossiers)
    .values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      counterpartyId: opts.counterpartyId,
      kind: 'purchase_invoice',
      status: opts.status ?? 'ready',
      version: 1,
      fields,
      checks: [{ id: 'sums', ok: true, fields: [] }],
      createdAt: now(),
      updatedAt: now(),
    });
  return { dossierId };
}

beforeAll(async () => {
  const [p] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  if (!p?.accountId) throw new Error('missing mara account');
  const [acc] = await db().select().from(authAccounts).where(eq(authAccounts.id, p.accountId));
  if (!acc) throw new Error('missing mara auth account');
  ownerAccount = acc;
  await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
});

describe('1. Eenmanszaak chart template, Apply template, assistant card, and release gate', () => {
  it('defaults a new eenmanszaak to nl_eenmanszaak, supports Apply template, and names nl_eenmanszaak on the assistant card', async () => {
    // Omitting `chart` picks nl_eenmanszaak automatically for formKind: eenmanszaak.
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('Studio Default'),
    });
    const ezId = created.administration.id as string;
    expect(created.administration.formKind).toBe('eenmanszaak');
    expect(created.administration.chartTemplate).toBe('nl_eenmanszaak');

    const chart = await accountsOf(ezId);
    const codes = new Set(chart.map((a) => a.code));
    expect(codes.has('0550')).toBe(true);
    expect(codes.has('0560')).toBe(true);
    expect(codes.has('0570')).toBe(true);
    expect(codes.has('1190')).toBe(true);
    expect(codes.has('1540')).toBe(true);
    expect(codes.has('1760')).toBe(true);
    expect(codes.has('0500')).toBe(false);
    expect(codes.has('0700')).toBe(false);
    expect(codes.has('1800')).toBe(false);
    expect(codes.has('9000')).toBe(false);
    expect(chart.find((a) => a.code === '0550')?.role).toBe('retained_earnings');
    expect(chart.find((a) => a.code === '0560')?.role).toBe('private_withdrawals');
    expect(chart.find((a) => a.code === '0570')?.role).toBe('private_deposits');

    // Empty eenmanszaak + Apply template nl_eenmanszaak adds the eenmanszaak accounts.
    const emptyEz = await apiCall('finance.administrationsCreate', {
      body: adminBody('Studio Empty', { chart: 'empty' }),
    });
    const emptyId = emptyEz.administration.id as string;
    expect(await accountsOf(emptyId)).toHaveLength(0);
    const applied = await apiCall('finance.accountsApplyTemplate', {
      params: { administrationId: emptyId },
      body: { expectedVersion: await versionOf(emptyId), template: 'nl_eenmanszaak' },
    });
    expect(
      applied.accounts.some(
        (a: { code: string; role: string | null }) => a.code === '0560' && a.role === 'private_withdrawals',
      ),
    ).toBe(true);
    expect(
      applied.accounts.some(
        (a: { code: string; role: string | null }) => a.code === '0570' && a.role === 'private_deposits',
      ),
    ).toBe(true);
    expect(applied.accounts.some((a: { code: string }) => a.code === '0700')).toBe(false);
    const afterApply = await apiCall('finance.administrationsGet', { params: { administrationId: emptyId } });
    expect(afterApply.administration.chartTemplate).toBe('nl_eenmanszaak');

    // Older app (minor 40) pressing Apply template sends nl_small_business on an eenmanszaak:
    // server resolves nl_eenmanszaak from the locked administration's form and never adds 0500/0700/1800/9000.
    const emptyEzOld = await apiCall('finance.administrationsCreate', {
      body: adminBody('Studio Empty Old App', { chart: 'empty' }),
    });
    const emptyOldId = emptyEzOld.administration.id as string;
    expect(await accountsOf(emptyOldId)).toHaveLength(0);
    const appliedOld = await apiCall(
      'finance.accountsApplyTemplate',
      {
        params: { administrationId: emptyOldId },
        body: { expectedVersion: await versionOf(emptyOldId), template: 'nl_small_business' },
      },
      FINANCE_ANSWERS_MINOR,
    );
    const oldCodes = new Set((await accountsOf(emptyOldId)).map((a) => a.code));
    expect(oldCodes.has('0560')).toBe(true);
    expect(oldCodes.has('0570')).toBe(true);
    expect(oldCodes.has('0500')).toBe(false);
    expect(oldCodes.has('0700')).toBe(false);
    expect(oldCodes.has('1800')).toBe(false);
    expect(oldCodes.has('9000')).toBe(false);
    // Minor 40 masks private roles in the response while storing them in DB.
    expect(appliedOld.accounts.find((a: { code: string }) => a.code === '0560')?.role).toBeNull();
    expect((await accountsOf(emptyOldId)).find((a) => a.code === '0560')?.role).toBe('private_withdrawals');
    const afterApplyOld = await apiCall('finance.administrationsGet', {
      params: { administrationId: emptyOldId },
    });
    expect(afterApplyOld.administration.chartTemplate).toBe('nl_eenmanszaak');

    // Older app creating an eenmanszaak with chart: nl_small_business also resolves nl_eenmanszaak (no BV accounts),
    // while explicit chart: 'empty' stays empty.
    const createdOldApp = await apiCall(
      'finance.administrationsCreate',
      {
        body: adminBody('Studio Created Old App', { chart: 'nl_small_business' }),
      },
      FINANCE_ANSWERS_MINOR,
    );
    const createdOldCodes = new Set((await accountsOf(createdOldApp.administration.id)).map((a) => a.code));
    expect(createdOldCodes.has('0560')).toBe(true);
    expect(createdOldCodes.has('0500')).toBe(false);
    expect(createdOldCodes.has('0700')).toBe(false);
    expect(createdOldCodes.has('1800')).toBe(false);
    expect(createdOldCodes.has('9000')).toBe(false);

    // Stale conflict on Apply template masks private roles in skippedRoles for an older app (minor 40).
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: emptyOldId },
      body: {
        expectedVersion: await versionOf(emptyOldId),
        changes: { skippedRoles: ['private_withdrawals'] },
      },
    });
    type StaleConflictErr = {
      extra?: { details?: { code?: string; current?: { skippedRoles?: string[] } } };
    };
    const stale40Err = (await apiCall(
      'finance.accountsApplyTemplate',
      {
        params: { administrationId: emptyOldId },
        body: { expectedVersion: 1, template: 'nl_small_business' },
      },
      FINANCE_ANSWERS_MINOR,
    ).then(
      () => null,
      (err) => err as StaleConflictErr,
    )) as StaleConflictErr | null;
    expect(stale40Err?.extra?.details?.code).toBe('stale');
    expect(stale40Err?.extra?.details?.current?.skippedRoles ?? []).not.toContain('private_withdrawals');

    const stale42Err = (await apiCall(
      'finance.accountsApplyTemplate',
      {
        params: { administrationId: emptyOldId },
        body: { expectedVersion: 1, template: 'nl_eenmanszaak' },
      },
      FINANCE_EENMANSZAAK_MINOR,
    ).then(
      () => null,
      (err) => err as StaleConflictErr,
    )) as StaleConflictErr | null;
    expect(stale42Err?.extra?.details?.code).toBe('stale');
    expect(stale42Err?.extra?.details?.current?.skippedRoles ?? []).toContain('private_withdrawals');

    // Assistant add_administration card for eenmanszaak names nl_eenmanszaak, leaves `chart` unset in stored command
    // input (so a rollback to the previous runtime defaults cleanly instead of rejecting `nl_eenmanszaak`), and
    // creates with nl_eenmanszaak on this runtime.
    const auth = await ownerTurn();
    const asked = await callTool(t.services, auth, 'finance_settings', {
      setting: {
        change: 'add_administration',
        administration: {
          name: 'Studio Dusty',
          legalName: 'Studio Dusty',
          legalForm: 'Eenmanszaak',
          formKind: 'eenmanszaak',
          country: 'NL',
          baseCurrency: 'EUR',
          fiscalYearStartMonth: 1,
          startDate: '2026-01-01',
          vatPeriod: 'quarter',
          vatFiling: 'returns',
          officialFiler: 'accountant',
        },
      },
    });
    expect(asked.isError, JSON.stringify(asked)).not.toBe(true);
    // biome-ignore lint/suspicious/noExplicitAny: verified by callTool
    const askBody = asked.structuredContent as any;
    expect(askBody.status).toBe('pending_approval');
    const [card] = await db().select().from(approvals).where(eq(approvals.id, askBody.approvalId));
    if (!card) throw new Error('missing approval card');
    expect(card.whatHappens?.some((l) => l.includes('Dutch eenmanszaak chart'))).toBe(true);
    const storedInput = card.command?.input as Record<string, unknown> | undefined;
    expect(storedInput?.chart).toBeUndefined();
    const storedFactsDigest = (card.action as { params?: { data?: { facts?: string } } } | undefined)?.params
      ?.data?.facts;
    expect(storedFactsDigest).toBe(
      cardFactsDigest({
        act: 'add_administration',
        facts: { input: { ...storedInput, chart: 'nl_small_business' } },
      }),
    );

    const approved = await t.commit(IDS.mara, decideApproval, { number: card.number, decision: 'approve' });
    expect(approved.status).toBe('ok');
    await t.services.background.settle();
    const list = await apiCall('finance.administrationsList', {});
    const dustyEz = list.administrations.find((a: { name: string }) => a.name === 'Studio Dusty');
    expect(dustyEz?.chartTemplate).toBe('nl_eenmanszaak');
    const dustyChart = await accountsOf(dustyEz.id);
    expect(dustyChart.find((a) => a.code === '0560')?.role).toBe('private_withdrawals');
    expect(dustyChart.find((a) => a.code === '0570')?.role).toBe('private_deposits');
  });

  it('holds back private roles on a gated box until the rollback release has B0 schema', async () => {
    const prev = 'whombat-20261202.ez1';
    const b0 = 'whombat-20261203.ez1';
    const cur = 'whombat-20261204.ez1';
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
          releaseId: cur,
          version: '0.2.0',
          schema: FINANCE_ROLES_SCHEMA,
          firstStartedAt: new Date('2026-12-04T06:00:00Z'),
        },
      ])
      .onConflictDoNothing();
    const gateFor = (from: string) => {
      const g = new NewerAutomationsGate(
        { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: cur },
        (id) => knownRelease(db(), id),
        (id) => releaseSchema(db(), id),
      );
      g.follow(() => ({
        state: 'Healthy',
        current: cur,
        candidate: null,
        lastCheckedAt: null,
        deferredReason: null,
        failure: null,
        lastUpdate: { release: cur, from, at: '2026-12-04T06:00:00Z' },
      }));
      return g;
    };
    const gated = gateFor(prev);
    expect(await gated.financeRolesReady()).toBe(false);

    const prevGate = t.services.newerAutomations;
    (t.services as { newerAutomations: NewerAutomationsGate }).newerAutomations = gated;
    try {
      const biz = await apiCall('finance.administrationsCreate', {
        body: adminBody('GatedEenmanszaak'),
      });
      const adminId = biz.administration.id as string;
      const chart = await accountsOf(adminId);
      expect(chart.find((a) => a.code === '0560')?.role).toBeNull();
      expect(chart.find((a) => a.code === '0570')?.role).toBeNull();
      expect(chart.find((a) => a.code === '1190')?.role).toBeNull();
      expect(chart.find((a) => a.code === '1540')?.role).toBeNull();

      await expect(
        apiCall('finance.accountsUpsert', {
          params: { administrationId: adminId },
          body: {
            expectedVersion: await versionOf(adminId),
            accounts: [
              {
                code: '0560',
                name: 'Privé-opnamen',
                type: 'equity',
                rgsCode: null,
                defaultVatCode: null,
                role: 'private_withdrawals',
                activeFrom: null,
                activeUntil: null,
              },
            ],
          },
        }),
      ).rejects.toMatchObject({ extra: { details: { code: 'not_built', reason: 'roles_not_ready' } } });

      const bank = await addBank(adminId, 'NL50ABNA0123456701', 'Main', '1100');
      await seedBankLine({
        adminId,
        bankAccountId: bank.id,
        amount: -2500,
        bookingDate: '2026-06-01',
        description: 'Gated line',
      });
      const todoGated = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
      expect(todoGated.strips[0]).toMatchObject({
        administrationId: adminId,
        needsForm: false,
        rolesReady: false,
      });
      expect(todoGated.strips[0]?.missingRoles).toEqual(
        expect.arrayContaining(['transit', 'vat_settlement', 'private_withdrawals', 'private_deposits']),
      );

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

describe('2. Pre-B eenmanszaak, odd-role edits, role rules, closed-month assignment, and minor-40 compatibility', () => {
  it('keeps pre-B BV chart & postings, flags 0700 balance, allows renaming/closing 0700, enforces role/form rules, and masks at minor 40', async () => {
    // Pre-B eenmanszaak started on nl_small_business before formKind was confirmed.
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('PreBEenmanszaak', {
        formKind: null,
        chart: 'nl_small_business',
      }),
    });
    const ezId = biz.administration.id as string;
    const bank = await addBank(ezId, 'NL23ABNA0123456702', 'Zakelijk', '1100');

    // Pre-B businesses started with `0700` carrying `current_account` before `formKind` existed.
    await db()
      .update(financeAccounts)
      .set({ role: 'current_account' })
      .where(and(eq(financeAccounts.adminId, ezId), eq(financeAccounts.code, '0700')));

    // Post balances onto pre-B BV accounts (0700 and 1800) before switching form.
    await postJournal(ezId, '2026-02-10', [
      line('0700', 80_000, 0),
      line('1800', 30_000, 0),
      line('1100', 0, 110_000),
    ]);

    // Confirm legal form as eenmanszaak: keeps existing chart & postings, never moves them.
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: ezId },
      body: { expectedVersion: await versionOf(ezId), changes: { formKind: 'eenmanszaak' } },
    });
    const chartAfter = await accountsOf(ezId);
    expect(chartAfter.find((a) => a.code === '0700')?.role).toBe('current_account');
    expect(chartAfter.find((a) => a.code === '0560')).toBeUndefined();

    // Seed a bank line so To do strip shows for this business.
    await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -5000,
      bookingDate: '2026-04-01',
      description: 'Test line',
    });

    // At minor 43, strip asks for private_withdrawals + private_deposits and reports balance0700.
    const todo42 = await apiCall('finance.todo', { query: { administrationId: ezId, limit: 20 } });
    expect(todo42.strips[0]?.missingRoles).toEqual(
      expect.arrayContaining(['private_withdrawals', 'private_deposits']),
    );
    expect(todo42.strips[0]?.balance0700).toBe(80_000);

    // At minor 40, strip hides private roles (unknown to minor 40), so no strip is shown.
    const todo40 = await apiCall(
      'finance.todo',
      { query: { administrationId: ezId, limit: 20 } },
      FINANCE_ANSWERS_MINOR,
    );
    expect(todo40.strips).toEqual([]);

    // Renaming or closing 0700 (carrying current_account on an eenmanszaak) is NEVER refused.
    const renamed0700 = await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0700',
            name: 'Oude rekening-courant',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: 'current_account',
            activeFrom: null,
            activeUntil: '2026-03-31',
          },
        ],
      },
    });
    expect(renamed0700.accounts[0]).toMatchObject({
      code: '0700',
      name: 'Oude rekening-courant',
      role: 'current_account',
      activeUntil: '2026-03-31',
    });

    // Assigning current_account or vpb_payable to a NEW account on an eenmanszaak IS refused.
    await expect(
      apiCall('finance.accountsUpsert', {
        params: { administrationId: ezId },
        body: {
          expectedVersion: await versionOf(ezId),
          accounts: [
            {
              code: '0705',
              name: 'Nieuwe RC',
              type: 'asset',
              rgsCode: null,
              defaultVatCode: null,
              role: 'current_account',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // Non-equity account with private_withdrawals IS refused.
    await expect(
      apiCall('finance.accountsUpsert', {
        params: { administrationId: ezId },
        body: {
          expectedVersion: await versionOf(ezId),
          accounts: [
            {
              code: '4950',
              name: 'Fout type',
              type: 'expense',
              rgsCode: null,
              defaultVatCode: null,
              role: 'private_withdrawals',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // BV refuses private_withdrawals and private_deposits.
    const bv = await apiCall('finance.administrationsCreate', {
      body: adminBody('BvRefusesPrivate', {
        legalName: 'BvRefusesPrivate B.V.',
        legalForm: 'B.V.',
        formKind: 'bv',
        chart: 'nl_small_business',
      }),
    });
    await expect(
      apiCall('finance.accountsUpsert', {
        params: { administrationId: bv.administration.id },
        body: {
          expectedVersion: await versionOf(bv.administration.id),
          accounts: [
            {
              code: '0560',
              name: 'Privé-opnamen',
              type: 'equity',
              rgsCode: null,
              defaultVatCode: null,
              role: 'private_withdrawals',
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // Amended closed-month rule: assigning private_withdrawals from no role in a closed month succeeds.
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0560',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '0570',
            name: 'Privé-stortingen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    await postJournal(ezId, '2026-01-20', [line('0560', 10_000, 0), line('1100', 0, 10_000)]);
    const closed = await t.commit(IDS.mara, financeClosePeriod, {
      administrationId: ezId,
      period: '2026-01',
    });
    expect(closed.status).toBe('ok');

    const assignedInClosed = await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0560',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: 'private_withdrawals',
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '0570',
            name: 'Privé-stortingen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: 'private_deposits',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    expect(assignedInClosed.accounts.find((a: { code: string }) => a.code === '0560')?.role).toBe(
      'private_withdrawals',
    );

    // Minor-40 client sees role: null on 0560, keeps private_withdrawals on rename, and is refused type change.
    const list40 = await apiCall(
      'finance.accountsList',
      { params: { administrationId: ezId }, query: { limit: 200 } },
      FINANCE_ANSWERS_MINOR,
    );
    expect(list40.accounts.find((a: { code: string }) => a.code === '0560')?.role).toBeNull();
    await apiCall(
      'finance.accountsUpsert',
      {
        params: { administrationId: ezId },
        body: {
          expectedVersion: await versionOf(ezId),
          accounts: [
            {
              code: '0560',
              name: 'Privé-opnamen eigenaar',
              type: 'equity',
              rgsCode: null,
              defaultVatCode: null,
              role: null,
              activeFrom: null,
              activeUntil: null,
            },
          ],
        },
      },
      FINANCE_ANSWERS_MINOR,
    );
    const stored0560 = (await accountsOf(ezId)).find((a) => a.code === '0560');
    expect(stored0560?.name).toBe('Privé-opnamen eigenaar');
    expect(stored0560?.role).toBe('private_withdrawals');

    await expect(
      apiCall(
        'finance.accountsUpsert',
        {
          params: { administrationId: ezId },
          body: {
            expectedVersion: await versionOf(ezId),
            accounts: [
              {
                code: '0560',
                name: 'Privé-opnamen eigenaar',
                type: 'asset',
                rgsCode: null,
                defaultVatCode: null,
                role: null,
                activeFrom: null,
                activeUntil: null,
              },
            ],
          },
        },
        FINANCE_ANSWERS_MINOR,
      ),
    ).rejects.toMatchObject({
      extra: { details: { code: 'role_hidden', accountCode: '0560', field: 'type' } },
    });

    // For your accountant flags pre-B BV accounts with balances (`bv_account_on_eenmanszaak`).
    const report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: '2026-01-01', to: '2026-12-31' },
    });
    const bvItems = report.items.filter(
      (i: { kind: string; reason?: string }) =>
        i.kind === 'left_behind_balance' && i.reason === 'bv_account_on_eenmanszaak',
    );
    expect(bvItems.map((i: { accountCode: string }) => i.accountCode).sort()).toEqual(['0700', '1800']);

    // Activity on 9000 on a pre-B eenmanszaak (BV chart):
    // - Imported opening balance and reversal pairs stay excluded.
    const impOpen9000 = await t.commit(IDS.mara, postImportedOpening, {
      adminId: ezId,
      entryDate: '2026-02-01',
      lines: [line('9000', 10_000, 0), line('1100', 0, 10_000)],
    });
    expect(impOpen9000.status).toBe('ok');
    const revTarget9000 = await postJournal(ezId, '2026-02-05', [
      line('9000', 10_000, 0),
      line('1100', 0, 10_000),
    ]);
    const reversed9000 = await t.commit(IDS.mara, financeReverseEntry, {
      entryId: revTarget9000.entryId,
      entryDate: '2026-02-06',
      reason: 'Wrong account',
      idempotencyKey: key(),
    });
    expect(reversed9000.status).toBe('ok');
    const reportExcl9000 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: '2026-01-01', to: '2026-12-31' },
    });
    expect(
      reportExcl9000.items.some(
        (i: { kind: string; reason?: string; accountCode?: string }) =>
          i.kind === 'left_behind_balance' &&
          i.reason === 'bv_account_on_eenmanszaak' &&
          i.accountCode === '9000',
      ),
    ).toBe(false);

    // - Two independent offsetting postings on 9000 netting to €0 are still flagged, with net balance 0.
    await postJournal(ezId, '2026-02-10', [line('9000', 10_000, 0), line('1100', 0, 10_000)]);
    await postJournal(ezId, '2026-02-12', [line('1100', 10_000, 0), line('9000', 0, 10_000)]);
    const reportZeroNet9000 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: '2026-01-01', to: '2026-12-31' },
    });
    expect(
      reportZeroNet9000.items.find(
        (i: { kind: string; reason?: string; accountCode?: string }) =>
          i.kind === 'left_behind_balance' &&
          i.reason === 'bv_account_on_eenmanszaak' &&
          i.accountCode === '9000',
      ),
    ).toMatchObject({
      kind: 'left_behind_balance',
      reason: 'bv_account_on_eenmanszaak',
      role: null,
      accountCode: '9000',
      balance: 0,
      asOf: '2026-12-31',
    });

    // - A further eligible posting updates the net amount alongside the 9000 warning.
    await postJournal(ezId, '2026-02-14', [line('9000', 4_000, 0), line('1100', 0, 4_000)]);
    const reportNet9000 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: '2026-01-01', to: '2026-12-31' },
    });
    expect(
      reportNet9000.items.find(
        (i: { kind: string; reason?: string; accountCode?: string }) =>
          i.kind === 'left_behind_balance' &&
          i.reason === 'bv_account_on_eenmanszaak' &&
          i.accountCode === '9000',
      ),
    ).toMatchObject({
      accountCode: '9000',
      balance: 4_000,
    });

    // An imported-chart eenmanszaak (`chartTemplate: null`) with 0500/0700/1800/9000 (none carrying current_account)
    // must NOT be flagged as `bv_account_on_eenmanszaak`.
    const importedEz = await apiCall('finance.administrationsCreate', {
      body: adminBody('ImportedChartEz', { chart: 'empty' }),
    });
    const impId = importedEz.administration.id as string;
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: impId },
      body: {
        expectedVersion: await versionOf(impId),
        accounts: [
          {
            code: '1100',
            name: 'Bank',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: 'bank',
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '0500',
            name: 'Eigen vermogen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: 'retained_earnings',
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '0700',
            name: 'Privé',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '1800',
            name: 'Overige schulden',
            type: 'liability',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '9000',
            name: 'Overige kosten',
            type: 'expense',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    await postJournal(impId, '2026-02-15', [
      line('0500', 0, 50_000),
      line('0700', 10_000, 0),
      line('1800', 0, 20_000),
      line('9000', 5_000, 0),
      line('1100', 55_000, 0),
    ]);
    const impReport = await apiCall('finance.reportsAccountant', {
      query: { administrationId: impId, from: '2026-01-01', to: '2026-12-31' },
    });
    expect(
      impReport.items.filter(
        (i: { kind: string; reason?: string }) =>
          i.kind === 'left_behind_balance' && i.reason === 'bv_account_on_eenmanszaak',
      ),
    ).toEqual([]);

    // On an imported-chart eenmanszaak (`chartTemplate: null`), 0700 IS flagged when it carries `current_account`.
    await db()
      .update(financeAccounts)
      .set({ type: 'liability', role: 'current_account' })
      .where(and(eq(financeAccounts.adminId, impId), eq(financeAccounts.code, '0700')));
    const impReportWithCa = await apiCall('finance.reportsAccountant', {
      query: { administrationId: impId, from: '2026-01-01', to: '2026-12-31' },
    });
    const impBvItems = impReportWithCa.items.filter(
      (i: { kind: string; reason?: string }) =>
        i.kind === 'left_behind_balance' && i.reason === 'bv_account_on_eenmanszaak',
    );
    expect(impBvItems.map((i: { accountCode: string }) => i.accountCode)).toEqual(['0700']);
  });
});

describe('3. Quick answers Money to you / Money from you, tax ordering, BSN safety, incoming VAT note, doc rule, and chart changes', () => {
  it('orders tax-office lines right, guards direction/form/minor, scrubs BSN, supersedes fallback, notes incoming VAT, checks docs, and frees drafts on chart change', async () => {
    const ez = await apiCall('finance.administrationsCreate', {
      body: adminBody('Studio Answers'),
    });
    const ezId = ez.administration.id as string;
    const bank = await addBank(ezId, 'NL93ABNA0123456703', 'Zakelijk', '1100');

    const bv = await apiCall('finance.administrationsCreate', {
      body: adminBody('BvAnswers', {
        legalName: 'BvAnswers B.V.',
        legalForm: 'B.V.',
        formKind: 'bv',
        chart: 'nl_small_business',
      }),
    });
    const bvId = bv.administration.id as string;
    const bvBank = await addBank(bvId, 'NL66ABNA0123456704', 'BV Bank', '1100');

    // 1. Tax-office outgoing line on eenmanszaak: Money to you is FIRST when there's no exact 5g / payroll match.
    const taxOutId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -145_000,
      bookingDate: '2026-05-15',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX_IBAN,
      description: 'BSN 123456789 IB 2026 voorlopige aanslag 998877665544',
    });
    const taxOutChoices = await apiCall('finance.bankAnswers', { params: { bankLineId: taxOutId } });
    expect(taxOutChoices.choices[0]?.answer).toBe('money_to_you');
    expect(taxOutChoices.choices.map((c: { answer: string }) => c.answer)).not.toContain('vpb');
    expect(taxOutChoices.choices.map((c: { answer: string }) => c.answer)).not.toContain('current_account');
    expect(taxOutChoices.choices.map((c: { answer: string }) => c.answer)).not.toContain('money_from_you');

    // Below minor 43, finance.bankAnswers omits money_to_you.
    const taxOutChoices40 = await apiCall(
      'finance.bankAnswers',
      { params: { bankLineId: taxOutId } },
      FINANCE_ANSWERS_MINOR,
    );
    expect(taxOutChoices40.choices.map((c: { answer: string }) => c.answer)).not.toContain('money_to_you');

    // Refuses wrong direction (money_from_you on outgoing) and BV-only answer (current_account on eenmanszaak).
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: taxOutId },
        body: { answer: 'money_from_you', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: taxOutId },
        body: { answer: 'current_account', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ code: 'conflict' });

    // BV never gets money_to_you in picker or command.
    const bvOutId = await seedBankLine({
      adminId: bvId,
      bankAccountId: bvBank.id,
      amount: -25_000,
      bookingDate: '2026-05-15',
      counterpartyName: 'Owner',
      description: 'Prive',
    });
    const bvChoices = await apiCall('finance.bankAnswers', { params: { bankLineId: bvOutId } });
    expect(bvChoices.choices.map((c: { answer: string }) => c.answer)).not.toContain('money_to_you');
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: bvOutId },
        body: { answer: 'money_to_you', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ code: 'conflict' });

    // Seed an unedited fallback draft on taxOutId via bankAct, then supersede it with money_to_you via expectedDraft.
    const fb = await apiCall('finance.bankAct', {
      params: { bankLineId: taxOutId },
      body: { action: 'propose', expectedDraft: null },
    });
    const answeredOut = await apiCall('finance.bankAnswer', {
      params: { bankLineId: taxOutId },
      body: {
        answer: 'money_to_you',
        expectedDraft: { id: fb.proposal.id, version: fb.proposal.version },
      },
    });
    expect(answeredOut.proposal.origin).toEqual({ kind: 'answer', answer: 'money_to_you' });
    // Tax-office line: description scrubs BSN/assessment number; VAT is none; debits 0560.
    expect(answeredOut.proposal.description).toBe('Money to you · personal tax');
    expect(answeredOut.proposal.description).not.toContain('123456789');
    expect(answeredOut.proposal.description).not.toContain('998877665544');
    const privLine = answeredOut.proposal.lines.find((l: ProposalLine) => l.accountCode === '0560');
    expect(privLine).toMatchObject({ debit: 145_000, credit: 0, vatCode: 'none' });

    // Approve taxOutId so we can check For your accountant + CSV later.
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: answeredOut.proposal.id },
      body: { expectedVersion: answeredOut.proposal.version, idempotencyKey: key() },
    });

    // 2. Complete own 5g puts VAT first (for every form); on the cash scheme, only the accountant's 5g counts.
    await postJournal(ezId, '2026-02-15', [
      line('1300', 121_000, 0),
      line('8000', 0, 100_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 100_000 }),
      line('1500', 0, 21_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 100_000 }),
    ]);
    const vatMatchLineId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -21_000,
      bookingDate: '2026-04-20',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX_IBAN,
      description: 'BTW of IB 2026',
    });
    // Without an accountant's return, Whombat's own complete 5g (€210) puts VAT first (for eenmanszaak and BV alike).
    const own5gChoices = await apiCall('finance.bankAnswers', {
      params: { bankLineId: vatMatchLineId },
    });
    expect(own5gChoices.choices[0]?.answer).toBe('vat');
    expect(own5gChoices.choices[0]?.matched5g).toBe(true);
    expect(own5gChoices.choices[1]?.answer).toBe('money_to_you');

    await postJournal(bvId, '2026-02-15', [
      line('1300', 121_000, 0),
      line('8000', 0, 100_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 100_000 }),
      line('1500', 0, 21_000, { vatCode: 'nl_high', vatRate: '21', vatBase: 100_000 }),
    ]);
    const bvVatMatchLineId = await seedBankLine({
      adminId: bvId,
      bankAccountId: bvBank.id,
      amount: -21_000,
      bookingDate: '2026-04-20',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX_IBAN,
      description: 'BTW Q1 2026',
    });
    const bvOwn5gChoices = await apiCall('finance.bankAnswers', {
      params: { bankLineId: bvVatMatchLineId },
    });
    expect(bvOwn5gChoices.choices[0]?.answer).toBe('vat');
    expect(bvOwn5gChoices.choices[0]?.matched5g).toBe(true);

    // On the cash scheme, Whombat's own invoice-date 5g does NOT count: Money to you comes first until the
    // accountant's 5g is entered.
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: ezId },
      body: { expectedVersion: await versionOf(ezId), changes: { vatCashScheme: true } },
    });
    const cashNoRefChoices = await apiCall('finance.bankAnswers', {
      params: { bankLineId: vatMatchLineId },
    });
    expect(cashNoRefChoices.choices[0]?.answer).toBe('money_to_you');
    const cashVatBefore = cashNoRefChoices.choices.find((c: { answer: string }) => c.answer === 'vat');
    expect(cashVatBefore?.matched5g).toBe(false);

    // Once the accountant's 5g reference return is entered for 2026-Q1, VAT beats Money to you even on the cash scheme.
    await db().insert(financeReferenceVat).values({
      burrowId: TEST_BURROW_ID,
      adminId: ezId,
      periodKey: '2026-Q1',
      rubric: '5g',
      vat: 21_000,
      source: 'manual',
      updatedAt: now(),
    });
    const cashWithRefChoices = await apiCall('finance.bankAnswers', {
      params: { bankLineId: vatMatchLineId },
    });
    expect(cashWithRefChoices.choices[0]?.answer).toBe('vat');
    expect(cashWithRefChoices.choices[0]?.matched5g).toBe(true);
    expect(cashWithRefChoices.choices[1]?.answer).toBe('money_to_you');

    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: ezId },
      body: { expectedVersion: await versionOf(ezId), changes: { vatCashScheme: false } },
    });

    // 3. Incoming Belastingdienst line: Money from you is first, gets incoming_not_counted_vat readyNote, approves via Book all.
    const taxInId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 32_500,
      bookingDate: '2026-06-10',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX_IBAN,
      description: 'Teruggaaf IB 987654321',
    });
    const taxInChoices = await apiCall('finance.bankAnswers', { params: { bankLineId: taxInId } });
    expect(taxInChoices.choices[0]?.answer).toBe('money_from_you');
    expect(taxInChoices.choices.map((c: { answer: string }) => c.answer)).not.toContain('money_to_you');

    const answeredIn = await apiCall('finance.bankAnswer', {
      params: { bankLineId: taxInId },
      body: { answer: 'money_from_you', expectedDraft: null },
    });
    expect(answeredIn.proposal.description).toBe('Money from you · personal tax');
    expect(answeredIn.proposal.description).not.toContain('987654321');
    expect(answeredIn.proposal.readyNotes).toEqual([{ code: 'incoming_not_counted_vat' }]);
    const depLine = answeredIn.proposal.lines.find((l: ProposalLine) => l.accountCode === '0570');
    expect(depLine).toMatchObject({ debit: 0, credit: 32_500, vatCode: 'none' });

    // Appears in ready (not look) and approves via Book all (`bookAll: { pressId }`).
    const todoBeforeBookAll = await apiCall('finance.todo', {
      query: { administrationId: ezId, limit: 50 },
    });
    const inTodo = todoBeforeBookAll.items.find(
      (i: { proposal?: { id: string } | null }) => i.proposal?.id === answeredIn.proposal.id,
    );
    expect(inTodo?.group).toBe('ready');
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: answeredIn.proposal.id },
      body: {
        expectedVersion: answeredIn.proposal.version,
        idempotencyKey: key(),
        bookAll: { pressId: `ba_${randomBytes(6).toString('hex')}` },
      },
    });

    // 4. Document rule both ways on money_to_you:
    const cpId = await seedCounterparty(ezId, 'Leverancier BV', 'NL91ABNA0417164300');
    // 4a. Unbooked document fitting amount/date adds `document_unbooked` look reason.
    await seedDossier({
      adminId: ezId,
      counterpartyId: cpId,
      supplierName: 'Leverancier BV',
      invoiceNumber: 'INV-UNBOOKED-1',
      issueDate: '2026-06-05',
      totalGross: 48_000,
      status: 'ready',
    });
    const unbookedLineId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -48_000,
      bookingDate: '2026-06-12',
      counterpartyName: 'Leverancier BV',
      description: 'Betaling',
    });
    const ansUnbooked = await apiCall('finance.bankAnswer', {
      params: { bankLineId: unbookedLineId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    expect(
      ansUnbooked.proposal.lookReasons.some((r: { code: string }) => r.code === 'document_unbooked'),
    ).toBe(true);

    // 4b. Booked open invoice fitting amount/date adds `invoice_booked_use_pays` and Pays an invoice supersedes in one tap.
    const { dossierId: bookedDossierId } = await seedDossier({
      adminId: ezId,
      counterpartyId: cpId,
      supplierName: 'Leverancier BV',
      invoiceNumber: 'INV-BOOKED-1',
      issueDate: '2026-06-01',
      totalGross: 62_000,
      status: 'ready',
    });
    const itemRef = `${cpId}:INV-BOOKED-1`;
    await postJournal(
      ezId,
      '2026-06-01',
      [line('4200', 62_000, 0), line('1600', 0, 62_000, { counterpartyId: cpId, itemRef })],
      { kind: 'purchase', counterpartyId: cpId, invoiceNumber: 'INV-BOOKED-1', dossierId: bookedDossierId },
    );
    const bookedLineId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -62_000,
      bookingDate: '2026-06-15',
      counterpartyName: 'Leverancier BV',
      description: 'Overschrijving',
    });
    const ansBooked = await apiCall('finance.bankAnswer', {
      params: { bankLineId: bookedLineId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    expect(
      ansBooked.proposal.lookReasons.some((r: { code: string }) => r.code === 'invoice_booked_use_pays'),
    ).toBe(true);
    // Book all refuses with `needs_look` because a fitting invoice is already booked and open.
    await expect(
      apiCall('finance.proposalsApprove', {
        params: { proposalId: ansBooked.proposal.id },
        body: {
          expectedVersion: ansBooked.proposal.version,
          idempotencyKey: key(),
          bookAll: { pressId: `ba_${randomBytes(6).toString('hex')}` },
        },
      }),
    ).rejects.toMatchObject({
      extra: { details: { code: 'needs_look', reason: { code: 'invoice_booked_use_pays' } } },
    });
    const paid = await apiCall('finance.bankPayItem', {
      params: { bankLineId: bookedLineId },
      body: {
        side: 'payable',
        itemRef,
        dossierId: bookedDossierId,
        applied: 62_000,
        open: 62_000,
        replacesDraft: { id: ansBooked.proposal.id, version: ansBooked.proposal.version },
      },
    });
    expect(paid.proposal.origin).toEqual({ kind: 'pays_item' });

    // 5. Answers follow the chart: moving private_withdrawals frees unedited money_to_you, keeps edited draft.
    const freeLineId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -12_000,
      bookingDate: '2026-06-18',
      counterpartyName: 'Prive',
      description: 'Opname onbewerkt',
    });
    const editLineId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -13_000,
      bookingDate: '2026-06-18',
      counterpartyName: 'Prive',
      description: 'Opname bewerkt',
    });
    const freeDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: freeLineId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    const editDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: editLineId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    const edited = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: editDraft.proposal.id,
      expectedVersion: editDraft.proposal.version,
      description: 'Owner edited note',
      entryDate: '2026-06-18',
      lines: editDraft.proposal.lines,
    });
    expect(edited.status).toBe('ok');

    // Clear private_withdrawals from 0560: unedited money_to_you draft is freed, edited stays.
    const cleared = await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0560',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    expect(cleared.freedAnswerDrafts).toBeGreaterThanOrEqual(2); // freeDraft + ansUnbooked
    const [freePropAfter] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, freeDraft.proposal.id));
    const [editPropAfter] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, editDraft.proposal.id));
    expect(freePropAfter?.status).toBe('superseded');
    expect(editPropAfter?.status).toBe('draft');
    const [freeLineAfter] = await db()
      .select()
      .from(financeBankLines)
      .where(eq(financeBankLines.id, freeLineId));
    expect(freeLineAfter?.status).toBe('new');
    expect(freeLineAfter?.proposalId).toBeNull();

    // 6. Stale picker & unedited approval recheck live own-account rule on both private answers.
    const savingsIban = 'NL12ABNA0123456706';
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0560',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: 'private_withdrawals',
            activeFrom: null,
            activeUntil: null,
          },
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
    // Lines arrive before the savings account is registered in Finance:
    const staleOutId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -50_000,
      bookingDate: '2026-06-20',
      counterpartyName: 'Spaarrekening',
      counterpartyIban: savingsIban,
      description: 'Naar sparen',
    });
    const staleInId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 50_000,
      bookingDate: '2026-06-21',
      counterpartyName: 'Spaarrekening',
      counterpartyIban: savingsIban,
      description: 'Van sparen',
    });
    const preDraftOutId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -40_000,
      bookingDate: '2026-06-22',
      counterpartyName: 'Spaarrekening',
      counterpartyIban: savingsIban,
      description: 'Naar sparen eerder concept',
    });
    const preDraftInId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 40_000,
      bookingDate: '2026-06-23',
      counterpartyName: 'Spaarrekening',
      counterpartyIban: savingsIban,
      description: 'Van sparen eerder concept',
    });
    // Draft preDraftOutId and preDraftInId while savings is not yet registered:
    const preOutDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: preDraftOutId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    const preInDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: preDraftInId },
      body: { answer: 'money_from_you', expectedDraft: null },
    });
    // Now register the savings account on the same eenmanszaak (as if on another device):
    await addBank(ezId, savingsIban, 'Spaarrekening', '1110');
    // Stale picker submitting private answers on own-account lines is refused:
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: staleOutId },
        body: { answer: 'money_to_you', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'in_use', reason: 'own_account_line' } } });
    await expect(
      apiCall('finance.bankAnswer', {
        params: { bankLineId: staleInId },
        body: { answer: 'money_from_you', expectedDraft: null },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'in_use', reason: 'own_account_line' } } });
    // Approving unedited private drafts that now name an own account is also refused, and To do surfaces own_account_line:
    const todoOwn = await apiCall('finance.todo', {
      query: { administrationId: ezId, limit: 50 },
    });
    const ownOutTodo = todoOwn.items.find(
      (i: { proposal?: { id: string } | null }) => i.proposal?.id === preOutDraft.proposal.id,
    );
    const ownInTodo = todoOwn.items.find(
      (i: { proposal?: { id: string } | null }) => i.proposal?.id === preInDraft.proposal.id,
    );
    expect(
      ownOutTodo?.proposal?.lookReasons?.some((r: { code: string }) => r.code === 'own_account_line'),
    ).toBe(true);
    expect(
      ownInTodo?.proposal?.lookReasons?.some((r: { code: string }) => r.code === 'own_account_line'),
    ).toBe(true);
    await expect(
      apiCall('finance.proposalsApprove', {
        params: { proposalId: preOutDraft.proposal.id },
        body: { expectedVersion: preOutDraft.proposal.version, idempotencyKey: key() },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'draft_outdated', reason: 'own_account_line' } } });
    await expect(
      apiCall('finance.proposalsApprove', {
        params: { proposalId: preInDraft.proposal.id },
        body: { expectedVersion: preInDraft.proposal.version, idempotencyKey: key() },
      }),
    ).rejects.toMatchObject({ extra: { details: { code: 'draft_outdated', reason: 'own_account_line' } } });

    // 7. Tax reference with NO counterparty IBAN never reaches draft/entry/CSV (both directions).
    const noIbanOutId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -18_000,
      bookingDate: '2026-06-24',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: null,
      description: 'Betalingskenmerk 1234.5678.9012.3456 BSN 112233445',
    });
    const noIbanInId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 19_000,
      bookingDate: '2026-06-25',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: null,
      description: 'Teruggaaf aanslagnummer 9876.5432.1098.7654 RSIN 554433221',
    });
    const noIbanOutDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: noIbanOutId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    const noIbanInDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: noIbanInId },
      body: { answer: 'money_from_you', expectedDraft: null },
    });
    expect(noIbanOutDraft.proposal.description).toBe('Money to you');
    expect(noIbanInDraft.proposal.description).toBe('Money from you');
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: noIbanOutDraft.proposal.id },
      body: { expectedVersion: noIbanOutDraft.proposal.version, idempotencyKey: key() },
    });
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: noIbanInDraft.proposal.id },
      body: { expectedVersion: noIbanInDraft.proposal.version, idempotencyKey: key() },
    });
    const [ezAnsRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, ezId));
    if (!ezAnsRow) throw new Error('missing ezAnsRow');
    const noIbanCsv = await financeCsv(
      db(),
      ezAnsRow,
      { report: 'accountant', from: '2026-01-01', to: '2026-12-31' },
      '2026-06-30',
    );
    expect(noIbanCsv.csv).not.toContain('1234');
    expect(noIbanCsv.csv).not.toContain('112233445');
    expect(noIbanCsv.csv).not.toContain('9876');
    expect(noIbanCsv.csv).not.toContain('554433221');

    // 7b. BV Current account with you uses fixed descriptions too, so a BSN in a payment reference never reaches the
    //     entry or CSV, with or without a tax-office IBAN.
    const bvNoIbanId = await seedBankLine({
      adminId: bvId,
      bankAccountId: bvBank.id,
      amount: -16_000,
      bookingDate: '2026-06-24',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: null,
      description: 'Betalingskenmerk 4321.8765.2109.6543 BSN 998877661',
    });
    const bvTaxIbanId = await seedBankLine({
      adminId: bvId,
      bankAccountId: bvBank.id,
      amount: -17_000,
      bookingDate: '2026-06-25',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX_IBAN,
      description: 'IB 2026 aanslag 556677889900 BSN 887766552',
    });
    const bvNoIbanDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: bvNoIbanId },
      body: { answer: 'current_account', expectedDraft: null },
    });
    const bvTaxIbanDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: bvTaxIbanId },
      body: { answer: 'current_account', expectedDraft: null },
    });
    expect(bvNoIbanDraft.proposal.description).toBe('Current account');
    expect(bvTaxIbanDraft.proposal.description).toBe('Current account · personal tax');
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: bvNoIbanDraft.proposal.id },
      body: { expectedVersion: bvNoIbanDraft.proposal.version, idempotencyKey: key() },
    });
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: bvTaxIbanDraft.proposal.id },
      body: { expectedVersion: bvTaxIbanDraft.proposal.version, idempotencyKey: key() },
    });
    const [bvAnsRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, bvId));
    if (!bvAnsRow) throw new Error('missing bvAnsRow');
    const bvCsv = await financeCsv(
      db(),
      bvAnsRow,
      { report: 'accountant', from: '2026-01-01', to: '2026-12-31' },
      '2026-06-30',
    );
    expect(bvCsv.csv).not.toContain('4321');
    expect(bvCsv.csv).not.toContain('998877661');
    expect(bvCsv.csv).not.toContain('556677889900');
    expect(bvCsv.csv).not.toContain('887766552');

    // 8. Changing formKind from eenmanszaak to BV frees pending unedited money_to_you & money_from_you drafts.
    const formSwitchOutId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -8_000,
      bookingDate: '2026-06-26',
      counterpartyName: 'Prive',
      description: 'Opname voor rechtsvormwissel',
    });
    const formSwitchInId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 9_000,
      bookingDate: '2026-06-26',
      counterpartyName: 'Prive',
      description: 'Storting voor rechtsvormwissel',
    });
    const fsOutDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: formSwitchOutId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    const fsInDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: formSwitchInId },
      body: { answer: 'money_from_you', expectedDraft: null },
    });
    const switchedToBv = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: ezId },
      body: { expectedVersion: await versionOf(ezId), changes: { formKind: 'bv' } },
    });
    expect(switchedToBv.freedAnswerDrafts).toBeGreaterThanOrEqual(2);
    const [fsOutAfter] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, fsOutDraft.proposal.id));
    const [fsInAfter] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, fsInDraft.proposal.id));
    expect(fsOutAfter?.status).toBe('superseded');
    expect(fsInAfter?.status).toBe('superseded');
  });
});

describe('4. For your accountant (private_movement, CSV, later-booked invoice) and Overview for eenmanszaak', () => {
  it('lists private_movement in report & CSV, omits edited-to-expense entries, flags later-booked invoice, and sets Overview beforeCorporateTax false + VAT incomingOtherAnswers', async () => {
    // Compute today in the burrow's timezone (matching overview.ts) and start the business in the current year.
    const [burrowRow] = await db()
      .select({ timeZone: burrows.timeZone })
      .from(burrows)
      .where(eq(burrows.id, TEST_BURROW_ID));
    const today = dayIn(t.services.clock(), burrowRow?.timeZone ?? 'Europe/Amsterdam');
    const currentYear = today.slice(0, 4);

    const ez = await apiCall('finance.administrationsCreate', {
      body: adminBody('Studio Report', { startDate: `${currentYear}-01-01` }),
    });
    const ezId = ez.administration.id as string;
    const bank = await addBank(ezId, 'NL39ABNA0123456705', 'Zakelijk', '1100');

    // 1. Posted Money to you (tax-office line) + Money from you (incoming).
    const outId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -95_000,
      bookingDate: today,
      counterpartyName: 'Belastingdienst',
      counterpartyIban: TAX_IBAN,
      description: 'IB 555666777 aanslag',
    });
    const outDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: outId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: outDraft.proposal.id },
      body: { expectedVersion: outDraft.proposal.version, idempotencyKey: key() },
    });

    const inId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 40_000,
      bookingDate: today,
      counterpartyName: 'Prive rekening',
      description: 'Bijstorting',
    });
    const inDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: inId },
      body: { answer: 'money_from_you', expectedDraft: null },
    });
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: inDraft.proposal.id },
      body: { expectedVersion: inDraft.proposal.version, idempotencyKey: key() },
    });

    // 2. A money_to_you draft edited by owner onto an expense account (4200): must NOT appear in private_movement.
    const editedToExpId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -11_000,
      bookingDate: today,
      counterpartyName: 'Winkel',
      description: 'Kantoor',
    });
    const expDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: editedToExpId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    const updatedExp = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: expDraft.proposal.id,
      expectedVersion: expDraft.proposal.version,
      description: 'Toch zakelijke kosten',
      entryDate: today,
      lines: [line('4200', 11_000, 0), line('1100', 0, 11_000, { bankLineId: editedToExpId })],
    });
    expect(updatedExp.status).toBe('ok');
    if (updatedExp.status !== 'ok') return;
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: updatedExp.result.id },
      body: { expectedVersion: updatedExp.result.version, idempotencyKey: key() },
    });

    // 3. A posted money_to_you entry matching an invoice booked AFTER it -> `answer_fits_document` on accountant report!
    const cpId = await seedCounterparty(ezId, 'Later Supplier BV');
    const laterLineId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -77_000,
      bookingDate: `${currentYear}-01-15`,
      counterpartyName: 'Later Supplier BV',
      description: 'Betaling 770',
    });
    const laterDraft = await apiCall('finance.bankAnswer', {
      params: { bankLineId: laterLineId },
      body: { answer: 'money_to_you', expectedDraft: null },
    });
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: laterDraft.proposal.id },
      body: { expectedVersion: laterDraft.proposal.version, idempotencyKey: key() },
    });
    // Now book the invoice AFTER the bank line was booked as money_to_you.
    const { dossierId: laterDossierId } = await seedDossier({
      adminId: ezId,
      counterpartyId: cpId,
      supplierName: 'Later Supplier BV',
      invoiceNumber: 'INV-LATER-77',
      issueDate: `${currentYear}-01-10`,
      totalGross: 77_000,
      status: 'ready',
    });
    await postJournal(
      ezId,
      `${currentYear}-01-10`,
      [
        line('4200', 77_000, 0),
        line('1600', 0, 77_000, { counterpartyId: cpId, itemRef: `${cpId}:INV-LATER-77` }),
      ],
      { kind: 'purchase', counterpartyId: cpId, invoiceNumber: 'INV-LATER-77', dossierId: laterDossierId },
    );

    // Check For your accountant report.
    const report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: `${currentYear}-01-01`, to: `${currentYear}-12-31` },
    });
    const privItems = report.items.filter((i: { kind: string }) => i.kind === 'private_movement');
    expect(privItems).toHaveLength(3); // outId, inId, laterLineId (NOT editedToExpId!)
    expect(
      privItems.some(
        (i: { direction: string; debit: number }) => i.direction === 'to_you' && i.debit === 95_000,
      ),
    ).toBe(true);
    expect(
      privItems.some(
        (i: { direction: string; credit: number }) => i.direction === 'from_you' && i.credit === 40_000,
      ),
    ).toBe(true);
    expect(privItems.some((i: { debit: number }) => i.debit === 11_000)).toBe(false);
    // No BSN leaked into report descriptions.
    expect(JSON.stringify(report.items)).not.toContain('555666777');

    // Later-booked invoice check fires for money_to_you!
    const docFit = report.items.find((i: { kind: string }) => i.kind === 'answer_fits_document');
    expect(docFit).toMatchObject({
      kind: 'answer_fits_document',
      answer: 'money_to_you',
      invoiceNumber: 'INV-LATER-77',
    });

    // Check accountant CSV contains private withdrawal & private deposit, and no BSN.
    const [ezRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, ezId));
    if (!ezRow) throw new Error('missing ez admin row');
    const csv = await financeCsv(
      db(),
      ezRow,
      {
        report: 'accountant',
        from: `${currentYear}-01-01`,
        to: `${currentYear}-12-31`,
      },
      today,
    );
    expect(csv.csv).toContain('private withdrawal');
    expect(csv.csv).toContain('private deposit');
    expect(csv.csv).not.toContain('555666777');

    // Check Overview for eenmanszaak: beforeCorporateTax is false, incomingOtherAnswers >= 1.
    const overview = await apiCall('finance.overview', {});
    const ezFig = overview.businesses.find((b: { administrationId: string }) => b.administrationId === ezId);
    expect(ezFig?.result.beforeCorporateTax).toBe(false);
    expect(ezFig?.vat?.incomingOtherAnswers).toBe(1);

    // VAT report for that same period also reports incomingOtherAnswers === 1.
    const vat = await apiCall('finance.reportsVat', {
      query: { administrationId: ezId, period: ezFig.vat.period },
    });
    expect(vat.incomingOtherAnswers).toBe(1);

    // 4. Role-classified hand-booked lines take direction from which way money went, not from the account's role:
    //    incoming refund hand-booked onto 0560 (private_withdrawals) -> `from_you`;
    //    outgoing payment hand-booked onto 0570 (private_deposits) -> `to_you`.
    const handRefundId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 22_000,
      bookingDate: `${currentYear}-01-20`,
      counterpartyName: 'Belastingdienst',
      description: 'Teruggaaf handmatig op 0560',
    });
    const handRefundProp = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: ezId,
      kind: 'bank',
      entryDate: `${currentYear}-01-20`,
      description: 'Hand-booked refund on 0560',
      counterpartyId: null,
      invoiceNumber: null,
      bankLineId: handRefundId,
      lines: [line('1100', 22_000, 0, { bankLineId: handRefundId }), line('0560', 0, 22_000)],
    });
    expect(handRefundProp.status).toBe('ok');
    if (handRefundProp.status !== 'ok') return;
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: handRefundProp.result.id })
      .where(eq(financeBankLines.id, handRefundId));
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: handRefundProp.result.id },
      body: { expectedVersion: handRefundProp.result.version, idempotencyKey: key() },
    });

    const handDrawId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -23_000,
      bookingDate: `${currentYear}-01-21`,
      counterpartyName: 'Prive',
      description: 'Opname handmatig op 0570',
    });
    const handDrawProp = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: ezId,
      kind: 'bank',
      entryDate: `${currentYear}-01-21`,
      description: 'Hand-booked draw on 0570',
      counterpartyId: null,
      invoiceNumber: null,
      bankLineId: handDrawId,
      lines: [line('1100', 0, 23_000, { bankLineId: handDrawId }), line('0570', 23_000, 0)],
    });
    expect(handDrawProp.status).toBe('ok');
    if (handDrawProp.status !== 'ok') return;
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: handDrawProp.result.id })
      .where(eq(financeBankLines.id, handDrawId));
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: handDrawProp.result.id },
      body: { expectedVersion: handDrawProp.result.version, idempotencyKey: key() },
    });

    const reportAfterHand = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: `${currentYear}-01-01`, to: `${currentYear}-12-31` },
    });
    const handRefundItem = reportAfterHand.items.find(
      (i: { kind: string; bankLineId?: string | null }) =>
        i.kind === 'private_movement' && i.bankLineId === handRefundId,
    );
    const handDrawItem = reportAfterHand.items.find(
      (i: { kind: string; bankLineId?: string | null }) =>
        i.kind === 'private_movement' && i.bankLineId === handDrawId,
    );
    expect(handRefundItem).toMatchObject({
      accountCode: '0560',
      direction: 'from_you',
      debit: 0,
      credit: 22_000,
    });
    expect(handDrawItem).toMatchObject({
      accountCode: '0570',
      direction: 'to_you',
      debit: 23_000,
      credit: 0,
    });

    // 4b. Split entries take private direction from the private line's own debit/credit flow:
    //     €120 sale, €100 to the bank, €20 kept by the owner (debit on 0560) -> Money to you (`to_you`);
    //     €120 bill, €100 from the bank, €20 paid privately (credit on 0570) -> Money from you (`from_you`).
    const splitInId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: 10_000,
      bookingDate: `${currentYear}-01-22`,
      counterpartyName: 'Klant BV',
      description: 'Inkomende split',
    });
    const splitProp = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: ezId,
      kind: 'bank',
      entryDate: `${currentYear}-01-22`,
      description: 'Split incoming with private debit',
      counterpartyId: null,
      invoiceNumber: null,
      bankLineId: splitInId,
      lines: [
        line('1100', 10_000, 0, { bankLineId: splitInId }),
        line('8000', 0, 12_000),
        line('0560', 2_000, 0),
      ],
    });
    expect(splitProp.status).toBe('ok');
    if (splitProp.status !== 'ok') return;
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: splitProp.result.id })
      .where(eq(financeBankLines.id, splitInId));
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: splitProp.result.id },
      body: { expectedVersion: splitProp.result.version, idempotencyKey: key() },
    });
    const splitOutId = await seedBankLine({
      adminId: ezId,
      bankAccountId: bank.id,
      amount: -10_000,
      bookingDate: `${currentYear}-01-22`,
      counterpartyName: 'Leverancier BV',
      description: 'Uitgaande split',
    });
    const splitOutProp = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: ezId,
      kind: 'bank',
      entryDate: `${currentYear}-01-22`,
      description: 'Split outgoing with private credit',
      counterpartyId: null,
      invoiceNumber: null,
      bankLineId: splitOutId,
      lines: [
        line('1100', 0, 10_000, { bankLineId: splitOutId }),
        line('4200', 12_000, 0),
        line('0570', 0, 2_000),
      ],
    });
    expect(splitOutProp.status).toBe('ok');
    if (splitOutProp.status !== 'ok') return;
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: splitOutProp.result.id })
      .where(eq(financeBankLines.id, splitOutId));
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: splitOutProp.result.id },
      body: { expectedVersion: splitOutProp.result.version, idempotencyKey: key() },
    });
    const reportAfterSplit = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: `${currentYear}-01-01`, to: `${currentYear}-12-31` },
    });
    const splitItem = reportAfterSplit.items.find(
      (i: { kind: string; bankLineId?: string | null }) =>
        i.kind === 'private_movement' && i.bankLineId === splitInId,
    );
    expect(splitItem).toMatchObject({
      accountCode: '0560',
      direction: 'to_you',
      debit: 2_000,
      credit: 0,
    });
    const splitOutItem = reportAfterSplit.items.find(
      (i: { kind: string; bankLineId?: string | null }) =>
        i.kind === 'private_movement' && i.bankLineId === splitOutId,
    );
    expect(splitOutItem).toMatchObject({
      accountCode: '0570',
      direction: 'from_you',
      debit: 0,
      credit: 2_000,
    });

    // 4c. Imported-chart eenmanszaak reusing code 0700 for `private_withdrawals` classifies a hand-booked
    //     withdrawal as `private_movement` (never `current_account`), and an unroled 0700 on an imported chart
    //     is not treated as `current_account`.
    const reused0700Biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('Reused0700Ez', { chart: 'empty', startDate: `${currentYear}-01-01` }),
    });
    const r07Id = reused0700Biz.administration.id as string;
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: r07Id },
      body: {
        expectedVersion: await versionOf(r07Id),
        accounts: [
          {
            code: '1100',
            name: 'Bank',
            type: 'asset',
            rgsCode: null,
            defaultVatCode: null,
            role: 'bank',
            activeFrom: null,
            activeUntil: null,
          },
          {
            code: '0700',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: 'private_withdrawals',
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    const r07Bank = await addBank(r07Id, 'NL82ABNA0123456707', 'Zakelijk', '1100');
    const r07LineId = await seedBankLine({
      adminId: r07Id,
      bankAccountId: r07Bank.id,
      amount: -15_000,
      bookingDate: `${currentYear}-01-23`,
      counterpartyName: 'Prive',
      description: 'Handmatige opname op 0700',
    });
    const r07Prop = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: r07Id,
      kind: 'bank',
      entryDate: `${currentYear}-01-23`,
      description: 'Hand-booked withdrawal on reused 0700',
      counterpartyId: null,
      invoiceNumber: null,
      bankLineId: r07LineId,
      lines: [line('1100', 0, 15_000, { bankLineId: r07LineId }), line('0700', 15_000, 0)],
    });
    expect(r07Prop.status).toBe('ok');
    if (r07Prop.status !== 'ok') return;
    await db()
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: r07Prop.result.id })
      .where(eq(financeBankLines.id, r07LineId));
    await apiCall('finance.proposalsApprove', {
      params: { proposalId: r07Prop.result.id },
      body: { expectedVersion: r07Prop.result.version, idempotencyKey: key() },
    });
    const r07Report = await apiCall('finance.reportsAccountant', {
      query: { administrationId: r07Id, from: `${currentYear}-01-01`, to: `${currentYear}-12-31` },
    });
    expect(r07Report.items.filter((i: { kind: string }) => i.kind === 'current_account')).toEqual([]);
    expect(
      r07Report.items.find(
        (i: { kind: string; bankLineId?: string | null }) =>
          i.kind === 'private_movement' && i.bankLineId === r07LineId,
      ),
    ).toMatchObject({
      accountCode: '0700',
      direction: 'to_you',
      debit: 15_000,
      credit: 0,
    });
    const [r07Row] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, r07Id));
    if (!r07Row) throw new Error('missing r07Row');
    const r07Csv = await financeCsv(
      db(),
      r07Row,
      { report: 'accountant', from: `${currentYear}-01-01`, to: `${currentYear}-12-31` },
      today,
    );
    expect(r07Csv.csv).toContain('private withdrawal');
    expect(r07Csv.csv).not.toContain('current account');

    // Clearing the private role on an imported chart's 0700 leaves it unclassified (0700 is current account
    // only on the BV chart `nl_small_business`).
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: r07Id },
      body: {
        expectedVersion: await versionOf(r07Id),
        accounts: [
          {
            code: '0700',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    const r07ReportUnroled = await apiCall('finance.reportsAccountant', {
      query: { administrationId: r07Id, from: `${currentYear}-01-01`, to: `${currentYear}-12-31` },
    });
    expect(r07ReportUnroled.items.filter((i: { kind: string }) => i.kind === 'current_account')).toEqual([]);

    // 5. Clearing private_withdrawals from 0560 later keeps already-posted v1 money_to_you entries listed.
    await apiCall('finance.accountsUpsert', {
      params: { administrationId: ezId },
      body: {
        expectedVersion: await versionOf(ezId),
        accounts: [
          {
            code: '0560',
            name: 'Privé-opnamen',
            type: 'equity',
            rgsCode: null,
            defaultVatCode: null,
            role: null,
            activeFrom: null,
            activeUntil: null,
          },
        ],
      },
    });
    const reportAfterRoleClear = await apiCall('finance.reportsAccountant', {
      query: { administrationId: ezId, from: `${currentYear}-01-01`, to: `${currentYear}-12-31` },
    });
    expect(
      reportAfterRoleClear.items.some(
        (i: { kind: string; bankLineId?: string | null; direction?: string }) =>
          i.kind === 'private_movement' && i.bankLineId === outId && i.direction === 'to_you',
      ),
    ).toBe(true);
  });
});
