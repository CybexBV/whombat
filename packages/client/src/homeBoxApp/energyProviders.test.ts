import {
  type EnergyProviderPlan,
  type EnergyProvidersInput,
  EnergyProvidersOutput,
  energyProviderPage,
  HOME_ENERGY_PROVIDERS_MINOR,
} from '@whombat/home-api/v2';
import { ENERGY_PROVIDER_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAppApi } from './api';
import { homeEnergyContractRows } from './energyContract';
import { homeEnergyProviderCheck, homeEnergyProviderDraft } from './energyProviderForm';
import {
  type HomeEnergyProviderList,
  homeEnergyProviderListView,
  homeEnergyProvidersSpoken,
  homeEnergySavedPlan,
  readHomeEnergyProviders,
} from './energyProviders';
import { homeEnergyProviderView } from './energyProviderView';

const example = EnergyProvidersOutput.parse(ENERGY_PROVIDER_CALL_EXAMPLES['energy.providers'].output);
const { day, taxes } = example;
const plan = ENERGY_PROVIDER_CALL_EXAMPLES['energy.provider.set'].input.selection.plan;
const list: HomeEnergyProviderList = { ...example, selection: null, appliedTax: null };
const plans = Array.from({ length: 25 }, (_, i) => ({ ...plan, id: `offer-${i}` }));
const page = (after?: EnergyProvidersInput['after'], revision = 3) => ({
  ...list,
  revision,
  ...energyProviderPage({ plans, taxes }, revision, after),
});

function draft(change: Partial<EnergyProviderPlan> = {}, date = day) {
  const values = homeEnergyProviderDraft(
    { ...list, day: date, plans: [{ ...plan, ...change }] },
    plan.id,
    'nl',
  );
  if (!values) throw new Error('Test plan does not cover date');
  return values;
}

