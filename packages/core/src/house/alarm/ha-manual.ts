/**
 * Pure mapper from Home Assistant's `manual` alarm control panel configuration onto Whombat's
 * `HouseAlarmConfig`, used by the Home Assistant inventory and moving steps.
 *
 * Codes (`code`, `code_template`, `code_arm_required`) are intentionally dropped and never stored.
 */
import { z } from 'zod';
import {
  ALARM_MAX_DELAY_SECONDS,
  ALARM_MAX_TRIGGER_SECONDS,
  ALARM_MIN_TRIGGER_SECONDS,
  HouseAlarmConfig,
} from './model.js';

const HaManualStateOverride = z
  .object({
    arming_time: z.number().nonnegative().optional(),
    delay_time: z.number().nonnegative().optional(),
    trigger_time: z.number().nonnegative().optional(),
  })
  .partial();

/** Shape of a Home Assistant `alarm_control_panel` (`platform: manual`) configuration entry. */
export const HaManualAlarmInput = z.object({
  name: z.string().optional(),
  code: z.string().nullable().optional(),
  code_template: z.string().nullable().optional(),
  code_arm_required: z.boolean().optional(),
  arming_time: z.number().nonnegative().optional(),
  delay_time: z.number().nonnegative().optional(),
  trigger_time: z.number().nonnegative().optional(),
  disarm_after_trigger: z.boolean().optional(),
  disarmed: HaManualStateOverride.optional(),
  armed_home: HaManualStateOverride.optional(),
  armed_away: HaManualStateOverride.optional(),
  armed_night: HaManualStateOverride.optional(),
  armed_vacation: HaManualStateOverride.optional(),
  armed_custom_bypass: HaManualStateOverride.optional(),
});
export type HaManualAlarmInput = z.infer<typeof HaManualAlarmInput>;

export type HaManualAlarmMigrationNote =
  | 'code_dropped'
  | 'vacation_mode_mapped_to_away'
  | 'custom_bypass_not_imported'
  | 'disarmed_trigger_uses_safety_sensors'
  | 'delays_clamped'
  | 'trigger_time_clamped'
  | 'sensors_and_sirens_need_selection';

export interface MappedHaManualAlarm {
  config: HouseAlarmConfig;
  notes: HaManualAlarmMigrationNote[];
}

function clampInt(value: number, min: number, max: number): { value: number; clamped: boolean } {
  const rounded = Math.round(value);
  if (rounded < min) return { value: min, clamped: true };
  if (rounded > max) return { value: max, clamped: true };
  return { value: rounded, clamped: false };
}

/**
 * Maps Home Assistant's `manual` alarm panel settings onto a Whombat `HouseAlarmConfig` draft
 * (with `enabled: true` and empty `sensors`/`sirens` ready for the owner to pick during moving).
 */
export function mapHaManualAlarmConfig(raw: HaManualAlarmInput): MappedHaManualAlarm {
  const input = HaManualAlarmInput.parse(raw);
  const notes = new Set<HaManualAlarmMigrationNote>(['sensors_and_sirens_need_selection']);

  if (input.code || input.code_template || input.code_arm_required) {
    notes.add('code_dropped');
  }
  if (input.armed_vacation) {
    notes.add('vacation_mode_mapped_to_away');
  }
  if (input.armed_custom_bypass) {
    notes.add('custom_bypass_not_imported');
  }

  // Home Assistant defaults: arming_time = 60 s, delay_time = 60 s, trigger_time = 120 s
  // (every armed state inherits the top-level values unless overridden per state).
  const baseArming = input.arming_time ?? 60;
  const baseDelay = input.delay_time ?? 60;
  const baseTrigger = input.trigger_time ?? 120;

  // Home Assistant's panel can be triggered while disarmed too (its `disarmed` block inherits `trigger_time`) unless
  // that block's trigger time is 0. Whombat fires while disarmed only for the 24-hour safety sensors the owner picks,
  // so the moving step says so and lets the owner pick them; it never turns them on by itself.
  const disarmedTrigger = input.disarmed?.trigger_time ?? baseTrigger;
  if (disarmedTrigger > 0) {
    notes.add('disarmed_trigger_uses_safety_sensors');
  }

  const exitHome = clampInt(input.armed_home?.arming_time ?? baseArming, 0, ALARM_MAX_DELAY_SECONDS);
  const exitAway = clampInt(input.armed_away?.arming_time ?? baseArming, 0, ALARM_MAX_DELAY_SECONDS);
  const exitNight = clampInt(input.armed_night?.arming_time ?? baseArming, 0, ALARM_MAX_DELAY_SECONDS);

  const entryHome = clampInt(input.armed_home?.delay_time ?? baseDelay, 0, ALARM_MAX_DELAY_SECONDS);
  const entryAway = clampInt(input.armed_away?.delay_time ?? baseDelay, 0, ALARM_MAX_DELAY_SECONDS);
  const entryNight = clampInt(input.armed_night?.delay_time ?? baseDelay, 0, ALARM_MAX_DELAY_SECONDS);

  if (
    exitHome.clamped ||
    exitAway.clamped ||
    exitNight.clamped ||
    entryHome.clamped ||
    entryAway.clamped ||
    entryNight.clamped
  ) {
    notes.add('delays_clamped');
  }

  const triggerCandidates = [
    baseTrigger,
    input.disarmed?.trigger_time,
    input.armed_home?.trigger_time,
    input.armed_away?.trigger_time,
    input.armed_night?.trigger_time,
  ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  const rawTrigger = triggerCandidates.length > 0 ? Math.max(...triggerCandidates) : baseTrigger;
  const trigger = clampInt(rawTrigger, ALARM_MIN_TRIGGER_SECONDS, ALARM_MAX_TRIGGER_SECONDS);
  if (trigger.clamped) notes.add('trigger_time_clamped');

  const trimmedName = input.name?.trim();
  const config = HouseAlarmConfig.parse({
    enabled: true,
    name: trimmedName && trimmedName.length > 0 ? trimmedName.slice(0, 80) : 'Alarm',
    sensors: [],
    exitDelaySeconds: {
      armed_home: exitHome.value,
      armed_away: exitAway.value,
      armed_night: exitNight.value,
    },
    entryDelaySeconds: {
      armed_home: entryHome.value,
      armed_away: entryAway.value,
      armed_night: entryNight.value,
    },
    triggerDurationSeconds: trigger.value,
    disarmAfterTrigger: input.disarm_after_trigger ?? false,
    sirens: [],
    notifyPrincipalIds: null,
    safetySensors: {
      smoke: false,
      carbonMonoxide: false,
      waterLeak: false,
      extraSensorIds: [],
    },
  });

  return { config, notes: [...notes] };
}
