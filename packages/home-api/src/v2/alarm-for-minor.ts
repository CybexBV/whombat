/**
 * What an asker below Home API 2.59 hears of the alarm, and what it may not send.
 *
 * - **A rehearsal reads as before.** Without 2.59's parts in its setup, `alarm` and `alarm.setup` lose the fields 2.59
 *   added, and the owner's gaps always name the two the older contract requires.
 * - **Anything else is refused whole.** A live alarm, or a setup with a part an older app can't show, is
 *   `unsupported_version` in every alarm call: an older app says “rehearsal, nothing sounds” in fixed words, which would
 *   be untrue. The Home box checks `alarmNeeds259` before it answers (`alarm-api/calls.ts`); nothing here can turn a live
 *   alarm into a rehearsal, so `withoutAlarmParts` throws on one.
 * - A refusal keeps its items in the words an older app has: a sensor nobody heard since the restart is `stale` to it.
 * - An opened alert doesn't say what it is `about`; an older app opens it as an automation's, with the same words.
 * - Rules lose their alarm triggers, conditions and steps and say `editable: false`, as media steps do. A run the alarm
 *   started, or didn't because it only rehearses, keeps an older word (`runBefore259`).
 */
import type { AlarmStatus } from './alarm.js';
import { type AlarmSetup, alarmSetupNeeds259 } from './alarm-model.js';
import type { HomeCallName, HomeCallOutput } from './calls.js';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const DEPTH_MAX = 32;

/** Whether an older app may be answered at all about this alarm. */
export function alarmNeeds259(operation: 'off' | 'shadow' | 'live', setup: AlarmSetup | null): boolean {
  return operation === 'live' || (setup !== null && alarmSetupNeeds259(setup));
}

const OLD_GAPS = ['release_not_cleared', 'outputs_disconnected'] as const;
const NEW_GAPS = new Set<string>(['setup_check', 'alert_test', 'siren_test']);
const NEW_NEEDS = new Set<string>(['steps', 'reach', 'code']);

function statusBefore259(s: AlarmStatus): AlarmStatus {
  if (s.operation === 'live' || s.outputs === 'connected') throw new Error('a live alarm has no older form');
  const { mine: _mine, reach: _reach, ...rest } = s;
  return {
    ...rest,
    partitions: s.partitions.map(({ proof: _proof, panic: _panic, ...p }) => ({
      ...p,
      blocking: p.blocking.filter((b) => b.kind === 'zone' || b.kind === 'access'),
    })),
    zones: s.zones.map(({ id, name, partition, type, modes, bypassable }) => ({
      id,
      name,
      partition,
      type,
      modes,
      bypassable,
    })),
    latches: s.latches.map(({ cause: _cause, ...l }) => ({
      ...l,
      items: l.items.filter((i) => i.kind !== 'sounder'),
    })),
    needed: s.needed.filter((n) => !NEW_NEEDS.has(n.need)),
    gaps: s.gaps
      ? { ...s.gaps, missing: [...new Set([...s.gaps.missing.filter((m) => !NEW_GAPS.has(m)), ...OLD_GAPS])] }
      : null,
  };
}

const isStep = (v: Json) => isObject(v) && v.do === 'alarm' && 'arm' in v;
const isWhen = (v: Json) => isObject(v) && v.on === 'alarm' && 'to' in v;
const isIf = (v: Json) => isObject(v) && v.if === 'alarm' && 'is' in v;

/** Where an input from an older asker holds something of 2.59, or null. Everything else is refused by its schema. */
export function alarmPartAt(call: string, input: unknown): string | null {
  if (call === 'alarm.arm' && isObject(input)) {
    if (input.unconfirmed !== undefined) return 'unconfirmed';
    if (input.proof !== undefined) return 'proof';
  }
  if (
    /^alarm\.(disarm|acknowledge|reset|access\.(release|secure))$/.test(call) &&
    isObject(input) &&
    input.proof !== undefined
  )
    return 'proof';
  if (call === 'notify.settings.set' && isObject(input)) {
    if (input.alarm !== undefined) return 'alarm';
    if (input.safety !== undefined) return 'safety';
  }
  if (call === 'alarm.setup.preview' && isObject(input) && isObject(input.setup))
    return alarmSetupNeeds259(input.setup as unknown as AlarmSetup) ? 'setup' : null;
  return call.startsWith('rules.') ? rulePartAt(input as Json, [], 0) : null;
}

function rulePartAt(value: Json, path: readonly (string | number)[], depth: number): string | null {
  if (depth > DEPTH_MAX) return null;
  if (isStep(value) || isWhen(value) || isIf(value)) return path.join('.') || '(input)';
  const entries: [string | number, Json][] = Array.isArray(value)
    ? value.map((v, i) => [i, v])
    : isObject(value)
      ? Object.entries(value)
      : [];
  for (const [key, v] of entries) {
    const at = rulePartAt(v, [...path, key], depth + 1);
    if (at !== null) return at;
  }
  return null;
}

