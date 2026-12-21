// @vitest-environment jsdom
/**
 * A dashboard read one page at a time against the made-up home: each page its own cache entry, the page before
 * standing in while the next is read, pages read ahead, live readings into every page read, and a Home box at 2.14
 * answering every page at once. A tap is sent once: a lost answer is never sent again by itself, and an older tap's late
 * answer never covers a newer one.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { DashboardPage, DashboardView, LightsOffOutput } from '@whombat/home-api/v2';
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
  useHomeDashboardLive,
  useHomeDashboardPrefetch,
  useHomeRoomPageWarmup,
} from './dashboardsReact';
import { ROOM_WARMUP_IDLE_MS, ROOM_WARMUP_STAGGER_MS } from './dashboardWarmup';
import { dashGroupDimmer } from './dashDimmers';
import { createFakeHomeApp } from './fake';
import { FAKE_TWO_CHANNEL_DASHBOARD } from './fakeDashboardChannels';
import { applyHomeLiveEvent } from './live';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';
import { seedHomeStartCache } from './startCache';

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

function manyRoomDashboardView(roomCount: number, page = 'home', revision = 1): DashboardView {
  const roomPages: DashboardPage[] = Array.from({ length: roomCount }, (_, i) => ({
    key: `room-${i + 1}`,
    title: `Room ${i + 1}`,
    icon: 'sofa',
    accent: 'blue',
    room: `room-${i + 1}`,
    bar: false,
    sections: [{ kind: 'note', text: `Room ${i + 1}` }],
  }));
  const startPage: DashboardPage = {
    key: 'home',
    title: 'Home',
    icon: 'home',
    accent: 'blue',
    room: null,
    bar: true,
    sections: [
      {
        kind: 'rooms',
        style: 'tiles',
        rooms: roomPages.map((p) => ({ room: p.room as string, page: p.key })),
      },
    ],
  };
  const lightsTab: DashboardPage = {
    key: 'lights',
    title: 'Lights',
    icon: 'light',
    accent: 'amber',
    room: null,
    bar: true,
    sections: [{ kind: 'all_lights' }],
  };
  return {
    dashboard: {
      id: 'hb_manyroomsaaaaaaa',
      name: 'House',
      shared: true,
      maker: 'per_owner',
      madeBy: 'person',
      revision,
      changed: '2026-12-21T10:00:00.000Z',
      pages: [startPage, lightsTab, ...roomPages],
    },
    mine: true,
    page,
    values: [],
    rooms: roomPages.map((p) => ({
      room: p.room as string,
      name: p.title,
      floor: 'Ground floor',
      lightsOn: 0,
      lightsTotal: 1,
    })),
    lights: [],
    scenes: [],
    missing: [],
  };
}

describe('instant room loading, cache retention and placeholder priority', () => {
  it('avoids refetching on prefetch-plus-tap even with a default staleTime-0 QueryClient and deduplicates in-flight prefetches', async () => {
    const base = setup();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    let resolveKitchen: ((view: DashboardView) => void) | null = null;
    const kitchenView = (await base.app.call('dashboard', { id: ID, page: 'kitchen' })) as DashboardView;
    const livingView = (await base.app.call('dashboard', { id: ID, page: 'living-room' })) as DashboardView;
    const homeView = (await base.app.call('dashboard', { id: ID })) as DashboardView;
    const asked: unknown[] = [];
    const app = {
      call: (async (call: string, input: unknown) => {
        if (call !== 'dashboard') return base.app.call(call as never, input as never);
        asked.push(input);
        const page = (input as { page?: string }).page;
        if (page === 'kitchen') {
          return new Promise<DashboardView>((resolve) => {
            resolveKitchen = resolve;
          });
        }
        if (page === 'living-room') return livingView;
        return homeView;
      }) as typeof base.app.call,
    };

    // Prefetch living-room to completion, then tap it: zero refetch even when QueryClient default staleTime is 0.
    const ahead = renderHook(() => useHomeDashboardPrefetch(app, ID, true), { wrapper });
    act(() => ahead.result.current('living-room'));
    await waitFor(() =>
      expect(qc.getQueryData(homeAppQueryKey('dashboard', { id: ID, page: 'living-room' }))).toBeDefined(),
    );
    const living = renderHook(() => useHomeDashboard(app, ID, true, { page: 'living-room' }), { wrapper });
    expect(living.result.current.data?.page).toBe('living-room');
    expect(living.result.current.isPlaceholderData).toBe(false);
    expect(asked).toEqual([{ id: ID, page: 'living-room' }]);

    // Prefetch kitchen in flight, then tap kitchen before it settles: shares the same request.
    act(() => ahead.result.current('kitchen'));
    act(() => ahead.result.current('kitchen'));
    const kitchen = renderHook(() => useHomeDashboard(app, ID, true, { page: 'kitchen' }), { wrapper });
    expect(asked).toEqual([
      { id: ID, page: 'living-room' },
      { id: ID, page: 'kitchen' },
    ]);
    await act(async () => {
      resolveKitchen?.(kitchenView);
    });
    await waitFor(() => expect(kitchen.result.current.data?.page).toBe('kitchen'));
    expect(asked).toHaveLength(2);

    // Prefetching the start page by its key when `{ page: null }` is already cached does not duplicate the read.
    const home = renderHook(() => useHomeDashboard(app, ID, true, { page: null }), { wrapper });
    await waitFor(() => expect(home.result.current.data?.page).toBe('home'));
    act(() => ahead.result.current('home'));
    act(() => ahead.result.current(null));
    expect(asked).toHaveLength(3);
  });

  it('retains visited rooms with live updates across repeat visits past 30 s and past default 5 min gcTime', async () => {
    const base = setup();
    const homeView = (await base.app.call('dashboard', { id: ID })) as DashboardView;
    const kitchenView = (await base.app.call('dashboard', { id: ID, page: 'kitchen' })) as DashboardView;
    vi.useFakeTimers();
    try {
      const asked: unknown[] = [];
      const app = {
        call: (async (call: string, input: unknown) => {
          if (call !== 'dashboard') return base.app.call(call as never, input as never);
          asked.push(input);
          return (input as { page?: string }).page === 'kitchen' ? kitchenView : homeView;
        }) as typeof base.app.call,
      };
      const qc = makeHomeBoxQueryClient();
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children);

      const hook = renderHook(({ ask }: { ask: DashPageAsk }) => useHomeDashboard(app, ID, true, ask), {
        wrapper,
        initialProps: { ask: { page: null } as DashPageAsk },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(hook.result.current.data?.page).toBe('home');

      hook.rerender({ ask: { page: 'kitchen' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(hook.result.current.data?.page).toBe('kitchen');
      expect(asked).toEqual([{ id: ID }, { id: ID, page: 'kitchen' }]);

      // Leave kitchen for 6 minutes (past old 30 s staleTime and past TanStack's default 5 min gcTime).
      hook.rerender({ ask: { page: null } });
      act(() => {
        vi.advanceTimersByTime(6 * 60_000);
        patchDashboardReadings(qc, [
          { value: 'kitchen-thermostat.temperature', reading: { kind: 'number', value: 23.4, unit: '°C' } },
        ]);
      });

      // Returning to kitchen opens immediately with the live temperature and zero refetches.
      hook.rerender({ ask: { page: 'kitchen' } });
      expect(hook.result.current.isPlaceholderData).toBe(false);
      expect(hook.result.current.data?.page).toBe('kitchen');
      expect(
        hook.result.current.data?.values.find((v) => v.value === 'kitchen-thermostat.temperature')?.reading,
      ).toEqual({ kind: 'number', value: 23.4, unit: '°C' });
      expect(asked).toHaveLength(2);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still refetches an invalidated inactive room even if a live value patch touched it before revisit', async () => {
    const base = setup();
    const homeView = (await base.app.call('dashboard', { id: ID })) as DashboardView;
    const kitchenV1 = (await base.app.call('dashboard', { id: ID, page: 'kitchen' })) as DashboardView;
    const kitchenV2: DashboardView = {
      ...kitchenV1,
      dashboard: { ...kitchenV1.dashboard, revision: kitchenV1.dashboard.revision + 1 },
    };
    let kitchenReads = 0;
    const asked: unknown[] = [];
    const app = {
      call: (async (call: string, input: unknown) => {
        if (call !== 'dashboard') return base.app.call(call as never, input as never);
        asked.push(input);
        if ((input as { page?: string }).page === 'kitchen') {
          kitchenReads += 1;
          return kitchenReads === 1 ? kitchenV1 : kitchenV2;
        }
        return homeView;
      }) as typeof base.app.call,
    };
    const qc = makeHomeBoxQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    const hook = renderHook(({ ask }: { ask: DashPageAsk }) => useHomeDashboard(app, ID, true, ask), {
      wrapper,
      initialProps: { ask: { page: 'kitchen' } as DashPageAsk },
    });
    await waitFor(() => expect(hook.result.current.data?.page).toBe('kitchen'));
    hook.rerender({ ask: { page: null } });
    await waitFor(() => expect(hook.result.current.data?.page).toBe('home'));

    // Reconnect / role_changed emits read_again; then a live value patch hits inactive kitchen before revisit.
    act(() => {
      applyHomeLiveEvent(qc, { type: 'read_again', why: 'reopened' });
      patchDashboardReadings(qc, [
        { value: 'kitchen-thermostat.temperature', reading: { kind: 'number', value: 22.5, unit: '°C' } },
      ]);
    });
    await waitFor(() => expect(asked.filter((x) => !('page' in (x as object)))).toHaveLength(2));

    hook.rerender({ ask: { page: 'kitchen' } });
    await waitFor(() =>
      expect(hook.result.current.data?.dashboard.revision).toBe(kitchenV2.dashboard.revision),
    );
    expect(kitchenReads).toBe(2);
  });

  it('refreshes stale disk snapshots even after a live patch and preserves timed widget refresh intervals', async () => {
    const base = setup();
    const homeView = (await base.app.call('dashboard', { id: ID })) as DashboardView;
    vi.useFakeTimers();
    try {
      const openNowPage: DashboardPage = {
        key: 'doors',
        title: 'Doors',
        icon: 'door',
        accent: 'blue',
        room: null,
        bar: false,
        sections: [{ kind: 'open_now', contacts: ['bathroom-window.open'] }],
      };
      const weatherPage: DashboardPage = {
        key: 'weather',
        title: 'Weather',
        icon: 'sun',
        accent: 'blue',
        room: null,
        bar: false,
        sections: [{ kind: 'weather' }],
      };
      const timedDashboard = {
        ...homeView.dashboard,
        pages: [...homeView.dashboard.pages, openNowPage, weatherPage],
      };
      const doorsView: DashboardView = {
        ...homeView,
        dashboard: timedDashboard,
        page: 'doors',
        values: [
          {
            value: 'bathroom-window.open',
            deviceName: 'Bathroom window',
            name: 'Open',
            deviceKind: 'contact',
            room: 'bathroom',
            reading: { kind: 'open', open: false },
            control: null,
            fresh: true,
          },
          {
            value: 'kitchen-thermostat.temperature',
            deviceName: 'Kitchen',
            name: 'Temperature',
            deviceKind: 'climate',
            room: 'kitchen',
            reading: { kind: 'number', value: 21, unit: '°C' },
            control: null,
          },
        ],
      };
      const weatherView: DashboardView = { ...homeView, dashboard: timedDashboard, page: 'weather' };
      const asked: unknown[] = [];
      const app = {
        call: (async (call: string, input: unknown) => {
          if (call !== 'dashboard') return base.app.call(call as never, input as never);
          asked.push(input);
          const page = (input as { page?: string }).page;
          if (page === 'doors') return doorsView;
          if (page === 'weather') return weatherView;
          return homeView;
        }) as typeof base.app.call,
      };
      const qc = makeHomeBoxQueryClient();
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children);

      // Seed disk snapshot (`dataUpdatedAt = 1`), patch a value before mounting live, verify it still refreshes.
      seedHomeStartCache(qc, { dashboard: homeView }, { stale: true });
      const startHook = renderHook(
        ({ enabled }: { enabled: boolean }) => useHomeDashboard(app, ID, enabled, { page: null }),
        { wrapper, initialProps: { enabled: false } },
      );
      act(() => {
        patchDashboardReadings(qc, [
          { value: 'victron-gx.sun', reading: { kind: 'number', value: 999, unit: 'W' } },
        ]);
      });
      startHook.rerender({ enabled: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(asked).toEqual([{ id: ID }]);
      startHook.unmount();

      // Open-now page keeps its 30 s freshness window even when an unrelated live value updates at 20 s.
      const doorsHook = renderHook(({ ask }: { ask: DashPageAsk }) => useHomeDashboard(app, ID, true, ask), {
        wrapper,
        initialProps: { ask: { page: 'doors' } as DashPageAsk },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(asked.filter((x) => (x as { page?: string }).page === 'doors')).toHaveLength(1);
      doorsHook.rerender({ ask: { page: 'weather' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(asked.filter((x) => (x as { page?: string }).page === 'weather')).toHaveLength(1);

      act(() => {
        vi.advanceTimersByTime(20_000);
        patchDashboardReadings(qc, [
          { value: 'kitchen-thermostat.temperature', reading: { kind: 'number', value: 21.5, unit: '°C' } },
        ]);
        vi.advanceTimersByTime(15_000);
      });
      // 35 s since doors fetch: returning to doors refetches, while weather stays fresh (< 300 s).
      doorsHook.rerender({ ask: { page: 'doors' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(asked.filter((x) => (x as { page?: string }).page === 'doors')).toHaveLength(2);
      doorsHook.rerender({ ask: { page: 'weather' } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(asked.filter((x) => (x as { page?: string }).page === 'weather')).toHaveLength(1);

      // Staying on weather for its 300 s refresh interval triggers its timer refetch.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300_000);
      });
      expect(asked.filter((x) => (x as { page?: string }).page === 'weather')).toHaveLength(2);
      doorsHook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefers the start page over an unrelated previous page at the same revision, and prefers a newer revision when available', async () => {
    const base = setup();
    const homeRev3 = (await base.app.call('dashboard', { id: ID })) as DashboardView;
    const livingRev3 = (await base.app.call('dashboard', { id: ID, page: 'living-room' })) as DashboardView;
    const livingRev4: DashboardView = {
      ...livingRev3,
      dashboard: { ...livingRev3.dashboard, revision: livingRev3.dashboard.revision + 1 },
    };
    const homeRev4: DashboardView = {
      ...homeRev3,
      dashboard: { ...homeRev3.dashboard, revision: homeRev3.dashboard.revision + 1 },
    };
    const otherDashboard: DashboardView = {
      ...homeRev4,
      dashboard: { ...homeRev4.dashboard, id: FAKE_DASHBOARD_IDS.overview, revision: 99 },
    };

    const pending = () => new Promise<DashboardView>(() => {});
    const app = {
      call: ((call: string, input: unknown) => {
        if (call === 'dashboard' && (input as { page?: string }).page === 'kitchen') return pending();
        return base.app.call(call as never, input as never);
      }) as typeof base.app.call,
    };

    // Case 1: home (rev 3) and living-room (rev 3, `before`) cached -> cold kitchen prefers start page `home`.
    const qc = makeHomeBoxQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    qc.setQueryData(
      homeAppQueryKey('dashboard', { id: FAKE_DASHBOARD_IDS.overview, page: '' }),
      otherDashboard,
    );
    qc.setQueryData(homeAppQueryKey('dashboard', { id: ID, page: '' }), homeRev3);
    qc.setQueryData(homeAppQueryKey('dashboard', { id: ID, page: 'living-room' }), livingRev3);

    // An unpaged snapshot from before a backup restore must not override this session's layout.
    qc.setQueryData(homeAppQueryKey('dashboard', { id: ID }), homeRev4, { updatedAt: 1 });
    const connection = createFakeHomeApp({ as: 'owner', dashboards: 'family' }).connection.state();
    const start = renderHook(
      () => {
        const read = useHomeDashboard(app, ID, true, { page: null });
        return useHomeDashboardLive(read, connection, null);
      },
      { wrapper },
    );
    expect(start.result.current).toBe(true);
    start.unmount();

    const hook = renderHook(({ ask }: { ask: DashPageAsk }) => useHomeDashboard(app, ID, true, ask), {
      wrapper,
      initialProps: { ask: { page: 'living-room' } as DashPageAsk },
    });
    expect(hook.result.current.data?.page).toBe('living-room');

    hook.rerender({ ask: { page: 'kitchen' } });
    expect(hook.result.current.isPlaceholderData).toBe(true);
    expect(hook.result.current.data?.page).toBe('home');
    expect(hook.result.current.data?.dashboard.id).toBe(ID);

    // Case 2: living-room moves to rev 4 while home is still rev 3 -> cold kitchen prefers latest layout (rev 4).
    qc.setQueryData(homeAppQueryKey('dashboard', { id: ID, page: 'living-room' }), livingRev4);
    const mobilePush = renderHook(() => useHomeDashboard(app, ID, true, { page: 'kitchen' }), { wrapper });
    expect(mobilePush.result.current.isPlaceholderData).toBe(true);
    expect(mobilePush.result.current.data?.page).toBe('living-room');
    expect(mobilePush.result.current.data?.dashboard.revision).toBe(livingRev4.dashboard.revision);

    // Case 3: once home is also at rev 4 -> cold kitchen prefers start page `home` at rev 4.
    qc.setQueryData(homeAppQueryKey('dashboard', { id: ID, page: '' }), homeRev4);
    const mobilePushRev4 = renderHook(() => useHomeDashboard(app, ID, true, { page: 'kitchen' }), {
      wrapper,
    });
    expect(mobilePushRev4.result.current.isPlaceholderData).toBe(true);
    expect(mobilePushRev4.result.current.data?.page).toBe('home');
    expect(mobilePushRev4.result.current.data?.dashboard.revision).toBe(homeRev4.dashboard.revision);
  });
});

describe('useHomeRoomPageWarmup', () => {
  it('conservatively warms at most two room pages after idle, never downloads the whole house, and cancels on navigation', () => {
    vi.useFakeTimers();
    try {
      const qc = makeHomeBoxQueryClient();
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children);
      const home = manyRoomDashboardView(10, 'home', 1);
      qc.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      const prefetch = vi.fn();

      // Disabled while not live/ready: does nothing.
      const hook = renderHook(
        ({ view, pageKey, enabled }: { view: DashboardView; pageKey: string | null; enabled: boolean }) =>
          useHomeRoomPageWarmup(view, pageKey, enabled, prefetch),
        { wrapper, initialProps: { view: home, pageKey: null as string | null, enabled: false } },
      );
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(prefetch).not.toHaveBeenCalled();

      // Enabled, then user navigates away before idle expires: cancelled with zero prefetches.
      hook.rerender({ view: home, pageKey: null, enabled: true });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS - 1);
      });
      expect(prefetch).not.toHaveBeenCalled();
      hook.rerender({ view: home, pageKey: 'room-5', enabled: false });
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(prefetch).not.toHaveBeenCalled();

      // Back on start page and idle: warms only the top two non-bar rooms, staggered.
      hook.rerender({ view: home, pageKey: null, enabled: true });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS);
      });
      expect(prefetch.mock.calls.map((c) => c[0])).toEqual(['room-1']);
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetch.mock.calls.map((c) => c[0])).toEqual(['room-1', 'room-2']);
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(prefetch).toHaveBeenCalledTimes(2);
      expect(prefetch).not.toHaveBeenCalledWith('lights');
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tracks recent frequent room visits per QueryClient, ignores live patches, and re-warms hot rooms after invalidation', () => {
    vi.useFakeTimers();
    try {
      const qcA = makeHomeBoxQueryClient();
      const qcB = makeHomeBoxQueryClient();
      const wrap =
        (qc: QueryClient) =>
        ({ children }: { children: ReactNode }) =>
          createElement(QueryClientProvider, { client: qc }, children);

      const home = manyRoomDashboardView(10, 'home', 1);
      qcA.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      qcB.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      const room7 = manyRoomDashboardView(10, 'room-7', 1);
      const room9 = manyRoomDashboardView(10, 'room-9', 1);
      const room4 = manyRoomDashboardView(10, 'room-4', 1);
      const prefetchA = vi.fn();

      const hookA = renderHook(
        ({
          view,
          pageKey,
          enabled,
          fn,
        }: {
          view: DashboardView;
          pageKey: string | null;
          enabled: boolean;
          fn: (k: string) => void;
        }) => useHomeRoomPageWarmup(view, pageKey, enabled, fn),
        {
          wrapper: wrap(qcA),
          initialProps: {
            view: room7,
            pageKey: 'room-7' as string | null,
            enabled: true,
            fn: prefetchA as (k: string) => void,
          },
        },
      );
      // Multiple live patches on room-7 do not double-count its visit.
      hookA.rerender({
        view: { ...room7, values: [] },
        pageKey: 'room-7',
        enabled: true,
        fn: (k) => prefetchA(k),
      });
      hookA.rerender({
        view: { ...room7, values: [] },
        pageKey: 'room-7',
        enabled: true,
        fn: (k) => prefetchA(k),
      });
      // Visit room-4 once, room-9 once, then room-7 a second time -> hot order is room-7 (2), room-9 (1, newer), room-4 (1).
      hookA.rerender({ view: room4, pageKey: 'room-4', enabled: true, fn: prefetchA });
      hookA.rerender({ view: room9, pageKey: 'room-9', enabled: true, fn: prefetchA });
      hookA.rerender({ view: room7, pageKey: 'room-7', enabled: true, fn: prefetchA });

      // Return to start page: warms hot rooms room-7 and room-9 (not room-1/room-2/room-4).
      hookA.rerender({ view: home, pageKey: null, enabled: true, fn: prefetchA });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetchA.mock.calls.map((c) => c[0])).toEqual(['room-7', 'room-9']);

      // Live sensor patches (new view reference + inline prefetch callback) trigger zero redundant reads.
      prefetchA.mockClear();
      for (let i = 0; i < 5; i++) {
        hookA.rerender({
          view: { ...home, values: [] },
          pageKey: null,
          enabled: true,
          fn: (k) => prefetchA(k),
        });
      }
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(prefetchA).not.toHaveBeenCalled();

      // Another QueryClient is completely isolated and never inherits qcA's hot rooms.
      const prefetchB = vi.fn();
      const hookB = renderHook(() => useHomeRoomPageWarmup(home, null, true, prefetchB), {
        wrapper: wrap(qcB),
      });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetchB.mock.calls.map((c) => c[0])).toEqual(['room-1', 'room-2']);
      hookB.unmount();

      // Seed room-7 and room-9 into qcA as fresh -> invalidating dashboard re-warms only those hot rooms.
      qcA.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      qcA.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: 'room-7' }), room7);
      qcA.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: 'room-9' }), room9);
      prefetchA.mockClear();
      act(() => {
        void qcA.invalidateQueries({ queryKey: homeAppQueryKey('dashboard') });
      });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetchA).not.toHaveBeenCalled();
      // Wait until the new start page confirms which rooms the person can still open.
      act(() => {
        qcA.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetchA.mock.calls.map((c) => c[0])).toEqual(['room-7', 'room-9']);

      // Clearing QueryClient (e.g. refusal/removal/sign-out) wipes visit history too.
      prefetchA.mockClear();
      act(() => {
        qcA.clear();
      });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetchA).not.toHaveBeenCalled();
      // A new live start on this client uses the first rooms, with no history from the old session.
      act(() => {
        qcA.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetchA.mock.calls.map((c) => c[0])).toEqual(['room-1', 'room-2']);
      hookA.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips whole 2.14 dashboards and skips background warming while the document is hidden', () => {
    vi.useFakeTimers();
    const prevVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    try {
      const qc = makeHomeBoxQueryClient();
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children);

      // Whole dashboard (2.14, `page === undefined`) never triggers room prefetches.
      const whole = { ...manyRoomDashboardView(6, 'home', 1), page: undefined };
      const prefetchWhole = vi.fn();
      const wholeHook = renderHook(() => useHomeRoomPageWarmup(whole, null, true, prefetchWhole), {
        wrapper,
      });
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(prefetchWhole).not.toHaveBeenCalled();
      wholeHook.unmount();

      // Hidden tab pauses warmup until visible again.
      let state: DocumentVisibilityState = 'hidden';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      const home = manyRoomDashboardView(6, 'home', 1);
      qc.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      const prefetch = vi.fn();
      const hiddenHook = renderHook(() => useHomeRoomPageWarmup(home, null, true, prefetch), { wrapper });
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(prefetch).not.toHaveBeenCalled();

      state = 'visible';
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetch.mock.calls.map((c) => c[0])).toEqual(['room-1', 'room-2']);
      hiddenHook.unmount();
    } finally {
      if (prevVisibility) Object.defineProperty(document, 'visibilityState', prevVisibility);
      else delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
      vi.useRealTimers();
    }
  });

  it('works end-to-end with useHomeDashboard and useHomeDashboardPrefetch without redundant reads on tap or live patches', async () => {
    const base = setup();
    const views = new Map<string, DashboardView>([
      ['home', (await base.app.call('dashboard', { id: ID })) as DashboardView],
      ['kitchen', (await base.app.call('dashboard', { id: ID, page: 'kitchen' })) as DashboardView],
      ['living-room', (await base.app.call('dashboard', { id: ID, page: 'living-room' })) as DashboardView],
    ]);
    vi.useFakeTimers();
    try {
      const asked: unknown[] = [];
      const app = {
        call: (async (call: string, input: unknown) => {
          if (call !== 'dashboard') return base.app.call(call as never, input as never);
          asked.push(input);
          const page = (input as { page?: string }).page ?? 'home';
          return views.get(page) ?? views.get('home');
        }) as typeof base.app.call,
      };
      const qc = makeHomeBoxQueryClient();
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children);

      const hook = renderHook(
        ({ pageKey }: { pageKey: string | null }) => {
          const read = useHomeDashboard(app, ID, true, { page: pageKey });
          const readAhead = useHomeDashboardPrefetch(app, ID, true);
          const view = read.data;
          const firstKey = view?.dashboard.pages[0]?.key;
          const prefetch = (key: string) => readAhead(key === firstKey ? null : key);
          useHomeRoomPageWarmup(
            view ?? (views.get('home') as DashboardView),
            pageKey,
            Boolean(view && dashResolves(view, pageKey)),
            prefetch,
          );
          return { read, prefetch };
        },
        { wrapper, initialProps: { pageKey: null as string | null } },
      );

      // Start page loads, then idle warmup prefetches kitchen and living-room.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(asked).toEqual([{ id: ID }]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(asked).toEqual([{ id: ID }, { id: ID, page: 'kitchen' }, { id: ID, page: 'living-room' }]);

      // Live value patches arrive, then user hovers and taps kitchen 45 s later: instant, zero extra fetches.
      await act(async () => {
        vi.advanceTimersByTime(45_000);
        patchDashboardReadings(qc, [
          { value: 'kitchen-thermostat.temperature', reading: { kind: 'number', value: 24.1, unit: '°C' } },
          { value: 'victron-gx.sun', reading: { kind: 'number', value: 3200, unit: 'W' } },
        ]);
      });
      act(() => hook.result.current.prefetch('kitchen'));
      hook.rerender({ pageKey: 'kitchen' });
      expect(hook.result.current.read.isPlaceholderData).toBe(false);
      expect(hook.result.current.read.data?.page).toBe('kitchen');
      expect(
        hook.result.current.read.data?.values.find((v) => v.value === 'kitchen-thermostat.temperature')
          ?.reading,
      ).toEqual({ kind: 'number', value: 24.1, unit: '°C' });

      // Return to home after another 45 s and visit living-room: zero extra fetches.
      await act(async () => {
        vi.advanceTimersByTime(45_000);
      });
      hook.rerender({ pageKey: null });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      hook.rerender({ pageKey: 'living-room' });
      expect(hook.result.current.read.isPlaceholderData).toBe(false);
      expect(hook.result.current.read.data?.page).toBe('living-room');
      expect(asked).toHaveLength(3);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not repeatedly prefetch aged timed rooms while start page polls every 30 s, yet keeps explicit intent, tap, invalidation, cold and outdated-layout refreshes', async () => {
    const base = setup();
    const homeBase = (await base.app.call('dashboard', { id: ID })) as DashboardView;
    const kitchenBase = (await base.app.call('dashboard', { id: ID, page: 'kitchen' })) as DashboardView;
    const livingBase = (await base.app.call('dashboard', { id: ID, page: 'living-room' })) as DashboardView;

    const withTimedSections = (revision: number) => {
      const pages: DashboardPage[] = homeBase.dashboard.pages.map((p) => {
        if (p.key === 'home') {
          return {
            ...p,
            sections: [...p.sections, { kind: 'open_now', contacts: ['bathroom-window.open'] }],
          };
        }
        if (p.key === 'kitchen') {
          return {
            ...p,
            sections: [...p.sections, { kind: 'open_now', contacts: ['bathroom-window.open'] }],
          };
        }
        if (p.key === 'living-room') {
          return { ...p, sections: [...p.sections, { kind: 'weather' }] };
        }
        return p;
      });
      const dashboard = { ...homeBase.dashboard, revision, pages };
      return new Map<string, DashboardView>([
        ['home', { ...homeBase, dashboard, page: 'home' }],
        ['kitchen', { ...kitchenBase, dashboard, page: 'kitchen' }],
        ['living-room', { ...livingBase, dashboard, page: 'living-room' }],
      ]);
    };

    vi.useFakeTimers();
    try {
      let revision = 1;
      let views = withTimedSections(revision);
      let holdPage: { page: string; resolve: (view: DashboardView) => void } | null = null;
      let holdNextPage: string | null = null;
      const asked: { id: string; page?: string }[] = [];
      const app = {
        call: (async (call: string, input: unknown) => {
          if (call !== 'dashboard') return base.app.call(call as never, input as never);
          const req = input as { id: string; page?: string };
          asked.push(req);
          const page = req.page ?? 'home';
          if (holdNextPage === page) {
            holdNextPage = null;
            return new Promise<DashboardView>((resolve) => {
              holdPage = { page, resolve };
            });
          }
          return views.get(page) ?? views.get('home');
        }) as typeof base.app.call,
      };

      const countFor = (page?: string) => asked.filter((r) => r.page === page).length;
      const qc = makeHomeBoxQueryClient();
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children);

      // A routine refresh keeps the current page live. Also simulate briefly hiding the screen on each poll.
      const connection = createFakeHomeApp({ as: 'owner', dashboards: 'family' }).connection.state();
      const hook = renderHook(
        ({ pageKey, toggleOnFetch }: { pageKey: string | null; toggleOnFetch: boolean }) => {
          const read = useHomeDashboard(app, ID, true, { page: pageKey });
          const readAhead = useHomeDashboardPrefetch(app, ID, true);
          const view = read.data;
          const firstKey = view?.dashboard.pages[0]?.key;
          const prefetch = (key: string) => readAhead(key === firstKey ? null : key);
          const live = useHomeDashboardLive(read, connection, pageKey);
          const visible = !toggleOnFetch || read.fetchStatus === 'idle';
          useHomeRoomPageWarmup(
            view ?? (views.get('home') as DashboardView),
            pageKey,
            Boolean(view && live && visible && dashResolves(view, pageKey)),
            prefetch,
          );
          return { read, prefetch, live };
        },
        { wrapper, initialProps: { pageKey: null as string | null, toggleOnFetch: true } },
      );

      // Initial start load + idle warmup of both timed rooms (30 s kitchen + 300 s living-room).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(countFor(undefined)).toBe(1);
      expect(countFor('kitchen')).toBe(1);
      expect(countFor('living-room')).toBe(1);

      // Stay on start page for 6 minutes (12 x 30 s polls, crossing both 30 s and 300 s timed windows):
      // first 6 polls with enabled toggling on fetchStatus (real callers), next 6 with enabled staying true.
      const warmupWindow = ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS;
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000 - warmupWindow);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(warmupWindow);
        });
      }
      hook.rerender({ pageKey: null, toggleOnFetch: false });
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000 - warmupWindow);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(warmupWindow);
        });
      }
      expect(countFor(undefined)).toBe(13);
      expect(countFor('kitchen')).toBe(1);
      expect(countFor('living-room')).toBe(1);
      hook.rerender({ pageKey: null, toggleOnFetch: true });

      // Explicit intent (`prefetch` on hover/press-in) still refreshes aged timed kitchen (> 30 s).
      await act(async () => {
        hook.result.current.prefetch('kitchen');
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(countFor('kitchen')).toBe(2);

      // Tapping aged timed living-room (> 300 s) still refreshes it and keeps controls non-live during refresh.
      holdNextPage = 'living-room';
      hook.rerender({ pageKey: 'living-room', toggleOnFetch: true });
      expect(hook.result.current.read.isPlaceholderData).toBe(false);
      expect(hook.result.current.read.fetchStatus).toBe('fetching');
      expect(hook.result.current.live).toBe(false);
      expect(countFor('living-room')).toBe(2);
      await act(async () => {
        holdPage?.resolve(views.get('living-room') as DashboardView);
        holdPage = null;
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(hook.result.current.live).toBe(true);

      // Visit kitchen too so both rooms are tracked as hot, then test cold, outdated-layout and invalidation warmups.
      hook.rerender({ pageKey: 'kitchen', toggleOnFetch: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(countFor('kitchen')).toBe(2);

      // Return to start page: newly cold (removed) hot room is still warmed.
      qc.removeQueries({ queryKey: homeAppQueryKey('dashboard', { id: ID, page: 'kitchen' }), exact: true });
      hook.rerender({ pageKey: null, toggleOnFetch: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(warmupWindow);
      });
      expect(countFor('kitchen')).toBe(3);
      expect(countFor('living-room')).toBe(2);

      // Outdated layout (`revision` bump on start page) re-warms outdated hot rooms.
      revision = 2;
      views = withTimedSections(revision);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(warmupWindow);
      });
      expect(countFor('kitchen')).toBe(4);
      expect(countFor('living-room')).toBe(3);

      // Invalidation (`read_again`) waits for start confirmation before re-warming hot rooms.
      holdNextPage = 'home';
      await act(async () => {
        applyHomeLiveEvent(qc, { type: 'read_again', why: 'reopened' });
        await vi.advanceTimersByTimeAsync(warmupWindow);
      });
      expect(countFor('kitchen')).toBe(4);
      expect(countFor('living-room')).toBe(3);
      await act(async () => {
        holdPage?.resolve(views.get('home') as DashboardView);
        holdPage = null;
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(warmupWindow);
      });
      expect(countFor('kitchen')).toBe(5);
      expect(countFor('living-room')).toBe(4);

      // Fast invalidation + same-revision start confirmation within one batch still re-warms hot rooms.
      hook.rerender({ pageKey: null, toggleOnFetch: false });
      await act(async () => {
        applyHomeLiveEvent(qc, { type: 'read_again', why: 'reopened' });
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(warmupWindow);
      });
      expect(countFor('kitchen')).toBe(6);
      expect(countFor('living-room')).toBe(5);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts each room entry once even when enabled toggles repeatedly during refreshes', () => {
    vi.useFakeTimers();
    try {
      const qc = makeHomeBoxQueryClient();
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: qc }, children);
      const home = manyRoomDashboardView(10, 'home', 1);
      const room4 = manyRoomDashboardView(10, 'room-4', 1);
      const room7 = manyRoomDashboardView(10, 'room-7', 1);
      const room9 = manyRoomDashboardView(10, 'room-9', 1);
      qc.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
      const prefetch = vi.fn();

      const hook = renderHook(
        ({ view, pageKey, enabled }: { view: DashboardView; pageKey: string | null; enabled: boolean }) =>
          useHomeRoomPageWarmup(view, pageKey, enabled, prefetch),
        { wrapper, initialProps: { view: room7, pageKey: 'room-7' as string | null, enabled: true } },
      );

      // Simulate 3 timed-widget refreshes while staying on room-7 (enabled toggles false -> true each time).
      for (let i = 0; i < 3; i++) {
        hook.rerender({ view: room7, pageKey: 'room-7', enabled: false });
        hook.rerender({ view: { ...room7, values: [] }, pageKey: 'room-7', enabled: true });
      }

      // Actually enter room-4 twice and room-9 twice.
      hook.rerender({ view: home, pageKey: null, enabled: true });
      hook.rerender({ view: room4, pageKey: 'room-4', enabled: true });
      hook.rerender({ view: home, pageKey: null, enabled: true });
      hook.rerender({ view: room4, pageKey: 'room-4', enabled: true });
      hook.rerender({ view: home, pageKey: null, enabled: true });
      hook.rerender({ view: room9, pageKey: 'room-9', enabled: true });
      hook.rerender({ view: home, pageKey: null, enabled: true });
      hook.rerender({ view: room9, pageKey: 'room-9', enabled: true });

      // Return to start: room-9 (2) and room-4 (2) must outrank room-7 (1 real entry, not 4).
      prefetch.mockClear();
      hook.rerender({ view: home, pageKey: null, enabled: true });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetch.mock.calls.map((c) => c[0])).toEqual(['room-9', 'room-4']);

      // Leaving and genuinely re-entering room-7 twice more brings it to 3 entries (now #1).
      hook.rerender({ view: room7, pageKey: 'room-7', enabled: true });
      hook.rerender({ view: home, pageKey: null, enabled: true });
      hook.rerender({ view: room7, pageKey: 'room-7', enabled: true });
      prefetch.mockClear();
      hook.rerender({ view: home, pageKey: null, enabled: true });
      act(() => {
        vi.advanceTimersByTime(ROOM_WARMUP_IDLE_MS + ROOM_WARMUP_STAGGER_MS);
      });
      expect(prefetch.mock.calls.map((c) => c[0])).toEqual(['room-7', 'room-9']);
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores unrelated cache notifications and does not subscribe to QueryCache while off the start page', () => {
    const qc = makeHomeBoxQueryClient();
    const cache = qc.getQueryCache();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    const home = manyRoomDashboardView(6, 'home', 1);
    const room1 = manyRoomDashboardView(6, 'room-1', 1);
    qc.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }), home);
    const prefetch = vi.fn();

    let renders = 0;
    const subscribeSpy = vi.spyOn(cache, 'subscribe');
    const hook = renderHook(
      ({ view, pageKey }: { view: DashboardView; pageKey: string | null }) => {
        renders += 1;
        useHomeRoomPageWarmup(view, pageKey, true, prefetch);
      },
      { wrapper, initialProps: { view: home, pageKey: null as string | null } },
    );

    const startHash = cache.find({
      queryKey: homeAppQueryKey('dashboard', { id: home.dashboard.id, page: '' }),
      exact: true,
    })?.queryHash;
    expect(startHash).toBeDefined();

    const rendersBefore = renders;
    const getSpy = vi.spyOn(cache, 'get');
    const getStateSpy = vi.spyOn(qc, 'getQueryState');
    act(() => {
      for (let i = 0; i < 25; i++) {
        qc.setQueryData(homeAppQueryKey('overview'), { seq: i });
        qc.setQueryData(homeAppQueryKey('dashboard', { id: home.dashboard.id, page: 'room-2' }), {
          ...room1,
          page: 'room-2',
        });
      }
    });
    expect(renders).toBe(rendersBefore);
    expect(getSpy.mock.calls.filter(([hash]) => hash === startHash)).toHaveLength(0);
    expect(getStateSpy).not.toHaveBeenCalled();

    // Moving off the start page unsubscribes from QueryCache so unrelated notifications do zero work.
    getSpy.mockClear();
    getStateSpy.mockClear();
    hook.rerender({ view: room1, pageKey: 'room-1' });
    act(() => {
      for (let i = 0; i < 25; i++) {
        qc.setQueryData(homeAppQueryKey('overview'), { seq: 100 + i });
      }
    });
    expect(getSpy.mock.calls.filter(([hash]) => hash === startHash)).toHaveLength(0);
    expect(getStateSpy).not.toHaveBeenCalled();
    hook.unmount();

    // Mounting directly on a room page does not attach a QueryCache subscription.
    subscribeSpy.mockClear();
    const roomHook = renderHook(() => useHomeRoomPageWarmup(room1, 'room-1', true, prefetch), { wrapper });
    expect(subscribeSpy).not.toHaveBeenCalled();
    roomHook.unmount();
  });
});
