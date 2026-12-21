import {
  EnergyContractOutput,
  type EnergyContractVersion,
  EnergyPeriodView,
  EnergyPricesOutput,
  energyPriceHighlights,
} from '@whombat/home-api/v2';
import { ENERGY_PRICE_CALL_EXAMPLES, ENERGY_PRICE_HISTORY_EXAMPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeEnergy } from '../homeBox/fakeEnergy';
import { homeEnergyPeriodView, homeShiftDay } from './energy';
import { homeEnergyContractForm, homeEnergyContractFromForm, homeEnergyContractRows } from './energyContract';
import {
  homeEnergyPriceDay,
  homeEnergyPricesSpoken,
  homeEnergyPricesView,
  homeEnergyPricesWords,
} from './energyPrices';

const october = EnergyPricesOutput.parse(ENERGY_PRICE_CALL_EXAMPLES['energy.prices'].output);
const now = Date.parse(october.asOf);
const day = '2026-10-25';
const set = ENERGY_PRICE_CALL_EXAMPLES['energy.contract.set'].input;
const settings = EnergyContractOutput.parse(ENERGY_PRICE_CALL_EXAMPLES['energy.contract.set'].output);

function demo(at: string, prices: 'contract' | 'market' | 'off' = 'contract') {
  const box = createFakeHomeEnergy({ now: () => new Date(at), prices });
  const answer = (call: string, input: Record<string, unknown> = {}) => {
    const reply = box.answer(call, input);
    if (!reply?.ok) throw new Error(call);
    return reply.output;
  };
  return {
    box,
    answer,
    read: (date?: string) => EnergyPricesOutput.parse(answer('energy.prices', date ? { day: date } : {})),
    period: (date: string) =>
      EnergyPeriodView.parse((box.energy({}, { period: 'day', day: date }) as { period: unknown }).period),
  };
}

