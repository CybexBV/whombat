/**
 * Whombat's Apple Home bridge, the parts the server, the house service and the apps share: the owner's picks (what
 * Apple Home shows and what it may do with doors), the bridge's status, the house the server hands the bridge, and the
 * pure rules that decide which capability Apple Home shows and which door command it may send.
 *
 * The bridge itself (`apps/house/src/homekit/`) and the server both judge writes with these rules, so a door Apple Home
 * may only see can never be moved, whichever side is asked.
 */
import { z } from 'zod';
import { Timestamp } from '../domain/common.js';
import {
  type HouseActionCommand,
  type HouseCapability,
  HouseCapabilityState,
  HouseClimateLimits,
  HouseDevice,
  type HouseDoorActionKind,
  type HouseDoorKind,
  type HouseMemberPermissions,
  HouseRoom,
  HouseTempUnit,
} from '../domain/house.js';
import { HouseCapabilityId, HouseDeviceId, HouseId } from '../ids.js';
import { DOOR_CONTACT_CLASSES, DOOR_COVER_CLASSES, parseTempUnit } from './classify.js';
import { doorActionsFor } from './doors.js';

/** Apple Home shows at most 149 accessories behind one bridge (150 with the bridge itself). */
export const APPLE_HOME_MAX_BRIDGED = 149;

/** Most device ids one pick list holds; the bridge itself shows at most `APPLE_HOME_MAX_BRIDGED`. */
export const APPLE_HOME_MAX_PICKS = 400;

/**
 * How long a write from Apple Home may wait before it is too late to send to the device. The Home app gives up on a
 * write after 9 s (`OPERATION_TIMED_OUT`), so a write must never reach a device after the person was told it failed.
 */
export const APPLE_HOME_WRITE_TTL_MS = 8_000;

/** How long the bridge waits for the server's answer to a write: past the deadline, before the Home app's 9 s. */
export const APPLE_HOME_ANSWER_TIMEOUT_MS = 8_500;

/**
 * What Apple Home may do with a picked door, lock, gate, garage door or the alarm:
 * - `read_only`: it only shows the state;
 * - `safe_only`: it may lock a lock and arm the alarm, nothing else;
 * - `allow_act`: it may also unlock, open, close and disarm. Only ever chosen for one device at a time.
 */
export const HouseAppleHomeDoorPolicy = z.enum(['read_only', 'safe_only', 'allow_act']);
export type HouseAppleHomeDoorPolicy = z.infer<typeof HouseAppleHomeDoorPolicy>;

/** The bridge-wide door default; `allow_act` is never a default for every door at once. */
export const HouseAppleHomeDefaultDoorPolicy = z.enum(['read_only', 'safe_only']);
export type HouseAppleHomeDefaultDoorPolicy = z.infer<typeof HouseAppleHomeDefaultDoorPolicy>;

const DeviceIdList = z.array(HouseDeviceId).max(APPLE_HOME_MAX_PICKS);

/** The owner's picks: everyday devices, and doors with what Apple Home may do with them. Empty by default. */
export const HouseAppleHomePicks = z.object({
  exposedDeviceIds: DeviceIdList,
  doors: z.object({
    exposedDeviceIds: DeviceIdList,
    actionPolicy: HouseAppleHomeDefaultDoorPolicy,
    devicePolicies: z.record(HouseDeviceId, HouseAppleHomeDoorPolicy),
  }),
});
export type HouseAppleHomePicks = z.infer<typeof HouseAppleHomePicks>;

export const EMPTY_APPLE_HOME_PICKS: HouseAppleHomePicks = {
  exposedDeviceIds: [],
  doors: { exposedDeviceIds: [], actionPolicy: 'read_only', devicePolicies: {} },
};

/** What the server keeps on the house (`houses.apple_home`): whether the bridge runs, and the picks. */
export const HouseAppleHomeSettings = z.object({
  enabled: z.boolean(),
  picks: HouseAppleHomePicks,
});
export type HouseAppleHomeSettings = z.infer<typeof HouseAppleHomeSettings>;

