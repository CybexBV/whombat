/**
 * Older Whombat automations on a device in Whombat House (docs/decisions/house-moving.md): what a `home_state` trigger
 * and a `run_action` step on a Home Assistant entity become once the device moves off Home Assistant. The trigger
 * fires on a signed `house.state_changed`, which the server signs only for capabilities a live automation names; the
 * step acts through House's own action checks. Pure: words and matching only.
 */
import { z } from 'zod';
import type { HouseStep, HouseTrigger } from '../domain/automation.js';
import { type CoreMessageKey, type CoreTranslator, coreTranslator } from '../i18n/catalog.js';
import { formatLocaleNumber } from '../i18n/format.js';
import { HouseCapabilityId, HouseDeviceId, HouseId } from '../ids.js';

/** The signed event of a house capability a live automation names changing state. */
export const HOUSE_STATE_CHANGED = 'house.state_changed';

/**
 * The payload of a signed `house.state_changed`: which device and capability, its state token before and now (as
 * House reads it: `on`, `off`, `open`, `closed`, `unavailable`, a reading's value), and when it changed by the
 * source's own clock (milliseconds since 1970) when the source said.
 */
export const HouseStateChanged = z.object({
  houseId: HouseId,
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  name: z.string().max(120).nullable(),
  from: z.string().trim().min(1).max(64).nullable(),
  to: z.string().trim().min(1).max(64),
  changedAt: z.number().nonnegative().nullable(),
});
export type HouseStateChanged = z.infer<typeof HouseStateChanged>;

/** What a signed `house.state_changed` tells triggers. */
export interface HouseStateFacts {
  kind: 'house';
  deviceId: string;
  capabilityId: string;
  from: string | null;
  to: string;
  /** The source's own time of the change (ms since 1970); null when it didn't say. */
  changedAt: number | null;
}

/**
 * A state token as triggers compare it: trimmed and lower case, and a number by its value, so a power reading of
 * `0.0` is the trigger's `0` (a source may write either).
 */
export function houseStateKey(state: string): string {
  const s = state.trim().toLowerCase();
  if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return String(n === 0 ? 0 : n);
  }
  return s;
}

const same = (a: string, b: string) => houseStateKey(a) === houseStateKey(b);

const STATE_WORDS: Record<string, CoreMessageKey> = {
  on: 'houseWhen.state.on',
  off: 'houseWhen.state.off',
  open: 'houseWhen.state.open',
  closed: 'houseWhen.state.closed',
  opening: 'houseWhen.state.opening',
  closing: 'houseWhen.state.closing',
  locked: 'houseWhen.state.locked',
  unlocked: 'houseWhen.state.unlocked',
  locking: 'houseWhen.state.locking',
  unlocking: 'houseWhen.state.unlocking',
  jammed: 'houseWhen.state.jammed',
  home: 'houseWhen.state.home',
  not_home: 'houseWhen.state.not_home',
  playing: 'houseWhen.state.playing',
  paused: 'houseWhen.state.paused',
  idle: 'houseWhen.state.idle',
  unavailable: 'houseWhen.state.unavailable',
  armed_home: 'houseWhen.state.armed_home',
  armed_away: 'houseWhen.state.armed_away',
  armed_night: 'houseWhen.state.armed_night',
  armed_vacation: 'houseWhen.state.armed_vacation',
  armed_custom_bypass: 'houseWhen.state.armed_custom_bypass',
  arming: 'houseWhen.state.arming',
  pending: 'houseWhen.state.pending',
  disarmed: 'houseWhen.state.disarmed',
  triggered: 'houseWhen.state.triggered',
};

/** The states an alarm reports, which no other device does. */
const ALARM_STATES: ReadonlySet<string> = new Set([
  'armed_home',
  'armed_away',
  'armed_night',
  'armed_vacation',
  'armed_custom_bypass',
  'arming',
  'pending',
  'disarmed',
  'triggered',
]);

/** Whether every state is one only an alarm reports (`armed_away`, `disarmed`, …), so the check is about an alarm. */
export function houseAlarmStates(states: readonly string[]): boolean {
  return states.length > 0 && states.every((s) => ALARM_STATES.has(houseStateKey(s)));
}

/**
 * A house state token as a trigger's words say it, in the viewer's language: `unlocked` is “unlocked” or “van het
 * slot”, a reading's number is written as the language writes numbers (`21,5` in Dutch), and any other state as the
 * source named it.
 */
export function houseStateWords(state: string, locale?: string | null): string {
  return stateWords(coreTranslator(locale), state);
}

/**
 * A state token in the viewer's words when Whombat knows it (on, open, armed away, a number), else null: the caller
 * shows an unknown one as the source named it, in quotes.
 */
export function houseKnownStateWords(state: string, locale?: string | null): string | null {
  return knownStateWords(coreTranslator(locale), state);
}

function knownStateWords(tr: CoreTranslator, state: string): string | null {
  const key = houseStateKey(state);
  const words = Object.hasOwn(STATE_WORDS, key) ? STATE_WORDS[key] : undefined;
  if (words) return tr.t(words);
  const n = Number(key);
  if (key !== '' && Number.isFinite(n) && /^[-+]?[\d.]/.test(key)) return houseNumberWords(n, tr.locale);
  return null;
}

function stateWords(tr: CoreTranslator, state: string): string {
  return knownStateWords(tr, state) ?? state;
}

/** A number in a house automation's words, as the viewer's language writes it (`21.5`, `21,5`). */
export function houseNumberWords(value: number, locale?: string | null): string {
  return formatLocaleNumber(value, locale, { maximumFractionDigits: 2, useGrouping: false });
}

