/**
 * A phone sharing its battery with its Home box (Home API 2.27), drawn in the light and the dark theme over a stand-in
 * Home box that answers `me` and `app.sensors` for a made-up home, Elm Court: nothing is picked for the person and
 * Start names what is missing; a start sends exactly what they chose, once; a lost one goes again only on Try again;
 * only the Home app on a phone may start, and offline nothing is asked; Stop ends a sharing; a report carries only what
 * the sharing grants, measured when it is sent, and with no sharing the battery is never read. The demo's made-up
 * phone sends its made-up battery and never reads the phone's own. Dutch too.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { type HomeAppApi, homeAppSensorsWords } from '@whombat/client/home-box-app';
import type { FakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import { HomeAppSensorsPart, homeAppSensorsPartShown } from './AppSensorsPart';
import { HomeAppSensorsHere } from './appSensorsHere';
import { type HomeDevice, HomeDeviceContext } from './device';
import type { HomeBoxHere } from './here';
import { DEMO_PHONE_BATTERY } from './phoneBattery';

const battery = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../modules/whombat-battery', () => ({ readPhoneBattery: battery.read }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
// Marks are drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({
    navigate: vi.fn(),
    goBack: vi.fn(),
    push: vi.fn(),
    setParams: vi.fn(),
    canGoBack: () => true,
  }),
}));
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: locale.current }) }));
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const locale = vi.hoisted(() => ({ current: 'en' }));
const W = homeAppSensorsWords('en');
const NW = homeAppSensorsWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Version = NonNullable<HomeBoxHere['version']>;

const REF = {
  phone: 'as_elmphoneaaaaaaaa',
  old: 'as_elmoldphoneaaaaa',
  way: 'hw_elmphoneaaaaaaaa',
  oldWay: 'hw_elmoldphoneaaaaa',
} as const;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/** This phone's sharing: the battery level only, with everyone, for a week. */
const thisPhone = (readings: unknown[] = []) => ({
  binding: REF.phone,
  way: REF.way,
  device: 'Sam’s phone',
  thisOne: true,
  sensors: ['battery_level'],
  audience: 'household',
  since: ago(60),
  expires: ahead(7),
  state: 'active',
  readings,
});
const ended = {
  binding: REF.old,
  way: REF.oldWay,
  device: 'Sam’s old phone',
  thisOne: false,
  sensors: ['battery_level'],
  audience: 'self',
  since: ago(60 * 24 * 9),
  expires: ago(60 * 24 * 2),
  state: 'ended',
  readings: [],
};
const meWith = (kind: 'phone' | 'browser') => ({
  person: 'hp_elmsamaaaaaaaaaa',
  name: 'Sam',
  role: 'member',
  since: ago(60 * 24 * 30),
  ways: [
    {
      way: REF.way,
      kind,
      name: 'Sam’s phone',
      key: 'peer-elm-sam',
      since: ago(60 * 24 * 30),
      lastSeen: ago(1),
      jobs: [],
      thisOne: true,
    },
  ],
});

type Input = { action?: string; [k: string]: unknown };
type Answer = (input: Input) => unknown;

function homeBox({
  kind = 'phone',
  over = {},
}: {
  kind?: 'phone' | 'browser';
  over?: Partial<Record<string, Answer>>;
} = {}) {
  const sent: Input[] = [];
  const asked: string[] = [];
  const answers: Record<string, Answer> = {
    mine: () => ({ status: 'mine', bindings: [ended] }),
    household: () => ({
      status: 'household',
      phones: [
        {
          person: 'hp_elmnoaaaaaaaaaaa',
          name: 'Noa',
          device: 'Noa’s phone',
          readings: [{ sensor: 'battery_level', percent: 81, at: ago(3), fresh: true }],
        },
      ],
      more: 0,
    }),
    bind: (input) => ({ status: 'bound', request: input.request, again: false, binding: thisPhone() }),
    revoke: (input) => ({ status: 'revoked', request: input.request, again: false, binding: input.binding }),
    report: (input) => ({
      status: 'reported',
      binding: input.binding,
      kept: (input.readings as { sensor: string }[]).map((r) => r.sensor),
      ignored: [],
    }),
    ...over,
  };
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      asked.push(call);
      if (call === 'me') return meWith(kind);
      if (call !== 'app.sensors') throw new Error(`unexpected ${call}`);
      sent.push(input);
      const answer = answers[String(input.action)];
      if (!answer) throw new Error(`no answer for ${input.action}`);
      return answer(input);
    }) as HomeAppApi['call'],
  };
  return { app, sent, asked };
}