describe('electricity prices in the Netherlands', () => {
  it('only asks a Home that speaks 2.48 or later', () => {
    expect(homeEnergyPricesSpoken(null)).toBe(false);
    expect(homeEnergyPricesSpoken({ major: 2, minor: 47 })).toBe(false);
    expect(homeEnergyPricesSpoken({ major: 2, minor: 48 })).toBe(true);
    expect(homeEnergyPricesSpoken({ major: 3, minor: 48 })).toBe(false);
  });

  it('keeps the two 02:00 readings distinct, including selectable gaps and negative rates', () => {
    const view = homeEnergyPricesView(october, { now: now + 60_001, day, locale: 'nl' });
    expect(view.quarters).toHaveLength(100);
    expect(view.quarters[8]?.time).toBe('02:00 (UTC+2)');
    expect(view.quarters[12]?.time).toBe('02:00 (UTC+1)');
    expect(view.current?.start).toBe(view.quarters[8]?.start);
    expect(view.next?.start).toBe(view.quarters[9]?.start);
    expect(view.selectedIndex).toBe(8);
    expect(view.remainingMinutes).toBe(14);
    expect(view.chart.min).toBe(-0.2);
    expect(view.chart.series[0]?.values[11]).toBe(-0.19);
    expect(view.chart.ticks).toContain(0);
    expect(view.chart.formatValue(-0.19)).toBe('−€0,1900');
    expect(view.chart.series.map((s) => s.key)).toEqual(['market', 'import', 'export']);
    expect(view.chart.series[0]?.values[12]).toBeNull();
    expect(view.selected?.rates.map((r) => r.text)).toEqual(['−€0,1300', '−€0,0605', '−€0,1650']);
    const w = homeEnergyPricesWords('nl');
    expect(view.selected?.notes).toEqual([w.negativeMarket, w.negativeImport, w.negativeExport]);
    expect(view.fetched).toContain('15:02');
    expect(view.asOf).toContain('UTC+2');
    expect(view.source.attribution).toBe('SMARD via Energy-Charts');
    expect(view.source.license).toBe('CC BY 4.0');
    expect(view.statusText).toContain('100');
    const gap = homeEnergyPricesView(october, {
      now: now + 3_600_000,
      day,
      selectedStart: view.quarters[12]?.start,
    });
    expect(gap.selected?.available).toBe(false);
    expect(gap.current).toBeNull();
    expect(gap.remaining).toBeNull();
    expect(gap.next).toBeNull();
  });

  it('shows the 23-hour historical date without using it for now, next or future windows', () => {
    const history = EnergyPricesOutput.parse(ENERGY_PRICE_HISTORY_EXAMPLE.output);
    const v = homeEnergyPricesView(october, { now, day: '2026-03-29', history });
    expect(v.quarters).toHaveLength(92);
    expect(v.quarters[7]?.range).toBe('01:45–03:00');
    expect(v.chart.series.map((s) => s.key)).toEqual(['market']);
    expect(v.selected?.rates[1]?.value).toBeNull();
    expect(v.current?.start).toBe(october.current?.start);
    expect(v.windows.map((win) => win.hours)).toEqual([1]);
    expect(v.windows[0]?.range).toContain('UTC+1');
    expect(homeEnergyPricesView(october, { now: now + 1, day }).windows).toHaveLength(0);
  });

  it('keeps market data for an incomplete settlement hour and leaves the gap out of every window', () => {
    const days = october.days.map((d) => ({
      ...d,
      intervals: d.intervals
        .filter((_, i) => i !== 1)
        .map((p) => ({
          ...p,
          importPerKwh: null,
          exportPerKwh: null,
        })),
    }));
    const live = EnergyPricesOutput.parse({ ...october, days, ...energyPriceHighlights(october.asOf, days) });
    const v = homeEnergyPricesView(live, { now, day });
    expect(v.current?.rates.map((r) => r.value)).toEqual([-0.13, null, null]);
    expect(v.current?.notes).toContain(homeEnergyPricesWords().incompleteHour);
    expect(v.next).toBeNull();
    expect(v.windows).toEqual([]);
  });

  it('still shows a known buy price when the export bonus cannot be established', () => {
    const days = october.days.map((d) => ({
      ...d,
      ...(d.settlement ? { conditionalExport: true as const } : {}),
      intervals: d.intervals.map((p) => ({ ...p, exportPerKwh: null })),
    }));
    const live = EnergyPricesOutput.parse({ ...october, days, ...energyPriceHighlights(october.asOf, days) });
    const v = homeEnergyPricesView(live, { now, day, locale: 'nl' });
    expect(v.current?.rates.map((r) => r.value)).toEqual([-0.13, -0.0605, null]);
    expect(v.selected?.notes).toContain(homeEnergyPricesWords('nl').unknownExport);
    expect(v.chart.series.map((s) => s.key)).toEqual(['market', 'import']);
    expect(v.windows).toHaveLength(1);
  });

  it('labels both dates when a cheapest window crosses midnight and uses the earliest tie', () => {
    const live = demo('2026-12-10T22:30:00Z').read();
    const days = live.days.map((d) => ({
      ...d,
      intervals: d.intervals.map((p) => ({ ...p, importPerKwh: 0.1 })),
    }));
    const prices = EnergyPricesOutput.parse({ ...live, days, ...energyPriceHighlights(live.asOf, days) });
    const v = homeEnergyPricesView(prices, { now: Date.parse(live.asOf), day: '2026-12-10' });
    expect(v.windows.map((w) => w.range)).toEqual([
      'Today 23:30–Tomorrow 00:30',
      'Today 23:30–Tomorrow 01:30',
      'Today 23:30–Tomorrow 03:30',
    ]);
  });

  it('never rolls a missing, pending or expired quarter into the next day', () => {
    const tomorrow = homeShiftDay(day, 1);
    const midnight = Date.parse('2026-10-25T23:00:00Z');
    expect(homeEnergyPriceDay(midnight)).toBe(tomorrow);
    expect(homeEnergyPricesView(october, { now, day: tomorrow }).status).toBe('unpublished');
    const v = homeEnergyPricesView(october, { now: midnight, day: tomorrow });
    expect(v.status).toBe('missing');
    expect(v.current).toBeNull();
    expect(v.windows).toEqual([]);
  });

  it('shows only future contiguous windows with contract prices, including across midnight', () => {
    const time = '2026-12-10T22:44:00Z';
    const at = Date.parse(time);
    const live = demo(time).read();
    const view = homeEnergyPricesView(live, { now: at, day: '2026-12-10' });
    expect(view.windows.map((win) => win.hours)).toEqual([1, 2, 4]);
    expect(view.windows.map((win) => win.start)).toEqual(live.cheapest.map((win) => win.start));
    const nextDay = homeEnergyPricesView(live, { now: at + 16 * 60_000, day: '2026-12-11' });
    expect(nextDay.current?.time).toBe('00:00');
    expect(nextDay.currentIndex).toBe(0);
    expect(nextDay.current?.start).toBe(live.days[1]?.intervals[0]?.start);
    const market = demo(time, 'market').read();
    expect(homeEnergyPricesView(market, { now: at, day: '2026-12-10' }).windows).toEqual([]);
  });
});

