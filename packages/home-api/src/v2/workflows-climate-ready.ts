/**
 * Home API 2.57, climate: the rows of what a home sees every day (which way each circuit runs, how warm each room is and
 * what it is set to), who writes each valve now, how Home's own decisions compare with what the valves really did, and
 * what an asker below 2.57 hears. The setup's new items are in `workflows-climate-parts.ts`.
 */
import { z } from 'zod';
import { Count, Name, Timestamp, ValueId } from '../common.js';
import type { HomeApiVersion } from '../version.js';
import type { HomeCallName } from './calls.js';
import { PersonId } from './people.js';
import { ClimateItemId, unique, WorkflowItemRef } from './workflows.js';
import { HOME_CLIMATE_READY_MINOR, WORKFLOW_WRITERS, WorkflowWriter } from './workflows-live.js';

const Degrees = z.number().min(-50).max(100);

/* Circuits -------------------------------------------------------------------------------------------------------- */

/**
 * Where a changeover is, in its one order. `steady` serves rooms. `stopping_source`, `run_on`, `closing_valves`,
 * `settling`, `switching` and `confirming` serve none. `held`: it can't go on, and `why` says what is awaited.
 */
export const CLIMATE_CHANGEOVER_PHASES = [
  'steady',
  'stopping_source',
  'run_on',
  'closing_valves',
  'settling',
  'switching',
  'confirming',
  'held',
] as const;
export const ClimateChangeoverPhase = z.enum(CLIMATE_CHANGEOVER_PHASES);
export type ClimateChangeoverPhase = z.infer<typeof ClimateChangeoverPhase>;

/**
 * Why a circuit waits: its mode has no usable reading (`mode_unknown`), or the supply water disagrees with it
 * (`mode_contradicted`); the source is busy with something else (`source_busy`: hot water, defrosting); the last
 * changeover was too recent (`too_soon`); the source or a valve isn't measured stopped (`not_stopped`, `valve_open`); a
 * selector didn't confirm (`selector_lost`); the outdoor mean isn't complete yet (`outdoor_unknown`); a person's
 * override, an interlock or the home's pause (`held_by_person`, `interlock`, `paused`).
 */
export const CLIMATE_CHANGEOVER_WAITS = [
  'mode_unknown',
  'mode_contradicted',
  'source_busy',
  'too_soon',
  'not_stopped',
  'valve_open',
  'selector_lost',
  'outdoor_unknown',
  'held_by_person',
  'interlock',
  'paused',
] as const;

const WaterMode = z.enum(['heating', 'cooling']);
export const ClimateCircuitRow = z
  .strictObject({
    circuit: ClimateItemId,
    name: Name.max(60).nullable(),
    /** Whether it can change over at all. */
    changes: z.boolean(),
    /** What the water does by the reading that proves it; null while unknown or contradicted. */
    now: WaterMode.nullable(),
    /** What it should do. The same as `now` when nothing is to change. */
    want: WaterMode.nullable(),
    decidedBy: z.enum(['fixed', 'reading', 'outdoor', 'person', 'frost']),
    /** A person's choice: who, and until when (null: until somebody changes it). */
    chosen: z.strictObject({ by: PersonId.nullable(), until: Timestamp.nullable() }).nullable(),
    phase: ClimateChangeoverPhase,
    phaseSince: Timestamp.nullable(),
    waits: z.enum(CLIMATE_CHANGEOVER_WAITS).nullable(),
    /** The earliest next changeover, while that is still ahead. */
    notBefore: Timestamp.nullable(),
    outdoorMeanC: Degrees.nullable(),
    supplyC: Degrees.nullable(),
    /** Valves measured open now. */
    open: Count,
    simulated: z.boolean(),
  })
  .refine(
    (r) => r.changes || (r.phase === 'steady' && r.decidedBy === 'fixed'),
    'a fixed circuit never changes',
  )
  .refine((r) => (r.phase === 'held') === (r.waits !== null), 'held for a reason')
  .refine((r) => (r.decidedBy === 'person') === (r.chosen !== null), 'a person’s choice');
