/**
 * Gates, garage doors and locks in React, for the web and the phone (Home API 2.55): reading them, one press at a time,
 * the confirmation and what came of it. The screens only draw what comes out.
 *
 * A press is sent once. When its answer is lost it may still have acted, so it is never sent again by itself: the card
 * says so, and opening waits until Home has told how the door stands. A confirmation belongs to one press, one door,
 * one session and the state it named; it closes unsent when any of those changes or its time runs out.
 */
import { type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { AccessActOutput, accessConfirmed, accessOffers, accessOpens } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { newControlRequest } from '../homeBox/control';
import { elapsedNow } from '../homeBox/elapsed';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { QUERY_ROOT } from '../query/keys';
import { ACCESS_READS, accessAge, accessArrived, putAccess } from './accessCache';
import {
  type AccessActInput,
  type AccessAction,
  type AccessAnswer,
  type AccessCardView,
  type AccessConfirm,
  type AccessConfirmView,
  type AccessLine,
  type AccessPoint,
  type AccessResult,
  accessCard,
  accessConfirmHolds,
  accessConfirmView,
  accessHistoryView,
  accessMoving,
  accessPick,
  accessResultLine,
} from './accessView';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
import { homeAppQueryKey } from './reactBase';

/** The Home box the doors are read from, as each app's own Home context knows it. */
export interface HomeAccessPlace {
  app: HomeAppApi | null;
  /** The session is open. */
  connected: boolean;
  /** The Home box speaks 2.55. Below it nothing is asked and nothing shows. */
  spoken: boolean;
  owner: boolean;
  o: HomeViewOptions;
}

const MOVING_MS = 2_000;
/** Below the 30 seconds after which an answer offers no opening, so a button doesn't come and go. */
const IDLE_MS = 20_000;

function retryReadOnce(failures: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failures < 1;
}

export function useHomeAccess(place: Pick<HomeAccessPlace, 'app' | 'connected' | 'spoken'>, on = true) {
  const { app, connected, spoken } = place;
  return useQuery({
    queryKey: homeAppQueryKey('access'),
    queryFn: async () => accessArrived(await (app as HomeAppApi).call('access', {})),
    enabled: app !== null && spoken && connected && on,
    retry: retryReadOnce,
    staleTime: 0,
    // Its age hangs on the very object that arrived.
    structuralSharing: false,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.data?.points.some(accessMoving) ? MOVING_MS : IDLE_MS),
  });
}

/* What is on its way, and what came of it: one for all screens of a Home box ----------------------------------- */

interface Kept {
  result: AccessResult;
  seen: AccessPoint['state'];
  steady: number;
}
interface Presses {
  asking: ReadonlyMap<string, { action: AccessAction; request: string }>;
  results: ReadonlyMap<string, Kept>;
}

const NONE: Presses = { asking: new Map(), results: new Map() };

class PressStore {
  private now: Presses = NONE;
  private readonly listeners = new Set<() => void>();
  readonly get = () => this.now;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private put(next: Presses) {
    this.now = next;
    for (const l of this.listeners) l();
  }
  start(device: string, action: AccessAction, request: string) {
    const results = new Map(this.now.results);
    results.delete(device);
    this.put({ asking: new Map(this.now.asking).set(device, { action, request }), results });
  }
  /** Only the newest press of a door is the one it waits for, and the one whose end is told. */
  end(device: string, request: string, kept: Kept | null) {
    if (this.now.asking.get(device)?.request !== request) return;
    const asking = new Map(this.now.asking);
    asking.delete(device);
    const results = new Map(this.now.results);
    if (kept) results.set(device, kept);
    this.put({ asking, results });
  }
  say(device: string, kept: Kept) {
    this.put({ ...this.now, results: new Map(this.now.results).set(device, kept) });
  }
}

const stores = new WeakMap<QueryClient, PressStore>();
function storeOf(qc: QueryClient): PressStore {
  const store = stores.get(qc) ?? new PressStore();
  stores.set(qc, store);
  return store;
}

const SAID_MS: Record<AccessResult['kind'], number> = {
  no_report: 30_000,
  rehearsed: 20_000,
  refused: 20_000,
  failed: 20_000,
  not_sent: 20_000,
  uncertain: 120_000,
  lost: 120_000,
};
const MAY_HAVE_MOVED: ReadonlySet<AccessResult['kind']> = new Set(['uncertain', 'lost']);

function resultNow(kept: Kept | undefined, point: AccessPoint): AccessResult | null {
  if (!kept || elapsedNow() - kept.steady > SAID_MS[kept.result.kind]) return null;
  // Home has seen it move since: what it says about the door now says more.
  if (MAY_HAVE_MOVED.has(kept.result.kind) && point.state !== 'unknown' && point.state !== kept.seen)
    return null;
  return kept.result;
}

/* The doors a card shows --------------------------------------------------------------------------------------- */

type Open =
  | {
      by: 'home';
      answer: AccessConfirm;
      asked: AccessActInput;
      steady: number;
      still: (() => boolean) | null;
    }
  /** Asked by this app, for an opening Home takes without a confirmation but nobody could hold. */
  | { by: 'app'; point: AccessPoint; action: AccessAction; steady: number; still: (() => boolean) | null };

