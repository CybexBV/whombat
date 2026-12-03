/**
 * Finance items 11 & 13 integration tests:
 * - Item 11 (unpaid sales invoices past their payment term): To do (`kind: 'overdue_invoice'`, `group: 'look'`,
 *   `only=overdue`), Overview `overdueSalesCount`, Inbox `<adminId>:overdue_sales` (count only, FIN-04, snoozable,
 *   not ignorable, `financeAnswerFor` minor fallback), partial vs full payment clearing.
 * - Item 13 (what applies, who files, by when): `finance.deadlinesList`, `finance.deadlinesSet`,
 *   `finance.deadlineFilerSet` across BV, eenmanszaak and KOR; VAT & handover ordered first; standard Dutch VAT dates
 *   (monthly, quarterly, yearly 31 March, weekend pay-before flag); owner-entered notice date winning in deadlines,
 *   Overview, To do (`only=deadlines`) and Inbox (`<adminId>:deadlines`, fixed words + date/count, no amounts or
 *   free-text notes per FIN-04); marking done; signed events; owner-only enforcement & no MCP tool; previous-minor
 *   compatibility on a seeded DB with migration 0085 applied; background reminder refresh on day rollover.
 *
 * Needs Postgres: exercises migrations, journal open items, deadlines/filers persistence, Inbox snooze/ignore,
 * signed audit events, and protocol-minor compatibility through routes and commands.
 */
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { api, type FinanceAdministrationInput, MCP_TOOLS, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_DEADLINES_MINOR, FINANCE_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accounts as authAccounts,
  burrows,
  events,
  financeAccounts,
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDeadlines,
  financeDocuments,
  financeDossiers,
  financeQuestions,
  principals,
} from '../db/schema/index';
import { needsYouListAll } from '../home/needs-you-list';
import { ignoreNeedsYou, snoozeNeedsYou } from '../home/snoozes';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { financeApproveProposal, financeCreateProposal } from './commands/booking';
import { financeDeadlineFilerSet, financeDeadlineSet } from './commands/deadlines';
import { financeRunImport } from './commands/imports';
import { financeSetEnabled } from './commands/settings';
import { normalizeCounterpartyName } from './counterparties';
import { runImport } from './imports/runner';
import {
  createWaitingReminderRefresher,
  financeAnswerFor,
  financeNeedsYou,
  registerFinanceInboxSource,
} from './inbox';
import { financeUploadTarget } from './uploads';

const t = useTestServer({ seed: true });
const db = () => t.services.db;
const key = () => `k_${randomBytes(8).toString('hex')}`;
const BURROW = 'burrow-hq';
let ownerAccount: typeof authAccounts.$inferSelect;
let realClock: () => Date;
let currentNow = new Date('2026-09-23T10:00:00Z');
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
  protocolMinor = FINANCE_DEADLINES_MINOR,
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
      createdAt: currentNow,
      updatedAt: currentNow,
    });
  return id;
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
  seq += 1;
  const cpId = await seedCounterparty(opts.counterpartyName);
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
      receivedAt: currentNow,
      createdAt: currentNow,
      updatedAt: currentNow,
    });
  const dossierId = newId('financeDossier');
  const fields = {
    ...emptyInvoiceFields(),
    invoiceNumber: opts.invoiceNumber,
    issueDate: opts.issueDate,
    dueDate: opts.dueDate,
    currency: 'EUR',
    totalGross: opts.gross,
    totalNet: opts.gross,
    totalVat: 0,
    ...(opts.side === 'sales'
      ? { buyer: { ...emptyInvoiceFields().buyer, name: opts.counterpartyName } }
      : { supplier: { ...emptyInvoiceFields().supplier, name: opts.counterpartyName } }),
  };
  await db()
    .insert(financeDossiers)
    .values({
      id: dossierId,
      burrowId: TEST_BURROW_ID,
      adminId: opts.adminId,
      kind: opts.side === 'sales' ? 'sales_invoice' : 'purchase_invoice',
      status: 'ready',
      version: 1,
      fields,
      checks: [],
      routing: {
        decision: 'assigned',
        rule: 'person',
        evidence: [],
        candidates: [opts.adminId],
        reason: null,
      },
      createdAt: currentNow,
      updatedAt: currentNow,
    });

  const itemRef = `${cpId}:${opts.invoiceNumber}`;
  const isSale = opts.side === 'sales';
  const created = await t.commit(IDS.mara, financeCreateProposal, {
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
  if (created.status !== 'ok') throw new Error(`create proposal failed: ${JSON.stringify(created)}`);
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: created.result.version,
    idempotencyKey: key(),
  });
  if (approved.status !== 'ok') throw new Error(`approve proposal failed: ${JSON.stringify(approved)}`);
  return { cpId, dossierId, itemRef };
}

async function bookCustomerPayment(
  adminId: string,
  cpId: string,
  itemRef: string,
  amount: number,
  date: string,
) {
  const created = await t.commit(IDS.mara, financeCreateProposal, {
    administrationId: adminId,
    kind: 'bank',
    entryDate: date,
    description: `Payment ${itemRef}`,
    counterpartyId: cpId,
    lines: [line('1100', amount, 0), line('1300', 0, amount, { counterpartyId: cpId, itemRef })],
  });
  if (created.status !== 'ok') throw new Error(`payment create failed: ${JSON.stringify(created)}`);
  const approved = await t.commit(IDS.mara, financeApproveProposal, {
    proposalId: created.result.id,
    expectedVersion: created.result.version,
    idempotencyKey: key(),
  });
  if (approved.status !== 'ok') throw new Error(`payment approve failed: ${JSON.stringify(approved)}`);
}

