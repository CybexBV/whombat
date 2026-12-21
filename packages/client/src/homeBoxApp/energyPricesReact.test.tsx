// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { EnergyContractSetInput } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeHomeEnergy } from '../homeBox/fakeEnergy';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { type HomeEnergyContractOptions, useHomeEnergyContract } from './energyContractReact';
import { useHomeEnergyPrices } from './energyPricesReact';
import { createFakeHomeApp } from './fake';
import { applyHomeLiveMessage } from './live';
import { makeHomeBoxQueryClient } from './reactBase';

const version = { major: 2, minor: 48 };
const owner: HomeEnergyContractOptions = { box: 'a', version, role: 'owner', connected: true };
const after = (ms = 5) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function home(options: { skew?: number; prices?: 'contract' | 'off' | 'market' } = {}) {
  const box = createFakeHomeEnergy({
    now: () => new Date(Date.now() + (options.skew ?? 0)),
    prices: options.prices ?? 'contract',
  });
  const calls: { call: string; input: Record<string, unknown> }[] = [];
  const drop = { reads: false, writes: false, badDate: false };
  const api: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      calls.push({ call, input });
      if (drop.reads) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      const reply = box.answer(call, drop.badDate && input.day ? { day: '2026-03-29' } : input);
      if (drop.writes && call === 'energy.contract.set') throw new Error('answer lost');
      if (!reply?.ok) throw new Error(call);
      return reply.output;
    }) as HomeAppApi['call'],
  };
  return { api, drop, calls };
}

function draw(api: HomeAppApi, options = owner) {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(
    ({ api, options }) => {
      const prices = useHomeEnergyPrices(api, options);
      const contract = useHomeEnergyContract(api, { ...options, today: prices.today });
      return { prices, contract };
    },
    { wrapper, initialProps: { api, options } },
  );
  return { ...hook, qc };
}

