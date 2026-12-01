/**
 * Finance's reads in the cache (docs/architecture/finance.md): a `finance.changed` frame says which parts of the
 * owner's books moved but carries no figures, so every Finance read refetches.
 */
import type { QueryClient } from '@tanstack/query-core';
import { parseKey } from './keys';

/** Every Finance read (`finance.*`), for `finance.changed`. */
export function invalidateFinance(qc: QueryClient): void {
  void qc.invalidateQueries({
    predicate: (q) => parseKey(q.queryKey)?.endpointId.startsWith('finance.') === true,
  });
}
