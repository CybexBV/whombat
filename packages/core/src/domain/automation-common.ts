/**
 * Automation primitives (ids, the time-change policy, a step's common fields) kept apart from
 * `domain/automation.ts` so modules it imports can use them without a circular import.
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

/** Step id: referenced from templates (`{{steps.investigate.text}}`) and conditions. */
export const AutomationStepId = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/, { message: 'Step ids are lowercase letters, digits and _' });

/** What every step has besides its kind. */
export const StepBase = {
  id: AutomationStepId,
  /** Shown in the step timeline; defaults to the kind's own label. */
  name: z.string().trim().min(1).max(80).optional(),
  /** Minutes before the step is stopped as failed (each kind has its own default and ceiling). */
  timeoutMinutes: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 60)
    .optional(),
  /** Retries after a failure whose outcome is known (never after an uncertain one). */
  retries: z.number().int().min(0).max(3).default(0),
};
