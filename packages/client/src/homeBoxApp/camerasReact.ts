/**
 * Cameras and doorbells in React (Home API 2.31, `docs/contracts/home-cameras.md`): the camera list a page at a time and
 * read again now and then while it shows (2.31 has no live message for it), a person's own snapshot, and the owner's
 * grants with giving and revoking access. Works in React DOM and React Native; `cameras.ts` turns it into words.
 *
 * A snapshot lives only in this hook's memory, for the page that took it: never in the query cache (which the start
 * snapshot may save), storage, a log or history. It goes when the person closes it, after
 * `HOME_CAMERA_PICTURE_SHOW_MS`, when another Home box opens, when the session changes or drops, and when the camera's
 * row no longer opens snapshots for them (their grant ended, was revoked or their role changed). One ask at a time, and
 * nothing is asked again by itself: Take another is a new ask within the person's budget.
 */
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CameraAccessOutput,
  CameraAccessRefusal,
  CameraAccessSetInput,
  CameraGrantRow,
  CameraRow,
  CameraSnapshotOutput,
  CameraSnapshotQuality,
  CameraSnapshotRefusal,
  CamerasOutput,
  HomeApiVersion,
  HomeRole,
  HomeRoute,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  type CameraSnapshotJoin,
  type CameraSnapshotSpoiled,
  cameraSnapshotAdd,
  cameraSnapshotAsk,
  cameraSnapshotFinish,
  cameraSnapshotStart,
  cameraSnapshotWhole,
  HOME_CAMERA_PICTURE_SHOW_MS,
  type HomeCamerasAccess,
  homeCameraKey,
  homeCamerasAccess,
} from './cameras';
import { homeAppQueryKey } from './reactBase';

export const HOME_CAMERAS_KEY = homeAppQueryKey('cameras', {});
export const HOME_CAMERA_ACCESS_KEY = homeAppQueryKey('cameras.access', {});
/** How often the list is read again while a page shows it and the session is open: what goes on now changes. */
export const HOME_CAMERAS_READ_EVERY_MS = 20_000;
/** 256 cameras at 64 a page, and 256 grants at 64 a page: more pages than that means Home changed under the list. */
const PAGES_MAX = 4;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return (
    !(error instanceof HomeBoxV2Error) && !(error instanceof HomeCameraAccessRefused) && failureCount < 1
  );
}

/** Errors that leave it unknown whether Home got the change. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/* The camera list ----------------------------------------------------------------------------------------------- */

export interface HomeCamerasOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

/**
 * The cameras as Home lists them to this person, every page in Home's order, with what they may do. While the session
 * is away the last read stays and nothing is asked; while it is open the list is read again every
 * `HOME_CAMERAS_READ_EVERY_MS`, so what goes on now and the person's own grants stay current.
 */
