import { describe, expect, it } from 'vitest';
import type { PeriodKey } from '../domain/finance.js';
import {
  buildIcpListing,
  checkIcpCustomerVatId,
  crossingQuarterFilings,
  evaluateIcpCadence,
  type IcpSupplyLineInput,
  icpDueDate,
  isOtherEuVatId,
  NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
  NL_ICP_PORTAL_MAX_ROWS,
  normalizeEuVatId,
  previousQuartersOf,
  quarterOfPeriod,
  roundIcpWholeEuros,
  shiftQuarter,
} from './icp.js';

const eid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const lid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const cid = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('ICP VAT id validation', () => {
  it('normalizes spaces, dots and dashes and accepts EU member states incl. Greece (EL)', () => {
    expect(normalizeEuVatId(' de 123.456-789 ')).toBe('DE123456789');
    expect(normalizeEuVatId('   ')).toBeNull();

    expect(checkIcpCustomerVatId('de 123 456 789', 'goods')).toEqual({
      ok: true,
      vatId: 'DE123456789',
      countryCode: 'DE',
      vatNumber: '123456789',
    });
    expect(checkIcpCustomerVatId('EL999999999', 'services')).toEqual({
      ok: true,
      vatId: 'EL999999999',
      countryCode: 'EL',
      vatNumber: '999999999',
    });
    expect(isOtherEuVatId('BE0123.456.789')).toBe(true);
  });

  it('allows Northern Ireland (XI) for goods only, rejecting XI for services', () => {
    expect(checkIcpCustomerVatId('XI123456789', 'goods')).toEqual({
      ok: true,
      vatId: 'XI123456789',
      countryCode: 'XI',
      vatNumber: '123456789',
    });
    expect(checkIcpCustomerVatId('XI123456789', 'services')).toEqual({
      ok: false,
      reason: 'xi_service_not_eu',
      vatId: 'XI123456789',
    });
  });

  it('rejects missing, Dutch (NL), British (GB), Greek ISO (GR) and malformed VAT ids', () => {
    expect(checkIcpCustomerVatId(null, 'goods')).toEqual({
      ok: false,
      reason: 'missing_vat_id',
      vatId: null,
    });
    expect(checkIcpCustomerVatId('', 'services')).toEqual({
      ok: false,
      reason: 'missing_vat_id',
      vatId: null,
    });
    expect(checkIcpCustomerVatId('NL123456789B01', 'goods')).toEqual({
      ok: false,
      reason: 'invalid_eu_vat_id',
      vatId: 'NL123456789B01',
    });
    expect(checkIcpCustomerVatId('GB123456789', 'goods')).toEqual({
      ok: false,
      reason: 'invalid_eu_vat_id',
      vatId: 'GB123456789',
    });
    expect(checkIcpCustomerVatId('GR999999999', 'goods')).toEqual({
      ok: false,
      reason: 'invalid_eu_vat_id',
      vatId: 'GR999999999',
    });
    expect(checkIcpCustomerVatId('DE1', 'goods')).toEqual({
      ok: false,
      reason: 'invalid_eu_vat_id',
      vatId: 'DE1',
    });
  });
});

describe('ICP rounding and quarter helpers', () => {
  it('rounds cents symmetrically half-away-from-zero without -0', () => {
    expect(roundIcpWholeEuros(0)).toBe(0);
    expect(roundIcpWholeEuros(-49)).toBe(0);
    expect(Object.is(roundIcpWholeEuros(-49), -0)).toBe(false);
    expect(roundIcpWholeEuros(150)).toBe(2);
    expect(roundIcpWholeEuros(-150)).toBe(-2);
    expect(roundIcpWholeEuros(12349)).toBe(123);
    expect(roundIcpWholeEuros(-12350)).toBe(-124);
  });

  it('computes previous quarters and quarter of period accurately', () => {
    expect(shiftQuarter('2026-Q1', -1)).toBe('2025-Q4');
    expect(previousQuartersOf('2026-Q2')).toEqual(['2025-Q2', '2025-Q3', '2025-Q4', '2026-Q1']);
    expect(quarterOfPeriod('2026-05')).toBe('2026-Q2');
    expect(quarterOfPeriod('2026-Q3')).toBe('2026-Q3');
    expect(quarterOfPeriod('2026')).toBe('2026-Q4');
  });
});

