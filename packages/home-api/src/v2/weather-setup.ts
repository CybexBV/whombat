/**
 * Home API 2.60: weather and the sun on the roof (`weather.setup`), for the owner on the home network or the box's own
 * Link. Two sources, each off until chosen:
 *
 * - **The home's own sensors**: values Home already reads (an outdoor thermometer, a rain or wind sensor, a weather
 *   station). They say how it is now, and come first wherever both have an answer.
 * - **The area forecast**: a signed file for a square of 5 by 5 degrees that Whombat publishes for everyone in it. The
 *   Home box picks its square itself, fetches the whole square and reads its own spot from it. So the download site
 *   sees the square and the internet address the box comes from, never the position, and the weather service sees
 *   nothing of the home at all.
 *
 * Solar: the owner enters each set of panels and the box works out its own forecast from the area forecast. Nothing of
 * it leaves the box. A missing or old forecast is no forecast: nothing is filled in, and no device acts on one.
 */
import { z } from 'zod';
import { Count, KilowattHours, Name, RuleId, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { HOME_SOURCES_SETUP_MINOR } from './connections-setup.js';
import { SetupConfirm, SetupRevision } from './device-channels.js';
import { fitsHomePage } from './targets.js';

export const SOLAR_ARRAYS_MAX = 8;
export const WEATHER_RULES_MAX = 32;
/** The side of a forecast square, in degrees. */
export const WEATHER_AREA_DEGREES = 5;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;

/** One set of panels facing one way. */
export const SolarArray = z.strictObject({
  name: Name,
  /** Peak power of the panels together, in kWp. */
  kWp: z.number().min(0.1).max(200),
  /** Degrees from flat: 0 lies flat, 90 stands upright. */
  tilt: z.int().min(0).max(90),
  /** Compass degrees they face: 0 north, 90 east, 180 south, 270 west. */
  direction: z.int().min(0).max(359),
});
export type SolarArray = z.infer<typeof SolarArray>;

export const WEATHER_SENSORS = ['temperature', 'humidity', 'rain', 'wind', 'light'] as const;
/** The home's own sensors, each a numeric value of the matching unit; null for none. */
export const WeatherSensors = z.strictObject({
  temperature: ValueId.nullable(),
  humidity: ValueId.nullable(),
  rain: ValueId.nullable(),
  wind: ValueId.nullable(),
  light: ValueId.nullable(),
});
export type WeatherSensors = z.infer<typeof WeatherSensors>;

/**
 * What may use the weather, each its own choice. Climate takes only the home's own sensors, never the area forecast.
 * Watering may be held back by either, never started. The alarm, locks and gates take neither.
 */
export const WeatherUses = z.strictObject({
  dashboard: z.boolean(),
  energy: z.boolean(),
  climate: z.boolean(),
  water: z.boolean(),
  rules: z.array(RuleId).max(WEATHER_RULES_MAX).refine(unique, 'each once'),
});
export type WeatherUses = z.infer<typeof WeatherUses>;

export const WeatherSettings = z.strictObject({
  area: z.boolean(),
  sensors: WeatherSensors,
  uses: WeatherUses,
  panels: z.array(SolarArray).max(SOLAR_ARRAYS_MAX),
  /** The most the inverters together deliver, in kW; null when it isn't the limit. */
  inverterKw: z.number().min(0.1).max(200).nullable(),
});
export type WeatherSettings = z.infer<typeof WeatherSettings>;

/**
 * How the area forecast is now. `no_position`: the home has no place on the map yet (`place.set`). `no_area`: nothing is
 * published for its square. `no_clock`: Home's clock isn't trusted yet. `blocked`: this box may not reach the download
 * site.
 */
export const AREA_STATES = [
  'off',
  'no_position',
  'no_area',
  'no_clock',
  'blocked',
  'waiting',
  'ready',
  'old',
] as const;

export const WeatherHour = z.strictObject({
  at: Timestamp,
  temperature: z.number().min(-100).max(80),
  /** Chance of at least 0.2 mm in the three hours around it, percent. */
  rain: z.number().min(0).max(100),
  sky: z.enum(['clear', 'cloudy', 'rain', 'snow', 'partly_cloudy']),
});

export const SolarOutlook = z.strictObject({
  today: KilowattHours,
  tomorrow: KilowattHours.nullable(),
  /** Expected energy each hour, from this hour on. */
  hours: z.array(z.strictObject({ at: Timestamp, kWh: KilowattHours })).max(48),
  /** What the panels made against what this forecast said, over up to 14 days: 1 is as said. Null before three days. */
  learned: z.number().min(0.3).max(1.5).nullable(),
});
export type SolarOutlook = z.infer<typeof SolarOutlook>;

/** A feed an operator's older file set up. It works as before until the owner stops it; nobody can add one here. */
export const OlderFeed = z.strictObject({
  feed: z.string().regex(/^wf_[a-z2-7]{16}$/),
  name: Name,
  what: z.enum(['weather', 'prices', 'solar', 'dashboard']),
  state: z.enum(['fresh', 'old', 'missing', 'off']),
});
export type OlderFeed = z.infer<typeof OlderFeed>;

export const WeatherStatus = z.strictObject({
  revision: SetupRevision,
  settings: WeatherSettings,
  area: z.strictObject({
    state: z.enum(AREA_STATES),
    /** The square, for the app to show on a map before the owner says yes; null without a position. */
    square: z.strictObject({ south: z.int(), west: z.int(), north: z.int(), east: z.int() }).nullable(),
    /** When the weather model ran, and until when its hours last. */
    made: Timestamp.nullable(),
    until: Timestamp.nullable(),
    /** The credit its licence asks for: show it wherever the forecast shows. */
    credit: z.strictObject({ text: Name, url: z.url().max(200) }),
  }),
  /** Values that could serve as each sensor, for the pickers. */
  candidates: z
    .array(z.strictObject({ sensor: z.enum(WEATHER_SENSORS), value: ValueId, name: Name }))
    .max(64),
  hours: z.array(WeatherHour).max(12),
  solar: SolarOutlook.nullable(),
  older: z.array(OlderFeed).max(17),
});
export type WeatherStatus = z.infer<typeof WeatherStatus>;

export const WeatherChange = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('settings'), settings: WeatherSettings }),
  z.strictObject({ kind: z.literal('stopOlder'), feed: OlderFeed.shape.feed }),
]);
export const WeatherSetupInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('preview'), revision: SetupRevision, change: WeatherChange }),
  z.strictObject({ action: z.literal('confirm'), confirm: SetupConfirm, request: RequestId }),
  z.strictObject({ action: z.literal('undo'), undo: RequestId }),
]);
export type WeatherSetupInput = z.infer<typeof WeatherSetupInput>;

