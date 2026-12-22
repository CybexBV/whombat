/**
 * The alarm's 2.59 calls in React, the same on the web and the phone: a passkey's touch for one disarm or for going
 * live, a person's own codes, panic, the owner's steps, going live and what happened. A code is never kept in state here,
 * in the query cache or in an error: it goes from the field into the call. Nothing is sent again by itself; a panic that
 * got no answer keeps its own id, so asking once more is the same call to Home.
 */
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { sha256Bytes } from '@whombat/core/audit';
import {
  type AlarmChecks,
  type AlarmCodesOutput,
  type AlarmCodesSetInput,
  type AlarmEvidenceInput,
  type AlarmLogOutput,
  type AlarmMode,
  type AlarmPanicOutput,
  type AlarmProof,
  type AlarmProofFor,
  type AlarmProofInput,
  type AlarmSensorsOutput,
  type AlarmStatus,
  type AlarmStatusOutput,
  alarmProofText,
  type PasskeyAssertion,
} from '@whombat/home-api/v2';
import { base64urlEncode } from '@whombat/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { canonicalAssertion, PasskeyCancelled, type PasskeyPlatform } from '../managed/passkeys';
import {
  type HomeAlarmAccess,
  type HomeAlarmDraft,
  type HomeAlarmRequest,
  homeAlarmValueChoices,
} from './alarm';
import {
  ALARM_LIVE_TERMS,
  HOME_ALARM_LIVE_MINOR,
  type HomeAlarmStepNames,
  homeAlarmLiveWords,
  homeAlarmLogLines,
  homeAlarmPanicText,
  homeAlarmStepRefusal,
} from './alarmLive';
import {
  HOME_ALARM_KEY,
  HOME_ALARM_SETUP_KEY,
  HomeAlarmSetupRefused,
  useHomeAlarmDevices,
  type useHomeAlarmRequest,
} from './alarmReact';
import { homeAlarmSensorChoices } from './alarmSetupMore';
import type { HomeAppApi } from './api';
import { homeAppErrorText } from './api';
import { homeAppQueryKey } from './reactBase';

export const HOME_ALARM_CHECKS_KEY = homeAppQueryKey('alarm.checks', {});
export const HOME_ALARM_CODES_KEY = homeAppQueryKey('alarm.codes', {});
export const HOME_ALARM_SENSORS_KEY = homeAppQueryKey('alarm.sensors', {});
export const HOME_ALARM_LOG_KEY = homeAppQueryKey('alarm.log', {});
/** The walk ticks zones as they happen; the other steps are read again when Home says something changed. */
export const HOME_ALARM_WALK_READ_MS = 2_000;
export const HOME_ALARM_STEPS_READ_MS = 15_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
const retry = (count: number, error: unknown) => !(error instanceof HomeBoxV2Error) && count < 1;

/* A passkey's touch ---------------------------------------------------------------------------------------------- */

export type HomeAlarmTouch =
  | { status: 'proof'; proof: AlarmProof }
  /** No passkey of theirs on this Home box for this app. */
  | { status: 'none' }
  /** Dismissed, or the device couldn't: nothing was asked of the alarm. */
  | { status: 'cancelled' }
  /** The challenge isn't the one this session, person, purpose and revision make: no touch was asked. */
  | { status: 'unchecked' };

/**
 * One touch for one thing: Home's challenge for exactly this disarm, or for going live with this setup, at the revision
 * the call will name. The app makes that challenge again from what it knows of its own session and asks nothing when it
 * differs, so a touch given here can never be used elsewhere. Asked only under the app's own address, with the person
 * checked, and used once.
 */
export async function homeAlarmTouch(
  api: HomeAppApi,
  platform: Pick<PasskeyPlatform, 'get'>,
  what: AlarmProofFor,
  rpId: string,
): Promise<HomeAlarmTouch> {
  const out = await api.call('alarm.proof', { for: what, rpId: rpId as AlarmProofInput['rpId'] });
  if (out.status === 'no_passkey') return { status: 'none' };
  const at = api.proofSession?.();
  const expected = at && base64urlEncode(sha256Bytes(alarmProofText(at, what, out.nonce)));
  // Another address or another challenge isn't one this app may sign.
  if (out.options.rpId !== rpId || !expected || out.options.challenge !== expected)
    return { status: 'unchecked' };
  try {
    const raw = await platform.get({ ...out.options, userVerification: 'required' });
    const assertion = canonicalAssertion(raw) as PasskeyAssertion;
    return { status: 'proof', proof: { by: 'passkey', nonce: out.nonce, assertion } };
  } catch (error) {
    if (error instanceof PasskeyCancelled) return { status: 'cancelled' };
    throw error;
  }
}

