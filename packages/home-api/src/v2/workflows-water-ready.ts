/**
 * Home API 2.58, water: the rows a garden's page shows (each zone and when it waters next, or why not), and what an asker
 * below 2.58 hears. Commissioning is `workflows.setup`, the walk past every valve and pump `workflows.checks`, and
 * rehearsal or real `workflows.live`.
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';
import type { HomeApiVersion } from '../version.js';
import type { HomeCallName } from './calls.js';
import { WaterItemId } from './workflows.js';
import type { WorkflowUpdateRefusal } from './workflows-climate-ready.js';
import { HOME_WATER_READY_MINOR } from './workflows-live.js';

const Word = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const Seconds = z.int().min(0).max(86_400);

/** One zone now: what it does, today's water against its day limit, and how it closes without Home. */
export const WaterZoneRow = z.strictObject({
  zone: WaterItemId,
  name: Name.max(60),
  supply: WaterItemId,
  state: z.enum(['idle', 'waiting', 'opening', 'watering', 'stopping', 'held', 'fault']),
  /** Seconds left of the run, while it waters. */
  leftS: Seconds.nullable(),
  todayS: Seconds,
  dayLimitS: Seconds,
  last: z.strictObject({ at: Timestamp, ranS: Seconds, outcome: Word }).nullable(),
  ownLimit: z.enum(['with_open', 'setting', 'declared', 'none', 'changed']),
  simulated: z.boolean(),
});
export type WaterZoneRow = z.infer<typeof WaterZoneRow>;

/**
 * A program's next start, and whether it would water by what is known now: `runs`, or `skips` with the guard's word
 * (`rain`, `rain_amount`, `rain_unknown`, `frost`, `inputs_unusable`, `season`, `held`, `fault`, `daily_limit`). It is
 * decided again when it starts.
 */
export const WaterPlanRow = z
  .strictObject({
    program: WaterItemId,
    name: Name.max(60),
    enabled: z.boolean(),
    next: Timestamp.nullable(),
    would: z.enum(['runs', 'skips']).nullable(),
    why: Word.nullable(),
    /** Millimetres of rain counted, when the amount guard is set and known. */
    rainMm: z.number().min(0).max(1_000).nullable(),
    totalS: Seconds,
  })
  .refine((p) => (p.next === null) === (p.would === null), 'judged for its next start')
  .refine((p) => (p.why !== null) === (p.would === 'skips'), 'a skip says why');
export type WaterPlanRow = z.infer<typeof WaterPlanRow>;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a water setup item holds anything only 2.58 can say. */
export function waterItemIsNew(entry: unknown): boolean {
  if (!isObject(entry) || !isObject(entry.item)) return false;
  const { section, item } = entry;
  if (section === 'season') return true;
  if (section === 'zone') return item.deviceLimit !== undefined;
  if (section === 'program') return item.season !== undefined;
  if (section === 'rain') return item.amount !== undefined;
  return (
    section === 'supply' &&
    (item.mainValve !== undefined || (isObject(item.pump) && item.pump.deviceLimit !== undefined))
  );
}
export function waterItemsAreNew(items: Iterable<unknown>): boolean {
  for (const entry of items) if (waterItemIsNew(entry)) return true;
  return false;
}

/** As `climateReadySetupRefusal`, for a water setup an asker below 2.58 couldn't show whole. */
export function waterReadySetupRefusal(
  input: { readonly kind: string; readonly action: string; readonly put?: unknown },
  askerMinor: number,
  box: { readonly saved: boolean; readonly draft: boolean },
  homeBox: HomeApiVersion,
): WorkflowUpdateRefusal | null {
  if (askerMinor >= HOME_WATER_READY_MINOR || input.kind !== 'water' || input.action === 'discard')
    return null;
  const refusal: WorkflowUpdateRefusal = { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
  if (box.saved || waterItemIsNew(input.put)) return refusal;
  if (box.draft && !['open', 'enable', 'undo'].includes(input.action)) return refusal;
  return null;
}

/** A water draft's counts without the section an asker below 2.58 doesn't know. */
export function waterAnswerBefore258(call: HomeCallName, output: unknown, askerMinor: number): unknown {
  if (askerMinor >= HOME_WATER_READY_MINOR || call !== 'workflows.setup' || !isObject(output)) return output;
  if (output.kind !== 'water' || output.status !== 'draft' || !Array.isArray(output.counts)) return output;
  return { ...output, counts: output.counts.filter((c) => !isObject(c) || c.section !== 'season') };
}
