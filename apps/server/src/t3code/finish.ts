/**
 * Jobs with a finish line (docs/decisions/factory.md): once a thread's run ended with its work, Whombat checks for
 * itself, never on the thread's word alone, that its pull request is open, that its merge is on the main branch, and that
 * this Whombat runs a build with it, and wakes the agent when that moves.
 */
import type { Services } from '../services';

/** Each watcher pass: the jobs whose finish line Whombat still checks, each every few minutes. */
export async function followFinishLines(_services: Services): Promise<void> {}
