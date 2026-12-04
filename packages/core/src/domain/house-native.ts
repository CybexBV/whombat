// Native integrations of the house service (`apps/house`): what crosses between the house service, the server and
// the apps while a person finds and sets up a hub or device on the home network. Device state and actions reuse the
// house model in `house.ts`; nothing here is prose: apps phrase every key from their own EN and NL catalogs.
import { z } from 'zod';

/** Every integration the house service knows. A new one is added here first, then in `apps/house`. */
export const HOUSE_INTEGRATIONS = [
  'hue',
  'shelly',
  'homewizard',
  'esphome',
  'knx',
  'nibe',
  'sonos',
  'motionblinds',
  'doorbird',
  'matter',
  'zigbee',
  'zwave',
] as const;
export const HouseIntegrationId = z.enum(HOUSE_INTEGRATIONS);
export type HouseIntegrationId = z.infer<typeof HouseIntegrationId>;

/**
 * Integrations a Home Assistant device can move onto in House: every native house-service integration
 * plus server-run integrations such as UniFi Protect. Kept distinct from `HOUSE_INTEGRATIONS` so the
 * house service's own integration list and setup flows stay scoped to `apps/house`.
 */
export const HOUSE_MOVE_INTEGRATIONS = [...HOUSE_INTEGRATIONS, 'unifi_protect'] as const;
export const HouseMoveIntegrationId = z.enum(HOUSE_MOVE_INTEGRATIONS);
export type HouseMoveIntegrationId = z.infer<typeof HouseMoveIntegrationId>;

/**
 * Shared: Home Assistant may keep talking to the same device while it moves over, so devices move one by one.
 * Takeover: the device talks to one controller only (NibeGW's UDP target, a pairing, a radio network), so the whole
 * integration moves at once.
 */
export const HouseIntegrationSharing = z.enum(['shared', 'takeover']);
export type HouseIntegrationSharing = z.infer<typeof HouseIntegrationSharing>;

/** A catalog key the apps phrase, such as `hue.press_link` or `knx.project_file`. */
export const HouseTextKey = z
  .string()
  .min(3)
  .max(80)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/);
export type HouseTextKey = z.infer<typeof HouseTextKey>;

/**
 * Hardware and protocol identifiers reported by a native integration for a device so Whombat can
 * match it strictly against an existing Home Assistant device without ever guessing by name.
 */
/**
 * The most group addresses a KNX device reports. Far above any real device (a thermostat with every reading uses a few
 * dozen), so an address Whombat leaves out never makes an entity look as if it weren't in the project.
 */
export const KNX_DEVICE_GROUP_ADDRESSES_MAX = 1024;

export const HouseNativeDeviceIdentifiers = z.object({
  /** Normalized or raw MAC addresses reported by the device or hub. */
  macs: z.array(z.string().min(1).max(64)).max(16).optional(),
  /** Hardware serial number. */
  serialNumber: z.string().min(1).max(160).nullable().optional(),
  /** Philips Hue CLIP v2 resource id or uniqueid (e.g. `00:17:88:01:02:03:04:05-0b`). */
  hueId: z.string().min(1).max(160).nullable().optional(),
  /** Matter unique identifier (fabric-independent unique id / serial or node identifier). */
  matterUniqueId: z.string().min(1).max(200).nullable().optional(),
  /** Zigbee IEEE 64-bit address (e.g. `00:15:8d:00:01:23:45:67` or `0x00158d0001234567`). */
  zigbeeIeee: z.string().min(1).max(64).nullable().optional(),
  /** Z-Wave `homeId-nodeId` (or node identifier) string. */
  zwaveNode: z.string().min(1).max(120).nullable().optional(),
  /** Additional integration-specific unique ids matching Home Assistant's device registry identifiers. */
  uniqueIds: z.array(z.string().min(1).max(200)).max(32).optional(),
  /** KNX group addresses (`1/2/3`) the device uses: what Home Assistant's YAML entity ids are built from. */
  groupAddresses: z.array(z.string().min(5).max(16)).max(KNX_DEVICE_GROUP_ADDRESSES_MAX).optional(),
  /** Optional transport/protocol variant when an integration supports both shared and takeover modes (e.g. `modbus` vs `nibegw` for Nibe). */
  protocol: z.string().min(1).max(40).nullable().optional(),
  /** Gateway IP or host when a takeover integration talks through a single-target gateway (e.g. NibeGW). */
  gatewayHost: z.string().min(1).max(255).nullable().optional(),
  /** Active read-only side-by-side relay target (`host:port`) when forwarding gateway frames to Home Assistant. */
  relayTarget: z.string().min(1).max(255).nullable().optional(),
});
export type HouseNativeDeviceIdentifiers = z.infer<typeof HouseNativeDeviceIdentifiers>;

