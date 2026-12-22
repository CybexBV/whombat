/**
 * The small shapes every part of the Home API uses: ids, names, figures and readings.
 *
 * Ids are the Home box's own: lowercase words joined by hyphens, kept for the life of the thing they name. A value's id
 * is its device's id, a dot and the value's own word (`kitchen-thermostat.temperature`), so a value always says which
 * device it belongs to.
 */
import { z } from 'zod';

/** A moment, written as Whombat writes them: ISO 8601 with its offset. */
export const Timestamp = z.iso.datetime({ offset: true });
export type Timestamp = z.infer<typeof Timestamp>;

/** A day in the home's own time zone. */
export const Day = z.iso.date();
export type Day = z.infer<typeof Day>;

const ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const FloorId = z.string().regex(ID_RE);
export type FloorId = z.infer<typeof FloorId>;
export const RoomId = z.string().regex(ID_RE);
export type RoomId = z.infer<typeof RoomId>;
export const DeviceId = z.string().regex(ID_RE);
export type DeviceId = z.infer<typeof DeviceId>;
export const DifferenceId = z.string().regex(ID_RE);
export type DifferenceId = z.infer<typeof DifferenceId>;
export const PreviewId = z.string().regex(ID_RE);
export type PreviewId = z.infer<typeof PreviewId>;

export const VALUE_ID_RE = /^([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)$/;
export const ValueId = z.string().regex(VALUE_ID_RE);
export type ValueId = z.infer<typeof ValueId>;

/** The device a value belongs to. */
export function deviceOfValue(value: ValueId): DeviceId {
  return value.slice(0, value.indexOf('.'));
}

/** A name as people see it: a room's, a device's, a value's. */
export const Name = z.string().trim().min(1).max(80);
export type Name = z.infer<typeof Name>;

/** A short label shown small in mono: a KNX group address (`1/1/4`) or a model (`Shelly Plug S`). */
export const Label = z.string().trim().min(1).max(40);

export const Count = z.number().int().min(0).max(1_000_000);
export const Percent = z.number().min(0).max(100);
export const Watts = z.number().min(-1_000_000).max(1_000_000);
export const KilowattHours = z.number().min(0).max(10_000_000);
export const CubicMeters = z.number().min(0).max(10_000_000);
export const Bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const Seconds = z.number().int().min(1).max(86_400);

/** The language the asker reads: the Home box names its own things (the ventilation's values, states) in it. */
export const Lang = z.enum(['en', 'nl']);
export type Lang = z.infer<typeof Lang>;

/** A Home box's release, `major.minor.patch`. */
export const Version = z.string().regex(/^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,5})$/);
export type Version = z.infer<typeof Version>;

/**
 * Where a device comes from. A maker the product draws with its own logo where one exists.
 * From Home API 2.8: `zigbee`, `hue`, `matter`, `homewizard` and `p1`. From 2.9: `connector`, a device read through a
 * connector Home added ready-made or learned (`DeviceRow.connector` names it; its logo is its `brand`'s).
 */
export const MAKERS = [
  'knx',
  'shelly',
  'victron',
  'menerga',
  'charger',
  'zigbee',
  'hue',
  'matter',
  'homewizard',
  'p1',
  'connector',
] as const;
export const Maker = z.enum(MAKERS);
export type Maker = z.infer<typeof Maker>;

/** The makers known before Home API 2.8. */
export const MAKERS_BEFORE_2_8 = ['knx', 'shelly', 'victron', 'menerga', 'charger'] as const;

/** The makers known before Home API 2.9: every maker but `connector`. */
export const MAKERS_BEFORE_2_9 = MAKERS.filter((m): m is Exclude<Maker, 'connector'> => m !== 'connector');

/**
 * From Home API 2.9: a connector's id, Home's own (`c-airgradient-one`), never an upstream name as it is (HOM-231).
 * Built-in families have one too (`c-homewizard`).
 */
export const ConnectorId = z.string().regex(/^c-[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/);
export type ConnectorId = z.infer<typeof ConnectorId>;

/** From Home API 2.9: a connector's version, `major.minor.patch`. */
export const ConnectorVersion = z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/);
export type ConnectorVersion = z.infer<typeof ConnectorVersion>;

