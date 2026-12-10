/**
 * Home API 2.8: adding Zigbee, Philips Hue and Matter devices directly on the Home box (`zigbee`, `zigbee.permitJoin`,
 * `hue.pair`, `matter.commission`), with live progress messages. Removing any device goes through `devices.delete`.
 * Owners and admins only.
 */
import { z } from 'zod';
import {
  Count,
  DeviceId,
  HueBridgeId,
  Label,
  Name,
  RoomId,
  SerialPath,
  Timestamp,
  ZigbeeIeeeAddress,
} from '../common.js';
import { DeviceRow } from '../model.js';
import { HomeNetworkAddress, ZigbeeAdapter, ZigbeeChannel } from '../setup.js';

/** The minor of major 2 that adds Zigbee, Hue and Matter device onboarding calls. */
export const HOME_DEVICE_SETUP_MINOR = 8;

/* Zigbee --------------------------------------------------------------------------------------------------------- */

/** Current state of the Home box's Zigbee coordinator and join window. */
export const ZigbeeStatus = z.object({
  on: z.boolean(),
  adapterFound: z.boolean(),
  portPath: SerialPath.nullable(),
  adapter: ZigbeeAdapter.nullable(),
  channel: ZigbeeChannel.nullable(),
  /** When the current permit-join window ends; null when joining is closed. */
  permitJoinUntil: Timestamp.nullable(),
  devices: Count,
});
export type ZigbeeStatus = z.infer<typeof ZigbeeStatus>;

/** Open Zigbee joining for 1–254 seconds, or 0 to stop permit-join immediately. */
export const ZigbeePermitJoinInput = z.strictObject({
  seconds: z.number().int().min(0).max(254),
});
export type ZigbeePermitJoinInput = z.infer<typeof ZigbeePermitJoinInput>;

/** Live message: Zigbee permit-join window opened or closed. */
export const ZigbeePermitJoinLive = z.object({
  kind: z.literal('zigbee_permit_join'),
  open: z.boolean(),
  until: Timestamp.nullable(),
});
export type ZigbeePermitJoinLive = z.infer<typeof ZigbeePermitJoinLive>;

/** Live message: a new Zigbee device joined and was added to the Home box. */
export const ZigbeeJoinedLive = z.object({
  kind: z.literal('zigbee_joined'),
  device: DeviceId,
  ieee: ZigbeeIeeeAddress,
  name: Name,
  model: Label.nullable(),
});
export type ZigbeeJoinedLive = z.infer<typeof ZigbeeJoinedLive>;

/** Live message: a Zigbee device left the network. */
export const ZigbeeLeftLive = z.object({
  kind: z.literal('zigbee_left'),
  device: DeviceId.nullable(),
  ieee: ZigbeeIeeeAddress,
});
export type ZigbeeLeftLive = z.infer<typeof ZigbeeLeftLive>;

/* Philips Hue ---------------------------------------------------------------------------------------------------- */

export const HuePairInput = z.strictObject({
  address: HomeNetworkAddress,
  bridgeId: HueBridgeId.optional(),
});
export type HuePairInput = z.infer<typeof HuePairInput>;

/**
 * Pairing a Philips Hue bridge: answers `press_button` until the link button on the bridge is pressed,
 * then `paired` with the devices found on that bridge.
 */
export const HuePairOutput = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('press_button'),
    address: HomeNetworkAddress,
    bridgeId: HueBridgeId.nullable(),
  }),
  z.object({
    state: z.literal('paired'),
    bridgeId: HueBridgeId,
    address: HomeNetworkAddress,
    name: Name.nullable(),
    devices: z.array(DeviceRow).max(128),
  }),
]);
export type HuePairOutput = z.infer<typeof HuePairOutput>;

/* Matter commissioning ------------------------------------------------------------------------------------------- */

/**
 * A Matter setup code: an 11- or 21-digit manual pairing code (spaces or hyphens allowed) or an `MT:` Base38 QR
 * payload.
 */
export const MatterSetupCode = z
  .string()
  .trim()
  .min(11)
  .max(200)
  .refine((raw) => {
    if (raw.startsWith('MT:')) {
      return /^MT:[0-9A-Z.*-]{19,197}$/.test(raw);
    }
    const digits = raw.replace(/[\s-]/g, '');
    return /^\d{11}$/.test(digits) || /^\d{21}$/.test(digits);
  }, 'an 11- or 21-digit Matter manual code or an MT: QR payload');
export type MatterSetupCode = z.infer<typeof MatterSetupCode>;

export const MATTER_COMMISSION_STEPS = [
  'validating_code',
  'discovering',
  'connecting',
  'commissioning',
  'reading_device',
  'done',
  'failed',
] as const;
export const MatterCommissionStep = z.enum(MATTER_COMMISSION_STEPS);
export type MatterCommissionStep = z.infer<typeof MatterCommissionStep>;

export const MATTER_COMMISSION_PROBLEMS = [
  'invalid_code',
  'ble_only',
  'not_found',
  'timeout',
  'wrong_passcode',
  'commissioning_failed',
  'busy',
  'door_lock_unsupported',
] as const;
export const MatterCommissionProblem = z.enum(MATTER_COMMISSION_PROBLEMS);
export type MatterCommissionProblem = z.infer<typeof MatterCommissionProblem>;

export const MatterCommissionInput = z.strictObject({
  code: MatterSetupCode,
  name: Name.optional(),
  room: RoomId.nullable().optional(),
});
export type MatterCommissionInput = z.infer<typeof MatterCommissionInput>;

export const MatterCommissionOutput = z.object({
  device: DeviceRow,
});
export type MatterCommissionOutput = z.infer<typeof MatterCommissionOutput>;

/** Live progress updates emitted while `matter.commission` runs. */
export const MatterCommissioningLive = z.object({
  kind: z.literal('matter_commissioning'),
  step: MatterCommissionStep,
  device: DeviceId.nullable().optional(),
  problem: MatterCommissionProblem.nullable().optional(),
});
export type MatterCommissioningLive = z.infer<typeof MatterCommissioningLive>;
