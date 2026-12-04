/**
 * React Query hooks for Whombat House alarm mode (`@whombat/client/house/react`).
 *
 * - `useHouseAlarmSettings`: reads owner alarm configuration and picker options (gated on minor 55 + owner).
 * - `useHouseAlarmSave`: saves owner alarm configuration via `house.alarm.set` and refreshes house reads.
 * - `useHouseAlarmCommand`: sends an arm/disarm command via `house.door` with `retry: false` (never resent).
 * - `useHouseAlarmCardView`: the alarm card's view, counting down once a second while a delay runs.
 * - `rememberAlarmNotReporting`: the sensors an arm answer said weren't reporting, kept for the card.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  HouseActionResult,
  HouseAlarmSetBody,
  HouseAlarmSettingsResponse,
  HouseDoorSummary,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { CommitResult } from '../http/types';
import { invalidateHouseQueries } from '../query/house';
import { endpointKey } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';
import { useMyRole } from '../react/members';
import { type QueryHookOptions, queryHook } from '../react/queries';
import {
  alarmSkippedNames,
  type HouseAlarmCardState,
  type HouseAlarmCardView,
  type HouseAlarmDoorCommand,
  houseAlarmCardState,
  houseAlarmCardView,
  houseAlarmDelayLength,
  houseAlarmSettingsAvailable,
} from './alarm';

const useAlarmGetQuery = queryHook(api.house['alarm.get']);

/** Reads Whombat's built-in alarm configuration, live state, and sensor/siren/recipient options (owner only). */
export function useHouseAlarmSettings(
  burrow: string | null | undefined,
  options?: QueryHookOptions<(typeof api.house)['alarm.get']>,
) {
  const protocol = useSessionProtocol();
  const role = useMyRole(burrow);
  const owner = role.known && role.role === 'owner';
  const available = houseAlarmSettingsAvailable({ protocol, owner });
  const query = useAlarmGetQuery(available && burrow ? { params: { burrow } } : null, {
    retry: false,
    staleTime: 30_000,
    ...options,
  });
  return {
    available,
    ...query,
  };
}

/** Saves owner alarm settings via `house.alarm.set`, updating the cached settings and refreshing overview. */
export function useHouseAlarmSave(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<CommitResult<HouseAlarmSettingsResponse>, Error, HouseAlarmSetBody>({
    retry: false,
    mutationFn: (body) => client.request(api.house['alarm.set'], { params: { burrow }, body }),
    onSuccess: (res) => {
      if (res.status === 'ok') {
        qc.setQueryData(endpointKey(api.house['alarm.get'], { params: { burrow } }), res.data);
      }
      invalidateHouseQueries(qc, ['house.overview', 'house.status'], { cancelRefetch: false });
    },
  });
}

export interface HouseAlarmCommandVars {
  deviceId: string;
  capabilityId: string;
  command: HouseAlarmDoorCommand;
}

/** Arms or disarms the alarm via `house.door` (destructive / never resent: `retry: false`). */
export function useHouseAlarmCommand(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<CommitResult<HouseActionResult>, Error, HouseAlarmCommandVars>({
    retry: false,
    mutationFn: ({ deviceId, capabilityId, command }) =>
      client.request(api.house.door, {
        params: { burrow },
        body: {
          deviceId,
          capabilityId,
          action: { kind: 'door', command },
        },
      }),
    onSuccess: (res, { capabilityId, command }) => {
      if (res.status === 'ok') {
        rememberAlarmNotReporting(capabilityId, command === 'disarm' ? null : res.data.bypassedSensors);
      }
      invalidateHouseQueries(qc, ['house.overview', 'house.alarm.get'], { cancelRefetch: false });
    },
  });
}

/**
 * Sensors that weren't reporting when the alarm was armed, by alarm capability. Only the arm answer names them, so the
 * card keeps them in memory until the alarm is disarmed (or a later arm says otherwise).
 */
