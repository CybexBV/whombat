import { describe, expect, it } from 'vitest';
import { previousVatPeriod } from './answers.js';
import {
  activeDeadlineReminders,
  type DeadlineAdminFacts,
  daysBetween,
  deadlineTodoKey,
  defaultAnnualPeriodFor,
  isOverdueSalesInvoice,
  isWeekendDate,
  lastWeekdayOnOrBefore,
  nextVatPeriod,
  obligationApplicability,
  overdueInvoiceTodoKey,
  pickNextDeadline,
  reminderLeadDays,
  resolveBusinessDeadlines,
  standardVatDueDate,
  vatReturnAppliesForPeriod,
} from './deadlines.js';
import { placeTodo } from './todo.js';

const BV: DeadlineAdminFacts = {
  id: 'fad_bv',
  baseCurrency: 'EUR',
  formKind: 'bv',
  vatFiling: 'returns',
  vatPeriod: 'quarter',
  fiscalYearStartMonth: 1,
  startDate: '2026-01-01',
  officialFiler: 'accountant',
};

const EZ: DeadlineAdminFacts = {
  id: 'fad_ez',
  baseCurrency: 'EUR',
  formKind: 'eenmanszaak',
  vatFiling: 'returns',
  vatPeriod: 'quarter',
  fiscalYearStartMonth: 1,
  startDate: '2026-01-01',
  officialFiler: 'whombat',
};

describe('VAT seam and standard Dutch VAT dates', () => {
  it('computes monthly, quarterly and yearly standard VAT dates and treats weekends as not moving', () => {
    expect(standardVatDueDate({ ...BV, vatPeriod: 'month' }, '2026-01')).toBe('2026-02-28');
    expect(standardVatDueDate({ ...BV, vatPeriod: 'month' }, '2026-12')).toBe('2027-01-31');
    expect(standardVatDueDate(BV, '2026-Q1')).toBe('2026-04-30');
    expect(standardVatDueDate(BV, '2026-Q3')).toBe('2026-10-31');
    expect(standardVatDueDate(BV, '2026-Q4')).toBe('2027-01-31');
    // Yearly return: before 1 April = 31 March (verified belastingdienst.nl).
    expect(standardVatDueDate({ ...BV, vatPeriod: 'year' }, '2026')).toBe('2027-03-31');

    // 2026-10-31 is a Saturday; 2027-01-31 is a Sunday: neither moves forward.
    expect(isWeekendDate('2026-10-31')).toBe(true);
    expect(lastWeekdayOnOrBefore('2026-10-31')).toBe('2026-10-30');
    expect(isWeekendDate('2027-01-31')).toBe(true);
    expect(lastWeekdayOnOrBefore('2027-01-31')).toBe('2027-01-29');
    expect(isWeekendDate('2026-04-30')).toBe(false);
    expect(lastWeekdayOnOrBefore('2026-04-30')).toBe('2026-04-30');
  });

  it('suppresses VAT due dates via vatReturnAppliesForPeriod for kor, exempt, unity, non-EUR and mismatched cadence', () => {
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'kor' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'exempt' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'unity' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, baseCurrency: 'USD' }, '2026-Q4')).toBe(false);
    expect(vatReturnAppliesForPeriod({ ...BV, vatPeriod: 'quarter' }, '2026-10')).toBe(false);
    expect(standardVatDueDate({ ...BV, vatFiling: 'kor' }, '2026-Q4')).toBeNull();
    expect(vatReturnAppliesForPeriod({ ...BV, vatFiling: 'mixed' }, '2026-Q4')).toBe(true);
  });

  it('steps periods backwards and forwards across year boundaries', () => {
    expect(previousVatPeriod('2026-01')).toBe('2025-12');
    expect(nextVatPeriod('2026-12')).toBe('2027-01');
    expect(previousVatPeriod('2026-Q1')).toBe('2025-Q4');
    expect(nextVatPeriod('2026-Q4')).toBe('2027-Q1');
    expect(previousVatPeriod('2026')).toBe('2025');
    expect(nextVatPeriod('2026')).toBe('2027');
    expect(defaultAnnualPeriodFor('2026-04-10', 1, '2025-01-01')).toBe('2025');
    expect(defaultAnnualPeriodFor('2026-04-10', 1, '2026-01-01')).toBe('2026');
  });
});