describe('icpDueDate', () => {
  it('uses last day of following month for months and quarters (incl. leap Feb & Dec)', () => {
    expect(icpDueDate('2026-01')).toEqual({ due: '2026-02-28', dueSource: 'standard' });
    expect(icpDueDate('2024-01')).toEqual({ due: '2024-02-29', dueSource: 'standard' });
    expect(icpDueDate('2026-12')).toEqual({ due: '2027-01-31', dueSource: 'standard' });
    expect(icpDueDate('2026-Q1')).toEqual({ due: '2026-04-30', dueSource: 'standard' });
    expect(icpDueDate('2026-Q2')).toEqual({ due: '2026-07-31', dueSource: 'standard' });
    expect(icpDueDate('2026-Q3')).toEqual({ due: '2026-10-31', dueSource: 'standard' });
    expect(icpDueDate('2026-Q4')).toEqual({ due: '2027-01-31', dueSource: 'standard' });
  });

  it('returns null for yearly without a permit, and permit date (or 31 Jan) with a permit', () => {
    expect(icpDueDate('2026')).toEqual({ due: null, dueSource: null });
    expect(icpDueDate('2026', { yearlyPermit: true })).toEqual({
      due: '2027-01-31',
      dueSource: 'permit_default',
    });
    expect(icpDueDate('2026', { yearlyPermit: true, yearlyPermitDue: '2026-02-15' })).toEqual({
      due: '2027-02-15',
      dueSource: 'permit',
    });
    // Clamps 29 Feb to 28 Feb in a non-leap filing year.
    expect(icpDueDate('2026', { yearlyPermit: true, yearlyPermitDue: '2024-02-29' })).toEqual({
      due: '2027-02-28',
      dueSource: 'permit',
    });
  });
});

