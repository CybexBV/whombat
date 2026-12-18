/**
 * The owner's alarm setup on the phone, part by part (Home API 2.34), drawn in the light and the dark theme over a
 * stand-in Home box for an invented home, Brook End: a gate added from scratch with the exact output, commands, feedback
 * and safety beam the owner chose, and nobody gains a right; what is still to add listed apart from what is wrong, only
 * the blocking ones holding back the review. Dutch too. Outputs stay disconnected. On a scrolled settings page a form
 * opens at its heading and closes back where it was opened, with a screen reader following; nothing drawn later moves
 * the page or the focus.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  type HomeAlarmValueChoice,
  type HomeAppApi,
  homeAlarmAddPartition,
  homeAlarmAddZone,
  homeAlarmFeedbackText,
  homeAlarmGrantSet,
  homeAlarmWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HomeAlarmSetupPart } from '../../homeBoxApp/HomeAlarmSetupPart';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
import type { SettingsScroll } from '../../settings/settingsScroll';
import { renderOnPhone } from '../../test/render';
import { ThemeProvider, useTheme } from '../../theme/theme';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The shared choice pills live with the move's parts, which draw marks and pick files a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/place', () => ({ PlaceState: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../../managed/expoFiles', () => ({ expoFileApi: {} }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), push: vi.fn(), canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
vi.mock('../../i18n', async (original) => ({
  ...(await original<typeof import('../../i18n')>()),
  useI18n: () => ({ rawLocale: locale.current }),
}));
vi.mock('../../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
  };
});

const locale = vi.hoisted(() => ({ current: 'en' }));
const W = homeAlarmWords('en');
const WS = W.setup;
const NW = homeAlarmWords('nl');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';
type Input = Record<string, unknown>;
type Setup = ReturnType<typeof homeAlarmAddPartition>;

const FEMKE = 'hp_femkebrookendaaa';

const value = (id: string, name: string, reading: unknown, more: Input = {}) => ({
  id,
  name,
  reading,
  since: null,
  compare: 'not_compared',
  ...more,
});
const row = (id: string, name: string, kind: string, values: ReturnType<typeof value>[]) => ({
  id,
  name,
  room: 'r1',
  roomName: 'Drive',
  kind,
  maker: 'zigbee',
  where: 'model',
  main: values[0] ?? null,
  more: values.slice(1),
  compare: 'not_compared',
});
const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' };
const DEVICES = [
  row('front-contact', 'Front contact', 'contact', [
    value('front-contact.open', 'Open', { kind: 'open', open: false }),
  ]),
  row('drive-gate', 'Drive gate', 'contact', [
    value(
      'drive-gate.position',
      'Position',
      { kind: 'number', value: 100, unit: '%' },
      { writable: true, range: percent },
    ),
    value('drive-gate.closed', 'Closed', { kind: 'open', open: false }),
  ]),
  row('drive-beam', 'Drive beam', 'sensor', [
    value('drive-beam.presence', 'Beam', { kind: 'presence', present: false }),
  ]),
  // A valve counts its position the other way round: never offered for a lock or gate.
  row('hall-valve', 'Hall valve', 'valve', [
    value('hall-valve.position', 'Position', null, { writable: true, range: percent }),
  ]),
];

const CONTACT: HomeAlarmValueChoice = {
  deviceId: 'front-contact',
  valueId: 'front-contact.open',
  label: 'Front contact · Open',
  room: 'Hall',
  sense: 'open',
};
const SAVED: Setup = (() => {
  let d = homeAlarmAddPartition(null, 'House', ['armed_away']);
  d = homeAlarmAddZone(d, { partition: 'house', name: 'Front door', type: 'entry_exit', value: CONTACT });
  d = homeAlarmGrantSet(d, FEMKE, 'arm', 'house', true);
  return homeAlarmGrantSet(d, FEMKE, 'disarm', 'house', true);
})();
const PREVIEW = {
  status: 'preview',
  revision: 3,
  change: 'save',
  ready: true,
  digest: 'e'.repeat(64),
  issues: [],
  notes: [],
  owns: [],
  frees: [],
  grants: [],
  clears: { latches: 0, lockouts: 0, evidence: false },
  armed: [],
  confirm: 'c'.repeat(64),
  expires: new Date(Date.now() + 120_000).toISOString(),
};

function homeBox() {
  const sent: { call: string; input: Input }[] = [];
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'people')
        return {
          you: FEMKE,
          people: [
            { person: FEMKE, name: 'Femke', role: 'owner', since: '2026-01-01T00:00:00Z', ways: null },
          ],
        };
      if (call === 'devices') return { rows: DEVICES, total: DEVICES.length, next: null };
      if (call === 'alarm.setup')
        return {
          status: 'setup',
          revision: 3,
          setup: SAVED,
          digest: 'd'.repeat(64),
          operation: 'off',
          savedAt: '2026-12-01T00:00:00Z',
          undo: { to: 'none' },
        };
      if (call === 'alarm.setup.preview') return PREVIEW;
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  const version = { major: 2, minor: 34 };
  const here = {
    box: 'hb_brookend',
    name: 'Brook End',
    role: 'owner',
    version,
    app,
    state: {
      phase: 'open',
      route: 'home_network',
      api: version,
      you: { person: FEMKE, role: 'owner' },
      reach: null,
    },
  } as unknown as HomeBoxHere;
  return { here, sent };
}

const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

type NodeMock = NonNullable<Parameters<typeof renderOnPhone>[1]>['nodeMock'];

async function draw(theme: Theme, page: ReactNode, nodeMock?: NodeMock) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>
    </ThemeProvider>,
    nodeMock ? { nodeMock } : {},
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
  ['View', 'Pressable', 'Text'].flatMap((type) => screen.all(type).map((n) => String(n.props.testID ?? '')));
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);
const roles = (screen: Drawn, role: string) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === role);
const pressable = (screen: Drawn, role: string, label: string) =>
  roles(screen, role).find((n) => n.props.accessibilityLabel === label);
const byId = (screen: Drawn, id: string) => screen.all('Pressable').find((n) => n.props.testID === id);

async function tap(screen: Drawn, node: ReturnType<typeof byId>, what: string) {
  if (!node || node.props.disabled) throw new Error(`no ${what}`);
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}
const press = (screen: Drawn, role: string, label: string) =>
  tap(screen, pressable(screen, role, label), `${role} ${label}`);
async function type(screen: Drawn, label: string, text: string) {
  const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
  if (!field) throw new Error(`no field ${label}`);
  await act(async () => field.props.onChangeText?.(text));
  await screen.settle();
}
const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
const of = (action: string, name: string) => fill(WS.of, { action, name });
const reviewed = (sent: { call: string; input: Input }[]) =>
  sent.filter((s) => s.call === 'alarm.setup.preview').at(-1)?.input.setup as Setup | undefined;

afterEach(() => {
  locale.current = 'en';
});

describe.each<Theme>(['light', 'dark'])('the alarm setup’s parts on the phone, %s', (theme) => {
  it('adds a gate from scratch with exactly what the owner chose, and gives nobody a right', async () => {
    const { here, sent } = homeBox();
    const screen = await draw(theme, <HomeAlarmSetupPart here={here} />);
    try {
      await until(screen, () => !!pressable(screen, 'button', WS.add.access));
      await press(screen, 'button', WS.add.access);
      await until(screen, () => hasId(screen, 'alarm-setup-access'));
      expect(hasId(screen, 'alarm-setup-access-no-rights')).toBe(true);
      // Nothing is chosen for the owner: trying to add says what is missing and adds nothing.
      await press(screen, 'button', WS.add.add);
      for (const m of ['name', 'kind', 'output', 'commands', 'feedback'])
        expect(hasId(screen, `alarm-setup-access-missing-${m}`)).toBe(true);
      await type(screen, WS.name, 'Drive gate');
      await tap(screen, byId(screen, 'alarm-setup-access-kind-gate'), 'gate');
      await until(screen, () => hasId(screen, 'alarm-setup-access-output-drive-gate.position'));
      expect(hasId(screen, 'alarm-setup-access-output-hall-valve.position')).toBe(false);
      await tap(screen, byId(screen, 'alarm-setup-access-output-drive-gate.position'), 'output');
      await press(screen, 'radio', WS.door.gate.position);
      const closed = `${fill(WS.pick.value, { device: 'Drive gate', value: 'Closed' })} · ${homeAlarmFeedbackText(
        { sense: 'open', securedWhen: false },
        'gate',
        { locale: 'en' },
      )}`;
      await press(screen, 'radio', closed);
      await type(screen, WS.door.maxAgeS, '90');
      await press(screen, 'button', WS.add.add);
      // A gate needs its safety beam: still nothing goes into the draft.
      expect(hasId(screen, 'alarm-setup-access-missing-obstruction')).toBe(true);
      expect(hasId(screen, 'alarm-setup-access-missing-feedback')).toBe(false);
      expect(hasId(screen, 'alarm-setup-draft')).toBe(false);
      await tap(screen, byId(screen, 'alarm-setup-access-sensor-drive-beam.presence'), 'beam');
      await press(screen, 'radio', 'House');
      await press(screen, 'button', WS.add.add);
      await until(screen, () => hasId(screen, 'alarm-setup-draft'));
      expect(pressable(screen, 'button', of(WS.change, 'Drive gate'))).toBeDefined();
      await press(screen, 'button', WS.review);
      await until(screen, () => !!reviewed(sent));
      const setup = reviewed(sent) as Setup;
      expect(setup.access).toEqual([
        {
          id: 'drive_gate',
          name: 'Drive gate',
          kind: 'gate',
          output: { deviceId: 'drive-gate', valueId: 'drive-gate.position' },
          release: { kind: 'position', percent: 0 },
          secure: { kind: 'position', percent: 100 },
          feedback: {
            deviceId: 'drive-gate',
            valueId: 'drive-gate.closed',
            sense: 'open',
            securedWhen: false,
            maxAgeS: 90,
          },
          obstruction: { deviceId: 'drive-beam', valueId: 'drive-beam.presence', sense: 'presence' },
          partition: 'house',
          armRequiresSecured: false,
          remoteRelease: false,
          automationMaySecure: false,
        },
      ]);
      expect(setup.grants).toEqual(SAVED.grants);
      expect(sent.some((s) => s.call === 'alarm.operation' || s.call === 'alarm.setup.save')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('lists a zone without modes as still to add, and holds back the review', async () => {
    const { here } = homeBox();
    const screen = await draw(theme, <HomeAlarmSetupPart here={here} />);
    try {
      await until(screen, () => !!pressable(screen, 'button', of(WS.change, 'Front door')));
      await press(screen, 'button', of(WS.change, 'Front door'));
      await until(screen, () => hasId(screen, 'alarm-setup-zone'));
      await press(screen, 'checkbox', W.modes.armed_away);
      await press(screen, 'button', WS.done);
      await until(screen, () => hasId(screen, 'alarm-setup-gaps'));
      expect(screen.texts()).toContain(fill(WS.problems.zoneModes, { name: 'Front door' }));
      expect(hasId(screen, 'alarm-setup-problems')).toBe(false);
      expect(pressable(screen, 'button', WS.review)?.props.disabled).toBe(true);
    } finally {
      await screen.unmount();
    }
  });
});

describe('the alarm setup’s parts on the phone in Dutch', () => {
  it('asks for a lock or gate in Dutch', async () => {
    locale.current = 'nl';
    const { here } = homeBox();
    const screen = await draw('dark', <HomeAlarmSetupPart here={here} />);
    try {
      await until(screen, () => !!pressable(screen, 'button', NW.setup.add.access));
      await press(screen, 'button', NW.setup.add.access);
      await until(screen, () => hasId(screen, 'alarm-setup-access'));
      expect(screen.texts()).toEqual(expect.arrayContaining([NW.setup.door.title, NW.setup.door.rights]));
      expect(NW.setup.door.title).not.toBe(WS.door.title);
    } finally {
      await screen.unmount();
    }
  });
});

/**
 * A settings page scrolled to `y`, as the setup sees it: each drawn part starts where `at` says by its test id, read
 * when the setup measures it, and `scrollTo` records where the page was sent.
 */
