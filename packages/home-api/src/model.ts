/**
 * The home as the Home section shows it: floors and rooms, devices and their values, where Home reads each device,
 * and how its values compare with Home Assistant's.
 */
import { z } from 'zod';
import {
  ActionPermission,
  BrandSlug,
  CompareState,
  ConnectorActionKey,
  ConnectorId,
  ConnectorVersion,
  Count,
  DeviceId,
  DeviceKind,
  FloorId,
  HaEntityId,
  HueBridgeId,
  Label,
  Maker,
  MatterNodeId,
  Name,
  Percent,
  Reading,
  RoomId,
  Seconds,
  SerialPath,
  Timestamp,
  ValueId,
  Watts,
  ZigbeeIeeeAddress,
} from './common.js';
import { LastSet, ValueRange } from './control.js';

/** Selected fields of a device's own status report. No credentials or raw response. */
export const WifiReport = z.strictObject({
  connected: z.boolean().optional(),
  rssi: z.int().min(-127).max(-1).optional(),
  uptime: z.int().nonnegative().optional(),
  firmware: z
    .string()
    .regex(/^[A-Za-z0-9._+/-]{1,80}$/)
    .optional(),
  available: z
    .string()
    .regex(/^[A-Za-z0-9._+/-]{1,80}$/)
    .optional(),
});
export type WifiReport = z.infer<typeof WifiReport>;

/** A value of a device, now. */
export const Value = z.object({
  id: ValueId,
  /** The person's own name for it as brought in, or the Home box's name for it in the asker's language. */
  name: Name,
  /** Null until the Home box has read it once. */
  reading: Reading.nullable(),
  /** When the reading last changed. */
  since: Timestamp.nullable(),
  compare: CompareState,
  /**
   * From 1.2. Whether this asker may set it now, pause aside: the device takes it, and a screen shows it (members and
   * owners alike may). Left out for an asker below 1.2.
   */
  writable: z.boolean().optional(),
  /** From 1.2: what it can hold, and what may be set when it is writable. */
  range: ValueRange.nullable().optional(),
  /** From 1.2: the last time Whombat set it, and how that went; null when Whombat never did. */
  lastSet: LastSet.nullable().optional(),
});
export type Value = z.infer<typeof Value>;

/** Health states a device can report (from Home API 2.8). */
export const DEVICE_HEALTH_STATES = ['ok', 'not_responding', 'battery_low', 'unknown'] as const;
export const DeviceHealthState = z.enum(DEVICE_HEALTH_STATES);
export type DeviceHealthState = z.infer<typeof DeviceHealthState>;

/** Short plain-English reason for a device's health state. */
export const HealthReason = z.string().trim().min(1).max(120);

/** From Home API 2.8: whether a device is responding and its battery is healthy. Absent for askers below 2.8. */
export const DeviceHealth = z.object({
  state: DeviceHealthState,
  since: Timestamp,
  lastSeen: Timestamp.nullable(),
  battery: Percent.nullable(),
  reason: HealthReason.nullable(),
});
export type DeviceHealth = z.infer<typeof DeviceHealth>;

/**
 * From Home API 2.9: the connector a device is read through, for a device whose maker is `connector`: Home's own id,
 * the version it runs, and its title as the person sees it.
 */
export const ConnectorRef = z.object({
  id: ConnectorId,
  version: ConnectorVersion,
  title: Name,
});
export type ConnectorRef = z.infer<typeof ConnectorRef>;

/**
 * A device as a row: on a room page, in Devices, in a widget. `main` is the value the row shows large (a light's on or
 * off, a thermostat's temperature, a plug's power); `more` the ones it shows small after it (brightness, set point,
 * today's energy).
 */
export const DeviceRow = z.object({
  id: DeviceId,
  name: Name,
  /** The room it is in, and its name; null for what hangs in no room (a meter, a scene button, the KNX interface). */
  room: RoomId.nullable(),
  roomName: Name.nullable(),
  kind: DeviceKind,
  maker: Maker,
  /** From Home API 2.6: the device's hardware brand slug for vendor logo rendering; absent for askers below 2.6. */
  brand: BrandSlug.optional(),
  /** Shown small in mono: the KNX group address of its main value, or the model. */
  where: Label,
  main: Value.nullable(),
  more: z.array(Value).max(3),
  /** The device's worst: `differs` when any of its values differs now. */
  compare: CompareState,
  /** From Home API 2.8: device reachability and battery health. Absent for askers below 2.8. */
  health: DeviceHealth.optional(),
  /** From Home API 2.8: whether this device is exposed through the on-box Matter voice bridge. Absent below 2.8. */
  voice: z.boolean().optional(),
  /** From Home API 2.9: the connector it is read through, when its maker is `connector`. Absent below 2.9. */
  connector: ConnectorRef.optional(),
  /**
   * From Home API 2.55: the gate, garage door or lock this device drives or tells about (`v2/access.ts`). A room page
   * leaves such a device out where all it does is that; `devices` lists it. Absent below 2.55 and for any other device.
   */
  partOf: DeviceId.optional(),
});
export type DeviceRow = z.infer<typeof DeviceRow>;

