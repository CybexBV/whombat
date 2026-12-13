/**
 * A person's Refresh title, answered (docs/decisions/thread-titles.md): the turn starts at once and the answer waits for
 * it, up to `RETITLE_WAIT_MS`, so the apps can say “The title still fits.”; after that it is `later` and the title shows
 * by itself when it comes.
 */
import type { RetitleOutcome } from '@whombat/core';
import type { Services } from '../services';
import { nudgeThreadTitles, untilTitleSettled } from './nudge';
import { titleStateOf } from './read';
import { retitleOutcome } from './rules';

/** How long a refresh's answer waits for the new title (the apps wait 30 seconds for an answer). */
export const RETITLE_WAIT_MS = 20_000;

/** Starts the refreshed title's turn and answers how it came out. */
export async function retitled(
  services: Services,
  burrowId: string,
  rootId: string,
  before: string | null,
  waitMs = RETITLE_WAIT_MS,
): Promise<RetitleOutcome> {
  const settled = untilTitleSettled(rootId, waitMs);
  await nudgeThreadTitles(services, burrowId);
  const now = await titleStateOf(services.db, rootId);
  if (!now || (now.state !== 'due' && now.state !== 'writing')) return retitleOutcome(before, now);
  await settled;
  return retitleOutcome(before, await titleStateOf(services.db, rootId));
}
