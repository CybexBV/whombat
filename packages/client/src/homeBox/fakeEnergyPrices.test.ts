import { EnergyPricesOutput, EnergyProviderSelection, EnergyProvidersOutput } from '@whombat/home-api/v2';
import { ENERGY_PROVIDER_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import { createFakeHomeEnergy } from './fakeEnergy';

const now = () => new Date('2026-12-31T16:30:00Z');
const switches = { enabled: true, useForControl: false };
const linear = { ...ENERGY_PROVIDER_CALL_EXAMPLES['energy.provider.set'].input.selection, revision: 0 };

describe('supplier choices in a demo session', () => {
  it('only serves both calls to an owner or admin from 2.50', async () => {
    const member = createFakeHomeApp({ now, as: 'member' }).session;
    const older = createFakeHomeApp({ now, minor: 49 }).session;
    const set = { confirmed: true, selection: linear } as const;
    for (const [session, code] of [
      [member, 'not_allowed'],
      [older, 'unknown_call'],
    ] as const) {
      await expect(session.call('energy.providers', {})).rejects.toMatchObject({ code });
      await expect(session.call('energy.provider.set', set)).rejects.toMatchObject({ code });
    }
    await expect(older.call('energy.contract.set', switches)).resolves.toMatchObject(switches);
  });

  it.each(['hour', 'quarter'] as const)(
    'saves Zonneplan per %s without changing either switch',
    async (settlement) => {
      const { session } = createFakeHomeApp({ now, as: 'admin', prices: 'off' });
      const page = EnergyProvidersOutput.parse(await session.call('energy.providers', {}));
      expect(page).toMatchObject({ day: '2026-12-31', status: 'disabled', revision: 0, selection: null });
      const plan = page.plans.find((p) => p.supplier === 'Zonneplan');
      expect(plan).toMatchObject({ settlement: 'choose', exportRule: 'zonneplan' });
      const selection = EnergyProviderSelection.parse({
        revision: page.revision,
        plan,
        settlement,
        tax: page.taxes[0],
        autoTax: true,
        effectiveFrom: page.day,
        zonneplan: { solar: true, battery: false, exportedKwhBeforeStart: null },
      });
      const messages: unknown[] = [];
      const stop = session.onLive((event) => {
        if (event.type === 'message') messages.push(event.message);
      });
      await expect(session.call('energy.provider.set', { confirmed: true, selection })).resolves.toEqual({
        selection,
      });
      stop();
      expect(messages).toContainEqual({ kind: 'changed', what: ['settings'] });
      expect(await session.call('energy.contract', {})).toEqual({
        enabled: false,
        useForControl: false,
        versions: [{ effectiveFrom: page.day, contract: null }],
      });
      await session.call('energy.contract.set', switches);
      expect(await session.call('energy.providers', {})).toMatchObject({
        status: 'ready',
        selection,
        appliedTax: page.taxes[0],
      });
      expect((await session.call('energy.providers', { day: '2027-01-01' })).appliedTax).toEqual(
        page.taxes[1],
      );
      const prices = EnergyPricesOutput.parse(await session.call('energy.prices', {}));
      expect(prices.days.map((d) => d.settlement)).toEqual([settlement, settlement]);
      const hour = prices.days[0]?.intervals.slice(0, 4) ?? [];
      const market =
        settlement === 'hour' ? hour.reduce((sum, p) => sum + p.marketPerKwh, 0) / 4 : hour[0]?.marketPerKwh;
      if (market === undefined) throw new Error('Missing demo prices');
      expect(hour[0]?.importPerKwh).toBeCloseTo((market + selection.tax.energyTaxPerKwh + 0.0165) * 1.21, 10);
    },
  );

  it('refuses stale or changed terms and protects a selection until an aware client replaces it', () => {
    const box = createFakeHomeEnergy({ now, prices: 'market' });
    const set = (selection: EnergyProviderSelection) =>
      box.answer('energy.provider.set', { confirmed: true, selection });
    const invalid = { ok: false, error: { code: 'invalid_input' } };
    expect(box.answer('energy.provider.set', { selection: linear })).toMatchObject(invalid);
    expect(set({ ...linear, revision: 1 })).toMatchObject(invalid);
    expect(set({ ...linear, plan: { ...linear.plan, importFee: 0 } })).toMatchObject(invalid);
    expect(set(linear)).toEqual({ ok: true, output: { selection: linear } });
    expect(box.answer('energy.providers', { day: '2027-01-01' })).toMatchObject({
      ok: true,
      output: { selection: linear, appliedTax: null },
    });
    const edit = { ...switches, version: { effectiveFrom: '2026-12-31', contract: null } };
    expect(box.answer('energy.contract.set', edit, 48)).toMatchObject(invalid);
    expect(box.answer('energy.contract.set', switches, 48)).toMatchObject({ ok: true });
    expect(box.answer('energy.providers', {})).toMatchObject({ output: { selection: linear } });
    expect(box.answer('energy.contract.set', edit)).toMatchObject({ ok: true });
    expect(box.answer('energy.providers', {})).toMatchObject({ output: { selection: null } });
    expect(box.answer('energy.providers', { day: linear.effectiveFrom })).toMatchObject({
      output: { selection: linear },
    });
  });

  it('leaves a bill unknown after the approved tax expires until later taxes are enabled', () => {
    const box = createFakeHomeEnergy({ now: () => new Date('2027-01-01T10:00:00Z'), prices: 'market' });
    const set = (autoTax: boolean) =>
      box.answer('energy.provider.set', { confirmed: true, selection: { ...linear, autoTax } });
    const bill = () => box.energy({}, { period: 'day', day: '2027-01-01' });
    expect(set(false)).toMatchObject({ ok: true });
    expect(bill()).toMatchObject({ period: { totals: { cost: null } } });
    expect(set(true)).toMatchObject({ ok: true });
    expect(bill()).toMatchObject({ period: { totals: { cost: expect.any(Number) } } });
  });

  it('keeps new supplier terms separate until the next start date is confirmed', async () => {
    const { session } = createFakeHomeApp({ now, prices: 'market' });
    const first = await session.call('energy.providers', {});
    const nextDay = { day: '2027-01-01' };
    const plan = first.plans.find((p) => p.id === 'havenstroom');
    const successor = first.plans.find((p) => p.id === 'havenstroom-2027');
    const tax = first.taxes.find((t) => t.from === nextDay.day);
    if (!plan || !successor || !tax) throw new Error('Missing dated fixtures');
    const overrides = {
      exportMarketFactor: 0,
      exportMarkupPerKwh: 0,
      exportFeePerKwh: 0,
      exportVat: 'none' as const,
    };
    await session.call('energy.provider.set', {
      confirmed: true,
      selection: { ...linear, plan, autoTax: true, overrides: { ...overrides, importMarkupPerKwh: 0.012 } },
    });
    expect((await session.call('energy.providers', nextDay)).appliedTax).toBeNull();
    await session.call('energy.provider.set', {
      confirmed: true,
      selection: { ...linear, plan: successor, effectiveFrom: nextDay.day, tax, overrides },
    });
    expect((await session.call('energy.providers', nextDay)).selection?.plan).toEqual(successor);
    expect((await session.call('energy.providers', {})).selection?.plan).toEqual(plan);
  });

  it('requires explicit amounts on the manual listing and uses the confirmed changes', async () => {
    const { session } = createFakeHomeApp({ now, prices: 'market' });
    const page = await session.call('energy.providers', {});
    const plan = page.plans.find((p) => p.exportRule === 'manual');
    if (!plan) throw new Error('Missing manual listing');
    const incomplete = { ...linear, plan, overrides: {} };
    await expect(
      session.call('energy.provider.set', { confirmed: true, selection: incomplete }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    const selection = {
      ...incomplete,
      settlement: 'quarter' as const,
      overrides: {
        importMarkupPerKwh: 0.01,
        exportMarketFactor: 0,
        exportMarkupPerKwh: 0.04,
        exportFeePerKwh: 0.01,
        exportVat: 'none' as const,
      },
    };
    await session.call('energy.provider.set', { confirmed: true, selection });
    const { current, days } = EnergyPricesOutput.parse(await session.call('energy.prices', {}));
    expect(current?.exportPerKwh).toBeCloseTo(0.03);
    expect(days[1]?.intervals[0]).toMatchObject({ importPerKwh: null, exportPerKwh: null });
  });
});
