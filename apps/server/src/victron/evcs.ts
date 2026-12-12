/**
 * A Victron EV Charging Station on its own (docs/decisions/victron.md): its own Modbus TCP server at unit 1, registers
 * 5000 on, as Victron's GX reads it (dbus-modbus-client's `ev_charger.py`). With a GX the station is one of the GX's
 * devices instead; this is for a station without one.
 *
 * Text is two characters a register with the first in the low byte, unlike the GX's. Firmware before 1.21~1 answers at
 * most 50 registers at once, so the main block is 5000–5049 and the newer values are asked one by one.
 */
import {
  decodeVictronEvcsBlock,
  decodeVictronEvcsFirmware,
  decodeVictronEvcsMode,
  decodeVictronStringLe,
  isVictronEvcsProduct,
  VICTRON_EVCS_BLOCK_LENGTH,
  VICTRON_EVCS_BLOCK_START,
  VICTRON_EVCS_FAULT_CODES,
  VICTRON_EVCS_MIN_CURRENT_A,
  VICTRON_EVCS_MODELS,
  VICTRON_EVCS_MODES,
  VICTRON_EVCS_REGISTERS,
  VICTRON_EVCS_UNIT,
  type VictronEvcsMode,
  validateVictronEvcsCurrentA,
} from '@whombat/core/devices/victron';
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../connections/request';
import { boolValue, chargerUnsafe } from './controls';
import { type ModbusLink, VictronError, writeAndCheck } from './session';

export const EVCS_UNIT = VICTRON_EVCS_UNIT;
const BASE = VICTRON_EVCS_BLOCK_START;
const BLOCK = VICTRON_EVCS_BLOCK_LENGTH;

/** Victron's product ids of the station (register 5000) and the model each is. */
export const EVCS_MODELS = VICTRON_EVCS_MODELS;

export const EVCS_STATUS: Readonly<Record<number, string>> = {
  0: 'Disconnected',
  1: 'Connected',
  2: 'Charging',
  3: 'Charged',
  4: 'Waiting for sun',
  5: 'Waiting for RFID',
  6: 'Waiting for start',
  7: 'Battery too low',
  8: 'Ground fault',
  9: 'Welded contacts',
  10: 'Control pilot shorted',
  11: 'Earth leakage',
  12: 'Undervoltage',
  13: 'Overvoltage',
  14: 'Too hot',
  21: 'Starting to charge',
  22: 'Switching to 3 phases',
  23: 'Switching to 1 phase',
  24: 'Stopping',
};

/** Statuses that are a fault at the station, not a car's or a person's choice. */
export const EVCS_FAULTS: ReadonlySet<number> = VICTRON_EVCS_FAULT_CODES;

export const EVCS_MODES = VICTRON_EVCS_MODES;
export type EvcsMode = VictronEvcsMode;

export interface EvcsReading {
  model: string | null;
  productId: number;
  serial: string;
  firmware: string;
  name: string;
  mode: EvcsMode | null;
  charging: boolean;
  status: number;
  statusText: string;
  /** W. */
  power: number;
  phases: [number, number, number];
  /** A. */
  setCurrent: number;
  maxCurrent: number;
  minCurrent: number | null;
  /** The station has a minimum current setting but didn't say it just now: its current isn't changed. */
  minUnknown?: boolean;
  current: number;
  /** s. */
  sessionTime: number;
  /** kWh. */
  sessionEnergy: number;
  sessionCost: number;
  /** kWh, ever. */
  totalEnergy: number;
  position: 'output' | 'input' | null;
  autostart: boolean;
  display: boolean | null;
}

/**
 * Victron's version register pair (`0x0001_2102` → 1.21~2). The low byte numbers a test build; 0xFF (and 0) is the
 * release itself (`0x0002_05FF` → 2.05), which also orders it after its test builds.
 */
export function evcsFirmware(hi: number, lo: number): string {
  return decodeVictronEvcsFirmware(hi, lo) ?? '0.00';
}

/** A setting's value in words for a message: “charging”, “auto”, “16 A”. */
function evcsValueWords(setting: EvcsSetting, v: unknown): string {
  if (setting === 'charging') return v ? 'charging' : 'not charging';
  if (setting === 'autostart') return v ? 'on' : 'off';
  if (setting === 'current') return `${String(v)} A`;
  return String(v);
}

/** Whether a product id is a station this connection knows. */
export function isEvcsProduct(id: number): boolean {
  return isVictronEvcsProduct(id);
}

