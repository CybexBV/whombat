/**
 * A T3 Code thread’s own task list read in full (docs/decisions/t3code.md): the newest plan item among the
 * items read, read again at its whole length when T3 Code cut it short, and only when it changed since the last time.
 * A job's watch and a project's pass both read it this way.
 */

import { list, rec, str } from '../things/words';
import { isPlanItem, planOf, type T3Progress } from './progress';

/** The longest a plan item is read again when T3 Code cut it short in a page of items. */
const PLAN_READ_MAX = 8000;

/**
 * The progress with the thread's task list from `body` (a page of its items): unchanged when no plan item is in it or
 * the newest is the one read before (`planKey`); a read that fails keeps the list it had.
 */
export async function withPlan(
  read: (args: Record<string, unknown>) => Promise<unknown>,
  threadId: string,
  body: unknown,
  p: T3Progress,
): Promise<T3Progress> {
  const plan = list(rec(body).items).map(rec).filter(isPlanItem).at(-1);
  const planKey = plan ? `${str(plan.itemId) ?? str(plan.position)}@${str(plan.updatedAt) ?? ''}` : null;
  if (!plan || planKey === p.planKey) return p;
  const itemId = str(plan.itemId);
  const full =
    plan.textTruncated === true && itemId
      ? await read({ threadId, view: 'activity', itemId, limit: 1, maxCharsPerItem: PLAN_READ_MAX })
          .then(
            (b) =>
              list(rec(b).items)
                .map(rec)
                .find((i) => str(i.itemId) === itemId) ?? null,
          )
          .catch(() => null)
      : plan;
  const steps = full ? planOf(full) : [];
  return { ...p, planKey, ...(steps.length ? { plan: steps } : {}) };
}
