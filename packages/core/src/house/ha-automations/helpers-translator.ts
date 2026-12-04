/**
 * Translates Home Assistant helpers (`input_boolean`, `input_number`, `input_select`, `timer`)
 * into Whombat's `HouseHelperDefinition` + current `HouseHelperState`, and explains why
 * unsupported helper kinds stay in Home Assistant.
 */
import type { HouseHaChange, HouseHaReason, RawHaStoredHelper } from '../../domain/house-ha-automations.js';
import { evaluateScheduleHelper, normalizeHelperDatetimeValue } from '../automations/helpers.js';
import {
  type HouseDatetimeHelperMode,
  type HouseHelperDefinition,
  HouseHelperDefinition as HouseHelperDefinitionSchema,
  type HouseHelperId,
  type HouseHelperState,
  type HouseScheduleHelperBlock,
  type HouseWeekday,
  MAX_DURATION_SECONDS,
  parseScheduleClockMinutes,
} from '../automations/model.js';
import { parseHaDurationSeconds, stablePreviewId } from './duration.js';
import type { HouseHaTranslationContext, TranslatedHaHelper } from './types.js';

const ON_OPTION_WORDS = new Set([
  'on',
  'true',
  'yes',
  'active',
  'enabled',
  'home',
  'open',
  'night',
  'away',
  'aan',
  'ja',
]);
const OFF_OPTION_WORDS = new Set(['off', 'false', 'no', 'inactive', 'disabled', 'closed', 'uit', 'nee']);

function pickTwoOptionMapping(options: readonly [string, string]): {
  off: string;
  on: string;
  first: string;
} {
  const [a, b] = options;
  const al = a.trim().toLowerCase();
  const bl = b.trim().toLowerCase();
  // `first` keeps Home Assistant's order, so `select_first` and `select_last` pick by position, not by meaning.
  if (ON_OPTION_WORDS.has(al) && !ON_OPTION_WORDS.has(bl)) return { off: b, on: a, first: a };
  if (OFF_OPTION_WORDS.has(bl) && !OFF_OPTION_WORDS.has(al)) return { off: b, on: a, first: a };
  // Default: first option is the resting/off state, second is the active/on state.
  return { off: a, on: b, first: a };
}

function finiteNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

const SCHEDULE_WEEKDAYS: Readonly<Record<string, HouseWeekday>> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseScheduleClock(raw: unknown): { hhmm: string; rounded: boolean } | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (s === '24:00' || s === '24:00:00') return { hhmm: '24:00', rounded: false };
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(s);
  if (!m) return null;
  const sec = m[3] ? Number(m[3]) : 0;
  if (m[1] === '23' && m[2] === '59' && sec === 59) return { hhmm: '24:00', rounded: true };
  return { hhmm: `${m[1]}:${m[2]}`, rounded: sec !== 0 };
}

function parseScheduleBlocksFromAttrs(
  attrs: Record<string, unknown>,
  changes: HouseHaChange[],
  haEntityId: string,
  name: string,
): HouseScheduleHelperBlock[] | null {
  const source =
    attrs.schedule && typeof attrs.schedule === 'object' && !Array.isArray(attrs.schedule)
      ? (attrs.schedule as Record<string, unknown>)
      : attrs;
  let sawAnyDay = false;
  const blocks: HouseScheduleHelperBlock[] = [];
  for (const [dayName, dayNum] of Object.entries(SCHEDULE_WEEKDAYS)) {
    if (!(dayName in source)) continue;
    sawAnyDay = true;
    const rawList = source[dayName];
    if (!Array.isArray(rawList)) return null;
    for (const item of rawList) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const rec = item as Record<string, unknown>;
      const from = parseScheduleClock(rec.from);
      const to = parseScheduleClock(rec.to);
      if (!from || !to) return null;
      if (parseScheduleClockMinutes(from.hhmm) >= parseScheduleClockMinutes(to.hhmm)) return null;
      if (from.rounded || to.rounded) {
        changes.push({
          code: 'time_seconds_rounded',
          entityId: haEntityId,
          targetName: name,
          from: `${String(rec.from)}–${String(rec.to)}`,
          to: `${from.hhmm}–${to.hhmm}`,
        });
      }
      blocks.push({ day: dayNum, from: from.hhmm, to: to.hhmm });
    }
  }
  if (!sawAnyDay || blocks.length > 168) return null;
  return blocks;
}