/** From Home API 2.9: an action of a connector (`led_brightness`, `power_on`). */
export const ConnectorActionKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export type ConnectorActionKey = z.infer<typeof ConnectorActionKey>;

/**
 * From Home API 2.9: what an action of a learned or ready-made connector may do (HOM-230). `off`: nothing is sent.
 * `ask`: the app asks the person to confirm each press, and rules, scenes, voice and the Matter bridge can't use it.
 * `allowed`: like a built-in action. Switching an action on makes it `ask`; `allowed` is offered after three confirmed
 * uses. The connector's limits stay hard whatever it says.
 */
export const ACTION_PERMISSIONS = ['off', 'ask', 'allowed'] as const;
export const ActionPermission = z.enum(ACTION_PERMISSIONS);
export type ActionPermission = z.infer<typeof ActionPermission>;

/** A USB serial device path on the Home box (`/dev/ttyUSB0`, `/dev/ttyACM0`, `/dev/serial/by-id/…`). */
export const SerialPath = z
  .string()
  .min(6)
  .max(256)
  .regex(/^\/dev\/(?:tty(?:USB|ACM|AMA|S)\d{1,3}|serial\/by-(?:id|path)\/[A-Za-z0-9._:+-]{1,220})$/)
  .refine((p) => !p.includes('..'), 'no parent path');
export type SerialPath = z.infer<typeof SerialPath>;

/** A Philips Hue bridge identifier (12–16 hex characters, typically the 16-char EUI-64). */
export const HueBridgeId = z.string().regex(/^[A-Fa-f0-9]{12,16}$/);
export type HueBridgeId = z.infer<typeof HueBridgeId>;

/** A Zigbee 64-bit IEEE address (`0x00158d0001a2b3c4`). */
export const ZigbeeIeeeAddress = z.string().regex(/^0x[0-9a-f]{16}$/);
export type ZigbeeIeeeAddress = z.infer<typeof ZigbeeIeeeAddress>;

/** A commissioned Matter node identifier (1–16 hex digits). */
export const MatterNodeId = z.string().regex(/^[0-9a-fA-F]{1,16}$/);
export type MatterNodeId = z.infer<typeof MatterNodeId>;

/**
 * From Home API 2.6: the hardware vendor's own brand slug (`shelly`, `victron`, `menerga`, `knx`, `home-assistant`,
 * `philips-hue`, …). Open string so older apps keep working when a newer Home box discovers a brand they don't know.
 */
export const BRAND_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const BrandSlug = z.string().regex(BRAND_SLUG_RE);
export type BrandSlug = z.infer<typeof BrandSlug>;

/** Shelly hardware generations supported by the Home box (Gen 4 speaks Gen 2+ local RPC). */
export const ShellyGeneration = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type ShellyGeneration = z.infer<typeof ShellyGeneration>;

/** Default brand slug for a known driver maker (`charger` is the Victron EV Charging Station, `hue` is Philips Hue). */
export function defaultBrandForMaker(maker: Maker): BrandSlug {
  if (maker === 'charger') return 'victron';
  if (maker === 'hue') return 'philips-hue';
  return maker;
}

/**
 * What a device is. A room page shows lights, blinds, climate (with the floor heating's valves), sensors (contacts,
 * sensors, buttons) and power. `valve` came with 1.2: a floor heating valve, how far open from 0 to 100 %, never a
 * blind; an asker below 1.2 hears it as `climate` (`deviceKindFor`).
 */
export const DEVICE_KINDS = [
  'light',
  'blind',
  'climate',
  'contact',
  'sensor',
  'button',
  'power',
  'energy',
  'ventilation',
  'charger',
  'interface',
  'valve',
  /* From Home API 2.55 (`v2/access.ts`); below it each reads as `contact` (`v2/access-for-minor.ts`). */
  'gate',
  'garage',
  'lock',
] as const;
export const DeviceKind = z.enum(DEVICE_KINDS);
export type DeviceKind = z.infer<typeof DeviceKind>;
/** A kind a person may give a device. A gate, garage door or lock is made only by its own setup (`access.setup.save`). */
export const PlainDeviceKind = DeviceKind.exclude(['gate', 'garage', 'lock']);
export type PlainDeviceKind = z.infer<typeof PlainDeviceKind>;