/** Reads the station. Throws `VictronError('refused')` for a device that isn't one. */
export async function readEvcs(link: ModbusLink): Promise<EvcsReading> {
  const w = await link.read(EVCS_UNIT, BASE, BLOCK);
  const block = decodeVictronEvcsBlock(w);
  if (!block?.modelInfo)
    throw new VictronError('refused', 'That isn’t a Victron EV Charging Station Whombat knows.');
  const optional = async (address: number, supported: boolean): Promise<number | null> => {
    if (!supported) return null;
    try {
      return (await link.read(EVCS_UNIT, address, 1))[0] ?? null;
    } catch {
      return null;
    }
  };
  const display = await optional(VICTRON_EVCS_REGISTERS.display.address, block.hasDisplayRegister);
  const minCurrent = await optional(VICTRON_EVCS_REGISTERS.minCurrent.address, block.hasMinCurrentRegister);
  // Newer firmware has its own minimum: one it didn't say is unknown, not the 6 A of older firmware.
  const minUnknown = minCurrent === null && block.hasMinCurrentRegister;
  return {
    model: block.modelInfo.model,
    productId: block.productId,
    serial: block.serial,
    firmware: block.firmware,
    name: block.name,
    mode: block.mode,
    charging: block.charging,
    status: block.statusCode,
    statusText: EVCS_STATUS[block.statusCode] ?? `Status ${block.statusCode}`,
    power: block.powerW,
    phases: [block.phasesW[0], block.phasesW[1], block.phasesW[2]],
    setCurrent: block.setCurrentA,
    maxCurrent: block.maxCurrentA,
    minCurrent,
    ...(minUnknown ? { minUnknown } : {}),
    current: block.currentA,
    sessionTime: block.sessionTimeS,
    sessionEnergy: block.sessionEnergyKwh,
    sessionCost: block.sessionCost,
    totalEnergy: block.totalEnergyKwh,
    position: block.position,
    autostart: block.autostart,
    display: display === null ? null : display === 1,
  };
}

/** What the station's controls take. */
export const EVCS_SETTINGS = ['charging', 'mode', 'current', 'autostart'] as const;
export type EvcsSetting = (typeof EVCS_SETTINGS)[number];

const ADDRESS: Readonly<Record<EvcsSetting, number>> = {
  charging: VICTRON_EVCS_REGISTERS.charging.address,
  mode: VICTRON_EVCS_REGISTERS.mode.address,
  current: VICTRON_EVCS_REGISTERS.setCurrent.address,
  autostart: VICTRON_EVCS_REGISTERS.autostart.address,
};

export type EvcsValue = boolean | number | EvcsMode;

/** A setting's value now. */
export function evcsValue(r: EvcsReading, setting: EvcsSetting): EvcsValue | null {
  switch (setting) {
    case 'charging':
      return r.charging;
    case 'mode':
      return r.mode;
    case 'current':
      return r.setCurrent;
    default:
      return r.autostart;
  }
}

/** Said when a change or a press was meant for another station than the one answering now. */
export const OTHER_STATION =
  'That was meant for another charging station than the one at this address now, so Whombat left this one alone.';

/** Where the station says its state. */
const STATUS_ADDRESS = VICTRON_EVCS_REGISTERS.status.address;

/** Said of the station's current outside Manual: it sets its own there. */
export const STATION_MANUAL_TEXT =
  'The station sets its own current outside Manual mode: switch it to Manual to change the current.';

const UNSAID_TEXT = 'The charging station didn’t say its state just now, so Whombat left it alone.';

/** A setting's value from the station's word for it (null: a mode Whombat doesn't know). */
function valueOfWord(setting: EvcsSetting, word: number): EvcsValue | null {
  if (setting === 'mode') return decodeVictronEvcsMode(word);
  if (setting === 'current') return word;
  return word === 1;
}

/**
 * The setting's value as the station says it just now. Refuses unless the station says its contacts aren't welded
 * (and, for the current, that it is in Manual). Asked right before a write or an “already so” answer, since the reads
 * before it can take a few seconds and someone may change the station from its own app meanwhile.
 */
export async function stationNow(link: ModbusLink, setting: EvcsSetting): Promise<EvcsValue | null> {
  const words = await link
    .read(EVCS_UNIT, ADDRESS.mode, ADDRESS.current - ADDRESS.mode + 1)
    .catch(() => null);
  const status = words?.[STATUS_ADDRESS - ADDRESS.mode];
  const unsafe = chargerUnsafe(status);
  if (unsafe) throw new VictronError('refused', unsafe);
  if (!words || status === undefined) throw new VictronError('refused', UNSAID_TEXT);
  if (setting === 'current' && words[0] !== 0) throw new VictronError('refused', STATION_MANUAL_TEXT);
  const word =
    setting === 'autostart'
      ? (await link.read(EVCS_UNIT, ADDRESS.autostart, 1).catch(() => null))?.[0]
      : words[ADDRESS[setting] - ADDRESS.mode];
  if (word === undefined) throw new VictronError('refused', UNSAID_TEXT);
  return valueOfWord(setting, word);
}

