/**
 * What can be changed on a Victron system through its GX (docs/decisions/victron.md): typed controls with their own
 * words, limits and checks, and nothing else: no other register is written. Every write is read back; a value that
 * hasn't shown yet is said as such, never as done.
 *
 * Whombat never takes the system over: the setpoints and switches that Victron's “external control” (ESS mode 3) uses
 * stay untouched, a system under external control keeps its ESS settings, and nothing writes the GX's resets,
 * restores or schedules.
 */
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../connections/request';
import { GX_UNIT, victronKind } from './devices';
import { rawOf, registersFor, type VictronRegister, VictronValueError, wordsFor } from './map';
import { readRegisters, readValues, type VictronValue } from './read';
import { deviceKey, type GxDevices, sameAsListed } from './scan';
import { type ModbusLink, VictronError, writeAndCheck } from './session';

export const CONTROL_IDS = [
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

export type ControlId = (typeof CONTROL_IDS)[number];
export type ControlValue = string | number | boolean;

/** A control as it is now on this system. */
export interface Control {
  control: ControlId;
  unit: number;
  service: string;
  /** The device's name, or the GX's part (“ESS”, “Relay 1”). */
  device: string;
  /** The AC input or relay (1, 2) where a device has more. */
  which?: number;
  path: string;
  /** Now, in the control's words (`off`, 16 for amps, true); null when the GX didn't say. */
  value: ControlValue | null;
  /** A coded control's values. */
  values?: string[];
  min?: number;
  max?: number;
  step?: number;
  unit_label?: string;
  /** A limit that takes `none` for no limit. */
  none?: boolean;
  /** Why it can't be changed now (external control), or absent. */
  locked?: string;
  /** The value is the nearest the GX can say (the grid setpoint past 32 765 W, to 100 W): Undo can't put it back. */
  rounded?: boolean;
  /**
   * The GX and device the list said were there when this listing was made (`GxDevices.seen`): a press made from it is
   * bound to them, so a tile named for one device never changes another that took its unit since.
   */
  listedAs?: { gx: string; device?: string };
}

type ModeTable = Readonly<Record<string, number>>;

const INVERTER_CHARGER: ModeTable = { on: 3, off: 4, charger_only: 1, inverter_only: 2 };

/**
 * Inverter and charger modes by service: the words Whombat uses and the GX's numbers. The `inverter` service's table is
 * the Phoenix inverters' (on 2, off 4, eco 5): an Inverter RS on the same service numbers its modes as an
 * inverter/charger does (2 is inverter only, 3 on), so its mode is offered only for a Phoenix (`phoenix`).
 */
export const MODES: Readonly<Record<string, ModeTable>> = {
  vebus: INVERTER_CHARGER,
  multi: INVERTER_CHARGER,
  inverter: { on: 2, off: 4, eco: 5 },
  charger: { on: 1, off: 0 },
  solarcharger: { on: 1, off: 4 },
  alternator: { on: 1, off: 4 },
  dcdc: { on: 1, off: 4 },
  battery: { on: 3, standby: 252 },
};

/** Victron's VE.Direct Phoenix inverters: product ids 0xA2xx in the VE.Direct protocol's list. */
const phoenix = (productId: number | null) =>
  productId !== null && productId >= 0xa200 && productId <= 0xa2ff;

const modeWord = (table: ModeTable | undefined, raw: number): string | null =>
  Object.entries(table ?? {}).find(([, n]) => n === raw)?.[0] ?? null;

/** ESS on the GX: the BatteryLife state's numbers as Victron's own screens write and read them. */
const ESS_WRITE = { optimized_batterylife: 1, optimized: 10, keep_charged: 9 } as const;
function essWord(raw: number): string | null {
  if (raw >= 1 && raw <= 8) return 'optimized_batterylife';
  if (raw === 9) return 'keep_charged';
  if (raw >= 10 && raw <= 12) return 'optimized';
  // 0 is BatteryLife unused; anything else Whombat doesn't know.
  return null;
}
/** ESS on a Multi RS or an inverter/charger system: its own setting. */
const DEVICE_ESS: Readonly<Record<string, number>> = {
  optimized_batterylife: 0,
  optimized: 1,
  keep_charged: 2,
};
const EXTERNAL = 'external_control';
const lowerFirst = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

export const ESS_UNKNOWN_TEXT =
  'Whombat couldn’t read an ESS mode it knows just now, so it leaves ESS alone.';
export const NODE_RED_TEXT = 'Node-RED runs Dynamic ESS here.';
/**
 * Said of the grid setpoint, DC feed-in and the inverter's discharge limit while Dynamic ESS runs: it overrides each
 * of them itself (hub4's `/Overrides/…`), so the saved one does nothing then.
 */
export const DESS_TEXT =
  'Dynamic ESS sets this itself while it runs. Turn Dynamic ESS off to set it by hand.';
/** Said when Dynamic ESS's mode couldn't be read just before a write it may override. */
export const DESS_UNREAD_TEXT =
  'Whombat couldn’t read whether Dynamic ESS runs just now, so it left this alone. Try again in a moment.';
/**
 * Said of the grid setpoint while another controller (ESS mode 2, through hub4's `/Overrides/Setpoint`) sets the live
 * target: the saved setpoint does nothing then. An empty override reads 0 over Modbus, so only one above or below 0
 * shows.
 */
export const OVERRIDE_TEXT =
  'Something else on this system sets the grid target now, so the setpoint here does nothing. Whombat leaves it alone.';
/** Said when the override couldn't be read just before a setpoint write. */
export const OVERRIDE_UNREAD_TEXT =
  'Whombat couldn’t read whether something else sets the grid target just now, so it left the setpoint alone. Try again in a moment.';
export const NO_INPUT_TEXT = 'No AC input is in use now: Whombat changes only the limit of the input in use.';
export const COARSE_TEXT =
  'This GX’s firmware can’t say over Modbus whether this limit is off or 0: update the GX to change it from Whombat.';

/**
 * Relay 1 is left to the GX. On the GX it can start a generator (or help start a connected one), run a tank pump, give
 * an alarm, follow a temperature or be switched by hand, and Modbus doesn't say which: a generator whose link dropped
 * may still start from it. Relay 2 can only be switched by hand or follow a temperature, and one that follows a
 * temperature switches back within a second (`WENT_BACK_TEXT`).
 */
export const RELAY_ONE_TEXT =
  'Relay 1 can start a generator, run a pump or give an alarm, and the GX doesn’t say which it does here, so Whombat leaves it to the GX.';

/** Said of a generator start the GX would only hold until the generator can take it. */
export const GENERATOR_REMOTE_OFF_TEXT =
  'Remote start is off on the generator, so the GX can’t start it. It may be off on purpose, for service: check why before turning it on.';

/** Said before a VE.Bus input limit change: a Quattro can take it on both inputs. */
export const BOTH_INPUTS_NOTE =
  'On a Quattro whose two AC inputs both take their limit from the GX, this sets both: make sure each supply can take it.';
/**
 * Said before an inverter/charger goes to charger only: it passes the grid or generator through only while it takes
 * them in, so its output may stay live; running on the battery (no supply, or one outside the range it accepts), its
 * output goes dark at once.
 */
export const CHARGER_ONLY_NOTE =
  'The battery stops backing up what the inverter powers: it keeps power only while the inverter takes in the grid or generator, so if it runs on the battery now, it loses power right away.';
/**
 * Said after a charging station's charging is switched off: it lowers its current first and opens its contactor about
 * two seconds later, so it may still draw power just after.
 */
export const EV_STOPPING_NOTE = 'It may draw power for a few more seconds while it stops.';
/**
 * Said when a stop finds no manual run: the GX's own start conditions (a low battery, a load) may run the generator
 * anyway, and that run isn't the manual one.
 */
export const GENERATOR_NO_RUN_TEXT =
  'There was no manual run to end. The GX may still run the generator by its own start conditions.';
/**
 * Said before a VE.Bus input limit of 0 A: Victron's 0 is passthrough with the charger off, not a limit, so what the
 * inverter/charger powers draws from the supply as much as it takes.
 */
export const PASSTHROUGH_NOTE =
  'At 0 A it stops charging and passes the supply straight through: what it powers then draws from the supply without a limit, which can trip its breaker.';
/**
 * Said after a grid setpoint or discharge limit is saved while the system uses the grid by itself (its system state):
 * a scheduled charge, a recharge to the minimum or Sustain charge from the grid whatever the setting says.
 */
export const GRID_STATE_NOTES: Readonly<Record<number, string>> = {
  257: 'The system holds the battery up now (Sustain), so it may draw from the grid until that ends, whatever this is set to.',
  258: 'The system is recharging the battery now, so it draws from the grid until that ends, whatever this is set to.',
  259: 'A scheduled charge window is on now, so the schedule may keep using the grid until the window ends, whatever this is set to.',
};
/**
 * Said of DVCC's charge current limit: Modbus can't say whether DVCC is on, nor which chargers it controls, and DVCC
 * runs the solar chargers at full output whenever ESS's DC feed-in is on with the grid there, whatever is fed in
 * (dbus-systemcalc-py's `feedback_allowed`). One sentence, so the page's short answer keeps it whole.
 */
export const DVCC_NOTE =
  'It works only while DVCC is on, for the chargers it controls, never the solar chargers while ESS may feed DC solar to the grid, even if it feeds none.';
/** Said of ESS's inverter power limit: the inverter gives the loads what they take during a grid failure. */
export const INVERTER_LIMIT_NOTE =
  'It works only while the grid is connected: in a power cut, what the inverter powers takes all it needs from the battery, whatever this is set to.';
/** Said of ESS's grid feed-in limit: a target the GX regulates towards, which AC solar keeps only under its control. */
export const FEED_IN_NOTE =
  'It’s a target, not a hard cap: AC solar inverters keep to it only when the GX controls them, and it can go over briefly, as when a big load switches off.';
/** Said before a manual generator run: without a stop timer, which Whombat doesn't set, the GX never ends it. */
export const GENERATOR_RUN_NOTE =
  'It keeps running until you stop it, even once the battery is full again: the GX doesn’t end a manual run by itself.';
/**
 * Said before ESS's DC feed-in is turned on: with the grid there DVCC then runs the solar chargers at full output,
 * whatever is fed in (dbus-systemcalc-py's `feedback_allowed`), so a charge limit set to protect a battery stops
 * holding them.
 */
export const FEED_IN_DC_NOTE =
  'With it on, DVCC’s charge current limit no longer holds the solar chargers, even when nothing is fed in.';
/** Said before a DC-DC converter is switched off: an Orion XS can run as a power supply. */
export const DCDC_OFF_NOTE =
  'It stops charging, and if it runs as a power supply, whatever it powers loses power until you turn it on again.';
/**
 * Said before a battery goes to standby: a Lynx Smart BMS opens its main contactor then, so everything on the battery,
 * the inverter included, can lose power.
 */
export const STANDBY_NOTE =
  'The battery stops giving and taking power until you turn it on again, so everything it powers, the inverter too, can lose power.';
/** Said before a Phoenix inverter goes to Eco: below its wake-up level the output is off between search pulses. */
export const ECO_NOTE =
  'In Eco the inverter switches its output off while little is drawn, so something small it powers may lose power.';
/** Said before the generator's autostart is turned on: the GX may start it at once. */
export const AUTOSTART_NOTE =
  'The generator may start right away when one of its start conditions is already met.';
/** Said before it is turned off: a run the GX started for a low battery may end, and none starts again. */
export const AUTOSTART_OFF_NOTE =
  'If the GX started the generator itself, it may stop it, and it won’t start it by itself again, even when the battery runs low.';
/** Said before an inverter/charger goes to inverter only: it leaves its AC input, so the battery carries every load. */
export const INVERTER_ONLY_NOTE =
  'It stops using the grid or generator: everything it powers runs on the battery alone, and a load bigger than the inverter can take cuts the power.';
export const GENERATOR_UNSAID_TEXT =
  'The generator didn’t say just now whether it can start, so Whombat didn’t ask it to. Try again in a moment.';
export const GENERATOR_FAULT_TEXT =
  'The generator reports a problem, so Whombat doesn’t ask it to start: check the generator first.';

/** Said of an EV charger's current outside Manual: the charger sets its own there. */
export const EV_MANUAL_TEXT =
  'The charger sets its own current outside Manual mode: switch it to Manual to change the current.';

/** Said of a control whose GX or device Whombat couldn't tell when it listed it. */
export const UNTOLD_TEXT =
  'Whombat couldn’t tell just now which device this is, so it leaves it alone. Look again in a moment.';

/** An EV charger's or charging station's “welded contacts” status: its contacts may not open, so it may not have stopped. */
export const EVCS_WELDED = 9;
/** Said while a charger reports welded contacts: Whombat changes nothing on it. */
export const WELDED_TEXT =
  'It reports welded contacts, so Whombat leaves it alone. Don’t use it and call your installer.';
/** Statuses where an EV charger found its earth connection failing or current leaking away: unsafe to touch or use. */
export const EVCS_EARTH: ReadonlySet<number> = new Set([8, 11]);
/** Said while a charger reports an earth fault: Whombat changes nothing on it. */
export const EARTH_TEXT =
  'It reports an earth fault, so Whombat leaves it alone. Don’t use it and call your installer.';

/** Why an EV charger is left alone now, by its status: welded contacts or an earth fault; null when neither. */
export function chargerUnsafe(status: unknown): string | null {
  if (status === EVCS_WELDED) return WELDED_TEXT;
  return typeof status === 'number' && EVCS_EARTH.has(status) ? EARTH_TEXT : null;
}

export const MODE_WORDS: Readonly<Record<string, string>> = {
  on: 'On',
  off: 'Off',
  charger_only: 'Charger only',
  inverter_only: 'Inverter only',
  eco: 'Eco',
  standby: 'Standby',
};

export const ESS_WORDS: Readonly<Record<string, string>> = {
  optimized_batterylife: 'Optimized with BatteryLife',
  optimized: 'Optimized',
  keep_charged: 'Keep batteries charged',
  external_control: 'External control',
};

export const EV_MODE_WORDS: Readonly<Record<string, string>> = {
  manual: 'Manual',
  auto: 'Auto',
  scheduled: 'Scheduled',
};

/** “2.5 kW”, “850 W”, “16 A”. */
export function amountWords(n: number, unit: string): string {
  if (unit === 'W' && Math.abs(n) >= 1000) return `${(Math.round(n / 100) / 10).toString()} kW`;
  const rounded = Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${rounded} ${unit}`;
}

/** A control's value in the page's words: “Charger only”, “16 A”, “No limit”, “On”. */
export function controlValueWords(
  c: Pick<Control, 'control' | 'unit_label'> & { service?: string },
  v: ControlValue | null,
): string {
  if (v === null) return 'Not known';
  // VE.Bus takes 0 as passthrough with the charger off, not as a limit.
  if (c.control === 'input_limit' && c.service === 'vebus' && v === 0) return 'Passthrough (0 A)';
  switch (c.control) {
    case 'mode':
      return MODE_WORDS[String(v)] ?? String(v);
    case 'ess_mode':
      return ESS_WORDS[String(v)] ?? String(v);
    case 'ev_mode':
      return EV_MODE_WORDS[String(v)] ?? String(v);
    case 'dynamic_ess':
      return v === 'auto' ? 'On' : v === 'node_red' ? 'Run by Node-RED' : 'Off';
    case 'generator':
      return v ? 'Started by hand' : 'Off';
    // The start/stop switch, not whether power flows: a charger stopping still draws for a moment.
    case 'ev_charging':
      return v ? 'On' : 'Off';
    default:
      if (v === 'none') return 'No limit';
      if (typeof v === 'number') return amountWords(v, c.unit_label ?? '');
      if (typeof v === 'boolean') return v ? 'On' : 'Off';
      return String(v);
  }
}

export const EXTERNAL_TEXT =
  'This system is under external control (ESS mode 3): something else sets its ESS, so Whombat leaves it alone.';

const SETTINGS = 'settings';
const P = {
  hub4Mode: '/Settings/CGwacs/Hub4Mode',
  essState: '/Settings/CGwacs/BatteryLife/State',
  minSoc: '/Settings/CGwacs/BatteryLife/MinimumSocLimit',
  setpoint: '/Settings/CGwacs/AcPowerSetPoint',
  maxCharge: '/Settings/SystemSetup/MaxChargeCurrent',
  maxDischarge: '/Settings/CGwacs/MaxDischargePower',
  maxFeedIn: '/Settings/CGwacs/MaxFeedInPower',
  feedDc: '/Settings/CGwacs/OvervoltageFeedIn',
  preventAc: '/Settings/CGwacs/PreventFeedback',
  dess: '/Settings/DynamicEss/Mode',
} as const;

const GX_SETTINGS_PATHS = Object.values(P);
/** What Dynamic ESS overrides while it runs: the saved values do nothing then. */
const DESS_OVERRIDES: ReadonlySet<string> = new Set([P.setpoint, P.feedDc, P.maxDischarge]);
/** hub4's live grid target from another controller (ESS mode 2); empty reads 0. */
const OVERRIDE_SETPOINT = '/Overrides/Setpoint';

/** The override another controller sets the grid target with, in watts: 0 for none, null unread, nothing on a GX without it. */
async function overrideNow(link: ModbusLink): Promise<number | null | undefined> {
  const values = await readValues(link, GX_UNIT, 'hub4', [OVERRIDE_SETPOINT]).catch(() => null);
  if (values === null) return null;
  const v = values[OVERRIDE_SETPOINT]?.value;
  return typeof v === 'number' ? v : undefined;
}

/** A place a control lives, with the register it is read and written at. */
interface Place {
  control: ControlId;
  unit: number;
  service: string;
  device: string;
  which?: number;
  path: string;
  reg: VictronRegister;
  /** A mode control's words and numbers. */
  modes?: ModeTable;
}

/**
 * How each listed control is written: the register that answered (an older GX lacks the wider twin), a mode's table,
 * and the grid setpoint's coarse register. Kept beside the control, not in what the agent reads.
 */
const PLACES = new WeakMap<Control, Place & { high?: VictronRegister }>();

/* Reading every control -------------------------------------------------------------------------- */

const bool = (raw: number) => raw === 1;

function regOf(
  service: string,
  path: string,
  words: ReadonlyMap<VictronRegister, number[]>,
): VictronRegister | null {
  return registersFor(service, path).find((r) => words.has(r)) ?? null;
}

function rawIn(reg: VictronRegister, words: ReadonlyMap<VictronRegister, number[]>): number | null {
  const w = words.get(reg);
  const raw = w ? rawOf(reg, w) : null;
  return typeof raw === 'number' ? raw : null;
}

/** The value of a control from its register's raw number. */
function valueFrom(
  place: Place,
  raw: number | null,
  extra: { setpointHigh?: number | null } = {},
): ControlValue | null {
  if (raw === null) return null;
  const { reg } = place;
  const scaled = raw / reg.scale;
  switch (place.control) {
    case 'mode':
      return modeWord(place.modes, raw);
    case 'input_limit':
      return scaled;
    case 'ess_mode':
      return place.service === SETTINGS
        ? essWord(raw)
        : (Object.entries(DEVICE_ESS).find(([, n]) => n === raw)?.[0] ?? (raw === 3 ? EXTERNAL : null));
    case 'minimum_soc':
      return scaled;
    case 'grid_setpoint':
      return setpointFrom(scaled, extra.setpointHigh ?? null).value;
    case 'max_charge_current':
    case 'max_discharge_power':
    case 'max_feed_in':
      return raw < 0 ? 'none' : scaled;
    case 'feed_in_ac':
      return raw === 0;
    case 'dynamic_ess':
      return raw === 0 ? 'off' : raw === 1 ? 'auto' : raw === 4 ? 'node_red' : null;
    case 'ev_mode':
      return raw === 0 ? 'manual' : raw === 1 ? 'auto' : raw === 2 ? 'scheduled' : null;
    case 'ev_current':
      return scaled;
    default:
      return bool(raw);
  }
}

/**
 * The largest grid setpoint the exact register says and takes: the GX holds an int16 within −32 768…32 766, so either
 * end may be a larger value clipped. Past it, the coarse register says it to the nearest 100 W; Whombat writes only the
 * exact one, so every change it makes is one it can read back exactly.
 */
const SETPOINT_EXACT = 32_765;

/**
 * The grid setpoint from its exact register and its coarse twin (to the nearest 100 W). Past what the exact one holds,
 * a newer GX clips it and an older one wraps it round (+40 000 W reads −25 536 W): where the two disagree by more than
 * the coarse one's rounding, or the exact one is at its ends, the coarse one says it, only rounded.
 */
function setpointFrom(exact: number, coarse: number | null): { value: number; rounded: boolean } {
  const apart = coarse !== null && Math.abs(exact - coarse) >= 100;
  if (apart || Math.abs(exact) > SETPOINT_EXACT) return { value: coarse ?? exact, rounded: true };
  return { value: exact, rounded: false };
}
/** The lowest current an EV charger takes (IEC 61851). */
const EV_MIN_A = 6;

/**
 * Every control this system has now, with its value. Reads the GX's ESS settings at unit 100 when ESS runs, and each
 * device's own controls; a device that doesn't answer is left out. What can't safely be changed now is listed locked,
 * with the reason: external control, an ESS mode Whombat couldn't read, relay 1 while it starts a generator.
 */
export async function listControls(link: ModbusLink, list: GxDevices): Promise<Control[]> {
  const out: Control[] = [];
  const add = (
    place: Place & { high?: VictronRegister },
    raw: number | null,
    more: Partial<Control> = {},
    extra = {},
  ) => {
    const c: Control = {
      control: place.control,
      unit: place.unit,
      service: place.service,
      device: place.device,
      ...(place.which ? { which: place.which } : {}),
      path: place.path,
      value: valueFrom(place, raw, extra),
      ...more,
    };
    const gxOnly = victronKind(place.service).gxOnly === true;
    const listed = gxOnly ? null : list.seen?.[deviceKey({ unit: place.unit, service: place.service })];
    const device = listed?.id;
    if (list.serial) c.listedAs = { gx: list.serial, ...(device ? { device } : {}) };
    // A tile names a device: without the GX's serial, or the device's identity where it has one, a press from it
    // couldn't be held to that device, so it is locked until the next look tells them.
    const untold = !list.serial || (!gxOnly && (!listed || (listed.required === true && !device)));
    if (!c.locked && untold) c.locked = UNTOLD_TEXT;
    PLACES.set(c, place);
    out.push(c);
  };

  for (const d of list.devices) {
    const wanted = devicePaths(d.service);
    if (wanted.length === 0) continue;
    let words: Map<VictronRegister, number[]>;
    try {
      words = await readRegisters(
        link,
        d.unit,
        d.service,
        new Set(wanted.flatMap((p) => registersFor(d.service, p))),
      );
    } catch (err) {
      if (err instanceof VictronError && err.reason === 'missing') continue;
      throw err;
    }
    const at = (control: ControlId, path: string, which?: number): Place | null => {
      const reg = regOf(d.service, path, words);
      return reg?.writable
        ? {
            control,
            unit: d.unit,
            service: d.service,
            device: d.name,
            path,
            reg,
            ...(which ? { which } : {}),
          }
        : null;
    };
    const product = regOf(d.service, '/ProductId', words);
    // Another inverter than a Phoenix numbers its modes otherwise: its mode isn't offered.
    const modes =
      d.service !== 'inverter' || phoenix(product ? rawIn(product, words) : null)
        ? MODES[d.service]
        : undefined;
    const mode = modes ? at('mode', '/Mode') : null;
    // A device without modes reads 0 there (most batteries): only a mode it knows makes it a control.
    const modeRaw = mode ? rawIn(mode.reg, words) : null;
    if (mode && modes && modeRaw !== null && modeWord(modes, modeRaw) !== null)
      add({ ...mode, modes }, modeRaw, { values: Object.keys(modes) });
    if (d.service === 'vebus') {
      // A VE.Bus system has one limit, the input in use's: the control names that input, so a change meant for the
      // grid's limit never lands on the generator's after the system switched.
      const limit = at('input_limit', '/Ac/ActiveIn/CurrentLimit');
      const activeReg = regOf(d.service, '/Ac/ActiveIn/ActiveInput', words);
      const active = activeReg ? rawIn(activeReg, words) : null;
      const which = active === 0 || active === 1 ? active + 1 : undefined;
      if (limit)
        add({ ...limit, ...(which ? { which } : {}) }, rawIn(limit.reg, words), {
          min: 0,
          max: 1000,
          step: 0.1,
          unit_label: 'A',
          ...(which ? {} : { locked: NO_INPUT_TEXT }),
        });
    }
    for (const [path, which] of inputPaths(d.service)) {
      // A Multi RS input that isn't used has no limit to set.
      if (which && d.service !== 'acsystem') {
        const type = regOf(d.service, `/Ac/In/${which}/Type`, words);
        if (type && rawIn(type, words) === 0) continue;
      }
      const limit = at('input_limit', path, which);
      if (limit) add(limit, rawIn(limit.reg, words), { min: 0, max: 1000, step: 0.1, unit_label: 'A' });
    }
    if (d.service === 'multi' || d.service === 'acsystem') {
      const ess = at('ess_mode', '/Settings/Ess/Mode');
      if (ess) {
        const raw = rawIn(ess.reg, words);
        const lock = deviceEssLock(raw);
        add(ess, raw, { values: Object.keys(DEVICE_ESS), ...(lock ? { locked: lock } : {}) });
        const soc = at('minimum_soc', '/Settings/Ess/MinimumSocLimit');
        if (soc)
          add(soc, rawIn(soc.reg, words), {
            min: 0,
            max: 100,
            step: 1,
            unit_label: '%',
            ...(lock ? { locked: lock } : {}),
          });
      }
    }
    if (d.service === 'generator') {
      const start = at('generator', '/ManualStart');
      // A start the generator can't take now is held by the GX and runs later: not asked for. A run asked for can end.
      const error = regOf(d.service, '/Error', words);
      const cant = generatorError(error ? rawIn(error, words) : null);
      if (start) {
        const now = rawIn(start.reg, words);
        add(start, now, now !== 1 && cant ? { locked: cant } : {});
      }
      const auto = at('generator_autostart', '/AutoStartEnabled');
      if (auto) add(auto, rawIn(auto.reg, words));
    }
    // An energy meter in the EV charger role (a VM-3P75CT measuring another make's charger) is listed as an EV charger
    // too, and the GX reads the settings it doesn't have as 0: only a charger that says its maximum current gets controls.
    if (d.service === 'evcharger' && evChargerControlled(words)) {
      const max = regOf(d.service, '/MaxCurrent', words);
      const maxA = max ? rawIn(max, words) : null;
      // Welded contacts may not open: nothing on that charger is changed, and each of its tiles says why.
      const status = regOf(d.service, '/Status', words);
      const why = status ? chargerUnsafe(rawIn(status, words)) : null;
      const welded = why ? { locked: why } : {};
      const modeNow = regOf(d.service, '/Mode', words);
      // The current is the manual mode's: in Auto the charger sets its own, so a change there wouldn't charge at it.
      const manualOnly = modeNow && rawIn(modeNow, words) === 0 ? {} : { locked: EV_MANUAL_TEXT };
      const go = at('ev_charging', '/StartStop');
      if (go) add(go, rawIn(go.reg, words), welded);
      const evMode = at('ev_mode', '/Mode');
      if (evMode) add(evMode, rawIn(evMode.reg, words), { values: ['manual', 'auto'], ...welded });
      // Without the charger's own maximum Whombat can't know what it takes, so it doesn't offer the current.
      const current = at('ev_current', '/SetCurrent');
      if (current && maxA !== null && maxA >= EV_MIN_A)
        add(current, rawIn(current.reg, words), {
          min: EV_MIN_A,
          max: maxA,
          step: 1,
          unit_label: 'A',
          ...manualOnly,
          ...welded,
        });
    }
  }

  if (list.gx.includes('system')) {
    const words = await readRegisters(
      link,
      GX_UNIT,
      'system',
      new Set([...registersFor('system', '/Relay/0/State'), ...registersFor('system', '/Relay/1/State')]),
    ).catch(() => new Map<VictronRegister, number[]>());
    const relays = [1, 2].filter((which) => regOf('system', `/Relay/${which - 1}/State`, words));
    for (const which of relays) {
      const path = `/Relay/${which - 1}/State`;
      const reg = regOf('system', path, words);
      if (reg)
        add(
          { control: 'relay', unit: GX_UNIT, service: 'system', device: `Relay ${which}`, which, path, reg },
          rawIn(reg, words),
          which === 1 ? { locked: RELAY_ONE_TEXT } : {},
        );
    }
  }

  // ESS's own settings live on the GX while ESS runs there.
  if (list.gx.includes('hub4') && list.gx.includes(SETTINGS)) {
    const words = await readRegisters(
      link,
      GX_UNIT,
      SETTINGS,
      new Set(GX_SETTINGS_PATHS.flatMap((p) => registersFor(SETTINGS, p))),
    );
    const mode = regOf(SETTINGS, P.hub4Mode, words);
    const modeRaw = mode ? rawIn(mode, words) : null;
    const external = modeRaw === 3;
    const lock = gxEssLock(modeRaw);
    const locked = lock ? { locked: lock } : {};
    const at = (control: ControlId, path: string, prefer?: VictronRegister['type']): Place | null => {
      const regs = registersFor(SETTINGS, path).filter((r) => words.has(r));
      const reg = (prefer ? regs.find((r) => r.type === prefer) : null) ?? regs[0];
      return reg ? { control, unit: GX_UNIT, service: SETTINGS, device: 'ESS', path, reg } : null;
    };
    const state = at('ess_mode', P.essState);
    if (state) {
      const raw = rawIn(state.reg, words);
      // A state Whombat can't name is left alone, like an ESS mode it doesn't know.
      const unknown = !lock && (raw === null || essWord(raw) === null);
      add(state, raw, {
        values: Object.keys(ESS_WRITE),
        ...(external ? { value: EXTERNAL } : {}),
        ...(unknown ? { locked: ESS_UNKNOWN_TEXT } : locked),
      });
    }
    const soc = at('minimum_soc', P.minSoc);
    if (soc) add(soc, rawIn(soc.reg, words), { min: 0, max: 100, step: 1, unit_label: '%', ...locked });
    // The exact register up to ±32 765 W; past it, read from the coarse one (hundreds of watts), only rounded.
    const low = registersFor(SETTINGS, P.setpoint).find((r) => r.scale === 1 && words.has(r));
    // While Dynamic ESS runs it sets the live target itself: a setpoint changed then reads back but does nothing.
    const dessAt = at('dynamic_ess', P.dess);
    const dessNow = dessAt ? rawIn(dessAt.reg, words) : null;
    const byDess = !lock && dessNow !== null && dessNow !== 0 ? { locked: DESS_TEXT } : {};
    // Another controller's live target: an unread one is asked again just before a write.
    const override = !lock && !byDess.locked ? await overrideNow(link) : undefined;
    const byOverride =
      override === null
        ? { locked: OVERRIDE_UNREAD_TEXT }
        : typeof override === 'number' && override !== 0
          ? { locked: OVERRIDE_TEXT }
          : {};
    const high = registersFor(SETTINGS, P.setpoint).find((r) => r.scale !== 1 && words.has(r));
    if (low) {
      const highRaw = high ? rawIn(high, words) : null;
      const lowRaw = rawIn(low, words);
      const highW = high && highRaw !== null ? highRaw / high.scale : null;
      const rounded = lowRaw !== null && setpointFrom(lowRaw, highW).rounded;
      add(
        {
          control: 'grid_setpoint',
          unit: GX_UNIT,
          service: SETTINGS,
          device: 'ESS',
          path: P.setpoint,
          reg: low,
          ...(high ? { high } : {}),
        },
        lowRaw,
        {
          min: -SETPOINT_EXACT,
          max: SETPOINT_EXACT,
          step: 1,
          unit_label: 'W',
          ...(rounded ? { rounded: true } : {}),
          ...locked,
          ...byOverride,
          ...byDess,
        },
        { setpointHigh: highW },
      );
    }
    const charge = at('max_charge_current', P.maxCharge);
    if (charge)
      add(charge, rawIn(charge.reg, words), {
        min: 0,
        max: 10_000,
        step: 1,
        unit_label: 'A',
        none: true,
        ...(charge.reg.scale === 1 ? {} : { locked: COARSE_TEXT }),
      });
    // An older GX has only the coarse registers, where “no limit” (−1) reads as 0: Whombat can't tell them apart there.
    for (const [control, path] of [
      ['max_discharge_power', P.maxDischarge],
      ['max_feed_in', P.maxFeedIn],
    ] as const) {
      const limit = at(control, path, 'int32');
      if (!limit) continue;
      const exact = limit.reg.scale === 1;
      add(limit, rawIn(limit.reg, words), {
        min: 0,
        max: 1_000_000,
        step: 1,
        unit_label: 'W',
        none: true,
        ...(lock ? locked : !exact ? { locked: COARSE_TEXT } : DESS_OVERRIDES.has(path) ? byDess : {}),
      });
    }
    const dc = at('feed_in_dc', P.feedDc);
    if (dc) add(dc, rawIn(dc.reg, words), { ...locked, ...byDess });
    const ac = at('feed_in_ac', P.preventAc);
    if (ac) add(ac, rawIn(ac.reg, words), locked);
    const dess = at('dynamic_ess', P.dess);
    if (dess) {
      const raw = rawIn(dess.reg, words);
      add(dess, raw, {
        values: ['off', 'auto'],
        ...(raw === 4 ? { locked: NODE_RED_TEXT } : locked),
      });
    }
  }
  return out;
}

/** Whether an EV charger on the GX is one Whombat can change: it says its maximum current (a meter reads 0 there). */
export function evChargerControlled(words: ReadonlyMap<VictronRegister, number[]>): boolean {
  const max = regOf('evcharger', '/MaxCurrent', words);
  const maxA = max ? rawIn(max, words) : null;
  return maxA !== null && maxA > 0;
}

/** Why ESS on the GX can't be changed: external control (Hub4 mode 3), or a mode Whombat doesn't know (only 1 and 2). */
function gxEssLock(hub4Mode: number | null): string | null {
  if (hub4Mode === 3) return EXTERNAL_TEXT;
  return hub4Mode === 1 || hub4Mode === 2 ? null : ESS_UNKNOWN_TEXT;
}

/** The same for a Multi RS's own ESS mode. */
function deviceEssLock(mode: number | null): string | null {
  if (mode === 3) return EXTERNAL_TEXT;
  return mode !== null && Object.values(DEVICE_ESS).includes(mode) ? null : ESS_UNKNOWN_TEXT;
}

/** Said when ESS was taken over while Whombat wrote to it. */
const TAKEN_OVER_TEXT =
  'Something else took over ESS while Whombat changed it, so Whombat can’t say the change holds. Check ESS before trying again.';

/** Said of a relay that switched back by itself straight after the change. */
export const WENT_BACK_TEXT =
  'It switched straight back by itself: something switches it on its own (a rule for temperature, tank level or an alarm, for example). Check what the relay is set to do before changing it.';

/**
 * Said of an EV charger's change through the GX. The GX's Modbus client shows the value asked for at once, before the
 * charger has taken it, also when the charger never got it (its Wi-Fi dropped, or it refused), and keeps showing it
 * for seconds after the charger stops answering: what the GX shows can't say the charger took it.
 */
export const EV_RELAYED_TEXT =
  'The GX passes it on to the EV charger and can’t say yet whether the charger took it. Look again in a moment.';

/**
 * How long a relay's change must stay before it counts; tests shorten it. A relay's function isn't readable over
 * Modbus, and one the GX switches by itself (by temperature, for example) is put back within a second; the GX takes
 * the write all the same.
 */
export const HOLD_MS = { relay: 2500 };

function holdFor(c: Pick<Control, 'path'>, settleMs: number | undefined): number {
  if (!/^\/Relay\/\d+\/State$/.test(c.path)) return 0;
  return Math.min(HOLD_MS.relay, settleMs ?? HOLD_MS.relay);
}

/**
 * An EV charger's welded contacts (and, for its current, a mode other than Manual), asked just before a write: they may
 * have changed since the listing.
 */
async function chargerLock(link: ModbusLink, unit: number, control: ControlId): Promise<string | null> {
  const values = (await readValues(link, unit, 'evcharger', ['/Status', '/Mode']).catch(
    () => ({}),
  )) as Record<string, VictronValue>;
  const status = values['/Status']?.value;
  const unsafe = chargerUnsafe(status);
  if (unsafe) return unsafe;
  if (typeof status !== 'number')
    return 'Whombat couldn’t read the EV charger’s status just now, so it left the charger alone.';
  if (control === 'ev_current' && values['/Mode']?.value !== 0) return EV_MANUAL_TEXT;
  return null;
}

/**
 * Why the generator can't be asked to start now; null only for “no error” read just then. Any error holds a start the
 * GX would run later, when the error clears: its remote start off, a fault, every DC generator switched off, and codes
 * newer than Whombat's list. One it couldn't read may be any of those.
 */
function generatorError(error: number | null): string | null {
  if (error === 0) return null;
  if (error === null) return GENERATOR_UNSAID_TEXT;
  return error === 1 ? GENERATOR_REMOTE_OFF_TEXT : GENERATOR_FAULT_TEXT;
}

/** The same, asked of the GX just before a start: only a fresh “no error” lets it through. */
async function generatorLock(link: ModbusLink, unit: number): Promise<string | null> {
  const wanted = new Set(registersFor('generator', '/Error'));
  const words = await readRegisters(link, unit, 'generator', wanted).catch(() => null);
  const error = words ? regOf('generator', '/Error', words) : null;
  return generatorError(error && words ? rawIn(error, words) : null);
}

/** The paths a device's controls read. */
function devicePaths(service: string): string[] {
  const paths: string[] = [];
  if (MODES[service]) paths.push('/Mode');
  if (service === 'inverter') paths.push('/ProductId');
  if (service === 'vebus') paths.push('/Ac/ActiveIn/CurrentLimit', '/Ac/ActiveIn/ActiveInput');
  for (const [path, which] of inputPaths(service)) {
    paths.push(path);
    if (which) paths.push(`/Ac/In/${which}/Type`);
  }
  if (service === 'multi' || service === 'acsystem')
    paths.push('/Settings/Ess/Mode', '/Settings/Ess/MinimumSocLimit');
  if (service === 'generator') paths.push('/ManualStart', '/AutoStartEnabled', '/Error');
  if (service === 'evcharger') paths.push('/StartStop', '/Mode', '/SetCurrent', '/MaxCurrent', '/Status');
  return paths.filter((p) => registersFor(service, p).length > 0);
}

function inputPaths(service: string): [string, number | undefined][] {
  switch (service) {
    case 'multi':
    case 'acsystem':
      return [
        ['/Ac/In/1/CurrentLimit', 1],
        ['/Ac/In/2/CurrentLimit', 2],
      ];
    case 'charger':
      return [['/Ac/In/CurrentLimit', undefined]];
    default:
      return [];
  }
}

/* Changing one ----------------------------------------------------------------------------------- */

export interface ControlTarget {
  control: ControlId;
  /** The device's unit id; absent: the only one with this control. */
  unit?: number;
  service?: string;
  /** The AC input or relay (1, 2). */
  which?: number;
}

/** The one control a call means, or why not in words the agent can act on. */
export function findControl(controls: readonly Control[], target: ControlTarget): Control {
  const named = controls.filter((c) => c.control === target.control);
  if (named.length === 0)
    throw new ConnectionArgumentError(`This system has no ${target.control.replace(/_/g, ' ')} to change.`);
  const hits = named.filter(
    (c) =>
      (target.unit === undefined || c.unit === target.unit) &&
      (target.service === undefined || c.service === target.service) &&
      (target.which === undefined || c.which === target.which),
  );
  const only = hits.length === 1 ? (hits[0] as Control) : null;
  if (only?.control === 'input_limit' && only.service === 'vebus' && only.which && target.which === undefined)
    throw new ConnectionArgumentError(
      `Say which input: the inverter/charger uses AC input ${only.which} now, and its limit is that input’s (pass which: ${only.which}).`,
    );
  if (only) return only;
  const vebus = named.find(
    (c) => c.service === 'vebus' && (target.unit === undefined || c.unit === target.unit),
  );
  if (target.control === 'input_limit' && target.which !== undefined && vebus)
    throw new VictronError(
      'refused',
      vebus.which
        ? `The inverter/charger uses AC input ${vebus.which} now, not input ${target.which}, so Whombat left the limit alone.`
        : NO_INPUT_TEXT,
    );
  if (hits.length === 0)
    throw new ConnectionArgumentError(
      `No ${target.control.replace(/_/g, ' ')} there. It is on: ${named.map(where).join('; ')}.`,
    );
  throw new ConnectionArgumentError(
    `Say which: ${hits.map(where).join('; ')} (pass unit${hits.some((h) => h.which) ? ' and which' : ''}).`,
  );
}

function where(c: Control): string {
  return `${c.device} (unit ${c.unit}, ${c.service}${c.which ? `, ${c.service === 'system' ? 'relay' : 'input'} ${c.which}` : ''})`;
}

/**
 * A switch's value from what a call or a person passed (true, "on", 1), or null when it isn't one. “Open” and “closed”
 * aren't taken: a relay's on is its contacts closed only when it is set normally open.
 */
export function boolValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  const v = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (v === 'on' || v === 'true' || v === 1 || v === 'start' || v === 'yes') return true;
  if (v === 'off' || v === 'false' || v === 0 || v === 'stop' || v === 'no') return false;
  return null;
}

/** A coded control's word from what a call passed: “Charger only” → charger_only. */
export function controlWord(value: unknown): unknown {
  return typeof value === 'string'
    ? value
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
    : value;
}

function asBool(value: unknown): boolean {
  const b = boolValue(value);
  if (b === null) throw new ConnectionArgumentError('value: true or false.');
  return b;
}

function asNumber(value: unknown, c: Control): number | 'none' {
  if (c.none && (controlWord(value) === 'none' || value === null || value === -1)) return 'none';
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n))
    throw new ConnectionArgumentError(
      `value: a number${c.unit_label ? ` in ${c.unit_label}` : ''}${c.none ? ', or "none"' : ''}.`,
    );
  if (c.min !== undefined && n < c.min)
    throw new ConnectionArgumentError(`value: at least ${c.min}${c.unit_label ?? ''}.`);
  if (c.max !== undefined && n > c.max)
    throw new ConnectionArgumentError(`value: at most ${c.max}${c.unit_label ?? ''}.`);
  return n;
}

/** The control's value in its own words, checked against what it takes. */
export function normalValue(c: Control, value: unknown): ControlValue {
  if (c.values) {
    const w = controlWord(value);
    const word = typeof w === 'string' ? w : '';
    if (!c.values.includes(word)) throw new ConnectionArgumentError(`value: one of ${c.values.join(', ')}.`);
    return word;
  }
  if (c.min !== undefined || c.none) return asNumber(value, c);
  return asBool(value);
}

/** The register and raw number for a value (already `normalValue`), on the register that answered. */
function rawFor(
  c: Control,
  place: Place & { high?: VictronRegister },
  value: ControlValue,
): { reg: VictronRegister; words: number[] } {
  const reg = place.reg;
  const w = (r: VictronRegister, v: number) => {
    try {
      return { reg: r, words: wordsFor(r, v) };
    } catch (err) {
      if (err instanceof VictronValueError) throw new ConnectionArgumentError(`value: ${err.message}`);
      throw err;
    }
  };
  switch (c.control) {
    case 'mode': {
      const n = place.modes?.[value as string];
      if (n === undefined) throw new ConnectionArgumentError(`value: one of ${c.values?.join(', ')}.`);
      return w(reg, n);
    }
    case 'ess_mode':
      return w(
        reg,
        c.service === SETTINGS
          ? ESS_WRITE[value as keyof typeof ESS_WRITE]
          : (DEVICE_ESS[value as string] as number),
      );
    case 'grid_setpoint':
      if (Math.abs(value as number) > SETPOINT_EXACT)
        throw new ConnectionArgumentError(
          `value: Whombat sets the grid setpoint up to ${SETPOINT_EXACT} W either way.`,
        );
      return w(reg, value as number);
    case 'max_charge_current':
    case 'max_discharge_power':
    case 'max_feed_in':
      // No limit is −1 on the GX: only a register in whole units can say it.
      if (value !== 'none') return w(reg, value as number);
      if (reg.scale !== 1)
        throw new ConnectionArgumentError('value: this GX can’t remove that limit over Modbus.');
      return w(reg, -1);
    case 'feed_in_ac':
      return w(reg, value ? 0 : 1);
    case 'dynamic_ess':
      return w(reg, value === 'auto' ? 1 : 0);
    case 'ev_mode':
      return w(reg, value === 'auto' ? 1 : value === 'scheduled' ? 2 : 0);
    case 'input_limit':
    case 'minimum_soc':
    case 'ev_current':
      return w(reg, value as number);
    default:
      return w(reg, value ? 1 : 0);
  }
}

export interface ControlChange {
  control: Control;
  /** What it was, in the control's words. */
  before: ControlValue | null;
  /** What was asked. */
  value: ControlValue;
  /** What the GX shows now. */
  after: ControlValue | null;
  /** The GX shows the change. */
  taken: boolean;
  /** Both before and after are exact: a grid setpoint past what its exact register holds is only known rounded. */
  exact: boolean;
  /** It was already so: nothing was written (`leaveIfSame`). */
  unchanged?: boolean;
  /** The GX shows it but passes it on to the device, which may not have it (an EV charger): asked, not done. */
  relayed?: true;
  /** What the system does now that the change doesn't reach yet (a scheduled charge from the grid). */
  note?: string;
}

/**
 * A change the person confirms before it is made: switching an inverter off, to charger only or to standby cuts power,
 * and so can inverter only for a load bigger than the inverter and Eco for a small one; a relay switches whatever is
 * wired to it; a generator starts, turning its autostart on may start it at once and turning it off may end a run the
 * GX started for a low battery; a VE.Bus input limit can reach both of a Quattro's inputs.
 */
export function asksFirst(c: Pick<Control, 'control' | 'service'>, v: unknown): boolean {
  return (
    (c.control === 'mode' &&
      (v === 'off' || v === 'charger_only' || v === 'inverter_only' || v === 'standby' || v === 'eco')) ||
    c.control === 'relay' ||
    (c.control === 'generator' && v === true) ||
    c.control === 'generator_autostart' ||
    (c.control === 'input_limit' && c.service === 'vebus') ||
    // DC feed-in on takes the solar chargers out of DVCC's charge current limit.
    (c.control === 'feed_in_dc' && v === true)
  );
}

/**
 * Whether a change may get a one-tap Undo to `before`. Not when putting it back asks first (`asksFirst`): one tap would
 * cut power, switch a relay, start a generator, reach both of a Quattro's inputs or take the solar chargers out of
 * DVCC's limit (DC feed-in on) without the warning; the person
 * changes it back through the control, which asks. Nor for any AC input limit: the supply may have changed since (a
 * weaker shore hook-up), and a limit put back above what it takes trips its breaker. Nor for a manual generator run
 * either way: putting a stopped run back would start it again without its timer (ending a run clears it, and Whombat
 * can't set it back); stopping a started one could end a later run someone asked for on the GX, which shows the same.
 */
export function undoOffered(c: Pick<Control, 'control' | 'service'>, before: unknown): boolean {
  return c.control !== 'generator' && c.control !== 'input_limit' && !asksFirst(c, before);
}

/**
 * Why a call for a device's own control (its mode, its AC input limit) can't run as given, or null: it names the device
 * by unit and service, never leaves it to a guess. Several kinds of device have a mode, and one of them the GX no longer
 * sees would leave another kind as the only one: switching that off by mistake can cut power just as well.
 */
export function deviceUnnamed(target: {
  control?: unknown;
  unit?: unknown;
  service?: unknown;
  value?: unknown;
}): string | null {
  if (target.control !== 'mode' && target.control !== 'input_limit') return null;
  if (!(typeof target.unit === 'number' && typeof target.service === 'string' && target.service))
    return `Say which device: ${target.control === 'mode' ? 'a mode' : 'an input limit'} is changed only with the device’s unit and service, as victron_controls lists them.`;
  // An AC input limit is said in tenths of an amp: anything finer would be written rounded, a tiny one as 0 A, which
  // a VE.Bus inverter/charger takes as passthrough. Refused before anyone is asked.
  const n = typeof target.value === 'string' ? Number(target.value.trim()) : target.value;
  if (target.control === 'input_limit' && typeof n === 'number' && Number.isFinite(n)) {
    const tenths = n * 10;
    if (Math.abs(tenths - Math.round(tenths)) > 1e-9)
      return 'An AC input limit is set in steps of 0.1 A: pass a value such as 16 or 16.5.';
  }
  return null;
}

/** Called just before a write is sent, after every check: what the change needs to know of the hardware then. */
export type BeforeWrite = (where: { unit: number; service: string }) => Promise<void>;

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-6);
}

/**
 * Sets one control: checks the value, that the control isn't locked, and (`expect`, from Undo and Put it back) that it
 * still has the value it is put back from; then writes and reads it back.
 */
export async function setControl(
  link: ModbusLink,
  list: GxDevices,
  target: ControlTarget,
  rawValue: unknown,
  {
    expect,
    settleMs,
    beforeWrite,
    leaveIfSame = false,
  }: {
    expect?: unknown;
    settleMs?: number;
    beforeWrite?: BeforeWrite;
    /** Already so (read exactly): write nothing and say so (`unchanged`). */
    leaveIfSame?: boolean;
  } = {},
): Promise<ControlChange> {
  const unnamed = deviceUnnamed(target);
  if (unnamed) throw new ConnectionArgumentError(unnamed);
  const controls = await listControls(link, list);
  const c = findControl(controls, target);
  // A call that names no device acts on the only one of its kind, and only while the list holds no other: one missing
  // now (or without this control) may be the one the call was asked about.
  const others =
    target.unit === undefined ? list.devices.filter((d) => d.service === c.service && d.unit !== c.unit) : [];
  if (others.length > 0)
    throw new ConnectionArgumentError(
      `Say which: ${where(c)}; ${others.map((d) => `${d.name} (unit ${d.unit}, ${d.service})`).join('; ')} (pass unit).`,
    );
  if (c.locked) throw new VictronError('refused', c.locked);
  const value = normalValue(c, rawValue);
  const listed = PLACES.get(c);
  if (!listed?.reg.writable) throw new VictronError('refused', 'The GX doesn’t take that change.');
  const write = rawFor(c, listed, value);
  const place: Place = { ...listed, reg: write.reg };
  const read = (words: readonly number[]) => {
    const raw = rawOf(write.reg, words);
    return typeof raw === 'number' ? raw : null;
  };
  const shows = (words: readonly number[]) => valueFrom(place, read(words));
  // The hardware is named first, then its value is read again: what the change starts from (and an Undo goes back
  // to) is the value of the device that takes the write, read between the two looks at the hardware.
  await beforeWrite?.({ unit: c.unit, service: c.service });
  // The device at that unit is still the one listed there (by its name on the page and the assistant).
  await sameAsListed(link, list, c.unit, c.service);
  // The input limit register follows the input in use: the input is asked on both sides of reading it, so the value
  // is that input's, and a switch since the controls were read doesn't move the change to the other input.
  const inputLimit = c.control === 'input_limit' && c.service === 'vebus';
  const sameInput = async () => {
    const now = await activeInput(link, c.unit);
    if (now !== c.which)
      throw new VictronError(
        'refused',
        now
          ? `The inverter/charger switched to AC input ${now} just now, so Whombat left the limit alone.`
          : NO_INPUT_TEXT,
      );
  };
  if (inputLimit) await sameInput();
  const shown = await shownNow(link, listed);
  if (inputLimit) await sameInput();
  // A value the GX only says rounded can't show it is still what a change left: it is never put back from.
  // ESS in a BatteryLife state Whombat can't name now (read fresh, not from the listing) is left alone.
  if (c.control === 'ess_mode' && shown.value === null) throw new VictronError('refused', ESS_UNKNOWN_TEXT);
  if (expect !== undefined && shown.rounded)
    throw new VictronError(
      'refused',
      'The GX shows this setpoint only rounded now, so Whombat can’t tell it wasn’t changed since and left it.',
    );
  if (expect !== undefined && !sameValue(shown.value, normalValue(c, expect)))
    throw new VictronError(
      'refused',
      `It was changed since: it is ${lowerFirst(controlValueWords(c, shown.value))} now, so Whombat left it.`,
    );
  // ESS may have gone to external control or Node-RED, and the generator may have reported a fault, since the controls
  // were read:
  // asked again just before the write.
  const lockNow =
    (await writeLock(link, c.unit, c.service, c.path)) ??
    (c.control === 'generator' && value === true ? await generatorLock(link, c.unit) : null) ??
    (c.service === 'evcharger' ? await chargerLock(link, c.unit, c.control) : null);
  if (lockNow) throw new VictronError('refused', lockNow);
  // Already so, read exactly in this session: nothing is written.
  // The GX's copy of an EV charger's setting can be one the charger never took: never “already so” from it.
  // An ESS mode is never written again on any path: writing it restarts BatteryLife's state, which ends a recharge
  // to the minimum charge under way (a battery at 18% of a 20% minimum stops charging from the grid).
  // An `expect` was checked above: an ESS mode asked with one is left alone just the same.
  if (
    ((leaveIfSame && expect === undefined) || c.control === 'ess_mode') &&
    c.service !== 'evcharger' &&
    !shown.rounded &&
    sameValue(shown.value, value)
  )
    return {
      control: c,
      before: shown.value,
      value,
      after: shown.value,
      taken: true,
      exact: true,
      unchanged: true,
    };
  // The register written may already read as asked: then a read-back after a lost answer can't say the write arrived.
  const written = shown.words.get(write.reg);
  const readsAsAsked = written !== undefined && sameValue(shows(written), value);
  const check = await writeAndCheck(link, c.unit, write.reg.address, write.words, {
    taken: (now) => sameValue(shows(now), value),
    lostReadBack: !readsAsAsked,
    holdMs: holdFor(c, settleMs),
    ...(settleMs !== undefined ? { settleMs } : {}),
  });
  if (check.wentBack) throw new VictronError('refused', WENT_BACK_TEXT);
  // An older GX wraps a setpoint past what the exact register holds round onto it, so another controller's larger one
  // can read as the one asked for: the coarse register must agree before it counts.
  let taken = check.taken;
  if (taken && c.control === 'grid_setpoint') {
    const both = await shownNow(link, listed).catch(() => null);
    taken = both !== null && !both.rounded && sameValue(both.value, value);
  }
  // Switched while it was written, the limit may be on either input.
  if (inputLimit && (await activeInput(link, c.unit).catch(() => undefined)) !== c.which)
    throw new ConnectionOutcomeUnknownError(
      'The inverter/charger switched AC input while Whombat changed the limit, so it can’t say which input took it. Check both limits before trying again.',
    );
  // Taken over while it was written (external control, Node-RED): the change may not hold.
  if (taken && (await writeLock(link, c.unit, c.service, c.path)))
    throw new ConnectionOutcomeUnknownError(TAKEN_OVER_TEXT);
  const after = check.now ? shows(check.now) : null;
  // A setpoint the GX said only rounded before can't be put back from.
  const exact = !shown.rounded;
  // An EV charger's change shows on the GX before the charger has it: asked, never said as done.
  if (taken && c.service === 'evcharger')
    return { control: c, before: shown.value, value, after, taken: false, relayed: true, exact };
  // Saved, but the system may use the grid by itself just now: said with the change, not as if it held already.
  const grid =
    taken && (c.control === 'grid_setpoint' || c.control === 'max_discharge_power')
      ? await gridStateNote(link)
      : undefined;
  // The limit holds only while the grid is there: said with the change, so nobody counts on it in a power cut.
  const limitNote = taken && value !== 'none' ? LIMIT_NOTES[c.control] : undefined;
  // The power-cut caveat first: the page's answer is short, and it is the one someone could rely on wrongly.
  const note = [limitNote, grid].filter(Boolean).join(' ') || undefined;
  return { control: c, before: shown.value, value, after, taken, exact, ...(note ? { note } : {}) };
}

/** What a saved limit doesn't do, said with it: DVCC's beside exported solar, the inverter's in a power cut, feed-in's as a target. */
const LIMIT_NOTES: Readonly<Partial<Record<ControlId, string>>> = {
  max_charge_current: DVCC_NOTE,
  max_discharge_power: INVERTER_LIMIT_NOTE,
  max_feed_in: FEED_IN_NOTE,
};

/** Why the grid is in use whatever the setpoint says just now (a scheduled charge), or undefined. */
async function gridStateNote(link: ModbusLink): Promise<string | undefined> {
  const values = await readValues(link, GX_UNIT, 'system', ['/SystemState/State']).catch(() => null);
  const state = values?.['/SystemState/State']?.value;
  return typeof state === 'number' ? GRID_STATE_NOTES[state] : undefined;
}

/** The AC input a VE.Bus system uses now (1 or 2), or undefined. */
async function activeInput(link: ModbusLink, unit: number): Promise<number | undefined> {
  const active = (await readValues(link, unit, 'vebus', ['/Ac/ActiveIn/ActiveInput']))[
    '/Ac/ActiveIn/ActiveInput'
  ];
  return active?.value === 0 || active?.value === 1 ? active.value + 1 : undefined;
}

/** A control's value as its registers show it now, and whether the GX only says it rounded. */
async function shownNow(
  link: ModbusLink,
  place: Place & { high?: VictronRegister },
): Promise<{ value: ControlValue | null; rounded: boolean; words: ReadonlyMap<VictronRegister, number[]> }> {
  const words = await readRegisters(
    link,
    place.unit,
    place.service,
    new Set([place.reg, ...(place.high ? [place.high] : [])]),
  );
  const raw = rawIn(place.reg, words);
  if (place.control !== 'grid_setpoint') return { value: valueFrom(place, raw), rounded: false, words };
  const high = place.high ? rawIn(place.high, words) : null;
  const setpointHigh = place.high && high !== null ? high / place.high.scale : null;
  return {
    value: valueFrom(place, raw, { setpointHigh }),
    rounded: raw !== null && setpointFrom(raw, setpointHigh).rounded,
    words,
  };
}

/** A number setting at unit 100, read now; null when the GX didn't say. */
async function settingNow(link: ModbusLink, path: string): Promise<number | null> {
  const v = (
    (await readValues(link, GX_UNIT, SETTINGS, [path]).catch(() => ({}))) as Record<string, VictronValue>
  )[path];
  return typeof v?.value === 'number' ? v.value : null;
}

/**
 * Why an ESS setting can't be written on this system now, asked of the GX in the write's own session, or null: external
 * control, an ESS mode Whombat doesn't know, Node-RED's Dynamic ESS.
 */
async function writeLock(
  link: ModbusLink,
  unit: number,
  service: string,
  path: string,
): Promise<string | null> {
  if (service === SETTINGS && /^\/Settings\/(CGwacs|DynamicEss)\//.test(path)) {
    const lock = gxEssLock(await settingNow(link, P.hub4Mode));
    if (lock) return lock;
    // Dynamic ESS overrides these itself while it runs. A GX without it has no such register (exception 2); one that
    // doesn't answer may have it on.
    if (DESS_OVERRIDES.has(path)) {
      const dess = await readValues(link, GX_UNIT, SETTINGS, [P.dess]).catch(() => null);
      if (dess === null) return DESS_UNREAD_TEXT;
      const mode = dess[P.dess];
      if (mode && mode.value !== 0) return DESS_TEXT;
    }
    // Another controller's live target makes the saved setpoint do nothing.
    if (path === P.setpoint) {
      const override = await overrideNow(link);
      if (override === null) return OVERRIDE_UNREAD_TEXT;
      if (override !== undefined && override !== 0) return OVERRIDE_TEXT;
    }
    if (path.startsWith('/Settings/DynamicEss/')) {
      const dess = await settingNow(link, P.dess);
      if (dess === 4) return NODE_RED_TEXT;
      if (dess === null)
        return 'Whombat couldn’t read whether Node-RED runs Dynamic ESS just now, so it leaves Dynamic ESS alone.';
    }
  }
  if ((service === 'multi' || service === 'acsystem') && path.startsWith('/Settings/Ess/')) {
    const values = await readValues(link, unit, service, ['/Settings/Ess/Mode']).catch(() => ({}));
    const mode = (values as Record<string, VictronValue>)['/Settings/Ess/Mode']?.value;
    return deviceEssLock(typeof mode === 'number' ? mode : null);
  }
  return null;
}
