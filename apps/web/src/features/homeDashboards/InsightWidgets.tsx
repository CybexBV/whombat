/**
 * The dashboard's insight widgets on the web (whombat-home docs/design-handoff/home-dashboard-widgets/next.html, the
 * Insights page): a reading's statistics over a day, week or month with earlier periods a click away, where the power
 * goes now or on average, and the devices' activity timeline by kind and period. What each shows comes from
 * `@whombat/client/home-box-app` (`dashInsights.ts`); the pointer or the arrow keys read the line point by point.
 * Nothing here controls anything, so a paused dashboard draws them the same.
 */
import { homeBoxErrorText, homeDay } from '@whombat/client/home-box';
import {
  DASH_DISTRIBUTION_PERIODS,
  DASH_STAT_RANGES,
  DASH_TIMELINE_FILTERS,
  DASH_TIMELINE_RANGES,
  type DashChartSwatch,
  type DashDistributionPeriod,
  type DashDistributionWidget,
  type DashStatisticsWidget,
  type DashStatRange,
  type DashStatsPlot,
  type DashTimelineFilter,
  type DashTimelineRange,
  type DashTimelineRow,
  type DashTimelineWidget,
  type DashWidgetSection,
  dashAreas,
  dashCurve,
  dashDistributionView,
  dashInsightsWords,
  dashOldData,
  dashPointAt,
  dashStatisticsView,
  dashStatsStep,
  dashTimelineView,
  fillWords,
} from '@whombat/client/home-box-app';
import {
  useDashDistributionAverages,
  useDashStatistics,
  useDashTimeline,
} from '@whombat/client/home-box-app/react';
import {
  Activity,
  Blinds,
  Cable,
  ChartLine,
  ChartPie,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  DoorOpen,
  Droplets,
  Fan,
  Fence,
  Info,
  Lightbulb,
  Lock,
  type LucideIcon,
  Plug,
  PlugZap,
  Radar,
  Thermometer,
  TriangleAlert,
  Warehouse,
  Zap,
} from 'lucide-react';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import type { DashCtx } from './dashboardSections';
import s from './InsightWidgets.module.css';

const swatch = (name: DashChartSwatch) => `var(--${name})`;

/** Statistics, the power breakdown or the activity timeline; nothing for another kind. */
export function InsightWidgets({ widget, ctx }: { widget: DashWidgetSection; ctx: DashCtx }) {
  switch (widget.kind) {
    case 'statistics':
      return <StatisticsCard widget={widget} ctx={ctx} />;
    case 'distribution':
      return <DistributionCard widget={widget} ctx={ctx} />;
    case 'timeline':
      return <TimelineCard widget={widget} ctx={ctx} />;
    default:
      return null;
  }
}

/* The card -------------------------------------------------------------------------------------------------------- */

