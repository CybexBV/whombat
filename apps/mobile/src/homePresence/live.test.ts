import { HOME_PRESENCE_LIVE_MINOR, type HomeAppApi } from '@whombat/client/home-box-app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../test/deferred';
import {
  forgetAllLive,
  forgetLive,
  liveEnabled,
  liveUpdate,
  startLive,
  startLiveUpkeep,
  stopLive,
  subscribeLive,
} from './live';
import { HOME_GEOFENCE_TASK, HOME_LIVE_TASK } from './phone';
import { defineHomePresenceTasks } from './tasks';

const BOX = 'box-linden';
const OTHER = 'box-birch';
const PERSON = 'person-mara';
const NOTICE = { title: 'Je locatie', body: 'Live locatie staat aan' };
const joined = '2026-01-01T12:00:00Z';

function fix(timestamp = Date.now(), accuracy: number | null = 25) {
  return { coords: { latitude: 52.09, longitude: 5.12, accuracy, heading: 350 }, timestamp };
}

type Task = (body: { data?: unknown; error?: object }) => Promise<void>;

const phone = vi.hoisted(() => ({
  file: null as string | null,
  platform: { OS: 'android' },
  demo: false,
  registered: false,
  locations: new Map<string, Task>(),
  permission: 'granted',
  ask: vi.fn(async () => {}),
  position: vi.fn(async () => fix()),
  start: vi.fn(async (..._args: unknown[]) => {
    phone.registered = true;
  }),
  stop: vi.fn(async (_name: string) => {
    phone.registered = false;
  }),
  write: vi.fn((raw: string) => {
    phone.file = raw;
  }),
  read: vi.fn((): string | null => phone.file),
  ready: Promise.resolve(),
  joined: '',
  minor: 0,
  person: '',
  online: true,
  replaced: false,
  connect: vi.fn(),
  close: vi.fn(),
  call: vi.fn(async (name: string, _input: { action?: string }): Promise<unknown> => {
    if (name === 'presence') return { liveLocation: true, people: [], sharing: false };
    if (name === 'me') return { person: phone.person };
    return { locations: [], recipients: [] };
  }),
}));

vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  hasServicesEnabledAsync: async () => true,
  getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  getBackgroundPermissionsAsync: async () => ({ status: phone.permission }),
  requestBackgroundPermissionsAsync: phone.ask,
  getCurrentPositionAsync: phone.position,
  startLocationUpdatesAsync: phone.start,
  stopLocationUpdatesAsync: phone.stop,
  hasStartedLocationUpdatesAsync: async () => phone.registered,
}));
vi.mock('expo-task-manager', () => ({
  isAvailableAsync: async () => true,
  isTaskDefined: (name: string) => phone.locations.has(name),
  defineTask: (name: string, run: Task) => phone.locations.set(name, run),
}));
vi.mock('react-native', () => ({
  Platform: phone.platform,
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
}));
vi.mock('../managed/expoStores', () => ({
  documentTextFile: () => ({
    read: phone.read,
    write: phone.write,
    remove: () => {
      phone.file = null;
    },
  }),
}));
vi.mock('../homeBoxApp/native', () => ({
  nativeHomeDevice: () => ({
    demo: phone.demo,
    own: { ready: phone.ready, list: () => [BOX, OTHER].map((box) => ({ box, joined: phone.joined })) },
  }),
}));
vi.mock('../homeBoxApp/scope', () => ({
  connectHomeBox: (box: string) => {
    phone.connect(box);
    const session = {
      box,
      state: () => ({
        state: 'open',
        you: { person: phone.person, role: 'owner' },
        api: { major: 2, minor: phone.minor },
      }),
      call: phone.call,
    };
    return {
      state: () => (phone.online ? { phase: 'open' } : { phase: 'closed', why: 'unreachable' }),
      session: () => (phone.replaced ? { ...session } : session),
      close: phone.close,
    };
  },
}));

const start = (box = BOX) => startLive(box, PERSON, NOTICE);
const report = () => liveUpdate({ locations: [fix(Date.now() + 1_000)] });

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(phone, {
    permission: 'granted',
    joined,
    person: PERSON,
    online: true,
    replaced: false,
    ready: Promise.resolve(),
    demo: false,
    minor: HOME_PRESENCE_LIVE_MINOR,
  });
  phone.platform.OS = 'android';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  phone.ready = Promise.resolve();
  await Promise.all([stopLive(BOX), stopLive(OTHER)]);
  vi.useRealTimers();
});

