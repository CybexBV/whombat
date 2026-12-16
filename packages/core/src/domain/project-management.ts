import { z } from 'zod';
import { CodeProjectId, PlanId, ProjectId, StepId } from '../ids.js';
import { Timestamp } from './common.js';

const note = z.string().max(2000);
export const CodeProjectMemory = z.strictObject({
  purpose: note,
  audience: note,
  priorities: note,
  decisions: note,
  ruledOut: note,
});
export type CodeProjectMemory = z.infer<typeof CodeProjectMemory>;

const hour = z.number().int().min(0).max(23);
export const ProjectQueue = z.strictObject({
  enabled: z.boolean(),
  limit: z.number().int().min(1).max(2),
  startHour: hour,
  endHour: hour,
  stopOnDecision: z.boolean(),
  expiresAt: Timestamp.optional().describe(
    'For a one-time run, the exact end with UTC offset. Omit only for a repeating schedule.',
  ),
});
export type ProjectQueue = z.infer<typeof ProjectQueue>;

const lane = z.enum(['now', 'next', 'later', 'aside']);
const revision = z.number().int().nonnegative();
const entry = z.object({ projectId: ProjectId, lane });
/** Kept on the box. Consent belongs to one person and a single version of the plan. */
export const CodeProjectManagement = z.object({
  revision,
  memory: CodeProjectMemory,
  queue: ProjectQueue,
  items: z.array(
    entry.extend({
      approval: z
        .object({
          planId: PlanId,
          stepId: StepId,
          fingerprint: z.string().min(1),
          personId: z.string().min(1),
        })
        .nullable(),
    }),
  ),
});
export type CodeProjectManagement = z.infer<typeof CodeProjectManagement>;

export const ProjectSignal = z.object({
  kind: z.enum(['overlap', 'stalled', 'repeated', 'covered', 'almost', 'recurring']),
  titles: z.array(z.string().min(1).max(300)).min(1).max(3),
});
export type ProjectSignal = z.infer<typeof ProjectSignal>;
export const ProjectShipment = z.object({
  title: z.string().min(1).max(300),
  at: Timestamp,
  url: z.string().max(2000).nullable(),
  stage: z.enum(['landed', 'waiting_beta', 'beta', 'finished']),
  tryUrl: z.string().max(2000).nullable(),
});
export type ProjectShipment = z.infer<typeof ProjectShipment>;

export const ProjectBoard = CodeProjectManagement.omit({ items: true }).extend({
  items: z.array(entry.extend({ queued: z.boolean() })).max(40),
  signals: z.array(ProjectSignal).max(10),
  history: z.array(ProjectShipment).max(100),
});
export type ProjectBoard = z.infer<typeof ProjectBoard>;
export const ManageProjectBody = z.discriminatedUnion('action', [
  z.strictObject({ revision, action: z.literal('memory'), memory: CodeProjectMemory }),
  z.strictObject({ revision, action: z.literal('queue'), queue: ProjectQueue }),
  z.strictObject({
    revision,
    action: z.literal('move'),
    projectId: ProjectId,
    lane,
    index: z.number().int().min(0).max(40),
  }),
  z.strictObject({
    revision,
    action: z.literal('enqueue'),
    projectId: ProjectId,
    planId: PlanId,
    stepId: StepId,
    expectedAt: Timestamp,
  }),
  z.strictObject({ revision, action: z.literal('remove'), projectId: ProjectId }),
]);
export type ManageProjectBody = z.infer<typeof ManageProjectBody>;

export const ProjectBriefing = z.object({
  since: Timestamp,
  at: Timestamp,
  updates: z
    .array(
      z.object({
        codeProjectId: CodeProjectId,
        landed: z.number().int().nonnegative(),
        beta: z.number().int().nonnegative(),
        finished: z.number().int().nonnegative(),
        failed: z.number().int().nonnegative(),
        title: z.string().max(300).nullable(),
      }),
    )
    .max(100),
});
export type ProjectBriefing = z.infer<typeof ProjectBriefing>;