const STRICT_IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** True when `value` is a dotted-quad IPv4 literal (no DNS hostnames, no leading zeros, no IPv6). */
export function isStrictIpv4(value: string): boolean {
  return STRICT_IPV4_RE.test(value.trim());
}

/**
 * Read-only side-by-side relay target for a NibeGW UDP gateway (usually Home Assistant's IPv4 address).
 * Home Assistant receives heat-pump frames and read replies; Whombat alone sends writes.
 */
export const HouseNibeRelaySetting = z.object({
  targetHost: z
    .string()
    .trim()
    .min(7)
    .max(15)
    .refine(isStrictIpv4, { message: 'Relay target must be an IPv4 address.' }),
  targetPort: z.number().int().min(1).max(65535).default(9999),
  /** Always true: two writers on NibeGW's stateless `0x6C` write replies would collide. */
  readOnly: z.literal(true).default(true),
});
export type HouseNibeRelaySetting = z.infer<typeof HouseNibeRelaySetting>;

export const HOUSE_NIBE_RELAY_STATES = ['active', 'fault', 'external_controller'] as const;
export const HouseNibeRelayState = z.enum(HOUSE_NIBE_RELAY_STATES);
export type HouseNibeRelayState = z.infer<typeof HouseNibeRelayState>;

export const HOUSE_NIBE_RELAY_FAULT_CODES = ['invalid_target', 'bind_failed', 'send_failed'] as const;
export const HouseNibeRelayFaultCode = z.enum(HOUSE_NIBE_RELAY_FAULT_CODES);
export type HouseNibeRelayFaultCode = z.infer<typeof HouseNibeRelayFaultCode>;

/** Live runtime status of the NibeGW read-only relay, kept separate from Whombat's own pump control. */
export const HouseNibeRelayStatus = z.object({
  state: HouseNibeRelayState,
  faultCode: HouseNibeRelayFaultCode.nullable().optional(),
  /** Short technical detail (e.g. OS socket error like EADDRINUSE), shown under More detail. */
  detail: z.string().max(200).nullable().optional(),
});
export type HouseNibeRelayStatus = z.infer<typeof HouseNibeRelayStatus>;

/**
 * Thermostat control parameters applied to a native KNX climate capability (carried over from Home Assistant
 * during a move so Whombat keeps the exact write mode, shift step, and temperature limits HA used).
 */
export const HouseKnxSetpointShiftOverride = z.object({
  capabilityKey: z.string().min(1).max(200),
  /** Which write mode Home Assistant's matched unique_id used (`_None` -> `'setpoint'`, `_<shift>` -> `'shift'`). */
  mode: z.enum(['setpoint', 'shift']).optional(),
  /** DPT 6.010 shift step in Kelvin per count (from HA KNX `temperature_step` / `target_temp_step`). */
  step: z.number().positive().max(5).optional(),
  min: z.number().min(-30).max(0).optional(),
  max: z.number().min(0).max(30).optional(),
  /** Absolute target temperature lower bound from HA `min_temp`. */
  minTemp: z.number().min(-20).max(60).optional(),
  /** Absolute target temperature upper bound from HA `max_temp`. */
  maxTemp: z.number().min(-20).max(60).optional(),
});
export type HouseKnxSetpointShiftOverride = z.infer<typeof HouseKnxSetpointShiftOverride>;

