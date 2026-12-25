/**
 * Opening a Home page again (an app start on a Home box this phone opened before): the page shows the saved copy while
 * the session is being set up, and nothing on it changes into something else or says the home is offline before the
 * live page is there. An earlier visit opens the page and saves the start copy; the start again is `connecting`, gets
 * the saved copy back after a moment, and opens (or fails) later.
 */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { homeBoxWords } from '@whombat/client/home-box';
import {
  type HomeConnection,
  type HomeStartSnapshot,
  homeEnergyPricesWords,
  homeHouseholdWords,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomeApp } from '@whombat/client/home-box-app/fake';
import { homeAppQueryKey } from '@whombat/client/home-box-app/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { Profiler, type ReactNode, useLayoutEffect } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { HomeBoxStart } from '../screens/homeBox/dashboards/DashboardScreen';
import { HomeScreen } from '../screens/homeBox/HomeScreen';
import { deferred } from '../test/deferred';
import { advancePhoneClock, startPhoneClock, until } from '../test/phoneClock';
import { renderOnPhone } from '../test/render';
import { type HomeDevice, HomeDeviceContext } from './device';
import { dropAllHeldHomeBoxes } from './held';
import { HomeBoxScope } from './scope';
import { memoryHomeIdentityStore } from './stores';

const ctl = vi.hoisted(() => ({
  conn: null as unknown,
  fake: null as unknown,
  saved: null as string | null,
  load: Promise.resolve(),
  saving: true,
}));

vi.mock('@whombat/client/home-box-app', async (original) => {
  const real = await original<typeof import('@whombat/client/home-box-app')>();
  return { ...real, createHomeConnection: () => ctl.conn };
});

vi.mock('./startCache', async (original) => {
  const real = await original<typeof import('./startCache')>();
  const ha = await import('@whombat/client/home-box-app');
  return {
    ...real,
    prefetchHomeStartSnapshot: () => {},
    clearHomeStartSnapshot: async () => {},
    onHomeStartCacheWipe: () => () => {},
    loadHomeStartSnapshot: async (box: string) => {
      await ctl.load;
      return ctl.saved ? ha.readHomeStartSnapshot(JSON.parse(ctl.saved), box, Date.now()) : null;
    },
    saveHomeStartSnapshot: async (
      box: string,
      qc: QueryClient,
      options: { api?: never; nowMs?: number } | undefined,
    ) => {
      if (!ctl.saving) return;
      const snap = ha.extractHomeStartSnapshot(qc, box, options ?? {});
      if (!snap) return;
      // Merge with what was saved: as a 2.18+ Home box keeps the start reads live in `app_welcome.start`.
      const before = ctl.saved ? (JSON.parse(ctl.saved) as HomeStartSnapshot) : null;
      const merged: HomeStartSnapshot = before
        ? {
            ...before,
            ...snap,
            start: { ...before.start, ...snap.start },
            ...((snap.targets ?? before.targets) ? { targets: snap.targets ?? before.targets } : {}),
            ...((snap.plans ?? before.plans) ? { plans: snap.plans ?? before.plans } : {}),
          }
        : snap;
      ctl.saved = ha.serializeHomeStartSnapshot(merged);
    },
  };
});

