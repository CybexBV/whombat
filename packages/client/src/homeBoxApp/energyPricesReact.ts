/** Energy's date navigation, selected quarter and clock on the phone and web. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Day, energyPricesAnswer, type HomeApiVersion } from '@whombat/home-api/v2';
import { useEffect, useMemo, useState } from 'react';
import { type HomeAppApi, homeAppError, homeAppErrorText } from './api';
import { homeShiftDay } from './energy';
import {
  type EnergyPricesOutput,
  HOME_PRICE_QUARTER_MS,
  homeEnergyPriceDay,
  homeEnergyPricesSpoken,
  homeEnergyPricesView,
  homeEnergyPricesWords,
} from './energyPrices';
import { useHomeEnergyTariff } from './energyReact';
import { householdPrice } from './household';
import { homeAppQueryKey } from './reactBase';

export interface HomeEnergyPricesOptions {
  box: string;
  version?: Pick<HomeApiVersion, 'major' | 'minor'> | null;
  connected: boolean;
  connecting?: boolean;
  locale?: string | null;
}

export type HomeEnergyPriceTab = 'today' | 'tomorrow' | 'history';
interface Selection {
  box: string;
  tab: HomeEnergyPriceTab;
  historyDay: string | null;
  start: string | null;
}

interface Read {
  output: EnergyPricesOutput;
  /** Difference between Home's clock and this device's. */
  offset: number;
}

function usePrices(api: HomeAppApi | null, box: string, enabled: boolean, day?: string) {
  const qc = useQueryClient();
  const input = day ? { day } : {};
  const queryKey = homeAppQueryKey('energy.prices', { box, ...input });
  return useQuery({
    queryKey,
    queryFn: async (): Promise<Read> => {
      if (!api) throw new Error('No Home session');
      const sent = Date.now();
      const output = await api.call('energy.prices', input);
      if (!energyPricesAnswer(input, output)) throw new Error('Unexpected delivery day');
      // When the clocks agree, count time in transit too. Replaying a cached answer must never restart its clock.
      const previous = qc.getQueryData<Read>(queryKey);
      const asOf = Date.parse(output.asOf);
      const offset =
        previous && Date.parse(previous.output.asOf) >= asOf
          ? previous.offset
          : asOf - Math.min(Date.now(), Math.max(sent, asOf));
      return { output, offset };
    },
    enabled: enabled && api !== null,
    // Home can be on the local network with no internet.
    networkMode: 'always',
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) =>
      query.state.status === 'error' && transient(query.state.error) ? 60_000 : false,
  });
}

/** Keep published values through a network drop, never through an access refusal. */
function transient(error: unknown) {
  const code = homeAppError(error)?.code;
  return !code || code === 'unreachable' || code === 'busy' || code === 'tunnel';
}

function usable(read: ReturnType<typeof usePrices>) {
  return transient(read.error) ? read.data : null;
}

export function useHomeEnergyPrices(api: HomeAppApi | null, o: HomeEnergyPricesOptions) {
  const { box, connected, locale } = o;
  const supported = homeEnergyPricesSpoken(o.version);
  const online = supported && connected && api !== null;
  const words = homeEnergyPricesWords(locale);
  const [picked, setPicked] = useState<Selection | null>(null);
  const selection: Selection =
    picked?.box === box ? picked : { box, tab: 'today', historyDay: null, start: null };
  const live = usePrices(api, box, online);
  const read = supported ? usable(live) : null;
  const offset = read?.offset ?? 0;
  const [tick, setTick] = useState(() => Date.now());
  const now = Math.max(tick, live.dataUpdatedAt) + offset;
  const today = homeEnergyPriceDay(now);
  const tomorrow = homeShiftDay(today, 1);
  // A positive answer about today's contract is required. A failed price read must never suggest the fixed rate.
  const fixedToday = read?.output.days.find((d) => d.day === today)?.settlement === null;
  const tariff = useHomeEnergyTariff(api, online && fixedToday);
  const historyDay = selection.historyDay ?? homeShiftDay(today, -1);
  const { tab } = selection;
  const day = tab === 'history' ? historyDay : tab === 'today' ? today : tomorrow;
  const past = usePrices(api, box, online && tab === 'history', historyDay);
  const history = supported && transient(live.error) && tab === 'history' ? usable(past)?.output : null;
  const qc = useQueryClient();
  const refetchLive = live.refetch;

  // Anchor the countdown to the next clock minute. Let a late timer after sleep jump straight to the
  // correct quarter and date, even if the request fails or the session is still reconnecting.
  useEffect(() => {
    if (!supported) return;
    let timer: ReturnType<typeof setTimeout>;
    let quarter = Math.floor((Date.now() + offset) / HOME_PRICE_QUARTER_MS);
    const update = () => {
      const deviceNow = Date.now();
      const at = deviceNow + offset;
      const next = Math.floor(at / HOME_PRICE_QUARTER_MS);
      setTick(deviceNow);
      if (next !== quarter && online) {
        void refetchLive();
        void qc.invalidateQueries({ queryKey: homeAppQueryKey('energy') });
      }
      quarter = next;
      // A window that starts exactly now stops being a future option as soon as the clock advances.
      timer = setTimeout(update, at % HOME_PRICE_QUARTER_MS === 0 ? 1 : 60_000 - (at % 60_000));
    };
    update();
    return () => clearTimeout(timer);
  }, [supported, online, offset, refetchLive, qc]);

  const view = useMemo(() => {
    if (!read && !history) return null;
    return homeEnergyPricesView(read?.output ?? null, {
      now,
      day,
      history,
      locale,
      selectedStart: selection.start,
    });
  }, [read, history, now, day, locale, selection.start]);
  const setTab = (next: HomeEnergyPriceTab) => setPicked({ box, tab: next, historyDay, start: null });
  const showDay = (date: string) => {
    if (!Day.safeParse(date).success || date > tomorrow) return false;
    if (date === today || date === tomorrow) setTab(date === today ? 'today' : 'tomorrow');
    else setPicked({ box, tab: 'history', historyDay: date, start: null });
    return true;
  };
  const select = (index: number | null) => {
    if (index !== null && !view?.quarters[index]) return;
    setPicked({ ...selection, start: index === null ? null : (view?.quarters[index]?.start ?? null) });
  };
  const failure = (tab === 'history' && past.error) || live.error;
  const waiting = supported && o.connecting === true && !read && !failure;
  const offline = (!online && !waiting) || homeAppError(failure)?.code === 'unreachable';
  const query = tab === 'history' ? past : live;
  return {
    supported,
    fixed:
      fixedToday && tariff.data?.tariff && !tariff.error
        ? householdPrice(tariff.data.tariff, { locale })
        : null,
    words,
    view,
    /** What Home published for today and tomorrow, for a chart that runs past midnight. */
    published: read?.output ?? null,
    /** How far Home's clock is ahead of this device's, in milliseconds. */
    ahead: offset,
    tab,
    day,
    today,
    tomorrow,
    historyDay,
    setTab,
    showDay,
    select,
    hasNextDay: day < tomorrow,
    step: (by: -1 | 1) => showDay(homeShiftDay(day, by)),
    offline,
    error: !supported
      ? null
      : offline
        ? words.offline
        : failure
          ? homeAppErrorText(failure, { locale })
          : null,
    loading: waiting || (online && query.isPending),
    refreshing: live.isFetching || (tab === 'history' && past.isFetching),
    refresh() {
      if (!online) return;
      void live.refetch();
      if (tab === 'history') void past.refetch();
    },
  };
}

export type HomeEnergyPricesState = ReturnType<typeof useHomeEnergyPrices>;
