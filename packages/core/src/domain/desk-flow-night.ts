/**
 * The last night's full check of the main versions on the Software page (Whombat software-page.md). `desk-screens.ts`
 * puts it on `DeskFlowShip`.
 */
import { z } from 'zod';
import { displayLine as line } from './display-text.js';

const Count = z.number().int().min(0).max(1_000_000);

/**
 * How the feed's own project's went (`running` while it runs), when it ended, and how many other projects' found a
 * problem or couldn't run (`others`). One that failed may say how many nights in a row (`nights`), how many tests
 * (`failed`) and the first of them (`what`), and that none of them failed the last time before (`fresh`: it failed
 * again, on something else); `fix` is the Whombat's: a coding thread is at work on it, or was and is
 * done.
 */
export const DeskFlowNight = z.object({
  state: z.enum(['running', 'passed', 'failed']),
  at: z
    .string()
    .max(40)
    .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/)
    .optional(),
  others: Count.optional(),
  nights: Count.optional(),
  failed: Count.optional(),
  what: z.array(line(120)).max(3).optional(),
  fresh: z.boolean().optional(),
  fix: z.enum(['working', 'done']).optional(),
});