/** Whether a change fires the trigger: its device and capability, to its state, from its state if it names one. */
export function houseStateTriggerMatches(trigger: HouseTrigger, facts: HouseStateFacts): boolean {
  const t = trigger.trigger;
  if (facts.deviceId !== t.deviceId || facts.capabilityId !== t.capabilityId) return false;
  if (!same(facts.to, t.to)) return false;
  if (facts.from !== null && same(facts.from, facts.to)) return false;
  return !t.from || (facts.from !== null && same(facts.from, t.from));
}

/** Seconds a trigger waits for its state to hold, as whole minutes for its words (at least one). */
const holdMinutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));

/** “Living room lamp is now on”: a run's trigger in its history. */
export function houseChangeSummary(
  change: Pick<HouseStateChanged, 'name' | 'to'>,
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  return tr.t('houseWhen.now', {
    device: change.name ?? tr.t('houseWhen.aDevice'),
    state: stateWords(tr, change.to),
  });
}

/** “When Living room lamp is on”, “When Front door has been open for 10 minutes”. */
export function houseWhenText(trigger: HouseTrigger, locale?: string | null): string {
  const tr = coreTranslator(locale);
  const t = trigger.trigger;
  const device = trigger.deviceName ?? tr.t('houseWhen.aDevice');
  const state = stateWords(tr, t.to);
  if (t.forSeconds)
    return tr.t('houseWhen.toFor', {
      device,
      state,
      duration: tr.tp('thingWhen.minutes', holdMinutes(t.forSeconds)),
    });
  if (t.from) return tr.t('houseWhen.fromTo', { device, from: stateWords(tr, t.from), state });
  return tr.t('houseWhen.to', { device, state });
}

/** Under the plan card's line: “In House”. */
export function houseTriggerDetail(locale?: string | null): string {
  return coreTranslator(locale).t('houseWhen.detail');
}

/** “Turn on Living room lamp”: what a house step does. */
export function houseStepText(step: Pick<HouseStep, 'deviceName' | 'step'>, locale?: string | null): string {
  const tr = coreTranslator(locale);
  const device = step.deviceName ?? tr.t('houseWhen.aDevice');
  const command = step.step.command.kind;
  if (command === 'turn_on') return tr.t('houseStep.turnOn', { device });
  if (command === 'turn_off') return tr.t('houseStep.turnOff', { device });
  return tr.t('houseStep.control', { device });
}

/** “Turned on Living room lamp”: what a house step did. */
export function houseStepDoneText(
  step: Pick<HouseStep, 'deviceName' | 'step'>,
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  const device = step.deviceName ?? tr.t('houseWhen.aDevice');
  const command = step.step.command.kind;
  if (command === 'turn_on') return tr.t('houseStep.didTurnOn', { device });
  if (command === 'turn_off') return tr.t('houseStep.didTurnOff', { device });
  return tr.t('houseStep.didControl', { device });
}

/** Why a house step didn't switch its device: a try, the device left House, it didn't answer or confirm, the publisher. */
export type HouseStepProblem = 'try' | 'gone' | 'not_answering' | 'owner_only' | 'not_confirmed' | 'failed';

const PROBLEM_KEYS = {
  try: 'houseStep.try',
  gone: 'houseStep.gone',
  not_answering: 'houseStep.notAnswering',
  owner_only: 'houseStep.ownerOnly',
  not_confirmed: 'houseStep.notConfirmed',
  failed: 'houseStep.failed',
} as const;

/** “Living room lamp didn’t answer.”: the run page's line for a house step that didn't switch. */
export function houseStepProblemText(
  problem: HouseStepProblem,
  step: Pick<HouseStep, 'deviceName'>,
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  return tr.t(PROBLEM_KEYS[problem], { device: step.deviceName ?? tr.t('houseWhen.aDevice') });
}

/** Under the plan card's line of a house step. */
export function houseStepDetail(locale?: string | null): string {
  return coreTranslator(locale).t('houseStep.detail');
}

/** Whether a definition starts on a device in House. */
export function startedByHouse(definition: { triggers: readonly { kind: string }[] }): boolean {
  return definition.triggers.some((t) => t.kind === 'house');
}

/**
 * What a set of live definitions' house triggers follow, as `deviceId` → capability id → the states they name (`to`,
 * and `from` when given, as `houseStateKey`s; pure). Only a change into or out of one of those states matters to them.
 */
export function houseListenedOf(definitions: readonly unknown[]): Map<string, Map<string, Set<string>>> {
  const out = new Map<string, Map<string, Set<string>>>();
  for (const d of definitions) {
    const triggers = (d as { triggers?: unknown } | null)?.triggers;
    if (!Array.isArray(triggers)) continue;
    for (const t of triggers) {
      if (!t || typeof t !== 'object' || (t as { kind?: unknown }).kind !== 'house') continue;
      const inner = (
        t as { trigger?: { deviceId?: unknown; capabilityId?: unknown; to?: unknown; from?: unknown } }
      ).trigger;
      if (typeof inner?.deviceId !== 'string' || typeof inner.capabilityId !== 'string') continue;
      if (typeof inner.to !== 'string') continue;
      const caps = out.get(inner.deviceId) ?? new Map<string, Set<string>>();
      const states = caps.get(inner.capabilityId) ?? new Set<string>();
      states.add(houseStateKey(inner.to));
      if (typeof inner.from === 'string') states.add(houseStateKey(inner.from));
      caps.set(inner.capabilityId, states);
      out.set(inner.deviceId, caps);
    }
  }
  return out;
}
