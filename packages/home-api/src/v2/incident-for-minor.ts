/**
 * What an asker below Home API 2.30 hears of incident alerts, and what it may not send.
 *
 * Such an app reads every rule, run and template it read before, cleanly: a `notify` step with an incident part is its
 * plain message, a rule's `alert_answer` trigger is left out (a rule with no other trigger reads as starting with the
 * Home box, as 2.8 did for its own triggers), a run started by an answer is a program's run (`alert_answered`), and a
 * run's 2.30 reasons are the nearest it knows (`held` as `link_off`, `quiet_hours` as `muted`, `not_in_role` as
 * `no_devices`); a duplicate, which sent nothing, isn't listed. None of this changes what the Home box keeps or does:
 * the rule keeps its incident parts and triggers, `editable` says false, and an edit is refused (`ruleEditRefusal`),
 * so an older app can never save over a rule and drop its roles, quiet hours, answers or expiry. Quiet hours are left
 * out of `notify.settings`. An older asker can't send an incident part, an answer trigger or quiet hours
 * (`incidentPartAt`, `readCall`).
 */
import type { HomeCallName, HomeCallOutput } from './calls.js';
import type { HomeLiveMessage } from './live.js';
import { RUN_NOTIFY_WHY_BEFORE_2_30, type RunNotifyWhy } from './rules.js';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The reason a run started by an answer is heard as below 2.30. */
export const ALERT_ANSWERED_REASON = 'alert_answered';

/** The deepest an input or answer is searched; rule bodies and their lists nest far less. */
const DEPTH_MAX = 32;

const isAnswerWhen = (v: unknown): boolean => isObject(v) && v.on === 'alert_answer';
const isIncidentStep = (v: unknown): boolean => isObject(v) && v.do === 'notify' && v.incident !== undefined;

/**
 * Where `value` holds a 2.30 rule part (`body.do.0.incident`, `body.when.1`), or null. Inputs from an asker below 2.30
 * that hold one are refused at that place.
 */
export function incidentPartAt(
  value: unknown,
  path: readonly (string | number)[] = [],
  depth = 0,
): string | null {
  if (depth > DEPTH_MAX) return null;
  if (isIncidentStep(value)) return [...path, 'incident'].join('.');
  if (isAnswerWhen(value)) return path.join('.') || '(input)';
  const entries: [string | number, unknown][] = Array.isArray(value)
    ? value.map((v, i) => [i, v])
    : isObject(value)
      ? Object.entries(value)
      : [];
  for (const [key, v] of entries) {
    const at = incidentPartAt(v, [...path, key], depth + 1);
    if (at !== null) return at;
  }
  return null;
}

const OLDER_WHY: Readonly<Record<string, RunNotifyWhy | null>> = {
  held: 'link_off',
  quiet_hours: 'muted',
  not_in_role: 'no_devices',
  duplicate: null,
};
const KNOWN_WHY = new Set<string>(RUN_NOTIFY_WHY_BEFORE_2_30);

/** A run's `notified` as 2.29 says it: a duplicate isn't listed, and 2.30's reasons are the nearest older ones. */
function notifiedBefore230(list: Json[]): Json[] {
  const out: Json[] = [];
  for (const entry of list) {
    if (!isObject(entry) || typeof entry.why !== 'string' || KNOWN_WHY.has(entry.why)) {
      out.push(entry);
      continue;
    }
    const why = OLDER_WHY[entry.why];
    if (why) out.push({ ...entry, why });
  }
  return out;
}

/** A rule of steps without its answer triggers; its steps' incident parts go as the walk reaches them. */
function stepsBodyBefore230(body: JsonObject): JsonObject {
  const when = Array.isArray(body.when) ? body.when : [];
  const until = isObject(body.until) ? body.until : null;
  const untilAnswer = until !== null && isAnswerWhen(until.when);
  if (!when.some(isAnswerWhen) && !untilAnswer) return body;
  const kept = when.filter((w) => !isAnswerWhen(w));
  return {
    ...body,
    when: kept.length > 0 ? kept : [{ on: 'start' }],
    until: untilAnswer ? null : (body.until ?? null),
  };
}

/** `value` as 2.29 says it: the same object, untouched, when it holds nothing of 2.30. */
function walk(value: Json, depth: number): Json {
  if (depth > DEPTH_MAX) return value;
  if (Array.isArray(value)) {
    const items = value.map((v) => walk(v, depth + 1));
    return items.some((v, i) => v !== value[i]) ? items : value;
  }
  if (!isObject(value)) return value;
  // A run started by an answer: a program's run with a fixed reason, as a rule's own run started some other way.
  if (value.by === 'when' && isAnswerWhen(value.when)) {
    return { by: 'program', reason: ALERT_ANSWERED_REASON, figures: [] };
  }
  let node: JsonObject = value;
  if (node.kind === 'steps' && Array.isArray(node.when)) node = stepsBodyBefore230(node);
  if (isIncidentStep(node)) {
    const { incident: _incident, ...plain } = node;
    node = plain;
  }
  let changed = node !== value;
  const out: JsonObject = {};
  for (const [key, v] of Object.entries(node)) {
    let next: Json;
    if ((key === 'when' || key === 'because') && isAnswerWhen(v)) next = null;
    else if (key === 'notified' && Array.isArray(v)) {
      const listed = notifiedBefore230(v);
      next = walk(listed.length === v.length && listed.every((n, i) => n === v[i]) ? v : listed, depth + 1);
    } else next = walk(v, depth + 1);
    if (next !== v) changed = true;
    out[key] = next;
  }
  // A rule this asker can't edit without losing part of it says so.
  if (out.editable === true && incidentPartAt(value.body) !== null) {
    out.editable = false;
    changed = true;
  }
  return changed ? out : value;
}

/** An answer as an asker below 2.30 hears it. */
export function withoutIncidentParts<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  if (call === 'notify.settings' || call === 'notify.settings.set') {
    const { quiet: _quiet, ...settings } = given as HomeCallOutput<'notify.settings'>;
    return settings as HomeCallOutput<N>;
  }
  return walk(given as unknown as Json, 0) as unknown as HomeCallOutput<N>;
}

/** A live message as an asker below 2.30 hears it: a run started by an answer is a program's. */
export function liveWithoutIncidentParts(message: HomeLiveMessage): HomeLiveMessage {
  if (message.kind !== 'rule_ran' || !isObject(message.run.because) || message.run.because.by !== 'when')
    return message;
  if (!isAnswerWhen(message.run.because.when)) return message;
  return {
    ...message,
    run: { ...message.run, because: { by: 'program', reason: ALERT_ANSWERED_REASON, figures: [] } },
  };
}
