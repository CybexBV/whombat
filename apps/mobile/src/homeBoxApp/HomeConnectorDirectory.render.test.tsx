/** Native Settings and its local reviews over one signed-in, made-up Home box. */
import { homeSetupWords } from '@whombat/client/home-box';
import {
  connectorAddressWords,
  connectorDirectoryWords,
  connectorManageWords,
  connectorStory,
  type DiscoveredDevice,
  type HomeAppApi,
  type HomeTeaching,
  HUE_ASK_EVERY_MS,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  homeHandoffWords,
  homePowers,
  homeQuestionWords,
  homeSessionApi,
  hueGuideWords,
  type TeachingPanel,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, FAKE_ADDRESSES, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import type { ComponentProps, ReactNode } from 'react';
import { AccessibilityInfo, AppState, type AppStateStatus } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { openSignInPage } from '../managed/openSignInPage';
import { HomeLearningSettings, HomeTeachingPanel } from '../screens/homeBox/HomeTeaching';
import type { SettingsScroll } from '../settings/settingsScroll';
import { renderOnPhone } from '../test/render';
import { ThemeProvider } from '../theme/theme';
import { HomeConnectorDirectory } from './HomeConnectorDirectory';
import { HomeConnectorManage } from './HomeConnectorManage';
import { HomeHueGuide } from './HomeHueGuide';
import { HomeKnxSetup } from './HomeKnxSetup';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';
import { HomeWebHostProvider } from './questionHost';

vi.mock('../data/BurrowProvider', async (original) => ({
  ...(await original<object>()),
  useBurrowBase: () => ({ mode: 'managed', me: { name: 'Mara' }, clock: Date.now }),
}));
vi.mock('../ui/sheet', async (original) => ({
  ...(await original<object>()),
  useAfterSheet: () => ({ later: (run: () => void) => run(), onDismissed: () => {} }),
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../managed/ui', () => ({ ErrorLine: () => null }));
vi.mock('./moveParts', () => ({ MoveChip: () => null }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/openSignInPage', () => ({ openSignInPage: vi.fn(async () => {}) }));
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
const nav = vi.hoisted(() => ({
  focused: true,
  dispatch: vi.fn(),
  navigate: vi.fn(),
  back: null as (() => void) | null,
}));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => nav.focused,
  usePreventRemove: (active: boolean, prevent: (event: unknown) => void) => {
    nav.back = active ? () => prevent({ data: { action: { type: 'GO_BACK' } } }) : null;
  },
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../settings/SettingsPageFrame', async () => {
  const { ScrollView, Text, View } = await import('react-native');
  return {
    SettingsPage: ({
      title,
      children,
      scroll,
    }: {
      title: string;
      children: ReactNode;
      scroll?: SettingsScroll;
    }) => (
      <View>
        <ScrollView ref={scroll?.view}>
          <Text>{title}</Text>
          {children}
        </ScrollView>
      </View>
    ),
  };
});

const w = connectorDirectoryWords('en');
const dw = homeDiscoveryWords('en');
type Options = Parameters<typeof createFakeHomeApp>[0];
type Screen = Awaited<ReturnType<typeof renderOnPhone>>;
const open = new Set<Screen>();
const initialAppState = AppState.currentState;
afterEach(async () => {
  for (const screen of open) await screen.unmount();
  open.clear();
  nav.focused = true;
  nav.back = null;
  AppState.currentState = initialAppState;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function fixture(options: Options = {}) {
  const as = options.as ?? 'owner';
  const fake = createFakeHomeApp({ empty: true, route: 'home_network', ...options, as });
  const app = homeAppApi(() => fake.session);
  const state = fake.connection.state();
  const entry = fake.entry();
  const name = homeBoxName(entry);
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: as,
    powers: homePowers(as),
    forget: vi.fn(),
  };
  return { here, fake };
}

async function until(screen: Screen, check: () => boolean) {
  for (let tries = 0; tries < 75 && !check(); tries++) await screen.settle();
  expect(check()).toBe(true);
}
async function press(screen: Screen, label: string) {
  const button = screen.buttons().find((b) => b.label === label);
  expect(button?.disabled, 'enabled button').toBe(false);
  await button?.press();
  await screen.settle();
}
async function search(screen: Screen, query: string) {
  await act(async () => screen.all('TextInput')[0]?.props.onChangeText(query));
  await screen.settle();
}
async function back(screen: Screen) {
  expect(nav.back).toBeTypeOf('function');
  await act(async () => nav.back?.());
  await screen.settle();
}

const element = (
  here: HomeBoxHere,
  browser = vi.fn(async (_url: string) => ({ type: 'cancel' })),
  props: Partial<ComponentProps<typeof HomeConnectorDirectory>> = {},
) => (
  <HomeBoxHereProvider value={here}>
    <HomeWebHostProvider
      value={{
        origin: 'https://app.example.com',
        opener: { platform: 'ios', browser, system: vi.fn(), watch: vi.fn() },
      }}
    >
      <HomeConnectorDirectory here={here} back="Settings" {...props} />
    </HomeWebHostProvider>
  </HomeBoxHereProvider>
);
async function draw({ here, fake } = fixture(), locale = 'en', scrollTo?: () => void) {
  const browser = vi.fn(async (_url: string) => ({ type: 'cancel' }));
  const calls = vi.spyOn(fake.session, 'call');
  const page = element(here, browser);
  const screen = await renderOnPhone(
    locale === 'nl' ? (
      <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: 'dark' })}>{page}</ThemeProvider>
    ) : (
      page
    ),
    {
      locale,
      ...(scrollTo ? { nodeMock: ({ props }) => ({ label: props.accessibilityLabel, scrollTo }) } : {}),
    },
  );
  open.add(screen);
  await until(screen, () => !screen.texts().includes(connectorDirectoryWords(locale).access.loading));
  await screen.settle();
  const requested = () => calls.mock.calls.map(([call]) => call);
  return { here, fake, screen, browser, requested };
}
function guide(screen: Screen) {
  return screen.all('View')[0]?.findAllByType(HomeHueGuide)[0]?.props as
    | ComponentProps<typeof HomeHueGuide>
    | undefined;
}
function manager(screen: Screen) {
  return screen.all('View')[0]?.findAllByType(HomeConnectorManage)[0]?.props as
    | ComponentProps<typeof HomeConnectorManage>
    | undefined;
}

it.each(['en', 'nl'])(
  'browses and filters locally, explains model evidence, and scans only on request (%s)',
  async (locale) => {
    const { screen, requested } = await draw(fixture({ as: 'admin' }), locale);
    const t = connectorDirectoryWords(locale);
    expect(screen.texts()).toContain(t.subtitle);
    expect(screen.buttons().map((b) => b.label)).toEqual(
      expect.arrayContaining([
        'Philips Hue',
        'KNX',
        'Matter',
        'Zigbee',
        'Shelly',
        'HomeWizard',
        'Victron GX',
        'Menerga',
        connectorStory('c-p1', locale)?.name,
        connectorStory('c-victron-charger', locale)?.name,
        'MQTT',
        'ESPHome',
      ]),
    );
    expect(screen.texts()).not.toContain(t.connected);
    await search(screen, 'Phillips Hue');
    expect(screen.texts()).toContain('Philips Hue');
    expect(screen.texts()).not.toContain('Menerga');
    await search(screen, 'Hue Z9999');
    expect(screen.texts()).toContain(t.evidence.unverified);
    await search(screen, 'BSB002');
    expect(screen.texts()).toContain(t.evidence.simulated);
    await press(screen, 'Philips Hue');
    expect(screen.texts()).toEqual(
      expect.arrayContaining([t.local, t.reads, t.controls, t.requires, t.limits, t.models, t.protocols]),
    );
    expect(guide(screen)).toBeUndefined();
    await back(screen);
    expect(screen.all('TextInput')[0]?.props.value).toBe('BSB002');
    await search(screen, '');
    const energy = screen.all('Pressable').find((n) => n.props.accessibilityLabel === t.category.energy);
    expect(energy?.props.accessibilityRole).toBe('radio');
    await act(async () => energy?.props.onPress());
    expect(screen.texts()).toContain('HomeWizard');
    expect(screen.texts()).not.toContain('Philips Hue');
    await search(screen, 'zzzzzz');
    expect(screen.texts()).toContain(t.empty);
    expect(requested()).not.toContain('discovery.scan');
    await press(screen, t.scan);
    expect(requested().filter((c) => c === 'discovery.scan')).toHaveLength(1);
    expect(requested()).not.toContain('connectors.guide');
    expect(requested()).not.toContain('connectors.build.start');
  },
);

it('denies a member even on a direct link and drops a live review on role change', async () => {
  const member = fixture({ as: 'member' });
  const denied = await draw(member);
  expect(denied.screen.texts()).toContain(w.access.forbidden);
  expect(denied.requested()).not.toContain('connectors.directory');
  expect(denied.screen.all('TextInput')).toHaveLength(0);
  const { screen } = await draw();
  await press(screen, 'Philips Hue');
  await press(screen, w.action.addBridge);
  expect(guide(screen)?.action).toMatchObject({ kind: 'hue', target: null });
  await screen.rerender(element(member.here));
  expect(guide(screen)).toBeUndefined();
  expect(screen.texts()).toContain(w.access.forbidden);
});

it('hands off just the hosted Connectors path after previewing the handoff', async () => {
  const { screen, here, browser, requested } = await draw();
  await search(screen, 'Phillips Hue');
  await press(screen, 'Philips Hue');
  await until(screen, () => screen.buttons().some((b) => b.label === homeQuestionWords('en').ask));
  await press(screen, homeQuestionWords('en').ask);
  expect(browser).not.toHaveBeenCalled();
  expect(screen.texts()).toContain(homeHandoffWords('en').private);
  await press(screen, homeHandoffWords('en').open);
  expect(browser).toHaveBeenCalledWith(`https://app.example.com/homebox/${here.box}/connectors`);
  expect(nav.dispatch).not.toHaveBeenCalled();
  expect(requested()).not.toContain('connectors.guide');
});

describe('adding by address on the phone', () => {
  const aw = connectorAddressWords('en');
  const mw = connectorManageWords('en');
  const states = { 'c-motion-blinds': 'download', 'c-solaredge': 'download' } as const;
  const field = (screen: Screen, label: string | RegExp) =>
    screen.all('TextInput').find((n) => String(n.props.accessibilityLabel).match(label));
  async function type(screen: Screen, label: string | RegExp, value: string) {
    await until(screen, () => !!field(screen, label));
    await act(async () => field(screen, label)?.props.onChangeText(value));
  }
  const ready = (screen: Screen, label: string) =>
    until(screen, () => screen.buttons().some((b) => b.label === label && !b.disabled));

  it('asks a connector’s key in its own steps, and comes back filled in after a wrong one', async () => {
    const { screen } = await draw(fixture({ connectors: { address: { states } } }));
    await search(screen, 'Motion Blinds');
    await press(screen, 'Motion Blinds');
    await press(screen, aw.add);
    await press(screen, aw.before.next);
    await type(screen, aw.where.address, FAKE_ADDRESSES.blindsOtherKey);
    await press(screen, aw.where.look);
    await ready(screen, aw.found.yesAdd);
    await press(screen, aw.found.yesAdd);
    const key = /Key from the Motion app/;
    await until(screen, () => !!field(screen, key));
    expect(field(screen, key)?.props.secureTextEntry).toBe(true);
    await type(screen, key, '12ab-34cd-56ef78');
    await press(screen, mw.add);
    await until(screen, () => screen.texts().includes(mw.setupProblem.wrong_answer));
    await press(screen, mw.again);
    await until(screen, () => !!field(screen, aw.where.address));
    expect(field(screen, aw.where.address)?.props.value).toBe(FAKE_ADDRESSES.blindsOtherKey);
    await back(screen);
    expect(field(screen, aw.where.address)).toBeUndefined();
  });

  it('opens the Link settings for the owner while the box can’t fetch the connector', async () => {
    const { screen } = await draw();
    await search(screen, 'SolarEdge');
    await press(screen, 'SolarEdge inverter');
    expect(screen.texts()).toContain(aw.note.link);
    expect(screen.buttons().some((b) => b.label === aw.add)).toBe(false);
    await press(screen, mw.settings);
    expect(nav.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'HomeBoxSettings',
        params: expect.objectContaining({ section: 'connections' }),
      }),
    );
  });
});

