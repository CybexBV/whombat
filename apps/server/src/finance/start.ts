/**
 * Finance's background parts, started where the server starts its other background work: the mail intake (reads the
 * folders the owner picked while Finance is on). Each part checks the switch itself, so a box with Finance off reads
 * nothing.
 */
import type { Services } from '../services';
import { financeMailIntakeFor } from './mail/intake';

export function startFinance(services: Services): void {
  financeMailIntakeFor(services).start();
}
