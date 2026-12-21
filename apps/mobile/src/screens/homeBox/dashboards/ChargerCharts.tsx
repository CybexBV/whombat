/** The charger's bars on the phone: the power of this charge, the price of the coming hours, the energy of each day. */
import type { ChargerBar, ChargerKey, ChargerMark, ChargerPriceChart } from '@whombat/client/home-box-app';
import type { NativeTheme } from '@whombat/tokens';
import { type ReactNode, useState } from 'react';
import { type GestureResponderEvent, View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';

/** Room at the left for the scale's words. */
const GUTTER = 46;

const paintOf = (theme: NativeTheme, paint: ChargerKey['paint']) =>
  paint === 'ok' ? theme.colors.ok : theme.chart[paint];

function Mono({ text, right = false }: { text: string; right?: boolean }) {
  const theme = useTheme();
  return (
    <Text
      mono
      size={10.5}
      weight={500}
      color={theme.colors.mut}
      numberOfLines={1}
      maxFontSizeMultiplier={1.2}
      style={right ? { textAlign: 'right' } : null}
    >
      {text}
    </Text>
  );
}

/** Marks under a chart: the first starts at its place, the others stand around theirs. */
const MARK = 48;

function Frame({
  ticks,
  marks,
  height,
  spoken,
  every = 1,
  children,
}: {
  ticks: readonly ChargerMark[];
  marks: readonly ChargerMark[];
  height: number;
  spoken: string;
  /** Shows one mark of this many. */
  every?: number;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={spoken}>
      <View style={{ height, marginLeft: GUTTER }}>
        {ticks.map((t) => (
          <View
            key={t.label}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: `${t.at}%`,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <View style={{ position: 'absolute', left: -GUTTER, width: GUTTER - 8, top: -8 }}>
              <Mono text={t.label} right />
            </View>
          </View>
        ))}
        {children}
      </View>
      <View style={{ height: 18, marginTop: 6, marginLeft: GUTTER }}>
        {marks.map((m, i) =>
          i % every ? null : (
            <View
              key={m.at}
              style={{
                position: 'absolute',
                left: `${m.at}%`,
                width: MARK,
                ...(i ? { marginLeft: -MARK / 2, alignItems: 'center' as const } : null),
              }}
            >
              <Mono text={m.label} />
            </View>
          ),
        )}
      </View>
    </View>
  );
}

export function ChargerKeys({ keys }: { keys: readonly ChargerKey[] }) {
  const theme = useTheme();
  if (keys.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 2 }}>
      {keys.map((k) => (
        <View key={k.paint} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: paintOf(theme, k.paint) }} />
          <Text size={13} color={theme.colors.mut}>
            {k.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function ChargerStackBars({
  bars,
  ticks,
  marks,
  height,
  spoken,
  every,
}: {
  bars: readonly ChargerBar[];
  ticks: readonly ChargerMark[];
  marks: readonly ChargerMark[];
  height: number;
  spoken: string;
  every?: number;
}) {
  const theme = useTheme();
  return (
    <Frame ticks={ticks} marks={marks} height={height} spoken={spoken} {...(every && { every })}>
      <View style={{ flex: 1, flexDirection: 'row', gap: bars.length > 48 ? 1 : 2 }}>
        {bars.map((b) => (
          <View key={b.key} style={{ flex: 1, justifyContent: 'flex-end', gap: 1.5 }}>
            {b.parts.map((p, i) => (
              <View
                key={p.paint}
                style={{
                  height: `${p.height}%`,
                  borderRadius: i ? 1.5 : 2.5,
                  backgroundColor: paintOf(theme, p.paint),
                }}
              />
            ))}
          </View>
        ))}
      </View>
    </Frame>
  );
}

/** The hours' prices, with the picked ones green. A finger on the bars says that hour's price. */
export function ChargerPriceBars({ chart }: { chart: ChargerPriceChart }) {
  const theme = useTheme();
  const { colors } = theme;
  const [width, setWidth] = useState(0);
  const [over, setOver] = useState<number | null>(null);
  const shown = (over === null ? null : chart.bars[over]?.label) ?? chart.now;
  const point = (e: GestureResponderEvent) => {
    if (width > 0)
      setOver(
        Math.min(
          chart.bars.length - 1,
          Math.max(0, Math.floor((e.nativeEvent.locationX / width) * chart.bars.length)),
        ),
      );
  };
  return (
    <View>
      <ChargerRowHead title={chart.title} right={shown} />
      <Frame ticks={chart.ticks} marks={chart.marks} height={116} spoken={chart.spoken}>
        <View
          style={{ flex: 1, flexDirection: 'row', gap: 2 }}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          onStartShouldSetResponder={() => true}
          onResponderGrant={point}
          onResponderMove={point}
          onResponderRelease={() => setOver(null)}
          onResponderTerminate={() => setOver(null)}
        >
          {chart.bars.map((b, i) => (
            <View
              key={b.key}
              pointerEvents="none"
              style={{
                flex: 1,
                opacity: b.out ? 0.45 : 1,
                backgroundColor: over === i ? colors.sel : 'transparent',
              }}
            >
              {b.bar ? (
                <View
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    bottom: `${b.bar.bottom}%`,
                    height: `${b.bar.height}%`,
                    borderRadius: 2.5,
                    overflow: 'hidden',
                    backgroundColor: colors.line2,
                  }}
                >
                  {b.picked.map(([from, to]) => (
                    <View
                      key={from}
                      style={{
                        position: 'absolute',
                        top: 0,
                        bottom: 0,
                        left: `${from}%`,
                        width: `${to - from}%`,
                        backgroundColor: colors.ok,
                      }}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          ))}
        </View>
        {chart.ready ? (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: -4,
              bottom: 0,
              left: `${chart.ready.at}%`,
              borderLeftWidth: 1.5,
              borderLeftColor: colors.ink2,
              borderStyle: 'dashed',
            }}
          >
            <View
              style={{
                position: 'absolute',
                top: -3,
                ...(chart.ready.at > 80 ? { right: 6 } : { left: 6 }),
                paddingHorizontal: 3,
                backgroundColor: colors.sf,
              }}
            >
              <Text mono size={11} weight={500} color={colors.ink2} numberOfLines={1}>
                {chart.ready.label}
              </Text>
            </View>
          </View>
        ) : null}
      </Frame>
      {chart.sub || chart.until ? (
        <ChargerSmall text={[chart.sub, chart.until].filter(Boolean).join(' ')} />
      ) : null}
    </View>
  );
}

export function ChargerRowHead({
  title,
  right,
  children,
}: {
  title: string;
  right?: string;
  children?: ReactNode;
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        columnGap: 12,
        rowGap: 2,
        marginBottom: 9,
      }}
    >
      <Text size={15} weight={600} accessibilityRole="header">
        {title}
      </Text>
      {right ? (
        <Text mono size={14} weight={500}>
          {right}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

export function ChargerSmall({ text, top = 8 }: { text: string; top?: number }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ marginTop: top }}>
      {text}
    </Text>
  );
}
