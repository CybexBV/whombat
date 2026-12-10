/**
 * What the Home box learns about Home Assistant when an owner brings in: one summary, the same whichever way Whombat
 * read it. Whombat reads Home Assistant through the connection it already has (the default), a GitHub repository that
 * holds Home Assistant's configuration, or a zip of that configuration an owner uploaded, and turns each into this
 * summary. The Home box gets only the summary: never a token, never a file, never a secret.
 *
 * The summary carries the `knx:` section of Home Assistant's configuration as data (with its includes read in), the
 * KNX entities made in Home Assistant's own screens, the KNX/IP interface's address, the areas, floors, devices and
 * entities, and how many entries each other integration has (for what Home leaves out). It travels as `chunk`s after
 * the `ask` that carries it (`attached` on the ask), because it is bigger than one frame.
 */
import { z } from 'zod';
import { Count, Timestamp } from './common.js';
import { HomeNetworkAddress } from './setup.js';

/** A summary is at most this big as JSON; a home bigger than this brings in from fewer of its parts. */
export const HA_SUMMARY_MAX_BYTES = 8 * 1024 * 1024;

/** Where Whombat read Home Assistant for this summary. */
export const HaSummaryFrom = z.enum(['home_assistant', 'github', 'upload']);
export type HaSummaryFrom = z.infer<typeof HaSummaryFrom>;

const HaText = z.string().max(255);
const HaId = z.string().min(1).max(255);
/** Entity ids as Home Assistant has them; the importer checks each before it uses one. */
const HaEntityIdText = z.string().min(3).max(255);

export const HaSummaryArea = z.object({
  id: HaId,
  name: HaText,
  floor: HaId.nullable(),
  aliases: z.array(HaText).max(32),
});

export const HaSummaryFloor = z.object({
  id: HaId,
  name: HaText,
  level: z.number().int().min(-100).max(1000).nullable(),
  aliases: z.array(HaText).max(32),
});

/** A hardware MAC address (colon/hyphen-separated or 12 hex digits) for matching devices across DHCP changes. */
export const HaHardwareId = z.string().regex(/^(?:[0-9a-fA-F]{2}(?:[:-][0-9a-fA-F]{2}){5}|[0-9a-fA-F]{12})$/);
export type HaHardwareId = z.infer<typeof HaHardwareId>;

export const HaSummaryDevice = z.object({
  id: HaId,
  name: HaText.nullable(),
  nameByUser: HaText.nullable(),
  manufacturer: HaText.nullable(),
  model: HaText.nullable(),
  area: HaId.nullable(),
  /** The integrations (domains) of the config entries this device belongs to. */
  integrations: z.array(HaId).max(16),
  /** From Home API 2.8: device private IPv4 address on the home network, when known (never a public IP). */
  address: HomeNetworkAddress.nullable().optional(),
  /** From Home API 2.8: device MAC address, when known (matches Shellys across DHCP changes). */
  hardwareId: HaHardwareId.nullable().optional(),
});

/** From Home API 2.8: a scrubbed Modbus register entry from Home Assistant's `modbus:` YAML (no secrets). */
export const HaSummaryModbusRegister = z.strictObject({
  kind: z.enum(['sensor', 'binary_sensor', 'switch', 'climate', 'number', 'cover', 'fan', 'light']),
  name: HaText,
  uniqueId: HaText.nullable().optional(),
  address: z.number().int().min(0).max(65_535),
  unit: z.number().int().min(0).max(247).nullable().optional(),
  inputType: z.enum(['holding', 'input', 'coil', 'discrete_input']).optional(),
  dataType: z
    .string()
    .regex(/^[a-z0-9_]{1,24}$/)
    .optional(),
  count: z.number().int().min(1).max(125).optional(),
  scale: z.number().finite().optional(),
  offset: z.number().finite().optional(),
  unitOfMeasurement: z.string().max(32).nullable().optional(),
});
export type HaSummaryModbusRegister = z.infer<typeof HaSummaryModbusRegister>;

