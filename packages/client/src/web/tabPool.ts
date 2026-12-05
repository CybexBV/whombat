/**
 * Cross-tab coordination for `app.whombat.com`'s multi-Whombat session pool.
 *
 * Keeps one leader tab holding background WebSockets for all Whombats and broadcasts lightweight summary snapshots
 * to follower tabs over `BroadcastChannel`, preventing N open browser tabs from opening N× sockets against each
 * box's per-IP door limit (`DOOR_LIMITS`).
 *
 * Uses `navigator.locks` when available (browser automatically releases the lock on tab crash or close), with a
 * clean fallback where a tab immediately becomes leader when BroadcastChannel or Web Locks are unavailable.
 */

import type { WhombatPoolSnapshot } from '../unified/types';

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

export interface WebLocksLike {
  request(
    name: string,
    options: { mode?: 'exclusive' | 'shared'; ifAvailable?: boolean },
    callback: (lock: unknown | null) => Promise<void> | void,
  ): Promise<void>;
}

export interface TabCoordinatorOptions {
  /**
   * Workspace/account scope key (e.g. accountId + sorted enrolled device IDs). Scopes both the lock and broadcast
   * channel so tabs signed into different accounts or enrollment sets never share a leader or exchange snapshots.
   */
  scope?: string;
  /** Channel name (default `'whombat:session-pool'` or `'whombat:session-pool:<scope>'`). */
  channelName?: string;
  /** Lock name (default `'whombat:session-pool-leader'` or `'whombat:session-pool-leader:<scope>'`). */
  lockName?: string;
  /** Called whenever leadership changes (`true` = this tab owns background sockets). */
  onLeaderChange(leader: boolean): void;
  /** Called on follower tabs when the leader broadcasts fresh summaries. */
  onSnapshots(snapshots: readonly WhombatPoolSnapshot[]): void;
  /** Called on the leader tab when a follower tab asks for the latest snapshots. */
  getSnapshots(): readonly WhombatPoolSnapshot[];
  /** Injectable BroadcastChannel factory for tests. */
  createChannel?: (name: string) => BroadcastChannelLike | null;
  /** Injectable Web Locks API for tests. */
  locks?: WebLocksLike | null;
}

export interface TabCoordinator {
  /** Whether this tab currently holds leadership for background sessions. */
  isLeader(): boolean;
  /** Broadcasts the latest summaries to follower tabs (no-op when not leader). */
  publish(snapshots: readonly WhombatPoolSnapshot[]): void;
  /** Releases leadership and closes the broadcast channel. */
  close(): void;
}

type WireMessage =
  | { type: 'hello'; tabId: string; scope: string }
  | { type: 'snapshots'; tabId: string; scope: string; snapshots: WhombatPoolSnapshot[] };

function defaultChannel(name: string): BroadcastChannelLike | null {
  if (typeof globalThis.BroadcastChannel !== 'function') return null;
  try {
    const raw = new globalThis.BroadcastChannel(name);
    let handler: ((event: { data: unknown }) => void) | null = null;
    return {
      postMessage: (message) => raw.postMessage(message),
      get onmessage() {
        return handler;
      },
      set onmessage(fn) {
        handler = fn;
        raw.onmessage = fn ? (ev) => fn({ data: ev.data }) : null;
      },
      close: () => raw.close(),
    };
  } catch {
    return null;
  }
}

function defaultLocks(): WebLocksLike | null {
  const nav = (globalThis as { navigator?: { locks?: WebLocksLike } }).navigator;
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
}

/** Strips non-cloneable or unnecessary fields before posting snapshots over BroadcastChannel. */
function serializableSnapshots(snapshots: readonly WhombatPoolSnapshot[]): WhombatPoolSnapshot[] {
  return snapshots.map((s) => ({
    ...s,
    focused: false,
    appliance: s.appliance
      ? {
          device: s.appliance.device,
          orgId: s.appliance.orgId,
          name: s.appliance.name,
          peerId: s.appliance.peerId,
          pinSource: s.appliance.pinSource,
          enrolled: s.appliance.enrolled,
          kitPending: s.appliance.kitPending,
          ...(s.appliance.ownAddress !== undefined ? { ownAddress: s.appliance.ownAddress } : {}),
          ...(s.appliance.purpose !== undefined ? { purpose: s.appliance.purpose } : {}),
          ...(s.appliance.accent !== undefined ? { accent: s.appliance.accent } : {}),
        }
      : undefined,
  }));
}

export function createTabCoordinator(options: TabCoordinatorOptions): TabCoordinator {
  const scope = options.scope ?? 'default';
  const channelName =
    options.channelName ?? (options.scope ? `whombat:session-pool:${scope}` : 'whombat:session-pool');
  const lockName =
    options.lockName ??
    (options.scope ? `whombat:session-pool-leader:${scope}` : 'whombat:session-pool-leader');
  const tabId = `tab_${Math.random().toString(36).slice(2, 10)}`;

  const channel = (options.createChannel ?? defaultChannel)(channelName);
  const locks = options.locks !== undefined ? options.locks : defaultLocks();

  let leader = false;
  let closed = false;
  let releaseLock: (() => void) | null = null;

  function setLeader(next: boolean): void {
    if (closed || leader === next) return;
    leader = next;
    options.onLeaderChange(leader);
    if (leader && channel) {
      channel.postMessage({
        type: 'snapshots',
        tabId,
        scope,
        snapshots: serializableSnapshots(options.getSnapshots()),
      } satisfies WireMessage);
    }
  }

  if (channel) {
    channel.onmessage = (event) => {
      if (closed) return;
      const msg = event.data as WireMessage | null;
      if (!msg || typeof msg !== 'object' || msg.tabId === tabId || msg.scope !== scope) return;
      if (msg.type === 'hello' && leader) {
        channel.postMessage({
          type: 'snapshots',
          tabId,
          scope,
          snapshots: serializableSnapshots(options.getSnapshots()),
        } satisfies WireMessage);
      } else if (msg.type === 'snapshots' && !leader && Array.isArray(msg.snapshots)) {
        options.onSnapshots(msg.snapshots);
      }
    };
  }

  if (locks && channel) {
    // Request exclusive lock; the first tab receives it immediately, followers wait and take over automatically if the leader closes.
    void locks
      .request(lockName, { mode: 'exclusive' }, () => {
        if (closed) return;
        setLeader(true);
        return new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
      })
      .catch(() => {
        if (!closed) setLeader(true);
      });
    // Ask any current leader for an immediate summary snapshot while waiting as a follower.
    channel.postMessage({ type: 'hello', tabId, scope } satisfies WireMessage);
  } else {
    // No BroadcastChannel or Web Locks available: run standalone as leader.
    setLeader(true);
  }

  return {
    isLeader() {
      return leader;
    },

    publish(snapshots) {
      if (closed || !leader || !channel) return;
      channel.postMessage({
        type: 'snapshots',
        tabId,
        scope,
        snapshots: serializableSnapshots(snapshots),
      } satisfies WireMessage);
    },

    close() {
      if (closed) return;
      closed = true;
      leader = false;
      releaseLock?.();
      releaseLock = null;
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
    },
  };
}
