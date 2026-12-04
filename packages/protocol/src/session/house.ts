/**
 * Session-native operations for Whombat House:
 * - `house.watch` (minor 42): tells the box which room this session currently has open (or null when none), so live
 *   `house` topic frames include that room's devices and the bridge subscribes only to watched rooms. Held in memory
 *   for this session only; cleared on disconnect.
 * - `house.roomScreens.*` (minor 50): owner-only management of House room screens (list, enroll from 6-letter code,
 *   rename / move room / pick optional camera, remove with immediate revocation).
 * - `screen.house.*` (minor 50): room-screen-only operations (`screen.house.state`, `screen.house.act`,
 *   `screen.house.image`), strictly isolated from personal desk screens and owner/member sessions.
 * - `house.presence.reporter.set` (minor 81): this device's presence-only key for the person's house, with which a
 *   locked phone reports Home or Away and nothing else.
 */
import {
  DeskScreenCode,
  DeskScreenSize,
  displayLine,
  HOUSE_ROOM_SCREENS_MAX,
  HouseRoomScreen,
  HouseRoomScreenAction,
  HouseRoomScreenActResult,
  HouseRoomScreenCameraOption,
  HouseRoomScreenState,
} from '@whombat/core/domain';
import {
  HouseCapabilityId,
  HouseDeviceId,
  HouseRoomId,
  HouseRoomScreenId,
  HouseSceneId,
} from '@whombat/core/ids';
import { z } from 'zod';
import { PeerIdString } from './common.js';
import { ScreenImage } from './desk-screens.js';

const ScreenName = displayLine(40);

export const HouseWatchInput = z.strictObject({
  roomId: HouseRoomId.nullable(),
});
export type HouseWatchInput = z.infer<typeof HouseWatchInput>;

export const HouseWatchOutput = z.strictObject({
  ok: z.literal(true),
  roomId: HouseRoomId.nullable(),
});
export type HouseWatchOutput = z.infer<typeof HouseWatchOutput>;

/* Owner room-screen management (minor 50, `app` channel) -------------------------------------------------------- */

export const HouseRoomScreensListInput = z.strictObject({});
export type HouseRoomScreensListInput = z.infer<typeof HouseRoomScreensListInput>;

export const HouseRoomScreensListOutput = z.object({
  screens: z.array(HouseRoomScreen).max(HOUSE_ROOM_SCREENS_MAX),
  canAdd: z.boolean(),
  cameras: z.array(HouseRoomScreenCameraOption).max(100),
});
export type HouseRoomScreensListOutput = z.infer<typeof HouseRoomScreensListOutput>;

export const HouseRoomScreensAddInput = z.strictObject({
  code: DeskScreenCode,
  name: ScreenName,
  roomId: HouseRoomId,
  cameraDeviceId: HouseDeviceId.nullable().optional(),
});
export type HouseRoomScreensAddInput = z.infer<typeof HouseRoomScreensAddInput>;

export const HouseRoomScreensAddOutput = HouseRoomScreen;
export type HouseRoomScreensAddOutput = z.infer<typeof HouseRoomScreensAddOutput>;

export const HouseRoomScreensUpdateInput = z.strictObject({
  screenId: HouseRoomScreenId,
  name: ScreenName.optional(),
  roomId: HouseRoomId.optional(),
  cameraDeviceId: HouseDeviceId.nullable().optional(),
});
export type HouseRoomScreensUpdateInput = z.infer<typeof HouseRoomScreensUpdateInput>;

export const HouseRoomScreensUpdateOutput = HouseRoomScreen;
export type HouseRoomScreensUpdateOutput = z.infer<typeof HouseRoomScreensUpdateOutput>;

export const HouseRoomScreensRemoveInput = z.strictObject({
  screenId: HouseRoomScreenId,
});
export type HouseRoomScreensRemoveInput = z.infer<typeof HouseRoomScreensRemoveInput>;

/* Room screen operations (minor 50, `screen` channel, room-screen endpoints only) ------------------------------- */

export const ROOM_SCREEN_OPS = ['screen.house.state', 'screen.house.act', 'screen.house.image'] as const;
const ROOM_SCREEN_OP_SET: ReadonlySet<string> = new Set(ROOM_SCREEN_OPS);

/** True when `op` belongs exclusively to a Whombat House room screen session. */
export function isRoomScreenOp(op: string): boolean {
  return ROOM_SCREEN_OP_SET.has(op);
}

export const ScreenHouseStateInput = z.strictObject({
  size: DeskScreenSize.optional(),
});
export type ScreenHouseStateInput = z.infer<typeof ScreenHouseStateInput>;

export const ScreenHouseStateOutput = HouseRoomScreenState;
export type ScreenHouseStateOutput = z.infer<typeof ScreenHouseStateOutput>;

export const ScreenHouseActInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('capability'),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    action: HouseRoomScreenAction,
  }),
  z.strictObject({
    kind: z.literal('scene'),
    sceneId: HouseSceneId,
  }),
]);
export type ScreenHouseActInput = z.infer<typeof ScreenHouseActInput>;

export const ScreenHouseActOutput = HouseRoomScreenActResult;
export type ScreenHouseActOutput = z.infer<typeof ScreenHouseActOutput>;

export const ScreenHouseImageInput = z.strictObject({
  deviceId: HouseDeviceId,
  ref: z
    .string()
    .min(16)
    .max(600)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});
export type ScreenHouseImageInput = z.infer<typeof ScreenHouseImageInput>;

export const ScreenHouseImageOutput = ScreenImage;
export type ScreenHouseImageOutput = z.infer<typeof ScreenHouseImageOutput>;

/**
 * `house.presence.reporter.set`: this device's presence-only key for the person's house in `burrow` (a raw Ed25519
 * public key, hex), replacing the one it had; null removes it. The box answers with the key's peer id (null when
 * removed).
 */
export const HousePresenceReporterSetInput = z.strictObject({
  burrow: z.string().min(1).max(63),
  publicKey: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
});
export type HousePresenceReporterSetInput = z.infer<typeof HousePresenceReporterSetInput>;

export const HousePresenceReporterSetOutput = z.strictObject({
  peerId: PeerIdString.nullable(),
});
export type HousePresenceReporterSetOutput = z.infer<typeof HousePresenceReporterSetOutput>;
