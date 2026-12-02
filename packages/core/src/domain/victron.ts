/**
 * The arguments of the Victron Energy connections' tools (docs/decisions/victron.md): a GX device's devices, registers
 * and controls over Modbus TCP, and an EV Charging Station on its own.
 */
import { z } from 'zod';

/** The typed controls of a Victron system, in the words the tools take. */
export const VICTRON_CONTROLS = [
  'mode',
  'input_limit',
  'ess_mode',
  'minimum_soc',
  'grid_setpoint',
  'max_charge_current',
  'max_discharge_power',
  'max_feed_in',
  'feed_in_dc',
  'feed_in_ac',
  'dynamic_ess',
  'relay',
  'generator',
  'generator_autostart',
  'ev_charging',
  'ev_mode',
  'ev_current',
] as const;

export type VictronControlId = (typeof VICTRON_CONTROLS)[number];

/** The EV Charging Station's own settings. */
export const EVCS_SETTING_IDS = ['charging', 'mode', 'current', 'autostart'] as const;

export const VictronUnit = z
  .number()
  .int()
  .min(1)
  .max(247)
  .describe('The device’s unit id (victron_overview)');
export const VictronService = z
  .string()
  .regex(/^[a-z][a-z0-9]{1,30}$/)
  .describe('Its kind on the GX: vebus, battery, solarcharger, settings …');
export const VictronPath = z
  .string()
  .regex(/^\/[A-Za-z0-9_/]{1,120}$/)
  .describe('A register’s path, as victron_registers lists it: /Dc/0/Voltage');
const Value = z.union([z.number(), z.string().max(40), z.boolean()]);
/** The GX a change was made on (its serial, the VRM portal id): Undo changes it back only there. */
const GxSerial = z
  .string()
  .regex(/^[0-9a-f]{12}$/i)
  .describe('Change it only on this GX: its serial, as victron_overview shows');
/** The device behind the GX a change was made on (its serial or product): Undo changes it back only on that one. */
const DeviceIdentity = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,40}$/)
  .describe('Change it only on this device: its serial or product, as an Undo names it');

export const VictronNoArgs = z.object({}).strict();

export const VictronDeviceArgs = z
  .object({
    unit: VictronUnit,
    service: VictronService,
    paths: z.array(VictronPath).min(1).max(60).optional().describe('Only these; absent: every value it has'),
  })
  .strict();

export const VictronRegistersArgs = z
  .object({
    service: VictronService,
    search: z.string().max(60).optional().describe('Only paths with these letters (case ignored)'),
    writable: z.boolean().optional().describe('Only the ones that can be written'),
  })
  .strict();

export const VictronSetArgs = z
  .object({
    control: z.enum(VICTRON_CONTROLS),
    value: Value.describe(
      'The new value in the control’s words, as victron_controls shows: "off", 16 (amps), true, "none" for no limit',
    ),
    unit: VictronUnit.optional().describe('Which device, when there are several (victron_controls)'),
    service: VictronService.optional(),
    which: z.number().int().min(1).max(2).optional().describe('The AC input or relay, 1 or 2'),
    expect: Value.optional().describe('Change it only while it still has this value'),
    gx: GxSerial.optional(),
    device: DeviceIdentity.optional(),
  })
  .strict();

export const VictronWriteArgs = z
  .object({
    unit: z.number().int().min(1).max(247).describe('The device’s unit id; 100 for the GX’s own settings'),
    service: VictronService,
    path: VictronPath,
    value: Value.describe('In the register’s own unit (16 for 16 A), or a coded value’s number or words'),
    expect: Value.optional().describe('Change it only while it still has this value'),
    gx: GxSerial.optional(),
    device: DeviceIdentity.optional(),
  })
  .strict();

export const EvcsSetArgs = z
  .object({
    setting: z.enum(EVCS_SETTING_IDS),
    value: Value.describe(
      'charging and autostart: true or false; mode: manual, auto or scheduled; current: amps',
    ),
    expect: Value.optional().describe('Change it only while it still has this value'),
    station: z
      .string()
      .max(24)
      .optional()
      .describe('Change it only on this station: its serial, as evcs_status shows'),
  })
  .strict();