describe('the private supplier list', () => {
  it('dates the original offer separately from the review and credits the price dataset', () => {
    const feeSource = 'https://github.com/zhinees/energieprijzen-nl';
    const feeLicense = 'https://creativecommons.org/licenses/by/4.0/';
    const view = homeEnergyProviderView(
      draft({ offerDate: '2026-09-29', feeSource, feeLicense }),
      false,
      'nl',
    );
    expect(view.notes[0]).toContain('29 sep');
    expect(view.sources.map((s) => s.url)).toEqual([plan.source, taxes[0]?.source, feeSource, feeLicense]);
  });

  it('only asks a Home that supports supplier selection', () => {
    expect(homeEnergyProvidersSpoken({ major: 2, minor: 48 })).toBe(false);
    expect(homeEnergyProvidersSpoken({ major: 2, minor: 49 })).toBe(false);
    expect(homeEnergyProvidersSpoken({ major: 2, minor: HOME_ENERGY_PROVIDERS_MINOR })).toBe(true);
    expect(homeEnergyProvidersSpoken({ major: 3, minor: HOME_ENERGY_PROVIDERS_MINOR })).toBe(false);
  });

  it('requests the same date throughout and discards every page when the revision changes', async () => {
    const call = vi.fn(async (_: string, input: EnergyProvidersInput) => {
      if (call.mock.calls.length === 1) return page();
      return page(input.after && { ...input.after, revision: 4 }, 4);
    });
    const output = await readHomeEnergyProviders({ call: call as HomeAppApi['call'] }, day);
    expect(output.revision).toBe(4);
    expect(output.plans).toEqual(plans);
    expect(call.mock.calls.map(([, input]) => input)).toEqual([
      { day },
      { day, after: { revision: 3, offset: 24 } },
      { day },
      { day, after: { revision: 4, offset: 24 } },
    ]);
  });

  it('rejects repeated ids, cursors, mismatched days and changes during the second attempt', async () => {
    for (const bad of [
      { ...page(), day: '2026-12-20' },
      { ...page(), next: { revision: 3, offset: 48 } },
      { ...page(), next: null, plans: [plans[0]] },
      { ...page(), next: null, status: 'ready', plans: [plans[24]] },
    ]) {
      const call = vi.fn(async (_: string, input: EnergyProvidersInput) => (input.after ? bad : page()));
      await expect(readHomeEnergyProviders({ call: call as HomeAppApi['call'] }, day)).rejects.toThrow();
      expect(call.mock.calls.length).toBeLessThanOrEqual(4);
    }
  });

  it('searches both names locally and respects inclusive dates, gaps and missing tax periods', () => {
    const dated = { ...plan, supplier: 'Línden Power', from: day, until: day };
    const catalogue = { ...list, plans: [dated] };
    expect(homeEnergyProviderListView(catalogue, 'dynam LINDEN').results[0]?.id).toBe(plan.id);
    expect(homeEnergyProviderListView(catalogue, 'gas').results).toEqual([]);
    expect(homeEnergyProviderDraft({ ...catalogue, day: '2026-12-22' }, plan.id)).toBeNull();
    expect(homeEnergyProviderDraft({ ...list, day: '2028-01-01' }, plan.id)).toBeNull();
  });

  it('keeps independently verified taxes when Home has no supplier list', async () => {
    const call = vi.fn(async () => ({ ...example, revision: null, fetchedAt: null, plans: [] }));
    const answer = await readHomeEnergyProviders({ call: call as HomeAppApi['call'] }, day);
    const view = homeEnergyProviderListView(answer, '');
    expect(view.empty).toBeTruthy();
    expect(view.results).toEqual([]);
    expect(view.current).toContain(plan.supplier);
    expect(view.tax).toEqual(taxes[0]);
    expect(homeEnergyProviderDraft(answer, plan.id)).toBeNull();
  });

  it('distinguishes confirmed, expired, unknown and ended entries without reusing stale terms', () => {
    const versions = [
      { effectiveFrom: '2026-01-01', contract: null },
      { effectiveFrom: day, contract: null },
    ];
    const settings = { enabled: false, useForControl: false, versions };
    const rows = homeEnergyContractRows(settings, day, 'en', example);
    expect(rows[0]?.provider).toBe(true);
    expect(rows[1]).toMatchObject({ active: true, provider: true });
    expect(rows[1]?.label).toContain(plan.supplier);
    const expired = { ...example, day: '2027-01-01', appliedTax: null };
    expect(homeEnergyContractRows(settings, expired.day, 'en', expired)[1]?.active).toBe(false);
    expect(homeEnergyContractRows(settings, day, 'en', list)[1]?.provider).toBe(false);
    expect(homeEnergyContractRows(settings, day)[0]?.provider).toBe(false);
    expect(homeEnergySavedPlan({ ...example, revision: 4 })).toBeNull();
    expect(homeEnergyProviderDraft(example, plan.id)?.form.exportFeePerKwh).toBe('0.005');
  });
});

