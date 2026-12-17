/**
 * A group's actions in React (Home API 2.29, `groups.actions`, `docs/contracts/home-group-actions.md`): the owner
 * previews a command for one group, runs it once and reads how each member went; makes the command into ordinary steps
 * and takes them to the automation editor; and compares an automation's steps with the group now. Works in React DOM
 * and React Native; `groupActions.ts` turns what it reads into words.
 *
 * A preview sends nothing; its token is kept for this Home box and this owner only, until it runs out, with a request
 * id made for it. Run sends it once. When the answer doesn't come, Try again sends exactly the same run while the token
 * holds, so the Home box answers it as the first time instead of sending twice; after the token ran out nothing is sent
 * again, and Check how it went reads the run back by its request id (`result`). That lost run waits in the box's own
 * query cache, so leaving the group and coming back still offers it. A person who stops being the owner, or moves to a
 * route the call may not come by, loses it at once.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  GroupActionPreview,
  GroupActionRan,
  GroupActionRequest,
  GroupActionSet,
  GroupActionsOutput,
  GroupActionsRefusal,
  GroupExpansion,
  GroupSetStep,
} from '@whombat/home-api/v2';
import { GROUP_ACTION_RESULTS_KEPT_SECONDS, groupActionRunInput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  HOME_GROUP_STEPS_KEPT_MS,
  type HomeGroupStepsHandoff,
  homeGroupActionExpandInput,
  homeGroupActionPreviewHolds,
  homeGroupActionPreviewInput,
  homeGroupActionRanHolds,
  homeGroupActionRequest,
  homeGroupDriftInput,
  homeGroupExpansionHolds,
  homeGroupStepsFor,
} from './groupActions';
import { HOME_GROUP_ACTION_LOST_KEY, HOME_GROUP_STEPS_KEY, readHomeGroupsAgain } from './groupsReact';
import { homeAppQueryKey } from './reactBase';

const CALL = 'groups.actions' as const;
const LOST_KEY = HOME_GROUP_ACTION_LOST_KEY;
const STEPS_KEY = HOME_GROUP_STEPS_KEY;
/** How long a lost run is kept after its card is gone: as long as the Home box keeps its answer. */
const RESULTS_KEPT_MS = GROUP_ACTION_RESULTS_KEPT_SECONDS * 1000;
const LOST_KEPT_MS = RESULTS_KEPT_MS;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** The Home box refused: nothing was sent or changed, and `revision` is the one now. */
export class HomeGroupActionsRefused extends Error {
  readonly why: GroupActionsRefusal;
  readonly revision: number;
  constructor(why: GroupActionsRefusal, revision: number) {
    super(`Home box group actions: ${why}`);
    this.name = 'HomeGroupActionsRefused';
    this.why = why;
    this.revision = revision;
  }
}

/** Errors that leave it unknown whether the Home box got the run. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/* Preview, run, and how it went ---------------------------------------------------------------------------------- */

/** What the command is: the group as the page read it, and the exact value the owner sees. */
export interface HomeGroupActionAsk {
  group: string;
  version: number;
  /** The group's name as the owner saw it. */
  name: string;
  set: GroupActionSet;
}

/** A preview held for one Home box and one owner, with the request id its run goes with. */
export interface HomeGroupActionHeld {
  box: string;
  person: string;
  ask: HomeGroupActionAsk;
  preview: GroupActionPreview;
  request: GroupActionRequest;
  /** When the run was first sent (ms), so a read long after can tell a run the box forgot from one it never got. */
  sent?: number;
}

export type HomeGroupActionState =
  | { status: 'idle' }
  | { status: 'previewing'; ask: HomeGroupActionAsk }
  /** What the command sends to each member, and its token; `expired` once it ran out (preview again). */
  | { status: 'preview'; held: HomeGroupActionHeld; expired: boolean }
  | { status: 'running'; held: HomeGroupActionHeld }
  /** How each member went, as the run answered or as read again since. */
  | { status: 'ran'; held: HomeGroupActionHeld; ran: GroupActionRan }
  /** Reading how it went again; `ran` is the last answer, if any. */
  | { status: 'checking'; held: HomeGroupActionHeld; ran: GroupActionRan | null }
  /** Nothing was sent; for `stale` the group is read again before the owner previews again. */
  | {
      status: 'refused';
      ask: HomeGroupActionAsk;
      why: GroupActionsRefusal;
      at: 'preview' | 'run' | 'result';
      /** `unknown_request` for a run sent longer ago than the box keeps its answer: it may have gone. */
      late?: boolean;
    }
  /** No answer came to the run: Try again sends the same one while it holds; after that, Check how it went. */
  | { status: 'lost'; held: HomeGroupActionHeld; expired: boolean }
  /** The Home box answered with an error, or an answer that doesn't hold up: nothing was sent. */
  | { status: 'failed'; ask: HomeGroupActionAsk; at: 'preview' | 'run' | 'result' };