function Card({
  kind,
  icon,
  title,
  side,
  children,
}: {
  kind: string;
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={s.card} aria-labelledby={id} data-dash-widget={kind}>
      <div className={s.head}>
        <Icon icon={icon} size={21} />
        <h2 id={id}>{title}</h2>
        {side ? <div className={s.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Segments<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <SegmentedControl
      options={options}
      value={value}
      onChange={onChange}
      label={label}
      size="sm"
      variant="soft"
      className={cx(s.segments, className)}
    />
  );
}

/** An answer that couldn't be read again: when the one on screen is from, and a way to try once more. */
function Old({ text, again, label }: { text: string; again: () => void; label: string }) {
  return (
    <p className={s.notice} role="status">
      <Icon icon={TriangleAlert} size={16} />
      <span>{text}</span>
      <button type="button" className={s.link} onClick={again}>
        {label}
      </button>
    </p>
  );
}

function useWidth<E extends HTMLElement>(): [RefObject<E | null>, number] {
  const ref = useRef<E>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** The home's clock, read again each minute so today and the last seven days move on. */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/* Statistics ------------------------------------------------------------------------------------------------------ */

const UNIT_ICON: Partial<Record<string, LucideIcon>> = { '°C': Thermometer, '%': Droplets, W: Zap, kWh: Zap };

function StatisticsCard({ widget, ctx }: { widget: DashStatisticsWidget; ctx: DashCtx }) {
  const now = useMinute();
  const o = useMemo(() => ({ ...ctx.o, now: ctx.o.now ?? now }), [ctx.o, now]);
  const words = dashInsightsWords(o.locale);
  const w = words.statistics;
  const today = homeDay(o);
  const [range, setRange] = useState<DashStatRange>('day');
  const [day, setDay] = useState<string | null>(null);
  const asked = day ?? today;
  const rooms = ctx.widgetRooms ?? ctx.view.rooms;
  const probe = dashStatisticsView(widget, { ...ctx.view, rooms }, null, range, asked, today, o);
  const q = useDashStatistics(ctx.app, widget.value, asked, range, today, probe.state === 'shown');
  const view = dashStatisticsView(widget, { ...ctx.view, rooms }, q.data ?? null, range, asked, today, o);
  const icon = UNIT_ICON[view.unit ?? ''] ?? ChartLine;
  if (view.state !== 'shown')
    return (
      <Card kind="statistics" icon={icon} title={view.title}>
        <p className={s.empty}>{view.state === 'gone' ? w.gone : w.notNumber}</p>
      </Card>
    );
  const shown = q.data ?? null;
  const earlier = dashStatsStep(shown, -1, today);
  const later = dashStatsStep(shown, 1, today);
  const busy = q.isPlaceholderData || (q.isFetching && !view.plot && !!q.data);
  const choose = (r: DashStatRange) => {
    setRange(r);
    setDay(null);
  };
  return (
    <Card kind="statistics" icon={icon} title={view.title} side={view.unit}>
      <div className={s.seg}>
        <small className={s.small}>{view.place}</small>
        <Segments
          options={DASH_STAT_RANGES.map((r) => ({ value: r, label: w.ranges[r] }))}
          value={range}
          onChange={choose}
          label={w.rangeGroup}
        />
      </div>
      <div className={cx(s.stats, busy && s.busy)}>
        {(
          view.stats ?? [
            { key: 'low', label: w.low, text: '—' },
            { key: 'average', label: w.average, text: '—' },
            { key: 'high', label: w.high, text: '—' },
          ]
        ).map((st) => (
          <div key={st.key}>
            <small className={s.small}>{st.label}</small>
            <b>{st.text}</b>
          </div>
        ))}
      </div>
      {view.plot ? (
        <StatsPlot plot={view.plot} samples={view.samples} busy={busy} />
      ) : q.isError && !q.data ? (
        <p className={s.empty} role="alert">
          {homeBoxErrorText(q.error, o)}
        </p>
      ) : view.nothing ? (
        <p className={s.empty}>{w.nothing}</p>
      ) : (
        <div className={s.wait} role="status" aria-label={w.loading} />
      )}
      {q.isError && q.data ? (
        <Old text={dashOldData(q.dataUpdatedAt, o)} again={() => void q.refetch()} label={words.readAgain} />
      ) : null}
      {view.stale ? <p className={cx(s.small, s.note)}>{view.stale}</p> : null}
      <div className={s.bottom}>
        <div className={s.nav}>
          <button
            type="button"
            className={s.step}
            disabled={!earlier}
            aria-label={w.earlier}
            onClick={() => earlier && setDay(earlier)}
          >
            <Icon icon={ChevronLeft} size={18} />
          </button>
          <span className={s.period} aria-live="polite">
            {view.period || '—'}
          </span>
          <button
            type="button"
            className={s.step}
            disabled={!later}
            aria-label={w.later}
            onClick={() => later && setDay(later === today ? null : later)}
          >
            <Icon icon={ChevronRight} size={18} />
          </button>
          {view.latest ? <b className={cx(s.latest, view.stale && s.dim)}>{view.latest}</b> : null}
        </div>
      </div>
    </Card>
  );
}

const PLOT_H = 130;

/** Reading the line point by point: the pointer's place, or the arrow keys from the newest point. */
function usePoint(count: number) {
  const [at, setAt] = useState<number | null>(null);
  const shown = at === null ? null : Math.min(at, Math.max(0, count - 1));
  const onKeyDown = (e: KeyboardEvent) => {
    const last = count - 1;
    if (last < 0) return;
    const from = shown ?? last;
    const by: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, PageUp: -10, PageDown: 10 };
    let next: number | null = null;
    if (e.key in by) next = from + (by[e.key] as number);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    else if (e.key === 'Escape') {
      setAt(null);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(last, next)));
  };
  return {
    at: shown,
    set: setAt,
    focus: { onKeyDown, onFocus: () => setAt(count - 1), onBlur: () => setAt(null) },
  };
}

function StatsPlot({
  plot,
  samples,
  busy,
}: {
  plot: DashStatsPlot;
  samples: readonly (number | null)[];
  busy: boolean;
}) {
  const gradient = useId();
  const [ref, width] = useWidth<HTMLDivElement>();
  const point = usePoint(plot.points);
  const tip = point.at === null ? null : plot.tip(point.at);
  const frac = point.at === null ? 0 : point.at / Math.max(1, plot.points - 1);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width > 0) point.set(dashPointAt(plot, (e.clientX - box.left) / box.width));
  };
  // The line keeps the design's margins: the low sits 18 px above the bottom, the high 14 px below the top.
  const top = 14;
  const inner = PLOT_H - top - 18;
  const curve = width > 0 ? dashCurve(samples, plot, width, inner) : null;
  return (
    <div className={cx(s.plot, busy && s.busy)}>
      {/* biome-ignore lint/a11y/useSemanticElements: a chart read point by point with the keyboard, not form fields */}
      <div
        ref={ref}
        className={s.graph}
        role="group"
        aria-label={plot.label}
        tabIndex={plot.points ? 0 : -1}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => point.set(null)}
        {...point.focus}
      >
        {curve ? (
          <svg viewBox={`0 0 ${width} ${PLOT_H}`} aria-hidden="true">
            <defs>
              <linearGradient id={gradient} x2="0" y2="1">
                <stop stopColor="var(--chart2)" stopOpacity={0.29} />
                <stop offset="1" stopColor="var(--chart2)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <path
              d={`M0 ${top}H${width}M0 ${top + inner / 2}H${width}M0 ${top + inner}H${width}`}
              stroke="var(--line)"
              strokeDasharray="3 4"
            />
            <g transform={`translate(0 ${top})`}>
              {dashAreas(curve.paths, PLOT_H - top).map((d) => (
                <path key={`a${d.slice(0, 24)}`} d={d} fill={`url(#${gradient})`} />
              ))}
              {curve.paths.map((d) => (
                <path
                  key={d.slice(0, 24)}
                  d={d}
                  fill="none"
                  stroke="var(--chart2)"
                  strokeWidth={2.6}
                  strokeLinecap="round"
                />
              ))}
              {curve.dots.map(([x, y]) => (
                <circle key={`${x}-${y}`} cx={x} cy={y} r={1.8} fill="var(--chart2)" />
              ))}
              {curve.end ? (
                <circle
                  cx={curve.end[0]}
                  cy={curve.end[1]}
                  r={4}
                  fill="var(--chart2)"
                  stroke="var(--sf)"
                  strokeWidth={2}
                />
              ) : null}
            </g>
          </svg>
        ) : null}
        {tip ? (
          <div className={cx(s.tip, frac > 0.5 && s.flip)} style={{ left: `${frac * 100}%` }}>
            <span aria-live="polite" className={cx(tip.gap && s.gap)}>
              {tip.when} · {tip.text}
            </span>
          </div>
        ) : null}
      </div>
      <div className={s.ticks} aria-hidden="true">
        {plot.timeTicks.map((t) => (
          <span
            key={`${t.at}-${t.label}`}
            style={{ left: `${t.at * 100}%`, transform: `translateX(-${t.at * 100}%)` }}
          >
            {t.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/* Power breakdown ------------------------------------------------------------------------------------------------- */

function DistributionCard({ widget, ctx }: { widget: DashDistributionWidget; ctx: DashCtx }) {
  const o = ctx.o;
  const words = dashInsightsWords(o.locale);
  const w = words.distribution;
  const [period, setPeriod] = useState<DashDistributionPeriod>('now');
  const [chosen, setChosen] = useState<string | null>(null);
  const a = useDashDistributionAverages(ctx.app, widget.values, period, homeDay(o));
  const view = dashDistributionView(widget, ctx.view, period, a.averages, o);
  const part = view.parts.find((p) => p.key === chosen) ?? null;
  const side =
    period === 'now' ? (
      <>
        <span className={s.live} aria-hidden="true" />
        {w.periods.now}
      </>
    ) : (
      w.periods[period]
    );
  let body: ReactNode;
  if (view.state === 'noneLeft') body = <p className={s.empty}>{w.noneLeft}</p>;
  else if (view.state === 'shown')
    body = (
      <div className={cx(s.energy, a.busy && s.busy)}>
        <div className={s.ring} role="img" aria-label={view.label}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            {view.parts.map((p, i) => {
              const arc = view.arcs[i];
              if (!arc) return null;
              return (
                <circle
                  key={p.key}
                  cx={50}
                  cy={50}
                  r={42}
                  pathLength={100}
                  fill="none"
                  stroke={swatch(p.swatch)}
                  strokeWidth={11}
                  strokeDasharray={`${arc.length} ${100 - arc.length}`}
                  strokeDashoffset={-arc.start}
                  opacity={part && part.key !== p.key ? 0.35 : 1}
                />
              );
            })}
          </svg>
          <div>
            <b className={s.big}>{view.total}</b>
            <small className={s.small}>{view.totalLine}</small>
          </div>
        </div>
        <div className={s.key}>
          {view.parts.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={chosen === p.key}
              onClick={() => setChosen(chosen === p.key ? null : p.key)}
              data-dash-share={p.key}
            >
              <span className={s.swatch} style={{ background: swatch(p.swatch) }} />
              <span className={s.grow}>{p.name}</span>
              <b>{p.percent}</b>
            </button>
          ))}
          {part ? (
            <p className={s.detail} role="status">
              {part.detail}
              {part.members.length ? (
                <>
                  <br />
                  {fillWords(w.includes, { names: part.members.join(', ') })}
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      </div>
    );
  else if (a.error && !a.averages)
    body = (
      <p className={s.empty} role="alert">
        {homeBoxErrorText(a.error, o)}
      </p>
    );
  else if (view.state === 'loading') body = <div className={s.wait} role="status" aria-label={w.loading} />;
  else body = <p className={s.empty}>{view.state === 'none' ? w.none : w.nothing}</p>;
  return (
    <Card kind="distribution" icon={ChartPie} title={view.title} side={side}>
      {body}
      {a.error && a.averages ? (
        <Old text={dashOldData(a.updatedAt, o)} again={a.readAgain} label={words.readAgain} />
      ) : null}
      {view.notes.length ? (
        <div className={s.notes}>
          {view.notes.map((n) => (
            <p key={n} className={s.small}>
              {n}
            </p>
          ))}
        </div>
      ) : null}
      <div className={s.bottom}>
        {view.most ? (
          <div className={s.foot}>
            <Icon icon={Zap} size={16} />
            <span>{view.most}</span>
          </div>
        ) : null}
        {view.state !== 'noneLeft' ? (
          <Segments
            options={DASH_DISTRIBUTION_PERIODS.map((p) => ({ value: p, label: w.periods[p] }))}
            value={period}
            onChange={(p) => {
              setPeriod(p);
              setChosen(null);
            }}
            label={w.periodGroup}
            className={s.wide}
          />
        ) : null}
      </div>
    </Card>
  );
}

/* Activity timeline ----------------------------------------------------------------------------------------------- */

const KIND_ICON: Record<DashTimelineRow['deviceKind'], LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  contact: DoorOpen,
  sensor: Radar,
  button: CircleDot,
  power: Plug,
  energy: Zap,
  ventilation: Fan,
  charger: PlugZap,
  interface: Cable,
  valve: Droplets,
  gate: Fence,
  garage: Warehouse,
  lock: Lock,
};

const PAGE = 8;

function TimelineCard({ widget, ctx }: { widget: DashTimelineWidget; ctx: DashCtx }) {
  const now = useMinute();
  const o = useMemo(() => ({ ...ctx.o, now: ctx.o.now ?? now }), [ctx.o, now]);
  const words = dashInsightsWords(o.locale);
  const w = words.timeline;
  const [filter, setFilter] = useState<DashTimelineFilter>('all');
  const [range, setRange] = useState<DashTimelineRange>('today');
  const [limit, setLimit] = useState(PAGE);
  const t = useDashTimeline(ctx.app, ctx.view.values);
  const view = dashTimelineView(t.log, filter, range, limit, o);
  const title = widget.title?.trim() || w.title;
  const id = useId();
  return (
    <section className={s.card} aria-labelledby={id} data-dash-widget="timeline">
      <div className={s.seg}>
        <div className={cx(s.head, s.flat)}>
          <Icon icon={Activity} size={21} />
          <h2 id={id}>{title}</h2>
        </div>
        <Segments
          options={DASH_TIMELINE_FILTERS.map((f) => ({ value: f, label: w.filters[f] }))}
          value={filter}
          onChange={(f) => {
            setFilter(f);
            setLimit(PAGE);
          }}
          label={w.filterGroup}
        />
      </div>
      {t.loading ? (
        <div className={s.wait} role="status" aria-label={w.loading} />
      ) : t.error && t.log.length === 0 ? (
        <p className={s.empty} role="alert">
          {homeBoxErrorText(t.error, o)}
        </p>
      ) : view.empty ? (
        <p className={s.empty}>{view.empty}</p>
      ) : (
        <ol className={s.log}>
          {view.rows.map((r) => (
            <li key={r.key} className={s.entry}>
              <small className={s.time}>{r.time}</small>
              <span className={s.mini} style={{ color: swatch(r.swatch) }}>
                <Icon icon={KIND_ICON[r.deviceKind] ?? Activity} size={19} />
              </span>
              <span className={s.grow}>
                <b>{r.text}</b>
                {r.sub ? <small className={s.small}>{r.sub}</small> : null}
              </span>
            </li>
          ))}
        </ol>
      )}
      {view.more > 0 ? (
        <button type="button" className={cx(s.link, s.more)} onClick={() => setLimit(limit + PAGE)}>
          {w.more}
        </button>
      ) : null}
      {t.error && t.log.length > 0 ? (
        <Old text={dashOldData(t.updatedAt || Date.now(), o)} again={t.readAgain} label={words.readAgain} />
      ) : null}
      <div className={s.bottom}>
        <div className={s.foot}>
          <Icon icon={Info} size={16} />
          <span>{t.partial ? fillWords(w.partial, { count: String(t.partial) }) : w.foot}</span>
        </div>
        <Segments
          options={DASH_TIMELINE_RANGES.map((r) => ({ value: r, label: w.ranges[r] }))}
          value={range}
          onChange={(r) => {
            setRange(r);
            setLimit(PAGE);
          }}
          label={w.rangeGroup}
          className={s.wide}
        />
      </div>
    </section>
  );
}