/** The kinds an asker below 1.2 knows. */
export const DEVICE_KINDS_1_1: readonly DeviceKind[] = DEVICE_KINDS.filter(
  (k) => k !== 'valve' && k !== 'gate' && k !== 'garage' && k !== 'lock',
);

/** A kind as an asker at `minor` may hear it. */
export function deviceKindFor(minor: number, kind: DeviceKind): DeviceKind {
  // 1.x ended at 1.2, long before gates, garage doors and locks: there each is a contact.
  if (kind === 'gate' || kind === 'garage' || kind === 'lock') return 'contact';
  return minor < 2 && kind === 'valve' ? 'climate' : kind;
}

/**
 * Units the Home box reads in. The apps write them for people: W below 1 kW, kW with one decimal above.
 * From Home API 2.8: `K` (colour temperature) and `m³` (gas).
 */
export const UNITS = ['°C', '%', 'W', 'kWh', 'V', 'A', 'lx', 'm/s', 'mm/h', 'h', 'K', 'm³'] as const;
export const Unit = z.enum(UNITS);
export type Unit = z.infer<typeof Unit>;

/** The units known before Home API 2.8. */
export const UNITS_BEFORE_2_8 = ['°C', '%', 'W', 'kWh', 'V', 'A', 'lx', 'm/s', 'mm/h', 'h'] as const;

/** A light's colour as hue (0–360°) and saturation (0–100 %); drivers convert from xy or RGB. */
export const ColourValue = z.strictObject({
  hue: z.number().min(0).max(360),
  saturation: z.number().min(0).max(100),
});
export type ColourValue = z.infer<typeof ColourValue>;

/**
 * A word for a state the Home box reads (`comfort`, `change_soon`, `charging`). The apps' catalogs say each in plain
 * words; a word an app doesn't know yet it shows as it comes, with the underscores as spaces.
 */
export const StateWord = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export type StateWord = z.infer<typeof StateWord>;

/** What a value reads now. From Home API 2.8: `colour` (hue 0–360, saturation 0–100). */
export const Reading = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('number'), value: z.number(), unit: Unit }),
  z.object({ kind: z.literal('on'), on: z.boolean() }),
  z.object({ kind: z.literal('open'), open: z.boolean() }),
  z.object({ kind: z.literal('presence'), present: z.boolean() }),
  z.object({ kind: z.literal('state'), state: StateWord }),
  z.object({
    kind: z.literal('colour'),
    hue: z.number().min(0).max(360),
    saturation: z.number().min(0).max(100),
  }),
]);
export type Reading = z.infer<typeof Reading>;

/**
 * How a value stands against Home Assistant's while Home only watches: it matches, it differs now, it differed
 * earlier today and matches again, or Home Assistant has nothing to compare it with.
 */
export const CompareState = z.enum(['matches', 'differs', 'matches_again', 'not_compared']);
export type CompareState = z.infer<typeof CompareState>;

/** A Home Assistant entity id, only ever read (`climate.kitchen`). */
export const HaEntityId = z.string().regex(/^[a-z_]{1,40}\.[a-z0-9_]{1,120}$/);

/**
 * From Home API 2.1: a rule the Home box runs by itself and a scene it sets in one go, by ids the Home box makes once
 * and keeps (the user-facing tab says Automations; inside, Whombat's own workflow automations keep that word).
 */
export const RuleId = z.string().regex(/^hr_[a-z2-7]{16}$/);
export type RuleId = z.infer<typeof RuleId>;
export const SceneId = z.string().regex(/^hs_[a-z2-7]{16}$/);
export type SceneId = z.infer<typeof SceneId>;

/** A scene as a button on a room page or a screen's Room widget: tapping it applies the scene (`scenes.apply`). */
export const SceneButton = z.object({ scene: SceneId, name: Name });
export type SceneButton = z.infer<typeof SceneButton>;
/** The most scene buttons a room shows. */
export const ROOM_SCENES_MAX = 12;

/** A backup's file name at the backup place: the moment it was made, in UTC. */
export const HomeBackupName = z.string().regex(/^home-\d{8}T\d{6}Z\.backup$/);
export const HomeReleaseChannel = z.enum(['stable', 'beta']);
