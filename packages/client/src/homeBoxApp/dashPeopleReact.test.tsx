// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { HOME_PRESENCE_LOCATION_MINOR } from '@whombat/home-api/v2';
import { PEOPLE } from '@whombat/home-api/v2/examples';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeAppSession, HomeLiveEvent } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { homeAppApi } from './api';
import { type DashPeoplePlace, useDashPeople } from './dashPeopleReact';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './reactBase';

const { mara, teo } = PEOPLE;
const at = '2026-12-21T11:30:00.000Z';
const expiresAt = '2026-12-21T11:45:00.000Z';
const presence = {
  sharing: true,
  location: true,
  people: [
    { ...mara, state: 'unknown', since: null },
    { ...teo, state: 'away', since: at },
  ],
};
const household = {
  status: 'household',
  phones: [
    { ...teo, device: 'Phone', readings: [{ sensor: 'battery_level', percent: 42, fresh: true, at }] },
  ],
  more: 0,
};
const reading = { now: at, locations: [{ person: teo.person, place: 'Station', at, expiresAt }] };
const draft = { recipients: [teo.person], durationMinutes: 15 as const, place: 'Library' };
const mine = {
  now: at,
  locations: [{ person: mara.person, place: 'Library', at, expiresAt, recipients: [teo.person] }],
};

function later() {
  let reply!: (value: unknown) => void;
  const wait = new Promise((resolve) => {
    reply = resolve;
  });
  return { wait, reply };
}

type Answer = (input: Record<string, unknown>) => unknown;
type Props = { place: DashPeoplePlace | null; visible: boolean };

