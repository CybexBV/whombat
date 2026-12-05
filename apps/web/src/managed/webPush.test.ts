import type { WhombatClient } from '@whombat/client';
import { forgetAppliance } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBoxWebPush, hasSavedBoxPush, localPushStore } from './webPush';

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
});
