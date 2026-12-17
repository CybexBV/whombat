/**
 * The dashboard's chart widgets on the phone (Home API 2.38; whombat-home docs/design-handoff/home-dashboard-widgets/):
 * Compare readings (two to four readings in one unit over a day, week, month or year, a gap where a sample is
 * missing), Energy use (the week's or the month's grid import per day, with the estimated cost only when the box
 * returns one) and a gauge (a live reading on the range the dashboard saved). Each reads the box's own `history` and
 * `energy` as the person viewing; a finger on a chart reads it point by point. The app's own SVG, colours only from
 * the theme. Nothing here controls anything, so a paused dashboard draws them the same. Every word and figure comes
 * from `@whombat/client/home-box-app` (`dashChartWidgets.ts`).
 */
import { homeBoxErrorText, homeDay } from '@whombat/client/home-box';
import {
  DASH_COMPARE_RANGES,
  DASH_GAUGE_ARC,
  DASH_USAGE_PERIODS,
  type DashChartSwatch,
  type DashComparePlot,
  type DashCompareView,
  type DashCompareWidget,
  type DashGaugeWidget,
  type DashUsagePeriod,
  type DashUsageView,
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
import ChartSpline from 'lucide-react-native/icons/chart-spline';
import { type ReactNode, useState } from 'react';
import { type GestureResponderEvent, View } from 'react-native';
import Svg, { Circle, G, Path } from 'react-native-svg';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Gauge, type LucideIcon, Zap } from '../../../ui/icons';
import { Segmented } from '../../../ui/Segmented';
import type { DashCtx } from './sections';

type Theme = ReturnType<typeof useTheme>;
const swatch = (theme: Theme, name: DashChartSwatch) => theme.chart[name];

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
  icon: HeadIcon,
  title,
  children,
}: {
  kind: string;
  icon: LucideIcon;
  title: string;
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

/** A card with nothing to draw says why, in the middle of where the chart would be. */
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

function Wait({ label, height = 144 }: { label: string; height?: number }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityRole="progressbar"
      style={{ height, borderRadius: 12, backgroundColor: theme.colors.sf2, opacity: 0.55 }}
    />
  );
}

function Periods<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <View style={{ marginTop: 'auto', paddingTop: 14 }}>
      <Segmented options={options} value={value} onChange={onChange} label={label} />
    </View>
  );
}

/** A finger on a chart: where along it (0–1), while it stays down. */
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

/* Compare readings ------------------------------------------------------------------------------------------------ */

const PLOT_H = 144;
const Y_W = 34;

