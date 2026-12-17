/**
 * The dashboard's chart widgets on the web (Home API 2.38; whombat-home docs/design-handoff/home-dashboard-widgets/):
 * Compare readings (two to four readings in one unit over a day, week, month or year, a gap where a sample is
 * missing), Energy use (the week's or the month's grid import per day, with the estimated cost only when the box
 * returns one) and a gauge (a live reading on the range the dashboard saved). Each reads the box's own `history` and
 * `energy` as the person viewing; the pointer or the arrow keys read a chart point by point. Nothing here controls
 * anything, so a paused dashboard draws them the same.
 */
import { homeBoxErrorText, homeDay } from '@whombat/client/home-box';
import {
  DASH_COMPARE_RANGES,
  DASH_GAUGE_ARC,
  DASH_USAGE_PERIODS,
  type DashChartSwatch,
  type DashComparePlot,
  type DashCompareWidget,
  type DashGaugeWidget,
  type DashUsagePeriod,
  type DashUsageWidget,
  type DashWidgetSection,
  dashChartsWords,
  dashCompareView,
  dashCurve,
  dashGaugeView,
  dashPointAt,
  dashUsageView,
  type HistoryRange,
} from '@whombat/client/home-box-app';
import { useDashCompareHistory, useDashUsage } from '@whombat/client/home-box-app/react';
import { ChartSpline, Gauge, type LucideIcon, Zap } from 'lucide-react';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import s from './ChartWidgets.module.css';
import type { DashCtx } from './dashboardSections';

const swatch = (name: DashChartSwatch) => `var(--${name})`;

/** Compare readings, Energy use or a gauge; nothing for another kind. */
export function ChartWidgets({ widget, ctx }: { widget: DashWidgetSection; ctx: DashCtx }) {
  switch (widget.kind) {
    case 'compare':
      return <CompareWidget widget={widget} ctx={ctx} />;
    case 'usage':
      return <UsageWidget widget={widget} ctx={ctx} />;
    case 'gauge':
      return <GaugeWidget widget={widget} ctx={ctx} />;
    default:
      return null;
  }
}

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

/** Reading a chart point by point: the pointer's place, or the arrow keys from the newest point. */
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

function Segments<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className={s.bottom}>
      <SegmentedControl
        options={options}
        value={value}
        onChange={onChange}
        label={label}
        variant="soft"
        className={s.segments}
      />
    </div>
  );
}

/* Compare readings ------------------------------------------------------------------------------------------------ */

const PLOT_H = 144;

function CompareWidget({ widget, ctx }: { widget: DashCompareWidget; ctx: DashCtx }) {
  const { o } = ctx;
  const w = dashChartsWords(o.locale);
  const [range, setRange] = useState<HistoryRange>('day');
  const q = useDashCompareHistory(ctx.app, widget.values, homeDay(o), range);
  const view = dashCompareView(
    widget,
    { ...ctx.view, rooms: ctx.widgetRooms ?? ctx.view.rooms },
    q.data ?? null,
    range,
    o,
  );
  const busy = q.isPlaceholderData || (q.isFetching && (q.data?.range ?? 'day') !== range);
  return (
    <Card kind="compare" icon={ChartSpline} title={view.title}>
      {view.noneLeft ? (
        <p className={s.empty}>{w.compare.noneLeft}</p>
      ) : (
        <>
          <div className={s.legend}>
            {view.lines.map((l) => (
              <span key={l.value} className={cx(l.stale && s.stale)} title={l.stale ?? undefined}>
                <i className={s.dot} style={{ background: swatch(l.swatch) }} />
                {l.name}
                {l.latest ? <b>{l.latest}</b> : null}
              </span>
            ))}
          </div>
          {view.plot ? (
            <ComparePlot plot={view.plot} lines={view.lines} busy={busy} />
          ) : q.isError && !q.data ? (
            <p className={s.empty} role="alert">
              {homeBoxErrorText(q.error, o)}
            </p>
          ) : view.nothing ? (
            <p className={s.empty}>{w.compare.nothing}</p>
          ) : (
            <div className={s.wait} role="status" aria-label={w.compare.loading} />
          )}
          {view.notes.length || view.lines.some((l) => l.stale) ? (
            <div className={s.notes}>
              {view.lines.flatMap((l) =>
                l.stale ? (
                  <p key={l.value} className={s.small}>
                    {l.name} · {l.stale}
                  </p>
                ) : (
                  []
                ),
              )}
              {view.notes.map((n) => (
                <p key={n} className={s.small}>
                  {n}
                </p>
              ))}
            </div>
          ) : null}
          <Segments
            options={DASH_COMPARE_RANGES.map((r) => ({ value: r, label: w.ranges[r] }))}
            value={range}
            onChange={setRange}
            label={w.rangeGroup}
          />
        </>
      )}
    </Card>
  );
}