describe('Teach Home on the phone', () => {
  const found: DiscoveredDevice = {
    id: 'airgradient:84f703a1b2c4',
    category: 'unsupported',
    support: 'can_learn',
    maker: null,
    brand: 'airgradient',
    name: 'AirGradient ONE',
    model: 'I-9PSL',
    address: '10.100.20.71',
    port: 80,
    via: 'mdns',
    hardwareId: null,
    state: 'new',
    deviceKind: 'sensor',
    needs: null,
    sleeps: false,
    generation: null,
    seenAt: '2026-12-12T15:10:00+01:00',
    existingDevice: null,
  };

  async function drawIn(here: HomeBoxHere, page: ReactNode) {
    const screen = await renderOnPhone(<HomeBoxHereProvider value={here}>{page}</HomeBoxHereProvider>);
    await screen.settle();
    await screen.settle();
    return screen;
  }

  function home(as: FakeHomePerson) {
    const { here, fake } = fixture({ as, minor: 11 });
    const base = fake.session.call.bind(fake.session);
    let learning = false;
    fake.session.call = (async (call, input) => {
      if (call === 'discovery' || call === 'discovery.scan') {
        return {
          items: [found],
          scanning: false,
          lastScanAt: found.seenAt,
          shellyPushUrl: null,
          next: null,
        };
      }
      if (call === 'builder.status' || call === 'builder.learning.set') {
        if (call === 'builder.learning.set') learning = (input as { on: boolean }).on;
        return {
          learning,
          ai: { state: 'signed_out' },
          build: null,
          canCancel: false,
          cannot: learning ? 'signed_out' : 'learning_off',
          client: null,
        };
      }
      return base(call, input);
    }) as HomeAppApi['call'];
    return here;
  }

  it.each(['owner', 'admin', 'member'] as const)(
    'shows the right entries for a %s on a Home box',
    async (role) => {
      const here = home(role);
      const settings = await drawIn(here, <HomeLearningSettings here={here} />);
      const learning = settings.buttons().find((button) => button.label === 'Learning devices');
      expect(!!learning).toBe(role !== 'member');
      if (learning) {
        await learning.press();
        await settings.settle();
        expect(settings.all('Switch')).toHaveLength(role === 'owner' ? 1 : 0);
        if (role === 'owner') {
          await act(async () => {
            settings.all('Switch')[0]?.props.onValueChange(true);
          });
          await settings.settle();
          expect(settings.all('Switch')[0]?.props.value).toBe(true);
          const signIn = settings.buttons().find((button) => button.label === 'Sign in to Claude');
          expect(signIn?.disabled).toBe(false);
          await signIn?.press();
          await settings.settle();
          expect(settings.texts()).toEqual(
            expect.arrayContaining(['Claude subscription', 'Anthropic API key']),
          );
        } else {
          expect(settings.buttons().some((button) => button.label.includes('Claude'))).toBe(false);
        }
      }
      await settings.unmount();

      const screen = await drawIn(here, <HomeConnectorDirectory here={here} back="Settings" />);
      const words = homeDiscoveryWords('en');
      const find = screen.buttons().find((button) => button.label === words.addDevices);
      expect(!!find).toBe(role !== 'member');
      if (find) {
        expect(screen.texts()).toContain(w.older);
        expect(screen.texts()).toContain(found.name);
        expect(screen.texts()).not.toContain(words.empty);
        expect(screen.texts().some((text) => text.includes(words.unsupportedTitle))).toBe(false);
        const teach = screen
          .buttons()
          .find((button) => button.label === `Teach Home, ${found.name}, ${found.address}`);
        expect(teach?.disabled).toBe(false);
        await teach?.press();
        await screen.settle();
        expect(screen.texts().some((text) => text.includes('Claude'))).toBe(true);
        expect(screen.buttons().find((button) => button.label === 'Teach Home')?.disabled).toBe(true);
        expect(screen.buttons().some((button) => button.label === words.scanAgain)).toBe(false);
      }
      await screen.unmount();
    },
  );

  function panelBody(panel: TeachingPanel) {
    const here = home('owner');
    const teaching: HomeTeaching = {
      panel,
      busy: false,
      teach: 'Teach Home',
      hint: '',
      ask: vi.fn(),
      close: { label: 'Back', run: vi.fn() },
      settings: { label: 'Learning devices', run: vi.fn() },
      current: null,
    };
    return drawIn(here, <HomeTeachingPanel teaching={teaching} here={here} panel={panel} />);
  }

  it('masks a private answer and clears it on submit even while the step stays open', async () => {
    const run = vi.fn();
    const screen = await panelBody({
      key: 'secret',
      kind: 'signin',
      title: 'Claude',
      link: { url: 'https://example.com/claude', label: 'Open Claude' },
      fields: [{ key: 'code', label: 'Code', secret: true }],
      primary: { label: 'Sign in', run },
    });
    await screen
      .buttons()
      .find((button) => button.label === 'Open Claude')
      ?.press();
    expect(openSignInPage).toHaveBeenCalledWith('https://example.com/claude');
    const field = () => screen.all('TextInput')[0]?.props;
    expect(field()).toMatchObject({ secureTextEntry: true, autoComplete: 'off' });
    await act(async () => {
      field()?.onChangeText('test input');
    });
    await screen
      .buttons()
      .find((button) => button.label === 'Sign in')
      ?.press();
    expect(run).toHaveBeenCalledWith({ code: 'test input' });
    expect(field()?.value).toBe('');
    await screen.unmount();
  });

  it('shows the readings and waits for Start reading before sending the name and room', async () => {
    const run = vi.fn();
    const screen = await panelBody({
      key: 'ready',
      kind: 'ready',
      title: found.name,
      steps: { label: '4/4', items: ['Looking', 'Reading', 'Checking', 'Ready'], current: 3 },
      groups: [{ title: 'Readings', rows: [{ label: 'Humidity', value: '46 %' }] }],
      fields: [{ key: 'name', label: 'Name', secret: false, initial: found.name }],
      room: { label: 'Room', none: 'No room' },
      primary: { label: 'Start reading', run },
    });
    expect(screen.texts()).toEqual(expect.arrayContaining(['Ready', '46 %']));
    const kitchen = screen
      .all('Pressable')
      .find(
        (node) => node.props.accessibilityLabel === 'Kitchen' && node.props.accessibilityRole === 'radio',
      );
    expect(kitchen).toBeDefined();
    await act(async () => {
      screen.all('TextInput')[0]?.props.onChangeText('Air quality');
      kitchen?.props.onPress();
    });
    expect(run).not.toHaveBeenCalled();
    await screen
      .buttons()
      .find((button) => button.label === 'Start reading')
      ?.press();
    expect(run).toHaveBeenCalledWith({ name: 'Air quality', room: 'kitchen' });
    await screen.unmount();
  });
});

