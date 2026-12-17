/**
 * React hooks for Home API 2.8's device setup and voice assistants: the Zigbee stick and its join window, pairing a Hue
 * Bridge (asking again until its button is pressed), adding a Matter device with its live steps, and the voice bridge.
 * Works in React DOM and React Native.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HomeCallInput,
  HomeCallOutput,
  HomeLiveMessage,
  HuePairInput,
  HuePairOutput,
  MatterCommissionProblem,
  MatterCommissionStep,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import type { HomeConnection } from './connection';
import { HUE_ASK_EVERY_MS, HUE_ASK_FOR_MS, huePaired, matterProblemOf } from './deviceSetup';
import { homeAppQueryKey } from './reactBase';

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** Each message the Home box says in the session, while mounted (a page's own live list, beside the cache's). */
export function useHomeLiveMessages(
  connection: Pick<HomeConnection, 'onLive'> | null,
  listener: (message: HomeLiveMessage) => void,
): void {
  const held = useRef(listener);
  held.current = listener;
  useEffect(() => {
    if (!connection) return;
    return connection.onLive((event) => {
      if (event.type === 'message') held.current(event.message);
    });
  }, [connection]);
}

/* Zigbee --------------------------------------------------------------------------------------------------------- */

export function useHomeZigbee(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('zigbee', {}),
    queryFn: () => (api as HomeAppApi).call('zigbee', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** Opens joining for up to 254 seconds, or stops it (0); the answer is the stick's state. */
export function useHomeZigbeePermitJoin(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'zigbee.permitJoin'>, unknown, HomeCallInput<'zigbee.permitJoin'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('zigbee.permitJoin', input);
    },
    onSuccess: (status) => qc.setQueryData(homeAppQueryKey('zigbee', {}), status),
  });
}

/* Hue ------------------------------------------------------------------------------------------------------------ */

export type HuePairState =
  | { phase: 'idle' }
  | { phase: 'asking' }
  | { phase: 'press_button'; address: string }
  | { phase: 'paired'; out: Extract<HuePairOutput, { state: 'paired' }> }
  | { phase: 'too_long' }
  | { phase: 'failed'; error: unknown };

/**
 * Pairing a Hue Bridge: asks `hue.pair` and, while the bridge waits for its button (`press_button`), asks again every
 * two seconds for a minute. Leaving the page or `cancel` stops asking.
 */
export function useHomeHuePair(
  api: HomeAppApi | null,
  timing = { every: HUE_ASK_EVERY_MS, for: HUE_ASK_FOR_MS },
) {
  const qc = useQueryClient();
  const [state, setState] = useState<HuePairState>({ phase: 'idle' });
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current += 1;
    },
    [],
  );
  const cancel = useCallback(() => {
    run.current += 1;
    setState({ phase: 'idle' });
  }, []);
  const start = useCallback(
    async (input: HuePairInput) => {
      const mine = ++run.current;
      const until = Date.now() + timing.for;
      setState({ phase: 'asking' });
      try {
        if (!api) throw unreachable();
        for (;;) {
          const out = await api.call('hue.pair', input);
          if (run.current !== mine) return;
          if (huePaired(out)) {
            setState({ phase: 'paired', out });
            for (const call of ['devices', 'overview', 'sources', 'settings', 'discovery'] as const)
              void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
            return;
          }
          if (Date.now() >= until) {
            setState({ phase: 'too_long' });
            return;
          }
          setState({ phase: 'press_button', address: out.address });
          await new Promise((resolve) => setTimeout(resolve, timing.every));
          if (run.current !== mine) return;
        }
      } catch (error) {
        if (run.current === mine) setState({ phase: 'failed', error });
      }
    },
    [api, qc, timing.every, timing.for],
  );
  return { state, start, cancel };
}

/* Matter --------------------------------------------------------------------------------------------------------- */

export interface MatterCommissionState {
  /** The last step the Home box said, null before the first. */
  step: MatterCommissionStep | null;
  /** The last step before `failed`, so the step it failed at shows. */
  last: MatterCommissionStep | null;
  problem: MatterCommissionProblem | null;
}

/**
 * Adds a Matter device with `matter.commission`, following its live steps (`matter_commissioning`) from the session.
 * A refusal with `matter` gives the problem; any other refusal stays the mutation's error.
 */
export function useHomeMatterCommission(
  api: HomeAppApi | null,
  connection: Pick<HomeConnection, 'onLive'> | null,
) {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<MatterCommissionState>({ step: null, last: null, problem: null });
  const running = useRef(false);
  useHomeLiveMessages(connection, (message) => {
    if (!running.current || message.kind !== 'matter_commissioning') return;
    setProgress((p) => ({
      step: message.step,
      last: message.step === 'failed' ? p.step : message.step,
      problem: message.problem ?? p.problem,
    }));
  });
  const mutation = useMutation<
    HomeCallOutput<'matter.commission'>,
    unknown,
    HomeCallInput<'matter.commission'>
  >({
    mutationFn: async (input) => {
      if (!api) throw unreachable();
      running.current = true;
      setProgress({ step: 'validating_code', last: null, problem: null });
      try {
        return await api.call('matter.commission', input);
      } finally {
        running.current = false;
      }
    },
    onSuccess: () => {
      setProgress((p) => ({ ...p, step: 'done', last: 'done' }));
      for (const call of ['devices', 'overview', 'room', 'sources', 'settings'] as const)
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
    },
    onError: (error) => {
      const problem = matterProblemOf(error);
      setProgress((p) => ({
        step: 'failed',
        last: p.step === 'failed' ? p.last : p.step,
        // Only a Matter problem goes here: any other error is shown in its own words.
        problem: problem ?? p.problem,
      }));
    },
  });
  const reset = useCallback(() => {
    mutation.reset();
    setProgress({ step: null, last: null, problem: null });
  }, [mutation]);
  return { ...mutation, progress, reset };
}

/* Voice assistants ----------------------------------------------------------------------------------------------- */

export function useHomeVoice(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('voice', {}),
    queryFn: () => (api as HomeAppApi).call('voice', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** The owner's: the bridge on or off, and opening pairing; the answer goes straight into the cached state. */
export function useHomeVoiceSet(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'voice.set'>, unknown, HomeCallInput<'voice.set'>>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('voice.set', input);
    },
    onSuccess: (state) => qc.setQueryData(homeAppQueryKey('voice', {}), state),
  });
}
