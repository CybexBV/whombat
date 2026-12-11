/**
 * `createSessionRealtime(session)` — the `Realtime` interface (what every hook and cache reducer uses) over
 * appliance-session subscriptions instead of the `/ws` socket (AP-11). Differences to the socket:
 *
 * - One session subscription holds every topic (ref-counted exactly like the socket). When the appliance resumes
 *   from its cursor after a reconnect, no refetch is needed.
 * - A fresh subscription, a newly acknowledged topic, or `snapshot_required` invalidates the affected reads.
 * - `session()` (burrow and principal for the cache reducers) comes from the held `burrow:` and `me:` topics.
 */
import { parseTopic, type RealtimeEvent, type RealtimeEventOf, type RealtimeEventType } from '@whombat/core';
import type { EventFrame, Realtime, RealtimeError, RealtimeStatus, ResyncSignal } from '../realtime/realtime';
import { decodeRealtimeEvent } from '../tolerant';
import { guardListeners, type ListenerErrorHook } from './listeners';
import type { ApplianceSession, ConnectionState, SessionSubscription } from './types';

export interface SessionRealtimeOptions {
  /** Decode events with the contract schema, tolerantly (default true). */
  validate?: boolean;
  /** What a listener threw (`listeners.ts`): the others still hear and the connection stays. Default: the console. */
  onListenerError?: ListenerErrorHook;
}

function statusOf(state: ConnectionState, everOpen: boolean): RealtimeStatus {
  switch (state.status) {
    case 'idle':
      return 'idle';
    case 'connecting':
      return everOpen ? 'reconnecting' : 'connecting';
    case 'open':
      return 'open';
    case 'reconnecting':
      return 'reconnecting';
    case 'closed':
      return 'closed';
  }
}