// Selecting a row opens an idle review. The family given to a guide survives a simultaneous directory change.
it('keeps the second bridge selected, unmounts on blur and requires a fresh Continue tap', async () => {
  const { screen, here, fake, requested } = await draw();
  const api = fake.session;
  const bridges = (await api.call('discovery', {})).items.filter((i) => i.maker === 'hue');
  const second = bridges[1];
  if (!second) throw new Error('Second fixture bridge missing');
  await search(screen, 'Philips Hue');
  await press(screen, `${w.action.pair}, ${second.name}, ${second.address}`);
  const chosen = guide(screen);
  expect(chosen?.action).toMatchObject({ kind: 'hue', target: { discovery: second.id } });
  expect(chosen?.family.found.map((f) => f.item.id)).toEqual(bridges.map((b) => b.id));
  expect(requested()).not.toContain('connectors.guide');
  // Another client starts a setup, so its discovery disappears from fresh results.
  const pending = await api.call('connectors.guide', {
    action: 'start',
    family: 'c-philips-hue',
    target: { discovery: second.id },
  });
  if (pending.state === 'refused') throw new Error('Missing fixture setup');
  await screen.rerender(element(here));
  expect(guide(screen)?.family).toBe(chosen?.family);
  nav.focused = false;
  await screen.rerender(element(here));
  expect(screen.all('View')).toHaveLength(0);
  nav.focused = true;
  await screen.rerender(element(here));
  const resume = () => screen.buttons().find((b) => b.label.startsWith(`${w.action.resume}, `));
  await until(screen, () => !!resume());
  expect(guide(screen)).toBeUndefined();
  expect(requested().filter((c) => c === 'connectors.guide')).toHaveLength(1);
  await resume()?.press();
  expect(guide(screen)?.action).toMatchObject({ kind: 'resume', setup: pending.setup });
  expect(nav.dispatch).not.toHaveBeenCalled();
  await act(async () => fake.setReachable(false));
  expect(guide(screen)).toBeUndefined();
  expect(screen.texts()).toContain(w.access.offline);
});

