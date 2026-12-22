/**
 * What a routine may do with the alarm (Home API 2.59, HOM-330): start when a partition comes into a phase, look at its
 * phase, and arm it in a mode the owner opened to routines (`automationMayArm`). There is no step, condition or answer
 * that disarms, leaves a zone out, silences or acknowledges.
 */
import { z } from 'zod';
import { ALARM_PHASES, AlarmItemId, AlarmMode, AlarmPhase } from './alarm-model.js';

export const RULE_ALARM_WHEN = {
  on: z.literal('alarm'),
  partition: AlarmItemId,
  to: AlarmPhase,
} as const;

export const RULE_ALARM_IF = {
  if: z.literal('alarm'),
  partition: AlarmItemId,
  is: z
    .array(AlarmPhase)
    .min(1)
    .max(ALARM_PHASES.length)
    .refine((all) => new Set(all).size === all.length, 'each phase once'),
} as const;

/**
 * Arm. The Home box refuses to save it for a mode that isn't open to routines, or in a rule with a `presence` trigger or
 * condition (`arms_from_presence`): a phone that is missing never means an empty home. When it can't arm (a window is
 * open), the run says so and the partition's people are told at once.
 */
export const RULE_ALARM_STEP = { do: z.literal('alarm'), partition: AlarmItemId, arm: AlarmMode } as const;

interface Parts {
  readonly when: readonly { readonly on: string }[];
  readonly onlyIf: readonly { readonly if: string; readonly of?: readonly { readonly if: string }[] }[];
  readonly do: readonly { readonly do: string }[];
  readonly until: {
    readonly when: { readonly on: string };
    readonly do: readonly { readonly do: string }[];
  } | null;
}

/** Whether a rule of steps uses any of it, so an app below 2.59 may read but never save over it. */
export function ruleUsesAlarm(body: Parts): boolean {
  return (
    [...body.when, ...(body.until ? [body.until.when] : [])].some((t) => t.on === 'alarm') ||
    body.onlyIf.some((c) => c.if === 'alarm' || (c.of ?? []).some((x) => x.if === 'alarm')) ||
    [...body.do, ...(body.until?.do ?? [])].some((s) => s.do === 'alarm')
  );
}

/** Whether a rule arms, and also starts from or looks at who is home: never saved. */
export function ruleArmsFromPresence(body: Parts): boolean {
  const arms = [...body.do, ...(body.until?.do ?? [])].some((s) => s.do === 'alarm');
  const presence =
    [...body.when, ...(body.until ? [body.until.when] : [])].some((t) => t.on === 'presence') ||
    body.onlyIf.some((c) => c.if === 'presence' || (c.of ?? []).some((x) => x.if === 'presence'));
  return arms && presence;
}
