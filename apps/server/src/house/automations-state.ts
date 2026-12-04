/**
 * Who runs a house automation, as a pure state machine over its `house_automations` row.
 *
 * `owner` is the engine that may still be running it: the house service or the server. A switch-off or a move
 * changes `owner` only once that engine said it stopped, so two engines never run one automation at the same time.
 * `revision` rises on every change the engines must take (a new version, on, off, a move); an engine stops a run of an
 * older revision at its next step.
 *
 * - On, with the engine it should run in (`target`): runs there at once when nobody else may still run it, else it
 *   moves (`moving_to_*`) until the old engine confirmed it stopped.
 * - Off: the server stops its own at once; the house service's shows “Turning off…” until it confirms.
 * - The house service confirms a revision (`house_ack`): a turn-off or a move away from it settles when it stopped.
 * - The server stopped its copy (`server_stopped`): a move to the house hands it over and waits for the house to take
 *   that revision.
 */
import type { HouseAutomationRunnerKind, HouseAutomationRuntimeState } from '@whombat/core';

export interface HouseAutomationOwnership {
  owner: HouseAutomationRunnerKind | null;
  targetRunner: HouseAutomationRunnerKind;
  placementReasons: string[];
  state: HouseAutomationRuntimeState;
  revision: number;
  houseAckRevision: number | null;
  pendingSince: Date | null;
  turningOffNotifiedAt: Date | null;
}

export type HouseAutomationOwnershipEvent =
  /** A version published (or switched on or off) with where placement puts it now. */
  | {
      kind: 'set';
      enabled: boolean;
      target: HouseAutomationRunnerKind;
      reasons: readonly string[];
      /** Its program changed (a new version): the engines take a new revision even when nothing else moved. */
      newVersion: boolean;
    }
  /** Placement decided again (a device moved to another engine) for an automation that keeps its version. */
  | { kind: 'placed'; target: HouseAutomationRunnerKind; reasons: readonly string[] }
  /** The house service answered for a revision; `stopped`: no run of it is going on there. */
  | { kind: 'house_ack'; revision: number; stopped: boolean }
  /** The server engine dropped its copy (its runs stop at their next step). */
  | { kind: 'server_stopped' };

const runningIn = (runner: HouseAutomationRunnerKind): HouseAutomationRuntimeState =>
  runner === 'house' ? 'running_in_house' : 'running_in_server';
const movingTo = (runner: HouseAutomationRunnerKind): HouseAutomationRuntimeState =>
  runner === 'house' ? 'moving_to_house' : 'moving_to_server';

/** A new row for an automation published for the first time (or published off). */
export function firstOwnership(
  enabled: boolean,
  target: HouseAutomationRunnerKind,
  reasons: readonly string[],
): HouseAutomationOwnership {
  return {
    owner: enabled ? target : null,
    targetRunner: target,
    placementReasons: [...reasons],
    state: enabled ? runningIn(target) : 'off',
    revision: 1,
    houseAckRevision: null,
    pendingSince: null,
    turningOffNotifiedAt: null,
  };
}

/** Whether the automation is meant to be on (running somewhere, or on its way there). */
export function ownershipEnabled(row: Pick<HouseAutomationOwnership, 'state'>): boolean {
  return (
    row.state === 'running_in_house' ||
    row.state === 'running_in_server' ||
    row.state === 'moving_to_house' ||
    row.state === 'moving_to_server'
  );
}

/** The next row after `event`, or null when nothing changes. */
export function nextOwnership(
  row: HouseAutomationOwnership,
  event: HouseAutomationOwnershipEvent,
  now: Date,
): HouseAutomationOwnership | null {
  switch (event.kind) {
    case 'set':
      return event.enabled ? switchOn(row, event, now) : switchOff(row, event, now);
    case 'placed': {
      if (!ownershipEnabled(row)) {
        if (row.targetRunner === event.target && sameReasons(row.placementReasons, event.reasons))
          return null;
        return { ...row, targetRunner: event.target, placementReasons: [...event.reasons] };
      }
      if (row.targetRunner === event.target) {
        return sameReasons(row.placementReasons, event.reasons)
          ? null
          : { ...row, placementReasons: [...event.reasons] };
      }
      return switchOn(row, { target: event.target, reasons: event.reasons, newVersion: false }, now);
    }
    case 'house_ack':
      return houseAck(row, event.revision, event.stopped);
    case 'server_stopped':
      if (row.owner !== 'server' || row.state !== 'moving_to_house') return null;
      return { ...row, owner: 'house' };
  }
}

