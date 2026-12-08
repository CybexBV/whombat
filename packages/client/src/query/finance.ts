/**
 * Finance's reads in the cache (docs/architecture/finance.md): a `finance.changed` frame says which parts of the
 * owner's books moved but carries no figures, so every Finance read refetches. A list shown a page at a time
 * (`useFinancePages`) refetches as one chain from its first page, so its later pages follow the first one's cursors; a
 * next page asked for meanwhile waits for it rather than cancelling it.
 */
import type { QueryClient } from '@tanstack/query-core';
import { type CalmRefetches, invalidatePredicateCalmly } from './calm';
import { parseKey } from './keys';

const isFinanceQuery = (q: { queryKey: readonly unknown[] }) =>
  parseKey(q.queryKey)?.endpointId.startsWith('finance.') === true;

/** Every Finance read (`finance.*`), coalesced through `calm` when driven by realtime bursts. */
export function invalidateFinance(qc: QueryClient, calm?: CalmRefetches): void {
  if (calm) {
    invalidatePredicateCalmly(qc, calm, 'finance.*', isFinanceQuery);
    return;
  }
  void qc.invalidateQueries({ predicate: isFinanceQuery });
}
