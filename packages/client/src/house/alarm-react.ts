/**
 * React Query hooks for Whombat House alarm mode (`@whombat/client/house/react`).
 *
 * - `useHouseAlarmSettings`: reads owner alarm configuration and picker options (gated on minor 45 + owner).
 * - `useHouseAlarmSave`: saves owner alarm configuration via `house.alarm.set` and refreshes house reads.
 * - `useHouseAlarmCommand`: sends an arm/disarm command via `house.door` with `retry: false` (never resent).
 * - `useHouseAlarmCardView`: the alarm card's view, counting down once a second while a delay runs.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  HouseActionResult,
  HouseAlarmSetBody,
  HouseAlarmSettingsResponse,
  HouseDoorSummary,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useEffect, useState } from 'react';
import type { CommitResult } from '../http/types';
import { invalidateHouseQueries } from '../query/house';
import { endpointKey } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';
import { useMyRole } from '../react/members';
import { type QueryHookOptions, queryHook } from '../react/queries';
import {
  type HouseAlarmCardView,
  type HouseAlarmDoorCommand,
  houseAlarmCardView,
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
    onSuccess: () => {
      invalidateHouseQueries(qc, ['house.overview', 'house.alarm.get'], { cancelRefetch: false });
    },
  });
}

/**
 * The alarm card's view at this moment. While the time to leave or to disarm runs it re-renders once a second, so the
 * countdown moves; otherwise it doesn't tick at all.
 */
export function useHouseAlarmCardView(door: HouseDoorSummary, locale?: string | null): HouseAlarmCardView {
  const waiting = door.alarmState === 'arming' || door.alarmState === 'pending';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [waiting]);
  return houseAlarmCardView(door, waiting ? now : Date.now(), locale);
}
