/**
 * Whombat Finance dated VAT scheme (KOR and wholly exempt) integration tests:
 * - Dated VAT scheme CRUD (`standard`, `kor`, `exempt`), validation (overlaps, end-before-start), single-source-of-truth
 *   sync with `vatFiling`, protocol minor gating (`FINANCE_VAT_SCHEME_MINOR`), rollback/legacy reconstruction, assistant
 *   `finance_settings`, and the "before vs after first posted purchase document" start-date rule.
 * - Gross purchase drafting in `kor`/`exempt` periods (dedicated gross branch, `vatCode: 'none'`), `learnDefaults`
 *   learning `defaultAccountCode` without storing `'none'` as `defaultVatCode` so switching back to `standard` drafts at
 *   the supplier's VAT rate again without review, plus historical-date drafting across transitions.
 * - Purchase credit note following how the credited invoice was booked (gross only when that invoice was booked gross;
 *   otherwise split VAT and flagged in `look` with `vat_credit_note_scheme` for `booked_with_vat` or `unknown_invoice`).
 * - Reverse-charged purchases in `kor`/`exempt` booking cost + non-deductible VAT cost (`none`) + VAT due without input
 *   VAT, accepted by `reverseChargeMisfits` & approval, reported on VAT return (5a/5g with 5b = 0), `incidental_vat_return`
 *   readyNote on services/domestic RC and `vat_eu_goods_threshold` look reason on EU goods (plus minor < 43 downgrade).
 * - Sales with VAT flagged in `kor`/`exempt` (`vat_sale_in_no_returns`), Overview replacing due date with period scheme,
 *   Reports → VAT (`vatScheme`), VAT CSV, assistant `finance_report`, `accountantReport`, and C1 VAT bank answers reading
 *   the dated scheme across periods.
 * Needs Postgres: exercises `finance_vat_schemes`, administrations, dossiers, proposals, entries, reports, and bank answers.
 */
import { randomBytes } from 'node:crypto';
import {
  api,
  type FinanceAdministrationInput,
  type InvoiceFields,
  newId,
  type ProposalLine,
  type VatCode,
  type VatSchemePeriod,
} from '@whombat/core';
import { emptyInvoiceFields, normalizeInvoiceNumber, vatPeriodOf } from '@whombat/core/finance';
import { FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentAuth } from '../auth/agent-tokens';
import { sendMessage } from '../commands/messages';
import {
  accounts as authAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  financeProposals,
  financeVatSchemes,
  principals,
} from '../db/schema/index';
import { runApiHandler } from '../managed/dispatcher';
import { callTool } from '../mcp/server';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { agentTokenFor } from '../test/tokens';
import { financeDraftDossiers } from './booking/dossiers';
import { financeApproveProposal, financeBankAnswer, financeUpdateProposal } from './commands/booking';
import { financeSetEnabled } from './commands/settings';
import { normalizeCounterpartyName } from './counterparties';
import { financeCsv } from './reports/csv';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const now = () => new Date();
const key = () => `k_${randomBytes(8).toString('hex')}`;
const BURROW = 'burrow-hq';
let ownerAccount: typeof authAccounts.$inferSelect;
let seq = 0;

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
  protocolMinor = FINANCE_VAT_SCHEME_MINOR,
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
  kind?: 'purchase_invoice' | 'purchase_credit_note' | 'sales_invoice' | 'receipt';
  issueDate: string;
  invoiceNumber: string;
  creditedInvoiceNumber?: string | null;
  net: number;
  vat: number;
  vatRate: string | null;
  vatCode?: ProposalLine['vatCode'];
  supplierName?: string;
  supplierVatId?: string | null;
  buyerName?: string;
  lineDescription?: string;
}) {
  const id = newId('financeDossier');
  const kind = opts.kind ?? 'purchase_invoice';
  const isCredit = kind === 'purchase_credit_note';
  const net = Math.abs(opts.net);
  const vat = Math.abs(opts.vat);
  const gross = net + vat;
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: isCredit ? 'credit_note' : 'invoice',
    currency: 'EUR',
    issueDate: opts.issueDate,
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
      checks: [{ id: 'sums', ok: true, fields: [] }],
      createdAt: now(),
      updatedAt: now(),
    });
  return id;
}

