import { createRegistry, type KnownAppliance, type SyncStorage } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { reconcileLinkBoxes } from './reconcileLinkBoxes';

function memoryStorage(): SyncStorage {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

const PEER_A = '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur';
const PEER_B = '12D3KooWL5CwJEBgmppYtiR2P3q98CeevSdNHGEttoqzNqfF2Ugn';

function boxRecord(overrides: Partial<KnownAppliance> = {}): KnownAppliance {
  return {
    device: PEER_A,
    orgId: '',
    name: 'Home',
    peerId: PEER_A,
    pinSource: 'passkey',
    enrolled: true,
    kitPending: false,
    ownAddress: 'https://old-name.whombat.app/',
    ...overrides,
  };
}

describe('reconcileLinkBoxes', () => {
  it('refreshes ownAddress when an already-migrated box was renamed', () => {
    const registry = createRegistry('acc-1', memoryStorage());
    const box = boxRecord({ device: 'wb-1111-2222-3333', ownAddress: 'https://old-name.whombat.app/' });
    registry.put(box);
    const move = vi.fn();

    const changed = reconcileLinkBoxes(
      registry,
      [box],
      [{ device: 'wb-1111-2222-3333', host: 'new-name.whombat.app' }],
      move,
    );

    expect(changed).toBe(true);
    expect(registry.get('wb-1111-2222-3333')?.ownAddress).toBe('https://new-name.whombat.app/');
    expect(move).not.toHaveBeenCalled();
  });

  it('migrates peerId device key and refreshes ownAddress when matching via leaving.host', () => {
    const registry = createRegistry('acc-1', memoryStorage());
    const box = boxRecord({ device: PEER_A, peerId: PEER_A, ownAddress: 'https://old-name.whombat.app/' });
    registry.put(box);
    registry.setLastUsed(PEER_A);
    const move = vi.fn();

    const changed = reconcileLinkBoxes(
      registry,
      [box],
      [
        {
          device: 'wb-1111-2222-3333',
          host: 'new-name.whombat.app',
          leaving: { host: 'old-name.whombat.app' },
        },
      ],
      move,
    );

    expect(changed).toBe(true);
    expect(registry.get(PEER_A)).toBeUndefined();
    expect(registry.get('wb-1111-2222-3333')).toMatchObject({
      device: 'wb-1111-2222-3333',
      peerId: PEER_A,
      ownAddress: 'https://new-name.whombat.app/',
    });
    expect(registry.lastUsed()).toBe('wb-1111-2222-3333');
    expect(move).toHaveBeenCalledWith(PEER_A, 'wb-1111-2222-3333');
  });

  it('returns false and leaves records untouched when addresses already match', () => {
    const registry = createRegistry('acc-1', memoryStorage());
    const box = boxRecord({ device: 'wb-1111-2222-3333', ownAddress: 'https://home.whombat.app/' });
    registry.put(box);
    const move = vi.fn();

    const changed = reconcileLinkBoxes(
      registry,
      [box],
      [{ device: 'wb-1111-2222-3333', host: 'home.whombat.app' }],
      move,
    );

    expect(changed).toBe(false);
    expect(registry.get('wb-1111-2222-3333')?.ownAddress).toBe('https://home.whombat.app/');
  });

  it('refuses migration when the target device ID is pinned to a different PeerId', () => {
    const registry = createRegistry('acc-1', memoryStorage());
    const local = boxRecord({ device: PEER_A, peerId: PEER_A, ownAddress: 'https://home.whombat.app/' });
    const other = boxRecord({
      device: 'wb-1111-2222-3333',
      peerId: PEER_B,
      ownAddress: 'https://other.whombat.app/',
    });
    registry.put(local);
    registry.put(other);
    const move = vi.fn();

    const changed = reconcileLinkBoxes(
      registry,
      [local],
      [{ device: 'wb-1111-2222-3333', host: 'home.whombat.app' }],
      move,
    );

    expect(changed).toBe(false);
    expect(registry.get('wb-1111-2222-3333')?.peerId).toBe(PEER_B);
    expect(move).not.toHaveBeenCalled();
  });
});
