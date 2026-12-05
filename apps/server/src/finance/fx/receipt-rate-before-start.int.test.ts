/**
 * Foreign-receipt rate suggestions and documents dated before a business's first day (session minor 93):
 * - A waiting foreign receipt counts as ECB rate demand (so the box stores rates for currencies only receipts use)
 *   while never auto-drafting without the owner's tap.
 * - Both `finance.todo` and `finance.dossiersGet` offer the linked euro bank line's implied rate first, else the
 *   stored ECB rate of the receipt's day (or the last published day before a weekend/holiday), or none when missing.
 * - Tapping the suggestion drafts the receipt with `fxFrom: 'person'`, `fxSource: 'manual'`, `fxDate: null`, and a
 *   linked bank line's payment follows automatically; *Change rate* stays available.
 * - Documents dated before the business's `startDate` get no draft from booking or stranded catch-up, are grouped
 *   once per business in To do (`beforeStart`, including existing untouched rule drafts), and *Set aside* settles all
 *   eligible ones and supersedes untouched rule drafts while keeping edited/person/assistant drafts untouched.
 * - Set-aside before-start documents stay in Documents and Files marked `beforeStart: true` (in their kind's folder),
 *   can't move to another business until reopened, and moving `startDate` earlier re-queues eligible ready documents
 *   in the newly open span and brings back the set-aside ones dated on or after the new first day.
 * - Below session minor 93, every new field (`suggestedRate`, `beforeStart`) is omitted.
 * Needs Postgres: exercises commit pipeline, stored ECB rates, dossiers, proposals, To do, and Files queries.
 */
import { randomBytes } from 'node:crypto';
import {
  api,
  type FinanceArchiveList,
  type FinanceBeforeStartSetAsideDone,
  type FinanceDossierAnswer,
  type FinanceDossierSummary,
  type FinanceTodoList,
  type InvoiceFields,
  newId,
  type ProposalLine,
} from '@whombat/core';
import { emptyInvoiceFields, invertEcbRate } from '@whombat/core/finance';
import { FINANCE_RATES_BEFORE_START_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  accounts as authAccounts,
  financeAdministrations,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDocuments,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
  financeQuestions,
  principals,
} from '../../db/schema/index';
import { type OpenDataAnswer, useOpenDataForTests } from '../../lib/open-data';
import { runApiHandler } from '../../managed/dispatcher';
import { ROUTES } from '../../routes/index';
import { IDS, TEST_BURROW_ID } from '../../seed/test-world';
import { useTestServer } from '../../test/harness';
import { sessionFor } from '../../test/tokens';
import { draftReadyDossiers, draftStrandedDossiers, listenForReadyDossiers } from '../booking/dossiers';
import { financeApproveProposal, financeCreateProposal } from '../commands/booking';
import { financeSigner } from '../principal';
import { financeStoreFxRates, fxCurrenciesInUse } from './rates';
import { listenForRatesWanted } from './refresh';

const t = useTestServer({ seed: true, app: true });
const BURROW = 'burrow-hq';
const BASE = `/api/v1/burrows/${BURROW}/finance`;
const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));
let ownerAccount: typeof authAccounts.$inferSelect;

function endpointById(id: string) {
  const ep = Object.values(api.finance).find((e) => e.id === id);
  if (!ep) throw new Error(`missing endpoint ${id}`);
  return ep;
}

const db = () => t.services.db;
let ownerCookie = '';
let holding = '';
let trading = '';
let supplier = '';
let bankAccountId = '';
let statementId = '';