describe('crossingQuarterFilings and evaluateIcpCadence', () => {
  it('shows 3 monthly filings when €50,000 is crossed in month 1', () => {
    const result = crossingQuarterFilings('2026-Q1', [5_100_000, 1_000_000, 500_000]);
    expect(result).toEqual({
      quarter: '2026-Q1',
      crossedInMonth: 1,
      goodsTotal: 6_600_000,
      filings: [
        { kind: 'month', months: ['2026-01'], due: '2026-02-28' },
        { kind: 'month', months: ['2026-02'], due: '2026-03-31' },
        { kind: 'month', months: ['2026-03'], due: '2026-04-30' },
      ],
    });
  });

  it('shows two-month filing (months 1+2) + month 3 when crossed in month 2', () => {
    const result = crossingQuarterFilings('2026-Q2', [3_000_000, 2_500_000, 400_000]);
    expect(result).toEqual({
      quarter: '2026-Q2',
      crossedInMonth: 2,
      goodsTotal: 5_900_000,
      filings: [
        { kind: 'two_months', months: ['2026-04', '2026-05'], due: '2026-06-30' },
        { kind: 'month', months: ['2026-06'], due: '2026-07-31' },
      ],
    });
  });

  it('shows one quarterly filing when crossed in month 3, and returns null at exactly €50,000', () => {
    expect(crossingQuarterFilings('2026-Q3', [2_000_000, 2_000_000, 1_000_000])).toBeNull();
    const result = crossingQuarterFilings('2026-Q3', [2_000_000, 2_000_000, 1_000_001]);
    expect(result).toEqual({
      quarter: '2026-Q3',
      crossedInMonth: 3,
      goodsTotal: 5_000_001,
      filings: [{ kind: 'quarter', months: ['2026-07', '2026-08', '2026-09'], due: '2026-10-31' }],
    });
  });

  it('keeps quarterly when current + 4 prior quarters stay at or below €50,000', () => {
    const goodsByMonth = new Map<PeriodKey, number>([
      ['2025-04', NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS],
      ['2026-04', NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS],
    ]);
    const res = evaluateIcpCadence({
      period: '2026-Q2',
      chosenCadence: 'quarter',
      vatPeriod: 'quarter',
      yearlyPermit: false,
      yearlyPermitDue: null,
      periodScheme: 'standard',
      goodsByMonth,
      yearlyTotalTurnover: 10_000_000,
      yearlyEuSupplies: 5_000_000,
    });
    expect(res.effective).toBe('quarter');
    expect(res.goodsMonthlyRequired).toBe(false);
    expect(res.crossingQuarter).toBeNull();
    expect(res.quartersUntilQuarterly).toBe(0);
    expect(res.due).toBe('2026-07-31');
  });

  it('switches to monthly when a quarter in the 4-quarter lookback exceeded €50,000 and counts quarters back to quarterly', () => {
    // Exceeded in 2025-Q3; 2025-Q4 and 2026-Q1 were <= €50k; viewing 2026-Q2 (3 consecutive quarters under, 1 more needed).
    const goodsByMonth = new Map<PeriodKey, number>([['2025-07', 5_500_000]]);
    const res = evaluateIcpCadence({
      period: '2026-Q2',
      chosenCadence: 'quarter',
      vatPeriod: 'quarter',
      yearlyPermit: false,
      yearlyPermitDue: null,
      periodScheme: 'standard',
      goodsByMonth,
      yearlyTotalTurnover: 10_000_000,
      yearlyEuSupplies: 0,
    });
    expect(res.goodsMonthlyRequired).toBe(true);
    expect(res.effective).toBe('month');
    expect(res.crossingQuarter).toBeNull();
    expect(res.quartersUntilQuarterly).toBe(1);
    expect(res.due).toBeNull();

    // Viewing a month in 2026-Q2 gives that month's standard due date.
    const monthlyView = evaluateIcpCadence({
      period: '2026-04',
      chosenCadence: 'quarter',
      vatPeriod: 'quarter',
      yearlyPermit: false,
      yearlyPermitDue: null,
      periodScheme: 'standard',
      goodsByMonth,
      yearlyTotalTurnover: 10_000_000,
      yearlyEuSupplies: 0,
    });
    expect(monthlyView.effective).toBe('month');
    expect(monthlyView.due).toBe('2026-05-31');

    // In 2026-Q4 (5th quarter after 2025-Q3), quarterly is permitted again.
    const fifth = evaluateIcpCadence({
      period: '2026-Q4',
      chosenCadence: 'quarter',
      vatPeriod: 'quarter',
      yearlyPermit: false,
      yearlyPermitDue: null,
      periodScheme: 'standard',
      goodsByMonth,
      yearlyTotalTurnover: 10_000_000,
      yearlyEuSupplies: 0,
    });
    expect(fifth.goodsMonthlyRequired).toBe(false);
    expect(fifth.effective).toBe('quarter');
    expect(fifth.due).toBe('2027-01-31');
  });

  it('checks yearly ICP permit conditions (€200k turnover, €15k EU supplies, yearly VAT) and hides due under KOR', () => {
    const ok = evaluateIcpCadence({
      period: '2026',
      chosenCadence: 'year',
      vatPeriod: 'year',
      yearlyPermit: true,
      yearlyPermitDue: '2026-02-20',
      periodScheme: 'standard',
      goodsByMonth: new Map(),
      yearlyTotalTurnover: 20_000_000,
      yearlyEuSupplies: 1_500_000,
    });
    expect(ok.effective).toBe('year');
    expect(ok.yearlyPermit.eligible).toBe(true);
    expect(ok.due).toBe('2027-02-20');
    expect(ok.dueSource).toBe('permit');

    const ineligible = evaluateIcpCadence({
      period: '2026',
      chosenCadence: 'year',
      vatPeriod: 'quarter',
      yearlyPermit: false,
      yearlyPermitDue: null,
      periodScheme: 'kor',
      goodsByMonth: new Map(),
      yearlyTotalTurnover: 20_000_001,
      yearlyEuSupplies: 1_500_001,
    });
    expect(ineligible.effective).toBe('quarter');
    expect(ineligible.yearlyPermit).toMatchObject({
      hasPermit: false,
      vatYearly: false,
      turnoverOk: false,
      euSuppliesOk: false,
      eligible: false,
    });
    expect(ineligible.due).toBeNull();
  });
});

