/** Specialist plans are explanations. No plan, goal or proposal authorises a write. */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { RoomId, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import {
  fitsHomePage,
  SourceFreshness,
  TargetId,
  TargetIntent,
  TargetProblem,
  TargetReason,
  TargetRequest,
} from './targets.js';

export const HouseholdGoal = z.strictObject({
  goal: RequestId,
  room: RoomId.nullable(),
  priority: z.int().nonnegative(),
  wanted: z.discriminatedUnion('kind', [
    z
      .strictObject({ kind: z.literal('comfort'), minC: z.number(), maxC: z.number() })
      .refine((g) => g.minC <= g.maxC),
    z.strictObject({ kind: z.literal('charge'), percent: z.number().min(0).max(100), by: Timestamp }),
    z.strictObject({ kind: z.literal('power_limit'), watts: z.number().nonnegative() }),
    z.strictObject({ kind: z.enum(['use_surplus', 'reduce_cost', 'quiet']) }),
  ]),
});
export type HouseholdGoal = z.infer<typeof HouseholdGoal>;
export const SpecialistPlan = z
  .strictObject({
    plan: RequestId,
    goals: z.array(RequestId).min(1).max(16),
    specialist: z.enum(['climate', 'charging', 'energy', 'lighting', 'ventilation']),
    at: Timestamp,
    expires: Timestamp,
    inputs: z.array(z.strictObject({ source: ValueId, freshness: SourceFreshness })).max(32),
    steps: z
      .array(
        z.strictObject({
          target: TargetId,
          at: Timestamp,
          reason: TargetReason,
          intent: TargetIntent,
          blocked: TargetProblem.nullable(),
        }),
      )
      .max(32),
  })
  .refine(
    (p) =>
      Date.parse(p.expires) > Date.parse(p.at) &&
      p.steps.every((s) => Date.parse(s.at) >= Date.parse(p.at) && Date.parse(s.at) < Date.parse(p.expires)),
  );
export type SpecialistPlan = z.infer<typeof SpecialistPlan>;

/** A proposal is optional, local or explicitly shared, and always needs a new review. */
export const TargetProposal = z.strictObject({
  proposal: RequestId,
  source: z.enum(['home', 'approved_share']),
  target: TargetId,
  revision: z.int().nonnegative(),
  choice: TargetRequest.shape.choice,
  expires: Timestamp,
  needsReview: z.literal(true),
});
export type TargetProposal = z.infer<typeof TargetProposal>;
export const PlansInput = z.strictObject({ after: Cursor.optional() });
export const PlansPage = z
  .strictObject({
    goals: z.array(HouseholdGoal).max(32),
    plans: z.array(SpecialistPlan).max(16),
    proposals: z.array(TargetProposal).max(8).optional(),
    next: Cursor.nullable(),
  })
  .refine(fitsHomePage);
export type PlansPage = z.infer<typeof PlansPage>;
