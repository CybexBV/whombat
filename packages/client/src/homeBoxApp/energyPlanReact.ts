/** Only a resident's own open Home session has this forecast. Nothing is saved for a shared screen or a later visit. */
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { resolveLanguage } from '@whombat/core/i18n';
import { HOME_INSIGHTS_MINOR, type HomeEnergyPlan, type HomeRole } from '@whombat/home-api/v2';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type HomeAppApi, homeAppError } from './api';
import type { HomeConnectionState } from './connection';
import { useHomePlace } from './discoveryReact';
import { homeEnergyPlanTiming, homeEnergyPlanView, homeEnergyPlanWords } from './energyPlan';
import { homeAppQueryKey } from './reactBase';

interface PlanHere {
  box: string;
  state: HomeConnectionState;
  app: HomeAppApi;
  role: HomeRole | null;
}

const PREVIEW = 3;

function temporary(error: unknown) {
  const code = homeAppError(error)?.code;
  return !code || code === 'unreachable' || code === 'busy' || code === 'tunnel';
}

export function useHomeEnergyPlan(here: PlanHere, locale: string | null | undefined, inSight: boolean) {
  const { state, role, app, box } = here;
  const person =
    state.phase === 'open' &&
    state.api.major === 2 &&
    state.api.minor >= HOME_INSIGHTS_MINOR &&
    (role === 'owner' || role === 'admin' || role === 'member') &&
    state.you?.role === role
      ? state.you.person
      : null;
  const language = resolveLanguage(locale);
  const words = homeEnergyPlanWords(locale);
  const [all, setAll] = useState(false);
  const enabled = !!person && inSight;
  const timeZone = useHomePlace(app, enabled).data?.timeZone;
  const queryKey = homeAppQueryKey('energy.plan', { box, person, language });
  const read = useQuery({
    queryKey,
    queryFn: person
      ? async ({ signal }) => {
          const plan = await app.call('energy.plan', { language });
          if (signal.aborted) throw new Error('Energy page closed');
          return plan;
        }
      : skipToken,
    enabled,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    networkMode: 'always',
    // If the horizon ends first, ask then. Never set a tight loop on an already expired answer.
    refetchInterval: (q) => {
      if (!temporary(q.state.error)) return false;
      const now = Date.now();
      const next = q.state.data ? homeEnergyPlanTiming(q.state.data, now).next : Infinity;
      return next > now ? Math.min(next - now, 5 * 60_000) : 5 * 60_000;
    },
  });
  const code = homeAppError(read.error)?.code;
  const data = person && temporary(read.error) ? read.data : null;
  const timing = data && homeEnergyPlanTiming(data, Date.now());
  const { refetch, isFetching } = read;
  const dispatch = usePlanDispatch(here, enabled, data, read.isError, queryKey, refetch, words);
  const view = useMemo(
    () => (data ? homeEnergyPlanView(data, { locale, timeZone }) : null),
    [data, locale, timeZone],
  );
  if (
    !person ||
    code === 'unknown_call' ||
    code === 'unsupported_version' ||
    code === 'not_allowed' ||
    code === 'removed'
  )
    return null;
  const rows = view?.rows ?? [];
  return {
    words,
    view,
    dispatch,
    rows: all ? rows : rows.slice(0, PREVIEW),
    toggle: rows.length > PREVIEW ? (all ? words.fewer : words.show(rows.length - PREVIEW)) : null,
    expanded: all,
    toggleRows: () => setAll((v) => !v),
    warning: read.isError
      ? view
        ? words.last
        : words.failed
      : timing?.ended
        ? words.ended
        : timing?.stale
          ? words.stale
          : null,
    refreshing: isFetching,
    refresh() {
      if (enabled && !isFetching) void refetch({ cancelRefetch: false });
    },
  };
}

interface Choice {
  state: HomeConnectionState;
  app: HomeAppApi;
  still: () => boolean;
  dispatch: NonNullable<HomeEnergyPlan['dispatch']>;
  step: 'review' | 'saving' | 'failed';
}

