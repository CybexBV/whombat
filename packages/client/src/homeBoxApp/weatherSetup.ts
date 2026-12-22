/**
 * The Weather page of a Home box's Settings (Home API 2.60, `weather.setup`): the owner's own sensors, the forecast of
 * a whole square, the solar panels and what may use all of it. Pure, for the web and the phone.
 *
 * The position never leaves the box: an app shows the square the box names and works out no other.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  SOLAR_ARRAYS_MAX,
  SolarArray,
  type WEATHER_SENSORS,
  type WeatherSettings,
  type WeatherStatus,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_WEATHER_WORDS } from '../i18n/messages/homeWeather';
import { connectionDay, connectionsWords } from './connectionsSetup';
import type { SetupPreviewOf, SetupProblem, SetupWhyOf } from './connectionsSetupChange';
import { fillWords } from './words';

export type { SolarArray, SolarOutlook, WeatherSettings, WeatherStatus } from '@whombat/home-api/v2';
export { SOLAR_ARRAYS_MAX, WEATHER_SENSORS } from '@whombat/home-api/v2';

export const weatherWords = (locale?: string | null) => clientTree(locale, HOME_WEATHER_WORDS);
export type WeatherWords = ReturnType<typeof weatherWords>;
export type WeatherSensor = (typeof WEATHER_SENSORS)[number];
export const WEATHER_USES = ['dashboard', 'energy', 'climate', 'water'] as const;

/* Panels ------------------------------------------------------------------------------------------------------------ */

/** A set of panels as the form holds it: the numbers as typed, so “4,” isn't corrected under the owner's hands. */
export interface PanelForm {
  key: string;
  name: string;
  kWp: string;
  tilt: number;
  direction: number;
}
export interface WeatherForm {
  area: boolean;
  sensors: WeatherSettings['sensors'];
  uses: WeatherSettings['uses'];
  panels: PanelForm[];
  inverterKw: string;
}

const typed = (n: number, locale?: string | null) =>
  new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 2, useGrouping: false }).format(n);
/** A number with a comma or a point, else null. */
export function weatherNumber(text: string): number | null {
  const t = text.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}

export function weatherForm(s: WeatherSettings, locale?: string | null): WeatherForm {
  return {
    area: s.area,
    sensors: { ...s.sensors },
    uses: { ...s.uses },
    panels: s.panels.map((p, i) => ({ ...p, key: `p${i}`, kWp: typed(p.kWp, locale) })),
    inverterKw: s.inverterKw === null ? '' : typed(s.inverterKw, locale),
  };
}

export function weatherAddPanels(form: WeatherForm, locale?: string | null, southern = false): WeatherForm {
  if (form.panels.length >= SOLAR_ARRAYS_MAX) return form;
  const taken = new Set(form.panels.map((p) => p.key));
  let n = form.panels.length;
  while (taken.has(`p${n}`)) n++;
  const name = fillWords(weatherWords(locale).panelDefault, { count: String(form.panels.length + 1) });
  // A start, facing the sun at noon: the owner sets the real roof.
  return {
    ...form,
    panels: [...form.panels, { key: `p${n}`, name, kWp: '', tilt: 35, direction: southern ? 0 : 180 }],
  };
}

/** The settings to send, or the first thing in the way. */
export function weatherSettingsOf(
  form: WeatherForm,
): { settings: WeatherSettings } | { problem: 'badPanel' | 'badInverter'; panel?: string } {
  const panels: SolarArray[] = [];
  for (const { key, ...p } of form.panels) {
    const read = SolarArray.safeParse({ ...p, kWp: weatherNumber(p.kWp) });
    if (!read.success) return { problem: 'badPanel', panel: key };
    panels.push(read.data);
  }
  const inverterKw = form.inverterKw.trim() ? weatherNumber(form.inverterKw) : null;
  if (form.inverterKw.trim() && (inverterKw === null || inverterKw < 0.1 || inverterKw > 200))
    return { problem: 'badInverter' };
  return { settings: { area: form.area, sensors: form.sensors, uses: form.uses, panels, inverterKw } };
}

const WINDS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
/** 170° reads as south: the compass point nearest. */
export function compassPoint(degrees: number, w: WeatherWords): string {
  return w.compass[WINDS[Math.round(degrees / 45) % 8] as (typeof WINDS)[number]];
}
export function tiltText(tilt: number, w: WeatherWords): string {
  const degrees = fillWords(w.degrees, { degrees: String(tilt) });
  return tilt === 0 ? `${w.flat} · ${degrees}` : tilt === 90 ? `${w.upright} · ${degrees}` : degrees;
}

/* The forecast ------------------------------------------------------------------------------------------------------ */

const latitude = (n: number, w: WeatherWords) =>
  fillWords(n < 0 ? w.south : w.north, { degrees: String(Math.abs(n)) });
const longitude = (n: number, w: WeatherWords) =>
  fillWords(n < 0 ? w.west : w.east, { degrees: String(Math.abs(n)) });
export function weatherSquareText(
  square: NonNullable<WeatherStatus['area']['square']>,
  w: WeatherWords,
): string {
  return fillWords(w.square, {
    south: latitude(square.south, w),
    north: latitude(square.north, w),
    west: longitude(square.west, w),
    east: longitude(square.east, w),
  });
}

/** How the area forecast is now, in a line; a state that needs the owner is `attention`. */
export function weatherAreaText(area: WeatherStatus['area'], w: WeatherWords, o: HomeViewOptions) {
  const attention = !['off', 'ready', 'waiting'].includes(area.state);
  const text =
    area.state === 'off'
      ? null
      : area.state === 'no_position'
        ? w.place
        : area.state === 'ready'
          ? area.until && fillWords(w.ready, { date: connectionDay(area.until, o) })
          : w[area.state];
  return { text: text || null, attention };
}

export function solarText(
  solar: SetupPreviewOf<'weather.setup'>['solar'],
  w: WeatherWords,
  locale?: string | null,
): { expect: string; learned: string | null } | null {
  if (!solar) return null;
  const kwh = (n: number) =>
    new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 1 }).format(n);
  const today = kwh(solar.today);
  return {
    expect:
      solar.tomorrow === null
        ? fillWords(w.expectToday, { today })
        : fillWords(w.expect, { today, tomorrow: kwh(solar.tomorrow) }),
    learned:
      solar.learned === null
        ? null
        : fillWords(w.learned, { percent: String(Math.round(solar.learned * 100)) }),
  };
}

export function weatherProblemText(
  problem: SetupProblem<SetupWhyOf<'weather.setup'>>,
  w: WeatherWords,
  locale?: string | null,
): string {
  const c = connectionsWords(locale);
  if (problem.is !== 'refused') return problem.is === 'lost' ? c.lost : c.access.failed;
  switch (problem.why) {
    case 'wrong_value':
      return w.wrong_value;
    case 'no_position':
      return w.place;
    case 'expired':
    case 'unknown_ref':
      return c.refused[problem.why];
    default:
      return c.refused.stale;
  }
}

/** Only the sensors something could serve as, plus one already chosen that isn't there now. */
export function weatherSensorChoices(status: WeatherStatus, sensor: WeatherSensor) {
  const rows = status.candidates.filter((c) => c.sensor === sensor);
  const now = status.settings.sensors[sensor];
  return now && !rows.some((r) => r.value === now) ? [...rows, { sensor, value: now, name: now }] : rows;
}