async function apiCall<R>(
  id: string,
  input: { params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown },
  protocolMinor: number | undefined = FINANCE_RATES_BEFORE_START_MINOR,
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

const httpCall = (method: string, path: string, payload?: unknown) =>
  t.api.inject({
    method,
    url: `${BASE}${path}`,
    headers: { cookie: ownerCookie },
    ...(payload === undefined ? {} : { payload }),
  });

const HEADER = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE';
const ecbRow = (currency: string, day: string, quote: string) =>
  `EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},${quote}`;
const ecbHas = new Map<string, string[]>();

async function seedDossier(opts: {
  adminId: string;
  kind?: 'purchase_invoice' | 'receipt';
  status?: 'ready' | 'needs_review' | 'proposed';
  currency?: string;
  issueDate: string;
  number: string | null;
  totalGross?: number;
  bankLineId?: string | null;
}): Promise<{ dossierId: string; documentId: string }> {
  const documentId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const now = new Date('2026-11-10T10:00:00Z');
  await db()
    .insert(financeDocuments)
    .values({
      id: documentId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 120,
      mediaType: 'application/pdf',
      originalName: `${opts.number ?? 'doc'}.pdf`,
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'upload',
      receivedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  const kind = opts.kind ?? 'purchase_invoice';
  const totalGross = opts.totalGross ?? 2000;
  const currency = opts.currency ?? 'EUR';
  const fields: InvoiceFields = {
    ...emptyInvoiceFields(),
    documentType: kind === 'receipt' ? 'receipt' : 'invoice',
    supplier: { ...emptyInvoiceFields().supplier, name: 'Example Vendor' },
    invoiceNumber: opts.number,
    issueDate: opts.issueDate,
    currency,
    totalNet: totalGross,
    totalVat: 0,
    totalGross,
    vat: [{ vatCode: 'none', rate: '0', base: totalGross, vat: 0 }],
  };
  const dossierId = newId('financeDossier');
  await db()
    .insert(financeDossiers)
    .values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      kind,
      status: opts.status ?? 'ready',
      version: 1,
      fields,
      evidence: {},
      checks: [{ id: 'required', ok: true, fields: [] }],
      counterpartyId: supplier,
      invoiceNumberNorm: opts.number ? opts.number.toLowerCase() : null,
      routing: {
        decision: 'assigned',
        rule: 'person',
        evidence: [],
        candidates: [opts.adminId],
        reason: null,
      },
      receipt:
        kind === 'receipt' && opts.bankLineId
          ? {
              date: opts.issueDate,
              shop: 'Example Vendor',
              currency,
              total: totalGross,
              bought: 'office',
              vat: { kind: 'none' },
              shopAddress: true,
              abroad: true,
              typingSeconds: 12,
              deductible: true,
              bankLineId: opts.bankLineId,
              checks: [],
            }
          : null,
      createdAt: now,
      updatedAt: now,
    });
  await db().insert(financeDossierDocuments).values({
    burrowId: TEST_BURROW_ID,
    dossierId,
    documentId,
    role: 'original',
    createdAt: now,
  });
  return { dossierId, documentId };
}

async function seedBankLine(opts: {
  adminId: string;
  amount: number;
  currency?: string;
  bookingDate: string;
  description: string;
}): Promise<string> {
  const id = newId('financeBankLine');
  const now = new Date('2026-11-10T10:00:00Z');
  await db()
    .insert(financeBankLines)
    .values({
      id,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      bankAccountId,
      statementId,
      bookingDate: opts.bookingDate,
      valueDate: opts.bookingDate,
      amount: opts.amount,
      currency: opts.currency ?? 'EUR',
      counterpartyName: 'Example Vendor',
      description: opts.description,
      lineHash: randomBytes(16).toString('hex'),
      status: 'new',
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

async function storeEcb(currency: string, quotes: { day: string; quote: string }[], coveredThrough: string) {
  const signer = await financeSigner(t.services, TEST_BURROW_ID);
  const out = await t.services.pipeline.commit(
    financeStoreFxRates,
    {
      askedAt: new Date('2026-11-10T18:00:00Z').toISOString(),
      quotes: quotes.map((q) => ({ currency, ...q })),
      currencies: [{ currency, state: 'known', coveredThrough }],
    },
    { burrowId: TEST_BURROW_ID, actorId: signer },
  );
  expect(out.status).toBe('ok');
}

beforeAll(async () => {
  useOpenDataForTests(t.services, async (url): Promise<OpenDataAnswer> => {
    const u = new URL(url);
    const key = u.pathname.split('/').pop() ?? '';
    const currency = key.split('.')[1] ?? '';
    const rows = ecbHas.get(currency);
    if (!rows) return { status: 404, headers: {}, body: Buffer.from('') };
    const from = u.searchParams.get('startPeriod') ?? '';
    const to = u.searchParams.get('endPeriod') ?? '9999-99-99';
    const kept = rows.filter((r) => {
      const day = r.split(',')[6] ?? '';
      return day >= from && day <= to;
    });
    return {
      status: 200,
      headers: {},
      body: Buffer.from(kept.length > 0 ? `${HEADER}\n${kept.join('\n')}\n` : ''),
    };
  });
  const [prn] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  const [acc] = prn?.accountId
    ? await db().select().from(authAccounts).where(eq(authAccounts.id, prn.accountId))
    : [];
  if (!acc) throw new Error('missing mara account');
  ownerAccount = acc;
  ownerCookie = (await sessionFor(t.services, IDS.mara)).cookie;
  expect((await httpCall('PUT', '/enabled', { enabled: true })).statusCode).toBe(200);

  const baseAdmin = {
    legalForm: 'B.V.',
    formKind: 'bv',
    country: 'NL',
    registrationId: null,
    vatId: null,
    vatTaxNumber: null,
    tradeNames: [],
    addresses: [],
    formerNames: [],
    baseCurrency: 'EUR',
    fiscalYearStartMonth: 1,
    vatPeriod: 'quarter',
    vatFiling: 'returns',
    officialFiler: 'accountant',
    officialFilerNote: null,
    chart: 'nl_small_business',
  };
  const hRes = await httpCall('POST', '/administrations', {
    ...baseAdmin,
    name: 'Holding',
    legalName: 'Example Holding B.V.',
    startDate: '2026-01-01',
  });
  expect(hRes.statusCode, hRes.body).toBe(201);
  holding = hRes.json().administration.id;

  const tRes = await httpCall('POST', '/administrations', {
    ...baseAdmin,
    name: 'Trading',
    legalName: 'Example Trading B.V.',
    startDate: '2026-04-01',
  });
  expect(tRes.statusCode, tRes.body).toBe(201);
  trading = tRes.json().administration.id;

  const bankRes = await httpCall('PUT', `/administrations/${holding}/bank-accounts`, {
    iban: 'NL91ABNA0417164300',
    name: 'Main bank',
    currency: 'EUR',
    accountCode: '1100',
  });
  expect(bankRes.statusCode, bankRes.body).toBe(200);
  bankAccountId = bankRes.json().bankAccount.id;

  // Statement anchor for test bank lines.
  const stmtDocId = newId('financeDocument');
  const sha = randomBytes(32).toString('hex');
  const now = new Date('2026-11-10T10:00:00Z');
  await db()
    .insert(financeDocuments)
    .values({
      id: stmtDocId,
      burrowId: TEST_BURROW_ID,
      sha256: sha,
      size: 64,
      mediaType: 'application/xml',
      originalName: 'statement.xml',
      path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
      firstSource: 'import',
      receivedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  statementId = newId('financeStatement');
  await db()
    .insert(financeBankStatements)
    .values({
      id: statementId,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      bankAccountId,
      documentId: stmtDocId,
      statementRef: 'STMT-2026-11',
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      openingBalance: 100_000,
      closingBalance: 98_160,
      currency: 'EUR',
      linesInFile: 1,
      linesTotal: 1,
      fingerprint: randomBytes(16).toString('hex'),
      createdAt: now,
    });

  supplier = newId('financeCounterparty');
  await db()
    .insert(financeCounterparties)
    .values({
      id: supplier,
      burrowId: TEST_BURROW_ID,
      name: 'Example Vendor',
      nameNorm: 'example vendor',
      defaultAccountCode: { [holding]: '4120', [trading]: '4120' },
      defaultVatCode: { [holding]: 'none', [trading]: 'none' },
      createdAt: now,
      updatedAt: now,
    });
});

describe('foreign receipt rate suggestions and ECB demand', () => {
  it('fetches ECB rates for a currency only receipts use without ever auto-drafting the receipt', async () => {
    ecbHas.set('GBP', [ecbRow('GBP', '2026-11-02', '0.8400')]);
    const { dossierId } = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      currency: 'GBP',
      issueDate: '2026-11-02',
      number: 'RCP-GBP-1',
      totalGross: 2000,
    });
    expect(await fxCurrenciesInUse(db(), TEST_BURROW_ID)).toContain('GBP');

    const stop = listenForRatesWanted();
    try {
      await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [dossierId] });
      await t.services.background.settle();
    } finally {
      stop();
    }

    // Stored ECB rates without auto-drafting the receipt.
    const liveDrafts = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
    expect(liveDrafts).toEqual([]);

    const page = await apiCall<FinanceDossierAnswer>('finance.dossiersGet', { params: { dossierId } });
    expect(page.ecbRate).toBeNull();
    expect(page.suggestedRate).toEqual({
      source: 'ecb',
      currency: 'GBP',
      rate: invertEcbRate('0.8400'),
      date: '2026-11-02',
    });

    // Clean up this receipt by marking it not_invoice so later currency tests stay isolated.
    await httpCall('POST', `/dossiers/${dossierId}/act`, { action: 'not_invoice', expectedVersion: 1 });
  });

  it('suggests exact day, weekend fallback, and none when missing, and omits suggestedRate below minor 93', async () => {
    await storeEcb(
      'USD',
      [
        { day: '2026-11-02', quote: '1.1494' }, // Monday -> ~0.8700191404
        { day: '2026-11-06', quote: '1.1300' }, // Friday -> ~0.8849557522
      ],
      '2026-11-06',
    );
    const { dossierId: mondayId } = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      currency: 'USD',
      issueDate: '2026-11-02',
      number: 'RCP-USD-MON',
      totalGross: 2000,
    });
    const { dossierId: sundayId } = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      currency: 'USD',
      issueDate: '2026-11-08', // Sunday -> Friday 2026-11-06
      number: 'RCP-USD-SUN',
      totalGross: 2000,
    });
    const { dossierId: missingDayId } = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      currency: 'USD',
      issueDate: '2026-11-04', // Wednesday not stored
      number: 'RCP-USD-MISS',
      totalGross: 2000,
    });

    const monPage = await apiCall<FinanceDossierAnswer>('finance.dossiersGet', {
      params: { dossierId: mondayId },
    });
    expect(monPage.ecbRate).toBeNull();
    expect(monPage.suggestedRate).toEqual({
      source: 'ecb',
      currency: 'USD',
      rate: invertEcbRate('1.1494'),
      date: '2026-11-02',
    });

    const sunPage = await apiCall<FinanceDossierAnswer>('finance.dossiersGet', {
      params: { dossierId: sundayId },
    });
    expect(sunPage.suggestedRate).toEqual({
      source: 'ecb',
      currency: 'USD',
      rate: invertEcbRate('1.1300'),
      date: '2026-11-06',
    });

    const missPage = await apiCall<FinanceDossierAnswer>('finance.dossiersGet', {
      params: { dossierId: missingDayId },
    });
    expect(missPage.suggestedRate).toBeNull();

    // To do carries suggestedRate on ready foreign receipts at minor 93.
    const todo92 = await apiCall<FinanceTodoList>('finance.todo', {
      query: { administrationId: holding, group: 'look' },
    });
    const monRow = todo92.items.find((i) => i.dossier?.id === mondayId);
    const sunRow = todo92.items.find((i) => i.dossier?.id === sundayId);
    const missRow = todo92.items.find((i) => i.dossier?.id === missingDayId);
    expect(monRow?.noDraftReason).toMatchObject({ code: 'fx_rate', currency: 'USD', baseCurrency: 'EUR' });
    expect(monRow?.suggestedRate).toEqual(monPage.suggestedRate);
    expect(sunRow?.suggestedRate).toEqual(sunPage.suggestedRate);
    expect(missRow?.suggestedRate).toBeUndefined();

    // Below minor 93, suggestedRate is omitted from both dossiersGet and To do.
    const monOld = await apiCall<FinanceDossierAnswer>(
      'finance.dossiersGet',
      { params: { dossierId: mondayId } },
      FINANCE_RATES_BEFORE_START_MINOR - 1,
    );
    expect('suggestedRate' in monOld).toBe(false);
    const todoOld = await apiCall<FinanceTodoList>(
      'finance.todo',
      { query: { administrationId: holding, group: 'look' } },
      FINANCE_RATES_BEFORE_START_MINOR - 1,
    );
    const monOldRow = todoOld.items.find((i) => i.dossier?.id === mondayId);
    expect(monOldRow).toBeDefined();
    expect('suggestedRate' in (monOldRow ?? {})).toBe(false);

    // Tapping the ECB suggestion stores it as the owner's own rate (fx_from: 'person', fxSource: 'manual', fxDate: null).
    const suggestedRate = monPage.suggestedRate;
    expect(suggestedRate).not.toBeNull();
    if (!suggestedRate) throw new Error('expected suggestedRate');
    const tap = await httpCall('POST', `/dossiers/${mondayId}/act`, {
      action: 'ready',
      expectedVersion: monPage.dossier.version,
      fxRate: suggestedRate.rate,
    });
    expect(tap.statusCode, tap.body).toBe(200);
    const [draft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, mondayId), eq(financeProposals.status, 'draft')));
    expect(draft).toBeDefined();
    if (!draft) throw new Error('expected draft');
    expect(draft.madeBy).toBe('person');
    expect(draft.fxFrom).toBe('person');
    expect(draft.fxDate).toBeNull();
    expect(draft.lines.some((l) => l.fxSource === 'manual' && l.fxRate === suggestedRate.rate)).toBe(true);

    // Change rate stays available on that draft and keeps fxFrom: 'person' / fxSource: 'manual'.
    const changed = await httpCall('PATCH', `/proposals/${draft.id}`, {
      expectedVersion: draft.version,
      fxRate: '0.90',
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const [afterChange] = await db().select().from(financeProposals).where(eq(financeProposals.id, draft.id));
    expect(afterChange?.fxFrom).toBe('person');
    expect(afterChange?.fxDate).toBeNull();
    expect(afterChange?.lines.some((l) => l.fxSource === 'manual' && l.fxRate === '0.90')).toBe(true);
  });

  it('offers the linked euro bank line rate first over ECB, and tapping it drafts the receipt and follows its payment', async () => {
    const bankLineId = await seedBankLine({
      adminId: holding,
      amount: -1840, // €18.40 taken by the bank for a $20.00 receipt -> 0.92
      currency: 'EUR',
      bookingDate: '2026-11-02',
      description: 'CARD PAYMENT USD 20.00',
    });
    const { dossierId } = await seedDossier({
      adminId: holding,
      kind: 'receipt',
      currency: 'USD',
      issueDate: '2026-11-02',
      number: 'RCP-USD-BANK',
      totalGross: 2000,
      bankLineId,
    });

    const page = await apiCall<FinanceDossierAnswer>('finance.dossiersGet', { params: { dossierId } });
    expect(page.suggestedRate).toEqual({
      source: 'bank_line',
      currency: 'USD',
      rate: '0.92',
      bankAmount: 1840,
      bankLineId,
    });

    const todo = await apiCall<FinanceTodoList>('finance.todo', {
      query: { administrationId: holding, group: 'look' },
    });
    const row = todo.items.find((i) => i.dossier?.id === dossierId);
    expect(row?.suggestedRate).toEqual(page.suggestedRate);

    // Tapping the bank-line suggestion stores fx_from: 'person' at 0.92 (€18.40) and drafts the bank line's payment.
    const tap = await httpCall('POST', `/dossiers/${dossierId}/act`, {
      action: 'ready',
      expectedVersion: page.dossier.version,
      fxRate: '0.92',
    });
    expect(tap.statusCode, tap.body).toBe(200);
    const [receiptDraft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, dossierId), eq(financeProposals.status, 'draft')));
    expect(receiptDraft?.fxFrom).toBe('person');
    expect(receiptDraft?.lines.find((l) => l.accountCode === '1600')?.credit).toBe(1840);

    const [paymentDraft] = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.bankLineId, bankLineId), eq(financeProposals.status, 'draft')));
    expect(paymentDraft).toBeDefined();
    expect(paymentDraft?.lines.find((l) => l.accountCode === '1100')?.credit).toBe(1840);
  });
});