function ComparePlot({
  plot,
  lines,
  busy,
}: {
  plot: DashComparePlot;
  lines: ReturnType<typeof dashCompareView>['lines'];
  busy: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const point = usePoint(plot.points);
  const tip = point.at === null ? null : plot.tip(point.at);
  const frac = point.at === null ? 0 : point.at / Math.max(1, plot.points - 1);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width > 0) point.set(dashPointAt(plot, (e.clientX - box.left) / box.width));
  };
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
        {plot.ticks.map((t) => (
          <span key={t.label} className={s.y} style={{ top: `${t.at * 100}%` }} aria-hidden="true">
            {t.label}
          </span>
        ))}
        {width > 0 ? (
          <svg viewBox={`0 0 ${width} ${PLOT_H}`} aria-hidden="true">
            {plot.ticks.map((t) => (
              <path
                key={t.label}
                d={`M0 ${(t.at * PLOT_H).toFixed(1)}H${width}`}
                stroke="var(--line)"
                strokeDasharray="4 4"
              />
            ))}
            {lines.map((l) => {
              const c = dashCurve(l.samples, plot, width, PLOT_H);
              const color = swatch(l.swatch);
              return (
                <g key={l.value}>
                  {c.paths.map((d) => (
                    <path
                      key={d.slice(0, 24)}
                      d={d}
                      stroke={color}
                      strokeWidth={2.4}
                      fill="none"
                      strokeLinecap="round"
                    />
                  ))}
                  {c.dots.map(([x, y]) => (
                    <circle key={`${x}-${y}`} cx={x} cy={y} r={1.8} fill={color} />
                  ))}
                  {c.end ? <circle cx={c.end[0]} cy={c.end[1]} r={4} fill={color} /> : null}
                </g>
              );
            })}
          </svg>
        ) : null}
        {tip ? (
          <div className={cx(s.tip, frac > 0.5 && s.flip)} style={{ left: `${frac * 100}%` }}>
            <span aria-live="polite">
              {tip.when}
              <br />
              {tip.items.map((it, i) => (
                <span key={it.value} className={cx(it.gap && s.gap)}>
                  {i > 0 ? ' · ' : null}
                  <i style={{ background: swatch(it.swatch) }} aria-hidden="true" />
                  <span className={s.srOnlyName}>{`${it.name} `}</span>
                  {it.text}
                </span>
              ))}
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

/* Energy use ------------------------------------------------------------------------------------------------------- */

function UsageWidget({ widget, ctx }: { widget: DashUsageWidget; ctx: DashCtx }) {
  const { o } = ctx;
  const w = dashChartsWords(o.locale);
  const [period, setPeriod] = useState<DashUsagePeriod>('week');
  const today = homeDay(o);
  const q = useDashUsage(ctx.app, today, period);
  const view = dashUsageView(widget, q.data ?? null, today, o);
  const point = usePoint(view?.bars.length ?? 0);
  const busy = q.isPlaceholderData;
  const title = view?.title ?? widget.title ?? w.usage.title;
  const segments = (
    <Segments
      options={DASH_USAGE_PERIODS.map((p) => ({ value: p, label: w.ranges[p] }))}
      value={period}
      onChange={setPeriod}
      label={w.rangeGroup}
    />
  );
  if (!view)
    return (
      <Card kind="usage" icon={Zap} title={title}>
        {q.isError ? (
          <p className={s.empty} role="alert">
            {homeBoxErrorText(q.error, o)}
          </p>
        ) : q.data && !q.data.period ? (
          <p className={s.empty}>{w.usage.noMeter}</p>
        ) : (
          <div className={s.wait} role="status" aria-label={w.usage.loading} />
        )}
        {segments}
      </Card>
    );
  if (view.noMeter)
    return (
      <Card kind="usage" icon={Zap} title={title}>
        <p className={s.empty}>{w.usage.noMeter}</p>
      </Card>
    );
  const bar = point.at === null ? null : view.bars[point.at];
  return (
    <Card kind="usage" icon={Zap} title={title}>
      <div className={cx(s.terminal, busy && s.busy)}>
        <div>
          <div className={s.caps}>{w.usage.gridImport}</div>
          <div className={s.big}>
            {view.total} {view.total !== '—' ? <small>kWh</small> : null}
          </div>
        </div>
        {view.cost ? (
          <div>
            <div className={s.caps}>{view.cost.label}</div>
            <div className={s.big}>{view.cost.text}</div>
          </div>
        ) : null}
      </div>
      {view.nothing ? <p className={s.empty}>{w.usage.nothing}</p> : null}
      {/* biome-ignore lint/a11y/useSemanticElements: bars read one by one with the keyboard, not form fields */}
      <div
        className={cx(s.bars, busy && s.busy)}
        role="group"
        aria-label={view.label}
        tabIndex={view.bars.length ? 0 : -1}
        onPointerLeave={() => point.set(null)}
        {...point.focus}
        hidden={view.nothing}
      >
        {view.bars.map((b, i) => (
          <div
            key={b.key}
            className={cx(s.bar, point.at === i && s.on)}
            onPointerEnter={() => point.set(i)}
            onPointerDown={() => point.set(i)}
          >
            {b.height !== null ? <i style={{ height: `${b.height * 100}%` }} /> : null}
            <span>{b.tick}</span>
          </div>
        ))}
        {bar && point.at !== null ? (
          <div
            className={s.barTip}
            aria-live="polite"
            style={{
              left: `${((point.at + 0.5) / view.bars.length) * 100}%`,
              transform: `translateX(-${((point.at + 0.5) / view.bars.length) * 100}%)`,
            }}
          >
            {bar.tip}
          </div>
        ) : null}
      </div>
      <p className={s.small}>{view.caption}</p>
      {segments}
    </Card>
  );
}

/* Gauge ------------------------------------------------------------------------------------------------------------- */

function GaugeWidget({ widget, ctx }: { widget: DashGaugeWidget; ctx: DashCtx }) {
  const { o } = ctx;
  const w = dashChartsWords(o.locale);
  const g = dashGaugeView(widget, ctx.view, o);
  return (
    <Card kind="gauge" icon={Gauge} title={g.title}>
      {g.gone ? (
        <p className={s.empty}>{w.gauge.gone}</p>
      ) : (
        <>
          <div className={s.gauges}>
            <div className={s.gauge} role="img" aria-label={g.stale ? `${g.label}. ${g.stale}` : g.label}>
              <svg viewBox="0 0 144 106" aria-hidden="true">
                <path
                  d={DASH_GAUGE_ARC}
                  stroke="var(--sf2)"
                  strokeWidth={9}
                  strokeLinecap="round"
                  fill="none"
                  pathLength={100}
                />
                {g.progress > 0 ? (
                  <path
                    d={DASH_GAUGE_ARC}
                    pathLength={100}
                    stroke={g.stale ? 'var(--mut)' : swatch(g.swatch)}
                    strokeWidth={9}
                    strokeDasharray={`${(g.progress * 100).toFixed(2)} 100`}
                    strokeLinecap="round"
                    fill="none"
                  />
                ) : null}
              </svg>
              <div className={cx(s.big, g.stale && s.stale)} aria-hidden="true">
                {g.figure}
              </div>
              <p className={s.small} aria-hidden="true">
                {g.name}
              </p>
              <div className={s.range} aria-hidden="true">
                {g.range}
              </div>
            </div>
          </div>
          {g.out ? <p className={s.out}>{g.out}</p> : null}
          {g.note || g.stale ? <p className={s.gaugeNote}>{g.note ?? g.stale}</p> : null}
        </>
      )}
    </Card>
  );
}
