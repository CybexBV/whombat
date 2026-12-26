/** Personal, on-box investigations. The app supplies a subject and local time, never a transcript or a rule body. */
import { z } from 'zod';
import { Count, Lang, Timestamp } from '../common.js';
import { type HomeCallSpec, read } from './call-spec.js';
import { ClockTime } from './rules.js';
import { fitsHomePage } from './targets.js';

export const HOME_PREVENTION_MINOR = 67;
const label = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}]+$/u);
const line = z.string().min(1).max(512);
const token = z.string().regex(/^[a-f0-9]{32}$/);
export const ExplainInput = z.strictObject({
  language: Lang,
  subject: label.max(128).regex(/\S/),
  at: ClockTime.optional(),
  day: z.enum(['today', 'yesterday']).optional(),
  wanted: z.enum(['on', 'off', 'any']),
});
export type ExplainInput = z.infer<typeof ExplainInput>;
export const Explanation = z
  .strictObject({
    message: line,
    limited: z.boolean(),
    events: z
      .array(
        z.strictObject({
          at: Timestamp,
          title: label,
          details: z.array(line).min(1).max(8),
          // Only the owner can request a simulation. This reference is scoped to the current session.
          incident: token.optional(),
        }),
      )
      .max(6),
  })
  .refine(fitsHomePage);
export type Explanation = z.infer<typeof Explanation>;

export const PreventionInput = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('preview'), language: Lang, incident: token }),
  z.strictObject({ op: z.literal('checks'), language: Lang }),
]);
export const IncidentCheck = z.strictObject({
  id: token,
  title: label,
  at: Timestamp,
  status: z.enum(['quiet', 'recurs', 'inactive', 'unknown']),
});
export type IncidentCheck = z.infer<typeof IncidentCheck>;
export const Prevention = z
  .discriminatedUnion('state', [
    z.strictObject({ state: z.literal('unavailable'), message: line }),
    z.strictObject({ state: z.literal('checks'), checks: z.array(IncidentCheck).max(32) }),
    z.strictObject({
      state: z.literal('preview'),
      message: line,
      from: ClockTime,
      to: ClockTime,
      zone: label,
      days: Count,
      before: Count,
      after: Count,
      blocked: Count,
      conflicts: Count,
      unknown: Count,
      incomplete: z.boolean(),
      canApply: z.boolean(),
      review: token,
      expires: Timestamp,
    }),
  ])
  .refine(fitsHomePage);
export type Prevention = z.infer<typeof Prevention>;
export const PreventInput = z.discriminatedUnion('op', [
  z.strictObject({ op: z.enum(['apply', 'keep']), review: token }),
  z.strictObject({ op: z.enum(['remove', 'recheck']), id: token }),
]);
export const PreventResult = z.discriminatedUnion('state', [
  z.strictObject({ state: z.enum(['applied', 'kept', 'removed']) }),
  z.strictObject({ state: z.literal('checked'), status: IncidentCheck.shape.status }),
]);
export const PREVENTION_CALL_SPECS = {
  'rules.explain': { ...read(ExplainInput, Explanation), since: HOME_PREVENTION_MINOR },
  'rules.prevention': { ...read(PreventionInput, Prevention), need: 'owner', since: HOME_PREVENTION_MINOR },
  'rules.prevent': {
    ...read(PreventInput, PreventResult),
    need: 'owner',
    changes: 'rules',
    since: HOME_PREVENTION_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
