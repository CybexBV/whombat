/**
 * “Use this phone's location” under who's home (Home API 2.8), against the made-up home: on the demo's device it turns
 * on and changes its circle in memory, without reading the phone's file, asking for the phone's location or starting
 * its geofencing; on the phone's own device it asks the phone and watches the home with the phone's own geofencing.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import {
  GEOFENCE_RADIUS_M,
  homeAppApi,
  homeModesWords,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type HomeDevice, HomeDeviceContext } from '../../homeBoxApp/device';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { homePhoneLocation } from '../../homeBoxApp/phoneLocation';
import { memoryHomeIdentityStore } from '../../homeBoxApp/stores';
import { renderOnPhone } from '../../test/render';
import { HomeModesCards } from './HomeModesCards';

/** The phone's own location: its file, its permission and its geofencing, as spies. */
const phone = vi.hoisted(() => ({
  file: vi.fn(() => ({ read: () => null })),
  access: vi.fn(async () => 'always' as const),
  ask: vi.fn(async () => 'always' as const),
  settings: vi.fn(),
  start: vi.fn(async (box: string, centre: { latitude: number; longitude: number }, radiusM?: number) => ({
    box,
    centre,
    radiusM: radiusM ?? 150,
    seen: null,
    sent: null,
  })),
  stop: vi.fn(async (_box: string) => {}),
}));
vi.mock('../../managed/expoStores', () => ({ documentTextFile: phone.file }));
vi.mock('../../homePresence/phone', () => ({
  homeLocationAccess: phone.access,
  askHomeLocation: phone.ask,
  openHomeLocationSettings: phone.settings,
}));
vi.mock('../../homePresence/runtime', () => ({
  homeGeofence: () => ({ start: phone.start, stop: phone.stop }),
}));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

const W = homeModesWords('en');
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

function deviceOf(fake: FakeHomeApp | null): HomeDevice {
  return {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: fake ? { app: fake, whombat: { device: 'demo-whombat', name: 'Home Whombat' } } : null,
  };
}

/** The made-up home's Rooms cards, open, for its owner. */
async function draw(fake: FakeHomeApp, device: HomeDevice) {
  const state = fake.connection.state();
  const here = {
    box: fake.box,
    name: 'Linden Lane',
    app: homeAppApi(() => fake.connection.session()),
    state,
    version: state.phase === 'open' ? state.api : null,
    powers: { setUp: true, decide: true },
    notify: null,
  } as unknown as HomeBoxHere;
  return renderOnPhone(
    <HomeDeviceContext.Provider value={device}>
      <QueryClientProvider client={makeHomeBoxQueryClient()}>
        <HomeModesCards here={here} o={{ locale: 'en' }} onSettings={() => {}} />
      </QueryClientProvider>
    </HomeDeviceContext.Provider>,
  );
}

async function until(drawn: Drawn, seen: () => boolean) {
  for (let i = 0; i < 200 && !seen(); i++) await drawn.settle();
  expect(seen(), drawn.texts().join(' | ')).toBe(true);
}

/** A switch by its title. */
const switchOf = (drawn: Drawn, title: string) =>
  drawn.all('Switch').find((s) => s.props.accessibilityLabel === title);

async function turn(drawn: Drawn, title: string, on: boolean) {
  const node = switchOf(drawn, title);
  if (!node || node.props.disabled) throw new Error(`no switch ${title}: ${drawn.texts().join(' | ')}`);
  await act(async () => {
    node.props.onValueChange?.(on);
  });
  await drawn.settle();
}

/** Shares who's home here, so the phone's location may be turned on. */
async function share(drawn: Drawn) {
  await until(drawn, () => switchOf(drawn, W.presence.share) !== undefined);
  if (!switchOf(drawn, W.presence.share)?.props.value) await turn(drawn, W.presence.share, true);
  await until(drawn, () => switchOf(drawn, W.location.title)?.props.disabled === false);
}

beforeEach(() => {
  for (const spy of Object.values(phone)) spy.mockClear();
});

describe('“Use this phone’s location”', () => {
  it('on the demo’s device stays in memory and never reaches the phone', async () => {
    const fake = createFakeHomeApp({ as: 'owner' });
    const device = deviceOf(fake);
    const drawn = await draw(fake, device);
    await share(drawn);

    await turn(drawn, W.location.title, true);
    await until(drawn, () => drawn.texts().includes(W.location.radius));
    const watched = await homePhoneLocation(device).watched(fake.box);
    expect(watched?.radiusM).toBe(GEOFENCE_RADIUS_M.default);

    await turn(drawn, W.location.title, false);
    await until(drawn, () => !drawn.texts().includes(W.location.radius));
    expect(await homePhoneLocation(device).watched(fake.box)).toBeNull();

    for (const [what, spy] of Object.entries(phone)) expect(spy, what).not.toHaveBeenCalled();
    await drawn.unmount();
  });

  it('on the phone’s own device asks the phone and watches with its geofencing', async () => {
    const fake = createFakeHomeApp({ as: 'owner' });
    const drawn = await draw(fake, deviceOf(null));
    await share(drawn);
    expect(phone.file).toHaveBeenCalled();

    await turn(drawn, W.location.title, true);
    await until(drawn, () => drawn.texts().includes(W.location.radius));
    expect(phone.ask).toHaveBeenCalledTimes(1);
    expect(phone.start).toHaveBeenCalledWith(fake.box, expect.any(Object), undefined);
    await drawn.unmount();
  });
});