function extractDatetimeInitial(
  mode: HouseDatetimeHelperMode,
  rawState: string | null,
  attrs: Record<string, unknown>,
): string | null {
  if (rawState) {
    const trimmed = rawState.trim();
    if (trimmed && trimmed !== 'unknown' && trimmed !== 'unavailable') {
      const normalized = normalizeHelperDatetimeValue(mode, trimmed);
      if (normalized) return normalized;
    }
  }
  const y = finiteNum(attrs.year);
  const mo = finiteNum(attrs.month);
  const d = finiteNum(attrs.day);
  const h = finiteNum(attrs.hour);
  const mi = finiteNum(attrs.minute);
  const s = finiteNum(attrs.second) ?? 0;
  if (mode === 'date' && y !== null && mo !== null && d !== null) {
    return normalizeHelperDatetimeValue(
      'date',
      `${String(Math.trunc(y)).padStart(4, '0')}-${pad2(Math.trunc(mo))}-${pad2(Math.trunc(d))}`,
    );
  }
  if (mode === 'time' && h !== null && mi !== null) {
    return normalizeHelperDatetimeValue(
      'time',
      `${pad2(Math.trunc(h))}:${pad2(Math.trunc(mi))}:${pad2(Math.trunc(s))}`,
    );
  }
  if (mode === 'datetime' && y !== null && mo !== null && d !== null && h !== null && mi !== null) {
    return normalizeHelperDatetimeValue(
      'datetime',
      `${String(Math.trunc(y)).padStart(4, '0')}-${pad2(Math.trunc(mo))}-${pad2(Math.trunc(d))} ${pad2(Math.trunc(h))}:${pad2(Math.trunc(mi))}:${pad2(Math.trunc(s))}`,
    );
  }
  return null;
}

function allocateHelperId(ctx: HouseHaTranslationContext, haEntityId: string): HouseHelperId {
  const existing = ctx.existingImports?.find(
    (imp) => imp.itemKind === 'helper' && imp.haEntityId.toLowerCase() === haEntityId.toLowerCase(),
  );
  if (existing) return existing.whombatId as HouseHelperId;
  if (ctx.allocateId) return ctx.allocateId('helper', haEntityId) as HouseHelperId;
  return stablePreviewId('hhp', haEntityId) as HouseHelperId;
}