const expiresAt = (held: HomeGroupActionHeld) => Date.parse(held.preview.expires);

/** Where a command in progress is drawn: the group it is about; null when nothing is. */
export function homeGroupActionPlace(state: HomeGroupActionState): string | null {
  switch (state.status) {
    case 'idle':
      return null;
    case 'previewing':
    case 'refused':
    case 'failed':
      return state.ask.group;
    default:
      return state.held.ask.group;
  }
}

/**
 * The owner's commands to one Home box's groups: preview one, run what the preview showed, read how it went. One at a
 * time. A new box or another person starts afresh: nothing held for one is ever sent to another.
 */
export function useHomeGroupAction(api: HomeAppApi | null, at: { box: string; person: string }) {
  const qc = useQueryClient();
  const { box, person } = at;
  const heldHere = useCallback((): HomeGroupActionHeld | null => {
    const p = qc.getQueryData<HomeGroupActionHeld | null>(LOST_KEY) ?? null;
    return p && p.box === box && p.person === person ? p : null;
  }, [qc, box, person]);
  const [now, setNow] = useState(() => Date.now());
  const [state, setState] = useState<HomeGroupActionState>(() => {
    const p = heldHere();
    return p ? { status: 'lost', held: p, expired: Date.now() >= expiresAt(p) } : { status: 'idle' };
  });
  const inFlight = useRef(false);
  const who = useRef(`${box}\n${person}`);
  useEffect(() => {
    qc.setQueryDefaults(LOST_KEY, { gcTime: LOST_KEPT_MS, staleTime: Number.POSITIVE_INFINITY });
  }, [qc]);
  useEffect(() => {
    const key = `${box}\n${person}`;
    if (who.current === key) return;
    who.current = key;
    inFlight.current = false;
    const p = heldHere();
    setState(p ? { status: 'lost', held: p, expired: Date.now() >= expiresAt(p) } : { status: 'idle' });
  }, [box, person, heldHere]);

  // A held preview runs out on time: the page stops offering its run then.
  const held = state.status === 'preview' || state.status === 'lost' ? state.held : null;
  const until = held ? expiresAt(held) : null;
  useEffect(() => {
    if (until === null) return;
    const id = setTimeout(() => setNow(Date.now()), Math.max(0, until - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [until]);
  const shown: HomeGroupActionState =
    (state.status === 'preview' || state.status === 'lost') && !state.expired && now >= expiresAt(state.held)
      ? { ...state, expired: true }
      : state;

  const keep = useCallback((p: HomeGroupActionHeld | null) => qc.setQueryData(LOST_KEY, p), [qc]);
  const still = useCallback((key: string) => who.current === key, []);

  /** Asks what the command would send now. Sends nothing. */
  const preview = useCallback(
    async (ask: HomeGroupActionAsk, revision: number): Promise<HomeGroupActionState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const key = `${box}\n${person}`;
      inFlight.current = true;
      setState({ status: 'previewing', ask });
      let next: HomeGroupActionState;
      try {
        const out = (await api.call(
          CALL,
          homeGroupActionPreviewInput(revision, { group: ask.group, version: ask.version }, ask.set),
        )) as GroupActionsOutput;
        if (!still(key)) return { status: 'idle' };
        if (out.status === 'preview') {
          next = {
            status: 'preview',
            held: { box, person, ask, preview: out, request: homeGroupActionRequest() },
            expired: false,
          };
          setNow(Date.now());
        } else if (out.status === 'refused') {
          readHomeGroupsAgain(qc);
          next = { status: 'refused', ask, why: out.why, at: 'preview' };
        } else next = { status: 'failed', ask, at: 'preview' };
      } catch {
        if (!still(key)) return { status: 'idle' };
        next = { status: 'failed', ask, at: 'preview' };
      } finally {
        if (still(key)) inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, person, qc, still],
  );

  /** What an answer to a run or a read of it means for the page. */
  const settle = useCallback(
    (h: HomeGroupActionHeld, out: GroupActionsOutput, at: 'run' | 'result'): HomeGroupActionState => {
      if (
        out.status === 'ran' &&
        homeGroupActionRanHolds(out, { request: h.request, group: h.ask.group, set: h.ask.set })
      ) {
        keep(null);
        return { status: 'ran', held: h, ran: out };
      }
      if (out.status === 'refused') {
        keep(null);
        if (out.why === 'stale') readHomeGroupsAgain(qc);
        const late =
          out.why === 'unknown_request' && h.sent !== undefined && Date.now() - h.sent >= RESULTS_KEPT_MS;
        return { status: 'refused', ask: h.ask, why: out.why, at, ...(late && { late }) };
      }
      // An answer that doesn't say how this run went leaves it unknown: kept, so the owner can read it back.
      keep(h);
      return { status: 'lost', held: h, expired: Date.now() >= expiresAt(h) };
    },
    [keep, qc],
  );

  const send = useCallback(
    async (h: HomeGroupActionHeld): Promise<HomeGroupActionState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const key = `${box}\n${person}`;
      if (h.box !== box || h.person !== person) return { status: 'idle' };
      const input = groupActionRunInput(
        {
          box: h.box,
          group: h.preview.group,
          set: h.preview.set,
          confirm: h.preview.confirm,
          expires: h.preview.expires,
        },
        { box, group: h.ask.group, set: h.ask.set },
        Date.now(),
        h.request,
      );
      if (!input) {
        setNow(Date.now());
        const next: HomeGroupActionState =
          state.status === 'lost'
            ? { status: 'lost', held: h, expired: true }
            : { status: 'preview', held: h, expired: true };
        setState(next);
        return next;
      }
      const sending: HomeGroupActionHeld = { ...h, sent: h.sent ?? Date.now() };
      keep(sending);
      inFlight.current = true;
      setState({ status: 'running', held: sending });
      let next: HomeGroupActionState;
      try {
        const out = (await api.call(CALL, input)) as GroupActionsOutput;
        if (!still(key)) return { status: 'idle' };
        next = settle(sending, out, 'run');
      } catch (error) {
        if (!still(key)) return { status: 'idle' };
        if (answerLost(error))
          next = { status: 'lost', held: sending, expired: Date.now() >= expiresAt(sending) };
        else {
          keep(null);
          next = { status: 'failed', ask: h.ask, at: 'run' };
        }
      } finally {
        if (still(key)) inFlight.current = false;
      }
      setState(next);
      return next;
    },
    [api, box, person, keep, settle, state.status, still],
  );

  /** Runs what the preview showed, once, while its token holds and the preview adds up. */
  const run = useCallback(async () => {
    if (state.status !== 'preview') return { status: 'idle' } as HomeGroupActionState;
    const h = state.held;
    if (!homeGroupActionPreviewHolds(h.preview, h.ask)) return state;
    return send(h);
  }, [state, send]);

  /** Sends the lost run again, exactly as it was, while its token holds. */
  const retry = useCallback(async () => {
    if (state.status !== 'lost') return { status: 'idle' } as HomeGroupActionState;
    return send(state.held);
  }, [state, send]);

  /** Reads how the run went now, by its request id: after a lost answer, or to see members that hadn't reported. */
  const check = useCallback(async (): Promise<HomeGroupActionState> => {
    if (!api || inFlight.current) return { status: 'idle' };
    if (state.status !== 'ran' && state.status !== 'lost') return state;
    const h = state.held;
    const before = state.status === 'ran' ? state.ran : null;
    const key = `${box}\n${person}`;
    inFlight.current = true;
    setState({ status: 'checking', held: h, ran: before });
    let next: HomeGroupActionState;
    try {
      const out = (await api.call(CALL, { action: 'result', request: h.request })) as GroupActionsOutput;
      if (!still(key)) return { status: 'idle' };
      next =
        before && out.status === 'refused' && out.why === 'unknown_request'
          ? // The box no longer keeps a run it answered: what it said then stays shown.
            { status: 'ran', held: h, ran: before }
          : settle(h, out, 'result');
    } catch (error) {
      if (!still(key)) return { status: 'idle' };
      next = before
        ? { status: 'ran', held: h, ran: before }
        : answerLost(error)
          ? { status: 'lost', held: h, expired: Date.now() >= expiresAt(h) }
          : { status: 'failed', ask: h.ask, at: 'result' };
    } finally {
      if (still(key)) inFlight.current = false;
    }
    setState(next);
    return next;
  }, [api, box, person, settle, state, still]);

  /** Leaves the flow: a held preview is dropped and a lost run forgotten (the group is read again). */
  const reset = useCallback(() => {
    if (inFlight.current) return;
    if (state.status === 'lost') {
      keep(null);
      readHomeGroupsAgain(qc);
    }
    setState({ status: 'idle' });
  }, [state.status, keep, qc]);

  return {
    state: shown,
    preview,
    run,
    retry,
    check,
    reset,
    busy: shown.status === 'previewing' || shown.status === 'running' || shown.status === 'checking',
  };
}

/* A group as ordinary steps -------------------------------------------------------------------------------------- */

export type HomeGroupExpansionState =
  | { status: 'idle' }
  | { status: 'expanding'; ask: HomeGroupActionAsk }
  | { status: 'expansion'; ask: HomeGroupActionAsk; expansion: GroupExpansion; slots: number }
  | { status: 'refused'; ask: HomeGroupActionAsk; why: GroupActionsRefusal }
  | { status: 'failed'; ask: HomeGroupActionAsk };

/**
 * The group's command as ordinary steps, for a new automation (every step free). Changes nothing; `give` hands steps
 * that hold up to the automation editor for this Home box and this owner.
 */
export function useHomeGroupExpansion(api: HomeAppApi | null, at: { box: string; person: string }) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeGroupExpansionState>({ status: 'idle' });
  const inFlight = useRef(false);
  const who = useRef(`${at.box}\n${at.person}`);
  useEffect(() => {
    qc.setQueryDefaults(STEPS_KEY, { gcTime: HOME_GROUP_STEPS_KEPT_MS, staleTime: Number.POSITIVE_INFINITY });
  }, [qc]);
  useEffect(() => {
    const key = `${at.box}\n${at.person}`;
    if (who.current === key) return;
    who.current = key;
    inFlight.current = false;
    setState({ status: 'idle' });
  }, [at.box, at.person]);
  const expand = useCallback(
    async (ask: HomeGroupActionAsk, revision: number, slots?: number) => {
      if (!api || inFlight.current) return;
      const key = who.current;
      const input = homeGroupActionExpandInput(
        revision,
        { group: ask.group, version: ask.version },
        ask.set,
        slots,
      );
      inFlight.current = true;
      setState({ status: 'expanding', ask });
      let next: HomeGroupExpansionState;
      try {
        const out = (await api.call(CALL, input)) as GroupActionsOutput;
        if (who.current !== key) return;
        if (out.status === 'expansion')
          next = { status: 'expansion', ask, expansion: out, slots: input.slots };
        else if (out.status === 'refused') {
          if (out.why === 'stale') readHomeGroupsAgain(qc);
          next = { status: 'refused', ask, why: out.why };
        } else next = { status: 'failed', ask };
      } catch {
        if (who.current !== key) return;
        next = { status: 'failed', ask };
      } finally {
        if (who.current === key) inFlight.current = false;
      }
      setState(next);
    },
    [api, qc],
  );
  /** Hands the expansion's steps to the editor; false when they don't hold up (nothing is handed). */
  const give = useCallback((): boolean => {
    if (state.status !== 'expansion') return false;
    const { ask, expansion, slots } = state;
    if (!homeGroupExpansionHolds(expansion, { ...ask, slots })) return false;
    const handoff: HomeGroupStepsHandoff = {
      box: at.box,
      person: at.person,
      group: expansion.group,
      name: ask.name,
      version: expansion.version,
      set: expansion.set,
      steps: expansion.steps.map((s) => ({ ...s })),
      at: Date.now(),
    };
    qc.setQueryData(STEPS_KEY, handoff);
    return true;
  }, [state, at.box, at.person, qc]);
  const reset = useCallback(() => {
    if (!inFlight.current) setState({ status: 'idle' });
  }, []);
  return { state, expand, give, reset, busy: state.status === 'expanding' };
}

/**
 * The steps a group handed to the new automation editor for this Home box and owner, taken once: the editor starts with
 * them, and they are gone from the cache, so opening a new automation again starts empty.
 */
export function useHomeGroupStepsTaken(
  at: { box: string | null | undefined; person: string | null | undefined },
  enabled = true,
): HomeGroupStepsHandoff | null {
  const qc = useQueryClient();
  const [taken] = useState<HomeGroupStepsHandoff | null>(() => {
    if (!enabled || !at.box) return null;
    const h = qc.getQueryData<HomeGroupStepsHandoff | null>(STEPS_KEY) ?? null;
    return homeGroupStepsFor(h, { box: at.box, person: at.person, now: Date.now() }) ? h : null;
  });
  useEffect(() => {
    if (taken) qc.setQueryData(STEPS_KEY, null);
  }, [qc, taken]);
  return taken;
}

/* Comparing an automation with the group now --------------------------------------------------------------------- */

/** How an automation's set steps stand against the group now; read only when there are steps to compare. */
export function useHomeGroupDrift(
  api: HomeAppApi | null,
  group: string | null,
  steps: readonly GroupSetStep[] | null,
) {
  const input = group && steps ? homeGroupDriftInput(group, steps) : null;
  return useQuery({
    queryKey: homeAppQueryKey(CALL, input ?? { action: 'drift', group, steps: [] }),
    queryFn: async () => {
      if (!api || !input) throw unreachable();
      const out = (await api.call(CALL, input)) as GroupActionsOutput;
      if (out.status === 'refused') throw new HomeGroupActionsRefused(out.why, out.revision);
      if (out.status !== 'drift' || out.group !== input.group)
        throw new HomeBoxV2Error({ code: 'invalid_input', paths: ['status'] });
      return out;
    },
    enabled: api !== null && input !== null,
    retry: (n, error) =>
      !(error instanceof HomeBoxV2Error) && !(error instanceof HomeGroupActionsRefused) && n < 1,
  });
}
