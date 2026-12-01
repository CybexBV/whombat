/**
 * Finance's background parts, started where the server starts its other background work (docs/architecture/finance.md):
 * the mail intake (reads the folders the owner picked while Finance is on), and booking, which listens for dossiers
 * that became ready and bank lines an import stored and makes their drafts. Each part checks the switch itself, so a
 * box with Finance off reads and drafts nothing. Returns a function that stops the listeners, for tests.
 */
import type { Services } from '../services';
import { listenForBankLines } from './booking/bank-lines';
import { listenForReadyDossiers } from './booking/dossiers';
import { financeMailIntakeFor } from './mail/intake';

export function startFinance(services: Services): () => void {
  financeMailIntakeFor(services).start();
  const stops = [listenForReadyDossiers(), listenForBankLines()];
  return () => {
    for (const stop of stops) stop();
  };
}
