/**
 * Hold tracking, restart hold rebuilding, and trigger matching helpers for `HouseAutomationEngine`.
 * Handles immediate and held (`forSeconds`) state, numeric, presence, event, and helper triggers.
 */
import type { HouseCapabilityState } from '../../domain/house.js';
import { capKey } from './engine-state.js';
import type { HouseCapabilityEventInput, HouseStateChangeInput } from './engine-types.js';
import {
  capabilityStateMatches,
  detectPresenceTransitions,
  isEveryoneAway,
  numericInRange,
  readCapabilityNumber,
} from './evaluate.js';
import { type HouseHelperTimerEvent, helperDatetimeEquals } from './helpers.js';
import type {
  HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  HouseAutomationTrigger,
  HouseHelperId,
  HouseHelperState,
  HousePresenceState,
} from './model.js';

export interface TriggerDeviceRef {
  deviceId: string;
  capabilityId: string;
}

export interface PendingHold {
  key: string;
  automationId: string;
  automationRevision: number;
  triggerIndex: number;
  trigger: HouseAutomationTrigger;
  dueAt: number;
  startedLastChanged: string | null;
  personId?: string;
  triggerDevice?: TriggerDeviceRef;
}

function helperNumericMatches(
  value: number,
  trigger: { equals?: number; above?: number; below?: number },
): boolean {
  if (trigger.equals !== undefined && value !== trigger.equals) return false;
  if (trigger.above !== undefined || trigger.below !== undefined) {
    return numericInRange(value, trigger.above, trigger.below);
  }
  return trigger.equals !== undefined;
}

function helperTriggerMatchesState(
  trigger: Extract<HouseAutomationTrigger, { kind: 'helper' }>,
  hs: HouseHelperState,
): boolean {
  if (trigger.change === 'mode') return hs.kind === 'mode' && hs.on === trigger.to;
  if (trigger.change === 'schedule') return hs.kind === 'schedule' && hs.on === trigger.to;
  if (trigger.change === 'numeric') return hs.kind === 'number' && helperNumericMatches(hs.value, trigger);
  if (trigger.change === 'select') {
    return hs.kind === 'select' && hs.option.trim().toLowerCase() === trigger.to.trim().toLowerCase();
  }
  if (trigger.change === 'text') return hs.kind === 'text' && hs.value === trigger.to;
  if (trigger.change === 'datetime')
    return hs.kind === 'datetime' && helperDatetimeEquals(hs.value, trigger.to);
  return false;
}

export interface TriggerWorldView {
  capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>;
  capabilityStates: ReadonlyMap<string, HouseCapabilityState>;
  helperStates: ReadonlyMap<HouseHelperId, HouseHelperState>;
  presence: ReadonlyMap<string, HousePresenceState>;
}

export function presenceTriggerHolds(
  presence: ReadonlyMap<string, HousePresenceState>,
  trigger: Extract<HouseAutomationTrigger, { kind: 'presence' }>,
  personId?: string,
): boolean {
  if (trigger.event === 'everyone_away') return isEveryoneAway(presence);
  if (trigger.event === 'first_home') {
    for (const s of presence.values()) if (s === 'home') return true;
    return false;
  }
  const target = trigger.personId ?? personId;
  if (!target) return false;
  const st = presence.get(target);
  return trigger.event === 'arrives' ? st === 'home' : st === 'away';
}

/** Verifies that a held trigger still holds continuously at its due time (catching unseen flaps). */
export function holdStillValid(hold: PendingHold, world: TriggerWorldView): boolean {
  const trigger = hold.trigger;
  if (trigger.kind === 'state') {
    const k = capKey(trigger.deviceId, trigger.capabilityId);
    const info = world.capabilities.get(k);
    const state = world.capabilityStates.get(k);
    if (!info || !state) return false;
    if (!capabilityStateMatches(info.kind, state, trigger.to, trigger.attribute)) return false;
    if (
      hold.startedLastChanged !== null &&
      state.lastChanged !== null &&
      state.lastChanged !== hold.startedLastChanged
    ) {
      return false;
    }
    return true;
  }
  if (trigger.kind === 'numeric') {
    const k = capKey(trigger.deviceId, trigger.capabilityId);
    const info = world.capabilities.get(k);
    const state = world.capabilityStates.get(k);
    if (!info || !state) return false;
    return numericInRange(
      readCapabilityNumber(info.kind, state, trigger.attribute),
      trigger.above,
      trigger.below,
    );
  }
  if (trigger.kind === 'presence') return presenceTriggerHolds(world.presence, trigger, hold.personId);
  if (trigger.kind === 'helper') {
    const hs = world.helperStates.get(trigger.helperId);
    if (!hs) return false;
    return helperTriggerMatchesState(trigger, hs);
  }
  return false;
}

