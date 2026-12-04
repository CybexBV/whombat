/**
 * Translates Home Assistant helpers (`input_boolean`, `input_number`, `input_select`, `timer`)
 * into Whombat's `HouseHelperDefinition` + current `HouseHelperState`, and explains why
 * unsupported helper kinds stay in Home Assistant.
 */
import type { HouseHaChange, HouseHaReason, RawHaStoredHelper } from '../../domain/house-ha-automations.js';
import {
  type HouseHelperDefinition,
  HouseHelperDefinition as HouseHelperDefinitionSchema,
  type HouseHelperId,
  type HouseHelperState,
  MAX_DURATION_SECONDS,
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
          .map((o) => o.trim())
      : [];
    const uniqueOptions = [...new Set(rawOptions)];
    if (uniqueOptions.length !== 2) {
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
