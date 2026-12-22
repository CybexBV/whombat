/**
 * Incident alerts on the phone (Home API 2.30), light and dark, English and Dutch, against a stand-in Home box with an
 * invented home's answers: an alert opened by its ref shows what it said and its answers; one press sends one answer
 * and a lost one goes again only on Send again, as the same answer; what became of it names the answer in the phone's
 * language after the answered alert offers none, as the one line about it, and only in the session it was given in; a
 * screen reader's focus lands on that line; an older Home box is never asked and nothing is
 * sent while the Home box can't be reached. Presence inputs ask yes or no and can't be allowed without sharing. Quiet
 * hours turn on with a window in this phone's time zone. A tap is handed only to the Home box it came from, opens once
 * in the session it was tapped in, and a late answer opens nothing after that session ends or the pages close. The
 * person's phones and browsers say which app gets the messages, and removing one other than this app asks first.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeAppApi,
  type HomeConnection,
  type HomeNotifyDevice,
  homeAlertsWords,
  homeNotifyWords,
  type OpenedAlert,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient, seedHomeAlert } from '@whombat/client/home-box-app/react';
import { type ReactNode, StrictMode } from 'react';
import { Platform } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import { HomeAlertPage } from './AlertPage';
import { HomeDeviceContext } from './device';
import { useHomePhoneTaps } from './HomeNotification';
import { type HomeBoxHere, HomeBoxHereContext } from './here';
import { HomeNotifyPart } from './NotifyPart';
import { type HomePhonePush, type HomePhoneTap, homePushRoute } from './notify';
import { HomePresenceInputsPart } from './PresenceInputsPart';

// A screen reader that is on, and where it was asked to put its focus.
const reader = vi.hoisted(() => ({ on: false, focused: [] as unknown[] }));
vi.mock('react-native', async (original) => {
  const native = await original<typeof import('react-native')>();
  return {
    ...native,
    findNodeHandle: (node: unknown) => node ?? null,
    AccessibilityInfo: {
      ...native.AccessibilityInfo,
      isScreenReaderEnabled: async () => reader.on,
      setAccessibilityFocus: (node: unknown) => reader.focused.push(node),
    },
  };
});
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
const page = vi.hoisted(() => ({ focused: true, enabled: true }));
vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => page.focused,
  StackActions: { replace: (...route: unknown[]) => route },
}));
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
/** Where a tapped notification sent the phone. Each draw gets a new navigation, as an unsettled navigator may hand out. */
const routed = vi.hoisted(() => [] as unknown[][]);
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({
    navigate: (...to: unknown[]) => void routed.push(to),
    isFocused: () => page.focused,
    dispatch: (to: unknown[]) => void routed.push(to),
    goBack: vi.fn(),
    push: vi.fn(),
    canGoBack: () => true,
  }),
}));
vi.mock('../i18n', () => ({
  useI18n: () => ({ rawLocale: locale.current }),
  useMobileT: () => ({ t: (key: string) => key }),
}));
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});
// The page's frame (title, Back, scrolling) is Settings' own; here it only holds the page.
vi.mock('../settings/SettingsPageFrame', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    SettingsPage: ({ title, children }: { title: string; children: ReactNode }) =>
      createElement(View, null, createElement(Text, { testID: 'page-title' }, title), children),
  };
});

const locale = vi.hoisted(() => ({ current: 'en' }));
const W = homeAlertsWords('en');
const NW = homeAlertsWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Version = NonNullable<HomeBoxHere['version']>;

/** An invented home's alert about its greenhouse, and the inputs bound to one of its people. */
const REF = 'Z3JlZW5ob3VzZS1yZXYwMQ';
const INCIDENT = 'aW5jaWRlbnQtZ3JlZW5ob3VzZS0wMDAwMDAwMDAwMA';
const INPUT = { gate: 'pi_Z2FyZGVuLWdhdGUta2V5cGFk', tag: 'pi_YmlrZS1zaGVkLXRhZy1hYmM' } as const;
const greenhouse = (over: Partial<OpenedAlert> = {}): OpenedAlert => ({
  incident: INCIDENT,
  revision: 2,
  state: 'open',
  title: 'The greenhouse is too cold',
  says: 'It reads 3 °C and is still falling.',
  urgency: 'urgent',
  actions: [
    { id: 'acknowledge', label: 'Acknowledge' },
    { id: 'heater_on', label: 'Turn the heater on' },
  ],
  answered: false,
  expires: new Date(Date.now() + 20 * 60_000).toISOString(),
  late: false,
  ...over,
});
const ANSWERED = { status: 'answered', incident: INCIDENT, revision: 2, action: 'heater_on', again: false };
const gate = {
  ref: INPUT.gate,
  kind: 'webhook',
  via: 'geofence',
  name: 'Garden gate keypad',
  freshSeconds: 600,
  consent: 'given',
  since: new Date(Date.now() - 3_600_000).toISOString(),
  counts: true,
} as const;
const tag = {
  ...gate,
  ref: INPUT.tag,
  kind: 'mqtt',
  via: 'wifi',
  name: null,
  consent: 'pending',
  since: null,
  counts: false,
} as const;

