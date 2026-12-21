// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { HOME_ARRIVAL_MINOR } from '@whombat/home-api/v2';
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
const presence = {
  sharing: true,
  location: true,
  liveLocation: true,
  places: true,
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
const school = {
  id: 'pl_0123456789abcdef',
  name: 'School',
  icon: 'school',
  latitude: 51,
  longitude: 5,
  radiusM: 150,
};
const expected = '2026-12-21T11:45:00.000Z';
const trip = { person: teo.person, place: 'away', left: school.id, since: at, updated: at, expected };
const reading = {
  now: at,
  revision: 1,
  canEdit: false,
  places: [school],
  settings: { sharing: true, history: false, device: false, arrival: true },
  source: 'this',
  people: [trip],
  visits: [],
};
const pin = (person: string) => ({ person, at, point: { latitude: 52, longitude: 5, accuracyM: 12 } });
const pins = (recipients: string[] = []) => ({ now: at, locations: [pin(mara.person)], recipients });
const share = { action: 'share', recipients: [teo.person] };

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
      | 'presence.share.set'
      | 'app.sensors',
      Answer
    >
  > = {},
  minor: number | null = HOME_ARRIVAL_MINOR,
) {
  const handlers = {
    presence: () => presence,
    'presence.places': () => reading,
    'presence.photo': () => null,
    'presence.live': () => pins(),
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
    version: { major: 2, minor: minor ?? HOME_ARRIVAL_MINOR },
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
    first.reply({ sharing: false, people: [] });
    await tick();
    expect(h.result.current.status).toBe('empty');
    expect(h.all()).toEqual(['presence']);
    await act(async () => h.result.current.refresh());
    expect(h.result.current).toMatchObject({
      status: 'ready',
      person: mara.person,
      sharing: true,
    });
    expect(h.result.current.rows[1]).toMatchObject({ battery: 42, left: school, expected });
    expect(h.calls('app.sensors')).toEqual([{ action: 'household' }]);
    await act(async () => h.result.current.refresh());
    expect(h.result.current).toMatchObject({ status: 'error', rows: [], places: null });
  });

  it.each([
    [7, []],
    [8, ['presence']],
    [26, ['presence']],
    [27, ['presence', 'app.sensors']],
    // Check-ins have left the apps, also where the Home box still offers them.
    [28, ['presence', 'app.sensors']],
    [HOME_ARRIVAL_MINOR, ['presence', 'presence.places', 'app.sensors', 'presence.live']],
  ] as const)('uses only calls understood at minor %i', async (minor, expected) => {
    const h = setup({}, minor);
    await tick();
    expect(h.all()).toEqual(expected);
    expect(h.result.current.status).toBe(minor < 8 ? 'older' : 'ready');
  });

  it('reads only ordinary presence with the dashboard app alone', async () => {
    const h = setup({}, null);
    await tick();
    expect(h.result.current).toMatchObject({ status: 'ready', person: null, places: null });
    expect(h.result.current.rows.map((r) => r.name)).toContain(teo.name);
    expect(await h.result.current.setSharing(true)).toBe(false);
    expect(h.all()).toEqual(['presence']);
  });

  it('forgets failed optional reads while presence stays usable', async () => {
    let fail = false;
    const h = setup({
      'presence.places': () => (fail ? Promise.reject(new Error()) : reading),
      'app.sensors': () => (fail ? Promise.reject(new Error()) : household),
    });
    await tick();
    fail = true;
    await tick(30_000);
    expect(h.result.current).toMatchObject({ status: 'ready', sensorError: true, places: null });
    expect(h.result.current.rows[1]).toMatchObject({ battery: null, state: 'away' });
    expect(h.result.current.rows[1]?.expected).toBeUndefined();
  });

  it('drops an expected arrival when it lapses by the box clock, even while the next read is slow', async () => {
    vi.setSystemTime(new Date('2027-01-01'));
    const next = later();
    const h = setup({
      presence: vi.fn().mockReturnValueOnce(presence).mockReturnValue(next.wait),
      'presence.places': () => ({ ...reading, now: '2026-12-21T11:54:58.000Z' }),
    });
    await tick();
    expect(h.result.current.rows[1]).toMatchObject({ expected, left: school });
    await tick(2_000);
    expect(h.result.current.rows[1]?.expected).toBeUndefined();
    expect(h.result.current.rows[1]?.left).toBeUndefined();
    expect(h.calls('presence')).toHaveLength(2);
  });

  it('counts a slow answer from when it was asked', async () => {
    const late = later();
    const h = setup({ 'presence.places': () => late.wait });
    await tick(3_000);
    late.reply({ ...reading, now: '2026-12-21T11:54:58.000Z' });
    await tick();
    expect(h.result.current.rows[1]?.expected).toBeUndefined();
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

  it('keeps the rows through arrivals and allows sharing once the audience is confirmed', async () => {
    const first = later();
    const next = later();
    const h = setup({
      presence: vi
        .fn()
        .mockReturnValueOnce(presence)
        .mockReturnValueOnce(first.wait)
        .mockReturnValue(next.wait),
      'presence.live': (input) => pins(input.action === 'share' ? [teo.person] : []),
    });
    await tick();
    const send = () => h.result.current.setLiveRecipients?.([teo.person]);
    act(() => h.changed('presence'));
    // No jump from “almost home” to “away” and back each time anyone comes or goes.
    expect(h.result.current).toMatchObject({
      status: 'ready',
      sharing: true,
      pending: true,
      rows: [{ you: true }, { person: teo.person, state: 'away', expected, battery: null }],
    });
    act(() => h.changed('presence'));
    first.reply(presence);
    await tick();
    expect(h.result.current).toMatchObject({ status: 'ready', sharing: true, pending: true });
    expect(await send()).toBe(false);
    expect(h.calls('presence.live')).toEqual([{ action: 'read' }]);
    next.reply({ ...presence, people: [presence.people[0], { ...teo, state: 'home', since: at }] });
    await tick();
    expect(h.result.current).toMatchObject({ status: 'ready', sharing: true, pending: false });
    // The presence list already says home, so the trip is over whatever the places still say.
    expect(h.result.current.rows[1]).toMatchObject({ state: 'home', battery: 42 });
    expect(h.result.current.rows[1]?.expected).toBeUndefined();
    await act(async () => {
      expect(await send()).toBe(true);
    });
    expect(h.result.current.live?.recipients).toEqual([teo.person]);
  });

  it('clears private data on losing consent and discards late reads', async () => {
    const late = later();
    const phone = later();
    const checking = later();
    const h = setup({
      presence: vi
        .fn()
        .mockReturnValueOnce(presence)
        .mockReturnValueOnce(presence)
        .mockReturnValue(checking.wait),
      'presence.places': vi.fn().mockReturnValueOnce(reading).mockReturnValue(late.wait),
      'app.sensors': vi
        .fn()
        .mockReturnValueOnce(household)
        .mockReturnValueOnce(phone.wait)
        .mockReturnValue({ ...household, phones: [] }),
    });
    await tick(30_000);
    const before = h.result.current;
    expect(before.rows[1]).toMatchObject({ expected, battery: 42 });
    act(() => h.changed('presence'));
    expect(h.result.current.rows[1]).toMatchObject({ battery: null, charging: null });
    expect(await before.changePlaces?.({ action: 'source', enabled: true })).toBe(false);
    expect(await before.setSharing(true)).toBe(false);
    expect(h.calls('presence.share.set')).toEqual([]);
    phone.reply(household);
    await tick();
    expect(h.result.current.rows[1]?.battery).toBeNull();
    checking.reply({ sharing: false, people: presence.people.slice(1) });
    await tick();
    const gone = h.result.current;
    expect(gone).toMatchObject({ sharing: false, places: null });
    expect(gone.rows[0]?.expected).toBeUndefined();
    late.reply(reading);
    await tick();
    expect(h.result.current.places).toBeNull();
    expect(h.calls('presence.places')).toEqual([{ action: 'read' }, { action: 'read' }]);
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
      places: null,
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
    expect(await previous.setLiveRecipients?.([teo.person])).toBe(false);
    await tick(90_000);
    expect(h.calls('presence')).toHaveLength(1);
    h.rerender({ place: h.place, visible: true });
    expect(h.result.current.status).toBe('loading');
    await tick();
    expect(h.calls('presence')).toHaveLength(2);
    expect(h.result.current.rows[1]?.expected).toBe(expected);
  });

  it('never shows the previous box or sealed session, even with the same app, person and route', async () => {
    const delayed = later();
    const h = setup({
      'presence.places': vi.fn().mockReturnValueOnce(reading).mockReturnValue(delayed.wait),
    });
    await tick();
    const previous = h.result.current;
    h.reconnect();
    h.rerender({ place: h.place, visible: true });
    expect(h.result.current.rows).toEqual([]);
    expect(await previous.setSharing(false)).toBe(false);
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
      presence: () => (sharing ? presence : { sharing: false, people: [] }),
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
    expect(h.result.current.rows[1]?.left).toEqual(school);
    await act(async () => {
      expect(await h.result.current.setSharing(false)).toBe(true);
    });
    expect(h.result.current).toMatchObject({ sharing: false, rows: [] });
    expect(h.calls('presence.share.set')).toEqual([{ sharing: true }, { sharing: false }]);
  });

  it('shares the place too in one step when asked, and says so when that part fails', async () => {
    let refuse = false;
    const h = setup({
      presence: () => ({ sharing: false, places: true, people: [] }),
      'presence.places': (input) => {
        if (input.action !== 'read' && refuse) throw new Error();
        return reading;
      },
    });
    await tick();
    await act(async () => {
      expect(await h.result.current.setSharing(true, true)).toBe(true);
    });
    const on = { action: 'settings', settings: { sharing: true, history: false, device: false } };
    expect(h.calls('presence.share.set')).toEqual([{ sharing: true }]);
    expect(h.calls('presence.places').filter((i) => i.action !== 'read')).toEqual([on]);
    refuse = true;
    await act(async () => {
      expect(await h.result.current.setSharing(true, true)).toBe(false);
    });
    expect(h.result.current.failure).toBe('failed');
  });

  it('sends once, uses the answer and never puts where anyone is in either cache', async () => {
    const setting = later();
    const h = setup({
      'presence.live': (input) => (input.action === 'share' ? setting.wait : pins()),
    });
    await tick();
    let sent: Promise<boolean> | undefined;
    await act(async () => {
      sent = h.result.current.setLiveRecipients?.([teo.person]);
    });
    expect(h.result.current.pending).toBe(true);
    expect(await h.result.current.setLiveRecipients?.([teo.person])).toBe(false);
    await act(async () => {
      setting.reply(pins([teo.person]));
      expect(await sent).toBe(true);
    });
    expect(h.result.current.live?.recipients).toEqual([teo.person]);
    expect(h.calls('presence.live')).toEqual([{ action: 'read' }, share]);
    expect(h.qc.getQueryCache().getAll()).toHaveLength(0);
    expect(h.qc.getMutationCache().getAll()).toHaveLength(0);
  });

  it('ignores a write overtaken by a presence change and rechecks the audience before another send', async () => {
    const setting = later();
    const checking = later();
    const h = setup({
      presence: vi.fn().mockReturnValueOnce(presence).mockReturnValue(checking.wait),
      'presence.live': (input) => (input.action === 'share' ? setting.wait : pins()),
    });
    await tick();
    const send = () => h.result.current.setLiveRecipients?.([teo.person]);
    let sent: Promise<boolean> | undefined;
    await act(async () => {
      sent = send();
    });
    act(() => h.changed('presence'));
    await act(async () => {
      setting.reply(pins([teo.person]));
      expect(await sent).toBe(false);
    });
    expect(h.result.current).toMatchObject({ status: 'ready', pending: true });
    expect(await send()).toBe(false);
    checking.reply({ ...presence, people: presence.people.slice(0, 1) });
    await tick();
    expect(h.result.current).toMatchObject({ pending: false, rows: [{ you: true }] });
    await act(async () => {
      expect(await send()).toBe(false);
    });
    expect(h.result.current.failure).toBe('not_allowed');
    expect(h.calls('presence.live').filter((i) => i.action === 'share')).toEqual([share]);
  });

  it('does not accept an outstanding write into another sealed session', async () => {
    const setting = later();
    const h = setup({
      'presence.live': (input) => (input.action === 'share' ? setting.wait : pins()),
    });
    await tick();
    let sent: Promise<boolean> | undefined;
    await act(async () => {
      sent = h.result.current.setLiveRecipients?.([teo.person]);
    });
    h.reconnect();
    h.rerender({ place: h.place, visible: true });
    await tick();
    setting.reply(pins([teo.person]));
    expect(await sent).toBe(false);
    expect(h.result.current.live?.recipients).toEqual([]);
    expect(h.result.current.pending).toBe(false);
  });

  it('never retries a refused change', async () => {
    const h = setup({
      'presence.live': (input) => {
        if (input.action === 'share') throw new HomeBoxV2Error({ code: 'not_allowed', need: 'member' });
        return pins();
      },
    });
    await tick();
    await act(async () => {
      expect(await h.result.current.setLiveRecipients?.([teo.person])).toBe(false);
    });
    expect(h.result.current.failure).toBe('not_allowed');
    await tick(30_000);
    expect(h.calls('presence.live').filter((i) => i.action === 'share')).toHaveLength(1);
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
