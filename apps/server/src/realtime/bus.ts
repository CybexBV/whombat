/**
 * In-process realtime bus (ARCHITECTURE "realtime bus"). The commit pipeline publishes committed
 * frames after commit; ephemeral frames (typing, live server metrics, viewer badges) are published directly.
 * The session event log (`managed/events.ts`) is the main listener: it hands frames to the encrypted sessions.
 */
import type { RealtimeEvent } from '@whombat/core';

export interface BusFrame {
  topic: string;
  event: RealtimeEvent;
  /** Signed audit event behind the change, if any. */
  eventId: string | null;
  at: string;
  /** Legacy outbox row id (null for in-memory frames). */
  outboxId: number | null;
}

/** Revoked credentials the hub and collab must apply to live connections immediately. */
export type BusControl =
  /** Managed (MA-04 §6): an endpoint key was revoked; its sessions close and are told to clear caches. */
  | { type: 'endpoint.revoked'; endpointId: string; accountId: string; generation?: number }
  /** Managed: an account's authorization generation moved (a device revoked); its sessions close. */
  | { type: 'authz.changed'; accountId: string; generation: number };

/** Synchronous replay-log erasure notice (tracker erasures, GDPR forget, Home box unpair). */
export interface BusErase {
  burrowId: string;
  runIds?: readonly string[];
  rooms?: readonly string[];
  messageIds?: readonly string[];
  /** Purge all buffered `homebox:<burrowId>` live events when a Home box is unpaired. */
  homebox?: boolean;
}

type Listener<T> = (value: T) => void;

/** Ephemeral or external-box frame types that never mutate Postgres state or advance read-cache revisions. */
const REVISION_IGNORED_EVENTS: ReadonlySet<string> = new Set(['typing', 'hosts.metrics', 'homeBox.message']);

export class RealtimeBus {
  private readonly frames = new Set<Listener<BusFrame>>();
  private readonly controls = new Set<Listener<BusControl>>();
  private readonly erasers = new Set<Listener<BusErase>>();
  private rev = 0;
  private subscriberCounters = new Set<(topic: string) => boolean>();
  private legacySubscriberCounters = new Set<(topic: string) => boolean>();

  publish(frame: BusFrame): void {
    if (!REVISION_IGNORED_EVENTS.has(frame.event.type)) {
      this.rev += 1;
    }
    for (const listener of this.frames) {
      try {
        listener(frame);
      } catch {
        // A broken listener must not stop fan-out to the others.
      }
    }
  }

  control(message: BusControl): void {
    this.rev += 1;
    for (const listener of this.controls) {
      try {
        listener(message);
      } catch {
        // ignore
      }
    }
  }

  /** Bumps the global revision when a committed mutation emits no synchronous realtime frame. */
  bumpRevision(): void {
    this.rev += 1;
  }

  /** Synchronously erases matching frames from every in-memory replay log listener. */
  erase(spec: BusErase): void {
    this.rev += 1;
    for (const listener of this.erasers) {
      try {
        listener(spec);
      } catch {
        // ignore
      }
    }
  }

  onFrame(listener: Listener<BusFrame>): () => void {
    this.frames.add(listener);
    return () => this.frames.delete(listener);
  }

  onControl(listener: Listener<BusControl>): () => void {
    this.controls.add(listener);
    return () => this.controls.delete(listener);
  }

  onErase(listener: Listener<BusErase>): () => void {
    this.erasers.add(listener);
    return () => this.erasers.delete(listener);
  }

  /** Registers a predicate that reports whether any live session currently subscribes to `topic`. */
  registerSubscriberCheck(check: (topic: string) => boolean): () => void {
    this.subscriberCounters.add(check);
    return () => this.subscriberCounters.delete(check);
  }

  /** True when at least one active session subscribes to `topic`. */
  hasTopicSubscribers(topic: string): boolean {
    for (const check of this.subscriberCounters) {
      if (check(topic)) return true;
    }
    return false;
  }

  /** Registers a predicate that reports whether any pre-5.103 session currently subscribes to `topic`. */
  registerLegacySubscriberCheck(check: (topic: string) => boolean): () => void {
    this.legacySubscriberCounters.add(check);
    return () => this.legacySubscriberCounters.delete(check);
  }

  /** True when at least one active pre-5.103 session subscribes to `topic`. */
  hasLegacySubscribers(topic: string): boolean {
    for (const check of this.legacySubscriberCounters) {
      if (check(topic)) return true;
    }
    return false;
  }

  /** Global monotonic revision bumped on every non-ephemeral frame, control, erasure, or zero-frame commit. */
  globalRevision(): number {
    return this.rev;
  }
}
