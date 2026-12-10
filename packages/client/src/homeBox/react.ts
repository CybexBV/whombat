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
import {
  type BoxHandle,
  type BoxStatus,
  type Compare,
  type ControlValue,
  type DeviceId,
  type DifferenceId,
  type HomeBackups,
  type HomeBoxSettings,
  type HomeCallInput,
  type HomeCallName,
  type ImportFrom,
  type LastSet,
  type Mapping,
  type Overview,
  type PreviewId,
  type Reading,
  type RoomId,
  type SourceSettings,
  type ValueId,
  wantedReading,
} from '@whombat/home-api';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { patchLiveEndpoint } from '../query/cache';
import { clearHomeBoxCache, patchHomePause, patchHomeValue } from '../query/homeBox';
import { QUERY_ROOT } from '../query/keys';
import { useSubscription } from '../react/realtime';
import type { ChunkSource, UploadStreamOptions } from '../session/types';
import { type HomeBoxApi, HomeBoxError, homeBoxErrorCode } from './api';
import {
  HomeControlPacer,
  type HomeControlRefusal,
  type HomeControlSend,
  type HomeControlTarget,
  homeStep,
} from './control';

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

/* From Home API 1.2: control ------------------------------------------------------------------------------------- */

interface RefusalEntry {
  refusal: HomeControlRefusal;
  until: number;
}

/** How long a refusal stays under its value when nothing else happens to it. */
const REFUSAL_SHOWN_MS = 20_000;

/** The refusals this app got, kept per query client (so per Whombat) and only in memory. */
class RefusalStore {
  private entries = new Map<ValueId, RefusalEntry>();
  private snapshot: ReadonlyMap<string, HomeControlRefusal> = new Map();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get = () => this.snapshot;

  set(value: ValueId, refusal: HomeControlRefusal): void {
    this.entries.set(value, { refusal, until: Date.now() + REFUSAL_SHOWN_MS });
    this.changed();
  }

  clear(value: ValueId): void {
    if (this.entries.delete(value)) this.changed();
  }

  private changed(): void {
    const now = Date.now();
    for (const [k, e] of this.entries) if (e.until <= now) this.entries.delete(k);
    this.snapshot = new Map([...this.entries].map(([k, e]) => [k, e.refusal]));
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = Math.min(...[...this.entries.values()].map((e) => e.until));
    if (Number.isFinite(next)) this.timer = setTimeout(() => this.changed(), Math.max(0, next - now));
    for (const l of this.listeners) l();
  }
}

const refusalStores = new WeakMap<QueryClient, RefusalStore>();
function refusalStore(qc: QueryClient): RefusalStore {
  let store = refusalStores.get(qc);
  if (!store) {
    store = new RefusalStore();
    refusalStores.set(qc, store);
  }
  return store;
}