/** Narrow live configuration updates supported on an already-set-up native integration instance. */
export const HouseNativeInstancePatch = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('nibe_relay'),
    relay: HouseNibeRelaySetting.nullable(),
  }),
  z.object({
    kind: z.literal('knx_setpoint_shifts'),
    overrides: z.array(HouseKnxSetpointShiftOverride).min(1).max(200),
  }),
]);
export type HouseNativeInstancePatch = z.infer<typeof HouseNativeInstancePatch>;

/** Something an integration found on the home network that could be set up. */
export const HouseNativeFound = z.object({
  integration: HouseIntegrationId,
  /** Stable per thing (a bridge id, a MAC address, a serial number), so a thing found twice is one entry. */
  key: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  model: z.string().max(120).nullable(),
  host: z.string().max(255).nullable(),
  port: z.number().int().min(1).max(65535).nullable(),
  /** True when an instance of this integration already runs for this key. */
  alreadySetUp: z.boolean(),
});
export type HouseNativeFound = z.infer<typeof HouseNativeFound>;

export const HouseSetupFieldKind = z.enum(['text', 'secret', 'number', 'host', 'select', 'toggle']);
export type HouseSetupFieldKind = z.infer<typeof HouseSetupFieldKind>;

export const HouseSetupField = z.object({
  key: z.string().min(1).max(64),
  kind: HouseSetupFieldKind,
  labelKey: HouseTextKey,
  hintKey: HouseTextKey.optional(),
  optional: z.boolean().default(false),
  /** For `select`: the values to choose from (their labels are `${labelKey}.${value}` in the catalogs). */
  options: z.array(z.string().min(1).max(80)).max(50).optional(),
  /** Prefilled value; never set for `secret`. */
  value: z.union([z.string().max(255), z.number(), z.boolean()]).optional(),
  /** True when the field shows a value for the person to copy rather than edit. */
  readOnly: z.boolean().optional(),
});
export type HouseSetupField = z.infer<typeof HouseSetupField>;

/**
 * The longest a step may wait on the person (a button to press, a pairing window). With the house service's and the
 * server's margins on top, one setup turn stays inside the five minutes a session request may take.
 */
export const HOUSE_SETUP_STEP_MAX_SECONDS = 270;

/** One step of setting up an integration instance, shown as a card in the apps and filled by a person or Dusty. */
export const HouseSetupStep = z.discriminatedUnion('kind', [
  /** A few fields to fill in (an address, a key printed on the device). */
  z.object({
    kind: z.literal('form'),
    stepKey: HouseTextKey,
    fields: z.array(HouseSetupField).min(1).max(12),
    /** How long the service may take with the answer (a Matter pairing): its turn gets these and a margin. */
    seconds: z.number().int().min(5).max(HOUSE_SETUP_STEP_MAX_SECONDS).optional(),
  }),
  /** Press a button on the hub, then continue (Hue's link button); the service keeps trying until `seconds` pass. */
  z.object({
    kind: z.literal('press_button'),
    stepKey: HouseTextKey,
    seconds: z.number().int().min(5).max(HOUSE_SETUP_STEP_MAX_SECONDS),
  }),
  /** A code shown on or printed on the device. */
  z.object({ kind: z.literal('pin'), stepKey: HouseTextKey, length: z.number().int().min(4).max(64) }),
  /** A file to import (a KNX project, Nibe's register export). */
  z.object({
    kind: z.literal('file'),
    stepKey: HouseTextKey,
    accept: z.array(z.string().min(1).max(40)).min(1).max(8),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(64 * 1024 * 1024),
  }),
  /** A pairing window the person opens on the device, while the service listens. */
  z.object({
    kind: z.literal('pairing_window'),
    stepKey: HouseTextKey,
    seconds: z.number().int().min(5).max(HOUSE_SETUP_STEP_MAX_SECONDS),
  }),
  /** Choose some of what the integration found behind the hub (which KNX group addresses, which Nibe registers). */
  z.object({
    kind: z.literal('choose'),
    stepKey: HouseTextKey,
    choices: z
      .array(
        z.object({ key: z.string().min(1).max(200), name: z.string().min(1).max(160), chosen: z.boolean() }),
      )
      .max(2000),
  }),
  /** Ask the owner to confirm repairing an already-set-up instance with the newly entered settings. */
  z.object({
    kind: z.literal('confirm'),
    stepKey: HouseTextKey,
    title: z.string().min(1).max(120),
    instanceId: z.string().min(1).max(64),
  }),
]);
export type HouseSetupStep = z.infer<typeof HouseSetupStep>;

