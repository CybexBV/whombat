/**
 * The owner's Control handover on the phone (docs/design-handoff/home-handover/), drawn over the made-up rehearsal's
 * stories: the entry is the owner's and only where the app has a rehearsal, the proposal compares and offers no
 * handback, a paused group goes back only through a recheck, a review that says it is a simulation and the separate
 * check of its result, an unresolved recheck stays paused, an out-of-date review sends nothing, ended access clears the
 * page, and the room's line is everyone's and never reads the owner's report. Words come from the catalog, so these
 * check facts (names, buttons, what was sent), not sentences.
 */

import {
  type HomeAppApi,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeHandoverWords,
  homeHouseholdWords,
  homePowers,
  homeRoomWords,
  homeSessionApi,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import {
  createFakeHandover,
  createFakeHomeApp,
  type FakeHandoverScenario,
  type FakeHomeApp,
  type FakeHomePerson,
} from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeDevice, HomeDeviceContext } from '../../homeBoxApp/device';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { memoryHomeIdentityStore } from '../../homeBoxApp/stores';
import { renderOnPhone } from '../../test/render';
import { HomeRoomScreen } from './HomeRoomScreen';
import { HouseholdHandoverPage } from './HouseholdHandover';
import { HouseholdSettingsPart } from './HouseholdSettings';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The move's Home Assistant mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
// The page's frame (its back row, the Places button and the room at the bottom) is every page's; drawn plainly here.
vi.mock('../../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Text: T } = await import('react-native');
  return {
    BackBar: ({ label }: { label: string }) => createElement(T, null, label),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// The place states draw the agent's figure, which a test can't load; plain stand-ins with the same words.
vi.mock('../../ui/place', async () => {
  const { createElement } = await import('react');
  const { Text: T } = await import('react-native');
  return { PlaceState: ({ title }: { title: string }) => createElement(T, null, title) };
});
vi.mock('./HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('./TabsFade', () => ({ TabsFade: () => null, TABS_FADE: 22 }));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const H = homeHandoverWords('en');
const HH = homeHouseholdWords('en');
const ROOM = homeRoomWords('en');
const NOW = Date.parse('2026-12-12T21:01:30Z');
const GROUPS = [H.group.lights, H.group.blinds, H.group.energyClimate];
const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/**
 * The made-up Home box as its pages see it, with the phone's demo world around it: `handover` the rehearsal's story
 * (null: the app has none), `elsewhere` hands it for another Home box.
 */
function world(
  options: { handover?: FakeHandoverScenario | null; as?: FakeHomePerson; elsewhere?: boolean } = {},
) {
  const as = options.as ?? 'owner';
  const fake = createFakeHomeApp({ as, household: 'ready', room: 'ready', now: () => new Date(NOW) });
  // Every made-up Home box has the same key: another one is only its key here.
  const other = options.elsewhere ? ({ box: 'hb_elsewhere' } as unknown as FakeHomeApp) : fake;
  const handover =
    options.handover === null
      ? null
      : createFakeHandover({ scenario: options.handover ?? 'ready', owner: as === 'owner' });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app: HomeAppApi = homeAppApi(() => fake.connection.session());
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
    demo: { app: other, whombat: { device: 'demo-whombat', name: 'Home Whombat' }, handover },
  };
  return { here, device, handover };
}

async function draw(w: ReturnType<typeof world>, page: ReactNode) {
  const screen = await renderOnPhone(
    <HomeDeviceContext.Provider value={w.device}>
      <HomeBoxHereProvider value={w.here}>
        <BurrowProvider
          slug={FIXTURE_BURROW}
          mode="fixtures"
          clock={() => new Date()}
          renderState={() => null}
        >
          {page}
        </BurrowProvider>
      </HomeBoxHereProvider>
    </HomeDeviceContext.Provider>,
    { inner: createFixtureFetch() },
  );
  const until = async (check: () => boolean, ms = 4000) => {
    for (let waited = 0; waited < ms && !check(); waited += 25)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
    expect(check()).toBe(true);
  };
  const buttonNodes = () => screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'button');
  const labels = () => buttonNodes().map((n) => String(n.props.accessibilityLabel));
  const button = (label: string) => buttonNodes().find((n) => n.props.accessibilityLabel === label);
  const press = async (node: ReactTestInstance | undefined) => {
    expect(node).toBeDefined();
    await act(async () => {
      node?.props.onPress?.({});
    });
  };
  const pressButton = (label: string) => press(button(label));
  const modal = () => screen.all('Modal')[0];
  /** The open sheet's own buttons, in order (not its backdrop). */
  const sheetButtons = () => {
    const panel = modal()?.find((n) => n.props.accessibilityViewIsModal === true);
    return (
      panel
        ?.findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityRole === 'button')
        .map((n) => String(n.props.accessibilityLabel)) ?? []
    );
  };
  const pressInSheet = (label: string) =>
    press(
      modal()
        ?.find((n) => n.props.accessibilityViewIsModal === true)
        .findAll((n) => String(n.type) === 'Pressable' && n.props.accessibilityLabel === label)[0],
    );
  const picked = () => GROUPS.filter((g) => button(g)?.props.accessibilityState?.selected === true);
  return {
    screen,
    until,
    labels,
    button,
    press,
    pressButton,
    modal,
    sheetButtons,
    pressInSheet,
    picked,
    texts: () => screen.texts(),
  };
}

