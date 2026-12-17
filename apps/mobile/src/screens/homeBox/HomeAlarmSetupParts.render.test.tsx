/**
 * The owner's alarm setup on the phone, part by part (Home API 2.34), drawn in the light and the dark theme over a
 * stand-in Home box for an invented home, Brook End: a gate added from scratch with the exact output, commands, feedback
 * and safety beam the owner chose, and nobody gains a right; what is still to add listed apart from what is wrong, only
 * the blocking ones holding back the review. Dutch too. Outputs stay disconnected.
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
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeAlarmSetupPart } from '../../homeBoxApp/HomeAlarmSetupPart';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { memoryStore, STORAGE_KEYS } from '../../lib/kv';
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
vi.mock('../../navigation/hooks', () => ({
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
