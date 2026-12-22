/**
 * The owner's setup of gates, garage doors and locks in React (Home API 2.55): what there is, saving, removing, the
 * guided test and who may open them. Every save and right names the revision it saw; one that is no longer the newest is
 * read again and said, never put over someone else's change.
 */
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AccessAction,
  AccessSetup,
  AccessTestInput,
  AccessTestOutput,
  HomeCallOutput,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccessWindow } from '../homeBox/accessRules';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import { ACCESS_READS } from './accessCache';
import type { HomeAccessPlace } from './accessReact';
import {
  type AccessDays,
  type AccessFrom,
  type AccessRights,
  type AccessScreenRight,
  accessPersonLine,
  accessPersonSet,
  accessScreenSet,
} from './accessRights';
import {
  type AccessSenseAt,
  type AccessSetupAnswer,
  type AccessTesting,
  accessFlipped,
  accessTestRefusal,
} from './accessSetup';
import { homeAccessWords } from './accessView';
import { type HomeAppApi, homeAppErrorText } from './api';
import { useHomeOperationReview } from './operationReviewReact';
import { homeAppQueryKey } from './reactBase';

const once = (failures: number, error: unknown) => !(error instanceof HomeBoxV2Error) && failures < 1;
const SETUP_READS = [QUERY_ROOT, 'homeBox', { call: 'access.setup' }] as const;
const RIGHTS_READS = [QUERY_ROOT, 'homeBox', { call: 'access.rights' }] as const;

type Checked = Extract<HomeCallOutput<'access.setup.save'>, { status: 'checked' }>;
export type AccessSaved =
  | { status: 'saved'; device: string; ready: boolean; revision: number }
  | Pick<Checked, 'status' | 'issues' | 'notes' | 'usedBy'>
  | { status: 'failed'; text: string };

export function useAccessSetup(place: HomeAccessPlace, on = true) {
  const { app, connected, spoken, owner, o } = place;
  const qc = useQueryClient();
  const w = homeAccessWords(o.locale).setup;
  const read = useQuery({
    queryKey: homeAppQueryKey('access.setup'),
    queryFn: () => (app as HomeAppApi).call('access.setup', {}),
    enabled: app !== null && spoken && owner && connected && on,
    retry: once,
    staleTime: 0,
  });
  const answer: AccessSetupAnswer | null = read.data?.status === 'setup' ? read.data : null;
  const [busy, setBusy] = useState(false);
  const readAgain = useCallback(async () => {
    // What moves it, its contacts and its row in the devices change with it.
    await Promise.all([
      qc.invalidateQueries({ queryKey: SETUP_READS }),
      qc.invalidateQueries({ queryKey: ACCESS_READS }),
      ...['devices', 'device', 'room'].map((call) =>
        qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] }),
      ),
    ]);
  }, [qc]);
  const refusedText = (why: string) =>
    why === 'route' || why === 'stale' || why === 'busy' || why === 'full' || why === 'not_saved'
      ? w.refused[why]
      : w.refused.not_saved;

  /** Saves, or with `check` only asks what a save would find. */
  const save = async (
    device: string | null,
    setup: AccessSetup,
    more: { suggestion?: string | null; check?: boolean } = {},
  ): Promise<AccessSaved> => {
    if (!app || !answer) return { status: 'failed', text: w.refused.not_saved };
    setBusy(true);
    try {
      const said = await app.call('access.setup.save', {
        revision: answer.revision,
        device,
        setup,
        check: more.check ?? false,
        ...(more.suggestion && { suggestion: more.suggestion }),
      });
      if (said.status === 'refused') {
        await readAgain();
        return { status: 'failed', text: refusedText(said.why) };
      }
      if (said.status === 'saved') await readAgain();
      return said;
    } catch (e) {
      // Whether it was saved isn't known: what Home has now shows it.
      await readAgain().catch(() => {});
      return { status: 'failed', text: homeAppErrorText(e, o) };
    } finally {
      setBusy(false);
    }
  };

  /** Null when it is gone, else why not. */
  const remove = async (device: string): Promise<string | null> => {
    if (!app || !answer) return w.refused.not_saved;
    setBusy(true);
    try {
      const said = await app.call('access.setup.remove', { revision: answer.revision, device });
      await readAgain();
      return said.status === 'refused' ? refusedText(said.why) : null;
    } catch (e) {
      await readAgain().catch(() => {});
      return homeAppErrorText(e, o);
    } finally {
      setBusy(false);
    }
  };

  return {
    answer,
    /** Only from the home network or the box's own Link. */
    wrongRoute: read.data?.status === 'refused',
    loading: read.isPending && read.fetchStatus !== 'idle',
    failed: read.isError && !read.data ? homeAppErrorText(read.error, o) : null,
    retry: () => void read.refetch(),
    busy,
    save,
    remove,
  };
}
export type AccessSetupState = ReturnType<typeof useAccessSetup>;

