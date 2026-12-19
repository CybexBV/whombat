/**
 * A room of the room pilot in React (Home API 2.13; docs/decisions/home.md): the room's targets, read
 * page by page and again before they expire, this visit's Good night press and its results, the person's reviewed
 * choices and the light they selected. Works in React DOM and React Native, so the web and the phone act the same.
 *
 * Every write is reviewed by Home first and sent once: a refusal or a lost answer reads the room again and says so,
 * and is never repeated. Check again only reads.
 */
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  HOME_TARGETS_MINOR,
  type HomeError,
  type LightsOffOutput,
  type TargetChoiceResult,
  type TargetReview,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { newControlRequest } from '../homeBox/control';
import { elapsedNow } from '../homeBox/elapsed';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { type HomeAppApi, homeAppError } from './api';
import { homeAppQueryKey } from './reactBase';
import {
  homeRoomWords,
  type RoomChoiceKind,
  type RoomLightView,
  type RoomPilotInput,
  type RoomTargets,
  readPressResults,
  readRoomTargets,
  roomChoiceFits,
  roomChoiceRequest,
  roomHomeNow,
  roomPage,
  roomPilotView,
  roomRefusalText,
} from './roomPilot';
import {
  type RoomMemory,
  type RoomPilotMemory,
  type RoomPolicy,
  type RoomPressRead,
  roomPilotMemory,
} from './roomPilotMemory';
import { sameTargetRequest } from './targetReview';

/** The open Home box as a room needs it: the person's calls, their session (whose memory this is) and the minor. */
export interface RoomPilotHere {
  app: HomeAppApi | null;
  /** The session's connection: the room's memory belongs to it. */
  connection: object | null;
  /** The minor both sides speak; null while no session has opened. */
  minor: number | null;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const NO_MEMORY_OWNER = {};

/** This session's room memory, kept current. */
export function useRoomMemory(
  here: RoomPilotHere,
  room: string,
): { memory: RoomPilotMemory; room: RoomMemory } {
  const memory = roomPilotMemory(here.connection ?? NO_MEMORY_OWNER, here.app?.reviewSession?.());
  const subscribe = useCallback((listener: () => void) => memory.subscribe(listener), [memory]);
  const snapshot = useCallback(() => memory.room(room), [memory, room]);
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  return { memory, room: current };
}

function targetsKey(room: string) {
  return homeAppQueryKey('targets', { room });
}

function resultsKey(batch: string) {
  return homeAppQueryKey('lights.results', { batch });
}

/**
 * Takes what the queries matching `key` hold out of the cache. A query a page still shows keeps its place with its data
 * gone, so that page shows its error and doesn't read again in a loop; one nobody shows goes altogether.
 */
function forget(qc: QueryClient, key: readonly unknown[]): void {
  const cache = qc.getQueryCache();
  for (const query of cache.findAll({ queryKey: key })) {
    if (query.getObserversCount() > 0) query.setState({ data: undefined, dataUpdatedAt: 0 });
    else cache.remove(query);
  }
}

/**
 * Home refused the person a room's read: they lost access. Everything private of their rooms goes at once: this
 * session's memory of them (presses, choices, the selected light), every room's lights and every press's results.
 */
function dropRooms(qc: QueryClient, memory: RoomPilotMemory): void {
  memory.clear();
  forget(qc, homeAppQueryKey('targets'));
  forget(qc, homeAppQueryKey('lights.results'));
}

/** Home refused this press's results to the person: the press and what was read of it go. */
function dropPress(qc: QueryClient, memory: RoomPilotMemory, room: string, batch: string): void {
  memory.update(room, (m) => (m.press?.output.report?.batch === batch ? { ...m, press: null } : m));
  forget(qc, resultsKey(batch));
}

const refused = (e: unknown) => homeAppError(e)?.code === 'not_allowed';

/** How long until the room's read expires at Home's clock, less a second: then it is read again. */
function untilExpiry(targets: RoomTargets, localNow: number): number {
  const now = roomHomeNow(targets, localNow);
  const expires = Math.min(...targets.pages.map(({ page }) => Date.parse(page.expires)));
  return Math.min(60_000, Math.max(2_000, expires - now - 1_000));
}

/** The room's targets, every page, for a Home box at 2.13 or later; read again before they expire in the pilot. */
export function useRoomTargets(here: RoomPilotHere, room: string, options: { keepCurrent?: boolean } = {}) {
  const keepCurrent = options.keepCurrent ?? true;
  const qc = useQueryClient();
  const { memory } = useRoomMemory(here, room);
  const enabled = here.app !== null && here.minor !== null && here.minor >= HOME_TARGETS_MINOR;
  return useQuery<RoomTargets>({
    queryKey: targetsKey(room),
    queryFn: async () => {
      const app = here.app;
      if (!app) throw unreachable();
      try {
        const targets = await readRoomTargets(room, (after) =>
          app.call('targets', after ? { room, after } : { room }),
        );
        const page = roomPage(here.minor, targets);
        memory.update(room, (m) => (m.policy === page ? m : { ...m, policy: page }));
        return targets;
      } catch (e) {
        // Lost access takes everything of the rooms away; nothing private stays behind, on screen or in the cache.
        if (refused(e)) dropRooms(qc, memory);
        throw e;
      }
    },
    enabled,
    retry: retryReadOnce,
    // A read a few seconds old serves the page that opens next to it; Check again and Home's own word read anew.
    staleTime: 5_000,
    // Only the page itself reads again as the room's read expires, so two parts of one page never both do.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!keepCurrent || !data || roomPage(here.minor, data) !== 'pilot') return false;
      return untilExpiry(data, elapsedNow());
    },
  });
}

