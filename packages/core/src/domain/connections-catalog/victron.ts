import type { z } from 'zod';
import { VictronDeviceArgs, VictronNoArgs, VictronRegistersArgs, VictronSetArgs } from '../victron.js';
import { lazyToolDef } from './lazy-schema.js';
import { type CatalogEntryInput, type ConnectionToolDef, urlField } from './shared.js';

const tool = (
  name: string,
  title: string,
  description: string,
  schema: z.ZodType = VictronNoArgs,
  write = false,
): ConnectionToolDef =>
  lazyToolDef(
    {
      name,
      title,
      description,
      access: write ? 'write' : 'read',
      ...(write ? { sensitive: true } : {}),
    },
    schema,
  );

/** Victron Energy through a GX device's Modbus TCP server (docs/decisions/victron.md). */
export const entry = {
  id: 'victron',
  name: 'Victron Energy',
  category: 'home',
  description:
    'Your Victron system through its GX device: batteries, inverters, solar, ESS, generator and EV charging.',
  tagline: 'Batteries, solar and inverters',
  signIn: [{ kind: 'none', label: 'On your network' }],
  fields: [
    urlField(
      'http://192.168.1.50:502',
      'Your GX device’s address: a Cerbo GX, Ekrano GX or Venus GX. On it, turn on Settings → Integrations → Modbus TCP server first. Whombat uses port 502 unless you add another.',
    ),
  ],
  transport: 'rest',
  baseUrl: '{url}',
  mcpPath: null,
  mcpMissingHint: null,
  check: { kind: 'modbus' },
  tools: [
    tool(
      'victron_overview',
      'Look at your energy system',
      'Read where the power goes now (grid, home, solar, battery, generator), the battery’s charge, the system’s state, every device on the GX with its key values, and active alarms. Positive grid power is drawn from the grid; positive battery power is charging.',
    ),
    tool(
      'victron_device',
      'Read one device',
      'Read one device’s values by unit and service from victron_overview: every value it has, or only the paths asked for. Values come with their unit and, for coded ones, their words. A value the device doesn’t have reads 0.',
      VictronDeviceArgs,
    ),
    tool(
      'victron_registers',
      'List what a device can tell',
      'List the paths a kind of device has on the GX (vebus, battery, solarcharger, settings …), with units and coded values. For victron_device.',
      VictronRegistersArgs,
    ),
    tool(
      'victron_controls',
      'See what you can change',
      'List every typed control this system has now with its current value and what it takes: inverter/charger modes, AC input limits, ESS mode, minimum battery level, grid setpoint, charge and feed-in limits, Dynamic ESS, relays, the generator and EV charging.',
    ),
    tool(
      'victron_scan',
      'Look for devices again',
      'Ask the GX for every device again, after one was added or removed: devices that are gone are forgotten. Takes about ten seconds.',
    ),
    tool(
      'victron_set',
      'Change your energy system',
      'Set one control from victron_controls, read back from the GX. mode: on, off, charger_only, inverter_only (eco and standby where listed); input_limit: amps; ess_mode: optimized_batterylife, optimized, keep_charged; minimum_soc: %; grid_setpoint: watts, positive draws from the grid; max_charge_current (A, DVCC’s limit: only the chargers DVCC controls, never solar chargers while ESS’s DC feed-in is on, even with none fed in), max_discharge_power (W, ESS’s inverter limit: not during a power cut) and max_feed_in (W): a number or "none"; feed_in_dc, feed_in_ac, relay, generator, generator_autostart, ev_charging: true or false; dynamic_ess: off or auto; ev_mode: manual or auto; ev_current: amps, manual mode only (in auto the charger sets its own). A mode or input limit always needs the device’s unit and service; pass them for an EV charger too, and which for an input or relay. A relay that switches back by itself is set to work by itself on the GX.',
      VictronSetArgs,
      true,
    ),
  ],
  request: null,
  guide:
    'A Victron GX over Modbus TCP. Each device answers at its own unit id (victron_overview); the GX’s own values and ESS settings are unit 100. Start with victron_overview; victron_controls before a change. Changes use victron_set, only for what its controls offer: other registers are the system’s own setup or can start equipment or cut the power. Every change is read back: one the GX doesn’t show yet comes back as unknown, so check before trying again. An EV charger’s change always comes back as unknown at first: the GX shows it before the charger has it, so look again a little later. Powers are watts. Grid setpoint positive draws from the grid, negative exports. Minimum SOC is the lowest the battery is used to while the grid is there. Turning the inverter/charger off cuts the power its AC output gives the home; in charger only it keeps power (and stays live) only while the inverter takes in the grid or generator: running on the battery now, it goes dark at once. generator false ends only a manual run: the GX’s own start conditions may keep the generator running (victron_overview shows its state). A refused write usually means the GX’s Modbus TCP server is read-only. Whombat never uses external control (ESS mode 3) and leaves a system under it alone. A device that stops answering stays listed as missing until victron_scan, which forgets devices that are gone. A control with locked can’t be changed now; it says why. All changes ask first.',
  sensitive: [],
  cutsOff: [
    {
      tools: ['victron_set'],
      arg: 'control',
      argValue: '^(mode|input_limit|relay|generator|generator_autostart)$',
      reason: 'Can switch off the power your home gets from the system',
    },
  ],
  docsUrl: 'https://www.victronenergy.com/live/ccgx:modbustcp_faq',
  tokenUrl: null,
  handle: 'victron',
  access: {
    read: 'See your batteries, solar, inverters, ESS and alarms. Change nothing.',
    manage:
      'Also switch modes, set limits, ESS and EV charging, and start the generator. Each change asks you first.',
  },
} satisfies CatalogEntryInput;
