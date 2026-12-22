/**
 * Whombat Home in React (docs/decisions/home.md): query keys, live topic subscription, status, pairing/unpairing
 * (which clears every cached Home read on unpair), read hooks for every Home section view (`overview`, `room`,
 * `devices`, `device`, `history`, `energy`, `compare`, `settings`), and from Home API 1.1 setting the Home box up: what
 * it reads, Compare's mapping, and the backups Whombat keeps with the recovery code. Works in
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
  type Compare,
  type ControlValue,
  type DeviceId,
  type DifferenceId,
  type HomeBackups,
  type HomeBoxSettings,
  type HomeCallInput,
  type HomeCallName,
  type LastSet,
  type Mapping,
  type Overview,
  type Reading,
  type RoomId,
  type SourceSettings,
  type ValueId,
  wantedReading,
} from '@whombat/home-api';
import {
  ConfirmControlError,
  confirmControlInput,
  HeldError,
  type HomeError,
  heldNeedsReview,
  type NativeControlInput,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { patchLiveEndpoint } from '../query/cache';
import { patchHomePause, patchHomeValue } from '../query/homeBox';
import { QUERY_ROOT } from '../query/keys';
import { useSubscription } from '../react/realtime';
import { type HomeBoxApi, HomeBoxError, homeBoxErrorCode } from './api';
import {
  HomeControlPacer,
  type HomeControlRefusal,
  type HomeControlSend,
  type HomeControlTarget,
  homeHeldFits,
  homeStep,
} from './control';
import { elapsedNow } from './elapsed';

/** Endpoint-shaped cache key for any Home call (`['whombat', 'homeBox', { call }, input]`). */
export function homeBoxQueryKey<N extends HomeCallName>(
  call: N,
  input: Record<string, unknown> = {},
): readonly [typeof QUERY_ROOT, 'homeBox', { readonly call: N }, Record<string, unknown>] {
  return [QUERY_ROOT, 'homeBox', { call }, input] as const;
}

/** Where `box.status` is kept: an endpoint-shaped key named `homeBox`, which pairing and link messages update. */
export const HOME_BOX_STATUS_KEY = homeBoxQueryKey('box.status');

