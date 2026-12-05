/** A checklist task as the delegation commands take it. */
import {
  DELEGATION_AREA_MAX,
  DELEGATION_AREAS_MAX,
  DELEGATION_BRIEF_MAX,
  DELEGATION_TASK_TITLE_MAX,
  DELEGATION_WHY_MAX,
  WorkKind,
} from '@whombat/core';
import { z } from 'zod';

const N = z.number().int().min(1).max(99);

/** One task as a command takes it: the agent's words, and the AI resolved from what T3 Code runs. */
export const TaskSpec = z.object({
  title: z.string().min(1).max(DELEGATION_TASK_TITLE_MAX),
  why: z.string().max(DELEGATION_WHY_MAX).nullable(),
  brief: z.string().min(1).max(DELEGATION_BRIEF_MAX),
  picked: z.boolean(),
  /** The number of the task it comes after, on the card as it will be. */
  after: N.nullable(),
  provider: z.string().min(1).max(40).nullable(),
  model: z.string().min(1).max(80).nullable(),
  modelLabel: z.string().min(1).max(60).nullable(),
  /** Its model's options in T3 Code (a council's builder seat's effort, CNL-60). */
  options: z
    .array(z.object({ id: z.string().min(1).max(40), value: z.union([z.string().max(40), z.boolean()]) }))
    .max(8)
    .nullable()
    .default(null),
  /** Its kind of work under Settings → Software development: its reviewers come from it. Null: none named. */
  workKind: WorkKind.nullable().default(null),
  /** The parts it changes (DLG-24). */
  areas: z.array(z.string().min(1).max(DELEGATION_AREA_MAX)).max(DELEGATION_AREAS_MAX).default([]),
});
export type TaskSpec = z.input<typeof TaskSpec>;
