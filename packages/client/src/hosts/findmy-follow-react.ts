/**
 * Following one person in Find My in React (docs/decisions/findmy-follow.md), the same on the web and the phone. An
 * open view asks the box to follow them, reads what it shows every couple of seconds while the page is in sight, and
 * fetches Find My's map only when it is another picture. The box takes a view that stops asking for gone: a page in the
 * background, a phone in a pocket or a lost connection needs no word, and coming back soon goes on where it was. Closing
 * the view says so at once.
 *
 * What it shows is only ever in memory, and goes with the view: none of these reads is saved on the device.
 */
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@whombat/core/contracts';
import {
  FIND_MY_FOLLOW_POLL_MS,
  type HostFindMyFollow,
  type HostFindMyFollowMap,
} from '@whombat/core/domain';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/react';
import { queryKeys } from '../query/keys';
import { useWhombat } from '../react/context';
import { queryHook } from '../react/queries';
import { newRequestId } from '../session/ids';
import { commitOutcomeText, hostErrorInfo } from './errors';

const useFollowing = queryHook(api.hosts.findMyFollowing);
const useFollowMap = queryHook(api.hosts.findMyFollowMap);

let pollMs = FIND_MY_FOLLOW_POLL_MS;

/** Tests ask again after a few milliseconds, so a view that follows a change waits on it and not on the clock. */
export function setFindMyFollowPollMsForTests(ms: number = FIND_MY_FOLLOW_POLL_MS): void {
  pollMs = ms;
}

export interface FindMyFollowing {
  /** What following shows now; undefined until the box answered. */
  state: HostFindMyFollow | undefined;
  /** What it showed last while it ran: it stays in the view after the end. */
  last: HostFindMyFollow | null;
  /** Find My's map as it was last, or null before the first. */
  map: HostFindMyFollowMap | null;
  /** When the state came in, by the app's clock (ms). */
  answeredAt: number;
  /** The box didn't answer the last ask. */
  lost: boolean;
  /** Asks to follow them, again or for more time; resolves to why it couldn't, or null. */
  ask: () => Promise<string | null>;
}

/**
 * Follows `person` on the Mac `serverId` for as long as the calling view is open. `onRefused` hears why the first ask
 * didn't work (Follow is off, Find My has them no more).
 */
export function useFindMyFollow({
  burrow,
  serverId,
  person,
  clock = Date.now,
  onRefused,
}: {
  burrow: string;
  serverId: string;
  person: string;
  clock?: () => number;
  onRefused: (problem: string) => void;
}): FindMyFollowing {
  const { client } = useWhombat();
  const qc = useQueryClient();
  const { rawLocale: locale } = useI18n();
  const params = useMemo(() => ({ burrow, serverId }), [burrow, serverId]);
  // One id per opening, so the goodbye of one never ends the next. Null until the box took the first ask.
  const [viewer, setViewer] = useState<string | null>(null);

  const read = useFollowing(viewer ? { params, query: { viewer } } : null, {
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: (q) => {
      const s = q.state.data?.state;
      return s === 'opening' || s === 'following' ? pollMs : false;
    },
  });
  const state = read.data;
  const now = useRef(clock);
  now.current = clock;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the time of each answer, also one that says the same
  const answeredAt = useMemo(() => now.current(), [read.dataUpdatedAt]);

  const askAs = useCallback(
    async (id: string): Promise<string | null> => {
      try {
        const result = await client.request(api.hosts.findMyFollow, { params, body: { person, viewer: id } });
        if (result.status === 'ok')
          qc.setQueryData(
            queryKeys.endpoint(api.hosts.findMyFollowing, { params, query: { viewer: id } }),
            result.data,
          );
        return commitOutcomeText(result, locale);
      } catch (error) {
        return hostErrorInfo(error, locale).message;
      }
    },
    [client, qc, params, person, locale],
  );

  const start = useRef(askAs);
  start.current = askAs;
  const refused = useRef(onRefused);
  refused.current = onRefused;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another person is another opening
  useEffect(() => {
    const id = newRequestId();
    const leave = () =>
      void client.request(api.hosts.findMyUnfollow, { params, body: { viewer: id } }).catch(() => undefined);
    let open = true;
    void start.current(id).then((problem) => {
      // Closed while the box was still answering: it has to hear that again, after the ask.
      if (!open) leave();
      else if (problem) refused.current(problem);
      else setViewer(id);
    });
    return () => {
      open = false;
      setViewer(null);
      leave();
    };
  }, [client, params, person]);
  const opening = useRef(viewer);
  opening.current = viewer;
  const ask = useCallback(async () => (opening.current ? askAs(opening.current) : null), [askAs]);

  const last = useRef<HostFindMyFollow | null>(null);
  if (last.current?.person?.id !== person) last.current = null;
  if (state?.state === 'following' && state.person?.id === person) last.current = state;

  const n = state?.state === 'following' && state.person?.id === person ? state.map?.n : undefined;
  const picture = useFollowMap(viewer && n ? { params, query: { viewer, n } } : null, {
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const map = useRef<HostFindMyFollowMap | null>(null);
  if (map.current?.person !== person) map.current = null;
  if (picture.data?.person === person) map.current = picture.data;

  return { state, last: last.current, map: map.current, answeredAt, lost: read.isError, ask };
}
