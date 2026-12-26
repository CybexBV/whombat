import { useQueryClient } from '@tanstack/react-query';
import { resolveLanguage } from '@whombat/core/i18n';
import {
  HOME_REHEARSAL_MINOR,
  type HomeCallOutput,
  type HomeRole,
  type HomeSuggestions,
} from '@whombat/home-api/v2';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { HomeViewOptions } from '../homeBox/when';
import {
  homeAdviceAvailable,
  homeAdviceWords,
  homeRehearsalView,
  homeSuggestionSince,
  homeSuggestionView,
  homeVerificationView,
} from './advice';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnectionState } from './connection';
import { homeOperationReviewRead, readHomeOperationReview } from './operationReview';
import type { HomeOperationReviewState } from './operationReviewReact';
import { homeAppQueryKey } from './reactBase';

interface OwnerHere {
  box: string;
  app: HomeAppApi;
  role: HomeRole | null;
  state: HomeConnectionState;
}

/** Never use a remembered role or version. Old callbacks, including a confirmation, end with the visit. */
function useOwnerSession(here: OwnerHere | null, o: HomeViewOptions) {
  const box = here?.box;
  const app = here?.role === 'owner' && homeAdviceAvailable(here.state) ? here.app : null;
  const state = here?.state;
  const language = resolveLanguage(o.locale);
  const session = useMemo(() => {
    if (!box || !app || !state) return null;
    const still = app.reviewSession ? app.reviewSession() : () => true;
    return still ? { app, language, still } : null;
  }, [box, app, state, language]);
  return session?.still() ? session : null;
}

type Session = NonNullable<ReturnType<typeof useOwnerSession>>;

function refused(error: unknown) {
  const code = homeAppError(error)?.code;
  return (
    code === 'not_allowed' ||
    code === 'only_owner' ||
    code === 'removed' ||
    code === 'unknown_call' ||
    code === 'unsupported_version'
  );
}

const readVerification = (app: HomeAppApi) => app.call('backup.verification', {});
const readRehearsal = (app: HomeAppApi) => app.call('updates.rehearsal', {});
interface Verification<T> {
  session: Session;
  result: T | null;
  refused: boolean;
}