const deviceOf = (open: Open) => (open.by === 'home' ? open.asked.device : open.point.device);
const seenIn = (open: Open) => (open.by === 'home' ? open.answer.point.state : open.point.state);

/** How long the app's own question stays: as long as Home's would. */
const OWN_CONFIRM_MS = 30_000;

export interface HomeDoor {
  view: AccessCardView;
  /** What came of the last press, until it is old news. */
  result: AccessLine | null;
  /** A press is on its way: nothing is known yet. */
  asking: AccessAction | null;
}

export interface HomeDoorConfirm {
  view: AccessConfirmView;
  busy: boolean;
  yes(): void;
  cancel(): void;
}

export interface HomeDoors {
  /** False below 2.55: nothing shows. */
  shown: boolean;
  doors: HomeDoor[];
  /** Nothing was read yet. */
  loading: boolean;
  /** Why there is nothing to show. */
  failed: string | null;
  /** This person may set them up, by this route. */
  setup: boolean;
  answer: AccessAnswer | null;
  /** `held`: the person held the button, where Home asks nothing. Without it the app asks first. */
  press(device: string, action: AccessAction, held?: boolean): void;
  confirm: HomeDoorConfirm | null;
  retry(): void;
}

/** Draws again as time passes: a state that grows old, “in 4 minutes”, a confirmation that ends. */
function useTick(ms: number): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN((x) => x + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return n;
}

