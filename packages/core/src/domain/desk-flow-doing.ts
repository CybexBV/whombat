/**
 * What a coding thread on the Software page is busy with (Whombat software-page.md), read from its latest steps:
 * reading the code, thinking, editing it, testing it, fixing what a test found, building, shipping (a land, a push, a
 * pull request, a release), working with its helpers, or another command; and what it did over the last half hour.
 * `desk-screens.ts` puts these on `DeskFlowThread`.
 */
import { z } from 'zod';

export const DESK_FLOW_DOINGS = [
  'reading',
  'thinking',
  'editing',
  'testing',
  'fixing',
  'building',
  'shipping',
  'helpers',
  'command',
] as const;
export const DeskFlowDoing = z.enum(DESK_FLOW_DOINGS);
export type DeskFlowDoing = z.infer<typeof DeskFlowDoing>;
/** How far back a thread's trail goes (seconds), and at most how many parts it has. */
export const DESK_FLOW_TRAIL_S = 1800;
export const DESK_FLOW_TRAIL_MAX = 90;

/**
 * A part of a thread's trail: what it did for `s` seconds (nothing: it did nothing the page knows of), and whether the
 * test it ran then failed.
 */
export const DeskFlowTrailPart = z.object({
  doing: DeskFlowDoing.optional(),
  s: z.number().int().min(1).max(DESK_FLOW_TRAIL_S),
  failed: z.boolean().optional(),
});
export type DeskFlowTrailPart = z.infer<typeof DeskFlowTrailPart>;

/**
 * A thread's `doing` since `doingSince` (`held`: its turn waits for a command it left running), and its `trail`: what it did over the last half hour, oldest first, ending at
 * the view's time.
 */
export const DeskFlowThreadDoing = z.object({
  doing: DeskFlowDoing.optional(),
  doingSince: z
    .string()
    .max(40)
    .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/)
    .optional(),
  held: z.boolean().optional(),
  trail: z.array(DeskFlowTrailPart).max(DESK_FLOW_TRAIL_MAX).optional(),
});