/**
 * Which room page to show (`roomPage`): while the room's first read is on its way, the page Home's last read in this
 * session chose (the existing page when none). An older box, an `unknown_call` or an invalid answer keep the existing
 * page.
 */
export function useRoomPilotChoice(here: RoomPilotHere, room: string): RoomPolicy {
  const targets = useRoomTargets(here, room, { keepCurrent: false });
  const { room: remembered } = useRoomMemory(here, room);
  if (here.app === null || here.minor === null || here.minor < HOME_TARGETS_MINOR) return 'existing';
  if (targets.data) return roomPage(here.minor, targets.data) ?? 'existing';
  if (targets.isError && homeAppError(targets.error)?.code === 'unknown_call') return 'existing';
  return remembered.policy ?? 'existing';
}

/** Re-renders now and then so ends and expiries read right as Home's clock moves on. */
function useTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

// An outcome without its words (no `notice`, no `announce`) was asked in a session that has changed since: the room
// says nothing of it in this one.
export type RoomReviewOutcome =
  | { ok: true; kind: RoomChoiceKind; review: Extract<TargetReview, { status: 'review' }> }
  | { ok: false; notice?: string };

export type RoomChoiceOutcome = { ok: true; announce: string } | { ok: false; notice?: string };

export type RoomNightOutcome = { ok: true } | { ok: false; notice?: string };

export type RoomCheckOutcome = { changed: boolean; announce?: string };

/**
 * The session the room is in now. `still` stays true while it lasts: what an action began in one session (its words,
 * its review, Good night's press) is neither kept nor shown in the next, not even the same person's after a reconnect.
 * Begun while no session was open, it lasts until one opens. `open` is false when the app has sessions and none is.
 */
function sessionNow(here: { readonly current: RoomPilotHere }): { open: boolean; still: () => boolean } {
  const { app, connection } = here.current;
  const session = app?.reviewSession?.() ?? null;
  const open = session !== null || !app?.reviewSession;
  const still = () => {
    const now = here.current;
    if (now.connection !== connection) return false;
    if (session) return session();
    return now.app === app && (open || !now.app?.reviewSession?.());
  };
  return { open, still };
}

function appendRead(memory: RoomMemory, request: string, read: RoomPressRead): RoomMemory {
  const press = memory.press;
  if (!press || press.request !== request) return memory;
  const last = press.reads.at(-1);
  if (last && JSON.stringify(last.results) === JSON.stringify(read.results)) return memory;
  return { ...memory, press: { ...press, reads: [...press.reads, read] } };
}

async function readResultsInto(
  qc: QueryClient,
  app: HomeAppApi,
  memory: RoomPilotMemory,
  room: string,
  fetch: 'fetch' | 'refetch',
): Promise<void> {
  const press = memory.room(room).press;
  const batch = press?.output.report?.batch;
  if (!press || !batch) return;
  const read = async () => {
    try {
      return await readPressResults(press, (after) =>
        app.call('lights.results', after ? { batch, after } : { batch }),
      );
    } catch (e) {
      if (refused(e)) dropPress(qc, memory, room, batch);
      throw e;
    }
  };
  if (fetch === 'refetch') {
    await qc.refetchQueries({ queryKey: resultsKey(batch), exact: true });
    // A query nobody watches doesn't refetch: read it here then.
    if (
      !qc
        .getQueryCache()
        .find({ queryKey: resultsKey(batch), exact: true })
        ?.getObserversCount()
    ) {
      const got = await read();
      if (got) memory.update(room, (m) => appendRead(m, press.request, got));
    }
    return;
  }
  const got = await qc.fetchQuery({ queryKey: resultsKey(batch), queryFn: read, staleTime: 0 });
  if (got) memory.update(room, (m) => appendRead(m, press.request, got));
}

