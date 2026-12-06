/**
 * Today's charts of Whombat Home on the phone (Whombat Home's design reference, decisions 9 and 11): the whole day from
 * 00:00 to 24:00, thin 2 px lines (Home's solid in `chart1`, Home Assistant's dashed in `mut` under it; Using and Sun;
 * the battery's day), a wash under a line that has one, the hairline grid with its figures, a dotted “now” where the
 * newest reading is, and each line's name and figure at its end. The app's own SVG, as “How it’s doing” draws its
 * charts (`managed/HostCharts.tsx`): no chart library, colours only from the theme. VoiceOver and TalkBack read a chart
 * as one picture: its name and the figures it ends on.
 */
import { type History, homeChartDay } from '@whombat/client/home-box';
import { useState } from 'react';
import { View } from 'react-native';
import Svg, { Line, Path, Text as SvgText, TSpan } from 'react-native-svg';
import { fitTicks } from '../../data/dashboard';
import { type HomeChartPlan, homeEndLabels } from '../../data/homeSection';
import { areaPath, linePath } from '../../data/hostStatus';
import { swatchColor } from '../../managed/HostCharts';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';

const MONO = textMetrics({ size: 11, family: 'mono' }).fontFamily;
const SANS = textMetrics({ size: 12.5, family: 'sans' }).fontFamily;
/** A mono letter's width at 11 (DM Mono, 0.6 em), and a sans one's at 12.5, roughly. */
const MONO_CHAR = 6.6;
const SANS_CHAR = 6.4;
const PAD = { top: 14, bottom: 24 };

