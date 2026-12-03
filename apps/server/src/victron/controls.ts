/**
 * What can be changed on a Victron system through its GX (docs/decisions/victron.md): typed controls with their own
 * words and limits, and any other register the GX lets Modbus write, minus the ones Whombat never writes. Every write is
 * read back; a value that hasn't shown yet is said as such, never as done.
 *
 * Whombat never takes the system over: the setpoints and switches that Victron's “external control” (ESS mode 3) uses
 * stay untouched, a system under external control keeps its ESS settings, and nothing writes the GX's resets,
 * restores or schedules.
 */
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../connections/request';
import { GX_UNIT, victronKind } from './devices';
import { rawOf, registersFor, type VictronRegister, VictronValueError, wordsFor } from './map';
import { readRegisters, readValues, type VictronValue, valueOfWords } from './read';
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
  c: Pick<Control, 'control' | 'unit_label'>,
  v: ControlValue | null,
): string {
  if (v === null) return 'Not known';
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
    case 'ev_charging':
      return v ? 'On' : 'Stopped';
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
    case 'grid_setpoint': {
      // The exact register says up to ±32 765 W; at its ends the GX clips the value, and its coarse twin says it to the
      // nearest 100 W.
      const high = extra.setpointHigh;
      return high == null || Math.abs(scaled) <= SETPOINT_EXACT ? scaled : high;
    }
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
    if (d.service === 'evcharger') {
      const max = regOf(d.service, '/MaxCurrent', words);
      const maxA = max ? rawIn(max, words) : null;
      // Welded contacts may not open: nothing on that charger is changed, and each of its tiles says why.
      const status = regOf(d.service, '/Status', words);
      const welded = status && rawIn(status, words) === EVCS_WELDED ? { locked: WELDED_TEXT } : {};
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
    const high = registersFor(SETTINGS, P.setpoint).find((r) => r.scale !== 1 && words.has(r));
    if (low) {
      const highRaw = high ? rawIn(high, words) : null;
      const lowRaw = rawIn(low, words);
      const rounded = lowRaw !== null && Math.abs(lowRaw) > SETPOINT_EXACT;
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
        },
        { setpointHigh: high && highRaw !== null ? highRaw / high.scale : null },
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
        ...(lock ? locked : exact ? {} : { locked: COARSE_TEXT }),
      });
    }
    const dc = at('feed_in_dc', P.feedDc);
    if (dc) add(dc, rawIn(dc.reg, words), locked);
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
 * How long a relay's change must stay before it counts. A relay's function isn't readable over Modbus, and one the GX
 * switches by itself (by temperature, for example) is put back within a second; the GX takes the write all the same.
 */
const RELAY_HOLD_MS = 2500;

const holdFor = (path: string, settleMs: number | undefined) =>
  /^\/Relay\/\d+\/State$/.test(path) ? Math.min(RELAY_HOLD_MS, settleMs ?? RELAY_HOLD_MS) : 0;

/**
 * An EV charger's welded contacts (and, for its current, a mode other than Manual), asked just before a write: they may
 * have changed since the listing.
 */
async function chargerLock(link: ModbusLink, unit: number, control: ControlId): Promise<string | null> {
  const values = (await readValues(link, unit, 'evcharger', ['/Status', '/Mode']).catch(
    () => ({}),
  )) as Record<string, VictronValue>;
  const status = values['/Status']?.value;
  if (status === EVCS_WELDED) return WELDED_TEXT;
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
}

/**
 * A manual generator run gets no Undo either way. Putting a stopped run back would start it again without its timer
 * (ending a run clears it, and Whombat can't set it back); stopping a started one could end a later run someone asked
 * for on the GX, which shows the same. The generator control starts and stops it.
 */
export function generatorRun(c: Pick<Control, 'control'>): boolean {
  return c.control === 'generator';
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
  if (leaveIfSame && expect === undefined && !shown.rounded && sameValue(shown.value, value))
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
    holdMs: holdFor(c.path, settleMs),
    ...(settleMs !== undefined ? { settleMs } : {}),
  });
  if (check.wentBack) throw new VictronError('refused', WENT_BACK_TEXT);
  // Switched while it was written, the limit may be on either input.
  if (inputLimit && (await activeInput(link, c.unit).catch(() => undefined)) !== c.which)
    throw new ConnectionOutcomeUnknownError(
      'The inverter/charger switched AC input while Whombat changed the limit, so it can’t say which input took it. Check both limits before trying again.',
    );
  // Taken over while it was written (external control, Node-RED): the change may not hold.
  if (check.taken && (await writeLock(link, c.unit, c.service, c.path)))
    throw new ConnectionOutcomeUnknownError(TAKEN_OVER_TEXT);
  const after = check.now ? shows(check.now) : null;
  // A setpoint the GX said only rounded before can't be put back from.
  const exact = !shown.rounded;
  return { control: c, before: shown.value, value, after, taken: check.taken, exact };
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
  return {
    value: valueFrom(place, raw, {
      setpointHigh: place.high && high !== null ? high / place.high.scale : null,
    }),
    rounded: raw !== null && Math.abs(raw) > SETPOINT_EXACT,
    words,
  };
}