/** Why no touch came of it, in words. */
function touchProblem(why: Exclude<HomeAlarmTouch['status'], 'proof'>, locale?: string | null): string {
  const w = homeAlarmLiveWords(locale).proof;
  return why === 'none' ? w.noPasskey : why === 'unchecked' ? w.unchecked : w.cancelled;
}

/* Turning it on and off with a proof ---------------------------------------------------------------------------------- */

type Sent = Awaited<ReturnType<ReturnType<typeof useHomeAlarmRequest>['send']>>;

/**
 * A person's request with what it takes here: nothing, a passkey's touch, or on a shared device a person and their code
 * (`pad`). Home may still ask for one it didn't mention, and then the person gets it at once. A wrong code only says that
 * it didn't work, never whether the person or the digits were wrong, and no code is held here.
 */
export function useHomeAlarmActing(input: {
  api: HomeAppApi | null;
  status: AlarmStatus | null;
  /** `revision`: the one a touch was made for. */
  send: (request: HomeAlarmRequest, proof?: AlarmProof, revision?: number) => Promise<Sent>;
  platform: Pick<PasskeyPlatform, 'get'> | null;
  rpId: string;
  locale?: string | null;
}) {
  const latest = useRef(input);
  latest.current = input;
  const [pad, setPad] = useState<HomeAlarmRequest | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [touching, setTouching] = useState(false);
  const busy = useRef(false);

  const touch = useCallback(async (request: HomeAlarmRequest) => {
    const { api, platform, rpId, locale, status } = latest.current;
    if ((request.kind !== 'disarm' && request.kind !== 'arm') || !api || !status) return;
    if (!platform) return setProblem(touchProblem('none', locale));
    const { revision } = status;
    setTouching(true);
    try {
      const got = await homeAlarmTouch(
        api,
        platform,
        { what: 'disarm', partition: request.partition, revision },
        rpId,
      );
      // Sent with the revision it was made for. Home takes an older one while the alarm counts down or goes off; else it
      // says that things changed, and the person looks and touches again.
      if (got.status === 'proof') await latest.current.send(request, got.proof, revision);
      else setProblem(touchProblem(got.status, locale));
    } catch (error) {
      setProblem(homeAppErrorText(error, { locale }));
    } finally {
      setTouching(false);
    }
  }, []);

  const ask = useCallback(
    async (request: HomeAlarmRequest) => {
      if (busy.current) return;
      busy.current = true;
      setProblem(null);
      try {
        const { status, send } = latest.current;
        const row =
          'partition' in request ? status?.partitions.find((p) => p.id === request.partition) : null;
        // Leaving a zone out lowers the same protection as turning it off, so it asks the same: the touch for that.
        const lowers = request.kind === 'disarm' || (request.kind === 'arm' && request.bypass.length > 0);
        // What that takes is the partition's to say: away from home a shared device asks the touch too, not a code.
        if (lowers && row?.proof === 'code') return setPad(request);
        if (lowers && row?.proof === 'passkey') return await touch(request);
        // A device more people use says nothing of who stands there; someone's own phone never takes a code. Locking or
        // closing makes the home no less safe, so it asks nothing.
        const who = request.kind === 'acknowledge' || request.kind === 'reset' || request.kind === 'release';
        if (who && status?.mine?.shared === true) return setPad(request);
        const next = await send(request);
        if (next.status !== 'refused') return;
        if (next.why === 'code_needed') setPad(request);
        else if (next.why === 'passkey_needed') await touch(request);
      } finally {
        busy.current = false;
      }
    },
    [touch],
  );

  const submit = useCallback(
    async (person: string, code: string) => {
      if (!pad || busy.current) return;
      busy.current = true;
      setProblem(null);
      const w = homeAlarmLiveWords(latest.current.locale).proof;
      try {
        const next = await latest.current.send(pad, { by: 'code', person, code } as AlarmProof);
        if (next.status === 'refused' && next.why === 'code_wrong') setProblem(w.wrong);
        else if (next.status === 'refused' && next.why === 'locked_out') setProblem(w.lockedSoon);
        else setPad(null);
      } finally {
        busy.current = false;
      }
    },
    [pad],
  );

  return {
    pad,
    problem,
    touching,
    ask,
    submit,
    close: useCallback(() => {
      setPad(null);
      setProblem(null);
    }, []),
  };
}

