/**
 * Internal state trackers and pure helpers supporting `HouseAutomationEngine`:
 * self-change context registry, burst + hourly run rate limiter, offline notice coalescer,
 * schedule/sun next-fire math, and combined live/host alarm status derivation.
 */
import { nextFireAfter } from '../../automations/schedule.js';
import type { HouseCapabilityState } from '../../domain/house.js';
import type { HouseAutomationNotice } from './engine-types.js';
import type {
  HouseAlarmStatus,
  HouseAutomationCapabilityInfo,
  HouseAutomationSpot,
  HouseAutomationTrigger,
  HouseSequenceId,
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

/** Runs an optional host persistence hook safely, catching both synchronous throws and rejections. */
export async function safeHostCall(fn: (() => unknown) | undefined): Promise<void> {
  if (!fn) return;
  try {
    await fn();
  } catch {
    // Host persistence failures must never block safety shutoffs, startup, or the wake loop.
  }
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

export type RateLimitResult = { allowed: true } | { allowed: false; window: 'burst' | 'hour'; limit: number };

/** Sliding 1-hour and short-window burst limiter per automation or sequence owner (no default cooldown). */
export class RunRateLimiter {
  private readonly history = new Map<string, number[]>();

  constructor(
    private readonly maxRunsPerBurst: number,
    private readonly burstWindowMs: number,
  ) {}

  tryConsume(ownerKey: string, maxRunsPerHour: number, now: number): RateLimitResult {
    const recent = (this.history.get(ownerKey) ?? []).filter((t) => t > now - HOUR_MS);
    if (recent.length >= maxRunsPerHour) {
      this.history.set(ownerKey, recent);
      return { allowed: false, window: 'hour', limit: maxRunsPerHour };
    }
    const burstCount = recent.filter((t) => t > now - this.burstWindowMs).length;
    if (burstCount >= this.maxRunsPerBurst) {
      this.history.set(ownerKey, recent);
      return { allowed: false, window: 'burst', limit: this.maxRunsPerBurst };
    }
    recent.push(now);
    this.history.set(ownerKey, recent);
    return { allowed: true };
  }

  clear(ownerKey: string): void {
    this.history.delete(ownerKey);
  }
}

/** Buffers notices created while the server link is down, keeping only the latest per owner with its original time. */
export class OfflineNoticeBuffer {
  private readonly byOwner = new Map<string, HouseAutomationNotice>();

  record(ownerKey: string, notice: HouseAutomationNotice): void {
    this.byOwner.set(ownerKey, notice);
  }

  get(ownerKey: string): HouseAutomationNotice | undefined {
    return this.byOwner.get(ownerKey);
  }

  delete(ownerKey: string): void {
    this.byOwner.delete(ownerKey);
  }

  peekSorted(): HouseAutomationNotice[] {
    return [...this.byOwner.values()].sort((a, b) => a.occurredAt - b.occurredAt);
  }

  entriesSorted(): Array<[string, HouseAutomationNotice]> {
    return [...this.byOwner.entries()].sort((a, b) => a[1].occurredAt - b[1].occurredAt);
  }

  get size(): number {
    return this.byOwner.size;
  }
}

/** Computes the next fire timestamp strictly after `afterMs` for a `schedule` or `sun` trigger. */
export function computeNextTimeTrigger(
  trigger: Extract<HouseAutomationTrigger, { kind: 'schedule' | 'sun' }>,
  afterMs: number,
  savedAnchor: number,
  spot: HouseAutomationSpot | null,
  timeZone?: string | null,
): number | null {
  if (trigger.kind === 'schedule') {
    const tz = trigger.timeZone ?? spot?.timeZone ?? timeZone;
    if (!tz) return null;
    const anchor =
      trigger.schedule.kind === 'interval' ? (trigger.schedule.anchor ?? savedAnchor) : savedAnchor;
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
  spot: HouseAutomationSpot | null,
  savedAnchor?: number,
  timeZone?: string | null,
): number | null {
  if (trigger.kind !== 'schedule' && trigger.kind !== 'sun') return null;
  const due = computeNextTimeTrigger(trigger, lastActiveAt, savedAnchor ?? lastActiveAt, spot, timeZone);
  return due !== null && due <= now ? due : null;
}

/**
 * Whether one of these alarm triggers fired on an alarm that sounds its sirens: one now `triggered` and not on trial.
 * An alarm on trial runs beside the old one and only tells, so a run it starts may never sound a siren, also when
 * another alarm fires at the same moment.
 */
export function firedBySoundingAlarm(
  program: { readonly triggers: readonly HouseAutomationTrigger[] },
  capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>,
  capabilityStates: ReadonlyMap<string, HouseCapabilityState>,
): boolean {
  return program.triggers.some((trigger) => {
    if (trigger.kind !== 'state') return false;
    const k = capKey(trigger.deviceId, trigger.capabilityId);
    const info = capabilities.get(k);
    if (info?.kind !== 'alarm' || info.meta.alarmTrial) return false;
    return capabilityStates.get(k)?.alarmState?.toLowerCase() === 'triggered';
  });
}

/**
 * Derives whether the house alarm mode is armed and firing.
 * When both an explicit host alarm status AND at least one live alarm capability exist,
 * both must agree that the alarm is armed and firing.
 */
export function deriveAlarmStatus(
  explicit: HouseAlarmStatus | null,
  capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>,
  capabilityStates: ReadonlyMap<string, HouseCapabilityState>,
  firingStartedAt: number | null = null,
): HouseAlarmStatus {
  let hasAlarmCap = false;
  let hasLiveState = false;
  let liveArmed = false;
  let liveFiring = false;
  for (const [k, info] of capabilities) {
    if (info.kind !== 'alarm') continue;
    hasAlarmCap = true;
    const st = capabilityStates.get(k);
    if (!st) continue;
    hasLiveState = true;
    if (!st.available || !st.alarmState) continue;
    const s = st.alarmState.toLowerCase();
    if (s === 'triggered') {
      liveArmed = true;
      // A trial alarm fires without sirens: the alarm beside it has them.
      if (!info.meta.alarmTrial) liveFiring = true;
    } else if (s.startsWith('armed')) {
      liveArmed = true;
    }
  }

  let armed: boolean;
  let firing: boolean;
  if (explicit && hasAlarmCap) {
    const agreedLiveArmed = hasLiveState && liveArmed;
    const agreedLiveFiring = hasLiveState && liveFiring;
    armed = explicit.armed && agreedLiveArmed;
    firing = armed && explicit.firing && agreedLiveFiring;
  } else if (explicit) {
    armed = explicit.armed;
    firing = armed && explicit.firing;
  } else {
    armed = liveArmed;
    firing = armed && liveFiring;
  }

  return {
    armed,
    firing,
    firingStartedAt: firing ? (firingStartedAt ?? explicit?.firingStartedAt ?? null) : null,
  };
}
