/**
 * Finance deadlines and overdue invoices, round two (items 11 and 13):
 * - open screens hear once per local day while an overdue age shows, the Inbox only when its items change;
 * - after a VAT cadence switch on 1 January each period is judged by the cadence in force for it: the old cadence's
 *   last return keeps its standard date and reminder, no return of the new cadence is made up for the old days, and
 *   every row shown takes *Mark done*; the strip's first answer holds from the books' first day, and a switch saved
 *   part-way through a period starts at the next period start both cadences share;
 * - the VAT report's period reads its own row, also a notice the capped list leaves out;
 * - two imported invoices with long numbers keep their own To do row, amount and page; a partial credit note leaves
 *   the imported invoice overdue;
 * - opening due dates follow the opening import in force (a correction by a release that kept no dates included),
 *   switch when a correction finishes (never while it runs, stops or fails), are read only as a whole set when an
 *   import runs across an update, go with a receivable a definitive file drops (its chunk tells the Inbox, also from
 *   an empty open-items range), and a date-only correction makes another file's preview stale;
 * - a first KOR answer after a posted purchase leaves the returns before it, and a notice date for the last return
 *   before KOR reminds.
 *
 * Needs Postgres: the dated settings history, the journal's open items, opening imports run through the runner and
 * their previews' staleness checks, Inbox items and bus events.
 */
import { newId } from '@whombat/core';
import { FINANCE_VAT_SCHEME_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { financeDeadlines, financeImports, financeOpeningItemDates } from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { financeDeadlinesKit, line } from '../test/finance-deadlines';
import { useTestServer } from '../test/harness';
import { financeFailImport, financeRunImport } from './commands/imports';
import { financeSetEnabled } from './commands/settings';
import { runImport } from './imports/runner';
import { createWaitingReminderRefresher, financeNeedsYou, registerFinanceInboxSource } from './inbox';

const t = useTestServer({ seed: true });
let currentNow = new Date('2026-09-23T10:00:00Z');
const kit = financeDeadlinesKit(t, () => currentNow);
const { apiCall, createAdmin } = kit;

interface Row {
  kind: string;
  period: string;
  dueDate: string | null;
  dateSource: string;
  reminded: boolean;
}

async function rowsOf(adminId: string, period?: string): Promise<Row[]> {
  const list = await apiCall('finance.deadlinesList', {
    query: { administrationId: adminId, ...(period ? { period } : {}) },
  });
  return list.businesses[0].deadlines;
}

const vatPeriods = (rows: readonly Row[]) => rows.filter((r) => r.kind === 'vat').map((r) => r.period);

async function inboxIds(): Promise<string[]> {
  const items = await financeNeedsYou({
    db: t.services.db,
    burrowId: TEST_BURROW_ID,
    personId: IDS.mara,
    now: currentNow,
  });
  return items.map((i) => i.ref.id);
}

/** The VAT reminders To do shows for a business. */
async function vatTodo(adminId: string): Promise<{ period: string; dueDate: string }[]> {
  const todo = await apiCall('finance.todo', { query: { administrationId: adminId, only: 'deadlines' } });
  return (todo.items as { deadline: { kind: string; period: string; dueDate: string } }[])
    .map((i) => i.deadline)
    .filter((d) => d.kind === 'vat')
    .map(({ period, dueDate }) => ({ period, dueDate }));
}

const setDeadline = (adminId: string, body: Record<string, unknown>) =>
  apiCall('finance.deadlinesSet', { params: { administrationId: adminId }, body });

async function switchCadence(admin: { id: string; version: number }, vatPeriod: 'quarter' | 'month') {
  await apiCall('finance.administrationsUpdate', {
    params: { administrationId: admin.id },
    body: { expectedVersion: admin.version, changes: { vatPeriod }, effectiveFrom: '2027-01-01' },
  });
}

/** Watches the bus while `work` runs: the Inbox's and the Finance screens' change events. */
async function watchBus(work: () => Promise<void>) {
  const seen = { home: 0, finance: 0 };
  const bus = t.services.bus;
  const spy = Object.create(bus) as typeof bus;
  spy.publish = (msg) => {
    if (msg.event.type === 'home.changed') seen.home += 1;
    if (msg.event.type === 'finance.changed') seen.finance += 1;
    return bus.publish(msg);
  };
  t.services.bus = spy;
  try {
    await work();
  } finally {
    t.services.bus = bus;
  }
  return seen;
}

beforeAll(async () => {
  registerFinanceInboxSource();
  t.services.clock = () => currentNow;
  const enabled = await t.commit(IDS.mara, financeSetEnabled, { enabled: true });
  expect(enabled.status).toBe('ok');
});

describe('open screens follow the calendar', () => {
  it('sends one Finance change per local day while an overdue age shows, and leaves the Inbox alone', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Midnight Ages BV');
    await kit.bookInvoice({
      adminId: biz.id,
      side: 'sales',
      counterpartyName: 'Example Late Customer B.V.',
      invoiceNumber: 'AGE-1',
      issueDate: '2026-08-22',
      dueDate: '2026-09-22',
      gross: 12_100,
    });
    const refresh = createWaitingReminderRefresher();
    const services = () => t.services;
    expect(await watchBus(() => refresh(services()))).toEqual({ home: 0, finance: 0 });

    // The next day the same invoice is still the one overdue: its age moved, the Inbox item didn't.
    currentNow = new Date('2026-09-24T10:00:00Z');
    expect(await watchBus(() => refresh(services()))).toEqual({ home: 0, finance: 1 });
    // Later that day nothing moves again.
    currentNow = new Date('2026-09-24T15:00:00Z');
    expect(await watchBus(() => refresh(services()))).toEqual({ home: 0, finance: 0 });
  });
});

