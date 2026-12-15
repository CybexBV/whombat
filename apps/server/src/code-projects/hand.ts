/**
 * Handing a thread to Dusty and taking it back, and the person's answers passed on to a handed thread
 * (docs/decisions/projects-place.md).
 *
 * STUB: the hand-over owner fills these in; the signatures are what the routes call.
 */
import type { AnswerThreadBody, HandThreadBody } from '@whombat/core';
import type { Services } from '../services';

export interface PersonCtx {
  burrowId: string;
  personId: string;
}

/** Hands a thread of the code project to Dusty, or takes it back. */
export async function handThread(
  _services: Services,
  _ctx: PersonCtx,
  _codeProjectId: string,
  _body: HandThreadBody,
): Promise<{ eventId: string | null }> {
  throw new Error('Not built yet.');
}

/** Passes the person's answer on to what a handed thread waits on. */
export async function answerThread(
  _services: Services,
  _ctx: PersonCtx,
  _codeProjectId: string,
  _body: AnswerThreadBody,
): Promise<void> {
  throw new Error('Not built yet.');
}
