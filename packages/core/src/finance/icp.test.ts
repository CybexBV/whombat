import { describe, expect, it } from 'vitest';
import type { PeriodKey } from '../domain/finance.js';
import {
  buildIcpListing,
  checkIcpCustomerVatId,
  crossingQuarterFilings,
  evaluateIcpCadence,
  type IcpQuarterSettings,
  type IcpSupplyLineInput,
  icpDueDate,
  icpPermitDueFor,
  icpSupplyDay,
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

describe('VAT id format per country (VIES, read 2026-12-04)', () => {
  it('accepts each prefix in its own national format and refuses the wrong shape', () => {
    for (const id of [
      'ATU12345678',
      'BE0123456789',
      'BG123456789',
      'CY12345678X',
      'CZ12345678',
      'DK12345678',
      'EL123456789',
      'ESX1234567X',
      'ESA12345678',
      'FRAB123456789',
      'IE1234567WI',
      'IE1A23456B',
      'LT123456789012',
    ]) {
      expect(checkIcpCustomerVatId(id, 'goods').ok, id).toBe(true);
    }
    for (const id of [
      'AT12345678',
      'BE2123456789',
      'DE12345678',
      'EL12345678',
      'ES123456789',
      'FR1234567890',
      'SE1234',
    ]) {
      expect(checkIcpCustomerVatId(id, 'goods'), id).toMatchObject({
        ok: false,
        reason: 'invalid_eu_vat_id',
      });
    }
    // Northern Ireland: digits, or a government department or health authority number, for goods only.
    expect(checkIcpCustomerVatId('XIGD123', 'goods').ok).toBe(true);
    expect(checkIcpCustomerVatId('XI12345', 'goods').ok).toBe(false);
    expect(checkIcpCustomerVatId('XIGD123', 'services')).toMatchObject({ reason: 'xi_service_not_eu' });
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

const settings =
  (over: Partial<IcpQuarterSettings> = {}, perQuarter: Record<string, Partial<IcpQuarterSettings>> = {}) =>
  (q: string): IcpQuarterSettings => ({
    chosen: 'quarter',
    vatPeriod: 'quarter',
    yearlyPermit: false,
    yearlyPermitDue: null,
    yearlyPermitFrom: null,
    ...over,
    ...(perQuarter[q] ?? {}),
  });

const cadence = (
  period: PeriodKey,
  goods: [PeriodKey, number][] = [],
  over: Partial<IcpQuarterSettings> = {},
  extra: { totals?: [number, number]; scheme?: 'standard' | 'kor' } = {},
) =>
  evaluateIcpCadence({
    period,
    settingsFor: settings(over),
    periodScheme: extra.scheme ?? 'standard',
    goodsByMonth: new Map(goods),
    yearlyTotalTurnover: extra.totals?.[0] ?? 10_000_000,
    yearlyEuSupplies: extra.totals?.[1] ?? 0,
  });

describe('icpDueDate and the yearly permit date', () => {
  it('uses the last day of the following month for months and quarters (incl. leap February and December)', () => {
    expect(icpDueDate('2026-01')).toBe('2026-02-28');
    expect(icpDueDate('2024-01')).toBe('2024-02-29');
    expect(icpDueDate('2026-12')).toBe('2027-01-31');
    expect(icpDueDate('2026-Q1')).toBe('2026-04-30');
    expect(icpDueDate('2026-Q4')).toBe('2027-01-31');
    expect(icpDueDate('2026')).toBeNull();
  });

  it('takes the permit date as entered, only for the year it belongs to', () => {
    expect(icpPermitDueFor(2026, '2027-02-20')).toBe('2027-02-20');
    expect(icpPermitDueFor(2027, '2027-02-20')).toBeNull();
    expect(icpPermitDueFor(2026, null)).toBeNull();
  });
});

describe('icpSupplyDay', () => {
  it('dates goods by the invoice, at the latest the 15th of the month after the supply', () => {
    expect(icpSupplyDay({ kind: 'goods', invoiceDate: '2026-04-02', supplyDate: '2026-03-29' })).toEqual({
      day: '2026-04-02',
      datedByInvoice: false,
    });
    expect(icpSupplyDay({ kind: 'goods', invoiceDate: '2026-05-20', supplyDate: '2026-03-29' })).toEqual({
      day: '2026-04-15',
      datedByInvoice: false,
    });
  });

  it('dates services by the supply, or by the invoice to check', () => {
    expect(icpSupplyDay({ kind: 'services', invoiceDate: '2026-04-02', supplyDate: '2026-03-29' })).toEqual({
      day: '2026-03-29',
      datedByInvoice: false,
    });
    expect(icpSupplyDay({ kind: 'services', invoiceDate: '2026-04-02', supplyDate: null })).toEqual({
      day: '2026-04-02',
      datedByInvoice: true,
    });
  });
});

describe('crossingQuarterFilings', () => {
  it('gives 3 monthly filings when €50,000 is crossed in month 1', () => {
    expect(crossingQuarterFilings('2026-Q1', [5_100_000, 1_000_000, 500_000])?.filings).toEqual([
      { kind: 'month', months: ['2026-01'], due: '2026-02-28' },
      { kind: 'month', months: ['2026-02'], due: '2026-03-31' },
      { kind: 'month', months: ['2026-03'], due: '2026-04-30' },
    ]);
  });

  it('gives months 1+2 together and month 3 when crossed in month 2', () => {
    expect(crossingQuarterFilings('2026-Q2', [3_000_000, 2_500_000, 400_000])).toEqual({
      quarter: '2026-Q2',
      crossedInMonth: 2,
      goodsTotal: 5_900_000,
      filings: [
        { kind: 'two_months', months: ['2026-04', '2026-05'], due: '2026-06-30' },
        { kind: 'month', months: ['2026-06'], due: '2026-07-31' },
      ],
    });
  });

  it('gives one quarterly filing when crossed in month 3, and none at exactly €50,000', () => {
    expect(crossingQuarterFilings('2026-Q3', [2_000_000, 2_000_000, 1_000_000])).toBeNull();
    expect(crossingQuarterFilings('2026-Q3', [2_000_000, 2_000_000, 1_000_001])?.filings).toEqual([
      { kind: 'quarter', months: ['2026-07', '2026-08', '2026-09'], due: '2026-10-31' },
    ]);
  });
});

describe('evaluateIcpCadence: filings and due dates', () => {
  it('keeps a quarterly filer quarterly at or below €50,000; a month inside points to the quarter', () => {
    const goods: [PeriodKey, number][] = [
      ['2025-04', NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS],
      ['2026-04', NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS],
    ];
    const q = cadence('2026-Q2', goods);
    expect(q).toMatchObject({ effective: 'quarter', goodsMonthlyRequired: false, periodIsFiling: true });
    expect(q.due).toBe('2026-07-31');
    const m = cadence('2026-05', goods);
    expect(m.periodIsFiling).toBe(false);
    expect(m.due).toBeNull();
    expect(m.filings).toEqual([{ kind: 'quarter', from: '2026-04-01', to: '2026-06-30', due: '2026-07-31' }]);
  });

  it('crossing in month 2: the months in the combined filing point to it; month 3 and the quarter agree', () => {
    const goods: [PeriodKey, number][] = [
      ['2026-01', 3_000_000],
      ['2026-02', 2_500_000],
      ['2026-03', 500_000],
    ];
    const jan = cadence('2026-01', goods);
    expect(jan.periodIsFiling).toBe(false);
    expect(jan.filings).toEqual([
      { kind: 'two_months', from: '2026-01-01', to: '2026-02-28', due: '2026-03-31' },
    ]);
    const mar = cadence('2026-03', goods);
    expect(mar.periodIsFiling).toBe(true);
    expect(mar.due).toBe('2026-04-30');
    const quarter = cadence('2026-Q1', goods);
    expect(quarter.periodIsFiling).toBe(false);
    expect(quarter.due).toBeNull();
    expect(quarter.filings.map((f) => [f.kind, f.due])).toEqual([
      ['two_months', '2026-03-31'],
      ['month', '2026-04-30'],
    ]);
    expect(quarter.crossingQuarter?.crossedInMonth).toBe(2);
  });

  it('crossing in month 3 keeps the quarter’s date, then monthly from the next quarter', () => {
    const goods: [PeriodKey, number][] = [['2026-09', 5_100_000]];
    expect(cadence('2026-Q3', goods)).toMatchObject({ periodIsFiling: true, due: '2026-10-31' });
    expect(cadence('2026-08', goods).filings).toEqual([
      { kind: 'quarter', from: '2026-07-01', to: '2026-09-30', due: '2026-10-31' },
    ]);
    const next = cadence('2026-Q4', goods);
    expect(next.periodIsFiling).toBe(false);
    expect(next.filings.map((f) => f.kind)).toEqual(['month', 'month', 'month']);
    expect(cadence('2026-10', goods)).toMatchObject({ periodIsFiling: true, due: '2026-11-30' });
  });

  it('counts the quarters back to quarterly after a quarter over €50,000', () => {
    const goods: [PeriodKey, number][] = [['2025-07', 5_500_000]];
    const q2 = cadence('2026-Q2', goods);
    expect(q2).toMatchObject({ goodsMonthlyRequired: true, effective: 'month', quartersUntilQuarterly: 1 });
    expect(q2.crossingQuarter).toBeNull();
    expect(cadence('2026-04', goods).due).toBe('2026-05-31');
    expect(cadence('2026-Q4', goods)).toMatchObject({ effective: 'quarter', due: '2027-01-31' });
  });

  it('keeps monthly dates for a monthly filer', () => {
    expect(cadence('2026-02', [], { chosen: 'month' })).toMatchObject({
      periodIsFiling: true,
      due: '2026-03-31',
    });
    expect(cadence('2026-Q1', [], { chosen: 'month' }).filings).toHaveLength(3);
  });

  it('gives no filing for a period under KOR', () => {
    expect(cadence('2026-Q1', [], {}, { scheme: 'kor' })).toMatchObject({ filings: [], due: null });
  });
});

describe('evaluateIcpCadence: the yearly permit', () => {
  const permit = { chosen: 'year' as const, vatPeriod: 'year' as const, yearlyPermit: true };

  it('uses the entered permit date when the conditions hold', () => {
    const ok = cadence(
      '2026',
      [],
      { ...permit, yearlyPermitDue: '2027-02-20' },
      { totals: [20_000_000, 1_500_000] },
    );
    expect(ok).toMatchObject({
      effective: 'year',
      periodIsFiling: true,
      due: '2027-02-20',
      dueSource: 'permit',
    });
    expect(ok.yearlyPermit).toMatchObject({ eligible: true, due: '2027-02-20', dateMissing: false });
  });

  it('asks for the date when none was entered, without making one up', () => {
    const blank = cadence('2026', [], permit, { totals: [1_000_000, 100_000] });
    expect(blank.periodIsFiling).toBe(true);
    expect(blank.due).toBeNull();
    expect(blank.yearlyPermit.dateMissing).toBe(true);
    // A date entered for another year isn't moved into this one.
    expect(cadence('2026', [], { ...permit, yearlyPermitDue: '2026-02-20' }).yearlyPermit.dateMissing).toBe(
      true,
    );
  });

  it('gives no yearly date or listing when the conditions fail: per quarter instead', () => {
    const failed = cadence(
      '2026',
      [],
      { ...permit, yearlyPermitDue: '2027-02-20' },
      { totals: [20_000_001, 1_500_001] },
    );
    expect(failed.effective).toBe('quarter');
    expect(failed.yearlyPermit).toMatchObject({ hasPermit: true, eligible: false, turnoverOk: false });
    expect(failed.periodIsFiling).toBe(false);
    expect(failed.due).toBeNull();
    expect(failed.filings.map((f) => f.kind)).toEqual(['quarter', 'quarter', 'quarter', 'quarter']);
  });

  it('covers a whole year or nothing: a permit from July leaves every quarter of that year filed', () => {
    const res = evaluateIcpCadence({
      period: '2026',
      settingsFor: settings(
        {},
        {
          '2026-Q3': { ...permit, yearlyPermitDue: '2027-03-01', yearlyPermitFrom: '2026-07-01' },
          '2026-Q4': { ...permit, yearlyPermitDue: '2027-03-01', yearlyPermitFrom: '2026-07-01' },
        },
      ),
      periodScheme: 'standard',
      goodsByMonth: new Map(),
      yearlyTotalTurnover: 1_000_000,
      yearlyEuSupplies: 100_000,
    });
    expect(res.filings).toEqual([
      { kind: 'quarter', from: '2026-01-01', to: '2026-03-31', due: '2026-04-30' },
      { kind: 'quarter', from: '2026-04-01', to: '2026-06-30', due: '2026-07-31' },
      { kind: 'quarter', from: '2026-07-01', to: '2026-09-30', due: '2026-10-31' },
      { kind: 'quarter', from: '2026-10-01', to: '2026-12-31', due: '2027-01-31' },
    ]);
    expect(res.filings.some((f) => f.kind === 'year')).toBe(false);
  });
});

const supply = (
  n: number,
  over: Partial<IcpSupplyLineInput> & Pick<IcpSupplyLineInput, 'kind' | 'amount' | 'vatId'>,
): IcpSupplyLineInput => ({
  lineId: lid(n),
  entryId: eid(n),
  entryNumber: n,
  entryDate: '2026-01-10',
  icpDate: over.entryDate ?? '2026-01-10',
  datedByInvoice: false,
  counterpartyId: cid(n),
  counterpartyName: `Customer ${n}`,
  corrects: null,
  ...over,
});

const Q1 = { from: '2026-01-01', to: '2026-03-31' };

describe('buildIcpListing', () => {
  it('groups goods and services apart per EU customer VAT id, nets credits within the filing, and matches box 3b', () => {
    const lines = [
      supply(1, { kind: 'goods', amount: 150_000, vatId: 'DE 123 456 789', counterpartyId: cid(1) }),
      supply(2, {
        kind: 'goods',
        amount: -25_000,
        vatId: 'de123456789',
        entryDate: '2026-01-20',
        counterpartyId: cid(1),
      }),
      supply(3, { kind: 'services', amount: 80_000, vatId: 'DE123456789', entryDate: '2026-02-01' }),
      supply(4, { kind: 'goods', amount: 50_000, vatId: 'XI987654321', entryDate: '2026-02-15' }),
      supply(5, { kind: 'services', amount: 10_000, vatId: 'BE0123456789', entryDate: '2026-03-01' }),
      supply(6, { kind: 'services', amount: -10_000, vatId: 'BE0123456789', entryDate: '2026-03-02' }),
    ];
    const res = buildIcpListing(lines, Q1, 255_000, 2550);
    expect(res.issues).toEqual([]);
    expect(res.corrections).toEqual([]);
    expect(res.goods.map((r) => [r.vatId, r.amount, r.lineCount])).toEqual([
      ['DE123456789', 125_000, 2],
      ['XI987654321', 50_000, 1],
    ]);
    expect(res.services.map((r) => [r.vatId, r.amount])).toEqual([['DE123456789', 80_000]]);
    expect(res.box3b).toMatchObject({
      icpTotalBase: 255_000,
      differenceCents: 0,
      timingBase: 0,
      matchesBox3b: true,
    });
  });

  it('lists a credit of an earlier filing’s supply as a correction of that filing; box 3b keeps the signed net', () => {
    const lines = [
      supply(1, { kind: 'goods', amount: 300_000, vatId: 'DE123456789', entryDate: '2026-02-01' }),
      supply(2, {
        kind: 'goods',
        amount: -100_000,
        vatId: 'DE123456789',
        entryDate: '2026-02-10',
        corrects: { from: '2025-10-01', to: '2025-12-31' },
      }),
    ];
    const res = buildIcpListing(lines, Q1, 200_000, 2000);
    expect(res.goods.map((r) => r.amount)).toEqual([300_000]);
    expect(res.corrections).toEqual([
      expect.objectContaining({
        vatId: 'DE123456789',
        amount: -100_000,
        correctsFrom: '2025-10-01',
        correctsTo: '2025-12-31',
      }),
    ]);
    expect(res.box3b).toMatchObject({
      icpTotalBase: 300_000,
      icpCorrectionsBase: -100_000,
      differenceCents: 0,
      matchesBox3b: true,
    });
  });

  it('lists a service supplied on 29 March and invoiced on 2 April in Q1, and shows the timing against box 3b', () => {
    const service = supply(1, {
      kind: 'services',
      amount: 400_000,
      vatId: 'BE0123456789',
      entryDate: '2026-04-02',
      icpDate: '2026-03-29',
    });
    const q1 = buildIcpListing([service], Q1, 0, 0);
    expect(q1.services.map((r) => r.amount)).toEqual([400_000]);
    expect(q1.listedHere.map((l) => l.icpDate)).toEqual(['2026-03-29']);
    expect(q1.box3b).toMatchObject({ timingBase: 400_000, differenceCents: 400_000, matchesBox3b: false });
    const q2 = buildIcpListing([service], { from: '2026-04-01', to: '2026-06-30' }, 400_000, 4000);
    expect(q2.services).toEqual([]);
    expect(q2.listedElsewhere.map((l) => l.entryDate)).toEqual(['2026-04-02']);
    expect(q2.box3b).toMatchObject({ timingBase: -400_000, differenceCents: -400_000 });
  });

  it('counts services dated by their invoice for checking', () => {
    const res = buildIcpListing(
      [supply(1, { kind: 'services', amount: 1_000, vatId: 'BE0123456789', datedByInvoice: true })],
      Q1,
      1_000,
      10,
    );
    expect(res.servicesDatedByInvoice).toBe(1);
  });

  it('collects missing, malformed and XI-service VAT ids as issues, never as reconciled', () => {
    const res = buildIcpListing(
      [
        supply(1, { kind: 'services', amount: 60_000, vatId: null }),
        supply(2, { kind: 'services', amount: 40_000, vatId: 'XI987654321' }),
        supply(3, { kind: 'goods', amount: 10_000, vatId: 'DE12345' }),
      ],
      Q1,
      110_000,
      1100,
    );
    expect(res.issues.map((i) => i.reason)).toEqual([
      'missing_vat_id',
      'xi_service_not_eu',
      'invalid_eu_vat_id',
    ]);
    expect(res.box3b).toMatchObject({
      unassignedBase: 110_000,
      differenceCents: -110_000,
      matchesBox3b: false,
    });
  });

  it('flags overPortalRowLimit when a section exceeds 100 customer rows', () => {
    const lines = Array.from({ length: NL_ICP_PORTAL_MAX_ROWS + 1 }, (_, i) =>
      supply(i + 1, { kind: 'goods', amount: 10_000, vatId: `DE${String(100_000_000 + i)}` }),
    );
    const res = buildIcpListing(
      lines,
      Q1,
      (NL_ICP_PORTAL_MAX_ROWS + 1) * 10_000,
      (NL_ICP_PORTAL_MAX_ROWS + 1) * 100,
    );
    expect(res.overPortalRowLimit).toBe(true);
    expect(res.box3b.matchesBox3b).toBe(true);
  });
});