it('shows per-bridge health, a real device link and another bridge on the same family page', async () => {
  let failed = '';
  const f = fixture({ connectors: { hueOffline: (address) => address === failed } });
  const api = f.fake.session;
  const bridges = (await api.call('discovery', {})).items.filter((i) => i.maker === 'hue');
  for (const bridge of bridges) {
    const start = await api.call('connectors.guide', {
      action: 'start',
      family: 'c-philips-hue',
      target: { discovery: bridge.id },
    });
    if (start.state === 'refused') throw new Error('Missing fixture setup');
    const approve = await api.call('connectors.guide', {
      action: 'approve',
      setup: start.setup,
      revision: start.revision,
      understood: true,
    });
    if (approve.state === 'refused') throw new Error('Missing fixture approval');
    const paired = await api.call('connectors.guide', {
      action: 'check',
      setup: approve.setup,
      revision: approve.revision,
    });
    if (paired.state !== 'connected') throw new Error('Fixture bridge unavailable');
    await api.call('connectors.guide', { action: 'finish', setup: paired.setup, revision: paired.revision });
  }
  failed = bridges[0]?.address ?? '';
  const [first, second] = (await api.call('connectors.directory', {})).connections.filter(
    (c) => c.family === 'c-philips-hue',
  );
  if (!first || !second || !first.deviceIds[0]) throw new Error('Missing bridge devices');
  const device = first.deviceIds[0];
  const name = (await api.call('device', { device })).device.name;
  const { screen, here } = await draw(f);
  await press(screen, 'Philips Hue');
  await press(screen, w.inventory.settings);
  await until(screen, () => screen.buttons().some((b) => b.label === name));
  expect(screen.texts()).toEqual(
    expect.arrayContaining([
      first.name,
      second.name,
      w.status.unreachable,
      w.status.reading,
      w.action.anotherBridge,
    ]),
  );
  expect(screen.texts().filter((t) => t === w.devices(2))).toHaveLength(2);
  expect(screen.texts()).not.toContain(device);
  await press(screen, `${w.action.reconnect}, ${second.name}, ${second.address}`);
  expect(guide(screen)?.action).toMatchObject({ kind: 'hue', target: { connection: second.id } });
  await back(screen);
  await press(screen, name);
  expect(nav.dispatch).toHaveBeenLastCalledWith({
    name: 'HomeDevice',
    params: { homeBox: here.box, device, back: w.title },
  });
  nav.focused = false;
  await screen.rerender(element(here));
  nav.focused = true;
  await screen.rerender(element(here));
  await until(screen, () => screen.texts().includes(w.action.anotherBridge));
  expect(screen.texts()).toContain(second.name);
});

