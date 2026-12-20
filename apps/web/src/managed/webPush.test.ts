import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { WhombatClient } from '@whombat/client';
import { forgetAppliance, pushFromCode } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGNED_OUT_KEY, watchSignOutElsewhere } from '../app/boot/signedOutElsewhere';
import {
  BOX_LINK_PUSH_HANDLE,
  clearPushWhombatNames,
  createBoxLinkWebPush,
  createBoxWebPush,
  HOME_PUSH_ICON,
  hasSavedBoxPush,
  localPushStore,
  pushBoxNames,
  readPushDeviceMapSync,
  resolvePushFromDevice,
  syncPushWhombatNames,
  WORKER_BOX_ENTRIES,
  WORKER_CACHE,
} from './webPush';

describe('the saved push registration when local storage can’t be reached (AP-594)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads as none and forgetting a Whombat still finishes', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    const store = localPushStore();
    await expect(store.get()).resolves.toBeNull();
    await expect(forgetAppliance(store, 'dev_1')).resolves.toBeUndefined();
  });

  it('a registration that can’t be saved is refused, not pretended', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    const store = localPushStore();
    await expect(
      store.set({
        platform: 'webpush',
        address: 'https://push.example/1',
        handle: 'h'.repeat(22),
        appliances: [],
      }),
    ).rejects.toThrow();
    await expect(store.get()).resolves.toBeNull();
  });

  it('scopes box-direct web push registrations per applianceId on shared origins', async () => {
    const data = new Map<string, string>();
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    const fakeClient = (deviceId: string) =>
      ({
        devices: {
          vapidKey: async () => ({ publicKey: 'vapid-key' }),
          register: async () => ({ status: 'ok' as const, data: { device: { id: deviceId } } }),
          remove: vi.fn(async () => ({ status: 'ok' as const })),
        },
      }) as unknown as WhombatClient;

    const clientA = fakeClient('dev_push_a');
    const clientB = fakeClient('dev_push_b');
    const pushA = createBoxWebPush({ client: clientA, applianceId: 'box_a', store });
    const pushB = createBoxWebPush({ client: clientB, applianceId: 'box_b', store });
    const sub = { endpoint: 'https://push.example/shared', keys: { p256dh: 'p', auth: 'a' } };

    await pushA.enable(sub);
    expect(await pushA.registered(sub.endpoint)).toBe(true);
    expect(await pushB.registered(sub.endpoint)).toBe(false);

    await pushB.disable();
    expect(clientB.devices.remove).not.toHaveBeenCalled();
    expect(await pushA.registered(sub.endpoint)).toBe(true);
  });

  it('preserves the legacy box-page storage key and allows disabling an existing subscription in disableOnly mode', async () => {
    const data = new Map<string, string>();
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    const remove = vi.fn(async () => ({ status: 'ok' as const }));
    const client = {
      devices: {
        vapidKey: async () => ({ publicKey: 'vapid-key' }),
        register: async () => ({ status: 'ok' as const, data: { device: { id: 'dev_push_legacy' } } }),
        remove,
      },
    } as unknown as WhombatClient;
    const sub = { endpoint: 'https://push.example/box', keys: { p256dh: 'p', auth: 'a' } };

    // Box's own page (no applianceId) uses legacy `whombat:box-push`.
    const boxPagePush = createBoxWebPush({ client, store });
    await boxPagePush.enable(sub);
    expect(data.has('whombat:box-push')).toBe(true);
    expect(hasSavedBoxPush(undefined, store)).toBe(true);

    // Account-free single-box subscription on app.whombat.com stays disable-able after adding a second box.
    const singleHosted = createBoxWebPush({ client, applianceId: 'box_1', store });
    await singleHosted.enable(sub);
    expect(hasSavedBoxPush('box_1', store)).toBe(true);

    const disableOnly = createBoxWebPush({ client, applianceId: 'box_1', disableOnly: true, store });
    expect(await disableOnly.vapidKey()).toBe('vapid-key');
    expect(await disableOnly.registered(sub.endpoint)).toBe(true);
    await expect(disableOnly.enable(sub)).rejects.toThrow();
    await disableOnly.disable();
    expect(remove).toHaveBeenCalledWith({ params: { deviceId: 'dev_push_legacy' } });
    expect(hasSavedBoxPush('box_1', store)).toBe(false);
    expect(await disableOnly.vapidKey()).toBeNull();
  });

  it('registers box-proxied webpush via push.token.set and resolves Control device IDs in from codes', async () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    const store = localPushStore(storage);
    const invoke = vi.fn(async (op: string) => {
      if (op === 'push.token.set') return { status: 200, body: { registered: true, device: 'wb-home-42' } };
      return { status: 200, body: { ok: true } };
    });
    const session = {
      state: () => ({ status: 'open', info: { protocol: { major: 5, minor: 89 } } }),
      invoke,
    } as unknown as ApplianceSession;
    const p256dh = 'A'.repeat(87);
    const auth = 'B'.repeat(22);
    const sub = {
      endpoint: 'https://push.example/web-sub',
      expirationTime: null,
      keys: { p256dh, auth },
    };

    const push = createBoxLinkWebPush({
      pushVapidKey: async () => 'control-vapid-key',
      session,
      device: '12D3KooWHomePeer',
      store,
      deviceStorage: storage,
    });
    expect(await push.vapidKey()).toBe('control-vapid-key');
    expect(await push.registered(sub.endpoint)).toBe(false);
    await push.enable(sub);

    expect(invoke).toHaveBeenCalledWith(
      'push.token.set',
      {
        token: {
          platform: 'webpush',
          token: sub.endpoint,
          appId: 'webpush',
          webPush: { p256dh, auth, expirationTime: null },
        },
      },
      expect.any(Object),
    );
    expect(await push.registered(sub.endpoint)).toBe(true);
    expect((await store.get())?.handle).toBe(BOX_LINK_PUSH_HANDLE);
    const deviceMap = readPushDeviceMapSync(storage);
    expect(deviceMap).toEqual({ '12D3KooWHomePeer': 'wb-home-42' });

    // A notification from Control carries `from = pushFromCode(endpoint, 'wb-home-42')`; it resolves to the peerId key.
    const from = pushFromCode(sub.endpoint, 'wb-home-42');
    expect(
      resolvePushFromDevice(sub.endpoint, from, ['12D3KooWHomePeer', '12D3KooWLabPeer'], deviceMap),
    ).toBe('12D3KooWHomePeer');

    await push.disable();
    expect(invoke).toHaveBeenCalledWith('push.token.clear', {}, expect.any(Object));
    expect(await push.registered(sub.endpoint)).toBe(false);
    expect(readPushDeviceMapSync(storage)).toEqual({});
  });

  it('delegates createBoxLinkWebPush to fallback when the Whombat runs protocol minor < 89', async () => {
    const oldSession = {
      state: () => ({ status: 'open', info: { protocol: { major: 5, minor: 88 } } }),
    } as unknown as ApplianceSession;
    const fallback = {
      vapidKey: vi.fn(async () => 'box-vapid'),
      registered: vi.fn(async () => true),
      enable: vi.fn(async () => {}),
      disable: vi.fn(async () => {}),
    };
    const push = createBoxLinkWebPush({
      pushVapidKey: vi.fn(async () => 'control-vapid'),
      session: oldSession,
      device: 'peer-old',
      fallback,
    });
    expect(await push.vapidKey()).toBe('box-vapid');
    expect(await push.registered('https://push.example/1')).toBe(true);
    await push.disable();
    expect(fallback.disable).toHaveBeenCalledTimes(1);
  });
});