export function useHomeDoors(
  place: HomeAccessPlace,
  want: { devices?: readonly string[] | null; room?: string | null } = {},
): HomeDoors {
  const { app, connected, spoken, owner, o } = place;
  const qc = useQueryClient();
  const store = storeOf(qc);
  const read = useHomeAccess(place);
  const presses = useSyncExternalStore(store.subscribe, store.get, store.get);
  const answer = spoken ? (read.data ?? null) : null;
  const [open, setOpen] = useState<Open | null>(null);
  const [sending, setSending] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const devicesKey = want.devices?.join(' ') ?? null;
  const room = want.room ?? null;
  const points = useMemo(
    () =>
      answer
        ? accessPick(answer.points, { devices: devicesKey === null ? null : devicesKey.split(' '), room })
        : [],
    [answer, devicesKey, room],
  );
  const quick =
    open !== null || presses.asking.size > 0 || points.some((p) => accessMoving(p) || p.closesAt !== null);
  const tick = useTick(quick ? 1_000 : 5_000);

  const say = useCallback(
    (device: string, seen: AccessPoint['state'], result: AccessResult) =>
      store.say(device, { result, seen, steady: elapsedNow() }),
    [store],
  );

  const send = useCallback(
    async (asked: AccessActInput) => {
      const { device, request } = asked;
      const still = app?.reviewSession?.() ?? null;
      // No session: certain that nothing went out.
      if (!app || (app.reviewSession && !still)) {
        say(device, asked.seen, { kind: 'not_sent' });
        return;
      }
      store.start(device, asked.action, request);
      const end = (result: AccessResult | null) =>
        store.end(device, request, result && { result, seen: asked.seen, steady: elapsedNow() });
      try {
        // A read that left before the press would put the old state back for a moment.
        await qc.cancelQueries({ queryKey: ACCESS_READS });
        const said = AccessActOutput.safeParse(await app.call('access.act', asked));
        const a = said.success ? said.data : null;
        // Anything but the answer to this very press leaves open what the door did.
        if (!a || a.request !== request || a.point.device !== device) {
          end({ kind: 'lost' });
          return;
        }
        putAccess(qc, a.point);
        switch (a.status) {
          case 'sent':
            end(a.outcome === 'no_report' ? { kind: 'no_report' } : null);
            return;
          case 'rehearsed':
          case 'uncertain':
            end({ kind: a.status });
            return;
          case 'refused':
            end({ kind: 'refused', why: a.why, until: a.until });
            return;
          case 'confirm':
            end(null);
            // A second confirmation for one press, or one for a page that went away: nothing is sent.
            if (asked.review) say(device, asked.seen, { kind: 'refused', why: 'changed', until: null });
            else if (mounted.current && (!still || still()))
              setOpen({ by: 'home', answer: a, asked, steady: elapsedNow(), still });
        }
      } catch (e) {
        const error = homeAppError(e);
        end(
          !error || error.code === 'unreachable' || error.code === 'not_confirmed'
            ? { kind: 'lost' }
            : { kind: 'failed', text: homeAppErrorText(e, o) },
        );
      } finally {
        void qc.invalidateQueries({ queryKey: ACCESS_READS });
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'access.history' }] });
      }
    },
    [app, qc, store, say, o],
  );

  const press = useCallback(
    (device: string, action: AccessAction, held = false) => {
      if (busyRef.current) return;
      const point = answer?.points.find((p) => p.device === device);
      if (!answer || !point) return;
      // Stop goes past a press that is still waiting for its answer; nothing else does.
      if (store.get().asking.has(device) && action !== 'stop') return;
      setOpen(null);
      const offer = accessOffers(point, accessAge(answer)).find((a) => a.action === action);
      if (!offer || offer.blocked !== null) {
        void qc.invalidateQueries({ queryKey: ACCESS_READS });
        return;
      }
      if (accessOpens(action) && !offer.confirm && !held) {
        setOpen({ by: 'app', point, action, steady: elapsedNow(), still: app?.reviewSession?.() ?? null });
        return;
      }
      void send({ device, action, seen: point.state, request: newControlRequest() });
    },
    [answer, app, qc, send, store],
  );

  // The confirmation ends unsent when its time is up, the door stands otherwise, or the session isn't the same one.
  const live = open ? answer?.points.find((p) => p.device === deviceOf(open)) : undefined;
  useEffect(() => {
    void tick;
    if (!open || busyRef.current) return;
    if (open.still && !open.still()) {
      setOpen(null);
      return;
    }
    const passed = elapsedNow() - open.steady;
    const holds = open.by === 'home' ? accessConfirmHolds(open.answer, passed) : passed < OWN_CONFIRM_MS;
    if (!holds) {
      setOpen(null);
      say(deviceOf(open), seenIn(open), { kind: 'refused', why: 'review_ended', until: null });
    } else if (live && live.state !== seenIn(open)) {
      setOpen(null);
      say(deviceOf(open), seenIn(open), { kind: 'refused', why: 'changed', until: null });
    }
  }, [open, live, tick, say]);

  const yes = useCallback(() => {
    if (!open || busyRef.current) return;
    const passed = elapsedNow() - open.steady;
    const holds =
      (!open.still || open.still()) &&
      (open.by === 'home' ? accessConfirmHolds(open.answer, passed) : passed < OWN_CONFIRM_MS);
    const input: AccessActInput | null =
      open.by === 'home'
        ? accessConfirmed(open.answer, open.asked)
        : {
            device: open.point.device,
            action: open.action,
            seen: open.point.state,
            request: newControlRequest(),
          };
    if (!holds || !input) {
      setOpen(null);
      say(deviceOf(open), seenIn(open), { kind: 'refused', why: 'review_ended', until: null });
      return;
    }
    busyRef.current = true;
    setSending(true);
    void send(input).finally(() => {
      busyRef.current = false;
      if (!mounted.current) return;
      setSending(false);
      // The app's own question may be answered with Home's: that one stays.
      setOpen((now) => (now === open ? null : now));
    });
  }, [open, send, say]);

  const cancel = useCallback(() => {
    if (!busyRef.current) setOpen(null);
  }, []);

  const doors = useMemo((): HomeDoor[] => {
    void tick;
    if (!answer) return [];
    const elapsedMs = accessAge(answer);
    return points.map((p) => {
      const kept = presses.results.get(p.device);
      const result = resultNow(kept, p);
      const asking = presses.asking.get(p.device)?.action ?? null;
      const unsure = !!kept && MAY_HAVE_MOVED.has(kept.result.kind) && elapsedNow() - kept.steady < elapsedMs;
      return {
        view: accessCard(p, answer, { ...o, elapsedMs, connected, owner, asking, unsure }),
        result: result ? accessResultLine(result, p.name, o) : null,
        asking,
      };
    });
  }, [answer, points, presses, connected, owner, o, tick]);

  const asked =
    open?.by === 'home'
      ? (answer?.points.find((p) => p.device === open.asked.device) ?? open.answer.point)
      : null;
  const view = !open
    ? null
    : open.by === 'home'
      ? accessConfirmView(asked ?? open.answer.point, open.asked.action, open.answer, o)
      : accessConfirmView(open.point, open.action, null, o);
  return {
    shown: spoken,
    doors,
    loading: spoken && !answer && !read.isError,
    failed: read.isError && !answer ? homeAppErrorText(read.error, o) : null,
    setup: answer?.setup ?? false,
    answer,
    press,
    confirm: view ? { view, busy: sending, yes, cancel } : null,
    retry: () => void read.refetch(),
  };
}

/** What happened at one door, newest first, a page at a time. */
export function useAccessHistory(place: HomeAccessPlace, device: string, on = true) {
  const { app, connected, spoken, o } = place;
  const read = useInfiniteQuery({
    queryKey: homeAppQueryKey('access.history', { device }),
    queryFn: ({ pageParam }) =>
      (app as HomeAppApi).call('access.history', { device, ...(pageParam ? { after: pageParam } : {}) }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: app !== null && spoken && connected && on,
    retry: retryReadOnce,
  });
  const rows = useMemo(() => {
    const events = read.data?.pages.flatMap((p) => p.events) ?? [];
    return accessHistoryView(events, o);
  }, [read.data, o]);
  return {
    rows,
    loading: read.isPending,
    failed: read.isError && !read.data ? homeAppErrorText(read.error, o) : null,
    more: read.hasNextPage ? () => void read.fetchNextPage() : null,
    reading: read.isFetchingNextPage,
  };
}