describe('each VAT period by the cadence in force for it', () => {
  it('keeps the yearly 2026 return after a switch to quarters on 1 January, with its reminder and actions', async () => {
    currentNow = new Date('2027-01-02T10:00:00Z');
    const biz = await createAdmin('Yearly To Quarters BV', { vatPeriod: 'year', startDate: '2026-01-01' });
    await switchCadence(biz, 'quarter');

    currentNow = new Date('2027-01-20T10:00:00Z');
    expect(vatPeriods(await rowsOf(biz.id)).sort()).toEqual(['2026', '2027-Q1']);
    expect(await vatTodo(biz.id)).toEqual([]);

    // 10 March, no notice yet: the 2026 return is due 31 March and reminds everywhere.
    currentNow = new Date('2027-03-10T10:00:00Z');
    expect((await rowsOf(biz.id)).find((r) => r.period === '2026')).toMatchObject({
      dueDate: '2027-03-31',
      dateSource: 'standard',
      reminded: true,
    });
    expect((await vatTodo(biz.id)).map((d) => d.period)).toEqual(['2026']);
    expect(await inboxIds()).toContain(`${biz.id}:deadlines`);
    const overview = await apiCall('finance.overview', { query: { administrationId: biz.id } });
    expect(overview.businesses[0].nextDeadline).toMatchObject({
      kind: 'vat',
      period: '2026',
      dueDate: '2027-03-31',
    });

    // A notice date, then *Use standard date*: the standard date and the reminder are back, the note stays.
    await setDeadline(biz.id, { kind: 'vat', period: '2026', dueDate: '2027-04-15', note: 'Letter kept' });
    const reverted = await setDeadline(biz.id, { kind: 'vat', period: '2026', dueDate: null });
    expect(reverted.deadline).toMatchObject({
      dueDate: '2027-03-31',
      dateSource: 'standard',
      note: 'Letter kept',
      reminded: true,
    });

    // *Mark done* works on every row Whombat shows, the never-stored current quarter included.
    for (const period of vatPeriods(await rowsOf(biz.id))) {
      const done = await setDeadline(biz.id, { kind: 'vat', period, done: true });
      expect(done.deadline.doneAt).not.toBeNull();
    }
    expect(await inboxIds()).not.toContain(`${biz.id}:deadlines`);
  });

  it('makes no month of the old quarter after a switch to months, and the fourth quarter takes Mark done', async () => {
    currentNow = new Date('2027-01-02T10:00:00Z');
    const biz = await createAdmin('Quarters To Months BV', { vatPeriod: 'quarter', startDate: '2026-01-01' });
    await switchCadence(biz, 'month');

    currentNow = new Date('2027-01-05T10:00:00Z');
    const early = vatPeriods(await rowsOf(biz.id));
    expect(early).toContain('2026-Q4');
    expect(early).not.toContain('2026-11');
    expect(early).not.toContain('2026-12');
    expect(await inboxIds()).not.toContain(`${biz.id}:deadlines`);

    currentNow = new Date('2027-01-20T10:00:00Z');
    const todo = await vatTodo(biz.id);
    expect(todo).toMatchObject([{ period: '2026-Q4', dueDate: '2027-01-31' }]);
    for (const { period } of todo) {
      const done = await setDeadline(biz.id, { kind: 'vat', period, done: true });
      expect(done.deadline.doneAt).not.toBeNull();
    }
    expect(await vatTodo(biz.id)).toEqual([]);
  });

  it('reads the strip’s first answer from the books’ first day, and a mid-period switch from the next shared start', async () => {
    // Businesses from before the question answer it in the strip, on the day they press it.
    currentNow = new Date('2026-12-03T10:00:00Z');
    const answer = async (name: string, changes: Record<string, unknown>) => {
      const biz = await createAdmin(name, { formKind: null, vatFiling: null, startDate: '2025-01-01' });
      await apiCall('finance.administrationsUpdate', {
        params: { administrationId: biz.id },
        body: { expectedVersion: biz.version, changes },
      });
      return biz;
    };
    const kor = await answer('First Answer KOR', { formKind: 'eenmanszaak', vatFiling: 'kor' });
    const monthly = await answer('First Answer Monthly', {
      formKind: 'bv',
      vatFiling: 'returns',
      vatPeriod: 'month',
    });

    currentNow = new Date('2026-12-20T10:00:00Z');
    const korList = await apiCall('finance.deadlinesList', { query: { administrationId: kor.id } });
    expect(
      korList.businesses[0].obligations.find((o: { kind: string }) => o.kind === 'vat').applicability,
    ).toBe('not_applicable');
    expect(vatPeriods(korList.businesses[0].deadlines)).toEqual([]);
    expect(korList.businesses[0].vatPeriods).toEqual([]);
    expect(await vatTodo(monthly.id)).toEqual([{ period: '2026-11', dueDate: '2026-12-31' }]);
    expect(
      (await setDeadline(monthly.id, { kind: 'vat', period: '2026-11', done: true })).deadline.doneAt,
    ).not.toBeNull();
    expect(
      (await setDeadline(monthly.id, { kind: 'vat', period: '2026-10', note: 'Paid' })).deadline.period,
    ).toBe('2026-10');

    // A yearly filer records the move to quarters on the day the letter comes, 4 December.
    currentNow = new Date('2026-12-04T10:00:00Z');
    const yearly = await createAdmin('Mid Period Switch BV', { vatPeriod: 'year', startDate: '2026-01-01' });
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: yearly.id },
      body: { expectedVersion: yearly.version, changes: { vatPeriod: 'quarter' } },
    });
    // The Overview's VAT line stays on the year's return until the quarters start.
    currentNow = new Date('2026-12-10T10:00:00Z');
    const overview = await apiCall('finance.overview', { query: { administrationId: yearly.id } });
    expect(overview.businesses[0].vat).toMatchObject({ period: '2026', due: '2027-03-31' });
    currentNow = new Date('2027-01-20T10:00:00Z');
    expect(vatPeriods(await rowsOf(yearly.id))).not.toContain('2026-Q4');
    currentNow = new Date('2027-03-10T10:00:00Z');
    expect(await vatTodo(yearly.id)).toEqual([{ period: '2026', dueDate: '2027-03-31' }]);
    expect(
      (await setDeadline(yearly.id, { kind: 'vat', period: '2026', done: true })).deadline.doneAt,
    ).not.toBeNull();
  });

  it('reads a first KOR answer from the books’ first day only when no purchase was posted before it', async () => {
    currentNow = new Date('2026-12-03T10:00:00Z');
    const answerKor = async (biz: { id: string; version: number }) =>
      apiCall('finance.administrationsUpdate', {
        params: { administrationId: biz.id },
        body: { expectedVersion: biz.version, changes: { formKind: 'eenmanszaak', vatFiling: 'kor' } },
      });
    // Once a purchase is booked, the app asks from which day the answer counts: here the day it is given.
    const answerKorFrom = async (biz: { id: string; version: number }, effectiveFrom: string) =>
      apiCall(
        'finance.administrationsUpdate',
        {
          params: { administrationId: biz.id },
          body: {
            expectedVersion: biz.version,
            changes: { formKind: 'eenmanszaak', vatFiling: 'kor' },
            effectiveFrom,
          },
        },
        FINANCE_VAT_SCHEME_MINOR,
      );
    const booked = await createAdmin('KOR After A Purchase', {
      formKind: null,
      vatFiling: null,
      startDate: '2025-01-01',
    });
    await kit.bookInvoice({
      adminId: booked.id,
      side: 'purchase',
      counterpartyName: 'Example Supplier B.V.',
      invoiceNumber: 'P-2026-11',
      issueDate: '2026-11-10',
      dueDate: '2026-12-10',
      gross: 12100,
    });
    currentNow = new Date('2026-12-03T10:05:00Z');
    await answerKorFrom(booked, '2026-12-03');
    const fresh = await createAdmin('KOR Before Any Purchase', {
      formKind: null,
      vatFiling: null,
      startDate: '2025-01-01',
    });
    await answerKor(fresh);

    // The purchase was booked with its VAT, so the quarter before the answer still has its return.
    currentNow = new Date('2027-01-20T10:00:00Z');
    expect(await vatTodo(booked.id)).toEqual([{ period: '2026-Q4', dueDate: '2027-01-31' }]);
    expect(await vatTodo(fresh.id)).toEqual([]);
    const list = await apiCall('finance.deadlinesList', { query: { administrationId: fresh.id } });
    expect(list.businesses[0].vatPeriods).toEqual([]);
  });

  it('follows the dated VAT scheme periods: a quarter all under KOR has no VAT return', async () => {
    currentNow = new Date('2026-11-10T10:00:00Z');
    const biz = await createAdmin('KOR For One Quarter', {
      formKind: 'eenmanszaak',
      startDate: '2026-01-01',
    });
    await apiCall(
      'finance.administrationsUpdate',
      {
        params: { administrationId: biz.id },
        body: {
          expectedVersion: biz.version,
          changes: {
            vatSchemes: [
              { startsOn: '2026-01-01', endsOn: '2026-03-31', scheme: 'standard' },
              { startsOn: '2026-04-01', endsOn: '2026-06-30', scheme: 'kor' },
              { startsOn: '2026-07-01', endsOn: null, scheme: 'standard' },
            ],
          },
        },
      },
      FINANCE_VAT_SCHEME_MINOR,
    );
    const periods = (await apiCall('finance.deadlinesList', { query: { administrationId: biz.id } }))
      .businesses[0].vatPeriods;
    expect(periods).toEqual(expect.arrayContaining(['2026-Q1', '2026-Q3']));
    expect(periods).not.toContain('2026-Q2');
  });

  it('takes a notice date for the last return before KOR on 20 April and reminds it', async () => {
    currentNow = new Date('2026-02-03T10:00:00Z');
    const biz = await createAdmin('KOR From February', {
      formKind: 'eenmanszaak',
      vatPeriod: 'month',
      startDate: '2025-01-01',
    });
    await apiCall('finance.administrationsUpdate', {
      params: { administrationId: biz.id },
      body: { expectedVersion: biz.version, changes: { vatFiling: 'kor' }, effectiveFrom: '2026-02-01' },
    });

    currentNow = new Date('2026-04-20T10:00:00Z');
    const before = (await apiCall('finance.deadlinesList', { query: { administrationId: biz.id } }))
      .businesses[0];
    expect(before.obligations.find((o: { kind: string }) => o.kind === 'vat').applicability).toBe(
      'not_applicable',
    );
    expect(before.vatPeriods).toContain('2026-01');
    expect(await vatTodo(biz.id)).toEqual([]);

    await setDeadline(biz.id, { kind: 'vat', period: '2026-01', dueDate: '2026-04-30' });
    expect(await vatTodo(biz.id)).toEqual([{ period: '2026-01', dueDate: '2026-04-30' }]);
    expect(await inboxIds()).toContain(`${biz.id}:deadlines`);
  });

  it('answers the VAT report for its own period, also a notice the capped list leaves out', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Many Rows BV', { startDate: '2005-01-01' });
    const at = (day: string) => new Date(`${day}T10:00:00Z`);
    const base = {
      burrowId: TEST_BURROW_ID,
      adminId: biz.id,
      note: null,
      createdAt: currentNow,
      updatedAt: currentNow,
    };
    await t.services.db.insert(financeDeadlines).values([
      // A VAT notice handled in May, then more than the list's room of handover dates handled since.
      {
        ...base,
        id: newId('financeDeadline'),
        kind: 'vat',
        period: '2026-Q1',
        dueDate: '2026-05-15',
        doneAt: at('2026-05-10'),
      },
      ...Array.from({ length: 205 }, (_, i) => ({
        ...base,
        id: newId('financeDeadline'),
        kind: 'handover' as const,
        period: `${2005 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`,
        dueDate: '2026-06-30',
        doneAt: at('2026-07-01'),
      })),
    ]);
    expect(vatPeriods(await rowsOf(biz.id))).not.toContain('2026-Q1');

    const own = await rowsOf(biz.id, '2026-Q1');
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({
      kind: 'vat',
      period: '2026-Q1',
      dueDate: '2026-05-15',
      dateSource: 'notice',
    });
    // A standard quarter outside the reminder window resolves too; a month of another cadence has no row.
    expect((await rowsOf(biz.id, '2026-Q2'))[0]).toMatchObject({
      dueDate: '2026-07-31',
      dateSource: 'standard',
    });
    expect(await rowsOf(biz.id, '2026-05')).toEqual([]);
  });
});