function sameReasons(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((r, i) => r === b[i]);
}

function switchOn(
  row: HouseAutomationOwnership,
  event: { target: HouseAutomationRunnerKind; reasons: readonly string[]; newVersion: boolean },
  now: Date,
): HouseAutomationOwnership | null {
  const target = event.target;
  const base = {
    ...row,
    targetRunner: target,
    placementReasons: [...event.reasons],
    turningOffNotifiedAt: null,
  };
  // Nobody may still be running it, or the engine that may is the one it belongs in: it runs there now.
  if (row.owner === null || row.owner === target) {
    const settled = row.state === runningIn(target) && row.owner === target;
    if (settled && !event.newVersion && sameReasons(row.placementReasons, event.reasons)) return null;
    return {
      ...base,
      owner: target,
      state: runningIn(target),
      revision: settled && !event.newVersion ? row.revision : row.revision + 1,
      pendingSince: null,
    };
  }
  // The other engine may still run it: it moves, and stays with that engine until it confirmed it stopped.
  if (row.state === movingTo(target) && !event.newVersion) return { ...base, state: row.state };
  return {
    ...base,
    state: movingTo(target),
    revision: row.revision + 1,
    pendingSince: row.state === movingTo(target) ? row.pendingSince : now,
  };
}

function switchOff(
  row: HouseAutomationOwnership,
  event: { target: HouseAutomationRunnerKind; reasons: readonly string[] },
  now: Date,
): HouseAutomationOwnership | null {
  const base = { ...row, targetRunner: event.target, placementReasons: [...event.reasons] };
  if (row.state === 'off' || row.state === 'draft') {
    return sameReasons(row.placementReasons, event.reasons) && row.targetRunner === event.target
      ? null
      : { ...base, state: 'off' };
  }
  if (row.state === 'turning_off') return null;
  // The server stops its own at once (its runs end at their next step); the house service must confirm.
  if (row.owner === 'house') {
    return {
      ...base,
      state: 'turning_off',
      revision: row.revision + 1,
      pendingSince: now,
      turningOffNotifiedAt: null,
    };
  }
  return { ...base, owner: null, state: 'off', revision: row.revision + 1, pendingSince: null };
}

function houseAck(
  row: HouseAutomationOwnership,
  revision: number,
  stopped: boolean,
): HouseAutomationOwnership | null {
  // An answer about an older revision says nothing about this one.
  if (revision < row.revision) return null;
  const acked = { ...row, houseAckRevision: Math.max(row.houseAckRevision ?? 0, revision) };
  if (row.state === 'turning_off' && stopped) {
    return { ...acked, owner: null, state: 'off', pendingSince: null, turningOffNotifiedAt: null };
  }
  if (row.state === 'moving_to_server' && stopped) {
    return { ...acked, owner: 'server', state: 'running_in_server', pendingSince: null };
  }
  if (row.state === 'moving_to_house' && row.owner === 'house') {
    return { ...acked, state: 'running_in_house', pendingSince: null };
  }
  return acked.houseAckRevision === row.houseAckRevision ? null : acked;
}

/** Whether the server engine runs it now. */
export function serverRuns(row: Pick<HouseAutomationOwnership, 'owner' | 'state'>): boolean {
  return row.owner === 'server' && row.state === 'running_in_server';
}

/**
 * What the house service is told about it: run this revision (`run`), drop it and say whether a run of it is still
 * going (`stop`: a turn-off, a move to the server or a delete it must confirm), or nothing (`none`: not the house's).
 */
export function houseCopy(row: Pick<HouseAutomationOwnership, 'owner' | 'state'>): 'run' | 'stop' | 'none' {
  if (row.owner !== 'house') return 'none';
  if (row.state === 'running_in_house' || row.state === 'moving_to_house') return 'run';
  return 'stop';
}
