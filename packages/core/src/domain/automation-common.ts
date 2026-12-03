/**
 * Shared automation primitives used by both `@whombat/core/domain/automation` and
 * `@whombat/core/house/automations/model` without creating a circular dependency.
 */
import { z } from 'zod';

export const AutomationId = z
  .string()
  .regex(/^aut_[A-Za-z0-9_-]{1,64}$/, { message: 'Expected an aut_ id' })
  .describe('aut_ id');
export type AutomationId = z.infer<typeof AutomationId>;

export const AutomationRunId = z
  .string()
  .regex(/^arn_[A-Za-z0-9_-]{1,64}$/, { message: 'Expected an arn_ id' })
  .describe('arn_ id');
export type AutomationRunId = z.infer<typeof AutomationRunId>;

/** What to do with a local time that does not exist (spring forward) or happens twice (fall back). */
export const DstPolicy = z
  .object({
    /** `shift`: run at the same wall-clock distance after the gap (02:30 → 03:30); `skip`: not that day. */
    skipped: z.enum(['shift', 'skip']).default('shift'),
    /** `once`: the first of the two; `twice`: both. */
    repeated: z.enum(['once', 'twice']).default('once'),
  })
  .strict();
export type DstPolicy = z.infer<typeof DstPolicy>;