function scrolledPage(y: number, at: Record<string, number>) {
  const scrollTo = vi.fn();
  const scroll = {
    view: { current: { scrollTo } },
    content: { current: {} },
    y: { current: y },
  } as unknown as SettingsScroll;
  const nodeMock = (element: { props: Record<string, unknown> }) => {
    const testID = String(element.props.testID ?? '');
    return {
      label: element.props.accessibilityLabel,
      measureLayout: (_to: unknown, ok: (x: number, y: number, width: number, height: number) => void) =>
        ok(0, at[testID] ?? 0, 390, 40),
    };
  };
  return { scroll, scrollTo, nodeMock, at, last: () => scrollTo.mock.calls.at(-1)?.[0] };
}

const laidOut = async (screen: Drawn, testID: string) => {
  const frame = screen.all('View').find((n) => n.props.testID === testID);
  if (!frame) throw new Error(`no ${testID}`);
  await act(async () => frame.props.onLayout?.({}));
};
const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

describe('the alarm setup’s forms on a scrolled settings page, with a screen reader', () => {
  const focus = vi.fn();
  const landed = () => (focus.mock.calls.at(-1)?.[0] as { label?: string } | undefined)?.label;
  const had = AccessibilityInfo.sendAccessibilityEvent;
  beforeEach(() => {
    focus.mockClear();
    vi.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    Object.assign(AccessibilityInfo, { sendAccessibilityEvent: focus });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(AccessibilityInfo, { sendAccessibilityEvent: had });
  });

  it('opens a new lock or gate at its heading and comes back to Locks and gates where it was', async () => {
    const { here, sent } = homeBox();
    // The owner scrolled down to Locks and gates: it starts 200 below the top of the page.
    const p = scrolledPage(1200, {
      'alarm-setup': 300,
      'alarm-setup-section-access': 1400,
      'alarm-setup-access': 700,
    });
    const screen = await draw('light', <HomeAlarmSetupPart here={here} scroll={p.scroll} />, p.nodeMock);
    try {
      await until(screen, () => !!pressable(screen, 'button', WS.add.access));
      await press(screen, 'button', WS.add.access);
      await until(screen, () => hasId(screen, 'alarm-setup-access'));
      // The form starts at the top, its line just showing above its heading; a screen reader starts on the heading.
      expect(p.last()).toEqual({ y: 688, animated: false });
      await until(screen, () => landed() === WS.door.title);
      expect(focus).toHaveBeenLastCalledWith(expect.anything(), 'focus');
      // Reading the devices, laying the form out again and filling it in move neither the page nor the focus.
      const scrolls = p.scrollTo.mock.calls.length;
      const focused = focus.mock.calls.length;
      await until(screen, () => sent.some((s) => s.call === 'devices'));
      await laidOut(screen, 'alarm-setup-access');
      await type(screen, WS.name, 'Drive gate');
      await tap(screen, byId(screen, 'alarm-setup-access-kind-gate'), 'gate');
      await wait(400);
      expect(p.scrollTo.mock.calls.length).toBe(scrolls);
      expect(focus.mock.calls.length).toBe(focused);
      // Something above the form grows: the page follows, so the form stays where it is on screen.
      p.at['alarm-setup-access'] = 760;
      await laidOut(screen, 'alarm-setup-access');
      expect(p.last()).toEqual({ y: 748, animated: false });
      // Cancel: Locks and gates comes back where it was, with the screen reader on its heading. Nothing was sent.
      await press(screen, 'button', WS.cancel);
      expect(hasId(screen, 'alarm-setup-access')).toBe(false);
      expect(p.last()).toEqual({ y: 1200, animated: false });
      await until(screen, () => landed() === WS.access);
      expect(sent.some((s) => s.call.startsWith('alarm.') && s.call !== 'alarm.setup')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('keeps a zone’s form in place as the switch above it goes, comes back to the zone, then shows the save', async () => {
    const zone = SAVED.zones[0]?.id ?? '';
    const { here } = homeBox();
    const p = scrolledPage(900, {
      'alarm-setup': 300,
      [`alarm-setup-zone-${zone}`]: 1000,
      'alarm-setup-zone': 500,
      'alarm-setup-review': 520,
    });
    const screen = await draw('dark', <HomeAlarmSetupPart here={here} scroll={p.scroll} />, p.nodeMock);
    try {
      await until(screen, () => !!pressable(screen, 'button', of(WS.change, 'Front door')));
      await press(screen, 'button', of(WS.change, 'Front door'));
      await until(screen, () => hasId(screen, 'alarm-setup-zone'));
      expect(p.last()).toEqual({ y: 488, animated: false });
      await until(screen, () => landed() === fill(WS.zone.title, { name: 'Front door' }));
      // The first change makes a draft and the rehearsal switch above the form goes: the page follows the form up.
      expect(pressable(screen, 'button', WS.toShadow)).toBeDefined();
      await tap(screen, byId(screen, 'alarm-setup-supervised'), 'supervision');
      expect(pressable(screen, 'button', WS.toShadow)).toBeUndefined();
      p.at['alarm-setup-zone'] = 448;
      await laidOut(screen, 'alarm-setup-zone');
      expect(p.last()).toEqual({ y: 436, animated: false });
      // Done: the zone comes back where it was on screen, 100 below the top, with the screen reader on its name.
      p.at[`alarm-setup-zone-${zone}`] = 948;
      await press(screen, 'button', WS.done);
      expect(p.last()).toEqual({ y: 848, animated: false });
      await until(screen, () => landed() === 'Front door');
      // The review opens at its heading too. Saving closes it: the start of the setup shows, where the outcome is said.
      await press(screen, 'button', WS.review);
      await until(screen, () => hasId(screen, 'alarm-setup-review'));
      expect(p.last()).toEqual({ y: 508, animated: false });
      await until(screen, () => landed() === WS.preview.title);
      await press(screen, 'button', WS.preview.save);
      expect(hasId(screen, 'alarm-setup-review')).toBe(false);
      expect(p.last()).toEqual({ y: 288, animated: false });
      await until(screen, () => landed() === W.rehearsal.off);
    } finally {
      await screen.unmount();
    }
  });
});
