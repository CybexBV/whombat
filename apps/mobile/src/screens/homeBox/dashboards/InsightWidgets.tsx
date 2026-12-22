/**
 * The dashboard's insight widgets on the phone (whombat-home docs/design-handoff/home-dashboard-widgets/next.html, the
 * Insights page): a reading's statistics over a day, week or month with earlier periods a tap away, where the power
 * goes now or on average, and the devices' activity timeline by kind and period. The app's own SVG, colours only from
 * the theme; a finger on the line reads it point by point. Every word and figure comes from
 * `@whombat/client/home-box-app` (`dashInsights.ts`). Nothing here controls anything, so a paused dashboard draws them
 * the same.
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
import ChartLine from 'lucide-react-native/icons/chart-line';
import ChartPie from 'lucide-react-native/icons/chart-pie';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { type GestureResponderEvent, View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Stop } from 'react-native-svg';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import {
  Activity,
  Blinds,
  Cable,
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
} from '../../../ui/icons';
import { Segmented } from '../../../ui/Segmented';
import { Touchable } from '../../../ui/Touchable';
import type { DashCtx } from './sections';

type Theme = ReturnType<typeof useTheme>;
const swatch = (theme: Theme, name: DashChartSwatch) => theme.chart[name];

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
  icon: HeadIcon,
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
  const theme = useTheme();
  return (
    <View
      testID={`dash-widget-${kind}`}
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.card,
        padding: 16,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 28, marginBottom: 12 }}>
        <HeadIcon size={21} color={theme.colors.brand} strokeWidth={1.75} />
        <Text
          size={18}
          weight={600}
          tracking={-0.025}
          numberOfLines={1}
          accessibilityRole="header"
          style={{ flexShrink: 1 }}
        >
          {title}
        </Text>
        {side ? (
          <View style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            {side}
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function Small({ children, color }: { children: ReactNode; color?: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.38} color={color ?? theme.colors.mut}>
      {children}
    </Text>
  );
}

function Empty({ text, alert = false }: { text: string; alert?: boolean }) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole={alert ? 'alert' : undefined}
      style={{ minHeight: 120, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}
    >
      <Text size={14} lh={1.5} color={theme.colors.mut} style={{ textAlign: 'center' }}>
        {text}
      </Text>
    </View>
  );
}

function Wait({ label }: { label: string }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityRole="progressbar"
      style={{
        height: 130,
        marginTop: 12,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
        opacity: 0.55,
      }}
    />
  );
}

/** An answer that couldn't be read again: when the one on screen is from, and a way to try once more. */
function Old({ text, again, label }: { text: string; again: () => void; label: string }) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="summary"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}
    >
      <TriangleAlert size={16} color={theme.colors.warnText} strokeWidth={1.75} />
      <View style={{ flex: 1, minWidth: 120 }}>
        <Small>{text}</Small>
      </View>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={again}
        feedback="fade"
        ringRadius={6}
        style={{ minHeight: 44, justifyContent: 'center' }}
      >
        <Text size={13} weight={600} color={theme.colors.brand} numberOfLines={1}>
          {label}
        </Text>
      </Touchable>
    </View>
  );
}

