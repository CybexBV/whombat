/**
 * The familiar move-in from Home Assistant on the phone (Home API 2.22, docs/contracts/home-move-in.md), drawn over the
 * made-up shared Home box in the light and the dark theme: Bring in reads the Home box's connection, Home Assistant's
 * folder or both and says which; the start screens copy the dashboards people know, a person may pick another one, and
 * the copy opens at once, before anything is checked; Improve it with AI opens Sort it out with only the dashboards
 * ticked; What still needs Home Assistant shows each thing and asks the owner before lights go through Home Assistant;
 * Shadow has no score. A Home box before 2.22 keeps the move as it was.
 */
import { homeSetupWords } from '@whombat/client/home-box';
import {
  fillWords,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeMigrateWords,
  homeMoveInWords,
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
import { type ReactNode, useState } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { mobileTranslator } from '../i18n';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { ThemeProvider, useTheme } from '../theme/theme';
import { type HomeDevice, HomeDeviceContext } from './device';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';
import { HomeBoxMigratePage, type MoveInShow } from './MigratePage';
import { HomeMigrateSettingsRows } from './migrateSettings';
import { memoryHomeIdentityStore } from './stores';

vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// Marks are drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/places', () => ({ PlacesButton: () => null }));
// Empty and loading states draw Dusty, whose pictures a test doesn't load.
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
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
const MW = homeMoveInWords('en');
const S = homeSetupWords('en').bringIn;
const { t } = mobileTranslator('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };
const FOLDER = fillWords(S.fromFolder, { whombat: HOME_WHOMBAT.name, name: 'Linden Lane' });

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
type Theme = 'light' | 'dark';

async function until(screen: Drawn, check: () => boolean, ms = 6000) {
  for (let waited = 0; waited < ms && !check(); waited += 50) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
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

/** The radio rows, by their spoken label. */
const radios = (screen: Drawn) =>
  screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'radio');

async function pick(screen: Drawn, title: (label: string) => boolean) {
  const row = radios(screen).find(
    (n) => title(String(n.props.accessibilityLabel ?? '')) && !n.props.disabled,
  );
  if (!row)
    throw new Error(
      `no choice: ${radios(screen)
        .map((n) => String(n.props.accessibilityLabel))
        .join(' | ')}`,
    );
  await act(async () => {
    row.props.onPress?.({});
  });
  await screen.settle();
}

/** Something drawn with this test id, whatever draws it. */
const ids = (screen: Drawn) =>
  ['View', 'Pressable', 'ScrollView', 'Text'].flatMap((type) =>
    screen.all(type).map((n) => String(n.props.testID ?? '')),
  );
const hasId = (screen: Drawn, id: string) => ids(screen).includes(id);

/** The made-up shared Home box as its pages see it, reached through Home Whombat, at the newest Home API or `minor`. */
function hereFor(as: FakeHomePerson, migration: FakeMigrationScenario, minor?: number) {
  const fake = createFakeHomeApp({ as, via: HOME_WHOMBAT, migration, ...(minor !== undefined && { minor }) });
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

/** The page as its screen holds it: Sort it out and the move-in's pages open and close by the route's params. */
function Moving({ first = null }: { first?: MoveInShow | null }) {
  const [sort, setSort] = useState(false);
  const [show, setShow] = useState<MoveInShow | null>(first);
  return <HomeBoxMigratePage onPicked={() => {}} sort={sort} onSort={setSort} show={show} onShow={setShow} />;
}

/** Which theme the page drew in, read inside it. */
const drawnIn: { dark: boolean | null } = { dark: null };
function ThemeProbe() {
  drawnIn.dark = useTheme().dark;
  return null;
}

/** The page in the person's Whombat and in the chosen theme, as in the app. */
async function draw(theme: Theme, here: HomeBoxHere, device: HomeDevice, page: ReactNode) {
  drawnIn.dark = null;
  const screen = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: theme })}>
      <ThemeProbe />
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxHereProvider value={here}>
          <BurrowProvider
            slug={FIXTURE_BURROW}
            mode="fixtures"
            clock={() => new Date()}
            renderState={() => null}
          >
            {page}
          </BurrowProvider>
        </HomeBoxHereProvider>
      </HomeDeviceContext.Provider>
    </ThemeProvider>,
    { inner: createFixtureFetch() },
  );
  await until(screen, () => drawnIn.dark === (theme === 'dark'));
  return screen;
}

