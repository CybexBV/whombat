/**
 * Which build first brought a change to this Whombat, for Reached Beta (docs/decisions/projects-place.md). The running
 * build is known to have each change asked about; the question is whether an earlier one already had it, so a week of
 * changes read for the first time doesn't all count as reaching Beta today.
 */

/** A build that ran on this Whombat: when it first started, the commit it was made from (null: not kept), its version. */
export interface BuildRun {
  start: Date;
  commit: string | null;
  version: string;
}

export interface ChangeLanded {
  sha: string;
  landedAt: Date;
}

/**
 * The build each change first came with, as an index into `builds` (oldest first, the running build last). `changes`
 * are newest first along the default branch's first parents, and the running build has every one.
 *
 * A build that started before a change landed can't have it. Of the builds after, one whose commit is kept is asked;
 * one whose commit isn't is taken to have it, as nothing says otherwise. A change that landed before every build kept
 * here is left out (an earlier build nobody kept may have brought it), and so is one a question about it didn't answer
 * or that the `budget` of questions left unasked: a later read asks again.
 */
export async function firstBuilds(
  changes: readonly ChangeLanded[],
  builds: readonly BuildRun[],
  has: (sha: string, commit: string) => Promise<boolean | null>,
  budget: number,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const running = builds.length - 1;
  let asked = 0;
  // A build has the oldest of the changes that landed before it started: where they begin is found by halving, once.
  const splits = new Map<number, number | null>();
  const split = async (r: number): Promise<number | null> => {
    const build = builds[r] as BuildRun & { commit: string };
    let lo = changes.findIndex((c) => c.landedAt < build.start);
    if (lo < 0) return changes.length;
    let hi = changes.length;
    while (lo < hi) {
      if (asked >= budget) return null;
      asked++;
      const mid = Math.floor((lo + hi) / 2);
      const yes = await has((changes[mid] as ChangeLanded).sha, build.commit);
      if (yes === null) return null;
      if (yes) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  for (const [i, change] of changes.entries()) {
    const after = builds.findIndex((b) => b.start > change.landedAt);
    const from = after < 0 ? running : after;
    if (from === 0) continue;
    let first: number | null = from;
    for (let r = from; r < running; r++) {
      if (!builds[r]?.commit) continue;
      if (!splits.has(r)) splits.set(r, await split(r));
      const at = splits.get(r);
      if (at === null || at === undefined) {
        first = null;
        break;
      }
      if (i >= at) break;
      first = r + 1;
    }
    if (first !== null) out.set(change.sha, first);
  }
  return out;
}
