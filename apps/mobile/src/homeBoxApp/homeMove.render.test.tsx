/**
 * Migrate from Home Assistant on the phone (Home API 2.23, `docs/design-handoff/home-migrate/`), drawn over the
 * made-up shared Home box: Connect picks the one Home Assistant that works (an address and token one press away), Bring
 * in shows everything on one page, Brought in says what Home guessed, Take over runs with one button and leaves control
 * to the owner, Hand back a room and Hand back everything (asked once), What still needs Home Assistant with Home's AI
 * and Start over with tabs for Home Assistant's automations, entries and maintenance jobs where the Home box offers
 * them, a member's and an old Home box's page, the card on Rooms and the row in Settings. Words come from the shared
 * tree.
 */

import { QueryClientProvider } from '@tanstack/react-query';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  forgetHomeMoveLook,
  type HomeOverview,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeEntitiesWords,
  homeHandoffWords,
  homeLedgerWords,
  homeMaintenanceReviewWords,
  homeMoveFileWords,
  homeMoveFill,
  homeMoveWords,
  homeOperationWords,
  homePowers,
  homeSessionApi,
  memoryOwnHomeBoxStore,
  migrationReadinessWords,
} from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  type FakeHomePerson,
  type FakeMigrationScenario,
  fakeHaFolderZip,
  fakeWhombatHomeCall,
} from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { type ReactNode, useState } from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { demoHaFolder, demoWhombatHomeApi } from '../fixtures/homeBoxApp';
import { advancePhoneClock, startPhoneClock, until } from '../test/phoneClock';
import { renderOnPhone } from '../test/render';
import { type HomeDevice, HomeDeviceContext } from './device';
import { type HomeBoxHere, HomeBoxHereProvider, useHomeBoxScope } from './here';
import { HomeBoxMovePage, type MoveGo } from './MovePage';
import { HomeMoveCard } from './moveOutside';
import { moveWhombatsLooking } from './moveParts';
import { HomeWebHostProvider } from './questionHost';
import type { HomeWebOpener } from './questionHostWeb';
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
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }));
vi.mock('../managed/expoFiles', () => ({ expoFileApi: {} }));
// A sheet draws what it holds while it shows, in place.
vi.mock('../ui/sheet', async () => {
  const { ScrollView } = await import('react-native');
  return {
    Sheet: ({ visible, children }: { visible: boolean; children?: ReactNode }) => (visible ? children : null),
    SheetScrollView: ScrollView,
    useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
  };
});
// Where the pages go: recorded, so a test reads where a button sent the person.
const nav = vi.hoisted(() => ({
  navigate: vi.fn(),
  goBack: vi.fn(),
  push: vi.fn(),
  setParams: vi.fn(),
  canGoBack: () => true,
}));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
// The page's bar is every page's: drawn as its back button (by its words) and what stands at its right.
vi.mock('../ui/headers', async () => {
  const { createContext, createElement } = await import('react');
  const { Pressable, View } = await import('react-native');
  return {
    BackBar: ({ label, onPress, right }: { label: string; onPress: () => void; right?: ReactNode }) =>
      createElement(
        View,
        null,
        createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: `‹ ${label}`, onPress }),
        right ?? null,
      ),
    ScreenStripContext: createContext<ReactNode>(null),
    StripAboveContext: createContext(false),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
// Settings' frame is every settings page's; drawn here as its title and parts alone.
vi.mock('../settings/SettingsPageFrame', async () => {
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
      testID,
    }: {
      label: string;
      value: string;
      onChangeText: (v: string) => void;
      testID?: string;
    }) => createElement(TextInput, { accessibilityLabel: label, value, onChangeText, testID }),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    Note: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    IconTile: () => null,
    LinkRow: ({ title }: { title: string }) => createElement(Text, null, title),
    Row: ({ title }: { title: string }) => createElement(Text, null, title),
  };
});
// The zip the person chooses with the phone's file chooser for Bring in (`picked.next`; null: they backed out).
const picked = vi.hoisted(() => ({
  next: null as null | { name: string; size: number | null; read: (limit: number) => Promise<Uint8Array> },
}));
vi.mock('./moveFilePick', () => ({ pickHomeMoveZip: async () => picked.next }));
// The person's other Whombats: none here.
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
// The made-up Whombat can offer only the Home Assistants it can't use (`world.noneWorks`), or a second one that works
// (`world.twoWork`).
// `candidates` counts how often a Whombat was asked which Home Assistants it reaches.
const world = vi.hoisted(() => ({ noneWorks: false, twoWork: false, candidates: 0 }));
vi.mock('@whombat/client/home-box-app/fake', async (load) => {
  const fake = await load<typeof import('@whombat/client/home-box-app/fake')>();
  return {
    ...fake,
    fakeWhombatHomeCall: (...args: Parameters<typeof fake.fakeWhombatHomeCall>) => {
      if (args[1] === 'ha.candidates') world.candidates += 1;
      const answer = fake.fakeWhombatHomeCall(...args);
      if (!(world.noneWorks || world.twoWork) || args[1] !== 'ha.candidates' || !answer.ok) return answer;
      const { candidates } = answer.output as { candidates: { test: { state: string } }[] };
      if (world.noneWorks)
        return { ok: true, output: { candidates: candidates.filter((c) => c.test.state !== 'works') } };
      const works = candidates.find((c) => c.test.state === 'works');
      const second = {
        ...works,
        connection: 'con_cabin',
        ha: 'cab1cab1cab1cab1cab1cab1cab1cab1',
        name: 'Cabin',
        url: 'http://10.100.30.10:8123',
      };
      return { ok: true, output: { candidates: [...candidates, second] } };
    },
  };
});

const W = homeMoveWords('en');
const HW = homeHandoffWords('en');
const FW = homeMoveFileWords('en');