/**
 * Read-only calls retry once on transport errors, never on a Home box refusal (`not_paired`, `unreachable`, …). A write
 * is never asked again by itself (`useHomeControl`).
 */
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
export function useHomeRoom(
  api: HomeBoxApi | null,
  room: RoomId | null | undefined,
  enabled = true,
  staleTime = 60_000,
) {
  return useQuery({
    queryKey: homeBoxQueryKey('room', { room: room ?? '' }),
    queryFn: () => (api as HomeBoxApi).call('room', { room: room as RoomId }),
    enabled: api !== null && enabled && !!room,
    retry: retryReadOnce,
    staleTime,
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

/* From Home API 1.2: control ------------------------------------------------------------------------------------- */

interface RefusalEntry extends ControlSession {
  refusal: HomeControlRefusal;
  hold?: Pick<HeldError, 'target' | 'revision'>;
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

  // The same query client can outlive a sealed session. A result from it must disappear
  // even when a session switch is the only reason the page rendered again.
  visible(snapshot: ReadonlyMap<string, HomeControlRefusal>): ReadonlyMap<string, HomeControlRefusal> {
    let visible: Map<string, HomeControlRefusal> | undefined;
    for (const [id, entry] of this.entries) {
      if (!entry.session || entry.session()) continue;
      visible ??= new Map(snapshot);
      visible.delete(id);
    }
    return visible ?? snapshot;
  }

  set(
    value: ValueId,
    refusal: HomeControlRefusal,
    held?: HeldError,
    session?: ControlSession['session'],
  ): void {
    const hold = held && refusal === 'held' ? { target: held.target, revision: held.revision } : undefined;
    this.entries.set(value, { refusal, hold, session, until: elapsedNow() + REFUSAL_SHOWN_MS });
    this.changed();
  }

  clear(value: ValueId): void {
    if (this.entries.delete(value)) this.changed();
  }

  /** Stop and Position can share one hold. Once replaced, neither should say it still stands. */
  accepted(held: HeldError): void {
    let changed = false;
    for (const [value, entry] of this.entries) {
      if (entry.hold?.target === held.target && entry.hold.revision <= held.revision) {
        this.entries.delete(value);
        changed = true;
      }
    }
    if (changed) this.changed();
  }

  private changed(): void {
    const now = elapsedNow();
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
  return store.visible(useSyncExternalStore(store.subscribe, store.get, store.get));
}

interface ControlSession {
  /** Captured before the initial call, never when the answer arrives in a possibly different session. */
  session?: (() => boolean) | null | undefined;
}

/**
 * A control Home's engine held (Home API 2.46, `held` with `confirmation_required`): sending it would replace someone's
 * choice, so nothing was sent. `receivedAt` is this device's steady clock (`elapsedNow`), only to measure time passed
 * since: a step of the phone's own clock never moves it.
 */
export interface HomeHeldTarget extends ControlSession {
  held: HeldError;
  receivedAt: number;
  confirm?: undefined;
  input?: undefined;
}

/**
 * An Ask me connector setting Home asks the person to confirm (2.46, `confirm_control`): nothing was sent. `input` is the
 * one control Confirm may send, made by `confirmControlInput` from Home's answer and the write it answered.
 */
export interface HomeConfirmControl extends ControlSession {
  confirm: ConfirmControlError;
  input: NativeControlInput;
  receivedAt: number;
  held?: undefined;
}

/** The control Home sent nothing for and waits on the person: a held target's or an Ask me connector setting's. */
export type HomeHeldControl = HomeHeldTarget | HomeConfirmControl;

/** The write Home's answer is for: its value and request. */
export function homeHeldWrite(control: HomeHeldControl): { value: string; request: string } {
  return control.held ?? control.confirm;
}

/** How many values keep their newest write in memory; an answer for a value past them opens no review. */
const NEWEST_WRITES_KEPT = 256;

/**
 * The one held control waiting for the person's review, per query client (so per Home box), only in memory. It is
 * offered only while a review is drawn (`host`) and only for its value's newest write, and one review takes it (`claim`),
 * so a page drawn twice, or two stacked screens, ask Home once and show one review. A newer write to its value withdraws
 * it, and so does the last review going away: nothing held earlier opens later.
 */
class HeldStore {
  private current: HomeHeldControl | null = null;
  private readonly claimed = new WeakMap<HomeHeldControl, ControlSession['session']>();
  private readonly listeners = new Set<() => void>();
  /** The newest write this app sent to each value, by its request id. */
  private readonly newest = new Map<string, string>();
  private hosts = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get = () => this.current;

  /** A write to `value` begins: it is the value's newest, and a review of an older write there goes. */
  begin(value: string, request: string): void {
    this.newest.delete(value);
    this.newest.set(value, request);
    if (this.newest.size > NEWEST_WRITES_KEPT) {
      const oldest = this.newest.keys().next().value;
      if (oldest !== undefined) this.newest.delete(oldest);
    }
    if (this.current && homeHeldWrite(this.current).value === value) this.set(null);
  }

  isNewest(value: string, request: string): boolean {
    return this.newest.get(value) === request;
  }

  /** A review is drawn that can show a held control; the function it returns says it went. */
  host(): () => void {
    this.hosts += 1;
    let gone = false;
    return () => {
      if (gone) return;
      gone = true;
      this.hosts -= 1;
      if (this.hosts === 0 && this.current) this.set(null);
    };
  }

  /** False when no review is drawn or a newer write owns the value: then nothing opens. */
  offer(held: HomeHeldControl): boolean {
    const write = homeHeldWrite(held);
    if (this.hosts === 0 || !this.isNewest(write.value, write.request)) return false;
    this.set(held);
    return true;
  }

  session(held: HomeHeldControl) {
    return held.session ?? this.claimed.get(held);
  }

  claim(held: HomeHeldControl, still: ControlSession['session']): boolean {
    if (this.current !== held || this.claimed.has(held)) return false;
    this.claimed.set(held, still);
    return true;
  }

  clear(held: HomeHeldControl): void {
    if (this.current === held) this.set(null);
  }

  private set(held: HomeHeldControl | null): void {
    this.current = held;
    for (const l of this.listeners) l();
  }
}

const heldStores = new WeakMap<QueryClient, HeldStore>();
function heldStore(qc: QueryClient): HeldStore {
  let store = heldStores.get(qc);
  if (!store) {
    store = new HeldStore();
    heldStores.set(qc, store);
  }
  return store;
}

/**
 * The control Home held for the person's review (2.46), and what its review may say under the value afterwards: the
 * page that shows Home's review draws it (`host`), takes it (`claim`), sends the choice only on Confirm and then
 * `done`s it.
 */
export function useHomeHeldControl() {
  const qc = useQueryClient();
  const held = heldStore(qc);
  const refusals = refusalStore(qc);
  const current = useSyncExternalStore(held.subscribe, held.get, held.get);
  const actions = useMemo(
    () => ({
      /** A review that can show a held control is drawn here; call what it returns when it no longer is. */
      host: () => held.host(),
      /** Takes the held control for one review: true once, false for every other review asking. */
      claim: (control: HomeHeldControl, still: ControlSession['session']) => held.claim(control, still),
      /** Whether the held control is still the one waiting: not withdrawn by a newer write or another held control. */
      isCurrent: (control: HomeHeldControl) => held.get() === control,
      /**
       * Closes this review. `refusal` says under the value why nothing changed; null clears the value's word. A value
       * written again since keeps what its newer write says.
       */
      done(control: HomeHeldControl, refusal: HomeControlRefusal | null) {
        const { value, request } = homeHeldWrite(control);
        if (held.isNewest(value, request)) {
          const session = held.session(control);
          if (session && !session()) refusals.clear(value as ValueId);
          else if (refusal) refusals.set(value as ValueId, refusal, control.held, session);
          else if (control.held) refusals.accepted(control.held);
          else refusals.clear(value as ValueId);
        }
        held.clear(control);
      },
    }),
    [held, refusals],
  );
  return useMemo(() => ({ held: current, ...actions }), [current, actions]);
}

/** One write this app sends to a value: the value, the write's own request id and what it sets. */
export interface HomeWrite extends ControlSession {
  value: string;
  request: string;
  set: ControlValue;
}

/**
 * A write to a value begins, from any page (a row's control, a dashboard's or a favourite's tap): it is that value's
 * newest, so an older write's late answer opens no review and says nothing under it, and a review of an older write to
 * it closes unsent.
 */
export function homeWriteBegins(
  qc: QueryClient,
  api: Pick<HomeBoxApi, 'reviewSession'>,
  write: HomeWrite,
): HomeWrite {
  heldStore(qc).begin(write.value, write.request);
  refusalStore(qc).clear(write.value as ValueId);
  return { ...write, session: api.reviewSession?.() };
}

/** A late reply must not overwrite a newer control's reading in the dashboard cache. */
export function homeWriteIsLatest(qc: QueryClient, write: HomeWrite): boolean {
  return heldStore(qc).isNewest(write.value, write.request);
}

/** What came of Home's `held` answer to a write: its review offered, or only said under the value. */
export type HomeHeldAnswer = 'review' | 'said';

/**
 * Home's `confirm_control` answer (2.46) to one write: an Ask me connector setting nothing was sent for. It opens the
 * same review only for a `review` write that is still its value's newest, when the answer names exactly this write's
 * value, request and setting (`confirmControlInput`) and a review is drawn. Nothing is ever sent by itself.
 */
function homeConfirmAnswer(
  qc: QueryClient,
  error: unknown,
  write: HomeWrite,
  review: boolean,
): HomeHeldAnswer {
  const held = heldStore(qc);
  const newest = held.isNewest(write.value, write.request);
  const say = (refusal: HomeControlRefusal): HomeHeldAnswer => {
    if (newest) refusalStore(qc).set(write.value as ValueId, refusal, undefined, write.session);
    return 'said';
  };
  const parsed = ConfirmControlError.safeParse(error);
  // Not an answer to this write: what became of it isn't known, and nothing of it may be confirmed.
  if (!parsed.success || parsed.data.value !== write.value || parsed.data.request !== write.request)
    return say('failed');
  say('ask');
  const input = confirmControlInput(parsed.data, write);
  if (!review || !newest || !input) return 'said';
  return held.offer({ confirm: parsed.data, input, session: write.session, receivedAt: elapsedNow() })
    ? 'review'
    : 'said';
}

/**
 * Takes Home's `held` or `confirm_control` answer (2.46) to one write; null when `error` is neither. Nothing was sent, and nothing is ever sent
 * again by itself. The value says why. Only a `review` write (one target, never a group or several values at once) whose
 * answer would replace someone's choice is offered to Home's review, and only when the answer is for exactly this write
 * (value, request and change), it is still the value's newest, and a review is drawn.
 */
export function homeHeldAnswer(
  qc: QueryClient,
  error: unknown,
  write: HomeWrite,
  review: boolean,
): HomeHeldAnswer | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'confirm_control') return homeConfirmAnswer(qc, error, write, review);
  const blocked = code === 'not_controllable' && (error as { why?: unknown }).why === 'held';
  if (!blocked && code !== 'held') return null;
  const held = heldStore(qc);
  const newest = held.isNewest(write.value, write.request);
  const say = (refusal: HomeControlRefusal): HomeHeldAnswer => {
    if (newest) refusalStore(qc).set(write.value as ValueId, refusal, undefined, write.session);
    return 'said';
  };
  if (blocked) return say((error as { value?: unknown }).value === write.value ? 'held' : 'failed');
  const parsed = HeldError.safeParse(error);
  // Not an answer to this write: what became of it isn't known, and nothing of it may be confirmed.
  if (!parsed.success || parsed.data.value !== write.value || parsed.data.request !== write.request)
    return say('failed');
  const h = parsed.data;
  if (!heldNeedsReview(h)) return say(h.problem === 'protection' ? 'protected' : 'not_now');
  if (newest) refusalStore(qc).set(write.value as ValueId, 'held', h, write.session);
  if (!review || !newest || !homeHeldFits(h, write)) return 'said';
  return held.offer({ held: h, session: write.session, receivedAt: elapsedNow() }) ? 'review' : 'said';
}

/** Reads again what Home's pages show, after a write whose answer was lost: what Home has decides what shows. */
function readHomeAgain(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] }).catch(() => {});
}