/* Where Home reads a device ------------------------------------------------------------------------------------- */

/** A KNX group address in three levels, `main/middle/sub`. */
export const KnxGroupAddress = z
  .string()
  .regex(/^(?:[0-9]|[12][0-9]|3[01])\/[0-7]\/(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])$/);
/** A KNX datapoint type, `9.001`. */
export const KnxDatapointType = z.string().regex(/^[1-9]\d{0,2}\.\d{3}$/);

const ModbusUnit = z.number().int().min(0).max(247);

/** The KNX group addresses Home may write, each for one of the device's values. */
export const KnxSends = z.object({
  groups: z
    .array(z.object({ value: ValueId, address: KnxGroupAddress, type: KnxDatapointType }))
    .min(1)
    .max(16),
});
/** The Modbus holding registers Home may write (one or two words), each for one value; on the source's address. */
export const ModbusSends = z.object({
  registers: z
    .array(
      z.object({
        value: ValueId,
        unit: ModbusUnit,
        register: z.number().int().min(0).max(65_535),
        words: z.union([z.literal(1), z.literal(2)]),
      }),
    )
    .min(1)
    .max(16),
});
/** The Shelly's switch channels Home may turn on or off, each for one value, through its local RPC. */
export const ShellySends = z.object({
  channels: z
    .array(z.object({ value: ValueId, channel: z.number().int().min(0).max(15) }))
    .min(1)
    .max(16),
});

/** From Home API 2.8: Zigbee clusters Home may write on a device, each for one value. */
export const ZigbeeSends = z.object({
  clusters: z
    .array(
      z.object({
        value: ValueId,
        endpoint: z.number().int().min(1).max(240),
        cluster: z.string().regex(/^[a-zA-Z0-9_]{1,40}$/),
      }),
    )
    .min(1)
    .max(16),
});

/** From Home API 2.8: Philips Hue bridge resources Home may control, each for one value. */
export const HueSends = z.object({
  resources: z
    .array(
      z.object({
        value: ValueId,
        resource: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        property: z.enum(['on', 'brightness', 'colour_temp', 'colour']),
      }),
    )
    .min(1)
    .max(16),
});

/** From Home API 2.8: Matter clusters Home may write on a commissioned node, each for one value. */
export const MatterSends = z.object({
  clusters: z
    .array(
      z.object({
        value: ValueId,
        endpoint: z.number().int().min(0).max(65_535),
        cluster: z.string().regex(/^[a-zA-Z0-9_]{1,40}$/),
      }),
    )
    .min(1)
    .max(16),
});

/** From Home API 2.8: HomeWizard local controls Home may write (e.g. Energy Socket switch), each for one value. */
export const HomeWizardSends = z.object({
  controls: z
    .array(z.object({ value: ValueId, target: z.enum(['power_on', 'switch_lock', 'brightness']) }))
    .min(1)
    .max(4),
});

/**
 * From Home API 2.9: the actions of a connector Home may send a device, each for one value, with the permission the
 * owner gave it (HOM-230). An action that is `off` is listed too, so the device page can offer to switch it on.
 */
export const ConnectorSends = z.object({
  actions: z
    .array(z.object({ value: ValueId, action: ConnectorActionKey, permission: ActionPermission }))
    .min(1)
    .max(16),
});

/**
 * Where Home reads a device, and what it may send it. Home listens on the KNX bus through its own tunnel and reads
 * Modbus, Shellys, Zigbee, Hue, Matter, HomeWizard and P1 directly. `sends` is `nothing` for a device Home only reads
 * and for every asker below 1.2; from 1.2 it names each target Home may write, straight to the device and nothing else.
 */