// Turning scheduling off never depends on the quality or even the existence of a forecast.
function mayChange(plan: HomeEnergyPlan, failed: boolean) {
  if (plan.dispatch?.enabled) return true;
  const { stale, ended } = homeEnergyPlanTiming(plan, Date.now());
  return !failed && plan.state === 'ready' && !stale && !ended;
}

function usePlanDispatch(
  { app, state, role }: PlanHere,
  visible: boolean,
  plan: HomeEnergyPlan | null | undefined,
  failed: boolean,
  queryKey: ReturnType<typeof homeAppQueryKey>,
  refresh: () => Promise<unknown>,
  w: ReturnType<typeof homeEnergyPlanWords>,
) {
  const qc = useQueryClient();
  const dispatch = plan?.dispatch;
  const bound = visible && role === 'owner' && dispatch ? app.reviewSession?.() : null;
  const allowed = !!bound?.() && !!plan && mayChange(plan, failed);
  const [choice, setChoice] = useState<Choice | null>(null);
  const current = useRef<Choice | null>(null);
  useLayoutEffect(() => {
    current.current = choice;
    return () => {
      current.current = null;
    };
  }, [choice]);

  if (
    choice &&
    (!bound ||
      choice.state !== state ||
      choice.app !== app ||
      !choice.still() ||
      choice.dispatch.enabled !== dispatch?.enabled ||
      choice.dispatch.revision !== dispatch.revision ||
      (choice.step === 'review' && !allowed))
  )
    setChoice(null);

  if (!dispatch) return null;

  // Check again at the tap, including the time and any newer read that React has yet to paint.
  function matches() {
    const latest = qc.getQueryState<HomeEnergyPlan>(queryKey);
    return (
      !!bound?.() &&
      !!latest?.data &&
      temporary(latest.error) &&
      latest.data.dispatch?.revision === dispatch?.revision &&
      latest.data.dispatch?.enabled === dispatch?.enabled &&
      mayChange(latest.data, latest.status === 'error')
    );
  }

  function review() {
    if (!dispatch || !bound || !allowed || current.current?.step === 'saving' || !matches()) return;
    setChoice({ app, state, still: bound, dispatch, step: 'review' });
  }

  function cancel() {
    if (choice?.step !== 'review' || current.current !== choice) return;
    current.current = null;
    setChoice(null);
  }

  async function confirm() {
    if (choice?.step !== 'review' || current.current !== choice) return;
    if (!choice.still() || !matches()) return cancel();
    // Consume this exact review synchronously so a double tap cannot send twice. Never queue or retry a write.
    const saving: Choice = { ...choice, step: 'saving' };
    current.current = saving;
    setChoice(saving);
    const enabled = !choice.dispatch.enabled;
    const revision = choice.dispatch.revision;
    try {
      const result = await app.call('energy.plan.use', { enabled, revision });
      if (current.current !== saving || !choice.still()) return;
      if (result.enabled !== enabled) throw new Error('Unconfirmed scheduling change');
      // Keep the acknowledged setting even if the following forecast read fails.
      qc.setQueryData<HomeEnergyPlan>(queryKey, (old) =>
        old?.dispatch?.revision === revision ? { ...old, dispatch: result } : old,
      );
      setChoice(null);
    } catch {
      if (current.current !== saving || !choice.still()) return;
      setChoice({ ...choice, step: 'failed' });
    }
    await refresh();
  }

  const active = dispatch.enabled;
  const reviewing = choice?.step === 'review';
  return {
    title: active ? w.active : w.advice,
    detail: active ? w.activeDetail : w.adviceDetail,
    note:
      choice?.step === 'saving'
        ? w.saving
        : choice?.step === 'failed'
          ? w.unconfirmed
          : bound && !allowed
            ? w.needForecast
            : null,
    action: allowed && choice?.step !== 'saving' && !reviewing ? (active ? w.reviewOff : w.reviewOn) : null,
    question: reviewing ? (active ? w.askOff : w.askOn) : null,
    effect: active ? w.stop : w.activeDetail,
    risk: active ? null : w.risk,
    confirmLabel: active ? w.confirmOff : w.confirmOn,
    review,
    cancel,
    confirm,
  };
}