/** A tile follows only its own latest tap, including the answer to an Ask me confirmation. */
export type HomeTileWatch = { state: 'watching'; key: string; writes: HomeWrite[] };
export type HomeTileNotice = { state: 'not_confirmed'; key: string };

/** A review or an uncertain send needs no generic failure message. Read back, never repeat the write. */
export function homeTileAnswer(qc: QueryClient, error: HomeError | null, write: HomeWrite, review: boolean) {
  if (error?.code !== 'not_confirmed') return homeHeldAnswer(qc, error, write, review) === 'review';
  if (heldStore(qc).isNewest(write.value, write.request)) {
    const same = error.request === write.request && error.value === write.value;
    refusalStore(qc).set(write.value as ValueId, same ? error : 'no_answer', undefined, write.session);
    readHomeAgain(qc);
  }
  return true;
}

/** The review can finish after the tap returned. The value's notice expires or disappears on a session change. */
export function useHomeTileNotice(watch: HomeTileWatch | null): HomeTileNotice | null {
  const held = heldStore(useQueryClient());
  const refusals = useHomeControlRefusals();
  const uncertain = watch?.writes.some(({ value, request }) => {
    const refusal = refusals.get(value);
    return (typeof refusal === 'object' || refusal === 'no_answer') && held.isNewest(value, request);
  });
  // A dashboard announces it once. Keep the same object on unrelated renders.
  return useMemo(
    () => (watch && uncertain ? { state: 'not_confirmed', key: watch.key } : null),
    [watch, uncertain],
  );
}

