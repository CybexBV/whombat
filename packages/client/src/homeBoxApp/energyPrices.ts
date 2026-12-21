/** Dutch day-ahead prices. Both apps use Home's delivery clock, even while the phone is abroad. */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  ENERGY_PRICE_SOURCE,
  ENERGY_PRICE_TIME_ZONE,
  type EnergyPriceInterval,
  type EnergyPricesOutput,
  energyPriceHighlights,
  HOME_ENERGY_PRICES_MINOR,
  type HomeApiVersion,
} from '@whombat/home-api/v2';
import { homeDayKey } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_ENERGY_PRICES_WORDS } from '../i18n/messages/homeEnergyPrices';
import { type HomeEnergySwatch, homeEnergyScale, homeShiftDay } from './energy';
import { fillWords } from './words';

export type { EnergyPriceDay, EnergyPriceInterval, EnergyPricesOutput } from '@whombat/home-api/v2';

export const HOME_PRICE_QUARTER_MS = 15 * 60_000;
const HOUR = 4 * HOME_PRICE_QUARTER_MS;

export function homeEnergyPricesSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined) {
  return api?.major === 2 && api.minor >= HOME_ENERGY_PRICES_MINOR;
}

export function homeEnergyPricesWords(locale?: string | null) {
  return clientTree(locale, HOME_ENERGY_PRICES_WORDS);
}

export function homeEnergyPriceDay(at: number) {
  return homeDayKey(new Date(at), { timeZone: ENERGY_PRICE_TIME_ZONE });
}

export function homeEnergyPriceDate(day: string, locale?: string | null) {
  return new Intl.DateTimeFormat(formatLocaleOf(locale), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(day));
}

// Amsterdam's offset at 00:00 UTC is still the one at local midnight on both clock-change days.
export function homeEnergyPriceMidnight(day: string) {
  const utc = Date.parse(day);
  const localHour = new Intl.DateTimeFormat('en-GB', {
    timeZone: ENERGY_PRICE_TIME_ZONE,
    hour: 'numeric',
    hourCycle: 'h23',
  });
  return utc - Number(localHour.format(utc)) * HOUR;
}

const KINDS = ['market', 'import', 'export'] as const;
export type HomeEnergyPriceKind = (typeof KINDS)[number];
const SWATCH: Record<HomeEnergyPriceKind, HomeEnergySwatch> = {
  market: 'chart3',
  import: 'chart1',
  export: 'chart2',
};

export interface HomeEnergyPriceQuarter {
  /** UTC, unique even where two hours have the same clock reading. */
  start: string;
  end: string;
  time: string;
  range: string;
  /** A gap is still a selectable quarter. */
  available: boolean;
  rates: {
    key: HomeEnergyPriceKind;
    name: string;
    value: number | null;
    text: string;
    swatch: HomeEnergySwatch;
  }[];
  notes: string[];
  label: string;
}

export interface HomeEnergyPriceSelection {
  /** Current time on Home's clock in milliseconds. */
  now: number;
  day: string;
  history?: EnergyPricesOutput | null;
  selectedStart?: string | null;
  locale?: string | null;
}

/**
 * The published quarters are the facts. Use the same highlights as Home as time passes, including offline.
 * History never supplies a live price. A selected quarter stays on its UTC instant until the person changes day.
 */