describe('buildIcpListing', () => {
  it('groups goods and services apart per EU customer VAT id, nets credit notes, and matches box 3b', () => {
    const lines: IcpSupplyLineInput[] = [
      {
        lineId: lid(1),
        entryId: eid(1),
        entryNumber: 1,
        entryDate: '2026-01-10',
        kind: 'goods',
        amount: 150_000,
        counterpartyId: cid(1),
        counterpartyName: 'Beispiel GmbH',
        vatId: 'DE 123 456 789',
      },
      {
        lineId: lid(2),
        entryId: eid(2),
        entryNumber: 2,
        entryDate: '2026-01-20',
        kind: 'goods',
        amount: -25_000,
        counterpartyId: cid(1),
        counterpartyName: 'Beispiel GmbH',
        vatId: 'de123456789',
      },
      {
        lineId: lid(3),
        entryId: eid(3),
        entryNumber: 3,
        entryDate: '2026-02-01',
        kind: 'services',
        amount: 80_000,
        counterpartyId: cid(1),
        counterpartyName: 'Beispiel GmbH',
        vatId: 'DE123456789',
      },
      {
        lineId: lid(4),
        entryId: eid(4),
        entryNumber: 4,
        entryDate: '2026-02-15',
        kind: 'goods',
        amount: 50_000,
        counterpartyId: cid(2),
        counterpartyName: 'Belfast Parts Ltd',
        vatId: 'XI987654321',
      },
      // Cancelled out customer -> dropped from rows
      {
        lineId: lid(5),
        entryId: eid(5),
        entryNumber: 5,
        entryDate: '2026-03-01',
        kind: 'services',
        amount: 10_000,
        counterpartyId: cid(3),
        counterpartyName: 'Zeroed NV',
        vatId: 'BE0123456789',
      },
      {
        lineId: lid(6),
        entryId: eid(6),
        entryNumber: 6,
        entryDate: '2026-03-02',
        kind: 'services',
        amount: -10_000,
        counterpartyId: cid(3),
        counterpartyName: 'Zeroed NV',
        vatId: 'BE0123456789',
      },
    ];

    const res = buildIcpListing(lines, 255_000, 2550);
    expect(res.issues).toEqual([]);
    expect(res.goods).toHaveLength(2);
    expect(res.goods[0]).toMatchObject({
      vatId: 'DE123456789',
      countryCode: 'DE',
      amount: 125_000,
      amountWhole: 1250,
      lineCount: 2,
    });
    expect(res.goods[1]).toMatchObject({
      vatId: 'XI987654321',
      countryCode: 'XI',
      amount: 50_000,
      amountWhole: 500,
    });
    expect(res.services).toHaveLength(1);
    expect(res.services[0]).toMatchObject({
      vatId: 'DE123456789',
      amount: 80_000,
      amountWhole: 800,
    });
    expect(res.box3b).toEqual({
      box3bBase: 255_000,
      box3bWhole: 2550,
      icpGoodsBase: 175_000,
      icpServicesBase: 80_000,
      icpTotalBase: 255_000,
      icpTotalWhole: 2550,
      unassignedBase: 0,
      differenceCents: 0,
      roundingDifferenceWhole: 0,
      matchesBox3b: true,
    });
    expect(res.overPortalRowLimit).toBe(false);
  });

  it('collects missing, invalid and XI-service VAT id lines as issues and flags box 3b difference', () => {
    const lines: IcpSupplyLineInput[] = [
      {
        lineId: lid(1),
        entryId: eid(1),
        entryNumber: 1,
        entryDate: '2026-01-10',
        kind: 'services',
        amount: 60_000,
        counterpartyId: cid(1),
        counterpartyName: 'Missing Vat BV',
        vatId: null,
      },
      {
        lineId: lid(2),
        entryId: eid(2),
        entryNumber: 2,
        entryDate: '2026-01-11',
        kind: 'services',
        amount: 40_000,
        counterpartyId: cid(2),
        counterpartyName: 'Belfast Services',
        vatId: 'XI987654321',
      },
    ];
    const res = buildIcpListing(lines, 100_000, 1000);
    expect(res.issues.map((i) => i.reason)).toEqual(['missing_vat_id', 'xi_service_not_eu']);
    expect(res.box3b.unassignedBase).toBe(100_000);
    expect(res.box3b.differenceCents).toBe(-100_000);
    expect(res.box3b.matchesBox3b).toBe(false);
  });

  it('flags overPortalRowLimit when a section exceeds 100 customer rows', () => {
    const lines: IcpSupplyLineInput[] = Array.from({ length: NL_ICP_PORTAL_MAX_ROWS + 1 }, (_, i) => ({
      lineId: lid(i + 1),
      entryId: eid(i + 1),
      entryNumber: i + 1,
      entryDate: '2026-01-10',
      kind: 'goods',
      amount: 10_000,
      counterpartyId: cid(i + 1),
      counterpartyName: `Customer ${i + 1}`,
      vatId: `DE${String(100_000_000 + i)}`,
    }));
    const res = buildIcpListing(
      lines,
      (NL_ICP_PORTAL_MAX_ROWS + 1) * 10_000,
      (NL_ICP_PORTAL_MAX_ROWS + 1) * 100,
    );
    expect(res.overPortalRowLimit).toBe(true);
    expect(res.box3b.matchesBox3b).toBe(true);
  });
});