const notReporting = new Map<string, { names: readonly string[]; at: number }>();
const notReportingListeners = new Set<() => void>();
const NONE: readonly string[] = [];
/** Older than this, a remembered list is from an arm the page didn't see end. */
const NOT_REPORTING_FRESH_MS = 15_000;

/** Keeps (or with no offline sensors, forgets) what an arm or disarm answer said about silent sensors. */
export function rememberAlarmNotReporting(
  capabilityId: string,
  bypassed: Parameters<typeof alarmSkippedNames>[0],
  now = Date.now(),
): void {
  const { offline } = alarmSkippedNames(bypassed);
  if (offline.length > 0) notReporting.set(capabilityId, { names: offline, at: now });
  else if (!notReporting.delete(capabilityId)) return;
  for (const listener of notReportingListeners) listener();
}

function subscribeNotReporting(listener: () => void): () => void {
  notReportingListeners.add(listener);
  return () => notReportingListeners.delete(listener);
}

/**
 * The last state an alarm's card saw, by alarm capability. Kept outside the card: when the alarm starts or stops
 * counting down it moves on the page and its card is drawn anew, and that change must still refresh the settings.
 */
const lastSeenState = new Map<string, HouseAlarmCardState>();

/**
 * The alarm card's view at this moment. While the time to leave or to disarm runs it re-renders once a second, so the
 * countdown moves (never past the delay's full length); otherwise it doesn't tick at all. Sensors that weren't
 * reporting at arming stay named on it until the alarm is disarmed, and a change of state refreshes the alarm
 * settings' “Now” line, also when the card was drawn anew in its new place.
 */
export function useHouseAlarmCardView(
  door: HouseDoorSummary,
  locale?: string | null,
  burrow?: string | null,
): HouseAlarmCardView {
  const qc = useQueryClient();
  const waiting = door.alarmState === 'arming' || door.alarmState === 'pending';
  // The owner's settings say how long the running delay is; read only while one runs.
  const settings = useHouseAlarmSettings(waiting && door.isWhombatAlarm === true ? burrow : null);
  const delaySeconds = houseAlarmDelayLength(door, settings.data);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [waiting]);

  const capabilityId = door.capabilityId;
  const silent = useSyncExternalStore(
    subscribeNotReporting,
    () => notReporting.get(capabilityId)?.names ?? NONE,
    () => NONE,
  );
  const state = houseAlarmCardState(door.alarmState);
  useEffect(() => {
    const before = lastSeenState.get(capabilityId) ?? null;
    lastSeenState.set(capabilityId, state);
    const settled = state === 'disarmed' || state === 'disarming' || state === 'unknown';
    const kept = notReporting.get(capabilityId);
    // Forget silent sensors once the alarm is off: when the page sees it go off, or when the list is from an arm
    // the page didn't see end. Right after Arm the page may still show “Disarmed” for a moment: that keeps them.
    if (
      settled &&
      kept &&
      (before !== null ? before !== state : Date.now() - kept.at > NOT_REPORTING_FRESH_MS)
    ) {
      rememberAlarmNotReporting(capabilityId, null);
    }
    if (before !== null && before !== state) {
      invalidateHouseQueries(qc, ['house.alarm.get'], { cancelRefetch: false });
    }
  }, [state, capabilityId, qc]);

  const view = houseAlarmCardView(door, waiting ? now : Date.now(), locale, {
    notReporting: silent,
    delaySeconds,
  });
  // Once the delay has run out the box moves on: ask for its state now, and again every few seconds until it comes.
  const runOut = waiting && view.secondsLeft === 0;
  useEffect(() => {
    if (!runOut) return;
    const ask = () =>
      invalidateHouseQueries(qc, ['house.overview', 'house.alarm.get'], { cancelRefetch: false });
    ask();
    const id = setInterval(ask, RUN_OUT_ASK_MS);
    return () => clearInterval(id);
  }, [runOut, qc]);
  return view;
}

/** How often the card asks for the alarm's state after its delay ran out, until the box answers with the next one. */
const RUN_OUT_ASK_MS = 3_000;
