/**
 * Pressing a scene with player steps in React (Home API 2.39, `docs/contracts/home-media.md` “Media in scenes”): the
 * question a press asks first when steps of the scene ask this person (Ask me), shared by every scene button (a room's
 * scenes, a dashboard's, a favourite and quick access). Works in React DOM and React Native; `mediaScene.ts` says it in
 * words.
 *
 * - A press asks only at 2.39 or later and only when the scene's row says steps ask (`asks`). The row is the one the
 *   page shows, else the freshest in the Home box's cache, else read once for the press.
 * - Yes sends `confirm`: the digest of the steps the person was shown, for that press only. Without these steps presses
 *   without `confirm`, so those steps refuse and the rest goes on. Cancel sends nothing.
 * - When the steps change while the question is open (the scenes were read again with another digest), Yes shows them
 *   again instead of saying yes to steps the person never saw.
 * - Another Home box, another person or role, another route or a closed session drops the question and its yes: nothing
 *   is sent from it.
 * - A phone's home-screen widget never asks and never says yes (`homeScenePressPlan` with `widget`).
 */
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import type { SceneRow } from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { homeMediaScenesSpoken, homeScenePressPlan, type SceneMediaStep } from '../homeBox/mediaScene';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';

/** The players' cache key, as `useHomeMedia` keeps it: a press with player steps reads them again. */
const MEDIA_KEY = homeAppQueryKey('media', {});
const SCENES_KEY = [QUERY_ROOT, 'homeBox', { call: 'scenes' }] as const;

/** Every scene of a room, or every scene (`room` absent), page after page as `useHomeScenes` reads them. */
export async function readHomeScenePages(api: HomeAppApi, room?: string | null): Promise<SceneRow[]> {
  const out: SceneRow[] = [];
  let after: string | undefined;
  for (let page = 0; page < 2; page++) {
    const list = await api.call('scenes', {
      ...(room ? { room } : {}),
      ...(after ? { after } : {}),
      limit: 100,
    });
    out.push(...(list.scenes as SceneRow[]));
    if (!list.next) break;
    after = list.next;
  }
  return out;
}

/** The freshest row of a scene in the Home box's cache (any room's list or every scene's); null when none holds it. */
export function homeSceneRowCached(qc: QueryClient, scene: string): SceneRow | null {
  let best: { row: SceneRow; at: number } | null = null;
  for (const query of qc.getQueryCache().findAll({ queryKey: SCENES_KEY })) {
    const rows = query.state.data as readonly SceneRow[] | undefined;
    const row = Array.isArray(rows) ? rows.find((r) => r.scene === scene) : undefined;
    if (row && (!best || query.state.dataUpdatedAt > best.at)) best = { row, at: query.state.dataUpdatedAt };
  }
  return best?.row ?? null;
}

/** The scene's row for a press: the cache's, else every scene read once (and kept for the next press). */
async function sceneRowNow(api: HomeAppApi | null, qc: QueryClient, scene: string): Promise<SceneRow | null> {
  const cached = homeSceneRowCached(qc, scene);
  if (cached || !api) return cached;
  try {
    const rows = await qc.fetchQuery({
      queryKey: homeAppQueryKey('scenes', { room: '*' }),
      queryFn: () => readHomeScenePages(api),
    });
    return rows.find((r) => r.scene === scene) ?? null;
  } catch {
    // Unread: the press goes without a yes, so a step that asks refuses and says so.
    return null;
  }
}

/**
 * The players' names in the Home box's cache, else read once (the first page) for a press's line. A player Home
 * doesn't list stays unnamed.
 */
export async function homeMediaPlayerNamesNow(
  api: HomeAppApi | null,
  qc: QueryClient,
  players: readonly string[],
): Promise<Record<string, string>> {
  const named: Record<string, string> = {};
  const fromPages = (pages: readonly { players: readonly { player: string; name: string }[] }[]) => {
    for (const page of pages)
      for (const p of page.players) if (players.includes(p.player)) named[p.player] = p.name;
  };
  const cached = qc.getQueryData<{ pages: { players: { player: string; name: string }[] }[] }>(MEDIA_KEY);
  if (cached?.pages) fromPages(cached.pages);
  if (!api || players.every((p) => named[p])) return named;
  try {
    fromPages([await api.call('media', {})]);
  } catch {
    // Unnamed: the line says the operator's key.
  }
  return named;
}

/** After a press with player steps: the players read again, how they are now. Never a second press. */
export function homeScenePressRead(qc: QueryClient, output: { media?: unknown }) {
  if (output.media !== undefined) void qc.invalidateQueries({ queryKey: MEDIA_KEY });
}

/* Asking first --------------------------------------------------------------------------------------------------- */