describe('invoices from before the books start', () => {
  it('drafts nothing for pre-start documents, groups them per business, sets aside all + supersedes untouched rule drafts while keeping edited drafts untouched', async () => {
    // 1. Fresh pre-start invoice (2025-12-10 < 2026-01-01): booking and stranded catch-up make no draft.
    const { dossierId: preFreshId } = await seedDossier({
      adminId: holding,
      currency: 'CHF',
      issueDate: '2025-12-10',
      number: 'PRE-01',
      totalGross: 5000,
    });
    // Pre-start CHF invoice must NOT create ECB demand.
    expect(await fxCurrenciesInUse(db(), TEST_BURROW_ID)).not.toContain('CHF');

    await draftReadyDossiers(t.services, { burrowId: TEST_BURROW_ID, dossierIds: [preFreshId] });
    await draftStrandedDossiers(t.services, TEST_BURROW_ID);
    await t.services.background.settle();
    const freshDrafts = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.dossierId, preFreshId));
    expect(freshDrafts).toEqual([]);

    // 2. Existing pre-start invoice with an UNTOUCHED rule-made draft (like John's 5 drafts on Home).
    const { dossierId: preRuleId } = await seedDossier({
      adminId: holding,
      status: 'proposed',
      issueDate: '2022-05-14',
      number: 'PRE-02',
      totalGross: 7500,
    });
    const untouchedDraftId = newId('financeProposal');
    const now = new Date('2026-11-10T10:00:00Z');
    const sampleLines = (dossierId: string, amount: number): ProposalLine[] => [
      {
        accountCode: '4120',
        debit: amount,
        credit: 0,
        description: 'Pre-start cost',
        vatCode: 'none',
        vatRate: '0',
        vatBase: amount,
        counterpartyId: supplier,
        itemRef: null,
        documentId: null,
        bankLineId: null,
        sourceCurrency: null,
        sourceAmount: null,
        fxRate: null,
        fxSource: null,
      },
      {
        accountCode: '1600',
        debit: 0,
        credit: amount,
        description: 'Pre-start payable',
        vatCode: null,
        vatRate: null,
        vatBase: null,
        counterpartyId: supplier,
        itemRef: `${supplier}:~${dossierId}`,
        documentId: null,
        bankLineId: null,
        sourceCurrency: null,
        sourceAmount: null,
        fxRate: null,
        fxSource: null,
      },
    ];
    await db()
      .insert(financeProposals)
      .values({
        id: untouchedDraftId,
        burrowId: TEST_BURROW_ID,
        adminId: holding,
        kind: 'purchase',
        status: 'draft',
        version: 1,
        entryDate: '2022-05-14',
        description: 'Old rule draft',
        lines: sampleLines(preRuleId, 7500),
        madeBy: 'rule',
        edited: false,
        dossierId: preRuleId,
        counterpartyId: supplier,
        invoiceNumber: 'PRE-02',
        createdAt: now,
        updatedAt: now,
      });

    // 3. Existing pre-start invoice with an open check_fields question.
    const { dossierId: preAskId } = await seedDossier({
      adminId: holding,
      status: 'needs_review',
      issueDate: '2025-11-01',
      number: 'PRE-03',
      totalGross: 3000,
    });
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        adminId: holding,
        dossierId: preAskId,
        reason: 'check_fields',
        status: 'open',
        dossierVersion: 1,
        createdAt: now,
      });

    // 4. Existing pre-start invoice with an EDITED draft (must stay untouched!).
    const { dossierId: preEditedId } = await seedDossier({
      adminId: holding,
      status: 'proposed',
      issueDate: '2025-12-20',
      number: 'PRE-EDITED',
      totalGross: 4200,
    });
    // The owner can't make one by hand any more; one made before that rule is still theirs.
    await expect(
      t.commit(IDS.mara, financeCreateProposal, {
        administrationId: holding,
        dossierId: preEditedId,
        kind: 'purchase',
        entryDate: '2025-12-20',
        description: 'Owner edited pre-start draft',
        counterpartyId: supplier,
        invoiceNumber: 'PRE-EDITED',
        lines: sampleLines(preEditedId, 4200),
      }),
    ).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'proposal_problems', reason: 'before_start' }) },
    });
    const editedDraftId = newId('financeProposal');
    await db()
      .insert(financeProposals)
      .values({
        id: editedDraftId,
        burrowId: TEST_BURROW_ID,
        adminId: holding,
        kind: 'purchase',
        status: 'draft',
        version: 1,
        entryDate: '2025-12-20',
        description: 'Owner edited pre-start draft',
        lines: sampleLines(preEditedId, 4200),
        madeBy: 'person',
        edited: false,
        dossierId: preEditedId,
        counterpartyId: supplier,
        invoiceNumber: 'PRE-EDITED',
        createdAt: now,
        updatedAt: now,
      });

    // 5. A second business (Trading, startDate 2026-04-01) has its own pre-start invoice (2026-02-15).
    const { dossierId: tradingPreId } = await seedDossier({
      adminId: trading,
      issueDate: '2026-02-15',
      number: 'TR-PRE-1',
      totalGross: 1900,
    });

    // To do at minor 93 groups pre-start docs once per business, excluding them + untouched rule drafts from items,
    // while keeping the edited draft in `items` (`look`).
    const todo92 = await apiCall<FinanceTodoList>('finance.todo', { query: {} });
    expect(todo92.beforeStart).toHaveLength(2);
    const holdingGroup = todo92.beforeStart?.find((g) => g.administrationId === holding);
    const tradingGroup = todo92.beforeStart?.find((g) => g.administrationId === trading);
    expect(holdingGroup).toMatchObject({ administrationId: holding, startDate: '2026-01-01', count: 3 });
    expect(holdingGroup?.dossiers.map((d) => d.id)).toEqual([preRuleId, preAskId, preFreshId]);
    expect(tradingGroup).toMatchObject({ administrationId: trading, startDate: '2026-04-01', count: 1 });
    expect(tradingGroup?.dossiers.map((d) => d.id)).toEqual([tradingPreId]);

    // Grouped items + untouched rule draft are NOT individual rows; edited draft IS still its own row in `look`.
    expect(todo92.items.some((i) => i.dossier?.id === preFreshId || i.dossier?.id === preRuleId)).toBe(false);
    expect(todo92.items.some((i) => i.proposal?.id === untouchedDraftId)).toBe(false);
    expect(todo92.items.some((i) => i.proposal?.id === editedDraftId && i.group === 'look')).toBe(true);

    // Below minor 93: `beforeStart` is omitted and pre-start items stay in `items`.
    const todoOld = await apiCall<FinanceTodoList>(
      'finance.todo',
      { query: { administrationId: holding } },
      FINANCE_RATES_BEFORE_START_MINOR - 1,
    );
    expect('beforeStart' in todoOld).toBe(false);
    expect(todoOld.items.some((i) => i.proposal?.id === untouchedDraftId)).toBe(true);

    // Wrong expectedStartDate refuses with 409 stale.
    const staleRes = await httpCall('POST', `/administrations/${holding}/dossiers/before-start/set-aside`, {
      expectedStartDate: '2025-01-01',
    });
    expect(staleRes.statusCode).toBe(409);

    // One-tap Set aside for Holding: sets aside all 3 eligible, supersedes untouched rule draft, leaves edited draft untouched!
    const done = await apiCall<FinanceBeforeStartSetAsideDone>('finance.dossiersSetAsideBeforeStart', {
      params: { administrationId: holding },
      body: { expectedStartDate: '2026-01-01' },
    });
    expect(done).toEqual({ setAside: 3, supersededDrafts: 1, skippedEdited: 1, remaining: 0 });

    // Untouched rule draft superseded; edited draft still live.
    const [untouchedAfter] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, untouchedDraftId));
    expect(untouchedAfter?.status).toBe('superseded');
    const [editedAfter] = await db()
      .select()
      .from(financeProposals)
      .where(eq(financeProposals.id, editedDraftId));
    expect(editedAfter?.status).toBe('draft');

    // Open question on preAskId is closed.
    const openQs = await db()
      .select()
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, preAskId), eq(financeQuestions.status, 'open')));
    expect(openQs).toEqual([]);

    // Set-aside pre-start docs STAY in Documents archive (not in mail-junk `aside`), marked `beforeStart: true`.
    const docsList = await apiCall<{ dossiers: FinanceDossierSummary[] }>('finance.dossiersList', {
      query: { administrationId: holding },
    });
    const archivedFresh = docsList.dossiers.find((d) => d.id === preFreshId);
    expect(archivedFresh).toMatchObject({ status: 'not_invoice', beforeStart: true });
    expect(archivedFresh?.setAside).toBeUndefined();
    const asideList = await apiCall<{ dossiers: FinanceDossierSummary[] }>('finance.dossiersList', {
      query: { administrationId: holding, aside: true },
    });
    expect(asideList.dossiers.some((d) => d.id === preFreshId)).toBe(false);

    // Set-aside pre-start docs STAY in Files under their original folder (`purchases`), marked `beforeStart: true`.
    const files2025 = await apiCall<FinanceArchiveList>('finance.archiveList', {
      query: { administrationId: holding, year: 2025, folder: 'purchases', limit: 50 },
    });
    expect(files2025.documents.find((e) => e.dossierId === preFreshId)?.beforeStart).toBe(true);

    // Dossier page shows `beforeStart: true` at minor 93 and omits it below minor 93.
    const page92 = await apiCall<FinanceDossierAnswer>('finance.dossiersGet', {
      params: { dossierId: preFreshId },
    });
    expect(page92.dossier.beforeStart).toBe(true);
    const pageOld = await apiCall<FinanceDossierAnswer>(
      'finance.dossiersGet',
      { params: { dossierId: preFreshId } },
      FINANCE_RATES_BEFORE_START_MINOR - 1,
    );
    expect('beforeStart' in pageOld.dossier).toBe(false);
    const filesOld = await apiCall<FinanceArchiveList>(
      'finance.archiveList',
      { query: { administrationId: holding, year: 2025, folder: 'purchases', limit: 50 } },
      FINANCE_RATES_BEFORE_START_MINOR - 1,
    );
    expect('beforeStart' in (filesOld.documents.find((e) => e.dossierId === preFreshId) ?? {})).toBe(false);

    // Reopening a before-start dossier clears `beforeStart`.
    const reopen = await httpCall('POST', `/dossiers/${preFreshId}/act`, {
      action: 'reopen',
      expectedVersion: page92.dossier.version,
    });
    expect(reopen.statusCode, reopen.body).toBe(200);
    expect(reopen.json().dossier.beforeStart).toBeUndefined();

    // Moving Trading's startDate earlier (2026-04-01 -> 2026-01-01) drafts its waiting ready dossier (2026-02-15)!
    const stopReady = listenForReadyDossiers();
    try {
      const [tradingRow] = await db()
        .select()
        .from(financeAdministrations)
        .where(eq(financeAdministrations.id, trading));
      if (!tradingRow) throw new Error('expected trading admin');
      const moveStart = await httpCall('PATCH', `/administrations/${trading}`, {
        expectedVersion: tradingRow.version,
        changes: { startDate: '2026-01-01' },
      });
      expect(moveStart.statusCode, moveStart.body).toBe(200);
      await t.services.background.settle();
    } finally {
      stopReady();
    }
    const tradingDrafts = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, tradingPreId), eq(financeProposals.status, 'draft')));
    expect(tradingDrafts).toHaveLength(1);
    expect(tradingDrafts[0]?.dossierId).toBe(tradingPreId);
    expect(tradingDrafts[0]?.madeBy).toBe('rule');
  });

  it('never books a document from before the books, whatever day its draft has', async () => {
    // A December invoice that reached Holding in January, after its books began on 1 January.
    const { dossierId } = await seedDossier({
      adminId: holding,
      status: 'proposed',
      issueDate: '2025-12-28',
      number: 'PRE-LATE',
      totalGross: 2500,
    });
    const lines: ProposalLine[] = [
      {
        accountCode: '4200',
        debit: 2500,
        credit: 0,
        description: 'Late pre-start cost',
        vatCode: 'none',
        vatRate: '0',
        vatBase: 2500,
        counterpartyId: supplier,
        itemRef: null,
        documentId: null,
        bankLineId: null,
        sourceCurrency: null,
        sourceAmount: null,
        fxRate: null,
        fxSource: null,
      },
      {
        accountCode: '1600',
        debit: 0,
        credit: 2500,
        description: 'Late pre-start payable',
        vatCode: null,
        vatRate: null,
        vatBase: null,
        counterpartyId: supplier,
        itemRef: `${supplier}:~${dossierId}`,
        documentId: null,
        bankLineId: null,
        sourceCurrency: null,
        sourceAmount: null,
        fxRate: null,
        fxSource: null,
      },
    ];
    const draft = {
      administrationId: holding,
      dossierId,
      kind: 'purchase' as const,
      entryDate: '2026-01-05',
      description: 'Owner draft for a late pre-start invoice',
      counterpartyId: supplier,
      invoiceNumber: 'PRE-LATE',
      lines,
    };
    // Making it by hand is refused, as a day before the start is.
    await expect(t.commit(IDS.mara, financeCreateProposal, draft)).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'proposal_problems', reason: 'before_start' }) },
    });

    // One the owner made before this rule waits in Needs a look with its reason, and approving it is refused.
    const proposalId = newId('financeProposal');
    const now = new Date('2026-11-10T10:00:00Z');
    await db().insert(financeProposals).values({
      id: proposalId,
      burrowId: TEST_BURROW_ID,
      adminId: holding,
      kind: 'purchase',
      status: 'draft',
      version: 1,
      entryDate: draft.entryDate,
      description: draft.description,
      lines,
      madeBy: 'person',
      edited: true,
      dossierId,
      counterpartyId: supplier,
      invoiceNumber: 'PRE-LATE',
      createdAt: now,
      updatedAt: now,
    });
    const todo = await apiCall<FinanceTodoList>('finance.todo', { query: { administrationId: holding } });
    const row = todo.items.find((i) => i.proposal?.id === proposalId);
    expect(row).toMatchObject({ group: 'look', proposal: { problems: ['before_start'] } });
    await expect(
      t.commit(IDS.mara, financeApproveProposal, {
        proposalId,
        expectedVersion: 1,
        idempotencyKey: `approve-${proposalId}`,
      }),
    ).rejects.toMatchObject({
      extra: { details: expect.objectContaining({ code: 'proposal_problems', problems: ['before_start'] }) },
    });
    const [kept] = await db().select().from(financeProposals).where(eq(financeProposals.id, proposalId));
    expect(kept?.status).toBe('draft');
  });
});

