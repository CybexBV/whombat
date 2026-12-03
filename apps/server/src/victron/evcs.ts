/**
 * A Victron EV Charging Station on its own (docs/decisions/victron.md): its own Modbus TCP server at unit 1, registers
 * 5000 on, as Victron's GX reads it (dbus-modbus-client's `ev_charger.py`). With a GX the station is one of the GX's
 * devices instead; this is for a station without one.
 *
 * Text is two characters a register with the first in the low byte, unlike the GX's. Firmware before 1.21~1 answers at
 * most 50 registers at once, so the main block is 5000–5049 and the newer values are asked one by one.
 */
import { ConnectionArgumentError, ConnectionOutcomeUnknownError } from '../connections/request';
import { boolValue, chargerUnsafe } from './controls';
import { type ModbusLink, VictronError, writeAndCheck } from './session';

export const EVCS_UNIT = 1;
const BASE = 5000;
const BLOCK = 50;

/** Victron's product ids of the station (register 5000) and the model each is. */
export const EVCS_MODELS: Readonly<Record<number, { model: string; display: boolean }>> = {
  49187: { model: 'EVCS 32A V2', display: true },
  49188: { model: 'AC22', display: false },
  49189: { model: 'AC22E', display: true },
  49190: { model: 'AC22NS', display: false },
  49191: { model: 'EVCS 32A NS V2', display: false },
};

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
export const EVCS_FAULTS: ReadonlySet<number> = new Set([8, 9, 10, 11, 12, 13, 14]);

export const EVCS_MODES = ['manual', 'auto', 'scheduled'] as const;
export type EvcsMode = (typeof EVCS_MODES)[number];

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

/** Text of `count` registers from `at`, low byte first, cut at the first NUL. */
function textLe(words: readonly number[], at: number, count: number, encoding: 'latin1' | 'utf8'): string {
  const bytes: number[] = [];
  for (const w of words.slice(at, at + count)) bytes.push(w & 0xff, w >> 8);
  const end = bytes.indexOf(0);
  return Buffer.from(end >= 0 ? bytes.slice(0, end) : bytes)
    .toString(encoding)
    .replace(/\p{C}/gu, '')
    .trim();
}

/**
 * Victron's version register pair (`0x0001_2102` → 1.21~2). The low byte numbers a test build; 0xFF (and 0) is the
 * release itself (`0x0002_05FF` → 2.05), which also orders it after its test builds.
 */
export function evcsFirmware(hi: number, lo: number): string {
  const major = hi & 0xff;
  const minor = lo >> 8;
  const beta = lo & 0xff;
  const build = beta && beta !== 0xff ? `~${beta}` : '';
  return `${major.toString(16)}.${minor.toString(16).padStart(2, '0')}${build}`;
}

const firmwareAtLeast = (hi: number, lo: number, want: number) => (hi & 0xff) * 0x10000 + lo >= want;

/** A setting's value in words for a message: “charging”, “auto”, “16 A”. */
function evcsValueWords(setting: EvcsSetting, v: unknown): string {
  if (setting === 'charging') return v ? 'charging' : 'not charging';
  if (setting === 'autostart') return v ? 'on' : 'off';
  if (setting === 'current') return `${String(v)} A`;
  return String(v);
}

/** Whether a product id is a station this connection knows. */
export function isEvcsProduct(id: number): boolean {
  return Object.hasOwn(EVCS_MODELS, id);
}

/** Reads the station. Throws `VictronError('refused')` for a device that isn't one. */
export async function readEvcs(link: ModbusLink): Promise<EvcsReading> {
  const w = await link.read(EVCS_UNIT, BASE, BLOCK);
  const at = (address: number) => w[address - BASE] ?? 0;
  const productId = at(5000);
  if (!isEvcsProduct(productId))
    throw new VictronError('refused', 'That isn’t a Victron EV Charging Station Whombat knows.');
  const known = EVCS_MODELS[productId];
  const hi = at(5007);
  const lo = at(5008);
  const optional = async (address: number, from: number): Promise<number | null> => {
    if (!firmwareAtLeast(hi, lo, from)) return null;
    try {
      return (await link.read(EVCS_UNIT, address, 1))[0] ?? null;
    } catch {
      return null;
    }
  };
  const display = known?.display ? await optional(5050, 0x12101) : null;
  const minCurrent = await optional(5062, 0x12202);
  // Newer firmware has its own minimum: one it didn't say is unknown, not the 6 A of older firmware.
  const minUnknown = minCurrent === null && firmwareAtLeast(hi, lo, 0x12202);
  const mode = at(5009);
  const status = at(STATUS_ADDRESS);
  return {
    model: known?.model ?? null,
    productId,
    serial: textLe(w, 1, 6, 'latin1'),
    firmware: evcsFirmware(hi, lo),
    name: textLe(w, 27, 22, 'utf8'),
    mode: EVCS_MODES[mode] ?? null,
    charging: at(5010) === 1,
    status,
    statusText: EVCS_STATUS[status] ?? `Status ${status}`,
    power: at(5014),
    phases: [at(5011), at(5012), at(5013)],
    setCurrent: at(5016),
    maxCurrent: at(5017),
    minCurrent,
    ...(minUnknown ? { minUnknown } : {}),
    current: at(5018) / 10,
    sessionTime: at(5019) * 0x10000 + at(5020),
    sessionEnergy: at(5021) / 100,
    sessionCost: at(5022) / 100,
    totalEnergy: (at(5023) * 0x10000 + at(5024)) / 100,
    position: at(5026) === 0 ? 'output' : at(5026) === 1 ? 'input' : null,
    autostart: at(5049) === 1,
    display: display === null ? null : display === 1,
  };
}

/** What the station's controls take. */
export const EVCS_SETTINGS = ['charging', 'mode', 'current', 'autostart'] as const;
export type EvcsSetting = (typeof EVCS_SETTINGS)[number];

const ADDRESS: Readonly<Record<EvcsSetting, number>> = {
  charging: 5010,
  mode: 5009,
  current: 5016,
  autostart: 5049,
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
const STATUS_ADDRESS = 5015;

/** Said of the station's current outside Manual: it sets its own there. */
export const STATION_MANUAL_TEXT =
  'The station sets its own current outside Manual mode: switch it to Manual to change the current.';

const UNSAID_TEXT = 'The charging station didn’t say its state just now, so Whombat left it alone.';

/** A setting's value from the station's word for it (null: a mode Whombat doesn't know). */
function valueOfWord(setting: EvcsSetting, word: number): EvcsValue | null {
  if (setting === 'mode') return EVCS_MODES[word] ?? null;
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
    if (typeof n !== 'number' || !Number.isInteger(n))
      throw new ConnectionArgumentError('value: whole amps.');
    // The current is the manual mode's: in Auto and Scheduled the station sets its own.
    if (r.mode !== 'manual') throw new VictronError('refused', STATION_MANUAL_TEXT);
    if (r.minUnknown)
      throw new VictronError(
        'refused',
        'The charging station didn’t say its lowest current just now, so Whombat left the current alone.',
      );
    const min = r.minCurrent ?? 6;
    if (n < min || n > r.maxCurrent)
      throw new ConnectionArgumentError(`value: from ${min} to ${r.maxCurrent} A on this station.`);
    return n;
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
    return textLe(await link.read(EVCS_UNIT, 5001, 6), 0, 6, 'latin1');
  } catch {
    return null;
  }
}