export interface TriggerMatchCallbacks {
  setHold(hold: PendingHold): void;
  deleteHold(key: string): void;
  startAutomation(
    entry: HouseAutomationEntry,
    triggerKind: string,
    triggerId?: string | null,
    triggerDevice?: TriggerDeviceRef | null,
  ): void;
}

/**
 * Rebuilds in-progress held triggers (`forSeconds`) at startup from current states' `lastChanged`
 * and helper `changedAt`.
 * - Stretches with `dueAt > now` are always restored as pending holds.
 * - Stretches that matured while the engine was down (`lastActiveAt < dueAt <= now`) fire once now.
 * - Stretches with `dueAt <= lastActiveAt` (already matured before shutdown) or cold starts without
 *   `lastActiveAt` do not fire overdue holds.
 */
export function rebuildHoldsOnStart(input: {
  automations: Iterable<HouseAutomationEntry>;
  world: TriggerWorldView;
  now: number;
  lastActiveAt: number | undefined;
  cb: TriggerMatchCallbacks;
}): { rebuiltHolds: number; firedOverdueHolds: number } {
  const { automations, world, now, lastActiveAt, cb } = input;
  let rebuiltHolds = 0;
  let firedOverdueHolds = 0;

  for (const entry of automations) {
    if (!entry.enabled) continue;
    let firedThisAutomation = false;

    entry.program.triggers.forEach((trigger, triggerIndex) => {
      if (trigger.kind === 'state') {
        if (trigger.forSeconds === undefined || trigger.from !== undefined) return;
        const k = capKey(trigger.deviceId, trigger.capabilityId);
        const info = world.capabilities.get(k);
        const state = world.capabilityStates.get(k);
        if (!info || !state || state.lastChanged === null) return;
        if (!capabilityStateMatches(info.kind, state, trigger.to, trigger.attribute)) return;
        const changedMs = Date.parse(state.lastChanged);
        if (!Number.isFinite(changedMs) || changedMs > now) return;

        const dueAt = changedMs + trigger.forSeconds * 1000;
        const triggerDevice: TriggerDeviceRef = {
          deviceId: trigger.deviceId,
          capabilityId: trigger.capabilityId,
        };
        if (dueAt > now) {
          cb.setHold({
            key: `${entry.id}:${triggerIndex}:${k}`,
            automationId: entry.id,
            automationRevision: entry.program.revision,
            triggerIndex,
            trigger,
            dueAt,
            startedLastChanged: state.lastChanged,
            triggerDevice,
          });
          rebuiltHolds += 1;
        } else if (lastActiveAt !== undefined && dueAt > lastActiveAt && !firedThisAutomation) {
          firedThisAutomation = true;
          firedOverdueHolds += 1;
          cb.startAutomation(entry, 'state', trigger.id ?? null, triggerDevice);
        }
      } else if (trigger.kind === 'numeric') {
        if (trigger.forSeconds === undefined) return;
        const k = capKey(trigger.deviceId, trigger.capabilityId);
        const info = world.capabilities.get(k);
        const state = world.capabilityStates.get(k);
        if (!info || !state || state.lastChanged === null) return;
        const num = readCapabilityNumber(info.kind, state, trigger.attribute);
        if (!numericInRange(num, trigger.above, trigger.below)) return;
        const changedMs = Date.parse(state.lastChanged);
        if (!Number.isFinite(changedMs) || changedMs > now) return;

        const dueAt = changedMs + trigger.forSeconds * 1000;
        const triggerDevice: TriggerDeviceRef = {
          deviceId: trigger.deviceId,
          capabilityId: trigger.capabilityId,
        };
        if (dueAt > now) {
          cb.setHold({
            key: `${entry.id}:${triggerIndex}:${k}`,
            automationId: entry.id,
            automationRevision: entry.program.revision,
            triggerIndex,
            trigger,
            dueAt,
            startedLastChanged: null,
            triggerDevice,
          });
          rebuiltHolds += 1;
        } else if (lastActiveAt !== undefined && dueAt > lastActiveAt && !firedThisAutomation) {
          firedThisAutomation = true;
          firedOverdueHolds += 1;
          cb.startAutomation(entry, 'numeric', trigger.id ?? null, triggerDevice);
        }
      } else if (trigger.kind === 'helper') {
        if (
          trigger.change === 'timer' ||
          trigger.change === 'datetime_at' ||
          trigger.forSeconds === undefined
        )
          return;
        const hs = world.helperStates.get(trigger.helperId);
        if (!hs || hs.changedAt <= 0 || hs.changedAt > now) return;
        if (!helperTriggerMatchesState(trigger, hs)) return;

        const dueAt = hs.changedAt + trigger.forSeconds * 1000;
        if (dueAt > now) {
          cb.setHold({
            key: `${entry.id}:${triggerIndex}:helper:${trigger.helperId}`,
            automationId: entry.id,
            automationRevision: entry.program.revision,
            triggerIndex,
            trigger,
            dueAt,
            startedLastChanged: null,
          });
          rebuiltHolds += 1;
        } else if (lastActiveAt !== undefined && dueAt > lastActiveAt && !firedThisAutomation) {
          firedThisAutomation = true;
          firedOverdueHolds += 1;
          cb.startAutomation(entry, 'helper', trigger.id ?? null);
        }
      }
    });
  }

  return { rebuiltHolds, firedOverdueHolds };
}