describe('each Whombat’s mark on its notifications', () => {
  /** A service worker controlling the page, whose messages the test reads. */
  function controlled() {
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { controller: { postMessage } },
    });
    return postMessage;
  }
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('maps names and local marks to directory and joined senders, and clears both with one box', () => {
    const postMessage = controlled();
    const endpoint = 'https://push.example/sub';
    const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
    const office = { device: 'office', name: 'Office', icon };
    const lab = { device: 'peer-lab', name: 'Lab', icon: null };
    syncPushWhombatNames(endpoint, [office, lab], { office: 'control-office' });
    const direct = pushFromCode(endpoint, 'office');
    const joined = pushFromCode(endpoint, 'control-office');
    expect(postMessage).toHaveBeenCalledWith({
      type: 'whombats',
      names: { [direct]: 'Office', [joined]: 'Office', [pushFromCode(endpoint, lab.device)]: 'Lab' },
      icons: { [direct]: icon, [joined]: icon },
    });
    syncPushWhombatNames(endpoint, [office], {});
    expect(postMessage).toHaveBeenLastCalledWith({ type: 'whombats', names: {}, icons: {} });
  });

  it('shows the same sender that a tap opens while a direct pin migrates to a Control id', () => {
    const endpoint = 'https://push.example/test';
    const boxes = [
      { device: 'box-a', name: 'Office' },
      { device: 'peer-b', name: 'Kitchen' },
    ];
    const map = { 'peer-b': 'box-a' };
    const sender = pushFromCode(endpoint, 'box-a');
    expect(pushBoxNames(endpoint, boxes, map).names[sender]).toBe('Office');
    expect(
      resolvePushFromDevice(
        endpoint,
        sender,
        boxes.map((b) => b.device),
        map,
      ),
    ).toBe('box-a');
    const ambiguous = { 'peer-b': 'old', 'box-a': 'old' };
    expect(pushBoxNames(endpoint, boxes, ambiguous).names[pushFromCode(endpoint, 'old')]).toBeUndefined();
  });

  it('names a home by its own push address with the house, and counts it as a second box', () => {
    const endpoint = 'https://push.example/sub';
    const homeEndpoint = 'https://push.example/home-sub';
    const maps = pushBoxNames(
      endpoint,
      [
        { device: 'office', name: 'Office' },
        { device: 'hbx_dev', name: 'Linden Lane', home: true, endpoint: homeEndpoint },
      ],
      {},
    );
    const home = pushFromCode(homeEndpoint, 'hbx_dev');
    expect(maps.names[home]).toBe('Linden Lane');
    expect(maps.icons[home]).toBe(HOME_PUSH_ICON);
    expect(maps.names[pushFromCode(endpoint, 'office')]).toBe('Office');
  });

  it('still identifies a subscribed home when Whombat notifications are off', () => {
    const sent = controlled();
    const home = {
      device: 'dev_house',
      name: 'Linden Lane',
      home: true,
      endpoint: 'https://push.example.com/home',
    };
    const code = pushFromCode(home.endpoint, home.device);
    syncPushWhombatNames(undefined, [{ device: 'office', name: 'Office' }, home], {});
    expect(sent).toHaveBeenLastCalledWith({
      type: 'whombats',
      names: { [code]: home.name },
      icons: { [code]: HOME_PUSH_ICON },
    });
    syncPushWhombatNames(null, [home], {});
    expect(sent).toHaveBeenLastCalledWith({ type: 'whombats', names: {}, icons: {} });
  });
});

