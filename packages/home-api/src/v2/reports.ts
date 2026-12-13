/** Public, bounded views of Home's stored evidence and specialist inputs. */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import {
  DeviceId,
  deviceOfValue,
  Percent,
  Reading,
  RuleId,
  SceneId,
  StateWord,
  Timestamp,
  ValueId,
  Watts,
} from '../common.js';
import { homeJsonBytes } from '../sizes.js';
import { EnergyRole, EnergySourceOrigin, EnergyTariff } from './energy.js';
import { FavouriteRefList } from './favourites.js';
import { PlaceMode } from './mode.js';
import { ClockTime, RULES_MAX, RuleIf, RuleRunId, RuleWhen, RunReading, SCENES_MAX } from './rules.js';
import { fitsHomePage } from './targets.js';

const Phases = z.array(z.number().nullable()).length(3);
const Flag = z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/);
const Check = z.strictObject({
  kind: z.enum([
    'value',
    'value_compare',
    'dew_point_margin',
    'dew_point_systemic_safe',
    'flag',
    'time',
    'sun',
    'mode',
    'any',
    'all',
    'not',
  ]),
  value: ValueId.nullable(),
  operator: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'between']).optional(),
  threshold: z.union([z.number(), z.boolean(), StateWord]).optional(),
  otherValue: ValueId.optional(),
  offset: z.number().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  forSeconds: z.int().nonnegative().optional(),
});
function publicCondition(c: RuleIf): boolean {
  if (c.if === 'any') return c.of.every(publicCondition);
  return c.if !== 'presence' && (c.if !== 'value' || c.test.is !== 'present');
}
const PublicReading = Reading.refine((r) => r.kind !== 'presence');
const FailedCheck = Check.extend({
  index: z.int().nonnegative().optional(),
  flag: Flag.optional(),
  actual: z.boolean().optional(),
  defaulted: z.boolean().optional(),
  alternatives: z.array(Check).max(8).optional(),
  condition: RuleIf.refine(publicCondition).nullable(),
});
const channelMatches = (r: { device: string; value: string | null }) =>
  r.value === null || deviceOfValue(r.value) === r.device;

/** Values, offsets and failed alternatives belong to this version, even after edits. */
const PublicDecisionEvidence = z
  .strictObject({
    version: z.string().regex(/^[a-f0-9]{32}$/),
    part: z.enum(['do', 'until']),
    trigger: z.enum([
      'device_change',
      'time',
      'sun_event',
      'sun_position',
      'interval',
      'flag_change',
      'start',
      'mode_change',
      'energy_manager',
      'dew_point_guard',
      'floor_over_temp',
      'rooms_ask_heat',
      'rooms_ask_cool',
      'dew_point_released',
      'rooms_at_target',
      'unknown',
    ]),
    triggerValue: ValueId.optional(),
    atTime: ClockTime.optional(),
    everySeconds: z.int().positive().optional(),
    triggerFlags: z
      .array(z.strictObject({ flag: Flag, from: z.boolean().nullable(), to: z.boolean() }))
      .max(16)
      .optional(),
    when: RuleWhen.refine(
      (w) => w.on !== 'presence' && (w.on !== 'value' || w.test.is !== 'present'),
    ).nullable(),
    energy: z
      .strictObject({
        gridWatts: Watts.nullable(),
        solarWatts: Watts.nullable(),
        batteryPercent: Percent.nullable(),
        perKwh: z.number().nullable(),
        phaseAmps: Phases,
      })
      .optional(),
    readings: z
      .array(
        z.strictObject({
          value: ValueId,
          reading: RunReading.refine((r) => r.kind !== 'presence').nullable(),
        }),
      )
      .max(16),
    failed: z.array(FailedCheck).max(8),
    intended: z
      .array(
        z
          .strictObject({ device: DeviceId, value: ValueId.nullable(), wanted: PublicReading })
          .refine(channelMatches),
      )
      .max(32),
    steps: z
      .array(z.enum(['command', 'scene', 'set_flag', 'set_mode', 'wait', 'until', 'program', 'notify']))
      .max(16),
    intendedModes: z
      .array(z.strictObject({ step: z.int().min(0).max(15), to: PlaceMode }))
      .max(16)
      .optional(),
    hold: z
      .enum([
        'paused',
        'backed_off',
        'cooldown',
        'disabled',
        'condition_false',
        'location_not_set',
        'cancelled',
      ])
      .nullable(),
    truncated: z.boolean(),
  })
  .refine((e) => homeJsonBytes(e) <= 16384);
