import { describe, expect, it } from 'vitest';
import {
  arrivedAfterItsPeriod,
  betalingskenmerkCheckDigit,
  documentArrival,
  lateInvoiceDay,
  readTaxPaymentReference,
  sameSettlement,
  taxReferencePick,
  type VatSettlementInput,
  vatCorrection,
  vatPeriodFromReference,
  vatSettlementDay,
  vatSettlementPlan,
} from './vat-filing.js';

/** A reference with a fitting check digit for the fifteen digits after it. */
const ref = (fifteen: string) => `${betalingskenmerkCheckDigit(fifteen)}${fifteen}`;

describe('the payment reference', () => {
  // The tax office's own examples (Specificatie betalingskenmerk bepaling 1.5 and its lookup tool).
  it.each([
    '0036000011302270',
    '2036000016301110',
    '1036000015303240',
    '9253586208001120',
    '6253586368001230',
    '4036000017000001',
    '1036000010304121',
    '3036000018730001',
  ])('gives %s its own check digit', (reference) => {
    expect(betalingskenmerkCheckDigit(reference.slice(1))).toBe(Number(reference[0]));
  });

  it('reads the tax, kind, year digit and period by the layout', () => {
    expect(readTaxPaymentReference('0036 0000 1130 2270')).toEqual({
      tax: 'vat',
      kind: 'return',
      yearDigit: 3,
      periodCode: '27',
    });
    expect(readTaxPaymentReference('2036000016301110')).toMatchObject({
      tax: 'payroll_tax',
      periodCode: '11',
    });
    expect(readTaxPaymentReference('1036000015303240')).toMatchObject({
      tax: 'vat',
      kind: 'additional_assessment',
    });
    expect(readTaxPaymentReference('6253586368001230')).toMatchObject({ tax: 'vpb', yearDigit: 3 });
    expect(readTaxPaymentReference('4036000017000001')).toMatchObject({ tax: 'income_tax', yearDigit: 0 });
  });

  it('reads nothing from a wrong check digit or a short number', () => {
    expect(readTaxPaymentReference('1036000011302270')).toBeNull();
    expect(readTaxPaymentReference('003600001130227')).toBeNull();
    expect(readTaxPaymentReference(null)).toBeNull();
  });

  it('names the latest period of its year digit that had started by the day the money moved', () => {
    const q1 = readTaxPaymentReference(ref('123456781500210'));
    if (!q1) throw new Error('unread');
    expect(vatPeriodFromReference(q1, '2025-05-10')).toBe('2025-Q1');
    // In January 2026 the digit 5 still means 2025.
    expect(vatPeriodFromReference(q1, '2026-01-20')).toBe('2025-Q1');
    const month = readTaxPaymentReference(ref('123456781500030'));
    if (!month) throw new Error('unread');
    expect(vatPeriodFromReference(month, '2025-04-01')).toBe('2025-03');
    // A period that hasn't started on the day is no period of this payment.
    expect(vatPeriodFromReference(month, '2025-02-27')).toBe(null);
  });

  it('pre-picks the answer and keeps only a period of the business’s own cadence', () => {
    const vat = ref('123456781500210');
    expect(taxReferencePick(vat, '2025-05-10', 'quarter', 'bv')).toMatchObject({
      first: 'vat',
      vatPeriod: '2025-Q1',
    });
    expect(taxReferencePick(vat, '2025-05-10', 'month', 'bv')).toMatchObject({
      first: 'vat',
      vatPeriod: null,
    });
    expect(taxReferencePick('2036000016301110', '2023-12-15', 'quarter', 'bv')).toMatchObject({
      first: 'payroll',
      payrollPeriod: '2023-11',
    });
    expect(taxReferencePick('6253586368001230', '2024-03-01', 'quarter', 'bv')).toMatchObject({
      first: 'vpb',
      year: 2023,
    });
    expect(taxReferencePick('4036000017000001', '2031-03-01', 'quarter', 'bv')).toMatchObject({
      tax: 'income_tax',
      first: 'current_account',
    });
    expect(taxReferencePick('4036000017000001', '2031-03-01', 'quarter', 'eenmanszaak')?.first).toBeNull();
    expect(taxReferencePick('not a reference', '2025-05-10', 'quarter', 'bv')).toBeNull();
  });
});