/** A setting's value from a call, checked against the station's limits. */
export function evcsInput(r: EvcsReading, setting: EvcsSetting, value: unknown): EvcsValue {
  if (setting === 'mode') {
    const word = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!(EVCS_MODES as readonly string[]).includes(word))
      throw new ConnectionArgumentError(`value: one of ${EVCS_MODES.join(', ')}.`);
    return word as EvcsMode;
  }
  if (setting === 'current') {
    const n = typeof value === 'string' && value.trim() ? Number(value) : value;
    const min = r.minCurrent ?? VICTRON_EVCS_MIN_CURRENT_A;
    const prelim = validateVictronEvcsCurrentA(n, { minA: min, maxA: r.maxCurrent });
    if (!prelim.ok && prelim.reason === 'not_integer')
      throw new ConnectionArgumentError('value: whole amps.');
    // The current is the manual mode's: in Auto and Scheduled the station sets its own.
    if (r.mode !== 'manual') throw new VictronError('refused', STATION_MANUAL_TEXT);
    if (r.minUnknown)
      throw new VictronError(
        'refused',
        'The charging station didn’t say its lowest current just now, so Whombat left the current alone.',
      );
    if (!prelim.ok)
      throw new ConnectionArgumentError(`value: from ${prelim.minA} to ${prelim.maxA} A on this station.`);
    return prelim.amps;
  }
  const b = boolValue(value);
  if (b === null) throw new ConnectionArgumentError('value: true or false.');
  return b;
}

function wordOf(setting: EvcsSetting, value: EvcsValue): number {
  if (setting === 'mode') return EVCS_MODES.indexOf(value as EvcsMode);
  if (setting === 'current') return value as number;
  return value ? 1 : 0;
}

export interface EvcsChange {
  setting: EvcsSetting;
  /** The station's serial, as it said before the change and again after it; empty when it didn't say the same. */
  serial: string;
  before: EvcsValue | null;
  value: EvcsValue;
  after: EvcsValue | null;
  taken: boolean;
  /** The value before is one the station takes now (a current within its limits): an Undo can put it back. */
  undoable: boolean;
}

/**
 * Sets one of the station's settings and reads it back. An Undo names the value it must still have (`expect`) and the
 * station it was made on (`station`): another one at the address is left alone.
 */
export async function setEvcs(
  link: ModbusLink,
  setting: EvcsSetting,
  raw: unknown,
  { expect, station, settleMs }: { expect?: unknown; station?: string; settleMs?: number } = {},
): Promise<EvcsChange> {
  const before = await readEvcs(link);
  if (station !== undefined && station !== before.serial) throw new VictronError('refused', OTHER_STATION);
  // Welded contacts may not open, and an earth fault can make it unsafe: nothing on the station is changed until an
  // installer has looked.
  const unsafe = chargerUnsafe(before.status);
  if (unsafe) throw new VictronError('refused', unsafe);
  const value = evcsInput(before, setting, raw);
  // What it is just before the write: the station's own app may have changed it during the slower reads.
  const now = await stationNow(link, setting);
  if (
    expect !== undefined &&
    now !== evcsInput({ ...before, minCurrent: 0, maxCurrent: 0xffff, minUnknown: false }, setting, expect)
  )
    throw new VictronError(
      'refused',
      `It was changed since: it is ${evcsValueWords(setting, now)} now, so Whombat left it.`,
    );
  const word = wordOf(setting, value);
  const check = await writeAndCheck(link, EVCS_UNIT, ADDRESS[setting], [word], {
    what: 'The charging station',
    // Already as asked before the write: a read-back after a lost answer can't say the write arrived.
    lostReadBack: now !== value,
    ...(settleMs !== undefined ? { settleMs } : {}),
  });
  const afterWord = check.now?.[0];
  const after = afterWord === undefined ? null : valueOfWord(setting, afterWord);
  // Undo is bound to the station that took the change: still the same one after the read-back, or none. Another one
  // answering it means the change may have gone to either.
  const still = check.taken ? await stationSerial(link) : null;
  if (still !== null && still !== '' && still !== before.serial)
    throw new ConnectionOutcomeUnknownError(
      'Another charging station answered while Whombat made the change, so it can’t say where the change went. Check it before trying again.',
    );
  const serial = still !== null && still === before.serial ? before.serial : '';
  let undoable = now !== null;
  try {
    if (now !== null) evcsInput(before, setting, now);
  } catch {
    undoable = false;
  }
  return { setting, serial, before: now, value, after, taken: check.taken, undoable };
}

/** The station's serial, read now; null when it didn't answer. */
async function stationSerial(link: ModbusLink): Promise<string | null> {
  try {
    const words = await link.read(
      EVCS_UNIT,
      VICTRON_EVCS_REGISTERS.serial.address,
      VICTRON_EVCS_REGISTERS.serial.size,
    );
    return decodeVictronStringLe(words, 0, VICTRON_EVCS_REGISTERS.serial.size, 'latin1');
  } catch {
    return null;
  }
}
