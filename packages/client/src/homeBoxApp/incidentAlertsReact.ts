/**
 * A Home box's incident alerts in React (Home API 2.30), on the web and the phone: an alert opened by its push's ref,
 * answering it, and the person's own presence inputs with their yes or no. Works in React DOM and React Native;
 * `incidentAlerts.ts` turns what it reads into words.
 *
 * An alert is read again when the Home box says `changed` with `notify` or `you` (`live.ts`): answered on another
 * device, or the person no longer bound to it. An answer is sent once per press and never again by itself. When no
 * reply comes, Send again sends the same answer for the same ref, which the Home box takes only once (`again`). Each
 * hook belongs to one Home box and one ref: a page for another box or alert starts afresh, and a reply that comes back
 * after the page moved on is dropped.
 */
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertRef,
  type HomeCallOutput,
  type NotifyAlertOpenOutput,
  type PresenceInputsOutput,
  type PresenceInputsSetInput,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  type HomeAlertReplyState,
  type HomeOpenedAlert,
  homeAlertReplyFor,
  homeAlertReplyState,
  homeAnswerLost,
} from './incidentAlerts';
import { homeAppQueryKey } from './reactBase';

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** Where an opened alert is kept in the Home box's own cache. */
export function homeAlertQueryKey(ref: string) {
  return homeAppQueryKey('notify.alert.open', { ref });
}

/** What a tap's resolver already opened, kept so the alert's page doesn't ask again. */
export function seedHomeAlert(qc: QueryClient, ref: string, opened: NotifyAlertOpenOutput | null): void {
  if (opened) qc.setQueryData(homeAlertQueryKey(ref), opened);
}

/**
 * The alert this person got on this device, by its push's ref. A ref that isn't one is never sent: it reads as nothing
 * for them here, as the Home box would answer.
 */
export function useHomeAlert(api: HomeAppApi | null, ref: string, enabled = true) {
  const wellFormed = AlertRef.safeParse(ref).success;
  const query = useQuery({
    queryKey: homeAlertQueryKey(ref),
    queryFn: () => {
      if (!api) throw unreachable();
      return api.call('notify.alert.open', { ref });
    },
    enabled: api !== null && enabled && wellFormed,
    retry: retryReadOnce,
  });
  return { ...query, wellFormed };
}

/**
 * Answering one opened alert on one Home box. `send` sends only an answer the opened alert offers, for its ref, before
 * it closes; `retry` sends a lost answer again exactly as it was. The alert is read again after every reply.
 */
export function useHomeAlertReply(api: HomeAppApi | null, box: string, ref: string) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeAlertReplyState>({ status: 'idle' });
  const inFlight = useRef(false);
  const here = useRef({ box, ref });
  useEffect(() => {
    if (here.current.box === box && here.current.ref === ref) return;
    here.current = { box, ref };
    setState({ status: 'idle' });
  }, [box, ref]);

  const send = useCallback(
    async (opened: HomeOpenedAlert | null, action: string): Promise<HomeAlertReplyState> => {
      const input = homeAlertReplyFor(opened, { box, ref }, action, Date.now());
      if (!api || !input || inFlight.current) return { status: 'idle' };
      const mine = (): boolean => here.current.box === box && here.current.ref === ref;
      inFlight.current = true;
      setState({ status: 'sending', action });
      let next: HomeAlertReplyState;
      try {
        next = homeAlertReplyState(await api.call('notify.alert.reply', input), action);
      } catch (error) {
        next = homeAnswerLost(error) ? { status: 'lost', action } : { status: 'failed', action, error };
      } finally {
        inFlight.current = false;
      }
      if (!mine()) return { status: 'idle' };
      if (next.status !== 'lost') void qc.invalidateQueries({ queryKey: homeAlertQueryKey(ref) });
      setState(next);
      return next;
    },
    [api, box, ref, qc],
  );

  const retry = useCallback(
    (opened: HomeOpenedAlert | null) =>
      state.status === 'lost' ? send(opened, state.action) : Promise.resolve(state),
    [send, state],
  );

  return { state, send, retry, sending: state.status === 'sending' };
}

/* Presence inputs ------------------------------------------------------------------------------------------------ */

const INPUTS_KEY = homeAppQueryKey('presence.inputs', {});

/** The person's own presence inputs, with their answers, and whether they share presence. */
export function useHomePresenceInputs(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: INPUTS_KEY,
    queryFn: () => {
      if (!api) throw unreachable();
      return api.call('presence.inputs', {});
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/**
 * A yes or no to one of their inputs, at the revision they saw. The Home box's inputs after it go straight into the
 * cache; a refusal reads them again, so a stale or vanished row is replaced by what holds now.
 */
export function useHomePresenceInputsSet(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'presence.inputs.set'>, unknown, PresenceInputsSetInput>({
    mutationFn: (input) => {
      if (!api) throw unreachable();
      return api.call('presence.inputs.set', input);
    },
    onSuccess: (out) => {
      if (out.status === 'inputs') {
        const { status: _, ...inputs } = out;
        qc.setQueryData<PresenceInputsOutput>(INPUTS_KEY, inputs);
      } else void qc.invalidateQueries({ queryKey: INPUTS_KEY });
    },
    onError: () => void qc.invalidateQueries({ queryKey: INPUTS_KEY }),
  });
}
