/**
 * A door, gate or lock the owner put on a room screen, worked from the screen without a PIN.
 */
import {
  HOUSE_ROOM_SCREEN_CONFIRMED_COMMANDS,
  type HouseActionResult,
  HouseRoomScreenDoorCommand,
} from '@whombat/core';
import { HouseCapabilityId, HouseDeviceId } from '@whombat/core/ids';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { houseRoomScreens } from '../db/schema/index';
import { forbidden } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { prepareAndRunHouseAction } from './commands-actions';
import { parseRoomScreenPicks, taggedHouseError } from './room-screen-access';

/** A door tapped on a room screen that reaches the engine later than this is never sent: a gate mustn't move late. */
export const ROOM_SCREEN_DOOR_DEADLINE_MS = 15_000;

/**
 * A door, gate or lock the owner put on a room screen, sent without a PIN as the screen's own signer: the screen's
 * intent is signed here, then it goes through `house.door`'s own checks (door kinds, availability, a deadline, never
 * sent again, a `house_actions` row with the screen as actor) and settles as the smart home's signer. Opening and
 * unlocking need the screen's on-screen confirm.
 */
export const houseRoomScreenDoor = defineCommand({
  name: 'screen.house.door',
  schema: z.object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    command: HouseRoomScreenDoorCommand,
    confirmed: z.literal(true).optional(),
  }),
  async apply(tx, ctx, input): Promise<HouseActionResult> {
    const actorPrincipal = await loadPrincipalRow(tx, ctx.actor.id);
    if (
      actorPrincipal?.kind !== 'system' ||
      actorPrincipal.system !== 'room_screen' ||
      actorPrincipal.revokedAt
    ) {
      throw forbidden('Only a room screen principal may run screen.house.door.');
    }
    const [screenRow] = await tx
      .select()
      .from(houseRoomScreens)
      .where(
        and(eq(houseRoomScreens.principalId, ctx.actor.id), eq(houseRoomScreens.burrowId, ctx.burrow.id)),
      );
    if (!screenRow) throw forbidden('This room screen is not active.');
    if (!parseRoomScreenPicks(screenRow.picks).doors.includes(input.deviceId)) {
      throw taggedHouseError('forbidden', 'not_allowed', 'That door isn’t on this screen.');
    }
    if (HOUSE_ROOM_SCREEN_CONFIRMED_COMMANDS.has(input.command) && input.confirmed !== true) {
      throw taggedHouseError(
        'bad_request',
        'confirm_first',
        'Ask on the screen before opening or unlocking.',
      );
    }
    await ctx.emit({
      type: 'house.room_screen_door',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        screenId: screenRow.id,
        deviceId: input.deviceId,
        capabilityId: input.capabilityId,
        command: input.command,
      },
    });
    return prepareAndRunHouseAction(tx, ctx, 'house.door', {
      deviceId: input.deviceId,
      capabilityId: input.capabilityId,
      action: { kind: 'door', command: input.command },
      notAfter: new Date(ctx.now.getTime() + ROOM_SCREEN_DOOR_DEADLINE_MS).toISOString(),
    });
  },
});
