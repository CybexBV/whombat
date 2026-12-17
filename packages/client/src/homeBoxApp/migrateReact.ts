/**
 * The move from Home Assistant in React (Home API 2.4; docs/decisions/home.md): where it stands on the Home box, each
 * step of it, Bring in's guesses and placing a device, the Home box's own Home Assistant connection, and the Home
 * Assistants the person's own Whombats reach. Picking one is three calls in a row: the Whombat mints a token in that
 * Home Assistant (`ha.handOver`), the app gives it to the Home box as it is (`homeAssistant.set`) and keeps nothing of
 * it, and the Home box notes which one it moves from (`migration.set`). Without a Whombat the person gives the Home box
 * an address and a token themselves, the same `homeAssistant.set`. The Home box's live `changed` (`migration`) keeps
 * these current (`live.ts`).
 */
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HaCandidates,
  HomeCallInput,
  HomeCallName,
  HomeCallOutput,
  Migration,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useState } from 'react';
import { HomeBoxV2Error, type WhombatHomeApi } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import type { HomeClearImport } from './clearImport';
import { type HomeMigrateVia, type HomeMigrateWhombatAnswer, homeMigrateMayChangeHa } from './migrate';
import { homeAppQueryKey } from './reactBase';

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** What the move changes beside itself: the card on Home, the pause, the rules it switches, the guesses. */
const MOVE_READS: readonly string[] = [
  'migration',
  'overview',
  'pause',
  'rules',
  'rule',
  'import.review',
  'homeAssistant',
  'settings',
];

function readAgain(qc: ReturnType<typeof useQueryClient>, calls: readonly string[]): void {
  for (const call of calls) void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
}

function useMoveRead<N extends HomeCallName>(
  api: HomeAppApi | null,
  call: N,
  input: HomeCallInput<N>,
  enabled: boolean,
) {
  return useQuery({
    queryKey: homeAppQueryKey(call, input as Record<string, unknown>),
    queryFn: () => {
      if (!api) throw unreachable();
      return api.call(call, input);
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** Where the move stands (owners and admins). */
export function useHomeMigration(api: HomeAppApi | null, enabled = true) {
  return useMoveRead(api, 'migration', {}, enabled);
}

/** The Home box's own Home Assistant connection, as an admin sees it: its address and how it last answered. */
export function useHomeAssistantConnection(api: HomeAppApi | null, enabled = true) {
  return useMoveRead(api, 'homeAssistant', {}, enabled);
}

/** Bring in's guesses and merges, guesses first, the first hundred (a home has a handful). */
export function useHomeImportReview(api: HomeAppApi | null, enabled = true) {
  return useMoveRead(api, 'import.review', { limit: 100 }, enabled);
}

/** One step of the move; the Home box's answer is the move as it stands now. */
export function useHomeMigrationSet(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<Migration, unknown, HomeCallInput<'migration.set'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('migration.set', input);
    },
    onSuccess: (migration) => {
      qc.setQueryData(homeAppQueryKey('migration'), migration);
      readAgain(
        qc,
        MOVE_READS.filter((c) => c !== 'migration'),
      );
    },
  });
}

/** Answering a guess: Right, or for two rooms made one, Keep as one or Keep apart. */
export function useHomeReviewCheck(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'import.review.check'>, unknown, HomeCallInput<'import.review.check'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('import.review.check', input);
    },
    onSuccess: () => readAgain(qc, ['import.review', 'migration', 'overview']),
  });
}

/** Putting a device in a room (Change on a guess, which it checks at the same time). */
export function useHomeDevicePlace(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'devices.place'>, unknown, HomeCallInput<'devices.place'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('devices.place', input);
    },
    onSuccess: () => readAgain(qc, ['import.review', 'migration', 'overview', 'devices', 'device', 'room']),
  });
}

/** Why connecting the Home box to Home Assistant didn't work. */
export class HomeAssistantConnectError extends Error {
  readonly problem: 'unreachable' | 'refused' | 'not_admin' | 'failed';
  override readonly cause: unknown;
  constructor(problem: 'unreachable' | 'refused' | 'not_admin' | 'failed', cause?: unknown) {
    super(`Home Assistant connect: ${problem}`);
    this.name = 'HomeAssistantConnectError';
    this.problem = problem;
    this.cause = cause;
  }
}

/**
 * Connect the Home box directly to Home Assistant with its address and an administrator's long-lived access token,
 * then record it in `migration.set` and advance to Bring in when still in the wizard.
 */