export const Source = z.discriminatedUnion('via', [
  z.object({
    via: z.literal('knx'),
    /** The KNX/IP interface Home listens through, on a tunnel of its own. */
    interface: z.ipv4(),
    groups: z
      .array(z.object({ value: ValueId, address: KnxGroupAddress, type: KnxDatapointType }))
      .min(1)
      .max(16),
    sends: z.union([z.literal('nothing'), KnxSends]),
  }),
  z.object({
    via: z.literal('modbus'),
    address: z.ipv4(),
    unit: ModbusUnit,
    every: Seconds,
    values: Count,
    oneAtATime: z.literal(true),
    sends: z.union([z.literal('nothing'), ModbusSends]),
  }),
  z.object({
    via: z.literal('shelly'),
    address: z.ipv4(),
    model: Label,
    every: Seconds,
    sends: z.union([z.literal('nothing'), ShellySends]),
  }),
  z.object({
    via: z.literal('zigbee'),
    ieee: ZigbeeIeeeAddress,
    model: Label,
    sends: z.union([z.literal('nothing'), ZigbeeSends]),
  }),
  z.object({
    via: z.literal('hue'),
    bridgeId: HueBridgeId,
    address: z.ipv4(),
    model: Label,
    sends: z.union([z.literal('nothing'), HueSends]),
  }),
  z.object({
    via: z.literal('matter'),
    nodeId: MatterNodeId,
    model: Label,
    sends: z.union([z.literal('nothing'), MatterSends]),
  }),
  z.object({
    via: z.literal('homewizard'),
    address: z.ipv4(),
    model: Label,
    every: Seconds,
    sends: z.union([z.literal('nothing'), HomeWizardSends]),
  }),
  z.object({
    via: z.literal('p1'),
    portPath: SerialPath,
    model: Label,
    sends: z.literal('nothing'),
  }),
  /**
   * From Home API 2.9: through a connector (`DeviceRow.connector`), built in, ready-made or learned by this Home box.
   * `key` is the device as the connector knows it; `address` the device's on the home network when it has one; `every`
   * how often Home asks it, when Home polls it.
   */
  z.object({
    via: z.literal('connector'),
    connector: ConnectorId,
    version: ConnectorVersion,
    key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/),
    address: z.ipv4().optional(),
    every: Seconds.optional(),
    sends: z.union([z.literal('nothing'), ConnectorSends]),
  }),
]);
export type Source = z.infer<typeof Source>;

/** What counts as the same as Home Assistant's reading. */
export const SameWhen = z.object({
  temperature: z.object({ within: z.number().min(0).max(5) }),
  humidity: z.object({ within: Percent }),
  power: z.object({ withinPercent: Percent, orWatts: Watts }),
  positions: z.object({ within: Percent }),
  /** On, off, open, closed: exactly, and both saw the change within this many seconds. */
  states: z.object({ within: Seconds }),
});
export type SameWhen = z.infer<typeof SameWhen>;

/** A device's comparison with Home Assistant. */
export const Comparison = z.object({
  /** The Home Assistant entities it is compared with, read only. */
  entities: z.array(HaEntityId).min(1).max(16),
  matchNow: Count,
  of: Count,
  /** This week so far. */
  week: z.object({ readings: Count, differed: Count, since: Timestamp }),
});
export type Comparison = z.infer<typeof Comparison>;

/* Rooms --------------------------------------------------------------------------------------------------------- */

/** One of up to five facts on a room's card. */
export const RoomFact = z.discriminatedUnion('fact', [
  z.object({ fact: z.literal('lights'), on: Count, of: Count }),
  /** How far the room's blinds are closed, on average: 0 open, 100 closed. */
  z.object({ fact: z.literal('blinds'), closed: Percent }),
  z.object({ fact: z.literal('humidity'), percent: Percent }),
  z.object({ fact: z.literal('someone_here'), since: Timestamp }),
  z.object({ fact: z.literal('power'), watts: Watts }),
  /** What stands out: a window open, the front door, the battery, a value that differs. */
  z.object({
    fact: z.literal('stands_out'),
    device: DeviceId,
    name: Name,
    value: ValueId,
    reading: Reading,
    since: Timestamp.nullable(),
    compare: CompareState,
  }),
]);
export type RoomFact = z.infer<typeof RoomFact>;

export const RoomCard = z.object({
  id: RoomId,
  name: Name,
  floor: FloorId,
  outside: z.boolean(),
  /** Its temperature now, °C; null in a room without one. */
  temperature: z.number().nullable(),
  facts: z.array(RoomFact).max(5),
  devices: Count,
});
export type RoomCard = z.infer<typeof RoomCard>;

export const Floor = z.object({
  id: FloorId,
  name: Name,
  rooms: z.array(RoomCard).max(64),
});
export type Floor = z.infer<typeof Floor>;

/** How a room page groups its devices. */
export const ROOM_GROUPS = ['lights', 'blinds', 'climate', 'sensors', 'power'] as const;
export const RoomGroup = z.enum(ROOM_GROUPS);
export type RoomGroup = z.infer<typeof RoomGroup>;

/** Which group a device of a kind sits in on a room page; null: not on a room page (it opens from Devices). */
export function roomGroupOf(kind: DeviceKind): RoomGroup | null {
  switch (kind) {
    case 'light':
      return 'lights';
    case 'blind':
      return 'blinds';
    case 'climate':
    case 'valve':
      return 'climate';
    case 'contact':
    case 'gate':
    case 'garage':
    case 'lock':
    case 'sensor':
    case 'button':
      return 'sensors';
    case 'power':
      return 'power';
    default:
      return null;
  }
}

/** How the ventilation's values are grouped on its page. */
export const VALUE_GROUPS = ['air', 'heat_pump', 'filters', 'alarms', 'safety'] as const;
export const ValueGroup = z.enum(VALUE_GROUPS);
export type ValueGroup = z.infer<typeof ValueGroup>;