async function drawPage(w: ReturnType<typeof world>) {
  return draw(w, <HouseholdHandoverPage box={w.here.box} />);
}

describe('Control handover in Settings', () => {
  async function drawSettings(w: ReturnType<typeof world>) {
    const onHandover = vi.fn();
    const drawn = await draw(
      w,
      <HouseholdSettingsPart here={w.here} onDevices={() => {}} onHandover={onHandover} />,
    );
    await drawn.until(() => drawn.texts().includes(HH.settings.thisDevice));
    return { ...drawn, onHandover };
  }

  it('is an owner tool, only where the app was handed a rehearsal for this Home box', async () => {
    const owner = await drawSettings(world());
    expect(owner.texts()).toContain(H.ownerTools);
    await owner.pressButton(`${H.title}, ${H.entryDetail}`);
    expect(owner.onHandover).toHaveBeenCalledTimes(1);
    await owner.screen.unmount();

    for (const w of [
      world({ as: 'admin' }),
      world({ as: 'member' }),
      world({ handover: null }),
      world({ elsewhere: true }),
    ]) {
      const settings = await drawSettings(w);
      expect(settings.texts()).not.toContain(H.ownerTools);
      expect(settings.labels()).not.toContain(`${H.title}, ${H.entryDetail}`);
      await settings.screen.unmount();
    }
  });
});