/** From Home API 2.8: a scrubbed Modbus TCP hub from Home Assistant's `modbus:` YAML (private IPv4 only, no secrets). */
export const HaSummaryModbusHub = z.strictObject({
  name: HaText.nullable().optional(),
  host: HomeNetworkAddress,
  port: z.number().int().min(1).max(65_535).default(502),
  unit: z.number().int().min(0).max(247).nullable().optional(),
  registers: z.array(HaSummaryModbusRegister).max(512),
});
export type HaSummaryModbusHub = z.infer<typeof HaSummaryModbusHub>;

export const HaSummaryEntity = z.object({
  entity: HaEntityIdText,
  uniqueId: HaText.nullable(),
  /** The integration that made it (`knx`, `victron`, `shelly`, …). */
  platform: HaId.nullable(),
  name: HaText.nullable(),
  originalName: HaText.nullable(),
  area: HaId.nullable(),
  device: HaId.nullable(),
  disabled: z.boolean(),
  category: z.enum(['config', 'diagnostic']).nullable(),
});

export const HomeAssistantSummary = z.object({
  schema: z.literal(1),
  from: HaSummaryFrom,
  readAt: Timestamp,
  knx: z.object({
    /** The KNX/IP interface Home Assistant talks to; Home listens through it, on a tunnel of its own. */
    interface: z.ipv4().nullable(),
    /** The `knx:` section of the configuration, includes read in (`light`, `cover`, `sensor`, …); null without one. */
    yaml: z.record(z.string(), z.unknown()).nullable(),
    /** The KNX entities made in Home Assistant's screens (its KNX config store); null when there are none. */
    ui: z.record(z.string(), z.unknown()).nullable(),
  }),
  areas: z.array(HaSummaryArea).max(1000),
  floors: z.array(HaSummaryFloor).max(100),
  devices: z.array(HaSummaryDevice).max(10_000),
  entities: z.array(HaSummaryEntity).max(50_000),
  integrations: z.array(z.object({ domain: HaId, entries: Count })).max(1000),
  automations: Count,
  scenes: Count,
  /** From Home API 2.8: scrubbed `modbus:` hubs from Home Assistant's YAML (private hosts, ports, units, registers; no secrets). */
  modbus: z.array(HaSummaryModbusHub).max(32).optional(),
});
export type HomeAssistantSummary = z.infer<typeof HomeAssistantSummary>;

/**
 * The Home Assistant attributes Compare reads. Whombat passes a state's attributes to the Home box only from this
 * list (`ha.states`), so nothing else of Home Assistant reaches it.
 */
export const HA_STATE_ATTRIBUTES = [
  'brightness',
  'command_value',
  'current_humidity',
  'current_position',
  'current_temperature',
  'current_tilt_position',
  'device_class',
  'friendly_name',
  'heating_percent',
  'hvac_action',
  'hvac_mode',
  'preset_mode',
  'state_class',
  'temperature',
  'unit_of_measurement',
  'valve_position',
] as const;
export type HaStateAttribute = (typeof HA_STATE_ATTRIBUTES)[number];

const HaAttributeValue = z.union([z.string().max(255), z.number(), z.boolean(), z.null()]);

/** One entity's state as Home Assistant has it now, with only the attributes Compare reads. */
export const HaStateReading = z.object({
  entity: HaEntityIdText,
  state: z.string().max(255),
  attributes: z.partialRecord(z.enum(HA_STATE_ATTRIBUTES), HaAttributeValue),
  changedAt: Timestamp.nullable(),
  updatedAt: Timestamp.nullable(),
});
export type HaStateReading = z.infer<typeof HaStateReading>;

/** Entities in one `ha.states` ask; Compare asks again for the rest. */
export const HA_STATES_PER_ASK = 100;
