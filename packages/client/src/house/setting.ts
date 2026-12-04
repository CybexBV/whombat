/**
 * A device's settings in House: a choice (Home Assistant `select`, a native integration's options) or a number with
 * its range and step (`number`). Both arrive as a capability carrying `meta.haDomain` with `options` or
 * `min`/`max`/`step`/`unit`, and change through `set_value`. Only the owner ever gets them (the box keeps them from
 * members); an ordinary button stays press-only. Pure, so web and mobile read them the same way.
 */
import type { HouseEverydayAction, ProjectedHouseCapability } from '@whombat/core';
import { formatLocaleNumber, interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { HOUSE_CONTROLS_WORDS } from '../i18n/messages/houseControls';
import { formatHouseNumber } from './format';

/** Units written against the number, as House writes readings (“20%”, “21°C”); the rest get a space (“180 m³/h”). */
const TIGHT_UNITS: ReadonlySet<string> = new Set(['%', '°', '°C', '°F']);

const SELECT_DOMAINS: ReadonlySet<string> = new Set(['select', 'input_select']);
const NUMBER_DOMAINS: ReadonlySet<string> = new Set(['number', 'input_number']);

export interface HouseSelectSetting {
  kind: 'select';
  options: readonly string[];
  /** The option it is on now, or null when the device didn't say. */
  value: string | null;
}

export interface HouseNumberSetting {
  kind: 'number';
  value: number | null;
  min: number | null;
  max: number | null;
  step: number | null;
  unit: string | null;
}

export type HouseSetting = HouseSelectSetting | HouseNumberSetting;

type SettingCap = Pick<ProjectedHouseCapability, 'kind' | 'meta' | 'state'>;

/** Reads a capability as a setting, or null when it isn't one (a light, a press-only button, a reading). */
export function houseSetting(cap: SettingCap): HouseSetting | null {
  const domain = cap.meta.haDomain?.toLowerCase() ?? null;
  if (!domain) return null;
  if (SELECT_DOMAINS.has(domain)) {
    const options = (cap.meta.options ?? []).filter((o) => o.length > 0);
    if (options.length === 0) return null;
    const v = cap.state.value;
    return { kind: 'select', options, value: typeof v === 'string' && v.length > 0 ? v : null };
  }
  if (NUMBER_DOMAINS.has(domain)) {
    const v = cap.state.value;
    const value =
      typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? numberOrNull(v) : null;
    const unit = cap.meta.unit ?? cap.state.unit ?? null;
    return {
      kind: 'number',
      value,
      min: finiteOrNull(cap.meta.min),
      max: finiteOrNull(cap.meta.max),
      step: cap.meta.step != null && cap.meta.step > 0 ? cap.meta.step : null,
      unit: unit && unit.length > 0 ? unit : null,
    };
  }
  return null;
}

/** Whether a capability is a setting: the room sheet and More detail draw it as one, never as a Press button. */
export function isHouseSetting(cap: SettingCap): boolean {
  return houseSetting(cap) !== null;
}

function finiteOrNull(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function numberOrNull(text: string): number | null {
  const t = text.trim().replace(/\s+/g, '').replace('−', '-').replace(',', '.');
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** How many decimals a step asks for (0.5 → 1, 0.25 → 2, 1 → 0), at most three. */
function stepDecimals(step: number | null): number {
  if (step === null) return 0;
  const text = String(step);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : Math.min(3, text.length - dot - 1);
}

/** A number in the setting's own unit (“20%”, “45°C”, “1.5 h”), as House writes readings. */
export function formatHouseSettingNumber(
  value: number,
  setting: Pick<HouseNumberSetting, 'unit' | 'step'>,
  locale?: string | null,
): string {
  const decimals = Math.max(stepDecimals(setting.step), Number.isInteger(value) ? 0 : 1);
  // In the person's language, as every other House reading (“7.4 kW”, “7,4 kW”).
  const signed = formatHouseNumber(value, decimals, locale);
  const unit = setting.unit;
  if (!unit) return signed;
  return TIGHT_UNITS.has(unit) ? `${signed}${unit}` : `${signed} ${unit}`;
}

/** What the setting is on now, in words: the option, the number with its unit, or “Not known yet”. */
export function formatHouseSettingValue(setting: HouseSetting, locale?: string | null): string {
  const w = clientTree(locale, HOUSE_CONTROLS_WORDS);
  if (setting.kind === 'select') return setting.value ?? w.notKnown;
  return setting.value === null ? w.notKnown : formatHouseSettingNumber(setting.value, setting, locale);
}

/** The range a number setting takes (“16 to 28 °C”), or null when the device gave none. */
export function formatHouseSettingRange(
  setting: Pick<HouseNumberSetting, 'min' | 'max' | 'unit' | 'step'>,
  locale?: string | null,
): string | null {
  const w = clientTree(locale, HOUSE_CONTROLS_WORDS);
  // The ends as the device gives them (“16 to 28°C”), the unit once at the end.
  const bare = { unit: null, step: null };
  const withUnit = { unit: setting.unit, step: null };
  if (setting.min !== null && setting.max !== null) {
    return interpolate(w.range, {
      min: formatHouseSettingNumber(setting.min, bare, locale),
      max: formatHouseSettingNumber(setting.max, withUnit, locale),
    });
  }
  if (setting.min !== null) {
    return interpolate(w.rangeFrom, { min: formatHouseSettingNumber(setting.min, withUnit, locale) });
  }
  if (setting.max !== null) {
    return interpolate(w.rangeUpTo, { max: formatHouseSettingNumber(setting.max, withUnit, locale) });
  }
  return null;
}

export type HouseSettingNumberCheck = { ok: true; value: number } | { ok: false; problem: string };

/**
 * Checks a typed number against the setting's range and puts it on its step (counted from `min`, as devices do), so
 * the box gets a value the device takes. A comma works as the decimal mark (Dutch keyboards).
 */
export function checkHouseSettingNumber(
  typed: string,
  setting: Pick<HouseNumberSetting, 'min' | 'max' | 'step' | 'unit'>,
  locale?: string | null,
): HouseSettingNumberCheck {
  const w = clientTree(locale, HOUSE_CONTROLS_WORDS);
  const n = numberOrNull(typed);
  if (n === null) return { ok: false, problem: w.needNumber };
  let value = n;
  if (setting.step !== null) {
    const base = setting.min ?? 0;
    const decimals = stepDecimals(setting.step);
    value = Number((base + Math.round((n - base) / setting.step) * setting.step).toFixed(decimals));
  }
  const fmt = (v: number) => formatHouseSettingNumber(v, { unit: null, step: null }, locale);
  const below = setting.min !== null && value < setting.min;
  const above = setting.max !== null && value > setting.max;
  if (below || above) {
    if (setting.min !== null && setting.max !== null) {
      return {
        ok: false,
        problem: interpolate(w.outOfRange, { min: fmt(setting.min), max: fmt(setting.max) }),
      };
    }
    if (below && setting.min !== null)
      return { ok: false, problem: interpolate(w.belowMin, { min: fmt(setting.min) }) };
    if (setting.max !== null)
      return { ok: false, problem: interpolate(w.aboveMax, { max: fmt(setting.max) }) };
  }
  return { ok: true, value };
}

/** How long a device has to show a value the box sent before the row says it didn't take it. */
export const HOUSE_SETTING_TAKE_MS = 30_000;

/** The setting as it reads with `value` on it: the row shows the value on its way until the device has it. */
export function houseSettingWithValue(setting: HouseSetting, value: string | number): HouseSetting {
  return setting.kind === 'select'
    ? { ...setting, value: String(value) }
    : { ...setting, value: typeof value === 'number' ? value : numberOrNull(value) };
}

/** Whether the device is on `value` now (a number within half a step, as the device rounds it). */
export function houseSettingMatches(setting: HouseSetting, value: string | number): boolean {
  if (setting.value === null) return false;
  if (setting.kind === 'select') return setting.value === String(value);
  const want = typeof value === 'number' ? value : numberOrNull(value);
  if (want === null) return false;
  const slack = setting.step !== null ? setting.step / 2 : 1e-6;
  return Math.abs(setting.value - want) < slack;
}

/**
 * Whether a number setting's field needs a minus on the keyboard: a range that goes below zero (a sensor's
 * calibration, an offset). Phone number pads without one can't type it.
 */
export function houseSettingNeedsMinus(setting: Pick<HouseNumberSetting, 'min'>): boolean {
  return setting.min === null || setting.min < 0;
}

/** The command that changes a setting: `set_value` with the option or the number. */
export function houseSettingAction(value: string | number): HouseEverydayAction {
  return { kind: 'set_value', value };
}

/** The text a number field starts with: the value as it is now, as the person's language writes it (either mark works). */
export function houseSettingDraft(setting: HouseNumberSetting, locale?: string | null): string {
  if (setting.value === null) return '';
  return formatLocaleNumber(Number(setting.value.toFixed(6)), locale, {
    maximumFractionDigits: 6,
    useGrouping: false,
  });
}

/** The words the setting controls use, read in a locale. */
export function houseControlsWords(locale?: string | null) {
  return clientTree(locale, HOUSE_CONTROLS_WORDS);
}