/** The step as it goes out: a wait longer than one turn may take is cut to the longest one. */
export function capSetupStepWait<S extends HouseSetupStep | null>(step: S): S {
  if (!step || (step.kind !== 'press_button' && step.kind !== 'pairing_window')) return step;
  return step.seconds > HOUSE_SETUP_STEP_MAX_SECONDS
    ? { ...step, seconds: HOUSE_SETUP_STEP_MAX_SECONDS }
    : step;
}

/** A person's (or Dusty's) answer to the current step. Files travel as base64 inside the session's own encryption. */
export const HouseSetupAnswer = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('form'),
    values: z.record(z.string().max(64), z.union([z.string().max(4096), z.number(), z.boolean()])),
  }),
  z.object({ kind: z.literal('pressed') }),
  z.object({ kind: z.literal('pin'), pin: z.string().min(4).max(64) }),
  z.object({ kind: z.literal('file'), name: z.string().min(1).max(255), contentBase64: z.string() }),
  z.object({ kind: z.literal('pairing_open') }),
  z.object({ kind: z.literal('choose'), keys: z.array(z.string().min(1).max(200)).max(2000) }),
  z.object({ kind: z.literal('confirm'), confirmed: z.boolean() }),
]);
export type HouseSetupAnswer = z.infer<typeof HouseSetupAnswer>;

export const HOUSE_SETUP_ERROR_CODES = [
  'not_reached',
  'thread_not_reached',
  'not_found',
  'refused',
  'wrong_code',
  'button_not_pressed',
  'bad_file',
  'already_set_up',
  'unsupported_model',
  'timed_out',
  'failed',
] as const;
export const HouseSetupErrorCode = z.enum(HOUSE_SETUP_ERROR_CODES);
export type HouseSetupErrorCode = z.infer<typeof HouseSetupErrorCode>;

/**
 * English words an integration may send for its own keys (step, field, option and hint keys), so an app older than the
 * integration still shows something readable. Apps use them only for a key their own catalogs lack.
 */
export const HouseSetupWords = z
  .record(HouseTextKey, z.string().min(1).max(400))
  .refine((words) => Object.keys(words).length <= 120, 'At most 120 words per turn');
export type HouseSetupWords = z.infer<typeof HouseSetupWords>;

/** What a setup turn answers: the next step, done, or a refusal with the step to try again. */
export const HouseSetupTurn = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('step'),
    setupId: z.string().min(1).max(64),
    step: HouseSetupStep,
    words: HouseSetupWords.optional(),
  }),
  z.object({
    kind: z.literal('error'),
    setupId: z.string().min(1).max(64),
    errorCode: HouseSetupErrorCode,
    /** Optional catalog key with plain-language guidance (e.g. `hue.update_bridge`). */
    hintKey: HouseTextKey.optional(),
    words: HouseSetupWords.optional(),
    /** The device's or hub's own words, shown under More detail. */
    detail: z.string().max(300).nullable(),
    step: HouseSetupStep.nullable(),
  }),
  z.object({
    kind: z.literal('done'),
    setupId: z.string().min(1).max(64),
    instanceId: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
  }),
]);
export type HouseSetupTurn = z.infer<typeof HouseSetupTurn>;

/** Outcome of removing one device from a native integration (`unpaired`, `forgotten`, or `refused`). */
export const HouseDeviceRemoveOutcome = z.enum(['unpaired', 'forgotten', 'refused']);
export type HouseDeviceRemoveOutcome = z.infer<typeof HouseDeviceRemoveOutcome>;
