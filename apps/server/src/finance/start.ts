/**
 * Finance's background parts, started with the server's other services (`index.ts`): imports that were running when
 * the server stopped go on from their next chunk.
 */
import type { Services } from '../services';
import { resumeFinanceImports } from './imports/runner';

export function startFinance(services: Services): void {
  void resumeFinanceImports(services)
    .then((n) => n && services.log.info({ imports: n }, 'finance imports go on where they stopped'))
    .catch((err) => services.log.warn({ err: String(err) }, 'finance imports did not go on'));
}