async function draftForDossier(dossierId: string) {
  await t.commit(IDS.mara, financeDraftDossiers, { dossierIds: [dossierId] });
  const [prop] = await db().select().from(financeProposals).where(eq(financeProposals.dossierId, dossierId));
  if (!prop) throw new Error(`no proposal created for dossier ${dossierId}`);
  return prop;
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

describe('1. Dated VAT scheme CRUD, validation, protocol gating, start-date rule and reconciliation', () => {
  it('stores dated periods, syncs vatFiling, gates below minor 43, rejects overlaps, and exposes in assistant settings', async () => {
    const schemes: VatSchemePeriod[] = [
      { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' },
      { startsOn: '2026-04-01', endsOn: null, scheme: 'kor' },
    ];
    const created = await apiCall('finance.administrationsCreate', {
      body: adminBody('SchemeCrud', {
        formKind: 'eenmanszaak',
        legalForm: 'Eenmanszaak',
        vatFiling: 'kor',
        vatSchemes: schemes,
      }),
    });
    const adminId = created.administration.id as string;
    expect(created.administration.vatFiling).toBe('kor');
    expect(created.administration.vatSchemes).toEqual(schemes);

    // Below FINANCE_VAT_SCHEME_MINOR, `vatSchemes` is omitted from administration payloads.
    const olderGet = await apiCall(
      'finance.administrationsGet',
      { params: { administrationId: adminId } },
      FINANCE_VAT_SCHEME_MINOR - 1,
    );
    expect(olderGet.administration.vatSchemes).toBeUndefined();
    expect(olderGet.administration.vatFiling).toBe('kor');

    // Overlapping periods and end-before-start are refused.
    await expect(
      apiCall('finance.administrationsUpdate', {
        params: { administrationId: adminId },
        body: {
          expectedVersion: await versionOf(adminId),
          changes: {
            vatSchemes: [
              { startsOn: '2026-01-01', endsOn: '2026-05-01', scheme: 'standard' },
              { startsOn: '2026-04-01', endsOn: null, scheme: 'kor' },
            ],
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    await expect(
      apiCall('finance.administrationsUpdate', {
        params: { administrationId: adminId },
        body: {
          expectedVersion: await versionOf(adminId),
          changes: {
            vatSchemes: [{ startsOn: '2026-04-01', endsOn: '2026-03-31', scheme: 'kor' }],
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'bad_request' });

    // Direct `vatSchemes` update switching today to `standard` automatically syncs `vatFiling` to `returns`.
    const switched = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: adminId },
      body: {
        expectedVersion: await versionOf(adminId),
        changes: {
          vatSchemes: [
            { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' },
            { startsOn: '2026-04-01', endsOn: '2026-06-30', scheme: 'kor' },
            { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
          ],
        },
      },
    });
    expect(switched.administration.vatFiling).toBe('returns');
    expect(switched.administration.vatSchemes).toHaveLength(3);

    // Assistant `finance_overview` includes `vatSchemes` on the administration details.
    const auth = await ownerTurn();
    const res = await callTool(t.services, auth, 'finance_overview', { administrationId: adminId });
    expect(res.isError, JSON.stringify(res)).not.toBe(true);
    const parsed = res.structuredContent as {
      administration: { administration: { id: string; vatSchemes?: VatSchemePeriod[] } } | null;
    };
    expect(parsed.administration?.administration.id).toBe(adminId);
    expect(parsed.administration?.administration.vatSchemes).toHaveLength(3);

    // Rollback/legacy reconciliation: deleting `finance_vat_schemes` still reconstructs from `vatFiling` + change history,
    // and an older runtime's `vatFiling`-only edit is reconciled on read.
    const latestUpdate = new Date(Date.now() + 60_000);
    await db()
      .update(financeAdministrations)
      .set({ vatFiling: 'exempt' })
      .where(eq(financeAdministrations.id, adminId));
    await db()
      .insert(financeAdminChanges)
      .values({
        id: newId('financeAdminChange'),
        burrowId: TEST_BURROW_ID,
        adminId,
        version: (await versionOf(adminId)) + 1,
        effectiveFrom: '2026-10-01',
        changed: { vatFiling: { from: 'returns', to: 'exempt' } },
        at: latestUpdate,
      });
    const reconciled = await apiCall('finance.administrationsGet', {
      params: { administrationId: adminId },
    });
    expect(reconciled.administration.vatSchemes?.at(-1)).toEqual({
      startsOn: '2026-10-01',
      endsOn: null,
      scheme: 'exempt',
    });

    await db().delete(financeVatSchemes).where(eq(financeVatSchemes.adminId, adminId));
    const reconstructed = await apiCall('finance.administrationsGet', {
      params: { administrationId: adminId },
    });
    expect(reconstructed.administration.vatSchemes?.at(-1)?.scheme).toBe('exempt');
  });

  it('starts KOR on startDate when confirmed before any posted purchase document, and on today after one is posted', async () => {
    const today = new Date().toISOString().slice(0, 10);

    // Case 1: unconfirmed business with NO posted purchase documents -> confirming KOR starts on startDate.
    const beforeDoc = await apiCall('finance.administrationsCreate', {
      body: adminBody('ConfirmBefore', {
        startDate: '2026-01-01',
        formKind: null,
        vatFiling: null,
      }),
    });
    const beforeId = beforeDoc.administration.id as string;
    const confirmedBefore = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: beforeId },
      body: {
        expectedVersion: await versionOf(beforeId),
        changes: { formKind: 'eenmanszaak', vatFiling: 'kor' },
      },
    });
    expect(confirmedBefore.administration.vatSchemes).toEqual([
      { startsOn: '2026-01-01', endsOn: null, scheme: 'kor' },
    ]);

    // Case 2: unconfirmed business that ALREADY posted a purchase document -> confirming KOR starts on today.
    const afterDoc = await apiCall('finance.administrationsCreate', {
      body: adminBody('ConfirmAfter', {
        startDate: '2026-01-01',
        formKind: null,
        vatFiling: null,
      }),
    });
    const afterId = afterDoc.administration.id as string;
    const partyId = await seedParty(afterId, 'Early Supplier B.V.', {
      accountCode: '4100',
      vatCode: 'nl_high',
    });
    const dossierId = await seedDossier({
      adminId: afterId,
      counterpartyId: partyId,
      issueDate: '2026-02-15',
      invoiceNumber: 'EARLY-1',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const draft = await draftForDossier(dossierId);
    const posted = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: draft.id,
      expectedVersion: draft.version,
      idempotencyKey: key(),
    });
    expect(posted.status).toBe('ok');

    const confirmedAfter = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: afterId },
      body: {
        expectedVersion: await versionOf(afterId),
        changes: { formKind: 'eenmanszaak', vatFiling: 'kor' },
      },
    });
    const schemesAfter = confirmedAfter.administration.vatSchemes as VatSchemePeriod[];
    expect(schemesAfter.at(-1)).toEqual({ startsOn: today, endsOn: null, scheme: 'kor' });
    if (today > '2026-01-01') {
      expect(schemesAfter[0]?.scheme).toBe('standard');
      expect(schemesAfter[0]?.startsOn).toBe('2026-01-01');
    }
  });
});

describe('2. Gross purchase drafting and learnDefaults across KOR -> standard switch', () => {
  it('drafts gross in KOR, learns supplier account without storing none as VAT code, and splits VAT again after switching back', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('GrossSwitch', {
        formKind: 'eenmanszaak',
        legalForm: 'Eenmanszaak',
        vatFiling: 'returns',
        vatSchemes: [
          { startsOn: '2026-01-01', endsOn: '2026-06-30', scheme: 'kor' },
          { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
        ],
      }),
    });
    const adminId = biz.administration.id as string;
    // New supplier with NO learned defaults yet.
    const partyId = await seedParty(adminId, 'Bakker Kantoor B.V.');

    // Invoice #1 in KOR (2026-03-10): €100 net + €21 VAT = €121 gross -> drafted gross on suspense with vatCode 'none'.
    const d1 = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2026-03-10',
      invoiceNumber: 'BK-001',
      supplierName: 'Bakker Kantoor B.V.',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const p1 = await draftForDossier(d1);
    const lines1 = p1.lines as ProposalLine[];
    expect(lines1).toHaveLength(2);
    expect(lines1[0]).toMatchObject({
      debit: 12_100,
      vatCode: 'none',
      vatRate: null,
      vatBase: null,
      placeholder: true,
    });
    expect(lines1[1]).toMatchObject({ accountCode: '1600', credit: 12_100 });
    expect(lines1.some((l) => l.accountCode === '1520')).toBe(false);

    // Owner picks account 4100 (Huur) and books it -> learns 4100, NEVER stores 'none' as defaultVatCode!
    const updatedLines = lines1.map((l, i) =>
      i === 0 ? { ...l, accountCode: '4100', placeholder: undefined } : l,
    );
    const edited = await t.commit(IDS.mara, financeUpdateProposal, {
      proposalId: p1.id,
      expectedVersion: p1.version,
      lines: updatedLines,
    });
    expect(edited.status).toBe('ok');
    const approved1 = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: p1.id,
      expectedVersion: p1.version + 1,
      idempotencyKey: key(),
    });
    expect(approved1.status).toBe('ok');

    const [partyAfter1] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, partyId));
    expect((partyAfter1?.defaultAccountCode as Record<string, string>)?.[adminId]).toBe('4100');
    expect((partyAfter1?.defaultVatCode as Record<string, string>)?.[adminId]).toBeUndefined();

    // Invoice #2 in KOR (2026-04-15) from the SAME supplier -> drafts gross directly on 4100, lands ready!
    const d2 = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2026-04-15',
      invoiceNumber: 'BK-002',
      supplierName: 'Bakker Kantoor B.V.',
      net: 20_000,
      vat: 4_200,
      vatRate: '21',
    });
    const p2 = await draftForDossier(d2);
    const lines2 = p2.lines as ProposalLine[];
    expect(lines2).toHaveLength(2);
    expect(lines2[0]).toMatchObject({ accountCode: '4100', debit: 24_200, vatCode: 'none' });
    const todoKor = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
    const item2 = todoKor.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === p2.id);
    expect(item2?.group).toBe('ready');
    expect(item2?.proposal?.lookReasons ?? []).toEqual([]);

    // Invoice #3 AFTER switching back to standard (2026-08-10) from the SAME supplier -> drafts on 4100 WITH 21% split VAT, no review!
    const d3 = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2026-08-10',
      invoiceNumber: 'BK-003',
      supplierName: 'Bakker Kantoor B.V.',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const p3 = await draftForDossier(d3);
    const lines3 = p3.lines as ProposalLine[];
    expect(lines3).toHaveLength(3);
    expect(lines3[0]).toMatchObject({
      accountCode: '4100',
      debit: 10_000,
      vatCode: 'nl_high',
      vatRate: '21',
    });
    expect(lines3[1]).toMatchObject({ accountCode: '1520', debit: 2_100, vatCode: 'nl_high', vatRate: '21' });
    expect(lines3[2]).toMatchObject({ accountCode: '1600', credit: 12_100 });
    expect(lines3.some((l) => l.vatCode === 'review')).toBe(false);

    // Invoice #4 arriving late with an earlier KOR date (2026-05-05) still drafts gross.
    const d4 = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2026-05-05',
      invoiceNumber: 'BK-004',
      supplierName: 'Bakker Kantoor B.V.',
      net: 5_000,
      vat: 1_050,
      vatRate: '21',
    });
    const p4 = await draftForDossier(d4);
    expect((p4.lines as ProposalLine[])[0]).toMatchObject({
      accountCode: '4100',
      debit: 6_050,
      vatCode: 'none',
    });
  });
});

