/**
 * Session-native operation for Whombat House (session minor 41): `house.watch` tells the box which room this
 * session currently has open (or null when none), so live `house` topic frames include that room's devices and
 * the bridge subscribes only to watched rooms. Held in memory for this session only; cleared on disconnect.
 *
 * App builders: send `house.watch` again for any open room on every session ready (both new and resumed) and
 * re-read House without cancelling in-flight reads (`cancelRefetch: false`), because live frames are not stored
 * in the session event log and the server clears watch state when a connection drops. Re-watching the same room
 * on a live connection is safe and does not re-seed the watched-room diff baseline.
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