export const APPLE_HOME_OFF: HouseAppleHomeSettings = { enabled: false, picks: EMPTY_APPLE_HOME_PICKS };

/**
 * Where the bridge is: `off` (not turned on), `waiting` (on, waiting for the house from the server), `starting`,
 * `running`, `failed` (it tries again by itself; `problem` says why) or `paused` (a restored box waits to be released).
 */
export const HouseAppleHomeBridgeState = z.enum([
  'off',
  'waiting',
  'starting',
  'running',
  'failed',
  'paused',
]);
export type HouseAppleHomeBridgeState = z.infer<typeof HouseAppleHomeBridgeState>;

/** Why the bridge isn't running; the apps phrase it. */
export const HouseAppleHomeProblem = z.enum([
  'port_busy',
  'no_home_network',
  'no_port',
  'start_failed',
  'house_service_unavailable',
]);
export type HouseAppleHomeProblem = z.infer<typeof HouseAppleHomeProblem>;

/** An Apple device paired with the bridge (Apple Home's own pairing id). */
export const HouseAppleHomeController = z.object({
  id: z.string().min(1).max(64),
  isAdmin: z.boolean(),
});
export type HouseAppleHomeController = z.infer<typeof HouseAppleHomeController>;

/** The bridge's setup code (`123-45-678`) and its QR payload (`X-HM://…`): a secret, shown to the owner only. */
export const HouseAppleHomePairing = z.object({
  setupCode: z.string().regex(/^\d{3}-\d{2}-\d{3}$/),
  setupUri: z
    .string()
    .max(64)
    .regex(/^X-HM:\/\/[0-9A-Z]+$/),
});
export type HouseAppleHomePairing = z.infer<typeof HouseAppleHomePairing>;

/** The bridge as the house service reports it. `pairing` is only filled in on the owner's reads. */
export const HouseAppleHomeBridgeStatus = z.object({
  state: HouseAppleHomeBridgeState,
  problem: HouseAppleHomeProblem.nullable(),
  /** Since when it is in this state. */
  since: Timestamp.nullable(),
  port: z.number().int().min(0).max(65535).nullable(),
  paired: z.boolean(),
  controllers: z.array(HouseAppleHomeController).max(32),
  /** How many devices Apple Home shows now. */
  bridgedCount: z.number().int().min(0),
  houseId: HouseId.nullable(),
  pairing: HouseAppleHomePairing.nullable(),
});
export type HouseAppleHomeBridgeStatus = z.infer<typeof HouseAppleHomeBridgeStatus>;

/** The house the server hands the bridge: the picked devices with their capabilities and state, and every room. */
export const HouseAppleHomeSnapshot = z.object({
  houseName: z.string().min(1).max(80),
  temperatureUnit: HouseTempUnit,
  climateLimits: HouseClimateLimits.nullable(),
  rooms: z.array(HouseRoom).max(1000),
  devices: z.array(HouseDevice).max(APPLE_HOME_MAX_PICKS * 2),
});
export type HouseAppleHomeSnapshot = z.infer<typeof HouseAppleHomeSnapshot>;

/** One capability's new state for the bridge. */
export const HouseAppleHomeStateChange = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  state: HouseCapabilityState,
});
export type HouseAppleHomeStateChange = z.infer<typeof HouseAppleHomeStateChange>;

// ---------------------------------------------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------------------------------------------

/** Anything shaped like the picks (the bridge's own exposure config has optional door fields). */
export interface AppleHomeExposureLike {
  readonly exposedDeviceIds: readonly string[];
  readonly doors?: {
    readonly exposedDeviceIds: readonly string[];
    readonly actionPolicy?: HouseAppleHomeDefaultDoorPolicy;
    readonly devicePolicies?: Readonly<Record<string, HouseAppleHomeDoorPolicy>>;
  };
}

