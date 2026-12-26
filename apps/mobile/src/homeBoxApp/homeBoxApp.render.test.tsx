/**
 * Whombat Home as boxes of their own on the phone, drawn over the made-up shared Home box: the switcher lists a Home box
 * once under YOUR HOMES however many of the person's Whombats link it, and a join still waiting doesn't open; People
 * puts its sections in the mock's order, shows the owner others' ways in by kind only and their decisions, and a member
 * none of that but Leave, and lists a passkey's phones and browsers under it; Settings gives its owner the Control switch and remote help; joining waits with the Home box's code on screen;
 * Settings → Whombat Home on a Whombat lists what it links.
 */
import { homeBoxChannelChoice, homeBoxWords, homeSetupWords, homeSince } from '@whombat/client/home-box';
import { FAKE_RECOVERY_CODE } from '@whombat/client/home-box/fake';
import {
  connectorDirectoryWords,
  connectorPageWords,
  fillWords,
  type HomeSwitchRow,
  homeAdviceWords,
  homeAppApi,
  homeBoxAppWords,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeDashboardWords,
  homeInviteLink,
  homePowers,
  homeRecoveryWords,
  homeSessionApi,
  homeSwitchRows,
  memoryOwnHomeBoxStore,
  peopleMobileWords,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  FAKE_HOME_KEYS,
  FAKE_HOME_OWN_HOST,
  type FakeHomePerson,
} from '@whombat/client/home-box-app/fake';
import {
  accountPageWords,
  type ControlApi,
  type PasskeyPlatform,
  type PersonalPasskeyListStore,
  remoteHelpText,
  remoteHelpWords,
} from '@whombat/client/managed';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { useI18n } from '../i18n';
import { type PhoneFrame, PhoneFrameContext } from '../managed/phoneFrame';
import { renderOnPhone } from '../test/render';
import { AddBoxChoice } from './AddBoxChoice';
import { HomeBoxAddPage } from './AddPage';
import { type HomeDevice, HomeDeviceContext } from './device';
import { useHomeBoxes } from './entries';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';
import type { HomeJoinDeps } from './joinDeps';
import { HomeBoxPeoplePage } from './PeoplePage';
import { HomeBoxSettingsPage } from './SettingsPage';
import { HomeBoxSwitchRows, phoneHomesSeen } from './SwitchRows';
import { memoryHomeIdentityStore } from './stores';

