/**
 * Home's long pages in a home with 53 rooms and 255 devices, over the made-up home with its answers made bigger:
 * floors fold and stay as this browser left them, rooms without devices are one line for who may manage them, the
 * rooms come before the rest, Devices has no comparison while nothing is compared, Energy says what no thermostat said
 * once, and the wall shows what is on first.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type DevicesList, homeBoxWords } from '@whombat/client/home-box';
import { type HomeOverview, homeBigHomeWords, homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it } from 'vitest';
import { type fixtureHomeBoxHub, HOME_HOUSEHOLD_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const B = homeBigHomeWords('en');
const T = homeBoxWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const FOLDS = `whombat:home:floors:${FAKE_HOME_BOX.key}`;
const API = 'whombat:fixture-home-api';

type Answers = Record<string, (answer: unknown, input: Record<string, unknown>) => unknown>;

/** Opens a page of the made-up home with some of its answers changed. */
function open(path: string, answers: Answers, as: 'owner' | 'member' = 'owner', minor?: string) {
  localStorage.setItem(HOME_HOUSEHOLD_FIXTURE_KEY, 'ready');
  if (minor) localStorage.setItem(API, minor);
  const services = fixtureServices({ homeBoxes: as });
  const { session } = (services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app;
  const call = session.call.bind(session);
  session.call = (async (name: string, input: unknown) => {
    const answer = await call(name as never, input as never);
    return answers[name]?.(answer, (input ?? {}) as Record<string, unknown>) ?? answer;
  }) as typeof session.call;
  return renderApp(`${BASE}${path}`, services);
}

/** 53 rooms: 20 on the ground floor (two without devices), 30 upstairs with three lights on, 3 empty ones in the shed. */
const overview = (answer: unknown): HomeOverview => {
  const now = answer as HomeOverview;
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
};

const floor = (id: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-home-floor="${id}"]`);
    if (!found) throw new Error(`no floor ${id} yet`);
    return found;
  });
const heading = (section: HTMLElement) => within(section).getAllByRole('button')[0] as HTMLElement;
const roomsIn = (section: HTMLElement) => within(section).queryAllByRole('link').length;

afterEach(() => {
  for (const key of [HOME_HOUSEHOLD_FIXTURE_KEY, API, FOLDS]) localStorage.removeItem(key);
});

describe('Rooms in a big home', () => {
  it('opens the first floor only, folds and opens by the heading, and remembers it in this browser', async () => {
    const user = userEvent.setup();
    const first = open('/rooms', { overview });
    const ground = await floor('ground');
    const up = await floor('up');
    expect(roomsIn(ground)).toBe(18);
    expect(roomsIn(up)).toBe(0);
    // The heading says what is inside, and All off stays there while it is folded.
    expect(heading(up).getAttribute('aria-expanded')).toBe('false');
    expect(heading(up).textContent).toContain('30');
    expect(heading(up).textContent).toContain(B.floors.lightsOn(3));
    expect(up.querySelector('[data-home-lights-off]')).toBeTruthy();

    await user.click(heading(up));
    expect(heading(up).getAttribute('aria-expanded')).toBe('true');
    expect(roomsIn(up)).toBe(30);
    heading(ground).focus();
    await user.keyboard('{Enter}');
    expect(roomsIn(ground)).toBe(0);
    expect(JSON.parse(localStorage.getItem(FOLDS) ?? '')).toEqual({ up: true, ground: false });
    first.unmount();

    open('/rooms', { overview });
    expect(roomsIn(await floor('ground'))).toBe(0);
    expect(roomsIn(await floor('up'))).toBe(30);
  });

  it('shows rooms without devices as one line to the owner, who can still open them', async () => {
    const user = userEvent.setup();
    open('/rooms', { overview });
    const shed = await floor('shed');
    expect(roomsIn(shed)).toBe(0);
    const line = within(shed).getByRole('button', { name: B.floors.emptyRooms(3) });
    await user.click(line);
    const links = within(shed).getAllByRole('link');
    expect(links).toHaveLength(3);
    expect(links[0]?.getAttribute('href')).toBe(`${BASE}/rooms/shed-0`);
    // On a floor with other rooms the line closes the floor, after its cards.
    const ground = await floor('ground');
    expect(within(ground).getByRole('button', { name: B.floors.emptyRooms(2) })).toBeTruthy();
  });

  it('shows a member no rooms without devices, and no floor of only those', async () => {
    open('/rooms', { overview }, 'member');
    await floor('ground');
    expect(document.querySelector('[data-home-floor="shed"]')).toBeNull();
    expect(document.querySelector('[data-home-empty-rooms]')).toBeNull();
  });

  it('puts the rooms before favourites and Find devices, and on an older Home keeps today’s order', async () => {
    const before = (a: Element | null, b: Element | null) =>
      !!a && !!b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    const discover = () => document.querySelector('[data-home-rooms-discover]');
    const now = open('/rooms', { overview });
    const up = await floor('up');
    await waitFor(() => expect(discover()).toBeTruthy());
    expect(before(up, discover())).toBe(true);
    now.unmount();

    open('', { overview }, 'owner', '2.12');
    const older = await floor('up');
    await waitFor(() => expect(discover()).toBeTruthy());
    expect(before(discover(), older)).toBe(true);
  });
});

describe('Devices, Energy and the wall in a big home', () => {
  it('has no Home Assistant column and no Differs while nothing is compared', async () => {
    const plain = (answer: unknown): DevicesList => {
      const list = answer as DevicesList;
      return {
        ...list,
        counts: { ...list.counts, differs: 0 },
        rows: list.rows.map((r) => ({ ...r, compare: 'not_compared' })),
      };
    };
    const first = open('/devices', { devices: plain });
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: T.devices.colHa })).toBeNull();
    expect(document.body.textContent).not.toContain(T.compareStates.not_compared);
    const filters = screen.getByRole('group', { name: T.devices.filters });
    expect(within(filters).queryByRole('button', { name: new RegExp(T.devices.differs) })).toBeNull();
    first.unmount();

    open('/devices', {});
    const compared = await screen.findByRole('table');
    expect(within(compared).getByRole('columnheader', { name: T.devices.colHa })).toBeTruthy();
  });

  it('says once how many thermostats haven’t said what they’re set to', async () => {
    type Targets = { targets: { kind: string; target: string; channels: object }[] };
    const targets = (answer: unknown) => {
      const page = answer as Targets;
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
    open('/energy', { targets });
    const line = await waitFor(() => {
      const found = document.querySelector('[data-household-comfort-rest]');
      if (!found) throw new Error('no line yet');
      return found;
    });
    expect(line.textContent).toBe(B.comfort.unsaid(22));
    expect(document.querySelectorAll('[data-household-row^="climate:"]')).toHaveLength(0);
  });

  it('shows the wall’s lights that are on, and folds the rest under one line', async () => {
    const user = userEvent.setup();
    type Shared = { targets: object[]; next: string | null };
    const shared = (answer: unknown, input: Record<string, unknown>) => {
      const all = Array.from({ length: 90 }, (_, i) => ({
        target: `ht_wall${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}aaaaaaaaaa`,
        revision: 1,
        kind: 'light',
        power: i === 10 ? 'on' : i === 20 ? 'unknown' : 'off',
        percent: null,
        basis: i === 20 ? 'unknown' : 'measured',
        result: 'unknown',
        end: null,
        controls: i === 20 ? [] : ['power'],
      }));
      const from = input.after ? 50 : 0;
      return { ...(answer as Shared), targets: all.slice(from, from + 50), next: from ? null : 'second' };
    };
    open('/wall', { 'targets.shared': shared }, 'member');
    const tiles = () => [...document.querySelectorAll('[data-household-tile]')];
    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(tiles()[0]?.getAttribute('data-household-tile')).toBe('Light 11');
    const rest = document.querySelector('[data-household-wall-rest]') as HTMLElement;
    const line = within(rest).getByRole('button');
    expect(line.textContent).toContain(B.wall.lightsOff(88));
    await user.click(line);
    expect(tiles()).toHaveLength(90);
    // A light without a reading says so once.
    const quiet = tiles().find((t) => t.getAttribute('data-household-tile') === 'Light 21');
    expect(quiet?.textContent?.split('No recent reading')).toHaveLength(2);
    // One of the folded lights can still be turned on, after the same question.
    await user.click(within(rest).getByRole('button', { name: /Light 5$/ }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });
});