it.each([{ minor: 46 }, { minor: 47, connectors: { setup: false as const } }])(
  'keeps legacy Hue idle until explicit pairing on 2.$minor without guide support',
  async (options) => {
    const { screen, requested, fake } = await draw(fixture(options));
    expect(screen.texts()).toContain(w.older);
    await search(screen, 'Hue');
    const found = (await fake.session.call('discovery', {})).items.find((i) => i.maker === 'hue');
    if (!found) throw new Error('Missing fixture bridge');
    await press(screen, `${w.action.pair}, ${found.name}, ${found.address}`);
    const hue = homeDeviceSetupWords('en').hue;
    expect(guide(screen)).toBeUndefined();
    expect(screen.all('TextInput').find((n) => n.props.accessibilityLabel === hue.address)?.props.value).toBe(
      found.address,
    );
    expect(requested()).not.toContain('hue.pair');
    await press(screen, hue.pair);
    expect(requested()).toContain('hue.pair');
    expect(requested()).not.toContain('connectors.guide');
    expect(requested()).not.toContain('connectors.directory');
    await back(screen);
  },
);

it('keeps Zigbee and Matter actions manual; clears a masked code when leaving', async () => {
  const { screen, requested } = await draw();
  const setup = homeDeviceSetupWords('en');
  await press(screen, 'Zigbee');
  await press(screen, setup.zigbee.title);
  expect(requested()).not.toContain('zigbee.permitJoin');
  await back(screen);
  await back(screen);
  await press(screen, 'Matter');
  await press(screen, setup.matter.title);
  const code = () => screen.all('TextInput').find((n) => n.props.accessibilityLabel === setup.matter.code);
  expect(code()?.props).toMatchObject({ secureTextEntry: true, autoComplete: 'off' });
  await act(async () => code()?.props.onChangeText('test'));
  await back(screen);
  await press(screen, setup.matter.title);
  expect(code()?.props.value).toBe('');
  expect(requested()).not.toContain('matter.commission');
});

it('opens an identified KNX interface from discovery and keeps KNX and Hue out of the bulk tools', async () => {
  const { screen, fake, requested } = await draw();
  const found = (await fake.session.call('discovery', {})).items;
  const gateway = found.find((i) => i.maker === 'knx');
  const bridge = found.find((i) => i.maker === 'hue');
  if (!gateway || !bridge) throw new Error('Missing fixture gateways');
  await press(screen, dw.addDevices);
  await until(screen, () => screen.texts().includes(gateway.name));
  const bulk = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'checkbox');
  expect(bulk.length).toBeGreaterThan(0);
  expect(bulk.every((b) => !b.props.accessibilityState.checked)).toBe(true);
  for (const item of found.filter(
    (i) =>
      ['hue', 'knx', 'matter'].includes(i.maker ?? '') || i.support === 'ready' || i.support === 'can_learn',
  )) {
    expect(bulk.some((b) => b.props.accessibilityLabel === item.name)).toBe(false);
  }
  expect(screen.texts()).toContain(dw.haBannerTitle);
  expect(screen.all('Switch').some((n) => n.props.accessibilityLabel === dw.showIgnored)).toBe(true);
  expect(requested()).not.toContain('discovery.scan');
  await press(screen, `${w.action.knx}: ${gateway.name}, ${gateway.address}`);
  const knx = () => screen.all('View')[0]?.findAllByType(HomeKnxSetup)[0]?.props;
  expect(knx()?.discovery).toBe(gateway.id);
  await back(screen);
  expect(screen.texts()).toContain(dw.foundTitle);
  await press(screen, `${w.action.pair}: ${bridge.name}, ${bridge.address}`);
  expect(guide(screen)?.action).toMatchObject({ kind: 'hue', target: { discovery: bridge.id } });
  await back(screen);
  expect(screen.texts()).toContain(dw.foundTitle);
  await back(screen);
  await press(screen, 'KNX');
  await press(screen, w.action.knx);
  expect(knx()?.discovery).toBeNull();
  expect(requested()).not.toContain('discovery.add');
  expect(requested()).not.toContain('discovery.scan');
  expect(requested()).not.toContain('connectors.guide');
});

it('reviews only the selected nearby device, and a fresh list must still match before adding', async () => {
  const { screen, fake, requested } = await draw();
  const api = fake.session;
  const items = (await api.call('discovery', {})).items;
  const first = items.find((i) => i.maker === 'shelly');
  const other = items.find((i) => i.maker === 'victron');
  if (!first || !other) throw new Error('Missing fixture discoveries');
  const review = (item: DiscoveredDevice) =>
    press(screen, `${w.action.review}, ${item.name}, ${item.address}`);
  await review(first);
  expect(screen.texts()).toContain(first.name);
  expect(screen.texts()).not.toContain(other.name);
  expect(requested()).not.toContain('discovery.add');
  await api.call('discovery.ignore', { id: first.id, ignored: true });
  await press(screen, dw.manualAdd);
  expect(screen.texts()).toContain(w.stale);
  expect(requested()).not.toContain('discovery.add');
  await press(screen, w.back);
  await review(other);
  await press(screen, dw.manualAdd);
  expect(api.call).toHaveBeenCalledWith('discovery.add', { items: [{ id: other.id }] });
  expect(requested().filter((c) => c === 'discovery.add')).toHaveLength(1);
});

it('scopes manual HomeWizard setup and tests only the entered address', async () => {
  const { screen, fake, requested } = await draw();
  await press(screen, 'HomeWizard');
  await press(screen, dw.manualToggle);
  expect(screen.all('TextInput').some((n) => n.props.secureTextEntry)).toBe(false);
  const address = screen.all('TextInput').find((n) => n.props.accessibilityLabel === dw.manualAddress);
  const input = '10.100.20.84';
  await act(async () => address?.props.onChangeText(input));
  expect(requested()).not.toContain('discovery.addManual');
  await press(screen, dw.manualTest);
  expect(fake.session.call).toHaveBeenCalledWith('discovery.addManual', {
    maker: 'homewizard',
    address: input,
    testOnly: true,
  });
  await press(screen, dw.manualAdd);
  expect(fake.session.call).toHaveBeenCalledWith('discovery.addManual', {
    maker: 'homewizard',
    address: input,
    testOnly: false,
  });
});