/** Evaluates capability state & numeric triggers (and cancels invalidated holds) after a state update. */
export function processCapabilityStateChange(input: {
  change: HouseStateChangeInput;
  prevState: HouseCapabilityState | null;
  capInfo: HouseAutomationCapabilityInfo;
  originAutomationId: string | null;
  now: number;
  holds: ReadonlyMap<string, PendingHold>;
  automations: Iterable<HouseAutomationEntry>;
  cb: TriggerMatchCallbacks;
}): void {
  const { change, prevState, capInfo, originAutomationId, now, holds, automations, cb } = input;
  const k = capKey(change.deviceId, change.capabilityId);

  for (const [holdKey, hold] of [...holds]) {
    if (hold.trigger.kind === 'state') {
      if (hold.trigger.deviceId !== change.deviceId || hold.trigger.capabilityId !== change.capabilityId)
        continue;
      if (!capabilityStateMatches(capInfo.kind, change.state, hold.trigger.to, hold.trigger.attribute)) {
        cb.deleteHold(holdKey);
      }
    } else if (hold.trigger.kind === 'numeric') {
      if (hold.trigger.deviceId !== change.deviceId || hold.trigger.capabilityId !== change.capabilityId)
        continue;
      const num = readCapabilityNumber(capInfo.kind, change.state, hold.trigger.attribute);
      if (!numericInRange(num, hold.trigger.above, hold.trigger.below)) cb.deleteHold(holdKey);
    }
  }

  for (const entry of automations) {
    if (!entry.enabled) continue;
    if (originAutomationId !== null && originAutomationId === entry.id) continue;
    let started = false;

    entry.program.triggers.forEach((trigger, triggerIndex) => {
      if (trigger.kind === 'state') {
        if (trigger.deviceId !== change.deviceId || trigger.capabilityId !== change.capabilityId) return;
        if (!capabilityStateMatches(capInfo.kind, change.state, trigger.to, trigger.attribute)) return;
        if (
          prevState !== null &&
          capabilityStateMatches(capInfo.kind, prevState, trigger.to, trigger.attribute)
        ) {
          return;
        }
        if (trigger.from !== undefined) {
          if (
            prevState === null ||
            !capabilityStateMatches(capInfo.kind, prevState, trigger.from, trigger.attribute)
          ) {
            return;
          }
        } else if (prevState !== null && !prevState.available && trigger.attribute !== 'available') {
          // Do not fire on unavailable -> X recovery unless `from` explicitly matches `unavailable`.
          return;
        }
        const triggerDevice: TriggerDeviceRef = {
          deviceId: change.deviceId,
          capabilityId: change.capabilityId,
        };
        if (trigger.forSeconds !== undefined) {
          cb.setHold({
            key: `${entry.id}:${triggerIndex}:${k}`,
            automationId: entry.id,
            automationRevision: entry.program.revision,
            triggerIndex,
            trigger,
            dueAt: now + trigger.forSeconds * 1000,
            startedLastChanged: change.state.lastChanged ?? null,
            triggerDevice,
          });
        } else if (!started) {
          started = true;
          cb.startAutomation(entry, 'state', trigger.id ?? null, triggerDevice);
        }
      } else if (trigger.kind === 'numeric') {
        if (trigger.deviceId !== change.deviceId || trigger.capabilityId !== change.capabilityId) return;
        if (!prevState) return;
        const prevNum = readCapabilityNumber(capInfo.kind, prevState, trigger.attribute);
        const nextNum = readCapabilityNumber(capInfo.kind, change.state, trigger.attribute);
        if (prevNum === null || nextNum === null) return;
        if (
          numericInRange(prevNum, trigger.above, trigger.below) ||
          !numericInRange(nextNum, trigger.above, trigger.below)
        ) {
          return;
        }
        const triggerDevice: TriggerDeviceRef = {
          deviceId: change.deviceId,
          capabilityId: change.capabilityId,
        };
        if (trigger.forSeconds !== undefined) {
          cb.setHold({
            key: `${entry.id}:${triggerIndex}:${k}`,
            automationId: entry.id,
            automationRevision: entry.program.revision,
            triggerIndex,
            trigger,
            dueAt: now + trigger.forSeconds * 1000,
            startedLastChanged: null,
            triggerDevice,
          });
        } else if (!started) {
          started = true;
          cb.startAutomation(entry, 'numeric', trigger.id ?? null, triggerDevice);
        }
      }
    });
  }
}