describe('the contract editor', () => {
  it('sends switches alone, including turning both off without deleting any version', () => {
    const form = homeEnergyContractForm(settings, day);
    expect(homeEnergyContractFromForm({ ...form, enabled: false }, settings.versions)).toEqual({
      ok: true,
      input: { enabled: false, useForControl: false },
    });
    expect(homeEnergyContractFromForm({ ...form, enabled: false, useForControl: true }, [])).toMatchObject({
      ok: false,
      field: 'useForControl',
    });
  });

  it('preserves decimals and accepts Dutch signed adjustments, quarter settlement and VAT on export', () => {
    const form = homeEnergyContractForm(settings, day, 'set', 'nl');
    expect(form.importMarkupPerKwh).toBe('0,01');
    const edited = {
      ...form,
      supplier: '  Linden  ',
      energyTaxPerKwh: '0,1234567',
      settlement: 'quarter' as const,
      importMarkupPerKwh: '−0,003',
      exportMarketFactor: '0',
      exportMarkupPerKwh: ',08',
      exportFeePerKwh: '0.01',
      exportVat: 'apply' as const,
    };
    const check = homeEnergyContractFromForm(edited, settings.versions, 'nl');
    expect(check).toMatchObject({
      ok: true,
      input: {
        enabled: true,
        useForControl: false,
        version: {
          effectiveFrom: day,
          contract: {
            supplier: 'Linden',
            settlement: 'quarter',
            energyTaxPerKwh: 0.1234567,
            importMarkupPerKwh: -0.003,
            exportMarketFactor: 0,
            exportMarkupPerKwh: 0.08,
            exportFeePerKwh: 0.01,
            exportVat: 'apply',
          },
        },
      },
    });
    if (!check.ok || !check.input.version) throw new Error('contract expected');
    expect(
      homeEnergyContractForm({ ...settings, versions: [check.input.version] }, day, 'set', 'nl')
        .energyTaxPerKwh,
    ).toBe('0,1234567');
  });

  it.each([
    ['supplier', ' '],
    ['supplier', 'a'.repeat(81)],
    ['effectiveFrom', '2026-02-29'],
    ['importMarkupPerKwh', '−100,01'],
    ['energyTaxPerKwh', '-0.01'],
    ['exportMarketFactor', '10.001'],
    ['exportMarkupPerKwh', '1,2.3'],
    ['exportFeePerKwh', '-1'],
    ['vatPercent', '101'],
    ['importMarkupPerKwh', '1e-2'],
    ['vatPercent', ''],
    ['exportFeePerKwh', '1 2'],
  ])('refuses %s outside its bounds or format (%s)', (field, text) => {
    const form = homeEnergyContractForm(settings, day, 'set');
    expect(homeEnergyContractFromForm({ ...form, [field]: text }, [])).toMatchObject({ ok: false, field });
  });

  it('ends pricing on a date, allows replacement at capacity and marks only the effective version', () => {
    const versions = Array.from({ length: 64 }, (_, i) => ({
      effectiveFrom: homeShiftDay(day, -i),
      contract: null,
    })).reverse();
    const end = homeEnergyContractForm(settings, day, 'end');
    expect(homeEnergyContractFromForm(end, versions)).toMatchObject({
      ok: true,
      input: { version: { effectiveFrom: day, contract: null } },
    });
    expect(
      homeEnergyContractFromForm({ ...end, effectiveFrom: homeShiftDay(day, 1) }, versions),
    ).toMatchObject({
      ok: false,
      field: 'effectiveFrom',
    });
    const dates = [
      ...settings.versions,
      { effectiveFrom: day, contract: null },
      { ...set.version, effectiveFrom: '2027-01-01' },
    ];
    expect(homeEnergyContractRows({ ...settings, versions: dates }, day).map((v) => v.active)).toEqual([
      false,
      true,
      false,
    ]);
  });
});

