/**
 * The move from Home Assistant in React (Home API 2.4; docs/decisions/home.md): where it stands on the Home box, each
 * step of it, Bring in's guesses and placing a device, and the Home box's own Home Assistant connection. Connecting one
 * gives the Home Assistant URL and administrator token straight to the Home box (`homeAssistant.set`) and notes it in
 * `migration.set`. The Home box's live `changed` (`migration`) keeps these current (`live.ts`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallInput, HomeCallName, HomeCallOutput, Migration } from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './react';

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