/* Codes ---------------------------------------------------------------------------------------------------------- */

export type HomeAlarmCodeState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'done'; text: string }
  | { status: 'problem'; text: string };

/** The person's own codes, and for the owner who has one. The digits are never read, only set. */
export function useHomeAlarmCodes(api: HomeAppApi | null, enabled: boolean, locale?: string | null) {
  const qc = useQueryClient();
  const read = api !== null && enabled;
  const query = useQuery({
    queryKey: HOME_ALARM_CODES_KEY,
    queryFn: async (): Promise<AlarmCodesOutput> => {
      if (!api) throw unreachable();
      return api.call('alarm.codes', {});
    },
    enabled: read,
    retry,
  });
  const [state, setState] = useState<HomeAlarmCodeState>({ status: 'idle' });
  const busy = useRef(false);
  const set = useCallback(
    async (input: AlarmCodesSetInput): Promise<boolean> => {
      if (!api || busy.current) return false;
      const w = homeAlarmLiveWords(locale);
      busy.current = true;
      setState({ status: 'sending' });
      try {
        const out = await api.call('alarm.codes.set', input);
        if (out.status === 'refused') {
          setState({ status: 'problem', text: w.codeRefused[out.why] });
          return false;
        }
        const done =
          input.do === 'clear'
            ? w.codes.cleared
            : input.do === 'mine'
              ? input.code
                ? w.codes.saved
                : w.codes.removed
              : input.code
                ? w.codes.duressSaved
                : w.codes.duressRemoved;
        setState({ status: 'done', text: done });
        return true;
      } catch {
        // The error may carry what was sent: only that no answer came is said.
        setState({ status: 'problem', text: w.codes.lost });
        return false;
      } finally {
        busy.current = false;
        void qc.invalidateQueries({ queryKey: HOME_ALARM_CODES_KEY });
        void qc.invalidateQueries({ queryKey: HOME_ALARM_KEY });
      }
    },
    [api, qc, locale],
  );
  return {
    codes: query.data ?? null,
    error: query.data === undefined ? query.error : null,
    state,
    set,
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
  };
}

/* Panic ---------------------------------------------------------------------------------------------------------- */

export type HomeAlarmPanicState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'said'; bad: boolean; text: string };

/** Panic, by hand. `request` stays the same until Home answers, so holding the button again never raises two. */
export function useHomeAlarmPanic(api: HomeAppApi | null, o: HomeViewOptions, newId: () => string) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeAlarmPanicState>({ status: 'idle' });
  const pending = useRef<{ key: string; request: string } | null>(null);
  const busy = useRef(false);
  const raise = useCallback(
    async (partition: string, silent: boolean) => {
      if (busy.current) return;
      const key = `${partition}:${silent}`;
      if (pending.current?.key !== key) pending.current = { key, request: newId() };
      const { request } = pending.current;
      busy.current = true;
      setState({ status: 'sending' });
      let out: AlarmPanicOutput | null = null;
      try {
        if (api) out = await api.call('alarm.panic', { request, partition, silent });
        if (out) pending.current = null;
      } catch {
        out = null;
      } finally {
        busy.current = false;
      }
      setState({ status: 'said', ...homeAlarmPanicText(out, o) });
      void qc.invalidateQueries({ queryKey: HOME_ALARM_KEY });
    },
    [api, o, newId, qc],
  );
  return { state, raise, dismiss: useCallback(() => setState({ status: 'idle' }), []) };
}

/* The owner's steps ------------------------------------------------------------------------------------------------ */

export type HomeAlarmEvidence = AlarmEvidenceInput extends infer E
  ? E extends unknown
    ? Omit<E, 'revision' | 'digest'>
    : never
  : never;

export type HomeAlarmStepState =
  | { status: 'idle' }
  | { status: 'sending'; what: string }
  | { status: 'problem'; text: string };

