/**
 * Quick everyday access in React (Home API 2.8; docs/decisions/home.md): the person's favourites, saving their order,
 * one tap on a tile, and “All lights off”. A tile shows what the device reports: the answer to a tap and the Home box's
 * live values go into the favourites' read, never what was asked. A tap is sent once and never again by itself, also
 * when its answer was lost. Works in React DOM and React Native. From 2.40 a scene's tile whose player steps ask the
 * person asks first, as every scene button does (`mediaScenesReact.ts`). From 2.46 a tile's value Home's engine held may
 * open Home's review (`heldReviewReact.ts`); a scene and “All lights off” never do.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Reading } from '@whombat/home-api';
import type {
  FavouriteRef,
  FavouritesOutput,
  HomeCallOutput,
  HomeError,
  LightsOffOutput,
  LightsWhere,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { homeSceneApplyInput, homeSceneMediaMissed, type SceneMediaStep } from '../homeBox/mediaScene';
import {
  type HomeTileNotice,
  type HomeTileWatch,
  homeTileAnswer,
  homeWriteBegins,
  useHomeTileNotice,
} from '../homeBox/react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { clientTree } from '../i18n/tree';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HomeSceneAnswer,
  type HomeScenePressOptions,
  homeMediaPlayerNamesNow,
  homeScenePressRead,
  useHomeSceneAsk,
} from './mediaScenesReact';
import { type FavouriteAction, type FavouriteTileView, homeQuickWords } from './quickAccess';
import { patchFavouriteReadings } from './quickAccessCache';
import { homeAppQueryKey } from './reactBase';

/** Reads the favourites again after a tap whose answer was lost: what Home has decides what the tiles show. */
function readFavouritesAgain(qc: ReturnType<typeof useQueryClient>): void {
  void qc.invalidateQueries({ queryKey: homeAppQueryKey('favourites') }).catch(() => {});
}

