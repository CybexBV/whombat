/**
 * Home API 2.6: first-run passive network discovery, vendor brand slugs, and direct home management (floors, rooms,
 * devices, and the home's name, time zone and location) so a fresh Home box works smoothly with or without Home
 * Assistant.
 *
 * Discovery is passive-first: mDNS, CoIoT, sleeping-Shelly push, and KNXnet/IP search. The box never port-scans the
 * LAN and opens device firewall rules only when an admin adds a device or runs a single-IP manual test.
 */
import { z } from 'zod';
import {
  BrandSlug,
  ConnectorId,
  DeviceId,
  DeviceKind,
  FloorId,
  Label,
  Maker,
  Name,
  PlainDeviceKind,
  RoomId,
  ShellyGeneration,
  Timestamp,
} from '../common.js';
import { DeviceRow } from '../model.js';
import { HomeNetworkAddress } from '../setup.js';

/** The minor of major 2 that brought first-run discovery, vendor brands, and direct home management. */
export const HOME_DISCOVERY_MINOR = 6;

/* Home place: name, time zone and coordinates -------------------------------------------------------------------- */

/** An IANA time zone name (`Europe/Amsterdam`, `America/New_York`, `UTC`). */
export const TimeZone = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/);
export type TimeZone = z.infer<typeof TimeZone>;

/** Coordinates for on-box solar position and sunrise/sunset rules (`needs_place`). */
export const HomeLocation = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type HomeLocation = z.infer<typeof HomeLocation>;

/** The home's own identity and place settings, configurable at runtime without rebuilding the appliance. */
export const HomePlace = z.object({
  name: Name,
  timeZone: TimeZone,
  location: HomeLocation.nullable(),
});
export type HomePlace = z.infer<typeof HomePlace>;

export const PlaceSetInput = z
  .strictObject({
    name: Name.optional(),
    timeZone: TimeZone.optional(),
    location: HomeLocation.nullable().optional(),
  })
  .refine(
    (v) => v.name !== undefined || v.timeZone !== undefined || v.location !== undefined,
    'set at least one field',
  );
export type PlaceSetInput = z.infer<typeof PlaceSetInput>;

/* Direct floor, room and device management ----------------------------------------------------------------------- */

export const FloorSummary = z.object({
  floor: FloorId,
  name: Name,
});
export type FloorSummary = z.infer<typeof FloorSummary>;

export const FloorCreateInput = z.strictObject({
  name: Name,
});
export type FloorCreateInput = z.infer<typeof FloorCreateInput>;

export const FloorRenameInput = z.strictObject({
  floor: FloorId,
  name: Name,
});
export type FloorRenameInput = z.infer<typeof FloorRenameInput>;

export const FloorDeleteInput = z.strictObject({
  floor: FloorId,
});
export type FloorDeleteInput = z.infer<typeof FloorDeleteInput>;

export const RoomSummary = z.object({
  room: RoomId,
  floor: FloorId,
  name: Name,
  outside: z.boolean(),
});
export type RoomSummary = z.infer<typeof RoomSummary>;

export const RoomCreateInput = z.strictObject({
  floor: FloorId,
  name: Name,
  outside: z.boolean().default(false),
});
export type RoomCreateInput = z.infer<typeof RoomCreateInput>;

export const RoomUpdateInput = z
  .strictObject({
    room: RoomId,
    name: Name.optional(),
    floor: FloorId.optional(),
    outside: z.boolean().optional(),
  })
  .refine(
    (v) => v.name !== undefined || v.floor !== undefined || v.outside !== undefined,
    'change at least one field',
  );
export type RoomUpdateInput = z.infer<typeof RoomUpdateInput>;

export const RoomDeleteInput = z.strictObject({
  room: RoomId,
});
export type RoomDeleteInput = z.infer<typeof RoomDeleteInput>;

export const DeviceUpdateInput = z
  .strictObject({
    device: DeviceId,
    name: Name.optional(),
    kind: PlainDeviceKind.optional(),
    room: RoomId.nullable().optional(),
    /** From Home API 2.8: whether this device is exposed through the on-box Matter voice bridge. */
    voice: z.boolean().optional(),
  })
  .refine(
    (v) => v.name !== undefined || v.kind !== undefined || v.room !== undefined || v.voice !== undefined,
    'change at least one field',
  );
export type DeviceUpdateInput = z.infer<typeof DeviceUpdateInput>;

export const DeviceDeleteInput = z.strictObject({
  device: DeviceId,
});
export type DeviceDeleteInput = z.infer<typeof DeviceDeleteInput>;

/* Passive-first network discovery -------------------------------------------------------------------------------- */

/** Stable identifier for a discovered candidate on the home network (e.g. `shelly:a8032abe1234`). */
export const DiscoveryId = z.string().regex(/^[a-z0-9][a-z0-9:._-]{1,95}$/);
export type DiscoveryId = z.infer<typeof DiscoveryId>;