export const WEATHER_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'unknown_ref',
  /** A value that isn't a reading of the sensor's kind and unit. */
  'wrong_value',
  'no_position',
] as const;
export const WeatherSetupOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('status'), weather: WeatherStatus }).refine(fitsHomePage),
  z.strictObject({
    status: z.literal('preview'),
    revision: SetupRevision,
    confirm: SetupConfirm,
    expires: Timestamp,
    /** The square the box starts to fetch, or null when the change starts no download. */
    fetches: WeatherStatus.shape.area.shape.square,
    /** The solar forecast with these panels, from the forecast the box has now; null without one. */
    solar: SolarOutlook.nullable(),
    /** Routines that lose the weather with this change. */
    loses: z.array(z.strictObject({ rule: RuleId, name: Name })).max(WEATHER_RULES_MAX),
    losesMore: Count,
  }),
  z
    .strictObject({
      status: z.literal('saved'),
      request: RequestId,
      again: z.boolean(),
      weather: WeatherStatus,
      undo: RequestId,
      undoUntil: Timestamp,
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('undone'), weather: WeatherStatus }).refine(fitsHomePage),
  z.strictObject({ status: z.literal('refused'), why: z.enum(WEATHER_REFUSALS), revision: SetupRevision }),
]);
export type WeatherSetupOutput = z.infer<typeof WeatherSetupOutput>;

export const WEATHER_SETUP_CALL_SPECS = {
  'weather.setup': {
    ...read(WeatherSetupInput, WeatherSetupOutput),
    need: 'owner' as const,
    changes: 'home_records',
    since: HOME_SOURCES_SETUP_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
