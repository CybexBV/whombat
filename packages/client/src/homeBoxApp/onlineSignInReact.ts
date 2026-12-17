/**
 * The owner signs an online account in, in React (Home API 2.42, `online.signIn`): one sign-in at a time, started,
 * checked and cancelled only when the owner presses for it. Works in React DOM and React Native; `onlineSignIn.ts` turns
 * what it holds into words.
 *
 * - **Nothing by itself.** Nothing is polled, retried or sent again: a check goes when the owner presses Check now,
 *   and not before the Home box said it may (`checkAfter`). A lost answer is said, and the owner decides again. The one
 *   timer only moves the clock the sheet shows, so the code goes when it runs out; it never calls the Home box.
 * - **The code lives in this hook's state alone.** Never in the query cache, storage or a log. It goes when the sign-in
 *   ends, is cancelled or runs out, and the moment the Home box, the session, the route or the person's role changes.
 * - **Every answer is bound** to the step that asked it, the session it was asked in, the account and, for a start, the
 *   accounts' revision the owner saw: an answer for anything else is dropped, with its code.
 */
import { useQueryClient } from '@tanstack/react-query';
import {
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  type OnlineAccountRow,
  type OnlineProvider,
  type OnlineReadScope,
  type OnlineSignInInput,
  OnlineSignInInput as OnlineSignInInputSchema,
  type OnlineSignInOutput,
  onlineSignInAnswers,
  onlineSignInRouteAllowed,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { HOME_ONLINE_KEY } from './onlineAccountsReact';
import {
  type HomeOnlineSignInCode,
  type HomeOnlineSignInSaid,
  homeOnlineSignInCode,
  homeOnlineSignInPending,
  homeOnlineSignInReadsAgain,
  homeOnlineSignInSpoken,
} from './onlineSignIn';

/** How often the sheet's clock moves while a code shows: its countdown, and the code going when it runs out (tests shorten it). */
export const HOME_ONLINE_SIGN_IN_TICK = { ms: 1_000 };

/** The account a sign-in is for, as the owner chose it. */
export interface HomeOnlineSignInFor {
  account: string;
  provider: OnlineProvider;
  label: string;
  /** Exactly the account's own read scopes. */
  scopes: readonly OnlineReadScope[];
}

export interface HomeOnlineSignInOptions {
  /** The Home box. Another one forgets everything. */
  box: string;
  /**
   * The open session: anything that is a new value for each new session (the connection's open state); null while
   * none is open. A new one forgets the code.
   */
  session: unknown;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  route: HomeRoute | null | undefined;
  /** The accounts' revision the owner sees now; null before the accounts were read. */
  revision: string | null;
}

export type HomeOnlineSignInState =
  /** Nothing pending; what the last sign-in came to, if anything. */
  | { step: 'ready'; for: HomeOnlineSignInFor | null; said: HomeOnlineSignInSaid | null }
  | { step: 'starting'; for: HomeOnlineSignInFor }
  /** A code to show, checked only when the owner asks (`checking` while a check is out). */
  | {
      step: 'code';
      for: HomeOnlineSignInFor;
      code: HomeOnlineSignInCode;
      checking: boolean;
      said: HomeOnlineSignInSaid | null;
    }
  /** The code is gone already; the cancel is on its way. */
  | { step: 'cancelling'; for: HomeOnlineSignInFor }
  /** Signed in: the account as it is now. */
  | { step: 'signed_in'; for: HomeOnlineSignInFor; account: OnlineAccountRow; revision: string };

const READY: HomeOnlineSignInState = { step: 'ready', for: null, said: null };

/** Errors that leave it unknown whether the Home box got the step. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/** Whether the asker may sign in here at all: the owner, at 2.42 or later, connected on the home network. */
function askerMay(o: HomeOnlineSignInOptions): boolean {
  return (
    homeOnlineSignInSpoken(o.version) &&
    o.role === 'owner' &&
    o.session !== null &&
    o.session !== undefined &&
    !!o.route &&
    onlineSignInRouteAllowed(o.route)
  );
}

/**
 * One Home box's sign-in of an online account, for its owner. `start` asks for a code for one account at the revision
 * seen, `check` asks whether the owner finished at the provider, `cancel` drops it; each goes once per press.
 */
export function useHomeOnlineSignIn(api: HomeAppApi | null, o: HomeOnlineSignInOptions) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeOnlineSignInState>(READY);
  const [now, setNow] = useState(() => Date.now());
  // Every step takes a new turn: an answer for an earlier turn, or from another session, is dropped.
  const turn = useRef(0);
  const sameSession = useRef<(() => boolean) | null>(null);
  const live = useRef(true);
  const revision = useRef(o.revision);
  revision.current = o.revision;
  const may = askerMay(o);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      turn.current++;
    };
  }, []);

  // Another Home box, session, route, role or Home API: what this sign-in held goes at once, code first.
  const where = `${o.box}|${o.role ?? ''}|${o.route ?? ''}|${o.version?.major ?? ''}.${o.version?.minor ?? ''}`;
  const placed = useRef({ where, session: o.session });
  useEffect(() => {
    const was = placed.current;
    if (was.where === where && Object.is(was.session, o.session)) return;
    placed.current = { where, session: o.session };
    turn.current++;
    sameSession.current = null;
    setState((s) =>
      s.step === 'code' || s.step === 'starting' || s.step === 'cancelling'
        ? { step: 'ready', for: s.for, said: { kind: 'session' } }
        : READY,
    );
  }, [where, o.session]);

  // The clock moves while a code shows or a wait is said; the code goes when it runs out or its session ends.
  const ticking =
    state.step === 'code' ||
    (state.step === 'ready' && state.said?.kind === 'failed' && state.said.retryAt !== null);
  const current = useRef(state);
  current.current = state;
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
        setState({ step: 'ready', for: s.for, said: { kind: 'session' } });
      } else if (at >= s.code.expires) {
        turn.current++;
        setState({ step: 'ready', for: s.for, said: { kind: 'ended', why: 'expired' } });
      }
    };
    tick();
    const id = setInterval(tick, HOME_ONLINE_SIGN_IN_TICK.ms);
    return () => clearInterval(id);
  }, [ticking]);

  const readAgain = useCallback(() => void qc.invalidateQueries({ queryKey: HOME_ONLINE_KEY }), [qc]);

  /** Sends one step; null when its answer no longer counts (another step, another session, or gone). */
  const ask = useCallback(
    async (
      input: OnlineSignInInput,
    ): Promise<
      { ok: true; out: OnlineSignInOutput } | { ok: false; lost: boolean; error: unknown } | null
    > => {
      if (!api) return null;
      const mine = ++turn.current;
      const session = sameSession.current;
      // Only what the contract takes goes out: a start, a check or a cancel, and nothing riding along.
      const sent = OnlineSignInInputSchema.parse(input);
      let result: { ok: true; out: OnlineSignInOutput } | { ok: false; lost: boolean; error: unknown };
      try {
        const out = await api.call('online.signIn', sent);
        result = { ok: true, out };
      } catch (error) {
        result = { ok: false, lost: answerLost(error), error };
      }
      if (!live.current || mine !== turn.current) return null;
      if (session && !session()) return null;
      if (result.ok && !onlineSignInAnswers(input, result.out)) return { ok: false, lost: true, error: null };
      return result;
    },
    [api],
  );

  const settle = useCallback(
    (forAccount: HomeOnlineSignInFor, said: HomeOnlineSignInSaid) => {
      sameSession.current = null;
      setState({ step: 'ready', for: forAccount, said });
      if (homeOnlineSignInReadsAgain(said)) readAgain();
    },
    [readAgain],
  );

  const start = useCallback(
    async (forAccount: HomeOnlineSignInFor) => {
      if (!api || !may || o.revision === null) return;
      if (state.step === 'starting' || state.step === 'code' || state.step === 'cancelling') return;
      // A start asks for exactly the account's read scopes; an account without one can't be signed in.
      if (forAccount.scopes.length === 0) {
        settle(forAccount, { kind: 'refused', why: 'scope_mismatch' });
        return;
      }
      const seen = o.revision;
      const input: OnlineSignInInput = {
        action: 'start',
        revision: seen,
        account: forAccount.account,
        scopes: [...forAccount.scopes],
      };
      // The session the code belongs to: it is dropped the moment that session isn't the one open.
      sameSession.current = api.reviewSession?.() ?? null;
      setState({ step: 'starting', for: forAccount });
      const got = await ask(input);
      if (got === null) return;
      if (!got.ok) {
        settle(
          forAccount,
          got.lost
            ? { kind: 'lost', during: 'start' }
            : { kind: 'failed', failure: 'bad_response', retryAt: null },
        );
        return;
      }
      const out = got.out;
      if (out.status === 'started') {
        // A code from a start at a revision the owner no longer sees is dropped: here it is as it is now.
        const code =
          revision.current === seen ? homeOnlineSignInCode(input, out, forAccount, Date.now()) : null;
        if (!code) {
          settle(
            forAccount,
            revision.current === seen
              ? { kind: 'failed', failure: 'bad_response', retryAt: null }
              : { kind: 'refused', why: 'stale' },
          );
          return;
        }
        setNow(Date.now());
        setState({ step: 'code', for: forAccount, code, checking: false, said: null });
      } else if (out.status === 'failed') {
        settle(forAccount, { kind: 'failed', failure: out.failure, retryAt: out.retryAt });
      } else if (out.status === 'refused') {
        settle(forAccount, { kind: 'refused', why: out.why });
      } else {
        settle(forAccount, { kind: 'lost', during: 'start' });
      }
    },
    [api, may, o.revision, state.step, ask, settle],
  );

  const check = useCallback(async () => {
    if (state.step !== 'code' || state.checking) return;
    const at = Date.now();
    if (at < state.code.checkAfter || at >= state.code.expires) return;
    const { code } = state;
    const forAccount = state.for;
    const input: OnlineSignInInput = { action: 'check', handle: code.handle };
    setState({ ...state, checking: true });
    const got = await ask(input);
    if (got === null) return;
    const keep = (said: HomeOnlineSignInSaid, next: HomeOnlineSignInCode = code) =>
      setState({ step: 'code', for: forAccount, code: next, checking: false, said });
    if (!got.ok) {
      if (got.lost) keep({ kind: 'lost', during: 'check' });
      else settle(forAccount, { kind: 'ended', why: 'bad_response' });
      return;
    }
    const out = got.out;
    switch (out.status) {
      case 'pending':
        setNow(Date.now());
        keep({ kind: 'pending', wait: out.failure }, homeOnlineSignInPending(code, out, Date.now()));
        return;
      case 'signed_in':
        if (out.account.account !== code.account) {
          keep({ kind: 'lost', during: 'check' });
          return;
        }
        sameSession.current = null;
        setState({ step: 'signed_in', for: forAccount, account: out.account, revision: out.revision });
        readAgain();
        return;
      case 'ended':
        if (out.account !== code.account) {
          keep({ kind: 'lost', during: 'check' });
          return;
        }
        settle(forAccount, { kind: 'ended', why: out.why });
        return;
      case 'refused':
        settle(
          forAccount,
          out.why === 'unknown_handle'
            ? { kind: 'ended', why: 'unknown_handle' }
            : { kind: 'refused', why: out.why },
        );
        return;
      default:
        keep({ kind: 'lost', during: 'check' });
    }
  }, [state, ask, settle, readAgain]);

  const cancel = useCallback(async () => {
    if (state.step !== 'code') return;
    const forAccount = state.for;
    const input: OnlineSignInInput = { action: 'cancel', handle: state.code.handle };
    // The code goes now: whatever the answer, the owner is done with it.
    setState({ step: 'cancelling', for: forAccount });
    const got = await ask(input);
    if (got === null) return;
    if (!got.ok) {
      settle(forAccount, got.lost ? { kind: 'lost', during: 'cancel' } : { kind: 'cancelled' });
      return;
    }
    const out = got.out;
    settle(
      forAccount,
      out.status === 'cancelled'
        ? { kind: 'cancelled' }
        : out.status === 'refused' && out.why === 'unknown_handle'
          ? { kind: 'ended', why: 'unknown_handle' }
          : out.status === 'refused'
            ? { kind: 'refused', why: out.why }
            : { kind: 'lost', during: 'cancel' },
    );
  }, [state, ask, settle]);

  /** Clears what was said; a sign-in under way stays. */
  const dismiss = useCallback(() => {
    setState((s) => (s.step === 'ready' || s.step === 'signed_in' ? READY : s));
  }, []);

  const code = state.step === 'code' ? state.code : null;
  const retryAt =
    state.step === 'ready' && state.said?.kind === 'failed' && state.said.retryAt
      ? Date.parse(state.said.retryAt)
      : null;
  return {
    state,
    now,
    /** The owner may start a sign-in here now (each account's own offer says whether for that account). */
    mayStart:
      !!api &&
      may &&
      o.revision !== null &&
      state.step !== 'starting' &&
      state.step !== 'code' &&
      state.step !== 'cancelling' &&
      !(retryAt !== null && Number.isFinite(retryAt) && now < retryAt),
    mayCheck:
      code !== null &&
      state.step === 'code' &&
      !state.checking &&
      now >= code.checkAfter &&
      now < code.expires,
    mayCancel: code !== null,
    start,
    check,
    cancel,
    dismiss,
  };
}
