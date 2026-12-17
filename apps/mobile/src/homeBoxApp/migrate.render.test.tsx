/**
 * The move from Home Assistant on the phone, drawn over the made-up shared Home box: the demo world's Home box runs the
 * whole wizard (pick the Home Assistant the demo's Whombat reaches, Bring in, check a guess, Shadow, Take over of
 * control and a room, Hand back everything); a member reads why it isn't theirs; the card on Home and Settings' two rows
 * show for owners and admins; Add a box names the Whombat that reaches a Home Assistant and opens the move; and Bring in
 * on a shared Home box offers only Home Assistant: through the Home box's own connection, or its folder through the
 * person's Whombat (HOM-275), which works while the Home box has no connection too.
 */
import { homeSetupWords } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeOverview,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeMigrateWords,
  homePowers,
  homeSessionApi,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  type FakeHomePerson,
  type FakeMigrationScenario,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { DEMO_WHOMBAT, demoHomeDevice } from '../fixtures/homeBoxApp';
import { HomeBringInScreen } from '../screens/homeBox/HomeBringInScreen';
import { renderOnPhone } from '../test/render';
import { type HomeDevice, HomeDeviceContext } from './device';
import { type HomeBoxHere, HomeBoxHereProvider, useHomeBoxScope } from './here';
import { HomeBoxMigratePage } from './MigratePage';
import { HomeMigrateCard } from './migrateParts';
import { HomeBoxSettingsPage } from './SettingsPage';
import { HomeBoxScope } from './scope';
import { memoryHomeIdentityStore } from './stores';

// Remote help on Settings asks only while its screen is in front: here it always is. A command line's files are the
// phone's own.
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('../managed/remoteHelpFiles', () => ({ transcriptFiles: {} }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));
// Marks are drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
// Empty and loading states draw Dusty, whose pictures a test doesn't load.
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
// Bring in's file picker and the phone's files are native modules a test doesn't load.
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/expoFiles', () => ({ expoFileApi: {} }));
// Where the pages go: recorded, so a test reads where a button sent the person.
const nav = vi.hoisted(() => ({
  navigate: vi.fn(),
  goBack: vi.fn(),
  push: vi.fn(),
  setParams: vi.fn(),
  canGoBack: () => true,
}));
vi.mock('../navigation/hooks', () => ({ useAppNavigation: () => nav }));
// The page's bar is every page's: drawn as its back button (by its words) and what stands at its right.
vi.mock('../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Pressable, View } = await import('react-native');
  return {
    BackBar: ({ label, onPress, right }: { label: string; onPress: () => void; right?: ReactNode }) =>
      createElement(
        View,
        null,
        createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: `‹ ${label}`, onPress }),
        right ?? null,
      ),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
// Settings' frame is every settings page's; drawn here as its title and parts alone.
vi.mock('../settings/SettingsPages', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    SettingsPage: ({ title, children }: { title: string; children: ReactNode }) =>
      createElement(View, null, createElement(Text, null, title), children),
  };
});
// The cards' parts draw the avatars, which a test can't load; plain stand-ins with the same words.
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, TextInput, View } = await import('react-native');
  return {
    Card: ({ children }: { children: ReactNode }) => createElement(View, null, children),
    Field: ({
      label,
      value,
      onChangeText,
    }: {
      label: string;
      value: string;
      onChangeText: (v: string) => void;
    }) => createElement(TextInput, { accessibilityLabel: label, value, onChangeText }),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    Note: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    IconTile: () => null,
    LinkRow: ({ title }: { title: string }) => createElement(Text, null, title),
    Row: ({ title }: { title: string }) => createElement(Text, null, title),
  };
});
// The person's other Whombats: none here.
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeMigrateWords('en');
const S = homeSetupWords('en').bringIn;
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

/** The made-up Home box reports back after a moment, as a real one does: waits for it, in real time. */
/** The page as its screen holds it: Sort it out opens and closes by the route's `sort`. */
function Moving() {
  const [sort, setSort] = useState(false);
  return <HomeBoxMigratePage onPicked={() => {}} sort={sort} onSort={setSort} />;
}

