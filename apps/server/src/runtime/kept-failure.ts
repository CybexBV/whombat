/**
 * What a turn keeps of the runner's error in its row and in the log. A Finance turn keeps only the kind of failure, since
 * the engine's words may quote the owner's books, and its row reaches the work list.
 */
import type { TurnFailureReport } from '@whombat/core';
import type { Logger } from '../services';
import { failureReportOf } from './failure';

type Said = { error?: string | null; refusal?: string | null; failure?: TurnFailureReport | null };

/** The runner's error as the turn keeps it: as said, or for a Finance turn only `failureReportOf`'s code. */
export function keptError(row: { finance: boolean }, body: Said): string | undefined {
  if (!body.error) return undefined;
  return row.finance ? failureReportOf(body).code : body.error;
}

/** Logs a failed turn's end: a step that handed its T3 Code wait over, a refusal, or a failure after retrying. */
export function logFailedTurn(
  log: Logger,
  row: { id: string; finance: boolean; waitsOn: unknown },
  said: Said,
) {
  const error = keptError(row, said);
  const refusal = row.finance && said.refusal ? 'refusal' : said.refusal;
  if (row.waitsOn) log.info({ dispatchId: row.id, error }, 'a turn that handed its T3 Code wait over ended');
  else if (refusal) log.warn({ dispatchId: row.id, error, refusal }, 'dispatch refused by the runner');
  else log.error({ dispatchId: row.id, error }, 'dispatch failed after retrying');
}
