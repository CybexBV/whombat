// @vitest-environment jsdom
/**
 * The energy setup against the made-up Home box: a save carries the revision that was read, a refusal keeps what
 * someone typed, readings are only asked while they are in sight, and nothing is tried without a press.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { HOME_ENERGY_SETUP_MINOR } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAKE_ENERGY_UNITS, type FakeEnergySetupSetup } from '../homeBox/fakeEnergySetup';
import type { HomeAppApi } from './api';
import { type EnergyUnit, homeEnergySetupWords } from './energySetup';
import {
  energyNowReadEvery,
  type HomeEnergySetupPlace,
  useEnergyChargerOffer,
  useEnergyCheck,
  useEnergyLimitsForm,
  useEnergySwitchedOff,
  useEnergyTest,
  useHomeEnergyNow,
  useHomeEnergySetup,
} from './energySetupReact';
import { createFakeHomeApp } from './fake';
import { makeHomeBoxQueryClient } from './reactBase';

afterEach(() => vi.useRealTimers());

const w = homeEnergySetupWords('en');

function world(energySetup: FakeEnergySetupSetup, over: Partial<HomeEnergySetupPlace> = {}) {
  const fake = createFakeHomeApp({ energySetup, route: 'home_network' });
  const calls: { call: string; input: Record<string, unknown> }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      calls.push({ call, input });
      return fake.session.call(call as 'energy.setup', input as never);
    }) as HomeAppApi['call'],
  };
  const qc = makeHomeBoxQueryClient();
  const place: HomeEnergySetupPlace = {
    app,
    version: { major: 2, minor: HOME_ENERGY_SETUP_MINOR },
    role: 'owner',
    route: 'home_network',
    connected: true,
    o: { locale: 'en', timeZone: 'Europe/Amsterdam' },
    inSight: true,
    ...over,
  };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { place, wrapper, calls, sent: (call: string) => calls.filter((c) => c.call === call) };
}

describe('the setup', () => {
  it('asks a box below 2.56 nothing', async () => {
    const { place, wrapper, calls } = world(
      { story: 'on' },
      { version: { major: 2, minor: HOME_ENERGY_SETUP_MINOR - 1 } },
    );
    renderHook(() => [useHomeEnergyNow(place), useHomeEnergySetup(place)], { wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
  });

  it('takes a new home through the parts, also once something was saved', async () => {
    const { place, wrapper, sent } = world({ story: 'fresh' });
    const { result } = renderHook(() => useHomeEnergySetup(place), { wrapper });
    await waitFor(() => expect(result.current.guided).toBe('equipment'));
    const unit = result.current.setup?.units[0] as EnergyUnit;
    act(() => result.current.use(unit, true));
    await waitFor(() => expect(result.current.setup?.revision).toBe(1));
    expect(sent('energy.setup.save')[0]?.input).toEqual({ revision: 0, units: [{ id: unit.id, use: true }] });
    expect(result.current.guided).toBe('equipment');
    for (const part of ['limits', 'check', 'functions', null]) {
      act(() => result.current.next());
      expect(result.current.guided).toBe(part);
    }
  });

  it('keeps what was typed when somebody saved first, and saves it the second time', async () => {
    const { place, wrapper } = world({ story: 'half', refuse: 'expired' });
    const { result } = renderHook(
      () => {
        const state = useHomeEnergySetup(place);
        const { setup } = state;
        return { state, setup };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.setup).not.toBeNull());
    const form = renderHook(
      () => {
        const state = useHomeEnergySetup(place);
        // The first render has no setup yet; the form is only drawn with one.
        const setup = state.setup ?? result.current.setup;
        if (!setup) throw new Error('no setup');
        return { state, form: useEnergyLimitsForm(state, setup, place.o) };
      },
      { wrapper },
    ).result;
    act(() => form.current.form.set('fuseA', '25'));
    act(() => form.current.form.save());
    await waitFor(() => expect(form.current.form.error).toBe(w.changedElsewhere));
    expect(form.current.form.form.fuseA).toBe('25');
    await waitFor(() => expect(form.current.state.setup?.revision).toBe(3));
    act(() => form.current.form.save());
    await waitFor(() => expect(form.current.state.setup?.limits.fuseA).toBe(25));
    expect(form.current.form.changed).toBe(false);
    expect(form.current.form.saved).toBe(true);
  });

  it('puts a refused setting at its own field', async () => {
    const { place, wrapper } = world({ story: 'on', refuse: 'invalid' });
    const { result } = renderHook(() => useHomeEnergySetup(place), { wrapper });
    await waitFor(() => expect(result.current.setup).not.toBeNull());
    act(() => result.current.save('limits', { limits: result.current.setup?.limits as never }));
    await waitFor(() => expect(result.current.problem).toMatchObject({ at: 'limits', field: 'fuseA' }));
  });

  it('gives an admin the setup without leading them through it', async () => {
    const { place, wrapper } = world({ story: 'fresh' }, { role: 'admin' });
    const { result } = renderHook(() => useHomeEnergySetup(place), { wrapper });
    await waitFor(() => expect(result.current.view).not.toBeNull());
    expect(result.current.guided).toBeNull();
  });
});

describe('looking and trying', () => {
  const unitOf = (setup: { units: EnergyUnit[] } | null, id: string) =>
    setup?.units.find((u) => u.id === id) as EnergyUnit;

  function drawUnit(world_: ReturnType<typeof world>, id: string) {
    return renderHook(
      ({ inSight }: { inSight: boolean }) => {
        const place = { ...world_.place, inSight };
        const state = useHomeEnergySetup(place);
        const unit = unitOf(state.setup, id) ?? BLANK;
        const open = state.setup !== null;
        return {
          state,
          check: useEnergyCheck(place, state, unit, open),
          test: useEnergyTest(place, unit, open),
        };
      },
      { wrapper: world_.wrapper, initialProps: { inSight: true } },
    );
  }
  const BLANK = {
    id: FAKE_ENERGY_UNITS.meter,
    role: 'grid_meter',
    readings: [],
    commands: [],
    steers: 'reads',
  } as unknown as EnergyUnit;

  it('asks again and again only while it is in sight', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const w0 = world({ story: 'half' });
    const { rerender } = drawUnit(w0, FAKE_ENERGY_UNITS.meter);
    await vi.advanceTimersByTimeAsync(7_000);
    const seen = w0.sent('energy.setup.check').length;
    expect(seen).toBeGreaterThanOrEqual(2);
    rerender({ inSight: false });
    await vi.advanceTimersByTimeAsync(100);
    const after = w0.sent('energy.setup.check').length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(w0.sent('energy.setup.check').length).toBe(after);
  });

  it('keeps the owner’s word on a reading and reads the setup again', async () => {
    const w0 = world({ story: 'half' });
    const { result } = drawUnit(w0, FAKE_ENERGY_UNITS.meter);
    await waitFor(() => expect(result.current.check.rows[0]?.may).toHaveLength(2));
    act(() => result.current.check.say('grid_power', 'right'));
    await waitFor(() => expect(result.current.state.setup?.revision).toBe(3));
    expect(unitOf(result.current.state.setup, FAKE_ENERGY_UNITS.meter).readings[0]?.check).toBe('right');
  });

  it('never starts a try by looking, and says what came out of one', async () => {
    const w0 = world({ story: 'ignores', stepMs: 20 });
    const { result } = drawUnit(w0, FAKE_ENERGY_UNITS.charger);
    await waitFor(() => expect(w0.sent('energy.setup.test').length).toBeGreaterThan(0));
    expect(w0.sent('energy.setup.test').every((c) => c.input.start === undefined)).toBe(true);
    act(() => result.current.test.start());
    await waitFor(() => expect(result.current.test.result?.tone).toBe('ok'), { timeout: 4_000 });
  });

  it('offers no try away from home, nor for equipment Home only gives advice about', async () => {
    const away = world({ story: 'on' }, { route: 'own_link' });
    const one = drawUnit(away, FAKE_ENERGY_UNITS.charger);
    await waitFor(() => expect(one.result.current.test.away).toBe(w.check.testWhy.not_at_home));
    expect(one.result.current.test.may).toBe(false);
    expect(away.sent('energy.setup.test')).toEqual([]);
    const advice = world({ story: 'rehearsal' });
    const two = drawUnit(advice, FAKE_ENERGY_UNITS.charger);
    await waitFor(() => expect(two.result.current.state.setup).not.toBeNull());
    expect(two.result.current.test.shown).toBe(false);
    expect(advice.sent('energy.setup.test')).toEqual([]);
  });
});

describe('a device its owner switched off', () => {
  const stop = { device: 'car-charger', name: 'Car charger' };
  const draw = (w0: ReturnType<typeof world>) =>
    renderHook(() => ({ now: useHomeEnergyNow(w0.place), off: useEnergySwitchedOff(w0.place) }), {
      wrapper: w0.wrapper,
    }).result;

  it('sends it once, and the problem is gone', async () => {
    const w0 = world({ story: 'notstopping' });
    const result = draw(w0);
    await waitFor(() => expect(result.current.now.view?.problems).toHaveLength(1));
    act(() => result.current.off.say(stop));
    await waitFor(() => expect(result.current.now.view?.problems).toEqual([]));
    expect(w0.sent('energy.setup.save').map((c) => c.input)).toEqual([
      { revision: 6, stopped: ['car-charger'] },
    ]);
  });

  it('says so when the device itself is still on', async () => {
    const w0 = world({ story: 'notstopping', stillOn: true });
    const result = draw(w0);
    await waitFor(() => expect(result.current.now.view?.problems).toHaveLength(1));
    act(() => result.current.off.say(stop));
    await waitFor(() =>
      expect(result.current.off.problem).toEqual({
        device: 'car-charger',
        text: 'Car charger still says it is on.',
      }),
    );
    expect(result.current.now.view?.problems).toHaveLength(1);
  });

  it('stays said while it is off, also to the household', async () => {
    const w0 = world({ story: 'notstopping', off: true }, { role: 'member' });
    const result = draw(w0);
    await waitFor(() => expect(result.current.now.view?.problems[0]?.stop).toEqual(stop));
    expect(result.current.now.now?.state).toBe('off');
    expect(result.current.now.view?.sub).toBe(w.now.switchedOff.whileOff);
    expect(result.current.off.may).toBe(false);
  });

  it('names the device Home first has to see off when it can’t turn off, or let it go', async () => {
    const w0 = world({ story: 'notstopping' });
    const { result } = renderHook(
      () => ({ now: useHomeEnergyNow(w0.place), setup: useHomeEnergySetup(w0.place) }),
      { wrapper: w0.wrapper },
    );
    await waitFor(() => expect(result.current.now.view?.problems).toHaveLength(1));
    const first = 'Home first has to see that Car charger is off.';
    act(() => result.current.setup.turn(false));
    await waitFor(() => expect(result.current.setup.problem?.text).toContain(first));
    expect(result.current.setup.setup?.on).toBe(true);
    const car = result.current.setup.setup?.units.find((u) => u.role === 'car_charger') as EnergyUnit;
    act(() => result.current.setup.use(car, false));
    await waitFor(() => expect(result.current.setup.problem?.at).toBe(`use:${car.id}`));
    expect(result.current.setup.problem?.text).toContain(first);
    // Busy with something nobody can do anything about says only that.
    const w1 = world({ story: 'on', refuse: 'busy' });
    const other = renderHook(() => useHomeEnergySetup(w1.place), { wrapper: w1.wrapper }).result;
    await waitFor(() => expect(other.current.setup).not.toBeNull());
    act(() => other.current.turn(false));
    await waitFor(() => expect(other.current.problem?.text).toBe(w.puttingBack));
  });

  it('goes out again when somebody saved meanwhile, and is the owner’s alone', async () => {
    const w0 = world({ story: 'notstopping', refuse: 'expired' });
    const result = draw(w0);
    await waitFor(() => expect(result.current.now.view?.problems).toHaveLength(1));
    act(() => result.current.off.say(stop));
    await waitFor(() => expect(result.current.now.view?.problems).toEqual([]));
    expect(w0.sent('energy.setup.save').map((c) => c.input.revision)).toEqual([6, 7]);
    const admin = world({ story: 'notstopping' }, { role: 'admin' });
    expect(draw(admin).current.off.may).toBe(false);
  });
});

describe('the card and the charger', () => {
  it('reads more often only while a device still has to confirm', () => {
    expect(energyNowReadEvery(undefined)).toBe(15_000);
    expect(energyNowReadEvery({ doing: [{ why: 'confirming' }] } as never)).toBe(4_000);
  });

  it('asks the setup only for who may see it', async () => {
    const w0 = world({ story: 'on' }, { role: 'member' });
    const { result } = renderHook(() => useHomeEnergyNow(w0.place), { wrapper: w0.wrapper });
    await waitFor(() => expect(result.current.view).not.toBeNull());
    expect(w0.sent('energy.setup')).toEqual([]);
    expect(result.current.manages).toBe(false);
  });

  it('offers the setup under a charger Home doesn’t steer, to the owner alone', async () => {
    const blocked = { device: 'car-charger', blocked: 'not_linked' };
    const w0 = world({ story: 'on' });
    const owner = renderHook(() => useEnergyChargerOffer(w0.place, blocked), { wrapper: w0.wrapper });
    await waitFor(() => expect(owner.result.current?.kind).toBe('set_up'));
    const w1 = world({ story: 'fresh' }, { role: 'admin' });
    const admin = renderHook(() => useEnergyChargerOffer(w1.place, blocked), { wrapper: w1.wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(admin.result.current).toBeNull();
    expect(w1.calls).toEqual([]);
  });
});