function Foot({ icon: FootIcon, children }: { icon: LucideIcon; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingTop: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <FootIcon size={16} color={theme.chart.chart3} strokeWidth={1.75} />
      <View style={{ flex: 1 }}>
        <Small>{children}</Small>
      </View>
    </View>
  );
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
  const theme = useTheme();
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
        <Empty text={view.state === 'gone' ? w.gone : w.notNumber} />
      </Card>
    );
  const shown = q.data ?? null;
  const earlier = dashStatsStep(shown, -1, today);
  const later = dashStatsStep(shown, 1, today);
  const busy = q.isPlaceholderData;
  const stats = view.stats ?? [
    { key: 'low' as const, label: w.low, text: '—' },
    { key: 'average' as const, label: w.average, text: '—' },
    { key: 'high' as const, label: w.high, text: '—' },
  ];
  const step = (label: string, Glyph: LucideIcon, to: string | null) => (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !to }}
      disabled={!to}
      onPress={() => to && setDay(to === today ? null : to)}
      feedback="wash"
      ringRadius={10}
      style={{
        width: 44,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: to ? 1 : 0.45,
      }}
    >
      <Glyph size={18} color={to ? theme.colors.ink : theme.colors.mut} strokeWidth={1.75} />
    </Touchable>
  );
  return (
    <Card
      kind="statistics"
      icon={icon}
      title={view.title}
      side={view.unit ? <Small>{view.unit}</Small> : null}
    >
      <Small>{view.place}</Small>
      <View style={{ marginTop: 8 }}>
        <Segmented
          options={DASH_STAT_RANGES.map((r) => ({ value: r, label: w.ranges[r] }))}
          value={range}
          onChange={(r) => {
            setRange(r);
            setDay(null);
          }}
          label={w.rangeGroup}
        />
      </View>
      <View style={{ flexDirection: 'row', marginVertical: 16, opacity: busy ? 0.55 : 1 }}>
        {stats.map((st, i) => (
          <View
            key={st.key}
            accessible
            accessibilityLabel={`${st.label} ${st.text}`}
            style={{
              flex: 1,
              ...(i > 0 && { paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: theme.colors.line }),
            }}
          >
            <Small>{st.label}</Small>
            <Text size={21} weight={600} tracking={-0.045}>
              {st.text}
            </Text>
          </View>
        ))}
      </View>
      {view.plot ? (
        <StatsPlot plot={view.plot} samples={view.samples} busy={busy} />
      ) : q.isError && !q.data ? (
        <Empty text={homeBoxErrorText(q.error, o)} alert />
      ) : view.nothing ? (
        <Empty text={w.nothing} />
      ) : (
        <Wait label={w.loading} />
      )}
      {q.isError && q.data ? (
        <Old text={dashOldData(q.dataUpdatedAt, o)} again={() => void q.refetch()} label={words.readAgain} />
      ) : null}
      {view.stale ? (
        <View style={{ marginTop: 8 }}>
          <Small>{view.stale}</Small>
        </View>
      ) : null}
      <View
        style={{
          marginTop: 12,
          flexDirection: 'row',
          alignItems: 'center',
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
          paddingTop: 4,
        }}
      >
        {step(w.earlier, ChevronLeft, earlier)}
        <Text size={13} numberOfLines={1} accessibilityLiveRegion="polite" style={{ flexShrink: 1 }}>
          {view.period || '—'}
        </Text>
        {step(w.later, ChevronRight, later)}
        {view.latest ? (
          <Text
            size={13}
            mono
            tracking={-0.045}
            color={view.stale ? theme.colors.mut : theme.colors.ink}
            style={{ marginLeft: 'auto' }}
          >
            {view.latest}
          </Text>
        ) : null}
      </View>
    </Card>
  );
}

const PLOT_H = 130;
const TOP = 14;
const INNER = PLOT_H - TOP - 18;

/** A finger on the line: where along it (0–1), while it stays down. */
function useTouch(width: number) {
  const [at, setAt] = useState<number | null>(null);
  const place = (e: GestureResponderEvent) => {
    if (width > 0) setAt(Math.max(0, Math.min(1, e.nativeEvent.locationX / width)));
  };
  return {
    at,
    handlers: {
      onStartShouldSetResponder: () => true,
      // A vertical drag still scrolls the page.
      onResponderTerminationRequest: () => true,
      onResponderGrant: place,
      onResponderMove: place,
      onResponderRelease: () => setAt(null),
      onResponderTerminate: () => setAt(null),
    },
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
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const touch = useTouch(width);
  const index = touch.at === null ? null : dashPointAt(plot, touch.at);
  const tip = index === null ? null : plot.tip(index);
  const frac = index === null ? 0 : index / Math.max(1, plot.points - 1);
  const curve = width > 0 ? dashCurve(samples, plot, width, INNER) : null;
  const color = theme.chart.chart2;
  return (
    <View style={{ opacity: busy ? 0.55 : 1 }}>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={plot.label}
        style={{ height: PLOT_H }}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        {...touch.handlers}
      >
        {curve ? (
          <Svg width={width} height={PLOT_H} style={{ overflow: 'visible' }}>
            <Defs>
              <LinearGradient id="dash-stats-warm" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={color} stopOpacity={0.29} />
                <Stop offset="1" stopColor={color} stopOpacity={0.02} />
              </LinearGradient>
            </Defs>
            <Path
              d={`M0 ${TOP}H${width}M0 ${TOP + INNER / 2}H${width}M0 ${TOP + INNER}H${width}`}
              stroke={theme.colors.line}
              strokeDasharray="3 4"
              strokeWidth={1}
            />
            <G transform={`translate(0 ${TOP})`}>
              {dashAreas(curve.paths, PLOT_H - TOP).map((d) => (
                <Path key={`a${d.slice(0, 24)}`} d={d} fill="url(#dash-stats-warm)" />
              ))}
              {curve.paths.map((d) => (
                <Path
                  key={d.slice(0, 24)}
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeWidth={2.6}
                  strokeLinecap="round"
                />
              ))}
              {curve.dots.map(([x, y]) => (
                <Circle key={`${x}-${y}`} cx={x} cy={y} r={1.8} fill={color} />
              ))}
              {curve.end ? (
                <Circle
                  cx={curve.end[0]}
                  cy={curve.end[1]}
                  r={4}
                  fill={color}
                  stroke={theme.colors.sf}
                  strokeWidth={2}
                />
              ) : null}
            </G>
            {index !== null ? (
              <Path
                d={`M${(frac * width).toFixed(1)} 0V${PLOT_H}`}
                stroke={theme.colors.mut}
                strokeDasharray="3 3"
                strokeWidth={1}
              />
            ) : null}
          </Svg>
        ) : null}
        {tip ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: 5,
              ...(frac > 0.5 ? { right: (1 - frac) * width + 5 } : { left: frac * width + 5 }),
              paddingVertical: 6,
              paddingHorizontal: 9,
              borderRadius: 7,
              backgroundColor: theme.colors.ink,
            }}
          >
            <Text size={12} mono lh={1.6} color={theme.colors.sf} style={{ opacity: tip.gap ? 0.8 : 1 }}>
              {`${tip.when} · ${tip.text}`}
            </Text>
          </View>
        ) : null}
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ height: 15, marginTop: 7 }}
      >
        {plot.timeTicks.map((t) => (
          <TimeTick key={`${t.at}-${t.label}`} at={t.at} width={width} label={t.label} />
        ))}
      </View>
    </View>
  );
}