async function until(screen: Drawn, check: () => boolean, ms = 6000) {
  for (let waited = 0; waited < ms && !check(); waited += 50) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

/** Picks the radio row whose title is this one. */
async function pick(screen: Drawn, title: string) {
  const row = screen
    .all('Pressable')
    .find(
      (n) =>
        n.props.accessibilityRole === 'radio' &&
        String(n.props.accessibilityLabel ?? '').startsWith(title) &&
        n.props.disabled !== true,
    );
  if (!row) throw new Error(`no choice ${title}`);
  await act(async () => {
    row.props.onPress?.({});
  });
  await screen.settle();
}

async function press(screen: Drawn, label: string | ((l: string) => boolean)) {
  const found = screen
    .buttons()
    .find((b) => (typeof label === 'string' ? b.label === label : label(b.label)) && !b.disabled);
  if (!found)
    throw new Error(
      `no button ${String(label)}: ${screen
        .buttons()
        .map((b) => b.label)
        .join(' | ')}`,
    );
  await found.press();
  await screen.settle();
}

/** The person's Whombat around a page, as in the app (its clock and time zone). */
function inWhombat(page: ReactNode) {
  return (
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      {page}
    </BurrowProvider>
  );
}

/** The made-up shared Home box as its pages see it, and the phone that reaches it through Home Whombat. */
function hereFor(as: FakeHomePerson, migration?: FakeMigrationScenario) {
  const fake = createFakeHomeApp({ as, via: HOME_WHOMBAT, ...(migration && { migration }) });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
  const here: HomeBoxHere = {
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
  const device: HomeDevice = {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: { app: fake, whombat: HOME_WHOMBAT },
  };
  return { here, fake, device };
}

it('forgets the previous home’s role and session time when the route changes to an offline box', async () => {
  const { device, fake } = hereFor('owner');
  const seen: HomeBoxHere[] = [];
  function ReadScope() {
    const here = useHomeBoxScope();
    if (here) seen.push(here);
    return null;
  }
  const route = (box: string) => (
    <HomeDeviceContext.Provider value={device}>
      {inWhombat(
        <HomeBoxScope box={box}>
          <ReadScope />
        </HomeBoxScope>,
      )}
    </HomeDeviceContext.Provider>
  );
  const screen = await renderOnPhone(route(fake.box), { inner: createFixtureFetch() });
  try {
    await until(screen, () => seen.at(-1)?.away?.role === 'owner');
    await screen.rerender(route('other-home'));
    await until(screen, () => seen.at(-1)?.box === 'other-home');
    expect(seen.at(-1)?.away).toMatchObject({ role: null, endedAt: null });
  } finally {
    await screen.unmount();
  }
});

describe('Moving a Home box over from Home Assistant on the phone', () => {
  it('runs the demo world’s Home box through the whole move, as it goes before Home API 2.22', async () => {
    nav.navigate.mockClear();
    // The demo world's Home box, a minor older: from 2.22 Bring in goes on to the start screens first
    // (moveIn.render.test.tsx); before it the move runs as it always has.
    const world = demoHomeDevice();
    if (!world.demo) throw new Error('no demo Home box');
    const device: HomeDevice = {
      ...world,
      demo: {
        ...world.demo,
        app: createFakeHomeApp({
          as: 'owner',
          via: { device: DEMO_WHOMBAT, name: world.demo.whombat.name },
          migration: 'not_started',
          household: 'ready',
          minor: 21,
        }),
      },
    };
    const demo = device.demo;
    if (!demo) throw new Error('no demo Home box');
    const home = homeBoxName(demo.app.entry());
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        {inWhombat(
          <HomeBoxScope box={demo.app.box}>
            <Moving />
          </HomeBoxScope>,
        )}
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );

    // 1. Which Home Assistant: the one the demo's Whombat reaches works and is picked; the other can't be used.
    await until(screen, () => screen.texts().includes(fillWords(W.pick.h1, { home })));
    await until(screen, () => screen.texts().includes(W.pick.works));
    expect(screen.texts()).toContain(W.pick.cant);
    expect(screen.texts().some((t) => t.startsWith(fillWords(W.stepOf5, { n: '1' })))).toBe(true);
    // Later is in the bar.
    expect(screen.buttons().some((b) => b.label === W.later)).toBe(true);
    // An address and a token stay one press away, and the list one press back.
    await press(screen, W.pick.directOwn);
    expect(screen.all('TextInput').some((n) => n.props.accessibilityLabel === W.pick.directUrl)).toBe(true);
    await press(screen, W.pick.fromWhombats);
    await until(screen, () => screen.texts().includes(W.pick.works));
    await press(screen, W.continue);

    // 2. Bring in: the Home box read Home Assistant itself, with the token the Whombat made for it.
    await until(screen, () => screen.texts().includes(W.bringIn.h1));
    await until(screen, () => screen.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label)));
    expect(demo.app.migration.migration().homeAssistant).not.toBeNull();
    expect(screen.buttons().some((b) => b.label === `‹ ${W.steps.home_assistant}`)).toBe(true);
    await press(screen, (l) => /^Bring in \d+ devices?$/.test(l));

    // 3. Sort it out: what goes to the AI, the run, and what it decided; the safe ones are accepted at once.
    await until(screen, () => screen.texts().includes(W.ai.title));
    expect(screen.texts()).toContain(W.ai.no1);
    await press(screen, W.ai.start);
    await until(screen, () => screen.texts().includes(W.ai.readyTitle));
    await press(screen, fillWords(W.ai.acceptAll, { count: '3' }));
    await until(screen, () => screen.texts().includes(W.ai.accepted));
    // The accepted dashboard opens, by the id the decision gave.
    await until(screen, () => screen.buttons().some((b) => b.label === W.ai.openIt));
    nav.navigate.mockClear();
    await press(screen, W.ai.openIt);
    expect(nav.navigate).toHaveBeenCalledWith(
      'HomeBoxDashboard',
      expect.objectContaining({ dashboard: expect.stringMatching(/^hb_/) }),
    );
    await press(screen, W.ai.next);

    // 4. Rooms and devices: a guess checked with Right says so.
    await until(screen, () => screen.texts().includes(W.rooms.h1));
    await until(screen, () => screen.buttons().some((b) => b.label.startsWith(`${W.rooms.right}: `)));
    await press(screen, (l) => l.startsWith(`${W.rooms.right}: `));
    await until(screen, () => screen.texts().some((t) => t.startsWith(W.rooms.checked)));
    await press(screen, W.continue);

    // 5. Shadow or Take over: Shadow first.
    await until(screen, () => screen.texts().includes(W.choose.h1));
    await press(screen, W.choose.startShadow);

    // Shadow: Home listens, and has sent nothing to the devices.
    await until(screen, () => screen.texts().includes(W.shadow.h1));
    expect(screen.texts()).toContain(W.shadow.nothing);
    expect(demo.app.migration.migration().state).toBe('shadow');
    await press(screen, W.shadow.takeNow);

    // Take over: control first, then a room; each step can be handed back.
    await until(screen, () => screen.texts().includes(W.takeOver.h1));
    await press(screen, `${W.takeOver.take}: ${W.takeOver.control.title}`);
    await until(screen, () => demo.app.migration.migration().takeOver?.control.state === 'taken');
    await until(screen, () =>
      screen.buttons().some((b) => b.label === `${W.takeOver.handBack}: ${W.takeOver.control.title}`),
    );
    const room = demo.app.migration
      .migration()
      .takeOver?.rooms.groups.find((g) => g.state === 'ready' && g.automations > 0);
    if (!room) throw new Error('no room to take over');
    await until(screen, () =>
      screen.buttons().some((b) => b.label.startsWith(`${W.takeOver.take}: `) && !b.disabled),
    );
    const takeRoom = screen
      .buttons()
      .find(
        (b) =>
          b.label.startsWith(`${W.takeOver.take}: `) &&
          b.label !== `${W.takeOver.take}: ${W.takeOver.control.title}` &&
          !b.disabled,
      );
    if (!takeRoom) throw new Error('no Take over for a room');
    await takeRoom.press();
    await until(screen, () =>
      (demo.app.migration.migration().takeOver?.rooms.groups ?? []).some((g) => g.state === 'taken'),
    );

    // Hand back everything asks once, then Home goes back to listening.
    await press(screen, W.takeOver.everything);
    await until(screen, () => screen.texts().includes(W.handBack.title));
    await press(screen, `${W.takeOver.everything}: ${W.handBack.title}`);
    await until(screen, () => demo.app.migration.migration().state === 'shadow');
    await until(screen, () => screen.texts().includes(W.shadow.h1));
    const after = demo.app.migration.migration().takeOver;
    expect(after?.control.state).not.toBe('taken');
    expect((after?.rooms.groups ?? []).some((g) => g.state === 'taken')).toBe(false);
    await screen.unmount();
  }, 30_000);

  it('connects Home Assistant by its address and a token on a phone with no Whombat of the person’s', async () => {
    const { here, fake, device } = hereFor('admin', 'not_started');
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={{ ...device, demo: null }}>
        <HomeBoxHereProvider value={here}>
          {inWhombat(<HomeBoxMigratePage onPicked={() => {}} />)}
        </HomeBoxHereProvider>
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    await until(screen, () =>
      screen.all('TextInput').some((n) => n.props.accessibilityLabel === W.pick.directUrl),
    );
    expect(screen.buttons().some((b) => b.label === W.pick.fromWhombats)).toBe(false);
    const field = (label: string) =>
      screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
    await act(async () => {
      field(W.pick.directUrl)?.props.onChangeText('http://homeassistant.local:8123');
      field(W.pick.directToken)?.props.onChangeText('example-ha-admin-token-0000');
    });
    await press(screen, W.continue);
    await until(screen, () => fake.migration.migration().homeAssistant !== null);
    await screen.unmount();
  });

  it('offers Sort it out on Shadow’s page and leads back to it, the move unchanged', async () => {
    const { here, fake, device } = hereFor('owner', 'shadow');
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxHereProvider value={here}>{inWhombat(<Moving />)}</HomeBoxHereProvider>
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    await until(screen, () => screen.texts().includes(W.ai.offer));
    expect(screen.texts()).toContain(W.shadow.h1);
    await press(screen, W.ai.title);
    await until(screen, () => screen.texts().includes(W.ai.no1));
    // Past the move's steps: no “Step 3 of 5”, and Not now in place of Skip.
    expect(screen.texts().some((x) => x.includes('Step 3 of 5'))).toBe(false);
    await press(screen, W.ai.notNow);
    await until(screen, () => screen.texts().includes(W.ai.offer));
    expect((await fake.session.call('migration', {})) as { state: string }).toMatchObject({
      state: 'shadow',
    });
    await screen.unmount();
  });

  it('tells a member the move isn’t theirs', async () => {
    const { here, device } = hereFor('member');
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxHereProvider value={here}>
          {inWhombat(<HomeBoxMigratePage onPicked={() => {}} />)}
        </HomeBoxHereProvider>
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    await screen.settle();
    expect(screen.texts()).toContain(fillWords(W.member, { home: here.name }));
    expect(screen.buttons().some((b) => b.label === W.continue)).toBe(false);
  });

  it('puts the move’s card on Home for owners, with Open, and a member’s without', async () => {
    const owner = hereFor('owner', 'not_started');
    const overview = (await owner.here.api.call('overview', {})) as HomeOverview;
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={owner.device}>
        {inWhombat(<HomeMigrateCard here={owner.here} overview={overview} />)}
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    await until(screen, () => screen.texts().includes(W.card.start));
    nav.navigate.mockClear();
    await press(screen, W.start);
    expect(nav.navigate).toHaveBeenCalledWith(
      'HomeBoxMigrate',
      expect.objectContaining({ box: owner.here.box }),
    );
    await screen.unmount();

    const member = hereFor('member', 'shadow');
    const seen = (await member.here.api.call('overview', {})) as HomeOverview;
    const drawn = await renderOnPhone(
      <HomeDeviceContext.Provider value={member.device}>
        {inWhombat(<HomeMigrateCard here={member.here} overview={seen} />)}
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    await drawn.settle();
    // Shadow on this Home box waits for nothing, so the card already says Home is ready.
    expect(drawn.all('View').some((n) => n.props.testID === 'home-migrate-card-ready')).toBe(true);
    expect(drawn.buttons()).toHaveLength(0);
  });

  it('gives owners and admins the Home Assistant, Migrate and Bring in rows in Settings, and a member none', async () => {
    for (const as of ['owner', 'admin'] as const) {
      const { here, device } = hereFor(as, 'shadow');
      const screen = await renderOnPhone(
        <HomeDeviceContext.Provider value={device}>
          <HomeBoxHereProvider value={here}>{inWhombat(<HomeBoxSettingsPage />)}</HomeBoxHereProvider>
        </HomeDeviceContext.Provider>,
        { inner: createFixtureFetch() },
      );
      await until(screen, () => screen.texts().includes(W.settings.migrate));
      expect(screen.texts()).toContain(W.settings.ha);
      expect(screen.buttons().some((b) => b.label === `${W.change}: ${W.settings.ha}`)).toBe(true);
      // Shadow waits for nothing here, so the row offers Take over at once.
      expect(screen.buttons().some((b) => b.label === `${W.takeOver.take}: ${W.settings.migrate}`)).toBe(
        true,
      );
      // Bring in again from Settings, not only at the end of Rooms.
      expect(screen.texts()).toContain(S.menu);
      nav.navigate.mockClear();
      await press(screen, `${W.open}: ${S.menu}`);
      expect(nav.navigate).toHaveBeenCalledWith(
        'HomeBringIn',
        expect.objectContaining({ homeBox: here.box }),
      );
      if (as === 'owner') {
        // Control, paused for Shadow, says so.
        await until(screen, () => screen.texts().includes(W.settings.paused));
      }
      await screen.unmount();
    }
    const { here, device } = hereFor('member', 'shadow');
    const member = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxHereProvider value={here}>{inWhombat(<HomeBoxSettingsPage />)}</HomeBoxHereProvider>
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    // Its page has drawn (Updates' part reads the Home box), without the move's rows.
    await until(member, () => member.texts().length > 3);
    expect(member.texts()).not.toContain(W.settings.migrate);
    expect(member.texts()).not.toContain(W.settings.ha);
    expect(member.texts()).not.toContain(S.menu);
  });

  it('offers only Home Assistant in Bring in on a shared Home box, its folder too, and the move while it reads none', async () => {
    const draw = async (here: HomeBoxHere, device: HomeDevice) => {
      const screen = await renderOnPhone(
        <HomeDeviceContext.Provider value={device}>
          <HomeBoxHereProvider value={here}>
            {inWhombat(
              <HomeBringInScreen
                navigation={nav as unknown as ComponentProps<typeof HomeBringInScreen>['navigation']}
                route={{ key: 'bring-in', name: 'HomeBringIn', params: undefined }}
              />,
            )}
          </HomeBoxHereProvider>
        </HomeDeviceContext.Provider>,
        { inner: createFixtureFetch() },
      );
      await screen.settle();
      return screen;
    };

    // A Home box that reads its Home Assistant: only that, through its own connection.
    const reads = hereFor('owner');
    const shared = await draw(reads.here, reads.device);
    await until(shared, () => shared.texts().includes(S.fromHa));
    expect(shared.texts()).not.toContain(S.fromGithub);
    expect(shared.texts()).not.toContain(S.fromUpload);
    await until(shared, () => shared.texts().includes(S.fromHaBoxLine));
    // And its folder, through the person's own Whombat that reaches it over SSH.
    const fromFolder = fillWords(S.fromFolder, { whombat: HOME_WHOMBAT.name, name: 'Linden Lane' });
    await until(shared, () => shared.texts().includes(fromFolder));
    await pick(shared, fromFolder);
    await press(shared, S.read);
    await until(shared, () => shared.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label)));
    expect(shared.texts().some((t) => t.startsWith('Read from Home Assistant’s folder at'))).toBe(true);
    await shared.unmount();

    // One that reads none yet: the move connects one.
    const none = hereFor('owner', 'not_started');
    const empty = await draw(none.here, none.device);
    await until(empty, () => empty.texts().includes(S.fromHaBoxNone));
    // Its folder needs no connection of the Home box's own.
    await until(empty, () =>
      empty.texts().includes(fillWords(S.fromFolder, { whombat: HOME_WHOMBAT.name, name: 'Linden Lane' })),
    );
    nav.navigate.mockClear();
    await press(empty, W.kick);
    expect(nav.navigate).toHaveBeenCalledWith(
      'HomeBoxMigrate',
      expect.objectContaining({ box: none.here.box }),
    );
  });
});
