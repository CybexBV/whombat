/**
 * Where the owner's Pixel tools go on a Link Gateway page's Pixel tab: a small piece of the page that loads the tools
 * and their words only when that tab is shown. The page's read is handed over as it is now and read again on demand.
 */
import type { ThingPage } from '@whombat/core';
import { lazy, Suspense, useCallback } from 'react';
import { withCatalogParts } from '../../../i18n/parts';
import { Skeleton } from '../parts';
import type { PixelPageRead } from './usePixelSession';

const PixelTools = lazy(
  withCatalogParts(['pixel'], () => import('./PixelTools').then((m) => ({ default: m.PixelTools }))),
);

/** The page query as the slot needs it. */
export interface PixelPageQuery {
  data: ThingPage | undefined;
  dataUpdatedAt: number;
  isPlaceholderData: boolean;
  error: unknown;
  refetch: () => Promise<{ data?: ThingPage | undefined; dataUpdatedAt: number; error: unknown }>;
}

export function PixelToolsSlot({
  burrow,
  thing,
  timeZone,
  query,
}: {
  burrow: string;
  thing: string;
  timeZone: string;
  query: PixelPageQuery;
}) {
  const page = query.data;
  const read: PixelPageRead = {
    pixel: page?.pixel ?? null,
    readAt: query.dataUpdatedAt,
    current: !query.isPlaceholderData && !query.error,
  };
  const refetch = query.refetch;
  const refresh = useCallback(async (): Promise<PixelPageRead | null> => {
    const asked = Date.now();
    try {
      const r = await refetch();
      // Only a read that came back now, without an error, counts.
      if (r.error || !r.data || r.dataUpdatedAt < asked) return null;
      return { pixel: r.data.pixel ?? null, readAt: r.dataUpdatedAt, current: true };
    } catch {
      return null;
    }
  }, [refetch]);
  if (!page?.pixel) return null;
  return (
    <Suspense fallback={<Skeleton height={180} />}>
      <PixelTools
        burrow={burrow}
        thing={thing}
        name={page.name}
        timeZone={timeZone}
        read={read}
        refresh={refresh}
      />
    </Suspense>
  );
}