/** The legend above a chart: a line in each line's colour (dashed for Home Assistant's), then its name. */
export function HomeLegend({
  items,
}: {
  items: readonly {
    key: string;
    label: string;
    swatch: 'chart1' | 'chart2' | 'chart3' | 'chart4' | 'mut';
    dash?: boolean;
  }[];
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 }}
    >
      {items.map((item) => {
        const color = swatchColor(theme, item.swatch);
        return (
          <View key={item.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            {item.dash ? (
              <View style={{ flexDirection: 'row', gap: 3 }}>
                <View style={{ width: 6, height: 2, backgroundColor: color }} />
                <View style={{ width: 6, height: 2, backgroundColor: color }} />
              </View>
            ) : (
              <View style={{ width: 16, height: 2, borderRadius: 1, backgroundColor: color }} />
            )}
            <Text size={13} color={theme.colors.ink2}>
              {item.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/**
 * A day's chart: `points` places along the day (the answer's step), the time words under it that fit, `now` the newest
 * reading's place (its dotted line and word), `plan` the lines in one unit with their scale and figures.
 */
export function HomeDayChart({
  plan,
  points,
  timeTicks,
  now,
  nowWord,
  bothWord,
  label,
  height = 200,
}: {
  plan: HomeChartPlan;
  points: number;
  timeTicks: readonly { index: number; label: string }[];
  now: number;
  nowWord: string;
  bothWord: string;
  /** What the chart is (“Temperature today”). */
  label: string;
  height?: number;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const ends = homeEndLabels(plan, bothWord);
  const spoken = `${label}: ${ends.map((e) => `${e.name} ${e.value}`).join(', ')}`;
  const { min, max, ticks } = plan.scale;
  const left = Math.max(26, Math.ceil(Math.max(...ticks.map((t) => plan.tick(t).length)) * MONO_CHAR + 8));
  const endWidth = Math.max(
    0,
    ...ends.map((e) => Math.ceil(e.name.length * SANS_CHAR + 4 + e.value.length * MONO_CHAR + 10)),
  );
  return (
    <View
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={{ height }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={spoken}
    >
      {width > 0
        ? (() => {
            // The day's lines stop at now: their end words go in the room right of it, else in the room the chart
            // keeps at its right.
            const right = 8;
            const plotWidth = width - left - right;
            const x = (i: number) => left + (points > 1 ? i / (points - 1) : 0) * plotWidth;
            const span = max - min || 1;
            const y = (v: number) =>
              PAD.top +
              (1 - (Math.max(min, Math.min(v, max)) - min) / span) * (height - PAD.top - PAD.bottom);
            const words = fitTicks(timeTicks, x);
            // End words stand right of the newest point while they fit, else left of it.
            const endX = now >= 0 ? x(now) : left;
            const endsRight = endX + 8 + endWidth <= width;
            // Beside now's line they keep below its word, so a line ending near the top doesn't read “nowBoth”.
            const floor = now >= 0 && endsRight ? PAD.top + 22 : -99;
            let lastY = -99;
            const placed = [...ends]
              .sort((a, b) => y(a.at) - y(b.at))
              .map((e) => {
                const at = Math.max(y(e.at), lastY + 16, floor);
                lastY = at;
                return { ...e, y: Math.min(at, height - PAD.bottom - 2) };
              });
            return (
              <Svg width={width} height={height} pointerEvents="none">
                {ticks.map((v) => (
                  <Line
                    key={`g${v}`}
                    x1={left}
                    x2={width - right}
                    y1={y(v)}
                    y2={y(v)}
                    stroke={theme.colors.line}
                    strokeWidth={1}
                  />
                ))}
                {ticks.map((v) => (
                  <SvgText
                    key={`t${v}`}
                    x={left - 8}
                    y={y(v) + 4}
                    textAnchor="end"
                    fontFamily={MONO}
                    fontSize={11}
                    fill={theme.colors.mut}
                  >
                    {plan.tick(v)}
                  </SvgText>
                ))}
                {words.map((t, i) => (
                  <SvgText
                    key={`x${t.index}`}
                    x={x(t.index)}
                    y={height - 6}
                    textAnchor={i === 0 ? 'start' : i === words.length - 1 ? 'end' : 'middle'}
                    fontFamily={MONO}
                    fontSize={11}
                    fill={theme.colors.mut}
                  >
                    {t.label}
                  </SvgText>
                ))}
                {now >= 0 ? (
                  <>
                    <Line
                      x1={x(now)}
                      x2={x(now)}
                      y1={PAD.top}
                      y2={height - PAD.bottom}
                      stroke={theme.colors.line2}
                      strokeWidth={1}
                      strokeDasharray="2 3"
                    />
                    <SvgText
                      x={x(now) + 4}
                      y={PAD.top + 10}
                      fontFamily={MONO}
                      fontSize={11}
                      fill={theme.colors.mut}
                    >
                      {nowWord}
                    </SvgText>
                  </>
                ) : null}
                {plan.lines.map((l) =>
                  l.area ? (
                    <Path
                      key={`a${l.key}`}
                      d={areaPath(l.values, x, y, y(Math.max(min, 0)))}
                      fill={swatchColor(theme, l.swatch)}
                      fillOpacity={Number(theme.chart.chartWash)}
                    />
                  ) : null,
                )}
                {plan.lines.map((l) => (
                  <Path
                    key={`l${l.key}`}
                    d={linePath(l.values, x, y)}
                    fill="none"
                    stroke={swatchColor(theme, l.swatch)}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    strokeDasharray={l.dash ? '5 4' : undefined}
                  />
                ))}
                {placed.map((e) => (
                  <SvgText
                    key={`e${e.key}`}
                    x={endsRight ? endX + 8 : endX - 8}
                    y={e.y + 4}
                    textAnchor={endsRight ? 'start' : 'end'}
                    fontFamily={SANS}
                    fontSize={12.5}
                    fill={theme.colors.ink2}
                  >
                    {`${e.name} `}
                    <TSpan fontFamily={MONO} fill={theme.colors.ink}>
                      {e.value}
                    </TSpan>
                  </SvgText>
                ))}
              </Svg>
            );
          })()
        : null}
    </View>
  );
}

/** A `history` answer's places along the day, time words and now, as `HomeDayChart` takes them. */
export function homeDayOf(history: History): {
  points: number;
  timeTicks: { index: number; label: string }[];
  now: number;
} {
  const { points, timeTicks, now } = homeChartDay(history);
  return { points, timeTicks, now };
}
