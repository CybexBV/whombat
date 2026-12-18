/**
 * Live view on the phone (Home API 2.41), in the light and the dark theme, over the made-up Home box's live view for
 * Hearth Court, an invented home whose pictures are invented drawings: Live view only where the person's row lists it,
 * at home, from 2.41; checked frames from an inline address the picture view never caches; Stop, Close, the app
 * leaving the front and another screen on top each stop the view, tell Home and drop the frame, and only Watch again
 * opens a new one; a spoiled frame never shows; every other place says why live view doesn't open. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { type CameraRow, type HomeAppApi, homeCamerasWords } from '@whombat/client/home-box-app';
import { createDemoCameraLive } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeCamerasPlace } from '../../homeBoxApp/camerasHere';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';
import { HouseholdCameras } from './HouseholdCameras';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The shared choice pills live with the move's parts, which draw marks and pick files a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

/** The screen's navigator: in front until a test puts another screen on top. */
const nav = vi.hoisted(() => {
  const listeners = new Map<string, Set<() => void>>();
  let focused = true;
  const navigation = {
    navigate: () => {},
    goBack: () => {},
    canGoBack: () => true,
    isFocused: () => focused,
    addListener: (event: string, fn: () => void) => {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
      return () => set.delete(fn);
    },
  };
  return {
    navigation,
    go: (event: 'focus' | 'blur') => {
      focused = event === 'focus';
      for (const fn of listeners.get(event) ?? []) fn();
    },
    reset: () => {
      focused = true;
      listeners.clear();
    },
  };
});
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => nav.navigation }));

const W = homeCamerasWords('en');
const NW = homeCamerasWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Input = Record<string, unknown>;

const GATE: CameraRow = {
  source: 'yard',
  camera: 'gate-bell',
  name: 'Gate bell',
  live: true,
  connected: true,
  active: ['doorbell'],
  last: null,
  media: ['stream'],
  snapshot: [],
  stream: ['medium'],
  liveView: ['low', 'medium'],
};
const { liveView: _none, ...NO_FRAMES } = GATE;
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The app's place on screen, as the system tells it: in front until a test sends it away. */
const app = { listeners: new Set<(state: string) => void>() };
beforeEach(() => {
  nav.reset();
  app.listeners.clear();
  vi.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (state: string) => void) => {
    app.listeners.add(fn);
    return { remove: () => app.listeners.delete(fn) };
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});
function appGoes(state: 'active' | 'inactive' | 'background') {
  for (const fn of app.listeners) fn(state);
}

function homeBox(rows: readonly CameraRow[] = [GATE]) {
  let t = Date.UTC(2032, 3, 7, 18);
  const live = createDemoCameraLive({
    now: () => t,
    wait: async (ms) => {
      t += ms;
      await pause(5);
    },
    source: {
      grant: () => ({ opens: true, until: t + 86_400_000 }),
      camera: () => ({ live: true, connected: true, liveView: ['low', 'medium'] }),
    },
  });
  const session = {};
  const sent: { call: string; input: Input }[] = [];
  const api: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'cameras') return { cameras: rows, next: null };
      if (call === 'people') return { you: 'hp_wilhearthcourtaa', people: [] };
      if (call === 'cameras.live') return live.answer(input as never, session, 'hp_wil', 'home_network');
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  const of = (action: string) =>
    sent.filter((s) => s.call === 'cameras.live' && s.input.action === action).map((s) => s.input);
  return { api, live, of };
}

function placeOf(api: HomeAppApi, { minor = 41, route = 'home_network', role = 'member' } = {}) {
  return {
    app: api,
    box: 'hb_hearth',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    session: `hp_wil|${role}|${route}`,
  } as HomeCamerasPlace;
}

const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

async function draw(theme: Theme, page: ReactNode) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>
    </ThemeProvider>,
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  return screen;
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await pause(25);
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'Pressable', 'Text'].flatMap((type) => screen.all(type).map((n) => String(n.props.testID ?? '')));
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const pressable = (screen: Drawn, role: string, label: string) =>
  roles(screen, role).find((n) => n.props.accessibilityLabel === label);

async function press(screen: Drawn, role: string, label: string) {
  const node = pressable(screen, role, label);
  if (!node || node.props.disabled)
    throw new Error(
      `no ${role} ${label}: ${roles(screen, role)
        .map((n) => `${n.props.accessibilityLabel}${n.props.disabled ? ' (off)' : ''}`)
        .join(' | ')}`,
    );
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}
async function happen(screen: Drawn, what: () => void) {
  await act(async () => {
    what();
  });
  await screen.settle();
}
const frames = (screen: Drawn) => screen.all('ExpoImage');
const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
const watchGate = fill(W.live.watchOf, { name: 'Gate bell' });

