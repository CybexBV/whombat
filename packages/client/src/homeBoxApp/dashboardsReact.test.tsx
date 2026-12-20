// @vitest-environment jsdom
/**
 * A dashboard read one page at a time against the made-up home: each page its own cache entry, the page before
 * standing in while the next is read, pages read ahead, live readings into every page read, and a Home box at 2.14
 * answering every page at once. A tap is sent once: a lost answer is never sent again by itself, and an older tap's late
 * answer never covers a newer one.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { DashboardView, LightsOffOutput } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FAKE_DASHBOARD_IDS } from '../homeBox/fakeDashboards';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeAppApi } from './api';
import {
  DASH_SCENE_NOTE_NAMES,
  type DashSceneMissed,
  dashResolves,
  dashSceneNote,
  dashSections,
  dashValueNames,
} from './dashboards';
import { patchDashboardReadings } from './dashboardsCache';
import {
  type DashPageAsk,
  homeDashboardConflict,
  useHomeDashboard,
  useHomeDashboardAct,
  useHomeDashboardEditing,
  useHomeDashboardPrefetch,
} from './dashboardsReact';
import { dashGroupDimmer } from './dashDimmers';
import { createFakeHomeApp } from './fake';
import { FAKE_TWO_CHANNEL_DASHBOARD } from './fakeDashboardChannels';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';

const ID = FAKE_DASHBOARD_IDS.family;

function setup(wholeDashboards = false) {
  const fake = createFakeHomeApp({ as: 'owner', dashboards: 'family', wholeDashboards });
  const api = homeAppApi(() => fake.connection.session());
  const asked: unknown[] = [];
  const app = {
    call: ((call: string, input: unknown) => {
      if (call === 'dashboard') asked.push(input);
      return api.call(call as never, input as never);
    }) as typeof api.call,
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { app, asked, qc, wrapper };
}

const pagesRead = (qc: ReturnType<typeof makeHomeBoxQueryClient>) =>
  qc
    .getQueryCache()
    .findAll({ queryKey: homeAppQueryKey('dashboard') })
    .map((q) => (q.state.data as DashboardView | undefined)?.page);

describe('a dashboard one page at a time', () => {
  it('reads each page once, the page before standing in while the next is read', async () => {
    const h = setup();
    const hook = renderHook(({ ask }: { ask: DashPageAsk }) => useHomeDashboard(h.app, ID, true, ask), {
      wrapper: h.wrapper,
      initialProps: { ask: { page: null } as DashPageAsk },
    });
    await waitFor(() => expect(hook.result.current.data?.page).toBe('home'));
    expect(h.asked).toEqual([{ id: ID }]);

    hook.rerender({ ask: { page: 'kitchen' } });
    // The home page's answer keeps the frame: it says which page it resolves, so the kitchen's sections wait.
    expect(hook.result.current.isPlaceholderData).toBe(true);
    expect(hook.result.current.data?.page).toBe('home');
    expect(dashResolves(hook.result.current.data as DashboardView, 'kitchen')).toBe(false);
    await waitFor(() => expect(hook.result.current.data?.page).toBe('kitchen'));
    const kitchen = hook.result.current.data as DashboardView;
    expect(kitchen.values.map((v) => v.value)).toContain('kitchen-thermostat.temperature');
    expect(kitchen.values.map((v) => v.value)).not.toContain('victron-gx.sun');
    expect(kitchen.dashboard.pages.length).toBeGreaterThan(1);

    // Back home opens from the cache at once.
    hook.rerender({ ask: { page: null } });
    expect(hook.result.current.isPlaceholderData).toBe(false);
    expect(hook.result.current.data?.page).toBe('home');
    expect(h.asked).toEqual([{ id: ID }, { id: ID, page: 'kitchen' }]);
  });

  it('reads a page ahead and puts live readings into every page read', async () => {
    const h = setup();
    const ahead = renderHook(() => useHomeDashboardPrefetch(h.app, ID, true), { wrapper: h.wrapper });
    act(() => ahead.result.current('energy'));
    act(() => ahead.result.current(null));
    await waitFor(() => expect(pagesRead(h.qc).sort()).toEqual(['energy', 'home']));
    // Read again within half a minute: nothing more is asked.
    act(() => ahead.result.current('energy'));
    expect(h.asked).toHaveLength(2);

    const energy = renderHook(() => useHomeDashboard(h.app, ID, true, { page: 'energy' }), {
      wrapper: h.wrapper,
    });
    expect(energy.result.current.data?.page).toBe('energy');
    expect(energy.result.current.isPlaceholderData).toBe(false);

    const reading = { kind: 'number', value: 4321, unit: 'W' } as const;
    act(() => patchDashboardReadings(h.qc, [{ value: 'victron-gx.sun', reading }]));
    const sunIn = (page: string) =>
      (h.qc
        .getQueryCache()
        .findAll({ queryKey: homeAppQueryKey('dashboard') })
        .map((q) => q.state.data as DashboardView)
        .find((v) => v.page === page)
        ?.values.find((v) => v.value === 'victron-gx.sun')?.reading ?? null) as unknown;
    expect(sunIn('home')).toEqual(reading);
    expect(sunIn('energy')).toEqual(reading);
  });

  it('reads the whole dashboard from a Home box at 2.14, and reads nothing ahead', async () => {
    const h = setup(true);
    const ahead = renderHook(() => useHomeDashboardPrefetch(h.app, ID, false), { wrapper: h.wrapper });
    act(() => ahead.result.current('energy'));
    const hook = renderHook(() => useHomeDashboard(h.app, ID), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    const whole = hook.result.current.data as DashboardView;
    expect(whole.page).toBeUndefined();
    expect(dashResolves(whole, 'energy')).toBe(true);
    expect(whole.values.map((v) => v.value)).toEqual(
      expect.arrayContaining(['victron-gx.sun', 'kitchen-thermostat.temperature']),
    );
    expect(h.asked).toEqual([{ id: ID }]);
  });
});

describe('the editor’s dashboard', () => {
  it('stays open through a live change, and opens the newer version only after a conflict', async () => {
    const h = setup();
    const hook = renderHook(() => useHomeDashboardEditing(h.app, ID, { page: null }), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.view).toBeDefined());
    const opened = hook.result.current.view as DashboardView;
    const key = hook.result.current.key;
    const { revision, id, name, shared, pages } = opened.dashboard;

    // Someone else saves; the live `changed: dashboards` reads it again.
    await h.app.call('dashboards.save', { dashboard: { id, name: 'Theirs', shared, pages }, revision });
    await act(() => h.qc.invalidateQueries({ queryKey: homeAppQueryKey('dashboard') }));
    await waitFor(() => expect(hook.result.current.view?.dashboard.revision).toBe(revision + 1));
    // The editor isn't opened again: the person's unsaved edits stay.
    expect(hook.result.current.key).toBe(key);

    // Their own save at the revision they opened is a conflict, which opens the newer version.
    const refused = await h.app
      .call('dashboards.save', { dashboard: { id, name, shared, pages }, revision })
      .then(
        () => null,
        (e: unknown) => e,
      );
    const newer = homeDashboardConflict(refused);
    expect(newer).toBe(revision + 1);
    act(() => hook.result.current.reopen(newer as number));
    expect(hook.result.current.key).not.toBe(key);
    expect(hook.result.current.view?.dashboard.name).toBe('Theirs');
  });
});

describe('a scene’s button', () => {
  /** The made-up home, with the Home box answering Dinner's cupboard lights as refused and its table light late. */
  function partlySetup(how: (values: { value: string; outcome: string }[]) => void) {
    const h = setup();
    const devices: unknown[] = [];
    const app = {
      call: (async (call: string, input: unknown) => {
        if (call === 'device') devices.push(input);
        const out = await h.app.call(call as never, input as never);
        if (call !== 'scenes.apply') return out;
        const values = structuredClone((out as { values: { value: string; outcome: string }[] }).values);
        how(values);
        const outcome = values.every((v) => v.outcome === 'confirmed') ? 'confirmed' : 'partly';
        return { ...(out as object), outcome, values };
      }) as typeof h.app.call,
    };
    return { ...h, app, devices };
  }
  const dinner = async (app: { call: ReturnType<typeof setup>['app']['call'] }) =>
    (await app.call('scenes', {})).scenes.find((x) => x.name === 'Dinner')?.scene as string;

  it('keeps what a partly answer didn’t set, named by the page or else by the device’s page', async () => {
    const h = partlySetup((values) => {
      for (const v of values) {
        if (v.value === 'kitchen-cupboards.level') v.outcome = 'refused';
        if (v.value === 'kitchen-dining-table.on') v.outcome = 'not_confirmed';
      }
    });
    const scene = await dinner(h.app);
    // The page names the table light; the cupboard lights aren't on it.
    const names = (value: string) => (value === 'kitchen-dining-table.on' ? 'Dining table' : null);
    const hook = renderHook(() => useHomeDashboardAct(h.app, names), { wrapper: h.wrapper });
    await act(() => hook.result.current.act(`scene:${scene}`, { kind: 'scene', scene, name: 'Dinner' }));
    const press = hook.result.current.press;
    expect(press).toMatchObject({ state: 'done', scene: { name: 'Dinner', output: { outcome: 'partly' } } });
    const missed = (press as { scene: DashSceneMissed }).scene;
    expect(missed.names).toEqual({
      'kitchen-dining-table.on': 'Dining table',
      'kitchen-cupboards.level': 'Under the cupboards',
    });
    // Only the device the page doesn't name is read.
    expect(h.devices).toEqual([{ device: 'kitchen-cupboards' }]);
    const note = dashSceneNote(missed, { locale: 'en' }) ?? '';
    expect(note.indexOf('under the cupboards')).toBeGreaterThan(-1);
    expect(note.indexOf('dining table')).toBeGreaterThan(note.indexOf('under the cupboards'));
  });

  it('says nothing more when it all went, and reads no device', async () => {
    const h = partlySetup(() => {});
    const scene = await dinner(h.app);
    const hook = renderHook(() => useHomeDashboardAct(h.app, () => null), { wrapper: h.wrapper });
    await act(() => hook.result.current.act(`scene:${scene}`, { kind: 'scene', scene, name: 'Dinner' }));
    expect(hook.result.current.press).toEqual({ key: `scene:${scene}`, state: 'done' });
    expect(h.devices).toEqual([]);
  });

  it('counts a value whose device can’t be read, and reads only as many devices as the note names', async () => {
    const h = partlySetup((values) => {
      for (const v of values) v.outcome = 'refused';
      for (const n of [1, 2, 3, 4, 5, 6, 7]) values.push({ value: `gone-${n}.on`, outcome: 'refused' });
    });
    const scene = await dinner(h.app);
    const hook = renderHook(() => useHomeDashboardAct(h.app), { wrapper: h.wrapper });
    await act(() => hook.result.current.act(`scene:${scene}`, { kind: 'scene', scene, name: 'Dinner' }));
    const missed = (hook.result.current.press as { scene: DashSceneMissed }).scene;
    expect(h.devices).toHaveLength(DASH_SCENE_NOTE_NAMES * 2);
    // Every value refused: nothing of it was set, and it says how many more it doesn't name.
    const note = dashSceneNote(missed, { locale: 'en' }) ?? '';
    expect(note).toContain('isn’t set');
    expect(note).toMatch(/\d+ more/);
  });
});

