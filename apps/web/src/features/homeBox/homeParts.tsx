/**
 * Home's shared pieces (docs/decisions/home.md): its addresses and links, the words that hold a value, the tiles, the
 * live mark and the day's chart, drawn as Whombat Home's design reference draws them.
 */

import { Link, useNavigate } from '@tanstack/react-router';
import {
  formatHomeNumber,
  formatHomeWatts,
  type History,
  HomeBoxError,
  type HomeChartScale,
  type HomeHeaderView,
  type HomeTab,
  type HomeTarget,
  type HomeTileView,
  type HomeViewOptions,
  homeBoxErrorText,
  homeBoxWords,
  homeChartDay,
  homeChartScale,
  homeHeaderView,
  homeList,
  type Maker,
  type PairedBox,
  type Unit,
} from '@whombat/client/home-box';
import { householdSpoken } from '@whombat/client/home-box-app';
import { ChevronLeft, Eye, type LucideIcon } from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useState } from 'react';
import { TimeChart, type TimeSeries } from '../../components/charts';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import styles from './HomeSection.module.css';

export type HomeView =
  /** A shared Home box's own start (`/homebox/<key>`): Home from Home API 2.13, Rooms below it. */
  | { kind: 'home' }
  /** Routines and Activity, on a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/). */
  | { kind: 'household'; place: 'routines' | 'activity' }
  | { kind: 'tab'; tab: HomeTab }
  | { kind: 'room'; room: string }
  | { kind: 'device'; device: string }
  | { kind: 'discover' }
  | { kind: 'compareSetup' }
  /** An automation's own page: a shared Home box at Home API 2.1 only. */
  | { kind: 'rule'; rule: string }
  /** The automation editor: a new one (`rule` null) or a change to one, for owners and admins. */
  | { kind: 'ruleEdit'; rule: string | null };

/** Devices' filters, kept in the address so Back returns to them. */
export interface HomeDevicesSearch {
  maker?: Maker;
  differs?: boolean;
  find?: string;
}

/** Home's address: Devices' filters, and the earlier day Compare shows (`2026-12-10`). */
export interface HomeSearch extends HomeDevicesSearch {
  day?: string;
}

export type Words = ReturnType<typeof homeBoxWords>;

/**
 * The address of a page of Home, for links: under `/home` on a Whombat's own Home, under `/homebox/<key>` in a shared
 * Home box (`base`, its pages' start). On a Home box at Home API 2.13 (`household`) its start is Home, and Rooms has an
 * address of its own (`/rooms`).
 */
export function homePath(
  target: HomeTarget,
  base = '/home',
  household = false,
): { to: string; params?: Record<string, string> } {
  if (base !== '/home') {
    switch (target.kind) {
      case 'tab':
        return {
          to: target.tab === 'rooms' ? (household ? `${base}/rooms` : base) : `${base}/${target.tab}`,
        };
      case 'room':
        return { to: `${base}/rooms/${encodeURIComponent(target.room)}` };
      case 'device':
        return { to: `${base}/devices/${encodeURIComponent(target.device)}` };
    }
  }
  switch (target.kind) {
    case 'tab':
      return target.tab === 'rooms' ? { to: '/home' } : { to: '/home/$tab', params: { tab: target.tab } };
    case 'room':
      return { to: '/home/rooms/$room', params: { room: target.room } };
    case 'device':
      return { to: '/home/devices/$device', params: { device: target.device } };
  }
}

/** An automation's page under a shared Home box's pages (`base`). */
export function homeRulePath(base: string, rule: string): string {
  return `${base}/automations/${encodeURIComponent(rule)}`;
}

/** The automation editor under a shared Home box's pages (`base`): a new one (`rule` null) or a change to `rule`. */
export function homeRuleEditPath(base: string, rule: string | null): string {
  return rule ? `${homeRulePath(base, rule)}/edit` : `${base}/automations/new`;
}

/** A link to a page of Home. */
export function HomeLink({
  target,
  className,
  children,
  ...rest
}: {
  target: HomeTarget;
  className?: string;
  children: ReactNode;
  'aria-current'?: 'page';
  'aria-label'?: string;
}) {
  const here = useHomeBoxHere();
  const household = householdSpoken(here?.version?.major === 2 ? here.version.minor : null);
  const { to, params } = homePath(target, useHomeBase(), household);
  return (
    // Only the page itself is current: Rooms (`/home`) isn't marked on the pages under it.
    <Link
      to={to as never}
      params={params as never}
      className={className}
      activeOptions={{ exact: true, includeSearch: false }}
      {...rest}
    >
      {children}
    </Link>
  );
}