it('can turn off KNX from Device sources without forgetting the interface', async () => {
  const box = fixture();
  const api = box.fake.session;
  const { settings } = await api.call('sources', {});
  const address = '10.100.20.21';
  await api.call('sources.set', { ...settings, knx: { on: true, interface: address } });
  const { screen } = await draw(box);
  await press(screen, w.inventory.addConnector);
  const sw = homeSetupWords('en').sources;
  await press(screen, w.action.sources);
  await until(screen, () => screen.buttons().some((b) => b.label === sw.makers.knx));
  await press(screen, sw.makers.knx);
  const toggle = screen
    .all('Pressable')
    .find((n) => n.props.accessibilityRole === 'checkbox' && n.props.accessibilityLabel === sw.read);
  expect(toggle?.props.accessibilityState.checked).toBe(true);
  await act(async () => toggle?.props.onPress());
  await press(screen, sw.save);
  expect((await api.call('sources', {})).settings.knx).toEqual({ on: false, interface: address });
});

it('saves one source without overwriting a concurrently added USB adapter', async () => {
  const { screen, fake } = await draw();
  const api = fake.session;
  const sw = homeSetupWords('en').sources;
  await press(screen, 'Victron GX');
  await press(screen, w.action.sources);
  const field = () => screen.all('TextInput').find((n) => n.props.accessibilityLabel === sw.address);
  await until(screen, () => !!field());
  await act(async () => field()?.props.onChangeText('10.100.20.48'));
  const usb = (await api.call('discovery', {})).items.find((i) => i.maker === 'zigbee');
  if (!usb) throw new Error('Missing fixture coordinator');
  await api.call('discovery.add', { items: [{ id: usb.id }] });
  await press(screen, sw.save);
  expect(api.call).toHaveBeenCalledWith(
    'sources.set',
    expect.objectContaining({
      zigbee: expect.objectContaining({ on: true }),
      victron: expect.objectContaining({ address: '10.100.20.48' }),
    }),
  );
});

it.each(['MQTT', 'ESPHome'])(
  'sends an owner to the %s filter and explains the owner requirement to admins',
  async (family) => {
    const { screen } = await draw();
    await press(screen, family);
    await press(screen, w.action.push);
    const filter = () =>
      screen.all('Pressable').find((n) => n.props.testID === `home-push-filter-${family.toLowerCase()}`);
    await until(screen, () => !!filter());
    expect(filter()?.props.accessibilityState.checked ?? filter()?.props.accessibilityState.selected).toBe(
      true,
    );
    const admin = await draw(fixture({ as: 'admin' }));
    await press(admin.screen, family);
    expect(admin.screen.texts()).toContain(w.note.owner);
    expect(admin.screen.buttons().some((b) => b.label === w.action.push)).toBe(false);
    expect(admin.requested()).not.toContain('push.setup');
  },
);

it('clears filters to find equipment, opens only a signed review and links installed permissions to learning', async () => {
  const f = fixture();
  const api = f.fake.session;
  const item = (await api.call('discovery', {})).items.find((i) => i.support === 'ready');
  const family = (await api.call('connectors.directory', {})).families.find((i) => i.origin === 'catalog');
  if (!item || !family) throw new Error('Missing fixture offer');
  const { screen, requested } = await draw(f);
  await search(screen, family.title);
  await press(screen, family.title);
  await press(screen, w.action.found);
  expect(screen.all('TextInput')[0]?.props.value).toBe('');
  expect(requested()).not.toContain('discovery.scan');
  await search(screen, item.name);
  await press(screen, `${w.action.install}, ${item.name}, ${item.address}`);
  expect(manager(screen)?.manager.panel).toMatchObject({ kind: 'install', name: item.name });
  expect(requested()).not.toContain('connectors.install');
  await back(screen);
  // A different client installs the fixture. The next visit can inspect it without revisiting the install form.
  await api.call('ownLink.set', { on: true });
  const first = await api.call('connectors.install', { discovery: item.id });
  await api.call('connectors.setup.step', { setup: first.setup });
  await api.call('connectors.setup.step', { setup: first.setup, answers: { pin: '0'.repeat(4) } });
  const next = await draw(f);
  await press(next.screen, w.inventory.addConnector);
  await press(next.screen, family.title);
  await press(next.screen, w.action.manage);
  await until(next.screen, () => manager(next.screen)?.manager.panel?.kind === 'installed');
  expect(manager(next.screen)?.learning).toBeTypeOf('function');
  expect(requested()).not.toContain('connectors.remove');
});

it.each([true, false])(
  'moves focus once to the unfiltered nearby list or its scan button, nearby equipment %s',
  async (nearby) => {
    const f = fixture();
    const api = f.fake.session;
    const family = (await api.call('connectors.directory', {})).families.find((i) => i.origin === 'catalog');
    if (!family) throw new Error('Missing fixture family');
    if (!nearby) {
      const call = api.call.bind(api);
      api.call = (async (name, input) => {
        if (name === 'discovery') return { ...(await call('discovery', {})), items: [], next: null };
        return call(name, input);
      }) as HomeAppApi['call'];
    }
    const scrollTo = vi.fn();
    const { screen, requested } = await draw(f, 'en', scrollTo);
    await press(screen, family.title);
    await press(screen, w.action.found);
    const focus = vi.fn();
    const send = AccessibilityInfo.sendAccessibilityEvent;
    vi.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    Object.assign(AccessibilityInfo, { sendAccessibilityEvent: focus });
    try {
      const frame = screen.all('View').find((v) => v.props.testID === 'home-connector-found');
      const layout = () => frame?.props.onLayout({ nativeEvent: { layout: { y: 120 } } });
      await act(async () => layout());
      await act(async () => layout());
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 120, animated: false });
      expect(focus).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ label: nearby ? w.found : w.scan }),
        'focus',
      );
      expect(requested()).not.toContain('discovery.scan');
    } finally {
      Object.assign(AccessibilityInfo, { sendAccessibilityEvent: send });
    }
  },
);

