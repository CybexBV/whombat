/**
 * Which of T3 Code's threads the Software page's builds hang on (software-page.md): the one whose agent checks or joins
 * a change, the ones that always have a place on the page for it, and whether one is on last night's failed check.
 */
import type { DeskBuildFeedShip } from '@whombat/core';
import { AT_WORK } from '../../t3code/status';
import { type AgentCard, type BranchThread, namedChanges } from './software-changes';
import { flowKey } from './software-sources';

/** T3 Code's threads as far as these questions go. */
interface Threads {
  connectionId: string;
  threads: readonly { id: string; parent: string | null; title: string; status: string; createdAt: string }[];
}

export const atWork = (status: string) => (AT_WORK as readonly string[]).includes(status);

/**
 * The card of the thread whose agent ran a change's check or join, from T3 Code's id of that thread: its own card when
 * the page shows it, else its lead's (a helper works under its lead's card), up to the thread at the top.
 */
export function agentCardOf(code: Threads, shown: ReadonlySet<string>): AgentCard {
  const parents = new Map(code.threads.map((t) => [t.id, t.parent]));
  return (t3Thread) => {
    let id: string | null | undefined = t3Thread;
    for (let depth = 0; id && depth < 8; depth++) {
      const key = flowKey(code.connectionId, id);
      if (shown.has(key)) return key;
      id = parents.get(id);
    }
    return undefined;
  };
}

/**
 * The top-level threads a change on its way hangs on, by T3 Code's id: the one whose agent checks or joins it (a
 * helper's lead), or the one on its branch in its project. The page always keeps a place for these.
 */
export function threadsOnTheWay(
  code: Threads,
  ship: Pick<DeskBuildFeedShip, 'changes'> | null | undefined,
  branchThreads: ReadonlyMap<string, readonly BranchThread[]> | undefined,
): Set<string> {
  const top = new Map(
    code.threads.filter((t) => !t.parent).map((t) => [flowKey(code.connectionId, t.id), t.id]),
  );
  const cardOf = agentCardOf(code, new Set(top.keys()));
  const going = (ship?.changes ?? []).filter((c) => c.stop === 'check' || c.stop === 'join');
  const linked = namedChanges(going, branchThreads ?? new Map(), cardOf);
  return new Set(linked.flatMap((c) => (c.thread && top.get(c.thread)) || []));
}

/**
 * A coding thread started to fix the night's full check has this title, in every language: the screen's button asks for
 * it. A thread that only speaks of the check (“Why does the full check fail?”) fixes nothing.
 */
const NIGHT_THREAD = /^\s*fix last night[’']s full check\b/i;
/** The words of that title T3 Code is asked for: an apostrophe may be typed either way. */
const NIGHT_WORDS = 'full check';

/**
 * What `t3_thread_list` is asked for the threads on last night's check. Asked by title: a finished one soon leaves the
 * list of the latest threads the page reads, and the card would call for a fix that is already there.
 */
export const NIGHT_THREADS = { allProjects: true, titleContains: NIGHT_WORDS, limit: 20 } as const;

/**
 * Whether someone is on last night's failed check: a thread at work with its title, or one started since that is done.
 * Tonight's check then says whether it helped.
 */
export function nightFix(
  night: DeskBuildFeedShip['night'],
  code: Pick<Threads, 'threads'> | null,
): 'working' | 'done' | undefined {
  if (night?.state !== 'failed' || !code) return undefined;
  const on = code.threads.filter((t) => !t.parent && NIGHT_THREAD.test(t.title));
  if (on.some((t) => atWork(t.status))) return 'working';
  const since = Date.parse(night.at ?? '');
  return on.some((t) => t.status === 'completed' && Date.parse(t.createdAt) >= since) ? 'done' : undefined;
}
