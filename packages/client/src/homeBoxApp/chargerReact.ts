/**
 * The car charger's card and modal in React, for the web and the phone: its reads, the choice of how to charge, the
 * plan someone is trying and the month they look at. The screens only draw what comes out.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallInput } from '@whombat/home-api/v2';
import { useEffect, useMemo, useState } from 'react';
import type { HomeBoxApi } from '../homeBox/api';
import { useHomeEnergy } from '../homeBox/react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeViewOptions, homeDayKey } from '../homeBox/when';
import { type HomeAppApi, homeAppErrorText } from './api';
import { CHARGER_READS, type ChargerAnswer, putCharger } from './chargerCache';
import { chargerHistoryView, chargerPriceAt, chargerPriceChart } from './chargerCharts';
import { CHARGER_FIRST_GOAL, chargerPlanWords, chargerSameGoal } from './chargerPlan';
import {
  type ChargerGoal,
  type ChargerMode,
  type ChargerView,
  chargerHasHours,
  chargerView,
  type HomeCharger,
} from './chargerView';
import type { HomeEnergyPricesOptions } from './energyPricesReact';
import { useHomeEnergyPrices } from './energyPricesReact';
import { homeAppQueryKey } from './reactBase';

/** The Home box a charger is read from, as each app's own Home context knows it. */
export interface HomeChargerPlace extends HomeEnergyPricesOptions {
  app: HomeAppApi | null;
  /** The same Home box, for the calls every Home screen shares. */
  api: HomeBoxApi | null;
  o: HomeViewOptions;
  /** The person belongs to the household and the session is open: they may choose how the car charges. */
  canChoose: boolean;
}

/** Home's messages carry a change at once; these are for what moves by itself, like the power and the kWh. */
const CONFIRM_MS = 4_000;
const CHARGING_MS = 12_000;
const IDLE_MS = 60_000;

export function chargerReadEvery(c: HomeCharger | null | undefined): number {
  if (!c) return IDLE_MS;
  if (c.control.wait === 'confirming') return CONFIRM_MS;
  return c.phase === 'charging' ? CHARGING_MS : IDLE_MS;
}

function retryReadOnce(failures: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failures < 1;
}

type Pressed = { mode: ChargerMode | null; amps: number | null };

/**
 * One charger with everything its card says. `device` null is the home's first one. A choice shows as `pressed` until
 * the Home box answers with the charger as it then is; a refusal leaves the old choice and says why in `error`.
 */
export function useHomeCharger(place: HomeChargerPlace, device: string | null = null) {
  const { app, api, o, connected, canChoose } = place;
  const qc = useQueryClient();
  const input: HomeCallInput<'charger'> = device ? { device } : {};
  const read = useQuery({
    queryKey: homeAppQueryKey('charger', input),
    queryFn: () => (app as HomeAppApi).call('charger', input),
    enabled: app !== null && connected,
    retry: retryReadOnce,
    staleTime: 0,
    refetchInterval: (query) => chargerReadEvery(query.state.data?.charger),
  });
  const charger = read.data?.charger ?? null;
  const energy = useHomeEnergy(api, connected && !!(charger?.has.sun || charger?.has.battery));
  const priced = charger !== null && chargerHasHours(charger);
  const prices = useHomeEnergyPrices(app, { ...place, connected: connected && priced });
  // Home's clock where the prices brought it, so a phone that runs behind doesn't say a plan begins at another time.
  const now = Date.now() + prices.ahead;
  const basis = charger?.has.prices === 'market' ? 'market' : 'contract';
  const intervals = useMemo(
    () => (priced ? (prices.published?.days.flatMap((d) => d.intervals) ?? []) : []),
    [priced, prices.published],
  );
  const month = useChargerMonth(app, charger, null, connected && charger?.phase === 'no_car');

  const at = useMemo(() => ({ ...o, now: new Date(now) }), [o, now]);
  const view = useMemo((): ChargerView | null => {
    if (!charger) return null;
    const perKwh = chargerPriceAt(intervals, basis, at.now);
    return chargerView(
      charger,
      {
        energy: energy.data?.now ?? null,
        price: perKwh === null ? null : { perKwh, basis },
        month: month.data ?? null,
      },
      at,
    );
  }, [charger, intervals, basis, energy.data, month.data, at]);

  const set = useMutation({
    mutationFn: (choice: Omit<HomeCallInput<'charger.set'>, 'device'>) => {
      if (!app || !charger)
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return app.call('charger.set', { device: charger.device, ...choice });
    },
    // A read that left before the choice would put the old one back for a moment.
    onMutate: () => qc.cancelQueries({ queryKey: CHARGER_READS }),
    onSuccess: (answer: ChargerAnswer) => putCharger(qc, answer),
    onError: () => void qc.invalidateQueries({ queryKey: CHARGER_READS }),
  });
  const pressed: Pressed = {
    mode: set.isPending ? (set.variables.mode ?? null) : null,
    amps: set.isPending ? (set.variables.amps ?? null) : null,
  };
  const may = canChoose && view !== null && !view.choice.held && view.choice.modes.length > 0;
  return {
    read,
    charger,
    chargers: read.data?.chargers ?? [],
    view,
    /** The options with Home's clock, for the charts and sentences the modal adds. */
    o: at,
    prices: { intervals, basis } as const,
    may,
    pressed,
    busy: set.isPending,
    error: set.isError ? homeAppErrorText(set.error, { locale: o.locale }) : null,
    /** Why there is nothing to show. */
    failed: read.isError && !charger ? homeAppErrorText(read.error, { locale: o.locale }) : null,
    forget: set.reset,
    /** Sends a choice. `done` runs once the Home box has taken it. */
    choose(choice: { mode?: ChargerMode; goal?: ChargerGoal; amps?: number }, done?: () => void) {
      if (!may || set.isPending) return;
      set.mutate(choice, { onSuccess: () => done?.() });
    },
  };
}