/** How a candidate was found. From 2.9: `ssdp` (UPnP announcements), `dhcp` (a device joining the network) and `usb`. */
export const DISCOVERY_VIAS = [
  'mdns',
  'coiot',
  'knx_search',
  'shelly_push',
  'manual',
  'ssdp',
  'dhcp',
  'usb',
] as const;
export const DiscoveryVia = z.enum(DISCOVERY_VIAS);
export type DiscoveryVia = z.infer<typeof DiscoveryVia>;

export const DISCOVERY_CATEGORIES = ['device', 'gateway', 'home_assistant', 'unsupported'] as const;
export const DiscoveryCategory = z.enum(DISCOVERY_CATEGORIES);
export type DiscoveryCategory = z.infer<typeof DiscoveryCategory>;

export const DISCOVERY_STATES = ['new', 'added', 'ignored', 'needs_step'] as const;
export const DiscoveryState = z.enum(DISCOVERY_STATES);
export type DiscoveryState = z.infer<typeof DiscoveryState>;

export const DISCOVERY_NEEDS = [
  'auth_password',
  'enable_modbus',
  'wake_battery',
  'point_push_url',
  'knx_project_or_ha',
  'knx_tunnel_full',
  /* From 2.8: Philips Hue bridge link button, HomeWizard local API toggle. */
  'press_link_button',
  'enable_local_api',
] as const;
export const DiscoveryNeed = z.enum(DISCOVERY_NEEDS);
export type DiscoveryNeed = z.infer<typeof DiscoveryNeed>;

/** The most discovered candidates returned in one message (keeps answers safely under 60 KiB). */
export const DISCOVERY_MAX = 64;

/**
 * From 2.9: what Home can do with a found device (HOM-229). `built_in`: Home runs it now; `ready`: a ready-made
 * connector can be added ("Ready to add"); `can_learn`: Home can learn it, with an AI the owner signed in ("Home can
 * learn this"); `not_yet`: Home tried, or knows it can't yet (`connectors.build.start` says why); `none`: nothing to
 * read (a printer, a phone).
 */
export const DISCOVERY_SUPPORT = ['built_in', 'ready', 'can_learn', 'not_yet', 'none'] as const;
export const DiscoverySupport = z.enum(DISCOVERY_SUPPORT);
export type DiscoverySupport = z.infer<typeof DiscoverySupport>;

/** From 2.62: a family of `connectors.directory` (`ConnectorFamilyId`), written out here as that file needs this one. */
const FoundFamilyId = z.union([ConnectorId, z.enum(['mqtt', 'esphome'])]);
/**
 * From 2.62, how sure Home is that the family reads this device. `is`: it said so itself. `maybe`: it is the maker's, and
 * may have what the family needs (a UniFi gateway that may run no Protect), so an app asks, and never says it is one.
 */
export const DISCOVERY_FITS = ['is', 'maybe'] as const;
export const DiscoveryFit = z.enum(DISCOVERY_FITS);
export type DiscoveryFit = z.infer<typeof DiscoveryFit>;
/** From 2.62: an IPv4 network of this box, as `10.0.0.0/24`. */
export const HomeNetworkRange = z.string().regex(/^(?:\d{1,3}\.){3}\d{1,3}\/(?:[89]|[12]\d|3[0-2])$/);

/** A device, gateway, Home Assistant instance, or unsupported smart-home device spotted on the home network. */
export const DiscoveredDevice = z.object({
  id: DiscoveryId,
  category: DiscoveryCategory,
  /** Driver maker when supported (`null` for `home_assistant` or `unsupported`). */
  maker: Maker.nullable(),
  /** Hardware brand slug (`shelly`, `victron`, `knx`, `menerga`, `home-assistant`, `philips-hue`, `sonos`, …). */
  brand: BrandSlug,
  name: Name,
  model: Label.nullable(),
  address: HomeNetworkAddress,
  port: z.number().int().min(1).max(65_535).nullable(),
  via: DiscoveryVia,
  /** Hardware MAC, serial, or HA instance uuid used to deduplicate across imports and DHCP IP changes. */
  hardwareId: z.string().trim().min(1).max(64).nullable(),
  state: DiscoveryState,
  deviceKind: DeviceKind.nullable(),
  needs: DiscoveryNeed.nullable(),
  sleeps: z.boolean(),
  generation: ShellyGeneration.nullable(),
  seenAt: Timestamp,
  existingDevice: DeviceId.nullable(),
  /** From 2.9: what Home can do with it. Absent below 2.9. */
  support: DiscoverySupport.optional(),
  /**
   * From 2.62: the connector that reads it, on this box or ready to download. An app goes by this, never by `brand`, and
   * offers that connector whatever `support` says: Home never learns what it already reads. Absent: none does.
   */
  family: FoundFamilyId.optional(),
  /** From 2.62, with `family`. */
  fit: DiscoveryFit.optional(),
});
export type DiscoveredDevice = z.infer<typeof DiscoveredDevice>;