export function homeEnergyPricesView(live: EnergyPricesOutput | null, o: HomeEnergyPriceSelection) {
  const w = homeEnergyPricesWords(o.locale);
  const locale = formatLocaleOf(o.locale);
  const today = homeEnergyPriceDay(o.now);
  const tomorrow = homeShiftDay(today, 1);
  // Just after midnight, the previous pair can still hold yesterday while the connection is down.
  const answer =
    o.day < today ? (o.history ?? (live?.days.some((d) => d.day === o.day) ? live : null)) : live;
  const day = answer?.days.find((d) => d.day === o.day);
  const settlement = day?.settlement ?? null;
  // A saved "not yet published" applies to tomorrow only. Never carry it forward as today's status.
  const noDay = live?.days[0]?.status === 'disabled' ? 'disabled' : 'missing';
  const status = day?.status === 'unpublished' && o.day !== tomorrow ? 'missing' : (day?.status ?? noDay);
  const count = day?.intervals.length ?? 0;
  const date = homeEnergyPriceDate(o.day, locale);
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 4,
    maximumFractionDigits: 6,
    useGrouping: false,
  });
  const price = (value: number | null) => {
    if (value === null) return '—';
    const amount = Math.abs(value);
    const digits =
      amount > 0 && amount < 0.000001
        ? new Intl.NumberFormat(locale, {
            maximumSignificantDigits: 3,
          }).format(amount)
        : number.format(amount);
    return `${value < 0 ? '−' : ''}€${digits}`;
  };
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: ENERGY_PRICE_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const clock = (at: number) => {
    const label = time.format(at);
    if (label.startsWith('02:')) {
      if (time.format(at + HOUR) === label) return `${label} (UTC+2)`;
      if (time.format(at - HOUR) === label) return `${label} (UTC+1)`;
    }
    return label;
  };
  const stamp = (iso: string) => {
    const at = Date.parse(iso);
    return `${homeEnergyPriceDate(homeEnergyPriceDay(at), locale)} · ${clock(at)}`;
  };
  const quarter = (
    at: number,
    interval: EnergyPriceInterval | undefined,
    hourly: boolean,
  ): HomeEnergyPriceQuarter => {
    const end = at + HOME_PRICE_QUARTER_MS;
    const range = `${clock(at)}–${clock(end)}`;
    const rates = KINDS.map((key) => {
      const value = interval?.[`${key}PerKwh`] ?? null;
      return { key, name: w[key], swatch: SWATCH[key], value, text: price(value) };
    });
    const notes: string[] = [];
    if (!interval) notes.push(w.unknown);
    else {
      if (hourly && interval.importPerKwh === null) notes.push(w.incompleteHour);
      if (interval.importPerKwh !== null && interval.exportPerKwh === null) notes.push(w.unknownExport);
      if (interval.marketPerKwh < 0) {
        notes.push(w.negativeMarket);
        if (interval.importPerKwh !== null && interval.importPerKwh > 0) notes.push(w.positiveImport);
      }
      if (interval.importPerKwh !== null && interval.importPerKwh < 0) notes.push(w.negativeImport);
      if (interval.exportPerKwh !== null && interval.exportPerKwh < 0) notes.push(w.negativeExport);
    }
    const labels = rates
      .filter((r) => r.value !== null)
      .map((r) => fillWords(w.rate, { name: r.name, value: r.text }));
    return {
      start: new Date(at).toISOString(),
      end: new Date(end).toISOString(),
      time: clock(at),
      range,
      available: !!interval,
      rates,
      notes,
      label: [range, ...labels, ...notes].join(' · '),
    };
  };

  const published = new Map(day?.intervals.map((p) => [Date.parse(p.start), p]));
  const midnight = homeEnergyPriceMidnight(o.day);
  const quarters = Array.from({ length: count ? (day?.expected ?? 0) : 0 }, (_, i) => {
    const at = midnight + i * HOME_PRICE_QUARTER_MS;
    return quarter(at, published.get(at), settlement === 'hour');
  });
  const currentIndex = o.day === today && count ? Math.floor((o.now - midnight) / HOME_PRICE_QUARTER_MS) : -1;
  const picked = quarters.findIndex((q) => q.start === o.selectedStart);
  const selectedIndex =
    picked >= 0 ? picked : currentIndex >= 0 ? currentIndex : quarters.findIndex((q) => q.available);
  const series = KINDS.map((key, index) => ({
    key,
    name: w[key],
    swatch: SWATCH[key],
    values: quarters.map((q) => q.rates[index]?.value ?? null),
  })).filter((s) => s.values.some((v) => v !== null));
  // Uncertain export credits need not hide a known buy price. Count each series separately.
  const priced = (key: 'import' | 'export') =>
    series.find((s) => s.key === key)?.values.filter((value) => value !== null).length ?? 0;
  const imports = priced('import');
  const exports = priced('export');
  const coverage =
    settlement && (imports < count || exports < count)
      ? `${w.import} · ${imports}/${quarters.length} · ${w.export} · ${exports}/${quarters.length}`
      : null;
  const values = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  // Price series share an axis, without stacking buy, sell and market amounts.
  const scale = homeEnergyScale([{ values }]);
  const timeTicks = quarters.flatMap((q, index) =>
    /^(00|06|12|18):00$/.test(q.time) ? [{ index, label: q.time }] : [],
  );
  const days = live?.days ?? [];
  const highlights = energyPriceHighlights(new Date(o.now).toISOString(), days);
  const point = (p: EnergyPriceInterval | null) => {
    if (!p) return null;
    const at = Date.parse(p.start);
    return quarter(at, p, days.find((d) => d.day === homeEnergyPriceDay(at))?.settlement === 'hour');
  };
  const current = point(highlights.current);
  const remainingMinutes = current ? Math.ceil((Date.parse(current.end) - o.now) / 60_000) : null;
  const when = (at: number) => {
    const date = homeEnergyPriceDay(at);
    const label =
      date === today ? w.today : date === tomorrow ? w.tomorrow : homeEnergyPriceDate(date, locale);
    return `${label} ${clock(at)}`;
  };
  const windows = highlights.cheapest.map((window) => {
    const start = Date.parse(window.start);
    const end = Date.parse(window.end);
    const sameDay = homeEnergyPriceDay(start) === homeEnergyPriceDay(end);
    return {
      ...window,
      duration: w.duration(window.hours),
      range: `${when(start)}–${sameDay ? clock(end) : when(end)}`,
      price: price(window.averageImportPerKwh),
    };
  });
  return {
    day: o.day,
    date,
    status,
    count,
    expected: day?.expected ?? null,
    statusText: fillWords(w[status], { count: String(count), expected: String(day?.expected ?? 0) }),
    settlement,
    settlementText:
      count === 0
        ? null
        : settlement === 'hour'
          ? w.hour
          : settlement === 'quarter'
            ? w.quarterRate
            : w.marketOnly,
    source: answer?.source ?? ENERGY_PRICE_SOURCE,
    fetched: day?.fetchedAt ? fillWords(w.fetched, { time: stamp(day.fetchedAt) }) : null,
    asOf: answer ? fillWords(w.asOf, { time: stamp(answer.asOf) }) : null,
    chart: {
      coverage,
      label: fillWords(w.chart, { date }),
      series,
      ...scale,
      timeTicks,
      pointLabel: (index: number) => quarters[index]?.range ?? '',
      formatValue: price,
    },
    quarters,
    currentIndex,
    selectedIndex,
    selected: quarters[selectedIndex] ?? null,
    current,
    next: point(highlights.next),
    remainingMinutes,
    remaining:
      remainingMinutes === null ? null : fillWords(w.remaining, { minutes: String(remainingMinutes) }),
    windows,
  };
}

export type HomeEnergyPricesView = ReturnType<typeof homeEnergyPricesView>;
