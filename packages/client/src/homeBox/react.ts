/**
 * Whombat Home in React (docs/decisions/home.md): query keys, live topic subscription, status, pairing/unpairing
 * (which clears every cached Home read on unpair), read hooks for every Home section view (`overview`, `room`,
 * `devices`, `device`, `history`, `energy`, `compare`, `settings`), and from Home API 1.1 setting the Home box up: what
 * it reads, Compare's mapping, the shadow week, Bring in, and the backups Whombat keeps with the recovery code. Works in
 * React DOM and React Native; the platform brings its `HomeBoxApi` (`homeBoxApi(session, …)`).
 */
import {
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { topics } from '@whombat/core/contracts';
import type {
  BoxHandle,
  BoxStatus,
  Compare,
  DeviceId,
  DifferenceId,
  HomeBackups,
  HomeBoxSettings,
  HomeCallInput,
  HomeCallName,
  ImportFrom,
  Mapping,
  Overview,
  PreviewId,
  RoomId,
  SourceSettings,
} from '@whombat/home-api';
import { clearHomeBoxCache } from '../query/homeBox';
import { QUERY_ROOT } from '../query/keys';
import { useSubscription } from '../react/realtime';
import type { ChunkSource, UploadStreamOptions } from '../session/types';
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

/**
 * Home → Compare (`compare`): today, or an earlier day of the week's report with `day`. Kept current by live `compare`
 * messages.
 */
export function useHomeCompare(api: HomeBoxApi | null, input: HomeCallInput<'compare'> = {}, enabled = true) {
  const normalized: { after?: string; day?: string } = {};
  if (input.after !== undefined) normalized.after = input.after;
  if (input.day !== undefined) normalized.day = input.day;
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

/* From Home API 1.1: setting the Home box up from Whombat --------------------------------------------------------- */

const readAll = (qc: QueryClient, ...calls: HomeCallName[]) => {
  for (const call of calls) void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
};

/** Owners only: what the Home box reads (`sources`), with each source's state. */
export function useHomeSources(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('sources'),
    queryFn: () => (api as HomeBoxApi).call('sources', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 30_000,
  });
}

/** Owners only: sets what the Home box reads (`sources.set`); what reads it (settings, Energy, the check) reads again. */
export function useHomeSourcesSave(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (settings: SourceSettings) => (api as HomeBoxApi).call('sources.set', settings),
    onSuccess: (sources) => {
      qc.setQueryData(homeBoxQueryKey('sources'), sources);
      readAll(qc, 'settings', 'energy', 'shadow.check');
    },
  });
}

/**
 * Owners only: the Home box's backups this Whombat keeps (`backups`), answered by Whombat whether a Home box is paired
 * or not. A Whombat before Home API 1.1 doesn't have the call: `unknown_call`, which the pages take as nothing to show.
 */
export function useHomeBackups(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('backups'),
    queryFn: () => (api as HomeBoxApi).call('backups', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** Owners only: deletes one of the kept backups (`backups.delete`), taking it off the list at once. */
export function useHomeBackupDelete(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => (api as HomeBoxApi).call('backups.delete', { name }),
    onSuccess: (_done, name) => {
      qc.setQueryData<HomeBackups>(homeBoxQueryKey('backups'), (prev) =>
        prev ? { ...prev, backups: prev.backups.filter((b) => b.name !== name) } : prev,
      );
      readAll(qc, 'backups');
    },
    onError: (error) => {
      if (homeBoxErrorCode(error) === 'not_found') readAll(qc, 'backups');
    },
  });
}

/** Owners only: the recovery code is written down (`recovery.written`); the Home box stops showing it. */
export function useHomeRecoveryWritten(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => (api as HomeBoxApi).call('recovery.written', {}),
    onSuccess: (done) => {
      qc.setQueryData<HomeBoxSettings>(homeBoxQueryKey('settings'), (prev) =>
        prev ? { ...prev, backups: { ...prev.backups, recovery: done.recovery } } : prev,
      );
    },
  });
}

/** Owners only: puts a backup back on the Home box with the recovery code (`backup.restore`); everything reads again. */
export function useHomeBackupRestore(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; recoveryCode: string }) =>
      (api as HomeBoxApi).call('backup.restore', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] }),
  });
}

/**
 * Owners only, Bring in: the zip of Home Assistant's configuration to this Whombat (`HomeBoxApi.uploadImport`), the
 * preview read from where the owner chose (`import.preview`), and bringing it in (`import.commit`), after which every
 * page of Home reads again.
 */
export function useHomeBringIn(api: HomeBoxApi | null, burrow: string | null) {
  const qc = useQueryClient();
  const upload = useMutation({
    mutationFn: ({ source, options }: { source: ChunkSource; options?: UploadStreamOptions }) => {
      if (!api?.uploadImport || !burrow)
        throw new HomeBoxError({ code: 'unknown_call', call: 'import.upload' });
      return api.uploadImport({ burrow, file: source }, options);
    },
  });
  const preview = useMutation({
    mutationFn: (from: ImportFrom) => (api as HomeBoxApi).call('import.preview', { from }),
  });
  const commit = useMutation({
    mutationFn: (preview: PreviewId) => (api as HomeBoxApi).call('import.commit', { preview }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'compare.mapping' }] });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
    },
  });
  return { upload, preview, commit };
}

/**
 * Owners only, Set up Compare: the values and the Home Assistant entity each is checked against (`compare.mapping`),
 * filtered by maker or to the values without one, page after page (`next`).
 */
export function useHomeMapping(
  api: HomeBoxApi | null,
  input: { maker?: HomeCallInput<'compare.mapping'>['maker']; unmapped?: boolean } = {},
  enabled = true,
) {
  const filters: Record<string, unknown> = {};
  if (input.maker !== undefined) filters.maker = input.maker;
  if (input.unmapped) filters.unmapped = true;
  return useInfiniteQuery({
    queryKey: homeBoxQueryKey('compare.mapping', filters),
    queryFn: ({ pageParam }) =>
      (api as HomeBoxApi).call('compare.mapping', {
        ...(filters as HomeCallInput<'compare.mapping'>),
        ...(pageParam ? { after: pageParam } : {}),
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last: Mapping) => last.next,
    enabled: api !== null && enabled,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 30_000,
  });
}

/** Owners only: saves the entities (`compare.map`, at most 200 at a time); Compare and the check read again. */
export function useHomeCompareMap(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (map: HomeCallInput<'compare.map'>['map']) =>
      (api as HomeBoxApi).call('compare.map', { map }),
    onSuccess: () => readAll(qc, 'compare.mapping', 'compare', 'shadow.check', 'device'),
  });
}

/** Owners only: the check before the shadow week starts (`shadow.check`); Check again asks it once more. */
export function useHomeShadowCheck(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('shadow.check'),
    queryFn: () => (api as HomeBoxApi).call('shadow.check', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 15_000,
  });
}

/** The shadow week as the final check sees it (`shadow.week`); live `compare` messages make it read again. */
export function useHomeShadowWeek(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('shadow.week'),
    queryFn: () => (api as HomeBoxApi).call('shadow.week', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}