describe('signing out of either product', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
    Reflect.deleteProperty(globalThis, 'caches');
    localStorage.clear();
  });

  it('starts the browser’s other tabs and windows of either product again, never this one', () => {
    const restart = vi.fn();
    const stop = watchSignOutElsewhere(window, { restart });
    clearPushWhombatNames();
    const mark = localStorage.getItem(SIGNED_OUT_KEY);
    expect(mark).toBeTruthy();
    // This page heard its own sign-out; another page that started before it starts again.
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(restart).not.toHaveBeenCalled();
    stop();
    localStorage.setItem(SIGNED_OUT_KEY, 'mark-before-0000');
    const other = watchSignOutElsewhere(window, { restart });
    window.dispatchEvent(new StorageEvent('storage', { key: SIGNED_OUT_KEY, newValue: mark }));
    other();
    expect(restart).toHaveBeenCalledOnce();
  });

  it('empties what the worker kept of the boxes even when no worker runs, and keeps its language', async () => {
    const entries = new Map<string, string>([
      ['/__whombat-locale', 'nl'],
      ...WORKER_BOX_ENTRIES.map((entry) => [entry, '{"code":"Linden Lane"}'] as [string, string]),
    ]);
    const cache = { delete: vi.fn(async (entry: string) => entries.delete(entry)) };
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: { has: async (name: string) => name === WORKER_CACHE, open: async () => cache },
    });
    clearPushWhombatNames();
    await vi.waitFor(() => expect([...entries.keys()]).toEqual(['/__whombat-locale']));
  });

  it('names the worker’s own cache and entries', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../public/sw.js'), 'utf8');
    expect(source).toContain(`const LOCALE_CACHE = '${WORKER_CACHE}';`);
    for (const name of ['WHOMBATS_ENTRY', 'ICONS_ENTRY', 'HOMES_ENTRY'])
      expect(WORKER_BOX_ENTRIES).toContain(source.match(new RegExp(`const ${name} = '([^']+)';`))?.[1]);
    expect(WORKER_BOX_ENTRIES).toHaveLength(3);
  });

  it('makes the worker forget every box’s name, picture and home, and puts this person’s notifications away', async () => {
    const controller = { postMessage: vi.fn() };
    const active = { postMessage: vi.fn() };
    const shown = [{ close: vi.fn() }, { close: vi.fn() }];
    const getRegistration = vi.fn(async () => ({ active, getNotifications: async () => shown }));
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { controller, getRegistration },
    });
    localStorage.setItem('whombat:push-devices', JSON.stringify({ dev_1: 'ctl_1' }));
    clearPushWhombatNames();
    await vi.waitFor(() => expect(shown[1]?.close).toHaveBeenCalledOnce());
    for (const worker of [controller, active]) {
      expect(worker.postMessage).toHaveBeenCalledWith({ type: 'whombats', names: {}, icons: {} });
      expect(worker.postMessage).toHaveBeenCalledWith({ type: 'homes', homes: [] });
    }
    expect(getRegistration).toHaveBeenCalledWith('/sw.js');
    expect(shown[0]?.close).toHaveBeenCalledOnce();
    expect(readPushDeviceMapSync()).toEqual({});
  });

  it('reaches the worker through its registration on a page it doesn’t control yet, once', async () => {
    const active = { postMessage: vi.fn() };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: null,
        getRegistration: async () => ({ active, getNotifications: async () => [] }),
      },
    });
    clearPushWhombatNames();
    await vi.waitFor(() => expect(active.postMessage).toHaveBeenCalledTimes(2));
  });

  it('finishes where service workers are blocked', () => {
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { controller: null, getRegistration: async () => Promise.reject(new DOMException('blocked')) },
    });
    expect(() => clearPushWhombatNames()).not.toThrow();
  });
});
