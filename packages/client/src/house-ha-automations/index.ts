/**
 * Bringing Home Assistant’s automations into Whombat, in the apps (shared by web and phone, DOM-free): whether the
 * section is there for this viewer, a refusal’s code, cache invalidation, and every code the server sends phrased in
 * the viewer’s language, including the plain-words breakdown of what an automation does.
 *
 * React hooks live in `@whombat/client/house-ha-automations/react`.
 */
import type { QueryClient } from '@tanstack/query-core';
import {
  cronWords,
  HA_ALARM_ARMED_STATES,
  type HouseAllowlistRefusalCode,
  type HouseErrorCode,
  type HouseHaChange,
  type HouseHaHelperCurrent,
  type HouseHaPlainSummary,
  type HouseHaProposalStatus,
  type HouseHaReason,
  type HouseHaSummaryCondition,
  type HouseHaSummaryStep,
  type HouseHaSummaryTrigger,
  type HouseHaSwitchOffOutcome,
  houseAlarmStates,
  houseKnownStateWords,
  houseStateKey,
} from '@whombat/core';
import { coreTranslator, interpolate, resolveLanguage } from '@whombat/core/i18n';
import { HOUSE_HA_AUTOMATIONS_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { houseErrorWords } from '../house/format';
import { houseInventoryRefusal } from '../house-inventory/index';
import { ApiError } from '../http/errors';
import { clientTree } from '../i18n/catalog';
import { HOUSE_HA_AUTOMATIONS_WORDS } from '../i18n/messages/houseHaAutomations';
import { queryKeys } from '../query/keys';

export interface HouseHaAutomationsAvailableInput {
  /** Negotiated session protocol version. */
  protocol: ProtocolVersion | null | undefined;
  /** True only for the box owner: members never see Home Assistant’s automations. */
  owner: boolean;
}

/** Whether the Home Assistant automations section is there for this viewer on this box. */
export function houseHaAutomationsAvailable(input: HouseHaAutomationsAvailableInput): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_HA_AUTOMATIONS_MINOR);
}

/** The declared `HouseErrorCode` of a refused `house.haAutomations.*` op, or null. */
export function houseHaAutomationsRefusal(err: unknown): HouseErrorCode | null {
  return houseInventoryRefusal(err);
}

/** What a refusal names (a device, a scene), so its words can say which one. */
function refusalDetails(err: unknown): Record<string, unknown> {
  if (!(err instanceof ApiError)) return {};
  const direct = err.details as Record<string, unknown> | undefined;
  const body = (err.body as { error?: { details?: Record<string, unknown> } } | undefined)?.error?.details;
  return direct ?? body ?? {};
}

/** Re-reads the proposal and item pages, helpers, sequences, the inventory (what moved), and House scenes. */
export function invalidateHouseHaAutomations(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.haAutomations.read') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.haAutomations.detail') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.inventory.read') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.scenes') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.overview') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.room') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.automations.helpers') });
  void qc.invalidateQueries({ queryKey: queryKeys.scope('house.automations.sequences') });
}

type Words = ReturnType<typeof readWords>;

function readWords(locale?: string | null) {
  return clientTree(locale, HOUSE_HA_AUTOMATIONS_WORDS);
}

function numberText(locale: string, n: number): string {
  return new Intl.NumberFormat(locale === 'nl' ? 'nl-NL' : 'en-GB', { maximumFractionDigits: 2 }).format(n);
}

function durationText(w: Words, seconds: number): string {
  if (seconds % 3600 === 0) return w.summary.hours(seconds / 3600);
  if (seconds % 60 === 0) return w.summary.minutes(seconds / 60);
  return w.summary.seconds(seconds);
}

function withDuration(w: Words, text: string, seconds: number | undefined): string {
  return seconds ? interpolate(w.summary.forDuration, { text, duration: durationText(w, seconds) }) : text;
}