describe('Clear Home Assistant import', () => {
  const tick = async (screen: Drawn) => {
    const box = screen.all('Pressable').find((n) => n.props.testID === 'home-clear-import-sure');
    if (!box) throw new Error('no tick box');
    await act(async () => {
      box.props.onPress?.({});
    });
    await screen.settle();
  };
  const submit = (screen: Drawn) => screen.buttons().find((b) => b.label === MW.clear.submit);

  it('is the owner’s in Settings, even before the move starts', async () => {
    const owner = hereFor('owner', 'not_started');
    const settings = await draw(
      'light',
      owner.here,
      owner.device,
      <HomeMigrateSettingsRows here={owner.here} back="Settings" />,
    );
    try {
      await until(settings, () => settings.buttons().some((b) => b.label === MW.clear.label));
      await press(settings, MW.clear.label);
      expect(nav.navigate).toHaveBeenCalledWith('HomeBoxMigrate', {
        box: owner.here.box,
        back: 'Settings',
        show: 'clear',
      });
    } finally {
      await settings.unmount();
    }
    const admin = hereFor('admin', 'shadow');
    const theirs = await draw(
      'light',
      admin.here,
      admin.device,
      <>
        <HomeMigrateSettingsRows here={admin.here} back="Settings" />
        <Moving first="clear" />
      </>,
    );
    try {
      await until(theirs, () => theirs.buttons().some((b) => b.label === MW.restart.label));
      expect(theirs.buttons().some((b) => b.label === MW.clear.label)).toBe(false);
      expect(ids(theirs).some((id) => id.startsWith('home-clear-import'))).toBe(false);
    } finally {
      await theirs.unmount();
    }
  });
  it('previews only once opened, needs a tick and opens the move fresh', async () => {
    const { here, device } = hereFor('owner', 'shadow');
    const call = vi.spyOn(here.app, 'call');
    const screen = await draw('dark', here, device, <Moving first="clear" />);
    try {
      await until(screen, () => hasId(screen, 'home-clear-import-preview'));
      expect(hasId(screen, 'home-clear-import-counts')).toBe(true);
      expect(submit(screen)?.disabled).toBe(true);
      await tick(screen);
      await press(screen, MW.clear.submit);
      await until(screen, () => hasId(screen, 'home-migrate-step-home_assistant'));
      const clears = call.mock.calls.filter(([name]) => name === 'migration.clearImport');
      expect(clears.map(([, input]) => Object.keys(input as object))).toEqual([[], ['confirm']]);
      expect((await here.app.call('migration', {})).state).toBe('not_started');
    } finally {
      await screen.unmount();
    }
  });
  it('sends the owner to Hand back everything first while Home runs part of the home', async () => {
    const { here, device } = hereFor('owner', 'taking_over');
    const screen = await draw('light', here, device, <Moving first="clear" />);
    try {
      await until(screen, () => hasId(screen, 'home-clear-import-hand_back'));
      expect(screen.texts()).toContain(MW.clear.handBack);
      expect(submit(screen)).toBeUndefined();
      nav.goBack.mockClear();
      await press(screen, MW.clear.cancel);
      expect(nav.goBack).toHaveBeenCalledOnce();
    } finally {
      await screen.unmount();
    }
  });
  it('leaves earlier boxes as they were', async () => {
    const { here, device } = hereFor('owner', 'rooms', 22);
    const screen = await draw(
      'light',
      here,
      device,
      <>
        <HomeMigrateSettingsRows here={here} back="Settings" />
        <Moving first="clear" />
      </>,
    );
    try {
      await until(screen, () => hasId(screen, 'home-migrate-step-rooms'));
      expect(screen.buttons().some((b) => b.label === MW.clear.label)).toBe(false);
      expect(screen.buttons().some((b) => b.label === MW.restart.label)).toBe(true);
    } finally {
      await screen.unmount();
    }
  });
});