/** The HAP service a capability shows as in Apple Home. */
export type AppleHomeServiceKind =
  | 'light'
  | 'switch'
  | 'outlet'
  | 'fan'
  | 'window_covering'
  | 'window'
  | 'door_cover'
  | 'garage_door'
  | 'thermostat'
  | 'lock'
  | 'alarm'
  | 'temperature'
  | 'humidity'
  | 'light_sensor'
  | 'contact'
  | 'motion'
  | 'occupancy'
  | 'leak'
  | 'smoke'
  | 'co_binary'
  | 'co_level';

type DeviceClassPart = Pick<HouseDevice, 'deviceClass' | 'ownerSetClass'>;
type CapabilityPart = Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta'>;

const CONTACT_BINARY_CLASSES: ReadonlySet<string> = new Set([
  'door',
  'garage_door',
  'window',
  'opening',
  'contact',
  'lock',
]);
const LEAK_BINARY_CLASSES: ReadonlySet<string> = new Set(['moisture', 'leak', 'water']);
const PASSIVE_READING_KINDS: ReadonlySet<string> = new Set(['sensor', 'binary']);

/** True when a capability is a door, lock, gate, garage door, door contact or the alarm: a door pick for Apple Home. */
export function isAppleHomeDoorCapability(device: DeviceClassPart, cap: CapabilityPart): boolean {
  if (cap.kind === 'lock' || cap.kind === 'alarm') return true;
  if (cap.meta.doorKind != null) return true;
  if (cap.meta.isContact === true) return true;
  if (cap.seenWith === 'doors' || cap.actedWith === 'doors') return true;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  if (cap.kind === 'cover' && dc && DOOR_COVER_CLASSES.has(dc)) return true;
  if (cap.kind === 'binary' && dc && DOOR_CONTACT_CLASSES.has(dc)) return true;
  if (device.ownerSetClass && device.deviceClass === 'door') return true;
  return false;
}

/** The door kind of a door, lock, gate, garage door or alarm capability; null for a contact or anything else. */
export function appleHomeDoorKind(device: DeviceClassPart, cap: CapabilityPart): HouseDoorKind | null {
  if (cap.meta.doorKind) return cap.meta.doorKind;
  if (cap.kind === 'lock') return 'lock';
  if (cap.kind === 'alarm') return 'alarm';
  if (cap.kind === 'cover' && isAppleHomeDoorCapability(device, cap)) return 'cover';
  if ((cap.kind === 'switch' || cap.kind === 'button') && isAppleHomeDoorCapability(device, cap)) {
    return 'pulse';
  }
  return null;
}

/** Which HAP service a capability shows as, or null when Apple Home doesn't show it (unsupported or unsafe). */
export function appleHomeServiceKind(
  device: DeviceClassPart,
  cap: CapabilityPart & Pick<HouseCapability, 'state'>,
): AppleHomeServiceKind | null {
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  const doorCap = isAppleHomeDoorCapability(device, cap);

  switch (cap.kind) {
    case 'light':
      return 'light';
    case 'switch':
      // Pulse doors are never controllable switches; unclassified or owner-only switches stay out.
      if (doorCap || cap.meta.needsClass || cap.actedWith === 'owner') return null;
      return dc === 'outlet' ? 'outlet' : 'switch';
    case 'fan':
      return 'fan';
    case 'cover':
      if (doorCap) return dc === 'garage' || dc === 'gate' ? 'garage_door' : 'door_cover';
      if (cap.meta.needsClass || cap.actedWith === 'owner') return null;
      return dc === 'window' ? 'window' : 'window_covering';
    case 'climate':
      return 'thermostat';
    case 'lock':
      return 'lock';
    case 'alarm':
      return 'alarm';
    // A Whombat button is a press-to-trigger device action (often the owner's), not a remote.
    case 'button':
      return null;
    case 'sensor': {
      const unit = (cap.state.unit ?? cap.meta.unit ?? '').trim().toLowerCase();
      if (dc === 'temperature' || parseTempUnit(cap.state.unit ?? cap.meta.unit) !== null)
        return 'temperature';
      if (dc === 'humidity') return 'humidity';
      if (dc === 'illuminance' || dc === 'light' || unit === 'lx' || unit === 'lux') return 'light_sensor';
      if (dc === 'carbon_monoxide' || dc === 'co') return 'co_level';
      return null;
    }
    case 'binary':
      if (cap.meta.isContact || (dc && CONTACT_BINARY_CLASSES.has(dc))) return 'contact';
      if (dc === 'motion') return 'motion';
      if (dc === 'occupancy' || dc === 'presence') return 'occupancy';
      if (dc && LEAK_BINARY_CLASSES.has(dc)) return 'leak';
      if (dc === 'smoke') return 'smoke';
      if (dc === 'carbon_monoxide' || dc === 'co') return 'co_binary';
      return null;
    default:
      return null;
  }
}

