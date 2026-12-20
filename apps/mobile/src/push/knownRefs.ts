/**
 * What the Whombat said each managed push is about, by its ref, for the app's life (a ref always names the same item).
 * The shade check looks up the notifications on screen as soon as the app is open, so tapping one of them opens its
 * item at once instead of waiting for the Whombat again; a tap's own answer is kept here too.
 *
 * It holds at most `KNOWN_REFS_MAX` refs, dropping the one learned longest ago first: a phone that stays open for weeks
 * would otherwise keep every push it ever saw. Sign-out empties it (`ApplianceRoot`'s scope guard).
 */
import type { ShadeTarget } from './shade';

/** Far more refs than a shade ever shows at once. */
export const KNOWN_REFS_MAX = 500;

/**
 * A `Map` with a cap: setting a new ref past the cap drops the oldest one. A `Map` keeps insertion order, so the oldest
 * is its first key and the drop is O(1).
 */
export class CappedRefs<V> extends Map<string, V> {
  constructor(private readonly max: number) {
    super();
  }

  override set(key: string, value: V): this {
    // Learned again: it counts as new, so it goes to the end of the order.
    if (super.has(key)) super.delete(key);
    super.set(key, value);
    while (this.size > this.max) {
      const oldest = this.keys().next();
      if (oldest.done) break;
      super.delete(oldest.value);
    }
    return this;
  }
}

export const knownPushRefs: Map<string, ShadeTarget> = new CappedRefs<ShadeTarget>(KNOWN_REFS_MAX);

const GONE_PREFIX = 'gone:';

export function targetRefKey(scope: string, ref: string): string {
  return `link:${scope}\u0000${ref}`;
}

/** Scoped key for a missing ref so a `gone` answer on one Whombat never poisons another. */
export function goneRefKey(applianceId: string, ref: string): string {
  return `${GONE_PREFIX}${applianceId}\u0000${ref}`;
}

/** Both kinds of answer belong to the same person, permission generation and Whombat. */
export function targetsForAppliance(
  targets: ReadonlyMap<string, ShadeTarget>,
  scope: string | null,
): ReadonlyMap<string, ShadeTarget> {
  const get = (ref: string) =>
    scope ? (targets.get(targetRefKey(scope, ref)) ?? targets.get(goneRefKey(scope, ref))) : undefined;
  return { get, has: (ref: string) => get(ref) !== undefined } as ReadonlyMap<string, ShadeTarget>;
}