describe('3. Purchase credit note follows how the credited invoice was booked', () => {
  it('drafts gross only when the credited invoice was booked gross, else flags in look (booked_with_vat / unknown_invoice)', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('CreditScheme', {
        vatFiling: 'returns',
        vatSchemes: [
          { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' },
          { startsOn: '2026-04-01', endsOn: '2026-06-30', scheme: 'kor' },
          { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
        ],
      }),
    });
    const adminId = biz.administration.id as string;
    const partyId = await seedParty(adminId, 'Credit Supplier B.V.', {
      accountCode: '4100',
      vatCode: 'nl_high',
    });

    // Book invoice A WITH VAT in Q1 (standard).
    const invStd = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2026-02-10',
      invoiceNumber: 'INV-STD-10',
      supplierName: 'Credit Supplier B.V.',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const pStd = await draftForDossier(invStd);
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pStd.id,
      expectedVersion: pStd.version,
      idempotencyKey: key(),
    });

    // Book invoice B GROSS in Q2 (KOR).
    const invKor = await seedDossier({
      adminId,
      counterpartyId: partyId,
      issueDate: '2026-04-10',
      invoiceNumber: 'INV-KOR-20',
      supplierName: 'Credit Supplier B.V.',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const pKor = await draftForDossier(invKor);
    expect((pKor.lines as ProposalLine[])[0]).toMatchObject({ debit: 12_100, vatCode: 'none' });
    await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pKor.id,
      expectedVersion: pKor.version,
      idempotencyKey: key(),
    });

    // Credit note #1 crediting INV-KOR-20 (even dated in Q3 after switch back to standard!) -> drafts GROSS, ready!
    const cnGross = await seedDossier({
      adminId,
      counterpartyId: partyId,
      kind: 'purchase_credit_note',
      issueDate: '2026-07-15',
      invoiceNumber: 'CN-FOR-KOR',
      creditedInvoiceNumber: 'INV-KOR-20',
      supplierName: 'Credit Supplier B.V.',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const pCnGross = await draftForDossier(cnGross);
    const grossLines = pCnGross.lines as ProposalLine[];
    expect(grossLines).toHaveLength(2);
    expect(grossLines[0]).toMatchObject({ accountCode: '4100', credit: 12_100, vatCode: 'none' });
    expect(grossLines[1]).toMatchObject({ accountCode: '1600', debit: 12_100 });

    // Credit note #2 in Q2 (KOR) crediting INV-STD-10 (booked WITH VAT) -> splits VAT and flags in look!
    const cnStd = await seedDossier({
      adminId,
      counterpartyId: partyId,
      kind: 'purchase_credit_note',
      issueDate: '2026-05-01',
      invoiceNumber: 'CN-FOR-STD',
      creditedInvoiceNumber: 'INV-STD-10',
      supplierName: 'Credit Supplier B.V.',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const pCnStd = await draftForDossier(cnStd);
    expect((pCnStd.lines as ProposalLine[]).some((l) => l.accountCode === '1520')).toBe(true);

    // Credit note #3 in Q2 (KOR) with NO matching invoice in the books -> does not draft gross, flags unknown_invoice!
    const cnUnknown = await seedDossier({
      adminId,
      counterpartyId: partyId,
      kind: 'purchase_credit_note',
      issueDate: '2026-05-05',
      invoiceNumber: 'CN-UNKNOWN',
      creditedInvoiceNumber: 'INV-MISSING-99',
      supplierName: 'Credit Supplier B.V.',
      net: 5_000,
      vat: 1_050,
      vatRate: '21',
    });
    const pCnUnknown = await draftForDossier(cnUnknown);
    expect((pCnUnknown.lines as ProposalLine[]).some((l) => l.accountCode === '1520')).toBe(true);

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
    const itemGross = todo.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === pCnGross.id);
    const itemStd = todo.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === pCnStd.id);
    const itemUnknown = todo.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === pCnUnknown.id,
    );
    expect(itemGross?.group).toBe('ready');
    expect(itemStd?.group).toBe('look');
    expect(itemStd?.proposal?.lookReasons).toEqual([
      { code: 'vat_credit_note_scheme', vatScheme: 'kor', why: 'booked_with_vat' },
    ]);
    expect(itemUnknown?.group).toBe('look');
    expect(itemUnknown?.proposal?.lookReasons).toEqual([
      { code: 'vat_credit_note_scheme', vatScheme: 'kor', why: 'unknown_invoice' },
    ]);

    // Below FINANCE_VAT_SCHEME_MINOR, `vat_credit_note_scheme` downgrades cleanly to `vat_no_returns`.
    const todoOlder = await apiCall(
      'finance.todo',
      { query: { administrationId: adminId, limit: 20 } },
      FINANCE_VAT_SCHEME_MINOR - 1,
    );
    const itemStdOlder = todoOlder.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === pCnStd.id,
    );
    expect(itemStdOlder?.proposal?.lookReasons).toEqual([{ code: 'vat_no_returns', vatFiling: 'kor' }]);
  });
});