/** True when a device may show in Apple Home at all: visible, still there, in a room and not the owner's. */
export function isAppleHomeEligibleDevice(
  device: Pick<HouseDevice, 'hidden' | 'gone' | 'placement' | 'deviceClass' | 'ownerSetClass'>,
): boolean {
  if (device.hidden || device.gone) return false;
  if (device.placement !== 'room') return false;
  if (device.ownerSetClass && device.deviceClass === 'owner') return false;
  return true;
}

/**
 * True when the picks show this capability: each capability is judged on its own, so picking a mixed device's
 * everyday control never shows its door contact, and a device picked only as a door keeps its passive readings.
 */
export function isAppleHomeCapabilityShown(
  device: Pick<HouseDevice, 'id' | 'hidden' | 'gone' | 'placement' | 'deviceClass' | 'ownerSetClass'>,
  cap: CapabilityPart & Pick<HouseCapability, 'state'>,
  picks: AppleHomeExposureLike,
): boolean {
  if (!isAppleHomeEligibleDevice(device)) return false;
  const inEveryday = picks.exposedDeviceIds.includes(device.id);
  const inDoors = picks.doors?.exposedDeviceIds.includes(device.id) ?? false;
  if (!inEveryday && !inDoors) return false;
  if (!appleHomeServiceKind(device, cap)) return false;
  if (isAppleHomeDoorCapability(device, cap)) return inDoors;
  if (cap.seenWith === 'owner') return false;
  if (inEveryday) return true;
  return inDoors && PASSIVE_READING_KINDS.has(cap.kind);
}

/** The door policy for one device: its own choice, else the bridge-wide default. `allow_act` only per device. */
export function appleHomeDoorPolicy(
  deviceId: string,
  picks: AppleHomeExposureLike,
): HouseAppleHomeDoorPolicy {
  const own = picks.doors?.devicePolicies?.[deviceId];
  if (own === 'read_only' || own === 'safe_only' || own === 'allow_act') return own;
  return picks.doors?.actionPolicy === 'safe_only' ? 'safe_only' : 'read_only';
}

/** Whether a door policy lets Apple Home send `command` to a door of `doorKind` (the policy part alone). */
export function appleHomeDoorCommandAllowed(
  doorKind: HouseDoorKind,
  command: HouseDoorActionKind,
  policy: HouseAppleHomeDoorPolicy,
): boolean {
  // A pulse door is only ever an Open press: Apple Home can't tell it from an automation, so it stays shown only.
  if (doorKind === 'pulse') return false;
  if (policy === 'read_only') return false;
  if (policy === 'safe_only') {
    return (
      (doorKind === 'lock' && command === 'lock') ||
      (doorKind === 'alarm' && (command === 'arm_home' || command === 'arm_away'))
    );
  }
  return true;
}

