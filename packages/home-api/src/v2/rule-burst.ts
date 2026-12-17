/**
 * Home API 2.37: a rule's `burst` (`RuleRow.burst`), why one run of it can't be sent whole.
 *
 * The Home box admits a run's commands only when all of them fit the rate limits routines run under: so many commands
 * within a window in all, and so many to one device within its own window, worst case over the rule's paths, with its
 * scenes as a run sends them now. A rule over a limit never sends the first part of a burst and refuses the rest: its
 * run is refused before its first command, and saving it is refused. Pacing it would change its timing, so the Home box
 * never does that by itself.
 *
 * `burst` says which part of the rule is over (`do`, or `until_do` for its `until` steps), how many commands that part
 * can send within the window (`commands`), the limit (`max`) and the window (`windowMs`), and whether the limit is one
 * device's (`perDevice`). It names no device: the app offers the repair, fewer steps or a delay between them, and the
 * person reviews it as any change. A rule within every limit has no `burst`. An asker below 2.37 hears no `burst`
 * (`answerForMinor`), and every older answer stays as it was.
 */
import { z } from 'zod';

export { HOME_EQUIPMENT_MINOR as HOME_RULE_BURST_MINOR } from './equipment-review.js';

export const RULE_BURST_PARTS = ['do', 'until_do'] as const;

const Safe = z.int().min(0).max(Number.MAX_SAFE_INTEGER);

export const RuleBurst = z
  .strictObject({
    part: z.enum(RULE_BURST_PARTS),
    commands: Safe.min(1),
    max: Safe,
    windowMs: Safe.min(1),
    perDevice: z.boolean(),
  })
  .refine((b) => b.commands > b.max, 'more commands than the limit');
export type RuleBurst = z.infer<typeof RuleBurst>;