// The person's request to look through their Whombats lives in the app's memory: each test starts without it.
beforeEach(() => {
  startPhoneClock();
  forgetHomeMoveLook();
  world.candidates = 0;
  picked.next = null;
});
const LW = homeLedgerWords('en');
const EW = homeEntitiesWords('en');
const RW = homeMaintenanceReviewWords('en');
const HOME_WHOMBAT = { device: 'home-whombat', name: 'Home Whombat' };

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

const HOST_TYPES = ['View', 'ScrollView', 'Pressable', 'Text', 'TextInput'];

/** The element with this test id, of any kind. */
function byId(screen: Drawn, id: string) {
  for (const type of HOST_TYPES) {
    const found = screen.all(type).find((n) => n.props.testID === id);
    if (found) return found;
  }
  return null;
}

const has = (screen: Drawn, id: string) => byId(screen, id) !== null;
/** The rows drawn as radios, in order. */
const radios = (screen: Drawn) =>
  HOST_TYPES.flatMap((type) => screen.all(type)).filter((n) => n.props.accessibilityRole === 'radio');
const hasPrefix = (screen: Drawn, prefix: string) =>
  HOST_TYPES.some((type) => screen.all(type).some((n) => String(n.props.testID ?? '').startsWith(prefix)));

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
  await advancePhoneClock(0);
}

/** Presses what has this test id, a checkbox or a link. */
async function tap(screen: Drawn, id: string) {
  const node = screen.all('Pressable').find((n) => n.props.testID === id);
  if (!node) throw new Error(`nothing to press with ${id}`);
  await act(async () => {
    node.props.onPress?.({});
  });
  await advancePhoneClock(0);
}

/** What still needs Home Assistant's tabs, in order (the ledger's own parts are tabs too, inside one of them). */
const viewTabs = (screen: Drawn) =>
  screen
    .all('Pressable')
    .filter(
      (n) =>
        n.props.accessibilityRole === 'tab' &&
        String(n.props.testID ?? '').startsWith('home-move-status-view-'),
    );
const chosenTab = (screen: Drawn) =>
  viewTabs(screen).find((n) => n.props.accessibilityState?.selected)?.props.accessibilityLabel;

async function openTab(screen: Drawn, label: string) {
  const node = viewTabs(screen).find((n) => n.props.accessibilityLabel === label);
  if (!node) throw new Error(`no tab ${label}: ${viewTabs(screen).map((n) => n.props.accessibilityLabel)}`);
  await act(async () => {
    node.props.onPress?.({});
  });
  await advancePhoneClock(0);
}

/** The calls a Home box was asked, by name, while its page shows. */
function recordCalls(moving: ReturnType<typeof hereFor>) {
  const asked: string[] = [];
  const real = moving.here.app;
  moving.here.app = {
    ...real,
    call: ((call: string, input: unknown) => {
      asked.push(call);
      return real.call(call as never, input as never);
    }) as typeof real.call,
  };
  return asked;
}

/** The person's Whombat around a page, as in the app (its clock and time zone). */
function inWhombat(page: ReactNode) {
  return (
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      {page}
    </BurrowProvider>
  );
}

/**
 * The made-up shared Home box as its pages see it, and the phone that reaches it through Home Whombat (the demo
 * world's way: that Whombat reaches a Home Assistant that works). `minor`: the Home API minor it speaks; `moveAiMs`:
 * how long Home's AI looks.
 */
function hereFor(as: FakeHomePerson, migration?: FakeMigrationScenario, minor?: number, moveAiMs?: number) {
  const fake = createFakeHomeApp({
    as,
    via: HOME_WHOMBAT,
    ...(migration && { migration }),
    ...(minor !== undefined && { minor }),
    ...(moveAiMs !== undefined && { moveAiMs }),
  });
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
    demo: {
      app: fake,
      whombat: HOME_WHOMBAT,
      moveWhombat: { api: demoWhombatHomeApi(fake), folder: demoHaFolder },
    },
  };
  return { here, fake, device };
}

/** The page as its screen holds it: where it is in the move lives in the route, here in state. */
function Moving({ start = {} }: { start?: MoveGo }) {
  const [at, setAt] = useState<MoveGo>(start);
  return <HomeBoxMovePage at={at} onGo={setAt} />;
}

async function drawMove(
  { here, device }: ReturnType<typeof hereFor>,
  start: MoveGo = {},
  options: { noWhombat?: boolean; web?: { origin: string; opener: HomeWebOpener } } = {},
) {
  return renderOnPhone(
    <HomeWebHostProvider value={options.web ?? { origin: null }}>
      <HomeDeviceContext.Provider value={options.noWhombat ? { ...device, demo: null } : device}>
        <HomeBoxHereProvider value={here}>{inWhombat(<Moving start={start} />)}</HomeBoxHereProvider>
      </HomeDeviceContext.Provider>
    </HomeWebHostProvider>,
    { inner: createFixtureFetch() },
  );
}

