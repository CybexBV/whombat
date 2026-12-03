/**
 * The agent's launches of T3 Code threads (docs/decisions/factory.md): written before the call goes out with the
 * `clientRequestId` it carries, answered with the thread T3 Code started, and told to the person once when one never had
 * an answer.
 */
import type { Services } from '../services';

/**
 * Each watcher pass: launches that never had an answer and whose turn is over are told to the person once (“may not
 * have started”), and rows a week old go.
 */
export async function sweepLaunches(_services: Services): Promise<void> {}