describe('the settlement', () => {
  const base: VatSettlementInput = {
    vatAccounts: [
      { code: '1500', movement: -2_142, settled: 0 },
      { code: '1520', movement: 210, settled: 0 },
      { code: '1530', movement: 0, settled: 0 },
    ],
    settlementCode: '1540',
    settlementSettled: 0,
    roundingCode: '4990',
    roundingSettled: 0,
    suspenseCode: '1990',
    computedCents: 1_932,
    computedWhole: 18,
    filedCents: 1_800,
  };
  const signed = (plan: ReturnType<typeof vatSettlementPlan>) =>
    plan.kind === 'lines'
      ? Object.fromEntries(plan.lines.map((l) => [l.accountCode, l.debit - l.credit]))
      : plan.kind;

  it('clears the VAT accounts to the filed 5g and puts the whole-euro difference on rounding', () => {
    expect(signed(vatSettlementPlan(base))).toEqual({
      '1500': 2_142,
      '1520': -210,
      '1540': -1_800,
      '4990': -132,
    });
  });

  it('puts a filed 5g that differs on suspense for the accountant', () => {
    const plan = vatSettlementPlan({ ...base, filedCents: 2_000 });
    expect(plan).toMatchObject({ kind: 'lines', rounding: -132, difference: 200 });
  });

  it('drafts nothing once a settlement in the books moved it all', () => {
    const settled: VatSettlementInput = {
      ...base,
      vatAccounts: base.vatAccounts.map((a) => ({ ...a, settled: -a.movement })),
      settlementSettled: -1_800,
      roundingSettled: -132,
    };
    expect(vatSettlementPlan(settled)).toEqual({ kind: 'nothing' });
  });

  it('drafts nothing for a nil return settled by hand, and clears the accounts of one that wasn’t', () => {
    const nil: VatSettlementInput = {
      ...base,
      vatAccounts: [
        { code: '1500', movement: -2_100, settled: 2_100 },
        { code: '1520', movement: 2_100, settled: -2_100 },
      ],
      computedCents: 0,
      computedWhole: 0,
      filedCents: 0,
    };
    expect(vatSettlementPlan(nil)).toEqual({ kind: 'nothing' });
    const open = { ...nil, vatAccounts: nil.vatAccounts.map((a) => ({ ...a, settled: 0 })) };
    expect(signed(vatSettlementPlan(open))).toEqual({ '1500': 2_100, '1520': -2_100 });
  });

  it('drafts rounding and the difference on their own lines, also when they cancel out', () => {
    // €21.42 owed and €2.42 back: €19.00 in cents, €18 on the rounded return; the return filed at €19.
    const plan = vatSettlementPlan({
      ...base,
      vatAccounts: [
        { code: '1500', movement: -2_142, settled: 0 },
        { code: '1520', movement: 242, settled: 0 },
      ],
      computedCents: 1_900,
      computedWhole: 18,
      filedCents: 1_900,
    });
    expect(plan).toMatchObject({ kind: 'lines', rounding: -100, difference: 100 });
    expect(signed(plan)).toEqual({ '1500': 2_142, '1520': -242, '1540': -1_900, '4990': -100, '1990': 100 });
  });

  it('asks for the account a role needs', () => {
    expect(vatSettlementPlan({ ...base, settlementCode: null })).toEqual({
      kind: 'missing',
      role: 'vat_settlement',
    });
    expect(vatSettlementPlan({ ...base, roundingCode: null })).toEqual({ kind: 'missing', role: 'rounding' });
    expect(vatSettlementPlan({ ...base, filedCents: 2_000, suspenseCode: null })).toEqual({
      kind: 'missing',
      role: 'suspense',
    });
  });

  it('still drafts nothing for a return settled in full, whatever its rounding', () => {
    const settled: VatSettlementInput = {
      ...base,
      vatAccounts: base.vatAccounts.map((a) => ({ ...a, settled: -a.movement })),
      settlementSettled: -1_800,
      roundingCode: null,
    };
    expect(vatSettlementPlan(settled)).toEqual({ kind: 'nothing' });
  });

  it('tells the same settlement from one with other lines or another day', () => {
    const lines = [
      { accountCode: '1500', debit: 100, credit: 0 },
      { accountCode: '1540', debit: 0, credit: 100 },
    ];
    expect(
      sameSettlement(
        { entryDate: '2025-03-31', lines },
        { entryDate: '2025-03-31', lines: [...lines].reverse() },
      ),
    ).toBe(true);
    expect(sameSettlement({ entryDate: '2025-03-31', lines }, { entryDate: '2025-04-01', lines })).toBe(
      false,
    );
    expect(
      sameSettlement(
        { entryDate: '2025-03-31', lines },
        { entryDate: '2025-03-31', lines: [lines[0] as (typeof lines)[0]] },
      ),
    ).toBe(false);
  });

  it('is booked on the period’s last day, or the first open month after it', () => {
    expect(vatSettlementDay('2025-03-31', new Set())).toBe('2025-03-31');
    expect(vatSettlementDay('2025-03-31', new Set(['2025-03', '2025-04']))).toBe('2025-05-01');
  });
});