describe('Restart onboarding from scratch', () => {
  it('opens confirmation from Settings on a current box and leaves on cancel', async () => {
    const { here, device } = hereFor('admin', 'choose');
    const settings = await draw(
      'light',
      here,
      device,
      <HomeMigrateSettingsRows here={here} back="Settings" />,
    );
    try {
      await until(settings, () => settings.buttons().some((b) => b.label === MW.restart.label));
      await press(settings, MW.restart.label);
      expect(nav.navigate).toHaveBeenCalledWith('HomeBoxMigrate', {
        box: here.box,
        back: 'Settings',
        show: 'restart',
      });
    } finally {
      await settings.unmount();
    }
    const screen = await draw('light', here, device, <Moving first="restart" />);
    try {
      await until(screen, () => hasId(screen, 'home-migrate-restart-confirm'));
      nav.goBack.mockClear();
      await press(screen, MW.restart.cancel);
      expect(nav.goBack).toHaveBeenCalledOnce();
      expect((await here.app.call('migration', {})).step).toBe('choose');
    } finally {
      await screen.unmount();
    }
  });
  it('leaves the old flow alone on earlier boxes', async () => {
    const { here, device } = hereFor('owner', 'rooms', 21);
    const screen = await draw(
      'light',
      here,
      device,
      <>
        <HomeMigrateSettingsRows here={here} back="Settings" />
        <Moving first="restart" />
      </>,
    );
    try {
      await until(
        screen,
        () => hasId(screen, 'home-migrate-row-setting_up') && hasId(screen, 'home-migrate-step-rooms'),
      );
      expect(screen.buttons().some((b) => b.label === MW.restart.label)).toBe(false);
      expect(hasId(screen, 'home-migrate-restart-confirm')).toBe(false);
    } finally {
      await screen.unmount();
    }
  });
  it('resets the saved step during setup', async () => {
    const { here, device } = hereFor('owner', 'rooms');
    const screen = await draw('light', here, device, <Moving first="restart" />);
    try {
      await until(screen, () => hasId(screen, 'home-migrate-restart-confirm'));
      await press(screen, MW.restart.confirm);
      await until(screen, () => hasId(screen, 'home-migrate-step-home_assistant'));
      expect((await here.app.call('migration', {})).step).toBe('home_assistant');
    } finally {
      await screen.unmount();
    }
  });
  it.each(['taking_over', 'done'] as const)(
    'replays the steps during %s without changing control',
    async (stage) => {
      const { here, device } = hereFor('owner', stage);
      const call = vi.spyOn(here.app, 'call');
      const screen = await draw('dark', here, device, <Moving first="restart" />);
      try {
        await until(screen, () => hasId(screen, 'home-migrate-restart-confirm'));
        expect(screen.texts()).toContain(MW.restart.locked);
        expect(call.mock.calls.map(([name]) => name)).not.toContain('import.preview');
        await press(screen, MW.restart.confirm);
        await until(screen, () => hasId(screen, 'home-move-in-sources'));
        await until(screen, () => screen.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label)));
        await press(screen, (l) => /^Bring in \d+ devices?$/.test(l));
        await until(screen, () => screen.texts().includes(MW.starts.layout.title));
        await pick(screen, (l) => l.startsWith(MW.starts.layout.fresh));
        await press(screen, MW.starts.submitFresh);
        await until(screen, () => hasId(screen, 'home-migrate-step-sort'));
        await press(screen, W.ai.skip);
        await until(screen, () => hasId(screen, 'home-migrate-step-rooms'));
        await press(screen, W.continue);
        await until(screen, () => hasId(screen, 'home-migrate-take-over'));
        const calls = call.mock.calls.map(([name]) => name);
        expect(calls).not.toContain('migration.set');
        expect(calls).not.toContain('homeAssistant.set');
        expect((await here.app.call('migration', {})).state).toBe(stage);
      } finally {
        await screen.unmount();
      }
    },
  );
});