type SceneApplyOutput = HomeCallOutput<'scenes.apply'>;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** The person's own favourites, resolved: names, rooms, what each reads now and how it is set. */
export function useHomeFavourites(api: HomeAppApi | null, enabled = true) {
  return useQuery<FavouritesOutput>({
    queryKey: homeAppQueryKey('favourites'),
    queryFn: async () => {
      if (!api) throw unreachable();
      return (await api.call('favourites', {})) as FavouritesOutput;
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** Saving the person's list (added, removed, moved): the Home box's answer is what the tiles show next. */
export function useHomeFavouritesSave(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<FavouritesOutput, unknown, readonly FavouriteRef[]>({
    mutationFn: async (items) => {
      if (!api) throw unreachable();
      return (await api.call('favourites.set', { items: [...items] })) as FavouritesOutput;
    },
    onSuccess: (out) => {
      qc.setQueryData(homeAppQueryKey('favourites'), out);
    },
  });
}

/** How a tap on a tile is going: sending, a scene just applied, or why it did nothing. */
export type HomeFavouritePress =
  | HomeTileNotice
  | { key: string; state: 'sending' }
  | { key: string; state: 'applied' }
  /**
   * From 2.40: a scene whose player steps didn't all go. It stays until the next tap: `homeSceneLine` says it with the
   * players' `names`, `homeSceneMediaOutcomes` each step with `steps`.
   */
  | {
      key: string;
      state: 'partly';
      output: SceneApplyOutput;
      steps?: readonly SceneMediaStep[];
      names: Readonly<Record<string, string>>;
    }
  | { key: string; state: 'paused' }
  | { key: string; state: 'failed'; error: HomeError | null };

/** The same status and warning on a favourite, whether on Home, a wall screen or a dashboard. */
export function homeFavouriteStatus(
  press: HomeFavouritePress | null,
  locale: string | null | undefined,
  reading: string,
  partly?: string | null,
) {
  const w = homeQuickWords(locale).favourites;
  switch (press?.state) {
    case 'sending':
      return { text: w.sending, warn: false };
    case 'applied':
      return { text: w.applied, warn: false };
    case 'partly':
      return { text: partly ?? reading, warn: true };
    case 'paused':
      return { text: w.paused, warn: true };
    case 'failed':
      return { text: w.failed, warn: true };
    case 'not_confirmed':
      return { text: clientTree(locale, HOME_BOX_WORDS).control.notConfirmed, warn: true };
    default:
      return { text: reading, warn: false };
  }
}

/** How long “Applied” stays on a scene's tile. */
const APPLIED_MS = 2500;

/**
 * One tap on a favourite: a light, switch or blind is set with its own request id, a scene is applied. Each is sent once
 * and never again by itself: a lost answer reads the favourites again and says it didn't go, and the person decides.
 * Only the newest tap says how it went. Opening a device is the screen's. From 2.40 (`options.minor`) a scene whose
 * player steps ask the person opens `ask` first; `answer` sends it with their yes, without those steps, or not at all.
 * Without `options` a tap never asks and never says yes, as below 2.40. From 2.46 a light, switch or blind Home's engine
 * held is offered to Home's review, and the tile says nothing more; a scene never asks for one.
 */
export function useHomeFavouriteAct(api: HomeAppApi | null, options?: HomeScenePressOptions) {
  const qc = useQueryClient();
  const [press, setPress] = useState<HomeFavouritePress | HomeTileWatch | null>(null);
  const notice = useHomeTileNotice(press?.state === 'watching' ? press : null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const minorRef = useRef(options?.minor);
  minorRef.current = options?.minor;
  const asking = useHomeSceneAsk(api, options ?? { minor: null });
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runs = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const send = useCallback(
    async (
      key: string,
      action: Exclude<FavouriteAction, { kind: 'open' }>,
      confirm: string | null,
      steps?: readonly SceneMediaStep[],
    ) => {
      const current = apiRef.current;
      const mine = ++runs.current;
      // Only the newest tap says how it went: an older tap's late answer never covers it.
      const newest = () => mounted.current && runs.current === mine;
      if (timer.current) clearTimeout(timer.current);
      setPress({ key, state: 'sending' });
      const request = newControlRequest();
      // A value's id is its device and its own word.
      const write =
        action.kind === 'control' && current
          ? homeWriteBegins(qc, current, {
              value: `${action.device}.${action.control}`,
              request,
              set: action.value,
            })
          : null;
      try {
        if (!current) throw unreachable();
        let out: unknown;
        try {
          out =
            action.kind === 'scene'
              ? await current.call(
                  'scenes.apply',
                  homeSceneApplyInput(action.scene, request, confirm, minorRef.current),
                )
              : await current.call('control', {
                  device: action.device,
                  control: action.control,
                  value: action.value,
                  request,
                });
        } catch (e) {
          if (write?.session && !write.session()) {
            if (newest()) setPress(null);
            return;
          }
          if (write && homeTileAnswer(qc, homeAppError(e), write, true)) {
            if (newest()) setPress({ key, state: 'watching', writes: [write] });
            return;
          }
          throw e;
        }
        if (action.kind === 'control') {
          const answer = out as { value: string; reading: Reading | null };
          if ((!write?.session || write.session()) && answer.reading)
            patchFavouriteReadings(qc, [{ value: answer.value, reading: answer.reading }]);
          if (newest()) setPress(null);
          return;
        }
        const output = out as SceneApplyOutput;
        homeScenePressRead(qc, output);
        const missed = homeSceneMediaMissed(output.media);
        if (missed.notDone.length || missed.unsure.length) {
          // Some player steps didn't go: the tile says which until the next tap, never “Applied”.
          const names = await homeMediaPlayerNamesNow(current, qc, [...missed.notDone, ...missed.unsure]);
          if (newest()) setPress({ key, state: 'partly', output, names, ...(steps ? { steps } : {}) });
          return;
        }
        if (!newest()) return;
        setPress({ key, state: 'applied' });
        timer.current = setTimeout(() => {
          if (mounted.current) setPress((p) => (p?.key === key && p.state === 'applied' ? null : p));
        }, APPLIED_MS);
      } catch (e) {
        const error = homeAppError(e);
        // The answer was lost, or the Home box didn't answer: Home may have it or not, so it is never sent again by
        // itself. The tiles read what Home has, and the tap says it didn't go.
        if (!error || error.code === 'unreachable') readFavouritesAgain(qc);
        if (!newest()) return;
        if (error?.code === 'paused') setPress({ key, state: 'paused' });
        else setPress({ key, state: 'failed', error });
      }
    },
    [qc],
  );

  const begin = asking.begin;
  const act = useCallback(
    async (tile: Pick<FavouriteTileView, 'key' | 'action'> & { name?: string }) => {
      const action: FavouriteAction = tile.action;
      if (action.kind === 'open') return;
      if (action.kind === 'control') return send(tile.key, action, null);
      await begin(
        tile.key,
        { scene: action.scene, ...(tile.name ? { name: tile.name } : {}) },
        (confirm, steps) => send(tile.key, action, confirm, steps),
      );
    },
    [begin, send],
  );
  const clear = useCallback(() => setPress(null), []);
  return {
    press: press?.state === 'watching' ? notice : press,
    act,
    clear,
    /** From 2.40: the question open before a scene's tap; null while none is. */
    ask: asking.ask,
    /** From 2.40: the person's answer to `ask`. */
    answer: asking.answer as (a: HomeSceneAnswer) => Promise<void>,
  };
}

/** Where “All lights off” acts, as one key: `home`, `floor:<id>`, `room:<id>`. */
export function lightsWhereKey(where: LightsWhere): string {
  return 'home' in where ? 'home' : 'floor' in where ? `floor:${where.floor}` : `room:${where.room}`;
}

export type HomeLightsOffState =
  | { key: string; state: 'sending' }
  | { key: string; state: 'done'; output: LightsOffOutput }
  | { key: string; state: 'failed'; error: HomeError | null };

/**
 * “All lights off” for the home, a floor or a room, with one request id per press; the newest press is kept. A press is
 * sent once and never again by itself, also when its answer was lost; the lights Home's engine held are left as they
 * are (`lights.results` says `held`), never offered for review.
 */
export function useHomeLightsOff(api: HomeAppApi | null) {
  const [last, setLast] = useState<HomeLightsOffState | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const mounted = useRef(true);
  const runs = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback(async (where: LightsWhere) => {
    const key = lightsWhereKey(where);
    const current = apiRef.current;
    const mine = ++runs.current;
    const newest = () => mounted.current && runs.current === mine;
    setLast({ key, state: 'sending' });
    const request = newControlRequest();
    try {
      if (!current) throw unreachable();
      const output = (await current.call('lights.off', { where, request })) as LightsOffOutput;
      if (newest()) setLast({ key, state: 'done', output });
    } catch (e) {
      if (newest()) setLast({ key, state: 'failed', error: homeAppError(e) });
    }
  }, []);
  const clear = useCallback(() => setLast(null), []);
  return { last, run, clear };
}

/** The home mode, when the Home box speaks it (2.8); read only here, set on its own page. */
export function useHomeModeRead(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('mode'),
    queryFn: async () => {
      if (!api) throw unreachable();
      return api.call('mode', {});
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}