describe('obligation applicability per legal form and filer', () => {
  it('applies VPB and KVK to a BV, IB to an eenmanszaak, and handover when an accountant files', () => {
    expect(obligationApplicability(BV, 'vat')).toBe('applies');
    expect(obligationApplicability(BV, 'handover')).toBe('applies');
    expect(obligationApplicability(BV, 'ib')).toBe('not_applicable');
    expect(obligationApplicability(BV, 'vpb')).toBe('applies');
    expect(obligationApplicability(BV, 'kvk')).toBe('applies');

    expect(obligationApplicability(EZ, 'vat')).toBe('applies');
    expect(obligationApplicability(EZ, 'handover')).toBe('optional');
    expect(obligationApplicability(EZ, 'ib')).toBe('applies');
    expect(obligationApplicability(EZ, 'vpb')).toBe('not_applicable');
    expect(obligationApplicability(EZ, 'kvk')).toBe('not_applicable');

    // Eenmanszaak with custom accountant filer for IB turns handover to applies.
    expect(obligationApplicability(EZ, 'handover', new Map([['ib', 'accountant']]))).toBe('applies');

    // Unconfirmed legal form marks IB, VPB and KVK unconfirmed.
    const unconfirmed: DeadlineAdminFacts = { ...BV, formKind: null };
    expect(obligationApplicability(unconfirmed, 'ib')).toBe('unconfirmed');
    expect(obligationApplicability(unconfirmed, 'vpb')).toBe('unconfirmed');
    expect(obligationApplicability(unconfirmed, 'kvk')).toBe('unconfirmed');
  });
});

describe('resolveBusinessDeadlines, notice override, reminders and pickNextDeadline', () => {
  it('lets a tax-office notice date win over the standard VAT date and flags weekend VAT dates', () => {
    const resolved = resolveBusinessDeadlines(
      BV,
      [
        {
          id: 'fdl_1',
          kind: 'vat',
          period: '2026-Q3',
          dueDate: '2026-11-16',
          note: 'Extension from notice',
          doneAt: null,
        },
      ],
      [{ kind: 'vat', filer: 'whombat' }],
      '2026-10-20',
    );
    const q3 = resolved.deadlines.find((d) => d.kind === 'vat' && d.period === '2026-Q3');
    expect(q3).toMatchObject({
      dueDate: '2026-11-16',
      standardDueDate: '2026-10-31',
      noticeDueDate: '2026-11-16',
      dateSource: 'notice',
      filer: 'whombat',
      weekend: false,
      reminded: false, // 27 days out > 14-day quarterly lead
    });
    const q4 = resolved.deadlines.find((d) => d.kind === 'vat' && d.period === '2026-Q4');
    expect(q4).toMatchObject({
      dueDate: '2027-01-31',
      standardDueDate: '2027-01-31',
      noticeDueDate: null,
      dateSource: 'standard',
      weekend: true,
      payByDate: '2027-01-29',
    });
  });

  it('reminds within lead days, stops standard VAT spam after 14 days overdue, and clears when marked done', () => {
    expect(reminderLeadDays('vat', '2026-Q3')).toBe(14);
    expect(reminderLeadDays('vat', '2026')).toBe(30);
    expect(reminderLeadDays('handover', '2026-Q3')).toBe(14);
    expect(reminderLeadDays('vpb', '2025')).toBe(30);
    expect(reminderLeadDays('kvk', '2025')).toBe(30);

    // 2026-10-20: Q3 due 2026-10-31 (11 days away, Saturday) -> reminded!
    const upcoming = resolveBusinessDeadlines(BV, [], [], '2026-10-20');
    const upReminders = activeDeadlineReminders(upcoming.deadlines);
    expect(upReminders).toHaveLength(1);
    expect(upReminders[0]).toMatchObject({
      kind: 'vat',
      period: '2026-Q3',
      dueDate: '2026-10-31',
      weekend: true,
      payByDate: '2026-10-30',
      overdue: false,
      daysUntil: 11,
    });

    // 2026-11-05: 5 days past Q3 standard due date -> still reminded as overdue.
    const recentOverdue = resolveBusinessDeadlines(BV, [], [], '2026-11-05');
    expect(activeDeadlineReminders(recentOverdue.deadlines)[0]).toMatchObject({
      kind: 'vat',
      period: '2026-Q3',
      overdue: true,
      daysUntil: -5,
    });

    // 2026-12-03: 33 days past Q3 untouched standard due date -> not spammed; Overview picks Q4 next.
    const later = resolveBusinessDeadlines(BV, [], [], '2026-12-03');
    expect(activeDeadlineReminders(later.deadlines)).toEqual([]);
    expect(pickNextDeadline(later.deadlines, '2026-12-03')).toMatchObject({
      kind: 'vat',
      period: '2026-Q4',
      dueDate: '2027-01-31',
      weekend: true,
      payByDate: '2027-01-29',
    });

    // Marked done clears reminder immediately.
    const done = resolveBusinessDeadlines(
      BV,
      [
        {
          id: 'fdl_done',
          kind: 'vat',
          period: '2026-Q3',
          dueDate: null,
          note: null,
          doneAt: '2026-10-25T10:00:00.000Z',
        },
      ],
      [],
      '2026-10-28',
    );
    expect(activeDeadlineReminders(done.deadlines)).toEqual([]);
  });

  it('never computes dates for IB, VPB, KVK or handover, and reminds owner-entered overdue dates until done', () => {
    const empty = resolveBusinessDeadlines(BV, [], [], '2026-05-20');
    expect(empty.deadlines.filter((d) => d.kind !== 'vat')).toEqual([]);

    const withNotice = resolveBusinessDeadlines(
      BV,
      [
        { id: 'fdl_vpb', kind: 'vpb', period: '2025', dueDate: '2026-06-01', note: null, doneAt: null },
        { id: 'fdl_kvk', kind: 'kvk', period: '2025', dueDate: '2026-11-08', note: null, doneAt: null },
      ],
      [],
      '2026-07-01',
    );
    const reminders = activeDeadlineReminders(withNotice.deadlines);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({
      kind: 'vpb',
      period: '2025',
      dueDate: '2026-06-01',
      dateSource: 'notice',
      overdue: true,
      daysUntil: -30,
    });
    // Overview prefers the reminded overdue VPB over future VAT.
    expect(pickNextDeadline(withNotice.deadlines, '2026-07-01')).toMatchObject({
      kind: 'vpb',
      period: '2025',
      overdue: true,
    });
  });

  it('strips VAT dates and reminders when vatFiling is kor, exempt or unity', () => {
    const kor = resolveBusinessDeadlines(
      { ...EZ, vatFiling: 'kor' },
      [{ id: 'fdl_old', kind: 'vat', period: '2026-Q3', dueDate: '2026-10-31', note: null, doneAt: null }],
      [],
      '2026-10-25',
    );
    expect(activeDeadlineReminders(kor.deadlines)).toEqual([]);
    expect(pickNextDeadline(kor.deadlines, '2026-10-25')).toBeNull();
  });
});

