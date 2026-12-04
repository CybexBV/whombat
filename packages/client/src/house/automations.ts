/**
 * Whombat House automations helpers and named sequences in the apps (shared by web and mobile, pure):
 * protocol gating, EN/NL labels, live helper value formatting, schedule block formatting, and step
 * lines for sequences (using server-resolved summaries at minor 82+ with a local fallback for older boxes).
 */
import {
  buildHouseHaLookupIndex,
  type HouseHaPlainSummary,
  type HouseHelperDefinition,
  type HouseHelperId,
  type HouseHelperState,
  type HouseHelperView,
  type HouseScheduleHelperBlock,
  type HouseSequenceDefinition,
  type HouseSequenceId,
  isValidHelperDatetimeValue,
  summarizeHouseSequence,
} from '@whombat/core';
import { interpolate, resolveLanguage } from '@whombat/core/i18n';
import { HOUSE_AUTOMATIONS_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { houseHaAutomationsText } from '../house-ha-automations/index';
import { clientTree } from '../i18n/catalog';
import { HOUSE_AUTOMATIONS_WORDS } from '../i18n/messages/houseAutomations';
import { formatHouseError } from './format';
import { houseAnswerLost, houseRefusal } from './index';

export interface HouseAutomationsScreensInput {
  protocol: ProtocolVersion | null | undefined;
  /** True only for the box owner: helpers and sequences are owner-only screens. */
  owner: boolean;
}

/** Whether the owner can view Helpers and Sequences on this box (`HOUSE_AUTOMATIONS_MINOR`+). */
export function houseAutomationsScreensAvailable(input: HouseAutomationsScreensInput): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_AUTOMATIONS_MINOR);
}

/** Localized copy for the House helpers and sequences screens. */
export function houseAutomationsWords(locale?: string | null) {
  return clientTree(locale, HOUSE_AUTOMATIONS_WORDS);
}

function numberText(locale: string | null | undefined, value: number): string {
  const lang = resolveLanguage(locale);
  return new Intl.NumberFormat(lang === 'nl' ? 'nl-NL' : 'en-GB', { maximumFractionDigits: 2 }).format(value);
}

function shortDurationText(seconds: number, locale?: string | null): string {
  const w = houseAutomationsWords(locale).duration;
  const whole = Math.max(1, Math.round(seconds));
  if (whole % 3600 === 0) return w.hours(whole / 3600);
  if (whole % 60 === 0) return w.minutes(whole / 60);
  return w.seconds(whole);
}

/** Formats a helper's live value in plain words in the viewer's language. */
export function formatHouseHelperValue(
  definition: HouseHelperDefinition,
  state: HouseHelperState,
  locale?: string | null,
  nowMs?: number,
): string {
  const w = houseAutomationsWords(locale).helpers.values;
  if (definition.kind === 'mode' && state.kind === 'mode') {
    return state.on ? w.on : w.off;
  }
  if (definition.kind === 'number' && state.kind === 'number') {
    const num = numberText(locale, state.value);
    return definition.unit ? `${num} ${definition.unit}` : num;
  }
  if (definition.kind === 'timer' && state.kind === 'timer') {
    const remainingSec =
      state.status === 'running' && state.endsAt !== null && nowMs !== undefined
        ? Math.max(1, Math.ceil((state.endsAt - nowMs) / 1000))
        : state.status === 'paused' && state.remainingMs !== null
          ? Math.max(1, Math.ceil(state.remainingMs / 1000))
          : state.durationSeconds;
    const duration = shortDurationText(remainingSec, locale);
    if (state.status === 'running') return interpolate(w.timerRunning, { duration });
    if (state.status === 'paused') return interpolate(w.timerPaused, { duration });
    return interpolate(w.timerIdle, { duration });
  }
  if (definition.kind === 'select' && state.kind === 'select') {
    return state.option;
  }
  if (definition.kind === 'text' && state.kind === 'text') {
    return state.value || w.notSet;
  }
  if (definition.kind === 'datetime' && state.kind === 'datetime') {
    return state.value ?? w.notSet;
  }
  if (definition.kind === 'schedule' && state.kind === 'schedule') {
    return state.on ? w.active : w.inactive;
  }
  return w.notSet;
}

/** Monday-first order for displaying weekly schedule blocks. */
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/** Groups a schedule helper's weekly blocks by weekday (Mon–Sun), sorted by start time within each day. */
export function formatHouseScheduleBlocks(
  blocks: readonly HouseScheduleHelperBlock[],
  locale?: string | null,
): string[] {
  const w = houseAutomationsWords(locale);
  if (blocks.length === 0) return [w.helpers.values.noBlocks];
  const byDay = new Map<number, HouseScheduleHelperBlock[]>();
  for (const block of blocks) {
    const list = byDay.get(block.day) ?? [];
    list.push(block);
    byDay.set(block.day, list);
  }
  const lines: string[] = [];
  for (const day of WEEKDAY_ORDER) {
    const list = byDay.get(day);
    if (!list || list.length === 0) continue;
    const sorted = [...list].sort((a, b) => a.from.localeCompare(b.from));
    const dayLabel = w.daysShort[String(day) as keyof typeof w.daysShort];
    const spans = sorted.map((b) => `${b.from}–${b.to}`).join(', ');
    lines.push(`${dayLabel} ${spans}`);
  }
  return lines;
}

