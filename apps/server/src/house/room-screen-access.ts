/**
 * What a House room screen's own signer may do beyond its room: the doors, gates and locks the owner put on it, as
 * someone allowed to see House's doors (and nothing else), only while the screen and its key are not removed. Read
 * inside each commit, so an action checks the owner's picks as they are when it runs.
 */
import {
  HOUSE_ROOM_SCREEN_NO_PICKS,
  type HouseRoomScreenPicks,
  HouseRoomScreenPicks as HouseRoomScreenPicksSchema,
  type HouseViewer,
  ROOM_SCREEN_DOOR_VIEWER,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { applianceEndpoints, houseRoomScreens } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';

/** `principals.system` of a room screen's own signer. */
export const SYSTEM_ROOM_SCREEN = 'room_screen';

/** A stored value read back safely: anything unreadable counts as nothing picked. */
export function parseRoomScreenPicks(raw: unknown): HouseRoomScreenPicks {
  if (raw == null) return HOUSE_ROOM_SCREEN_NO_PICKS;
  const parsed = HouseRoomScreenPicksSchema.safeParse(raw);
  return parsed.success ? parsed.data : HOUSE_ROOM_SCREEN_NO_PICKS;
}

/**
 * The room screen's door rights for `actorId`, with the doors the owner put on it: null when the actor isn't a room
 * screen of this burrow, or the screen, its signer or its key was removed, so a late action finds no rights.
 */
export async function roomScreenDoorAccessFor(
  db: Db | Tx,
  burrowId: string,
  actorId: string,
): Promise<{ viewer: HouseViewer; screenId: string; doorDeviceIds: readonly string[] } | null> {
  const row = await loadPrincipalRow(db as Db, actorId);
  if (!row || row.burrowId !== burrowId || row.kind !== 'system' || row.system !== SYSTEM_ROOM_SCREEN)
    return null;
  if (row.revokedAt) return null;
  const [screen] = await db
    .select({
      id: houseRoomScreens.id,
      picks: houseRoomScreens.picks,
      endpointRevokedAt: applianceEndpoints.revokedAt,
    })
    .from(houseRoomScreens)
    .innerJoin(applianceEndpoints, eq(applianceEndpoints.id, houseRoomScreens.endpointId))
    .where(eq(houseRoomScreens.principalId, actorId));
  if (!screen || screen.endpointRevokedAt) return null;
  return {
    viewer: ROOM_SCREEN_DOOR_VIEWER,
    screenId: screen.id,
    doorDeviceIds: parseRoomScreenPicks(screen.picks).doors,
  };
}

/** A House refusal with the code the screen and the owner's app word it by. */
export function taggedHouseError(
  httpCode: 'bad_request' | 'conflict' | 'forbidden',
  code: string,
  message: string,
): ApiError {
  return new ApiError(httpCode, message, { details: { code } });
}
