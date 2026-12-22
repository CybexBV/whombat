/**
 * Home's long pages on the phone in a home with many rooms and devices, over the made-up Home box with its answers made
 * bigger: floors fold by their heading and stay as this phone left them, rooms without devices are one line for who
 * may manage them, the rooms come before favourites and the rest, Devices says nothing of a comparison while there is
 * none, and Energy says once how many thermostats haven't said what they're set to.
 */
import { homeBoxWords, type Overview } from '@whombat/client/home-box';
import {
  type HomeAppApi,
  homeAppApi,
  homeBigHomeWords,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { type HomeBoxHere, HomeBoxHereProvider } from '../../homeBoxApp/here';
import { memoryStore } from '../../lib/kv';
import { renderOnPhone } from '../../test/render';
import { Text } from '../../theme/Text';
import { DevicesTab } from './DevicesTab';
import { HouseholdEnergyPart } from './HouseholdEnergyCard';
import { forgetHomeKept, homeKeptUnread } from './homeKept';
import type { HouseholdBase } from './householdHere';
import { FloorSection, useFloorFolds } from './RoomsFloors';
import { RoomsTab } from './RoomsTab';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const B = homeBigHomeWords('en');
const W = homeBoxWords('en');
const NOW = Date.parse('2026-12-12T21:01:30Z');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(NOW) };

type Answers = Record<string, (answer: unknown) => unknown>;

function hereFor(as: FakeHomePerson, answers: Answers = {}, minor?: number): HomeBoxHere {
  const fake = createFakeHomeApp({ as, household: 'ready', now: () => new Date(NOW) });
  const entry = fake.entry();
  const opened = fake.connection.state();
  const state =
    minor !== undefined && opened.phase === 'open' ? { ...opened, api: { ...opened.api, minor } } : opened;
  const name = homeBoxName(entry);
  const base = homeAppApi(() => fake.connection.session());
  const app = {
    call: async (call: never, input: never) => {
      const answer = await base.call(call, input);
      return answers[call]?.(answer) ?? answer;
    },
  } as unknown as HomeAppApi;
  return {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: as,
    powers: homePowers(as),
    forget: () => {},
  };
}

async function drawIn(here: HomeBoxHere, page: ReactNode) {
  const screen = await renderOnPhone(
    <HomeBoxHereProvider value={here}>
      <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
        {page}
      </BurrowProvider>
    </HomeBoxHereProvider>,
    { inner: createFixtureFetch() },
  );
  await screen.settle();
  return screen;
}
type Drawn = Awaited<ReturnType<typeof drawIn>>;

async function until(screen: Drawn, check: () => boolean, ms = 5000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error(`still waiting: ${screen.texts().join(' | ')}`);
}

const button = (screen: Drawn, starts: string) => {
  const found = screen.buttons().find((b) => b.label.startsWith(starts));
  if (!found)
    throw new Error(
      `no ${starts}: ${screen
        .buttons()
        .map((b) => b.label)
        .join(' | ')}`,
    );
  return found;
};
const has = (screen: Drawn, starts: string) => screen.buttons().some((b) => b.label.startsWith(starts));

/** 53 rooms: 20 on the ground floor (two without devices), 30 upstairs with three lights on, 3 empty in the shed. */
async function bigOverview(here: HomeBoxHere): Promise<Overview> {
  const now = (await here.app.call('overview', {})) as Overview;
  const floor = (id: string, name: string, count: number, empty: number, on: number) => ({
    id,
    name,
    rooms: Array.from({ length: count }, (_, i) => ({
      id: `${id}-${i}`,
      name: `${name} room ${i + 1}`,
      floor: id,
      outside: false,
      temperature: null,
      facts: i < count - empty ? [{ fact: 'lights' as const, on: i < on ? 1 : 0, of: 1 }] : [],
      devices: i < count - empty ? 5 : 0,
    })),
  });
  return {
    ...now,
    devices: 255,
    floors: [
      floor('ground', 'Ground', 20, 2, 0),
      floor('up', 'Upstairs', 30, 0, 3),
      floor('shed', 'Shed', 3, 3, 0),
    ],
  };
}

const read = (data: Overview) => ({ data, isError: false, refetch: () => undefined });

beforeEach(() => homeKeptUnread());