describe('4. Reverse-charged purchases in KOR/exempt periods (services, domestic RC, EU goods)', () => {
  it('books cost + non-deductible VAT cost + VAT due with no input VAT, accepts approval, reports 5g, and flags EU goods', async () => {
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('RevChargeKor', {
        formKind: 'eenmanszaak',
        legalForm: 'Eenmanszaak',
        vatFiling: 'kor',
        vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'kor' }],
      }),
    });
    const adminId = biz.administration.id as string;

    const euCloudParty = await seedParty(adminId, 'Irish Cloud Ltd', {
      accountCode: '4400',
      country: 'IE',
      vatId: 'IE1234567T',
    });
    const dService = await seedDossier({
      adminId,
      counterpartyId: euCloudParty,
      issueDate: '2026-04-12',
      invoiceNumber: 'IE-SVC-1',
      supplierName: 'Irish Cloud Ltd',
      supplierVatId: 'IE1234567T',
      lineDescription: 'Cloud hosting subscription',
      net: 10_000,
      vat: 0,
      vatRate: '21',
      vatCode: 'eu_services',
    });
    const pService = await draftForDossier(dService);
    const sLines = pService.lines as ProposalLine[];
    // 4 lines: 4400 cost (10000, eu_services), 4400 non-deductible VAT (2100, none), 1530 VAT due (-2100, eu_services), 1600 payables (-10000).
    expect(sLines).toHaveLength(4);
    expect(sLines[0]).toMatchObject({
      accountCode: '4400',
      debit: 10_000,
      vatCode: 'eu_services',
      vatRate: '21',
    });
    expect(sLines[1]).toMatchObject({ accountCode: '4400', debit: 2_100, vatCode: 'none', vatRate: null });
    expect(sLines[2]).toMatchObject({
      accountCode: '1530',
      credit: 2_100,
      vatCode: 'eu_services',
      vatRate: '21',
    });
    expect(sLines[3]).toMatchObject({ accountCode: '1600', credit: 10_000 });
    expect(sLines.some((l) => l.accountCode === '1520')).toBe(false);
    const gotService = await apiCall('finance.proposalsGet', { params: { proposalId: pService.id } });
    expect(gotService.proposal.problems).toEqual([]);

    // EU service lands `ready` with `incidental_vat_return` readyNote at minor 43 (omitted at minor 42).
    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
    const itemSvc = todo.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === pService.id);
    expect(itemSvc?.group).toBe('ready');
    expect(itemSvc?.proposal?.readyNotes).toEqual([
      { code: 'incidental_vat_return', vatScheme: 'kor', kind: 'reverse_charge' },
    ]);

    const todoOlder = await apiCall(
      'finance.todo',
      { query: { administrationId: adminId, limit: 20 } },
      FINANCE_VAT_SCHEME_MINOR - 1,
    );
    const itemSvcOlder = todoOlder.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === pService.id,
    );
    expect(itemSvcOlder?.proposal?.readyNotes ?? []).toEqual([]);

    // Approves & posts cleanly, and Reports → VAT shows 4b = 21, 5a = 21, 5b = 0, 5g = 21 (incidental VAT owed).
    const approved = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pService.id,
      expectedVersion: pService.version,
      idempotencyKey: key(),
    });
    expect(approved.status).toBe('ok');

    const vatRep = await apiCall('finance.reportsVat', {
      query: { administrationId: adminId, period: '2026-Q2' },
    });
    expect(vatRep.vatScheme).toBe('kor');
    const byRubric = new Map<string, { baseWhole: number | null; vatWhole: number | null }>(
      vatRep.rubrics.map((r: { rubric: string; baseWhole: number | null; vatWhole: number | null }) => [
        r.rubric,
        r,
      ]),
    );
    expect(byRubric.get('4b')).toMatchObject({ baseWhole: 100, vatWhole: 21 });
    expect(byRubric.get('5a')).toMatchObject({ vatWhole: 21 });
    expect(byRubric.get('5b')).toMatchObject({ vatWhole: 0 });
    expect(byRubric.get('5g')).toMatchObject({ vatWhole: 21 });

    // EU goods in KOR also drafts without input VAT, AND lands in `look` with `vat_eu_goods_threshold`.
    const deGoodsParty = await seedParty(adminId, 'Berlin Parts GmbH', {
      accountCode: '4100',
      country: 'DE',
      vatId: 'DE123456789',
    });
    const dGoods = await seedDossier({
      adminId,
      counterpartyId: deGoodsParty,
      issueDate: '2026-04-20',
      invoiceNumber: 'DE-GDS-1',
      supplierName: 'Berlin Parts GmbH',
      supplierVatId: 'DE123456789',
      lineDescription: 'Office desk hardware',
      net: 50_000,
      vat: 0,
      vatRate: '21',
      vatCode: 'eu_goods',
    });
    const pGoods = await draftForDossier(dGoods);
    expect((pGoods.lines as ProposalLine[]).some((l) => l.accountCode === '1520')).toBe(false);
    const gotGoods = await apiCall('finance.proposalsGet', { params: { proposalId: pGoods.id } });
    expect(gotGoods.proposal.problems).toEqual([]);

    const todoGoods = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
    const itemGoods = todoGoods.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === pGoods.id,
    );
    expect(itemGoods?.group).toBe('look');
    expect(itemGoods?.proposal?.lookReasons).toEqual([{ code: 'vat_eu_goods_threshold', vatScheme: 'kor' }]);

    // Domestic reverse charge in exempt period also books without input VAT and lands `ready` with `incidental_vat_return`.
    const exemptBiz = await apiCall('finance.administrationsCreate', {
      body: adminBody('ExemptDomRc', {
        vatFiling: 'exempt',
        vatSchemes: [{ startsOn: '2026-01-01', endsOn: null, scheme: 'exempt' }],
      }),
    });
    const exemptId = exemptBiz.administration.id as string;
    const nlSub = await seedParty(exemptId, 'Bouw Onderhoud B.V.', { accountCode: '4100', country: 'NL' });
    const dDom = await seedDossier({
      adminId: exemptId,
      counterpartyId: nlSub,
      issueDate: '2026-04-18',
      invoiceNumber: 'NL-RC-1',
      supplierName: 'Bouw Onderhoud B.V.',
      net: 20_000,
      vat: 0,
      vatRate: '21',
      vatCode: 'nl_reverse_charge',
    });
    const pDom = await draftForDossier(dDom);
    expect((pDom.lines as ProposalLine[]).some((l) => l.accountCode === '1520')).toBe(false);
    const gotDom = await apiCall('finance.proposalsGet', { params: { proposalId: pDom.id } });
    expect(gotDom.proposal.problems).toEqual([]);
    const todoExempt = await apiCall('finance.todo', { query: { administrationId: exemptId, limit: 20 } });
    const itemDom = todoExempt.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === pDom.id);
    expect(itemDom?.group).toBe('ready');
    expect(itemDom?.proposal?.readyNotes).toEqual([
      { code: 'incidental_vat_return', vatScheme: 'exempt', kind: 'reverse_charge' },
    ]);
  });
});

