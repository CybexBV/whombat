/**
 * Home API 2.61: add a device of a ready-made connector by its address (`connectors.address`; HOM-332), for the devices
 * that never announce themselves: a heat pump, an inverter, a ventilation unit behind a gateway. Two actions:
 *
 * - `look` reaches one address the owner or an admin typed and says who answers there. It only reads. It never tries
 *   another address, and nothing is saved.
 * - `save` adds that device, or moves a saved one to it. When the connector asks something more (a key), the answer is
 *   a `ConnectorSetup` to go on with in `connectors.setup.step`, as after `connectors.install`.
 *
 * `connectors.directory` says which families can be added this way, and what to ask for (`ConnectorFamily.byAddress`).
 * Everything that goes wrong is an answer (`failed`), with the reason in fixed words. Below 2.61 the call is
 * `unknown_call`, and the directory is as it was (`connector-address-for-minor.ts`).
 */
import { z } from 'zod';
import {
  ConnectorId,
  DeviceId,
  DeviceKind,
  Label,
  Name,
  Reading,
  RoomId,
  Timestamp,
  Unit,
} from '../common.js';
import { ConnectorRef, DeviceRow } from '../model.js';
import { HomeNetworkAddress } from '../setup.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { ConnectorSetup } from './connectors.js';

export const HOME_CONNECTOR_ADDRESS_MINOR = 61;

/** How long what a `look` found can be saved, in memory, for the person who looked. */
export const CONNECTOR_LOOK_SECONDS = 15 * 60;
/** The most readings a `look` shows, for the person to recognise the device by. */
export const CONNECTOR_LOOK_VALUES_MAX = 8;

/** A TCP or UDP port on the home network, never DNS's. */
export const DevicePort = z
  .int()
  .min(1)
  .max(65_535)
  .refine((p) => p !== 53, 'not port 53');
/** A Modbus unit id: which device behind one address. */
export const DeviceUnit = z.int().min(0).max(247);

/**
 * How a family is added by address, for the form. `state`: `here`: the box has it; `download`: `look` fetches it first;
 * `needs_link`: the box's own Link is off, so it can't fetch it; `not_yet`: Whombat hasn't released it for this box, so
 * an app offers no button.
 */
export const ConnectorByAddress = z.strictObject({
  state: z.enum(['here', 'download', 'needs_link', 'not_yet']),
  /** The ports Home tries, in this order, when none is typed. `fixed`: there is no other, so show no field. */
  port: z.strictObject({ tries: z.array(DevicePort).min(1).max(3), fixed: z.boolean() }),
  /** The unit ids Home tries when none is typed; null when the family has none, so show no field. */
  unit: z.strictObject({ tries: z.array(DeviceUnit).min(1).max(16) }).nullable(),
});
export type ConnectorByAddress = z.infer<typeof ConnectorByAddress>;

export const ConnectorLookRef = z.string().regex(/^cl_[A-Za-z0-9_-]{16}$/);
export type ConnectorLookRef = z.infer<typeof ConnectorLookRef>;

export const ConnectorsAddressInput = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('look'),
    /** A family to add a device of, or a saved device to move to this address, port or unit id. */
    for: z.union([z.strictObject({ family: ConnectorId }), z.strictObject({ device: DeviceId })]),
    address: HomeNetworkAddress,
    /** Left out: Home tries the family's own, at this address only. */
    port: DevicePort.optional(),
    unit: DeviceUnit.optional(),
  }),
  z.strictObject({
    action: z.literal('save'),
    look: ConnectorLookRef,
    /**
     * For a new device only; a saved one keeps its name and room. Its readings and actions get their names in the
     * asker's language, where the connector has them.
     */
    name: Name.optional(),
    room: RoomId.nullable().optional(),
  }),
]);
export type ConnectorsAddressInput = z.infer<typeof ConnectorsAddressInput>;

export const CONNECTOR_ADDRESS_PROBLEMS = [
  /** Nothing answers at this address. */
  'no_answer',
  /** Something is there, but it refuses the port: Modbus is off, or another app holds its only connection. */
  'port_closed',
  /** The gateway answers, but no device behind it at this unit id. */
  'unit_silent',
  /** Something answers, but it isn't a device of this family. */
  'wrong_device',
  /** For a saved device: it is the family, but another device than this one. Add it as a new one instead. */
  'other_device',
  /** A device or source of this home uses this address already (`usedBy`). */
  'address_used',
  /** This home has this very device, by its serial number, at another address (`usedBy`): move that one instead. */
  'already_added',
  /** The box doesn't have this connector, and its own Link is off. */
  'link_off',
  /** Whombat hasn't released this connector for this box. */
  'not_available',
  /** Fetching or checking the connector failed; trying again may help. */
  'download_failed',
  /** The box runs, or the family has, as many as it may; or the firewall has no room for another address. */
  'no_room',
  /** This family isn't added by address. */
  'not_offered',
  /** Another look is under way. */
  'busy',
  /** What was found is too old to save, or was saved already. Look again. */
  'expired',
] as const;
export const ConnectorAddressProblem = z.enum(CONNECTOR_ADDRESS_PROBLEMS);
export type ConnectorAddressProblem = z.infer<typeof ConnectorAddressProblem>;

/** Who answered, for the person to say "yes, that's mine". */
export const ConnectorFound = z.strictObject({
  look: ConnectorLookRef,
  expires: Timestamp,
  connector: ConnectorRef,
  /** The saved device this look is for; null for a new one. */
  device: DeviceId.nullable(),
  address: HomeNetworkAddress,
  /** Where it answered: what was typed, or what Home found. */
  port: DevicePort,
  unit: DeviceUnit.nullable(),
  /**
   * `named`: the device said what it is. `fits`: it can't, and only answers the way this family does, so the person
   * checks the readings.
   */
  identity: z.strictObject({
    sure: z.enum(['named', 'fits']),
    model: Label.nullable(),
    serial: Label.nullable(),
  }),
  /** For a saved device: true when its serial number is the same; null when the device has none to compare. */
  same: z.literal(true).nullable(),
  /** What it reads now. Text to recognise it by; nothing of it is kept. */
  values: z
    .array(z.strictObject({ name: Name, kind: DeviceKind, unit: Unit.nullable(), reading: Reading }))
    .max(CONNECTOR_LOOK_VALUES_MAX),
});
export type ConnectorFound = z.infer<typeof ConnectorFound>;

export const ConnectorsAddressOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('found'), found: ConnectorFound }),
  z.strictObject({
    status: z.literal('failed'),
    problem: ConnectorAddressProblem,
    /**
     * For `address_used` and `already_added`: which one. `device` is null for a source without one device, such as a
     * KNX interface.
     */
    usedBy: z.strictObject({ device: DeviceId.nullable(), name: Name }).nullable(),
  }),
  /** After `save` of a new device: a step to answer with `connectors.setup.step`, or done with the device added. */
  z.strictObject({ status: z.literal('setup'), setup: ConnectorSetup }),
  /** After `save` of a saved device: it is read at its new place. Its history, name and rules stay. */
  z.strictObject({ status: z.literal('moved'), device: DeviceRow }),
]);
export type ConnectorsAddressOutput = z.infer<typeof ConnectorsAddressOutput>;

export const CONNECTOR_ADDRESS_CALL_SPECS = {
  'connectors.address': {
    ...read(ConnectorsAddressInput, ConnectorsAddressOutput),
    need: 'admin' as const,
    changes: 'home_records',
    since: HOME_CONNECTOR_ADDRESS_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
