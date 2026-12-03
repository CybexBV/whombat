/**
 * Session-native operation for Whombat House (session minor 37): `house.watch` tells the box which room this
 * session currently has open (or null when none), so live `house` topic frames include that room's devices and
 * the bridge subscribes only to watched rooms. Held in memory for this session only; cleared on disconnect.
 */
import { HouseRoomId } from '@whombat/core/ids';
import { z } from 'zod';

export const HouseWatchInput = z.strictObject({
  roomId: HouseRoomId.nullable(),
});
export type HouseWatchInput = z.infer<typeof HouseWatchInput>;

export const HouseWatchOutput = z.strictObject({
  ok: z.literal(true),
  roomId: HouseRoomId.nullable(),
});
export type HouseWatchOutput = z.infer<typeof HouseWatchOutput>;