export function useHomeCameras(api: HomeAppApi | null, o: HomeCamerasOptions) {
  const access: HomeCamerasAccess = homeCamerasAccess(o.version, o);
  const shown = access.view === 'shown';
  const read = api !== null && shown && o.connected && o.enabled !== false;
  const query = useInfiniteQuery({
    queryKey: HOME_CAMERAS_KEY,
    queryFn: async ({ pageParam }): Promise<CamerasOutput> => {
      if (!api) throw unreachable();
      return api.call('cameras', pageParam ? { after: pageParam } : {});
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryReadOnce,
    refetchInterval: read ? HOME_CAMERAS_READ_EVERY_MS : false,
  });
  const pages = query.data?.pages;
  const rows = useMemo((): readonly CameraRow[] | null => {
    if (!pages) return null;
    const seen = new Set<string>();
    const out: CameraRow[] = [];
    for (const page of pages)
      for (const row of page.cameras) {
        const key = homeCameraKey(row);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(row);
      }
    return out;
  }, [pages]);
  const [now, setNow] = useState(() => Date.now());
  // A new answer is told against the clock as it is now.
  useEffect(() => {
    if (query.dataUpdatedAt > 0) setNow(Date.now());
  }, [query.dataUpdatedAt]);
  return {
    access,
    /** Every camera read so far; null before the first page answered. */
    rows,
    /** The first read hasn't answered yet. */
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: rows === null ? query.error : null,
    reading: query.isFetching,
    hasMore: read && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    readAgain: () => {
      setNow(Date.now());
      void query.refetch();
    },
    now,
  };
}

/* A person's own snapshot --------------------------------------------------------------------------------------- */

/** A picture the person may look at now, joined and checked; only ever in memory. */
export interface HomeCameraPicture {
  key: string;
  source: string;
  camera: string;
  quality: CameraSnapshotQuality;
  /** When the camera took it, as Home said. */
  taken: string;
  /** The whole JPEG. */
  bytes: Uint8Array;
  /** When the app drops it (ms). */
  until: number;
}

export type HomeCameraSnapshotState =
  | { status: 'idle' }
  /** Asked: `done` of `count` pieces are in (`count` null until the first piece came). */
  | { status: 'taking'; key: string; done: number; count: number | null }
  | { status: 'shown'; key: string; picture: HomeCameraPicture }
  | { status: 'refused'; key: string; why: CameraSnapshotRefusal }
  | { status: 'spoiled'; key: string; why: CameraSnapshotSpoiled }
  | { status: 'failed'; key: string; error: unknown }
  /** A picture or an ask went: its time ran out, the person's access ended, or the session changed. */
  | { status: 'cleared'; key: string; why: 'expired' | 'revoked' | 'session' };

/** Refusals that say the person's grant no longer opens what the list says: it's read again at once. */
const GRANT_GONE: ReadonlySet<CameraSnapshotRefusal> = new Set([
  'no_grant',
  'expired',
  'role_changed',
  'unknown_camera',
]);

export interface HomeCameraSnapshotOptions {
  /** The open Home box: another one drops everything of this one's. */
  box: string;
  /**
   * Who is in which session now (person, role and route of the open session); null while none is open. A change or
   * none clears the picture: it was for that session alone.
   */
  session: string | null;
  /** The camera rows as last read; a picture whose camera no longer opens snapshots for the person goes. */
  rows: readonly CameraRow[] | null;
  /** How long a picture shows; `HOME_CAMERA_PICTURE_SHOW_MS` unless a test says otherwise. */
  showMs?: number;
  /** The SHA-256 the picture is checked with (a test may give its own). */
  digest?: (bytes: Uint8Array) => Promise<string>;
}

/**
 * The person's own snapshot of one camera at a time: `take` asks the first piece, then every further piece in order
 * while Home holds them, joins them and checks size and SHA-256 before anything shows. A refusal, a lost answer or a
 * spoiled picture says so and asks nothing again.
 */
export function useHomeCameraSnapshot(api: HomeAppApi | null, o: HomeCameraSnapshotOptions) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeCameraSnapshotState>({ status: 'idle' });
  /** Bumped by everything that ends an ask or a picture: an older ask's answers are dropped. */
  const gen = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const showMs = o.showMs ?? HOME_CAMERA_PICTURE_SHOW_MS;
  const digest = o.digest;

  const drop = useCallback((next: HomeCameraSnapshotState) => {
    gen.current += 1;
    setState(next);
  }, []);

  // Another Home box: nothing of this one's goes with it, and there's nothing to say about it there.
  const boxRef = useRef(o.box);
  useEffect(() => {
    if (boxRef.current === o.box) return;
    boxRef.current = o.box;
    drop({ status: 'idle' });
  }, [o.box, drop]);

  // The session changed or dropped: a picture or an ask of the one before goes.
  const sessionRef = useRef(o.session);
  useEffect(() => {
    if (sessionRef.current === o.session) return;
    sessionRef.current = o.session;
    const s = stateRef.current;
    if (s.status === 'shown' || s.status === 'taking')
      drop({ status: 'cleared', key: s.key, why: 'session' });
  }, [o.session, drop]);

  // The camera no longer opens snapshots for the person (as Home lists it now): the picture goes.
  useEffect(() => {
    const s = stateRef.current;
    if ((s.status !== 'shown' && s.status !== 'taking') || !o.rows) return;
    const row = o.rows.find((r) => homeCameraKey(r) === s.key);
    if (!row?.media.includes('snapshot')) drop({ status: 'cleared', key: s.key, why: 'revoked' });
  }, [o.rows, drop]);

  // Its time ran out.
  const until = state.status === 'shown' ? state.picture.until : null;
  useEffect(() => {
    if (until === null) return;
    const id = setTimeout(
      () => {
        const s = stateRef.current;
        if (s.status === 'shown') drop({ status: 'cleared', key: s.key, why: 'expired' });
      },
      Math.max(0, until - Date.now()),
    );
    return () => clearTimeout(id);
  }, [until, drop]);

  // Leaving the page drops the picture with the page: a late answer finds nothing to show it in.
  useEffect(
    () => () => {
      gen.current += 1;
    },
    [],
  );

  const take = useCallback(
    async (
      camera: { readonly source: string; readonly camera: string },
      quality: CameraSnapshotQuality,
    ): Promise<HomeCameraSnapshotState> => {
      if (!api || stateRef.current.status === 'taking') return stateRef.current;
      const key = homeCameraKey(camera);
      gen.current += 1;
      const mine = gen.current;
      const live = () => gen.current === mine;
      const end = (next: HomeCameraSnapshotState) => {
        if (live()) setState(next);
        return next;
      };
      setState({ status: 'taking', key, done: 0, count: null });
      const refused = (why: CameraSnapshotRefusal) => {
        if (GRANT_GONE.has(why) && live()) void qc.invalidateQueries({ queryKey: HOME_CAMERAS_KEY });
        return end({ status: 'refused', key, why });
      };
      try {
        const first: CameraSnapshotOutput = await api.call('cameras.snapshot', {
          action: 'take',
          source: camera.source,
          camera: camera.camera,
          quality,
        });
        if (!live()) return stateRef.current;
        if (first.status === 'refused') return refused(first.why);
        let join = cameraSnapshotStart(first, { ...camera, quality });
        if ('spoiled' in join) return end({ status: 'spoiled', key, why: join.spoiled });
        setState({ status: 'taking', key, done: 1, count: first.count });
        while (!cameraSnapshotWhole(join)) {
          const ask = cameraSnapshotAsk(join, Date.now());
          if (!ask) return end({ status: 'spoiled', key, why: 'held' });
          const piece: CameraSnapshotOutput = await api.call('cameras.snapshot', ask);
          if (!live()) return stateRef.current;
          if (piece.status === 'refused') return refused(piece.why);
          const next: CameraSnapshotJoin | { spoiled: CameraSnapshotSpoiled } = cameraSnapshotAdd(
            join,
            piece,
          );
          if ('spoiled' in next) return end({ status: 'spoiled', key, why: next.spoiled });
          join = next;
          setState({ status: 'taking', key, done: join.parts.length, count: first.count });
        }
        const whole = await cameraSnapshotFinish(join, digest);
        if (!live()) return stateRef.current;
        if ('spoiled' in whole) return end({ status: 'spoiled', key, why: whole.spoiled });
        return end({
          status: 'shown',
          key,
          picture: {
            key,
            source: camera.source,
            camera: camera.camera,
            quality,
            taken: first.taken,
            bytes: whole.bytes,
            until: Date.now() + showMs,
          },
        });
      } catch (error) {
        if (!live()) return stateRef.current;
        return end({ status: 'failed', key, error });
      }
    },
    [api, qc, showMs, digest],
  );

  return {
    state,
    take,
    /** Closes the picture or what was said about it; an ask on its way is dropped. */
    close: useCallback(() => drop({ status: 'idle' }), [drop]),
    taking: state.status === 'taking',
  };
}