describe('Control handover on the phone', () => {
  it('opened by anyone but the owner, or without a rehearsal, reads nothing and says why', async () => {
    for (const as of ['admin', 'member'] as const) {
      const w = world({ handover: 'interrupted', as });
      const page = await drawPage(w);
      await page.until(() => page.texts().includes(H.state.notAvailable));
      expect(page.texts()).not.toContain(H.simulation);
      expect(w.handover?.reads).toBe(0);
      await page.screen.unmount();
    }
    const none = await drawPage(world({ handover: null }));
    await none.until(() => none.texts().includes(H.state.unsupported));
    expect(none.texts()).toContain(H.state.unsupportedTitle);
    expect(none.texts()).not.toContain(H.simulation);
  });

  it('compares the proposal per group, offers no handback and no real transfer', async () => {
    const w = world();
    const page = await drawPage(w);
    await page.until(() => page.picked().length === 1);
    expect(page.texts()).toEqual(expect.arrayContaining([H.simulation, H.title, H.lock.title]));
    expect(page.picked()).toEqual([H.group.lights]);
    expect(GROUPS.every((g) => page.button(g) !== undefined)).toBe(true);
    // Lights: one lamp, two differences in the compared week.
    expect(page.texts()).toEqual(
      expect.arrayContaining([H.status.inControl, H.compare.count(2, { days: 7 }), 'Reading lamp']),
    );
    expect(page.labels()).toContain(H.act.pause);
    expect(page.labels()).not.toContain(H.act.review);
    expect(page.labels()).not.toContain(H.act.result);
    expect(page.labels().some((l) => /transfer/i.test(l))).toBe(false);

    await page.pressButton(H.group.energyClimate);
    expect(page.picked()).toEqual([H.group.energyClimate]);
    expect(page.texts()).toEqual(
      expect.arrayContaining([H.compare.count(5, { days: 7 }), 'Car charger', 'Ventilation', 'Floor valve']),
    );
    // Looking sends nothing.
    expect(w.handover?.steps).toEqual([]);
    await page.screen.unmount();
  });

  it('takes a paused group back only through a recheck, a simulated review and the separate check of its result', async () => {
    const w = world({ handover: 'interrupted' });
    const spoken = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(H.act.check));
    expect(page.texts()).toEqual(expect.arrayContaining([H.status.onHold, H.status.bothPaused, H.physical]));
    expect(page.labels()).not.toContain(H.act.review);
    expect(spoken).toHaveBeenCalledWith(`${H.group.lights} · ${H.controller.paused}`);

    await page.pressButton(H.act.check);
    await page.until(() => page.labels().includes(H.act.review));
    expect(page.texts()).toContain(H.status.ready);

    // The review says it is a simulation and which routine would restart; Back closes it without acting.
    await page.pressButton(H.act.review);
    await page.until(() => page.modal() !== undefined);
    expect(page.sheetButtons()).toEqual([H.act.cancel, H.act.simulate]);
    expect(page.texts()).toEqual(
      expect.arrayContaining([
        fill(H.ask.title, { group: H.group.lights }),
        H.simulation,
        'Home Assistant · Motion',
        H.ask.only,
      ]),
    );
    await act(async () => {
      page.modal()?.props.onRequestClose?.();
    });
    expect(page.modal()).toBeUndefined();

    // Cancel keeps it paused, and nothing was asked of the rehearsal but the recheck.
    await page.pressButton(H.act.review);
    await page.until(() => page.modal() !== undefined);
    await page.pressInSheet(H.act.cancel);
    expect(page.modal()).toBeUndefined();
    expect(page.texts()).toContain(H.status.bothPaused);
    expect(w.handover?.steps.map((s) => s.step)).toEqual(['check']);

    // Confirmed: it waits for the separate check, and offers only that.
    await page.pressButton(H.act.review);
    await page.until(() => page.modal() !== undefined);
    await page.pressInSheet(H.act.simulate);
    await page.until(() => page.texts().includes(H.status.waiting));
    expect(page.modal()).toBeUndefined();
    expect(page.texts()).toContain(H.status.unconfirmed);
    expect(page.labels()).toContain(H.act.result);
    expect(page.labels().filter((l) => [H.act.check, H.act.review, H.act.pause].includes(l))).toEqual([]);

    await page.pressButton(H.act.result);
    await page.until(() => page.texts().includes(H.status.confirmed));
    expect(page.texts()).toContain(H.equipment.restored);
    expect(w.handover?.steps.map((s) => s.step)).toEqual(['check', 'handback', 'verify']);
    spoken.mockRestore();
    await page.screen.unmount();
  });

  it('stays paused when the recheck finds the same problem, and never offers a handback', async () => {
    const w = world({ handover: 'outside' });
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(H.act.check));
    for (const _ of [1, 2]) {
      await page.pressButton(H.act.check);
      await page.until(() => page.texts().includes(H.said.stillPaused));
      expect(page.texts()).toContain(H.status.bothPaused);
      expect(page.labels()).not.toContain(H.act.review);
    }
    expect(w.handover?.steps.map((s) => s.step)).toEqual(['check', 'check']);
    await page.screen.unmount();
  });

  it('refuses an out-of-date review: the sheet closes, it says so, and the group stays paused', async () => {
    const w = world({ handover: 'stale' });
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(H.act.check));
    await page.pressButton(H.act.check);
    await page.until(() => page.labels().includes(H.act.review));
    await page.pressButton(H.act.review);
    await page.until(() => page.modal() !== undefined);
    await page.pressInSheet(H.act.simulate);
    await page.until(() => page.texts().includes(H.said.outOfDate));
    expect(page.modal()).toBeUndefined();
    expect(page.texts()).toContain(H.status.bothPaused);
    expect(page.labels()).not.toContain(H.act.review);
    expect(page.texts()).not.toContain(H.status.waiting);
    await page.screen.unmount();
  });

  it('clears everything when Home ends the owner’s access at the handback', async () => {
    const w = world({ handover: 'revoking' });
    const page = await drawPage(w);
    await page.until(() => page.labels().includes(H.act.check));
    await page.pressButton(H.act.check);
    await page.until(() => page.labels().includes(H.act.review));
    await page.pressButton(H.act.review);
    await page.until(() => page.modal() !== undefined);
    await page.pressInSheet(H.act.simulate);
    await page.until(() => page.texts().includes(H.state.lost));
    expect(page.modal()).toBeUndefined();
    expect(GROUPS.some((g) => page.button(g) !== undefined)).toBe(false);
    expect(page.texts()).not.toContain('Reading lamp');
    expect(page.texts()).not.toContain(H.status.bothPaused);
    await page.screen.unmount();
  });

  it('offers Try again when the rehearsal doesn’t answer, and reads once', async () => {
    const w = world({ handover: 'error' });
    const page = await drawPage(w);
    await page.until(() => page.texts().includes(H.state.error));
    expect(GROUPS.some((g) => page.button(g) !== undefined)).toBe(false);
    await page.pressButton(H.act.retry);
    await page.until(() => page.picked().length === 1);
    expect(w.handover?.reads).toBe(2);
    expect(page.texts()).not.toContain(H.state.error);
    await page.screen.unmount();
  });

  it('hands groups back in reverse order while Home runs all three', async () => {
    const w = world({ handover: 'active' });
    const page = await drawPage(w);
    await page.until(() => page.picked().length === 1);
    expect(page.picked()).toEqual([H.group.energyClimate]);
    expect(page.labels()).toEqual(expect.arrayContaining([H.act.review, H.act.pause]));

    await page.pressButton(H.group.lights);
    expect(page.picked()).toEqual([H.group.lights]);
    expect(page.labels()).not.toContain(H.act.review);
    expect(page.texts()).toContain(fill(H.status.first, { group: H.group.energyClimate }));
    await page.screen.unmount();
  });
});

