/**
 * A T3 Code thread’s own task list read in full (docs/decisions/t3code.md): the newest plan item among the
 * items read, read again at its whole length when T3 Code cut it short, and only when it changed since the last time.
 * T3 Code ticks tasks off by editing that item in place, so the thread doesn't grow and a read of its newest items may
 * not reach it: while the thread works, the list is read again by its id now and then.
 * A job's watch and a project's pass both read it this way.
 */

import { list, rec, str } from '../things/words';
import { isPlanItem, planOf, type T3Progress } from './progress';

/** The longest a plan item is read again when T3 Code cut it short in a page of items. */
const PLAN_READ_MAX = 8000;
/** While a thread works, its task list not seen whole for this long is read again by its id. */
export const PLAN_RECHECK_MS = 60_000;

/**
 * When each reader's task list was last seen whole (by `opts.key`: a job's watch and a project's pass keep their own),
 * kept in memory: a restart reads it again sooner.
 */
const seenWhole = new Map<string, number>();

/** A short fingerprint of the text read, so an edit that keeps the item's time still reads as a change. */
function fingerprint(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return `${text.length}.${(h >>> 0).toString(36)}`;
}

const keyOf = (item: Record<string, unknown>) =>
  `${str(item.itemId) ?? str(item.position)}@${str(item.updatedAt) ?? ''}#${fingerprint(str(item.text) ?? '')}`;

/** The item id a plan key names (the key is `<itemId>@<updatedAt>#<fingerprint>`). */
const idOfKey = (key: string | null) => {
  if (!key) return null;
  const at = key.lastIndexOf('@');
  return at > 0 ? key.slice(0, at) : null;
};

/**
 * The progress with the thread's task list from `body` (a page of its items): unchanged when no plan item is in it or
 * the newest is the one read before (`planKey`); a read that fails keeps the list it had. With `working`, a list that
 * wasn't seen whole in this read (outside it, or cut short) is read again by its id at most every `PLAN_RECHECK_MS`.
 */
export async function withPlan(
  read: (args: Record<string, unknown>) => Promise<unknown>,
  threadId: string,
  body: unknown,
  p: T3Progress,
  opts: { now?: Date; working?: boolean; key?: string } = {},
): Promise<T3Progress> {
  const now = (opts.now ?? new Date()).getTime();
  const seenKey = opts.key ?? threadId;
  for (const [id, at] of seenWhole) if (now - at > 24 * 3600_000) seenWhole.delete(id);
  const readItem = (itemId: string) =>
    read({ threadId, view: 'activity', itemId, limit: 1, maxCharsPerItem: PLAN_READ_MAX })
      .then(
        (b) =>
          list(rec(b).items)
            .map(rec)
            .find((i) => str(i.itemId) === itemId) ?? null,
      )
      .catch(() => null);
  const apply = (item: Record<string, unknown>, key: string): T3Progress => {
    const steps = planOf(item);
    return { ...p, planKey: key, ...(steps.length ? { plan: steps } : {}) };
  };

  const plan = list(rec(body).items).map(rec).filter(isPlanItem).at(-1);
  const whole = plan !== undefined && plan.textTruncated !== true;
  if (plan) {
    const planKey = keyOf(plan);
    if (planKey !== p.planKey) {
      const itemId = str(plan.itemId);
      const full = whole ? plan : itemId ? await readItem(itemId) : null;
      if (full) seenWhole.set(seenKey, now);
      // A list cut short that couldn't be read whole keeps the old key, so the next read tries again.
      return full ? apply(full, planKey) : p;
    }
    if (whole) {
      seenWhole.set(seenKey, now);
      return p;
    }
  }

  // The list read before, edited in place where this read didn't reach (or cut short): read again now and then.
  const itemId = plan ? str(plan.itemId) : idOfKey(p.planKey);
  if (!opts.working || !itemId || now - (seenWhole.get(seenKey) ?? 0) < PLAN_RECHECK_MS) return p;
  seenWhole.set(seenKey, now);
  const full = await readItem(itemId);
  // The key stays the one this read's items give, so the next read of the same item doesn't count it as changed.
  return full ? apply(full, p.planKey ?? keyOf(full)) : p;
}