/** A list without 2.59's parts; one left empty reads as `empty`. */
const listBefore = (v: Json[], drop: (x: Json) => boolean, empty: Json[], depth: number): Json[] => {
  const kept = v.filter((x) => !drop(x)).map((x) => rulesBefore259(x, depth + 1));
  return kept.length > 0 ? kept : empty;
};

/** A routine's run in an older app's words: what started it, what didn't hold, and why nothing happened. */
export function runBefore259(run: Json): Json {
  if (!isObject(run)) return run;
  const over: JsonObject = {};
  if (run.outcome === 'rehearsal') over.outcome = 'not_met';
  if (isWhen(run.because ?? null)) over.because = null;
  else if (isObject(run.because) && isWhen(run.because.when ?? null))
    over.because = { by: 'program', reason: 'alarm', figures: [] };
  if (isObject(run.notMet) && isIf(run.notMet.onlyIf ?? null)) over.notMet = null;
  if (isObject(run.skip) && run.skip.why === 'alarm_rehearsal')
    over.skip = { why: 'not_met', index: 0, reading: null };
  return Object.keys(over).length > 0 ? { ...run, ...over } : run;
}
const isRun = (v: JsonObject) => 'because' in v && ('outcome' in v || 'skip' in v);

function rulesBefore259(value: Json, depth: number): Json {
  if (depth > DEPTH_MAX) return value;
  if (Array.isArray(value)) {
    const items = value.map((v) => rulesBefore259(v, depth + 1));
    return items.some((v, i) => v !== value[i]) ? items : value;
  }
  if (!isObject(value)) return value;
  if (isRun(value)) return runBefore259(value);
  let changed = false;
  const out: JsonObject = {};
  for (const [key, v] of Object.entries(value)) {
    let next: Json;
    if (key === 'do' && Array.isArray(v) && v.some(isStep))
      next = listBefore(v, isStep, [{ do: 'wait', seconds: 1 }], depth);
    // A rule that only starts from the alarm reads as one that starts with the Home box, as 2.8's did.
    else if (key === 'when' && Array.isArray(v) && v.some(isWhen))
      next = listBefore(v, isWhen, [{ on: 'start' }], depth);
    else if ((key === 'onlyIf' || key === 'of') && Array.isArray(v) && v.some(isIf))
      next = listBefore(v, isIf, [], depth);
    else if (
      key === 'until' &&
      isObject(v) &&
      (isWhen(v.when ?? null) || (Array.isArray(v.do) && v.do.every(isStep)))
    )
      next = null;
    else next = rulesBefore259(v, depth + 1);
    if (next !== v) changed = true;
    out[key] = next;
  }
  // “Any of” with fewer than two left would not read: the condition is left out, and the rule isn't editable anyway.
  if (Array.isArray(out.onlyIf))
    out.onlyIf = out.onlyIf.filter(
      (c) => !(isObject(c) && c.if === 'any' && Array.isArray(c.of) && c.of.length < 2),
    );
  if (changed && out.editable === true) out.editable = false;
  return changed ? out : value;
}

/** What stops an older app's draft in words it has: Home can't vouch for what stands behind the value. */
const OLD_ISSUES: Readonly<Record<string, string>> = {
  open_network: 'unknown_channel',
  not_a_door: 'no_device',
  no_way: 'not_on_box',
};

/** An answer as an asker below 2.59 hears it. */
export function withoutAlarmParts<N extends HomeCallName>(
  call: N,
  given: HomeCallOutput<N>,
): HomeCallOutput<N> {
  if (call === 'alarm') {
    const s = given as HomeCallOutput<'alarm'>;
    return (s.status === 'alarm' ? statusBefore259(s) : s) as HomeCallOutput<N>;
  }
  if (call === 'alarm.arm' || call === 'alarm.disarm') {
    const o = given as HomeCallOutput<'alarm.arm'>;
    if (o.status !== 'refused') return given;
    const items = o.items.flatMap((i) =>
      i.kind === 'door'
        ? []
        : i.kind === 'zone' && i.problem === 'unconfirmed'
          ? [{ ...i, problem: 'stale' as const }]
          : [i],
    );
    return { ...o, items } as HomeCallOutput<N>;
  }
  if (call === 'alarm.setup.preview') {
    const o = given as HomeCallOutput<'alarm.setup.preview'>;
    if (o.status !== 'preview') return given;
    const issues = o.issues.map((i) => ({ ...i, code: OLD_ISSUES[i.code] ?? i.code }));
    return { ...o, issues } as HomeCallOutput<N>;
  }
  if (call === 'notify.alert.open') {
    const o = given as HomeCallOutput<'notify.alert.open'>;
    if (o.status !== 'alert') return given;
    const { about: _about, ...alert } = o.alert;
    return { ...o, alert } as HomeCallOutput<N>;
  }
  if (call === 'notify.settings' || call === 'notify.settings.set') {
    const { alarm: _alarm, safety: _safety, ...rest } = given as HomeCallOutput<'notify.settings'>;
    return rest as HomeCallOutput<N>;
  }
  if (call.startsWith('rule') || call.startsWith('move.'))
    return rulesBefore259(given as unknown as Json, 0) as unknown as HomeCallOutput<N>;
  return given;
}
