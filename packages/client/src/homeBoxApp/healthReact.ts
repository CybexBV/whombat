/**
 * Which devices of a shared Home box need a look, in React (Home API 2.8): `health` read page by page as Devices reads
 * its pages, the next only when asked. The Home box's `changed` with `health` reads it again (`live.ts`).
 */
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { HealthList } from '@whombat/home-api/v2';
import { homeHealthPages } from '../homeBox/health';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';

/** Rows a page: Rooms shows them all, and a home rarely has more needing a look. */
const HEALTH_PAGE = 50;

/** The devices needing a look, not responding first; `more` reads the next page. */
export function useHomeHealth(api: HomeAppApi | null, enabled = true) {
  const q = useInfiniteQuery({
    queryKey: homeAppQueryKey('health', { limit: HEALTH_PAGE }),
    queryFn: ({ pageParam }) => {
      if (!api) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return api.call('health', { limit: HEALTH_PAGE, ...(pageParam ? { after: pageParam } : {}) });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last: HealthList) => last.next,
    enabled: api !== null && enabled,
    placeholderData: keepPreviousData,
    retry: (count, error) => !(error instanceof HomeBoxV2Error) && count < 1,
    staleTime: 60_000,
  });
  return {
    list: q.data ? homeHealthPages(q.data.pages) : null,
    isError: q.isError,
    refetch: () => void q.refetch(),
    more: q.hasNextPage ? () => void q.fetchNextPage() : null,
    loadingMore: q.isFetchingNextPage,
  };
}