/** Every picked device once, in pick order: the everyday picks, then the doors not picked as everyday too. */
export function appleHomePickedIds(picks: AppleHomeExposureLike): string[] {
  return [...new Set([...picks.exposedDeviceIds, ...(picks.doors?.exposedDeviceIds ?? [])])];
}

/**
 * Whether the picks let Apple Home send `action` to a capability whose door kind the server read inside the commit:
 * an everyday command only to an everyday pick, a door command only to a picked door whose policy lets it through, and
 * never to a lock or alarm that needs a code.
 */
export function appleHomeActionAllowed(
  picks: AppleHomeExposureLike,
  deviceId: string,
  doorKind: HouseDoorKind | null,
  action: HouseActionCommand,
  needsCode: boolean,
): boolean {
  if (doorKind === null) return action.kind !== 'door' && picks.exposedDeviceIds.includes(deviceId);
  if (action.kind !== 'door' || needsCode) return false;
  if (!(picks.doors?.exposedDeviceIds.includes(deviceId) ?? false)) return false;
  return appleHomeDoorCommandAllowed(doorKind, action.command, appleHomeDoorPolicy(deviceId, picks));
}

/** True when some picked door may be acted on from Apple Home, so its signer needs the `doors` permission. */
export function appleHomeDoorWritesOn(picks: AppleHomeExposureLike): boolean {
  return (picks.doors?.exposedDeviceIds ?? []).some((id) => appleHomeDoorPolicy(id, picks) !== 'read_only');
}

/**
 * What Apple Home's signer may do in House: see and use everyday things, and doors only when the owner let Apple
 * Home act on one. Never cameras, alerts or Technical.
 */
export function appleHomePermissions(
  settings: Pick<HouseAppleHomeSettings, 'picks'>,
): HouseMemberPermissions {
  return {
    see: true,
    use: true,
    doors: appleHomeDoorWritesOn(settings.picks),
    cameras: false,
    alerts: false,
    technical: false,
  };
}

/** Picks without repeats, door policies only for picked doors, and the bridge-wide default kept safe. */
export function normalizeAppleHomePicks(picks: HouseAppleHomePicks): HouseAppleHomePicks {
  const everyday = [...new Set(picks.exposedDeviceIds)];
  const doorIds = [...new Set(picks.doors.exposedDeviceIds)];
  const doorSet = new Set(doorIds);
  const devicePolicies: Record<string, HouseAppleHomeDoorPolicy> = {};
  for (const id of Object.keys(picks.doors.devicePolicies).sort()) {
    const policy = picks.doors.devicePolicies[id];
    if (policy && doorSet.has(id)) devicePolicies[id] = policy;
  }
  return {
    exposedDeviceIds: everyday,
    doors: {
      exposedDeviceIds: doorIds,
      actionPolicy: picks.doors.actionPolicy === 'safe_only' ? 'safe_only' : 'read_only',
      devicePolicies,
    },
  };
}

/** Picks narrowed to devices the house still has (a removed device can't linger in Apple Home). */
export function appleHomePicksWithin(
  picks: HouseAppleHomePicks,
  deviceIds: ReadonlySet<string>,
): HouseAppleHomePicks {
  const keep = (ids: readonly string[]) => ids.filter((id) => deviceIds.has(id));
  const doorIds = keep(picks.doors.exposedDeviceIds);
  const doorSet = new Set(doorIds);
  return {
    exposedDeviceIds: keep(picks.exposedDeviceIds),
    doors: {
      exposedDeviceIds: doorIds,
      actionPolicy: picks.doors.actionPolicy,
      devicePolicies: Object.fromEntries(
        Object.entries(picks.doors.devicePolicies).filter(([id]) => doorSet.has(id)),
      ),
    },
  };
}

/** How a device can show in Apple Home, for the owner's picker. */
export interface AppleHomeCandidate {
  /** It has an everyday control or reading Apple Home shows. */
  everyday: boolean;
  /** Its door, lock, gate, garage door or alarm (or door contact), when it has one Apple Home shows. */
  door: {
    kind: HouseDoorKind | 'contact';
    /** Which commands a policy could ever let through (none for a pulse door, a code lock or a read-only one). */
    commands: HouseDoorActionKind[];
  } | null;
}

