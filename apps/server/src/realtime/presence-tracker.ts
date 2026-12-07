/**
 * Whether the person is at a screen — the box's own (docs/decisions/essentials-conversations.md EC-27; one-person.md
 * OP-S14). One entry per live connection of the person in a burrow (a managed session once it follows the burrow): a
 * new connection is `active`, `idle` after `IDLE_AFTER_MS` (10 minutes); its close ends it. Nothing is published:
 * contracts 3.0 have no presence between people, so it only holds a push while the person is at a screen (NT-17) and
 * speeds up the GitHub poller while they are around (PL-01).
 *
 * It also keeps what each of the person's devices has on screen (`viewing.set`, Whombat notifications.md): a push for a
 * message they are reading there stays back. One view per device, the latest it sent; it goes when every connection that
 * sent it closed.
 *
 * In-process: a restart forgets the person's connections until their clients connect again.
 */
import { type Clock, systemClock } from '../lib/time';
import type { RealtimeBus } from './bus';

/** What the person's connections in a burrow say. */
export type PresenceState = 'active' | 'idle' | 'offline';

/** A connection without a new one this long counts as idle. */
export const IDLE_AFTER_MS = 10 * 60_000;

interface Connection {
  burrowId: string;
  principalId: string;
  state: Exclude<PresenceState, 'offline'>;
  lastActiveAt: number;
  /** An app that says what it has on screen: the push hold reads its view, not when it opened. */
  reportsViewing: boolean;
}

/** What one device has on screen: a conversation and the thread open in it (null for its main list). */
export interface ScreenView {
  conversationId: string;
  threadRootId: string | null;
}

interface DeviceView extends ScreenView {
  principalId: string;
  /** The connections (key prefixes) that sent it; the view goes when the last one closes. */
  connections: Set<string>;
}

/** How often quiet connections are looked for. */
const SWEEP_MS = 30_000;

export class PresenceTracker {
  private readonly conns = new Map<string, Connection>();
  /** By endpoint (device). */
  private readonly views = new Map<string, DeviceView>();
  private readonly listeners = new Set<(burrowId: string) => void>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly clock: Clock = systemClock,
    readonly idleAfterMs = IDLE_AFTER_MS,
  ) {}

  /** A principal's presence now, the liveliest of its connections (`offline` without any). */
  stateOf(principalId: string): PresenceState {
    let state: PresenceState = 'offline';
    for (const c of this.conns.values()) {
      if (c.principalId !== principalId) continue;
      if (c.state === 'active') return 'active';
      state = 'idle';
    }
    return state;
  }

  /**
   * Whether one of the person's connections from an app that doesn't say what it has on screen opened in the last
   * `withinMs`: they are at a screen right now (NT-17). An app that says it is read by `isViewing` instead.
   */
  activeWithin(principalId: string, withinMs: number): boolean {
    const cutoff = this.now() - withinMs;
    for (const c of this.conns.values())
      if (
        c.principalId === principalId &&
        !c.reportsViewing &&
        c.state === 'active' &&
        c.lastActiveAt >= cutoff
      )
        return true;
    return false;
  }

  /**
   * What a device has on screen now, sent over the connection `prefix` (null: nothing). The latest wins; the view is
   * kept while a connection that sent it is open.
   */
  setViewing(prefix: string, endpointId: string, principalId: string, view: ScreenView | null): void {
    if (!view) {
      this.views.delete(endpointId);
      return;
    }
    const before = this.views.get(endpointId);
    const connections = before && before.principalId === principalId ? before.connections : new Set<string>();
    connections.add(prefix);
    this.views.set(endpointId, {
      principalId,
      conversationId: view.conversationId,
      threadRootId: view.threadRootId,
      connections,
    });
  }

  /** Whether one of the person's devices shows this conversation's main list (`threadRootId` null) or this thread. */
  isViewing(principalId: string, conversationId: string, threadRootId: string | null): boolean {
    for (const v of this.views.values())
      if (
        v.principalId === principalId &&
        v.conversationId === conversationId &&
        v.threadRootId === threadRootId
      )
        return true;
    return false;
  }

  /** What each of the person's devices shows now (one view per device), for the assistant to say why a push waited. */
  viewsOf(principalId: string): ScreenView[] {
    const out: ScreenView[] = [];
    for (const v of this.views.values())
      if (v.principalId === principalId)
        out.push({ conversationId: v.conversationId, threadRootId: v.threadRootId });
    return out;
  }

  /** Whether someone is active in a burrow now. */
  activeIn(burrowId: string): boolean {
    for (const c of this.conns.values()) if (c.burrowId === burrowId && c.state === 'active') return true;
    return false;
  }

  /** Called with the burrow whenever a connection there opens (the person is back). */
  onActive(listener: (burrowId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A person's connection opened (active). Connecting a key that is there already makes it active again. */
  connect(
    key: string,
    burrowId: string,
    principalId: string,
    options: { reportsViewing?: boolean } = {},
  ): void {
    this.conns.set(key, {
      burrowId,
      principalId,
      state: 'active',
      lastActiveAt: this.now(),
      reportsViewing: options.reportsViewing === true,
    });
    this.arm();
    for (const listener of this.listeners) listener(burrowId);
  }

  /** A connection closed. */
  disconnect(key: string): void {
    if (!this.conns.delete(key)) return;
    if (this.conns.size === 0) this.disarm();
  }

  /**
   * Every connection whose key starts with `prefix` closed (a managed session's, one per burrow); a view only it sent
   * goes with it.
   */
  disconnectAll(prefix: string): void {
    for (const key of [...this.conns.keys()]) if (key.startsWith(prefix)) this.disconnect(key);
    for (const [endpointId, v] of [...this.views]) {
      if (!v.connections.delete(prefix)) continue;
      if (v.connections.size === 0) this.views.delete(endpointId);
    }
  }

  /** Whether a connection is tracked. */
  has(key: string): boolean {
    return this.conns.has(key);
  }

  /** Connections quiet for `idleAfterMs` become idle (on a timer; tests call it directly). */
  sweep(): void {
    const cutoff = this.now() - this.idleAfterMs;
    for (const c of this.conns.values())
      if (c.state === 'active' && c.lastActiveAt <= cutoff) c.state = 'idle';
  }

  close(): void {
    this.disarm();
    this.conns.clear();
    this.views.clear();
    this.listeners.clear();
  }

  private now(): number {
    return this.clock().getTime();
  }

  private arm(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  private disarm(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

const trackers = new WeakMap<RealtimeBus, PresenceTracker>();

/** The tracker of a service container's bus, started on first use. */
export function presenceFor(services: { bus: RealtimeBus; clock?: Clock }): PresenceTracker {
  let tracker = trackers.get(services.bus);
  if (!tracker) {
    tracker = new PresenceTracker(services.clock ?? systemClock);
    trackers.set(services.bus, tracker);
  }
  return tracker;
}
