/**
 * Room screens' React hooks (`@whombat/client/house-room-screens/react`), shared by web and mobile: the owner's list
 * (with the camera stills, doors and whole-house scenes one may pick and whether another fits), the owner's calendars,
 * and adding, changing and removing a screen. Session ops only (`house.roomScreens.*`): the list reads again after
 * every change.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HouseRoomScreen } from '@whombat/core';
import type { HouseRoomScreensCalendarsOutput, HouseRoomScreensListOutput } from '@whombat/protocol/session';
import { queryKeys } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';
import { sessionOps } from '../session/managed-ops';
import { houseRoomScreenPicksAvailable, houseRoomScreensAvailable } from './index';

const KEY = 'house.roomScreens';

function listKey(burrow: string | null | undefined) {
  return [...queryKeys.scope(KEY), burrow ?? ''] as const;
}

/** The house's room screens, the camera stills the owner may give one, and whether another fits (owner only). */
export function useHouseRoomScreens(burrow: string | null | undefined, options: { enabled?: boolean } = {}) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = houseRoomScreensAvailable(protocol);
  const enabled = Boolean(burrow) && supported && (options.enabled ?? true);
  const query = useQuery<HouseRoomScreensListOutput, Error>({
    queryKey: listKey(burrow),
    enabled,
    retry: false,
    staleTime: 15_000,
    queryFn: ({ signal }) => sessionOps.houseRoomScreensList(client.session, { signal }),
  });
  return { ...query, supported };
}

/** The owner's accounts with a calendar and their calendars, read when the owner picks one for a screen. */
export function useHouseRoomScreenCalendars(
  burrow: string | null | undefined,
  options: { enabled?: boolean } = {},
) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = houseRoomScreenPicksAvailable(protocol);
  const enabled = Boolean(burrow) && supported && (options.enabled ?? true);
  const query = useQuery<HouseRoomScreensCalendarsOutput, Error>({
    queryKey: [...queryKeys.scope('house.roomScreens.calendars'), burrow ?? ''] as const,
    enabled,
    retry: false,
    staleTime: 60_000,
    queryFn: ({ signal }) => sessionOps.houseRoomScreensCalendars(client.session, { signal }),
  });
  return { ...query, supported };
}

export interface HouseRoomScreenAddInput {
  code: string;
  name: string;
  roomId: string;
  cameraDeviceId?: string | null;
}

export interface HouseRoomScreenUpdateInput {
  screenId: string;
  name?: string;
  roomId?: string;
  cameraDeviceId?: string | null;
  /** The doors, gates and locks it shows, in this order (a box that has them). */
  doorDeviceIds?: string[];
  /** The whole-house scenes it shows, in this order (a box that has them). */
  sceneIds?: string[];
  /** One of the owner's calendars, or null for none (a box that has them). */
  calendar?: { connectionId: string; calendarId: string } | null;
}

/** Adding, changing and removing a room screen; each reads the list again when it ends, done or not. */
export function useHouseRoomScreenActions(burrow: string | null | undefined) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: listKey(burrow) });
  const add = useMutation<HouseRoomScreen, Error, HouseRoomScreenAddInput>({
    mutationFn: (input) => sessionOps.houseRoomScreensAdd(client.session, input),
    onSettled: refresh,
  });
  const update = useMutation<HouseRoomScreen, Error, HouseRoomScreenUpdateInput>({
    mutationFn: (input) => sessionOps.houseRoomScreensUpdate(client.session, input),
    onSettled: refresh,
  });
  const remove = useMutation<unknown, Error, string>({
    mutationFn: (screenId) => sessionOps.houseRoomScreensRemove(client.session, screenId),
    onSettled: refresh,
  });
  return { add, update, remove };
}