/* The owner's grants -------------------------------------------------------------------------------------------- */

/** Home refused the owner's read or change: nothing changed, and `revision` is the grants' now. */
export class HomeCameraAccessRefused extends Error {
  readonly why: CameraAccessRefusal;
  readonly revision: number;
  constructor(why: CameraAccessRefusal, revision: number) {
    super(`Home box camera access: ${why}`);
    this.name = 'HomeCameraAccessRefused';
    this.why = why;
    this.revision = revision;
  }
}

type GrantsPage = Extract<CameraAccessOutput, { status: 'grants' }>;

/**
 * Every grant, a page at a time (the owner's, on the home network or the box's own Link). When pages name different
 * revisions the grants changed under the list: it's read from the start again, at most a few times in a row.
 */
export function useHomeCameraAccess(api: HomeAppApi | null, enabled: boolean) {
  const qc = useQueryClient();
  const read = api !== null && enabled;
  const query = useInfiniteQuery({
    queryKey: HOME_CAMERA_ACCESS_KEY,
    queryFn: async ({ pageParam }): Promise<GrantsPage> => {
      if (!api) throw unreachable();
      const out = await api.call('cameras.access', pageParam ? { after: pageParam } : {});
      if (out.status === 'refused') throw new HomeCameraAccessRefused(out.why, out.revision);
      return out;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) => (pages.length < PAGES_MAX ? last.next : null),
    enabled: read,
    retry: retryReadOnce,
  });
  const pages = query.data?.pages ?? null;
  const first = pages?.[0]?.revision ?? null;
  const mixed = !!pages && pages.some((p) => p.revision !== first);
  const restarts = useRef(0);
  useEffect(() => {
    if (!mixed || query.isFetching) {
      if (!mixed) restarts.current = 0;
      return;
    }
    if (restarts.current >= 3) return;
    restarts.current += 1;
    void qc.resetQueries({ queryKey: HOME_CAMERA_ACCESS_KEY, exact: true });
  }, [mixed, query.isFetching, qc]);
  const grants = useMemo((): readonly CameraGrantRow[] | null => {
    if (!pages) return null;
    const seen = new Set<string>();
    return pages.flatMap((p) => p.grants).filter((g) => !seen.has(g.grant) && !!seen.add(g.grant));
  }, [pages]);
  return {
    grants,
    /** The revision the whole list was read at; null before it, or while pages disagree. */
    revision: mixed ? null : first,
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    error: grants === null ? query.error : null,
    hasMore: read && query.hasNextPage,
    readingMore: query.isFetchingNextPage,
    more: () => {
      if (read && query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    readAgain: () => void query.refetch(),
  };
}

export type HomeCameraAccessChange =
  | { status: 'idle' }
  | { status: 'sending'; kind: 'give' | 'revoke'; grant: string | null }
  | { status: 'given'; grant: CameraGrantRow }
  | { status: 'revoked'; grant: CameraGrantRow }
  /** Nothing changed; the grants are read again. */
  | { status: 'refused'; why: CameraAccessRefusal }
  /** No answer came: unknown whether it changed. The grants are read again; nothing is sent again by itself. */
  | { status: 'lost' }
  /** Home answered with an error: nothing changed. */
  | { status: 'failed'; error: unknown };

/**
 * The owner's changes to camera access, one at a time, each at the revision the owner saw: give a person access to one
 * camera for some days (replacing theirs for that camera), or revoke a grant. Every outcome reads the grants and the
 * cameras again (the owner may have given themselves access). Switching Home box forgets what was said.
 */
export function useHomeCameraAccessChange(api: HomeAppApi | null, box: string) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeCameraAccessChange>({ status: 'idle' });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    setState({ status: 'idle' });
  }, [box]);
  const readAgain = useCallback(() => {
    void qc.invalidateQueries({ queryKey: HOME_CAMERA_ACCESS_KEY });
    void qc.invalidateQueries({ queryKey: HOME_CAMERAS_KEY });
  }, [qc]);

  const send = useCallback(
    async (
      kind: 'give' | 'revoke',
      grant: string | null,
      ask: () => Promise<HomeCameraAccessChange>,
    ): Promise<HomeCameraAccessChange> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const from = box;
      inFlight.current = true;
      setState({ status: 'sending', kind, grant });
      let next: HomeCameraAccessChange;
      try {
        next = await ask();
      } catch (error) {
        next = answerLost(error) ? { status: 'lost' } : { status: 'failed', error };
      } finally {
        inFlight.current = false;
      }
      if (boxRef.current !== from) return { status: 'idle' };
      readAgain();
      setState(next);
      return next;
    },
    [api, box, readAgain],
  );

  const give = useCallback(
    (input: CameraAccessSetInput) =>
      send('give', null, async () => {
        const out = await (api as HomeAppApi).call('cameras.access.set', input);
        return out.status === 'granted'
          ? { status: 'given', grant: out.grant }
          : { status: 'refused', why: out.why };
      }),
    [api, send],
  );

  const revoke = useCallback(
    (grant: CameraGrantRow, revision: number) =>
      send('revoke', grant.grant, async () => {
        const out = await (api as HomeAppApi).call('cameras.access.revoke', {
          revision,
          grant: grant.grant,
        });
        return out.status === 'revoked' ? { status: 'revoked', grant } : { status: 'refused', why: out.why };
      }),
    [api, send],
  );

  return {
    state,
    give,
    revoke,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
    sending: state.status === 'sending',
  };
}