it('opens Link and accounts from a signed install only on request, leaving Link off', async () => {
  const { screen, here, fake, requested } = await draw();
  const cm = connectorManageWords('en');
  const offer = (await fake.session.call('discovery', {})).items.find((i) => i.support === 'ready');
  if (!offer) throw new Error('Missing fixture offer');
  await search(screen, offer.name);
  await press(screen, `${w.action.install}, ${offer.name}, ${offer.address}`);
  await press(screen, cm.add);
  await until(screen, () => screen.texts().includes(cm.linkOff));
  expect(nav.dispatch).not.toHaveBeenCalled();
  await press(screen, cm.settings);
  expect(nav.dispatch).toHaveBeenLastCalledWith({
    name: 'HomeBoxSettings',
    params: { box: here.box, section: 'connections', back: w.title },
  });
  expect(requested()).not.toContain('ownLink.set');
  expect(manager(screen)).toBeUndefined();
});

async function startHue(buttonPressed: boolean) {
  const listeners = new Set<(state: AppStateStatus) => void>();
  vi.spyOn(AppState, 'addEventListener').mockImplementation((event, listener) => {
    if (event === 'change') listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  });
  const appState = (state: AppStateStatus) =>
    act(async () => {
      AppState.currentState = state;
      for (const listener of [...listeners]) listener(state);
    });
  const { screen, fake, here, requested } = await draw(
    fixture({ connectors: { hueButton: () => buttonPressed } }),
  );
  const bridge = (await fake.session.call('discovery', {})).items.find((i) => i.maker === 'hue');
  if (!bridge) throw new Error('Missing fixture bridge');
  const words = hueGuideWords('en');
  await press(screen, `${w.action.pair}, ${bridge.name}, ${bridge.address}`);
  const check = [words.start, bridge.name, bridge.address].join(' · ');
  await until(screen, () => screen.buttons().some((b) => b.label === check));
  await press(screen, check);
  expect(screen.texts()).toContain(words.confirm);
  const count = () => requested().filter((c) => c === 'connectors.guide').length;
  expect(count()).toBe(1);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  await screen
    .buttons()
    .find((b) => b.label === words.approve)
    ?.press();
  await act(async () => vi.advanceTimersByTimeAsync(HUE_ASK_EVERY_MS + 10).then(() => {}));
  expect(count()).toBe(3);
  return { screen, fake, here, bridge, words, count, appState };
}

it.each(['navigation', 'background'])(
  'stops polling when covered by %s and offers pending setup without resuming automatically',
  async (cover) => {
    const { screen, here, bridge, count, appState } = await startHue(false);
    if (cover === 'background') await appState('background');
    else {
      nav.focused = false;
      await screen.rerender(element(here));
    }
    await act(async () => vi.advanceTimersByTimeAsync(HUE_ASK_EVERY_MS * 3).then(() => {}));
    expect(count()).toBe(3);
    vi.useRealTimers();
    if (cover === 'background') {
      await until(screen, () => screen.texts().includes(w.pending));
      await press(screen, [w.action.resume, bridge.name, bridge.address].join(', '));
      expect(guide(screen)).toBeUndefined();
      await appState('active');
    } else {
      nav.focused = true;
      await screen.rerender(element(here));
    }
    await until(screen, () => screen.texts().includes(w.pending));
    expect(guide(screen)).toBeUndefined();
    expect(count()).toBe(3);
  },
);

async function editHueLamp() {
  const started = await startHue(true);
  vi.useRealTimers();
  const { screen, words } = started;
  await until(screen, () => screen.texts().includes(words.review));
  const field = () => screen.all('TextInput')[0]?.props;
  const lamp = field()?.value;
  await act(async () => field()?.onChangeText('Window'));
  expect(field()?.value).toBe('Window');
  return { ...started, field, lamp };
}

it('keeps unsaved Hue names and rooms across an app switch until the person saves', async () => {
  const { screen, fake, words, count, appState, field, lamp } = await editHueLamp();
  await press(screen, [lamp, words.room, words.noRoom].join(' · '));
  const kitchen = screen
    .all('Pressable')
    .find(
      (p) => p.props.accessibilityRole === 'radio' && p.props.accessibilityLabel.startsWith('Kitchen · '),
    );
  expect(kitchen).toBeDefined();
  const room = [lamp, words.room, kitchen?.props.accessibilityLabel].join(' · ');
  await act(async () => kitchen?.props.onPress());
  await appState('inactive');
  await appState('background');
  await appState('active');
  expect(field()?.value).toBe('Window');
  expect(screen.texts()).toEqual(expect.arrayContaining([words.connected, words.review]));
  expect(screen.buttons().some((b) => b.label === room)).toBe(true);
  expect(count()).toBe(3);
  await press(screen, words.finish);
  expect(count()).toBe(4);
  expect(fake.session.call).toHaveBeenCalledWith(
    'connectors.guide',
    expect.objectContaining({
      action: 'finish',
      changes: [{ device: expect.any(String), name: 'Window', room: 'kitchen' }],
    }),
  );
  expect(screen.texts()).toContain(words.done);
});

it('ignores Hue edits and taps delivered while hidden or left over from before an app switch', async () => {
  const { screen, words, count, appState, field } = await editHueLamp();
  const tap = (label: string) =>
    screen.all('Pressable').find((p) => p.props.accessibilityLabel === label)?.props.onPress;
  const finish = tap(words.finish);
  const skip = tap(words.skip);
  const rename = field()?.onChangeText;
  await appState('inactive');
  await act(async () => skip({}));
  await appState('background');
  expect(screen.all('TextInput')).toHaveLength(0);
  await act(async () => {
    finish({});
    skip({});
    rename('Hidden');
  });
  await appState('active');
  await act(async () => finish({}));
  expect(field()?.value).toBe('Window');
  expect(count()).toBe(3);
});

it.each(['screen', 'session', 'role'])(
  'discards a hidden Hue review when the %s changes and resumes only saved placements',
  async (change) => {
    const { screen, here, fake, bridge, words, count, appState, field, lamp } = await editHueLamp();
    await appState('background');
    if (change === 'session') await act(async () => fake.setReachable(false));
    else if (change === 'role') {
      await screen.rerender(element({ ...here, role: 'member', powers: homePowers('member') }));
    } else {
      nav.focused = false;
      await screen.rerender(element(here));
    }
    expect(guide(screen)).toBeUndefined();
    nav.focused = true;
    await act(async () => fake.setReachable(true));
    await appState('active');
    await screen.rerender(element({ ...here, state: here.connection.state() }));
    await until(screen, () => screen.texts().includes(w.pending));
    await press(screen, [w.action.resume, bridge.name, bridge.address].join(', '));
    expect(count()).toBe(3);
    await press(screen, [words.resume, bridge.name, bridge.address].join(' · '));
    expect(count()).toBe(4);
    expect(field()?.value).toBe(lamp);
    expect(screen.buttons().find((b) => b.label === words.finish)?.disabled).toBe(true);
  },
);