/* Any other register ---------------------------------------------------------------------------- */

/** Registers Whombat never writes: external control, resets, restores, schedules. */
const NEVER: readonly { service: string; path: RegExp; why: string }[] = [
  // A battery monitor's relay may start a generator or cut a load, and Modbus doesn't say which.
  {
    service: 'battery',
    path: /^\/Relay\/\d+\/State$/,
    why: 'a battery monitor’s relay may start a generator or cut a load, and Whombat can’t see which',
  },
  { service: 'vebus', path: /^\/Hub4\//, why: 'it belongs to external control (ESS mode 3)' },
  { service: 'vebus', path: /^\/MicroGrid\//, why: 'it belongs to external control' },
  { service: 'vebus', path: /^\/(SystemReset|RedetectSystem)$/, why: 'it resets the inverter/charger' },
  { service: 'vebus', path: /^\/Soc$/, why: 'it overwrites the battery’s state of charge' },
  {
    service: 'vebus',
    path: /^\/Settings\/InverterOutputVoltage$/,
    why: 'it changes the voltage your appliances get',
  },
  {
    service: 'vebus',
    path: /^\/(PvInverter\/Disable|Ac\/Control\/RemoteGeneratorSelected)$/,
    why: 'it belongs to external control',
  },
  {
    service: 'multi',
    path: /^\/Ess\/(AcPowerSetpoint|DisableFeedIn|DisableCharge)$/,
    why: 'it belongs to external control',
  },
  {
    service: 'acsystem',
    path: /^\/Ess\/(AcPowerSetpoint|DisableFeedIn)$/,
    why: 'it belongs to external control',
  },
  {
    service: 'pvinverter',
    path: /^\/Ac\/(Power|MaxPower|PowerLimit)$/,
    why: 'it belongs to external control',
  },
  { service: 'hub4', path: /.*/, why: 'it belongs to external control' },
  // How the inverter/charger takes over and helps a weak supply: wrong, it trips a breaker or the power goes.
  {
    service: 'vebus',
    path: /^\/Settings\/(AssistCurrentBoostFactor|PowerAssistEnabled|UpsFunction|WeakAcInput)$/,
    why: 'it changes how the inverter/charger helps or takes over from the grid or generator, which can trip a breaker or cut the power',
  },
  // ESS's own setup and the limits Whombat's controls set (they say what they do and read back what they did).
  {
    service: 'settings',
    path: /^\/Settings\/CGwacs\/(MaxChargePercentage|MaxDischargePercentage|AcExportLimit|AcInputLimit|RunWithoutGridMeter)$/,
    why: 'it changes how ESS is set up or limits what the system draws and gives, which the GX’s own setup or Whombat’s controls do',
  },
  {
    service: 'settings',
    path: /^\/Settings\/SystemSetup\/MaxChargeVoltage$/,
    why: 'a wrong charge voltage can damage the battery',
  },
  // The tank pump runs on relay 1 from these: a new start level can start it at once.
  { service: 'settings', path: /^\/Settings\/Pump0\//, why: 'it runs the tank pump' },
  {
    service: 'settings',
    path: /^\/Settings\/SystemSetup\/SystemName$/,
    why: 'a name is the GX’s own to set',
  },
  // What an AC input is (grid, generator, shore) is the GX's setup: changed mid-run, the GX can leave the generator's
  // input ignored after its cool-down.
  {
    service: 'settings',
    path: /^\/Settings\/SystemSetup\/AcInput[12]$/,
    why: 'it changes what an AC input is, which belongs to the GX’s own setup',
  },
  // Switches every PV inverter off: what external control does to stop feeding in.
  {
    service: 'system',
    path: /^\/Pv\/Disable$/,
    why: 'it switches the solar inverters off for external control',
  },
  {
    service: 'acsystem',
    path: /^\/Pv\/Disable$/,
    why: 'it switches the solar inverters off for external control',
  },
  {
    service: 'settings',
    path: /^\/Settings\/DynamicEss\/Schedule\//,
    why: 'Dynamic ESS writes its own schedule',
  },
  { service: 'platform', path: /.*/, why: 'it restores the inverter/charger’s settings' },
  { service: 'generator', path: /^\/ServiceCounterReset$/, why: 'it clears the generator’s service counter' },
  // Starting a connected generator goes round its start/stop and its run conditions: the generator control does it.
  {
    service: 'genset',
    path: /^\/Start$/,
    why: 'it starts and stops the generator directly: use the generator control',
  },
  {
    service: 'dcgenset',
    path: /^\/Start$/,
    why: 'it starts and stops the generator directly: use the generator control',
  },
  {
    service: 'evcharger',
    path: /^\/(MaxCurrent|Position)$/,
    why: 'it is how the charger was installed (its wiring’s limit, where it is connected)',
  },
  { service: 'evcharger', path: /^\/Current$/, why: 'it is what the charger measures' },
];

/** Values Whombat never writes to a register it otherwise may. */
const NEVER_VALUE: readonly { service: string; path: string; value: number; why: string }[] = [
  { service: 'settings', path: P.hub4Mode, value: 3, why: 'it hands ESS to external control' },
  { service: 'multi', path: '/Settings/Ess/Mode', value: 3, why: 'it hands ESS to external control' },
  { service: 'acsystem', path: '/Settings/Ess/Mode', value: 3, why: 'it hands ESS to external control' },
  { service: 'settings', path: P.dess, value: 4, why: 'it hands Dynamic ESS to Node-RED' },
];

/**
 * The typed control a register belongs to, or null: a raw write there goes through that control instead, which checks
 * what the system allows now (the input in use, the charger's maximum, relay 1, ESS's mode).
 */
export function typedControlOf(service: string, path: string): ControlId | null {
  if (path === '/Mode' && MODES[service]) return 'mode';
  if (service === 'vebus' && path === '/Ac/ActiveIn/CurrentLimit') return 'input_limit';
  if (inputPaths(service).some(([p]) => p === path)) return 'input_limit';
  if (service === 'multi' || service === 'acsystem') {
    if (path === '/Settings/Ess/Mode') return 'ess_mode';
    if (path === '/Settings/Ess/MinimumSocLimit') return 'minimum_soc';
  }
  if (service === 'generator' && path === '/ManualStart') return 'generator';
  if (service === 'generator' && path === '/AutoStartEnabled') return 'generator_autostart';
  if (service === 'evcharger') {
    if (path === '/StartStop') return 'ev_charging';
    if (path === '/Mode') return 'ev_mode';
    if (path === '/SetCurrent') return 'ev_current';
  }
  if (service === 'system' && /^\/Relay\/[01]\/State$/.test(path)) return 'relay';
  if (service === SETTINGS) {
    const typed: Readonly<Record<string, ControlId>> = {
      [P.essState]: 'ess_mode',
      [P.minSoc]: 'minimum_soc',
      [P.setpoint]: 'grid_setpoint',
      [P.maxCharge]: 'max_charge_current',
      [P.maxDischarge]: 'max_discharge_power',
      [P.maxFeedIn]: 'max_feed_in',
      [P.feedDc]: 'feed_in_dc',
      [P.preventAc]: 'feed_in_ac',
      [P.dess]: 'dynamic_ess',
    };
    return Object.hasOwn(typed, path) ? (typed[path] as ControlId) : null;
  }
  return null;
}

/** Why Whombat never writes this register (or this value to it), or null. */
export function neverWrites(service: string, path: string, raw?: number): string | null {
  const rule = NEVER.find((r) => r.service === service && r.path.test(path));
  if (rule) return `Whombat doesn’t change ${path}: ${rule.why}.`;
  const value = NEVER_VALUE.find((r) => r.service === service && r.path === path && r.value === raw);
  return value ? `Whombat doesn’t set ${path} to ${raw}: ${value.why}.` : null;
}

export interface RegisterChange {
  unit: number;
  service: string;
  path: string;
  before: VictronValue | null;
  after: VictronValue | null;
  taken: boolean;
  /** The value before is one Whombat may write back. */
  undoable: boolean;
}

/** A coded register's number from its words (“Off”) or the number itself. */
function codedNumber(reg: VictronRegister, value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const n = Number(value);
    if (value.trim() !== '' && Number.isFinite(n)) return n;
    const hit = reg.choices?.find((c) => c.label.toLowerCase() === value.trim().toLowerCase());
    if (hit) return hit.value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  throw new ConnectionArgumentError(
    reg.choices
      ? `value: one of ${reg.choices.map((c) => `${c.value} (${c.label})`).join(', ')}.`
      : 'value: a number.',
  );
}

/** A number setting at unit 100, read now; null when the GX didn't say. */
async function settingNow(link: ModbusLink, path: string): Promise<number | null> {
  const v = (
    (await readValues(link, GX_UNIT, SETTINGS, [path]).catch(() => ({}))) as Record<string, VictronValue>
  )[path];
  return typeof v?.value === 'number' ? v.value : null;
}

/**
 * Why a register can't be written on this system now, asked of the GX in the write's own session, or null: the same
 * locks as the typed controls (external control, an ESS mode Whombat doesn't know, Node-RED's Dynamic ESS), so a raw
 * write to another ESS setting never goes round them.
 */
async function writeLock(
  link: ModbusLink,
  unit: number,
  service: string,
  path: string,
): Promise<string | null> {
  // Hub4 mode itself is what a person changes to leave external control or switch phase compensation.
  if (service === SETTINGS && /^\/Settings\/(CGwacs|DynamicEss)\//.test(path) && path !== P.hub4Mode) {
    const lock = gxEssLock(await settingNow(link, P.hub4Mode));
    if (lock) return lock;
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

/**
 * Writes any register the GX lets Modbus write, by device and path, in the register's own unit (`16` for 16 A). Refuses
 * Whombat's never list, strings, a device the GX doesn't have, and (`expect`) a value changed since.
 */
export async function writeRegister(
  link: ModbusLink,
  list: GxDevices,
  args: { unit: number; service: string; path: string; value: unknown; expect?: unknown },
  { settleMs, beforeWrite }: { settleMs?: number; beforeWrite?: BeforeWrite } = {},
): Promise<RegisterChange> {
  const { unit, service, path } = args;
  const reg = registersFor(service, path).find((r) => r.writable);
  if (!reg) {
    if (registersFor(service, path).length)
      throw new ConnectionArgumentError(`${path} of ${service} can only be read.`);
    throw new ConnectionArgumentError(`${service} has no ${path}. victron_registers lists its paths.`);
  }
  if (reg.type === 'string') throw new ConnectionArgumentError('Whombat doesn’t write names or other text.');
  const typed = typedControlOf(service, path);
  if (typed)
    throw new ConnectionArgumentError(
      `${path} is the ${typed.replace(/_/g, ' ')} control: change it with victron_set, which checks what the system allows now.`,
    );
  const isGx = victronKind(service).gxOnly === true;
  if (isGx ? unit !== GX_UNIT : !list.devices.some((d) => d.unit === unit && d.service === service))
    throw new ConnectionArgumentError(
      isGx
        ? `${service} is the GX's own: unit ${GX_UNIT}.`
        : `There is no ${service} at unit ${unit}. victron_overview lists the devices.`,
    );
  const number = reg.choices
    ? codedNumber(reg, args.value)
    : codedNumber({ ...reg, choices: null }, args.value);
  const raw = Math.round(number * reg.scale);
  const never = neverWrites(service, path, raw);
  if (never) throw new VictronError('refused', never);
  if (reg.choices && !reg.choices.some((c) => c.value === number))
    throw new ConnectionArgumentError(
      `value: one of ${reg.choices.map((c) => `${c.value} (${c.label})`).join(', ')}.`,
    );
  let words: number[];
  try {
    words = wordsFor(reg, number);
  } catch (err) {
    if (err instanceof VictronValueError) throw new ConnectionArgumentError(`value: ${err.message}`);
    throw err;
  }
  // The hardware is named before its value is read: what an Undo goes back to is the device that takes the write.
  await beforeWrite?.({ unit, service });
  await sameAsListed(link, list, unit, service);
  const before = (await readValues(link, unit, service, [path]))[path] ?? null;
  if (args.expect !== undefined) {
    const expected = reg.choices
      ? codedNumber(reg, args.expect)
      : codedNumber({ ...reg, choices: null }, args.expect);
    if (!sameValue(before?.value, expected))
      throw new VictronError(
        'refused',
        `It was changed since: it is ${before?.label ?? `${String(before?.value)}${before?.unit ? ` ${before.unit}` : ''}`} now, so Whombat left it.`,
      );
  }
  // Asked just before the write, so external control or Node-RED taking over meanwhile leaves it alone.
  const lock = await writeLock(link, unit, service, path);
  if (lock) throw new VictronError('refused', lock);
  const check = await writeAndCheck(link, unit, reg.address, words, {
    // Already as asked before the write: a read-back after a lost answer can't say the write arrived.
    lostReadBack: !sameValue(before?.value, number),
    holdMs: holdFor(path, settleMs),
    ...(settleMs !== undefined ? { settleMs } : {}),
  });
  if (check.wentBack) throw new VictronError('refused', WENT_BACK_TEXT);
  if (check.taken && (await writeLock(link, unit, service, path)))
    throw new ConnectionOutcomeUnknownError(TAKEN_OVER_TEXT);
  // What the change left is the words that confirmed it, from the register written: no later read in between.
  const after = check.now ? valueOfWords(reg, check.now) : null;
  // Put back only to a value Whombat would write itself (not external control's Hub4 mode 3).
  const was = before?.value;
  const undoable =
    typeof was === 'number' &&
    neverWrites(service, path, Math.round(was * reg.scale)) === null &&
    (!reg.choices || reg.choices.some((c) => c.value === was));
  return { unit, service, path, before, after, taken: check.taken, undoable };
}
