/**
 * Hold tracking and trigger matching helpers for `HouseAutomationEngine`.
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
import type { HouseHelperTimerEvent } from './helpers.js';
import type {
  HouseAutomationCapabilityInfo,
  HouseAutomationDefinition,
  HouseAutomationTrigger,
  HouseHelperId,
  HouseHelperState,
  HousePresenceState,
} from './model.js';

export interface PendingHold {
  key: string;
  automationId: string;
  automationVersion: number;
  triggerIndex: number;
  trigger: HouseAutomationTrigger;
  dueAt: number;
  startedLastChanged: string | null;
  personId?: string;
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
    if (trigger.change === 'mode') return hs.kind === 'mode' && hs.on === trigger.to;
    if (trigger.change === 'numeric') {
      return hs.kind === 'number' && numericInRange(hs.value, trigger.above, trigger.below);
    }
  }
  return false;
}

export interface TriggerMatchCallbacks {
  setHold(hold: PendingHold): void;
  deleteHold(key: string): void;
  startAutomation(automation: HouseAutomationDefinition, triggerKind: string): void;
}

/** Evaluates capability state & numeric triggers (and cancels invalidated holds) after a state update. */
export function processCapabilityStateChange(input: {
  change: HouseStateChangeInput;
  prevState: HouseCapabilityState | null;
  capInfo: HouseAutomationCapabilityInfo;
  originAutomationId: string | null;
  now: number;
  holds: ReadonlyMap<string, PendingHold>;
  automations: Iterable<HouseAutomationDefinition>;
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

  for (const automation of automations) {
    if (!automation.enabled) continue;
    if (originAutomationId !== null && originAutomationId === automation.id) continue;

    automation.triggers.forEach((trigger, triggerIndex) => {
      if (trigger.kind === 'state') {
        if (trigger.deviceId !== change.deviceId || trigger.capabilityId !== change.capabilityId) return;
        if (!capabilityStateMatches(capInfo.kind, change.state, trigger.to, trigger.attribute)) return;
        if (
          prevState !== null &&
          capabilityStateMatches(capInfo.kind, prevState, trigger.to, trigger.attribute)
        ) {
          return;
        }
        if (
          trigger.from !== undefined &&
          (prevState === null ||
            !capabilityStateMatches(capInfo.kind, prevState, trigger.from, trigger.attribute))
        ) {
          return;
        }
        if (trigger.forSeconds !== undefined) {
          cb.setHold({
            key: `${automation.id}:${triggerIndex}:${k}`,
            automationId: automation.id,
            automationVersion: automation.version,
            triggerIndex,
            trigger,
            dueAt: now + trigger.forSeconds * 1000,
            startedLastChanged: change.state.lastChanged ?? null,
          });
        } else {
          cb.startAutomation(automation, 'state');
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
        if (trigger.forSeconds !== undefined) {
          cb.setHold({
            key: `${automation.id}:${triggerIndex}:${k}`,
            automationId: automation.id,
            automationVersion: automation.version,
            triggerIndex,
            trigger,
            dueAt: now + trigger.forSeconds * 1000,
            startedLastChanged: null,
          });
        } else {
          cb.startAutomation(automation, 'numeric');
        }
      }
    });
  }
}

/** Evaluates capability event triggers (buttons, dimmers, doorbells). */
export function processCapabilityEvent(input: {
  event: HouseCapabilityEventInput;
  originAutomationId: string | null;
  automations: Iterable<HouseAutomationDefinition>;
  startAutomation(automation: HouseAutomationDefinition, triggerKind: string): void;
}): void {
  const { event, originAutomationId, automations, startAutomation } = input;
  for (const automation of automations) {
    if (!automation.enabled) continue;
    if (originAutomationId !== null && originAutomationId === automation.id) continue;
    for (const trigger of automation.triggers) {
      if (trigger.kind !== 'event') continue;
      if (trigger.deviceId !== event.deviceId || trigger.capabilityId !== event.capabilityId) continue;
      if (
        trigger.eventKind !== undefined &&
        trigger.eventKind.trim().toLowerCase() !== event.eventKind.trim().toLowerCase()
      ) {
        continue;
      }
      startAutomation(automation, 'event');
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
  automations: Iterable<HouseAutomationDefinition>;
  cb: TriggerMatchCallbacks;
}): void {
  const { prev, next, now, holds, automations, cb } = input;
  const transitions = detectPresenceTransitions(prev, next);

  for (const [holdKey, hold] of [...holds]) {
    if (hold.trigger.kind !== 'presence') continue;
    if (!presenceTriggerHolds(next, hold.trigger, hold.personId)) cb.deleteHold(holdKey);
  }

  for (const automation of automations) {
    if (!automation.enabled) continue;
    automation.triggers.forEach((trigger, triggerIndex) => {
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
          key: `${automation.id}:${triggerIndex}:presence:${matchedPerson ?? 'house'}`,
          automationId: automation.id,
          automationVersion: automation.version,
          triggerIndex,
          trigger,
          dueAt: now + trigger.forSeconds * 1000,
          startedLastChanged: null,
          personId: matchedPerson,
        });
      } else {
        cb.startAutomation(automation, 'presence');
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
  automations: Iterable<HouseAutomationDefinition>;
  cb: TriggerMatchCallbacks;
}): void {
  const { helperId, prev, next, originAutomationId, now, holds, automations, cb } = input;

  for (const [holdKey, hold] of [...holds]) {
    if (hold.trigger.kind !== 'helper' || hold.trigger.helperId !== helperId) continue;
    if (hold.trigger.change === 'mode' && next.kind === 'mode' && next.on !== hold.trigger.to) {
      cb.deleteHold(holdKey);
    } else if (
      hold.trigger.change === 'numeric' &&
      next.kind === 'number' &&
      !numericInRange(next.value, hold.trigger.above, hold.trigger.below)
    ) {
      cb.deleteHold(holdKey);
    }
  }

  for (const automation of automations) {
    if (!automation.enabled) continue;
    if (originAutomationId !== null && automation.id === originAutomationId) continue;
    automation.triggers.forEach((trigger, triggerIndex) => {
      if (trigger.kind !== 'helper' || trigger.helperId !== helperId) return;
      if (trigger.change === 'mode' && prev.kind === 'mode' && next.kind === 'mode') {
        if (prev.on === next.on || next.on !== trigger.to) return;
        if (trigger.forSeconds !== undefined) {
          cb.setHold({
            key: `${automation.id}:${triggerIndex}:helper:${helperId}`,
            automationId: automation.id,
            automationVersion: automation.version,
            triggerIndex,
            trigger,
            dueAt: now + trigger.forSeconds * 1000,
            startedLastChanged: null,
          });
        } else {
          cb.startAutomation(automation, 'helper');
        }
      } else if (trigger.change === 'numeric' && prev.kind === 'number' && next.kind === 'number') {
        if (
          numericInRange(prev.value, trigger.above, trigger.below) ||
          !numericInRange(next.value, trigger.above, trigger.below)
        ) {
          return;
        }
        if (trigger.forSeconds !== undefined) {
          cb.setHold({
            key: `${automation.id}:${triggerIndex}:helper:${helperId}`,
            automationId: automation.id,
            automationVersion: automation.version,
            triggerIndex,
            trigger,
            dueAt: now + trigger.forSeconds * 1000,
            startedLastChanged: null,
          });
        } else {
          cb.startAutomation(automation, 'helper');
        }
      }
    });
  }
}

/** Evaluates helper timer event triggers (`started`, `finished`, `cancelled`, `paused`, `resumed`). */
export function processHelperTimerEvent(input: {
  helperId: HouseHelperId;
  event: HouseHelperTimerEvent;
  originAutomationId: string | null;
  automations: Iterable<HouseAutomationDefinition>;
  startAutomation(automation: HouseAutomationDefinition, triggerKind: string): void;
}): void {
  const { helperId, event, originAutomationId, automations, startAutomation } = input;
  for (const automation of automations) {
    if (!automation.enabled) continue;
    if (originAutomationId !== null && automation.id === originAutomationId) continue;
    for (const trigger of automation.triggers) {
      if (
        trigger.kind === 'helper' &&
        trigger.helperId === helperId &&
        trigger.change === 'timer' &&
        trigger.event === event
      ) {
        startAutomation(automation, 'helper');
        break;
      }
    }
  }
}