/** A browser that opens nothing: what it was asked to open, and the person closing it. */
function standInBrowser() {
  const opened: string[] = [];
  let close = () => {};
  const opener: HomeWebOpener = {
    platform: 'ios',
    browser: (url) => {
      opened.push(url);
      return new Promise((resolve) => {
        close = () => resolve({ type: 'cancel' });
      });
    },
    system: async () => {},
    watch: () => ({ remove: () => {} }),
  };
  return { opener, opened, close: () => close() };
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

describe('the person’s Whombats on the phone', () => {
  const pool = (status: 'connecting' | 'open' | 'offline', viewerRole: 'owner' | 'member' | null) => [
    { device: 'wb-open', status: 'open' as const, viewerRole: 'owner' as const },
    { device: 'wb-other', status, viewerRole },
  ];

  it('waits while the open Whombat’s session opens again, or a Whombat in All Whombats opens or isn’t known yet', () => {
    expect(
      moveWhombatsLooking({ open: { owner: true, state: 'connecting' }, pool: null, current: 'wb-open' }),
    ).toBe(true);
    // All Whombats is on, and its pool is still starting.
    expect(moveWhombatsLooking({ open: { owner: true, state: 'open' }, pool: [], current: 'wb-open' })).toBe(
      true,
    );
    for (const [status, role] of [
      ['connecting', null],
      ['connecting', 'owner'],
      ['open', null],
    ] as const)
      expect(
        moveWhombatsLooking({
          open: { owner: true, state: 'open' },
          pool: pool(status, role),
          current: 'wb-open',
        }),
      ).toBe(true);
  });

  it('doesn’t wait for Whombats that answer, someone else’s, or one that is away', () => {
    expect(
      moveWhombatsLooking({ open: { owner: true, state: 'open' }, pool: null, current: 'wb-open' }),
    ).toBe(false);
    // A member's Whombat isn't asked, opening or not.
    expect(
      moveWhombatsLooking({ open: { owner: false, state: 'connecting' }, pool: null, current: 'wb-open' }),
    ).toBe(false);
    for (const [status, role] of [
      ['open', 'owner'],
      ['connecting', 'member'],
      ['offline', null],
    ] as const)
      expect(
        moveWhombatsLooking({
          open: { owner: true, state: 'open' },
          pool: pool(status, role),
          current: 'wb-open',
        }),
      ).toBe(false);
  });
});

describe('Connect and Bring in on the phone', () => {
  it('chooses the one Home Assistant that works, brings the home in on one page and says what Home guessed', async () => {
    const moving = hereFor('owner', 'not_started');
    const screen = await drawMove(moving);

    // Connect opens on the address and token, and asks no Whombat until the person picks one theirs reach.
    await until(screen, () => has(screen, 'home-move-ha-url'));
    expect(world.candidates).toBe(0);
    await tap(screen, 'home-move-from-whombats');
    // Then the one that works is chosen by itself; the steps show, with Later in the bar.
    await until(screen, () => has(screen, 'home-move-connect'));
    await until(screen, () => has(screen, 'home-move-ha-works'));
    expect(world.candidates).toBeGreaterThan(0);
    expect(screen.texts()).toContain(W.connect.leadOne);
    // No radio: the one that can't be used stays in sight with why.
    expect(has(screen, 'home-move-ha-cant_use')).toBe(true);
    expect(screen.texts().some((t) => t.startsWith(W.connect.notAdmin.split('{')[0] ?? ''))).toBe(true);
    expect(radios(screen)).toHaveLength(0);
    expect(has(screen, 'home-move-steps')).toBe(true);
    expect(screen.buttons().some((b) => b.label === W.later)).toBe(true);
    // The address and a token stay one press away, and the list one press back.
    await tap(screen, 'home-move-manual');
    await until(screen, () => has(screen, 'home-move-ha-url'));
    await tap(screen, 'home-move-from-whombats');
    await until(screen, () => has(screen, 'home-move-ha-works'));
    await press(screen, W.continue);

    // Bring in reads Home Assistant by itself and shows what comes in, with no rooms step after it.
    await until(screen, () => has(screen, 'home-move-bring-in'));
    expect(moving.fake.migration.migration().homeAssistant).not.toBeNull();
    await until(screen, () => has(screen, 'home-move-devices'));
    expect(has(screen, 'home-move-rooms')).toBe(true);
    expect(has(screen, 'home-move-routines')).toBe(true);
    expect(has(screen, 'home-move-left-out')).toBe(true);
    await until(screen, () => screen.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label)));
    await press(screen, (l) => /^Bring in \d+ devices?$/.test(l));

    // Brought in: each guess in place with Change; Home only reads until Take over.
    await until(screen, () => has(screen, 'home-move-brought-in'), 10_000);
    await until(screen, () => hasPrefix(screen, 'home-move-guess-'));
    expect(screen.buttons().some((b) => b.label.startsWith(`${W.change}: `))).toBe(true);
    expect(screen.texts()).toContain(W.broughtIn.quiet);
    expect(screen.buttons().some((b) => b.label === `‹ ${W.steps.connect}`)).toBe(true);
    await press(screen, W.continue);
    await until(screen, () => has(screen, 'home-move-take-over'));
    await screen.unmount();
  }, 30_000);

  it('says under the preview what Bring in counted of calls without an exact Home operation', async () => {
    const screen = await drawMove(hereFor('owner', 'bring_in'), { step: 'bring_in' });
    await until(screen, () => has(screen, 'home-move-routines'), 10_000);
    await until(screen, () => has(screen, 'home-import-operations'));
    expect(screen.texts()).toContain(homeOperationWords('en').bringIn.title);
    await screen.unmount();
  }, 20_000);

  it('says nothing of operations where the Home box doesn’t count them', async () => {
    const screen = await drawMove(hereFor('owner', 'bring_in', 27), { step: 'bring_in' });
    await until(screen, () => has(screen, 'home-move-routines'), 10_000);
    expect(has(screen, 'home-import-operations')).toBe(false);
    await screen.unmount();
  }, 20_000);

  it('gives each Home Assistant a radio when two work, the first chosen', async () => {
    world.twoWork = true;
    try {
      const screen = await drawMove(hereFor('owner', 'not_started'));
      await until(screen, () => has(screen, 'home-move-from-whombats'));
      await tap(screen, 'home-move-from-whombats');
      await until(screen, () => radios(screen).length === 3);
      expect(screen.texts()).toContain(W.connect.leadMany);
      const checked = () => radios(screen).map((r) => !!r.props.accessibilityState?.checked);
      expect(checked()).toEqual([true, false, false]);
      const cabin = radios(screen).find((r) => String(r.props.accessibilityLabel).startsWith('Cabin'));
      await act(async () => {
        cabin?.props.onPress?.({});
      });
      await advancePhoneClock(0);
      expect(checked()).toEqual([false, false, true]);
      await screen.unmount();
    } finally {
      world.twoWork = false;
    }
  });

  it('lists the Home Assistants none of which can be used, with Test again, the address and no Continue', async () => {
    world.noneWorks = true;
    try {
      const screen = await drawMove(hereFor('owner', 'not_started'));
      await until(screen, () => has(screen, 'home-move-from-whombats'));
      await tap(screen, 'home-move-from-whombats');
      await until(screen, () => has(screen, 'home-move-ha-cant_use'));
      expect(has(screen, 'home-move-ha-works')).toBe(false);
      expect(screen.texts()).toContain(W.connect.leadCant);
      expect(screen.texts().some((t) => t.startsWith(W.connect.notAdmin.split('{')[0] ?? ''))).toBe(true);
      expect(screen.buttons().some((b) => b.label === W.connect.testAgain)).toBe(true);
      expect(screen.buttons().some((b) => b.label === W.connect.manualNone)).toBe(true);
      expect(screen.buttons().some((b) => b.label === W.continue)).toBe(false);
      await screen.unmount();
    } finally {
      world.noneWorks = false;
    }
  });

  it('connects Home Assistant by its address and a token on a phone with no Whombat of the person’s', async () => {
    const moving = hereFor('admin', 'not_started');
    const screen = await drawMove(moving, {}, { noWhombat: true });
    // The address and token are the page itself: nothing to look for first.
    await until(screen, () => has(screen, 'home-move-ha-url'));
    expect(screen.texts()).not.toContain(W.connect.leadNone);
    await act(async () => {
      byId(screen, 'home-move-ha-url')?.props.onChangeText('http://homeassistant.local:8123');
      byId(screen, 'home-move-ha-token')?.props.onChangeText('example-ha-admin-token-0000');
    });
    await press(screen, W.continue);
    await until(screen, () => moving.fake.migration.migration().homeAssistant !== null);
    await until(screen, () => has(screen, 'home-move-bring-in'));
    await screen.unmount();
  });

  it('adds Home Assistant’s folder as a zip from this phone, with no Whombat, and brings in nothing by it', async () => {
    const moving = hereFor('admin', 'bring_in');
    // The made-up Home Assistant's own folder, zipped as a person would on their computer.
    const reached = fakeWhombatHomeCall(moving.fake, 'ha.candidates', {});
    const ha = reached.ok ? (reached.output as { candidates: { connection: string }[] }).candidates[0] : null;
    const zip = await fakeHaFolderZip(ha?.connection ?? '');
    const read = vi.fn(async (limit: number) => zip.subarray(0, limit));
    picked.next = { name: 'config.zip', size: zip.byteLength, read };
    const sent: unknown[] = [];
    const real = moving.here.app;
    moving.here.app = {
      ...real,
      callWithBytes: ((call: string, input: unknown, bytes: Uint8Array, ...rest: unknown[]) => {
        sent.push((input as { from: unknown }).from);
        return (real.callWithBytes as (...a: unknown[]) => Promise<unknown>)(call, input, bytes, ...rest);
      }) as typeof real.callWithBytes,
    };
    const screen = await drawMove(moving, { step: 'bring_in' }, { noWhombat: true });
    await until(screen, () => has(screen, 'home-move-file'), 10_000);
    expect(screen.texts()).toContain(FW.line);
    expect(screen.texts().some((t) => t.startsWith(W.bringIn.readLive.split('{')[0] ?? ''))).toBe(true);
    await tap(screen, 'home-move-file-choose');
    const line = homeMoveFill(FW.read, { name: 'config.zip' });
    await until(screen, () => screen.texts().includes(line));
    // One read of both: Home's own connection beside the zip, which went whole to this Home box and no further.
    expect(sent).toEqual([
      expect.objectContaining({ kind: 'zip', combineLive: true, bytes: zip.byteLength }),
    ]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.texts().some((t) => t.startsWith(W.bringIn.read.split('{')[0] ?? ''))).toBe(true);
    // Choosing it only shows it: nothing came in, and Bring in is still the person's press.
    expect(moving.fake.migration.migration().takeOver).toBeNull();
    expect(screen.buttons().some((b) => /^Bring in \d+ devices?$/.test(b.label))).toBe(true);
    await tap(screen, 'home-move-file-leave-out');
    await until(screen, () => screen.texts().includes(FW.line));
    expect(has(screen, 'home-move-file-leave-out')).toBe(false);
    await screen.unmount();
  }, 20_000);

  it('says why a file didn’t come in, sends nothing of it, and keeps what Home read', async () => {
    const tar = new TextEncoder().encode('homeassistant.tar.gz'.padEnd(512, '\0'));
    picked.next = { name: 'backup.tar', size: tar.byteLength, read: async (limit) => tar.subarray(0, limit) };
    const moving = hereFor('owner', 'bring_in');
    let bytes = 0;
    const real = moving.here.app;
    moving.here.app = {
      ...real,
      callWithBytes: ((...args: unknown[]) => {
        bytes += 1;
        return (real.callWithBytes as (...a: unknown[]) => Promise<unknown>)(...args);
      }) as typeof real.callWithBytes,
    };
    const screen = await drawMove(moving, { step: 'bring_in' }, { noWhombat: true });
    await until(screen, () => has(screen, 'home-move-file'), 10_000);
    await tap(screen, 'home-move-file-choose');
    await until(screen, () => screen.texts().includes(FW.problems.not_zip));
    expect(bytes).toBe(0);
    expect(has(screen, 'home-move-devices')).toBe(true);
    expect(screen.buttons().some((b) => b.label === FW.another)).toBe(true);
    // Backing out of the chooser changes nothing.
    picked.next = null;
    await tap(screen, 'home-move-file-choose');
    expect(screen.texts()).toContain(FW.problems.not_zip);
    await screen.unmount();
  }, 20_000);

  it('opens the website at this move for a Whombat’s Home Assistant, and opens where the move stands once back', async () => {
    const moving = hereFor('owner', 'not_started');
    const browser = standInBrowser();
    const origin = 'https://app.example.com';
    const screen = await drawMove(moving, {}, { noWhombat: true, web: { origin, opener: browser.opener } });
    await until(screen, () => has(screen, 'home-move-from-whombats'));
    await tap(screen, 'home-move-from-whombats');
    // What happens there first, and nothing opens before the person says so.
    await until(screen, () => screen.texts().includes(HW.private));
    expect(screen.texts()).toContain(HW.back);
    expect(browser.opened).toEqual([]);
    await press(screen, HW.open);
    // Only the page's address: the home and the move, nothing else.
    expect(browser.opened).toEqual([`${origin}/homebox/${moving.here.box}/migrate`]);
    // On the website the person's Whombat handed Home Assistant over: the Home box moved on to Bring in.
    await act(async () => {
      await moving.here.app.call('homeAssistant.set', {
        connection: { url: 'http://homeassistant.local:8123', token: 'example-ha-admin-token-0000' },
      });
      await moving.here.app.call('migration.set', {
        do: 'home_assistant',
        through: 'Home Whombat',
        ha: null,
      });
      await moving.here.app.call('migration.set', { do: 'step', step: 'bring_in' });
    });
    await act(async () => browser.close());
    await until(screen, () => has(screen, 'home-move-bring-in'));
    // The phone asked no Whombat itself, and started nothing on its return.
    expect(world.candidates).toBe(0);
    expect(moving.fake.migration.migration()).toMatchObject({ state: 'setting_up', step: 'bring_in' });
    await screen.unmount();
  });

  it('offers no website without one to open, and leaves the address and token', async () => {
    const screen = await drawMove(hereFor('admin', 'not_started'), {}, { noWhombat: true });
    await until(screen, () => has(screen, 'home-move-ha-url'));
    expect(has(screen, 'home-move-from-whombats')).toBe(false);
    await screen.unmount();
  });

  it('says an address that isn’t one under the address', async () => {
    const screen = await drawMove(hereFor('admin', 'not_started'), { manual: true }, { noWhombat: true });
    await until(screen, () => has(screen, 'home-move-ha-url'));
    await act(async () => {
      byId(screen, 'home-move-ha-url')?.props.onChangeText('10.100.20.10:8123');
      byId(screen, 'home-move-ha-token')?.props.onChangeText('example-ha-admin-token-0000');
    });
    await press(screen, W.continue);
    await until(screen, () => screen.texts().includes(W.manual.badUrl));
    await screen.unmount();
  });

  it('tells a member the move is an owner’s or admin’s', async () => {
    const screen = await drawMove(hereFor('member', 'shadow'));
    await until(screen, () => has(screen, 'home-move-member'));
    expect(has(screen, 'home-move-steps')).toBe(false);
    expect(screen.buttons().some((b) => b.label === W.continue)).toBe(false);
    await screen.unmount();
  });

  it('reads, rather than say the Home box updates first, while its version isn’t known yet', async () => {
    const moving = hereFor('owner', 'shadow');
    // The role is remembered from before; the session that says the Home API hasn't opened yet.
    const here: HomeBoxHere = { ...moving.here, state: { phase: 'connecting' }, version: null };
    const screen = await drawMove({ ...moving, here });
    await until(screen, () => has(screen, 'home-move-reading'));
    expect(has(screen, 'home-move-old')).toBe(false);
    await screen.unmount();
  });

  it('says a Home box below Home API 2.23 updates itself first', async () => {
    const screen = await drawMove(hereFor('owner', 'shadow', 22));
    await until(screen, () => has(screen, 'home-move-old'));
    expect(has(screen, 'home-move-steps')).toBe(false);
    await screen.unmount();
  });
});

