/**
 * A person's phone sharing its battery, in React (Home API 2.27, `app.sensors`): their own sharings and what the
 * household sees, starting and stopping a sharing, and this phone's reports. Works in React DOM and React Native;
 * `appSensors.ts` turns what it reads into words.
 *
 * A start or a stop is sent once per press and never again by itself. When its answer doesn't come, the same request
 * goes again only when the person presses Try again, so the Home box answers it as the first time. A report is measured
 * by the phone at the moment it is sent, only while this phone's own sharing holds and the app is in the foreground:
 * when the person presses Send now, when the app comes to the front, and then at most every quarter of an hour while
 * it stays there. Nothing runs in the background.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  APP_SENSOR_FRESH_SECONDS,
  type AppSensorBinding,
  type AppSensorRefusal,
  type AppSensorsOutput,
  type RequestId,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import {
  type HomeAppSensorChoice,
  type HomePhoneBattery,
  homeAppSensorActive,
  homeAppSensorBindInput,
  homeAppSensorChoiceKey,
  homeAppSensorReport,
  homeAppSensorRevokeInput,
} from './appSensors';
import { homeAppQueryKey } from './reactBase';

const CALL = 'app.sensors' as const;
const MINE_KEY = homeAppQueryKey(CALL, { action: 'mine' });
const HOUSEHOLD_KEY = homeAppQueryKey(CALL, { action: 'household' });
/** Where a start or stop whose answer didn't come waits for Try again: outside the reads, so reading again keeps it. */
const PENDING_KEY = [QUERY_ROOT, 'homeBoxAppSensorsPending'] as const;
const PENDING_KEPT_MS = 30 * 60_000;
/** While the app stays in the front, a report at most this often: half the time a reading counts as now. */
export const HOME_APP_SENSOR_REPORT_EVERY_MS = (APP_SENSOR_FRESH_SECONDS / 2) * 1000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

function readAgain(qc: ReturnType<typeof useQueryClient>): void {
  void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: CALL }] });
}

function expect<S extends AppSensorsOutput['status']>(
  out: AppSensorsOutput,
  status: S,
): Extract<AppSensorsOutput, { status: S }> {
  if (out.status !== status) throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
  return out as Extract<AppSensorsOutput, { status: S }>;
}

/** The person's own sharings, on all their phones. */
export function useHomeAppSensorsMine(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: MINE_KEY,
    queryFn: async () => {
      if (!api) throw unreachable();
      return expect(await api.call(CALL, { action: 'mine' }), 'mine');
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** What people share with everyone on the Home box. */
export function useHomeAppSensorsHousehold(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: HOUSEHOLD_KEY,
    queryFn: async () => {
      if (!api) throw unreachable();
      return expect(await api.call(CALL, { action: 'household' }), 'household');
    },
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/* Starting and stopping ------------------------------------------------------------------------------------------ */

type Change = { kind: 'bind'; choice: HomeAppSensorChoice } | { kind: 'revoke'; binding: string };

interface Pending {
  box: string;
  key: string;
  request: RequestId;
  change: Change;
}

const changeKey = (c: Change) =>
  c.kind === 'bind' ? `bind:${homeAppSensorChoiceKey(c.choice)}` : `revoke:${c.binding}`;

export type HomeAppSensorChangeState =
  | { status: 'idle' }
  | { status: 'sending'; change: Change }
  /** Started, or (`again`) already started by this same request: this phone's sharing as the Home box made it. */
  | { status: 'bound'; again: boolean; binding: AppSensorBinding }
  /** Stopped now, or (`again`) already by this same request; its readings are gone. */
  | { status: 'revoked'; again: boolean; binding: string }
  /** Nothing changed. */
  | { status: 'refused'; change: Change; why: AppSensorRefusal }
  /** No answer came: unknown whether it happened. Try again sends the same request, never a second one. */
  | { status: 'lost'; change: Change }
  /** The Home box answered with an error: nothing changed. */
  | { status: 'failed'; change: Change; error: unknown };

/** Errors that leave it unknown whether the Home box got the change. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/**
 * Starting this phone's sharing and stopping any of the person's, for one Home box. One change at a time: a new
 * change gets a new request; the same change that waits (`lost`) reuses its request; `retry` sends the waiting change
 * again exactly as it was. Switching Home box drops what this one waits for from the page.
 */
export function useHomeAppSensorChange(api: HomeAppApi | null, box: string) {
  const qc = useQueryClient();
  const pendingOf = useCallback((): Pending | null => {
    const p = qc.getQueryData<Pending | null>(PENDING_KEY) ?? null;
    return p && p.box === box ? p : null;
  }, [qc, box]);
  const [state, setState] = useState<HomeAppSensorChangeState>(() => {
    const p = pendingOf();
    return p ? { status: 'lost', change: p.change } : { status: 'idle' };
  });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    qc.setQueryDefaults(PENDING_KEY, { gcTime: PENDING_KEPT_MS, staleTime: Number.POSITIVE_INFINITY });
  }, [qc]);
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    const p = pendingOf();
    setState(p ? { status: 'lost', change: p.change } : { status: 'idle' });
  }, [box, pendingOf]);
  const hold = useCallback((p: Pending | null) => qc.setQueryData(PENDING_KEY, p), [qc]);

  const send = useCallback(
    async (change: Change): Promise<HomeAppSensorChangeState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const key = changeKey(change);
      const waiting = qc.getQueryData<Pending | null>(PENDING_KEY) ?? null;
      const p: Pending =
        waiting && waiting.box === box && waiting.key === key
          ? waiting
          : { box, key, request: newControlRequest(), change };
      hold(p);
      inFlight.current = true;
      setState({ status: 'sending', change: p.change });
      let next: HomeAppSensorChangeState;
      try {
        const input =
          p.change.kind === 'bind'
            ? homeAppSensorBindInput(p.change.choice, p.request)
            : homeAppSensorRevokeInput(p.change.binding, p.request);
        const out = await api.call(CALL, input);
        if (boxRef.current !== p.box) return { status: 'idle' };
        hold(null);
        readAgain(qc);
        if (out.status === 'bound') next = { status: 'bound', again: out.again, binding: out.binding };
        else if (out.status === 'revoked')
          next = { status: 'revoked', again: out.again, binding: out.binding };
        else if (out.status === 'refused') next = { status: 'refused', change: p.change, why: out.why };
        else next = { status: 'failed', change: p.change, error: new Error(`unexpected ${out.status}`) };
      } catch (error) {
        if (boxRef.current !== p.box) return { status: 'idle' };
        if (answerLost(error)) {
          next = { status: 'lost', change: p.change };
        } else {
          hold(null);
          readAgain(qc);
          next = { status: 'failed', change: p.change, error };
        }
      } finally {
        inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, qc, hold],
  );

  const retry = useCallback(async (): Promise<HomeAppSensorChangeState> => {
    const p = pendingOf();
    return p ? send(p.change) : { status: 'idle' };
  }, [pendingOf, send]);

  /** Clears a shown answer; a lost change stays until it is answered. */
  const dismiss = useCallback(() => {
    setState((s) => (s.status === 'lost' || s.status === 'sending' ? s : { status: 'idle' }));
  }, []);

  return {
    state,
    bind: (choice: HomeAppSensorChoice) => send({ kind: 'bind', choice }),
    revoke: (binding: string) => send({ kind: 'revoke', binding }),
    retry,
    dismiss,
    sending: state.status === 'sending',
  };
}

