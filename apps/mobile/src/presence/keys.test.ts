import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'after-first-unlock' }));

const { createPresenceKeyStore } = await import('./keys');

function memoryStore() {
  const items = new Map<string, string>();
  return {
    items,
    get: async (k: string) => items.get(k) ?? null,
    set: async (k: string, v: string) => {
      items.set(k, v);
    },
    remove: async (k: string) => {
      items.delete(k);
    },
  };
}

describe('the phone’s presence-only keys', () => {
  it('makes one key per house, keeps it, and deletes it', async () => {
    const store = memoryStore();
    const keys = createPresenceKeyStore(store);
    const home = await keys.ensure('org_a/dev_home');
    expect(home?.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(await keys.ensure('org_a/dev_home')).toEqual(home);
    expect((await keys.read('org_a/dev_home'))?.peerId).toBe(home?.peerId);
    const work = await keys.ensure('org_a/dev_work');
    expect(work?.peerId).not.toBe(home?.peerId);
    // The keystore allows only letters, digits, dots, dashes and underscores in a name.
    for (const name of store.items.keys()) expect(name).toMatch(/^[A-Za-z0-9._-]+$/);
    await keys.remove('org_a/dev_home');
    expect(await keys.read('org_a/dev_home')).toBeNull();
    expect((await keys.read('org_a/dev_work'))?.peerId).toBe(work?.peerId);
  });

  it('reads nothing while the keystore can’t be read', async () => {
    const keys = createPresenceKeyStore({
      get: async () => {
        throw new Error('locked');
      },
      set: async () => {
        throw new Error('locked');
      },
      remove: async () => {},
    });
    expect(await keys.read('org_a/dev_home')).toBeNull();
    expect(await keys.ensure('org_a/dev_home')).toBeNull();
  });
});