function setup(
  answers: Partial<
    Record<
      | 'presence'
      | 'presence.places'
      | 'presence.photo'
      | 'presence.live'
      | 'presence.location'
      | 'presence.share.set'
      | 'app.sensors',
      Answer
    >
  > = {},
  minor: number | null = HOME_PRESENCE_LOCATION_MINOR,
) {
  const handlers = {
    presence: () => presence,
    'presence.places': () => null,
    'presence.photo': () => null,
    'presence.location': () => reading,
    'presence.live': () => ({ now: at, locations: [], recipients: [] }),
    'app.sensors': () => household,
    'presence.share.set': () => ({ sharing: true, state: 'unknown', since: null }),
    ...answers,
  };
  const call = vi.fn(async (name: keyof typeof handlers, input: Record<string, unknown>) =>
    handlers[name](input),
  );
  const live = new Set<(event: HomeLiveEvent) => void>();
  const open = () =>
    ({
      state: () => ({ state: 'open', you: mara, way: 'phone', route: 'home_network' }),
      onLive(listener: (event: HomeLiveEvent) => void) {
        live.add(listener);
        return () => live.delete(listener);
      },
      call,
    }) as unknown as HomeAppSession;
  let session: HomeAppSession | null = open();
  const app = homeAppApi(() => session);
  const place: DashPeoplePlace = {
    app,
    version: { major: 2, minor: minor ?? HOME_PRESENCE_LOCATION_MINOR },
    box: 'box',
    session: 'session',
    connected: true,
    role: 'member',
    person: mara.person,
    route: 'home_network',
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  const initialProps: Props = { place: minor === null ? null : place, visible: true };
  const hook = renderHook(
    ({ place, visible }: Props) => useDashPeople(place, { locale: 'en' }, visible, app),
    {
      initialProps,
      wrapper,
    },
  );
  return {
    ...hook,
    qc,
    place,
    calls: (name: string) => call.mock.calls.filter(([n]) => name === n).map(([, input]) => input),
    all: () => call.mock.calls.map(([n]) => n),
    changed: (...what: ('presence' | 'people' | 'you')[]) => {
      for (const listener of live) listener({ type: 'message', seq: 1, message: { kind: 'changed', what } });
    },
    readAgain: (why: 'gap' | 'reopened') => {
      for (const listener of live) listener({ type: 'read_again', why });
    },
    reconnect: () => {
      session = open();
    },
    disconnect: () => {
      session = null;
    },
  };
}

async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(at));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('reading People', () => {
  it('distinguishes loading, empty, ready and a failed read without retaining old rows', async () => {
    const first = later();
    const read = vi
      .fn()
      .mockReturnValueOnce(first.wait)
      .mockReturnValueOnce(presence)
      .mockRejectedValueOnce(new Error());
    const h = setup({ presence: read });
    expect(h.result.current.status).toBe('loading');
    first.reply({ sharing: false, people: [], location: true });
    await tick();
    expect(h.result.current.status).toBe('empty');
    expect(h.all()).toEqual(['presence']);
    await act(async () => h.result.current.refresh());
    expect(h.result.current).toMatchObject({
      status: 'ready',
      person: mara.person,
      sharing: true,
      locationSupported: true,
    });
    expect(h.result.current.rows[1]).toMatchObject({ battery: 42, location: { place: 'Station' } });
    expect(h.calls('app.sensors')).toEqual([{ action: 'household' }]);
    await act(async () => h.result.current.refresh());
    expect(h.result.current).toMatchObject({ status: 'error', rows: [], locationSupported: false });
  });

  it.each([
    [7, []],
    [8, ['presence']],
    [26, ['presence']],
    [27, ['presence', 'app.sensors']],
    [HOME_PRESENCE_LOCATION_MINOR - 1, ['presence', 'app.sensors']],
  ] as const)('uses only calls understood at minor %i', async (minor, expected) => {
    const h = setup({}, minor);
    await tick();
    expect(h.all()).toEqual(expected);
    expect(h.result.current.status).toBe(minor < 8 ? 'older' : 'ready');
    expect(h.result.current.locationSupported).toBe(false);
  });

  it('reads only ordinary presence with the dashboard app alone', async () => {
    const h = setup({}, null);
    await tick();
    expect(h.result.current).toMatchObject({ status: 'ready', person: null, locationSupported: false });
    expect(h.result.current.rows.map((r) => r.name)).toContain(teo.name);
    expect(await h.result.current.setSharing(true)).toBe(false);
    expect(h.all()).toEqual(['presence']);
  });

  it('requires an explicit offer even on a new box, and stops on unknown_call', async () => {
    let offered = false;
    const h = setup({
      presence: () => ({ ...presence, location: offered ? true : undefined }),
      'presence.location': () => {
        throw new HomeBoxV2Error({ code: 'unknown_call', call: 'presence.location' });
      },
    });
    await tick();
    expect(h.calls('presence.location')).toEqual([]);
    expect(h.result.current.locationSupported).toBe(false);
    offered = true;
    await tick(60_000);
    expect(h.calls('presence.location')).toEqual([{ action: 'read' }]);
    expect(h.result.current).toMatchObject({
      status: 'ready',
      locationSupported: false,
      locationError: false,
    });
  });

  it('forgets failed optional reads while presence stays usable', async () => {
    let fail = false;
    const h = setup({
      'presence.location': () => (fail ? Promise.reject(new Error()) : reading),
      'app.sensors': () => (fail ? Promise.reject(new Error()) : household),
    });
    await tick();
    fail = true;
    await tick(30_000);
    expect(h.result.current).toMatchObject({ status: 'ready', sensorError: true, locationError: true });
    expect(h.result.current.rows[1]).toMatchObject({ battery: null, location: null, state: 'away' });
  });

  it('drops a check-in at box expiry before a slow refresh finishes, even with a wrong device clock', async () => {
    vi.setSystemTime(new Date('2027-01-01'));
    const next = later();
    const h = setup({
      presence: vi.fn().mockReturnValueOnce(presence).mockReturnValue(next.wait),
      'presence.location': () => ({ ...reading, now: '2026-12-21T11:44:58.000Z' }),
    });
    await tick();
    expect(h.result.current.rows[1]?.location?.remainingMinutes).toBe(1);
    await tick(2_000);
    expect(h.result.current.rows[1]?.location).toBeNull();
    expect(h.calls('presence')).toHaveLength(2);
  });

  it('does not revive a check-in that expired while its answer was on the way', async () => {
    const late = later();
    const h = setup({ 'presence.location': () => late.wait });
    await tick(3_000);
    late.reply({ ...reading, now: '2026-12-21T11:44:58.000Z' });
    await tick();
    expect(h.result.current.rows[1]?.location).toBeNull();
  });

  it('refreshes at battery expiry and drops the stale value before the next answer', async () => {
    const late = later();
    const h = setup({
      presence: vi.fn().mockReturnValueOnce(presence).mockReturnValue(late.wait),
      'app.sensors': () => ({
        ...household,
        phones: [
          {
            ...teo,
            device: 'Phone',
            readings: [
              { sensor: 'battery_charging', charging: false, fresh: true, at: '2026-12-21T11:00:02.000Z' },
            ],
          },
        ],
      }),
    });
    await tick(2_000);
    expect(h.result.current.rows[1]?.charging).toBe(false);
    await tick(1);
    expect(h.result.current.rows[1]?.charging).toBeNull();
    expect(h.calls('presence')).toHaveLength(2);
  });

  it('keeps the rows and draft through arrivals and allows sharing once the audience is confirmed', async () => {
    const first = later();
    const next = later();
    const h = setup({
      presence: vi
        .fn()
        .mockReturnValueOnce(presence)
        .mockReturnValueOnce(first.wait)
        .mockReturnValue(next.wait),
      'presence.location': (input) => (input.action === 'set' ? mine : reading),
    });
    await tick();
    const send = h.result.current.setLocation;
    act(() => h.changed('presence'));
    expect(h.result.current).toMatchObject({
      status: 'ready',
      sharing: true,
      locationSupported: true,
      locationError: false,
      pending: true,
      rows: [{ you: true }, { person: teo.person, state: 'away', location: null, battery: null }],
    });
    act(() => h.changed('presence'));
    first.reply(presence);
    await tick();
    expect(h.result.current).toMatchObject({ status: 'ready', sharing: true, pending: true });
    expect(await send(draft)).toBe(false);
    expect(h.calls('presence.location')).toEqual([{ action: 'read' }]);
    next.reply({ ...presence, people: [presence.people[0], { ...teo, state: 'home', since: at }] });
    await tick();
    expect(h.result.current).toMatchObject({ status: 'ready', sharing: true, pending: false });
    expect(h.result.current.rows[1]).toMatchObject({
      state: 'home',
      location: { place: 'Station' },
      battery: 42,
    });
    await act(async () => {
      expect(await send(draft)).toBe(true);
    });
    expect(h.result.current.rows[0]?.location?.recipients).toEqual([teo.person]);
  });

  it('clears private data on losing consent and discards late location and phone reads', async () => {
    const late = later();
    const phone = later();
    const checking = later();
    const both = { now: at, locations: [...mine.locations, ...reading.locations] };
    const h = setup({
      presence: vi
        .fn()
        .mockReturnValueOnce(presence)
        .mockReturnValueOnce(presence)
        .mockReturnValue(checking.wait),
      'presence.location': vi.fn().mockReturnValueOnce(both).mockReturnValue(late.wait),
      'app.sensors': vi
        .fn()
        .mockReturnValueOnce(household)
        .mockReturnValueOnce(phone.wait)
        .mockReturnValue({ ...household, phones: [] }),
    });
    await tick(30_000);
    const before = h.result.current;
    expect(before.rows[0]?.location?.recipients).toEqual([teo.person]);
    expect(before.rows[1]).toMatchObject({ location: { place: 'Station' }, battery: 42 });
    act(() => h.changed('presence'));
    const cleared = { person: teo.person, location: null, battery: null, charging: null };
    expect(h.result.current.rows).toMatchObject([{ you: true, location: null }, cleared]);
    expect(await before.setLocation(draft)).toBe(false);
    expect(await before.clearLocation()).toBe(false);
    expect(await before.setSharing(true)).toBe(false);
    expect(h.calls('presence.share.set')).toEqual([]);
    phone.reply(household);
    await tick();
    expect(h.result.current.rows[1]).toMatchObject(cleared);
    checking.reply({ location: true, sharing: false, people: presence.people.slice(1) });
    await tick();
    expect(h.result.current).toMatchObject({ sharing: false, rows: [cleared] });
    late.reply(both);
    await tick();
    expect(h.result.current).toMatchObject({ sharing: false, rows: [cleared] });
    await act(async () => {
      expect(await before.setLocation(draft)).toBe(false);
    });
    expect(h.calls('presence.location')).toEqual([{ action: 'read' }, { action: 'read' }]);
  });

  it.each(['people', 'you', 'gap', 'reopened'] as const)('forgets even ordinary rows on %s', async (part) => {
    const h = setup();
    await tick();
    act(() => {
      if (part === 'people' || part === 'you') h.changed('presence', part);
      else h.readAgain(part);
    });
    expect(h.result.current).toMatchObject({
      status: 'loading',
      rows: [],
      sharing: false,
      locationSupported: false,
    });
    await tick();
    expect(h.calls('presence')).toHaveLength(2);
  });

  it('forgets a hidden page, stops polling, and reads afresh on the next foreground', async () => {
    const h = setup();
    await tick();
    const previous = h.result.current;
    h.rerender({ place: h.place, visible: false });
    expect(h.result.current).toMatchObject({ rows: [], person: null });
    expect(await previous.setLocation(draft)).toBe(false);
    await tick(90_000);
    expect(h.calls('presence')).toHaveLength(1);
    h.rerender({ place: h.place, visible: true });
    expect(h.result.current.status).toBe('loading');
    await tick();
    expect(h.calls('presence')).toHaveLength(2);
    expect(h.result.current.rows[1]?.location?.place).toBe('Station');
  });

  it('never shows the previous box or sealed session, even with the same app, person and route', async () => {
    const delayed = later();
    const h = setup({
      'presence.location': vi.fn().mockReturnValueOnce(reading).mockReturnValue(delayed.wait),
    });
    await tick();
    const previous = h.result.current;
    h.reconnect();
    h.rerender({ place: h.place, visible: true });
    expect(h.result.current.rows).toEqual([]);
    expect(await previous.clearLocation()).toBe(false);
    await tick();
    h.rerender({ place: { ...h.place, box: 'other' }, visible: true });
    expect(h.result.current.rows).toEqual([]);
    h.disconnect();
    delayed.reply(reading);
    await tick();
    expect(h.result.current).toMatchObject({ status: 'offline', rows: [] });
  });
});