/** Read the test result in Settings. Refresh never starts a test or a restore. */
function useCheck<T>(here: OwnerHere | null, o: HomeViewOptions, call: (app: HomeAppApi) => Promise<T>) {
  const session = useOwnerSession(here, o);
  const [answer, setAnswer] = useState<Verification<T> | null>(null);
  const [read, setRead] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read is a request for a fresh result.
  useEffect(() => {
    setAnswer(null);
    if (!session) return;
    let active = true;
    void call(session.app).then(
      (result) => {
        if (active && session.still()) setAnswer({ session, result, refused: false });
      },
      (error) => {
        if (active && session.still()) setAnswer({ session, result: null, refused: refused(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [session, read, call]);
  const current = answer?.session === session ? answer : null;
  if (!session || current?.refused) return null;
  const words = homeAdviceWords(o.locale);
  return {
    result: current?.result ?? null,
    refresh: () => setRead((n) => n + 1),
    refreshLabel: current && !current.result ? words.retry : words.refresh,
    reading: !current,
  };
}

export function useHomeBackupVerification(here: OwnerHere | null, o: HomeViewOptions) {
  const check = useCheck(here, o, readVerification);
  if (!check) return null;
  const words = homeAdviceWords(o.locale);
  const view = check.result ? homeVerificationView(check.result, o) : null;
  return {
    ...check,
    title: words.backup.title,
    label: view?.label ?? (check.reading ? words.reading : words.backup.failed),
    warn: view ? view.state === 'failed' || view.state === 'unavailable' : !check.reading,
    view,
  };
}

export function useHomeRehearsal(here: OwnerHere | null, o: HomeViewOptions) {
  const compatible = here?.state.phase === 'open' && here.state.api.minor >= HOME_REHEARSAL_MINOR;
  const check = useCheck(compatible ? here : null, o, readRehearsal);
  // A home that never took a Beta has no result to show.
  if (!check || check.result?.state === 'never' || check.reading) return null;
  const words = homeAdviceWords(o.locale);
  const view = check.result ? homeRehearsalView(check.result, o) : null;
  return {
    ...check,
    title: words.rehearsal.title,
    label: view?.label ?? words.backup.failed,
    warn: view?.warn ?? true,
    view,
  };
}

interface Preview {
  id: string;
  draft: HomeCallOutput<'rules.draft'>;
  review: Extract<HomeOperationReviewState, { state: 'ready' }>;
}

type Job = 'read' | 'change' | 'draft' | 'save';
interface Visit {
  session: Session;
  report?: HomeSuggestions;
  pending?: Job;
  preview?: Preview;
  saved?: string;
  note?: string;
  error?: string;
  denied?: boolean;
}

/**
 * Keep suggestions, evidence and drafts entirely within this visit, outside the query and mutation caches.
 * Each press consumes its exact screen once. A lost write offers a fresh read, never another automatic write.
 */
export function useHomeSuggestions(here: OwnerHere | null, o: HomeViewOptions) {
  const qc = useQueryClient();
  const session = useOwnerSession(here, o);
  const [visit, setVisit] = useState<Visit | null>(null);
  const active = useRef<Session | null>(null);
  const latest = useRef<Visit | null>(null);
  useLayoutEffect(() => {
    active.current = session;
    latest.current = null;
    setVisit(null);
    return () => {
      active.current = null;
      latest.current = null;
    };
  }, [session]);
  const current = visit?.session === session ? visit : null;
  if (!session || current?.denied) return null;
  const { app, language } = session;
  const words = homeAdviceWords(o.locale);
  const w = words.suggestions;
  const report = current?.report;
  const preview = current?.preview;
  const busy = !!current?.pending;
  const allowed = () => active.current === session && session.still() && latest.current === current && !busy;
  function show(next: Visit | null) {
    latest.current = next;
    setVisit(next);
  }
  async function run(job: Job, send: (live: () => boolean) => Promise<Partial<Visit>>) {
    if (!session || !allowed()) return;
    const pending: Visit = { session, pending: job, ...(report && { report }), ...(preview && { preview }) };
    const live = () => active.current === session && session.still() && latest.current === pending;
    show(pending);
    try {
      const result = await send(live);
      if (live()) show({ session, ...result });
    } catch (error) {
      if (!live()) return;
      const code = homeAppError(error)?.code;
      const lost = !code || code === 'unreachable' || code === 'tunnel';
      const reason = {
        read: w.failed,
        change: lost ? w.uncertain : w.changed,
        draft: w.draftFailed,
        save: lost ? w.saveUnknown : w.saveFailed,
      };
      show({ session, denied: refused(error), error: reason[job] });
    }
  }

  const read = () =>
    void run('read', async () => ({ report: await app.call('rules.suggestions', { language }) }));
  function change(choice: { op: 'enable' | 'disable' } | { op: 'dismiss'; id: string }) {
    if (preview || !report || (choice.op === 'enable') === report.enabled) return;
    if (choice.op === 'dismiss' && !report.items.some((item) => item.id === choice.id)) return;
    const input = { ...choice, revision: report.revision, language };
    void run('change', async () => ({
      report: await app.call('rules.suggestions.set', input),
      note: choice.op === 'dismiss' ? w.dismissed : choice.op === 'disable' ? w.off : undefined,
    }));
  }

  function review(id: string) {
    const input = report?.items.find((item) => item.id === id)?.draft;
    if (!report?.enabled || !input || input.rule || input.takesOver.length || preview) return;
    void run('draft', async (live) => {
      const draft = await app.call('rules.draft', input);
      if (!live()) return {};
      if (draft.rule !== null || draft.willBe !== 'off' || draft.takesOver.length)
        return { error: w.draftFailed };
      const result = await readHomeOperationReview(
        app,
        { of: 'draft', draft: draft.draft },
        { stillCurrent: live },
      );
      if (result.status !== 'review' || !homeOperationReviewRead(result.review))
        return { error: w.draftFailed };
      return {
        report,
        preview: {
          id,
          draft,
          review: { state: 'ready', review: result.review, restarted: result.restarted },
        },
      };
    });
  }

  const accepted = preview?.review.review.accepts && preview.review.review.complete;
  function save() {
    if (!preview || !accepted || !report) return;
    void run('save', async (live) => {
      const { draft, review } = preview;
      try {
        const result = await app.call('rules.save', { draft: draft.draft, reviewed: review.review.digest });
        return {
          report: { ...report, items: report.items.filter((item) => item.id !== preview.id) },
          saved: result.rule,
          note: result.on ? w.saveUnknown : w.saved,
        };
      } finally {
        // A save may have succeeded even if its answer was lost. Let the person check the list.
        if (live()) void qc.invalidateQueries({ queryKey: homeAppQueryKey('rules') });
      }
    });
  }

  return {
    w,
    expanded: !!current,
    toggle: () => {
      if (current) {
        if (
          active.current === session &&
          latest.current === current &&
          current.pending !== 'save' &&
          current.pending !== 'change'
        )
          show(null);
      } else read();
    },
    busy,
    refresh: read,
    refreshLabel: current?.error ? words.retry : words.refresh,
    lead: report?.enabled ? homeSuggestionSince(report.since, o) : w.lead,
    enabled: report?.enabled,
    rows: report?.enabled ? report.items.map((item) => homeSuggestionView(item, w)) : [],
    partial: !!report?.truncated,
    error: current?.error,
    notice: busy
      ? current?.pending === 'draft'
        ? w.draft
        : current?.pending === 'save'
          ? w.saving
          : words.reading
      : current?.note,
    saved: current?.saved,
    setEnabled: () => change({ op: report?.enabled ? 'disable' : 'enable' }),
    dismiss: (id: string) => change({ op: 'dismiss', id }),
    review,
    preview,
    cancel: () => {
      if (allowed()) show({ session, report });
    },
    save: accepted ? save : null,
  };
}

export type HomeSuggestionsCard = NonNullable<ReturnType<typeof useHomeSuggestions>>;
