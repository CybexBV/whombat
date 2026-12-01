/**
 * Finance's background parts, started with the server's other background work (docs/architecture/finance.md):
 * booking listens for dossiers that became ready and bank lines an import stored, and makes their drafts. Returns a
 * function that stops listening, for tests.
 */
import type { Services } from '../services';
import { listenForBankLines } from './booking/bank-lines';
import { listenForReadyDossiers } from './booking/dossiers';

export function startFinance(_services: Services): () => void {
  const stops = [listenForReadyDossiers(), listenForBankLines()];
  return () => {
    for (const stop of stops) stop();
  };
}