describe('sharing only in the open session', () => {
  it('opts in explicitly and invalidates the ordinary presence list, then opts out', async () => {
    let sharing = false;
    const h = setup({
      presence: () => (sharing ? presence : { sharing: false, location: true, people: [] }),
      'presence.share.set': (input) => {
        sharing = input.sharing === true;
        return { sharing, state: 'unknown', since: null };
      },
    });
    h.qc.setQueryData(homeAppQueryKey('presence'), { sharing: false, people: [] });
    await tick();
    await act(async () => {
      expect(await h.result.current.setSharing(true)).toBe(true);
    });
    expect(h.qc.getQueryState(homeAppQueryKey('presence'))?.isInvalidated).toBe(true);
    expect(h.result.current.rows[1]?.location?.place).toBe('Station');
    await act(async () => {
      expect(await h.result.current.setSharing(false)).toBe(true);
    });
    expect(h.result.current).toMatchObject({ sharing: false, rows: [] });
    expect(h.calls('presence.share.set')).toEqual([{ sharing: true }, { sharing: false }]);
  });

  it('validates, sends once, uses the answer and never puts a check-in in either cache', async () => {
    const setting = later();
    const h = setup({
      'presence.location': (input) => (input.action === 'set' ? setting.wait : { now: at, locations: [] }),
    });
    await tick();
    await act(async () => {
      expect(await h.result.current.setLocation({ ...draft, recipients: [mara.person] })).toBe(false);
    });
    expect(h.result.current.failure).toBe('not_allowed');
    await act(async () => {
      expect(await h.result.current.setLocation({ ...draft, etaMinutes: 0 })).toBe(false);
    });
    expect(h.result.current.failure).toBe('invalid_input');
    let sent!: Promise<boolean>;
    await act(async () => {
      sent = h.result.current.setLocation({ ...draft, place: '  Library ' });
    });
    expect(h.result.current.pending).toBe(true);
    expect(await h.result.current.setLocation(draft)).toBe(false);
    expect(h.qc.getMutationCache().getAll()).toHaveLength(0);
    await act(async () => {
      setting.reply(mine);
      expect(await sent).toBe(true);
    });
    expect(h.result.current.rows[0]?.location?.recipients).toEqual([teo.person]);
    await act(async () => {
      expect(await h.result.current.clearLocation()).toBe(true);
    });
    expect(h.result.current.rows[0]?.location).toBeNull();
    expect(h.calls('presence.location')).toEqual([
      { action: 'read' },
      { ...draft, action: 'set' },
      { action: 'clear' },
    ]);
    expect(h.qc.getQueryCache().getAll()).toHaveLength(0);
    expect(h.qc.getMutationCache().getAll()).toHaveLength(0);
  });

  it('discards an accepted change if the box stopped offering check-ins while the request was in flight', async () => {
    let offered = true;
    const setting = later();
    const h = setup({
      presence: () => ({ ...presence, location: offered ? true : undefined }),
      'presence.location': (input) => (input.action === 'set' ? setting.wait : reading),
    });
    await tick();
    let sent!: Promise<boolean>;
    await act(async () => {
      sent = h.result.current.setLocation(draft);
    });
    offered = false;
    act(() => h.changed('people'));
    await act(async () => {
      setting.reply(mine);
      expect(await sent).toBe(false);
    });
    expect(h.result.current.locationSupported).toBe(false);
    expect(h.result.current.rows.every((row) => row.location === null)).toBe(true);
    expect(h.calls('presence.location')).toHaveLength(2);
  });

  it('ignores a write overtaken by a presence change and rechecks the audience before another send', async () => {
    const setting = later();
    const checking = later();
    const h = setup({
      presence: vi.fn().mockReturnValueOnce(presence).mockReturnValue(checking.wait),
      'presence.location': (input) => (input.action === 'set' ? setting.wait : reading),
    });
    await tick();
    let sent!: Promise<boolean>;
    await act(async () => {
      sent = h.result.current.setLocation(draft);
    });
    act(() => h.changed('presence'));
    await act(async () => {
      setting.reply(mine);
      expect(await sent).toBe(false);
    });
    expect(h.result.current).toMatchObject({
      status: 'ready',
      pending: true,
      rows: [{ location: null }, { location: null }],
    });
    expect(await h.result.current.setLocation(draft)).toBe(false);
    checking.reply({ ...presence, people: presence.people.slice(0, 1) });
    await tick();
    expect(h.result.current).toMatchObject({ pending: false, rows: [{ you: true, location: null }] });
    await act(async () => {
      expect(await h.result.current.setLocation(draft)).toBe(false);
    });
    expect(h.result.current.failure).toBe('not_allowed');
    expect(h.calls('presence.location').filter((i) => i.action === 'set')).toEqual([
      { ...draft, action: 'set' },
    ]);
  });

  it('does not accept an outstanding write into another sealed session', async () => {
    const setting = later();
    const h = setup({
      'presence.location': (input) => (input.action === 'set' ? setting.wait : reading),
    });
    await tick();
    let sent!: Promise<boolean>;
    await act(async () => {
      sent = h.result.current.setLocation(draft);
    });
    h.reconnect();
    h.rerender({ place: h.place, visible: true });
    await tick();
    setting.reply(mine);
    expect(await sent).toBe(false);
    expect(h.result.current.rows[0]?.location).toBeNull();
    expect(h.result.current.pending).toBe(false);
  });

  it('never retries a refused change or lets an earlier read undo a clear', async () => {
    const delayed = later();
    const h = setup({
      'presence.location': vi
        .fn()
        .mockReturnValueOnce(mine)
        .mockReturnValueOnce(delayed.wait)
        .mockReturnValueOnce({ now: at, locations: [] })
        .mockRejectedValueOnce(new HomeBoxV2Error({ code: 'not_allowed', need: 'member' }))
        .mockReturnValue({ now: at, locations: [] }),
    });
    await tick(30_000);
    await act(async () => {
      await h.result.current.clearLocation();
    });
    delayed.reply(mine);
    await tick();
    expect(h.result.current.rows[0]?.location).toBeNull();
    await act(async () => {
      expect(await h.result.current.setLocation(draft)).toBe(false);
    });
    expect(h.result.current.failure).toBe('not_allowed');
    await tick(30_000);
    expect(h.calls('presence.location').filter((i) => i.action === 'set')).toHaveLength(1);
  });
});