export interface HomeScenePressOptions {
  /** The minor of Home API 2 agreed with the Home box; below 2.39, or unknown, a press never asks or says yes. */
  minor: number | null | undefined;
  /** The open Home box: another one drops an open question. */
  box?: string | null;
  /** Who is in which session now (person, role, route); a change drops an open question and its yes. */
  session?: string | null;
}

/** What a scene button presses: its id, its name for the question, and its row when the page has it. */
export interface HomeScenePressTarget {
  scene: string;
  name?: string;
  row?: Pick<SceneRow, 'scene' | 'name' | 'media'> | null;
}

/** An open question: the steps of the scene as the person sees them, the ones that ask marked by index. */
export interface HomeSceneAsk {
  /** The button that asked: a scene, a favourite's tile or a dashboard's key. */
  key: string;
  scene: string;
  name: string;
  digest: string;
  steps: readonly SceneMediaStep[];
  asks: readonly number[];
  /** The steps changed while the question was open, so they are shown again before a yes counts. */
  changed: boolean;
}

/** The person's answer: yes to every step, the scene without the steps that ask, or nothing at all. */
export type HomeSceneAnswer = 'yes' | 'without' | 'cancel';

/**
 * Sends the press: `confirm` is the digest shown, after a yes only; `steps` are the scene's player steps as the press
 * had them (to say each step's outcome), when known. Its promise settles when the press has answered.
 */
export type HomeSceneGo = (confirm: string | null, steps?: readonly SceneMediaStep[]) => void | Promise<void>;

interface Pending {
  ask: HomeSceneAsk;
  go: HomeSceneGo;
  where: string;
  still: (() => boolean) | null;
}

/**
 * The question before a press, shared by every scene button. `begin` presses at once (`go(null)`) unless steps ask the
 * person; then `ask` holds the question until `answer`. `go` runs at most once per press, with the digest shown only
 * after a yes. Both settle when the press they sent has answered.
 */
export function useHomeSceneAsk(api: HomeAppApi | null, o: HomeScenePressOptions) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<HomeSceneAsk | null>(null);
  const pending = useRef<Pending | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const minorRef = useRef(o.minor);
  minorRef.current = o.minor;
  const where = `${o.box ?? ''}|${o.session ?? ''}`;
  const whereRef = useRef(where);
  whereRef.current = where;
  const drop = useCallback(() => {
    pending.current = null;
    setAsk(null);
  }, []);
  // Another Home box or session: the question and its yes are gone, and nothing is sent from them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of where counts
  useEffect(() => drop(), [where, drop]);
  useEffect(
    () => () => {
      pending.current = null;
    },
    [],
  );

  const begin = useCallback(
    async (key: string, target: HomeScenePressTarget, go: HomeSceneGo) => {
      const minor = minorRef.current;
      if (!homeMediaScenesSpoken(minor)) {
        await go(null);
        return 'pressed' as const;
      }
      const from = whereRef.current;
      const row = target.row ?? (await sceneRowNow(apiRef.current, qc, target.scene));
      if (whereRef.current !== from) return 'dropped' as const;
      const plan = homeScenePressPlan(row, { minor });
      if (plan.kind === 'press') {
        await go(null, row?.media?.steps);
        return 'pressed' as const;
      }
      const next: HomeSceneAsk = {
        key,
        scene: target.scene,
        name: target.name ?? row?.name ?? '',
        digest: plan.digest,
        steps: plan.steps,
        asks: plan.asks,
        changed: false,
      };
      pending.current = { ask: next, go, where: from, still: apiRef.current?.reviewSession?.() ?? null };
      setAsk(next);
      return 'asking' as const;
    },
    [qc],
  );

  const answer = useCallback(
    async (a: HomeSceneAnswer): Promise<void> => {
      const p = pending.current;
      if (!p) return;
      if (a === 'cancel') return drop();
      // The session changed under the question (another person, role or route, or it closed): nothing goes.
      if (p.where !== whereRef.current || (p.still && !p.still())) return drop();
      if (a === 'without') {
        drop();
        return p.go(null, p.ask.steps);
      }
      const now = homeSceneRowCached(qc, p.ask.scene);
      const plan = now ? homeScenePressPlan(now, { minor: minorRef.current }) : null;
      if (plan?.kind === 'ask' && plan.digest !== p.ask.digest) {
        const shown: HomeSceneAsk = {
          ...p.ask,
          digest: plan.digest,
          steps: plan.steps,
          asks: plan.asks,
          changed: true,
        };
        pending.current = { ...p, ask: shown };
        setAsk(shown);
        return;
      }
      drop();
      // No step asks any more (or the scene was read without player steps): a plain press, which needs no yes.
      if (plan?.kind === 'press') return p.go(null, now?.media?.steps);
      return p.go(p.ask.digest, p.ask.steps);
    },
    [qc, drop],
  );

  return { ask, begin, answer };
}
