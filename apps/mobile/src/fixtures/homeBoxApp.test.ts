import { homeBoxEntries } from '@whombat/client/home-box/v2';
import {
  createHomeConnection,
  type HomeConnectionState,
  homeAlarmFresh,
  homeAppApi,
  homeRouteOpener,
  houseCurrent,
  householdHomeView,
  householdSpoken,
  housePermissions,
  memoryOwnHomeBoxStore,
  readHouseTargets,
} from '@whombat/client/home-box-app';
import { expect, it, vi } from 'vitest';
import { memoryHomeIdentityStore } from '../homeBoxApp/stores';
import {
  DEMO_FRESH_HOME_NAME,
  demoFreshHome,
  demoFreshHomeWanted,
  demoHomeApp,
  demoHomeDevice,
} from './homeBoxApp';

it('loads the phone demo’s Home and Routines tabs with the same household', async () => {
  const box = demoHomeApp();
  const app = homeAppApi(() => box.connection.session());
  expect((await app.call('plans', {})).goals.length).toBeGreaterThan(0);
  expect((await app.call('rules.decisions', {})).decisions.length).toBeGreaterThan(0);
  expect((await app.call('targets', {})).targets.length).toBeGreaterThan(0);
});

it('checks the rehearsal against the phone clock on each read, including a later refresh', async () => {
  const box = demoHomeApp();
  const api = homeAppApi(() => box.connection.session());
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    for (const date of ['2026-12-17T10:00:00Z', '2026-12-17T10:01:00Z']) {
      vi.setSystemTime(new Date(date));
      const read = await api.call('alarm', {});
      expect(read.status === 'alarm' && homeAlarmFresh(read, Date.now())).toBe(true);
    }
  } finally {
    vi.useRealTimers();
  }
});

it('has no other Home box unless a demo build asks for the fresh one', () => {
  expect(demoFreshHomeWanted(undefined)).toBe(false);
  expect(demoFreshHomeWanted('1')).toBe(false);
  expect(demoFreshHomeWanted('new')).toBe(true);
  const phone = demoHomeDevice();
  expect(phone.webSocket).toBeUndefined();
  expect(phone.own.list()).toEqual([]);
});

/** The phone's own connection code, as its pages open a Home box it joined, to the claimed fresh home. */
async function openFresh(
  fresh: ReturnType<typeof demoFreshHome>,
  phone: Parameters<typeof demoFreshHome>[0],
) {
  const entries = homeBoxEntries({ own: phone.own.list(), app: 'phone' });
  const connection = createHomeConnection({
    box: fresh.box as never,
    reach: () => entries[0]?.reach ?? [],
    openRoute: homeRouteOpener({ webSocket: fresh.webSocket }),
    identity: () => phone.identity.get(),
    appKind: 'phone',
    appVersion: 'test',
    lang: () => 'nl',
  });
  const state = await new Promise<HomeConnectionState>((resolve) => {
    const check = () => {
      const now = connection.state();
      if (now.phase !== 'connecting') resolve(now);
    };
    connection.subscribe(check);
    check();
  });
  return { connection, state, api: homeAppApi(() => connection.session()) };
}

it('claims the fresh home on the phone and opens it empty, as a Home box on the home network', async () => {
  const own = memoryOwnHomeBoxStore();
  const identity = memoryHomeIdentityStore();
  const phone = { own, identity, phoneName: () => 'Test phone' };
  const fresh = demoFreshHome(phone);
  // Kept like a Home box this phone joined, once it is the owner.
  expect(own.list()).toEqual([]);
  await fresh.claimed;
  const kept = own.list();
  expect(kept.map((b) => [b.box, b.name])).toEqual([[fresh.box, DEMO_FRESH_HOME_NAME]]);
  expect(homeBoxEntries({ own: kept, app: 'phone' })[0]?.reach.map((r) => r.route)).toEqual(['home_network']);

  const { connection, state, api } = await openFresh(fresh, phone);
  try {
    expect(state).toMatchObject({ phase: 'open', route: 'home_network', you: { role: 'owner' } });
    // Nothing set up yet: its rooms, and no lamp, device or routine.
    const overview = await api.call('overview', {});
    expect(overview.tiles.lights.of).toBe(0);
    expect(overview.floors.flatMap((f) => f.rooms).length).toBeGreaterThan(1);
    expect((await api.call('devices', { limit: 50 })).rows).toEqual([]);
    expect((await api.call('rules', { limit: 50 })).total).toBe(0);
    expect((await api.call('me', {})).ways.map((w) => w.kind)).toEqual(['phone']);
  } finally {
    connection.close();
  }
});

it('reads the fresh home’s household on the phone as an empty home’s, with nothing of Linden Lane', async () => {
  const phone = {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    phoneName: () => 'Test phone',
  };
  const fresh = demoFreshHome(phone);
  await fresh.claimed;
  const { connection, state, api } = await openFresh(fresh, phone);
  try {
    // It speaks the household views, so the Home tab reads targets across the house and Home's plans.
    const minor = state.phase === 'open' ? state.api.minor : 0;
    expect(householdSpoken(minor)).toBe(true);
    const house = await readHouseTargets((after) => api.call('targets', after ? { after } : {}));
    const plans = await api.call('plans', {});
    const decisions = await api.call('rules.decisions', {});
    expect(house.pages.flatMap((p) => p.page.targets)).toEqual([]);
    expect(plans).toMatchObject({ goals: [], plans: [] });
    expect(plans.proposals ?? []).toEqual([]);
    expect(decisions.decisions).toEqual([]);
    expect(housePermissions(house)).toMatchObject({ configure: true, diagnose: true, manageAccess: true });
    // The owner's diagnostics, offered once the house is read: no meter yet.
    expect((await api.call('energy.diagnostics', {})).meters).toEqual([]);

    // The Home tab reads live and calm: no notice, row or next step of the made-up household's.
    const view = householdHomeView({
      minor,
      house,
      plans,
      decisions,
      rooms: new Map(),
      localNow: Date.now(),
      o: { locale: 'en' },
    });
    expect(houseCurrent(minor, house, Date.now())).toBe(true);
    expect(view).toMatchObject({ current: true, attention: [], around: [], upNext: [], lastReply: null });
  } finally {
    connection.close();
  }
});

it('answers nowhere else on the made-up home network', async () => {
  const fresh = demoFreshHome({
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    phoneName: () => 'Test phone',
  });
  await fresh.claimed;
  const socket = fresh.webSocket('ws://10.100.20.99:4792/app');
  const closed = await new Promise<number | undefined>((resolve) =>
    socket.addEventListener('close', (event: { code?: number }) => resolve(event.code)),
  );
  expect(closed).toBe(1006);
  expect(socket.readyState).toBe(3);
});