/** A word under the time axis: the first starts at the left, the last ends at the right, the rest centre. */
function TimeTick({ at, width, label }: { at: number; width: number; label: string }) {
  const theme = useTheme();
  const [own, setOwn] = useState(0);
  return (
    <Text
      size={12}
      mono
      color={theme.colors.mut}
      numberOfLines={1}
      onLayout={(e) => setOwn(e.nativeEvent.layout.width)}
      style={{ position: 'absolute', top: 0, left: Math.max(0, at * width - at * own) }}
    >
      {label}
    </Text>
  );
}

/* Power breakdown ------------------------------------------------------------------------------------------------- */

const RING = 138;
const RADIUS = 42;
const ROUND = 2 * Math.PI * RADIUS;

function DistributionCard({ widget, ctx }: { widget: DashDistributionWidget; ctx: DashCtx }) {
  const theme = useTheme();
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
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.ok }} />
        <Small>{w.periods.now}</Small>
      </>
    ) : (
      <Small>{w.periods[period]}</Small>
    );
  let body: ReactNode;
  if (view.state === 'noneLeft') body = <Empty text={w.noneLeft} />;
  else if (view.state === 'shown')
    body = (
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 16,
          paddingVertical: 10,
          opacity: a.busy ? 0.55 : 1,
        }}
      >
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={view.label}
          style={{ width: RING, height: RING, alignItems: 'center', justifyContent: 'center' }}
        >
          <Svg width={RING} height={RING} viewBox="0 0 100 100" style={{ position: 'absolute' }}>
            <G transform="rotate(-90 50 50)">
              {view.parts.map((p, i) => {
                const arc = view.arcs[i];
                if (!arc) return null;
                const len = (arc.length / 100) * ROUND;
                return (
                  <Circle
                    key={p.key}
                    cx={50}
                    cy={50}
                    r={RADIUS}
                    fill="none"
                    stroke={swatch(theme, p.swatch)}
                    strokeWidth={11}
                    strokeDasharray={[len, ROUND - len]}
                    strokeDashoffset={-(arc.start / 100) * ROUND}
                    opacity={part && part.key !== p.key ? 0.35 : 1}
                  />
                );
              })}
            </G>
          </Svg>
          <Text size={25} weight={600} tracking={-0.055}>
            {view.total}
          </Text>
          <Small>{view.totalLine}</Small>
        </View>
        <View style={{ flex: 1, minWidth: 140 }}>
          {view.parts.map((p) => (
            <Touchable
              key={p.key}
              accessibilityRole="button"
              accessibilityLabel={`${p.name} ${p.percent}`}
              accessibilityState={{ selected: chosen === p.key }}
              onPress={() => setChosen(chosen === p.key ? null : p.key)}
              feedback="wash"
              ringRadius={6}
              style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
            >
              <View
                style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: swatch(theme, p.swatch) }}
              />
              <Text size={14} numberOfLines={1} weight={chosen === p.key ? 600 : 400} style={{ flex: 1 }}>
                {p.name}
              </Text>
              <Text size={14} weight={600}>
                {p.percent}
              </Text>
            </Touchable>
          ))}
          {part ? (
            <View accessibilityLiveRegion="polite" style={{ marginTop: 4 }}>
              <Small>{part.detail}</Small>
              {part.members.length ? (
                <Small>{fillWords(w.includes, { names: part.members.join(', ') })}</Small>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>
    );
  else if (a.error && !a.averages) body = <Empty text={homeBoxErrorText(a.error, o)} alert />;
  else if (view.state === 'loading') body = <Wait label={w.loading} />;
  else body = <Empty text={view.state === 'none' ? w.none : w.nothing} />;
  return (
    <Card kind="distribution" icon={ChartPie} title={view.title} side={side}>
      {body}
      {a.error && a.averages ? (
        <Old text={dashOldData(a.updatedAt, o)} again={a.readAgain} label={words.readAgain} />
      ) : null}
      {view.notes.length ? (
        <View style={{ gap: 2, marginTop: 10 }}>
          {view.notes.map((n) => (
            <Small key={n}>{n}</Small>
          ))}
        </View>
      ) : null}
      <View style={{ marginTop: 'auto', paddingTop: 13, gap: 12 }}>
        {view.most ? <Foot icon={Zap}>{view.most}</Foot> : null}
        {view.state !== 'noneLeft' ? (
          <Segmented
            options={DASH_DISTRIBUTION_PERIODS.map((p) => ({ value: p, label: w.periods[p] }))}
            value={period}
            onChange={(p) => {
              setPeriod(p);
              setChosen(null);
            }}
            label={w.periodGroup}
          />
        ) : null}
      </View>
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
  const theme = useTheme();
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
  let body: ReactNode;
  if (t.loading) body = <Wait label={w.loading} />;
  else if (t.error && t.log.length === 0) body = <Empty text={homeBoxErrorText(t.error, o)} alert />;
  else if (view.empty) body = <Empty text={view.empty} />;
  else
    body = (
      <View style={{ marginTop: 4 }}>
        {view.rows.map((r, i) => {
          const Glyph = KIND_ICON[r.deviceKind] ?? Activity;
          const tone = swatch(theme, r.swatch);
          return (
            <View
              key={r.key}
              accessible
              accessibilityLabel={[r.time, r.text, r.sub].filter(Boolean).join(', ')}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 58,
                paddingVertical: 9,
              }}
            >
              <Text size={12} mono color={theme.colors.mut} style={{ minWidth: 44 }}>
                {r.time}
              </Text>
              <View style={{ width: 33, alignItems: 'center' }}>
                <View
                  style={{
                    width: 33,
                    height: 33,
                    borderRadius: 17,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: theme.colors.sf2,
                  }}
                >
                  <Glyph size={18} color={tone} strokeWidth={1.75} />
                </View>
                {i < view.rows.length - 1 ? (
                  <View
                    style={{
                      position: 'absolute',
                      top: 34,
                      height: 24,
                      width: 1,
                      backgroundColor: theme.colors.line,
                    }}
                  />
                ) : null}
              </View>
              <View style={{ flex: 1 }}>
                <Text size={14} weight={600} lh={1.3}>
                  {r.text}
                </Text>
                {r.sub ? <Small>{r.sub}</Small> : null}
              </View>
            </View>
          );
        })}
      </View>
    );
  return (
    <Card kind="timeline" icon={Activity} title={title}>
      <Segmented
        options={DASH_TIMELINE_FILTERS.map((f) => ({ value: f, label: w.filters[f] }))}
        value={filter}
        onChange={(f) => {
          setFilter(f);
          setLimit(PAGE);
        }}
        label={w.filterGroup}
      />
      {body}
      {view.more > 0 ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={w.more}
          onPress={() => setLimit(limit + PAGE)}
          feedback="fade"
          ringRadius={6}
          style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}
        >
          <Text size={14} weight={600} color={theme.colors.brand}>
            {w.more}
          </Text>
        </Touchable>
      ) : null}
      {t.error && t.log.length > 0 ? (
        <Old text={dashOldData(t.updatedAt || Date.now(), o)} again={t.readAgain} label={words.readAgain} />
      ) : null}
      <View style={{ marginTop: 'auto', paddingTop: 13, gap: 12 }}>
        <Foot icon={Info}>{t.partial ? fillWords(w.partial, { count: String(t.partial) }) : w.foot}</Foot>
        <Segmented
          options={DASH_TIMELINE_RANGES.map((r) => ({ value: r, label: w.ranges[r] }))}
          value={range}
          onChange={(r) => {
            setRange(r);
            setLimit(PAGE);
          }}
          label={w.rangeGroup}
        />
      </View>
    </Card>
  );
}