/** The steps to a live alarm, for the owner at home or over the box's own Link; read often while a walk runs. */
export function useHomeAlarmChecks(api: HomeAppApi | null, access: HomeAlarmAccess, o: HomeViewOptions) {
  const qc = useQueryClient();
  const may = access.view === 'shown' && access.setup && access.more;
  const read = api !== null && may;
  const query = useQuery({
    queryKey: HOME_ALARM_CHECKS_KEY,
    queryFn: async () => {
      if (!api) throw unreachable();
      return api.call('alarm.checks', {});
    },
    enabled: read,
    retry,
    staleTime: 0,
    refetchInterval: (q) => {
      if (!read) return false;
      const c = q.state.data;
      return c?.status === 'checks' && (c.walk.until !== null || c.handback.since !== null)
        ? HOME_ALARM_WALK_READ_MS
        : HOME_ALARM_STEPS_READ_MS;
    },
  });
  const [state, setState] = useState<HomeAlarmStepState>({ status: 'idle' });
  const busy = useRef(false);
  const checks: AlarmChecks | null = query.data?.status === 'checks' ? query.data : null;
  const refused = query.data?.status === 'refused' ? query.data.why : null;
  const checksRef = useRef(checks);
  checksRef.current = checks;

  const run = useCallback(
    async (what: string, ask: (api: HomeAppApi, c: AlarmChecks) => Promise<string | null>) => {
      const c = checksRef.current;
      if (!api || !c || busy.current) return false;
      busy.current = true;
      setState({ status: 'sending', what });
      let text: string | null;
      try {
        text = await ask(api, c);
      } catch (error) {
        text =
          error instanceof HomeBoxV2Error && error.code !== 'unreachable' && error.code !== 'tunnel'
            ? homeAppErrorText(error, o)
            : homeAlarmLiveWords(o.locale).steps.lost;
      } finally {
        busy.current = false;
      }
      setState(text === null ? { status: 'idle' } : { status: 'problem', text });
      void qc.invalidateQueries({ queryKey: HOME_ALARM_CHECKS_KEY });
      void qc.invalidateQueries({ queryKey: HOME_ALARM_KEY });
      void qc.invalidateQueries({ queryKey: HOME_ALARM_SETUP_KEY });
      return text === null;
    },
    [api, o, qc],
  );

  const evidence = useCallback(
    (step: HomeAlarmEvidence) =>
      run(step.do, async (a, c) => {
        const out = await a.call('alarm.evidence', {
          ...step,
          revision: c.revision,
          digest: c.digest,
        } as AlarmEvidenceInput);
        if (out.status === 'refused') return homeAlarmStepRefusal(out.why, o);
        qc.setQueryData(HOME_ALARM_CHECKS_KEY, out.checks);
        return null;
      }),
    [run, o, qc],
  );

  /**
   * The one way to a live alarm, only with all four agreed. `touch` asks for the owner's passkey where they have one:
   * Home says so by refusing without it.
   */
  const enable = useCallback(
    (agreed: readonly string[], touch: (what: AlarmProofFor) => Promise<HomeAlarmTouch>) =>
      run('enable', async (a, c) => {
        const w = homeAlarmLiveWords(o.locale);
        if (!ALARM_LIVE_TERMS.every((t) => agreed.includes(t))) return w.agreeFirst;
        const base = { revision: c.revision, digest: c.digest, agreed: [...ALARM_LIVE_TERMS] };
        let out = await a.call('alarm.live', base);
        if (out.status === 'refused' && out.why === 'passkey_needed') {
          const got = await touch({ what: 'live', digest: c.digest, revision: c.revision });
          if (got.status !== 'proof') return touchProblem(got.status, o.locale);
          out = await a.call('alarm.live', { ...base, proof: got.proof });
        }
        return out.status === 'refused' ? homeAlarmStepRefusal(out.why, o) : null;
      }),
    [run, o],
  );

  const refetch = query.refetch;
  return {
    may,
    checks,
    refused,
    error: query.data === undefined ? query.error : null,
    state,
    evidence,
    enable,
    readAgain: useCallback(() => void refetch(), [refetch]),
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
  };
}

/* Choosing what a zone or a siren uses ------------------------------------------------------------------------------ */

const SENSOR_PAGES_MAX = 20;