/** The refusals this app got for its controls, by value id: shown in a word under the value. */
export function useHomeControlRefusals(): ReadonlyMap<string, HomeControlRefusal> {
  const store = refusalStore(useQueryClient());
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Whether a call failed on the way (a dropped session) rather than being answered: then it goes once more. */
function lostOnTheWay(error: unknown): boolean {
  return !(error instanceof HomeBoxError);
}

/** The set a tap on minus or plus shows before it goes: the request is made when it is sent. */
const STEPPING = 'stepping-tap';

const isMoving = (set: LastSet | null | undefined) => set?.state === 'waiting' || set?.state === 'on_its_way';

/**
 * Controls from the Home section (Home API 1.2): `tap` a switch, a choice or Stop, `drag` and `release` a slider,
 * `step` minus or plus. Every control is paced (`HomeControlPacer`), shows waiting on every page that shows its value
 * until the device reports it, and is sent again with the same request id after a lost answer. A refusal is said under
 * the value (`useHomeControlRefusals`); `paused` also tells every page that control is paused. `me` is the person's name
 * on this Whombat, as the Home box writes who set a value.
 */
export function useHomeControl(api: HomeBoxApi | null, me: string | null | undefined) {
  const qc = useQueryClient();
  const store = refusalStore(qc);
  const meRef = useRef(me);
  meRef.current = me;
  const apiRef = useRef(api);
  apiRef.current = api;

  // What a value's set was before taps on minus or plus began showing their figure, to go back to on a refusal.
  const beforeSteps = useRef(new Map<ValueId, LastSet | null | undefined>());

  const waitFor = useCallback(
    (target: HomeControlTarget, value: ControlValue, request: string) => {
      const wanted = wantedReading(target.range, value);
      if (!wanted) return undefined;
      let before: LastSet | null | undefined;
      patchHomeValue(qc, target.value, (v) => {
        const stepping = v.lastSet?.request === STEPPING;
        before = stepping ? beforeSteps.current.get(target.value) : v.lastSet;
        if (request === STEPPING && !stepping) beforeSteps.current.set(target.value, v.lastSet);
        if (request !== STEPPING) beforeSteps.current.delete(target.value);
        return {
          ...v,
          lastSet: {
            request,
            by: { who: 'person', name: meRef.current || '—' },
            at: new Date().toISOString(),
            wanted,
            state: 'waiting',
          },
        };
      });
      return before;
    },
    [qc],
  );

  const send = useCallback(
    async ({ target, value, request }: HomeControlSend) => {
      const current = apiRef.current;
      if (!current) return;
      const before = waitFor(target, value, request);
      // Only this request's own set is taken back or moved on: a newer tap owns the value by then.
      const ownSet = (fn: (set: LastSet) => LastSet | null | undefined) =>
        patchHomeValue(qc, target.value, (v) =>
          v.lastSet?.request === request ? { ...v, lastSet: fn(v.lastSet) } : v,
        );
      const input = { device: target.device, control: target.control, value, request };
      try {
        let out: Awaited<ReturnType<HomeBoxApi['call']>>;
        try {
          out = await current.call('control', input);
        } catch (error) {
          if (!lostOnTheWay(error)) throw error;
          out = await current.call('control', input);
        }
        const answer = out as {
          request: string;
          outcome: 'confirmed' | 'on_its_way';
          reading: Reading | null;
          at: string;
        };
        patchHomeValue(qc, target.value, (v) => {
          const reading = answer.reading ?? v.reading;
          const moved = JSON.stringify(reading) !== JSON.stringify(v.reading);
          const set =
            v.lastSet?.request === answer.request && isMoving(v.lastSet)
              ? {
                  ...v.lastSet,
                  state: answer.outcome === 'confirmed' ? ('confirmed' as const) : ('on_its_way' as const),
                }
              : v.lastSet;
          return { ...v, reading, since: moved ? answer.at : v.since, lastSet: set };
        });
        if (target.range.kind === 'state' && value === 'stop') settleDevice(qc, target.device);
      } catch (error) {
        const e = error instanceof HomeBoxError ? error.error : null;
        if (e?.code === 'not_confirmed') {
          ownSet((set) => ({ ...set, state: 'not_confirmed', at: e.sentAt }));
          return;
        }
        ownSet(() => before ?? null);
        if (e?.code === 'paused') {
          store.set(target.value, 'paused');
          patchHomePause(qc, { paused: true, since: e.since, by: e.by });
        } else if (e?.code === 'unreachable') {
          store.set(target.value, 'no_answer');
        } else {
          store.set(target.value, 'failed');
        }
      }
    },
    [qc, store, waitFor],
  );

  const pacer = useMemo(() => new HomeControlPacer((s) => void send(s)), [send]);
  useEffect(() => () => pacer.dispose(), [pacer]);

  return useMemo(
    () => ({
      tap(target: HomeControlTarget, value: ControlValue) {
        store.clear(target.value);
        pacer.tap(target, value);
      },
      /** A slider's number, or (from 2.8) a light's colour as it is dragged on the disc. */
      drag(target: HomeControlTarget, value: ControlValue) {
        store.clear(target.value);
        pacer.drag(target, value);
      },
      release(target: HomeControlTarget, value: ControlValue) {
        store.clear(target.value);
        pacer.release(target, value);
      },
      /** Minus or plus from what shows now: the figure shows waiting at once, and goes after 0.6 s. */
      step(target: HomeControlTarget, from: number, by: -1 | 1) {
        if (target.range.kind !== 'number') return;
        store.clear(target.value);
        const pending = pacer.pendingStep(target.value);
        const next = homeStep(target.range, typeof pending === 'number' ? pending : from, by);
        waitFor(target, next, STEPPING);
        pacer.step(target, next);
      },
    }),
    [pacer, store, waitFor],
  );
}

/** A blind stopped: its sets that were still on their way are done, wherever it stopped. */
function settleDevice(qc: QueryClient, device: DeviceId): void {
  patchLiveEndpoint<unknown>(qc, 'homeBox', (data) => {
    const json = JSON.stringify(data);
    if (!json.includes(`"${device}.`)) return data;
    return JSON.parse(json, (_key, node) =>
      node &&
      typeof node === 'object' &&
      typeof node.id === 'string' &&
      node.id.startsWith(`${device}.`) &&
      isMoving(node.lastSet)
        ? { ...node, lastSet: { ...node.lastSet, state: 'confirmed' } }
        : node,
    );
  });
}

/** Owners only: whether control is paused (`pause`), for Settings → This Whombat → Whombat Home. */
export function useHomePause(api: HomeBoxApi | null, enabled = true) {
  return useQuery({
    queryKey: homeBoxQueryKey('pause'),
    queryFn: () => (api as HomeBoxApi).call('pause', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
    staleTime: 30_000,
  });
}

/** Owners only: pauses all control at once, or lets it go on (`pause.set`); every page shows it at once. */
export function useHomePauseSet(api: HomeBoxApi | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (paused: boolean) => (api as HomeBoxApi).call('pause.set', { paused }),
    onSuccess: (pause) => patchHomePause(qc, pause),
  });
}