export const DiscoveryList = z.object({
  scanning: z.boolean(),
  lastScanAt: Timestamp.nullable(),
  /** WebSocket push URL on the home network for sleeping Gen 2/3/4 Shellys (`ws://<box-ip>:4785/shelly/ws`). */
  shellyPushUrl: z.string().max(128).nullable(),
  items: z.array(DiscoveredDevice).max(DISCOVERY_MAX),
  /** From 2.9: more items follow; ask `discovery` again with `after` set to this. Null on the last page. */
  next: DiscoveryId.nullable().optional(),
  /** From 2.62: the networks Home hears. A device on another one is never found, only reached by its address. */
  networks: z.array(HomeNetworkRange).max(4).optional(),
});
export type DiscoveryList = z.infer<typeof DiscoveryList>;

/**
 * What `discovery` lists. From 2.9 it pages (`after`, the `next` of the page before) and leaves Home Assistant itself
 * out, unless the move from Home Assistant asks for it (`move`; HOM-231). An asker below 2.9 hears it as before.
 */
export const DiscoveryInput = z.object({
  includeIgnored: z.boolean().default(false),
  after: DiscoveryId.optional(),
  move: z.boolean().optional(),
});
export type DiscoveryInput = z.infer<typeof DiscoveryInput>;

export const DiscoveryScanInput = z.object({
  timeoutMs: z.number().int().min(500).max(10_000).default(4000),
  /**
   * From 2.62: look for what this family reads. Home then also asks that maker's own question, once, and asks the devices it
   * already knows of that maker what they are. It sends no login and tries no other address.
   */
  family: FoundFamilyId.optional(),
});
export type DiscoveryScanInput = z.infer<typeof DiscoveryScanInput>;

/** Write-only password for a password-protected local device (never persisted in `home.db` or returned on reads). */
export const LocalDevicePassword = z.string().min(1).max(128);

export const DiscoveryAddItemInput = z.strictObject({
  id: DiscoveryId,
  name: Name.optional(),
  room: RoomId.nullable().optional(),
  kind: PlainDeviceKind.optional(),
  password: LocalDevicePassword.optional(),
});
export type DiscoveryAddItemInput = z.infer<typeof DiscoveryAddItemInput>;

export const DiscoveryAddInput = z.strictObject({
  items: z.array(DiscoveryAddItemInput).min(1).max(32),
});
export type DiscoveryAddInput = z.infer<typeof DiscoveryAddInput>;

export const DiscoveryAttention = z.object({
  id: DiscoveryId,
  need: DiscoveryNeed,
  message: z.string().trim().min(1).max(200),
});
export type DiscoveryAttention = z.infer<typeof DiscoveryAttention>;

export const DiscoveryAddOutput = z.object({
  added: z.array(DeviceRow).max(32),
  needsAttention: z.array(DiscoveryAttention).max(32),
});
export type DiscoveryAddOutput = z.infer<typeof DiscoveryAddOutput>;

export const ManualProbeProblem = z.enum([
  'unreachable',
  'modbus_disabled',
  'auth_required',
  'wrong_device',
  /* From 2.8: HomeWizard device reached, but its local API is turned off in the HomeWizard app. */
  'local_api_disabled',
  /* From 2.62, only with `onlyNew`: Home has one of these already, which is `device`, and left it as it is. */
  'already_added',
]);
export type ManualProbeProblem = z.infer<typeof ManualProbeProblem>;

export const DiscoveryAddManualInput = z.strictObject({
  /** A built-in family; a connector's device is added through `connectors.install` or a build (2.9). */
  maker: Maker.exclude(['connector']),
  address: HomeNetworkAddress,
  name: Name.optional(),
  room: RoomId.nullable().optional(),
  kind: PlainDeviceKind.optional(),
  generation: ShellyGeneration.optional(),
  sleeps: z.boolean().optional(),
  vebusUnit: z.number().int().min(0).max(247).nullable().optional(),
  password: LocalDevicePassword.optional(),
  /** When true, only run a gentle read-only check on this single IP without saving the device yet. */
  testOnly: z.boolean().default(false),
  /**
   * From 2.62: never replace. Home keeps one Victron GX, one charger, one heat recovery unit; adding another takes the place of
   * the first. With this it doesn't, however many ask at once.
   */
  onlyNew: z.literal(true).optional(),
});
export type DiscoveryAddManualInput = z.infer<typeof DiscoveryAddManualInput>;

export const DiscoveryAddManualOutput = z.object({
  reachable: z.boolean(),
  problem: ManualProbeProblem.nullable(),
  detectedModel: Label.nullable(),
  detectedGeneration: ShellyGeneration.nullable(),
  device: DeviceRow.nullable(),
});
export type DiscoveryAddManualOutput = z.infer<typeof DiscoveryAddManualOutput>;

export const DiscoveryIgnoreInput = z.strictObject({
  id: DiscoveryId,
  ignored: z.boolean(),
});
export type DiscoveryIgnoreInput = z.infer<typeof DiscoveryIgnoreInput>;

export const DiscoveryIgnoreOutput = z.object({
  id: DiscoveryId,
  ignored: z.boolean(),
});
export type DiscoveryIgnoreOutput = z.infer<typeof DiscoveryIgnoreOutput>;