/** Translates one Home Assistant helper snapshot into a Whombat house helper (with its current value). */
export function translateHaHelper(
  helper: RawHaStoredHelper,
  ctx: HouseHaTranslationContext,
): TranslatedHaHelper {
  const haEntityId = helper.entityId.trim().toLowerCase();
  const name = helper.name.trim().slice(0, 120) || haEntityId;
  const attrs = helper.attributes ?? {};
  const changes: HouseHaChange[] = [];
  const reasons: HouseHaReason[] = [];

  if (helper.kind === 'input_boolean') {
    const id = allocateHelperId(ctx, haEntityId);
    const isOn = helper.state?.trim().toLowerCase() === 'on';
    const def = HouseHelperDefinitionSchema.parse({
      kind: 'mode',
      id,
      name,
      initial: isOn,
    });
    const state: HouseHelperState = { kind: 'mode', on: isOn, changedAt: ctx.nowMs };
    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: 'can_move',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: null,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'mode',
        helperCurrent: { kind: 'mode', on: isOn },
      },
    };
  }

  if (helper.kind === 'input_number') {
    const id = allocateHelperId(ctx, haEntityId);
    const min = finiteNum(attrs.min) ?? 0;
    const max = finiteNum(attrs.max) ?? 100;
    if (min > max) {
      reasons.push({ code: 'invalid_helper_bounds', entityId: haEntityId, targetName: name });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: { triggers: [], conditions: [], steps: [], helperKind: 'number', helperCurrent: null },
      };
    }
    const rawStep = finiteNum(attrs.step);
    const step = rawStep !== null && rawStep > 0 ? rawStep : undefined;
    const unitRaw = typeof attrs.unit_of_measurement === 'string' ? attrs.unit_of_measurement.trim() : '';
    const unit = unitRaw ? unitRaw.slice(0, 32) : undefined;
    const parsedCurrent = finiteNum(helper.state);
    let current = parsedCurrent ?? min;
    if (current < min || current > max) {
      const clamped = Math.min(max, Math.max(min, current));
      changes.push({
        code: 'helper_current_value_clamped',
        entityId: haEntityId,
        targetName: name,
        from: String(current),
        to: String(clamped),
      });
      current = clamped;
    }
    const def = HouseHelperDefinitionSchema.parse({
      kind: 'number',
      id,
      name,
      min,
      max,
      ...(step !== undefined ? { step } : {}),
      ...(unit !== undefined ? { unit } : {}),
      initial: current,
    });
    const state: HouseHelperState = { kind: 'number', value: current, changedAt: ctx.nowMs };
    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: changes.length > 0 ? 'can_move_with_changes' : 'can_move',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: null,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'number',
        helperCurrent: { kind: 'number', value: current, ...(unit ? { unit } : {}) },
      },
    };
  }

  if (helper.kind === 'timer') {
    const id = allocateHelperId(ctx, haEntityId);
    const durParsed = parseHaDurationSeconds(attrs.duration);
    if (!durParsed.ok || durParsed.seconds < 1 || durParsed.seconds > MAX_DURATION_SECONDS) {
      reasons.push({
        code: 'duration_out_of_range',
        entityId: haEntityId,
        targetName: name,
        detail: typeof attrs.duration === 'string' ? attrs.duration.slice(0, 80) : undefined,
      });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: { triggers: [], conditions: [], steps: [], helperKind: 'timer', helperCurrent: null },
      };
    }
    const defaultDurationSeconds = durParsed.seconds;
    const def = HouseHelperDefinitionSchema.parse({
      kind: 'timer',
      id,
      name,
      defaultDurationSeconds,
    });

    const rawStatus = helper.state?.trim().toLowerCase() ?? 'idle';
    let state: HouseHelperState;
    if (rawStatus === 'active') {
      const finishesAtRaw =
        typeof attrs.finishes_at === 'string' ? Date.parse(attrs.finishes_at) : Number.NaN;
      const remParsed = parseHaDurationSeconds(attrs.remaining);
      const endsAt =
        Number.isFinite(finishesAtRaw) && finishesAtRaw > ctx.nowMs
          ? Math.round(finishesAtRaw)
          : ctx.nowMs + (remParsed.ok ? remParsed.seconds : defaultDurationSeconds) * 1000;
      state = {
        kind: 'timer',
        status: 'running',
        durationSeconds: defaultDurationSeconds,
        endsAt,
        remainingMs: null,
        changedAt: ctx.nowMs,
      };
    } else if (rawStatus === 'paused') {
      const remParsed = parseHaDurationSeconds(attrs.remaining);
      const remainingMs = (remParsed.ok ? remParsed.seconds : defaultDurationSeconds) * 1000;
      state = {
        kind: 'timer',
        status: 'paused',
        durationSeconds: defaultDurationSeconds,
        endsAt: null,
        remainingMs,
        changedAt: ctx.nowMs,
      };
    } else {
      state = {
        kind: 'timer',
        status: 'idle',
        durationSeconds: defaultDurationSeconds,
        endsAt: null,
        remainingMs: null,
        changedAt: ctx.nowMs,
      };
    }

    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: 'can_move',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: null,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'timer',
        helperCurrent: { kind: 'timer', status: state.status, durationSeconds: defaultDurationSeconds },
      },
    };
  }

  if (helper.kind === 'input_select') {
    const rawOptions = Array.isArray(attrs.options)
      ? attrs.options
          .filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
          .map((o) => o.trim().slice(0, 120))
      : [];
    const uniqueOptions = [...new Set(rawOptions)];
    if (uniqueOptions.length < 2 || uniqueOptions.length > 64) {
      reasons.push({
        code: 'helper_select_multi_option',
        entityId: haEntityId,
        targetName: name,
        detail: String(uniqueOptions.length),
      });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: {
          triggers: [],
          conditions: [],
          steps: [],
          helperKind: null,
          helperCurrent: helper.state ? { kind: 'state', state: helper.state.slice(0, 200) } : null,
        },
      };
    }

    if (uniqueOptions.length >= 3) {
      const id = allocateHelperId(ctx, haEntityId);
      const rawCurrent = helper.state?.trim() ?? '';
      const matched =
        uniqueOptions.find((o) => o === rawCurrent) ??
        uniqueOptions.find((o) => o.toLowerCase() === rawCurrent.toLowerCase()) ??
        (uniqueOptions[0] as string);
      const def = HouseHelperDefinitionSchema.parse({
        kind: 'select',
        id,
        name,
        options: uniqueOptions,
        initial: matched,
      });
      const state: HouseHelperState = { kind: 'select', option: matched, changedAt: ctx.nowMs };
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'can_move',
        changes,
        reasons,
        definition: def,
        initialState: state,
        selectOptionMap: null,
        summary: {
          triggers: [],
          conditions: [],
          steps: [],
          helperKind: 'select',
          helperCurrent: { kind: 'select', option: matched },
        },
      };
    }

    const id = allocateHelperId(ctx, haEntityId);
    const optionMap = pickTwoOptionMapping([uniqueOptions[0] as string, uniqueOptions[1] as string]);
    const currentText = helper.state?.trim() ?? optionMap.off;
    const isOn = currentText.toLowerCase() === optionMap.on.toLowerCase();
    changes.push({
      code: 'input_select_to_mode',
      entityId: haEntityId,
      targetName: name,
      from: optionMap.off,
      to: optionMap.on,
    });
    const def: HouseHelperDefinition = HouseHelperDefinitionSchema.parse({
      kind: 'mode',
      id,
      name,
      initial: isOn,
    });
    const state: HouseHelperState = { kind: 'mode', on: isOn, changedAt: ctx.nowMs };
    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: 'can_move_with_changes',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: optionMap,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'mode',
        helperCurrent: {
          kind: 'mode',
          on: isOn,
          option: (isOn ? optionMap.on : optionMap.off).slice(0, 120),
        },
      },
    };
  }

  if (helper.kind === 'counter') {
    const id = allocateHelperId(ctx, haEntityId);
    const min = finiteNum(attrs.minimum) ?? -1_000_000;
    const max = finiteNum(attrs.maximum) ?? 1_000_000;
    if (min > max) {
      reasons.push({ code: 'invalid_helper_bounds', entityId: haEntityId, targetName: name });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: { triggers: [], conditions: [], steps: [], helperKind: 'number', helperCurrent: null },
      };
    }
    const rawStep = finiteNum(attrs.step);
    const step = rawStep !== null && rawStep > 0 ? rawStep : 1;
    const initialRaw = finiteNum(attrs.initial) ?? 0;
    const initial = Math.min(max, Math.max(min, initialRaw));
    const parsedCurrent = finiteNum(helper.state);
    let current = parsedCurrent ?? initial;
    if (current < min || current > max) {
      const clamped = Math.min(max, Math.max(min, current));
      changes.push({
        code: 'helper_current_value_clamped',
        entityId: haEntityId,
        targetName: name,
        from: String(current),
        to: String(clamped),
      });
      current = clamped;
    }
    const def = HouseHelperDefinitionSchema.parse({
      kind: 'number',
      id,
      name,
      min,
      max,
      step,
      initial,
    });
    const state: HouseHelperState = { kind: 'number', value: current, changedAt: ctx.nowMs };
    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: changes.length > 0 ? 'can_move_with_changes' : 'can_move',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: null,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'number',
        helperCurrent: { kind: 'number', value: current },
      },
    };
  }

  if (helper.kind === 'input_text') {
    const mode = typeof attrs.mode === 'string' ? attrs.mode.trim().toLowerCase() : 'text';
    if (mode === 'password') {
      reasons.push({
        code: 'unsupported_helper_kind',
        entityId: haEntityId,
        targetName: name,
        platform: 'input_text:password',
      });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: { triggers: [], conditions: [], steps: [], helperKind: null, helperCurrent: null },
      };
    }
    const minLength = Math.max(0, Math.min(255, Math.trunc(finiteNum(attrs.min) ?? 0)));
    const maxLength = Math.max(1, Math.min(255, Math.trunc(finiteNum(attrs.max) ?? 100)));
    if (minLength > maxLength) {
      reasons.push({ code: 'invalid_helper_bounds', entityId: haEntityId, targetName: name });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: { triggers: [], conditions: [], steps: [], helperKind: 'text', helperCurrent: null },
      };
    }
    const id = allocateHelperId(ctx, haEntityId);
    const rawState =
      typeof helper.state === 'string' && helper.state !== 'unknown' && helper.state !== 'unavailable'
        ? helper.state
        : '';
    const current = rawState.slice(0, maxLength);
    const def = HouseHelperDefinitionSchema.parse({
      kind: 'text',
      id,
      name,
      minLength,
      maxLength,
      initial: current,
    });
    const state: HouseHelperState = { kind: 'text', value: current, changedAt: ctx.nowMs };
    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: 'can_move',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: null,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'text',
        helperCurrent: { kind: 'text', value: current.slice(0, 200) },
      },
    };
  }

  if (helper.kind === 'input_datetime') {
    let mode: HouseDatetimeHelperMode | null = null;
    if (typeof attrs.has_date === 'boolean' || typeof attrs.has_time === 'boolean') {
      const hasDate = attrs.has_date === true;
      const hasTime = attrs.has_time === true;
      if (hasDate && hasTime) mode = 'datetime';
      else if (hasDate) mode = 'date';
      else if (hasTime) mode = 'time';
    } else if (helper.state) {
      const trimmed = helper.state.trim();
      if (normalizeHelperDatetimeValue('datetime', trimmed)) mode = 'datetime';
      else if (normalizeHelperDatetimeValue('date', trimmed)) mode = 'date';
      else if (normalizeHelperDatetimeValue('time', trimmed)) mode = 'time';
    }
    if (!mode) {
      reasons.push({
        code: 'unsupported_helper_kind',
        entityId: haEntityId,
        targetName: name,
        platform: helper.kind,
      });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: { triggers: [], conditions: [], steps: [], helperKind: null, helperCurrent: null },
      };
    }
    const id = allocateHelperId(ctx, haEntityId);
    const initial = extractDatetimeInitial(mode, helper.state, attrs);
    const def = HouseHelperDefinitionSchema.parse({
      kind: 'datetime',
      id,
      name,
      mode,
      initial,
    });
    const state: HouseHelperState = { kind: 'datetime', value: initial, changedAt: ctx.nowMs };
    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: 'can_move',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: null,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'datetime',
        helperCurrent: { kind: 'datetime', value: initial },
      },
    };
  }

  if (helper.kind === 'schedule') {
    const blocks = parseScheduleBlocksFromAttrs(attrs, changes, haEntityId, name);
    if (!blocks) {
      reasons.push({
        code: 'unsupported_helper_kind',
        entityId: haEntityId,
        targetName: name,
        platform: helper.kind,
        detail: 'schedule_blocks_missing',
      });
      return {
        kind: 'helper',
        haEntityId,
        haSourceId: helper.entryId,
        name,
        status: 'stays_in_ha',
        changes,
        reasons,
        definition: null,
        initialState: null,
        selectOptionMap: null,
        summary: {
          triggers: [],
          conditions: [],
          steps: [],
          helperKind: null,
          helperCurrent: helper.state ? { kind: 'state', state: helper.state.slice(0, 200) } : null,
        },
      };
    }
    const id = allocateHelperId(ctx, haEntityId);
    const def = HouseHelperDefinitionSchema.parse({
      kind: 'schedule',
      id,
      name,
      blocks,
    });
    const rawState = helper.state?.trim().toLowerCase();
    const isOn =
      rawState === 'on'
        ? true
        : rawState === 'off'
          ? false
          : evaluateScheduleHelper({ blocks }, ctx.nowMs, ctx.timeZone);
    const state: HouseHelperState = { kind: 'schedule', on: isOn, changedAt: ctx.nowMs };
    return {
      kind: 'helper',
      haEntityId,
      haSourceId: helper.entryId,
      name,
      status: changes.length > 0 ? 'can_move_with_changes' : 'can_move',
      changes,
      reasons,
      definition: def,
      initialState: state,
      selectOptionMap: null,
      summary: {
        triggers: [],
        conditions: [],
        steps: [],
        helperKind: 'schedule',
        helperCurrent: { kind: 'schedule', on: isOn, blockCount: blocks.length },
      },
    };
  }

  reasons.push({
    code: 'unsupported_helper_kind',
    entityId: haEntityId,
    targetName: name,
    platform: helper.kind,
  });
  return {
    kind: 'helper',
    haEntityId,
    haSourceId: helper.entryId,
    name,
    status: 'stays_in_ha',
    changes,
    reasons,
    definition: null,
    initialState: null,
    selectOptionMap: null,
    summary: {
      triggers: [],
      conditions: [],
      steps: [],
      helperKind: null,
      helperCurrent: helper.state ? { kind: 'state', state: helper.state.slice(0, 200) } : null,
    },
  };
}