/** Validates a user-entered string for a `datetime` helper (normalizes `T` to a space for `datetime` mode). */
export function normalizeHelperDatetimeInput(mode: 'time' | 'date' | 'datetime', raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = mode === 'datetime' ? trimmed.replace('T', ' ') : trimmed;
  return isValidHelperDatetimeValue(mode, normalized) ? normalized : null;
}

/** Formats a stored `datetime` helper value for an HTML input (`datetime-local` expects `T`). */
export function helperDatetimeForHtmlInput(mode: 'time' | 'date' | 'datetime', value: string | null): string {
  if (!value) return '';
  if (mode === 'time') return value.slice(0, 5);
  if (mode === 'datetime') return value.replace(' ', 'T').slice(0, 16);
  return value.slice(0, 10);
}

/**
 * Plain-words indented step lines for a named sequence. Uses the server's resolved summary (which
 * carries real device, room, scene, and helper names at minor 82+), falling back cleanly on older
 * boxes without exposing internal ids.
 */
export function houseSequenceStepLines(
  sequence: HouseSequenceDefinition,
  summary: HouseHaPlainSummary | null | undefined,
  locale?: string | null,
  context?: {
    helpers?: readonly HouseHelperView[];
    sequences?: readonly HouseSequenceDefinition[];
  },
): Array<{ text: string; depth: number }> {
  const haText = houseHaAutomationsText(locale);
  if (summary) {
    return haText.describeSummary(summary).stepLines;
  }
  const w = houseAutomationsWords(locale).sequences;
  const index = buildHouseHaLookupIndex({
    capabilities: [],
    rooms: [],
    groups: [],
    people: [],
    houseClimateLimits: null,
    houseTempUnit: 'C',
    timeZone: 'UTC',
    nowMs: 0,
  });
  for (const h of context?.helpers ?? []) {
    index.helperById.set(h.definition.id as HouseHelperId, {
      kind: 'helper',
      haEntityId: h.definition.id,
      haSourceId: null,
      name: h.definition.name,
      status: 'can_move',
      changes: [],
      reasons: [],
      definition: h.definition,
      initialState: h.state,
      selectOptionMap: null,
      summary: { triggers: [], conditions: [], steps: [] },
    });
  }
  for (const s of context?.sequences ?? []) {
    index.scriptById.set(s.id as HouseSequenceId, {
      kind: 'script',
      haEntityId: s.id,
      haSourceId: null,
      name: s.name,
      configReadable: true,
      status: 'can_move',
      changes: [],
      reasons: [],
      dependencies: [],
      sequence: s,
      sourceMode: s.mode,
      summary: { triggers: [], conditions: [], steps: [] },
    });
  }
  // Never surface raw internal device or scene ids on older boxes that omit sequence summaries.
  index.allowlistLookup = {
    ...index.allowlistLookup,
    getCapability: (deviceId, capabilityId) => ({
      deviceId,
      capabilityId,
      deviceName: w.aDevice,
      capabilityName: w.aDevice,
      roomName: null,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      available: true,
      readOnly: false,
      kind: 'light',
      seenWith: 'see',
      actedWith: 'use',
      meta: {
        supportsBrightness: false,
        supportsColorTemp: false,
        supportsColor: false,
        supportsWhite: false,
        supportsPosition: false,
        supportsTilt: false,
        supportsTargetTemp: false,
        supportsModes: [],
        min: null,
        max: null,
        step: null,
        unit: null,
        options: [],
        deviceClass: null,
        haDomain: null,
        doorKind: null,
        cameraStream: null,
        safetyKind: null,
        isWhombatAlarm: false,
      },
    }),
  };
  const fallbackSummary = summarizeHouseSequence(sequence, index);
  const cleanedSteps = fallbackSummary.steps.map((st) =>
    st.kind === 'scene' && st.sceneName.startsWith('hsc_') ? { ...st, sceneName: w.aScene } : st,
  );
  return haText.describeSummary({ ...fallbackSummary, steps: cleanedSteps }).stepLines;
}

/** Formats a refused or failed helper change in plain words. */
export function houseHelperErrorText(error: unknown, locale?: string | null): string {
  const w = houseAutomationsWords(locale).helpers.controls;
  if (houseAnswerLost(error)) return formatHouseError('not_confirmed', locale);
  const ref = houseRefusal(error);
  if (ref) return formatHouseError(ref.code, locale, { reason: ref.reason });
  return w.failed;
}
