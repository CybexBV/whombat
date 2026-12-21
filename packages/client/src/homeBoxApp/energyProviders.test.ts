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
import { homeEnergyContractRows, homeEnergyNextPlan } from './energyContract';
import { homeEnergyProviderCheck, homeEnergyProviderDraft } from './energyProviderForm';
import {
  type HomeEnergyProviderList,
  homeEnergyProviderListView,
  homeEnergyProvidersSpoken,
  homeEnergyProviderWords,
  homeEnergySavedPlan,
  readHomeEnergyProviders,
} from './energyProviders';
import { homeEnergyProviderView } from './energyProviderView';

const example = EnergyProvidersOutput.parse(ENERGY_PROVIDER_CALL_EXAMPLES['energy.providers'].output);
const { day, taxes } = example;
const saved = ENERGY_PROVIDER_CALL_EXAMPLES['energy.provider.set'].input.selection;
const plan = saved.plan;
const calculator = {
  feeSource: 'https://github.com/zhinees/energieprijzen-nl',
  feeLicense: 'https://creativecommons.org/licenses/by/4.0/',
  offerDate: '2026-09-29',
} as const;
const solarPlan = {
  supplier: 'Zonneplan',
  settlement: 'quarter',
  exportRule: 'zonneplan',
  importFee: 0.0165,
  importVatIncluded: false,
} as const;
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
    const view = homeEnergyProviderView(draft(calculator), false, 'nl');
    expect(view.notes[0]).toContain('29 sep');
    expect(view.sources.map((s) => s.url)).toEqual([
      plan.source,
      taxes[0]?.source,
      taxes[1]?.source,
      calculator.feeSource,
      calculator.feeLicense,
    ]);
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
    expect(
      homeEnergySavedPlan({ ...example, revision: 4, plans: [{ ...plan, importFee: 0.02 }] }),
    ).toBeNull();
    expect(homeEnergyProviderDraft(example, plan.id)?.form.exportFeePerKwh).toBe('0.005');
  });

  it('restores unchanged records across a new download but reviews them at the new revision', () => {
    const updated = { ...example, revision: 4, selection: { ...saved, autoTax: true } };
    expect(homeEnergySavedPlan(updated)).toEqual(updated.selection);
    const d = homeEnergyProviderDraft(updated, plan.id, 'nl');
    if (!d) throw new Error('Missing saved plan');
    expect(d.form).toMatchObject({ autoTax: true, settlement: 'hour', exportFeePerKwh: '0,005' });
    expect(homeEnergyProviderView(d, false).selection).toEqual({ ...updated.selection, revision: 4 });
    expect(updated.selection.revision).toBe(3);
    expect(homeEnergySavedPlan({ ...updated, day: '2026-12-22' })).toBeNull();
  });

  it('warns about a changed or withdrawn offer after the start day without replacing saved terms', () => {
    const later = { ...example, day: '2026-12-22', revision: 4 };
    const notice = homeEnergyProviderWords('en').oldPlan;
    for (const plans of [[], [{ ...plan, until: day }], [{ ...plan, importFee: 0.03 }]]) {
      expect(homeEnergyProviderListView({ ...later, plans }, '', 'en').current).toContain(notice);
    }
    const refreshed = [{ ...plan, checked: later.day }];
    expect(homeEnergyProviderListView({ ...later, plans: refreshed }, '', 'en').current).not.toContain(
      notice,
    );
    expect(
      homeEnergyProviderListView({ ...later, revision: null, plans: [] }, '', 'en').current,
    ).not.toContain(notice);
    expect(homeEnergyProviderListView({ ...example, plans: refreshed }, '', 'en').current).not.toContain(
      notice,
    );
    expect(later.selection).toEqual(saved);
  });

  it('flags rate and VAT corrections in the pinned period even after the start day', () => {
    for (const edit of [{ energyTaxPerKwh: 0.101 }, { vatPercent: 20 }]) {
      const corrected = { ...example, taxes: [{ ...saved.tax, ...edit }], revision: 4 };
      expect(homeEnergySavedPlan(corrected)).toBeNull();
      const later = EnergyProvidersOutput.parse({ ...corrected, day: '2026-12-22' });
      expect(homeEnergyProviderListView(later, '').current).toContain('unchanged');
      expect(homeEnergyProviderListView(later, '', 'nl').current).toContain('gelijk gebleven');
      expect(later.appliedTax).toEqual(saved.tax);
    }
    expect(homeEnergyProviderListView({ ...example, revision: 4 }, '').current).not.toContain('unchanged');
  });

  it('only offers a next date with a matching supplier, tax coverage and no intervening change', () => {
    const selection = { ...saved, plan: { ...plan, until: '2026-12-31' } };
    const january = { ...plan, id: 'later', from: '2027-01-01' };
    const catalog = { ...example, selection, plans: [selection.plan, january] };
    const settings = {
      enabled: true,
      useForControl: true,
      versions: [{ effectiveFrom: day, contract: null }],
    };
    expect(homeEnergyNextPlan(settings, catalog, day)).toMatchObject({
      date: january.from,
      supplier: plan.supplier,
    });
    expect(homeEnergyNextPlan(settings, catalog, '2026-11-01')).toBeNull();
    expect(homeEnergyNextPlan(settings, { ...catalog, taxes: [saved.tax] }, day)).toBeNull();
    expect(
      homeEnergyNextPlan(settings, { ...catalog, plans: [{ ...january, supplier: 'New Power' }] }, day),
    ).toBeNull();
    for (const effectiveFrom of ['2026-12-29', january.from]) {
      const taken = { ...settings, versions: [...settings.versions, { effectiveFrom, contract: null }] };
      expect(homeEnergyNextPlan(taken, catalog, day)).toBeNull();
    }
  });

  it('offers the first day of a consecutive tax period only when a continuing plan needs consent', () => {
    const settings = {
      enabled: false,
      useForControl: false,
      versions: [{ effectiveFrom: day, contract: null }],
    };
    const next = (changes: Partial<HomeEnergyProviderList> = {}, today = day) =>
      homeEnergyNextPlan(settings, { ...example, ...changes }, today, 'nl');
    const january = '2027-01-01';
    expect(next()?.label).toContain('1 jan 2027');
    expect(next({}, '2026-11-29')).toBeNull();
    expect(next({}, '2026-11-30')?.date).toBe(january);
    expect(next({}, january)?.date).toBe(january);
    expect(next({}, '2027-01-02')).toBeNull();
    expect(next({ selection: { ...saved, autoTax: true } })).toBeNull();
    expect(next({ plans: [{ ...plan, until: saved.tax.until }] })).toBeNull();
    expect(next({ taxes: [saved.tax] })).toBeNull();
    expect(next({ taxes: [saved.tax, { ...saved.tax, from: '2027-01-02', until: null }] })).toBeNull();
    expect(next({ taxes: [{ ...saved.tax, vatPercent: 19, until: null }] })).toBeNull();

    // A later publication can close an originally open tax period, even without the old row.
    const selection = { ...saved, tax: { ...saved.tax, until: null } };
    expect(next({ selection })?.date).toBe(january);
    expect(next({ selection, taxes: taxes.slice(1) })?.date).toBe(january);
    expect(next({ selection, taxes: [{ ...saved.tax, until: '2026-12-30' }, ...taxes.slice(1)] })).toBeNull();
    expect(next({ selection, taxes: [{ ...saved.tax, from: day, until: null }] })).toBeNull();
  });

  it('prefers the earlier tax review but keeps the plan review if only that date has an offer', () => {
    const settings = {
      enabled: false,
      useForControl: false,
      versions: [{ effectiveFrom: day, contract: null }],
    };
    const selection = { ...saved, plan: { ...plan, until: '2027-01-10' } };
    const later = { ...plan, id: 'later', from: '2027-01-11' };
    const catalog = { ...example, selection, plans: [selection.plan, later] };
    expect(homeEnergyNextPlan(settings, catalog, day)?.date).toBe('2027-01-01');
    expect(homeEnergyNextPlan(settings, { ...catalog, plans: [later] }, day)?.date).toBe(later.from);
    const automatic = { ...catalog, selection: { ...selection, autoTax: true } };
    expect(homeEnergyNextPlan(settings, automatic, day)?.date).toBe(later.from);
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
    expect(view.sources.map((s) => s.url)).toEqual([plan.source, taxes[0]?.source, taxes[1]?.source]);
    expect(view.sources[0]?.detail).toContain('20 dec');
    expect(view.notes[0]).toContain('10.000');
    expect(view.preview?.rows.map((r) => r.value)).toEqual(['€0,1000', '€0,2541', '€0,0900']);
    expect(view.fields.map((f) => f.key)).toEqual(['settlement', 'autoTax']);
  });

  it('shows the end at the switch and at confirmation, with the next published rates and source', () => {
    const d = draft({ settlement: 'hour' });
    const next = {
      ...saved.tax,
      from: '2027-01-01',
      until: '2027-12-31',
      energyTaxPerKwh: 0.0987654321,
      vatPercent: 19,
      source: 'https://taxes.example/next',
    };
    d.taxes = [saved.tax, next];
    const fixed = homeEnergyProviderView(d, false, 'nl');
    expect(fixed.selection?.autoTax).toBe(false);
    expect(fixed.fields.find((f) => f.key === 'autoTax')?.note).toContain('31 dec 2026');
    expect(fixed.summary).toContain('31 dec 2026');
    expect(fixed.summary).toContain('1 jan 2027');
    const nextRate = fixed.details.find((r) => r.label.includes('1 jan 2027'));
    expect(nextRate?.label).toContain('31 dec 2027');
    expect(nextRate?.value).toContain('€0,0987654321');
    expect(nextRate?.value).toContain('19% btw');
    expect(fixed.sources.find((s) => s.url === next.source)?.detail).toContain('31 dec 2027');
    expect(homeEnergyProviderView(d, false, 'nl', true).sources.some((s) => s.url === next.source)).toBe(
      false,
    );
    d.form.autoTax = true;
    const automatic = homeEnergyProviderView(d, false);
    expect(automatic.summary).toContain('31 Dec 2027');
    expect(automatic.fields.find((f) => f.key === 'autoTax')?.note).toContain('31 Dec 2027');
    expect(automatic.selection).toEqual({ ...fixed.selection, autoTax: true });
    expect(homeEnergyProviderView(d, false, 'en', true).sources.some((s) => s.url === next.source)).toBe(
      true,
    );
    d.taxes = [saved.tax, { ...next, from: '2027-01-02' }];
    expect(homeEnergyProviderView(d, false).summary).toContain('31 Dec 2026');
    d.taxes = [saved.tax, next];
    d.plan = { ...d.plan, until: '2026-12-31' };
    expect(homeEnergyProviderView(d, false).summary).toContain('31 Dec 2026');
    expect(homeEnergyProviderView(d, false).summary).toContain('confirm a plan');
    expect(homeEnergyProviderView(d, false).sources.some((s) => s.url === next.source)).toBe(false);
    d.scheduled = '2026-12-28';
    expect(homeEnergyProviderView(d, false).summary).toContain('27 Dec 2026');
  });

  it('requires a separate check only after 60 days and keeps the original fee precision', () => {
    const terms = { ...calculator, settlement: 'hour', importFee: 0.0123456789012345 } as const;
    const fresh = draft({ ...terms, offerDate: '2026-10-22' });
    expect(homeEnergyProviderCheck(fresh).ok).toBe(true);
    expect(homeEnergyProviderView(fresh, false).fields.some((f) => f.key === 'checkedOffer')).toBe(false);
    const stale = draft({ ...terms, offerDate: '2026-10-21' });
    const view = homeEnergyProviderView(stale, false, 'nl');
    const check = view.fields.find((f) => f.key === 'checkedOffer');
    expect(check).toMatchObject({ value: false, kind: 'switch' });
    expect(check?.note).toContain('€0,0123456789012345');
    expect(view.details[0]?.value).toContain('€0,0123456789012345');
    expect(view.selection).toBeNull();
    expect(homeEnergyProviderCheck(stale)).toMatchObject({ ok: false, key: 'checkedOffer' });
    stale.form.checkedOffer = true;
    const reviewed = homeEnergyProviderView(stale, false).selection;
    expect(reviewed?.plan.importFee).toBe(terms.importFee);
    expect(reviewed?.overrides).toBeUndefined();
    expect(reviewed).not.toHaveProperty('checkedOffer');
  });

  it('shows exact cancellations as zero without suppressing a real tiny fee', () => {
    const d = draft({
      settlement: 'hour',
      importFee: -0.3,
      importVatIncluded: false,
      exportMarketFactor: 3,
      exportFee: 0.3,
      exportVat: 'apply',
    });
    d.form.energyTaxPerKwh = '0.2';
    const rows = () => homeEnergyProviderView(d, false).preview?.rows.map((r) => r.value);
    expect(rows()?.slice(1)).toEqual(['€0.0000', '€0.0000']);
    d.plan = { ...d.plan, importFee: -0.363, importVatIncluded: true };
    d.form.exportMarkupPerKwh = '0.00000000000000001';
    expect(rows()?.[1]).toBe('€0.0000');
    expect(rows()?.[2]).toBe('€0.0000000000000000121');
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
    expect(auto.notes).toContain(homeEnergyProviderWords().autoReplaces);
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
    const d = draft(solarPlan);
    expect(homeEnergyProviderCheck(d)).toMatchObject({ ok: false, key: 'solar' });
    d.form.solar = 'yes';
    d.form.battery = 'no';
    const unknown = homeEnergyProviderView(d, true);
    expect(unknown.selection?.zonneplan?.exportedKwhBeforeStart).toBeNull();
    expect(unknown.preview?.rows.map((r) => r.value).slice(2)).toEqual(['€0.1165']);
    expect(unknown.fields.some((f) => f.key === 'exportVat')).toBe(false);
    d.form.exportedKwhBeforeStart = '7499';
    expect(homeEnergyProviderView(d, false).preview?.rows[3]?.value).toBe('€0.12815');
    const w = homeEnergyProviderWords();
    for (const row of homeEnergyProviderView(d, false).preview?.rows.slice(2) ?? []) {
      expect(row.label).toContain(w.noVat);
    }
    d.form.exportedKwhBeforeStart = '7500';
    expect(homeEnergyProviderView(d, false).preview?.rows).toHaveLength(3);
    expect(homeEnergyProviderView(d, false).preview?.rows[2]?.label).toContain(w.sellBase);
    const january = draft(solarPlan, '2027-01-01');
    january.form.solar = 'yes';
    january.form.battery = 'yes';
    const view = homeEnergyProviderView(january, false);
    expect(view.selection?.tax.from).toBe('2027-01-01');
    expect(view.selection?.zonneplan?.exportedKwhBeforeStart).toBe(0);
    expect(view.preview?.rows.map((r) => r.value).slice(2)).toEqual(['€0.1000']);
    expect(view.preview?.rows[2]?.label).toContain(w.sellNight);
    january.form.solar = 'no';
    expect(homeEnergyProviderView(january, false).preview?.rows[2]?.label).toContain(w.sellBase);
  });

  it('only accepts an explicit physical export limit for solar without battery export and restores it exactly', () => {
    const d = draft(solarPlan);
    const view = () => homeEnergyProviderView(d, false, 'nl');
    const limit = () => view().fields.find((f) => f.key === 'maxExportKw');
    expect(limit()).toBeUndefined();
    d.form.solar = 'yes';
    d.form.battery = 'no';
    expect(limit()).toMatchObject({ kind: 'number', signed: false, value: '' });
    expect(limit()?.note).toContain('21 dec 2026');
    expect(view().selection?.zonneplan).not.toHaveProperty('maxExportKw');
    for (const bad of ['0', '-0.1', '3,2.1', '1000.0001', '1e2']) {
      d.form.maxExportKw = bad;
      expect(homeEnergyProviderCheck(d)).toMatchObject({ ok: false, key: 'maxExportKw' });
      expect(limit()?.error).toBeTruthy();
    }
    d.form.maxExportKw = '1000';
    expect(view().selection?.zonneplan?.maxExportKw).toBe(1000);
    d.form.maxExportKw = '4,56789123456';
    d.form.exportedKwhBeforeStart = '97,25';
    const { selection, details } = view();
    expect(selection?.zonneplan?.maxExportKw).toBe(4.56789123456);
    expect(details.find((row) => row.label === limit()?.label)?.value).toBe(d.form.maxExportKw);
    const updated = { ...list, plans: [d.plan], revision: 5, selection, appliedTax: d.tax };
    const reopened = homeEnergyProviderDraft(updated, d.plan.id, 'nl');
    expect(reopened?.form).toMatchObject({
      solar: 'yes',
      battery: 'no',
      maxExportKw: '4,56789123456',
      exportedKwhBeforeStart: '97,25',
    });
    d.form.battery = 'yes';
    expect(limit()).toBeUndefined();
    expect(view().selection?.zonneplan).not.toHaveProperty('maxExportKw');
    d.form.solar = 'no';
    d.form.battery = 'no';
    expect(limit()).toBeUndefined();
    expect(view().selection?.zonneplan).not.toHaveProperty('maxExportKw');
  });
});
