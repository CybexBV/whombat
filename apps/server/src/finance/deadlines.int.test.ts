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
import { api, type FinanceAdministrationInput, MCP_TOOLS, newId, type ProposalLine } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { FINANCE_DEADLINES_MINOR, FINANCE_MINOR } from '@whombat/protocol/session';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accounts as authAccounts,
  events,
  financeCounterparties,
  financeDocuments,
  financeDossiers,
  principals,
} from '../db/schema/index';
import { ignoreNeedsYou, snoozeNeedsYou } from '../home/snoozes';
import { runApiHandler } from '../managed/dispatcher';
import { ROUTES } from '../routes/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { financeApproveProposal, financeCreateProposal } from './commands/booking';
import { financeDeadlineFilerSet, financeDeadlineSet } from './commands/deadlines';
import { financeSetEnabled } from './commands/settings';
import { normalizeCounterpartyName } from './counterparties';
import {
  createWaitingReminderRefresher,
  financeAnswerFor,
  financeNeedsYou,
  registerFinanceInboxSource,
} from './inbox';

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

    // Inbox item (`<adminId>:deadlines`) carries count/date only — NEVER notes or amounts (FIN-04).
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

  it('publishes home.changed when the day crosses a deadline reminder window and keeps previous minor working', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const bv = await createAdmin('Rollover BV');
    await apiCall('finance.deadlinesSet', {
      params: { administrationId: bv.id },
      body: { kind: 'vpb', period: '2025', dueDate: '2026-11-01' },
    });

    const published: Array<{ parts: string[] }> = [];
    const origPublish = t.services.bus.publish.bind(t.services.bus);
    const spyBus = Object.create(t.services.bus) as typeof t.services.bus;
    spyBus.publish = (msg) => {
      if (msg.event.type === 'home.changed') published.push({ parts: [...msg.event.parts] });
      return origPublish(msg);
    };
    const servicesWithSpy = { ...t.services, bus: spyBus };
    const refresh = createWaitingReminderRefresher();
    await refresh(servicesWithSpy);
    expect(published.length).toBe(0);

    // Move clock to 2026-10-05 (27 days before 2026-11-01 -> inside 30-day VPB lead window).
    currentNow = new Date('2026-10-05T10:00:00Z');
    await refresh(servicesWithSpy);
    expect(published.length).toBe(1);
    expect(published[0]?.parts).toContain('needsYou');
    // Second tick on the same state does not re-publish.
    await refresh(servicesWithSpy);
    expect(published.length).toBe(1);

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
});
