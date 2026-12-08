import type { WhombatClient } from '@whombat/client';
import { describe, expect, it, vi } from 'vitest';
import { hostedBoxPush } from './ApplianceApp';

describe('a box’s own notifications on app.whombat.com', () => {
  it('count a Whombat added while this one stays open: only turning off is offered then', async () => {
    const data = new Map<string, string>();
    const store = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    const register = vi.fn(async () => ({ status: 'ok' as const, data: { device: { id: 'dev_push' } } }));
    const remove = vi.fn(async () => ({ status: 'ok' as const }));
    const client = {
      devices: { vapidKey: async () => ({ publicKey: 'vapid-key' }), register, remove },
    } as unknown as WhombatClient;
    const sub = { endpoint: 'https://push.example/box', keys: { p256dh: 'p', auth: 'a' } };
    let others = false;
    const push = hostedBoxPush({ client, device: 'box_1', hasOthers: () => others, store });

    // Alone: notifications can be turned on.
    expect(await push.vapidKey()).toBe('vapid-key');
    await push.enable(sub);
    expect(register).toHaveBeenCalledTimes(1);
    expect(await push.registered(sub.endpoint)).toBe(true);

    // A second Whombat is added: the earlier subscription is still seen and can be turned off, never on again.
    others = true;
    expect(await push.registered(sub.endpoint)).toBe(true);
    await expect(push.enable(sub)).rejects.toThrow();
    expect(register).toHaveBeenCalledTimes(1);
    await push.disable();
    expect(remove).toHaveBeenCalledWith({ params: { deviceId: 'dev_push' } });
    expect(await push.vapidKey()).toBeNull();
  });
});
