/**
 * Internal state trackers and pure helpers supporting `HouseAutomationEngine`:
 * self-change context registry, sliding-hour run limiter, offline notice coalescer,
 * schedule/sun next-fire math, and live alarm status derivation.
 */
import { nextFireAfter } from '../../automations/schedule.js';
import type { HouseCapabilityState } from '../../domain/house.js';
import type { HouseAutomationNotice } from './engine-types.js';
import type {
  HouseAlarmStatus,
  HouseAutomationCapabilityInfo,
  HouseAutomationTrigger,
  HouseSequenceId,
  HouseSpot,
} from './model.js';
import { nextSunEventAfter } from './sun.js';

const HOUR_MS = 3_600_000;
const MAX_REMEMBERED_CONTEXTS = 2000;

export function capKey(deviceId: string, capabilityId: string): string {
  return `${deviceId}:${capabilityId}`;
}

export function runOwnerKey(automationId: string | null, sequenceId: HouseSequenceId | null): string {
  return automationId ? `aut:${automationId}` : `seq:${sequenceId ?? ''}`;
}

export interface ContextOrigin {
  automationId: string | null;
  sequenceId: HouseSequenceId | null;
  createdAt: number;
}

/** Bounded registry mapping action context ids (engine or source) back to the originating automation. */
export class ActionContextRegistry {
  private readonly entries = new Map<string, ContextOrigin>();

  constructor(private readonly ttlMs: number) {}

  register(
    contextId: string,
    automationId: string | null,
    sequenceId: HouseSequenceId | null,
    now: number,
  ): void {
    this.entries.set(contextId, { automationId, sequenceId, createdAt: now });
    if (this.entries.size > MAX_REMEMBERED_CONTEXTS) {
      this.prune(now);
      while (this.entries.size > MAX_REMEMBERED_CONTEXTS) {
        const oldest = this.entries.keys().next().value as string | undefined;
        if (!oldest) break;
        this.entries.delete(oldest);
      }
    }
  }

  lookup(contextId: string | null | undefined, now: number): ContextOrigin | null {
    if (!contextId) return null;
    const origin = this.entries.get(contextId);
    if (!origin) return null;
    if (now - origin.createdAt > this.ttlMs) {
      this.entries.delete(contextId);
      return null;
    }
    return origin;
  }

  prune(now: number): void {
    for (const [id, origin] of this.entries) {
      if (now - origin.createdAt > this.ttlMs) {
        this.entries.delete(id);
      }
    }
  }
}

/** Sliding 1-hour runs-per-hour limiter per automation or sequence owner (no default cooldown). */
export class HourlyRunLimiter {
  private readonly history = new Map<string, number[]>();

  tryConsume(ownerKey: string, limit: number, now: number): boolean {
    const recent = (this.history.get(ownerKey) ?? []).filter((t) => t > now - HOUR_MS);
    if (recent.length >= limit) {
      this.history.set(ownerKey, recent);
      return false;
    }
    recent.push(now);
    this.history.set(ownerKey, recent);
    return true;
  }
}

/** Buffers notices created while the server link is down, keeping only the latest per automation with its original time. */
export class OfflineNoticeBuffer {
  private readonly byOwner = new Map<string, HouseAutomationNotice>();

  record(ownerKey: string, notice: HouseAutomationNotice): void {
    this.byOwner.set(ownerKey, notice);
  }

  peekSorted(): HouseAutomationNotice[] {
    return [...this.byOwner.values()].sort((a, b) => a.occurredAt - b.occurredAt);
  }

  drainSorted(): HouseAutomationNotice[] {
    const out = this.peekSorted();
    this.byOwner.clear();
    return out;
  }

  get size(): number {
    return this.byOwner.size;
  }
}

/** Computes the next fire timestamp strictly after `afterMs` for a `schedule` or `sun` trigger. */
export function computeNextTimeTrigger(
  trigger: Extract<HouseAutomationTrigger, { kind: 'schedule' | 'sun' }>,
  afterMs: number,
  anchor: number,
  spot: HouseSpot | null,
): number | null {
  if (trigger.kind === 'schedule') {
    const tz = trigger.timeZone ?? spot?.timeZone;
    if (!tz) return null;
    return nextFireAfter(trigger.schedule, afterMs, {
      timeZone: tz,
      dst: trigger.dst,
      anchor,
    });
  }
  if (!spot) return null;
  return nextSunEventAfter(trigger.event, trigger.offsetMinutes, afterMs, spot, trigger.days);
}

/** Returns the first fire timestamp that fell in `(lastActiveAt, now]` for a time-based trigger, or null. */
export function firstMissedTimeTrigger(
  trigger: HouseAutomationTrigger,
  lastActiveAt: number,
  now: number,
  spot: HouseSpot | null,
): number | null {
  if (trigger.kind !== 'schedule' && trigger.kind !== 'sun') return null;
  const due = computeNextTimeTrigger(trigger, lastActiveAt, lastActiveAt, spot);
  return due !== null && due <= now ? due : null;
}

/** Derives whether the house alarm mode is armed and firing from explicit alarm status or live alarm capabilities. */
export function deriveAlarmStatus(
  explicit: HouseAlarmStatus | null,
  capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>,
  capabilityStates: ReadonlyMap<string, HouseCapabilityState>,
): HouseAlarmStatus {
  if (explicit) return explicit;
  let armed = false;
  let firing = false;
  for (const [k, info] of capabilities) {
    if (info.kind !== 'alarm') continue;
    const st = capabilityStates.get(k);
    if (!st?.available || !st.alarmState) continue;
    const s = st.alarmState.toLowerCase();
    if (s === 'triggered') {
      armed = true;
      firing = true;
    } else if (s.startsWith('armed')) {
      armed = true;
    }
  }
  return { armed, firing };
}