vi.mock('./recoveryFiles', () => ({
  saveHomeKit: vi.fn(async () => true),
  pickHomeKit: vi.fn(async () => null),
}));
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, TextInput, View } = await import('react-native');
  return {
    Card: ({ children }: { children: ReactNode }) => createElement(View, null, children),
    ErrorLine: ({ text }: { text?: string | null }) =>
      text ? createElement(Text, null, `[Error] ${text}`) : null,
    Note: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    IconTile: () => null,
    LinkRow: ({ title }: { title: string }) => createElement(Text, null, title),
    Row: ({ title }: { title: string }) => createElement(Text, null, title),
    Field: ({
      label,
      value,
      onChangeText,
    }: {
      label: string;
      value: string;
      onChangeText: (v: string) => void;
    }) => createElement(TextInput, { accessibilityLabel: label, value, onChangeText }),
  };
});
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
  useNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true, setParams: () => {} }),
  useRoute: () => ({ params: {} }),
  StackActions: { replace: () => ({}) },
}));
vi.mock('../managed/remoteHelpFiles', () => ({ transcriptFiles: {} }));
vi.mock('../settings/SettingsPageFrame', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    SettingsPage: ({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) =>
      createElement(
        View,
        null,
        createElement(Text, null, title),
        lead ? createElement(Text, null, lead) : null,
        children,
      ),
    useSettingsScroll: () => ({ current: null }),
  };
});
vi.mock('../ui/place', async () => {
  const { createElement } = await import('react');
  const { Text: T } = await import('react-native');
  return {
    PlaceState: ({ title, line }: { title: string; line?: string | null }) =>
      createElement(T, null, `[PlaceState] ${title}${line ? ` — ${line}` : ''}`),
  };
});
vi.mock('../ui/headers', async () => {
  const { createContext, createElement } = await import('react');
  const { Text: T, View } = await import('react-native');
  return {
    BackBar: ({ label, right }: { label: string; right?: ReactNode }) =>
      createElement(View, null, createElement(T, null, `‹ ${label}`), right ?? null),
    ScreenStripContext: createContext<ReactNode>(null),
    StripAboveContext: createContext(false),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../screens/homeBox/HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('../screens/homeBox/TabsFade', () => ({ TabsFade: () => null, TABS_FADE: 22 }));
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../live/HomeWidgetBridge', () => ({ HomeWidgetBridge: () => null }));
vi.mock('./HomeAppChannel', () => ({ HomeAppChannel: () => null }));
vi.mock('./moveAiDone', () => ({ HomeMoveAiDoneHere: () => null }));
vi.mock('../../modules/whombat-battery', () => ({ readPhoneBattery: async () => null }));
vi.mock('./appSensorsHere', () => ({
  HomeAppSensorsHere: () => null,
  homeVersionOf: (here: { state: { phase: string; api?: unknown }; version?: unknown }) =>
    here.state.phase === 'open' ? here.state.api : (here.version ?? null),
  useAppInFront: () => true,
  useHalfMinuteClock: () => Date.now(),
}));
vi.mock('./notify', () => ({
  useHomePhoneNotify: () => null,
  subscribeHomePhoneTap: () => () => {},
  takeHomePhoneTap: () => null,
  homePushRoute: () => null,
  forgetHomePhonePush: vi.fn(async () => {}),
}));
vi.mock('./network', () => ({ currentHomeNetwork: () => null, subscribeHomeNetwork: () => () => {} }));
vi.mock('../../modules/whombat-live', () => ({ WhombatLive: { clearHomeWidget: vi.fn(async () => {}) } }));
vi.mock('../managed/lastBox', () => ({ notePhoneLastBox: vi.fn() }));
vi.mock('./entries', () => ({
  useHomeBoxes: () => {
    const fake = ctl.fake as FakeHomeApp | null;
    return { entries: fake ? [fake.entry()] : [], refresh: () => {} };
  },
}));

const H = homeHouseholdWords('en');
const W = homeBoxWords('en');
/** The household tabs' offline notice, without its time. */
const OFFLINE = H.state.offline.split('{stamp}')[0] ?? H.state.offline;
/** A tab only Home as it was before 2.13 has. */
const OLD_TAB = W.tabs.compare;

afterEach(() => {
  dropAllHeldHomeBoxes();
});

function phone(): HomeDevice {
  return {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: null,
  };
}

const nav = () =>
  ({
    canGoBack: () => true,
    goBack: () => {},
    navigate: () => {},
    push: () => {},
    setParams: () => {},
    replace: () => {},
  }) as never;

function Probe({ observe }: { observe: (qc: QueryClient) => () => void }) {
  const qc = useQueryClient();
  useLayoutEffect(() => observe(qc), [observe, qc]);
  return null;
}

function start(tab?: string): ReactNode {
  const n = nav();
  return (
    <HomeBoxStart
      navigation={n}
      tab={tab}
      page={undefined}
      fallback={
        <HomeScreen navigation={n} route={{ key: 'k', name: 'Home', params: tab ? { tab } : {} } as never} />
      }
    />
  );
}

/** The Home box's connection, held at `connecting` until `open` (or `fail`); its calls are counted. */
function slow(inner: HomeConnection) {
  const opened = inner.state();
  let current: ReturnType<HomeConnection['state']> = { phase: 'connecting' };
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const real = inner.session();
  const counted =
    real &&
    new Proxy(real, {
      get(t, p, r) {
        if (p === 'call')
          return (name: string, input: unknown) => {
            calls.push(`${name} (${current.phase})`);
            return t.call(name as never, input as never);
          };
        return Reflect.get(t, p, r);
      },
    });
  const set = (next: ReturnType<HomeConnection['state']>) => {
    current = next;
    for (const l of [...listeners]) l();
  };
  const wrapped: HomeConnection = {
    ...inner,
    state: () => current,
    session: () => (current.phase === 'open' ? counted : null),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {},
  };
  return {
    wrapped,
    calls,
    open: () => set(opened),
    fail: () => set({ phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null }),
  };
}

function inside(device: HomeDevice, page: ReactNode) {
  return (
    <HomeDeviceContext.Provider value={device}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        <HomeBoxScope box={(ctl.fake as FakeHomeApp).box}>{page}</HomeBoxScope>
      </BurrowProvider>
    </HomeDeviceContext.Provider>
  );
}

const has = (frame: string[], text: string) => frame.some((t) => t.includes(text));
/** The start dashboard (the fake home's “Family”), first on the screen. */
const dash = (texts: string[]) => texts[0] === 'Family';

/**
 * Visits the page once with the session open (the saved copy is made then), then opens the app on it again: what the
 * screen shows, frame by frame, until a while after the session opens (or fails), and the reads that failed meanwhile.
 */
async function again(
  tab: 'energy' | undefined,
  settled: (texts: string[]) => boolean,
  end: 'open' | 'fail' = 'open',
  minor?: number,
) {
  startPhoneClock();
  const fake = createFakeHomeApp({ minor, as: 'owner', dashboards: 'family', household: 'ready' });
  ctl.fake = fake;
  ctl.saved = null;
  ctl.saving = true;
  ctl.load = Promise.resolve();
  const device = phone();
  ctl.conn = fake.connection;
  async function visit(element: ReactNode, done: (texts: string[]) => boolean) {
    const first = await renderOnPhone(inside(device, element), { inner: createFixtureFetch() });
    try {
      await until(first, () => done(first.texts()), 3000);
      // Let the held box debounce the last read and save it before the app closes.
      await advancePhoneClock(700);
    } finally {
      await first.unmount();
      dropAllHeldHomeBoxes();
    }
  }
  // An Energy tab needs the dashboard saved too, so the app knows which Home to open.
  if (tab) await visit(start(), dash);
  await visit(start(tab), settled);
  const saved = ctl.saved ? (JSON.parse(ctl.saved) as HomeStartSnapshot) : null;
  ctl.saving = false;

  const conn = slow(fake.connection);
  ctl.conn = conn.wrapped;
  const frames: string[][] = [];
  const failed: string[] = [];
  const read = deferred();
  ctl.load = read.promise;
  const watch: { qc?: QueryClient } = {};
  const observe = (qc: QueryClient) => {
    watch.qc = qc;
    return qc.getQueryCache().subscribe((e) => {
      if (e.type === 'updated' && e.action.type === 'error')
        failed.push(`${JSON.stringify(e.query.queryKey.slice(2))} while ${conn.wrapped.state().phase}`);
    });
  };
  // Let React commit between timer callbacks. A single act around the whole delay can batch a wrong page away.
  const observeFor = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 20) await advancePhoneClock(Math.min(20, ms - elapsed));
  };
  const note = () => {
    const now = view.texts();
    if (now.join('|') !== frames.at(-1)?.join('|')) frames.push(now);
  };
  const view = await renderOnPhone(null, { inner: createFixtureFetch() });
  try {
    await view.rerender(
      inside(
        device,
        <>
          <Probe observe={observe} />
          <Profiler id="page" onRender={note}>
            {start(tab)}
          </Profiler>
        </>,
      ),
    );
    await until(view, () => !!watch.qc);
    const dashboards = () => watch.qc?.getQueryState(homeAppQueryKey('dashboards'))?.dataUpdatedAt;
    expect(dashboards() ?? 0).toBe(0);
    await act(async () => read.resolve());
    await observeFor(400);
    expect(dashboards()).toBe(1);
    if (!tab) expect(dash(view.texts())).toBe(true);
    const connecting = frames.length;
    await act(async () => {
      if (end === 'open') conn.open();
      else conn.fail();
    });
    await observeFor(600);
    if (end === 'open') {
      await until(view, () => settled(view.texts()), 3000);
      if (!tab) expect(dashboards()).toBeGreaterThan(1);
    } else {
      expect(dashboards()).toBe(1);
    }
    return { saved, frames, connecting, failed, calls: conn.calls };
  } finally {
    await view.unmount();
  }
}

describe('a Home page opened again while Home connects', () => {
  it('shows the start dashboard from the saved copy at once, and reads it once when Home opens', async () => {
    const run = await again(undefined, dash);
    expect(run.saved?.start.dashboards).toBeDefined();
    const drawn = run.frames.filter((f) => f.length > 0);
    // Nothing but the start dashboard: never Home as it was, nor a page saying the Home box is out of reach.
    expect(drawn.every(dash)).toBe(true);
    expect(run.failed).toEqual([]);
    expect(run.calls.filter((c) => c.startsWith('dashboards '))).toEqual(['dashboards (open)']);
  }, 20_000);

  it('keeps a household tab saved, not offline and with its tabs, while Home connects and reads it again', async () => {
    const energy = (texts: string[]) => texts.includes(H.energy.cost);
    const run = await again('energy', energy, 'open', 47);
    const drawn = run.frames.filter((f) => f.length > 0);
    expect(drawn.some(energy)).toBe(true);
    for (const frame of drawn) {
      expect(has(frame, OFFLINE)).toBe(false);
      expect(frame.includes(OLD_TAB)).toBe(false);
      // The price wasn't saved: it is being asked for, never “isn't set”.
      expect(frame.includes(H.energy.costMissing)).toBe(false);
    }
    // Before Home opens, the saved tab is there with its price being asked for.
    expect(run.frames.slice(0, run.connecting).some((f) => f.includes(H.energy.costAsking))).toBe(true);
    expect(run.failed).toEqual([]);
  }, 20_000);

  it('waits for the session before asking for current prices on a saved Energy tab', async () => {
    const p = homeEnergyPricesWords('en');
    const run = await again('energy', (texts) => texts.includes(p.now));
    const connecting = run.frames.slice(0, run.connecting);
    expect(connecting.some((frame) => frame.includes(p.title) && frame.includes(p.loading))).toBe(true);
    for (const frame of run.frames) {
      expect(has(frame, OFFLINE)).toBe(false);
      expect(frame).not.toContain(p.offline);
      expect(frame).not.toContain(OLD_TAB);
      expect(frame).not.toContain(H.energy.costMissing);
    }
    expect(run.calls.filter((c) => c.startsWith('energy.prices '))).toEqual(['energy.prices (open)']);
    expect(run.frames.at(-1)).toContain(p.now);
    expect(run.failed).toEqual([]);
  }, 20_000);

  it('keeps the start dashboard when Home can’t be reached', async () => {
    const run = await again(undefined, dash, 'fail');
    expect(run.frames.filter((f) => f.length > 0).every(dash)).toBe(true);
    expect(dash(run.frames.at(-1) ?? [])).toBe(true);
  }, 20_000);
});