describe('overdue imported invoices', () => {
  it('keeps two long invoice numbers apart, pages them one by one, and survives a partial credit note', async () => {
    currentNow = new Date('2026-10-20T10:00:00Z');
    const biz = await createAdmin('Long Numbers BV', { startDate: '2026-10-01' });
    const imported = await kit.previewOpeningCsv(biz.id, 'long-numbers.csv', [
      'Example Long Numbers B.V.;EXAMPLE-SALES-INVOICE-2026-10-0001;2026-09-01;2026-10-01;121,00;debiteur',
      'Example Long Numbers B.V.;EXAMPLE-SALES-INVOICE-2026-10-0002;2026-09-01;2026-10-01;242,00;debiteur',
    ]);
    expect(await kit.runPreviewed(imported)).toBe('done');

    type Overdue = { key: string; overdueInvoice: { invoiceNumber: string; itemRef: string; open: number } };
    const overdue = async (query: Record<string, unknown> = {}) =>
      apiCall('finance.todo', { query: { administrationId: biz.id, only: 'overdue', ...query } });
    const all = await overdue();
    const amounts = Object.fromEntries(
      (all.items as Overdue[]).map((i) => [i.overdueInvoice.invoiceNumber.slice(-4), i.overdueInvoice.open]),
    );
    expect(amounts).toEqual({ '0001': 12_100, '0002': 24_200 });
    expect(new Set((all.items as Overdue[]).map((i) => i.key)).size).toBe(2);

    const first = await overdue({ limit: '1' });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await overdue({ limit: '1', cursor: first.nextCursor });
    expect(second.items).toHaveLength(1);
    expect(second.items[0].key).not.toBe(first.items[0].key);
    expect(second.nextCursor).toBeNull();

    // A €21 sales credit note on the first invoice leaves €100 of it open, still overdue.
    const invoice = (all.items as Overdue[]).find((i) => i.overdueInvoice.invoiceNumber.endsWith('0001'));
    if (!invoice) throw new Error('missing imported invoice');
    const { itemRef } = invoice.overdueInvoice;
    const cpId = itemRef.slice(0, itemRef.indexOf(':'));
    const creditNote = await kit.seedDossier(biz.id, 'sales_credit_note', {
      invoiceNumber: 'EXAMPLE-CREDIT-1',
      creditedInvoiceNumber: 'EXAMPLE-SALES-INVOICE-2026-10-0001',
      issueDate: '2026-10-10',
      currency: 'EUR',
      totalGross: 2_100,
      totalNet: 2_100,
      totalVat: 0,
    });
    await kit.post({
      administrationId: biz.id,
      dossierId: creditNote,
      kind: 'credit_note',
      entryDate: '2026-10-10',
      description: 'Credit note',
      counterpartyId: cpId,
      invoiceNumber: 'EXAMPLE-CREDIT-1',
      lines: [
        line('8000', 2_100, 0, { vatCode: 'none' }),
        line('1300', 0, 2_100, { counterpartyId: cpId, itemRef }),
      ],
    });
    const afterCredit = (await overdue()).items as Overdue[];
    expect(
      afterCredit.map((i) => [i.overdueInvoice.invoiceNumber.slice(-4), i.overdueInvoice.open]).sort(),
    ).toEqual([
      ['0001', 10_000],
      ['0002', 24_200],
    ]);
  });
});

