/**
 * The dashboard's Automation activity and Temporary changes in React, for the web and the phone (`dashRoutines.ts`):
 * one automation run's details, every hold Home and the workflows report, and Resume and Extend. Every change is
 * reviewed by Home first where Home reviews it, sent once, and read again after; a refusal or a lost answer says so and
 * is never repeated by itself. Resume and Extend are checked against the newest read at Home's clock before they are
 * asked and again before a confirmed review is sent, and only Home's review of exactly what was pressed is shown or
 * sent: anything else reads again and says it changed meanwhile.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  HOME_TARGETS_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  TargetChoiceResult,
  type TargetRequest,
  TargetReview,
  TargetsPage,
  type WorkflowKind,
  type WorkflowsSummary,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { elapsedNow } from '../homeBox/elapsed';
import type { HomeRulesOptions } from '../homeBox/rules';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import { dashRoutinesWords } from '../i18n/messages/dashRoutines';
import { type HomeAppApi, homeAppError } from './api';
import {
  type DashHoldChoice,
  type DashHoldRow,
  type DashReviewed,
  type DashTargetChoice,
  type DashTargetPages,
  dashHoldsOrder,
  dashHomeNow,
  dashReviewAnswer,
  dashReviewText,
  dashRunDetailView,
  dashTargetChoiceFits,
  dashTargetHolds,
  dashWorkflowHolds,
} from './dashRoutines';
import { homeAppQueryKey } from './reactBase';
import { roomRefusalText } from './roomPilot';
import { useHomeRule, useHomeRuleRuns } from './rulesReact';
import {
  homeWorkflowControlInput,
  homeWorkflowControlRefusalText,
  homeWorkflowRequest,
} from './workflowsControls';
import { useHomeWorkflowControl, useHomeWorkflowsOverview, useHomeWorkflowsPart } from './workflowsReact';

/* Automation activity ------------------------------------------------------------------------------------------- */

/** One run of an automation, read when its sheet opens: the automation and its five newest runs with what each sent. */
export function useDashRunDetail(
  app: HomeAppApi | null,
  open: { rule: string; run: string } | null,
  o: HomeRulesOptions,
) {
  const rule = useHomeRule(app, open?.rule ?? null, open !== null);
  const runs = useHomeRuleRuns(app, open?.rule ?? null, { enabled: open !== null });
  const view = useMemo(
    () => (open && rule.data && runs.data ? dashRunDetailView(rule.data, runs.data.runs, open.run, o) : null),
    [open, rule.data, runs.data, o],
  );
  return {
    view,
    loading: open !== null && (rule.isPending || runs.isPending) && !(rule.isError || runs.isError),
    failed: rule.isError || runs.isError,
    /** Read, and the run isn't among the automation's newest any more. */
    gone: !!rule.data && !!runs.data && view === null,
  };
}

/* Temporary changes --------------------------------------------------------------------------------------------- */

/** The open Home box as Temporary changes needs it: the web's and the phone's workflows place fit it as they are. */
export interface DashRoutinesPlace {
  app: HomeAppApi | null;
  box: string;
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  role: HomeRole | null;
  route: HomeRoute | null;
  connected: boolean;
  /** The open session's person, role and route; null while none is open. */
  session: string | null;
}

/** The most pages of targets read: 50 a page, as the room pilot reads them. */
const TARGET_PAGES_MAX = 20;
/** How often the holds are read again while the card shows, and at most how long a read stands. */
const READ_EVERY_MS = 30_000;

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

const TARGETS_KEY = homeAppQueryKey('targets', { all: true });

/** Every page of the person's targets, checked against the contract, for a Home box at 2.13 or later. */
function useDashTargets(app: HomeAppApi | null, minor: number | null, enabled: boolean) {
  const spoken = minor !== null && minor >= HOME_TARGETS_MINOR;
  return useQuery<DashTargetPages>({
    queryKey: TARGETS_KEY,
    queryFn: async () => {
      if (!app) throw unreachable();
      const pages: { page: TargetsPage; receivedAt: number }[] = [];
      let after: string | undefined;
      for (let i = 0; i < TARGET_PAGES_MAX; i++) {
        const parsed = TargetsPage.safeParse(await app.call('targets', after ? { after } : {}));
        if (!parsed.success) throw new Error('targets: invalid page');
        pages.push({ page: parsed.data, receivedAt: elapsedNow() });
        const next = parsed.data.next;
        if (next === null || next === after) break;
        after = next;
      }
      return { pages };
    },
    enabled: app !== null && spoken && enabled,
    retry: retryReadOnce,
    staleTime: 5_000,
    // Read again before the read expires at Home's clock, so Resume and Extend only show while they are current.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data?.pages.length) return READ_EVERY_MS;
      const now = dashHomeNow(data, elapsedNow());
      const expires = Math.min(...data.pages.map(({ page }) => Date.parse(page.expires)));
      return Math.min(READ_EVERY_MS, Math.max(2_000, expires - now - 1_000));
    },
  });
}