describe('a return that changed after filing', () => {
  it('goes in the next return up to €1,000, else the correction form within eight weeks', () => {
    expect(vatCorrection('2025-Q1', 100_000, '2025-06-01', '2025-06-02')).toEqual({
      rule: 'next_return',
      deadline: null,
      lastDay: '2030-12-31',
    });
    expect(vatCorrection('2025-Q1', -100_001, '2025-06-01', '2025-06-02')).toMatchObject({
      rule: 'suppletie',
      deadline: '2025-07-27',
    });
  });

  it('can’t be corrected after the fifth year', () => {
    expect(vatCorrection('2025-Q1', 500, '2031-01-02', '2031-01-02').rule).toBe('too_late');
  });

  it('gives no deadline when no booking says when the change was found', () => {
    expect(vatCorrection('2025-Q1', 200_000, null, '2025-06-02')).toEqual({
      rule: 'suppletie',
      deadline: null,
      lastDay: '2030-12-31',
    });
  });
});

describe('a purchase invoice that arrives after its period', () => {
  it('is late only when it arrived after the period of its invoice date ended', () => {
    expect(arrivedAfterItsPeriod('2025-03-20', '2025-03-31', 'quarter')).toBe(false);
    expect(arrivedAfterItsPeriod('2025-03-20', '2025-04-01', 'quarter')).toBe(true);
    expect(arrivedAfterItsPeriod('2025-03-20', '2025-04-01', 'year')).toBe(false);
  });

  it('is booked on the day it arrived, or the first open month after it', () => {
    expect(lateInvoiceDay('2025-04-25', new Set())).toBe('2025-04-25');
    expect(lateInvoiceDay('2025-04-25', new Set(['2025-04']))).toBe('2025-05-01');
  });

  it('arrives on the mail’s own day, the owner’s day, or asks when only stored after its period', () => {
    const q1 = { periodEnd: '2025-03-31', ownerDay: null, mailDays: [], storedDays: [] };
    expect(documentArrival({ ...q1, storedDays: ['2025-03-20'] })).toEqual({
      kind: 'on_time',
      day: '2025-03-20',
    });
    expect(documentArrival({ ...q1, mailDays: ['2025-04-05'], storedDays: [] })).toEqual({
      kind: 'late',
      day: '2025-04-05',
    });
    // Backfilled mail: stored in June, received on time in March.
    expect(documentArrival({ ...q1, mailDays: ['2025-03-28'] })).toEqual({
      kind: 'on_time',
      day: '2025-03-28',
    });
    // An upload after the period asks, suggesting the day it was stored.
    expect(documentArrival({ ...q1, storedDays: ['2025-05-10'] })).toEqual({
      kind: 'ask',
      suggested: '2025-05-10',
      latest: '2025-05-10',
    });
    expect(documentArrival({ ...q1, ownerDay: '2025-03-12', storedDays: ['2025-05-10'] })).toEqual({
      kind: 'on_time',
      day: '2025-03-12',
    });
    expect(documentArrival({ ...q1, ownerDay: '2025-04-02', storedDays: ['2025-05-10'] })).toEqual({
      kind: 'late',
      day: '2025-04-02',
    });
    expect(documentArrival(q1)).toBeNull();
  });

  it('waits for the mailbox’s own day, and never suggests the day a mail was stored', () => {
    const q1 = { periodEnd: '2025-03-31', ownerDay: null, mailDays: [], storedDays: [] };
    const stored = { ...q1, mailStoredDays: ['2025-12-03'] };
    // Stored from a mail in December whose own date is still looked up: nobody is asked meanwhile.
    expect(documentArrival({ ...stored, lookingUp: true })).toEqual({
      kind: 'looking_up',
      latest: '2025-12-03',
    });
    // The mailbox couldn't say: the owner is asked, with no day filled in.
    expect(documentArrival(stored)).toEqual({ kind: 'ask', suggested: null, latest: '2025-12-03' });
    // An upload's day still says when the business had it.
    expect(documentArrival({ ...stored, storedDays: ['2025-06-01'] })).toEqual({
      kind: 'ask',
      suggested: '2025-06-01',
      latest: '2025-06-01',
    });
    // Once the mailbox says, its day decides; stored in its own period, it was in on time whatever the mailbox says.
    expect(documentArrival({ ...stored, mailDays: ['2025-03-02'], lookingUp: true })).toEqual({
      kind: 'on_time',
      day: '2025-03-02',
    });
    expect(documentArrival({ ...q1, mailStoredDays: ['2025-03-30'], lookingUp: true })).toEqual({
      kind: 'on_time',
      day: '2025-03-30',
    });
    // The owner's day is theirs.
    expect(documentArrival({ ...stored, ownerDay: '2025-03-10', lookingUp: true })).toEqual({
      kind: 'on_time',
      day: '2025-03-10',
    });
  });

  it('never takes a later copy’s mail day past the day Whombat had the document', () => {
    const q1 = { periodEnd: '2025-03-31', ownerDay: null, mailDays: [], storedDays: [] };
    // Stored in May from a mail whose own date is unknown, so it was in by May; a copy received in October says no more.
    const may = { ...q1, mailStoredDays: ['2025-05-12'], mailDays: ['2025-10-20'] };
    expect(documentArrival({ ...may, lookingUp: true })).toEqual({
      kind: 'looking_up',
      latest: '2025-05-12',
    });
    expect(documentArrival(may)).toEqual({ kind: 'ask', suggested: null, latest: '2025-05-12' });
    // An upload in June still fills in its day, never October's.
    expect(documentArrival({ ...may, storedDays: ['2025-06-01'] })).toEqual({
      kind: 'ask',
      suggested: '2025-06-01',
      latest: '2025-05-12',
    });
    // A mail day on or before the first day Whombat had it is when it came in.
    expect(documentArrival({ ...q1, mailStoredDays: ['2025-05-12'], mailDays: ['2025-05-12'] })).toEqual({
      kind: 'late',
      day: '2025-05-12',
    });
    expect(
      documentArrival({ ...q1, mailStoredDays: ['2025-05-12'], mailDays: ['2025-10-20', '2025-04-28'] }),
    ).toEqual({ kind: 'late', day: '2025-04-28' });
  });
});

describe('a reference after a change of cadence', () => {
  it('reads a reference to a quarter filed before a switch to months', () => {
    const q1 = ref('123456781500210');
    expect(taxReferencePick(q1, '2025-04-20', 'month', 'bv')?.vatPeriod).toBeNull();
    expect(taxReferencePick(q1, '2025-04-20', (p) => p === '2025-Q1', 'bv')?.vatPeriod).toBe('2025-Q1');
  });
});