/** How a device can show in Apple Home; null when it can't show at all. */
export function appleHomeCandidate(device: HouseDevice): AppleHomeCandidate | null {
  if (!isAppleHomeEligibleDevice(device)) return null;
  let everyday = false;
  let door: AppleHomeCandidate['door'] = null;
  for (const cap of device.capabilities) {
    if (!appleHomeServiceKind(device, cap)) continue;
    if (isAppleHomeDoorCapability(device, cap)) {
      const kind = appleHomeDoorKind(device, cap);
      if (kind) {
        const commands =
          kind === 'pulse'
            ? []
            : doorActionsFor({
                doorKind: kind,
                readOnly: cap.readOnly,
                needsCode: cap.meta.needsCode,
                supportsStop: cap.meta.supportsStop,
              }).map((a) => a.kind);
        // A lock or a moving door says more than a contact on the same device.
        if (!door || door.kind === 'contact') door = { kind, commands };
      } else if (!door) {
        door = { kind: 'contact', commands: [] };
      }
    } else if (cap.seenWith !== 'owner') {
      everyday = true;
    }
  }
  return everyday || door ? { everyday, door } : null;
}

export type AppleHomeWriteCheck =
  | { allowed: true; op: 'house.act' | 'house.door' }
  | {
      allowed: false;
      reason:
        | 'not_picked'
        | 'not_shown'
        | 'not_a_door'
        | 'needs_code'
        | 'read_only'
        | 'door_policy'
        | 'unsupported';
    };

/**
 * The server's check of a write from Apple Home against the owner's picks, before it becomes a `house.act` or
 * `house.door`: the capability must show in Apple Home, and a door command must pass the device's door policy.
 */
export function checkAppleHomeWrite(
  device: HouseDevice,
  capabilityId: string,
  action: HouseActionCommand,
  picks: AppleHomeExposureLike,
): AppleHomeWriteCheck {
  const cap = device.capabilities.find((c) => c.id === capabilityId);
  if (!cap) return { allowed: false, reason: 'not_shown' };
  const inEveryday = picks.exposedDeviceIds.includes(device.id);
  const inDoors = picks.doors?.exposedDeviceIds.includes(device.id) ?? false;
  if (!inEveryday && !inDoors) return { allowed: false, reason: 'not_picked' };
  if (!isAppleHomeCapabilityShown(device, cap, picks)) return { allowed: false, reason: 'not_shown' };

  const isDoor = isAppleHomeDoorCapability(device, cap);
  const command = action.kind === 'door' ? action : null;
  if (!command) {
    // Everyday commands never reach a door: a door moves only through `house.door` and its policy.
    return isDoor ? { allowed: false, reason: 'not_a_door' } : { allowed: true, op: 'house.act' };
  }
  if (!isDoor) return { allowed: false, reason: 'not_a_door' };
  const doorKind = appleHomeDoorKind(device, cap);
  if (!doorKind || !command.command) return { allowed: false, reason: 'not_a_door' };
  if (cap.meta.needsCode) return { allowed: false, reason: 'needs_code' };
  if (cap.readOnly) return { allowed: false, reason: 'read_only' };
  if (!appleHomeDoorCommandAllowed(doorKind, command.command, appleHomeDoorPolicy(device.id, picks))) {
    return { allowed: false, reason: 'door_policy' };
  }
  const supported = doorActionsFor({
    doorKind,
    readOnly: cap.readOnly,
    needsCode: cap.meta.needsCode,
    supportsStop: cap.meta.supportsStop,
  });
  if (!supported.some((a) => a.kind === command.command)) return { allowed: false, reason: 'unsupported' };
  return { allowed: true, op: 'house.door' };
}
