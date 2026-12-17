/**
 * The owner's online accounts in React (Home API 2.35, `online`, `online.set`): the accounts read while the owner is
 * connected on the home network or the box's own Link, and the owner's changes one at a time. Works in React DOM and
 * React Native; `onlineAccounts.ts` turns what it reads into words.
 *
 * Every change names the revision the owner saw, so the Home box refuses one made on an old view (`stale`) and nothing
 * changes. A change is sent once per press and never again by itself: when its answer doesn't come, the accounts are
 * read again and shown as they are, and the owner decides again from there. Sending the same change at the same
 * revision a second time could only be refused, and a new revision is a new decision, so there is no Try again.
 * Leaving the owner's own routes, or the owner's role, forgets what was read: nothing shows where it may not be read.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HomeApiVersion,
  HomeRole,
  HomeRoute,
  OnlineAccountRow,
  OnlineOutput,
  OnlineSetRefusal,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  type HomeOnlineAccess,
  type HomeOnlineChange,
  homeOnlineAccess,
  homeOnlineSetInput,
} from './onlineAccounts';
import { homeAppQueryKey } from './reactBase';

export const HOME_ONLINE_KEY = homeAppQueryKey('online', {});
/** The clock moves on this often while accounts show, so consent and readings stop counting as current on time. */
export const HOME_ONLINE_TICK_MS = 30_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

/** Refusals are answers: a read tries once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** Errors that leave it unknown whether the Home box got the change. */
function answerLost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

export interface HomeOnlineOptions {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the session open now; null while it isn't. */
  route: HomeRoute | null | undefined;
  connected: boolean;
  enabled?: boolean;
}

/**
 * The accounts as the owner may read them now. Asked only for the owner, connected on the home network or the box's own
 * Link, from 2.35; otherwise nothing is asked and `data` is null. Nothing reads again by itself: Read again does.
 */
export function useHomeOnline(api: HomeAppApi | null, o: HomeOnlineOptions) {
  const qc = useQueryClient();
  const access: HomeOnlineAccess = homeOnlineAccess(o.version, o);
  const shown = access.view === 'shown';
  const read = api !== null && shown && o.enabled !== false;
  const query = useQuery({
    queryKey: HOME_ONLINE_KEY,
    queryFn: async (): Promise<OnlineOutput> => {
      if (!api) throw unreachable();
      return api.call('online', {});
    },
    enabled: read,
    retry: retryReadOnce,
  });
  // Off the owner's own routes, or no longer the owner: what was read goes, not only out of sight.
  const forget = access.view === 'hidden' || (access.view === 'away' && access.why === 'route');
  useEffect(() => {
    if (forget) qc.removeQueries({ queryKey: HOME_ONLINE_KEY });
  }, [forget, qc]);
  const [now, setNow] = useState(() => Date.now());
  // A new answer is judged against the clock as it is now, and the clock moves on while accounts show.
  useEffect(() => {
    if (query.dataUpdatedAt > 0) setNow(Date.now());
  }, [query.dataUpdatedAt]);
  useEffect(() => {
    if (!shown) return;
    const id = setInterval(() => setNow(Date.now()), HOME_ONLINE_TICK_MS);
    return () => clearInterval(id);
  }, [shown]);
  const data = shown ? (query.data ?? null) : null;
  return {
    access,
    /** The last answer while the owner may see it; null before it, and wherever they may not. */
    data,
    /** The first read hasn't answered yet. */
    loading: read && query.isPending && query.fetchStatus !== 'idle',
    /** The read failed and nothing is held to show. */
    error: shown && data === null ? query.error : null,
    /** A read is under way: changes wait for it, so each names the revision now. */
    reading: query.isFetching,
    readAgain: useCallback(() => {
      setNow(Date.now());
      void qc.invalidateQueries({ queryKey: HOME_ONLINE_KEY });
    }, [qc]),
    now,
  };
}

export type HomeOnlineChangeState =
  | { status: 'idle' }
  | { status: 'sending'; change: HomeOnlineChange }
  /** Done: the account as it is now (null after the box-wide switch or forgetting). */
  | { status: 'done'; change: HomeOnlineChange; account: OnlineAccountRow | null; revision: string }
  /** Nothing changed; the accounts are read again. */
  | { status: 'refused'; change: HomeOnlineChange; why: OnlineSetRefusal }
  /** No answer came: unknown whether it changed. The accounts are read again; nothing is sent again by itself. */
  | { status: 'lost'; change: HomeOnlineChange }
  /** The Home box answered with an error: nothing changed. */
  | { status: 'failed'; change: HomeOnlineChange; error: unknown };

/**
 * The owner's changes to one Home box's online accounts, one at a time, each at the revision the owner saw. Every
 * outcome reads the accounts again. Switching Home box forgets what was said. `send` resolves to the state its answer
 * left, so a page closes its form only once the change was done.
 */
export function useHomeOnlineChange(api: HomeAppApi | null, box: string) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeOnlineChangeState>({ status: 'idle' });
  const inFlight = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    if (boxRef.current === box) return;
    boxRef.current = box;
    setState({ status: 'idle' });
  }, [box]);

  const send = useCallback(
    async (change: HomeOnlineChange, revision: string): Promise<HomeOnlineChangeState> => {
      if (!api || inFlight.current) return { status: 'idle' };
      const from = box;
      inFlight.current = true;
      setState({ status: 'sending', change });
      let next: HomeOnlineChangeState;
      try {
        const out = await api.call('online.set', homeOnlineSetInput(change, revision));
        next =
          out.status === 'done'
            ? { status: 'done', change, account: out.account, revision: out.revision }
            : { status: 'refused', change, why: out.why };
      } catch (error) {
        next = answerLost(error) ? { status: 'lost', change } : { status: 'failed', change, error };
      } finally {
        inFlight.current = false;
      }
      if (boxRef.current !== from) return { status: 'idle' };
      void qc.invalidateQueries({ queryKey: HOME_ONLINE_KEY });
      setState(next);
      return next;
    },
    [api, box, qc],
  );

  return {
    state,
    send,
    /** Clears a shown answer; one being sent stays. */
    dismiss: useCallback(() => setState((s) => (s.status === 'sending' ? s : { status: 'idle' })), []),
    sending: state.status === 'sending',
  };
}