/** Evaluates capability event triggers (buttons, dimmers, doorbells), ignoring stale events. */
export function processCapabilityEvent(input: {
  event: HouseCapabilityEventInput;
  now: number;
  eventFreshnessMs: number;
  originAutomationId: string | null;
  automations: Iterable<HouseAutomationEntry>;
  startAutomation(
    entry: HouseAutomationEntry,
    triggerKind: string,
    triggerId?: string | null,
    triggerDevice?: TriggerDeviceRef | null,
  ): void;
}): void {
  const { event, now, eventFreshnessMs, originAutomationId, automations, startAutomation } = input;
  if (now - event.at > eventFreshnessMs) return;

  for (const entry of automations) {
    if (!entry.enabled) continue;
    if (originAutomationId !== null && originAutomationId === entry.id) continue;
    for (const trigger of entry.program.triggers) {
      if (trigger.kind !== 'event') continue;
      if (trigger.deviceId !== event.deviceId || trigger.capabilityId !== event.capabilityId) continue;
      if (
        trigger.eventKind !== undefined &&
        trigger.eventKind.trim().toLowerCase() !== event.eventKind.trim().toLowerCase()
      ) {
        continue;
      }
      startAutomation(entry, 'event', trigger.id ?? null, {
        deviceId: event.deviceId,
        capabilityId: event.capabilityId,
      });
      break;
    }
  }
}

/** Evaluates presence triggers (arrives, leaves, everyone_away, first_home) and updates presence holds. */
export function processPresenceTransition(input: {
  prev: ReadonlyMap<string, HousePresenceState>;
  next: ReadonlyMap<string, HousePresenceState>;
  now: number;
  holds: ReadonlyMap<string, PendingHold>;
  automations: Iterable<HouseAutomationEntry>;
  cb: TriggerMatchCallbacks;
}): void {
  const { prev, next, now, holds, automations, cb } = input;
  const transitions = detectPresenceTransitions(prev, next);

  for (const [holdKey, hold] of [...holds]) {
    if (hold.trigger.kind !== 'presence') continue;
    if (!presenceTriggerHolds(next, hold.trigger, hold.personId)) cb.deleteHold(holdKey);
  }

  for (const entry of automations) {
    if (!entry.enabled) continue;
    let started = false;

    entry.program.triggers.forEach((trigger, triggerIndex) => {
      if (trigger.kind !== 'presence') return;
      let matchedPerson: string | undefined;
      let fired = false;

      if (trigger.event === 'arrives') {
        if (trigger.personId) {
          fired = transitions.arrived.includes(trigger.personId);
          matchedPerson = trigger.personId;
        } else if (transitions.arrived.length > 0) {
          fired = true;
          matchedPerson = transitions.arrived[0];
        }
      } else if (trigger.event === 'leaves') {
        if (trigger.personId) {
          fired = transitions.left.includes(trigger.personId);
          matchedPerson = trigger.personId;
        } else if (transitions.left.length > 0) {
          fired = true;
          matchedPerson = transitions.left[0];
        }
      } else if (trigger.event === 'everyone_away') {
        fired = transitions.everyoneAway;
      } else if (trigger.event === 'first_home') {
        fired = transitions.firstHome;
      }

      if (!fired) return;
      if (trigger.forSeconds !== undefined) {
        cb.setHold({
          key: `${entry.id}:${triggerIndex}:presence:${matchedPerson ?? 'house'}`,
          automationId: entry.id,
          automationRevision: entry.program.revision,
          triggerIndex,
          trigger,
          dueAt: now + trigger.forSeconds * 1000,
          startedLastChanged: null,
          personId: matchedPerson,
        });
      } else if (!started) {
        started = true;
        cb.startAutomation(entry, 'presence', trigger.id ?? null);
      }
    });
  }
}

