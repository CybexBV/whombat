/**
 * A demo home's pages, drawn on the demo's made-up phone through the app's own `HomeBoxScope`: its session opens, its
 * start shows, it stays open past the moment a phone saves its start, and Forget lets it go. None of it reaches the
 * phone's encrypted start snapshots or their keystore key: the pool keeps the demo's homes in memory alone
 * (`held.test.ts` checks the pool itself, and the phone's own device keeping its snapshots).
 */

import { createHash } from 'node:crypto';
import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomeApp } from '@whombat/client/home-box-app/fake';
import { useContext } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSecureBox } from '../data/secureBox';
import { renderOnPhone } from '../test/render';
import { type HomeDevice, HomeDeviceContext } from './device';
import { dropAllHeldHomeBoxes } from './held';
import { type HomeBoxHere, HomeBoxHereContext } from './here';
import { HomeBoxScope } from './scope';
import { setHomeStartSecureBoxForTests } from './startCache';
import { memoryHomeIdentityStore } from './stores';

/** Every call into the phone's encrypted start store, by name; each still does its work. */
const store = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('./startCache', async (original) => {
  const real = await original<typeof import('./startCache')>();
  const spy =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      store.calls.push(name);
      return fn(...args);
    };
  return {
    ...real,
    loadHomeStartSnapshot: spy('load', real.loadHomeStartSnapshot),
    saveHomeStartSnapshot: spy('save', real.saveHomeStartSnapshot),
    clearHomeStartSnapshot: spy('clear', real.clearHomeStartSnapshot),
    prefetchHomeStartSnapshot: spy('prefetch', real.prefetchHomeStartSnapshot),
    onHomeStartCacheWipe: spy('wipe hook', real.onHomeStartCacheWipe),
  };
});

// What the pages do beside the session (the widget, messages, moves, battery reports, the phone's network) has tests
// of its own; here they draw nothing.
vi.mock('../live/HomeWidgetBridge', () => ({ HomeWidgetBridge: () => null }));
vi.mock('./HomeAppChannel', () => ({ HomeAppChannel: () => null }));
vi.mock('./moveAiDone', () => ({ HomeMoveAiDoneHere: () => null }));
vi.mock('./appSensorsHere', () => ({ HomeAppSensorsHere: () => null }));
vi.mock('./notify', () => ({
  useHomePhoneNotify: () => null,
  subscribeHomePhoneTap: () => () => {},
  takeHomePhoneTap: () => null,
  homePushRoute: () => null,
  forgetHomePhonePush: vi.fn(async () => {}),
}));
vi.mock('./network', () => ({ currentHomeNetwork: () => null, subscribeHomeNetwork: () => () => {} }));
vi.mock('../../modules/whombat-live', () => ({ WhombatLive: { clearHomeWidget: vi.fn(async () => {}) } }));
vi.mock('../managed/lastBox', () => ({ notePhoneLastBox: vi.fn() }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock('../i18n', () => ({ useI18n: () => ({ rawLocale: 'en' }) }));
// The demo phone keeps the fake's home.
vi.mock('./entries', async () => {
  const { useHomeDevice } = await import('./device');
  return {
    useHomeBoxes: () => {
      const app = useHomeDevice()?.demo?.app;
      return { entries: app ? [app.entry()] : [], refresh: () => {} };
    },
  };
});

/** The phone's encrypted store, in memory: whether anything of it was touched, the keystore key included. */
function phoneStore() {
  const touched: string[] = [];
  const note =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      touched.push(name);
      return fn(...args);
    };
  let key: string | null = null;
  const box = createSecureBox({
    crypto: {
      hashSHA256: (data) => new Uint8Array(createHash('sha256').update(data).digest()),
      chaCha20Poly1305Encrypt: (plain) => new Uint8Array([...plain, ...new Uint8Array(16)]),
      chaCha20Poly1305Decrypt: (ct) => ct.subarray(0, ct.length - 16),
    },
    files: {
      read: note('file read', async () => null),
      write: note('file write', async () => {}),
      remove: note('file remove', async () => {}),
      removeAll: note('file remove all', async () => {}),
    },
    keys: {
      get: note('key read', async () => key),
      set: note('key made', async (value: string) => {
        key = value;
      }),
      remove: note('key removed', async () => {
        key = null;
      }),
    },
    random: (n) => new Uint8Array(n).fill(7),
  });
  return { box, touched };
}

function demoPhone(app: FakeHomeApp): HomeDevice {
  return {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'demo',
    phoneName: () => 'Phone',
    demo: { app, whombat: { device: 'demo-whombat', name: 'Home Whombat' } },
  };
}

const shown: { here: HomeBoxHere | null } = { here: null };
function Probe() {
  shown.here = useContext(HomeBoxHereContext);
  return null;
}

afterEach(() => {
  dropAllHeldHomeBoxes();
  setHomeStartSecureBoxForTests(null);
  shown.here = null;
});

describe('a demo home’s pages on the demo’s made-up phone', () => {
  it('open, show and forget the home without touching the phone’s encrypted start snapshots', async () => {
    const phone = phoneStore();
    setHomeStartSecureBoxForTests(phone.box);
    store.calls.length = 0;
    const app = createFakeHomeApp({ as: 'owner' });
    const device = demoPhone(app);

    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxScope box={app.box}>
          <Probe />
        </HomeBoxScope>
      </HomeDeviceContext.Provider>,
    );
    try {
      await vi.waitFor(() => expect(shown.here?.state.phase).toBe('open'));
      // Past the moment the phone's own pool saves a start (400 ms after it changes).
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      await act(async () => {
        shown.here?.forget();
      });
    } finally {
      await screen.unmount();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(store.calls).toEqual([]);
    expect(phone.touched).toEqual([]);
  });
});