beforeAll(async () => {
  registerFinanceInboxSource();
  realClock = t.services.clock;
  t.services.clock = () => currentNow;
  const [ownerPrincipal] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
  if (!ownerPrincipal?.accountId) throw new Error('missing owner account');
  const [acct] = await db().select().from(authAccounts).where(eq(authAccounts.id, ownerPrincipal.accountId));
  if (!acct) throw new Error('missing auth account');
  ownerAccount = acct;
  const en = await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
  expect(en.status).toBe('ok');
});

afterAll(() => {
  t.services.clock = realClock;
});

describe('Item 11: unpaid sales invoices past their payment term', () => {
  it('raises To do rows, Overview count and snoozable FIN-04 Inbox item, and clears when paid in full', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Overdue Sales Biz');

    // One overdue sales invoice (due 2026-09-01 -> 22 days past due on 2026-09-23).
    const overdue = await bookInvoice({
      adminId: biz.id,
      side: 'sales',
      counterpartyName: 'Late Payer Example B.V.',
      invoiceNumber: 'INV-9001',
      issueDate: '2026-08-02',
      dueDate: '2026-09-01',
      gross: 121_000,
    });
    // One sales invoice still within term (due 2026-10-15) -> must NOT appear.
    await bookInvoice({
      adminId: biz.id,
      side: 'sales',
      counterpartyName: 'On Time Example B.V.',
      invoiceNumber: 'INV-9002',
      issueDate: '2026-09-15',
      dueDate: '2026-10-15',
      gross: 50_000,
    });
    // One overdue purchase invoice (payable) -> must NOT appear as an unpaid sales invoice.
    await bookInvoice({
      adminId: biz.id,
      side: 'purchase',
      counterpartyName: 'Supplier Example B.V.',
      invoiceNumber: 'SUP-77',
      issueDate: '2026-07-01',
      dueDate: '2026-07-31',
      gross: 30_000,
    });

    // To do at FINANCE_DEADLINES_MINOR includes the overdue sales invoice in `look` and filters with `only=overdue`.
    const todo = await apiCall('finance.todo', { query: { administrationId: biz.id } });
    const overdueItems = todo.items.filter((i: { kind: string }) => i.kind === 'overdue_invoice');
    expect(overdueItems.length).toBe(1);
    expect(overdueItems[0]).toMatchObject({
      group: 'look',
      kind: 'overdue_invoice',
      administrationId: biz.id,
      date: '2026-09-01',
      overdueInvoice: {
        administrationId: biz.id,
        itemRef: overdue.itemRef,
        dossierId: overdue.dossierId,
        counterpartyName: 'Late Payer Example B.V.',
        invoiceNumber: 'INV-9001',
        dueDate: '2026-09-01',
        daysOverdue: 22,
        currency: 'EUR',
        open: 121_000,
        original: 121_000,
      },
    });
    const onlyOverdue = await apiCall('finance.todo', {
      query: { administrationId: biz.id, only: 'overdue' },
    });
    expect(onlyOverdue.items.length).toBe(1);
    expect(onlyOverdue.items[0].kind).toBe('overdue_invoice');

    // Older minor below FINANCE_DEADLINES_MINOR omits overdue_invoice rows and Overview fields.
    const todoPrev = await apiCall(
      'finance.todo',
      { query: { administrationId: biz.id } },
      FINANCE_DEADLINES_MINOR - 1,
    );
    expect(todoPrev.items.filter((i: { kind: string }) => i.kind === 'overdue_invoice')).toEqual([]);
    expect(todoPrev.counts.look).toBe(todo.counts.look - 1);

    const ov = await apiCall('finance.overview', { query: { administrationId: biz.id } });
    expect(ov.businesses[0].overdueSalesCount).toBe(1);
    const ovPrev = await apiCall(
      'finance.overview',
      { query: { administrationId: biz.id } },
      FINANCE_DEADLINES_MINOR - 1,
    );
    expect(ovPrev.businesses[0].overdueSalesCount).toBeUndefined();
    expect(ovPrev.businesses[0].nextDeadline).toBeUndefined();

    // Inbox item: count per business, NO amounts, NO customer names, NO invoice numbers (FIN-04).
    const inbox = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    const item = inbox.find((i) => i.ref.id === `${biz.id}:overdue_sales`);
    expect(item).toBeDefined();
    expect(item?.ref.kind).toBe('finance');
    expect(item?.href).toBe(`/finance/todo?admin=${biz.id}&only=overdue`);
    const combinedText = `${item?.title ?? ''} ${item?.body ?? ''}`;
    expect(combinedText).not.toContain('Late Payer');
    expect(combinedText).not.toContain('INV-9001');
    expect(combinedText).not.toContain('1210');
    expect(combinedText).not.toContain('1,210');
    expect(combinedText).not.toContain('€');

    // `financeAnswerFor` adapts href cleanly for older apps.
    const adapt = async (minor: number) => {
      const res = (await financeAnswerFor(
        t.services,
        'home.overview',
        { needsYou: [item], needsYouList: [item] },
        minor,
      )) as { needsYou: Array<{ href?: string }> };
      return res.needsYou[0]?.href;
    };
    expect(await adapt(FINANCE_DEADLINES_MINOR)).toBe(`/finance/todo?admin=${biz.id}&only=overdue`);
    expect(await adapt(FINANCE_DEADLINES_MINOR - 1)).toBe(`/finance/reports?admin=${biz.id}&report=open`);
    expect(await adapt(FINANCE_MINOR - 1)).toBeUndefined();

    // Snoozable like other Finance Inbox items, and refuses ignore (`registerAnswerOnly`).
    const snooze = await t.commit(IDS.mara, snoozeNeedsYou, {
      ref: item?.ref as { kind: string; id: string },
      until: '2026-09-25T10:00:00.000Z',
    });
    expect(snooze.status).toBe('ok');
    await expect(
      t.commit(IDS.mara, ignoreNeedsYou, {
        ref: item?.ref as { kind: string; id: string },
        ignored: true,
      }),
    ).rejects.toThrow();

    // Partial payment leaves it overdue with updated remaining open amount.
    await bookCustomerPayment(biz.id, overdue.cpId, overdue.itemRef, 50_000, '2026-09-20');
    const afterPartial = await apiCall('finance.todo', {
      query: { administrationId: biz.id, only: 'overdue' },
    });
    expect(afterPartial.items.length).toBe(1);
    expect(afterPartial.items[0].overdueInvoice.open).toBe(71_000);
    expect(afterPartial.items[0].overdueInvoice.original).toBe(121_000);

    // Full payment clears To do, Overview count and Inbox immediately.
    await bookCustomerPayment(biz.id, overdue.cpId, overdue.itemRef, 71_000, '2026-09-22');
    const afterFull = await apiCall('finance.todo', {
      query: { administrationId: biz.id, only: 'overdue' },
    });
    expect(afterFull.items).toEqual([]);
    const ovPaid = await apiCall('finance.overview', { query: { administrationId: biz.id } });
    expect(ovPaid.businesses[0].overdueSalesCount).toBe(0);
    const inboxPaid = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    expect(inboxPaid.find((i) => i.ref.id === `${biz.id}:overdue_sales`)).toBeUndefined();
  });

  it('keeps opening-import receivable due dates in To do and Inbox and clears after full payment', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Opening Import Overdue Biz', { startDate: '2026-09-01' });

    const csv = Buffer.from(
      [
        'Relatie;Factuurnummer;Factuurdatum;Vervaldatum;Bedrag;Soort',
        'Opening Late Customer B.V.;OPEN-2026-01;2026-08-11;2026-09-10;121,00;debiteur',
        'Opening OnTime Customer B.V.;OPEN-2026-02;2026-08-25;2026-12-31;50,00;debiteur',
      ].join('\n'),
      'utf8',
    );
    const reserved = await apiCall('finance.documentsUpload', {
      body: { name: 'open-items.csv', size: csv.length, purpose: 'import', administrationId: biz.id },
    });
    const [burrow] = await db().select().from(burrows).where(eq(burrows.id, TEST_BURROW_ID));
    const [owner] = await db().select().from(principals).where(eq(principals.id, IDS.mara));
    if (!burrow || !owner) throw new Error('missing seed');
    const target = await financeUploadTarget(t.services, { burrow, principal: owner }, reserved.upload.id, {
      size: csv.length,
    });
    await writeFile(target.path, csv);
    const uploaded = await target.complete(undefined);

    const previewed = await apiCall('finance.importsPreview', {
      body: {
        administrationId: biz.id,
        kind: 'opening_csv',
        target: 'books',
        documentId: uploaded.document.id,
      },
    });
    expect(previewed.import.preview.problems.filter((p: { blocking: boolean }) => p.blocking)).toEqual([]);
    const started = await t.commit(IDS.mara, financeRunImport, {
      importId: previewed.import.id,
      start: false,
    });
    expect(started.status).toBe('ok');
    expect(await runImport(t.services, TEST_BURROW_ID, previewed.import.id)).toBe('done');

    // Imported past-due receivable appears in To do (`only=overdue`), Overview count and Inbox.
    const todo = await apiCall('finance.todo', {
      query: { administrationId: biz.id, only: 'overdue' },
    });
    expect(todo.items).toHaveLength(1);
    expect(todo.items[0].overdueInvoice).toMatchObject({
      invoiceNumber: 'OPEN202601',
      dueDate: '2026-09-10',
      daysOverdue: 13,
      open: 12_100,
    });
    const ov = await apiCall('finance.overview', { query: { administrationId: biz.id } });
    expect(ov.businesses[0].overdueSalesCount).toBe(1);
    const inbox = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    expect(inbox.find((i) => i.ref.id === `${biz.id}:overdue_sales`)).toBeDefined();

    // Paying the imported receivable in full clears To do, Overview and Inbox.
    const itemRef = todo.items[0].overdueInvoice.itemRef as string;
    const cpId = itemRef.slice(0, itemRef.indexOf(':'));
    await bookCustomerPayment(biz.id, cpId, itemRef, 12_100, '2026-09-22');
    const todoPaid = await apiCall('finance.todo', {
      query: { administrationId: biz.id, only: 'overdue' },
    });
    expect(todoPaid.items).toEqual([]);
    const ovPaid = await apiCall('finance.overview', { query: { administrationId: biz.id } });
    expect(ovPaid.businesses[0].overdueSalesCount).toBe(0);
    const inboxPaid = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    expect(inboxPaid.find((i) => i.ref.id === `${biz.id}:overdue_sales`)).toBeUndefined();
  });

  it('subtracts pending bank-line drafts from overdue sales across To do, Overview and Inbox', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Pending Draft Overdue Biz');
    const overdue = await bookInvoice({
      adminId: biz.id,
      side: 'sales',
      counterpartyName: 'Pending Payer B.V.',
      invoiceNumber: 'INV-PEND-1',
      issueDate: '2026-08-01',
      dueDate: '2026-08-31',
      gross: 80_000,
    });

    // Seed a bank account, statement and bank line, then create a pending draft paying the invoice in full.
    const [bankLedger] = await db()
      .select()
      .from(financeAccounts)
      .where(and(eq(financeAccounts.adminId, biz.id), eq(financeAccounts.code, '1100')));
    if (!bankLedger) throw new Error('missing 1100 account');
    const bankAccountId = newId('financeBankAccount');
    await db().insert(financeBankAccounts).values({
      id: bankAccountId,
      burrowId: TEST_BURROW_ID,
      adminId: biz.id,
      iban: 'NL91ABNA0417164300',
      name: 'Main Bank',
      currency: 'EUR',
      accountId: bankLedger.id,
      createdAt: currentNow,
      updatedAt: currentNow,
    });
    const stmtDocId = newId('financeDocument');
    const sha = randomBytes(32).toString('hex');
    await db()
      .insert(financeDocuments)
      .values({
        id: stmtDocId,
        burrowId: TEST_BURROW_ID,
        sha256: sha,
        size: 16,
        mediaType: 'application/xml',
        originalName: 'stmt.xml',
        path: `sha256/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
        firstSource: 'import',
        receivedAt: currentNow,
        createdAt: currentNow,
        updatedAt: currentNow,
      });
    const statementId = newId('financeStatement');
    await db().insert(financeBankStatements).values({
      id: statementId,
      burrowId: TEST_BURROW_ID,
      adminId: biz.id,
      bankAccountId,
      documentId: stmtDocId,
      statementRef: 'STMT-1',
      fromDate: '2026-09-20',
      toDate: '2026-09-22',
      openingBalance: 0,
      closingBalance: 80_000,
      currency: 'EUR',
      createdAt: currentNow,
    });
    const bankLineId = newId('financeBankLine');
    await db()
      .insert(financeBankLines)
      .values({
        id: bankLineId,
        burrowId: TEST_BURROW_ID,
        statementId,
        bankAccountId,
        adminId: biz.id,
        bookingDate: '2026-09-22',
        amount: 80_000,
        currency: 'EUR',
        counterpartyName: 'Pending Payer B.V.',
        description: 'Payment INV-PEND-1',
        lineHash: randomBytes(32).toString('hex'),
        status: 'new',
        createdAt: currentNow,
        updatedAt: currentNow,
      });

    // Before pending draft: overdue invoice appears in To do, Overview and Inbox.
    const beforeTodo = await apiCall('finance.todo', {
      query: { administrationId: biz.id, only: 'overdue' },
    });
    expect(beforeTodo.items).toHaveLength(1);

    // Pending (unapproved) bank-line draft pays the invoice in full -> reserves open amount to 0.
    const draft = await t.commit(IDS.mara, financeCreateProposal, {
      administrationId: biz.id,
      bankLineId,
      kind: 'bank',
      entryDate: '2026-09-22',
      description: 'Draft payment INV-PEND-1',
      counterpartyId: overdue.cpId,
      lines: [
        line('1100', 80_000, 0, { bankLineId }),
        line('1300', 0, 80_000, { counterpartyId: overdue.cpId, itemRef: overdue.itemRef }),
      ],
    });
    expect(draft.status).toBe('ok');

    const afterTodo = await apiCall('finance.todo', {
      query: { administrationId: biz.id, only: 'overdue' },
    });
    expect(afterTodo.items).toEqual([]);
    const afterOv = await apiCall('finance.overview', { query: { administrationId: biz.id } });
    expect(afterOv.businesses[0].overdueSalesCount).toBe(0);
    const afterInbox = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    expect(afterInbox.find((i) => i.ref.id === `${biz.id}:overdue_sales`)).toBeUndefined();
  });
});

describe('Item 13: what applies, who files, by when', () => {
  it('resolves applicability across BV, eenmanszaak and KOR, computes standard VAT only, and lets notice dates win', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const bv = await createAdmin('Deadlines BV', {
      formKind: 'bv',
      vatPeriod: 'quarter',
      vatFiling: 'returns',
      officialFiler: 'accountant',
    });
    const ez = await createAdmin('Deadlines EZ', {
      legalName: 'Deadlines EZ',
      legalForm: 'Eenmanszaak',
      formKind: 'eenmanszaak',
      vatPeriod: 'year',
      vatFiling: 'returns',
      officialFiler: 'whombat',
    });
    const kor = await createAdmin('Deadlines KOR', {
      legalName: 'Deadlines KOR',
      legalForm: 'Eenmanszaak',
      formKind: 'eenmanszaak',
      vatPeriod: 'quarter',
      vatFiling: 'kor',
      officialFiler: 'whombat',
    });

    const list = (await apiCall('finance.deadlinesList', {})) as {
      businesses: Array<{
        administrationId: string;
        obligations: Array<{ kind: string; applicability: string }>;
        deadlines: Array<Record<string, unknown> & { kind: string; period: string }>;
      }>;
    };
    const byId = new Map(list.businesses.map((b) => [b.administrationId, b]));
    const bvRow = byId.get(bv.id);
    const ezRow = byId.get(ez.id);
    const korRow = byId.get(kor.id);
    if (!bvRow || !ezRow || !korRow) throw new Error('missing business in deadlinesList');

    // Order is always VAT and accountant handover first, then IB, VPB, KVK.
    expect(bvRow.obligations.map((o: { kind: string }) => o.kind)).toEqual([
      'vat',
      'handover',
      'ib',
      'vpb',
      'kvk',
    ]);
    const appMap = (row: { obligations: Array<{ kind: string; applicability: string }> }) =>
      Object.fromEntries(row.obligations.map((o) => [o.kind, o.applicability]));
    expect(appMap(bvRow)).toEqual({
      vat: 'applies',
      handover: 'applies',
      ib: 'not_applicable',
      vpb: 'applies',
      kvk: 'applies',
    });
    expect(appMap(ezRow)).toEqual({
      vat: 'applies',
      handover: 'optional',
      ib: 'applies',
      vpb: 'not_applicable',
      kvk: 'not_applicable',
    });
    expect(appMap(korRow)).toEqual({
      vat: 'not_applicable',
      handover: 'optional',
      ib: 'applies',
      vpb: 'not_applicable',
      kvk: 'not_applicable',
    });

    // Standard VAT dates computed only for VAT; KOR gets none; yearly uses 31 March; weekend flagged without moving.
    const bvQ3 = bvRow.deadlines.find(
      (d: { kind: string; period: string }) => d.kind === 'vat' && d.period === '2026-Q3',
    );
    expect(bvQ3).toMatchObject({
      dueDate: '2026-10-31',
      standardDueDate: '2026-10-31',
      noticeDueDate: null,
      dateSource: 'standard',
      weekend: true,
      payByDate: '2026-10-30',
    });
    const ezYear = ezRow.deadlines.find(
      (d: { kind: string; period: string }) => d.kind === 'vat' && d.period === '2026',
    );
    expect(ezYear).toMatchObject({
      dueDate: '2027-03-31',
      dateSource: 'standard',
      weekend: false,
    });
    expect(korRow.deadlines).toEqual([]);
    // Non-VAT obligations are never auto-computed.
    expect(bvRow.deadlines.every((d: { kind: string }) => d.kind === 'vat')).toBe(true);

    // Owner-entered tax-office notice date wins over standard VAT date everywhere (deadlinesList, Overview, To do, Inbox).
    const noticeVat = await apiCall('finance.deadlinesSet', {
      params: { administrationId: bv.id },
      body: {
        kind: 'vat',
        period: '2026-Q3',
        dueDate: '2026-10-03', // Saturday, 10 days away -> reminded!
        note: 'SECRET-NOTE-XYZ-123',
      },
    });
    expect(noticeVat.deadline).toMatchObject({
      dueDate: '2026-10-03',
      standardDueDate: '2026-10-31',
      noticeDueDate: '2026-10-03',
      dateSource: 'notice',
      weekend: true,
      payByDate: '2026-10-02',
      reminded: true,
    });

    const ovBv = await apiCall('finance.overview', { query: { administrationId: bv.id } });
    expect(ovBv.businesses[0].vat.due).toBe('2026-10-03');
    expect(ovBv.businesses[0].nextDeadline).toMatchObject({
      kind: 'vat',
      period: '2026-Q3',
      dueDate: '2026-10-03',
      dateSource: 'notice',
      weekend: true,
      payByDate: '2026-10-02',
    });

    // Enter a handover date inside the lead window and override who files VPB.
    await apiCall('finance.deadlinesSet', {
      params: { administrationId: bv.id },
      body: {
        kind: 'handover',
        period: '2026-Q3',
        dueDate: '2026-09-28',
        note: 'ANOTHER-SECRET-NOTE',
      },
    });
    const filerChange = await apiCall('finance.deadlineFilerSet', {
      params: { administrationId: bv.id },
      body: { kind: 'vpb', filer: 'other' },
    });
    expect(filerChange.obligation).toMatchObject({ kind: 'vpb', filer: 'other', filerCustom: true });
    const filerReset = await apiCall('finance.deadlineFilerSet', {
      params: { administrationId: bv.id },
      body: { kind: 'vpb', filer: null },
    });
    expect(filerReset.obligation).toMatchObject({ kind: 'vpb', filer: 'accountant', filerCustom: false });

    // To do (`only=deadlines`) shows both reminders with NO note and NO amounts.
    const todoDl = await apiCall('finance.todo', {
      query: { administrationId: bv.id, only: 'deadlines' },
    });
    expect(todoDl.items.length).toBe(2);
    expect(JSON.stringify(todoDl.items)).not.toContain('SECRET-NOTE');
    for (const row of todoDl.items) {
      expect(row.group).toBe('look');
      expect(row.kind).toBe('deadline');
    }

    // Inbox item (`<adminId>:deadlines`) carries count/date only (never notes or amounts)
    // and keeps the weekend pay-before note + Friday date when grouped with an upcoming weekend VAT date.
    const inbox = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    const dlInbox = inbox.find((i) => i.ref.id === `${bv.id}:deadlines`);
    expect(dlInbox).toBeDefined();
    expect(dlInbox?.href).toBe(`/finance/todo?admin=${bv.id}&only=deadlines`);
    expect(`${dlInbox?.title ?? ''} ${dlInbox?.body ?? ''}`).not.toContain('SECRET-NOTE');
    expect(`${dlInbox?.title ?? ''} ${dlInbox?.body ?? ''}`).not.toContain('€');
    expect(dlInbox?.title).toContain('2');
    expect(dlInbox?.title.toLowerCase()).toContain('weekend');
    expect(dlInbox?.title).toContain('2 Oct');

    // `financeAnswerFor` rewrites href for older minors.
    const adapt = async (minor: number) => {
      const res = (await financeAnswerFor(
        t.services,
        'home.overview',
        { needsYou: [dlInbox], needsYouList: [dlInbox] },
        minor,
      )) as { needsYou: Array<{ href?: string }> };
      return res.needsYou[0]?.href;
    };
    expect(await adapt(FINANCE_DEADLINES_MINOR)).toBe(`/finance/todo?admin=${bv.id}&only=deadlines`);
    expect(await adapt(FINANCE_DEADLINES_MINOR - 1)).toBe(`/finance?admin=${bv.id}`);
    expect(await adapt(FINANCE_MINOR - 1)).toBeUndefined();

    // Marking handover done removes it from To do & drops Inbox down to 1 (VAT notice).
    const doneHandover = await apiCall('finance.deadlinesSet', {
      params: { administrationId: bv.id },
      body: { kind: 'handover', period: '2026-Q3', done: true },
    });
    expect(doneHandover.deadline.doneAt).toBeTruthy();
    expect(doneHandover.deadline.reminded).toBe(false);

    // Clearing the VAT notice date reverts to standard 2026-10-31 (outside 14d lead -> no longer reminded).
    const clearedVat = await apiCall('finance.deadlinesSet', {
      params: { administrationId: bv.id },
      body: { kind: 'vat', period: '2026-Q3', dueDate: null, note: null },
    });
    expect(clearedVat.deadline).toMatchObject({
      dueDate: '2026-10-31',
      noticeDueDate: null,
      dateSource: 'standard',
      reminded: false,
    });
    const inboxAfter = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    expect(inboxAfter.find((i) => i.ref.id === `${bv.id}:deadlines`)).toBeUndefined();

    // Signed audit events carry zero free-text notes (FIN-04).
    const savedEvents = await db()
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'finance.deadline_saved')))
      .orderBy(desc(events.createdAt))
      .limit(10);
    expect(savedEvents.length).toBeGreaterThan(0);
    expect(JSON.stringify(savedEvents)).not.toContain('SECRET-NOTE');

    // No assistant MCP tool exists for deadlines (owner-only).
    const toolNames = Object.keys(MCP_TOOLS);
    expect(toolNames.some((n) => n.includes('deadline'))).toBe(false);
    // Agent principal cannot execute deadline commands.
    await expect(
      t.commit(IDS.dusty, financeDeadlineSet, {
        administrationId: bv.id,
        kind: 'vpb',
        period: '2025',
        dueDate: '2026-11-01',
      }),
    ).rejects.toThrow();
    await expect(
      t.commit(IDS.dusty, financeDeadlineFilerSet, {
        administrationId: bv.id,
        kind: 'vpb',
        filer: 'other',
      }),
    ).rejects.toThrow();
  });

  it('publishes home.changed and finance.changed when the day crosses a deadline reminder window and keeps previous minor working', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const publishedHome: Array<{ parts: string[] }> = [];
    const publishedFinance: Array<{ administrationId: string | null; areas: string[] }> = [];
    const origPublish = t.services.bus.publish.bind(t.services.bus);
    const spyBus = Object.create(t.services.bus) as typeof t.services.bus;
    spyBus.publish = (msg) => {
      if (msg.event.type === 'home.changed') publishedHome.push({ parts: [...msg.event.parts] });
      if (msg.event.type === 'finance.changed') {
        publishedFinance.push({
          administrationId: msg.event.administrationId,
          areas: [...msg.event.areas],
        });
      }
      return origPublish(msg);
    };
    const origBus = t.services.bus;
    t.services.bus = spyBus;
    let bv: { id: string; version: number; name: string };
    try {
      // Creating a business publishes home.changed for needsYou (like updating one).
      bv = await createAdmin('Rollover BV');
      expect(publishedHome.some((e) => e.parts.includes('needsYou'))).toBe(true);
    } finally {
      t.services.bus = origBus;
    }
    publishedHome.length = 0;
    publishedFinance.length = 0;

    await apiCall('finance.deadlinesSet', {
      params: { administrationId: bv.id },
      body: { kind: 'vpb', period: '2025', dueDate: '2026-11-01' },
    });

    const servicesWithSpy = { ...t.services, bus: spyBus };
    const refresh = createWaitingReminderRefresher();
    await refresh(servicesWithSpy);
    expect(publishedHome.length).toBe(0);
    expect(publishedFinance.length).toBe(0);

    // Move clock to 2026-10-05 (27 days before 2026-11-01 -> inside 30-day VPB lead window).
    currentNow = new Date('2026-10-05T10:00:00Z');
    await refresh(servicesWithSpy);
    expect(publishedHome.length).toBe(1);
    expect(publishedHome[0]?.parts).toContain('needsYou');
    expect(publishedFinance.length).toBe(1);
    expect(publishedFinance[0]?.administrationId).toBe(bv.id);
    expect(JSON.stringify(publishedFinance[0])).not.toContain('€');
    // Second tick on the same state does not re-publish either event.
    await refresh(servicesWithSpy);
    expect(publishedHome.length).toBe(1);
    expect(publishedFinance.length).toBe(1);

    // Previous minor can still read administrations, overview, and create/approve entries cleanly.
    const prevMinor = FINANCE_DEADLINES_MINOR - 1;
    const adminsPrev = await apiCall('finance.administrationsList', {}, prevMinor);
    expect(adminsPrev.administrations.some((a: { id: string }) => a.id === bv.id)).toBe(true);
    const created = await apiCall(
      'finance.proposalsCreate',
      {
        body: {
          administrationId: bv.id,
          kind: 'memorial',
          entryDate: '2026-10-05',
          description: 'Previous minor memorial',
          lines: [line('4100', 2_500, 0, { vatCode: 'none' }), line('1100', 0, 2_500, { vatCode: 'none' })],
        },
      },
      prevMinor,
    );
    const approved = await apiCall(
      'finance.proposalsApprove',
      {
        params: { proposalId: created.proposal.id },
        body: { expectedVersion: created.proposal.version, idempotencyKey: key() },
      },
      prevMinor,
    );
    expect(approved.entry.number).toBeGreaterThan(0);
  });

  it('validates VAT cadence changes, inapplicable obligations, year bounds, Inbox ordering and the 200-row cap', async () => {
    currentNow = new Date('2027-03-10T14:00:00Z');
    // Yearly→quarterly cadence change effective 2027-01-01: notice saved before the switch survives,
    // new 2026 yearly notice is accepted via dated change history, and mismatched cadences are refused.
    const cadenceBiz = await createAdmin('Cadence Switch BV', {
      vatPeriod: 'year',
      startDate: '2025-01-01',
    });
    const savedBeforeSwitch = await apiCall('finance.deadlinesSet', {
      params: { administrationId: cadenceBiz.id },
      body: { kind: 'vat', period: '2025', dueDate: '2026-04-15' },
    });
    expect(savedBeforeSwitch.deadline).toMatchObject({
      kind: 'vat',
      period: '2025',
      dueDate: '2026-04-15',
      dateSource: 'notice',
    });
    const updatedCadence = await apiCall('finance.administrationsUpdate', {
      params: { administrationId: cadenceBiz.id },
      body: {
        expectedVersion: cadenceBiz.version,
        changes: { vatPeriod: 'quarter' },
        effectiveFrom: '2027-01-01',
      },
    });
    expect(updatedCadence.administration.vatPeriod).toBe('quarter');
    const afterSwitch = await apiCall('finance.deadlinesList', {
      query: { administrationId: cadenceBiz.id },
    });
    expect(
      afterSwitch.businesses[0].deadlines.find(
        (d: { kind: string; period: string }) => d.kind === 'vat' && d.period === '2025',
      ),
    ).toMatchObject({
      dueDate: '2026-04-15',
      // 2025 was a yearly period: its standard date is 31 March by the cadence in force for it; the notice wins.
      standardDueDate: '2026-03-31',
      noticeDueDate: '2026-04-15',
      dateSource: 'notice',
      reminded: true,
    });
    // Mark the pre-switch notice done so Inbox ordering below tests only the upcoming 2026 notice.
    await apiCall('finance.deadlinesSet', {
      params: { administrationId: cadenceBiz.id },
      body: { kind: 'vat', period: '2025', done: true },
    });

    const yearlyNotice = await apiCall('finance.deadlinesSet', {
      params: { administrationId: cadenceBiz.id },
      body: { kind: 'vat', period: '2026', dueDate: '2027-03-31' },
    });
    expect(yearlyNotice.deadline).toMatchObject({
      kind: 'vat',
      period: '2026',
      dueDate: '2027-03-31',
      dateSource: 'notice',
      reminded: true,
    });
    // Mismatched cadence period (2026-Q4 while 2026 was yearly, or 2027-03 while 2027 is quarterly) is refused.
    await expect(
      t.commit(IDS.mara, financeDeadlineSet, {
        administrationId: cadenceBiz.id,
        kind: 'vat',
        period: '2026-Q4',
        dueDate: '2027-01-31',
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'vat_period_mismatch' } } });
    await expect(
      t.commit(IDS.mara, financeDeadlineSet, {
        administrationId: cadenceBiz.id,
        kind: 'vat',
        period: '2027-03',
        dueDate: '2027-04-30',
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'vat_period_mismatch' } } });

    // Years outside 1900–2999 are refused.
    await expect(
      t.commit(IDS.mara, financeDeadlineSet, {
        administrationId: cadenceBiz.id,
        kind: 'vpb',
        period: '0000',
        dueDate: '2027-06-01',
      }),
    ).rejects.toThrow();
    await expect(
      t.commit(IDS.mara, financeDeadlineSet, {
        administrationId: cadenceBiz.id,
        kind: 'vpb',
        period: '9999',
        dueDate: '2027-06-01',
      }),
    ).rejects.toThrow();

    // BV→eenmanszaak legal-form correction stops VPB/KVK reminders, refuses new VPB dates, and allows Remove.
    const formBiz = await createAdmin('Form Fix Biz', { formKind: 'bv', vatPeriod: 'quarter' });
    await apiCall('finance.deadlinesSet', {
      params: { administrationId: formBiz.id },
      body: { kind: 'vpb', period: '2026', dueDate: '2027-03-20' },
    });
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: formBiz.id },
      body: { expectedVersion: formBiz.version, changes: { formKind: 'eenmanszaak' } },
    });
    const listAfterFix = await apiCall('finance.deadlinesList', {
      query: { administrationId: formBiz.id },
    });
    const vpbRow = listAfterFix.businesses[0].deadlines.find(
      (d: { kind: string; period: string }) => d.kind === 'vpb' && d.period === '2026',
    );
    expect(vpbRow).toMatchObject({ id: expect.any(String), dueDate: null, reminded: false });
    const todoAfterFix = await apiCall('finance.todo', {
      query: { administrationId: formBiz.id, only: 'deadlines' },
    });
    expect(todoAfterFix.items.some((i: { deadline?: { kind: string } }) => i.deadline?.kind === 'vpb')).toBe(
      false,
    );
    const ovAfterFix = await apiCall('finance.overview', { query: { administrationId: formBiz.id } });
    expect(ovAfterFix.businesses[0].nextDeadline?.kind).not.toBe('vpb');
    await expect(
      t.commit(IDS.mara, financeDeadlineSet, {
        administrationId: formBiz.id,
        kind: 'vpb',
        period: '2027',
        dueDate: '2028-06-01',
      }),
    ).rejects.toMatchObject({ extra: { details: { reason: 'obligation_not_applicable' } } });
    // Clearing (Remove) the stored VPB row succeeds and removes it from deadlinesList.
    await apiCall('finance.deadlinesSet', {
      params: { administrationId: formBiz.id },
      body: { kind: 'vpb', period: '2026', dueDate: null, note: null, done: false },
    });
    const listAfterRemove = await apiCall('finance.deadlinesList', {
      query: { administrationId: formBiz.id },
    });
    expect(listAfterRemove.businesses[0].deadlines.some((d: { kind: string }) => d.kind === 'vpb')).toBe(
      false,
    );

    // Inbox `at` is never in the future and sorts a fresh Finance question above upcoming deadline reminders.
    const freshQuestionAt = new Date(currentNow.getTime() - 5 * 60_000);
    await db()
      .insert(financeQuestions)
      .values({
        id: newId('financeQuestion'),
        burrowId: TEST_BURROW_ID,
        adminId: cadenceBiz.id,
        reason: 'check_fields',
        status: 'open',
        createdAt: freshQuestionAt,
      });
    const inboxItems = await financeNeedsYou({
      db: db(),
      burrowId: TEST_BURROW_ID,
      personId: IDS.mara,
      now: currentNow,
    });
    const deadlineInbox = inboxItems.find((i) => i.ref.id === `${cadenceBiz.id}:deadlines`);
    const questionInbox = inboxItems.find((i) => i.ref.id === `${cadenceBiz.id}:check_fields`);
    expect(deadlineInbox).toBeDefined();
    expect(questionInbox).toBeDefined();
    expect(Date.parse(deadlineInbox?.at ?? '')).toBeLessThanOrEqual(currentNow.getTime());
    const ordered = needsYouListAll({
      open: inboxItems,
      quiet: [],
      watch: [],
      names: new Map(),
      research: new Map(),
    });
    const qIdx = ordered.findIndex((i) => i.ref.id === `${cadenceBiz.id}:check_fields`);
    const dIdx = ordered.findIndex((i) => i.ref.id === `${cadenceBiz.id}:deadlines`);
    expect(qIdx).toBeGreaterThanOrEqual(0);
    expect(dIdx).toBeGreaterThan(qIdx);

    // More than 200 stored rows stay inside the 200-row contract cap (open rows + most recent done rows).
    const capBiz = await createAdmin('Many Deadlines BV');
    const bulkRows = [
      {
        id: newId('financeDeadline'),
        burrowId: TEST_BURROW_ID,
        adminId: capBiz.id,
        kind: 'vpb' as const,
        period: '2026',
        dueDate: '2027-06-01',
        note: null,
        doneAt: null,
        createdAt: currentNow,
        updatedAt: currentNow,
      },
      ...Array.from({ length: 210 }, (_, idx) => {
        const y = 1920 + Math.floor(idx / 12);
        const m = String((idx % 12) + 1).padStart(2, '0');
        return {
          id: newId('financeDeadline'),
          burrowId: TEST_BURROW_ID,
          adminId: capBiz.id,
          kind: 'handover' as const,
          period: `${y}-${m}`,
          dueDate: `${y}-${m}-15`,
          note: null,
          doneAt: new Date(Date.UTC(2020, 0, 1 + idx)),
          createdAt: currentNow,
          updatedAt: currentNow,
        };
      }),
    ];
    await db().insert(financeDeadlines).values(bulkRows);
    const cappedList = await apiCall('finance.deadlinesList', {
      query: { administrationId: capBiz.id },
    });
    expect(cappedList.businesses[0].deadlines).toHaveLength(200);
    expect(
      cappedList.businesses[0].deadlines.some(
        (d: { kind: string; period: string }) => d.kind === 'vpb' && d.period === '2026',
      ),
    ).toBe(true);
    // Most recent done row (idx 209 -> 1937-06) kept; oldest done row (idx 0 -> 1920-01) dropped.
    expect(
      cappedList.businesses[0].deadlines.some(
        (d: { kind: string; period: string }) => d.kind === 'handover' && d.period === '1937-06',
      ),
    ).toBe(true);
    expect(
      cappedList.businesses[0].deadlines.some(
        (d: { kind: string; period: string }) => d.kind === 'handover' && d.period === '1920-01',
      ),
    ).toBe(false);
  });
});
