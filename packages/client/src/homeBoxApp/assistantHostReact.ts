/**
 * The Whombat assistant on the Home machine, in React (Home API 2.47, `assistant.host`): its status, read when the page
 * opens and when the owner presses Check again, and the owner's approval of one step, answered with a code they type at
 * the machine. Works in React DOM and React Native; `assistantHost.ts` turns what it holds into words.
 *
 * - **Nothing by itself.** The status is never polled, and an approval is never asked again: each goes once per press.
 *   A lost answer is said and the owner decides again. The one timer only moves the clock the code shows, so the code
 *   goes when it runs out; it never calls the Home box.
 * - **The code lives in this hook's state alone.** Never in the query cache, storage, a link or a log. It goes when it
 *   runs out, when the owner puts it away, and the moment the Home box, the session, the route or the role changes.
 * - **Every answer is bound** to the approval that asked it, the session it was asked in and the revision the owner
 *   saw: an answer for anything else is dropped, with its code.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type AssistantHostAuthorizeInput,
  AssistantHostInput as AssistantHostInputSchema,
  type AssistantHostOutput,
  type AssistantHostPurpose,
  type AssistantHostStatus,
  AssistantHostStatus as AssistantHostStatusSchema,
  assistantHostAnswers,
  type HomeApiVersion,
  type HomeRole,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppApi } from './api';
import {
  type HomeAssistantHostCode,
  type HomeAssistantHostPlace,
  type HomeAssistantHostSaid,
  homeAssistantHostAuthorizeInput,
  homeAssistantHostCode,
  homeAssistantHostPlace,
  homeAssistantHostReadsAgain,
} from './assistantHost';
import type { HomeConnection } from './connection';
import { homeAppQueryKey, useHomeConnectionState } from './reactBase';

/** How often the code's clock moves while it shows: its countdown, and the code going when it runs out (tests shorten it). */
export const HOME_ASSISTANT_HOST_TICK = { ms: 1_000 };

/** The status's place in the Home box's own query cache. The code never goes there. */
export const HOME_ASSISTANT_HOST_KEY = homeAppQueryKey('assistant.host', { action: 'status' });

export type HomeAssistantHostStep =
  /** Nothing asked; what the last approval came to, if anything. */
  | { step: 'idle'; said: HomeAssistantHostSaid | null }
  | { step: 'asking'; purpose: AssistantHostPurpose }
  /** A code to type at the machine, until it ends. */
  | { step: 'code'; code: HomeAssistantHostCode };

const IDLE: HomeAssistantHostStep = { step: 'idle', said: null };

/** Errors that leave it unknown whether the Home box made a code. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/** Refusals of the Home box are answers: a read tries once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

export interface HomeAssistantHostFlow {
  /** What the page shows: nothing (`older`, `unavailable`), the status, or the status and the steps to approve. */
  place: HomeAssistantHostPlace;
  /** The session is open now. */
  open: boolean;
  /** The status as last read; null before it was. */
  status: AssistantHostStatus | null;
  reading: boolean;
  /** The last read failed and nothing is shown from it. */
  readFailed: boolean;
  step: HomeAssistantHostStep;
  /** The clock the code's countdown reads. */
  now: number;
  /** Whether the owner may ask for a code for this step now. */
  mayApprove: (purpose: AssistantHostPurpose) => boolean;
  /**
   * Asks for a code for one step, once, at `seen`: the revision of the status the owner read before pressing. A status
   * that changed since is not approved: it says so, and the owner reads it again.
   */
  authorize: (purpose: AssistantHostPurpose, seen: string | null) => Promise<void>;
  /** Puts a shown code away, and reads the status once to show where the step stands. */
  hide: () => void;
  /** Reads the status once, on the owner's press. */
  check: () => void;
  /** Clears what was said. */
  dismiss: () => void;
}

