import { describe, expect, it, vi } from 'vitest';
import type { WhombatPoolSnapshot } from '../unified/types';
import { type BroadcastChannelLike, createTabCoordinator, type WebLocksLike } from './tabPool';

function makeBroadcastBus() {
  const channels = new Set<BroadcastChannelLike>();
  return {
    createChannel(): BroadcastChannelLike {
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage(data) {
          for (const other of channels) {
            if (other !== ch) other.onmessage?.({ data });
          }
        },
        close() {
          channels.delete(ch);
        },
      };
      channels.add(ch);
      return ch;
    },
  };
}

function makeFakeLocks(): WebLocksLike {
  let held = false;
  const queue: (() => void)[] = [];
  const next = () => {
    const fn = queue.shift();
    if (fn) fn();
  };
  return {
    request(_name, _opts, cb) {
      return new Promise<void>((resolve, reject) => {
        const run = () => {
          held = true;
          Promise.resolve(cb({ name: _name }))
            .then(() => {
              held = false;
              resolve();
              next();
            })
            .catch((err) => {
              held = false;
              reject(err);
              next();
            });
        };
        if (!held) run();
        else queue.push(run);
      });
    },
  };
}

const SAMPLE: WhombatPoolSnapshot = {
  device: 'home',
  name: 'Home',
  burrowSlug: 'home',
  purpose: 'home',
  accent: 'green',
  isolationRisk: 'standard',
  host: 'home.whombat.app',
  assistantName: 'Dusty',
  status: 'open',
  waitingCount: 2,
  unreadChatCount: 1,
  needsYou: [],
  conversations: [],
  homeChats: [],
  updatedAt: '2026-12-05T10:00:00Z',
  error: null,
  focused: true,
};

describe('createTabCoordinator', () => {
  it('elects one leader, broadcasts snapshots to follower tabs, and fails over on leader close', async () => {
    const bus = makeBroadcastBus();
    const locks = makeFakeLocks();

    const leaderChangesA: boolean[] = [];
    const leaderChangesB: boolean[] = [];
    const receivedByB: (readonly WhombatPoolSnapshot[])[] = [];

    const tabA = createTabCoordinator({
      createChannel: () => bus.createChannel(),
      locks,
      onLeaderChange: (l) => leaderChangesA.push(l),
      onSnapshots: () => {},
      getSnapshots: () => [SAMPLE],
    });

    await vi.waitFor(() => expect(tabA.isLeader()).toBe(true));
    expect(leaderChangesA).toEqual([true]);

    const tabB = createTabCoordinator({
      createChannel: () => bus.createChannel(),
      locks,
      onLeaderChange: (l) => leaderChangesB.push(l),
      onSnapshots: (s) => receivedByB.push(s),
      getSnapshots: () => [],
    });

    // Tab B starts as follower and immediately gets Tab A's snapshot via hello.
    expect(tabB.isLeader()).toBe(false);
    expect(leaderChangesB).toEqual([]);
    expect(receivedByB).toHaveLength(1);
    expect(receivedByB[0]?.[0]).toMatchObject({ device: 'home', waitingCount: 2, focused: false });

    // Leader publishes updates to followers.
    tabA.publish([{ ...SAMPLE, waitingCount: 5 }]);
    expect(receivedByB).toHaveLength(2);
    expect(receivedByB[1]?.[0]?.waitingCount).toBe(5);

    // Closing Tab A automatically promotes Tab B to leader.
    tabA.close();
    await vi.waitFor(() => expect(tabB.isLeader()).toBe(true));
    expect(leaderChangesB).toEqual([true]);

    tabB.close();
  });

  it('runs standalone as leader when Web Locks or BroadcastChannel are unavailable', () => {
    const onLeader = vi.fn();
    const coord = createTabCoordinator({
      createChannel: () => null,
      locks: null,
      onLeaderChange: onLeader,
      onSnapshots: () => {},
      getSnapshots: () => [],
    });
    expect(coord.isLeader()).toBe(true);
    expect(onLeader).toHaveBeenCalledWith(true);
    coord.close();
  });

  it('isolates BroadcastChannel names, lock names, and messages across account scopes', async () => {
    const channels = new Map<string, Set<BroadcastChannelLike>>();
    const createChannel = (name: string): BroadcastChannelLike => {
      let set = channels.get(name);
      if (!set) {
        set = new Set();
        channels.set(name, set);
      }
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage(data) {
          for (const other of set ?? []) {
            if (other !== ch) other.onmessage?.({ data });
          }
        },
        close() {
          set?.delete(ch);
        },
      };
      set.add(ch);
      return ch;
    };
    const lockNames: string[] = [];
    const locksByName = new Map<string, WebLocksLike>();
    const scopedLocks: WebLocksLike = {
      request(name, opts, cb) {
        lockNames.push(name);
        let lock = locksByName.get(name);
        if (!lock) {
          lock = makeFakeLocks();
          locksByName.set(name, lock);
        }
        return lock.request(name, opts, cb);
      },
    };

    const receivedB: (readonly WhombatPoolSnapshot[])[] = [];
    const tabA = createTabCoordinator({
      scope: 'acc_a',
      createChannel,
      locks: scopedLocks,
      onLeaderChange: () => {},
      onSnapshots: () => {},
      getSnapshots: () => [SAMPLE],
    });
    const tabB = createTabCoordinator({
      scope: 'acc_b',
      createChannel,
      locks: scopedLocks,
      onLeaderChange: () => {},
      onSnapshots: (s) => receivedB.push(s),
      getSnapshots: () => [],
    });

    await vi.waitFor(() => expect(tabA.isLeader()).toBe(true));
    await vi.waitFor(() => expect(tabB.isLeader()).toBe(true));
    tabA.publish([SAMPLE]);
    expect(receivedB).toEqual([]);
    expect(lockNames.some((n) => n.endsWith(':acc_a'))).toBe(true);
    expect(lockNames.some((n) => n.endsWith(':acc_b'))).toBe(true);

    tabA.close();
    tabB.close();
  });
});