type Answer = (input: Record<string, unknown>, n: number) => unknown;

function homeBox(answers: Partial<Record<string, Answer>>) {
  const sent: { call: string; input: Record<string, unknown> }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Record<string, unknown>) => {
      sent.push({ call, input });
      const answer = answers[call];
      if (!answer) throw new Error(`unexpected ${call}`);
      return answer(input, sent.filter((s) => s.call === call).length);
    }) as HomeAppApi['call'],
  };
  return { app, sent, of: (call: string) => sent.filter((s) => s.call === call) };
}

function hereOf(app: HomeAppApi, { minor = 30, connected = true } = {}): HomeBoxHere {
  const version = { major: 2, minor } as Version;
  return {
    box: 'box-a',
    name: 'Birch Row',
    role: 'member',
    version,
    app,
    notify: null,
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

async function draw(
  theme: Theme,
  page: ReactNode,
  here: HomeBoxHere,
  qc = makeHomeBoxQueryClient(),
  /** A ref holds what was drawn, so a test can tell where a screen reader's focus went. */
  refs = false,
) {
  drawnIn.dark = null;
  const store = memoryStore({ [STORAGE_KEYS.theme]: theme });
  const tree = (at: HomeBoxHere) => (
    <ThemeProvider store={store}>
      <ThemeProbe />
      <HomeBoxHereContext.Provider value={at}>
        <QueryClientProvider client={qc}>{page}</QueryClientProvider>
      </HomeBoxHereContext.Provider>
    </ThemeProvider>
  );
  const screen = await renderOnPhone(
    tree(here),
    refs ? { nodeMock: (element) => ({ props: element.props }) } : {},
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  /** Draws the page again in another Home box state, as after its session changed. */
  const redraw = async (at: HomeBoxHere) => {
    await screen.rerender(tree(at));
    await screen.settle();
  };
  return { ...screen, redraw };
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
  ['View', 'Pressable', 'Text', 'Switch'].flatMap((type) =>
    screen.all(type).map((n) => String(n.props.testID ?? '')),
  );
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const button = (screen: Drawn, label: string) =>
  screen.all('Pressable').find((n) => n.props.accessibilityLabel === label);

async function press(screen: Drawn, label: string) {
  const node = button(screen, label);
  if (!node || node.props.disabled) throw new Error(`no button ${label}`);
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}

beforeEach(() => {
  locale.current = 'en';
  reader.on = false;
  reader.focused.length = 0;
});

describe.each<Theme>(['light', 'dark'])('an alert on the phone, %s', (theme) => {
  it('shows what it said and sends one answer per press', async () => {
    const box = homeBox({
      'notify.alert.open': (_i, n) =>
        n === 1
          ? { status: 'alert', alert: greenhouse() }
          : { status: 'alert', alert: greenhouse({ actions: [], answered: true }) },
      'notify.alert.reply': () => ANSWERED,
    });
    const here = hereOf(box.app);
    const screen = await draw(theme, <HomeAlertPage alertRef={REF} />, here);
    try {
      await until(screen, () => hasId(screen, 'home-alert-open'));
      const text = screen.texts().join(' | ');
      expect(text).toContain('It reads 3 °C and is still falling.');
      expect(text).toContain(W.alert.urgent);
      expect(button(screen, W.alert.acknowledge)).toBeTruthy();
      await press(screen, 'Turn the heater on');
      await until(screen, () => hasId(screen, 'home-alert-answered'));
      expect(box.of('notify.alert.reply').map((s) => s.input)).toEqual([{ ref: REF, action: 'heater_on' }]);
      expect(button(screen, 'Turn the heater on')).toBeUndefined();
      // The answered alert offers no answers any more: what became of it still names the answer, never its id.
      expect(hasId(screen, 'home-alert-reply-answered')).toBe(true);
      const answered = screen.texts().join(' | ');
      expect(answered).toContain('Turn the heater on');
      expect(answered).not.toContain('heater_on');
      // It is the one line about the answer: nothing says that somebody (else) answered.
      expect(hasId(screen, 'home-alert-status')).toBe(false);
      expect(answered).not.toContain(W.alert.status.answered);
      // Without a screen reader nothing moves.
      expect(reader.focused).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('sends a lost answer again only on Send again, as the same answer', async () => {
    const box = homeBox({
      'notify.alert.open': () => ({ status: 'alert', alert: greenhouse() }),
      'notify.alert.reply': (_i, n) => {
        if (n === 1) throw new Error('session dropped');
        return { ...ANSWERED, again: true };
      },
    });
    const screen = await draw(theme, <HomeAlertPage alertRef={REF} />, hereOf(box.app));
    try {
      await until(screen, () => !!button(screen, 'Turn the heater on'));
      await press(screen, 'Turn the heater on');
      await until(screen, () => hasId(screen, 'home-alert-reply-lost'));
      expect(box.of('notify.alert.reply')).toHaveLength(1);
      await press(screen, W.alert.sendAgain);
      await until(screen, () => hasId(screen, 'home-alert-reply-answered'));
      expect(box.of('notify.alert.reply').map((s) => s.input)).toEqual([
        { ref: REF, action: 'heater_on' },
        { ref: REF, action: 'heater_on' },
      ]);
    } finally {
      await screen.unmount();
    }
  });
});

describe('an alert answered with a screen reader', () => {
  it('puts its focus on what became of the answer once it comes back', async () => {
    reader.on = true;
    const box = homeBox({
      'notify.alert.open': (_i, n) =>
        n === 1
          ? { status: 'alert', alert: greenhouse() }
          : { status: 'alert', alert: greenhouse({ actions: [], answered: true }) },
      'notify.alert.reply': (_i, n) => {
        if (n === 1) throw new Error('session dropped');
        return ANSWERED;
      },
    });
    const screen = await draw('dark', <HomeAlertPage alertRef={REF} />, hereOf(box.app), undefined, true);
    try {
      await until(screen, () => !!button(screen, 'Turn the heater on'));
      await press(screen, 'Turn the heater on');
      await until(screen, () => hasId(screen, 'home-alert-reply-lost'));
      await vi.waitFor(() => expect(reader.focused).toHaveLength(1));
      const lost = reader.focused[0] as { props: Record<string, unknown> };
      expect(lost.props.testID).toBe('home-alert-outcome');
      expect(lost.props.accessible).toBe(true);
      // Heard where the focus lands; as a live region too, TalkBack would say it twice.
      expect(lost.props.accessibilityLiveRegion).toBeUndefined();
      // Send again stays a button of its own, next to the line.
      expect(button(screen, W.alert.sendAgain)).toBeTruthy();
      await press(screen, W.alert.sendAgain);
      await until(screen, () => hasId(screen, 'home-alert-answered'));
      await vi.waitFor(() => expect(reader.focused).toHaveLength(2));
      expect((reader.focused[1] as { props: Record<string, unknown> }).props.testID).toBe(
        'home-alert-outcome',
      );
    } finally {
      await screen.unmount();
    }
  });
});

describe('when an alert can’t be answered', () => {
  it('never asks an older Home box', async () => {
    const box = homeBox({});
    const screen = await draw('light', <HomeAlertPage alertRef={REF} />, hereOf(box.app, { minor: 29 }));
    try {
      await until(screen, () => hasId(screen, 'home-alert-older'));
      expect(box.sent).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('sends nothing while the Home box can’t be reached', async () => {
    const box = homeBox({});
    const qc = makeHomeBoxQueryClient();
    seedHomeAlert(qc, REF, { status: 'alert', alert: greenhouse() });
    const screen = await draw(
      'dark',
      <HomeAlertPage alertRef={REF} />,
      hereOf(box.app, { connected: false }),
      qc,
    );
    try {
      await until(screen, () => hasId(screen, 'home-alert-offline'));
      expect(button(screen, 'Turn the heater on')?.props.disabled).toBe(true);
      expect(box.sent).toEqual([]);
    } finally {
      await screen.unmount();
    }
  });

  it('names an answer only in the session it was given in', async () => {
    let session = {};
    let answered: string | null = null;
    const box = homeBox({
      'notify.alert.open': () => ({
        status: 'alert',
        alert: answered ? greenhouse({ actions: [], answered: true }) : greenhouse(),
      }),
      'notify.alert.reply': (input) => {
        answered = String(input.action);
        return { ...ANSWERED, action: answered };
      },
    });
    box.app.reviewSession = () => {
      const asked = session;
      return () => session === asked;
    };
    const screen = await draw('light', <HomeAlertPage alertRef={REF} />, hereOf(box.app));
    try {
      await until(screen, () => !!button(screen, 'Turn the heater on'));
      await press(screen, 'Turn the heater on');
      await until(screen, () => hasId(screen, 'home-alert-answered'));
      expect(screen.texts().join(' | ')).toContain('Turn the heater on');
      // Another session opens on this page (a drop, or someone else signing in) and the alert is open in it again.
      session = {};
      answered = null;
      await screen.redraw(hereOf(box.app));
      await until(screen, () => box.of('notify.alert.open').length === 3 && hasId(screen, 'home-alert-open'));
      expect(ids(screen).filter((id) => id.startsWith('home-alert-reply'))).toEqual([]);
      await press(screen, W.alert.acknowledge);
      await until(screen, () => hasId(screen, 'home-alert-answered'));
      const text = screen.texts().join(' | ');
      expect(text).toContain(W.alert.acknowledge);
      expect(text).not.toContain('Turn the heater on');
      expect(box.of('notify.alert.reply').map((s) => s.input.action)).toEqual(['heater_on', 'acknowledge']);
    } finally {
      await screen.unmount();
    }
  });

  it.each(['en', 'nl'])('says acknowledge in the phone’s language, also once answered (%s)', async (lang) => {
    locale.current = lang;
    const words = lang === 'nl' ? NW : W;
    const box = homeBox({
      'notify.alert.open': (_i, n) =>
        n === 1
          ? { status: 'alert', alert: greenhouse() }
          : { status: 'alert', alert: greenhouse({ actions: [], answered: true }) },
      'notify.alert.reply': () => ({ ...ANSWERED, action: 'acknowledge' }),
    });
    const screen = await draw('dark', <HomeAlertPage alertRef={REF} />, hereOf(box.app));
    try {
      await until(screen, () => !!button(screen, words.alert.acknowledge));
      expect(screen.texts().join(' | ')).toContain(words.alert.urgent);
      await press(screen, words.alert.acknowledge);
      await until(screen, () => hasId(screen, 'home-alert-answered'));
      const line = screen.texts().find((x) => x.includes(words.alert.acknowledge)) ?? '';
      expect(hasId(screen, 'home-alert-reply-answered')).toBe(true);
      expect(line).toContain(words.alert.acknowledge);
      // Neither the rule's own English word nor the answer's id.
      expect(screen.texts().join(' | ')).not.toMatch(/acknowledge/i);
    } finally {
      await screen.unmount();
    }
  });
});

describe('presence inputs on the phone', () => {
  it('asks yes or no of a new input and sends the answer at the revision seen', async () => {
    const box = homeBox({
      'presence.inputs': () => ({ revision: 4, sharing: true, inputs: [gate, tag] }),
      'presence.inputs.set': () => ({
        status: 'inputs',
        revision: 5,
        sharing: true,
        inputs: [gate, { ...tag, consent: 'given', since: new Date().toISOString(), counts: true }],
      }),
    });
    const here = hereOf(box.app);
    const screen = await draw('light', <HomePresenceInputsPart here={here} />, here);
    try {
      await until(screen, () => hasId(screen, 'homebox-presence-input-pending'));
      await press(screen, `Allow ${W.inputs.unnamed}`);
      await until(screen, () => !hasId(screen, 'homebox-presence-input-pending'));
      expect(box.of('presence.inputs.set').map((s) => s.input)).toEqual([
        { revision: 4, ref: INPUT.tag, consent: true },
      ]);
      expect(screen.texts().join(' | ')).not.toContain(INPUT.tag);
    } finally {
      await screen.unmount();
    }
  });

  it('can’t allow one without sharing', async () => {
    const box = homeBox({ 'presence.inputs': () => ({ revision: 4, sharing: false, inputs: [tag] }) });
    const here = hereOf(box.app);
    const screen = await draw('dark', <HomePresenceInputsPart here={here} />, here);
    try {
      await until(screen, () => hasId(screen, 'homebox-presence-inputs-not-sharing'));
      expect(button(screen, `Allow ${W.inputs.unnamed}`)?.props.disabled).toBe(true);
    } finally {
      await screen.unmount();
    }
  });
});

describe('quiet hours on the phone', () => {
  it('turn on with a window in this phone’s time zone', async () => {
    const settings = {
      rules: true,
      deviceProblems: true,
      boxProblems: true,
      urgent: true,
      link: true,
      quiet: null,
    };
    const box = homeBox({
      'notify.devices': () => ({ devices: [], link: true }),
      'notify.settings': () => settings,
      'notify.settings.set': (input) => ({ ...settings, quiet: input.quiet }),
    });
    const here = hereOf(box.app);
    const screen = await draw('light', <HomeNotifyPart here={here} part="alerts" />, here);
    try {
      await until(screen, () => hasId(screen, 'homebox-notify-quiet'));
      const toggle = screen.all('Switch').find((n) => n.props.testID === 'homebox-notify-quiet');
      await act(async () => {
        toggle?.props.onValueChange?.(true);
      });
      await until(screen, () => box.of('notify.settings.set').length === 1);
      expect(box.of('notify.settings.set')[0]?.input.quiet).toMatchObject({ from: '22:00', to: '07:00' });
    } finally {
      await screen.unmount();
    }
  });
});

describe('testing this phone', () => {
  const NW = homeNotifyWords('en');
  const drawTest = async (minor: number, answer: unknown) => {
    const box = homeBox({
      'notify.devices': () => ({ devices: [], link: true }),
      'notify.settings': () => ({ rules: true, link: true, quiet: null }),
      'notify.test': () => answer,
    });
    const enable = vi.fn();
    const notify = { state: { status: 'off' }, enable, disable: vi.fn(), openSettings: vi.fn() };
    const here = {
      ...hereOf(box.app, { minor }),
      box: `box-test-${minor}-${testBoxes++}`,
      notify,
    } as HomeBoxHere;
    const listeners: ((ref: string | undefined) => void)[] = [];
    const push = {
      onArrived: (l: (ref: string | undefined) => void) => {
        listeners.push(l);
        return () => undefined;
      },
    };
    const screen = await draw(
      'light',
      <HomeDeviceContext.Provider value={{ push } as never}>
        <HomeNotifyPart here={here} part="phone" />
      </HomeDeviceContext.Provider>,
      here,
    );
    return { screen, box, enable, arrive: (ref: string) => act(async () => listeners.at(-1)?.(ref)) };
  };
  let testBoxes = 0;

  it('asks whether it rang, and says it arrived only once its own message did', async () => {
    const ref = 'dGVzdC1vZi10aGlzLXBob2';
    const { screen, arrive } = await drawTest(59, { status: 'sent', ref });
    try {
      await press(screen, NW.test.go);
      await until(screen, () => screen.texts().join(' ').includes(NW.test.sent));
      await arrive('YW5vdGhlci1tZXNzYWdlLWI');
      expect(screen.texts().join(' ')).not.toContain(NW.test.arrived.phone);
      await arrive(ref);
      expect(screen.texts().join(' ')).toContain(NW.test.arrived.phone);
    } finally {
      await screen.unmount();
    }
  });

  it('offers to turn messages on where this phone gets none, and isn’t there on an older Home box', async () => {
    const { screen, enable } = await drawTest(59, { status: 'refused', why: 'not_registered' });
    try {
      await press(screen, NW.test.go);
      await until(screen, () => !!button(screen, NW.test.turnOn));
      await press(screen, NW.test.turnOn);
      expect(enable).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
    const older = await drawTest(58, null);
    try {
      expect(hasId(older.screen, 'homebox-notify-test')).toBe(false);
    } finally {
      await older.screen.unmount();
    }
  });
});

describe.each<Theme>(['light', 'dark'])('your phones and browsers on the phone, %s', (theme) => {
  const NW = homeNotifyWords('en');
  const since = '2026-12-03T10:00:00Z';
  const settings = {
    rules: true,
    deviceProblems: true,
    boxProblems: true,
    urgent: true,
    link: true,
    quiet: null,
  };
  /** This app, and the Whombat app that had the same name before; the Home box says which app each one is. */
  const mine = (app: boolean): HomeNotifyDevice[] => [
    {
      way: 'way_here',
      name: 'Pixel 9',
      platform: 'fcm',
      thisOne: true,
      registered: true,
      since,
      ...(app && { app: 'home' as const }),
    },
    {
      way: 'way_old',
      name: 'Pixel 9',
      platform: 'fcm',
      thisOne: false,
      registered: true,
      since,
      ...(app && { app: 'whombat' as const }),
    },
  ];
  const drawList = async (devices: HomeNotifyDevice[]) => {
    const box = homeBox({
      'notify.devices': () => ({ devices, link: true }),
      'notify.settings': () => settings,
      'notify.unregister': () => ({ removed: true }),
    });
    const here = hereOf(box.app);
    const screen = await draw(theme, <HomeNotifyPart here={here} part="devices" />, here);
    await until(screen, () => hasId(screen, 'homebox-notify-device-way_old'));
    return { box, screen };
  };

  it('keeps the phone switch separate and changes only the preview on its registered way', async () => {
    const devices = mine(true).map((d) => ({ ...d, previews: true }));
    const box = homeBox({
      'notify.devices': () => ({ devices, link: true }),
      'notify.settings': () => settings,
      'notify.settings.set': (input) => {
        const patch = input.devicePreview as { way: string; enabled: boolean };
        const row = devices.find((d) => d.way === patch.way);
        if (row) row.previews = patch.enabled;
        return settings;
      },
    });
    const here = hereOf(box.app, { minor: 47 });
    const phone = {
      state: { status: 'on' as const, registered: true },
      enable: vi.fn(),
      disable: vi.fn(),
      openSettings: vi.fn(),
    };
    const screen = await draw(theme, <HomeNotifyPart part="phone" here={{ ...here, notify: phone }} />, here);
    try {
      const current = () =>
        screen.all('Switch').find((n) => n.props.testID === 'homebox-notify-preview-here');
      await until(screen, () => !!current());
      expect(hasId(screen, 'homebox-notify-here')).toBe(true);
      expect(hasId(screen, 'homebox-notify-quiet')).toBe(false);
      expect(hasId(screen, 'homebox-notify-devices')).toBe(false);
      await act(async () => current()?.props.onValueChange(false));
      await until(screen, () => current()?.props.value === false);
      expect(box.of('notify.settings.set').map((s) => s.input)).toEqual([
        { devicePreview: { way: 'way_here', enabled: false } },
      ]);
      expect(devices[1]?.previews).toBe(true);
      expect(phone.disable).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it.each(['ios', 'android'])(
    'opens %s system settings without changing notification preferences',
    async (os) => {
      const original = Platform.OS;
      const box = homeBox({
        'notify.devices': () => ({ devices: [], link: true }),
        'notify.settings': () => settings,
      });
      const phone = {
        state: { status: 'off' as const },
        enable: vi.fn(),
        disable: vi.fn(),
        openSettings: vi.fn(),
      };
      const here = { ...hereOf(box.app), notify: phone };
      try {
        Object.assign(Platform, { OS: os });
        const screen = await draw(theme, <HomeNotifyPart part="phone" here={here} />, here);
        try {
          await press(screen, os === 'ios' ? 'homeSettings.iosSystem' : 'homeSettings.androidSystem');
          expect(phone.openSettings).toHaveBeenCalledOnce();
          expect(phone.enable).not.toHaveBeenCalled();
          expect(box.of('notify.settings.set')).toHaveLength(0);
        } finally {
          await screen.unmount();
        }
      } finally {
        Object.assign(Platform, { OS: original });
      }
    },
  );

  it('names the app of each, marks this app, and says why messages may come twice', async () => {
    const { screen } = await drawList(mine(true));
    try {
      const texts = screen.texts().join(' | ');
      expect(texts).toContain(NW.apps.home);
      expect(texts).toContain(NW.apps.whombat);
      expect(texts).toContain(NW.thisApp);
      expect(hasId(screen, 'homebox-notify-twice')).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it('asks before another one stops, saying which, and sends its way only on Stop messages', async () => {
    const { box, screen } = await drawList(mine(true));
    try {
      await press(screen, 'Remove Pixel 9, Whombat app');
      expect(hasId(screen, 'homebox-notify-stop')).toBe(true);
      expect(screen.texts().join(' ')).toContain(NW.stop.stays);
      expect(box.of('notify.unregister')).toHaveLength(0);
      await press(screen, NW.stop.cancel);
      expect(hasId(screen, 'homebox-notify-stop')).toBe(false);
      expect(box.of('notify.unregister')).toHaveLength(0);

      await press(screen, 'Remove Pixel 9, Whombat app');
      await press(screen, NW.stop.go);
      await until(screen, () => box.of('notify.unregister').length === 1);
      expect(box.of('notify.unregister').map((s) => s.input)).toEqual([{ way: 'way_old' }]);
      await until(screen, () => !hasId(screen, 'homebox-notify-stop'));
    } finally {
      await screen.unmount();
    }
  });

  it('takes this app off at once, as its switch does', async () => {
    const { box, screen } = await drawList(mine(true));
    try {
      await press(screen, 'Remove Pixel 9, Whombat Home app');
      expect(hasId(screen, 'homebox-notify-stop')).toBe(false);
      await until(screen, () => box.of('notify.unregister').length === 1);
      expect(box.of('notify.unregister')[0]?.input).toEqual({});
    } finally {
      await screen.unmount();
    }
  });

  it('shows an older Home box’s rows as before, guesses no app, and still asks before another one stops', async () => {
    const { box, screen } = await drawList(mine(false));
    try {
      const texts = screen.texts().join(' | ');
      expect(texts).toContain(NW.thisOne);
      expect(screen.all('Switch')).toHaveLength(0);
      expect(texts).not.toContain(NW.apps.whombat);
      expect(hasId(screen, 'homebox-notify-twice')).toBe(false);
      // Both are named Pixel 9 on Android: only the Home box's own mark tells which is this one.
      const removes = screen.all('Pressable').filter((n) => n.props.accessibilityLabel === 'Remove Pixel 9');
      expect(removes).toHaveLength(2);
      await act(async () => {
        removes[1]?.props.onPress?.({});
      });
      await screen.settle();
      expect(hasId(screen, 'homebox-notify-stop')).toBe(true);
      expect(box.of('notify.unregister')).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});

describe('a tapped notification on the phone', () => {
  const shown = new Set<ReactTestRenderer>();
  beforeEach(() => {
    routed.length = 0;
    page.focused = true;
    page.enabled = true;
  });
  afterEach(async () => {
    for (const renderer of shown) await act(async () => renderer.unmount());
    shown.clear();
  });

  /** A Home box whose opening of the alert waits until `release`, with its sealed sessions one after another. */
  function heldOpening(box = 'box-a') {
    let release = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const home = homeBox({
      'notify.alert.open': async () => {
        await waiting;
        return { status: 'alert', alert: greenhouse() };
      },
    });
    let session: object | null = { box };
    // As the app's own API: an answer counts only in the session it was asked in.
    home.app.reviewSession = () => {
      const asked = session;
      return asked ? () => session === asked : null;
    };
    const held = {
      box,
      connection: { session: () => session } as unknown as HomeConnection,
      queryClient: makeHomeBoxQueryClient(),
    };
    return {
      ...home,
      held,
      release,
      /** The open session's state, new on each draw. */
      open: () => session && { api: { major: 2, minor: 30 } as Version, you: { person: 'person-a' } },
      /** The sealed session ends and another opens, as after a drop or another person signing in. */
      offline: () => {
        session = null;
      },
      reconnect: () => {
        session = { box };
      },
    };
  }

  type Opening = ReturnType<typeof heldOpening>;
  const tap: HomePhoneTap = { box: 'box-a', joined: 'today', sender: 'registered', kind: 'run', ref: REF };
  const phone = {
    push: {
      native: { permission: async () => 'granted' },
      store: { get: async () => ({ device: 'registered', off: !page.enabled }) },
    } as unknown as HomePhonePush,
    own: {
      list: () => [{ box: 'box-a', joined: 'today' }],
    } as unknown as import('./device').HomeDevice['own'],
  };
  function Taps({ of }: { of: Opening }) {
    useHomePhoneTaps(of.held, of.app, of.open(), tap, phone);
    return null;
  }

  async function taps(of: Opening, { strict = false } = {}) {
    const node = (o: Opening) =>
      strict ? (
        <StrictMode>
          <Taps of={o} />
        </StrictMode>
      ) : (
        <Taps of={o} />
      );
    let drawn: ReactTestRenderer | null = null;
    await act(async () => {
      drawn = create(node(of));
    });
    const renderer = drawn as unknown as ReactTestRenderer;
    shown.add(renderer);
    return {
      redraw: (o: Opening) => act(async () => renderer.update(node(o))),
      close: async () => {
        shown.delete(renderer);
        await act(async () => renderer.unmount());
      },
    };
  }

  /** Lets a released answer run all the way through. */
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const asked = async (of: Opening) => {
    for (let i = 0; i < 20 && of.of('notify.alert.open').length === 0; i++) await settle();
    expect(of.of('notify.alert.open')).toHaveLength(1);
  };
  /** What the alert's page would find already opened. */
  const seeded = (of: Opening) =>
    of.held.queryClient
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.data !== undefined)
      .map((q) => q.state.data);

  it('keeps the original alert until its home opens after a retry', async () => {
    const box = heldOpening();
    box.offline();
    const drawn = await taps(box);
    expect(box.sent).toEqual([]);
    expect(routed).toEqual([]);
    box.reconnect();
    await drawn.redraw(box);
    await asked(box);
    await act(async () => box.release());
    expect(routed).toEqual([['HomeAlert', { box: 'box-a', ref: REF }]]);
  });

  it('waits until its page is visible again and never opens its answer over a newer tap', async () => {
    const box = heldOpening();
    const drawn = await taps(box);
    await asked(box);
    page.focused = false;
    await drawn.redraw(box);
    await act(async () => box.release());
    expect(routed).toEqual([]);
    page.focused = true;
    await drawn.redraw(box);
    expect(routed).toEqual([['HomeAlert', { box: 'box-a', ref: REF }]]);
    expect(box.of('notify.alert.open')).toHaveLength(1);
  });

  it('discards a hidden answer if messages were turned off before returning to it', async () => {
    const box = heldOpening();
    const drawn = await taps(box);
    await asked(box);
    page.focused = false;
    await drawn.redraw(box);
    await act(async () => box.release());
    page.enabled = false;
    page.focused = true;
    await drawn.redraw(box);
    expect(routed).toEqual([]);
    expect(seeded(box)).toEqual([]);
  });

  it('opens once, though React runs it twice and the screen draws again while it opens', async () => {
    const box = heldOpening();
    const drawn = await taps(box, { strict: true });
    await asked(box);
    await drawn.redraw(box);
    await drawn.redraw(box);
    box.release();
    await settle();
    await drawn.redraw(box);
    await settle();
    expect(routed).toEqual([['HomeAlert', { box: 'box-a', ref: REF }]]);
    expect(seeded(box)).toMatchObject([{ status: 'alert', alert: { incident: INCIDENT, revision: 2 } }]);
    expect(box.of('notify.alert.open').map((s) => s.input)).toEqual([{ ref: REF }]);
  });

  it('opens nothing when its session ended before the answer came, even before the screen draws again', async () => {
    const box = heldOpening();
    const drawn = await taps(box);
    await asked(box);
    box.reconnect();
    box.release();
    await settle();
    await drawn.redraw(box);
    await settle();
    expect(routed).toEqual([]);
    expect(seeded(box)).toEqual([]);
    expect(box.of('notify.alert.open')).toHaveLength(1);
  });

  it('opens nothing after its pages closed, or moved to another Home box', async () => {
    const left = heldOpening();
    const first = await taps(left);
    await asked(left);
    await first.close();
    left.release();
    await settle();
    expect(routed).toEqual([]);
    expect(seeded(left)).toEqual([]);

    const moved = heldOpening();
    const other = heldOpening('box-b');
    const second = await taps(moved);
    await asked(moved);
    await second.redraw(other);
    moved.release();
    await settle();
    expect(routed).toEqual([]);
    expect(seeded(moved)).toEqual([]);
    expect(other.sent).toEqual([]);
  });

  it('is handed with its ref only to the Home box it came from, and opens the alert’s page', async () => {
    const other = heldOpening('box-b');
    await taps(other);
    await settle();
    expect(other.sent).toEqual([]);
    expect(routed).toEqual([]);
    expect(homePushRoute('box-a', { to: 'alert', ref: REF })).toEqual({
      name: 'HomeAlert',
      params: { box: 'box-a', ref: REF },
    });
  });
});