describe.each<Theme>(['light', 'dark'])('live view on the phone, %s', (theme) => {
  it('shows checked frames uncached, says it is live, and Stop and Close tell Home and drop the frame', async () => {
    const home = homeBox();
    const screen = await draw(theme, <HouseholdCameras place={placeOf(home.api)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => pressable(screen, 'button', watchGate) !== undefined);
      await press(screen, 'button', watchGate);
      await until(screen, () => frames(screen).length === 1);
      const frame = frames(screen)[0]?.props ?? {};
      expect(frame.cachePolicy).toBe('none');
      expect(String((frame.source as { uri?: string } | undefined)?.uri)).toMatch(
        /^data:image\/jpeg;base64,/,
      );
      expect(frame.accessibilityLabel).toBe(fill(W.live.alt, { name: 'Gate bell' }));
      expect(home.of('open')).toEqual([
        { action: 'open', source: 'yard', camera: 'gate-bell', quality: 'low', seconds: 300 },
      ]);
      expect(screen.texts().some((t) => /^Live until \d\d:\d\d$/.test(t))).toBe(true);
      expect(pressable(screen, 'radio', W.live.low)?.props.accessibilityState?.checked).toBe(true);
      // Frames keep coming, each a new picture, and nothing names the view.
      const first = String((frame.source as { uri: string }).uri);
      await until(screen, () => String(frames(screen)[0]?.props.source?.uri) !== first);
      expect(screen.texts().join(' ')).not.toMatch(/lv_|rtsps/);

      await press(screen, 'button', W.live.stop);
      expect(home.of('close')).toHaveLength(1);
      expect(frames(screen)).toHaveLength(0);
      expect(hasId(screen, 'camera-live-stopped')).toBe(true);
      expect(screen.texts()).toContain(W.live.stopped.closed);
      // Medium opens a new view, at the person's word.
      await press(screen, 'radio', W.live.medium);
      expect(home.of('open')).toHaveLength(1);
      await press(screen, 'button', W.live.again);
      await until(screen, () => frames(screen).length === 1);
      expect(home.of('open').at(-1)).toMatchObject({ quality: 'medium' });
      await press(screen, 'button', W.live.close);
      expect(frames(screen)).toHaveLength(0);
      expect(home.of('close')).toHaveLength(2);
    } finally {
      await screen.unmount();
    }
  });

  it('stops when the app leaves the front and says so; only Watch again opens a new view', async () => {
    const home = homeBox();
    const screen = await draw(theme, <HouseholdCameras place={placeOf(home.api)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => pressable(screen, 'button', watchGate) !== undefined);
      await press(screen, 'button', watchGate);
      await until(screen, () => frames(screen).length === 1);
      // The app switcher: the frame goes before the system takes its picture of the app.
      await happen(screen, () => appGoes('inactive'));
      expect(frames(screen)).toHaveLength(0);
      expect(home.of('close')).toHaveLength(1);
      await until(screen, () => screen.texts().includes(W.live.stopped.hidden));
      expect(pressable(screen, 'button', W.live.again)?.props.disabled).toBe(true);
      await happen(screen, () => appGoes('active'));
      await act(async () => {
        await pause(40);
      });
      expect(home.of('open')).toHaveLength(1);
      await press(screen, 'button', W.live.again);
      await until(screen, () => frames(screen).length === 1);
      expect(home.of('open')).toHaveLength(2);
    } finally {
      await screen.unmount();
    }
  });
});

describe('live view on the phone stops and says why', () => {
  it('stops when another screen covers the cameras', async () => {
    const home = homeBox();
    const screen = await draw('light', <HouseholdCameras place={placeOf(home.api)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => pressable(screen, 'button', watchGate) !== undefined);
      await press(screen, 'button', watchGate);
      await until(screen, () => frames(screen).length === 1);
      await happen(screen, () => nav.go('blur'));
      expect(frames(screen)).toHaveLength(0);
      expect(home.of('close')).toHaveLength(1);
      await happen(screen, () => nav.go('focus'));
      await act(async () => {
        await pause(40);
      });
      expect(home.of('open')).toHaveLength(1);
      expect(screen.texts()).toContain(W.live.stopped.hidden);
    } finally {
      await screen.unmount();
    }
  });

  it('never shows a frame whose digest is another’s', async () => {
    const home = homeBox();
    home.live.fault('spoil');
    const screen = await draw('dark', <HouseholdCameras place={placeOf(home.api)} o={{ locale: 'en' }} />);
    try {
      await until(screen, () => pressable(screen, 'button', watchGate) !== undefined);
      await press(screen, 'button', watchGate);
      await until(screen, () => screen.texts().includes(W.live.stopped.spoiled));
      expect(frames(screen)).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('offers no Live view below 2.41, away from home or for a camera without frames, and says why', async () => {
    const cases = [
      { rows: [GATE], place: { minor: 40 }, says: W.stream.unavailable },
      { rows: [GATE], place: { minor: 40, route: 'whombat' }, says: W.stream.older },
      { rows: [GATE], place: { route: 'whombat' }, says: W.stream.away },
      { rows: [NO_FRAMES], place: {}, says: W.stream.noFrames },
    ];
    for (const c of cases) {
      const home = homeBox(c.rows);
      const screen = await draw(
        'light',
        <HouseholdCameras place={placeOf(home.api, c.place)} o={{ locale: 'en' }} />,
      );
      try {
        await until(screen, () => screen.texts().includes(c.says));
        expect(hasId(screen, 'cameras-stream')).toBe(true);
        expect(pressable(screen, 'button', watchGate)).toBeUndefined();
        expect(home.of('open')).toEqual([]);
      } finally {
        await screen.unmount();
      }
    }
  });

  it('speaks Dutch', async () => {
    const home = homeBox();
    const screen = await draw('dark', <HouseholdCameras place={placeOf(home.api)} o={{ locale: 'nl' }} />);
    try {
      const watch = fill(NW.live.watchOf, { name: 'Gate bell' });
      await until(screen, () => pressable(screen, 'button', watch) !== undefined);
      expect(screen.texts()).toContain(NW.live.watch);
      await press(screen, 'button', watch);
      await until(screen, () => frames(screen).length === 1);
      expect(frames(screen)[0]?.props.accessibilityLabel).toBe(fill(NW.live.alt, { name: 'Gate bell' }));
      expect(pressable(screen, 'radio', NW.live.low)).toBeDefined();
      await press(screen, 'button', NW.live.stop);
      expect(screen.texts()).toContain(NW.live.stopped.closed);
    } finally {
      await screen.unmount();
    }
  });
});