describe('the made-up Home keeps to Home API 2.48', () => {
  it('starts fresh with no downloads, supports a market-only feed and separates control from display', () => {
    const d = demo('2026-12-10T09:00:00Z', 'off');
    expect(d.read().days.map((v) => v.status)).toEqual(['disabled', 'disabled']);
    expect(EnergyContractOutput.parse(d.answer('energy.contract')).versions).toEqual([]);
    d.answer('energy.contract.set', { enabled: true, useForControl: false });
    expect(d.read().days.map((v) => v.status)).toEqual(['complete', 'unpublished']);
    expect(d.read().current?.importPerKwh).toBeNull();
    expect(d.box.answer('energy.contract.set', { enabled: false, useForControl: true })).toMatchObject({
      ok: false,
    });
    expect(d.read('2026-03-29').days[0]?.intervals).toHaveLength(92);
  });

  it('settles the two autumn hours independently, then uses a new version and keeps the fixed tariff', () => {
    const d = demo('2026-10-25T14:00:00Z', 'off');
    const original = d.answer('energy.tariff');
    const fixed = d.period(day);
    d.answer('energy.contract.set', set);
    const repeated = d.read().days[0]?.intervals;
    expect(repeated).toHaveLength(100);
    expect(repeated?.[8]?.importPerKwh).toBe(repeated?.[11]?.importPerKwh);
    expect(repeated?.[8]?.importPerKwh).not.toBe(repeated?.[12]?.importPerKwh);
    const first = d.period(day);
    expect(first.totals.cost).not.toBe(fixed.totals.cost);
    const v = homeEnergyPeriodView({ period: first }, day, { locale: 'nl' });
    expect(v?.barCost(1)).toMatch(/€\d+,\d{2}/);
    expect(v?.barCost(24)).toBeNull();
    const version: EnergyContractVersion = {
      effectiveFrom: day,
      contract: {
        ...set.version.contract,
        settlement: 'quarter',
        exportMarketFactor: 0,
        exportMarkupPerKwh: 0.1,
        exportVat: 'apply',
      },
    };
    d.answer('energy.contract.set', { ...set, version });
    const p = d.read().days[0]?.intervals[8];
    expect(p?.importPerKwh).toBeCloseTo(((p?.marketPerKwh ?? 0) + 0.11) * 1.21);
    expect(p?.exportPerKwh).toBeCloseTo(0.09 * 1.21);
    expect(d.read('2026-10-24').days[0]?.settlement).toBe('hour');
    d.answer('energy.contract.set', { ...set, version: { effectiveFrom: day, contract: null } });
    expect(d.period(day).totals.cost).toBe(fixed.totals.cost);
    expect(d.answer('energy.tariff')).toEqual(original);
    const saved = EnergyContractOutput.parse(
      d.answer('energy.contract.set', { enabled: false, useForControl: false }),
    );
    expect(saved.versions.map((v) => v.effectiveFrom)).toEqual(['2026-10-01', day]);
  });

  it('refuses a 65th date without trimming history or changing the switches', () => {
    const d = demo(october.asOf, 'off');
    for (let i = 0; i < 64; i++)
      d.answer('energy.contract.set', {
        ...set,
        version: { ...set.version, effectiveFrom: homeShiftDay(day, -i) },
      });
    const full = d.answer('energy.contract');
    const result = d.box.answer('energy.contract.set', {
      enabled: false,
      useForControl: false,
      version: { effectiveFrom: homeShiftDay(day, 1), contract: null },
    });
    expect(result).toEqual({ ok: false, error: { code: 'invalid_input', paths: ['version.effectiveFrom'] } });
    expect(d.answer('energy.contract')).toEqual(full);
  });

  it('keeps a missing rate unknown in the period cost tile', () => {
    const d = demo(october.asOf, 'off');
    d.answer('energy.tariff.set', { tariff: null });
    const period = d.period(day);
    expect(period.totals.cost).toBeNull();
    expect(homeEnergyPeriodView({ period }, day)?.tiles.at(-1)?.figure.value).toBe('—');
  });
});