export type HomeChargerState = ReturnType<typeof useHomeCharger>;

/** Waits until a value stands still, so holding a stepper asks the Home box once. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const SETTLE_MS = 250;

/**
 * The Plan tab: the goal in force, or the one someone is trying. A try asks `charger.plan`, which keeps nothing; only
 * `use` sends it, with Cheapest in the same choice. `open` is false while the tab isn't on the screen.
 */
export function useChargerPlan(place: HomeChargerPlace, state: HomeChargerState, open: boolean) {
  const { app, connected } = place;
  const { charger, o, prices, choose } = state;
  const [draft, setDraft] = useState<ChargerGoal | null>(null);
  const advice = charger?.control.blocked != null;
  const inForce = charger?.control.mode === 'cheapest' ? (charger.plan?.goal ?? charger.control.goal) : null;
  const goal = draft ?? inForce ?? charger?.control.goal ?? CHARGER_FIRST_GOAL;
  const changed = !chargerSameGoal(goal, inForce);
  const kept = !changed ? (charger?.plan ?? null) : null;
  const { kWh, readyBy } = goal;
  const asked = useSettled(
    useMemo(() => ({ kWh, readyBy }), [kWh, readyBy]),
    SETTLE_MS,
  );
  const input: HomeCallInput<'charger.plan'> = {
    ...(charger ? { device: charger.device } : {}),
    goal: asked,
  };
  const tried = useQuery({
    queryKey: homeAppQueryKey('charger.plan', input),
    queryFn: () => (app as HomeAppApi).call('charger.plan', input),
    enabled:
      app !== null && connected && open && charger !== null && kept === null && chargerHasHours(charger),
    retry: retryReadOnce,
    staleTime: 30_000,
    refetchInterval: IDLE_MS,
    placeholderData: keepPreviousData,
  });
  const answer = tried.data?.plan ?? null;
  // The last plan stays drawn while a new one is on its way, but its sentence would be about another goal.
  const plan = kept ?? (answer && chargerSameGoal(answer.goal, goal) ? answer : null);
  const words = chargerPlanWords(goal, plan, {
    ...o,
    advice,
    looking: tried.isFetching || !chargerSameGoal(asked, goal),
  });
  // Without a price for every hour Home would take the last ones that fit. Those are no advice, so none is filled.
  const drawn = useMemo(() => (advice && plan && !plan.fits ? { ...plan, hours: [] } : plan), [advice, plan]);
  const chart = useMemo(
    () => (open ? chargerPriceChart(prices.intervals, prices.basis, drawn, o) : null),
    [open, prices, drawn, o],
  );
  return {
    goal,
    words,
    chart,
    advice,
    /** The goal on the screen isn't the one Home follows yet. */
    changed,
    set: (next: Partial<ChargerGoal>) => setDraft({ ...goal, ...next }),
    use: () => choose({ mode: 'cheapest', goal }, () => setDraft(null)),
    drop: () => setDraft(null),
  };
}

function useChargerMonth(
  app: HomeAppApi | null,
  charger: HomeCharger | null,
  month: string | null,
  enabled: boolean,
) {
  const input: HomeCallInput<'charger.history'> = {
    ...(charger ? { device: charger.device } : {}),
    ...(month ? { month } : {}),
  };
  return useQuery({
    // Never on a timer: this month is read again once a charge begins or ends, and the past stays as it was.
    queryKey: [
      ...homeAppQueryKey('charger.history', input),
      month ? null : [charger?.charge?.started, charger?.last?.ended],
    ],
    queryFn: () => (app as HomeAppApi).call('charger.history', input),
    enabled: app !== null && charger !== null && enabled,
    retry: retryReadOnce,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
}

/** The History tab: this month, and back to the first one with a reading. */
export function useChargerHistory(place: HomeChargerPlace, state: HomeChargerState, open: boolean) {
  const { charger, o } = state;
  const [month, setMonth] = useState<string | null>(null);
  const today = homeDayKey(o.now, o);
  const past = month !== null && month < today.slice(0, 7) ? month : null;
  const read = useChargerMonth(place.app, charger, past, place.connected && open);
  const view = useMemo(
    () => (charger && read.data ? chargerHistoryView(read.data, charger, today, o) : null),
    [charger, read.data, today, o],
  );
  return {
    read,
    view,
    /** Another month is on its way; the last one is still drawn. */
    turning: read.isPlaceholderData,
    error: read.isError ? homeAppErrorText(read.error, { locale: o.locale }) : null,
    show: setMonth,
  };
}