describe.each<Theme>(['light', 'dark'])('The familiar move-in on the phone, %s', (theme) => {
  it.each(['shadow', 'taking_over'] as const)(
    'opens both readiness checks during %s without resetting the move',
    async (stage) => {
      const { here, device } = hereFor('owner', stage);
      const call = here.app.call.bind(here.app);
      const status = await here.app.call('migration.status', {});
      const actionCalls: string[] = [];
      const app = {
        ...here.app,
        call: (async (name: Parameters<typeof call>[0], input: Parameters<typeof call>[1]) => {
          actionCalls.push(name);
          if (name === 'migration.status')
            return {
              ...status,
              readiness: {
                ready: false,
                blockers: [
                  { blocker: 'review_open', count: 1 },
                  { blocker: 'not_brought_in', count: 1 },
                ],
              },
            };
          return call(name, input);
        }) as typeof call,
      };
      const screen = await draw(theme, { ...here, app }, device, <Moving first="status" />);
      try {
        await until(screen, () => hasId(screen, 'home-move-in-blocker-review_open'));
        await press(screen, (l) => l.startsWith(MW.status.actions.review));
        await until(screen, () => hasId(screen, 'home-migrate-step-rooms'));
        await press(screen, W.continue);
        await until(screen, () => hasId(screen, 'home-move-in-blocker-not_brought_in'));
        await press(screen, (l) => l.startsWith(MW.status.actions.bring_in));
        await until(screen, () => hasId(screen, 'home-move-in-sources'));
        await press(screen, `‹ ${MW.status.title}`);
        await until(screen, () => hasId(screen, 'home-move-in-summary'));
        expect(actionCalls).not.toContain('migration.set');
      } finally {
        await screen.unmount();
      }
    },
  );

  it('opens the handover plan from Rooms without taking control or advancing setup', async () => {
    const { here, device } = hereFor('owner', 'rooms');
    const before = await here.app.call('migration', {});
    const screen = await draw(theme, here, device, <Moving first="status" />);
    try {
      await until(screen, () => hasId(screen, 'home-move-in-blocker-routines_in_home_assistant'));
      await press(screen, (l) => l.startsWith(MW.status.actions.take_over));
      await until(screen, () => hasId(screen, 'home-migrate-take-over'), 1500);
      expect(await here.app.call('migration', {})).toMatchObject({ step: before.step, state: before.state });
    } finally {
      await screen.unmount();
    }
  });

  it('brings in from the connection and the folder together, then copies and opens the dashboard people know', async () => {
    const { here, fake, device } = hereFor('owner', 'bring_in');
    const screen = await draw(theme, here, device, <Moving />);
    try {
      // Bring in: where it reads from, the connection first, with the folder and both as choices.
      await until(screen, () => screen.texts().includes(t('homeMoveIn.from.title')));
      expect(hasId(screen, 'home-move-in-sources')).toBe(true);
      await until(screen, () => screen.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label)));
      expect(screen.texts().some((x) => x.startsWith('Read from Home Assistant at'))).toBe(true);
      const both = t('homeMoveIn.from.both', { folder: FOLDER });
      await until(screen, () =>
        radios(screen).some((n) => String(n.props.accessibilityLabel).startsWith(both)),
      );
      expect(radios(screen).some((n) => String(n.props.accessibilityLabel).startsWith(FOLDER))).toBe(true);
      await pick(screen, (l) => l.startsWith(both));
      await until(screen, () =>
        screen.texts().some((x) => x.startsWith('Read from Home Assistant and its folder at')),
      );
      await until(screen, () => screen.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label)));
      // The start screens come next, so dashboards aren't said to stay behind in Home Assistant.
      expect(screen.texts()).toContain(MW.sources.rest);
      expect(screen.texts()).not.toContain(W.bringIn.rest);
      await press(screen, (l) => /^Bring in \d+ devices?$/.test(l));

      expect(await fake.session.call('migration.status', {})).toMatchObject({
        broughtIn: { live: true, files: true },
      });
      // Straight on to the start screens, before rooms and devices are checked: familiar is recommended.
      await until(screen, () => screen.texts().includes(MW.starts.layout.title));
      expect(fake.migration.migration().state).not.toBe('bring_in');
      expect(screen.texts()).toEqual(
        expect.arrayContaining([
          MW.starts.title,
          MW.starts.layout.familiar,
          t('homeMoveIn.starts.recommended'),
        ]),
      );
      const familiar = radios(screen).find((n) =>
        String(n.props.accessibilityLabel).startsWith(MW.starts.layout.familiar),
      );
      expect(
        familiar?.props.accessibilityState?.checked ?? familiar?.props.accessibilityState?.selected,
      ).toBe(true);

      // Another dashboard than the recommended one: picked from Home Assistant's own list.
      await until(screen, () => screen.texts().includes('Wall tablet'));
      await press(screen, t('homeMoveIn.starts.another'));
      await until(screen, () => screen.texts().includes(t('homeMoveIn.starts.pickTitle')));
      await pick(screen, (l) => l.startsWith('Energy'));
      // Picking closes the list; the start shown is the one picked.
      await until(screen, () => !screen.texts().includes(t('homeMoveIn.starts.pickTitle')));
      expect(screen.texts()).toContain('Energy');
      await until(screen, () => screen.buttons().some((b) => /^Copy \d+ dashboards?$/.test(b.label)));
      await press(screen, (l) => /^Copy \d+ dashboards?$/.test(l));

      // Copied: open it now, on the copy Home made.
      await until(screen, () =>
        screen.buttons().some((b) => b.label.startsWith('Open ') && b.label.endsWith(' now')),
      );
      expect(hasId(screen, 'home-move-in-starts-done')).toBe(true);
      await until(screen, () => hasId(screen, 'home-move-in-compatibility'));
      nav.navigate.mockClear();
      await press(screen, (l) => l.startsWith('Open ') && l.endsWith(' now'));
      expect(nav.navigate).toHaveBeenCalledWith(
        'HomeBoxDashboard',
        expect.objectContaining({ box: here.box, dashboard: expect.stringMatching(/^hb_/) }),
      );
    } finally {
      await screen.unmount();
    }
  }, 30_000);

  it('says what still needs Home Assistant and asks the owner before lights go through it', async () => {
    const { here, fake, device } = hereFor('owner', 'rooms');
    const screen = await draw(theme, here, device, <Moving first="status" />);
    try {
      await until(screen, () => hasId(screen, 'home-move-in-summary'));
      expect(screen.texts()).toContain(MW.status.title);
      expect(hasId(screen, 'home-move-in-count-connected')).toBe(true);
      // What it says of Home Assistant is what Bring in saw: nothing here is read from it again.
      expect(screen.texts()).toContain(MW.status.evidence);
      // Off until the owner reads what it does and says yes.
      await until(screen, () => hasId(screen, 'home-move-in-compatibility'));
      expect(screen.texts()).toEqual(
        expect.arrayContaining([MW.compatibility.title, t('homeMoveIn.compat.oneByOne')]),
      );
      expect(hasId(screen, 'home-move-in-compatibility-ask')).toBe(false);
      await press(screen, MW.compatibility.ask.yes);
      await until(screen, () => hasId(screen, 'home-move-in-compatibility-ask'));
      expect(screen.texts()).toEqual(
        expect.arrayContaining([MW.compatibility.ask.line, MW.compatibility.renew]),
      );
      const status = async () =>
        (await fake.session.call('migration.status', {})) as { compatibility: { enabled: boolean } };
      expect((await status()).compatibility.enabled).toBe(false);
      await press(screen, MW.compatibility.ask.yes);
      await until(screen, () => screen.buttons().some((b) => b.label === t('homeMoveIn.compat.off')));
      expect((await status()).compatibility.enabled).toBe(true);
      // And it can be paused again at once.
      await press(screen, t('homeMoveIn.compat.off'));
      await until(screen, () => screen.buttons().some((b) => b.label === MW.compatibility.ask.yes));
      expect((await status()).compatibility.enabled).toBe(false);

      // Each thing, filtered by where it stands, with its reasons when opened.
      await press(screen, (l) => l.startsWith(MW.status.filters.connected));
      await until(screen, () => ids(screen).some((id) => id.startsWith('home-move-in-row-')));
      // The list says how many it shows: the chosen state's, not every thing's.
      const shown = `${MW.status.states.connected} · 1`;
      await until(screen, () => screen.texts().includes(shown));
      const head = screen.texts().indexOf(t('homeMoveIn.status.things'));
      expect(screen.texts()[head + 1]).toBe(shown);
    } finally {
      await screen.unmount();
    }
  }, 20_000);

  it('shows an admin the switch without letting them turn it on', async () => {
    const { here, device } = hereFor('admin', 'rooms');
    const screen = await draw(theme, here, device, <Moving first="status" />);
    try {
      await until(screen, () => hasId(screen, 'home-move-in-compatibility'));
      expect(screen.texts()).toContain(MW.compatibility.owner);
      expect(screen.buttons().some((b) => b.label === MW.compatibility.ask.yes)).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('listens in Shadow without a score, with the start screens and what still needs Home Assistant one tap away', async () => {
    const { here, device } = hereFor('owner', 'shadow');
    const screen = await draw(theme, here, device, <Moving />);
    try {
      await until(screen, () => screen.texts().includes(t('homeMoveIn.shadow.lead')));
      expect(hasId(screen, 'home-migrate-shadow')).toBe(true);
      expect(hasId(screen, 'home-move-in-links')).toBe(true);
      expect(screen.texts()).not.toContain(W.shadow.good);
      expect(screen.texts()).not.toContain(W.shadow.week);
      expect(screen.texts()).not.toContain(W.shadow.matched);
      await press(screen, (l) => l.includes(t('homeMoveIn.links.status')));
      await until(screen, () => hasId(screen, 'home-move-in-summary'));
    } finally {
      await screen.unmount();
    }
  });
});

describe('The familiar move-in, from the start screens', () => {
  it('folds what each copy left out, and opens it for each part and why', async () => {
    const { here, device } = hereFor('owner', 'rooms');
    const screen = await draw('light', here, device, <Moving first="starts" />);
    try {
      await until(screen, () => screen.buttons().some((b) => /^Copy \d+ dashboards?$/.test(b.label)));
      await press(screen, (l) => /^Copy \d+ dashboards?$/.test(l));
      await until(screen, () => screen.texts().includes(MW.starts.leftOut.title));
      const toggle = () =>
        screen
          .all('Pressable')
          .find((n) => String(n.props.accessibilityLabel ?? '').startsWith('Wall tablet, '));
      expect(String(toggle()?.props.accessibilityLabel)).toContain(MW.starts.onlyYou);
      expect(toggle()?.props.accessibilityState?.expanded).toBe(false);
      expect(screen.texts()).toContain(MW.starts.leftOut.count(7));
      expect(screen.texts()).not.toContain('custom:weather-radar-card');
      await act(async () => {
        toggle()?.props.onPress?.({});
      });
      await screen.settle();
      expect(toggle()?.props.accessibilityState?.expanded).toBe(true);
      expect(screen.texts()).toContain('custom:weather-radar-card');
      expect(ids(screen).filter((id) => id.startsWith('home-move-in-left-out-part-'))).toHaveLength(7);
    } finally {
      await screen.unmount();
    }
  }, 20_000);

  it('opens Sort it out with only the dashboards ticked when the person wants the copy improved', async () => {
    const { here, device } = hereFor('owner', 'rooms');
    const screen = await draw('light', here, device, <Moving first="starts" />);
    try {
      await until(screen, () => screen.texts().includes(MW.starts.layout.title));
      await pick(screen, (l) => l.startsWith(MW.starts.layout.improve));
      await until(screen, () => screen.buttons().some((b) => /^Copy \d+ dashboards?$/.test(b.label)));
      await press(screen, (l) => /^Copy \d+ dashboards?$/.test(l));
      await until(screen, () => screen.buttons().some((b) => b.label === MW.starts.layout.improve));
      await press(screen, MW.starts.layout.improve);
      await until(screen, () => screen.texts().includes(W.ai.title));
      // Only the dashboards go at first; the person may tick more.
      const ticked = screen
        .all('Pressable')
        .filter((n) => n.props.accessibilityRole === 'checkbox' && n.props.accessibilityState?.checked)
        .map((n) => String(n.props.testID));
      expect(ticked).toEqual(['home-move-ai-part-dashboards']);
      await press(screen, W.ai.skip);
      await until(screen, () => hasId(screen, 'home-migrate-step-rooms'));
      await press(screen, (l) => l.includes(W.steps.sort));
      await until(screen, () => hasId(screen, 'home-move-ai-part-answers'));
      const reopened = screen
        .all('Pressable')
        .filter((n) => n.props.accessibilityRole === 'checkbox' && n.props.accessibilityState?.checked)
        .map((n) => String(n.props.testID));
      expect(reopened).toEqual([
        'home-move-ai-part-answers',
        'home-move-ai-part-dashboards',
        'home-move-ai-part-automations',
      ]);
    } finally {
      await screen.unmount();
    }
  }, 20_000);

  it('keeps the move as it was on a Home box before Home API 2.22', async () => {
    const older = hereFor('owner', 'bring_in', 21);
    const screen = await draw('light', older.here, older.device, <Moving />);
    try {
      await until(screen, () => screen.texts().includes(W.bringIn.h1));
      await until(screen, () => screen.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label)));
      expect(hasId(screen, 'home-move-in-sources')).toBe(false);
      expect(screen.texts()).toContain(W.bringIn.rest);
      expect(screen.texts()).not.toContain(t('homeMoveIn.from.title'));
    } finally {
      await screen.unmount();
    }
    const shadow = hereFor('owner', 'shadow', 21);
    const listening = await draw('light', shadow.here, shadow.device, <Moving />);
    try {
      await until(listening, () => listening.texts().includes(W.shadow.h1));
      expect(listening.texts()).not.toContain(t('homeMoveIn.shadow.lead'));
      expect(hasId(listening, 'home-move-in-links')).toBe(false);
    } finally {
      await listening.unmount();
    }
  });
});
