/** A person can copy one room's automation. Only the Home box resolves the actions. */
import { z } from 'zod';
import { Name, RoomId, RuleId, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';

export const HOME_RULE_REUSE_MINOR = 20;

// The picker exposes local names and value ids only. Even a single candidate
// needs an explicit choice. Core constructs the actions again on save.
const ReuseRoom = z.strictObject({ room: RoomId, name: Name });
const ReuseSource = z.strictObject({
  rule: RuleId,
  name: Name,
  origin: ReuseRoom,
  lastSuccess: Timestamp.nullable(),
});
const ReuseValue = z.strictObject({ value: ValueId, name: Name });
const ReuseRole = { from: ReuseValue, read: z.boolean(), write: z.boolean() };
export const ReuseEdit = z.strictObject({
  kind: z.literal('reuse'),
  rule: RuleId,
  room: RoomId,
  name: Name,
  mapping: z
    .array(z.strictObject({ from: ValueId, to: ValueId }))
    .min(1)
    .max(64),
});
export type ReuseEdit = z.infer<typeof ReuseEdit>;
export const RoutineReuseRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), after: RuleId.optional() }),
  z.strictObject({ action: z.literal('targets'), rule: RuleId, room: RoomId }),
]);
export type RoutineReuseRequest = z.infer<typeof RoutineReuseRequest>;
export const RoutineReuseResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('list'),
    sources: z.array(ReuseSource).max(32),
    rooms: z.array(ReuseRoom),
    next: RuleId.nullable(),
  }),
  z.strictObject({
    status: z.literal('targets'),
    source: ReuseSource,
    destination: ReuseRoom,
    slots: z
      .array(
        z.strictObject({
          ...ReuseRole,
          candidates: z.array(ReuseValue.extend({ conflict: z.boolean() })),
        }),
      )
      .min(1)
      .max(64),
  }),
]);
export type RoutineReuseResult = z.infer<typeof RoutineReuseResult>;
export const RoutineReuseReview = z.strictObject({
  source: ReuseSource,
  destination: ReuseRoom,
  mapping: z
    .array(z.strictObject({ ...ReuseRole, to: ReuseValue }))
    .min(1)
    .max(64),
  lines: z.array(z.string().min(1).max(512)).min(1).max(512),
  backoffScope: z.enum(['rule', 'device']),
  backoffSeconds: z.int().min(0).max(86400),
  cooldownSeconds: z.int().min(0).max(86400),
});
export type RoutineReuseReview = z.infer<typeof RoutineReuseReview>;

export const RuleReuseInput = z.discriminatedUnion('action', [
  ...RoutineReuseRequest.options,
  z.strictObject({ action: z.literal('preview'), edit: ReuseEdit }),
  z.strictObject({ action: z.literal('save'), review: RequestId }),
  z.strictObject({ action: z.literal('cancel'), review: RequestId }),
  z.strictObject({ action: z.literal('undo'), undo: RequestId }),
]);
export type RuleReuseInput = z.infer<typeof RuleReuseInput>;

export const RuleReuseOutput = z.discriminatedUnion('status', [
  ...RoutineReuseResult.options,
  z.strictObject({
    status: z.literal('preview'),
    edit: ReuseEdit,
    review: RequestId.nullable(),
    expires: Timestamp,
    effect: z.literal('routine_off'),
    reuse: RoutineReuseReview,
    conflicts: z
      .array(z.strictObject({ why: z.enum(['unverified', 'another_routine']), value: ValueId }))
      .max(64),
  }),
  z.strictObject({ status: z.literal('saved'), undo: RequestId, created: RuleId }),
  z.strictObject({ status: z.enum(['cancelled', 'undone']) }),
]);
export type RuleReuseOutput = z.infer<typeof RuleReuseOutput>;