it.each(['owner', 'admin'] as const)(
  'opens Learning devices in the picker with the right controls for %s',
  async (as) => {
    const { screen, requested } = await draw(fixture({ as }));
    await press(screen, 'Learning devices');
    expect(screen.all('Switch')).toHaveLength(as === 'owner' ? 1 : 0);
    expect(requested()).not.toContain('connectors.build.start');
    expect(requested()).not.toContain('builder.learning.set');
    await back(screen);
    expect(screen.texts()).toContain(w.browse);
  },
);

it('keeps the catalogue available after a failed discovery and retries only a requested read', async () => {
  const f = fixture();
  const api = f.fake.session;
  const call = api.call.bind(api);
  let failed = true;
  api.call = (async (name, input) => {
    if (failed && name === 'discovery') throw new Error('No answer');
    return call(name, input);
  }) as HomeAppApi['call'];
  const { screen, requested } = await draw(f);
  expect(screen.texts()).toContain(w.discoveryFailed);
  expect(screen.texts()).toContain(w.browse);
  expect(screen.texts()).not.toContain(w.found);
  expect(requested()).not.toContain('discovery.scan');
  failed = false;
  await press(screen, w.scan);
  await until(screen, () => screen.texts().includes(w.found));
  expect(screen.texts()).not.toContain(w.discoveryFailed);
});

it('retries a directory failure without scanning or starting setup', async () => {
  const f = fixture();
  const api = f.fake.session;
  const call = api.call.bind(api);
  let failed = true;
  api.call = (async (name, input) => {
    if (failed && name === 'connectors.directory') throw new Error('No answer');
    return call(name, input);
  }) as HomeAppApi['call'];
  const { screen, requested } = await draw(f);
  expect(screen.texts()).toContain(w.access.failed);
  expect(screen.texts()).not.toContain(w.browse);
  failed = false;
  await press(screen, w.refresh);
  await until(screen, () => screen.texts().includes(w.browse));
  expect(requested()).not.toContain('discovery.scan');
  expect(requested()).not.toContain('connectors.guide');
});
it('shows signed offers separately in advanced discovery and restores the picker search after Back', async () => {
  const { screen, fake, requested } = await draw();
  const offer = (await fake.session.call('discovery', {})).items.find((i) => i.support === 'ready');
  if (!offer) throw new Error('Missing fixture offer');
  await search(screen, 'KNX');
  await press(screen, dw.addDevices);
  const review = `${w.action.install}: ${offer.name}, ${offer.address}`;
  await until(screen, () => screen.buttons().some((b) => b.label === review));
  expect(screen.texts()).toContain(w.note.ready);
  await press(screen, review);
  expect(manager(screen)?.manager.panel?.kind).toBe('install');
  expect(requested()).not.toContain('connectors.install');
  await back(screen);
  expect(screen.texts()).toContain(dw.foundTitle);
  await back(screen);
  expect(screen.all('TextInput')[0]?.props.value).toBe('KNX');
  expect(requested()).not.toContain('discovery.scan');
});

it('refuses to overwrite a changed source, then reopens with the fresh value', async () => {
  const { screen, fake, requested } = await draw();
  const api = fake.session;
  const sw = homeSetupWords('en').sources;
  await press(screen, 'Menerga');
  await press(screen, w.action.sources);
  const field = () => screen.all('TextInput').find((n) => n.props.accessibilityLabel === sw.address);
  await until(screen, () => !!field());
  await act(async () => field()?.props.onChangeText('10.100.20.27'));
  const { settings } = await api.call('sources', {});
  const address = '10.100.20.39';
  await api.call('sources.set', { ...settings, menerga: { ...settings.menerga, address } });
  await press(screen, sw.save);
  expect(requested().filter((name) => name === 'sources.set')).toHaveLength(1);
  expect(screen.texts()).toContain('These settings changed. Close this form and open it again.');
  await press(screen, sw.cancel);
  await press(screen, w.action.sources);
  expect(field()?.props.value).toBe(address);
});

it('opens a grouped Shelly device and keeps network information behind an explicit tap', async () => {
  const { screen, requested } = await draw(fixture({ empty: false }));
  expect(screen.buttons().filter((b) => b.label === 'Shelly')).toHaveLength(1);
  expect(screen.texts()).not.toContain('Dishwasher');
  await press(screen, 'Shelly');
  await until(screen, () => screen.texts().includes('Dishwasher'));
  await search(screen, 'dishwasher');
  expect(screen.texts()).not.toContain('Fridge');
  const row = screen.buttons().find((b) => b.label?.includes('Dishwasher'));
  if (!row) throw Error('Missing device');
  await row.press();
  await until(screen, () => screen.texts().includes(w.inventory.details));
  expect(screen.texts()).not.toContain('10.100.20.51');
  await press(screen, w.inventory.details);
  expect(screen.texts()).toContain('10.100.20.51');
  await back(screen);
  expect(screen.all('TextInput')[0]?.props.value).toBe('dishwasher');
  await back(screen);
  expect(screen.texts()).toContain('Shelly');
  expect(requested()).not.toContain('control');
  expect(requested()).not.toContain('discovery.scan');
});

it('opens KNX setup on a wall button heard elsewhere, and leaves it closed after Back', async () => {
  const { here } = fixture({ empty: false });
  const screen = await renderOnPhone(
    element(here, undefined, { addKnxButton: { address: '6/1/9', scene: 4 } }),
  );
  open.add(screen);
  const typed = () => screen.all('TextInput').map((field) => field.props.value);
  await until(screen, () => typed().includes('6/1/9'));
  expect(typed()).toContain('Scene 4');
  await back(screen);
  expect(typed()).not.toContain('6/1/9');
});