function listText(w: Words, items: readonly string[], joiner: 'and' | 'or' = 'and'): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} ${w.summary[joiner]} ${items.at(-1)}`;
}

/** Names in a short list: up to three, then how many more (“A, B, C and 2 more”). */
function foldedNames(w: Words, names: readonly string[]): string {
  if (names.length <= 3) return listText(w, names);
  return interpolate(w.summary.andMore, { names: names.slice(0, 3).join(', '), count: names.length - 3 });
}

/** A state as words (on, open, armed away, a number); one Whombat doesn't know as Home Assistant has it, in quotes. */
function stateText(lang: string, state: string): string {
  return houseKnownStateWords(state, lang) ?? `“${state}”`;
}

/** Whether the states are exactly every armed mode of an alarm (“on, in any mode”). */
function anyArmedMode(states: readonly string[]): boolean {
  const set = new Set(states.map(houseStateKey));
  return set.size === HA_ALARM_ARMED_STATES.length && HA_ALARM_ARMED_STATES.every((s) => set.has(s));
}

/** What a check needs beyond itself: each trigger's own words by its id, for “Started by …”. */
interface CheckContext {
  triggers: ReadonlyMap<string, string>;
}

function triggerText(w: Words, lang: string, t: HouseHaSummaryTrigger): string {
  const s = w.summary.trigger;
  const num = (n: number) => numberText(lang, n);
  let text: string;
  switch (t.kind) {
    case 'state':
      text = withDuration(
        w,
        t.from !== undefined
          ? interpolate(s.stateFrom, {
              target: t.targetName,
              from: stateText(lang, t.from),
              to: stateText(lang, t.to),
            })
          : interpolate(s.state, { target: t.targetName, to: stateText(lang, t.to) }),
        t.forSeconds,
      );
      break;
    case 'numeric': {
      const base =
        t.above !== undefined && t.below !== undefined
          ? interpolate(s.between, { target: t.targetName, above: num(t.above), below: num(t.below) })
          : t.above !== undefined
            ? interpolate(s.above, { target: t.targetName, above: num(t.above) })
            : interpolate(s.below, { target: t.targetName, below: num(t.below ?? 0) });
      text = withDuration(w, base, t.forSeconds);
      break;
    }
    case 'sun': {
      text =
        t.offsetMinutes === 0
          ? t.event === 'sunrise'
            ? s.sunrise
            : s.sunset
          : interpolate(t.event === 'sunrise' ? s.sunriseOffset : s.sunsetOffset, {
              offset: durationText(w, Math.abs(t.offsetMinutes) * 60),
              direction: t.offsetMinutes < 0 ? s.before : s.after,
            });
      break;
    }
    case 'schedule':
      text =
        t.scheduleKind === 'interval' && t.everyMinutes
          ? s.every(t.everyMinutes)
          : (cronWords(t.expr ?? '', lang) ?? s.cron);
      break;
    case 'event':
      text = t.eventKind
        ? interpolate(s.eventKind, { target: t.targetName, event: t.eventKind })
        : interpolate(s.event, { target: t.targetName });
      break;
    case 'presence': {
      const base =
        t.event === 'everyone_away'
          ? s.everyoneAway
          : t.event === 'first_home'
            ? s.firstHome
            : t.personName
              ? interpolate(t.event === 'arrives' ? s.arrives : s.leaves, { person: t.personName })
              : t.event === 'arrives'
                ? s.someoneArrives
                : s.someoneLeaves;
      text = withDuration(w, base, t.forSeconds);
      break;
    }
    case 'helper': {
      const helper = t.helperName;
      let base: string;
      if (t.change === 'timer') base = interpolate(s.timer[t.event ?? 'finished'], { helper });
      else if (t.change === 'mode') {
        base =
          t.to === undefined
            ? interpolate(s.helperChanges, { helper })
            : interpolate(t.to ? s.helperOn : s.helperOff, { helper });
      } else if (t.change === 'schedule') {
        base =
          t.to === undefined
            ? interpolate(s.helperChanges, { helper })
            : interpolate(t.to ? s.helperScheduleOn : s.helperScheduleOff, { helper });
      } else if (t.change === 'datetime_at') {
        if (t.days?.length) {
          const names = t.days.map((d) => w.summary.days[String(d) as keyof typeof w.summary.days]);
          base = interpolate(s.helperDatetimeAtDays, { helper, days: listText(w, names) });
        } else {
          base = interpolate(s.helperDatetimeAt, { helper });
        }
      } else if (t.change === 'select' || t.change === 'text' || t.change === 'datetime') {
        base =
          t.toText === undefined
            ? interpolate(s.helperChanges, { helper })
            : t.toText === ''
              ? interpolate(s.helperEmpty, { helper })
              : interpolate(s.helperIs, { helper, value: t.toText });
      } else if (t.equals !== undefined) {
        base = interpolate(s.helperEquals, { helper, value: num(t.equals) });
      } else if (t.above !== undefined && t.below !== undefined) {
        base = interpolate(s.helperBetween, { helper, above: num(t.above), below: num(t.below) });
      } else if (t.above !== undefined) base = interpolate(s.helperAbove, { helper, above: num(t.above) });
      else if (t.below !== undefined) base = interpolate(s.helperBelow, { helper, below: num(t.below) });
      else base = interpolate(s.helperChanges, { helper });
      text = withDuration(w, base, t.forSeconds);
      break;
    }
  }
  // Never its id: the person never named it. “Started by …” says the trigger's own words instead.
  return text;
}

function conditionText(w: Words, lang: string, c: HouseHaSummaryCondition, ctx: CheckContext): string {
  const s = w.summary.condition;
  const num = (n: number) => numberText(lang, n);
  switch (c.kind) {
    case 'state': {
      if (houseAlarmStates(c.values) && anyArmedMode(c.values)) {
        return interpolate(c.negated ? s.alarmNotArmed : s.alarmArmed, { target: c.targetName });
      }
      const values = listText(
        w,
        c.values.map((v) => stateText(lang, v)),
        'or',
      );
      return interpolate(c.negated ? s.isNot : s.is, { target: c.targetName, values });
    }
    case 'numeric':
      if (c.above !== undefined && c.below !== undefined) {
        return interpolate(c.negated ? s.notBetween : s.between, {
          target: c.targetName,
          above: num(c.above),
          below: num(c.below),
        });
      }
      if (c.above !== undefined) {
        return interpolate(c.negated ? s.notAbove : s.above, { target: c.targetName, above: num(c.above) });
      }
      return interpolate(c.negated ? s.notBelow : s.below, {
        target: c.targetName,
        below: num(c.below ?? 0),
      });
    case 'presence':
      if (c.match === 'anyone_home') return s.anyoneHome;
      if (c.match === 'everyone_away') return s.everyoneAway;
      return interpolate(c.match === 'person_home' ? s.personHome : s.personAway, {
        person: c.personName ?? '',
      });
    case 'time': {
      const parts: string[] = [];
      const after = c.after ?? c.afterHelperName;
      const before = c.before ?? c.beforeHelperName;
      if (after && before) parts.push(interpolate(s.timeBetween, { after, before }));
      else if (after) parts.push(interpolate(s.after, { time: after }));
      else if (before) parts.push(interpolate(s.before, { time: before }));
      if (c.days?.length) {
        const names = c.days.map((d) => w.summary.days[String(d) as keyof typeof w.summary.days]);
        parts.push(interpolate(s.onDays, { days: listText(w, names) }));
      }
      if (c.months?.length) {
        const names = c.months.map((m) => w.summary.months[String(m) as keyof typeof w.summary.months]);
        const months = listText(w, names);
        if (c.negated && parts.length === 0) {
          return interpolate(s.notInMonths, { months });
        }
        parts.push(interpolate(s.inMonths, { months }));
      }
      const joined = parts.join(' · ');
      return c.negated && joined ? interpolate(s.notTime, { time: joined }) : joined;
    }
    case 'trigger': {
      // The trigger's own words (“Front door becomes open”), never the id the person never named.
      const named = [...new Set(c.ids.map((id) => ctx.triggers.get(id)))];
      const ids = listText(
        w,
        named.map((t) => (t ? `“${t}”` : s.someTrigger)),
        'or',
      );
      return interpolate(c.negated ? s.notTrigger : s.trigger, { ids });
    }
    case 'sun': {
      if (c.is) return c.is === 'day' ? s.day : s.night;
      const parts: string[] = [];
      if (c.after) parts.push(interpolate(s.afterSun, { sun: s[c.after] }));
      if (c.before) parts.push(interpolate(s.beforeSun, { sun: s[c.before] }));
      return parts.join(' · ');
    }
    case 'helper': {
      const helper = c.helperName;
      if (c.check === 'mode') return interpolate(c.is === false ? s.helperOff : s.helperOn, { helper });
      if (c.check === 'schedule') {
        return interpolate(c.is === false ? s.helperScheduleOff : s.helperScheduleOn, { helper });
      }
      if (c.check === 'timer') {
        return interpolate(s.helperTimer, {
          helper,
          status: w.summary.helperValue.timer[c.status ?? 'running'],
        });
      }
      if (c.check === 'select' || c.check === 'text') {
        const formatted = (c.values ?? []).map((v) => (v === '' ? s.emptyValue : `“${v}”`));
        return interpolate(c.negated ? s.helperValuesNot : s.helperValues, {
          helper,
          values: listText(w, formatted, 'or'),
        });
      }
      if (c.check === 'datetime') {
        if (c.relation === 'after') return interpolate(s.helperDatetimeAfter, { helper });
        if (c.relation === 'before') return interpolate(s.helperDatetimeBefore, { helper });
        return interpolate(c.negated ? s.helperValuesNot : s.helperValues, {
          helper,
          values: listText(w, c.values ?? [], 'or'),
        });
      }
      if (c.equals !== undefined) return interpolate(s.helperEquals, { helper, value: num(c.equals) });
      if (c.above !== undefined && c.below !== undefined) {
        return interpolate(s.helperBetween, { helper, above: num(c.above), below: num(c.below) });
      }
      if (c.above !== undefined) return interpolate(s.helperAbove, { helper, above: num(c.above) });
      return interpolate(s.helperBelow, { helper, below: num(c.below ?? 0) });
    }
    case 'logic': {
      if (c.operator === 'any' && c.checks && c.checks.length > 0) {
        const items = c.checks.map((sub) => conditionText(w, lang, sub, ctx));
        return interpolate(s.anyChecks, { checks: listText(w, items, 'or') });
      }
      return s[c.operator](c.count);
    }
    case 'wait_timed_out':
      return c.negated ? s.waitCame : s.waitTimedOut;
  }
}

/**
 * Checks that must all hold, each in words. Two or more devices next to each other that must each not be in the same
 * state read as one “none of these” (“None of these is on: Smoke hall, Smoke attic”).
 */
function checkTexts(
  w: Words,
  lang: string,
  checks: readonly HouseHaSummaryCondition[],
  ctx: CheckContext,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < checks.length; ) {
    const c = checks[i] as HouseHaSummaryCondition;
    const key = (x: HouseHaSummaryCondition | undefined) =>
      x?.kind === 'state' && x.negated && !(houseAlarmStates(x.values) && anyArmedMode(x.values))
        ? x.values.join('\u0000')
        : null;
    const k = key(c);
    let j = i + 1;
    while (k !== null && j < checks.length && key(checks[j]) === k) j++;
    if (k !== null && c.kind === 'state' && j - i >= 2) {
      const names = checks.slice(i, j).map((x) => (x.kind === 'state' ? x.targetName : ''));
      out.push(
        interpolate(w.summary.condition.noneOf, {
          values: listText(
            w,
            c.values.map((v) => stateText(lang, v)),
            'or',
          ),
          names: foldedNames(w, names),
        }),
      );
    } else {
      out.push(conditionText(w, lang, c, ctx));
      j = i + 1;
    }
    i = j;
  }
  return out;
}

/** Checks that must all hold, as one phrase. */
function checksText(
  w: Words,
  lang: string,
  checks: readonly HouseHaSummaryCondition[],
  ctx: CheckContext,
): string {
  return listText(w, checkTexts(w, lang, checks, ctx));
}

function stepText(w: Words, lang: string, step: HouseHaSummaryStep, ctx: CheckContext): string {
  const s = w.summary.step;
  const num = (n: number) => numberText(lang, n);
  switch (step.kind) {
    case 'capability': {
      const target = step.targetName;
      const cmd = step.command;
      let text: string;
      switch (cmd.kind) {
        case 'turn_on':
          text =
            cmd.rgb !== undefined
              ? interpolate(cmd.white !== undefined ? s.turnOnColorWhite : s.turnOnColor, { target })
              : cmd.brightness !== undefined
                ? interpolate(s.turnOnBrightness, { target, brightness: num(cmd.brightness) })
                : interpolate(s.turnOn, { target });
          break;
        case 'turn_off':
          text = interpolate(s.turnOff, { target });
          break;
        case 'toggle':
          text = interpolate(s.toggle, { target });
          break;
        case 'set_brightness':
          text = interpolate(s.brightness, { target, brightness: num(cmd.brightness) });
          break;
        case 'set_color_temp':
          text = interpolate(s.colorTemp, { target, kelvin: String(cmd.colorTempK) });
          break;
        case 'set_color':
          text = interpolate(cmd.white !== undefined ? s.colorWithWhite : s.color, { target });
          break;
        case 'set_cover':
          text =
            cmd.command === 'open'
              ? interpolate(s.coverOpen, { target })
              : cmd.command === 'close'
                ? interpolate(s.coverClose, { target })
                : cmd.command === 'stop'
                  ? interpolate(s.coverStop, { target })
                  : interpolate(s.coverPosition, { target, position: num(cmd.position ?? 0) });
          break;
        case 'set_temperature':
          text = interpolate(s.temperature, { target, temperature: num(cmd.temperature) });
          break;
        case 'set_climate_mode':
          text = interpolate(s.climateMode, { target, mode: cmd.mode });
          break;
        case 'set_media':
          if (cmd.source !== undefined) {
            text = interpolate(s.mediaSource, { target, source: cmd.source });
          } else if (cmd.volume !== undefined) {
            text = interpolate(s.mediaVolume, { target, volume: num(cmd.volume) });
          } else {
            const mediaByCommand = {
              play: s.mediaPlay,
              pause: s.mediaPause,
              next: s.mediaNext,
              previous: s.mediaPrevious,
              mute: s.mediaMute,
              unmute: s.mediaUnmute,
            } as const;
            text = interpolate(cmd.command ? mediaByCommand[cmd.command] : s.door, { target });
          }
          break;
        case 'press':
          text = interpolate(s.press, { target });
          break;
        case 'activate_scene':
          text = interpolate(s.activateScene, { target });
          break;
        case 'set_value':
          text = interpolate(s.setValue, {
            target,
            value: typeof cmd.value === 'number' ? num(cmd.value) : cmd.value,
          });
          break;
        case 'door':
          text =
            cmd.command === 'lock' ? interpolate(s.doorLock, { target }) : interpolate(s.door, { target });
          break;
        default:
          text = interpolate(s.door, { target });
      }
      return withDuration(w, text, step.durationSeconds);
    }
    case 'scene':
      return interpolate(s.scene, { scene: step.sceneName });
    case 'sequence':
      return interpolate(s.sequence, { sequence: step.sequenceName });
    case 'helper': {
      const op = step.operation;
      if (op.op === 'text_set' && op.value === '') {
        return interpolate(s.helper.text_clear, { helper: step.helperName });
      }
      const value =
        op.op === 'number_set'
          ? num(op.value)
          : op.op === 'select_option'
            ? op.option
            : op.op === 'text_set' || op.op === 'datetime_set'
              ? op.value
              : '';
      return interpolate(s.helper[op.op], { helper: step.helperName, value });
    }
    case 'wait':
      return interpolate(s.wait, { duration: durationText(w, step.seconds) });
    case 'notify': {
      const message = step.parts?.length
        ? step.parts
            .map((p) => {
              if (p.kind === 'text') return p.text;
              const tr = coreTranslator(lang);
              if (p.field === 'room') return tr.t('houseAuto.step.triggerRoom');
              if (p.field === 'name_and_room') return tr.t('houseAuto.step.triggerDeviceAndRoom');
              return tr.t('houseAuto.step.triggerDevice');
            })
            .join('')
            .replace(/ {2,}/g, ' ')
            .trim()
        : step.message;
      return interpolate(s.notify, { message });
    }
    case 'condition':
      return interpolate(s.onlyGoOnIf, { checks: checksText(w, lang, step.conditions, ctx) });
    case 'wait_for': {
      const what = step.condition
        ? conditionText(w, lang, step.condition, ctx)
        : listText(
            w,
            step.triggers.map((t) => triggerText(w, lang, t)),
            'or',
          );
      return interpolate(step.continueOnTimeout ? s.waitFor : s.waitForOrStop, {
        what,
        duration: durationText(w, step.timeoutSeconds),
      });
    }
    case 'branch':
      return interpolate(step.first ? s.branchFirst : s.branchNext, {
        checks: checksText(w, lang, step.conditions, ctx),
      });
    case 'otherwise':
      return s.otherwise;
    case 'repeat':
      if (step.while) return interpolate(s.repeatWhile, { checks: checksText(w, lang, step.while, ctx) });
      if (step.until) return interpolate(s.repeatUntil, { checks: checksText(w, lang, step.until, ctx) });
      return s.repeatCount(step.count ?? 1);
  }
}

function helperNowText(w: Words, lang: string, current: HouseHaHelperCurrent): string {
  const v = w.summary.helperValue;
  let value: string;
  switch (current.kind) {
    case 'mode':
      value = current.option ?? (current.on ? v.on : v.off);
      break;
    case 'number':
      value = `${numberText(lang, current.value)}${current.unit ? ` ${current.unit}` : ''}`;
      break;
    case 'timer':
      value = `${v.timer[current.status]} · ${durationText(w, current.durationSeconds)}`;
      break;
    case 'select':
      value = current.option;
      break;
    case 'text':
      value = current.value || v.empty;
      break;
    case 'datetime':
      value = current.value ?? v.empty;
      break;
    case 'schedule': {
      const status = current.on ? v.active : v.inactive;
      value = current.blockCount > 0 ? `${status} · ${v.blocks(current.blockCount)}` : status;
      break;
    }
    default:
      value = current.state;
  }
  return interpolate(w.helperNow, { value });
}

export interface HouseHaSummaryText {
  triggers: string[];
  conditions: string[];
  steps: string[];
  /** The same steps with how far each is indented: the steps of a branch or loop sit one deeper than its head. */
  stepLines: Array<{ text: string; depth: number }>;
  /** A helper’s value when Home Assistant was read (“Now: on”), or null. */
  helperNow: string | null;
}

/** The Home Assistant automations section’s words, and every server code phrased, in a locale. */
export function houseHaAutomationsText(locale?: string | null) {
  const w = readWords(locale);
  const lang = resolveLanguage(locale);
  return {
    ...w,
    readAt: (time: string) => interpolate(w.readAt, { time }),
    alarmPanelLabel: (name: string) => interpolate(w.alarmPanel.label, { name }),
    haName: (name: string) => interpolate(w.haName, { name }),
    alsoNeeds: (names: readonly string[]) => interpolate(w.alsoNeeds, { names: listText(w, names) }),
    bothOnSince: (time: string) => interpolate(w.bothOnSince, { time }),
    removeConfirm: (name: string) => interpolate(w.removeConfirm, { name }),
    statusLabel: (status: HouseHaProposalStatus) => w.status[status],
    /** One reason it stays in Home Assistant; an allowlist refusal says exactly which rule. */
    reasonText: (reason: Pick<HouseHaReason, 'code' | 'allowlistCode'>) =>
      reason.allowlistCode ? w.allowlist[reason.allowlistCode] : w.reasons[reason.code],
    allowlistText: (code: HouseAllowlistRefusalCode) => w.allowlist[code],
    /**
     * One change it makes; a helper copy names what in Home Assistant keeps using the original, and a notification
     * names the phone settings it leaves out.
     */
    changeText: (change: Pick<HouseHaChange, 'code' | 'names'>) => {
      const names =
        change.names && change.names.length > 0
          ? listText(
              w,
              change.names.map((n) => `“${n}”`),
            )
          : null;
      if (names && change.code === 'helper_copied') return interpolate(w.helperCopiedUsedBy, { names });
      if (names && change.code === 'notify_detail_omitted')
        return interpolate(w.notifyDetailOmittedNames, { names });
      if (names && change.code === 'scene_locks_to_steps')
        return interpolate(w.sceneLocksToStepsNames, { names });
      return w.changes[change.code];
    },
    switchOutcomeText: (outcome: HouseHaSwitchOffOutcome) => w.switchOutcome[outcome],
    /** A refused op in words (`failed` when the server sent no known code). */
    refusalText: (err: unknown) => {
      const code = houseHaAutomationsRefusal(err);
      const details = refusalDetails(err);
      const named = (key: string) =>
        typeof details[key] === 'string' && details[key] ? (details[key] as string) : null;
      if (code === 'device_not_writable') {
        const device = named('deviceName');
        const why = details.why;
        if (why === 'gone') return device ? interpolate(w.refusals.gone, { device }) : w.refusals.goneUnnamed;
        if (device && (why === 'look_only' || why === 'read_only'))
          return interpolate(w.refusals[why], { device });
      }
      if (code === 'uses_scene') {
        const scene = named('sceneName');
        if (scene) return interpolate(w.refusals.uses_scene, { scene });
      }
      if (code && code in w.errors) return w.errors[code as keyof typeof w.errors];
      return houseErrorWords(code, lang) ?? w.errors.failed;
    },
    describeSummary: (summary: HouseHaPlainSummary): HouseHaSummaryText => {
      const triggers = summary.triggers.map((t) => triggerText(w, lang, t));
      const ctx: CheckContext = {
        triggers: new Map(
          summary.triggers.flatMap((t, i) =>
            t.triggerId ? [[t.triggerId, triggers[i] ?? ''] as const] : [],
          ),
        ),
      };
      const stepLines = summary.steps.map((s) => ({ text: stepText(w, lang, s, ctx), depth: s.depth ?? 0 }));
      return {
        triggers,
        conditions: checkTexts(w, lang, summary.conditions, ctx),
        steps: stepLines.map((l) => l.text),
        stepLines,
        helperNow: summary.helperCurrent ? helperNowText(w, lang, summary.helperCurrent) : null,
      };
    },
  };
}

/** The proposal's groups in the order the list shows them. */
export const HOUSE_HA_GROUP_ORDER: readonly HouseHaProposalStatus[] = [
  'can_move',
  'can_move_with_changes',
  'stays_in_ha',
];

/**
 * What the owner can do right where a reason shows, when an automation stays only because of how a device is set up:
 * mark an unmarked switch or cover (`mark`), or place an unplaced device or mark one that is only for the owner
 * (`place_or_mark`). Null for every other reason, and for a reason that doesn't name its House device.
 */
export function houseHaFix(
  reason: Pick<HouseHaReason, 'code' | 'allowlistCode' | 'deviceId' | 'targetName'>,
): { deviceId: string; name: string; kind: 'mark' | 'place_or_mark' } | null {
  if (reason.code !== 'allowlist_refused' || !reason.deviceId) return null;
  const name = reason.targetName ?? '';
  if (reason.allowlistCode === 'switch_unmarked' || reason.allowlistCode === 'cover_unmarked') {
    return { deviceId: reason.deviceId, name, kind: 'mark' };
  }
  if (reason.allowlistCode === 'owner_only_capability') {
    return { deviceId: reason.deviceId, name, kind: 'place_or_mark' };
  }
  return null;
}
