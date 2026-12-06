/**
 * Whombat Home in React (docs/decisions/home.md): query keys, live topic subscription, status, pairing/unpairing
 * (which clears every cached Home read on unpair), and read hooks for every Home section view (`overview`, `room`,
 * `devices`, `device`, `history`, `energy`, `compare`, `settings`). Works in React DOM and React Native; the platform
 * brings its `HomeBoxApi` (`homeBoxApi(session, …)`).
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { topics } from '@whombat/core/contracts';
import type {
  BoxHandle,
  BoxStatus,
  Compare,
  DeviceId,
  DifferenceId,
  HomeCallInput,
  HomeCallName,
  Overview,
  RoomId,
} from '@whombat/home-api';
import { clearHomeBoxCache } from '../query/homeBox';
import { QUERY_ROOT } from '../query/keys';
import { useSubscription } from '../react/realtime';
import { type HomeBoxApi, HomeBoxError, homeBoxErrorCode } from './index';

/** Endpoint-shaped cache key for any Home call (`['whombat', 'homeBox', { call }, input]`). */
export function homeBoxQueryKey<N extends HomeCallName>(
  call: N,
  input: Record<string, unknown> = {},
): readonly [typeof QUERY_ROOT, 'homeBox', { readonly call: N }, Record<string, unknown>] {
  return [QUERY_ROOT, 'homeBox', { call }, input] as const;
}

/** Where `box.status` is kept: an endpoint-shaped key named `homeBox`, which pairing and link messages update. */
export const HOME_BOX_STATUS_KEY = homeBoxQueryKey('box.status');

/** Read-only calls retry once on transport errors, never on a Home box refusal (`not_paired`, `unreachable`, …). */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxError) && failureCount < 1;
}

/**
 * Subscribe to the Home box's live topic (`homebox:<burrowId>`) while the Home section is open and a Home box is
 * paired. Leaving Home or unpairing unsubscribes at once.
 */
export function useHomeBoxLive(burrowId: string | null | undefined, enabled = true): void {
  useSubscription(enabled && burrowId ? topics.homebox(burrowId) : null);
}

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
 * letters and `unpair` forgets it. Unpairing immediately removes every cached Home section read and sets status
 * unpaired so nothing of Home remains in memory.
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
    onSuccess: () => {
      clearHomeBoxCache(qc, { setUnpaired: false });
      set({ paired: false });
    },
    onError: readAgain,
  });
  return { begin, prove, unpair };
}

/** Home → Rooms overview (`overview`). Kept current by live `values`, `compare`, and `changed` messages. */
export function useHomeOverview(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('overview'),
    queryFn: () => (api as HomeBoxApi).call('overview', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** One room page (`room`). Kept current by live `values` and `changed` messages. */
export function useHomeRoom(api: HomeBoxApi | null, room: RoomId | null | undefined, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('room', { room: room ?? '' }),
    queryFn: () => (api as HomeBoxApi).call('room', { room: room as RoomId }),
    enabled: api !== null && enabled && !!room,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** Filtered device list (`devices`). Keeps previous page while filter chips change. */
export function useHomeDevices(api: HomeBoxApi | null, input: HomeCallInput<'devices'> = {}, enabled = true) {
  const normalized: Record<string, unknown> = {};
  if (input.maker !== undefined) normalized.maker = input.maker;
  if (input.differs !== undefined) normalized.differs = input.differs;
  if (input.find !== undefined && input.find.trim().length > 0) normalized.find = input.find.trim();
  if (input.after !== undefined) normalized.after = input.after;
  if (input.limit !== undefined) normalized.limit = input.limit;

  return useQuery({
    queryKey: homeBoxQueryKey('devices', normalized),
    queryFn: () => (api as HomeBoxApi).call('devices', normalized as HomeCallInput<'devices'>),
    enabled: api !== null && enabled,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** One device page (`device`). Kept current by live `values` messages. */
export function useHomeDevice(api: HomeBoxApi | null, device: DeviceId | null | undefined, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('device', { device: device ?? '' }),
    queryFn: () => (api as HomeBoxApi).call('device', { device: device as DeviceId }),
    enabled: api !== null && enabled && !!device,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** Today's chart series (`history`) for up to four numeric values. */
export function useHomeHistory(
  api: HomeBoxApi | null,
  input: HomeCallInput<'history'> | null | undefined,
  enabled = true,
) {
  const ready = !!input && input.values.length > 0 && input.day.length > 0;
  return useQuery({
    queryKey: homeBoxQueryKey('history', ready ? { values: input.values, day: input.day } : {}),
    queryFn: () => (api as HomeBoxApi).call('history', input as HomeCallInput<'history'>),
    enabled: api !== null && enabled && ready,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** Home → Energy (`energy`). Kept current by live `values` messages. */
export function useHomeEnergy(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('energy'),
    queryFn: () => (api as HomeBoxApi).call('energy', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** Home → Compare (`compare`). Kept current by live `compare` messages. */
export function useHomeCompare(api: HomeBoxApi | null, input: HomeCallInput<'compare'> = {}, enabled = true) {
  const normalized = input.after !== undefined ? { after: input.after } : {};
  return useQuery({
    queryKey: homeBoxQueryKey('compare', normalized),
    queryFn: () => (api as HomeBoxApi).call('compare', normalized),
    enabled: api !== null && enabled,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** Owners only: mark a Compare difference as “Home is right”, patching cached Compare and Overview immediately. */
export function useHomeCompareMarkRight(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (difference: DifferenceId) => (api as HomeBoxApi).call('compare.homeIsRight', { difference }),
    onSuccess: (result) => {
      qc.setQueriesData<Compare>({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'compare' }] }, (prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          week: prev.week.map((d) => (d.day === result.day.day ? result.day : d)),
          differences: prev.differences.map((d) => (d.id === result.difference.id ? result.difference : d)),
        };
      });
      qc.setQueriesData<Overview>({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'overview' }] }, (prev) => {
        if (!prev || prev.compare === null) return prev;
        return { ...prev, compare: { toExplain: result.day.toExplain } };
      });
    },
  });
}

/** Owners only: Home box's own settings (`settings`). */
export function useHomeBoxSettings(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('settings'),
    queryFn: () => (api as HomeBoxApi).call('settings', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}