/** The set a tap on minus or plus shows before it goes: the request is made when it is sent. */
const STEPPING = 'stepping-tap';

const isMoving = (set: LastSet | null | undefined) => set?.state === 'waiting' || set?.state === 'on_its_way';

/**
 * Controls from the Home section (Home API 1.2): `tap` a switch, a choice or Stop, `drag` and `release` a slider,
 * `step` minus or plus. Every control is paced (`HomeControlPacer`), shows waiting on every page that shows its value
 * until the device reports it, and is sent once: after a lost answer it says so under the value and the pages read
 * what Home has, and the person decides. Only a read is ever asked again by itself. A refusal is said under the value
 * (`useHomeControlRefusals`), only for the value's newest control; `paused` also tells every page that control is
 * paused. From 2.46 a control Home's engine held is offered to Home's review (`homeHeldAnswer`). `me` is the person's
 * name on this Whombat, as the Home box writes who set a value.
 */
export function useHomeControl(api: HomeBoxApi | null, me: string | null | undefined) {
  const qc = useQueryClient();
  const store = refusalStore(qc);
  const held = heldStore(qc);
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
      const write = homeWriteBegins(qc, current, { value: target.value, request, set: value });
      // Only the value's newest control says why under it: an older control's late answer never covers a newer one's.
      const say = (refusal: HomeControlRefusal) => {
        if (held.isNewest(target.value, request)) store.set(target.value, refusal, undefined, write.session);
      };
      const before = waitFor(target, value, request);
      // Only this request's own set is taken back or moved on: a newer tap owns the value by then.
      const ownSet = (fn: (set: LastSet) => LastSet | null | undefined) =>
        patchHomeValue(qc, target.value, (v) =>
          v.lastSet?.request === request ? { ...v, lastSet: fn(v.lastSet) } : v,
        );
      const sessionEnded = () => {
        if (!write.session || write.session()) return false;
        ownSet(() => null);
        readHomeAgain(qc);
        return true;
      };
      const input = { device: target.device, control: target.control, value, request };
      try {
        const out = await current.call('control', input);
        if (sessionEnded()) return;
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
        if (sessionEnded()) return;
        const e = error instanceof HomeBoxError ? error.error : null;
        if (e?.code === 'not_confirmed') {
          if (e.request !== request || e.value !== target.value) {
            ownSet(() => before ?? null);
            say('no_answer');
            readHomeAgain(qc);
            return;
          }
          ownSet((set) => ({ ...set, state: 'not_confirmed', at: e.sentAt }));
          return;
        }
        ownSet(() => before ?? null);
        // From 2.46 Home's engine may hold a control: nothing was sent, and it is never sent again by itself.
        if (homeHeldAnswer(qc, e, write, true)) return;
        if (e?.code === 'paused') {
          say('paused');
          patchHomePause(qc, { paused: true, since: e.since, by: e.by });
        } else if (!e || e.code === 'unreachable') {
          // The answer was lost on the way, or the Home box didn't answer: Home may have it or not. A repeat could undo
          // what someone did at the wall since, so it is never sent again by itself: the pages read what Home has.
          say('no_answer');
          readHomeAgain(qc);
        } else {
          say('failed');
        }
      }
    },
    [qc, store, held, waitFor],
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
