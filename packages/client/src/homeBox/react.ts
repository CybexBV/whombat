/**
 * Whombat Home in React (docs/decisions/home.md): whether a Home box is paired (`box.status`) in the query cache, and
 * pairing and unpairing, which put what they answer straight into it. The cache key starts with `homeBox`, so the
 * pairing and link messages (`homeBox.message`, `query/homeBox.ts`) and a reconnect read it again. Works in React DOM
 * and React Native; the platform brings its `HomeBoxApi` (`homeBoxApi(session, …)`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BoxHandle, BoxStatus } from '@whombat/home-api';
import { QUERY_ROOT } from '../query/keys';
import { type HomeBoxApi, homeBoxErrorCode } from './index';

/** Where `box.status` is kept: an endpoint-shaped key named `homeBox`, which pairing and link messages refetch. */
export const HOME_BOX_STATUS_KEY = [QUERY_ROOT, 'homeBox', { call: 'box.status' }, {}] as const;

/** Whether a Home box is paired, and how its link is. Null `api` or `enabled` false: not asked. A refusal is an answer. */
export function useHomeBoxStatus(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: HOME_BOX_STATUS_KEY,
    queryFn: () => (api as HomeBoxApi).call('box.status', {}),
    enabled: api !== null && enabled,
    retry: false,
    staleTime: 30_000,
  });
}

/**
 * Pairing and unpairing (owners only): `begin` finds the Home boxes showing letters, `prove` pairs with one by its
 * letters and `unpair` forgets it. Each puts the status it leaves into the cache, so every screen shows it at once;
 * a refusal that says the pairing is other than this device thought (`already_paired`, `not_paired`) reads it again.
 */
export function useHomeBoxPairing(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  const set = (status: BoxStatus) => qc.setQueryData(HOME_BOX_STATUS_KEY, status);
  const readAgain = (error: unknown) => {
    const code = homeBoxErrorCode(error);
    if (code === 'already_paired' || code === 'not_paired')
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
  };
  const begin = useMutation({
    mutationFn: () => (api as HomeBoxApi).call('pair.begin', {}),
    onError: readAgain,
  });
  const prove = useMutation({
    mutationFn: (input: { box: BoxHandle; letters: string }) => (api as HomeBoxApi).call('pair.prove', input),
    onSuccess: set,
    onError: readAgain,
  });
  const unpair = useMutation({
    mutationFn: () => (api as HomeBoxApi).call('unpair', {}),
    onSuccess: () => set({ paired: false }),
    onError: readAgain,
  });
  return { begin, prove, unpair };
}