/** Re-renders now and then, so ends and “resumes in” read right as the clock moves on. */
function useTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

export type DashHoldsStatus = 'older' | 'loading' | 'failed' | 'ready';

/** A review Home asked the person to confirm before it is chosen. */
export interface DashHoldConfirm {
  key: string;
  /** “Home keeps Hall light as it is until 22:00.” */
  text: string;
  confirm: string;
  cancel: string;
}

const FAMILIES = ['climate', 'water', 'charging'] as const satisfies readonly WorkflowKind[];

/**
 * Every hold Home and the workflows report to this person now, soonest to end first, with what Resume and Extend do.
 * `enabled` false (a preview, an edit) reads nothing and offers nothing.
 */
export function useDashHolds(place: DashRoutinesPlace | null, o: HomeViewOptions, enabled = true) {
  const qc = useQueryClient();
  const w = dashRoutinesWords(o.locale).holds;
  const app = place?.app ?? null;
  const minor = place?.version?.major === 2 ? place.version.minor : null;
  const tick = useTick(30_000);

  const targets = useDashTargets(app, minor, enabled && !!place?.connected);
  // The newest read, for checks made after an answer arrives rather than at the render that started them.
  const latest = useRef<DashTargetPages | undefined>(targets.data);
  latest.current = enabled && place?.connected ? targets.data : undefined;
  const here = useRef(place);
  here.current = place;
  const opts = {
    version: place?.version ?? null,
    role: place?.role ?? null,
    route: place?.route ?? null,
    connected: !!place?.connected,
    enabled,
  };
  const overview = useHomeWorkflowsOverview(app, opts);
  const summaryOf = (kind: WorkflowKind) =>
    overview.families.find((f) => f.kind === kind)?.summary ?? (null as WorkflowsSummary | null);
  const holdsIn = (kind: WorkflowKind) => (summaryOf(kind)?.counts.holds ?? 0) > 0;
  // Hooks in a fixed order: one read per family, each only while its summary counts holds.
  const climate = useHomeWorkflowsPart(app, 'climate', 'holds', {
    ...opts,
    enabled: enabled && holdsIn('climate'),
  });
  const water = useHomeWorkflowsPart(app, 'water', 'holds', {
    ...opts,
    enabled: enabled && holdsIn('water'),
  });
  const charging = useHomeWorkflowsPart(app, 'charging', 'holds', {
    ...opts,
    enabled: enabled && holdsIn('charging'),
  });
  const parts = { climate, water, charging };
  const climatePages = climate.pages;
  const waterPages = water.pages;
  const chargingPages = charging.pages;

  const rows = useMemo((): DashHoldRow[] => {
    void tick;
    const all: DashHoldRow[] = [];
    if (minor !== null && targets.data) all.push(...dashTargetHolds(minor, targets.data, elapsedNow(), o));
    for (const kind of FAMILIES) {
      const family = overview.families.find((f) => f.kind === kind);
      const pages = kind === 'climate' ? climatePages : kind === 'water' ? waterPages : chargingPages;
      if (!family || !pages) continue;
      all.push(
        ...dashWorkflowHolds({
          kind,
          pages,
          summary: family.summary,
          access: family.access,
          now: Date.now(),
          o,
        }),
      );
    }
    return dashHoldsOrder(all);
  }, [tick, minor, targets.data, overview.families, climatePages, waterPages, chargingPages, o]);

  const targetsSpoken = minor !== null && minor >= HOME_TARGETS_MINOR;
  const targetsOlder =
    !targetsSpoken || (targets.isError && homeAppError(targets.error)?.code === 'unknown_call');
  const workflowsShown = overview.shown;
  let status: DashHoldsStatus;
  if (!place || (targetsOlder && !workflowsShown)) status = 'older';
  else if (rows.length) status = 'ready';
  else {
    const loading =
      (!targetsOlder && targets.isPending && targets.fetchStatus !== 'idle') ||
      overview.families.some((f) => f.loading) ||
      FAMILIES.some((k) => parts[k].loading);
    const targetsFailed = !targetsOlder && targets.isError;
    const workflowsFailed = workflowsShown && overview.families.every((f) => f.error !== null);
    if (loading) status = 'loading';
    else if (targetsFailed && (workflowsFailed || !workflowsShown)) status = 'failed';
    else if (targetsOlder && workflowsFailed) status = 'failed';
    else if (!targetsOlder && !targets.data && !targetsFailed) status = 'loading';
    else status = 'ready';
  }

  /* Acting --------------------------------------------------------------------------------------------------- */

  const control = useHomeWorkflowControl(app, { box: place?.box ?? '', session: place?.session ?? null });
  const [busy, setBusy] = useState<string | null>(null);
  // A result belongs to the visit that asked for it. Changing person or Home, even away and back,
  // retires both the notice already shown and any answer that is still on its way.
  const visit = useMemo(
    () => ({ box: place?.box, session: place?.session, connected: place?.connected }),
    [place?.box, place?.session, place?.connected],
  );
  const [message, setMessage] = useState<{ visit: typeof visit; text: string } | null>(null);
  const setNotice = useCallback(
    (text: string | null) => setMessage(text === null ? null : { visit, text }),
    [visit],
  );
  const notice = message?.visit === visit ? message.text : null;
  const [asking, setAsking] = useState<{
    key: string;
    kind: 'resume' | 'extend';
    review: DashReviewed;
    still: () => boolean;
    text: string;
  } | null>(null);
  // A review already chosen answers again with the same outcome instead of being sent twice.
  const chosen = useRef(new WeakMap<DashReviewed, Promise<string>>());

  const readTargets = useCallback(() => qc.invalidateQueries({ queryKey: TARGETS_KEY }), [qc]);

  /** Whether a Resume or Extend still fits the newest read at Home's clock; checked before asking and before sending. */
  const fits = useCallback(
    (request: Omit<TargetRequest, 'request'>) =>
      minor !== null &&
      !!latest.current &&
      dashTargetChoiceFits(minor, latest.current, elapsedNow(), request),
    [minor],
  );

  /**
   * Whether a review has expired at Home's clock: the read's time plus the time passed here since, whatever this
   * device's own clock did meanwhile. Without a read there is no Home time to judge it by.
   */
  const expired = useCallback((review: DashReviewed) => {
    const read = latest.current;
    return !read?.pages.length || Date.parse(review.expires) <= dashHomeNow(read, elapsedNow());
  }, []);

  const choose = useCallback(
    (review: DashReviewed, kind: 'resume' | 'extend'): Promise<string> => {
      const sent = chosen.current.get(review);
      if (sent) return sent;
      const outcome = (async () => {
        if (!app) return w.notice.failed;
        try {
          const parsed = TargetChoiceResult.safeParse(
            await app.call('targets.choose', {
              review: review.review,
              request: review.request.request,
              confirmed: true,
            }),
          );
          const answer = parsed.success ? parsed.data : null;
          if (answer?.status === 'refused') return roomRefusalText(answer.problem, o.locale);
          // Not Home's acceptance of this very choice: what Home did isn't known, so the card reads again and says so.
          if (!answer || answer.request !== review.request.request || answer.target !== review.request.target)
            return w.notice.lost;
          return kind === 'resume' ? w.notice.resumed : w.notice.extended;
        } catch (e) {
          const error = homeAppError(e);
          // The answer was lost: Home may or may not have it. Read again and say so; never send it again by itself.
          if (!error || error.code === 'unreachable') return w.notice.lost;
          return w.notice.failed;
        } finally {
          await readTargets().catch(() => {});
        }
      })();
      chosen.current.set(review, outcome);
      return outcome;
    },
    [app, o.locale, readTargets, w],
  );

  const pressTarget = useCallback(
    async (row: DashHoldRow, choice: DashTargetChoice) => {
      if (!app) return;
      const key = `${row.key}:${choice.kind}`;
      setBusy(key);
      setNotice(null);
      setAsking(null);
      try {
        // A choice offered on an older read (another revision, an expired read, Home's clock no longer set) asks nothing.
        if (!fits(choice.request)) {
          await readTargets().catch(() => {});
          setNotice(w.notice.stale);
          return;
        }
        const session = app.reviewSession?.();
        if (app.reviewSession && !session) {
          setNotice(w.notice.stale);
          return;
        }
        const { box, session: person } = here.current ?? {};
        const still = () =>
          here.current?.connected === true &&
          here.current.box === box &&
          here.current.session === person &&
          (session ? session() : here.current.app === app);
        const asked: TargetRequest = { ...choice.request, request: newControlRequest() };
        let answer: unknown;
        try {
          answer = await app.call('targets.review', asked);
        } catch (e) {
          await readTargets().catch(() => {});
          const error = homeAppError(e);
          setNotice(!error || error.code === 'unreachable' ? w.notice.lost : w.notice.failed);
          return;
        }
        const refused = TargetReview.safeParse(answer);
        if (refused.success && refused.data.status === 'refused') {
          await readTargets().catch(() => {});
          setNotice(roomRefusalText(refused.data.problem, o.locale));
          return;
        }
        // Only Home's review of exactly this Resume or Extend, still open at Home's clock, is shown or sent.
        const review = dashReviewAnswer(asked, answer);
        const read = latest.current;
        if (!review || !read || !still() || expired(review) || !fits(review.request)) {
          await readTargets().catch(() => {});
          setNotice(w.notice.stale);
          return;
        }
        if (review.confirm) {
          // Home wants the person to see its end first: its own end on its own clock, never the app's guess.
          const text = dashReviewText(choice.kind, row.name, review, read, elapsedNow(), o);
          setAsking({ key, kind: choice.kind, review, still, text });
          return;
        }
        setNotice(await choose(review, choice.kind));
      } finally {
        setBusy(null);
      }
    },
    [app, choose, expired, fits, o, readTargets, w, setNotice],
  );

  const pressWorkflow = useCallback(
    async (row: DashHoldRow, choice: Extract<DashHoldChoice, { source: 'workflow' }>) => {
      const key = `${row.key}:resume`;
      const input = homeWorkflowControlInput(choice.offer, {}, choice.revision, homeWorkflowRequest());
      if (!input) {
        setNotice(w.notice.stale);
        return;
      }
      setBusy(key);
      setNotice(null);
      setAsking(null);
      try {
        const out = await control.send(key, input);
        if (out.status === 'done') setNotice(w.notice.resumed);
        else if (out.status === 'refused') setNotice(homeWorkflowControlRefusalText(out.why, o));
        else if (out.status === 'lost') setNotice(w.notice.lost);
        else if (out.status === 'failed') setNotice(w.notice.failed);
      } finally {
        setBusy(null);
      }
    },
    [control, o, w, setNotice],
  );

  const press = useCallback(
    (row: DashHoldRow, choice: DashHoldChoice) => {
      if (!enabled || busy !== null) return;
      if (choice.source === 'target') void pressTarget(row, choice);
      else void pressWorkflow(row, choice);
    },
    [busy, enabled, pressTarget, pressWorkflow],
  );

  const confirm = useCallback(async () => {
    const a = asking;
    if (!a) return;
    setAsking(null);
    // An expired review, or one whose choice no longer fits the newest read at Home's clock, is asked again, never sent.
    if (!a.still() || expired(a.review) || !fits(a.review.request)) {
      await readTargets().catch(() => {});
      setNotice(w.notice.stale);
      return;
    }
    setBusy(a.key);
    try {
      setNotice(await choose(a.review, a.kind));
    } finally {
      setBusy(null);
    }
  }, [asking, choose, expired, fits, readTargets, w, setNotice]);

  // A confirmation shows only while it still holds: the same person in the same session, Home's review still open at
  // Home's clock, and its choice fitting the newest read. Anything else is never shown and is dismissed, never sent.
  const live = asking?.still() === true && !expired(asking.review) && fits(asking.review.request);
  // Checked again when Home's review ends, and at least every read, without waiting for another render.
  const [due, setDue] = useState(0);
  useEffect(() => {
    void due;
    if (!asking) return;
    if (!live) {
      setAsking((a) => (a === asking ? null : a));
      // The same person's review that ended or changed meanwhile says so and reads again; another person's says nothing.
      if (asking.still()) {
        setNotice(w.notice.stale);
        void readTargets().catch(() => {});
      }
      return;
    }
    const read = latest.current;
    const left = read ? Date.parse(asking.review.expires) - dashHomeNow(read, elapsedNow()) : 0;
    const wait = Number.isFinite(left) ? Math.min(READ_EVERY_MS, Math.max(0, left) + 1) : READ_EVERY_MS;
    const id = setTimeout(() => setDue((n) => n + 1), wait);
    return () => clearTimeout(id);
  }, [asking, live, due, readTargets, w, setNotice]);

  const ask: DashHoldConfirm | null =
    asking && live
      ? { key: asking.key, text: asking.text, confirm: w.review.confirm, cancel: w.review.cancel }
      : null;

  return {
    status,
    rows,
    /** Any workflow hold listed: the card says that workflows only rehearse. */
    rehearsal: rows.some((r) => r.rehearsal),
    /** The key (`<row>:resume` or `<row>:extend`) being sent, if any: one at a time. */
    busy,
    notice,
    ask,
    press,
    confirm,
    cancel: useCallback(() => setAsking(null), []),
    dismiss: useCallback(() => setNotice(null), [setNotice]),
  };
}
