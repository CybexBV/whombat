/**
 * What an asker below Home API 2.32 hears of seasons, whole days, light options and template holds, and what it may
 * not send.
 *
 * Such an app reads every rule, run, template and review it read before, cleanly and read only:
 * - a `time` condition without its `months`, and a whole day (`to: '24:00'`) as `23:59`, the end older Home boxes gave
 *   a day; where such a condition is the reason something didn't run (a run's `notMet`, a check's `condition`), the
 *   reason is left out (null) rather than named wrongly;
 * - a `set` step without its `transitionMs` and `minLevel`;
 * - a workshop template and its review without their manual override (`hold`);
 * - a review's `unsupported_option` and `conflicting_options` as `unknown_option`, with the same option.
 *
 * None of this changes what the Home box keeps or does: such a rule says `editable: false` and an edit is refused
 * (`ruleEditRefusal`, and `templateHoldEditRefusal` for a template's override), so an older app never saves over a
 * season, a fade, a floor or an override. An older asker can't send any of them (`lightingInputAt`, `readCall`).
 */
import type { HomeApiVersion } from '../version.js';
import type { HomeCallName, HomeCallOutput } from './calls.js';
import type { HomeError } from './errors.js';
import {
  CLOCK_DAY_END,
  HOME_LIGHTING_MINOR,
  isTimeIf232,
  ruleDoUses232,
  ruleIfUses232,
} from './light-steps.js';
import type { HomeLiveMessage } from './live.js';
import { OPERATION_PROBLEMS_2_32 } from './operation-reviews.js';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The end of a whole day as Home boxes below 2.32 wrote it. */
export const CLOCK_DAY_END_BEFORE_2_32 = '23:59';

/** The deepest an input or answer is searched; rule bodies and their lists nest far less. */
const DEPTH_MAX = 32;
const NEW_PROBLEMS = new Set<string>(OPERATION_PROBLEMS_2_32);

/**
 * Where `value` holds a 2.32 rule part (`body.onlyIf.0.months`, `body.do.1.transitionMs`), or null. Inputs from an
 * asker below 2.32 that hold one are refused at that place.
 */
export function lightingPartAt(
  value: unknown,
  path: readonly (string | number)[] = [],
  depth = 0,
): string | null {
  if (depth > DEPTH_MAX) return null;
  if (isTimeIf232(value) && isObject(value))
    return [...path, value.months !== undefined ? 'months' : 'to'].join('.');
  if (ruleDoUses232(value) && isObject(value))
    return [...path, value.transitionMs !== undefined ? 'transitionMs' : 'minLevel'].join('.');
  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [i, v])
    : isObject(value)
      ? Object.entries(value)
      : [];
  for (const [key, v] of entries) {
    const at = lightingPartAt(v, [...path, key], depth + 1);
    if (at !== null) return at;
  }
  return null;
}

/** Where an input of `call` holds something of 2.32: a rule part, or the workshop's `hold`. */
export function lightingInputAt(call: HomeCallName, input: unknown): string | null {
  if (call === 'rules.workshop' && isObject(input) && input.hold !== undefined) return 'hold';
  return lightingPartAt(input);
}

/** A 2.32 `time` condition as 2.31 says it: no months, and a whole day ending at 23:59. */
function timeBefore232(cond: JsonObject): JsonObject {
  const { months: _months, ...older } = cond;
  return older.to === CLOCK_DAY_END ? { ...older, to: CLOCK_DAY_END_BEFORE_2_32 } : older;
}

/** `value` as 2.31 says it: the same object, untouched, when it holds nothing of 2.32. */
function walk(value: Json, depth: number): Json {
  if (depth > DEPTH_MAX) return value;
  if (Array.isArray(value)) {
    const items = value.map((v) => walk(v, depth + 1));
    return items.some((v, i) => v !== value[i]) ? items : value;
  }
  if (!isObject(value)) return value;
  if (isTimeIf232(value)) return timeBefore232(value);
  let node: JsonObject = value;
  if (ruleDoUses232(node)) {
    const { transitionMs: _t, minLevel: _m, ...plain } = node;
    node = plain;
  }
  if (typeof node.problem === 'string' && NEW_PROBLEMS.has(node.problem) && 'option' in node)
    node = { ...node, problem: 'unknown_option' };
  let changed = node !== value;
  const out: JsonObject = {};
  for (const [key, v] of Object.entries(node)) {
    let next: Json;
    // A reason that is a season would be named wrongly without its months: it is left out.
    if (key === 'notMet' && isObject(v) && ruleIfUses232(v.onlyIf)) next = null;
    else if (key === 'condition' && ruleIfUses232(v)) next = null;
    else next = walk(v, depth + 1);
    if (next !== v) changed = true;
    out[key] = next;
  }
  // A rule this asker can't edit without losing part of it says so.
  if (out.editable === true && lightingPartAt(value.body) !== null) {
    out.editable = false;
    changed = true;
  }
  return changed ? out : value;
}

/** A workshop answer without a template's or a review's manual override. */
function workshopBefore232(output: HomeCallOutput<'rules.workshop'>): HomeCallOutput<'rules.workshop'> {
  if (output.status === 'template' && output.template.hold !== undefined) {
    const { hold: _hold, ...template } = output.template;
    return { ...output, template };
  }
  if (output.status === 'instance' && output.hold !== undefined) {
    const { hold: _hold, ...instance } = output;
    return instance;
  }
  return output;
}

/** An answer as an asker below 2.32 hears it. */
export function withoutLightingParts<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  const output =
    call === 'rules.workshop'
      ? (workshopBefore232(given as HomeCallOutput<'rules.workshop'>) as HomeCallOutput<N>)
      : given;
  return walk(output as unknown as Json, 0) as unknown as HomeCallOutput<N>;
}

/** A live message as an asker below 2.32 hears it: a run's reason that is a season is left out. */
export function liveWithoutLightingParts(message: HomeLiveMessage): HomeLiveMessage {
  if (message.kind !== 'rule_ran') return message;
  return walk(message as unknown as Json, 0) as unknown as HomeLiveMessage;
}

/** An error as an asker below 2.32 hears it: a refusal's 2.32 problem is `unknown_option`, with the same option. */
export function lightingErrorBefore232(error: HomeError): HomeError {
  if (error.code !== 'invalid_input' && error.code !== 'not_controllable' && error.code !== 'expired')
    return error;
  const operation = error.operation;
  if (!operation || !NEW_PROBLEMS.has(operation.problem)) return error;
  return { ...error, operation: { ...operation, problem: 'unknown_option' } };
}

/**
 * Whether an asker at `askerMinor` may save over a workshop template stored with a manual override (`hold`): one below
 * 2.32 would save it without, so it is refused as an edit of a rule with newer parts is; null when saving is safe. The
 * stored body is `ruleEditRefusal`'s to check.
 */
export function templateHoldEditRefusal(
  stored: { readonly hold?: unknown },
  askerMinor: number,
  homeBox: HomeApiVersion,
): { code: 'unsupported_version'; homeBox: HomeApiVersion; whoMustUpdate: 'whombat' } | null {
  if (stored.hold === undefined || askerMinor >= HOME_LIGHTING_MINOR) return null;
  return { code: 'unsupported_version', homeBox, whoMustUpdate: 'whombat' };
}
