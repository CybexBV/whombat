/**
 * Home API 2.58, water: what a garden needs besides zones, programs and a frost limit. A valve that closes by itself when
 * Home is gone, a main valve behind the zone's own, a season, and rain by amount. The items they belong to are in
 * `workflows-water.ts`; every word is left out when unused, so a setup without them keeps its digest.
 */
import { z } from 'zod';
import { ValueId } from '../common.js';

export const WATER_READY_LIMITS = {
  /** The most time a device may keep water on without Home: a zone's hard limit and some slack. */
  deviceLimitS: { min: 30, max: 10_800 },
  slackS: { min: 5, max: 600 },
  skipFromMm: { min: 0.5, max: 50 },
  backHours: { min: 0, max: 48 },
  aheadHours: { min: 0, max: 24 },
} as const;
const R = WATER_READY_LIMITS;
const whole = (r: { readonly min: number; readonly max: number }) => z.int().min(r.min).max(r.max);

/**
 * How a valve or pump closes by itself when Home, the network or the controller is gone. `with_open`: Home sends the
 * time with every opening and the device counts it (the run's length and `slackS`, never past the zone's limit and
 * `slackS`). `setting`: the device's own auto-off, which Home reads and never sets; it must equal `seconds`. `declared`:
 * set in the device by an installer where Home can't read it (a KNX staircase timer): only a check proves it.
 */
export const WaterDeviceLimit = z.discriminatedUnion('how', [
  z.strictObject({ how: z.literal('with_open'), slackS: whole(R.slackS) }),
  z.strictObject({ how: z.literal('setting'), seconds: whole(R.deviceLimitS) }),
  z.strictObject({ how: z.literal('declared'), seconds: whole(R.deviceLimitS) }),
]);
export type WaterDeviceLimit = z.infer<typeof WaterDeviceLimit>;

/** A day of the year, `MM-DD`; 29 February is the 28th in other years. */
export const MonthDay = z
  .string()
  .regex(
    /^(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|02-(?:0[1-9]|[12]\d))$/,
  );

/** The part of the year programs run in, both days included; it may run over New Year. Outside it none starts. */
export const WaterSeason = z
  .strictObject({ from: MonthDay, to: MonthDay })
  .refine((s) => s.from !== s.to, 'more than a day');
export type WaterSeason = z.infer<typeof WaterSeason>;

/**
 * Skip a program after enough rain or before it: `skipFromMm` or more over the hours back and ahead together. The weather
 * feed gives both. Unknown amounts follow the rain guard's `whenUnknown`.
 */
export const WaterRainAmount = z
  .strictObject({
    skipFromMm: z.number().min(R.skipFromMm.min).max(R.skipFromMm.max),
    backHours: whole(R.backHours),
    aheadHours: whole(R.aheadHours),
  })
  .refine((a) => a.backHours + a.aheadHours > 0, 'some hours');
export type WaterRainAmount = z.infer<typeof WaterRainAmount>;

/** The main valve's own measured position. */
export const WaterMainFeedback = z.strictObject({
  valueId: ValueId,
  reading: z.enum(['on', 'open']),
  maxAgeS: z.int().min(5).max(7_200),
});