const LOOK_MS = 1_000;

/**
 * The guided test of one door. It looks every second while a contact is awaited, sends one press at a time and never
 * the same one twice, and ends when its page goes away.
 */
export function useAccessTest(place: HomeAccessPlace, state: AccessSetupState, device: string) {
  const { app, o } = place;
  const [testing, setTesting] = useState<AccessTesting | null>(null);
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const test = useRef<string | null>(null);
  const appRef = useRef(app);
  appRef.current = app;
  const row = state.answer?.points.find((p) => p.device === device) ?? null;

  const take = (said: AccessTestOutput): boolean => {
    if (said.status === 'testing') {
      test.current = said.test;
      setTesting(said);
      setProblem(null);
      return true;
    }
    if (said.status === 'refused') {
      setProblem(accessTestRefusal(said.why, o));
      if (said.why === 'no_test' || said.why === 'stale' || said.why === 'route') {
        test.current = null;
        setTesting(null);
      }
      return false;
    }
    test.current = null;
    setTesting(null);
    if (said.status === 'done') setDone(true);
    return true;
  };
  const takeRef = useRef(take);
  takeRef.current = take;

  const ask = async (input: AccessTestInput): Promise<boolean> => {
    if (!app || busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      return takeRef.current(await app.call('access.setup.test', input));
    } catch (e) {
      const w = homeAccessWords(o.locale);
      // A press may have gone out all the same: look at the door, never press again by itself.
      setProblem(input.step === 'press' ? w.testing.lost : homeAppErrorText(e, o));
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const id = testing?.test ?? null;
  const watching = id !== null && !done;
  useEffect(() => {
    if (!watching || id === null) return;
    const timer = setInterval(() => {
      const current = appRef.current;
      if (!current || busyRef.current) return;
      void current.call('access.setup.test', { step: 'look', test: id }).then(
        (said) => {
          // An answer from before a press or a new test says nothing any more.
          if (test.current === id && !busyRef.current) takeRef.current(said);
        },
        () => {},
      );
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [watching, id]);

  // Leaving the page ends the test: nothing stays pressable for someone who walked away.
  useEffect(
    () => () => {
      const open = test.current;
      test.current = null;
      if (open)
        void appRef.current?.call('access.setup.test', { step: 'cancel', test: open }).catch(() => {});
    },
    [],
  );

  const start = async (revision = state.answer?.revision) => {
    setDone(false);
    if (revision === undefined) return;
    await ask({ step: 'start', revision, device });
  };
  return {
    row,
    testing,
    done,
    problem,
    busy: busy || state.busy,
    start: () => void start(),
    press: (action: AccessAction) =>
      id && void ask({ step: 'press', test: id, action, request: newControlRequest() }),
    moved: (saw: Extract<AccessTestInput, { step: 'moved' }>['saw']) =>
      id && void ask({ step: 'moved', test: id, saw }),
    finish: () => id && void ask({ step: 'finish', test: id }),
    /** Its contact says the opposite: saved the other way round, and the test starts again. */
    flip: async (at: AccessSenseAt) => {
      const next = row && accessFlipped(row.setup, at);
      if (!next) return;
      const said = await state.save(device, next);
      if (said.status === 'saved') await start(said.revision);
      else
        setProblem(said.status === 'failed' ? said.text : homeAccessWords(o.locale).setup.refused.not_saved);
    },
  };
}

/** Who may open one of them: the owner's page. */
export function useAccessRights(place: HomeAccessPlace, device: string, on = true) {
  const { app, connected, spoken, owner, o } = place;
  const qc = useQueryClient();
  const key = homeAppQueryKey('access.rights', { device });
  const read = useQuery({
    queryKey: key,
    queryFn: () => (app as HomeAppApi).call('access.rights', { device }),
    enabled: app !== null && spoken && owner && connected && on,
    retry: once,
    staleTime: 0,
  });
  const rights: AccessRights | null = read.data?.status === 'rights' ? read.data : null;
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const set = async (
    who: string,
    input: Parameters<typeof accessPersonSet> | null,
    screen?: AccessScreenRight,
  ) => {
    if (!app || !rights || busy) return;
    setBusy(who);
    setProblem(null);
    try {
      const said = await app.call(
        'access.rights.set',
        screen
          ? accessScreenSet(rights, who, screen)
          : accessPersonSet(...(input as Parameters<typeof accessPersonSet>)),
      );
      if (said.status === 'refused') {
        const w = homeAccessWords(o.locale).rights.refused;
        setProblem(w[said.why as keyof typeof w] ?? w.stale);
        await qc.invalidateQueries({ queryKey: RIGHTS_READS });
      } else qc.setQueryData(key, said);
      void qc.invalidateQueries({ queryKey: ACCESS_READS });
      void qc.invalidateQueries({ queryKey: SETUP_READS });
    } catch (e) {
      setProblem(homeAppErrorText(e, o));
      void qc.invalidateQueries({ queryKey: RIGHTS_READS });
    } finally {
      setBusy(null);
    }
  };
  return {
    rights,
    wrongRoute: read.data?.status === 'refused',
    failed: read.isError && !read.data ? homeAppErrorText(read.error, o) : null,
    /** Whose choice is on its way. */
    busy,
    problem,
    person: (person: string, from: AccessFrom, days: AccessDays) =>
      void (rights && set(person, [rights, person, from, days])),
    screen: (screen: string, right: AccessScreenRight) => void set(screen, null, right),
  };
}

/**
 * Whether one automation may open a gate, for the owner on the automation's page. The yes is for the steps the owner
 * can read there: it names the digest of that very review, so a change to the automation ends it.
 */
export function useAccessAllow(place: HomeAccessPlace, rule: string, device: string, on: boolean) {
  const { app, o } = place;
  const state = useAccessSetup(place, on);
  const { review } = useHomeOperationReview(app, { of: 'rule', rule }, { enabled: on && place.owner });
  const qc = useQueryClient();
  const w = homeAccessWords(o.locale);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const row = state.answer?.points.find((p) => p.device === device) ?? null;
  const digest = review.state === 'ready' ? review.review.digest : null;
  const set = async (window: AccessWindow | null) => {
    if (!app || !state.answer || !digest || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const said = await app.call('access.automation.set', {
        revision: state.answer.revision,
        device,
        rule,
        reviewed: digest,
        window,
      });
      if (said.status === 'refused')
        setProblem(
          said.why === 'kind'
            ? w.automation.notHere
            : said.why === 'no_contact'
              ? w.automation.noContact
              : said.why === 'trigger'
                ? w.automation.trigger
                : said.why === 'route'
                  ? w.setup.refused.route
                  : said.why === 'window'
                    ? w.automation.window
                    : w.automation.failed,
        );
    } catch (e) {
      setProblem(homeAppErrorText(e, o));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: SETUP_READS });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rule' }] });
    }
  };
  return {
    row,
    allowed: row?.automations.find((a) => a.rule === rule) ?? null,
    /** The steps are read, so a yes can name them. */
    ready: digest !== null && row !== null,
    busy,
    problem: problem ?? (state.wrongRoute ? w.setup.refused.route : null),
    set: (window: AccessWindow | null) => void set(window),
  };
}

/** Which doors one person may open, as short lines for the owner's People page; empty while nothing is known. */
export function useAccessOfPerson(place: HomeAccessPlace, person: string): string[] {
  const { app, connected, spoken, owner, o } = place;
  const setup = useAccessSetup(place);
  const points = setup.answer?.points ?? [];
  const reads = useQueries({
    queries: points.map((p) => ({
      queryKey: homeAppQueryKey('access.rights', { device: p.device }),
      queryFn: () => (app as HomeAppApi).call('access.rights', { device: p.device }),
      enabled: app !== null && spoken && owner && connected,
      retry: once,
      staleTime: 30_000,
    })),
  });
  return points.flatMap((p, i) => {
    const rights = reads[i]?.data;
    return rights?.status === 'rights' ? (accessPersonLine(rights, person, p.setup.name, o) ?? []) : [];
  });
}