const updating = vi.hoisted(() => ({
  liveEnabled: vi.fn(() => false),
  subscribeLive: () => () => {},
  stopLive: vi.fn(async () => false),
}));
vi.mock('../homePresence/live', () => updating);
vi.mock('../screens/homeBox/dashboards/peoplePhoto', () => ({
  pickPortrait: async () => ({
    uri: 'file:///preview.jpg',
    width: 1200,
    height: 800,
    release: vi.fn(),
    encode: async () => '/9j/AAAA',
  }),
}));
vi.mock('../product', () => ({ IS_HOME: true, PRODUCT: 'home', APP_ID: 'com.whombat.home' }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
const kits = vi.hoisted(() => ({
  saveHomeKit: vi.fn(async (_name: string, _text: string) => true),
  pickHomeKit: vi.fn<() => Promise<string | null>>(),
}));
vi.mock('./recoveryFiles', () => kits);
// The move's Home Assistant mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
// The move's Settings rows share Home's parts, whose empty states draw Dusty; a test doesn't load his pictures.
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
vi.mock('../ui/clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));
// The Whombat mark on a way in's tile is drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
const dispatch = vi.hoisted(() => vi.fn());
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ dispatch, navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
// Remote help asks only while its screen is in front: here it always is. A command line's files are the phone's own.
vi.mock('@react-navigation/native', () => ({
  useIsFocused: () => true,
  usePreventRemove: vi.fn(),
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../managed/remoteHelpFiles', () => ({ transcriptFiles: {} }));
// The pages' frame (back bar and scrolling) is every settings page's; drawn here as its title, lead and parts alone.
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
  };
});
// The cards' parts draw the avatars, which a test can't load; plain stand-ins with the same words and fields.
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Pressable, Text, TextInput, View } = await import('react-native');
  return {
    Card: ({ children }: { children: ReactNode }) => createElement(View, null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    Note: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    IconTile: () => null,
    LinkRow: ({ title, onPress }: { title: string; onPress: () => void }) =>
      createElement(
        Pressable,
        { accessibilityRole: 'button', accessibilityLabel: title, onPress },
        createElement(Text, null, title),
      ),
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
// The other Whombats come from the pool; one more that links the same Home box, set per test.
const pool = vi.hoisted(() => ({ snapshots: [] as unknown[] }));
vi.mock('../all/host', () => ({ useAllSnapshots: () => pool.snapshots, useAllWhombats: () => null }));

const W = homeBoxAppWords('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };

function phoneDevice(as: FakeHomePerson = 'owner'): HomeDevice {
  const app = createFakeHomeApp({ as, via: HOME_WHOMBAT });
  return {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: { app, whombat: HOME_WHOMBAT },
  };
}

/** The switcher's Home box rows, from the phone's own list of them. */
/** The person's Whombat around the page, as in the app (its clock and time zone). */
function InWhombat({ children }: { children: ReactNode }) {
  return (
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      {children}
    </BurrowProvider>
  );
}

function Rows({ onOpen }: { onOpen: (box: string) => void }) {
  const { rawLocale } = useI18n();
  const homes = useHomeBoxes();
  return <HomeBoxSwitchRows rows={homeSwitchRows(homes.entries, null, rawLocale)} onOpen={onOpen} />;
}

function hereFor(as: FakeHomePerson): HomeBoxHere {
  const fake = createFakeHomeApp({ as, via: HOME_WHOMBAT });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
  return {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({
      app,
      status: () => homeBoxStatus(entry, fake.connection.state(), { openedAt: null }),
    }),
    role: as,
    powers: homePowers(as),
    forget: () => {},
  };
}

describe('Whombat Home on the phone', () => {
  it('lists a Home box once when two of the person’s Whombats link it, and opens it', async () => {
    const device = phoneDevice();
    const fake = device.demo?.app;
    if (!fake) throw new Error('no made-up Home box');
    pool.snapshots = [
      {
        device: 'office-whombat',
        name: 'Office Whombat',
        status: 'open',
        viewerRole: 'owner',
        appliance: null,
        homeBoxes: [fake.linked()],
      },
    ];
    const opened: string[] = [];
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <Rows onOpen={(box) => opened.push(box)} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    const box = fake.box;
    const rows = screen.all('Pressable').filter((n) => String(n.props.testID ?? '').startsWith('homebox-'));
    expect(rows.map((n) => n.props.testID)).toEqual([`homebox-${box}`]);
    expect(screen.texts()).toContain(W.menu.kicker);
    expect(screen.texts()).toContain(homeBoxName(fake.entry()));
    await act(async () => {
      rows[0]?.props.onPress?.({});
    });
    expect(opened).toEqual([box]);
    pool.snapshots = [];
  });

  it('shows what waits on a home beside its row, and the tick on the open one', async () => {
    const base = {
      name: 'Linden Lane',
      state: 'ready' as const,
      reachable: false,
      reach: 'unknown' as const,
      dot: 'off' as const,
      opens: true,
      line: 'Whombat Home',
      label: 'Linden Lane, Whombat Home, 3 waiting for you',
    };
    const screen = await renderOnPhone(
      <HomeBoxSwitchRows
        rows={[
          { ...base, box: 'hbx-one', here: false, waiting: 3 },
          { ...base, box: 'hbx-two', here: true, waiting: 5 },
        ]}
        onOpen={() => {}}
      />,
    );
    expect(screen.texts()).toContain('3');
    // The open home has its tick, not a count.
    expect(screen.texts()).not.toContain('5');
  });

  it('doesn’t open a Home box whose join waits for the owner’s yes', async () => {
    const waiting: HomeSwitchRow = {
      box: 'hbx-waiting',
      name: 'Linden Lane',
      state: 'waiting',
      reachable: false,
      here: false,
      reach: 'waiting',
      dot: null,
      opens: false,
      line: W.menu.waiting,
      label: `Linden Lane, ${W.menu.waiting}`,
      waiting: 0,
    };
    const screen = await renderOnPhone(<HomeBoxSwitchRows rows={[waiting]} onOpen={() => {}} />);
    const row = screen.all('Pressable').find((n) => n.props.testID === 'homebox-hbx-waiting');
    expect(row?.props.disabled).toBe(true);
    expect(screen.texts()).toContain(W.menu.waiting);
  });

  it('gives the open home a green dot while its session answers, and no other home one the phone hasn’t reached', () => {
    const fake = createFakeHomeApp({ as: 'owner', via: HOME_WHOMBAT });
    const open = fake.entry();
    const other = { ...open, box: 'hbx-birch', name: 'Birch Row' };
    const live = fake.connection.state();
    expect(live.phase).toBe('open');
    const rows = (state: typeof live) =>
      homeSwitchRows([open, other], open.box, 'en', {
        app: 'phone',
        seen: phoneHomesSeen({ box: open.box, state }),
      });
    const [here, birch] = rows(live);
    expect(here).toMatchObject({ here: true, dot: 'on', line: W.menu.here });
    // Nothing asked the other home: it says what it is, and its dot stays grey.
    expect(birch).toMatchObject({ here: false, dot: 'off', reachable: false });
    // While the open home's session is down, its dot is grey too.
    expect(rows({ phase: 'connecting' })[0]).toMatchObject({ here: true, dot: 'off' });
  });

  it('offers Add a Whombat Home in the Home app’s sheet, straight to it', async () => {
    const onHome = vi.fn();
    const screen = await renderOnPhone(<AddBoxChoice open onHome={onHome} />);
    const add = W.standalone.phone.addHome;
    expect(screen.texts()).toContain(add);
    expect(screen.texts()).not.toContain(W.menu.add);
    const buttons = screen.all('Pressable');
    expect(buttons).toHaveLength(1);
    await act(async () => {
      buttons[0]?.props.onPress?.({});
    });
    expect(onHome).toHaveBeenCalledOnce();
  });

  it('adds and removes a profile picture without enabling presence', async () => {
    const here = hereFor('member');
    const before = await here.app.call('presence', {});
    const m = peopleMobileWords('en');
    const phone = await renderOnPhone(
      <HomeBoxHereProvider value={here}>
        <HomeBoxPeoplePage />
      </HomeBoxHereProvider>,
    );
    await phone.settle();
    const button = (label: string) => {
      const match = phone.buttons().find((item) => item.label === label);
      if (!match) throw new Error('Missing button ' + label);
      return match;
    };
    await button(m.addPhoto).press();
    await button(m.choose).press();
    await phone.settle();
    await button(m.upload).press();
    await phone.settle();
    expect(
      phone.all('ExpoImage').some((node) => node.props.source.uri === 'data:image/jpeg;base64,/9j/AAAA'),
    ).toBe(true);
    await button(m.changePhoto).press();
    await button(m.clear).press();
    await phone.settle();
    expect(button(m.addPhoto)).toBeTruthy();
    expect((await here.app.call('presence', {})).sharing).toBe(before.sharing);
    await phone.unmount();
  });

  it('shows People in the mock’s order, with others’ ways in by kind only, to the owner', async () => {
    const owner = await renderOnPhone(
      <HomeBoxHereProvider value={hereFor('owner')}>
        <HomeBoxPeoplePage />
      </HomeBoxHereProvider>,
    );
    await owner.settle();
    const texts = owner.texts();
    const home = hereFor('owner').name;
    const order = [
      W.people.title,
      W.people.waiting.toUpperCase(),
      W.people.you.toUpperCase(),
      fillWords(W.people.everyone, { home }).toUpperCase(),
      W.people.invites.toUpperCase(),
    ].map((t) => texts.indexOf(t));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Teo's Whombats show as “Whombat”, never by the names he gave them.
    expect(texts).toContain(W.kinds.whombat);
    expect(texts.some((t) => t.includes('Office Whombat'))).toBe(false);
    // A waiting join shows its code in the chip.
    expect(texts).toContain(W.people.codeLabel);
    await owner.unmount();
  });

  it('lists your passkey once, with the phone it signed in under it, still removable', async () => {
    const base = hereFor('owner');
    const me = await base.app.call('me', {});
    const since = new Date().toISOString();
    const key = me.ways.find((w) => w.kind !== 'passkey' && 'key' in w);
    if (!key || !('key' in key)) throw new Error('no way with a key');
    const passkey = {
      way: 'hw_passkeyaaaaaaaaaaaaaaaaaa',
      kind: 'passkey',
      name: 'My passkey',
      since,
      lastSeen: null,
      jobs: [],
      thisOne: false,
      rpId: 'app.whombat.com',
    };
    const phone = {
      way: 'hw_phoneaaaaaaaaaaaaaaaaaaaa',
      kind: 'phone',
      name: 'Pixel 9',
      key: key.key,
      since,
      lastSeen: null,
      jobs: [],
      thisOne: false,
      via: passkey.way,
    };
    const app = {
      call: ((call: string, input: unknown) =>
        call === 'me'
          ? Promise.resolve({ ...me, ways: [...me.ways, passkey, phone] })
          : base.app.call(call as never, input as never)) as typeof base.app.call,
    };
    const screen = await renderOnPhone(
      <HomeBoxHereProvider value={{ ...base, app }}>
        <HomeBoxPeoplePage />
      </HomeBoxHereProvider>,
    );
    await screen.settle();
    const texts = screen.texts();
    expect(texts).toContain(W.passkey.devices.toUpperCase());
    // The passkey says how many it signed in; the phone shows under it, once.
    expect(texts.some((t) => t.includes(W.people.signedIn(1, { count: 1 })))).toBe(true);
    expect(texts.filter((t) => t === 'Pixel 9')).toHaveLength(1);
    expect(texts.indexOf('Pixel 9')).toBeGreaterThan(texts.indexOf('My passkey'));
    const labels = screen.buttons().map((b) => b.label);
    expect(labels).toContain(`${W.people.removeWay}: Pixel 9`);
    expect(labels).toContain(`${W.people.removeWay}: My passkey`);
    await screen.unmount();
  });

  it('shows the owner who is waiting to join and lets them decide; a member sees no decisions', async () => {
    const decides = (label: string) =>
      label.startsWith(`${W.people.approveMember}:`) ||
      label.startsWith(`${W.people.refuse}:`) ||
      label.startsWith(`${W.people.role},`) ||
      label === W.people.make;

    const owner = await renderOnPhone(
      <HomeBoxHereProvider value={hereFor('owner')}>
        <HomeBoxPeoplePage />
      </HomeBoxHereProvider>,
    );
    await owner.settle();
    const ownerLabels = owner.buttons().map((b) => b.label);
    expect(ownerLabels.some((l) => l.startsWith(`${W.people.approveMember}:`))).toBe(true);
    expect(ownerLabels.some((l) => l.startsWith(`${W.people.refuse}:`))).toBe(true);
    expect(ownerLabels).toContain(W.people.make);
    expect(ownerLabels.some((l) => l.startsWith(`${W.people.role},`))).toBe(true);
    // The owner can't leave their own Home box.
    expect(ownerLabels).not.toContain(W.people.leave);
    await owner.unmount();

    const member = await renderOnPhone(
      <HomeBoxHereProvider value={hereFor('member')}>
        <HomeBoxPeoplePage />
      </HomeBoxHereProvider>,
    );
    await member.settle();
    const memberLabels = member.buttons().map((b) => b.label);
    expect(memberLabels.filter(decides)).toEqual([]);
    expect(memberLabels).toContain(W.people.leave);
    expect(member.texts()).toContain(W.people.othersHidden);
    expect(member.texts()).not.toContain(W.people.waiting.toUpperCase());
  });

  it('offers to stop live location in Settings before the first connection', async () => {
    const here = hereFor('member');
    here.state = { phase: 'connecting' };
    here.view = homeConnectionView(here.state, { home: here.name, hadOpen: false, ways: 1, app: 'phone' });
    const w = homeDashboardWords('nl').people;
    const device = phoneDevice('member');
    const page = (device: HomeDevice) => (
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxHereProvider value={here}>
          <HomeBoxSettingsPage />
        </HomeBoxHereProvider>
      </HomeDeviceContext.Provider>
    );
    updating.liveEnabled.mockReturnValue(true);
    const screen = await renderOnPhone(page(device), { locale: 'nl' });
    expect(screen.texts()).not.toContain(w.liveStop);
    await screen.rerender(page({ ...device, demo: null }));
    const stop = screen.buttons().find((button) => button.label === w.liveStop);
    expect(stop).toBeDefined();
    updating.liveEnabled.mockReturnValue(false);
    await stop?.press();
    expect(updating.stopLive).toHaveBeenCalledExactlyOnceWith(here.box, undefined);
    expect(screen.texts()).toContain(w.liveStopFailed);
    expect(screen.texts()).not.toContain(w.liveStop);
    await screen.unmount();
  });

  it('finds this phone without opening controls, keeps connector setup with owners and admins and searches Dutch labels', async () => {
    // The directory reads the Home session directly. No separate Whombat needs to finish loading first.
    const draw = (here: HomeBoxHere, locale: string) =>
      renderOnPhone(
        <HomeBoxHereProvider value={here}>
          <HomeBoxSettingsPage />
        </HomeBoxHereProvider>,
        { locale },
      );
    const owner = hereFor('owner');
    const page = await draw(owner, 'en');
    try {
      expect(page.texts()).toEqual(
        expect.arrayContaining([
          'Switch home',
          'Home details',
          'Rooms & devices',
          'Connectors',
          'Energy',
          'Link & accounts',
          'Device control',
          'Notifications',
          'This phone',
          'Phones & browsers',
        ]),
      );
      expect(page.all('Switch')).toHaveLength(0);
      const search = page.all('TextInput')[0];
      const rows = page.buttons().map((button) => button.label);
      expect(rows.indexOf('Connectors')).toBe(rows.indexOf('Rooms & devices') + 1);
      await act(async () => search?.props.onChangeText('dynamic contract'));
      await page
        .buttons()
        .find((b) => b.label === 'Energy')
        ?.press();
      expect(dispatch).toHaveBeenLastCalledWith({
        name: 'HomeBox',
        params: { box: owner.box, tab: 'energy', back: W.settings.title },
      });
      await act(async () => search?.props.onChangeText('Learning devices'));
      expect(page.texts()).toContain('Connectors');
      expect(page.texts()).not.toContain('Rooms & devices');
      await page
        .buttons()
        .find((b) => b.label === 'Connectors')
        ?.press();
      expect(dispatch).toHaveBeenLastCalledWith({
        name: 'HomeBoxSettings',
        params: { box: owner.box, section: 'connectors' },
      });
      await act(async () => search?.props.onChangeText('battery'));
      expect(page.texts()).toContain('This phone');
      expect(page.texts()).not.toContain('Home details');
      await page
        .buttons()
        .find((b) => b.label === 'This phone')
        ?.press();
      expect(dispatch).toHaveBeenLastCalledWith({
        name: 'HomeBoxSettings',
        params: { box: owner.box, section: 'phone' },
      });
      await act(async () => search?.props.onChangeText('absent setting'));
      expect(page.texts().some((line) => line.startsWith('No matching'))).toBe(true);
    } finally {
      await page.unmount();
    }
    const admin = await draw(hereFor('admin'), 'nl');
    try {
      expect(admin.texts()).toContain('Link en accounts');
      await act(async () => admin.all('TextInput')[0]?.props.onChangeText('kwartierprijzen'));
      expect(admin.texts()).toContain('Energie');
      await act(async () => admin.all('TextInput')[0]?.props.onChangeText('apparaat toevoegen'));
      expect(admin.texts()).toContain('Connectors');
      expect(admin.texts()).not.toContain('Kamers en apparaten');
    } finally {
      await admin.unmount();
    }
    const member = await draw(hereFor('member'), 'nl');
    try {
      expect(member.texts()).toContain('Van huis wisselen');
      expect(member.texts()).toContain('Energie');
      expect(member.texts()).toContain('Gegevens van je huis');
      expect(member.texts()).not.toContain('Apparaten bedienen');
      expect(member.texts()).not.toContain('Hulp op afstand');
      expect(member.texts()).not.toContain('Connectors');
      expect(member.texts()).not.toContain('Link en accounts');
      await act(async () => member.all('TextInput')[0]?.props.onChangeText('batterij'));
      expect(member.texts()).toContain('Deze telefoon');
      expect(member.texts()).not.toContain('Gegevens van je huis');
    } finally {
      await member.unmount();
    }
  });

  it.each(['owner', 'admin', 'member'] as const)(
    'opens a Connectors Settings link with the permissions of a %s',
    async (as) => {
      const words = connectorDirectoryWords('en');
      const { add } = connectorPageWords('en');
      const page = await renderOnPhone(
        <HomeBoxHereProvider value={hereFor(as)}>
          <HomeBoxSettingsPage section="connectors" />
        </HomeBoxHereProvider>,
      );
      try {
        await page.settle();
        await page.settle();
        expect(page.texts()).toContain(words.title);
        if (as !== 'member') {
          expect(page.texts()).toContain('Shelly');
          await page
            .buttons()
            .find((b) => b.label === add.title)
            ?.press();
        } else expect(page.texts()).not.toContain(add.title);
        expect(page.texts()).toContain(as === 'member' ? words.access.forbidden : add.all);
        expect(page.all('TextInput').some((field) => field.props.accessibilityLabel === add.search)).toBe(
          as !== 'member',
        );
      } finally {
        await page.unmount();
      }
    },
  );

  it('gives a Home box’s owner its Control switch in Settings, and a member none', async () => {
    const control = homeBoxWords('en').control.setting;
    const switches = (screen: Awaited<ReturnType<typeof renderOnPhone>>) =>
      screen.all('Switch').filter((n) => n.props.accessibilityLabel === control);

    const owner = await renderOnPhone(
      <InWhombat>
        <HomeBoxHereProvider value={hereFor('owner')}>
          <HomeBoxSettingsPage section="control" />
        </HomeBoxHereProvider>
      </InWhombat>,
      { inner: createFixtureFetch() },
    );
    await owner.settle();
    expect(switches(owner)).toHaveLength(1);
    expect(switches(owner)[0]?.props.value).toBe(true);
    await owner.unmount();

    const member = await renderOnPhone(
      <InWhombat>
        <HomeBoxHereProvider value={hereFor('member')}>
          <HomeBoxSettingsPage section="control" />
        </HomeBoxHereProvider>
      </InWhombat>,
      { inner: createFixtureFetch() },
    );
    await member.settle();
    expect(switches(member)).toHaveLength(0);
  });

  it('keeps the previous successful restore test visible after a newer failure', async () => {
    const here = hereFor('owner');
    const { call } = here.app;
    here.app = {
      ...here.app,
      call: (async (name, input) =>
        name === 'backup.verification'
          ? {
              state: 'failed',
              reason: 'restore',
              attemptedAt: '2026-12-19T13:00:00Z',
              backupAt: '2026-12-19T11:00:00Z',
              verifiedAt: '2026-12-18T13:00:00Z',
              verifiedBackupAt: '2026-12-18T11:00:00Z',
            }
          : call(name, input)) as HomeBoxHere['app']['call'],
    };
    const screen = await renderOnPhone(
      <InWhombat>
        <HomeBoxHereProvider value={here}>
          <HomeBoxSettingsPage section="updates" />
        </HomeBoxHereProvider>
      </InWhombat>,
      { inner: createFixtureFetch() },
    );
    try {
      await screen.settle();
      const w = homeAdviceWords('en').backup;
      expect(screen.texts()).toEqual(
        expect.arrayContaining([w.state.failed, w.reason.restore, w.attempted, w.success, w.verified]),
      );
      expect(screen.texts()).not.toContain(w.state.verified);
      const beta = homeAdviceWords('en').rehearsal;
      expect(screen.texts()).toContain(beta.changed(2));
      expect(screen.texts()).toContain(beta.incomplete);
      expect(screen.texts().some((text) => text.includes(beta.heating(2)))).toBe(true);
    } finally {
      await screen.unmount();
    }
  });

  it('opens a saved kit on a second phone and requires confirmation of the move before restoring', async () => {
    const w = homeRecoveryWords('en');
    const b = homeSetupWords('en').backups;
    const settings = async (here: HomeBoxHere) => {
      const prf = vi.fn<NonNullable<PasskeyPlatform['prf']>>(async ({ credentialIds }) => ({
        credentialId: credentialIds[0] as string,
        output: new Uint8Array(32).fill(7),
      }));
      const device = phoneDevice();
      device.passkeys = {
        platform: { prf } as unknown as PasskeyPlatform,
        list: {} as PersonalPasskeyListStore,
      };
      const screen = await renderOnPhone(
        <HomeDeviceContext.Provider value={device}>
          <InWhombat>
            <HomeBoxHereProvider value={here}>
              <HomeBoxSettingsPage section="updates" />
            </HomeBoxHereProvider>
          </InWhombat>
        </HomeDeviceContext.Provider>,
        { inner: createFixtureFetch() },
      );
      await screen.settle();
      const button = (label: string) => {
        const found = screen.buttons().find((btn) => btn.label === label);
        if (!found) throw new Error(`Missing button ${label}`);
        return found;
      };
      return { ...screen, button, prf };
    };
    const source = hereFor('owner');
    const phone = await settings(source);
    await phone.button(w.save).press();
    await act(async () => {
      const input = phone.all('TextInput').find((field) => field.props.accessibilityLabel === b.recoveryCode);
      input?.props.onChangeText(FAKE_RECOVERY_CODE);
    });
    await phone.button(w.check).press();
    await phone.button(w.lock).press();
    await phone.button(w.export).press();
    await phone.settle();
    expect(phone.texts()).toContain(w.saved);
    const text = kits.saveHomeKit.mock.calls[0]?.[1];
    if (!text) throw new Error('missing saved kit');
    expect(text).not.toContain(FAKE_RECOVERY_CODE);
    await phone.unmount();

    kits.pickHomeKit.mockResolvedValueOnce(text);
    const target = { ...hereFor('owner'), box: FAKE_HOME_KEYS.teoBrowser, name: 'New Home' };
    const calls = vi.spyOn(target.app, 'call');
    const replacement = await settings(target);
    await replacement.button(b.restore).press();
    // Settings also has alarm actions such as “Change · House”. Choose the newest of the three backups.
    const archives = replacement.buttons().filter((item) => item.label.endsWith(' · 214 MB'));
    expect(archives).toHaveLength(3);
    const archive = archives[0];
    if (!archive) throw new Error('missing backup');
    await archive.press();
    await replacement.button(w.pick).press();
    await replacement.settle();
    await replacement.button(w.unlock).press();
    expect(replacement.prf.mock.calls).toEqual(phone.prf.mock.calls);
    const lines = replacement.texts();
    expect(lines).toContain(w.paused);
    expect(lines.some((line) => line.includes(`${source.name} · `))).toBe(true);
    expect(lines.some((line) => line.includes(`${target.name} · `))).toBe(true);
    expect(replacement.button(b.restoreSubmit).disabled).toBe(true);
    const backupCalls = () => calls.mock.calls.filter(([name]) => name.startsWith('backup'));
    expect(backupCalls()).toEqual([
      ['backup.verification', {}],
      ['backup.list', {}],
    ]);
    await act(async () => {
      const toggle = replacement
        .all('Switch')
        .find((item) => item.props.accessibilityLabel === w.confirmMove);
      toggle?.props.onValueChange(true);
    });
    expect(replacement.button(b.restoreSubmit).disabled).toBe(false);
    await replacement.button(b.restoreSubmit).press();
    expect(backupCalls()).toEqual([
      ['backup.verification', {}],
      ['backup.list', {}],
      ['backup.restore', { name: expect.stringMatching(/^home-/), recoveryCode: FAKE_RECOVERY_CODE }],
    ]);
    await replacement.unmount();
  });

  it('lets an owner restore by code without a passkey and hides the new controls on older Homes and for admins', async () => {
    const b = homeSetupWords('en').backups;
    const settings = async (here: HomeBoxHere) => {
      const screen = await renderOnPhone(
        <InWhombat>
          <HomeBoxHereProvider value={here}>
            <HomeBoxSettingsPage section="updates" />
          </HomeBoxHereProvider>
        </InWhombat>,
        { inner: createFixtureFetch() },
      );
      await screen.settle();
      const labels = screen.buttons().map((button) => button.label);
      await screen.unmount();
      return labels;
    };
    const owner = await settings(hereFor('owner'));
    expect(owner).toContain(b.restore);
    expect(owner).not.toContain(homeRecoveryWords('en').save);
    const older = hereFor('owner');
    if (older.state.phase !== 'open') throw new Error('missing session');
    older.state = { ...older.state, api: { major: 2, minor: 9 } };
    expect(await settings(older)).not.toContain(b.restore);
    expect(await settings(hereFor('admin'))).not.toContain(b.restore);
  });

  it('lets a Home box’s owner switch its own Link on; the phone keeps its address to reach it from away', async () => {
    const device = phoneDevice();
    const here = hereFor('owner');
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <InWhombat>
          <HomeBoxHereProvider value={here}>
            <HomeBoxSettingsPage section="connections" />
          </HomeBoxHereProvider>
        </InWhombat>
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    await screen.settle();
    const ownLink = () => screen.all('Switch').find((n) => n.props.accessibilityLabel === W.settings.ownLink);
    expect(ownLink()?.props.value).toBe(false);
    await act(async () => {
      ownLink()?.props.onValueChange(true);
    });
    await screen.settle();
    expect(ownLink()?.props.value).toBe(true);
    expect(screen.texts().some((t) => t.includes(FAKE_HOME_OWN_HOST))).toBe(true);
    expect(device.own.list().find((b) => b.box === here.box)).toMatchObject({
      ownLink: true,
      host: FAKE_HOME_OWN_HOST,
    });
    await screen.unmount();

    const member = await renderOnPhone(
      <InWhombat>
        <HomeBoxHereProvider value={hereFor('member')}>
          <HomeBoxSettingsPage section="connections" />
        </HomeBoxHereProvider>
      </InWhombat>,
      { inner: createFixtureFetch() },
    );
    await member.settle();
    expect(member.all('Switch').some((n) => n.props.accessibilityLabel === W.settings.ownLink)).toBe(false);
  });

  it('gives a Home box’s owner remote help once its own Link is on, and a member none', async () => {
    const RH = remoteHelpWords('en');
    const home = remoteHelpText('en').home;
    const settings = (here: HomeBoxHere) =>
      renderOnPhone(
        <InWhombat>
          <HomeBoxHereProvider value={here}>
            <HomeBoxSettingsPage section="help" />
          </HomeBoxHereProvider>
        </InWhombat>,
        { inner: createFixtureFetch() },
      );

    // Its own Link is off: the card says to turn it on first, with nothing to turn on.
    const off = await settings(hereFor('owner'));
    await off.settle();
    expect(off.texts()).toContain(home.intro);
    expect(off.texts()).toContain(home.linkOff);
    expect(off.buttons().map((b) => b.label)).not.toContain(RH.turnOn);
    await off.unmount();

    const here = hereFor('owner');
    await here.app.call('ownLink.set', { on: true });
    const on = await settings(here);
    await on.settle();
    expect(on.texts()).not.toContain(home.linkOff);
    expect(on.buttons().map((b) => b.label)).toContain(RH.turnOn);
    await on.unmount();

    const member = await settings(hereFor('member'));
    await member.settle();
    expect(member.texts()).not.toContain(home.intro);
  });

  it('lets a Home box’s owner choose Production or Beta updates; an admin reads which', async () => {
    const choice = homeBoxChannelChoice({ locale: 'en' });
    // The updates' choice, not the theme's beside it in You.
    const radios = (screen: Awaited<ReturnType<typeof renderOnPhone>>) =>
      screen
        .all('Pressable')
        .filter(
          (n) =>
            n.props.accessibilityRole === 'radio' &&
            ['Production', 'Beta'].includes(n.props.accessibilityLabel),
        );
    const owner = await renderOnPhone(
      <InWhombat>
        <HomeBoxHereProvider value={hereFor('owner')}>
          <HomeBoxSettingsPage section="updates" />
        </HomeBoxHereProvider>
      </InWhombat>,
      { inner: createFixtureFetch() },
    );
    await owner.settle();
    expect(
      radios(owner).map((n) => [n.props.accessibilityLabel, n.props.accessibilityState.selected]),
    ).toEqual([
      ['Production', true],
      ['Beta', false],
    ]);
    expect(owner.texts()).toContain(choice.note);
    await act(async () => {
      radios(owner)[1]?.props.onPress?.({});
    });
    await owner.settle();
    expect(radios(owner).map((n) => n.props.accessibilityState.selected)).toEqual([false, true]);
    await owner.unmount();

    const admin = await renderOnPhone(
      <InWhombat>
        <HomeBoxHereProvider value={hereFor('admin')}>
          <HomeBoxSettingsPage section="updates" />
        </HomeBoxHereProvider>
      </InWhombat>,
      { inner: createFixtureFetch() },
    );
    await admin.settle();
    expect(radios(admin)).toHaveLength(0);
    expect(admin.texts().some((t) => t.startsWith('Production updates.'))).toBe(true);
  });

  it('keeps what is the person’s in a home’s Settings: the theme, their account and signing out', async () => {
    const words = accountPageWords('en');
    const settings = (frame: PhoneFrame) =>
      renderOnPhone(
        <PhoneFrameContext.Provider value={frame}>
          <InWhombat>
            <HomeBoxHereProvider value={hereFor('member')}>
              <HomeBoxSettingsPage section="account" />
            </HomeBoxHereProvider>
          </InWhombat>
        </PhoneFrameContext.Provider>,
        { inner: createFixtureFetch() },
      );
    const signedIn = await settings({
      account: { email: 'mara@example.com', control: {} as ControlApi, signOut: vi.fn() },
      onSignIn: null,
    });
    await signedIn.settle();
    expect(signedIn.texts()).toEqual(
      expect.arrayContaining([words.screen.theme, words.screen.row, words.screen.signOut]),
    );
    await signedIn.unmount();
    // Someone with only homes and no account here: signing in, never signing out.
    const signedOut = await settings({ account: null, onSignIn: vi.fn() });
    await signedOut.settle();
    expect(signedOut.texts()).toContain(words.frame.signIn);
    expect(signedOut.texts()).not.toContain(words.screen.signOut);
    await signedOut.unmount();
  });

  it('uses an invite straight at the Home box’s own address when no Whombat sees it at home', async () => {
    const device = phoneDevice();
    const fake = device.demo?.app;
    if (!fake) throw new Error('no made-up Home box');
    const direct = vi.fn(async () => ({
      ok: true as const,
      box: fake.box as never,
      person: 'hp_teo',
      you: 'Teo',
      role: 'member' as const,
      linked: null,
    }));
    const deps: HomeJoinDeps = {
      inviteDirect: direct,
    };
    const link = homeInviteLink({
      box: fake.box as never,
      code: 'qrstuvwxyzABCDEFGHIJKL',
      host: FAKE_HOME_OWN_HOST,
    });
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxAddPage deps={deps} invite={link} onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    await screen
      .buttons()
      .find((b) => b.label === W.join.inviteSubmit)
      ?.press();
    await screen.settle();
    expect(direct).toHaveBeenCalledTimes(1);
    expect(device.own.list().find((b) => b.box === fake.box)).toMatchObject({
      ownLink: true,
      host: FAKE_HOME_OWN_HOST,
    });
  });

  it('joins directly on the home network and waits with the Home box’s code on screen', async () => {
    const until = new Date(Date.now() + 10 * 60_000).toISOString();
    let stopped: AbortSignal | null = null;
    const deps: HomeJoinDeps = {
      findNearby: async () => ({
        ok: true,
        boxes: [
          { box: 'hbx-kitchen', address: '10.100.20.40', since: new Date().toISOString(), claimed: true },
        ],
      }),
      joinDirect: ({ onWaiting, signal }) => {
        stopped = signal;
        onWaiting({ until, code: '4821', home: 'Linden Lane' });
        return new Promise(() => {});
      },
      inviteDirect: async () => ({ ok: false, error: { code: 'already_joined' } }),
    };
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={phoneDevice()}>
        <HomeBoxAddPage deps={deps} defaultName="Teo" onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    const letters = screen.all('TextInput').find((n) => n.props.accessibilityLabel === W.join.letters);
    if (!letters) throw new Error('no letters field');
    await act(async () => {
      letters.props.onChangeText('kxqmtr');
    });
    const submit = screen.buttons().find((b) => b.label === W.join.submit);
    expect(submit?.disabled).toBe(false);
    await submit?.press();
    await screen.settle();

    expect(screen.texts()).toContain(W.join.waitingTitle);
    expect(screen.texts()).toContain('4821');
    expect(screen.texts().some((t) => t.includes(homeSince(until, { locale: 'en' })))).toBe(true);

    // Closing stops the wait: the join is called off.
    await screen
      .buttons()
      .find((b) => b.label === W.join.close)
      ?.press();
    expect((stopped as AbortSignal | null)?.aborted).toBe(true);
    expect(screen.texts()).not.toContain('4821');
  });
});