describe('opening due dates follow the opening in force', () => {
  const late = (due: string, invoiceDate = '2026-08-11') =>
    `Example Opening Customer B.V.;OPEN-2026-01;${invoiceDate};${due};121,00;debiteur`;

  async function overdueCount(adminId: string): Promise<number> {
    return (await apiCall('finance.todo', { query: { administrationId: adminId, only: 'overdue' } })).items
      .length;
  }

  it('reads no dates a later opening by a release without them made stale, and drops dates of removed receivables', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Opening In Force BV', { startDate: '2026-09-01' });
    const first = await kit.previewOpeningCsv(biz.id, 'opening-a.csv', [late('2026-09-10')]);
    expect(await kit.runPreviewed(first)).toBe('done');
    expect(await overdueCount(biz.id)).toBe(1);

    // An older release ran a corrected file (31 December) after it: same amounts, so no journal entry and no dates.
    const [ran] = await t.services.db.select().from(financeImports).where(eq(financeImports.id, first));
    if (!ran) throw new Error('missing import');
    await t.services.db.insert(financeImports).values({
      ...ran,
      id: newId('financeImport'),
      openingDatesRevision: null,
      createdAt: new Date('2026-09-23T11:00:00Z'),
      updatedAt: new Date('2026-09-23T11:00:00Z'),
      finishedAt: new Date('2026-09-23T11:00:00Z'),
    });
    expect(await overdueCount(biz.id)).toBe(0);
    expect(await inboxIds()).not.toContain(`${biz.id}:overdue_sales`);

    // Later this release runs the file again with the date it gives now: read again from this import.
    currentNow = new Date('2026-09-23T12:00:00Z');
    const again = await kit.previewOpeningCsv(biz.id, 'opening-b.csv', [late('2026-09-15')]);
    expect(await kit.runPreviewed(again)).toBe('done');
    expect(await overdueCount(biz.id)).toBe(1);

    // A definitive file without that receivable settles it: the chunk that posts it tells the Inbox by itself, and
    // its date goes when the import finishes.
    const definitive = await kit.previewOpeningCsv(biz.id, 'opening-c.csv', [
      'Example Supplier B.V.;SUP-1;2026-08-20;2026-12-31;50,00;crediteur',
    ]);
    const started = await t.commit(IDS.mara, financeRunImport, { importId: definitive, start: false });
    expect(started.status).toBe('ok');
    const seen = await watchBus(async () => {
      expect(await runImport(t.services, TEST_BURROW_ID, definitive, { holdFinish: true })).toBe('stopped');
    });
    expect(seen.home).toBeGreaterThan(0);
    expect(await overdueCount(biz.id)).toBe(0);
    expect(await runImport(t.services, TEST_BURROW_ID, definitive)).toBe('done');
    expect(await overdueCount(biz.id)).toBe(0);
    const dates = await t.services.db
      .select()
      .from(financeOpeningItemDates)
      .where(eq(financeOpeningItemDates.adminId, biz.id));
    expect(dates).toEqual([]);
  });

  it('keeps the finished opening’s dates while a correction runs, stops or fails, and switches when it finishes', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Opening Switch BV', { startDate: '2026-09-01' });
    const item = (no: string, due: string) =>
      `Example Opening Customer B.V.;${no};2026-08-11;${due};121,00;debiteur`;
    const first = await kit.previewOpeningCsv(biz.id, 'switch-a.csv', [
      item('OPEN-2026-01', '2026-09-10'),
      item('OPEN-2026-02', '2026-09-12'),
      item('OPEN-2026-03', '2026-09-14'),
    ]);
    expect(await kit.runPreviewed(first)).toBe('done');
    expect(await overdueCount(biz.id)).toBe(3);
    const datesOf = async (importId: string) =>
      (
        await t.services.db
          .select({ itemRef: financeOpeningItemDates.itemRef, dueDate: financeOpeningItemDates.dueDate })
          .from(financeOpeningItemDates)
          .where(eq(financeOpeningItemDates.importId, importId))
      )
        .map((r) => `${r.itemRef.slice(-2)} ${r.dueDate}`)
        .sort();

    // A correction of the dates only: the first one later, the second without a date, the third as it was. One
    // receivable a chunk, stopped after the first two (the counterparties' chunk comes first).
    currentNow = new Date('2026-09-23T11:00:00Z');
    const correction = await kit.previewOpeningCsv(biz.id, 'switch-b.csv', [
      item('OPEN-2026-01', '2026-09-30'),
      item('OPEN-2026-02', ''),
      item('OPEN-2026-03', '2026-09-14'),
    ]);
    const started = await t.commit(IDS.mara, financeRunImport, {
      importId: correction,
      chunkRows: 1,
      start: false,
    });
    expect(started.status).toBe('ok');
    expect(await runImport(t.services, TEST_BURROW_ID, correction, { maxChunks: 3 })).toBe('stopped');
    expect(await datesOf(correction)).toEqual(['01 2026-09-30']);
    expect(await overdueCount(biz.id)).toBe(3);

    // It fails there: the finished opening's dates still remind.
    const failed = await t.commit(IDS.mara, financeFailImport, { importId: correction, code: 'internal' });
    expect(failed.status).toBe('ok');
    expect(await overdueCount(biz.id)).toBe(3);
    expect(await inboxIds()).toContain(`${biz.id}:overdue_sales`);

    // Run again to the end, its dates are the ones read, and the first import's are gone.
    currentNow = new Date('2026-09-23T12:00:00Z');
    expect(await kit.runPreviewed(correction)).toBe('done');
    expect(await overdueCount(biz.id)).toBe(1);
    expect(await datesOf(correction)).toEqual(['01 2026-09-30', '03 2026-09-14']);
    expect(await datesOf(first)).toEqual([]);
  });

  it('makes another file’s preview stale after a date-only correction, and a no-op leaves it as it was', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Opening Dates Race BV', { startDate: '2026-09-01' });
    expect(
      await kit.runPreviewed(await kit.previewOpeningCsv(biz.id, 'race-a.csv', [late('2026-09-10')])),
    ).toBe('done');
    const dueOf = async () =>
      (
        await t.services.db
          .select({ dueDate: financeOpeningItemDates.dueDate })
          .from(financeOpeningItemDates)
          .where(eq(financeOpeningItemDates.adminId, biz.id))
      ).map((r) => r.dueDate);

    // Two corrections prepared from the same opening, run in the wrong order: the older preview is refused. Each run
    // finishes later than the one before, so the latest finished opening is one.
    const december = await kit.previewOpeningCsv(biz.id, 'race-december.csv', [late('2026-12-31')]);
    const november = await kit.previewOpeningCsv(biz.id, 'race-november.csv', [late('2026-11-30')]);
    currentNow = new Date('2026-09-23T10:10:00Z');
    expect(await kit.runPreviewed(november)).toBe('done');
    expect(await dueOf()).toEqual(['2026-11-30']);
    expect(await kit.runPreviewed(december)).not.toBe('done');
    expect(await dueOf()).toEqual(['2026-11-30']);

    // A file that gives the same dates changes nothing, so a preview made beside it still runs.
    const same = await kit.previewOpeningCsv(biz.id, 'race-same.csv', [late('2026-11-30', '2026-08-12')]);
    const october = await kit.previewOpeningCsv(biz.id, 'race-october.csv', [late('2026-10-15')]);
    currentNow = new Date('2026-09-23T10:20:00Z');
    expect(await kit.runPreviewed(same)).toBe('done');
    currentNow = new Date('2026-09-23T10:30:00Z');
    expect(await kit.runPreviewed(october)).toBe('done');
    expect(await dueOf()).toEqual(['2026-10-15']);
  });

  it('reads an import’s due dates only as a whole set when it runs across an update, either way', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Opening Across Update BV', { startDate: '2026-09-01' });
    const item = (no: string, due: string) =>
      `Example Opening Customer B.V.;${no};2026-08-11;${due};121,00;debiteur`;
    const datesOf = async (importId: string) =>
      (
        await t.services.db
          .select({ itemRef: financeOpeningItemDates.itemRef, dueDate: financeOpeningItemDates.dueDate })
          .from(financeOpeningItemDates)
          .where(eq(financeOpeningItemDates.importId, importId))
      )
        .map((r) => `${r.itemRef.slice(-2)} ${r.dueDate}`)
        .sort();
    const startOneByOne = async (importId: string) => {
      const started = await t.commit(IDS.mara, financeRunImport, { importId, chunkRows: 1, start: false });
      expect(started.status).toBe('ok');
      // The counterparties' chunk, then the first receivable's.
      expect(await runImport(t.services, TEST_BURROW_ID, importId, { maxChunks: 2 })).toBe('stopped');
      expect(await datesOf(importId)).toEqual([expect.stringMatching(/^01 /)]);
    };

    // Started by a release that keeps no dates (its first receivable written without one), finished by this one.
    const resumed = await kit.previewOpeningCsv(biz.id, 'update-a.csv', [
      item('OPEN-2026-01', '2026-09-10'),
      item('OPEN-2026-02', '2026-09-12'),
    ]);
    await startOneByOne(resumed);
    await t.services.db.delete(financeOpeningItemDates).where(eq(financeOpeningItemDates.importId, resumed));
    currentNow = new Date('2026-09-23T10:10:00Z');
    expect(await runImport(t.services, TEST_BURROW_ID, resumed)).toBe('done');
    expect(await datesOf(resumed)).toEqual(['01 2026-09-10', '02 2026-09-12']);
    expect(await overdueCount(biz.id)).toBe(2);

    // The reverse: this release stages the first date of a correction, and one that keeps none goes on and finishes
    // it. Its part of a set isn't read, nor the dates it corrected.
    currentNow = new Date('2026-09-23T10:20:00Z');
    const correction = await kit.previewOpeningCsv(biz.id, 'update-b.csv', [
      item('OPEN-2026-01', '2026-09-20'),
      item('OPEN-2026-02', '2026-09-21'),
    ]);
    await startOneByOne(correction);
    const [running] = await t.services.db
      .select()
      .from(financeImports)
      .where(eq(financeImports.id, correction));
    if (!running) throw new Error('missing import');
    await t.services.db
      .update(financeImports)
      .set({
        status: 'done',
        summary: { ...running.summary, openItems: 2 },
        finishedAt: currentNow,
        updatedAt: currentNow,
      })
      .where(eq(financeImports.id, correction));
    expect(await overdueCount(biz.id)).toBe(0);
    expect(await inboxIds()).not.toContain(`${biz.id}:overdue_sales`);
  });

  it('tells the Inbox from an opening chunk whose open-items range is empty', async () => {
    currentNow = new Date('2026-09-23T10:00:00Z');
    const biz = await createAdmin('Opening Empty Range BV', { startDate: '2026-09-01' });
    // An audit file with the receivable, then the same balances with a subledger listing no open item: the second
    // file's items range is empty and posts the receivable's removal.
    const auditFile = (subledger: string) =>
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?>
<auditfile xmlns="http://www.auditfiles.nl/XAF/3.2">
  <header><fiscalYear>2026</fiscalYear><startDate>2026-09-01</startDate><endDate>2026-12-31</endDate><curCode>EUR</curCode></header>
  <company>
    <companyName>Opening Empty Range BV</companyName>
    <generalLedger>
      <ledgerAccount><accID>1300</accID><accDesc>Debiteuren</accDesc><accTp>B</accTp></ledgerAccount>
      <ledgerAccount><accID>0500</accID><accDesc>Eigen vermogen</accDesc><accTp>B</accTp></ledgerAccount>
    </generalLedger>
    <customersSuppliers>
      <customerSupplier><custSupID>C1</custSupID><custSupName>Example Opening Customer B.V.</custSupName><custSupTp>C</custSupTp></customerSupplier>
    </customersSuppliers>
    <openingBalance>
      <opBalDate>2026-09-01</opBalDate>
      <obLine><nr>1</nr><accID>1300</accID><amnt>121.00</amnt><amntTp>D</amntTp></obLine>
      <obLine><nr>2</nr><accID>0500</accID><amnt>121.00</amnt><amntTp>C</amntTp></obLine>
      <obSubledgers><obSubledger>${subledger}</obSubledger></obSubledgers>
    </openingBalance>
  </company>
</auditfile>`,
        'utf8',
      );
    const receivable = `<sbLine><nr>1</nr><obLineNr>1</obLineNr><custSupID>C1</custSupID><invRef>OPEN-2026-01</invRef>
      <invDt>2026-08-11</invDt><invDueDt>2026-09-10</invDueDt><invPurSalTp>S</invPurSalTp><amnt>121.00</amnt>
      <amntTp>D</amntTp></sbLine>`;
    expect(
      await kit.runPreviewed(
        await kit.previewOpeningFile(biz.id, 'empty-a.xaf', auditFile(receivable), 'xaf'),
      ),
    ).toBe('done');
    expect(await overdueCount(biz.id)).toBe(1);

    currentNow = new Date('2026-09-23T10:10:00Z');
    const settled = await kit.previewOpeningFile(biz.id, 'empty-b.xaf', auditFile(''), 'xaf');
    const started = await t.commit(IDS.mara, financeRunImport, { importId: settled, start: false });
    expect(started.status).toBe('ok');
    const seen = await watchBus(async () => {
      expect(await runImport(t.services, TEST_BURROW_ID, settled, { holdFinish: true })).toBe('stopped');
    });
    const [held] = await t.services.db.select().from(financeImports).where(eq(financeImports.id, settled));
    expect(held?.progress.next).toMatchObject({ counts: { openItems: 0 } });
    expect(seen.home).toBeGreaterThan(0);
    expect(await overdueCount(biz.id)).toBe(0);
  });
});
