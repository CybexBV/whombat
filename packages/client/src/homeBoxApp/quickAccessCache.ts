/**
 * A person's favourites in a Home box's query cache (Home API 2.8): new readings go into the tiles at once, from a tap's
 * answer or the Home box's live values, so a tile always shows what the device reports.
 */
import type { QueryClient } from '@tanstack/query-core';
import type { Reading } from '@whombat/home-api';
import type { FavouritesOutput } from '@whombat/home-api/v2';
import { QUERY_ROOT } from '../query/keys';

const FAVOURITES = [QUERY_ROOT, 'homeBox', { call: 'favourites' }] as const;

/** New readings of values, into the favourites' read: what the tiles show follows the home. */
export function patchFavouriteReadings(
  qc: QueryClient,
  changes: readonly { value: string; reading: Reading | null }[],
): void {
  if (changes.length === 0) return;
  const byValue = new Map(changes.map((c) => [c.value, c.reading]));
  qc.setQueriesData<FavouritesOutput>({ queryKey: FAVOURITES }, (old) => {
    if (!old) return old;
    let changed = false;
    const items = old.items.map((row) => {
      if (row.kind !== 'value' || !byValue.has(row.value)) return row;
      const reading = byValue.get(row.value) ?? null;
      if (JSON.stringify(reading) === JSON.stringify(row.reading)) return row;
      changed = true;
      return { ...row, reading };
    });
    return changed ? { ...old, items } : old;
  });
}