/** The assistant on one Home box, for its owner, over `connection`'s session. */
export function useHomeAssistantHost(connection: HomeConnection | null): HomeAssistantHostFlow {
  const qc = useQueryClient();
  const cs = useHomeConnectionState(connection);
  const api: HomeAppApi | null = useMemo(
    () => (connection ? homeAppApi(() => connection.session()) : null),
    [connection],
  );
  const open = cs.phase === 'open' ? cs : null;
  // While the session is down the page keeps what the last one said (version and role), with no route: status only.
  const last = useRef<{ box: string; version: HomeApiVersion; role: HomeRole | null } | null>(null);
  if (open && connection)
    last.current = { box: connection.box, version: open.api, role: open.you?.role ?? null };
  if (last.current && last.current.box !== connection?.box) last.current = null;
  const place = open
    ? homeAssistantHostPlace({ version: open.api, role: open.you?.role ?? null, route: open.route })
    : homeAssistantHostPlace({
        version: last.current?.version ?? null,
        role: last.current?.role ?? null,
        route: null,
      });
  const readable = api !== null && open !== null && (place === 'status' || place === 'approve');

  const read = useQuery({
    queryKey: HOME_ASSISTANT_HOST_KEY,
    queryFn: async (): Promise<AssistantHostStatus> => {
      const input = { action: 'status' } as const;
      const out: AssistantHostOutput = await (api as HomeAppApi).call('assistant.host', input);
      if (out.status !== 'host' || !assistantHostAnswers(input, out)) throw new Error('not a status');
      return AssistantHostStatusSchema.parse(out);
    },
    enabled: readable,
    retry: retryReadOnce,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: false,
  });
  const status = place === 'status' || place === 'approve' ? (read.data ?? null) : null;

  const [step, setStep] = useState<HomeAssistantHostStep>(IDLE);
  const [now, setNow] = useState(() => Date.now());
  // Every approval takes a new turn: an answer for an earlier turn, or from another session, is dropped.
  const turn = useRef(0);
  const sameSession = useRef<(() => boolean) | null>(null);
  const live = useRef(true);
  const current = useRef(step);
  current.current = step;
  const latestStatus = useRef(status);
  latestStatus.current = status;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      turn.current++;
    };
  }, []);

  const readAgain = useCallback(() => void qc.invalidateQueries({ queryKey: HOME_ASSISTANT_HOST_KEY }), [qc]);

  // Another Home box, session, route, role or Home API: a code or an approval under way goes at once.
  const session = open && connection ? connection.session() : null;
  const where = `${connection?.box ?? ''}|${open?.you?.role ?? ''}|${open?.route ?? ''}|${open?.api.major ?? ''}.${open?.api.minor ?? ''}`;
  const placed = useRef({ where, session });
  useEffect(() => {
    const was = placed.current;
    if (was.where === where && Object.is(was.session, session)) return;
    placed.current = { where, session };
    turn.current++;
    sameSession.current = null;
    setStep((s) =>
      s.step === 'code' || s.step === 'asking' ? { step: 'idle', said: { kind: 'session' } } : s,
    );
  }, [where, session]);

  // The clock moves while a code shows; the code goes when it runs out or its session ends. It never asks the Home box.
  const ticking = step.step === 'code';
  useEffect(() => {
    if (!ticking) return;
    const tick = () => {
      const at = Date.now();
      setNow(at);
      const s = current.current;
      if (s.step !== 'code') return;
      if (sameSession.current && !sameSession.current()) {
        turn.current++;
        sameSession.current = null;
        setStep({ step: 'idle', said: { kind: 'session' } });
      } else if (at >= s.code.expires) {
        turn.current++;
        sameSession.current = null;
        setStep({ step: 'idle', said: { kind: 'expired' } });
      }
    };
    tick();
    const id = setInterval(tick, HOME_ASSISTANT_HOST_TICK.ms);
    return () => clearInterval(id);
  }, [ticking]);

  const settle = useCallback(
    (said: HomeAssistantHostSaid) => {
      sameSession.current = null;
      setStep({ step: 'idle', said });
      if (homeAssistantHostReadsAgain(said)) readAgain();
    },
    [readAgain],
  );

  const connected = open !== null;
  const may = useCallback(
    (purpose: AssistantHostPurpose, s: AssistantHostStatus | null, at: HomeAssistantHostStep) =>
      api !== null &&
      place === 'approve' &&
      connected &&
      s !== null &&
      s.revision !== null &&
      s.offers.includes(purpose) &&
      at.step === 'idle',
    [api, place, connected],
  );

  const authorize = useCallback(
    async (purpose: AssistantHostPurpose, seen: string | null) => {
      const s = latestStatus.current;
      if (!api || !may(purpose, s, current.current) || !s) return;
      // The owner approves what they read: a status that moved on since is read again, not approved.
      if (seen === null || s.revision !== seen) {
        settle({ kind: 'refused', why: 'stale' });
        return;
      }
      const input: AssistantHostAuthorizeInput | null = homeAssistantHostAuthorizeInput(s, purpose);
      if (!input) return;
      // Only what the contract takes goes out: the step, the revision and, for an install, the disclosure shown.
      const sent = AssistantHostInputSchema.parse(input);
      const mine = ++turn.current;
      const bound = api.reviewSession?.() ?? null;
      sameSession.current = bound;
      setStep({ step: 'asking', purpose });
      let out: AssistantHostOutput;
      try {
        out = await api.call('assistant.host', sent);
      } catch (error) {
        if (!live.current || mine !== turn.current) return;
        settle(answerLost(error) ? { kind: 'lost' } : { kind: 'bad' });
        return;
      }
      if (!live.current || mine !== turn.current) return;
      if (bound && !bound()) {
        settle({ kind: 'session' });
        return;
      }
      if (out.status === 'authorized') {
        const code = homeAssistantHostCode(input, out, Date.now());
        if (!code) {
          settle({ kind: 'bad' });
          return;
        }
        setNow(Date.now());
        setStep({ step: 'code', code });
      } else if (out.status === 'refused' && assistantHostAnswers(input, out)) {
        settle({ kind: 'refused', why: out.why });
      } else {
        settle({ kind: 'bad' });
      }
    },
    [api, may, settle],
  );

  const hide = useCallback(() => {
    if (current.current.step !== 'code') return;
    turn.current++;
    sameSession.current = null;
    settle({ kind: 'hidden' });
  }, [settle]);

  const check = useCallback(() => {
    if (readable) void read.refetch();
  }, [readable, read]);

  const dismiss = useCallback(() => {
    setStep((s) => (s.step === 'idle' ? IDLE : s));
  }, []);

  return {
    place,
    open: open !== null,
    status,
    reading: read.isFetching,
    readFailed: read.isError && !read.isFetching,
    step,
    now,
    mayApprove: (purpose) => may(purpose, status, step) && !read.isFetching,
    authorize,
    hide,
    check,
    dismiss,
  };
}
