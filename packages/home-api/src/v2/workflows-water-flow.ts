/**
 * Home API 2.42: a water zone whose feedback is a flow switch (`feedback.measures: 'flow'`).
 *
 * A zone's own feedback measures the valve's position unless it says `flow`. A flow switch on a supply with a pump
 * shows water only once the pump runs, while the pump waits for the zone's feedback: measured as a position, every run
 * of such a zone ends in `feedback_lost`. Said as `flow`, the Home box proves the opening by the valve's own reading,
 * then starts the pump, and counts the run only once the pump and the flow switch confirm it; no water in time latches
 * the zone (`feedback_lost`), and a stop needs the flow switch and the valve's own reading off. On mains water a flow
 * switch shows water as the valve opens, so it proves the start as a position does. Left out, nothing changes: a setup
 * that never names it keeps its digest. Interlocks, hard limits, measured stops and the live block are the same either
 * way, and the choice never makes anything act on real equipment.
 *
 * An asker below 2.42 can't say it, so it may not edit a setup that holds it: it would show such a zone as a position
 * switch and could save it back as one, which can never prove a start.
 * - It never sends `measures` (`waterFlowInputAt`): refused `invalid_input` at that path.
 * - While the saved water setup holds a zone measured by flow, it can only throw its draft away; while only the draft
 *   does, it may also open a new draft in its place (`waterFlowSetupRefusal`). Everything else is `unsupported_version`,
 *   Whombat to update.
 * - No answer to it carries such a zone (`waterFlowAnswerRefusal`). Status, controls, grants and stopping all watering
 *   carry no `measures` and stay as they are.
 */
import type { HomeApiVersion } from '../version.js';
import type { HomeCallName } from './calls.js';
import type { WorkflowsSetupInput } from './workflows-setup.js';

/** The minor of major 2 that lets a water zone's feedback be a flow switch. */
export const HOME_WATER_FLOW_MINOR = 42;

/**
 * What a zone's own feedback measures, as an app offers the choice: the valve's position (left out of the item) or the
 * water through the zone (`measures: 'flow'`).
 */
export const WATER_ZONE_MEASURES = ['position', 'flow'] as const;
export type WaterZoneMeasures = (typeof WATER_ZONE_MEASURES)[number];

/** Whether an asker at `minor` of Home API 2 can say what a zone's feedback measures. */
export function waterFlowSpoken(minor: number): boolean {
  return Number.isSafeInteger(minor) && minor >= HOME_WATER_FLOW_MINOR;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What a water zone's feedback measures: `flow` only when it says so, else the valve's position; null for a zone without
 * feedback of its own (its supply's meter or pump power measures it).
 */
export function waterZoneMeasures(zone: unknown): WaterZoneMeasures | null {
  if (!isObject(zone) || !isObject(zone.feedback)) return null;
  return zone.feedback.measures === 'flow' ? 'flow' : 'position';
}

/**
 * Whether a water setup item (`{ section, item }`) is a zone whose feedback says what it measures. Any word there counts,
 * not only `flow`: an asker below 2.42 can say none of them.
 */
export function waterItemUsesFlow(entry: unknown): boolean {
  if (!isObject(entry) || entry.section !== 'zone' || !isObject(entry.item)) return false;
  const feedback = entry.item.feedback;
  return isObject(feedback) && feedback.measures !== undefined;
}

/** Whether any of a water setup's items is such a zone: for the saved setup and the owner's draft. */
export function waterItemsUseFlow(items: Iterable<unknown>): boolean {
  for (const entry of items) if (waterItemUsesFlow(entry)) return true;
  return false;
}

/**
 * Where an input holds what only 2.42 sends: a water zone's `measures`, in a setup's `put`. Null when it holds none. An
 * asker below 2.42 sending one is refused there (`invalid_input`).
 */
export function waterFlowInputAt(call: HomeCallName, input: unknown): string | null {
  if (call !== 'workflows.setup' || !isObject(input) || input.kind !== 'water' || input.action !== 'put')
    return null;
  return waterItemUsesFlow(input.put) ? 'put.item.feedback.measures' : null;
}

/** Whombat (the asker's app) has to update to work with this water setup. */
export interface WaterFlowRefusal {
  readonly code: 'unsupported_version';
  readonly homeBox: HomeApiVersion;
  readonly whoMustUpdate: 'whombat';
}

const refusal = (homeBox: HomeApiVersion): WaterFlowRefusal => ({
  code: 'unsupported_version',
  homeBox,
  whoMustUpdate: 'whombat',
});

/**
 * What the Home box answers an asker below 2.42 before it acts on `workflows.setup` for water, or null to go on.
 * `saved`: the saved water setup holds a zone measured by flow; `draft`: the owner's open water draft does.
 *
 * Throwing the draft away (`discard`) is always open. While the saved setup holds one, nothing else is: opening from it
 * would show its zones as position switches, and a save, even of a draft opened empty, would replace it blindly;
 * switching it on or undoing over it acts on what the asker can't review. While only the draft holds one, opening a new
 * draft in its place, switching on and undoing stay open, and reading, changing, checking and saving that draft don't.
 */
export function waterFlowSetupRefusal(
  input: Pick<WorkflowsSetupInput, 'kind' | 'action'>,
  askerMinor: number,
  box: { readonly saved: boolean; readonly draft: boolean },
  homeBox: HomeApiVersion,
): WaterFlowRefusal | null {
  if (waterFlowSpoken(askerMinor) || input.kind !== 'water' || input.action === 'discard') return null;
  if (box.saved) return refusal(homeBox);
  if (box.draft && input.action !== 'open' && input.action !== 'enable' && input.action !== 'undo')
    return refusal(homeBox);
  return null;
}

/**
 * The last check of what the Home box answers: a `workflows.setup` page of water items that holds a zone measured by
 * flow never reaches an asker below 2.42, whose schema can't read it and whose form would drop the word; it hears
 * `unsupported_version` instead. Null for everything else.
 */
export function waterFlowAnswerRefusal(
  call: HomeCallName,
  output: unknown,
  askerMinor: number,
  homeBox: HomeApiVersion,
): WaterFlowRefusal | null {
  if (waterFlowSpoken(askerMinor) || call !== 'workflows.setup' || !isObject(output)) return null;
  if (output.status !== 'items' || output.kind !== 'water' || !Array.isArray(output.items)) return null;
  return waterItemsUseFlow(output.items) ? refusal(homeBox) : null;
}