function CompareWidget({ widget, ctx }: { widget: DashCompareWidget; ctx: DashCtx }) {
  const { o } = ctx;
  const theme = useTheme();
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
  const stale = view.lines.filter((l) => l.stale);
  return (
    <Card kind="compare" icon={ChartSpline} title={view.title}>
      {view.noneLeft ? (
        <Empty text={w.compare.noneLeft} />
      ) : (
        <>
          <View
            style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, rowGap: 7, marginBottom: 10 }}
          >
            {view.lines.map((l) => (
              <View
                key={l.value}
                accessible
                accessibilityLabel={[l.name, l.latest, l.stale].filter(Boolean).join(', ')}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
              >
                <View
                  style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: swatch(theme, l.swatch) }}
                />
                <Text size={13} color={theme.colors.mut}>
                  {l.name}
                </Text>
                {l.latest ? (
                  <Text
                    size={13}
                    mono
                    tracking={-0.045}
                    color={l.stale ? theme.colors.mut : theme.colors.ink}
                  >
                    {l.latest}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
          {view.plot ? (
            <ComparePlot plot={view.plot} lines={view.lines} busy={q.isPlaceholderData} />
          ) : q.isError && !q.data ? (
            <Empty text={homeBoxErrorText(q.error, o)} alert />
          ) : view.nothing ? (
            <Empty text={w.compare.nothing} />
          ) : (
            <Wait label={w.compare.loading} />
          )}
          {stale.length || view.notes.length ? (
            <View style={{ gap: 2, marginTop: 10 }}>
              {stale.map((l) => (
                <Small key={l.value}>{`${l.name} · ${l.stale}`}</Small>
              ))}
              {view.notes.map((n) => (
                <Small key={n}>{n}</Small>
              ))}
            </View>
          ) : null}
          <Periods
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
  lines: DashCompareView['lines'];
  busy: boolean;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const touch = useTouch(width);
  const index = touch.at === null ? null : dashPointAt(plot, touch.at);
  const tip = index === null ? null : plot.tip(index);
  const frac = index === null ? 0 : index / Math.max(1, plot.points - 1);
  return (
    <View style={{ opacity: busy ? 0.55 : 1 }}>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={plot.label}
        style={{ height: PLOT_H, marginTop: 9, marginLeft: Y_W, marginRight: 9 }}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        {...touch.handlers}
      >
        {plot.ticks.map((t) => (
          <Text
            key={t.label}
            size={11}
            mono
            color={theme.colors.mut}
            style={{ position: 'absolute', left: -Y_W, top: t.at * PLOT_H - 8 }}
          >
            {t.label}
          </Text>
        ))}
        {width > 0 ? (
          <Svg width={width} height={PLOT_H} style={{ overflow: 'visible' }}>
            {plot.ticks.map((t) => (
              <Path
                key={t.label}
                d={`M0 ${(t.at * PLOT_H).toFixed(1)}H${width}`}
                stroke={theme.colors.line}
                strokeDasharray="4 4"
                strokeWidth={1}
              />
            ))}
            {lines.map((l) => {
              const c = dashCurve(l.samples, plot, width, PLOT_H);
              const color = swatch(theme, l.swatch);
              return (
                <G key={l.value}>
                  {c.paths.map((d) => (
                    <Path
                      key={d.slice(0, 24)}
                      d={d}
                      stroke={color}
                      strokeWidth={2.4}
                      fill="none"
                      strokeLinecap="round"
                    />
                  ))}
                  {c.dots.map(([x, y]) => (
                    <Circle key={`${x}-${y}`} cx={x} cy={y} r={1.8} fill={color} />
                  ))}
                  {c.end ? <Circle cx={c.end[0]} cy={c.end[1]} r={4} fill={color} /> : null}
                </G>
              );
            })}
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
            <Text size={12} mono lh={1.6} color={theme.colors.sf}>
              {tip.when}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 10 }}>
              {tip.items.map((it) => (
                <View key={it.value} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 4,
                      backgroundColor: swatch(theme, it.swatch),
                    }}
                  />
                  <Text size={12} mono lh={1.6} color={theme.colors.sf} style={{ opacity: it.gap ? 0.7 : 1 }}>
                    {it.text}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ height: 15, marginTop: 9, marginLeft: Y_W, marginRight: 9 }}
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
      size={11}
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

/* Energy use ------------------------------------------------------------------------------------------------------- */

const BARS_H = 130;

function UsageWidget({ widget, ctx }: { widget: DashUsageWidget; ctx: DashCtx }) {
  const { o } = ctx;
  const w = dashChartsWords(o.locale);
  const [period, setPeriod] = useState<DashUsagePeriod>('week');
  const today = homeDay(o);
  const q = useDashUsage(ctx.app, today, period);
  const view = dashUsageView(widget, q.data ?? null, today, o);
  const title = view?.title ?? widget.title ?? w.usage.title;
  const periods = (
    <Periods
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
          <Empty text={homeBoxErrorText(q.error, o)} alert />
        ) : q.data && !q.data.period ? (
          <Empty text={w.usage.noMeter} />
        ) : (
          <Wait label={w.usage.loading} height={BARS_H} />
        )}
        {periods}
      </Card>
    );
  if (view.noMeter)
    return (
      <Card kind="usage" icon={Zap} title={title}>
        <Empty text={w.usage.noMeter} />
      </Card>
    );
  return (
    <Card kind="usage" icon={Zap} title={title}>
      <UsageBody view={view} busy={q.isPlaceholderData} locale={o.locale} />
      {periods}
    </Card>
  );
}

function Figure({ caps, value, unit }: { caps: string; value: string; unit?: string }) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text size={11} mono tracking={0.065} color={theme.colors.mut} style={{ textTransform: 'uppercase' }}>
        {caps}
      </Text>
      <Text size={27} weight={600} tracking={-0.055} lh={1.24} style={{ marginVertical: 2 }}>
        {value}
        {unit ? (
          <Text size={15} color={theme.colors.mut}>
            {` ${unit}`}
          </Text>
        ) : null}
      </Text>
    </View>
  );
}

function UsageBody({ view, busy, locale }: { view: DashUsageView; busy: boolean; locale?: string | null }) {
  const theme = useTheme();
  const w = dashChartsWords(locale);
  const [width, setWidth] = useState(0);
  const touch = useTouch(width);
  const n = view.bars.length;
  const index = touch.at === null || n === 0 ? null : Math.min(n - 1, Math.floor(touch.at * n));
  const bar = index === null ? null : view.bars[index];
  return (
    <View style={{ opacity: busy ? 0.55 : 1 }}>
      <View style={{ flexDirection: 'row', gap: 16, paddingTop: 3, paddingBottom: 13 }}>
        <Figure caps={w.usage.gridImport} value={view.total} unit={view.total !== '—' ? 'kWh' : undefined} />
        {view.cost ? (
          <View style={{ flex: 1, paddingLeft: 18, borderLeftWidth: 1, borderLeftColor: theme.colors.line }}>
            <Figure caps={view.cost.label} value={view.cost.text} />
          </View>
        ) : null}
      </View>
      {view.nothing ? (
        <Empty text={w.usage.nothing} />
      ) : (
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={view.label}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          style={{ height: BARS_H, marginTop: 14, marginBottom: 24 }}
          {...touch.handlers}
        >
          {[1 / 3, 2 / 3].map((f) => (
            <View
              key={f}
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: f * BARS_H,
                height: 1,
                backgroundColor: theme.colors.line,
              }}
            />
          ))}
          <View
            style={{
              flex: 1,
              flexDirection: 'row',
              alignItems: 'flex-end',
              justifyContent: 'space-around',
              gap: n > 10 ? 3 : 8,
              borderBottomWidth: 1,
              borderBottomColor: theme.colors.line,
            }}
          >
            {view.bars.map((b, i) => (
              <View key={b.key} style={{ flex: 1, maxWidth: 34, height: '100%', justifyContent: 'flex-end' }}>
                {b.height !== null ? (
                  <View
                    style={{
                      height: `${b.height * 100}%`,
                      borderTopLeftRadius: 5,
                      borderTopRightRadius: 5,
                      backgroundColor: theme.chart.chart1,
                      opacity: index !== null && index !== i ? 0.6 : 1,
                    }}
                  />
                ) : null}
                <Text
                  size={11}
                  mono
                  color={theme.colors.mut}
                  numberOfLines={1}
                  style={{ position: 'absolute', bottom: -22, left: -8, right: -8, textAlign: 'center' }}
                >
                  {b.tick}
                </Text>
              </View>
            ))}
          </View>
          {bar && index !== null ? (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                top: -6,
                ...(index >= n / 2
                  ? { right: ((n - index - 0.5) / n) * width }
                  : { left: ((index + 0.5) / n) * width }),
                paddingVertical: 6,
                paddingHorizontal: 9,
                borderRadius: 7,
                backgroundColor: theme.colors.ink,
              }}
            >
              <Text size={12} mono lh={1.6} color={theme.colors.sf}>
                {bar.tip}
              </Text>
            </View>
          ) : null}
        </View>
      )}
      <Small>{view.caption}</Small>
    </View>
  );
}

