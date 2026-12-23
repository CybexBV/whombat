/**
 * The numbers in a job's report as a chart Whombat draws (docs/app/decisions/job-result.md), the web's `JobChart` on a
 * phone: per row its name and values, then the wide quiet bar how it was with the slim one over it how it is now and the
 * person's goal as a line across; or a line over time with its first and last value. Each row is read as one sentence.
 */
import { type JobMeasure, type JobReportSection, type JobTrend, jobResultWords } from '@whombat/client';
import { View } from 'react-native';
import Svg, { Circle, Line, Polyline } from 'react-native-svg';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';

const pct = (share: number): `${number}%` => `${Math.round(share * 1000) / 10}%`;

export function JobChart({
  section,
}: {
  section: Extract<JobReportSection, { kind: 'measured' | 'trend' }>;
}) {
  const { rawLocale } = useI18n();
  const W = jobResultWords(rawLocale).chart;
  const theme = useTheme();
  const measured = section.kind === 'measured';
  const note = measured ? section.measures.note : section.trend.note;
  const goal = measured ? section.measures.goal : null;
  const title = section.caption ?? (measured ? W.measures : W.trend);
  const key = (label: string, mark: { width: number; height: number; color: string }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View
        style={{ width: mark.width, height: mark.height, borderRadius: 2, backgroundColor: mark.color }}
      />
      <Text size={12.5} color={theme.colors.mut}>
        {label}
      </Text>
    </View>
  );
  return (
    <View style={{ marginTop: 8, gap: 12 }} testID={`job-chart-${section.kind}`}>
      <View style={{ gap: 4 }}>
        <Text size={15} weight={600} lh={1.35} accessibilityRole="header">
          {title}
        </Text>
        {measured ? (
          <View
            style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            {key(W.before, { width: 14, height: 12, color: theme.colors.line2 })}
            {key(W.now, { width: 14, height: 6, color: theme.colors.brand })}
            {goal ? key(W.goal(goal), { width: 2, height: 14, color: theme.colors.ink }) : null}
          </View>
        ) : null}
      </View>
      {section.kind === 'measured' ? (
        section.measures.rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the report's rows are positional
          <Row key={i} row={r} spoken={W.row(r)} worse={W.worse} />
        ))
      ) : (
        <Trend trend={section.trend} label={title} />
      )}
      {note ? (
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {note.replace(/\*\*|`/g, '')}
        </Text>
      ) : null}
    </View>
  );
}

function Row({ row: r, spoken, worse }: { row: JobMeasure; spoken: string; worse: string }) {
  const theme = useTheme();
  const bad = r.change === 'worse';
  return (
    <View accessible accessibilityLabel={bad ? `${spoken}. ${worse}` : spoken} style={{ gap: 5 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
        <Text size={14.5} lh={1.35} style={{ flex: 1 }}>
          {r.label}
        </Text>
        <Text size={14.5} lh={1.35} style={{ fontVariant: ['tabular-nums'] }}>
          <Text size={14.5} lh={1.35} color={theme.colors.mut} style={{ fontVariant: ['tabular-nums'] }}>
            {`${r.before} → `}
          </Text>
          {r.after}
        </Text>
      </View>
      <View style={{ height: 14 }}>
        <View
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: pct(r.beforeShare),
            borderTopRightRadius: 3,
            borderBottomRightRadius: 3,
            backgroundColor: theme.colors.line2,
          }}
        />
        <View
          style={{
            position: 'absolute',
            top: 4,
            bottom: 4,
            left: 0,
            // A value close to nothing still shows.
            minWidth: 3,
            width: pct(r.afterShare),
            borderTopRightRadius: 3,
            borderBottomRightRadius: 3,
            backgroundColor: bad ? theme.colors.bad : theme.colors.brand,
          }}
        />
        {r.goalShare !== null ? (
          <View
            style={{
              position: 'absolute',
              top: -3,
              bottom: -3,
              left: pct(r.goalShare),
              width: 2,
              marginLeft: -1,
              backgroundColor: theme.colors.ink,
            }}
          />
        ) : null}
      </View>
      {bad ? (
        <Text size={12.5} color={theme.colors.bad}>
          {worse}
        </Text>
      ) : null}
    </View>
  );
}

const W = 320;
const H = 100;
const PAD = 5;

function Trend({ trend, label }: { trend: JobTrend; label: string }) {
  const theme = useTheme();
  const { points } = trend;
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const at = points.map((p, i) => ({
    x: PAD + (i / (points.length - 1)) * (W - PAD * 2),
    y: PAD + (1 - p.share) * (H - PAD * 2),
  }));
  const end = at.at(-1) as { x: number; y: number };
  const words = (p: { label: string; value: string }) => (
    <Text size={13} color={theme.colors.mut} style={{ flexShrink: 1 }}>
      {`${p.label} · `}
      <Text size={13} weight={600}>
        {p.value}
      </Text>
    </Text>
  );
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${points.map((p) => `${p.label} ${p.value}`).join(', ')}`}
      style={{ gap: 6 }}
    >
      <Svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ aspectRatio: W / H }}>
        <Line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} stroke={theme.colors.line} strokeWidth={1} />
        <Polyline
          points={at.map((p) => `${p.x},${p.y}`).join(' ')}
          fill="none"
          stroke={theme.colors.brand}
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <Circle cx={end.x} cy={end.y} r={4} fill={theme.colors.brand} />
      </Svg>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16 }}>
        {words(first)}
        {words(last)}
      </View>
    </View>
  );
}