/**
 * A pilot room: its view, kept current, and what the person can do there. `roomName` names it in Good night's words.
 */
export function useRoomPilot(here: RoomPilotHere, room: string, roomName: string, o: HomeViewOptions) {
  const qc = useQueryClient();
  const targets = useRoomTargets(here, room);
  const { memory, room: remembered } = useRoomMemory(here, room);
  const tick = useTick(10_000);
  const hereRef = useRef(here);
  hereRef.current = here;
  const w = homeRoomWords(o.locale);

  // This visit's press: its results, read again when Home says they changed (`light_results`) or on Check again.
  const press = remembered.press;
  const batch = press?.output.report?.batch ?? null;
  const lastRead = press?.reads.at(-1) ?? null;
  useQuery<RoomPressRead | null>({
    queryKey: resultsKey(batch ?? 'none'),
    queryFn: async () => {
      const app = hereRef.current.app;
      const current = memory.room(room).press;
      if (!app || !current?.output.report) throw unreachable();
      const b = current.output.report.batch;
      try {
        const read = await readPressResults(current, (after) =>
          app.call('lights.results', after ? { batch: b, after } : { batch: b }),
        );
        if (read) memory.update(room, (m) => appendRead(m, current.request, read));
        return read;
      } catch (e) {
        if (refused(e)) dropPress(qc, memory, room, b);
        throw e;
      }
    },
    enabled: batch !== null && here.app !== null,
    // What this visit already read stands until Home says it changed or the person checks again.
    ...(lastRead ? { initialData: lastRead } : {}),
    staleTime: Number.POSITIVE_INFINITY,
    retry: retryReadOnce,
  });

  const input = useMemo((): RoomPilotInput | null => {
    void tick;
    if (!targets.data || here.minor === null) return null;
    return {
      room,
      roomName,
      minor: here.minor,
      targets: targets.data,
      memory: remembered,
      localNow: elapsedNow(),
      o,
    };
  }, [targets.data, here.minor, remembered, room, roomName, o, tick]);
  const view = useMemo(() => (input ? roomPilotView(input) : null), [input]);
  const inputRef = useRef(input);
  inputRef.current = input;

  const readAgain = useCallback(async () => {
    await qc.refetchQueries({ queryKey: targetsKey(room), exact: true });
  }, [qc, room]);

  const focus = useCallback(
    (target: string | null) => memory.update(room, (m) => (m.focus === target ? m : { ...m, focus: target })),
    [memory, room],
  );

  // Keep the session check with the sheet. Closing a sheet frees it, including when the person cancels.
  const reviews = useRef(
    new WeakMap<TargetReview, { still: () => boolean; outcome?: Promise<RoomChoiceOutcome> }>(),
  );

  /** Asks Home's review of a choice. `on` is Turn on or Turn off for a light that offers them apart (`turn`). */
  const review = useCallback(
    async (light: RoomLightView, kind: RoomChoiceKind, on?: boolean): Promise<RoomReviewOutcome> => {
      const app = hereRef.current.app;
      const now = inputRef.current;
      const { open, still } = sessionNow(hereRef);
      const said = (notice: string): RoomReviewOutcome => (still() ? { ok: false, notice } : { ok: false });
      const request = roomChoiceRequest(light, kind, newControlRequest(), on);
      // Checked on time passed until now, not at the last render: the page is drawn again only every few seconds.
      if (!app || !now || !request || !roomChoiceFits({ ...now, localNow: elapsedNow() }, request)) {
        await readAgain().catch(() => {});
        return said(w.notice.stale);
      }
      if (!open) return said(w.notice.nothingSent);
      try {
        const answer = (await app.call('targets.review', request)) as TargetReview;
        if (answer.status === 'refused') {
          await readAgain().catch(() => {});
          return said(roomRefusalText(answer.problem, o.locale));
        }
        if (!still() || !sameTargetRequest(request, answer.request)) {
          await readAgain().catch(() => {});
          return said(w.notice.changed);
        }
        reviews.current.set(answer, { still });
        return { ok: true, kind, review: answer };
      } catch (e) {
        await readAgain().catch(() => {});
        return said(refusal(homeAppError(e), w));
      }
    },
    [readAgain, w, o.locale],
  );

  // null means this review belongs to a different session. Do not carry its notice into this one.
  const reviewTimeLeft = useCallback((reviewed: Extract<TargetReview, { status: 'review' }>) => {
    if (!reviews.current.get(reviewed)?.still()) return null;
    const input = inputRef.current;
    const localNow = elapsedNow();
    if (!input || !roomChoiceFits({ ...input, localNow }, reviewed.request)) return 0;
    const left = Date.parse(reviewed.expires) - roomHomeNow(input.targets, localNow);
    return Number.isFinite(left) ? Math.max(0, left) : 0;
  }, []);

  // Each write reaches Home once: a second tap while one is on its way, or on a review already sent, gets the same
  // answer instead of a second request.
  const nightOnItsWay = useRef<Promise<RoomNightOutcome> | null>(null);

  const sendChoice = useCallback(
    async (
      reviewed: Extract<TargetReview, { status: 'review' }>,
      kind: RoomChoiceKind,
      still: () => boolean,
    ): Promise<RoomChoiceOutcome> => {
      const app = hereRef.current.app;
      const now = inputRef.current;
      const said = (notice: string): RoomChoiceOutcome => (still() ? { ok: false, notice } : { ok: false });
      if (!app || !now) return said(w.notice.nothingSent);
      // Home's time is its read's plus the time passed here since, whatever this phone's own clock did meanwhile.
      const homeNow = roomHomeNow(now.targets, elapsedNow());
      // An expired review is asked again, never sent.
      if (kind !== reviewed.request.choice.kind || !reviewTimeLeft(reviewed)) {
        await readAgain().catch(() => {});
        return said(w.notice.changed);
      }
      let answer: TargetChoiceResult;
      try {
        answer = (await app.call('targets.choose', {
          review: reviewed.review,
          request: reviewed.request.request,
          confirmed: true,
        })) as TargetChoiceResult;
      } catch (e) {
        await readAgain().catch(() => {});
        const error = homeAppError(e);
        // The answer was lost: Home may or may not have it. Read, say so, and never send it again by itself.
        if (!error || error.code === 'unreachable') return said(w.notice.lost);
        return said(refusal(error, w));
      }
      if (answer.status === 'refused') {
        await readAgain().catch(() => {});
        return said(roomRefusalText(answer.problem, o.locale));
      }
      if (
        !still() ||
        answer.target !== reviewed.request.target ||
        answer.request !== reviewed.request.request
      ) {
        await readAgain().catch(() => {});
        return said(w.notice.lost);
      }
      const choice = reviewed.request.choice;
      memory.update(room, (m) => ({
        ...m,
        focus: answer.target,
        own: [
          ...m.own,
          {
            request: answer.request,
            target: answer.target,
            kind,
            intent: choice.kind === 'set' ? choice.intent : null,
            at: new Date(homeNow).toISOString(),
            hold: answer.hold,
            decision: answer.decision,
          },
        ],
      }));
      await readAgain().catch(() => {});
      if (!still()) return { ok: false };
      const light = now.targets.pages.flatMap((p) => p.page.targets).find((t) => t.target === answer.target);
      const name = light?.name ?? '';
      const what =
        choice.kind === 'set'
          ? choice.intent.action === 'power' && choice.intent.value
            ? w.activity.onRequested
            : w.activity.offRequested
          : choice.kind === 'resume'
            ? w.activity.resumed
            : w.act.extend;
      return { ok: true, announce: `${what}. ${name}` };
    },
    [memory, room, readAgain, reviewTimeLeft, w, o.locale],
  );

  const choose = useCallback(
    (
      reviewed: Extract<TargetReview, { status: 'review' }>,
      kind: RoomChoiceKind,
    ): Promise<RoomChoiceOutcome> => {
      const entry = reviews.current.get(reviewed);
      if (!entry) return Promise.resolve({ ok: false, notice: w.notice.nothingSent });
      entry.outcome ??= sendChoice(reviewed, kind, entry.still);
      return entry.outcome;
    },
    [sendChoice, w],
  );

  const sendNight = useCallback(async (): Promise<RoomNightOutcome> => {
    const app = hereRef.current.app;
    const { still } = sessionNow(hereRef);
    const said = (notice: string): RoomNightOutcome => (still() ? { ok: false, notice } : { ok: false });
    if (!app) return said(w.notice.lostNight);
    const request = newControlRequest();
    let output: LightsOffOutput;
    try {
      output = (await app.call('lights.off', { where: { room }, request })) as LightsOffOutput;
    } catch (e) {
      await readAgain().catch(() => {});
      const error = homeAppError(e);
      if (error?.code === 'paused') return said(w.notice.pausedNothing);
      if (error?.code === 'not_allowed') return said(w.notice.notAllowed);
      return said(w.notice.lostNight);
    }
    // Home took the press for the session that sent it. Answered after that one ended, it isn't this visit's press:
    // the room reads what Home reports now instead, and nothing is sent again.
    if (!still()) {
      await readAgain().catch(() => {});
      return { ok: false };
    }
    memory.update(room, (m) => ({ ...m, press: { request, at: output.at, output, reads: [] } }));
    try {
      await readResultsInto(qc, app, memory, room, 'fetch');
    } catch {
      // The results are read again on Check again or when Home says they changed.
    }
    await readAgain().catch(() => {});
    return still() ? { ok: true } : { ok: false };
  }, [memory, room, qc, readAgain, w]);

  const goodNight = useCallback((): Promise<RoomNightOutcome> => {
    if (nightOnItsWay.current) return nightOnItsWay.current;
    const outcome = sendNight().finally(() => {
      nightOnItsWay.current = null;
    });
    nightOnItsWay.current = outcome;
    return outcome;
  }, [sendNight]);

  /** Reads the room (and this visit's results) again. Never sends anything. */
  const checkAgain = useCallback(async (): Promise<RoomCheckOutcome> => {
    const app = hereRef.current.app;
    const { still } = sessionNow(hereRef);
    const before = JSON.stringify([
      qc.getQueryData<RoomTargets>(targetsKey(room))?.pages.map((p) => p.page.targets),
      memory.room(room).press?.reads.at(-1)?.results,
    ]);
    if (app) await readResultsInto(qc, app, memory, room, 'refetch').catch(() => {});
    // Results come from the press; the room's own reads say what each light reads now.
    await readAgain().catch(() => {});
    const after = JSON.stringify([
      qc.getQueryData<RoomTargets>(targetsKey(room))?.pages.map((p) => p.page.targets),
      memory.room(room).press?.reads.at(-1)?.results,
    ]);
    if (!still()) return { changed: false };
    return { changed: before !== after, announce: before !== after ? '' : w.notice.noNewReading };
  }, [qc, memory, room, readAgain, w]);

  /** The session the room is in now: true while it lasts. */
  const session = useCallback(() => sessionNow(hereRef).still, []);

  return {
    targets,
    input,
    view,
    memory: remembered,
    focus,
    review,
    reviewTimeLeft,
    choose,
    goodNight,
    checkAgain,
    retry: readAgain,
    session,
  };
}