/* This phone's reports ------------------------------------------------------------------------------------------- */

export type HomeAppSensorReportState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'reported'; out: Extract<AppSensorsOutput, { status: 'reported' }> }
  /** The phone said nothing it could send (no battery level, or nothing granted). */
  | { status: 'nothing' }
  | { status: 'refused'; why: AppSensorRefusal }
  | { status: 'failed'; error: unknown };

/**
 * This phone's report for its own sharing: `send` measures now (`measure`, the phone's own battery) and sends what the
 * sharing grants. `binding` is this phone's sharing as last read, or null; nothing is sent without it. A refusal reads
 * the person's sharings again: one that ended shows as ended.
 */
export function useHomeAppSensorReport(
  api: HomeAppApi | null,
  binding: AppSensorBinding | null,
  measure: () => HomePhoneBattery | null | Promise<HomePhoneBattery | null>,
) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeAppSensorReportState>({ status: 'idle' });
  // Readings change on each refresh. Only the granting phone, consent and session identify this report.
  const grant =
    binding?.thisOne && binding.state === 'active'
      ? JSON.stringify([
          binding.binding,
          binding.way,
          binding.since,
          binding.expires,
          binding.sensors,
          binding.audience,
        ])
      : null;
  const scope = useMemo(() => ({ api, grant }), [api, grant]);
  const current = useRef<typeof scope | null>(null);
  const inFlight = useRef<typeof scope | null>(null);
  useLayoutEffect(() => {
    current.current = scope;
    setState({ status: 'idle' });
    return () => {
      current.current = null;
    };
  }, [scope]);
  const send = useCallback(async (): Promise<HomeAppSensorReportState> => {
    if (
      !api ||
      !binding ||
      !scope.grant ||
      current.current !== scope ||
      inFlight.current === scope ||
      !homeAppSensorActive(binding, Date.now())
    )
      return { status: 'idle' };
    inFlight.current = scope;
    setState({ status: 'sending' });
    let next: HomeAppSensorReportState;
    try {
      const battery = await measure();
      if (current.current !== scope) return { status: 'idle' };
      const input = homeAppSensorReport(binding, battery, Date.now());
      if (!input) next = { status: 'nothing' };
      else {
        const out = await api.call(CALL, input);
        if (current.current !== scope) return { status: 'idle' };
        if (out.status === 'reported') next = { status: 'reported', out };
        else if (out.status === 'refused') next = { status: 'refused', why: out.why };
        else next = { status: 'failed', error: new Error(`unexpected ${out.status}`) };
        readAgain(qc);
      }
    } catch (error) {
      next = { status: 'failed', error };
    } finally {
      if (inFlight.current === scope) inFlight.current = null;
    }
    if (current.current !== scope) return { status: 'idle' };
    setState(next);
    return next;
  }, [api, binding, measure, qc, scope]);
  return { state, send, sending: state.status === 'sending' };
}

/**
 * Reports while this phone's sharing holds and the app is in the front: once when it comes to the front (or the
 * sharing starts), then at most every `HOME_APP_SENSOR_REPORT_EVERY_MS` while it stays there. In the background, with
 * no sharing or offline, nothing is measured and nothing is sent.
 */
export function useHomeAppSensorUpkeep(input: {
  send: () => Promise<unknown>;
  /** This phone's own sharing holds now. */
  bound: string | null;
  foreground: boolean;
  connected: boolean;
}): void {
  const { send, bound, foreground, connected } = input;
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    if (!bound || !foreground || !connected) return;
    void sendRef.current();
    const id = setInterval(() => void sendRef.current(), HOME_APP_SENSOR_REPORT_EVERY_MS);
    return () => clearInterval(id);
  }, [bound, foreground, connected]);
}