/** What the setup's picker offers: from 2.59 the sensors as Home judged them for a zone, else the devices Home lists. */
export function useHomeAlarmPick(
  api: HomeAppApi | null,
  kind: 'zone' | 'siren',
  more: boolean,
  draft: HomeAlarmDraft,
  o: HomeViewOptions,
) {
  const judged = more && kind === 'zone';
  const devices = useHomeAlarmDevices(api, !judged);
  const sensors = useInfiniteQuery({
    queryKey: HOME_ALARM_SENSORS_KEY,
    queryFn: async ({ pageParam }): Promise<Extract<AlarmSensorsOutput, { status: 'sensors' }>> => {
      if (!api) throw unreachable();
      const out = await api.call('alarm.sensors', pageParam ? { after: pageParam } : {});
      if (out.status === 'refused') throw new HomeAlarmSetupRefused();
      return out;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last, pages) =>
      last.more && pages.length < SENSOR_PAGES_MAX ? (last.sensors.at(-1)?.valueId ?? null) : null,
    enabled: api !== null && judged,
    retry,
    // How far a sensor can be trusted changes while Home follows it.
    staleTime: 0,
  });
  const pages = sensors.data?.pages;
  const found = useMemo(() => {
    if (judged)
      return pages
        ? homeAlarmSensorChoices(
            pages.flatMap((p) => p.sensors),
            draft,
            o,
          )
        : null;
    return devices.rows ? { choices: homeAlarmValueChoices(devices.rows, draft, kind, o), never: [] } : null;
  }, [judged, pages, devices.rows, draft, kind, o]);
  const failed = found ? null : judged ? sensors.error : devices.error;
  return {
    choices: found?.choices ?? null,
    never: found?.never ?? [],
    problem:
      failed instanceof HomeAlarmSetupRefused
        ? homeAlarmStepRefusal(failed.why, o)
        : failed
          ? homeAppErrorText(failed, o)
          : null,
    hasMore: judged ? sensors.hasNextPage : devices.hasMore,
    readingMore: judged ? sensors.isFetchingNextPage : devices.readingMore,
    readMore: () => (judged ? void sensors.fetchNextPage() : devices.more()),
  };
}

/* What happened -------------------------------------------------------------------------------------------------- */

/** The alarm's log for owners and admins, a page at a time. */
export function useHomeAlarmLog(
  api: HomeAppApi | null,
  enabled: boolean,
  o: HomeViewOptions,
  names: HomeAlarmStepNames,
  /** Asked from a device more people use: a duress code stays out. */
  shared: boolean,
) {
  const read = api !== null && enabled;
  const query = useInfiniteQuery({
    queryKey: HOME_ALARM_LOG_KEY,
    queryFn: async ({ pageParam }): Promise<AlarmLogOutput> => {
      if (!api) throw unreachable();
      return api.call('alarm.log', { limit: 20, ...(pageParam && { before: pageParam }) });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.more ? (last.rows.at(-1)?.at ?? null) : null),
    enabled: read,
    retry,
  });
  const pages = query.data?.pages;
  const lines = useMemo(
    () =>
      pages
        ? homeAlarmLogLines(
            pages.flatMap((p) => p.rows),
            names,
            o,
            shared,
          )
        : null,
    [pages, names, o, shared],
  );
  return {
    lines,
    error: lines === null ? query.error : null,
    more: query.hasNextPage ? () => void query.fetchNextPage() : null,
    readingMore: query.isFetchingNextPage,
  };
}

/**
 * The alarm's parts an automation may name (2.59), and whether that alarm is real: empty without an alarm, null while they are read or can't
 * be.
 */
export function useHomeAlarmPartitions(
  api: HomeAppApi | null,
  minor: number | null | undefined,
): readonly { id: string; name: string; modes: readonly AlarmMode[]; real: boolean }[] | null {
  const spoken = (minor ?? 0) >= HOME_ALARM_LIVE_MINOR;
  const query = useQuery({
    queryKey: HOME_ALARM_KEY,
    queryFn: async (): Promise<AlarmStatusOutput> => {
      if (!api) throw unreachable();
      return api.call('alarm', {});
    },
    enabled: api !== null && spoken,
    retry,
    staleTime: 30_000,
  });
  const data = query.data;
  return useMemo(
    () =>
      data
        ? data.status === 'alarm'
          ? data.partitions.map((p) => ({
              id: p.id,
              name: p.name,
              modes: p.modes,
              real: data.operation === 'live',
            }))
          : []
        : null,
    [data],
  );
}

/** Calls `onDone` once after `ms` of holding; letting go earlier starts over. */
export function useHold(ms: number, onDone: () => void) {
  const [held, setHeld] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const stop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHeld(false);
  }, []);
  const start = useCallback(() => {
    if (timer.current) return;
    setHeld(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setHeld(false);
      done.current();
    }, ms);
  }, [ms]);
  useEffect(() => stop, [stop]);
  return { held, start, stop };
}
