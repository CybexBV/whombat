/**
 * Whombat Home realtime messages in the query cache (docs/decisions/home.md): pairing and link
 * changes invalidate the cached Home box status so every screen reflects the new pairing or link state.
 */
import type { QueryClient } from '@tanstack/query-core';
import { QUERY_ROOT } from './keys';

export function applyHomeBoxMessage(qc: QueryClient, message: { kind: string }): boolean {
  if (message.kind === 'pairing' || message.kind === 'link') {
    void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
  }
  return true;
}
