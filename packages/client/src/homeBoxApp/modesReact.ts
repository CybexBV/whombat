/**
 * Home modes and who's home in React (Home API 2.8), on the web and the phone: the mode and the list read once and again
 * when the Home box says `changed` with `mode` or `presence` (`./live`); a change puts the Home box's answer straight
 * into the cache, so the card follows the tap without waiting for the message.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallInput, HomeCallName, HomeCallOutput } from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** The home's mode, guests switch, since when and who set it. */
export function useHomeMode(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('mode', {}),
    queryFn: () => (api as HomeAppApi).call('mode', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** Who's home among the people who share it, and whether the person themselves does. */
export function useHomePresence(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('presence', {}),
    queryFn: () => (api as HomeAppApi).call('presence', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

function useChange<N extends HomeCallName>(
  api: HomeAppApi | null,
  call: N,
  done: (qc: ReturnType<typeof useQueryClient>, out: HomeCallOutput<N>) => void,
) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<N>, unknown, HomeCallInput<N>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call(call, input);
    },
    onSuccess: (out) => done(qc, out),
  });
}

/** Sets the mode, the guests switch or both. */
export function useHomeModeSet(api: HomeAppApi | null) {
  return useChange(api, 'mode.set', (qc, out) => qc.setQueryData(homeAppQueryKey('mode', {}), out));
}

/** The person's own sharing and their own home or away by hand; who's home reads again after each. */
export function useHomePresenceChanges(api: HomeAppApi | null) {
  const again = (qc: ReturnType<typeof useQueryClient>) =>
    void qc.invalidateQueries({ queryKey: homeAppQueryKey('presence', {}) });
  return {
    share: useChange(api, 'presence.share.set', again),
    report: useChange(api, 'presence.report', again),
  };
}
