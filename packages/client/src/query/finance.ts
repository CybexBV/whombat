/**
 * Finance's reads in the cache (docs/architecture/finance.md): a `finance.changed` frame says which parts of the
 * owner's books moved but carries no figures, so every Finance read refetches. A list shown a page at a time
 * (`useFinancePages`) refetches as one chain from its first page, so its later pages follow the first one's cursors; a
 * next page asked for meanwhile waits for it rather than cancelling it.
 */
import type { QueryClient } from '@tanstack/query-core';
import { parseKey } from './keys';

/** Every Finance read (`finance.*`), for `finance.changed`. */
export function invalidateFinance(qc: QueryClient): void {
  void qc.invalidateQueries({
    predicate: (q) => parseKey(q.queryKey)?.endpointId.startsWith('finance.') === true,
  });
}
