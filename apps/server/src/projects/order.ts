/**
 * A roadmap's order: which earlier steps each step needs, and which folders it works in. Steps that don't need each
 * other may work at the same time (`readyMilestones`); this file turns what the roadmap says into the record and
 * refuses an order that would let two steps build over each other.
 */
import type { ProjectMilestoneInput } from '@whombat/core';
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import type { StoredStep } from '../domain/plans';
import { ApiError, conflict } from '../lib/errors';
import { AT_WORK, independentPair, LANDED, mayWorkBeside, needsOf, pathsOverlap } from './record';

type Order = Pick<ProjectMilestone, 'parallelWithPrevious' | 'dependsOn' | 'needs' | 'paths'>;

/** Every step before step `i` (0-based) by number; the older pair form leaves out the step just before. Pure. */
const earlierSteps = (i: number, pair: boolean): number[] =>
  Array.from({ length: i }, (_, n) => n + 1).filter((n) => !(pair && n === i));

/**
 * Step `i`'s order on the record. A roadmap that names no `after` and no `paths` anywhere keeps the order it always
 * had (each step waits for every earlier one), so redrafting one from before doesn't change what was approved. A step
 * that started keeps what it needs (one from before needs nothing more): it can't wait for anything any more, and
 * changing it could hold back its own next builder. It may be given paths, so a new step can work beside it. Pure.
 */
export function milestoneOrder(
  input: readonly Pick<ProjectMilestoneInput, 'after' | 'paths' | 'parallelWithPrevious'>[],
  i: number,
  steps: readonly Pick<StoredStep, 'id'>[],
  started?: ProjectMilestone,
): Order {
  const m = input[i] ?? {};
  const paths = [...new Set(m.paths ?? [])].sort();
  const pair = !!m.parallelWithPrevious && !m.after;
  const own = {
    parallelWithPrevious: pair,
    dependsOn: steps[i - (pair ? 2 : 1)]?.id ?? null,
  };
  const ordered = input.some((x) => x.after || x.paths?.length);
  const needs = ordered
    ? [...new Set(m.after ?? earlierSteps(i, !!m.parallelWithPrevious))]
        .sort((a, b) => a - b)
        .map((n) => steps[n - 1]?.id ?? '')
    : undefined;
  if (started)
    return {
      parallelWithPrevious: !!started.parallelWithPrevious,
      dependsOn: started.dependsOn,
      // A step from before that started waits for nothing any more; a redraft that names no order leaves it as it was.
      needs: started.needs ?? (ordered ? [] : undefined),
      // Left out, its folders stay: the step beside it was started on them.
      paths: m.paths !== undefined ? paths : (started.paths ?? []),
    };
  return { ...own, needs, paths };
}

/**
 * The milestones with the order named for some of their steps, the rest of the roadmap as it is: a step left out keeps
 * its order (in a roadmap without one, every earlier step, or the step before it left out for an older pair), and a
 * step that started needs nothing more. Returns the order as a roadmap would name it too, for `checkOrder`. Pure;
 * throws `after` for a step that isn't on the roadmap.
 */
export function reordered(
  project: Pick<ProjectRow, 'milestones'>,
  order: readonly { step: number; after: readonly number[]; paths?: readonly string[] }[],
  started: (m: ProjectMilestone) => boolean,
): {
  milestones: ProjectMilestone[];
  input: Pick<ProjectMilestoneInput, 'after' | 'paths' | 'parallelWithPrevious'>[];
} {
  const ms = project.milestones;
  if (order.some((s) => s.step > ms.length)) throw conflict('after');
  const given = new Map(order.map((s) => [s.step, s]));
  const number = (id: string) => ms.findIndex((x) => x.stepId === id) + 1;
  const input = ms.map((m, i) => {
    const s = given.get(i + 1);
    return s
      ? { after: [...s.after], paths: s.paths ? [...s.paths] : m.paths }
      : { after: m.needs?.map(number), paths: m.paths, parallelWithPrevious: m.parallelWithPrevious };
  });
  const steps = ms.map((m) => ({ id: m.stepId }));
  const milestones = ms.map((m, i) => ({
    ...m,
    ...milestoneOrder(input, i, steps, started(m) ? m : undefined),
  }));
  return { milestones, input };
}

/**
 * What a roadmap's order may say: a step needs only steps before it; two steps in one repository that may work at the
 * same time both name paths that don't overlap (else one would build over the other); and two steps already at work
 * stay able to work side by side. A landed step works beside nothing any more, and waiting for it is waiting for
 * nothing. Pure; throws `parallel` or `after`.
 */
export function checkOrder(
  project: Pick<ProjectRow, 'milestones' | 'repo'>,
  input: readonly Pick<ProjectMilestoneInput, 'after'>[],
) {
  input.forEach((m, i) => {
    if (m.after?.some((n) => n > i)) throw conflict('after');
  });
  const ms = project.milestones;
  // The older pair form still holds only for an independent pair in two repositories.
  ms.forEach((m, i) => {
    const previous = ms[i - 1];
    if (!m.needs && m.parallelWithPrevious && !LANDED.includes(m.state)) {
      if (!previous || !independentPair(project, previous, m))
        throw new ApiError('conflict', 'pair', { details: `${i + 1}` });
    }
  });
  const open = (m: ProjectMilestone) => !LANDED.includes(m.state);
  const before = ms.map(() => new Set<number>());
  ms.forEach((m, i) => {
    for (const id of needsOf(project, m)) {
      const k = ms.findIndex((x) => x.stepId === id);
      if (k < 0 || k >= i) throw conflict('after');
      const earlier = ms[k] as ProjectMilestone;
      if (!open(earlier)) continue;
      before[i]?.add(k);
      for (const j of before[k] ?? []) before[i]?.add(j);
    }
  });
  const refuse = (k: number, i: number) => {
    const left = ms[k]?.paths ?? [];
    const right = ms[i]?.paths ?? [];
    const a = left.find((x) => right.some((y) => pathsOverlap(x, y)));
    const b = a && right.find((y) => pathsOverlap(a, y));
    throw new ApiError('conflict', 'parallel', {
      details: { first: k + 1, second: i + 1, overlap: a && b ? [a, b] : null },
    });
  };
  ms.forEach((b, i) => {
    for (let k = 0; k < i; k++) {
      const a = ms[k] as ProjectMilestone;
      if (!open(a) || !open(b)) continue;
      const both = AT_WORK.includes(a.state) && AT_WORK.includes(b.state);
      if (both && (before[i]?.has(k) || !mayWorkBeside(project, a, b))) refuse(k, i);
      if (!before[i]?.has(k) && !mayWorkBeside(project, a, b)) refuse(k, i);
    }
  });
}