describe('the room’s line', () => {
  async function drawRoom(w: ReturnType<typeof world>) {
    const navigation = { canGoBack: () => true, goBack: vi.fn(), navigate: vi.fn(), push: vi.fn() };
    return draw(
      w,
      <HomeRoomScreen
        navigation={navigation as unknown as ComponentProps<typeof HomeRoomScreen>['navigation']}
        route={{ key: 'room', name: 'HomeRoom', params: { room: 'living-room' } }}
      />,
    );
  }

  it('tells a resident the light routines are paused and what still works; checking never reads the owner’s report', async () => {
    const w = world({ handover: 'interrupted', as: 'member' });
    const spoken = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const room = await drawRoom(w);
    await room.until(() => room.texts().includes(H.room.paused));
    expect(room.texts()).toEqual(expect.arrayContaining(['Reading lamp', H.physical]));
    const check = `${H.act.check} · Reading lamp`;
    await room.pressButton(check);
    await room.until(() => room.texts().includes(H.room.checked));
    expect(spoken).toHaveBeenCalledWith(H.room.checked);
    expect(room.texts()).toContain(H.room.paused);
    expect(w.handover?.reads).toBe(0);
    expect(w.handover?.steps).toEqual([]);
    spoken.mockRestore();
    await room.screen.unmount();
  });

  it('adds nothing while the routines run as usual', async () => {
    const w = world({ handover: 'ready', as: 'member' });
    const room = await drawRoom(w);
    await room.until(() => room.texts().includes(ROOM.lights) && (w.handover?.roomReads ?? 0) > 0);
    expect(room.texts()).not.toContain(H.room.paused);
    expect(room.texts()).not.toContain(H.room.unknown);
    expect(room.texts()).not.toContain(H.physical);
    await room.screen.unmount();
  });
});