// A private condition can also appear in a trigger, a sibling comparison or a stored sample.
// Replace the entire snapshot so no field can identify that condition.
export const DecisionEvidence = z.discriminatedUnion('trigger', [
  PublicDecisionEvidence,
  z.strictObject({ trigger: z.literal('private') }),
]);
export type DecisionEvidence = z.infer<typeof DecisionEvidence>;

const DecisionReply = z
  .strictObject({
    device: DeviceId,
    value: ValueId.nullable(),
    status: z.enum(['sent', 'confirmed', 'not_confirmed', 'failed', 'refused', 'skipped']),
    confirmed: PublicReading.nullable(),
  })
  .refine(channelMatches)
  .refine((r) => (r.status === 'confirmed') === (r.confirmed !== null));
export const RuleDecisionsInput = z.strictObject({ rule: RuleId.optional(), after: Cursor.optional() });
export const RuleDecisions = z
  .strictObject({
    decisions: z
      .array(
        z
          .strictObject({
            rule: RuleId,
            run: RuleRunId,
            at: Timestamp,
            evidence: DecisionEvidence.nullable(),
            replies: z.array(DecisionReply).max(32).nullable(),
            repliesTruncated: z.boolean(),
          })
          .refine((d) => d.evidence?.trigger !== 'private' || (d.replies === null && !d.repliesTruncated)),
      )
      .max(50),
    next: Cursor.nullable(),
  })
  .refine(fitsHomePage);
export type RuleDecisions = z.infer<typeof RuleDecisions>;

export const DeviceImpactInput = z.strictObject({ device: DeviceId });
/** Whole device. Shared infrastructure is distinct from channels that would be removed. */
export const DeviceImpact = z
  .strictObject({
    device: DeviceId,
    channels: z.array(ValueId).max(512),
    sharedWith: z.array(DeviceId).max(512),
    scenes: z.array(SceneId).max(SCENES_MAX),
    rules: z.array(RuleId).max(RULES_MAX),
    favourites: FavouriteRefList,
    history: z.array(ValueId).max(512),
  })
  .refine((d) => [...d.channels, ...d.history].every((v) => deviceOfValue(v) === d.device))
  .refine(fitsHomePage);
export type DeviceImpact = z.infer<typeof DeviceImpact>;

const Health = z.enum(['available', 'stale', 'missing', 'disabled']);
const Values = z.array(ValueId).max(32);
const Pair = { value: ValueId, returnValue: ValueId.nullable() };
const GridSource = z.enum(['victron', 'selected', 'none']);
/** A numeric input can still be stale. Keep selection, billing, display and controller readings independent. */
export const EnergyDiagnostics = z
  .strictObject({
    meters: z
      .array(
        z.strictObject({
          role: EnergyRole,
          origin: EnergySourceOrigin,
          selected: z.strictObject({ ...Pair, value: ValueId.nullable(), state: Health }),
          billing: z.strictObject({ ...Pair, mode: z.enum(['power', 'counter']) }).nullable(),
          live: z.strictObject({ values: Values, state: Health, watts: Watts.nullable() }).nullable(),
        }),
      )
      .max(EnergyRole.options.length),
    homeAssistant: z.enum(['ok', 'unreachable', 'refused', 'not_admin', 'disconnected']),
    billingTariff: EnergyTariff.nullable(),
    homeLoad: z.strictObject({
      source: z.enum(['victron', 'calculated', 'none']),
      values: Values,
      state: Health,
    }),
    controller: z
      .strictObject({
        mode: z.enum(['uit', 'schaduw', 'actief']),
        grid: z.strictObject({
          source: GridSource,
          values: Values,
          watts: Watts.nullable(),
          state: Health,
          fallback: z.boolean(),
        }),
        phases: z.strictObject({
          source: GridSource.or(z.literal('external')),
          values: Values,
          fallback: z.boolean(),
          singlePhase: z.boolean(),
          amps: Phases,
          phaseStates: z.array(Health).length(3).optional(),
          state: Health,
        }),
        tariff: z.strictObject({
          source: z.enum(['slot', 'external', 'spot', 'none']),
          fallback: z.boolean(),
          perKwh: z.number().nullable(),
          externalState: Health.nullable(),
          state: Health,
        }),
      })
      .nullable(),
  })
  .refine(fitsHomePage);
export type EnergyDiagnostics = z.infer<typeof EnergyDiagnostics>;
