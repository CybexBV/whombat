/**
 * Forgetting a home on the phone: on the phone's own device it clears the home's widget, its messages, what was folded
 * or hidden on its pages and who's home from the phone's own geofencing; on the demo's device it changes only the demo's own state (its list, its circles in
 * memory, its session) and nothing of the phone's.
 */
import { type HomeAppApi, memoryOwnHomeBoxStore, type OwnHomeBox } from '@whombat/client/home-box-app';
import type { FakeHomeApp } from '@whombat/client/home-box-app/fake';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomeDevice } from './device';
import { forgetHomeOnPhone } from './forget';
import type { HomePhonePush } from './notify';
import { tidyPhoneHome } from './phoneHomes';
import { homePhoneLocation } from './phoneLocation';
import { memoryHomeIdentityStore } from './stores';

/** The phone's own widget, messages, location and sessions: spies. */
const phone = vi.hoisted(() => ({
  widget: vi.fn(async (_box: string) => {}),
  push: vi.fn(async (..._args: unknown[]) => {}),
  stop: vi.fn(async (_box: string) => {}),
  stopLive: vi.fn(async (..._args: unknown[]) => {}),
  start: vi.fn(),
  ask: vi.fn(),
  drop: vi.fn(),
  kept: vi.fn(),
  assistant: vi.fn(),
}));
vi.mock('../../modules/whombat-live', () => ({ WhombatLive: { clearHomeWidget: phone.widget } }));
vi.mock('./notify', () => ({ forgetHomePhonePush: phone.push }));
vi.mock('./held', () => ({ dropHomeBox: phone.drop, holdHomeBox: vi.fn() }));
// The list's own ways to a home reach the phone's keys and network, which a test doesn't have.
vi.mock('./native', () => ({ nativeHomeDevice: vi.fn() }));
vi.mock('./scope', () => ({ connectHomeBox: vi.fn() }));
vi.mock('../homePresence/live', () => ({ forgetLive: phone.stopLive }));
vi.mock('../screens/homeBox/homeKept', () => ({ forgetHomeKept: phone.kept }));
vi.mock('./agentLinks', () => ({ phoneHomeAgentLinks: () => ({ forgetHome: phone.assistant }) }));
vi.mock('../homePresence/runtime', () => ({
  homeGeofence: () => ({ stop: phone.stop, start: phone.start }),
}));
vi.mock('../homePresence/phone', () => ({
  askHomeLocation: phone.ask,
  homeLocationAccess: phone.ask,
  openHomeLocationSettings: phone.ask,
}));

const BOX = '12D3KooWQ1aJ8Ds6CVi5nqDBvUmd1i6aGg7f1xgr6Q3TJcuJp1BZ';
const CENTRE = { latitude: 52.09, longitude: 5.12 };

const HOME: OwnHomeBox = {
  box: BOX,
  fingerprint: 'fp',
  name: 'Birch Row',
  handle: 'birch-row',
  address: null,
  ownLink: false,
  host: null,
  joined: '2026-01-01T09:00:00.000Z',
};

function deviceOf(demo: boolean): HomeDevice {
  return {
    own: memoryOwnHomeBoxStore([HOME]),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    push: demo ? null : ({} as HomePhonePush),
    demo: demo
      ? { app: { box: 'made-up' } as FakeHomeApp, whombat: { device: 'demo-whombat', name: 'Home Whombat' } }
      : null,
  };
}

beforeEach(() => {
  for (const spy of Object.values(phone)) spy.mockClear();
});

describe('forgetting a home', () => {
  it('on the demo’s device changes only the demo’s own list, circles and session', async () => {
    const device = deviceOf(true);
    const location = homePhoneLocation(device);
    await location.start(BOX, CENTRE);
    expect(await location.watched(BOX)).not.toBeNull();

    forgetHomeOnPhone(BOX, { device, app: {} as HomeAppApi });
    await vi.waitFor(async () => expect(await location.watched(BOX)).toBeNull());

    expect(device.own.list().map((h) => h.box)).toEqual([]);
    // The demo's own session goes; its pool keeps nothing on the phone (`held.test.ts`).
    expect(phone.drop).toHaveBeenCalledWith(BOX, device);
    // What was folded or hidden on its pages goes too, as in any home.
    expect(phone.kept).toHaveBeenCalledWith(BOX);
    expect(phone.assistant).not.toHaveBeenCalled();
    expect(phone.widget).not.toHaveBeenCalled();
    expect(phone.push).not.toHaveBeenCalled();
    expect(phone.stop).not.toHaveBeenCalled();
    expect(phone.stopLive).not.toHaveBeenCalled();
    expect(phone.ask).not.toHaveBeenCalled();
  });

  it('on the phone’s own device clears its widget, its messages and who’s home', async () => {
    const device = deviceOf(false);
    const app = {} as HomeAppApi;

    forgetHomeOnPhone(BOX, { device, app });

    expect(phone.widget).toHaveBeenCalledWith(BOX);
    expect(phone.push).toHaveBeenCalledWith(device.push, app, BOX);
    expect(phone.stopLive).toHaveBeenCalledWith(BOX, HOME);
    await vi.waitFor(() => expect(phone.stop).toHaveBeenCalledWith(BOX));
    expect(device.own.list().map((h) => h.box)).toEqual([]);
    expect(phone.kept).toHaveBeenCalledWith(BOX);
    expect(phone.drop).toHaveBeenCalledWith(BOX, device);
  });
});

describe('forgetting a home in the list of homes', () => {
  it('takes along what its own Forget does, and lets its session go last', async () => {
    const device = deviceOf(false);
    await tidyPhoneHome(BOX, null, device);
    expect(phone.widget).toHaveBeenCalledWith(BOX);
    expect(phone.kept).toHaveBeenCalledWith(BOX);
    expect(phone.assistant).toHaveBeenCalledWith(BOX);
    expect(phone.push).toHaveBeenCalledWith(device.push, null, BOX);
    expect(phone.stopLive).toHaveBeenCalledWith(BOX, undefined, null);
    expect(phone.drop).toHaveBeenCalledWith(BOX);
  });
});

describe('the location of a home on the phone', () => {
  it('keeps each demo phone’s circles apart, in memory, with the phone’s own limits', async () => {
    const one = deviceOf(true);
    const other = deviceOf(true);
    const watched = await homePhoneLocation(one).start(BOX, CENTRE, 250);
    expect(watched).toMatchObject({ box: BOX, centre: CENTRE, radiusM: 250 });
    expect(homePhoneLocation(one)).toBe(homePhoneLocation(one));
    expect(await homePhoneLocation(other).watched(BOX)).toBeNull();
    // The demo phone lets the app use its location without asking the phone.
    expect(await homePhoneLocation(one).ask()).toBe('always');
    expect(phone.ask).not.toHaveBeenCalled();
    expect(phone.start).not.toHaveBeenCalled();
  });

  it('is the phone’s own for its own device, or for a page with none', async () => {
    expect(homePhoneLocation(null)).toBe(homePhoneLocation(deviceOf(false)));
    expect(homePhoneLocation(null)).not.toBe(homePhoneLocation(deviceOf(true)));
    await homePhoneLocation(null).ask();
    expect(phone.ask).toHaveBeenCalledTimes(1);
  });
});