/** Goes to a page of Home in the open Home box, as a `HomeLink` would (a room's picker). */
export function useHomeGo(): (target: HomeTarget) => void {
  const navigate = useNavigate();
  const here = useHomeBoxHere();
  const household = householdSpoken(here?.version?.major === 2 ? here.version.minor : null);
  const base = useHomeBase();
  return (target) => {
    const { to, params } = homePath(target, base, household);
    void navigate({ to: to as never, params: params as never });
  };
}

/** Below 720px the page is the design's phone width: tabs as a segmented row, charts with less room for words. */
export function useNarrow(): boolean {
  const query = '(max-width: 720px)';
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const change = () => setNarrow(list.matches);
    change();
    list.addEventListener('change', change);
    return () => list.removeEventListener('change', change);
  }, []);
  return narrow;
}

export function Problem({ w, text, onRetry }: { w: Words; text: string; onRetry: () => void }) {
  return (
    <section className={styles.card}>
      <div className={styles.notice}>
        <span role="alert">{text}</span>
        <button type="button" className={cx(styles.btn, styles.small)} onClick={onRetry}>
          {w.section.retry}
        </button>
      </div>
    </section>
  );
}

/** A Home box's refusal in its words (“Whombat can’t reach the Home box right now.”); anything else: try again. */
export function problemText(error: unknown, w: Words, o: HomeViewOptions): string {
  return error instanceof HomeBoxError ? homeBoxErrorText(error, o) : w.section.loadError;
}

/** Words with one part drawn apart (an entity id in mono): `{name}` in `text` becomes `value`. */
export function Template({ text, name, value }: { text: string; name: string; value: ReactNode }) {
  const [before, after = ''] = text.split(`{${name}}`);
  return (
    <>
      {before}
      {value}
      {after}
    </>
  );
}

export function BackLink({ target, label }: { target: HomeTarget; label: string }) {
  return (
    <HomeLink target={target} className={styles.back}>
      <Icon icon={ChevronLeft} size={16} />
      {label}
    </HomeLink>
  );
}

export function ShadowLine({ text, icon = Eye }: { text: string; icon?: LucideIcon }) {
  return (
    <p className={styles.shadow}>
      <Icon icon={icon} size={18} />
      <span>{text}</span>
    </p>
  );
}

/* Tiles -------------------------------------------------------------------------------------------------------- */

export function Tiles({
  tiles,
  icons = {},
}: {
  tiles: readonly HomeTileView[];
  icons?: Record<string, LucideIcon>;
}) {
  const count = tiles.length;
  return (
    <div
      className={cx(styles.tiles, count % 2 === 0 && styles.four)}
      style={{ '--tiles': String(count) } as CSSProperties}
    >
      {tiles.map((t) => {
        const icon = icons[t.id];
        const inner = (
          <>
            <span className={styles.label}>
              {icon ? (
                <>
                  <Icon icon={icon} size={13} />{' '}
                </>
              ) : null}
              {t.label}
            </span>
            <div
              className={cx(styles.tileValue, t.figure.word && styles.tileWord)}
              data-home-tile-value={t.id}
            >
              {t.figure.value}
              {t.figure.unit ? <small className={styles.tileUnit}>{t.figure.unit}</small> : null}
              {t.after ? <small className={styles.tileUnit}>{t.after}</small> : null}
            </div>
            {t.sub ? <span className={styles.tileSub}>{t.sub}</span> : null}
          </>
        );
        return t.to ? (
          <HomeLink key={t.id} target={t.to} className={styles.tile}>
            {inner}
          </HomeLink>
        ) : (
          <div key={t.id} className={styles.tile}>
            {inner}
          </div>
        );
      })}
    </div>
  );
}

/** Whether the open Home box's session is still being set up (an app start, a page refresh). */
export function useHomeConnecting(): boolean {
  return useHomeBoxHere()?.state.phase === 'connecting';
}

/** The status dot of a header's tone: green, an empty ring while connecting, amber. */
export function headDot(tone: HomeHeaderView['tone']): string | undefined {
  return tone === 'ok' ? styles.stOk : tone === 'wait' ? styles.stOff : styles.stWarn;
}

export function LiveMark({ box, w, o }: { box: PairedBox; w: Words; o: HomeViewOptions }) {
  const head = homeHeaderView(box, null, o, useHomeConnecting());
  return (
    <span className={styles.live}>
      <span className={cx(styles.st, headDot(head.tone))} aria-hidden="true" />
      {head.tone === 'ok' ? w.section.live : head.live}
    </span>
  );
}

