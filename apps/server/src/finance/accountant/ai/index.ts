/**
 * AI reading of the accountant's files the rules couldn't tell (minutes, printed returns, approvals, letters), only in a
 * business whose AI reading is on: a quiet `finance_read` turn per file, which may only call
 * `finance_accountant_report`; Finance keeps a fact only with its quote on the page it names.
 */
import type { Services } from '../../../services';
import {
  ACCOUNTANT_AI_ROUND_MS,
  listenForAccountantFilesWaitingForAi,
  readWaitingAccountantFiles,
} from './watch';

export { ACCOUNTANT_AI_COMMANDS, stopAccountantAiReads } from './commands';
export { isAccountantReadTurn } from './turn';
export { maybeStartAccountantAiRead, stopRefusedAccountantRead } from './watch';

/** Starts the listener and the round, once with Finance's other parts. Returns what stops them, for tests. */
export function startAccountantAiReading(services: Services): () => void {
  const stops = [
    listenForAccountantFilesWaitingForAi(),
    services.housekeeping.add('finance accountant files read with AI', ACCOUNTANT_AI_ROUND_MS, () =>
      readWaitingAccountantFiles(services),
    ),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