describe('Take over on the phone', () => {
  it('takes over control, each room and the energy manager with one button', async () => {
    const moving = hereFor('owner', 'shadow');
    const screen = await drawMove(moving);
    await until(screen, () => has(screen, 'home-move-take-over'));
    await until(screen, () => has(screen, 'home-move-take-control-ready'));
    await press(screen, W.takeOver.take);
    // Every row done, or one needing a look with Take over the rest: what went over stays Home's.
    await until(
      screen,
      () => has(screen, 'home-move-runs') || screen.buttons().some((b) => b.label === W.takeOver.rest),
      15_000,
    );
    expect(moving.fake.migration.migration().takeOver?.control.state).toBe('taken');
    await screen.unmount();
  }, 30_000);

  it('leaves control to the owner: an admin reads why instead of the button', async () => {
    const screen = await drawMove(hereFor('admin', 'shadow'));
    await until(screen, () => has(screen, 'home-move-owner-only'));
    expect(screen.buttons().some((b) => b.label === W.takeOver.take)).toBe(false);
    await screen.unmount();
  });

  it('gives an admin the owner’s line instead of Try again on a room that needs a look', async () => {
    const screen = await drawMove(hereFor('admin', 'taking_over'));
    await until(screen, () => hasPrefix(screen, 'home-move-take-') && has(screen, 'home-move-owner-only'));
    await until(screen, () =>
      HOST_TYPES.some((type) =>
        screen.all(type).some((n) => /^home-move-take-.+-look$/.test(String(n.props.testID))),
      ),
    );
    expect(screen.buttons().some((b) => b.label.startsWith(W.tryAgain))).toBe(false);
    expect(screen.buttons().some((b) => b.label === W.takeOver.take)).toBe(false);
    await screen.unmount();
  });

  it('takes a room handed back over again with Take over the rest', async () => {
    const moving = hereFor('owner', 'done');
    const screen = await drawMove(moving);
    await until(screen, () => screen.buttons().some((b) => b.label.startsWith(`${W.takeOver.handBack}: `)));
    await press(screen, (l) => l.startsWith(`${W.takeOver.handBack}: `));
    await until(screen, () => has(screen, 'home-move-rest'));
    expect(screen.texts()).toContain(W.takeOver.notHomes(1));
    await press(screen, W.takeOver.rest);
    // It goes over again, and Home runs it all once more.
    await until(screen, () => has(screen, 'home-move-runs') && !has(screen, 'home-move-rest'), 10_000);
    expect(moving.fake.migration.migration().takeOver?.rooms.state).toBe('taken');
    await screen.unmount();
  }, 30_000);

  it('gives an admin who handed a room back the owner’s line, not Take over the rest', async () => {
    const screen = await drawMove(hereFor('admin', 'done'));
    await until(screen, () => screen.buttons().some((b) => b.label.startsWith(`${W.takeOver.handBack}: `)));
    await press(screen, (l) => l.startsWith(`${W.takeOver.handBack}: `));
    await until(screen, () => has(screen, 'home-move-rest'));
    expect(has(screen, 'home-move-owner-only')).toBe(true);
    expect(screen.buttons().some((b) => b.label === W.takeOver.rest)).toBe(false);
    await screen.unmount();
  }, 30_000);

  it('hands a room back, then hands everything back after asking once', async () => {
    const moving = hereFor('owner', 'done');
    const screen = await drawMove(moving);
    await until(screen, () => has(screen, 'home-move-runs'));
    await until(screen, () => screen.buttons().some((b) => b.label.startsWith(`${W.takeOver.handBack}: `)));
    await press(screen, (l) => l.startsWith(`${W.takeOver.handBack}: `));
    await until(
      screen,
      () => hasPrefix(screen, 'home-move-take-') && screen.texts().includes(W.takeOver.handedBack),
    );
    await press(screen, W.takeOver.everything);
    await until(screen, () => has(screen, 'home-move-hand-back-sheet'));
    expect(screen.texts()).toContain(W.handBack.title);
    await press(screen, (l) => l.endsWith(`: ${W.handBack.title}`));
    // Home only reads again: Take over, step 3, with its button.
    await until(screen, () => has(screen, 'home-move-take-over'), 10_000);
    expect(moving.fake.migration.migration().state).toBe('shadow');
    await until(screen, () => screen.buttons().some((b) => b.label === W.takeOver.take));
    await screen.unmount();
  }, 30_000);
});