export function useHomeAssistantConnect(api: HomeAppApi | null, home: string) {
  const qc = useQueryClient();
  return useMutation<Migration, unknown, { url: string; token: string }>({
    mutationFn: async ({ url, token }) => {
      if (!api) throw unreachable();
      let set: HomeCallOutput<'homeAssistant.set'>;
      try {
        set = await api.call('homeAssistant.set', { connection: { url, token } });
      } catch (error) {
        throw new HomeAssistantConnectError('failed', error);
      }
      const state = set.connection?.state;
      if (state !== 'ok') {
        throw new HomeAssistantConnectError(
          state === 'unreachable' || state === 'refused' || state === 'not_admin' ? state : 'failed',
        );
      }
      qc.setQueryData(homeAppQueryKey('homeAssistant'), set);
      const moved = await api.call('migration.set', {
        do: 'home_assistant',
        through: home.trim() || 'Home',
        ha: null,
      });
      if (moved.state !== 'not_started' && moved.state !== 'setting_up') return moved;
      return api.call('migration.set', { do: 'step', step: 'bring_in' });
    },
    onSuccess: (migration) => {
      qc.setQueryData(homeAppQueryKey('migration'), migration);
      readAgain(qc, ['overview', 'homeAssistant', 'settings']);
    },
  });
}

/** A Whombat of the person's that answers the move's own calls (`haHandOverWhombats`). */
export interface HomeMigrateWhombat {
  device: string;
  name: string;
  api: WhombatHomeApi;
  /** Home Assistant's folder as a zip, for a Whombat that reads it over its own SSH key (session minor 138). */
  folder?: (connection: string, signal?: AbortSignal) => Promise<Uint8Array>;
}

const candidatesKey = (device: string) =>
  [QUERY_ROOT, 'homeBox', { call: 'ha.candidates' }, { device }] as const;

/**
 * The Home Assistants each of the person's Whombats reaches, each tested live as it is asked. `again` asks every one
 * again (Test again); a Whombat that couldn't answer counts as reaching none.
 */
export function useHomeHaCandidates(whombats: readonly HomeMigrateWhombat[], enabled = true) {
  const qc = useQueryClient();
  const results = useQueries({
    queries: whombats.map((w) => ({
      queryKey: candidatesKey(w.device),
      queryFn: (): Promise<HaCandidates> => w.api.call('ha.candidates', {}) as Promise<HaCandidates>,
      enabled,
      retry: retryReadOnce,
      staleTime: 60_000,
    })),
  });
  const answers: HomeMigrateWhombatAnswer[] = whombats.map((w, i) => {
    const r = results[i];
    return {
      device: w.device,
      name: w.name,
      answer: (r?.data as HaCandidates | undefined) ?? null,
      testing: !!r && (r.isPending || r.isFetching) && enabled,
    };
  });
  const again = useCallback(() => {
    for (const w of whombats) void qc.invalidateQueries({ queryKey: candidatesKey(w.device) });
  }, [qc, whombats]);
  return { answers, again, testing: answers.some((a) => a.testing) };
}

/** Why handing a Home Assistant over didn't work: the Whombat made no token, or the Home box couldn't use it. */
export class HomeHandOverError extends Error {
  readonly step: 'hand_over' | 'set';
  override readonly cause: unknown;
  constructor(step: 'hand_over' | 'set', cause: unknown) {
    super(`Hand over: ${step}`);
    this.name = 'HomeHandOverError';
    this.step = step;
    this.cause = cause;
  }
}

/**
 * Continue on the first step with a Home Assistant one of the person's Whombats reaches: that Whombat mints a token
 * for this Home box named after `home`, the app gives it to the Home box and forgets it, and the Home box notes which
 * one it moves from and goes on to Bring in.
 */
export function useHomeHandOver(
  api: HomeAppApi | null,
  box: string,
  home: string,
  whombats: readonly HomeMigrateWhombat[],
) {
  const qc = useQueryClient();
  return useMutation<Migration, unknown, { via: HomeMigrateVia; ha: string | null }>({
    mutationFn: async ({ via, ha }) => {
      if (!api) throw unreachable();
      const whombat = whombats.find((w) => w.device === via.device);
      if (!whombat) throw new HomeHandOverError('hand_over', null);
      let handed: HomeCallOutput<'ha.handOver'>;
      try {
        handed = await whombat.api.call('ha.handOver', {
          connection: via.connection,
          box,
          ...(home.trim() ? { home: home.trim().slice(0, 80) } : {}),
        } as HomeCallInput<'ha.handOver'>);
      } catch (error) {
        throw new HomeHandOverError('hand_over', error);
      }
      let set: HomeCallOutput<'homeAssistant.set'>;
      try {
        set = await api.call('homeAssistant.set', { connection: handed.connection });
      } catch (error) {
        throw new HomeHandOverError('set', error);
      }
      if (set.connection?.state !== 'ok') throw new HomeHandOverError('set', null);
      qc.setQueryData(homeAppQueryKey('homeAssistant'), set);
      const moved = await api.call('migration.set', {
        do: 'home_assistant',
        through: whombat.name,
        ha: handed.ha ?? ha,
      });
      // In the wizard it goes on to Bring in; another one picked later (Change in Settings) leaves the move where it is.
      if (moved.state !== 'not_started' && moved.state !== 'setting_up') return moved;
      return api.call('migration.set', { do: 'step', step: 'bring_in' });
    },
    onSuccess: (migration) => {
      qc.setQueryData(homeAppQueryKey('migration'), migration);
      readAgain(qc, ['overview', 'homeAssistant', 'settings']);
    },
  });
}