describe('Rooms in a big home on the phone', () => {
  it('opens the first floor only; a heading says what is inside and opens it, with All off beside it', async () => {
    const here = hereFor('member');
    const go = vi.fn();
    const screen = await drawIn(
      here,
      <RoomsTab
        overview={read(await bigOverview(here))}
        open={go}
        floorEnd={(f) => <Text>{`All off ${f.id}`}</Text>}
        o={o}
      />,
    );
    expect(has(screen, 'Ground room 18')).toBe(true);
    expect(has(screen, 'Upstairs room 1')).toBe(false);
    const up = button(screen, 'Upstairs');
    expect(up.label).toContain('30');
    expect(up.label).toContain(B.floors.lightsOn(3));
    const expanded = () =>
      screen.all('Pressable').find((n) => String(n.props.accessibilityLabel).startsWith('Upstairs,'))?.props
        .accessibilityState;
    expect(expanded()).toMatchObject({ expanded: false });
    expect(screen.texts()).toContain('All off up');
    await up.press();
    expect(expanded()).toMatchObject({ expanded: true });
    await button(screen, 'Upstairs room 30').press();
    expect(go).toHaveBeenCalledWith({ kind: 'room', room: 'up-29' });
    await button(screen, 'Ground,').press();
    expect(has(screen, 'Ground room 1')).toBe(false);
    // A member sees no rooms without devices, and no floor of only those.
    expect(screen.texts()).not.toContain('Shed');
    expect(screen.texts().some((t) => t.includes('without devices'))).toBe(false);
  });

  it('shows the owner rooms without devices as one line that opens them', async () => {
    const here = hereFor('owner');
    const go = vi.fn();
    const screen = await drawIn(here, <RoomsTab overview={read(await bigOverview(here))} open={go} o={o} />);
    expect(screen.texts()).toContain('Shed');
    expect(has(screen, 'Shed room 1')).toBe(false);
    await button(screen, B.floors.emptyRooms(3)).press();
    await button(screen, 'Shed room 2').press();
    expect(go).toHaveBeenCalledWith({ kind: 'room', room: 'shed-1' });
    expect(has(screen, B.floors.emptyRooms(2))).toBe(true);
  });

  it('puts the rooms before favourites, scenes and managing, and an older Home keeps its order', async () => {
    const order = async (minor?: number) => {
      const here = hereFor('owner', {}, minor);
      const screen = await drawIn(
        here,
        <RoomsTab
          overview={read(await bigOverview(here))}
          open={() => {}}
          favourites={<Text>Favourites here</Text>}
          scenes={<Text>Scenes here</Text>}
          manage={<Text>Manage here</Text>}
          o={o}
        />,
      );
      const wanted = ['Favourites here', 'Scenes here', 'Manage here', 'Upstairs'];
      return screen.texts().filter((t) => wanted.includes(t));
    };
    expect(await order()).toEqual(['Upstairs', 'Scenes here', 'Favourites here', 'Manage here']);
    expect(await order(12)).toEqual(['Favourites here', 'Manage here', 'Scenes here', 'Upstairs']);
  });

  it('keeps on this phone which floors are open, per home', async () => {
    const floor = {
      id: 'up',
      name: 'Upstairs',
      count: '30 rooms',
      lights: null,
      hasLights: false,
      folds: true,
      rooms: [],
      empty: null,
    };
    const store = memoryStore();
    function One({ box }: { box: string }) {
      const { folds, set } = useFloorFolds(box, [floor], store);
      return (
        <FloorSection
          floor={{ ...floor, open: folds.get('up') ?? false }}
          onOpen={(open) => set('up', open)}
          openRoom={() => {}}
        >
          <Text>{`${box} rooms`}</Text>
        </FloorSection>
      );
    }
    const first = await renderOnPhone(<One box="linden" />);
    await first.settle();
    expect(first.texts()).not.toContain('linden rooms');
    await first.buttons()[0]?.press();
    expect(first.texts()).toContain('linden rooms');
    await first.unmount();
    // As after a restart of the app: read again from the phone.
    homeKeptUnread();
    const again = await renderOnPhone(<One box="linden" />);
    await again.settle();
    expect(again.texts()).toContain('linden rooms');
    await again.unmount();
    const other = await renderOnPhone(<One box="elsewhere" />);
    await other.settle();
    expect(other.texts()).not.toContain('elsewhere rooms');
    await other.unmount();
    // Forgetting the home takes it along, from the phone too.
    forgetHomeKept('linden', store);
    homeKeptUnread();
    const joined = await renderOnPhone(<One box="linden" />);
    await joined.settle();
    expect(joined.texts()).not.toContain('linden rooms');
  });
});

describe('Devices and Energy in a big home on the phone', () => {
  it('leaves the comparison out of every row while nothing is compared', async () => {
    type List = { counts: object; rows: object[] };
    const devices = (answer: unknown) => {
      const list = answer as List;
      return {
        ...list,
        counts: { ...list.counts, differs: 0 },
        rows: list.rows.map((r) => ({ ...r, compare: 'not_compared' })),
      };
    };
    const said = async (answers: Answers) => {
      const here = hereFor('owner', answers);
      const screen = await drawIn(
        here,
        <DevicesTab api={here.api} valuesInAll={null} open={() => {}} o={o} />,
      );
      await until(screen, () => has(screen, 'Ceiling'));
      return screen.buttons().map((b) => b.label);
    };
    const none = await said({ devices });
    expect(none.some((label) => label.includes(W.compareStates.not_compared))).toBe(false);
    expect(none.some((label) => label.startsWith(`${W.devices.differs},`))).toBe(false);
    const some = await said({});
    expect(some.some((label) => label.includes(W.compareStates.matches))).toBe(true);
    expect(some.some((label) => label.startsWith(`${W.devices.differs},`))).toBe(true);
  });

  it('says once how many thermostats haven’t said what they’re set to', async () => {
    type Page = { targets: { kind: string }[] };
    const targets = (answer: unknown) => {
      const page = answer as Page;
      const one = page.targets.find((t) => t.kind === 'climate');
      return {
        ...page,
        targets: [
          ...page.targets.filter((t) => t.kind !== 'climate'),
          ...Array.from({ length: 22 }, (_, i) => ({
            ...one,
            target: `ht_climate${String.fromCharCode(97 + i)}aaaaaaaa`,
            room: `room-${i}`,
            device: `thermostat-${i}`,
            channels: { setpoint: `thermostat-${i}.set` },
            state: { basis: 'unknown', why: 'missing' },
            unavailable: 'missing',
          })),
        ],
      };
    };
    const here = hereFor('member', { targets });
    const base: HouseholdBase = {
      here: { app: here.app, connection: here.connection, minor: 13 },
      phase: 'open',
      reconnect: () => {},
      o,
      rooms: new Map(),
      pauseShown: false,
      go: () => {},
    };
    const screen = await drawIn(here, <HouseholdEnergyPart base={base} api={here.api} />);
    await until(screen, () => screen.texts().includes(B.comfort.unsaid(22)));
    expect(screen.texts().filter((t) => t.includes('thermostats'))).toHaveLength(1);
  });
});
