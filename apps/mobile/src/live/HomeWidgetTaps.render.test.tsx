/**
 * A tap on the Home widget that starts the app: the phone's own Home boxes are still being read from the secure store,
 * so the widget waits for that list before it decides the Home box is gone or looks the box up for the tap.
 */
import type { OwnHomeBox } from '@whombat/client/home-box/v2';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { secretOwnHomeBoxStore } from '../homeBoxApp/stores';
import { deferred } from '../test/deferred';
import {
  type HomeWidgetSharedRead,
  homeWidgetSharedSnapshot,
  homeWidgetSnapshot,
  homeWidgetTapUrl,
  readHomeWidgetSnapshot,
} from './homeWidget';

const LINDEN: OwnHomeBox = {
  box: '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL',
  fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
  name: 'Linden Lane',
  handle: 'nhzrp4zb',
  address: '10.100.20.40',
  ownLink: false,
  joined: '2026-12-10T19:30:00+01:00',
};
const KEY = 'k'.repeat(43);

const phone = vi.hoisted(() => ({
  saved: null as string | null,
  url: null as string | null,
  own: null as unknown,
  entries: [] as unknown[],
  cleared: [] as string[],
  held: [] as string[],
  written: [] as string[],
  front: null as ((next: string) => void) | null,
}));

vi.mock('react-native', async (original) => ({
  ...(await original<object>()),
  Linking: {
    getInitialURL: async () => phone.url,
    addEventListener: () => ({ remove() {} }),
  },
  AppState: {
    addEventListener: (_event: string, listener: (next: string) => void) => {
      phone.front = listener;
      return { remove() {} };
    },
  },
}));
vi.mock('../../modules/whombat-live', () => ({
  WhombatLive: {
    savedHomeWidget: () => phone.saved,
    clearHomeWidget: async (box: string) => {
      phone.cleared.push(box);
    },
    updateHomeWidget: async (change: (saved: string | null) => string | null) => {
      const next = change(phone.saved);
      if (next !== null) {
        phone.saved = next;
        phone.written.push(next);
      }
    },
  },
}));
vi.mock('../homeBoxApp/native', () => ({ nativeHomeDevice: () => ({ own: phone.own, demo: null }) }));
vi.mock('../homeBoxApp/scope', () => ({
  connectHomeBox: (_box: string, _device: unknown, latest: { current: { entry: unknown } }) => {
    phone.entries.push(latest.current.entry);
    return null;
  },
}));
vi.mock('../homeBoxApp/held', () => ({
  holdHomeBox: (box: string, make: () => unknown) => {
    phone.held.push(box);
    make();
    // Turned away at once, so the tap ends without waiting for a session.
    return {
      connection: { state: () => ({ phase: 'refused' }), subscribe: () => () => {}, session: () => null },
      release: () => {},
    };
  },
}));
vi.mock('../data/toast', () => ({ showToast: () => {} }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: 'en' }) }));

const { HomeWidgetTaps } = await import('./HomeWidgetTaps');

function slowOwnStore() {
  const read = deferred<string | null>();
  const store = secretOwnHomeBoxStore({
    get: () => read.promise,
    set: async () => {},
    remove: async () => {},
  });
  return { store, read };
}

const settle = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)));

describe('the Home widget at a cold start', () => {
  it('waits for the phone’s Home boxes before it judges the widget or runs the tap', async () => {
    const snapshot = homeWidgetSnapshot({ box: LINDEN.box, boxName: LINDEN.name, key: KEY, rows: [] });
    phone.saved = JSON.stringify(snapshot);
    phone.url = homeWidgetTapUrl(LINDEN.box, snapshot.lightsOff.id, KEY);
    const own = slowOwnStore();
    phone.own = own.store;

    await act(async () => {
      create(<HomeWidgetTaps />);
    });
    await settle();
    // Still reading: nothing is wiped and the tap waits.
    expect(phone.cleared).toEqual([]);
    expect(phone.held).toEqual([]);

    own.read.resolve(JSON.stringify({ v: 1, boxes: [LINDEN] }));
    await settle();
    expect(phone.cleared).toEqual([]);
    expect(phone.held).toEqual([LINDEN.box]);
    expect(phone.entries).toEqual([expect.objectContaining({ box: LINDEN.box })]);
  });

  it('still takes the widget away once the read list doesn’t have its Home box', async () => {
    phone.saved = JSON.stringify(
      homeWidgetSnapshot({ box: LINDEN.box, boxName: LINDEN.name, key: KEY, rows: [] }),
    );
    phone.cleared = [];
    const own = slowOwnStore();
    phone.own = own.store;
    await act(async () => {
      create(<HomeWidgetTaps />);
    });
    await settle();
    expect(phone.cleared).toEqual([]);
    own.read.resolve(JSON.stringify({ v: 1, boxes: [] }));
    await settle();
    expect(phone.cleared).toEqual([LINDEN.box]);
  });
});

describe('a shared view that ran out while the app was stopped', () => {
  const at = Date.now();
  const shared: HomeWidgetSharedRead = {
    receivedAt: at - 700_000,
    page: {
      privacy: 'shared',
      expires: new Date(at + 60_000).toISOString(),
      targets: [
        {
          target: 'ht_g4nxa73wsyfkcazv',
          revision: 7,
          kind: 'light',
          power: 'on',
          percent: null,
          basis: 'measured',
          result: 'confirmed',
          end: null,
          controls: ['power'],
        },
      ],
      next: null,
    },
  };
  const written = (expires: number) =>
    JSON.stringify({
      ...homeWidgetSharedSnapshot({ box: LINDEN.box, boxName: LINDEN.name, key: KEY, shared, now: at }),
      expiresAt: expires,
    });

  it('loses its tiles as the app starts, and again when the app comes back after it ran out', async () => {
    phone.url = null;
    phone.written = [];
    phone.cleared = [];
    phone.saved = written(Date.now() - 1_000);
    const own = slowOwnStore();
    phone.own = own.store;
    await act(async () => {
      create(<HomeWidgetTaps />);
    });
    own.read.resolve(JSON.stringify({ v: 1, boxes: [LINDEN] }));
    await settle();
    expect(phone.cleared).toEqual([]);
    expect(readHomeWidgetSnapshot(phone.saved)?.tiles).toEqual([]);
    expect(phone.written).toHaveLength(1);

    // A view still current stays as it is; once its time passed, coming back to the app empties it.
    phone.saved = written(Date.now() + 60_000);
    await act(async () => phone.front?.('active'));
    expect(phone.written).toHaveLength(1);
    expect(readHomeWidgetSnapshot(phone.saved)?.tiles).toHaveLength(1);
    phone.saved = written(Date.now() - 1);
    await act(async () => phone.front?.('active'));
    expect(phone.written).toHaveLength(2);
    expect(readHomeWidgetSnapshot(phone.saved)?.tiles).toEqual([]);
  });
});