export type ClimateCircuitRow = z.infer<typeof ClimateCircuitRow>;

/* Rooms ----------------------------------------------------------------------------------------------------------- */

/**
 * One zone as people know it. The set temperatures are what Home works to now, after a person's change and the energy
 * manager's offset. `remembered`: the thermostat's own setting from before a restart, not heard again yet: good enough
 * for a wish, never for a measurement.
 */
export const ClimateComfortRow = z.strictObject({
  zone: ClimateItemId,
  name: Name.max(60).nullable(),
  room: Name.nullable(),
  temperatureC: Degrees.nullable(),
  humidityPct: z.number().min(0).max(100).nullable(),
  surfaceC: Degrees.nullable(),
  dewPointC: Degrees.nullable(),
  heatToC: Degrees.nullable(),
  coolToC: Degrees.nullable(),
  from: z.enum(['fixed', 'thermostat', 'remembered', 'schedule', 'person']),
  /** When a person's change ends, or the schedule's next block starts. */
  until: Timestamp.nullable(),
  /** The thermostat to set it on, when that is where it comes from. */
  setpoint: ValueId.nullable(),
  /** The energy manager's part of it, in °C; 0 when none. */
  energyC: z.number().min(-3).max(2),
  does: z.enum(['heats', 'cools', 'rests', 'waits', 'protects']),
  /** Why it waits, by the planner's word (`other_mode`, `dew_point`, `floor_limit`, `no_reading`). */
  why: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .nullable(),
});
export type ClimateComfortRow = z.infer<typeof ClimateComfortRow>;

/* One owner per valve --------------------------------------------------------------------------------------------- */

/**
 * Who writes one valve, source, circulator or selector. `writers` lists everything on the box that is switched on and
 * would; `sends` the one whose commands reach it today; `outside` that it also moves without Home (a thermostat with a
 * controller of its own). More than one of these is a conflict, and no family goes live over it.
 */
export const ClimateOwnerRow = z
  .strictObject({
    valueId: ValueId,
    item: WorkflowItemRef.nullable(),
    device: Name,
    room: Name.nullable(),
    writers: z.array(WorkflowWriter).max(WORKFLOW_WRITERS.length).refine(unique, 'each once'),
    sends: WorkflowWriter.nullable(),
    outside: z.boolean(),
    conflict: z.boolean(),
  })
  .refine((r) => r.sends === null || r.writers.includes(r.sends), 'one of its writers');
export type ClimateOwnerRow = z.infer<typeof ClimateOwnerRow>;

/** What Home would have done against what the equipment did, over the last days it rehearsed. */
export const ClimateCompareRow = z.strictObject({
  equipment: ClimateItemId,
  since: Timestamp,
  sameMinutes: Count,
  differentMinutes: Count,
  /** Minutes it couldn't tell: no reading, or a changeover under way. */
  unknownMinutes: Count,
  last: z
    .strictObject({
      at: Timestamp,
      minutes: Count,
      home: z.boolean(),
      equipment: z.boolean(),
      reason: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    })
    .nullable(),
});
export type ClimateCompareRow = z.infer<typeof ClimateCompareRow>;

/* Older apps ------------------------------------------------------------------------------------------------------ */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const NEW_KEYS: Readonly<Record<string, readonly string[]>> = {
  equipment: ['name', 'drive', 'protects', 'write'],
  circuit: ['name', 'changeover', 'supply', 'minOpenValves'],
  zone: ['name', 'target'],
  settings: ['outdoor', 'energyOffset'],
};