describe('documents set aside as before the books', () => {
  /** A business whose books start on `startDate`, and the supplier's accounts there so booking can draft. */
  async function business(name: string, startDate: string): Promise<string> {
    const res = await httpCall('POST', '/administrations', {
      name,
      legalName: `Example ${name} B.V.`,
      legalForm: 'B.V.',
      formKind: 'bv',
      country: 'NL',
      registrationId: null,
      vatId: null,
      vatTaxNumber: null,
      tradeNames: [],
      addresses: [],
      formerNames: [],
      baseCurrency: 'EUR',
      fiscalYearStartMonth: 1,
      startDate,
      vatPeriod: 'quarter',
      vatFiling: 'returns',
      officialFiler: 'accountant',
      officialFilerNote: null,
      chart: 'nl_small_business',
    });
    expect(res.statusCode, res.body).toBe(201);
    const id: string = res.json().administration.id;
    const [cp] = await db()
      .select()
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, supplier));
    await db()
      .update(financeCounterparties)
      .set({
        defaultAccountCode: { ...(cp?.defaultAccountCode ?? {}), [id]: '4120' },
        defaultVatCode: { ...(cp?.defaultVatCode ?? {}), [id]: 'none' },
      })
      .where(eq(financeCounterparties.id, supplier));
    return id;
  }

  const setAsideAll = (administrationId: string, expectedStartDate: string) =>
    apiCall<FinanceBeforeStartSetAsideDone>('finance.dossiersSetAsideBeforeStart', {
      params: { administrationId },
      body: { expectedStartDate },
    });

  const dossierRow = async (id: string) =>
    (await db().select().from(financeDossiers).where(eq(financeDossiers.id, id)))[0];

  it('keeps one in its business until it is reopened, as one set aside', async () => {
    const later = await business('Later', '2026-07-01');
    const { dossierId } = await seedDossier({ adminId: later, issueDate: '2026-03-10', number: 'LATE-01' });
    expect(await setAsideAll(later, '2026-07-01')).toMatchObject({ setAside: 1 });

    // Holding's books start in January, yet moved there it would wait in no business at all.
    const before = await dossierRow(dossierId);
    const moved = await httpCall('POST', `/dossiers/${dossierId}/route`, {
      administrationId: holding,
      expectedVersion: before?.version,
    });
    expect(moved.statusCode).toBe(409);
    expect(moved.json()).toMatchObject({ error: { details: { code: 'not_ready', reason: 'before_start' } } });
    expect(await dossierRow(dossierId)).toMatchObject({
      adminId: later,
      status: 'not_invoice',
      version: before?.version,
    });

    // Reopened first, it moves and waits there.
    const reopened = await httpCall('POST', `/dossiers/${dossierId}/act`, {
      action: 'reopen',
      expectedVersion: before?.version,
    });
    expect(reopened.statusCode, reopened.body).toBe(200);
    const routed = await httpCall('POST', `/dossiers/${dossierId}/route`, {
      administrationId: holding,
      expectedVersion: reopened.json().dossier.version,
    });
    expect(routed.statusCode, routed.body).toBe(200);
    const after = await dossierRow(dossierId);
    expect(after).toMatchObject({ adminId: holding, beforeStartAt: null });
    expect(after?.status).not.toBe('not_invoice');
  });

  it('brings back those inside the books when the first day moves earlier, and drafts them', async () => {
    const earlier = await business('Earlier', '2026-07-01');
    const { dossierId: inside } = await seedDossier({
      adminId: earlier,
      issueDate: '2026-03-10',
      number: 'IN-01',
    });
    const { dossierId: still } = await seedDossier({
      adminId: earlier,
      issueDate: '2025-10-01',
      number: 'OUT-01',
    });
    expect(await setAsideAll(earlier, '2026-07-01')).toMatchObject({ setAside: 2 });

    const stopReady = listenForReadyDossiers();
    try {
      const [row] = await db()
        .select()
        .from(financeAdministrations)
        .where(eq(financeAdministrations.id, earlier));
      const moveStart = await httpCall('PATCH', `/administrations/${earlier}`, {
        expectedVersion: row?.version,
        changes: { startDate: '2026-01-01' },
      });
      expect(moveStart.statusCode, moveStart.body).toBe(200);
      await t.services.background.settle();
    } finally {
      stopReady();
    }

    // Inside the books now: the mark goes and booking drafts it like any waiting document.
    const back = await dossierRow(inside);
    expect(back?.beforeStartAt).toBeNull();
    expect(back?.status).not.toBe('not_invoice');
    const drafts = await db()
      .select()
      .from(financeProposals)
      .where(and(eq(financeProposals.dossierId, inside), eq(financeProposals.status, 'draft')));
    expect(drafts.map((d) => d.madeBy)).toEqual(['rule']);
    const page = await apiCall<FinanceDossierAnswer>('finance.dossiersGet', {
      params: { dossierId: inside },
    });
    expect(page.dossier.beforeStart).toBeUndefined();

    // Still before the new first day: it stays set aside.
    expect(await dossierRow(still)).toMatchObject({ status: 'not_invoice' });
    expect((await dossierRow(still))?.beforeStartAt).not.toBeNull();
  });
});