export function createSessionRealtime(
  session: ApplianceSession,
  options: SessionRealtimeOptions = {},
): Realtime {
  const validate = options.validate ?? true;
  const refs = new Map<string, number>();
  let sub: SessionSubscription | null = null;
  let seq = 0;
  let everOpen = session.state().status === 'open';
  let ready = false;
  let covered = new Set<string>();
  let offState: (() => void) | null = null;

  const listeners = {
    event: new Set<(event: RealtimeEvent, frame: EventFrame) => void>(),
    typed: new Map<RealtimeEventType, Set<(event: never, frame: EventFrame) => void>>(),
    status: new Set<(status: RealtimeStatus) => void>(),
    resync: new Set<(signal: ResyncSignal) => void>(),
    error: new Set<(error: RealtimeError) => void>(),
  };
  const call = guardListeners(options.onListenerError);
  const emit = <T>(set: Set<(v: T) => void>, v: T) => {
    for (const l of [...set]) call('realtime', l, v);
  };

  function resync(signal: ResyncSignal) {
    if (signal.topics.length) emit(listeners.resync, signal);
  }

  function ensureSub() {
    if (sub) {
      sub.setTopics([...refs.keys()]);
      return;
    }
    if (!refs.size) return;
    ready = false;
    covered.clear();
    sub = session.subscribe([...refs.keys()], {
      onEvent(e) {
        let event: RealtimeEvent;
        if (validate) {
          // Tolerantly (AP-255): an event type only a newer app knows is skipped quietly; an unknown card or list
          // item inside a known one is left out or replaced, not the event.
          const decoded = decodeRealtimeEvent(e.event);
          if (decoded.kind === 'unknown') return;
          if (decoded.kind === 'invalid') {
            emit(listeners.error, { kind: 'bad_frame', raw: JSON.stringify(e.event) });
            // Its change is lost (the cursor moved past it): what its topic feeds is read again, as after a gap.
            if (refs.has(e.topic)) resync({ reason: 'gap', topics: [e.topic] });
            return;
          }
          event = decoded.event;
        } else event = e.event as RealtimeEvent;
        if (!refs.has(e.topic)) return;
        seq += 1;
        const frame = {
          op: 'event',
          topic: e.topic,
          event,
          seq,
          eventId: e.cursor ?? `live-${seq}`,
          at: e.at,
        } as EventFrame;
        let heard = true;
        for (const l of [...listeners.event]) heard = call('event', l, event, frame) && heard;
        const typed = listeners.typed.get(event.type);
        if (typed) for (const l of [...typed]) heard = call('event', l, event as never, frame) && heard;
        // A listener that threw lost this change (the cursor is past it): its topic is read again, as after a gap.
        if (!heard && refs.has(e.topic)) resync({ reason: 'gap', topics: [e.topic] });
      },
      onSnapshotRequired({ topics }) {
        // After reconnect this can name the whole request. Added topics catch up when they are acknowledged.
        const affected = topics.filter((t) => refs.has(t) && (!ready || covered.has(t)));
        resync({ reason: 'snapshot', topics: affected });
      },
      onReady({ resumed, topics, denied }) {
        const reason = ready ? 'reconnect' : 'snapshot';
        if (!resumed) seq = 0;
        ready = true;
        const current = new Set(
          [...(topics ?? refs.keys())].filter(
            (topic) => refs.has(topic) && !denied.some((entry) => entry.topic === topic),
          ),
        );
        // The shared cursor can have passed events on topics we weren't following. A fresh subscription has no
        // history to replay at all. In both cases reload the affected reads once these topics are live.
        // An older session can acknowledge a previous topic set. Refresh again with each acknowledgment it sends.
        const missed = [...current].filter(
          (topic) => topics === undefined || !resumed || !covered.has(topic),
        );
        covered = current;
        resync({ reason: resumed ? 'snapshot' : reason, topics: missed });
      },
    });
  }

  function watchState() {
    if (offState) return;
    let last = statusOf(session.state(), everOpen);
    offState = session.onState((s) => {
      if (s.status === 'open') everOpen = true;
      const next = statusOf(s, everOpen);
      if (next !== last) {
        last = next;
        emit(listeners.status, next);
      }
    });
  }

  function heldSession(): { burrowId: string; principalId: string } | null {
    let burrowId: string | null = null;
    let principalId: string | null = null;
    for (const topic of refs.keys()) {
      const t = parseTopic(topic);
      if (t?.kind === 'burrow') burrowId = t.id;
      else if (t?.kind === 'me') principalId = t.id;
    }
    return burrowId && principalId ? { burrowId, principalId } : null;
  }

  const add = <T>(set: Set<T>, l: T) => {
    set.add(l);
    return () => {
      set.delete(l);
    };
  };

  return {
    connect() {
      watchState();
      session.connect();
      ensureSub();
    },
    disconnect() {
      sub?.close();
      sub = null;
      offState?.();
      offState = null;
    },
    reconnectNow: () => session.reconnectNow(),
    status: () => statusOf(session.state(), everOpen),
    session: heldSession,
    subscribe(input) {
      const list = [...new Set(typeof input === 'string' ? [input] : input)];
      for (const topic of list) if (!parseTopic(topic)) throw new Error(`Invalid realtime topic "${topic}"`);
      let changed = false;
      for (const topic of list) {
        const count = refs.get(topic) ?? 0;
        refs.set(topic, count + 1);
        if (count === 0) changed = true;
      }
      if (changed && offState) ensureSub();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        let removed = false;
        for (const topic of list) {
          const count = (refs.get(topic) ?? 1) - 1;
          if (count > 0) refs.set(topic, count);
          else {
            refs.delete(topic);
            covered.delete(topic);
            removed = true;
          }
        }
        if (removed && sub) {
          if (refs.size) sub.setTopics([...refs.keys()]);
          else {
            sub.close();
            sub = null;
          }
        }
      };
    },
    topics: () => [...refs.keys()],
    lastSeq: () => (seq ? seq : undefined),
    on<T extends RealtimeEventType>(
      type: T,
      listener: (event: RealtimeEventOf<T>, frame: EventFrame) => void,
    ) {
      let set = listeners.typed.get(type);
      if (!set) {
        set = new Set();
        listeners.typed.set(type, set);
      }
      const l = listener as (event: never, frame: EventFrame) => void;
      set.add(l);
      return () => {
        set.delete(l);
      };
    },
    onEvent: (l) => add(listeners.event, l),
    onStatus: (l) => add(listeners.status, l),
    onResync: (l) => add(listeners.resync, l),
    onError: (l) => add(listeners.error, l),
  };
}