type RestartPage = 'confirm' | 'pick' | 'bring' | 'starts' | 'sort' | 'rooms';

/** A fresh pass through setup. Shadow, active control and completed moves keep their real state throughout.
 * Only the setup wizard has a saved step. No hand-back, unpause, deletion or new authorization is implied. */
export function useHomeMoveRestart(
  api: HomeAppApi | null,
  migration: Migration,
  done: () => void,
  fail: (error: unknown) => void,
) {
  const [page, show] = useState<RestartPage>('confirm');
  const [improve, setImprove] = useState(false);
  const set = useHomeMigrationSet(api);
  const qc = useQueryClient();
  const canPick = homeMigrateMayChangeHa(migration);
  const advance = (step: 'home_assistant' | 'bring_in' | 'rooms' | 'choose', next: () => void) => {
    if (set.isPending) return;
    // Connecting a new source may already have advanced the box before this callback runs.
    const current = qc.getQueryData<Migration>(homeAppQueryKey('migration')) ?? migration;
    if (current.state !== 'setting_up' || current.step === step) return next();
    set.mutate({ do: 'step', step }, { onSuccess: next, onError: fail });
  };
  return {
    page: page === 'pick' && !canPick ? 'confirm' : page,
    canPick,
    pending: set.isPending,
    begin: () => (canPick ? advance('home_assistant', () => show('pick')) : show('bring')),
    picked: () => advance('bring_in', () => show('bring')),
    back: () => (canPick ? advance('home_assistant', () => show('pick')) : show('confirm')),
    brought: () => advance('rooms', () => show('starts')),
    bring: () => advance('bring_in', () => show('bring')),
    starts: () => show('starts'),
    sort: (onlyDashboards = false) => {
      setImprove(onlyDashboards);
      show('sort');
    },
    improve,
    rooms: () => show('rooms'),
    finish: () => advance('choose', done),
  };
}

/**
 * Clearing the Home Assistant import (Home API 2.23, the owner's): a preview as the page opens (only once someone chose
 * Clear), then Clear with its confirmation. A preview in answer to Clear means the import changed meanwhile: `stale`,
 * and the owner confirms the new numbers. Once cleared every Home box read starts over, so the move opens fresh, and
 * `done` runs.
 */
export function useHomeClearImport(api: HomeAppApi | null, done: () => void) {
  const qc = useQueryClient();
  const [shown, setShown] = useState<{ result: HomeClearImport; stale: boolean } | null>(null);
  const look = useMutation<HomeClearImport, unknown, void>({
    mutationFn: () => {
      if (!api) throw unreachable();
      return api.call('migration.clearImport', {});
    },
    onSuccess: (result) => setShown({ result, stale: false }),
  });
  const clear = useMutation<HomeClearImport, unknown, string>({
    mutationFn: (confirm) => {
      if (!api) throw unreachable();
      return api.call('migration.clearImport', { confirm });
    },
    onSuccess: async (result) => {
      if (result.state !== 'cleared') return setShown({ result, stale: result.state === 'preview' });
      await qc.resetQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
      done();
    },
  });
  const preview = look.mutate;
  useEffect(() => {
    if (api) preview();
  }, [api, preview]);
  return {
    result: shown?.result ?? null,
    stale: shown?.stale ?? false,
    looking: look.isPending,
    clearing: clear.isPending,
    error: clear.error ?? (shown ? null : look.error),
    /** Previews again, after a failed read. */
    again: () => {
      clear.reset();
      preview();
    },
    clear: () => {
      const confirm = shown?.result.state === 'preview' ? shown.result.confirm : null;
      if (confirm && !clear.isPending) clear.mutate(confirm);
    },
  };
}