/* Charts ------------------------------------------------------------------------------------------------------- */

export const CHART_PAD = { left: 40, right: 120, top: 14, bottom: 26 } as const;
export const CHART_PAD_NARROW = { left: 34, right: 64, top: 14, bottom: 26 } as const;

/** A chart's figures in a unit: one decimal for temperatures and kW, whole for the rest. */
export function unitFormat(
  unit: Unit | 'kW',
  o: HomeViewOptions,
): { value: (v: number) => string; tick: (v: number) => string } {
  const n = (v: number, d: number) => formatHomeNumber(v, d, o.locale);
  switch (unit) {
    case 'kW':
      // The design writes the energy axis in tenths (`2.0`), as the figures are.
      return { value: (v) => `${n(v, 1)} kW`, tick: (v) => n(v, 1) };
    case '°C':
    case 'V':
    case 'A':
    case 'm/s':
    case 'mm/h':
    case 'kWh':
      return { value: (v) => `${n(v, 1)} ${unit}`, tick: (v) => n(v, Number.isInteger(v) ? 0 : 1) };
    case 'W':
      return { value: (v) => formatHomeWatts(v, o.locale), tick: (v) => n(v, 0) };
    default:
      return { value: (v) => `${n(v, 0)} ${unit}`, tick: (v) => n(v, 0) };
  }
}

export interface ChartLine {
  key: string;
  name: string;
  color: string;
  values: readonly (number | null)[];
  area?: boolean;
  dash?: boolean;
}

export function DayChart({
  history,
  lines,
  unit,
  label,
  height = 220,
  scale,
  o,
}: {
  history: History;
  lines: readonly ChartLine[];
  unit: Unit | 'kW';
  label: string;
  height?: number;
  scale?: HomeChartScale;
  o: HomeViewOptions;
}) {
  const narrow = useNarrow();
  const w = homeBoxWords(o.locale);
  const day = homeChartDay(history);
  const fmt = unitFormat(unit, o);
  const s = scale ?? homeChartScale(lines.flatMap((l) => l.values));
  const n = Math.max(0, ...lines.map((l) => l.values.length));
  // Lines that end on the same figure share one label (“Home and Home Assistant 21.8 °C”).
  const ends = lines.map((l) => {
    for (let i = l.values.length - 1; i >= 0; i--)
      if (l.values[i] != null) return fmt.value(l.values[i] as number);
    return null;
  });
  const shareLabel = lines.length > 1 && ends.every((e) => e !== null && e === ends[0]);
  const series: TimeSeries[] = lines.map((l, i) => ({
    key: l.key,
    label: l.name,
    color: l.color,
    values: l.values,
    ...(l.area ? { area: true } : {}),
    ...(l.dash ? { dash: true } : {}),
    ...(shareLabel
      ? // On a phone the names don't fit beside the line; the legend over the chart has them.
        i === 0 && !narrow
        ? {
            endLabel: homeList(
              lines.map((x) => x.name),
              o.locale,
            ),
          }
        : {}
      : { endLabel: l.name }),
  }));
  return (
    <div className={styles.chart}>
      <TimeChart
        label={label}
        height={height}
        series={series}
        min={s.min}
        max={s.max}
        ticks={s.ticks}
        tickLabel={fmt.tick}
        timeTicks={day.timeTicks}
        pointLabel={day.pointLabel}
        formatValue={fmt.value}
        extend={Math.max(0, day.points - Math.max(0, n - 1))}
        marker={{ index: day.now, label: w.device.now }}
        endDots={false}
        pad={narrow ? CHART_PAD_NARROW : CHART_PAD}
        soft
        axisText={12}
      />
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string; dash?: boolean }[] }) {
  return (
    <div className={cx(styles.chEnd, styles.legendEnd, styles.legend)}>
      {items.map((i) => (
        <span key={i.name}>
          <i className={i.dash ? styles.dash : undefined} style={{ borderColor: i.color }} />
          {i.name}
        </span>
      ))}
    </div>
  );
}

/** One value with Home Assistant's reading of it: the two lines drawn side by side, Home's solid and the other dashed. */
export function beside(history: History): boolean {
  return history.series.length === 1 && history.series[0]?.homeAssistant != null;
}

/** The chart colours in turn, for a chart of several values. */
export function chartColor(i: number): string {
  return `var(--chart${(i % 4) + 1})`;
}