describe('5. Sales with VAT flagged, Overview, Reports, CSV, Accountant report and C1 VAT answers', () => {
  it('flags sales with VAT in KOR, replaces Overview VAT due date with scheme, and reads dated scheme in VAT/CSV/C1', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const currentQuarter = vatPeriodOf(today, 'quarter');
    // Set standard in 2026-Q1, KOR from 2026-04-01 onwards (covers today 2026-12-03!).
    const biz = await apiCall('finance.administrationsCreate', {
      body: adminBody('DatedReports', {
        startDate: '2026-01-01',
        formKind: 'eenmanszaak',
        legalForm: 'Eenmanszaak',
        vatFiling: 'kor',
        vatSchemes: [
          { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' },
          { startsOn: '2026-04-01', endsOn: null, scheme: 'kor' },
        ],
      }),
    });
    const adminId = biz.administration.id as string;
    const customer = await seedParty(adminId, 'Klant Voorbeeld B.V.', { accountCode: '8000' });

    // Sales invoice WITH 21% VAT in Q1 (standard): posts cleanly and creates Q1 VAT payable (€210).
    const q1Sale = await seedDossier({
      adminId,
      counterpartyId: customer,
      kind: 'sales_invoice',
      issueDate: '2026-02-20',
      invoiceNumber: 'SALE-2026-01',
      buyerName: 'Klant Voorbeeld B.V.',
      net: 100_000,
      vat: 21_000,
      vatRate: '21',
    });
    const pQ1 = await draftForDossier(q1Sale);
    const postedQ1 = await t.commit(IDS.mara, financeApproveProposal, {
      proposalId: pQ1.id,
      expectedVersion: pQ1.version,
      idempotencyKey: key(),
    });
    expect(postedQ1.status).toBe('ok');

    // Sales invoice WITH 21% VAT in Q2 (KOR): flagged in `look` with `vat_sale_in_no_returns`!
    const q2SaleVat = await seedDossier({
      adminId,
      counterpartyId: customer,
      kind: 'sales_invoice',
      issueDate: '2026-05-10',
      invoiceNumber: 'SALE-2026-02',
      buyerName: 'Klant Voorbeeld B.V.',
      net: 10_000,
      vat: 2_100,
      vatRate: '21',
    });
    const pQ2Vat = await draftForDossier(q2SaleVat);

    // Sales invoice WITHOUT VAT (exempt / 0%) in Q2 (KOR): NOT flagged as `vat_sale_in_no_returns`!
    const q2SaleNoVat = await seedDossier({
      adminId,
      counterpartyId: customer,
      kind: 'sales_invoice',
      issueDate: '2026-05-12',
      invoiceNumber: 'SALE-2026-03',
      buyerName: 'Klant Voorbeeld B.V.',
      net: 10_000,
      vat: 0,
      vatRate: null,
      vatCode: 'none',
    });
    const pQ2NoVat = await draftForDossier(q2SaleNoVat);

    const todo = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 20 } });
    const itemVat = todo.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === pQ2Vat.id);
    const itemNoVat = todo.items.find((i: { proposal?: { id: string } }) => i.proposal?.id === pQ2NoVat.id);
    expect(itemVat?.group).toBe('look');
    expect(itemVat?.proposal?.lookReasons).toEqual([{ code: 'vat_sale_in_no_returns', vatScheme: 'kor' }]);
    expect(itemNoVat?.proposal?.lookReasons ?? []).toEqual([]);

    // Below minor 43, `vat_sale_in_no_returns` maps cleanly to `vat_no_returns`.
    const todoOlder = await apiCall(
      'finance.todo',
      { query: { administrationId: adminId, limit: 20 } },
      FINANCE_VAT_SCHEME_MINOR - 1,
    );
    const itemVatOlder = todoOlder.items.find(
      (i: { proposal?: { id: string } }) => i.proposal?.id === pQ2Vat.id,
    );
    expect(itemVatOlder?.proposal?.lookReasons).toEqual([{ code: 'vat_no_returns', vatFiling: 'kor' }]);

    // Overview at minor 43 replaces due date with `scheme: 'kor'`; below minor 43 returns `vat: null`.
    const ov43 = await apiCall('finance.overview', { query: { administrationId: adminId } });
    const fig43 = ov43.businesses[0];
    expect(fig43.vat).toMatchObject({ period: currentQuarter, scheme: 'kor' });
    expect(fig43.vat.due).toBeUndefined();

    const ov42 = await apiCall(
      'finance.overview',
      { query: { administrationId: adminId } },
      FINANCE_VAT_SCHEME_MINOR - 1,
    );
    expect(ov42.businesses[0].vat).toBeNull();

    // Reports → VAT & VAT CSV & Accountant report read the dated scheme per period!
    const repQ1 = await apiCall('finance.reportsVat', {
      query: { administrationId: adminId, period: '2026-Q1' },
    });
    const repQ2 = await apiCall('finance.reportsVat', {
      query: { administrationId: adminId, period: '2026-Q2' },
    });
    const repYear = await apiCall('finance.reportsVat', {
      query: { administrationId: adminId, period: '2026' },
    });
    expect(repQ1.vatScheme).toBe('standard');
    expect(repQ2.vatScheme).toBe('kor');
    expect(repYear.vatScheme).toBe('mixed');

    const [adminRow] = await db()
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.id, adminId));
    if (!adminRow) throw new Error('missing adminRow');
    const csvQ1 = await financeCsv(db(), adminRow, { report: 'vat', period: '2026-Q1' }, '2026-03-31');
    const csvQ2 = await financeCsv(db(), adminRow, { report: 'vat', period: '2026-Q2' }, '2026-06-30');
    expect(csvQ1.csv.split('\r\n').some((l) => l.startsWith('vat filing,kor,'))).toBe(false);
    expect(csvQ2.csv.split('\r\n').some((l) => l.startsWith('vat filing,kor,'))).toBe(true);

    const acctQ1 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: adminId, from: '2026-01-01', to: '2026-03-31' },
    });
    const acctQ2 = await apiCall('finance.reportsAccountant', {
      query: { administrationId: adminId, from: '2026-04-01', to: '2026-06-30' },
    });
    expect(acctQ1.korTurnoverNote).toBe(false);
    expect(acctQ2.korTurnoverNote).toBe(true);

    // Assistant `finance_report` (`vat`) includes `vatScheme`.
    const auth = await ownerTurn();
    const mcpQ1 = await callTool(t.services, auth, 'finance_report', {
      administrationId: adminId,
      report: 'vat',
      period: '2026-Q1',
    });
    const mcpQ2 = await callTool(t.services, auth, 'finance_report', {
      administrationId: adminId,
      report: 'vat',
      period: '2026-Q2',
    });
    expect(mcpQ1.isError, JSON.stringify(mcpQ1)).not.toBe(true);
    expect(mcpQ2.isError, JSON.stringify(mcpQ2)).not.toBe(true);
    expect((mcpQ1.structuredContent as { vatScheme?: string }).vatScheme).toBe('standard');
    expect((mcpQ2.structuredContent as { vatScheme?: string }).vatScheme).toBe('kor');

    // C1 VAT bank answer reads dated scheme:
    // Paying Q1's VAT (€210) matches 5g cleanly WITHOUT `vat_no_returns_answer`,
    // while paying Q2's VAT (KOR quarter) triggers `vat_no_returns_answer` in `look`!
    const bank = await apiCall('finance.bankAccountsUpsert', {
      params: { administrationId: adminId },
      body: { iban: 'NL91ABNA0417164300', name: 'Checking', currency: 'EUR', accountCode: '1100' },
    });
    const blQ1 = await seedBankLine({
      adminId,
      bankAccountId: bank.bankAccount.id,
      amount: -21_000,
      bookingDate: '2026-04-25',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL86INGB0002445588',
      description: 'OB aangifte Q1 2026',
    });
    const ansQ1 = await t.commit(IDS.mara, financeBankAnswer, {
      bankLineId: blQ1,
      body: {
        expectedDraft: null,
        answer: 'vat',
        vatPeriod: '2026-Q1',
      },
    });
    expect(ansQ1.status).toBe('ok');

    const blQ2 = await seedBankLine({
      adminId,
      bankAccountId: bank.bankAccount.id,
      amount: -5_000,
      bookingDate: '2026-07-25',
      counterpartyName: 'Belastingdienst',
      counterpartyIban: 'NL86INGB0002445588',
      description: 'OB betaling Q2 2026',
    });
    const ansQ2 = await t.commit(IDS.mara, financeBankAnswer, {
      bankLineId: blQ2,
      body: {
        expectedDraft: null,
        answer: 'vat',
        vatPeriod: '2026-Q2',
      },
    });
    expect(ansQ2.status).toBe('ok');

    const todoVatPay = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 30 } });
    const rowQ1 = todoVatPay.items.find((i: { bankLine?: { id: string } }) => i.bankLine?.id === blQ1);
    const rowQ2 = todoVatPay.items.find((i: { bankLine?: { id: string } }) => i.bankLine?.id === blQ2);
    expect(rowQ1?.proposal?.lookReasons ?? []).not.toContainEqual(
      expect.objectContaining({ code: 'vat_no_returns_answer' }),
    );
    expect(rowQ2?.group).toBe('look');
    expect(rowQ2?.proposal?.lookReasons).toContainEqual({
      code: 'vat_no_returns_answer',
      vatFiling: 'kor',
    });

    // C1 `incoming_not_counted_vat` ready note also reads the dated scheme on `line.bookingDate`:
    // an incoming payment in Q1 (standard) carries `incoming_not_counted_vat`, while one in Q2 (KOR) does not.
    const incQ1 = await seedBankLine({
      adminId,
      bankAccountId: bank.bankAccount.id,
      amount: 50_000,
      bookingDate: '2026-03-10',
      counterpartyName: 'Incoming Party Q1',
      description: 'Transfer in Q1',
    });
    const incQ2 = await seedBankLine({
      adminId,
      bankAccountId: bank.bankAccount.id,
      amount: 50_000,
      bookingDate: '2026-05-10',
      counterpartyName: 'Incoming Party Q2',
      description: 'Transfer in Q2',
    });
    const ansIncQ1 = await t.commit(IDS.mara, financeBankAnswer, {
      bankLineId: incQ1,
      body: { expectedDraft: null, answer: 'for_accountant' },
    });
    const ansIncQ2 = await t.commit(IDS.mara, financeBankAnswer, {
      bankLineId: incQ2,
      body: { expectedDraft: null, answer: 'for_accountant' },
    });
    expect(ansIncQ1.status).toBe('ok');
    expect(ansIncQ2.status).toBe('ok');
    const todoInc = await apiCall('finance.todo', { query: { administrationId: adminId, limit: 30 } });
    const rowIncQ1 = todoInc.items.find((i: { bankLine?: { id: string } }) => i.bankLine?.id === incQ1);
    const rowIncQ2 = todoInc.items.find((i: { bankLine?: { id: string } }) => i.bankLine?.id === incQ2);
    expect(rowIncQ1?.proposal?.readyNotes).toContainEqual({ code: 'incoming_not_counted_vat' });
    expect(rowIncQ2?.proposal?.readyNotes ?? []).not.toContainEqual({ code: 'incoming_not_counted_vat' });
  });
});