describe('live locations', () => {
  const fix = { person: mara.person, at, point: { latitude: 52, longitude: 5, accuracyM: 12 } };
  const view = { now: at, locations: [fix], recipients: [] };
  const solo = { liveLocation: true, sharing: false, people: [] };
  it('can show a private fix with no presence rows and drops it when hidden', async () => {
    const h = setup({ presence: () => solo, 'presence.live': () => view });
    await tick();
    expect(h.all()).toEqual(['presence', 'presence.live']);
    expect(h.result.current).toMatchObject({
      status: 'empty',
      liveSupported: true,
      live: { locations: [{ ...fix, ageMinutes: 0 }], recipients: [] },
    });
    expect(h.qc.getQueryCache().getAll()).toEqual([]);
    h.rerender({ place: h.place, visible: false });
    expect(h.result.current.live).toBeNull();
    await tick(60_000);
    expect(h.calls('presence.live')).toEqual([{ action: 'read' }]);
  });
  it('uses box time and expires private fixes even while the next read is pending', async () => {
    const delayed = later();
    const h = setup({
      presence: () => solo,
      'presence.live': vi
        .fn()
        .mockReturnValueOnce({ ...view, now: '2026-12-21T12:29:55Z' })
        .mockReturnValue(delayed.wait),
    });
    await tick();
    expect(h.result.current.live?.locations[0]?.ageMinutes).toBe(59);
    await tick(5000);
    expect(h.result.current.live?.locations).toEqual([]);
  });
  it('changes sharing only by explicit selection and forgets data on membership changes', async () => {
    const delayed = later();
    const h = setup({
      presence: vi
        .fn()
        .mockReturnValueOnce({ ...presence, liveLocation: true })
        .mockReturnValue(delayed.wait),
      'presence.live': (input) => ({
        ...view,
        recipients: input.recipients ?? [],
        locations: [fix, { ...fix, person: teo.person }],
      }),
    });
    await tick();
    expect(h.result.current.live?.locations).toHaveLength(2);
    await act(async () => {
      expect(await h.result.current.setLiveRecipients?.([mara.person])).toBe(false);
    });
    await act(async () => {
      expect(await h.result.current.setLiveRecipients?.([teo.person])).toBe(true);
    });
    expect(h.result.current.live?.recipients).toEqual([teo.person]);
    await act(async () => {
      expect(await h.result.current.setLiveRecipients?.([])).toBe(true);
    });
    expect(h.calls('presence.live')).toEqual([
      { action: 'read' },
      { action: 'share', recipients: [teo.person] },
      { action: 'share', recipients: [] },
    ]);
    act(() => h.changed('people'));
    expect(h.result.current.live).toBeNull();
  });
  it('clears a failed read without losing ordinary presence or exposing anyone after opt-out', async () => {
    const h = setup({
      presence: () => solo,
      'presence.live': vi
        .fn()
        .mockReturnValueOnce({
          ...view,
          locations: [fix, { ...fix, person: teo.person }],
          recipients: [teo.person],
        })
        .mockRejectedValue(new Error()),
    });
    await tick();
    expect(h.result.current.live?.locations).toHaveLength(1);
    expect(h.result.current.live?.recipients).toEqual([]);
    await tick(30_000);
    expect(h.result.current).toMatchObject({ status: 'empty', liveError: true, live: null });
  });
});

it('resolves portraits and named places once per photo revision, drops private data when the app hides', async () => {
  const saved = {
    id: 'pl_0123456789abcdef',
    name: 'Office',
    icon: 'office',
    latitude: 51,
    longitude: 5,
    radiusM: 150,
  };
  const result = {
    now: at,
    revision: 1,
    canEdit: false,
    places: [saved],
    settings: { sharing: true, history: true, device: true },
    source: 'this',
    people: [{ person: teo.person, photo: 'v1', place: saved.id, since: at, updated: at, device: 'Phone' }],
    visits: [],
  };
  const h = setup(
    {
      presence: () => ({ ...presence, places: true }),
      'presence.places': () => result,
      'presence.photo': () => ({ jpeg: '/9j/2Q==' }),
    },
    49,
  );
  await tick();
  expect(h.result.current.rows.find((p) => p.person === teo.person)).toMatchObject({
    place: saved,
    device: 'Phone',
    photo: 'data:image/jpeg;base64,/9j/2Q==',
  });
  await tick(30000);
  expect(h.calls('presence.photo')).toHaveLength(1);
  h.rerender({ place: h.place, visible: false });
  expect(h.result.current.places).toBeNull();
  expect(h.result.current.rows).toEqual([]);
});