describe('a tap whose answer was lost', () => {
  /** The made-up home, with every write's answer lost on the way, or the Home box not answering it. */
  function losing(lose: () => Error) {
    const h = setup();
    const writes: { call: string; input: unknown }[] = [];
    const app = {
      call: (async (call: string, input: unknown) => {
        if (call === 'control' || call === 'scenes.apply' || call === 'lights.off') {
          writes.push({ call, input });
          throw lose();
        }
        return h.app.call(call as never, input as never);
      }) as typeof h.app.call,
    };
    return { ...h, app, writes };
  }

  it('is never sent again by itself, and the dashboards read what Home has', async () => {
    for (const lose of [
      () => new Error('the answer was lost on the way'),
      () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }),
    ]) {
      const h = losing(lose);
      const page = homeAppQueryKey('dashboard', { id: ID });
      h.qc.setQueryData(page, { page: 'home' });
      const hook = renderHook(() => useHomeDashboardAct(h.app), { wrapper: h.wrapper });
      const target = { device: 'kitchen-ceiling', control: 'on', value: 'kitchen-ceiling.on' };
      await act(() => hook.result.current.act('ceiling', { kind: 'control', target, value: true }));
      expect(hook.result.current.press).toMatchObject({ key: 'ceiling', state: 'failed' });
      expect(h.qc.getQueryState(page)?.isInvalidated).toBe(true);
      await act(() =>
        hook.result.current.act('scene', { kind: 'scene', scene: 'sc_dinner', name: 'Dinner' }),
      );
      await act(() => hook.result.current.act('home', { kind: 'lightsOff', where: { home: true } }));
      expect(hook.result.current.press).toMatchObject({ key: 'home', state: 'failed' });
      expect(h.writes.map((w) => w.call)).toEqual(['control', 'scenes.apply', 'lights.off']);
    }
  });

  it('never covers a newer tap with an older tap’s late answer', async () => {
    const h = setup();
    const answers: ((out: LightsOffOutput) => void)[] = [];
    const app = {
      call: (async (call: string, input: unknown) => {
        if (call !== 'lights.off') return h.app.call(call as never, input as never);
        return new Promise<LightsOffOutput>((resolve) => answers.push(resolve));
      }) as typeof h.app.call,
    };
    const hook = renderHook(() => useHomeDashboardAct(app), { wrapper: h.wrapper });
    const output = { switched: 0, failed: [] } as unknown as LightsOffOutput;
    let first: Promise<void> | undefined;
    let second: Promise<void> | undefined;
    act(() => {
      first = hook.result.current.act('kitchen', { kind: 'lightsOff', where: { room: 'kitchen' } });
    });
    act(() => {
      second = hook.result.current.act('home', { kind: 'lightsOff', where: { home: true } });
    });
    await act(async () => {
      answers[1]?.(output);
      await second;
    });
    expect(hook.result.current.press).toMatchObject({ key: 'home', state: 'done' });
    await act(async () => {
      answers[0]?.(output);
      await first;
    });
    expect(hook.result.current.press).toMatchObject({ key: 'home', state: 'done' });
  });
});