describe('overdue sales invoices and placeTodo integration', () => {
  it('flags only positive open receivables past their due date, excluding payables, receipts and credit notes', () => {
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 12100, documentKind: 'sales_invoice', dueDate: '2026-11-30' },
        '2026-12-03',
      ),
    ).toBe(true);
    expect(daysBetween('2026-11-30', '2026-12-03')).toBe(3);

    // Due today is not overdue yet.
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 12100, documentKind: 'sales_invoice', dueDate: '2026-12-03' },
        '2026-12-03',
      ),
    ).toBe(false);
    // Payables, credit notes, receipts, zero/negative balances and missing due dates never match.
    expect(
      isOverdueSalesInvoice(
        { side: 'payable', open: 12100, documentKind: 'purchase_invoice', dueDate: '2026-11-01' },
        '2026-12-03',
      ),
    ).toBe(false);
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: -500, documentKind: 'sales_credit_note', dueDate: '2026-11-01' },
        '2026-12-03',
      ),
    ).toBe(false);
    expect(
      isOverdueSalesInvoice(
        { side: 'receivable', open: 500, documentKind: 'sales_invoice', dueDate: null },
        '2026-12-03',
      ),
    ).toBe(false);
  });

  it('places overdue invoices and deadline reminders into To do look group with keys within 80 chars', () => {
    const longRef = `fcp_01234567890123456789012345:${'X'.repeat(100)}`;
    const k1 = overdueInvoiceTodoKey('fad_bv', longRef, 'fds_0123456789abcdef');
    const k2 = overdueInvoiceTodoKey('fad_bv', longRef, null);
    const k3 = deadlineTodoKey('fad_bv', 'vat', '2026-Q3');
    expect(k1.length).toBeLessThanOrEqual(80);
    expect(k2.length).toBeLessThanOrEqual(80);
    expect(k3.length).toBeLessThanOrEqual(80);
    expect(k2).not.toContain('|');

    const placed = placeTodo({
      questions: [],
      dossiers: [],
      drafts: [],
      bankLines: [],
      differences: [],
      overdueInvoices: [
        { administrationId: 'fad_bv', itemRef: 'fcp_1:INV-1', dossierId: 'fds_1', dueDate: '2026-11-20' },
      ],
      deadlines: [{ administrationId: 'fad_bv', kind: 'vat', period: '2026-Q3', dueDate: '2026-10-31' }],
    });
    expect(placed.items.map((i) => ({ key: i.key, group: i.group, kind: i.kind, date: i.date }))).toEqual([
      { key: 'l:fad_bv:vat:2026-Q3', group: 'look', kind: 'deadline', date: '2026-10-31' },
      { key: 'o:fds_1', group: 'look', kind: 'overdue_invoice', date: '2026-11-20' },
    ]);
  });
});
