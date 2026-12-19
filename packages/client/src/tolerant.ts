/**
 * Tolerant decoding for screens and realtime events. UI-only helpers live in `tolerant-ui.ts` so boot session
 * operations never pull the realtime event contract barrel.
 */
import {
  REALTIME_EVENT_TOPICS,
  type RealtimeEvent,
  RealtimeEvent as RealtimeEventSchema,
} from '@whombat/core/contracts';
import { decodeForUi } from './tolerant-ui';

export * from './tolerant-ui';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export type EventDecode =
  | { kind: 'event'; event: RealtimeEvent }
  /** An event type only a newer app knows: skipped quietly (nothing here shows it). */
  | { kind: 'unknown'; type: string }
  /** Not an event at all, or a known type that doesn't match even tolerantly. */
  | { kind: 'invalid' };

const KNOWN_EVENT_TYPES = new Set(Object.keys(REALTIME_EVENT_TOPICS));

/** One realtime event of a session subscription, tolerantly. */
export function decodeRealtimeEvent(value: unknown): EventDecode {
  const type = isObject(value) ? value.type : undefined;
  if (typeof type !== 'string') return { kind: 'invalid' };
  if (!KNOWN_EVENT_TYPES.has(type)) return { kind: 'unknown', type };
  const r = decodeForUi(RealtimeEventSchema, value);
  return r.ok ? { kind: 'event', event: r.data } : { kind: 'invalid' };
}
