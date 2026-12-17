/**
 * What an asker below Home API 2.35 hears of a rule's media steps, and what it may not send.
 *
 * Such an app reads every rule, template, draft and copy it read before, cleanly and read only: a list of steps without
 * its media steps (a list left empty reads as one wait of a second, as 2.8 did for steps an older app didn't know), an
 * until whose steps were all media as no until. None of this changes what the Home box keeps or does: such a rule says
 * `editable: false` (`ruleEditableForMinor`, which also covers rows without a body) and an edit is refused
 * (`ruleEditRefusal`), so an older app never saves over a media step. An older asker can't send one (`mediaPartAt`,
 * `readCall`); the media calls themselves are unknown to it. A scene's media steps (2.38) are already gone from what
 * such an asker hears (`media-scene-for-minor.ts`), and its inputs can't carry one (`sceneMediaInputAt`).
 */
import type { HomeCallName, HomeCallOutput } from './calls.js';
import { ruleDoUses235 } from './media-steps.js';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The deepest an input or answer is searched; rule bodies and their lists nest far less. */
const DEPTH_MAX = 32;

/** What a list of steps left empty reads as below 2.35. */
const EMPTY_STEPS: Json[] = [{ do: 'wait', seconds: 1 }];

/** Where `value` holds a 2.35 media step (`body.do.1`), or null. Inputs from an asker below 2.35 that hold one are refused there. */
export function mediaPartAt(
  value: unknown,
  path: readonly (string | number)[] = [],
  depth = 0,
): string | null {
  if (depth > DEPTH_MAX) return null;
  if (ruleDoUses235(value) && isObject(value) && 'player' in value) return path.join('.') || '(input)';
  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [i, v])
    : isObject(value)
      ? Object.entries(value)
      : [];
  for (const [key, v] of entries) {
    const at = mediaPartAt(v, [...path, key], depth + 1);
    if (at !== null) return at;
  }
  return null;
}

const isMediaStep = (v: Json): boolean => ruleDoUses235(v) && isObject(v) && 'player' in v && 'act' in v;

/** `value` as 2.34 says it: the same object, untouched, when it holds no media step. */
function walk(value: Json, depth: number): Json {
  if (depth > DEPTH_MAX) return value;
  if (Array.isArray(value)) {
    const items = value.map((v) => walk(v, depth + 1));
    return items.some((v, i) => v !== value[i]) ? items : value;
  }
  if (!isObject(value)) return value;
  let changed = false;
  const out: JsonObject = {};
  for (const [key, v] of Object.entries(value)) {
    let next: Json;
    if (key === 'do' && Array.isArray(v) && v.some(isMediaStep)) {
      const kept = v.filter((step) => !isMediaStep(step)).map((step) => walk(step, depth + 1));
      next = kept.length > 0 ? kept : EMPTY_STEPS;
    } else if (
      key === 'until' &&
      isObject(v) &&
      Array.isArray(v.do) &&
      v.do.length > 0 &&
      v.do.every(isMediaStep)
    ) {
      next = null;
    } else next = walk(v, depth + 1);
    if (next !== v) changed = true;
    out[key] = next;
  }
  // A rule this asker can't edit without losing a media step says so.
  if (changed && out.editable === true && mediaPartAt(value.body) !== null) out.editable = false;
  return changed ? out : value;
}

/** An answer as an asker below 2.35 hears it: no media step anywhere in it. */
export function withoutMediaParts<N extends HomeCallName>(
  _call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  return walk(given as unknown as Json, 0) as unknown as HomeCallOutput<N>;
}
