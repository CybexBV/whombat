/**
 * The policy the daemon holds. Each opening lapses on the daemon's own clock, `ttlMs` after the policy that carried it
 * arrived, whether or not another policy ever comes. The runner renews its openings with every policy it sets (every
 * half minute at least), so a runner that stopped, or whose removal never got here, can't keep a production server
 * open. The rest of the policy stays as it was: production servers closed, the home networks and local network as set.
 */
import { type NetPolicy, precompileFrozenRanges, sameStringList, type TimedOpening } from './rules';

/** A monotonic clock: a changed wall clock can't stretch an opening. */
const monotonic = () => performance.now();
const EMPTY_LIST: readonly string[] = Object.freeze([]);

export class HeldPolicy {
  readonly #now: () => number;
  #homeNetworks: readonly string[] = EMPTY_LIST;
  #production: readonly string[] = EMPTY_LIST;
  #lan = false;
  #hasPolicy = false;
  #open: { opening: TimedOpening; until: number }[] = [];

  constructor(now: () => number = monotonic) {
    this.#now = now;
  }

  /** A new policy from the runner: its openings hold for their `ttlMs` from now. */
  set(policy: NetPolicy): void {
    // Freeze and precompile address snapshots once; reuse them across renewals when unchanged.
    if (!this.#hasPolicy || !sameStringList(this.#homeNetworks, policy.homeNetworks)) {
      this.#homeNetworks =
        policy.homeNetworks.length === 0 ? EMPTY_LIST : Object.freeze(policy.homeNetworks.slice());
      precompileFrozenRanges(this.#homeNetworks);
    }
    if (!this.#hasPolicy || !sameStringList(this.#production, policy.production)) {
      this.#production =
        policy.production.length === 0 ? EMPTY_LIST : Object.freeze(policy.production.slice());
      precompileFrozenRanges(this.#production);
    }
    this.#lan = policy.lan;
    this.#hasPolicy = true;
    if (policy.open.length === 0) {
      this.#open = [];
    } else {
      const now = this.#now();
      const next = new Array<{ opening: TimedOpening; until: number }>(policy.open.length);
      for (let i = 0; i < policy.open.length; i++) {
        const opening = policy.open[i] as TimedOpening;
        next[i] = {
          opening: { address: opening.address, port: opening.port, ttlMs: opening.ttlMs },
          until: now + opening.ttlMs,
        };
      }
      this.#open = next;
    }
  }

  /** The policy now, with only the openings still holding (`ttlMs`: what is left of each); null until one was set. */
  get(): NetPolicy | null {
    if (!this.#hasPolicy) return null;
    let open: TimedOpening[];
    if (this.#open.length === 0) {
      open = [];
    } else {
      const now = this.#now();
      open = [];
      for (let i = 0; i < this.#open.length; i++) {
        const o = this.#open[i] as { opening: TimedOpening; until: number };
        if (o.until > now) {
          open.push({ ...o.opening, ttlMs: Math.ceil(o.until - now) });
        }
      }
    }
    return {
      homeNetworks: this.#homeNetworks as string[],
      lan: this.#lan,
      production: this.#production as string[],
      open,
    };
  }
}