/* Gauge ------------------------------------------------------------------------------------------------------------- */

const GAUGE_W = 180;

function GaugeWidget({ widget, ctx }: { widget: DashGaugeWidget; ctx: DashCtx }) {
  const { o } = ctx;
  const theme = useTheme();
  const w = dashChartsWords(o.locale);
  const g = dashGaugeView(widget, ctx.view, o);
  if (g.gone)
    return (
      <Card kind="gauge" icon={Gauge} title={g.title}>
        <Empty text={w.gauge.gone} />
      </Card>
    );
  const h = (GAUGE_W * 106) / 144;
  return (
    <Card kind="gauge" icon={Gauge} title={g.title}>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={g.stale ? `${g.label}. ${g.stale}` : g.label}
        style={{ alignSelf: 'center', width: GAUGE_W, alignItems: 'center' }}
      >
        <Svg width={GAUGE_W} height={h} viewBox="0 0 144 106">
          <Path
            d={DASH_GAUGE_ARC}
            stroke={theme.colors.sf2}
            strokeWidth={9}
            strokeLinecap="round"
            fill="none"
          />
          {g.progress > 0 ? (
            <Path
              d={DASH_GAUGE_ARC}
              stroke={g.stale ? theme.colors.mut : swatch(theme, g.swatch)}
              strokeWidth={9}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={[g.progress * ARC_LENGTH, ARC_LENGTH]}
            />
          ) : null}
        </Svg>
        <Text
          size={32}
          weight={600}
          tracking={-0.055}
          color={g.stale ? theme.colors.mut : theme.colors.ink}
          style={{ position: 'absolute', top: h * 0.31, left: 0, right: 0, textAlign: 'center' }}
        >
          {g.figure}
        </Text>
        <View style={{ marginTop: -7, alignItems: 'center' }}>
          <Small>{g.name}</Small>
          <Text size={11} mono tracking={-0.045} color={theme.colors.mut} style={{ marginTop: 3 }}>
            {g.range}
          </Text>
        </View>
      </View>
      {g.out ? (
        <Text size={13} color={theme.colors.warnText} style={{ textAlign: 'center', marginTop: 8 }}>
          {g.out}
        </Text>
      ) : null}
      {g.note || g.stale ? (
        <Text size={13} color={theme.colors.mut} style={{ textAlign: 'center', marginTop: 8 }}>
          {g.note ?? g.stale}
        </Text>
      ) : null}
    </Card>
  );
}

/**
 * The arc's own length in the 144×106 box (the long way round a circle of radius 60 between points 108 apart):
 * react-native-svg has no `pathLength`, so the dashes are measured in it.
 */
const ARC_LENGTH = (2 * Math.PI - 2 * Math.asin(54 / 60)) * 60;
