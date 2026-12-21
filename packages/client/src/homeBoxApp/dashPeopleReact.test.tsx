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
    Record<'presence' | 'presence.location' | 'presence.share.set' | 'app.sensors', Answer>
  > = {},
  minor: number | null = HOME_PRESENCE_LOCATION_MINOR,
) {
  const handlers = {
    presence: () => presence,
    'presence.location': () => reading,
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
    changed: (part: 'presence' | 'people') => {
      for (const listener of live)
        listener({ type: 'message', seq: 1, message: { kind: 'changed', what: [part] } });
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

  it('clears private data on losing consent and discards a late read', async () => {
    const late = later();
    let sharing = true;
    const h = setup({
      presence: () =>
        sharing ? presence : { location: true, sharing: false, people: presence.people.slice(1) },
      'presence.location': vi.fn().mockReturnValueOnce(reading).mockReturnValue(late.wait),
    });
    await tick(30_000);
    expect(h.result.current.rows[1]?.location).not.toBeNull();
    sharing = false;
    act(() => h.changed('presence'));
    expect(h.result.current.rows).toHaveLength(0);
    await tick();
    late.reply(reading);
    await tick();
    expect(h.result.current.sharing).toBe(false);
    expect(h.result.current.rows[0]).toMatchObject({ person: teo.person, location: null });
    expect(h.calls('presence.location')).toHaveLength(2);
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
      await sent;
    });
    expect(h.result.current.locationSupported).toBe(false);
    expect(h.result.current.rows.every((row) => row.location === null)).toBe(true);
    expect(h.calls('presence.location')).toHaveLength(2);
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