describe('the Energy page and its contract editor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T13:14:59.950Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not ask an older Home or expose the contract to a member', async () => {
    const h = home();
    const page = draw(h.api, { ...owner, version: { major: 2, minor: 47 } });
    await after();
    expect(page.result.current.prices.supported).toBe(false);
    expect(h.calls).toEqual([]);
    page.rerender({ api: h.api, options: { ...owner, role: 'member' } });
    await after();
    expect(h.calls.map((c) => c.call)).toEqual(['energy.prices']);
    expect(page.result.current.contract.form).toBeNull();
    expect(page.result.current.prices.view?.current?.time).toBe('14:00');
    page.unmount();
  });

  it('rolls forward at the exact boundary using Home’s clock, even after a failed refresh, then recovers', async () => {
    const h = home({ skew: 3_600_000 });
    const page = draw(h.api, { ...owner, role: 'member' });
    await after(49);
    const first = page.result.current.prices.view;
    expect(first?.current?.time).toBe('15:00');
    expect(first?.remainingMinutes).toBe(1);
    expect(h.calls).toHaveLength(1);
    h.drop.reads = true;
    await after(1);
    expect(h.calls).toHaveLength(2);
    expect(page.result.current.prices.view?.current?.start).toBe(first?.next?.start);
    expect(page.result.current.prices.view?.remainingMinutes).toBe(15);
    await after();
    expect(page.result.current.prices.offline).toBe(true);
    h.drop.reads = false;
    await after(60_000);
    expect(page.result.current.prices.error).toBeNull();
    expect(page.result.current.prices.view?.remainingMinutes).toBe(14);
    page.unmount();
  });

  it('advances to the published next day offline, fetches the new pair on reconnect and forgets a different home', async () => {
    vi.setSystemTime(new Date('2026-12-10T22:59:59.950Z'));
    const a = home();
    const page = draw(a.api);
    await after();
    const first = page.result.current.prices.view;
    act(() => page.result.current.prices.select(0));
    act(() => page.result.current.contract.begin('set'));
    act(() => page.result.current.contract.edit({ supplier: 'Private' }));
    page.rerender({ api: a.api, options: { ...owner, connected: false } });
    await after(45);
    expect(page.result.current.prices.today).toBe('2026-12-11');
    expect(page.result.current.prices.view?.current?.start).toBe(first?.next?.start);
    expect(page.result.current.prices.view?.selectedIndex).toBe(0);
    expect(page.result.current.contract.form).toBeNull();
    expect(a.calls).toHaveLength(2);
    page.rerender({ api: a.api, options: owner });
    await after();
    expect(a.calls.filter((c) => c.call === 'energy.prices')).toHaveLength(2);
    act(() => page.result.current.prices.setTab('tomorrow'));
    expect(page.result.current.prices.day).toBe('2026-12-12');
    const b = home({ prices: 'off' });
    page.rerender({ api: b.api, options: { ...owner, box: 'b' } });
    expect(page.result.current.prices.view).toBeNull();
    expect(page.result.current.prices.tab).toBe('today');
    expect(page.result.current.contract.form).toBeNull();
    await after();
    expect(page.result.current.prices.view?.status).toBe('disabled');
    expect(page.result.current.contract.versions).toEqual([]);
    await after();
    expect(page.result.current.prices.fixed?.headline).toContain('0.31');
    page.unmount();
  });

  it('asks only for a valid historical day, never shows a mismatched reply and keeps now independent', async () => {
    const h = home();
    const page = draw(h.api, { ...owner, role: 'member' });
    await after();
    const current = page.result.current.prices.view?.current?.start;
    expect(page.result.current.prices.showDay('2026-02-29')).toBe(false);
    expect(page.result.current.prices.showDay('2026-12-12')).toBe(false);
    act(() => page.result.current.prices.setTab('history'));
    await after();
    expect(h.calls[1]?.input).toEqual({ day: '2026-12-09' });
    act(() => page.result.current.prices.select(12));
    expect(page.result.current.prices.view?.selected?.time).toBe('03:00');
    expect(page.result.current.prices.view?.current?.start).toBe(current);
    h.drop.badDate = true;
    act(() => {
      page.result.current.prices.step(-1);
    });
    await after();
    expect(page.result.current.prices.day).toBe('2026-12-08');
    expect(page.result.current.prices.view?.quarters).toEqual([]);
    expect(page.result.current.prices.error).toBeTruthy();
    page.unmount();
  });

  it('only writes a valid admin edit, clears control with downloads, and reloads the period prices after save', async () => {
    const h = home({ prices: 'off' });
    const page = draw(h.api, { ...owner, role: 'admin', locale: 'nl' });
    await after();
    act(() => page.result.current.contract.begin('set'));
    await act(async () => {
      expect(await page.result.current.contract.save()).toBe(false);
    });
    expect(page.result.current.contract.field).toBe('supplier');
    act(() =>
      page.result.current.contract.edit({
        enabled: true,
        supplier: 'Linden Power',
        vatPercent: '21',
        energyTaxPerKwh: '0,1',
        importMarkupPerKwh: '0,01',
        settlement: 'quarter',
      }),
    );
    await act(async () => {
      expect(await page.result.current.contract.save()).toBe(true);
    });
    await after();
    const writes = () => h.calls.filter((c) => c.call === 'energy.contract.set');
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.input).toMatchObject({
      enabled: true,
      useForControl: false,
      version: { effectiveFrom: '2026-12-10', contract: { energyTaxPerKwh: 0.1 } },
    });
    expect(page.result.current.prices.view?.settlement).toBe('quarter');
    expect(page.result.current.contract.versions[0]?.active).toBe(true);
    act(() => page.result.current.contract.edit({ useForControl: true }));
    act(() => page.result.current.contract.edit({ enabled: false }));
    expect(page.result.current.contract.form?.useForControl).toBe(false);
    await act(async () => {
      await page.result.current.contract.save();
    });
    await after();
    expect(writes()[1]?.input).toEqual({ enabled: false, useForControl: false });
    expect(page.result.current.prices.view?.status).toBe('disabled');
    expect(page.result.current.contract.versions).toHaveLength(1);
    expect(page.result.current.prices.fixed).toBeNull();
    page.unmount();
  });

  it('never retries a lost write or overwrites a change made on another device', async () => {
    const h = home();
    const page = draw(h.api);
    await after();
    h.drop.writes = true;
    act(() => page.result.current.contract.begin('end'));
    await act(async () => {
      expect(await page.result.current.contract.save()).toBe(false);
    });
    await after();
    expect(page.result.current.contract.error).toBeTruthy();
    expect(page.result.current.contract.canSave).toBe(false);
    expect(h.calls.filter((c) => c.call === 'energy.contract.set')).toHaveLength(1);
    act(() => page.result.current.contract.cancel());
    act(() => page.result.current.contract.edit({ enabled: false }));
    h.drop.writes = false;
    await h.api.call('energy.contract.set', { enabled: true, useForControl: true });
    act(() => {
      applyHomeLiveMessage(page.qc, { kind: 'changed', what: ['settings'] });
    });
    await after();
    expect(page.result.current.contract.changed).toBe(true);
    expect(await page.result.current.contract.save()).toBe(false);
    page.unmount();
  });
});

describe('the demo session', () => {
  it('allows the admin to configure prices locally while a member can only read them', async () => {
    const admin = createFakeHomeApp({ as: 'admin', route: 'home_network', prices: 'off' });
    const switches: EnergyContractSetInput = { enabled: true, useForControl: false };
    await expect(admin.session.call('energy.contract.set', switches)).resolves.toMatchObject(switches);
    const member = createFakeHomeApp({ as: 'member' });
    await expect(member.session.call('energy.prices', {})).resolves.toMatchObject({ zone: 'NL' });
    await expect(member.session.call('energy.contract', {})).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(member.session.call('energy.contract.set', switches)).rejects.toMatchObject({
      code: 'not_allowed',
    });
    const older = createFakeHomeApp({ minor: 47 });
    await expect(older.session.call('energy.prices', {})).rejects.toMatchObject({ code: 'unknown_call' });
  });
});