/** Whether a climate setup item (`{ section, item }`) holds anything only 2.57 can say. */
export function climateItemIsNew(entry: unknown): boolean {
  if (!isObject(entry) || typeof entry.section !== 'string') return false;
  if (entry.section === 'group' || entry.section === 'schedule') return true;
  const item = entry.item;
  if (!isObject(item)) return false;
  if ((NEW_KEYS[entry.section] ?? []).some((k) => item[k] !== undefined)) return true;
  if (entry.section === 'circuit') return item.mode === 'changeover';
  if (entry.section === 'equipment') return item.role === 'selector';
  return entry.section === 'zone' && isObject(item.heating) && item.heating.maxSurfaceC !== undefined;
}
export function climateItemsAreNew(items: Iterable<unknown>): boolean {
  for (const entry of items) if (climateItemIsNew(entry)) return true;
  return false;
}

export interface WorkflowUpdateRefusal {
  readonly code: 'unsupported_version';
  readonly homeBox: HomeApiVersion;
  readonly whoMustUpdate: 'whombat';
}
const update = (homeBox: HomeApiVersion): WorkflowUpdateRefusal => ({
  code: 'unsupported_version',
  homeBox,
  whoMustUpdate: 'whombat',
});

/**
 * What the Home box answers an asker below 2.57 before it acts on `workflows.setup` for climate, or null to go on, as
 * `waterFlowSetupRefusal` does for flow switches: with a saved setup it couldn't show whole it may only throw its draft
 * away; with only a draft like that it may also open another, switch on and undo.
 */
export function climateReadySetupRefusal(
  input: { readonly kind: string; readonly action: string; readonly put?: unknown; readonly from?: unknown },
  askerMinor: number,
  box: { readonly saved: boolean; readonly draft: boolean },
  homeBox: HomeApiVersion,
): WorkflowUpdateRefusal | null {
  if (askerMinor >= HOME_CLIMATE_READY_MINOR || input.kind !== 'climate' || input.action === 'discard')
    return null;
  if (box.saved || climateItemIsNew(input.put)) return update(homeBox);
  if (box.draft && !['open', 'enable', 'undo'].includes(input.action)) return update(homeBox);
  return null;
}

/**
 * An answer about climate as an asker below 2.57 can read it: no selector rows, no inputs of roles it doesn't know, no
 * command that sets a mode, no counts of sections it doesn't know. What it can't be told by leaving something out is refused before (`unsupported_version`).
 */
export function climateAnswerBefore257(call: HomeCallName, output: unknown, askerMinor: number): unknown {
  if (askerMinor >= HOME_CLIMATE_READY_MINOR || !isObject(output) || output.kind !== 'climate') return output;
  const without = (key: string, drop: (row: Record<string, unknown>) => boolean) =>
    Array.isArray(output[key])
      ? { ...output, [key]: (output[key] as unknown[]).filter((r) => !isObject(r) || !drop(r)) }
      : output;
  const newSection = (r: Record<string, unknown>) => r.section === 'group' || r.section === 'schedule';
  if (call === 'workflows.setup' && output.status === 'draft') return without('counts', newSection);
  if (call !== 'workflows') return output;
  if (output.part === 'equipment') return without('equipment', (r) => r.role === 'selector');
  if (output.part === 'inputs')
    return without('inputs', (r) => ['mode', 'supply_temperature', 'setpoint'].includes(String(r.role)));
  if (output.part === 'rehearsal')
    return without('records', (r) => isObject(r.command) && r.command.op === 'mode');
  return output;
}

/**
 * Whether an asker can still be told the truth about a family. Once the box's code was released for it, the words an
 * older app has (always `simulated`, always something outstanding) would be wrong: it hears `unsupported_version`, for
 * everything but stopping all watering.
 */
export function workflowsReleasedRefusal(
  asker: { readonly speaks: boolean; readonly stopAll: boolean },
  outstanding: readonly string[],
  homeBox: HomeApiVersion,
): WorkflowUpdateRefusal | null {
  return asker.speaks || asker.stopAll || outstanding.length > 0 ? null : update(homeBox);
}