describe('reviewing a dated contract', () => {
  it('uses the quoted VAT basis once and shows the example, sources and household tax band in Dutch', () => {
    const d = draft();
    expect(homeEnergyProviderCheck(d)).toMatchObject({ ok: false, key: 'settlement' });
    d.form.settlement = 'hour';
    const view = homeEnergyProviderView(d, false, 'nl');
    expect(view.selection).toMatchObject({ plan, autoTax: false, settlement: 'hour', revision: 3 });
    expect(view.selection?.overrides).toBeUndefined();
    expect(view.details[0]?.value).toContain('€0,0121/kWh inclusief btw');
    expect(view.sources.map((s) => s.url)).toEqual([plan.source, taxes[0]?.source]);
    expect(view.sources[0]?.detail).toContain('20 dec');
    expect(view.notes[0]).toContain('10.000');
    expect(view.preview?.rows.map((r) => r.value)).toEqual(['€0,1000', '€0,2541', '€0,0900']);
    expect(view.fields.map((f) => f.key)).toEqual(['settlement', 'autoTax']);
  });

  it('edits individual before-VAT components without rounding or carrying tax overrides into auto tax', () => {
    const d = draft({ settlement: 'quarter' });
    Object.assign(d.form, {
      customImport: true,
      importMarkupPerKwh: '0,0197654321',
      vatPercent: '9',
      energyTaxPerKwh: '0.11',
      exportMarkupPerKwh: '−0,1',
      exportVat: 'apply',
    });
    const view = homeEnergyProviderView(d, true, 'nl');
    expect(view.selection?.overrides).toEqual({
      importMarkupPerKwh: 0.0197654321,
      vatPercent: 9,
      energyTaxPerKwh: 0.11,
      exportMarkupPerKwh: -0.1,
      exportVat: 'apply',
    });
    expect(view.preview?.rows[2]?.value).toBe('−€0,0109');
    d.form.autoTax = true;
    const auto = homeEnergyProviderView(d, true);
    expect(auto.selection?.overrides).toEqual({
      importMarkupPerKwh: 0.0197654321,
      exportMarkupPerKwh: -0.1,
      exportVat: 'apply',
    });
    expect(auto.fields.some((f) => f.key === 'vatPercent')).toBe(false);
  });

  it('requires every unknown amount and VAT decision, with an explicit zero-export alternative', () => {
    const d = draft({
      settlement: 'hour',
      importFee: null,
      exportRule: 'manual',
      exportMarketFactor: null,
      exportFee: null,
      exportMarkup: null,
      exportVat: null,
    });
    expect(d.form.importMarkupPerKwh).toBe('');
    expect(d.form.exportMarketFactor).toBe('');
    expect(homeEnergyProviderView(d, false).preview).toBeNull();
    d.form.exportMode = 'enter';
    d.form.importMarkupPerKwh = '0.02';
    expect(homeEnergyProviderCheck(d)).toMatchObject({ ok: false, key: 'exportVat' });
    d.form.exportVat = 'none';
    expect(homeEnergyProviderCheck(d)).toMatchObject({ ok: false, key: 'exportMarketFactor' });
    Object.assign(d.form, { exportMarketFactor: '1', exportFeePerKwh: '0', exportMarkupPerKwh: '0.005' });
    expect(homeEnergyProviderView(d, false).selection?.overrides).toMatchObject({
      exportMarketFactor: 1,
      exportMarkupPerKwh: 0.005,
    });
    d.form.exportMode = 'zero';
    expect(homeEnergyProviderView(d, false).selection?.overrides).toEqual({
      importMarkupPerKwh: 0.02,
      exportMarketFactor: 0,
      exportMarkupPerKwh: 0,
      exportFeePerKwh: 0,
      exportVat: 'none',
    });
    for (const bad of ['', ' ', '1,2.3', '1e-2', '101']) {
      d.form.importMarkupPerKwh = bad;
      expect(homeEnergyProviderCheck(d)).toMatchObject({ ok: false, key: 'importMarkupPerKwh' });
    }
  });

  it('keeps the Zonneplan bonus conditional, resets on New Year and changes the night example in 2027', () => {
    const offer = {
      supplier: 'Zonneplan',
      settlement: 'quarter',
      exportRule: 'zonneplan',
      importFee: 0.0165,
      importVatIncluded: false,
    } as const;
    const d = draft(offer);
    expect(homeEnergyProviderCheck(d)).toMatchObject({ ok: false, key: 'solar' });
    d.form.solar = 'yes';
    d.form.battery = 'no';
    const unknown = homeEnergyProviderView(d, true);
    expect(unknown.selection?.zonneplan?.exportedKwhBeforeStart).toBeNull();
    expect(unknown.preview?.rows.map((r) => r.value).slice(2)).toEqual(['€0.1165']);
    expect(unknown.fields.some((f) => f.key === 'exportVat')).toBe(false);
    d.form.exportedKwhBeforeStart = '7499';
    expect(homeEnergyProviderView(d, false).preview?.rows[3]?.value).toBe('€0.12815');
    d.form.exportedKwhBeforeStart = '7500';
    expect(homeEnergyProviderView(d, false).preview?.rows).toHaveLength(3);
    const january = draft(offer, '2027-01-01');
    january.form.solar = 'yes';
    january.form.battery = 'yes';
    const view = homeEnergyProviderView(january, false);
    expect(view.selection?.tax.from).toBe('2027-01-01');
    expect(view.selection?.zonneplan?.exportedKwhBeforeStart).toBe(0);
    expect(view.preview?.rows.map((r) => r.value).slice(2)).toEqual(['€0.1000']);
  });
});