/** Evaluates helper mode & numeric triggers and cancels invalidated helper holds. */
export function processHelperStateChange(input: {
  helperId: HouseHelperId;
  prev: HouseHelperState;
  next: HouseHelperState;
  originAutomationId: string | null;
  now: number;
  holds: ReadonlyMap<string, PendingHold>;
  automations: Iterable<HouseAutomationEntry>;
  cb: TriggerMatchCallbacks;
}): void {
  const { helperId, prev, next, originAutomationId, now, holds, automations, cb } = input;

  for (const [holdKey, hold] of [...holds]) {
    if (hold.trigger.kind !== 'helper' || hold.trigger.helperId !== helperId) continue;
    if (!helperTriggerMatchesState(hold.trigger, next)) {
      cb.deleteHold(holdKey);
    }
  }

  for (const entry of automations) {
    if (!entry.enabled) continue;
    if (originAutomationId !== null && entry.id === originAutomationId) continue;
    let started = false;

    entry.program.triggers.forEach((trigger, triggerIndex) => {
      if (trigger.kind !== 'helper' || trigger.helperId !== helperId) return;
      if (trigger.change === 'timer' || trigger.change === 'datetime_at') return;
      let entered = false;
      if (trigger.change === 'mode' && prev.kind === 'mode' && next.kind === 'mode') {
        entered = prev.on !== next.on && next.on === trigger.to;
      } else if (trigger.change === 'schedule' && prev.kind === 'schedule' && next.kind === 'schedule') {
        entered = prev.on !== next.on && next.on === trigger.to;
      } else if (trigger.change === 'numeric' && prev.kind === 'number' && next.kind === 'number') {
        entered = !helperNumericMatches(prev.value, trigger) && helperNumericMatches(next.value, trigger);
      } else if (trigger.change === 'select' && prev.kind === 'select' && next.kind === 'select') {
        const wantTo = trigger.to.trim().toLowerCase();
        const prevOpt = prev.option.trim().toLowerCase();
        const nextOpt = next.option.trim().toLowerCase();
        const fromOk = trigger.from === undefined || prevOpt === trigger.from.trim().toLowerCase();
        entered = prevOpt !== nextOpt && nextOpt === wantTo && fromOk;
      } else if (trigger.change === 'text' && prev.kind === 'text' && next.kind === 'text') {
        const fromOk = trigger.from === undefined || prev.value === trigger.from;
        entered = prev.value !== next.value && next.value === trigger.to && fromOk;
      } else if (trigger.change === 'datetime' && prev.kind === 'datetime' && next.kind === 'datetime') {
        const fromOk = trigger.from === undefined || helperDatetimeEquals(prev.value, trigger.from);
        entered =
          !helperDatetimeEquals(prev.value, next.value) &&
          helperDatetimeEquals(next.value, trigger.to) &&
          fromOk;
      }
      if (!entered) return;
      if (trigger.forSeconds !== undefined) {
        cb.setHold({
          key: `${entry.id}:${triggerIndex}:helper:${helperId}`,
          automationId: entry.id,
          automationRevision: entry.program.revision,
          triggerIndex,
          trigger,
          dueAt: now + trigger.forSeconds * 1000,
          startedLastChanged: null,
        });
      } else if (!started) {
        started = true;
        cb.startAutomation(entry, 'helper', trigger.id ?? null);
      }
    });
  }
}

/** Evaluates helper timer event triggers (`started`, `finished`, `cancelled`, `paused`, `resumed`). */
export function processHelperTimerEvent(input: {
  helperId: HouseHelperId;
  event: HouseHelperTimerEvent;
  originAutomationId: string | null;
  automations: Iterable<HouseAutomationEntry>;
  startAutomation(entry: HouseAutomationEntry, triggerKind: string, triggerId?: string | null): void;
}): void {
  const { helperId, event, originAutomationId, automations, startAutomation } = input;
  for (const entry of automations) {
    if (!entry.enabled) continue;
    if (originAutomationId !== null && entry.id === originAutomationId) continue;
    for (const trigger of entry.program.triggers) {
      if (
        trigger.kind === 'helper' &&
        trigger.helperId === helperId &&
        trigger.change === 'timer' &&
        trigger.event === event
      ) {
        startAutomation(entry, 'helper', trigger.id ?? null);
        break;
      }
    }
  }
}