describe('What still needs Home Assistant on the phone', () => {
  it('opens the same dependency checks and filters by a shared group on the phone', async () => {
    const screen = await drawMove(hereFor('admin', 'done'), { status: true });
    try {
      await until(screen, () => has(screen, 'home-move-reach-devices'));
      await press(screen, migrationReadinessWords('en').open);
      await until(screen, () => has(screen, 'home-ledger-reliance'));
      await press(screen, `${LW.groups.show}, Front door`);
      expect(screen.buttons().some((b) => b.label.startsWith('Porch light on arrival,'))).toBe(true);
      expect(screen.buttons().some((b) => b.label.startsWith('Garden watering'))).toBe(false);
      await press(screen, LW.filters.all);
      await press(screen, LW.sections.tasks);
      await until(screen, () => hasPrefix(screen, 'home-ledger-task-'));
      expect(screen.texts().some((t) => t.includes(migrationReadinessWords('en').byKind.protection))).toBe(
        true,
      );
    } finally {
      await screen.unmount();
    }
  });

  it('lists what Home Assistant still runs and what only it reaches; Start over asks once, then Connect', async () => {
    const moving = hereFor('owner', 'done');
    const screen = await drawMove(moving, { status: true });
    await until(screen, () => has(screen, 'home-move-status'));
    await until(screen, () => has(screen, 'home-move-still-runs'));
    await until(screen, () => has(screen, 'home-move-reach'));
    await press(screen, W.still.startOver);
    await until(screen, () => has(screen, 'home-move-start-over-sheet'));
    // The check unlocks Start over.
    await until(screen, () => has(screen, 'home-move-start-over-sure'));
    const submit = (l: string) => l.startsWith(`${W.startOver.submit}: `);
    expect(screen.buttons().find((b) => submit(b.label))?.disabled).toBe(true);
    await tap(screen, 'home-move-start-over-sure');
    await press(screen, submit);
    await until(screen, () => has(screen, 'home-move-connect-manual'), 10_000);
    await tap(screen, 'home-move-from-whombats');
    // Start over keeps the Home Assistant: going on with it takes the move to Bring in on the Home box too.
    expect(moving.fake.migration.migration()).toMatchObject({
      state: 'not_started',
      homeAssistant: { url: expect.any(String) },
    });
    await until(screen, () => has(screen, 'home-move-ha-works'));
    await press(screen, W.continue);
    await until(screen, () => has(screen, 'home-move-bring-in'));
    expect(moving.fake.migration.migration()).toMatchObject({ state: 'setting_up', step: 'bring_in' });
    await screen.unmount();
  }, 20_000);

  async function startAiAndPoll(screen: Drawn) {
    await until(screen, () => has(screen, 'home-move-ai-offer'));
    expect(screen.texts()).toContain(W.still.ai);
    await press(screen, W.start);
    await until(screen, () => has(screen, 'home-move-ai-working'));
    // The made-up run finishes first. Only the screen's next poll can reveal its answer.
    await advancePhoneClock(5_000);
  }

  it('offers Home’s AI where it is set up, and shows what it suggests once it is done', async () => {
    const screen = await drawMove(hereFor('owner', 'done'), { status: true });
    await startAiAndPoll(screen);
    await until(screen, () => has(screen, 'home-move-ai-head') || has(screen, 'home-move-ai-none'));
    await screen.unmount();
  }, 20_000);

  it('counts and accepts only the suggestions it shows, after saying it couldn’t read them', async () => {
    const moving = hereFor('owner', 'done', undefined, 1);
    const real = moving.here.app;
    const decided: unknown[] = [];
    let unread = 1;
    // The first read of the suggestions fails; the made-up run also makes rules for automations the page doesn't list.
    moving.here.app = {
      ...real,
      call: ((call: string, input: unknown) => {
        if (call === 'move.ai.proposals' && unread-- > 0)
          return Promise.reject(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }));
        if (call === 'move.ai.decide') decided.push(input);
        return real.call(call as never, input as never);
      }) as typeof real.call,
    };
    const screen = await drawMove(moving, { status: true });
    await startAiAndPoll(screen);
    await until(screen, () => has(screen, 'home-move-ai-unread'));
    expect(screen.texts()).toContain(W.ai.unread);
    expect(has(screen, 'home-move-ai-none')).toBe(false);
    await press(screen, W.tryAgain);
    await until(screen, () => has(screen, 'home-move-ai-head'));
    // Only the answer to Home's guess shows: the rules for automations not listed aren't counted or accepted.
    expect(screen.texts()).toContain('1 suggestion · nothing changes until you accept');
    await press(screen, 'Accept all safe ones (1)');
    await until(screen, () => decided.length > 0);
    expect(decided[0]).toEqual({ accept: [expect.any(String)], decline: [] });
    const left = (await real.call('move.ai.proposals', {})) as { items: { kind: string; state: string }[] };
    expect(left.items.filter((p) => p.kind === 'rule').every((p) => p.state === 'proposed')).toBe(true);
    await screen.unmount();
  }, 30_000);

  it('says when it couldn’t read what only Home Assistant reaches, with Try again', async () => {
    const moving = hereFor('owner', 'done');
    const real = moving.here.app;
    let unread = 1;
    moving.here.app = {
      ...real,
      call: ((call: string, input: unknown) => {
        // The count reads every page from the first; when it was brought in reads one row.
        if (call === 'migration.status' && !(input as { limit?: number }).limit && unread-- > 0)
          return Promise.reject(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }));
        return real.call(call as never, input as never);
      }) as typeof real.call,
    };
    const screen = await drawMove(moving, { status: true });
    await until(screen, () => has(screen, 'home-move-reach-unread'));
    expect(screen.texts()).toContain(W.still.reachUnread);
    await press(screen, W.tryAgain);
    await until(screen, () => has(screen, 'home-move-reach-devices'));
    expect(has(screen, 'home-move-reach-unread')).toBe(false);
    await screen.unmount();
  });

  it('puts the automations, the entries and the maintenance jobs in tabs beside what still needs Home Assistant', async () => {
    const screen = await drawMove(hereFor('owner', 'done'), { status: true });
    await until(screen, () => has(screen, 'home-move-status-views'));
    expect(byId(screen, 'home-move-status-views')?.props.accessibilityRole).toBe('tablist');
    expect(viewTabs(screen).map((n) => n.props.accessibilityLabel)).toEqual([
      LW.views.things,
      LW.views.automations,
      EW.view,
      RW.view,
    ]);
    expect(chosenTab(screen)).toBe(LW.views.things);
    await until(screen, () => has(screen, 'home-move-still-runs'));

    await openTab(screen, LW.views.automations);
    expect(chosenTab(screen)).toBe(LW.views.automations);
    await until(screen, () => has(screen, 'home-ledger-summary'));
    expect(has(screen, 'home-move-still-runs')).toBe(false);
    expect(has(screen, 'home-move-reach')).toBe(false);
    // Bring in again and Start over are the page's, on every tab.
    expect(screen.buttons().some((b) => b.label === W.still.again)).toBe(true);
    expect(screen.buttons().some((b) => b.label === W.still.startOver)).toBe(true);

    await openTab(screen, EW.view);
    await until(screen, () => has(screen, 'home-entities-summary'));
    expect(has(screen, 'home-ledger-summary')).toBe(false);

    await openTab(screen, RW.view);
    await until(screen, () => hasPrefix(screen, 'home-maintenance-review-'));
    expect(has(screen, 'home-entities-summary')).toBe(false);

    await openTab(screen, LW.views.things);
    await until(screen, () => has(screen, 'home-move-still-runs'));
    expect(hasPrefix(screen, 'home-maintenance-')).toBe(false);
    await screen.unmount();
  }, 30_000);

  it('opens Bring in from an automation that needs it, and the routines for one to check', async () => {
    const moving = hereFor('owner', 'done');
    const screen = await drawMove(moving, { status: true });
    await until(screen, () => has(screen, 'home-move-status-views'));
    await openTab(screen, LW.views.automations);
    await until(screen, () => screen.buttons().some((b) => b.label.startsWith('Porch light on arrival,')));
    nav.navigate.mockClear();
    await press(screen, (l) => l.startsWith('Porch light on arrival,'));
    await press(screen, `${LW.next.check_rule}: Porch light on arrival`);
    expect(nav.navigate).toHaveBeenCalledWith('HomeBox', { box: moving.here.box, tab: 'automations' });
    await until(screen, () => screen.buttons().some((b) => b.label.startsWith('Garden watering (summer),')));
    await press(screen, (l) => l.startsWith('Garden watering (summer),'));
    await press(screen, `${LW.next.bring_in_again}: Garden watering (summer)`);
    await until(screen, () => has(screen, 'home-move-bring-in'));
    await screen.unmount();
  }, 30_000);

  it('gives an admin the tabs too, the automations only to read', async () => {
    const screen = await drawMove(hereFor('admin', 'done'), { status: true });
    await until(screen, () => viewTabs(screen).length === 4);
    await openTab(screen, LW.views.automations);
    await until(screen, () => has(screen, 'home-ledger-checked'));
    expect(screen.texts().join(' | ')).toContain(LW.access.admin);
    await screen.unmount();
  }, 20_000);

  it('shows an older Home box only what still needs Home Assistant, and asks it nothing more', async () => {
    const moving = hereFor('owner', 'done', 23);
    const asked = recordCalls(moving);
    const screen = await drawMove(moving, { status: true });
    await until(screen, () => has(screen, 'home-move-still-runs'));
    await until(screen, () => has(screen, 'home-move-reach'));
    expect(has(screen, 'home-move-status-views')).toBe(false);
    expect(viewTabs(screen)).toHaveLength(0);
    // The page did ask the box what still needs Home Assistant; only the newer parts weren't asked.
    expect(asked).toContain('migration.status');
    expect(asked.filter((c) => /^migration\.(ledger|entities|maintenance)/.test(c))).toEqual([]);
    await screen.unmount();
  }, 20_000);

  it('opens on what still needs Home Assistant again when another Home shows', async () => {
    const first = hereFor('owner', 'done');
    const other = hereFor('owner', 'done');
    const page = (moving: ReturnType<typeof hereFor>, box: string) => (
      <QueryClientProvider client={clients.get(box) ?? makeHomeBoxQueryClient()}>
        <HomeDeviceContext.Provider value={moving.device}>
          <HomeBoxHereProvider value={{ ...moving.here, box }}>
            {inWhombat(<Moving start={{ status: true }} />)}
          </HomeBoxHereProvider>
        </HomeDeviceContext.Provider>
      </QueryClientProvider>
    );
    // Each Home keeps its own answers, as each Home's scope does in the app.
    const clients = new Map([
      ['home-one', makeHomeBoxQueryClient()],
      ['home-two', makeHomeBoxQueryClient()],
    ]);
    const screen = await renderOnPhone(page(first, 'home-one'), { inner: createFixtureFetch() });
    await until(screen, () => viewTabs(screen).length === 4);
    await openTab(screen, RW.view);
    await until(screen, () => hasPrefix(screen, 'home-maintenance-review-'));
    await screen.rerender(page(other, 'home-two'));
    await until(screen, () => chosenTab(screen) === LW.views.things);
    await until(screen, () => has(screen, 'home-move-still-runs'));
    expect(hasPrefix(screen, 'home-maintenance-')).toBe(false);
    await screen.unmount();
  }, 30_000);

  it('gives an admin no Start over', async () => {
    const screen = await drawMove(hereFor('admin', 'done'), { status: true });
    await until(screen, () => has(screen, 'home-move-status'));
    expect(screen.buttons().some((b) => b.label === W.still.again)).toBe(true);
    expect(screen.buttons().some((b) => b.label === W.still.startOver)).toBe(false);
    await screen.unmount();
  });
});