type RoomState<T> = { value: T; still: () => boolean } | null;

/** Notices and sheets disappear on the first render after a reconnect, even for the same person. */
export function useRoomSessionState<T extends string | object = string>(
  pilot: Pick<ReturnType<typeof useRoomPilot>, 'session'>,
): readonly [T | null, (next: T | null | ((shown: T | null) => T | null)) => void] {
  const { session } = pilot;
  const [item, setItem] = useState<RoomState<T>>(null);
  const update = useCallback(
    (next: T | null | ((shown: T | null) => T | null)) => {
      const still = session();
      setItem((prev) => {
        const value = typeof next === 'function' ? next(prev?.still() ? prev.value : null) : next;
        return value === null ? null : { value, still };
      });
    },
    [session],
  );
  return [item?.still() ? item.value : null, update];
}

/**
 * Both room screens hide a stale review on this render, then close it. A send already under way
 * still gets its own answer. A different session never sees the previous person's question.
 */
export function useRoomReviewOpen(
  pilot: Pick<ReturnType<typeof useRoomPilot>, 'reviewTimeLeft'>,
  review: Extract<TargetReview, { status: 'review' }> | null,
  sending: boolean,
  dismiss: (changed: boolean) => void,
): boolean {
  const [, tick] = useState(0);
  const left = review && pilot.reviewTimeLeft(review);
  const open = left !== null && (sending || left > 0);
  useEffect(() => {
    if (!review) return;
    if (!open) {
      dismiss(left !== null);
      return;
    }
    if (sending || left === null) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.min(30_000, Math.ceil(left)));
    return () => clearTimeout(timer);
  }, [review, left, open, sending, dismiss]);
  return open;
}

function refusal(error: HomeError | null, w: ReturnType<typeof homeRoomWords>): string {
  switch (error?.code) {
    case 'paused':
      return w.notice.pausedNothing;
    case 'not_allowed':
      return w.notice.notAllowed;
    default:
      return w.notice.nothingSent;
  }
}
