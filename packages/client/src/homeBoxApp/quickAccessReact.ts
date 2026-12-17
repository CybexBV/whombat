/**
 * Quick everyday access in React (Home API 2.8; docs/decisions/home.md): the person's favourites, saving their order,
 * one tap on a tile, and “All lights off”. A tile shows what the device reports: the answer to a tap and the Home box's
 * live values go into the favourites' read, never what was asked. Works in React DOM and React Native. From 2.40 a
 * scene's tile whose player steps ask the person asks first, as every scene button does (`mediaScenesReact.ts`).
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
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HomeSceneAnswer,
  type HomeScenePressOptions,
  homeMediaPlayerNamesNow,
  homeScenePressRead,
  useHomeSceneAsk,
} from './mediaScenesReact';
import type { FavouriteAction, FavouriteTileView } from './quickAccess';
import { patchFavouriteReadings } from './quickAccessCache';
import { homeAppQueryKey } from './reactBase';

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

/** How long “Applied” stays on a scene's tile. */
const APPLIED_MS = 2500;

/**
 * One tap on a favourite: a light, switch or blind is set with its own request id (sent once more with the same id when
 * the answer was lost on the way), a scene is applied. Opening a device is the screen's. From 2.40 (`options.minor`) a
 * scene whose player steps ask the person opens `ask` first; `answer` sends it with their yes, without those steps, or
 * not at all. Without `options` a tap never asks and never says yes, as below 2.40.
 */
export function useHomeFavouriteAct(api: HomeAppApi | null, options?: HomeScenePressOptions) {
  const qc = useQueryClient();
  const [press, setPress] = useState<HomeFavouritePress | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const minorRef = useRef(options?.minor);
  minorRef.current = options?.minor;
  const asking = useHomeSceneAsk(api, options ?? { minor: null });
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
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
      if (timer.current) clearTimeout(timer.current);
      setPress({ key, state: 'sending' });
      const request = newControlRequest();
      const once = async () => {
        if (!current) throw unreachable();
        if (action.kind === 'scene')
          return current.call(
            'scenes.apply',
            homeSceneApplyInput(action.scene, request, confirm, minorRef.current),
          );
        return current.call('control', {
          device: action.device,
          control: action.control,
          value: action.value,
          request,
        });
      };
      try {
        let out: unknown;
        try {
          out = await once();
        } catch (e) {
          if (homeAppError(e) && homeAppError(e)?.code !== 'unreachable') throw e;
          out = await once();
        }
        if (action.kind === 'control') {
          const answer = out as { value: string; reading: Reading | null };
          if (answer.reading) patchFavouriteReadings(qc, [{ value: answer.value, reading: answer.reading }]);
          if (mounted.current) setPress(null);
          return;
        }
        const output = out as SceneApplyOutput;
        homeScenePressRead(qc, output);
        const missed = homeSceneMediaMissed(output.media);
        if (missed.notDone.length || missed.unsure.length) {
          // Some player steps didn't go: the tile says which until the next tap, never “Applied”.
          const names = await homeMediaPlayerNamesNow(current, qc, [...missed.notDone, ...missed.unsure]);
          if (mounted.current) setPress({ key, state: 'partly', output, names, ...(steps ? { steps } : {}) });
          return;
        }
        if (!mounted.current) return;
        setPress({ key, state: 'applied' });
        timer.current = setTimeout(() => {
          if (mounted.current) setPress((p) => (p?.key === key && p.state === 'applied' ? null : p));
        }, APPLIED_MS);
      } catch (e) {
        const error = homeAppError(e);
        if (!mounted.current) return;
        if (error?.code === 'paused') setPress({ key, state: 'paused' });
        else if (error?.code === 'not_confirmed') setPress(null);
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
    press,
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

/** “All lights off” for the home, a floor or a room, with one request id per press; the last press is kept. */
export function useHomeLightsOff(api: HomeAppApi | null) {
  const [last, setLast] = useState<HomeLightsOffState | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback(async (where: LightsWhere) => {
    const key = lightsWhereKey(where);
    const current = apiRef.current;
    setLast({ key, state: 'sending' });
    const request = newControlRequest();
    const send = async () => {
      if (!current) throw unreachable();
      return (await current.call('lights.off', { where, request })) as LightsOffOutput;
    };
    try {
      let output: LightsOffOutput;
      try {
        output = await send();
      } catch (e) {
        if (homeAppError(e) && homeAppError(e)?.code !== 'unreachable') throw e;
        output = await send();
      }
      if (mounted.current) setLast({ key, state: 'done', output });
    } catch (e) {
      if (mounted.current) setLast({ key, state: 'failed', error: homeAppError(e) });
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