describe('the names a dashboard gives its values', () => {
  it('names a light by its own name, its level too, and another value by its device', () => {
    const nameOf = dashValueNames({
      lights: [
        {
          value: 'porch.on-2',
          name: 'Porch light',
          room: null,
          on: true,
          level: { value: 'porch.level-2', percent: 40, control: true },
        },
      ],
      values: [
        {
          value: 'garage-door.position',
          deviceName: 'Garage door',
          name: 'Position',
          deviceKind: 'blind',
          room: null,
          reading: null,
          control: null,
        },
      ],
    } as never);
    expect(nameOf('porch.on-2')).toBe('Porch light');
    expect(nameOf('porch.level-2')).toBe('Porch light');
    expect(nameOf('garage-door.position')).toBe('Garage door');
    expect(nameOf('porch.on-1')).toBeNull();
  });
});

describe('brightness while the dashboard waits for a light', () => {
  const view = FAKE_TWO_CHANNEL_DASHBOARD;
  const left = { device: 'hall-dimmer', control: 'level', value: 'hall-dimmer.level' };
  const right = { device: 'hall-dimmer', control: 'level-2', value: 'hall-dimmer.level-2' };
  const key = homeAppQueryKey('dashboard', { id: view.dashboard.id });
  function dimmers() {
    const { qc, wrapper } = setup();
    qc.setQueryData(key, view);
    const answers: Array<{ accept: () => void; refuse: () => void }> = [];
    const call = vi.fn(
      (_name: string, input: { control: string; value: number }) =>
        new Promise((resolve, reject) => {
          answers.push({
            accept: () =>
              resolve({
                value: `hall-dimmer.${input.control}`,
                reading: { kind: 'number', unit: '%', value: input.value },
              }),
            refuse: () => reject(new Error('lost')),
          });
        }),
    );
    const app = { call: call as unknown as ReturnType<typeof setup>['app']['call'] };
    const hook = renderHook(
      (data: DashboardView) => {
        const page = data.dashboard.pages[0];
        if (!page) throw new Error('no page');
        const sections = dashSections({ view: data, page, homeLights: null, o: { locale: 'en' } });
        return useHomeDashboardAct(app, undefined, undefined, sections);
      },
      { wrapper, initialProps: view },
    );
    function report(level: number) {
      hook.rerender({
        ...view,
        lights: view.lights.map((l) =>
          l.level?.value === left.value ? { ...l, level: { ...l.level, percent: level } } : l,
        ),
      });
    }
    const set = (value: number) =>
      act(() => {
        void hook.result.current.act('left', { kind: 'control', target: left, value });
      });
    const pending = () => hook.result.current.dimmers;
    return { answers, hook, qc, report, set, pending, call };
  }

  it('keeps the newest adjustment through a fade, then follows the device and ignores an older reply', async () => {
    const h = dimmers();
    h.set(30);
    h.set(80);
    h.report(45);
    expect(h.pending().get(left.value)).toMatchObject({ level: 80, waiting: false });
    await act(async () => h.answers[1]?.accept());
    expect(h.pending().get(left.value)?.level).toBe(80);
    h.report(79);
    expect(h.pending().size).toBe(0);
    h.report(60);
    await act(async () => h.answers[0]?.accept());
    expect(h.pending().size).toBe(0);
    expect(h.qc.getQueryData<DashboardView>(key)?.lights[0]?.level?.percent).toBe(80);
    expect(h.call).toHaveBeenCalledTimes(2);
  });

  it('lets a second drag return to the starting level and drops it on refusal', async () => {
    const h = dimmers();
    h.set(20);
    h.set(60);
    await act(async () => h.answers[0]?.refuse());
    expect(h.pending().get(left.value)?.level).toBe(60);
    await act(async () => h.answers[1]?.refuse());
    expect(h.pending().size).toBe(0);
    expect(h.hook.result.current.press?.state).toBe('failed');
  });

  it('holds All lights through partial replies and releases failed members independently', async () => {
    const h = dimmers();
    const targets = [left, right];
    act(() => {
      void h.hook.result.current.act('all', {
        kind: 'controls',
        targets: targets.map((target) => ({ target, value: 35 })),
      });
    });
    expect(h.pending().size).toBe(2);
    h.report(35);
    expect(h.pending().has(left.value)).toBe(false);
    expect(dashGroupDimmer(h.pending(), 'all', targets)?.level).toBe(35);
    await act(async () => {
      h.answers[0]?.accept();
      h.answers[1]?.refuse();
    });
    expect(h.pending().size).toBe(0);
    expect(h.hook.result.current.press?.state).toBe('failed');
  });

  it('shows waiting only after a delay and reads back once on timeout without repeating the write', () => {
    vi.useFakeTimers();
    try {
      const h = dimmers();
      h.set(80);
      act(() => {
        vi.advanceTimersByTime(349);
      });
      expect(h.pending().get(left.value)?.waiting).toBe(false);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(h.pending().get(left.value)?.waiting).toBe(true);
      act(() => {
        vi.advanceTimersByTime(5650);
      });
      expect(h.pending().size).toBe(0);
      expect(h.hook.result.current.press?.state).toBe('not_confirmed');
      expect(h.qc.getQueryState(key)?.isInvalidated).toBe(true);
      expect(h.call).toHaveBeenCalledTimes(1);
      h.hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
