/**
 * What an asker below Home API 2.54 hears of buttons and room-off steps, and what it may not send. A rule reads without
 * them: no other start reads as the Home box starting, no other step as one wait of a second, as 2.30 and 2.35 did. A run
 * a button started is a program's (`button_pressed`). The rule keeps everything, says `editable: false`, and an edit is
 * refused (`ruleEditRefusal`).
 */
import { ruleDoUses254, ruleWhenUses254 } from './button-steps.js';
import type { HomeCallName, HomeCallOutput } from './calls.js';
import type { HomeLiveMessage } from './live.js';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

export const BUTTON_PRESSED_REASON = 'button_pressed';
const DEPTH_MAX = 32;

/** Where `value` holds a 2.54 part (`body.when.0`), or null. */
export function buttonPartAt(
  value: unknown,
  path: readonly (string | number)[] = [],
  depth = 0,
): string | null {
  if (depth > DEPTH_MAX) return null;
  if (ruleWhenUses254(value) || ruleDoUses254(value)) return path.join('.') || '(input)';
  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [i, v])
    : isObject(value)
      ? Object.entries(value)
      : [];
  for (const [key, v] of entries) {
    const at = buttonPartAt(v, [...path, key], depth + 1);
    if (at !== null) return at;
  }
  return null;
}

/** `value` as 2.53 says it: the same object, untouched, when it holds nothing of 2.54. */
function walk(value: Json, depth: number): Json {
  if (depth > DEPTH_MAX) return value;
  if (Array.isArray(value)) {
    const items = value.map((v) => walk(v, depth + 1));
    return items.some((v, i) => v !== value[i]) ? items : value;
  }
  if (!isObject(value)) return value;
  if (value.by === 'when' && ruleWhenUses254(value.when))
    return { by: 'program', reason: BUTTON_PRESSED_REASON, figures: [] };
  // A room that went away is a problem of a step this asker never hears.
  if (value.problem === 'room_gone') return null;
  let changed = false;
  const out: JsonObject = {};
  for (const [key, v] of Object.entries(value)) {
    let next: Json;
    if (key === 'when' && Array.isArray(v) && v.some(ruleWhenUses254)) {
      const kept = v.filter((w) => !ruleWhenUses254(w));
      next = kept.length > 0 ? kept : [{ on: 'start' }];
    } else if (key === 'when' && ruleWhenUses254(v)) next = null;
    else if (key === 'do' && Array.isArray(v) && v.some(ruleDoUses254)) {
      const kept = v.filter((s) => !ruleDoUses254(s)).map((s) => walk(s, depth + 1));
      next = kept.length > 0 ? kept : [{ do: 'wait', seconds: 1 }];
    } else if (
      key === 'until' &&
      isObject(v) &&
      (ruleWhenUses254(v.when) || (Array.isArray(v.do) && v.do.length > 0 && v.do.every(ruleDoUses254)))
    )
      next = null;
    else next = walk(v, depth + 1);
    if (next !== v) changed = true;
    out[key] = next;
  }
  if (out.editable === true && buttonPartAt(value.body) !== null) {
    out.editable = false;
    changed = true;
  }
  return changed ? out : value;
}

/** The workshop template that starts on a button is left out whole: an older app has no parameter of its kind. */
const usesButtonParam = (t: Json): boolean =>
  isObject(t) && Array.isArray(t.params) && t.params.some((p) => isObject(p) && p.kind === 'button');

export function withoutButtonParts<N extends HomeCallName>(
  _call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  let from = given as unknown as Json;
  if (isObject(from) && Array.isArray(from.templates) && from.templates.some(usesButtonParam))
    from = { ...from, templates: from.templates.filter((t) => !usesButtonParam(t)) };
  return walk(from, 0) as unknown as HomeCallOutput<N>;
}

/** Null for a message an asker below 2.54 never hears. */
export function liveWithoutButtonParts(message: HomeLiveMessage): HomeLiveMessage | null {
  if ((message as { kind: string }).kind === 'button_heard') return null;
  if (message.kind !== 'rule_ran') return message;
  return walk(message as unknown as Json, 0) as unknown as HomeLiveMessage;
}