describe('Rooms and Settings on the phone', () => {
  async function drawCard(as: FakeHomePerson, migration: FakeMigrationScenario) {
    const { here, device } = hereFor(as, migration);
    const overview = (await here.api.call('overview', {})) as HomeOverview;
    return renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        {inWhombat(<HomeMoveCard here={here} overview={overview} />)}
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
  }

  it('says on Rooms that Home only reads, with Go on for an owner', async () => {
    const screen = await drawCard('owner', 'shadow');
    await until(screen, () => has(screen, 'home-move-card-reads'));
    expect(screen.texts()).toContain(W.card.reads);
    nav.navigate.mockClear();
    await press(screen, (l) => l.startsWith(`${W.goOn}: `));
    expect(nav.navigate).toHaveBeenCalledWith(
      'HomeBoxMigrate',
      expect.objectContaining({ box: expect.any(String) }),
    );
    await screen.unmount();
  });

  it('gives a member the card without its button', async () => {
    const screen = await drawCard('member', 'shadow');
    await until(screen, () => has(screen, 'home-move-card-reads'));
    expect(screen.buttons()).toHaveLength(0);
    await screen.unmount();
  });

  it('closes the card after Take over on this phone', async () => {
    const screen = await drawCard('owner', 'done');
    await until(screen, () => has(screen, 'home-move-card-done'));
    // Its close shows once the move's own end has loaded, so it stays closed.
    await until(screen, () => has(screen, 'home-move-card-close'));
    await tap(screen, 'home-move-card-close');
    await until(screen, () => !has(screen, 'home-move-card-done'));
    await screen.unmount();
  });

  it('shows where the move stands in Settings, one row, and a member none', async () => {
    for (const as of ['owner', 'admin'] as const) {
      const { here, device } = hereFor(as, 'shadow');
      const screen = await renderOnPhone(
        <HomeDeviceContext.Provider value={device}>
          <HomeBoxHereProvider value={here}>
            {inWhombat(<HomeBoxSettingsPage section="connections" />)}
          </HomeBoxHereProvider>
        </HomeDeviceContext.Provider>,
        { inner: createFixtureFetch() },
      );
      await until(screen, () => has(screen, 'home-move-row-shadow'));
      expect(screen.texts()).toContain(W.settings.title);
      expect(screen.texts()).toContain(W.settings.brought);
      nav.navigate.mockClear();
      await press(screen, `${W.open}: ${W.settings.title}`);
      expect(nav.navigate).toHaveBeenCalledWith('HomeBoxMigrate', expect.objectContaining({ box: here.box }));
      await screen.unmount();
    }
    const { here, device } = hereFor('member', 'shadow');
    const member = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxHereProvider value={here}>
          {inWhombat(<HomeBoxSettingsPage section="connections" />)}
        </HomeBoxHereProvider>
      </HomeDeviceContext.Provider>,
      { inner: createFixtureFetch() },
    );
    // Its page has drawn (Updates' part reads the Home box), without the move's row.
    await until(member, () => member.texts().length > 3);
    expect(member.texts()).not.toContain(W.settings.title);
    await member.unmount();
  });
});