function hereOf(app: HomeAppApi, { minor = 27, connected = true } = {}): HomeBoxHere {
  const version = { major: 2, minor } as Version;
  return {
    box: 'box-a',
    name: 'Elm Court',
    role: 'member',
    version,
    app,
    state: connected
      ? { phase: 'open', route: 'home_network', api: version, you: null, reach: null }
      : { phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null },
  } as unknown as HomeBoxHere;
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
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const ids = (screen: Drawn) =>
  ['View', 'Pressable', 'ScrollView', 'Text'].flatMap((type) =>
    screen.all(type).map((n) => String(n.props.testID ?? '')),
  );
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
const of = (sent: Input[], action: string) => sent.filter((s) => s.action === action);

beforeEach(() => {
  battery.read.mockReset();
  battery.read.mockResolvedValue({ percent: 64, charging: true });
  locale.current = 'en';
});

describe('who sees phone battery sharing', () => {
  it('only a Home box from 2.27', () => {
    const { app } = homeBox();
    expect(homeAppSensorsPartShown(hereOf(app))).toBe(true);
    expect(homeAppSensorsPartShown(hereOf(app, { minor: 26 }))).toBe(false);
  });
});

describe.each<Theme>(['light', 'dark'])('phone battery sharing on the phone, %s', (theme) => {
  it('picks nothing for the person, names what is missing, and starts exactly what they chose, once', async () => {
    const { app, sent } = homeBox();
    const screen = await draw(theme, <HomeAppSensorsPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-app-sensors-choose'));
      expect(roles(screen, 'checkbox').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      expect(roles(screen, 'radio').every((n) => !n.props.accessibilityState?.checked)).toBe(true);
      expect(pressable(screen, 'button', W.bind)?.props.disabled).toBe(true);
      const missing = screen.texts().join(' | ');
      for (const line of [W.choose.sensors, W.choose.audience, W.choose.days])
        expect(missing).toContain(line);
      await press(screen, 'checkbox', W.sensors.battery_level);
      await press(screen, 'radio', W.audience.household);
      expect(pressable(screen, 'button', W.bind)?.props.disabled).toBe(true);
      expect(screen.texts().join(' | ')).toContain(W.choose.days);
      await press(screen, 'radio', W.days.d7);
      await press(screen, 'button', W.bind);
      await until(screen, () => hasId(screen, 'home-app-sensors-bound-new'));
      expect(of(sent, 'bind')).toEqual([
        {
          action: 'bind',
          request: expect.any(String),
          sensors: ['battery_level'],
          audience: 'household',
          days: 7,
        },
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('sends a lost start again only on Try again, with the same request', async () => {
    let lose = true;
    const { app, sent } = homeBox({
      over: {
        bind: (input) => {
          if (lose) {
            lose = false;
            throw new Error('connection dropped');
          }
          return { status: 'bound', request: input.request, again: true, binding: thisPhone() };
        },
      },
    });
    const screen = await draw(theme, <HomeAppSensorsPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-app-sensors-choose'));
      await press(screen, 'checkbox', W.sensors.battery_charging);
      await press(screen, 'radio', W.audience.self);
      await press(screen, 'radio', W.days.d1);
      await press(screen, 'button', W.bind);
      await until(screen, () => hasId(screen, 'home-app-sensors-lost'));
      expect(of(sent, 'bind')).toHaveLength(1);
      await press(screen, 'button', W.tryAgain);
      await until(screen, () => hasId(screen, 'home-app-sensors-bound-again'));
      const [first, second] = of(sent, 'bind');
      expect(second).toEqual(first);
    } finally {
      await screen.unmount();
    }
  });

  it('stops a sharing, and sends only what it grants when asked to send now', async () => {
    // A report refreshes the list. The original consent window stays fixed.
    const granted = thisPhone();
    const { app, sent } = homeBox({
      over: { mine: () => ({ status: 'mine', bindings: [granted, ended] }) },
    });
    const screen = await draw(theme, <HomeAppSensorsPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, `home-app-sensors-binding-${REF.phone}`));
      // An ended sharing offers no Stop.
      expect(pressable(screen, 'button', `${W.stop} · Sam’s old phone`)).toBeUndefined();
      await press(screen, 'button', W.sendNow);
      await until(screen, () => hasId(screen, 'home-app-sensors-report-reported'));
      const [report] = of(sent, 'report');
      expect(report).toEqual({
        action: 'report',
        binding: REF.phone,
        readings: [{ sensor: 'battery_level', percent: 64, at: expect.any(String) }],
      });
      await press(screen, 'button', `${W.stop} · Sam’s phone`);
      await until(screen, () => hasId(screen, 'home-app-sensors-stopped-new'));
      expect(of(sent, 'revoke')).toEqual([
        { action: 'revoke', request: expect.any(String), binding: REF.phone },
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('starts nothing from a browser’s way in, and asks nothing offline', async () => {
    const browser = homeBox({ kind: 'browser' });
    const screen = await draw(theme, <HomeAppSensorsPart here={hereOf(browser.app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-app-sensors-not-phone'));
      expect(hasId(screen, 'home-app-sensors-choose')).toBe(false);
    } finally {
      await screen.unmount();
    }
    const offline = homeBox();
    const away = await draw(theme, <HomeAppSensorsPart here={hereOf(offline.app, { connected: false })} />);
    try {
      await until(away, () => hasId(away, 'home-app-sensors-offline'));
      expect(hasId(away, 'home-app-sensors-choose')).toBe(false);
      expect(offline.asked).toEqual([]);
    } finally {
      await away.unmount();
    }
  });
});

describe('this phone’s reports', () => {
  it('measure and send while its own sharing holds and the app is in front', async () => {
    const { app, sent } = homeBox({
      over: { mine: () => ({ status: 'mine', bindings: [thisPhone()] }) },
    });
    const screen = await draw('light', <HomeAppSensorsHere here={hereOf(app)} />);
    try {
      await until(screen, () => of(sent, 'report').length === 1);
      expect(battery.read).toHaveBeenCalledTimes(1);
      expect(of(sent, 'report')[0]?.readings).toEqual([
        { sensor: 'battery_level', percent: 64, at: expect.any(String) },
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it.each(['inactive', 'unknown', 'background'] as const)(
    'does not measure automatically or offer Send now while %s',
    async (phase) => {
      const original = AppState.currentState;
      AppState.currentState = phase;
      const { app, sent } = homeBox({
        over: { mine: () => ({ status: 'mine', bindings: [thisPhone()] }) },
      });
      const here = hereOf(app);
      const screen = await draw(
        'light',
        <>
          <HomeAppSensorsHere here={here} />
          <HomeAppSensorsPart here={here} />
        </>,
      );
      try {
        await until(screen, () => hasId(screen, `home-app-sensors-binding-${REF.phone}`));
        expect(pressable(screen, 'button', W.sendNow)).toBeUndefined();
        expect(battery.read).not.toHaveBeenCalled();
        expect(of(sent, 'report')).toEqual([]);
      } finally {
        AppState.currentState = original;
        await screen.unmount();
      }
    },
  );

  it('never read the battery without a sharing of this phone’s, or below 2.27', async () => {
    for (const minor of [27, 26]) {
      const { app, sent } = homeBox();
      const screen = await draw('light', <HomeAppSensorsHere here={hereOf(app, { minor })} />);
      try {
        await screen.settle();
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
        });
        expect(battery.read).not.toHaveBeenCalled();
        expect(of(sent, 'report')).toEqual([]);
        if (minor === 26) expect(sent).toEqual([]);
      } finally {
        await screen.unmount();
      }
    }
  });
});

/** The device the Settings page is on, as far as the battery goes: the demo's made-up phone, or the phone's own. */
const deviceOf = (demo: boolean) =>
  ({
    demo: demo ? { app: {} as FakeHomeApp, whombat: { device: 'demo-whombat', name: 'Home Whombat' } } : null,
  }) as unknown as HomeDevice;

describe('Send now on each device', () => {
  it.each([
    ['the demo’s made-up phone sends its made-up battery, never the phone’s own', true],
    ['the phone’s own device sends the phone’s battery', false],
  ])('%s', async (_, demo) => {
    // One sharing for the whole test: a report refreshes the list, and its consent window stays fixed.
    const granted = thisPhone();
    const { app, sent } = homeBox({
      over: { mine: () => ({ status: 'mine', bindings: [granted] }) },
    });
    const screen = await draw(
      'light',
      <HomeDeviceContext.Provider value={deviceOf(demo)}>
        <HomeAppSensorsPart here={hereOf(app)} />
      </HomeDeviceContext.Provider>,
    );
    try {
      await until(screen, () => hasId(screen, `home-app-sensors-binding-${REF.phone}`));
      await press(screen, 'button', W.sendNow);
      await until(screen, () => hasId(screen, 'home-app-sensors-report-reported'));
      expect(battery.read).toHaveBeenCalledTimes(demo ? 0 : 1);
      expect(of(sent, 'report')[0]?.readings).toEqual([
        { sensor: 'battery_level', percent: demo ? DEMO_PHONE_BATTERY.percent : 64, at: expect.any(String) },
      ]);
    } finally {
      await screen.unmount();
    }
  });
});

describe('in Dutch', () => {
  it('asks in Dutch, with nothing picked', async () => {
    locale.current = 'nl';
    const { app } = homeBox();
    const screen = await draw('dark', <HomeAppSensorsPart here={hereOf(app)} />);
    try {
      await until(screen, () => hasId(screen, 'home-app-sensors-choose'));
      const text = screen.texts().join(' | ');
      expect(text).toContain(NW.title.toUpperCase());
      expect(text).toContain(NW.choose.sensors);
      expect(pressable(screen, 'button', NW.bind)?.props.disabled).toBe(true);
    } finally {
      await screen.unmount();
    }
  });
});
