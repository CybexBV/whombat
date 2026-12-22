/**
 * The safety sensors in React (Home API 2.59), the same on the web and the phone: what Home says about them, read again
 * when it says so and more often while something goes off; “I know”; a test; and the setup with its save. Nothing is
 * sent again by itself: an answer that doesn't come reads the detectors again and the person looks first.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeApiVersion, HomeRole, SafetyOutput, SafetySetupOutput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';
import {
  type HomeSafetyDraft,
  homeSafetyDefaults,
  homeSafetyDraftChanged,
  homeSafetyDraftNow,
  homeSafetyDraftOf,
  homeSafetySaveInput,
  homeSafetySaveRefusal,
  homeSafetySetUp,
  homeSafetySpoken,
  homeSafetyUrgent,
  homeSafetyWords,
} from './safety';

export const HOME_SAFETY_KEY = homeAppQueryKey('safety', {});
export const HOME_SAFETY_SETUP_KEY = homeAppQueryKey('safety.setup', {});
/** Home says when something changes; this is for a message that got lost, and for times that move on. */
export const HOME_SAFETY_READ_MS = 60_000;
export const HOME_SAFETY_READ_URGENT_MS = 10_000;
/** While someone stands at a detector with a finger on its button. */
export const HOME_SAFETY_READ_TEST_MS = 3_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
const retry = (count: number, error: unknown) => !(error instanceof HomeBoxV2Error) && count < 1;

/** The open Home box, as the safety parts need it. */
export interface HomeSafetyPlace {
  app: HomeAppApi | null;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  connected: boolean;
}

/**
 * The safety sensors. While the session is away the last answer stays, a warning with it: a page that goes blank would
 * read as “it is over”.
 */
export function useHomeSafety(place: HomeSafetyPlace) {
  const spoken = homeSafetySpoken(place.version);
  const read = place.app !== null && spoken && place.connected;
  const query = useQuery({
    queryKey: HOME_SAFETY_KEY,
    queryFn: async (): Promise<SafetyOutput> => {
      if (!place.app) throw unreachable();
      return place.app.call('safety', {});
    },
    enabled: read,
    retry,
    staleTime: 5_000,
    refetchInterval: (q) => {
      if (!read) return false;
      const testing = q.state.data?.sensors.some((s) => s.testingUntil !== null);
      if (testing) return HOME_SAFETY_READ_TEST_MS;
      return homeSafetyUrgent(q.state.data) ? HOME_SAFETY_READ_URGENT_MS : HOME_SAFETY_READ_MS;
    },
  });
  const refetch = query.refetch;
  return {
    spoken,
    safety: query.data ?? null,
    error: query.data === undefined ? query.error : null,
    readAgain: useCallback(() => void refetch(), [refetch]),
  };
}

export type HomeSafetyAsked =
  | { status: 'idle' }
  | { status: 'asking'; id: string }
  | { status: 'refused'; id: string; text: string }
  | { status: 'lost'; id: string };

/** “I know” and a detector's test, one at a time; `id` is the warning's or the detector's. */
export function useHomeSafetyAsk(app: HomeAppApi | null, locale?: string | null) {
  const qc = useQueryClient();
  const [state, setState] = useState<HomeSafetyAsked>({ status: 'idle' });
  const busy = useRef(false);
  const run = useCallback(
    async (id: string, ask: (app: HomeAppApi) => Promise<string | null>) => {
      if (!app || busy.current) return;
      busy.current = true;
      setState({ status: 'asking', id });
      let next: HomeSafetyAsked;
      try {
        const refused = await ask(app);
        next = refused === null ? { status: 'idle' } : { status: 'refused', id, text: refused };
      } catch {
        next = { status: 'lost', id };
      } finally {
        busy.current = false;
      }
      setState(next);
      void qc.invalidateQueries({ queryKey: HOME_SAFETY_KEY });
    },
    [app, qc],
  );
  const words = homeSafetyWords(locale).refused;
  return {
    state,
    know: (alarm: string) =>
      run(alarm, async (a) => {
        const out = await a.call('safety.answer', { alarm });
        // Someone was first, or it is over: the page reads it again and shows that, which is no failure.
        return out.status === 'refused' && out.why === 'gone' ? words.gone : null;
      }),
    test: (sensor: string, on: boolean) =>
      run(sensor, async (a) => {
        const out = await a.call('safety.test', { sensor, on });
        return out.status === 'refused' ? words[out.why] : null;
      }),
    dismiss: useCallback(() => setState((s) => (s.status === 'asking' ? s : { status: 'idle' })), []),
  };
}

export type HomeSafetySaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved' }
  | { status: 'refused'; text: string }
  | { status: 'lost' };

/** The setup for owners and admins, with the draft the person changes. A new revision never replaces their draft. */
export function useHomeSafetySetup(place: HomeSafetyPlace, locale?: string | null) {
  const qc = useQueryClient();
  const read =
    place.app !== null && place.connected && homeSafetySpoken(place.version) && homeSafetySetUp(place.role);
  const query = useQuery({
    queryKey: HOME_SAFETY_SETUP_KEY,
    queryFn: async (): Promise<SafetySetupOutput> => {
      if (!place.app) throw unreachable();
      return place.app.call('safety.setup', {});
    },
    enabled: read,
    retry,
    staleTime: 0,
  });
  const setup = query.data ?? null;
  const [edited, setDraft] = useState<{ draft: HomeSafetyDraft; base: SafetySetupOutput } | null>(null);
  const [state, setState] = useState<HomeSafetySaveState>({ status: 'idle' });
  const saving = useRef(false);
  // Another person's draft is never this one's to save.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only who asks matters here
  useEffect(() => {
    setDraft(null);
    setState({ status: 'idle' });
  }, [place.role, place.app]);
  const draft = useMemo(
    () =>
      !setup
        ? null
        : edited
          ? homeSafetyDraftNow(edited.draft, edited.base, setup)
          : homeSafetyDraftOf(setup),
    [edited, setup],
  );
  const changed = !!setup && !!draft && homeSafetyDraftChanged(setup, draft);
  const edit = useCallback(
    (next: HomeSafetyDraft | null) => {
      setState({ status: 'idle' });
      setDraft(next && setup ? { draft: next, base: setup } : null);
    },
    [setup],
  );
  const save = useCallback(async () => {
    if (!place.app || !setup || !draft || saving.current) return;
    const input = homeSafetySaveInput(setup.revision, draft);
    if (!input) return;
    saving.current = true;
    setState({ status: 'saving' });
    try {
      const out = await place.app.call('safety.save', input);
      if (out.status === 'saved') {
        setDraft(null);
        setState({ status: 'saved' });
      } else setState({ status: 'refused', text: homeSafetySaveRefusal(out, draft, locale) });
    } catch {
      setState({ status: 'lost' });
    } finally {
      saving.current = false;
      void qc.invalidateQueries({ queryKey: HOME_SAFETY_SETUP_KEY });
      void qc.invalidateQueries({ queryKey: HOME_SAFETY_KEY });
    }
  }, [place.app, setup, draft, locale, qc]);
  const refetch = query.refetch;
  return {
    may: read,
    setup,
    error: setup === null ? query.error : null,
    draft,
    changed,
    /** What Home chose itself, before anyone saved it: `save` then keeps it as it is. */
    defaults: !!setup && homeSafetyDefaults(setup),
    state,
    edit,
    save,
    readAgain: useCallback(() => void refetch(), [refetch]),
  };
}
