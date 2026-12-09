/**
 * The home as the Home section shows it: floors and rooms, devices and their values, where Home reads each device,
 * and how its values compare with Home Assistant's.
 */
import { z } from 'zod';
import {
  BrandSlug,
  CompareState,
  Count,
  DeviceId,
  DeviceKind,
  FloorId,
  HaEntityId,
  Label,
  Maker,
  Name,
  Percent,
  Reading,
  RoomId,
  Seconds,
  Timestamp,
  ValueId,
  Watts,
} from './common.js';
import { LastSet, ValueRange } from './control.js';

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
    .max(4),
});

/**
 * Where Home reads a device, and what it may send it. Home listens on the KNX bus through its own tunnel and reads
 * Modbus and Shellys, one request at a time. `sends` is `nothing` for a device Home only reads and for every asker below
 * 1.2; from 1.2 it names each target Home may write, straight to the device and nothing else (the KNX group, the Modbus
 * register, the Shelly's channel).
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
