/**
 * The settle line of the Projects place (docs/decisions/projects-place.md): what Dusty settled, the quiet threads it
 * left for the person with why, and Settle quiet threads.
 *
 * STUB: the settling owner fills these in; the signatures are what the views and routes call.
 */
import type {
  CodeSettled,
  CodeSettleLine,
  CodeTileCount,
  SettleThreadsBody,
  SettleThreadsResponse,
} from '@whombat/core';
import type { Db } from '../db/client';
import type { Services } from '../services';

export interface DayWindow {
  /** The start of today and of the week (the six days before plus today), in the person's time zone. */
  todayStart: Date;
  weekStart: Date;
}

/** The settle line of one code project, or of all (`codeProjectId` null). */
export async function settleLineOf(
  _services: Services,
  _burrowId: string,
  _codeProjectId: string | null,
  _window: DayWindow,
): Promise<CodeSettleLine> {
  return { today: 0, log: [], quiet: [], listOnly: true };
}

/** Threads settled today and this week. */
export async function settledCount(
  _db: Db,
  _burrowId: string,
  _codeProjectId: string | null,
  _window: DayWindow,
): Promise<CodeTileCount> {
  return { today: 0, week: 0 };
}

/** The threads settled since `since`, the newest first. */
export async function settledList(
  _db: Db,
  _burrowId: string,
  _codeProjectId: string | null,
  _since: Date,
): Promise<CodeSettled[]> {
  return [];
}

/** Settle quiet threads the person picked; a thread still at work or waiting is left, with why. */
export async function settleForPerson(
  _services: Services,
  _ctx: { burrowId: string; personId: string },
  body: SettleThreadsBody,
): Promise<SettleThreadsResponse> {
  return { settled: [], refused: body.threads.map((t) => ({ threadId: t.threadId, why: 'Not built yet.' })) };
}