describe('live phone location', () => {
  it('starts private even with no other people and reports only the point, accuracy and fix time', async () => {
    const changed = vi.fn();
    const off = subscribeLive(changed);
    expect(liveEnabled(BOX)).toBe(false);
    await report();
    expect(phone.connect).not.toHaveBeenCalled();
    expect(await start()).toBe('started');
    expect(phone.call.mock.calls).toEqual([
      ['presence', {}],
      ['presence.live', { action: 'clear' }],
      [
        'presence.live',
        {
          action: 'report',
          at: new Date().toISOString(),
          point: { latitude: 52.09, longitude: 5.12, accuracyM: 25 },
        },
      ],
    ]);
    expect(liveEnabled(BOX, PERSON)).toBe(true);
    expect(liveEnabled(BOX, 'someone-else')).toBe(false);
    expect(phone.start).toHaveBeenCalledWith(
      HOME_LIVE_TASK,
      expect.objectContaining({
        accuracy: 3,
        timeInterval: 120_000,
        foregroundService: {
          notificationTitle: NOTICE.title,
          notificationBody: NOTICE.body,
          killServiceOnDestroy: false,
        },
      }),
    );
    expect(JSON.parse(phone.file ?? 'null')).toEqual([
      { box: BOX, person: PERSON, joined, since: Date.now(), notice: NOTICE },
    ]);
    expect(await stopLive(BOX, PERSON)).toBe(true);
    expect(phone.call).toHaveBeenLastCalledWith('presence.live', { action: 'clear' });
    expect(phone.stop).toHaveBeenCalledWith(HOME_LIVE_TASK);
    expect(phone.file).toBeNull();
    expect(changed).toHaveBeenCalledTimes(2);
    off();
  });

  it('registers both independent tasks once, reporting only the latest valid fix in a native delivery', async () => {
    defineHomePresenceTasks();
    defineHomePresenceTasks();
    expect([...phone.locations.keys()].sort()).toEqual([HOME_GEOFENCE_TASK, HOME_LIVE_TASK].sort());
    phone.platform.OS = 'ios';
    expect(await start()).toBe('started');
    expect(phone.start).toHaveBeenCalledWith(
      HOME_LIVE_TASK,
      expect.objectContaining({
        distanceInterval: 50,
        showsBackgroundLocationIndicator: true,
      }),
    );
    const task = phone.locations.get(HOME_LIVE_TASK);
    phone.call.mockClear();
    const newer = Date.now() + 3_000;
    const batch = {
      locations: [fix(newer, 0), fix(newer + 1, null), fix(newer + 2, 100_001), fix(newer - 1)],
    };
    await task?.({ error: {}, data: batch });
    expect(phone.call).not.toHaveBeenCalled();
    await task?.({ data: batch });
    await task?.({ data: batch });
    expect(phone.call).toHaveBeenCalledTimes(2);
    expect(phone.call).toHaveBeenLastCalledWith(
      'presence.live',
      expect.objectContaining({
        action: 'report',
        at: new Date(newer).toISOString(),
      }),
    );
    expect(phone.write).toHaveBeenCalledTimes(1);
  });

  it('never contacts a box or asks for a fix on a demo phone', async () => {
    phone.demo = true;
    expect(await start()).toBe('unavailable');
    phone.demo = false;
    vi.stubEnv('EXPO_PUBLIC_WHOMBAT_MODE', 'fixtures');
    expect(await start()).toBe('unavailable');
    expect(phone.position).not.toHaveBeenCalled();
    expect(phone.connect).not.toHaveBeenCalled();
  });

  it('honours a background permission refusal and later revocation', async () => {
    phone.permission = 'denied';
    expect(await start()).toBe('denied');
    expect(phone.ask).toHaveBeenCalledOnce();
    expect(phone.start).not.toHaveBeenCalled();
    expect(phone.position).not.toHaveBeenCalled();
    phone.permission = 'granted';
    expect(await start()).toBe('started');
    phone.permission = 'denied';
    await report();
    expect(liveEnabled(BOX)).toBe(false);
    expect(phone.stop).toHaveBeenCalledOnce();
    expect(phone.ask).toHaveBeenCalledOnce();
  });

  it('fails closed if a fix is stale, invalid, missing, or registration fails', async () => {
    for (const point of [
      fix(Date.now() - 300_001),
      fix(Date.now() + 60_001),
      fix(Date.now(), -1),
      fix(Date.now(), null),
    ]) {
      phone.position.mockResolvedValueOnce(point);
      expect(await start()).toBe('failed');
    }
    phone.start.mockRejectedValueOnce(new Error('registration failed'));
    expect(await start()).toBe('failed');
    expect(phone.connect).not.toHaveBeenCalled();
    expect(phone.file).toBeNull();
    expect(liveEnabled(BOX)).toBe(false);
  });

  it('requires the version, explicit capability and a confirmed private start before a report', async () => {
    phone.minor = HOME_PRESENCE_LIVE_MINOR - 1;
    expect(await start()).toBe('unavailable');
    expect(phone.call).not.toHaveBeenCalled();
    phone.minor = HOME_PRESENCE_LIVE_MINOR;
    phone.call.mockResolvedValueOnce({ sharing: true, location: true });
    expect(await start()).toBe('unavailable');
    phone.call.mockResolvedValueOnce({ liveLocation: true }).mockRejectedValueOnce(new Error('clear failed'));
    expect(await start()).toBe('failed');
    expect(phone.call.mock.calls.map(([, body]) => body.action)).toEqual([undefined, undefined, 'clear']);
    expect(phone.registered).toBe(false);
    expect(phone.close).toHaveBeenCalledTimes(3);
  });

  it('drops an update if its session changed while waiting for the capability', async () => {
    expect(await start()).toBe('started');
    phone.call.mockClear().mockImplementationOnce(async () => {
      phone.replaced = true;
      return { liveLocation: true };
    });
    await report();
    expect(phone.call.mock.calls).toEqual([['presence', {}]]);
    expect(phone.close).toHaveBeenCalledTimes(2);
  });

  it('ends a target on a changed membership or a different signed-in person', async () => {
    expect(await start()).toBe('started');
    expect(await start(OTHER)).toBe('started');
    phone.call.mockClear();
    phone.person = 'someone-else';
    await report();
    expect(phone.call).not.toHaveBeenCalled();
    expect(phone.file).toBeNull();
    phone.person = PERSON;
    expect(await start()).toBe('started');
    phone.connect.mockClear();
    phone.joined = '2026-02-01T12:00:00Z';
    await report();
    expect(phone.connect).not.toHaveBeenCalled();
    expect(liveEnabled(BOX)).toBe(false);
  });

  it('stops only the selected home immediately, even offline, and does not replay a missed position', async () => {
    expect(await start()).toBe('started');
    expect(await start(OTHER)).toBe('started');
    phone.online = false;
    await report();
    const pending = stopLive(BOX);
    expect(liveEnabled(BOX)).toBe(false);
    expect(liveEnabled(OTHER, PERSON)).toBe(true);
    expect(await pending).toBe(false);
    expect(phone.stop).not.toHaveBeenCalled();
    phone.online = true;
    phone.call.mockClear();
    await liveUpdate(null);
    expect(phone.call).not.toHaveBeenCalled();
    expect(await stopLive(OTHER, PERSON)).toBe(true);
    expect(phone.stop).toHaveBeenCalledOnce();
  });

  it('forgets while a capability check is in flight, then clears in the picker’s bound session', async () => {
    expect(await start()).toBe('started');
    const begin = deferred<void>();
    const gate = deferred<unknown>();
    phone.call.mockClear().mockImplementationOnce(() => {
      begin.resolve();
      return gate.promise;
    });
    const sending = report();
    await begin.promise;
    const held = { call: phone.call, reviewSession: () => () => true } as unknown as HomeAppApi;
    const forgetting = forgetLive(BOX, undefined, held);
    expect(liveEnabled(BOX)).toBe(false);
    gate.resolve({ liveLocation: true });
    await Promise.all([forgetting, sending]);
    expect(phone.call.mock.calls.map(([, body]) => body.action)).toEqual([
      undefined,
      undefined,
      undefined,
      'clear',
    ]);
  });

  it('can sign out while waiting for the first fix and never re-enable after it arrives', async () => {
    const begun = deferred<void>();
    const gate = deferred<ReturnType<typeof fix>>();
    phone.position.mockImplementationOnce(() => {
      begun.resolve();
      return gate.promise;
    });
    const pending = start();
    await begun.promise;
    forgetAllLive();
    gate.resolve(fix());
    expect(await pending).toBe('failed');
    expect(liveEnabled(BOX)).toBe(false);
    expect(phone.start).not.toHaveBeenCalled();
    expect(phone.file).toBeNull();
  });

  it('renews a stationary phone’s position in the foreground without asking for permission again', async () => {
    expect(await start()).toBe('started');
    phone.position.mockClear();
    vi.setSystemTime(Date.now() + 30 * 60_000);
    const fresh = deferred<void>();
    phone.close.mockImplementationOnce(() => fresh.resolve());
    const end = startLiveUpkeep();
    try {
      await fresh.promise;
      expect(phone.position).toHaveBeenCalledOnce();
      expect(phone.ask).not.toHaveBeenCalled();
      expect(phone.call).toHaveBeenLastCalledWith(
        'presence.live',
        expect.objectContaining({ action: 'report' }),
      );
    } finally {
      end();
    }
  });
});
