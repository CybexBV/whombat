/**
 * The pieces a Home dashboard is drawn with in the phone app, in Whombat Home's own look (HOM-287): a band of tiles, a
 * room's facts, the switch, the slider, a square button of 44 (a blind's ▲ ■ ▼, a set point's − +), today's line, the
 * quiet line and the menu. Cards, card heads, rows and headings are Home's own (`../parts`). A light that is on shows
 * only in the chart orange; there is no per-page colour. Every control a finger touches is at least 44 tall.
 */
import type { HomeFactView } from '@whombat/client/home-box';
import type { DashSpark, DashTileView } from '@whombat/client/home-box-app';
import type { DashDimming } from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { PanResponder, type StyleProp, View, type ViewStyle } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';
import type { NativeMenuItem } from '../../../data/nativeMenu';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import type { LucideIcon } from '../../../ui/icons';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../../../ui/nativeMenu';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';
import { HOME_FACT_ICONS, HomeCard } from '../parts';

/** The page side of the mock's phone layout. */
export const DASH_SIDE = 16;

/** What a tile says aloud: its label, its figure with its unit, and its small line. */
function tileSpoken(t: DashTileView): string {
  return [t.label, [t.figure, t.unit].filter(Boolean).join(' '), t.sub].filter(Boolean).join(', ');
}

/**
 * A band of tiles in one card, as Home's Rooms has them: two across with hairlines between them, an odd last one across
 * the whole width. The label in mono capitals, the figure in mono with a small unit, one quiet line. A tile with a page
 * opens it.
 */
export function DashTiles({
  tiles,
  icons = {},
  below,
  onOpen,
}: {
  tiles: readonly DashTileView[];
  /** A small icon before a tile's label, by the tile's key (Energy's sun). */
  icons?: Partial<Record<string, LucideIcon>>;
  /** What a tile has under its figure (a reading's line of today). */
  below?: (tile: DashTileView) => ReactNode;
  onOpen?: (page: string) => void;
}) {
  const theme = useTheme();
  const rows: DashTileView[][] = [];
  for (let i = 0; i < tiles.length; i += 2) rows.push(tiles.slice(i, i + 2));
  return (
    <HomeCard>
      {rows.map((row, r) => (
        <View
          key={row.map((t) => t.key).join('|')}
          style={{ flexDirection: 'row', borderTopWidth: r === 0 ? 0 : 1, borderTopColor: theme.colors.line }}
        >
          {row.map((tile, c) => {
            const TileIcon = icons[tile.key];
            const inner = (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                  {TileIcon ? <TileIcon size={12} color={theme.colors.mut} strokeWidth={1.75} /> : null}
                  <Text size={10.5} weight={500} mono uppercase tracking={0.06} color={theme.colors.mut}>
                    {tile.label}
                  </Text>
                </View>
                <Text size={19} weight={500} mono tracking={-0.02} style={{ marginTop: 5, marginBottom: 2 }}>
                  {tile.figure}
                  {tile.unit ? (
                    <Text size={14} mono color={theme.colors.mut}>
                      {tile.unit}
                    </Text>
                  ) : null}
                </Text>
                {tile.sub ? (
                  <Text size={12.5} lh={1.45} color={theme.colors.mut}>
                    {tile.sub}
                  </Text>
                ) : null}
                {below?.(tile) ?? null}
              </>
            );
            const style = {
              flex: 1,
              minWidth: 0,
              paddingTop: 12,
              paddingHorizontal: 14,
              paddingBottom: 13,
              borderLeftWidth: c === 0 ? 0 : 1,
              borderLeftColor: theme.colors.line,
            };
            const page = tile.page;
            return page && onOpen ? (
              <Touchable
                key={tile.key}
                accessibilityRole="link"
                accessibilityLabel={tileSpoken(tile)}
                feedback="wash"
                onPress={() => onOpen(page)}
                style={{ ...style, minHeight: 44 }}
              >
                {inner}
              </Touchable>
            ) : (
              <View key={tile.key} accessible accessibilityLabel={tileSpoken(tile)} style={style}>
                {inner}
              </View>
            );
          })}
        </View>
      ))}
    </HomeCard>
  );
}

/** A room's facts as Rooms draws them, each with its small icon; a light that is on has its bulb in the chart orange. */
export function DashFacts({ facts }: { facts: readonly HomeFactView[] }) {
  const theme = useTheme();
  if (facts.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 5 }}>
      {facts.map((f) => {
        const Icon = HOME_FACT_ICONS[f.icon];
        const iconColor =
          f.tone === 'on' ? theme.chart.chart2 : f.tone === 'warn' ? theme.colors.warnText : theme.colors.mut;
        const textColor =
          f.tone === 'warn' ? theme.colors.warnText : f.tone === 'em' ? theme.colors.ink : theme.colors.ink2;
        return (
          <View key={f.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Icon size={14} color={iconColor} strokeWidth={1.75} />
            <Text size={13} weight={f.tone === 'em' ? 500 : 400} color={textColor}>
              {f.text}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const SWITCH_W = 48;
const SWITCH_H = 30;
const KNOB = 24;

/** A switch: the chart orange for a light, the app's green for anything else. */
export function DashSwitch({
  on,
  label,
  lit = false,
  disabled = false,
  onChange,
}: {
  on: boolean;
  label: string;
  lit?: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const theme = useTheme();
  const accent = lit ? theme.chart.chart2 : theme.colors.ok;
  return (
    <Touchable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled }}
      disabled={disabled}
      feedback="none"
      ringRadius={SWITCH_H / 2}
      hitSlop={hitSlopFor(SWITCH_H)}
      onPress={() => onChange(!on)}
      style={{
        width: SWITCH_W,
        height: SWITCH_H,
        borderRadius: SWITCH_H / 2,
        backgroundColor: on ? accent : theme.colors.line2,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <View
        style={{
          position: 'absolute',
          top: (SWITCH_H - KNOB) / 2,
          left: on ? SWITCH_W - KNOB - 3 : 3,
          width: KNOB,
          height: KNOB,
          borderRadius: KNOB / 2,
          backgroundColor: theme.colors.knob,
        }}
      />
    </Touchable>
  );
}

const SLIDER_H = 44;
const SLIDER_KNOB = 26;

/**
 * A slider on its own line under its row, as a room page has it: a light's brightness 0–100 in the chart orange, or a
 * plain one (the charger's current). Sent once when let go; a screen reader moves it by a tenth of the way.
 */
export function DashSlider({
  value,
  dimming,
  min = 0,
  max = 100,
  step = 1,
  label,
  valueText,
  lit = true,
  disabled = false,
  onSet,
}: {
  value: number;
  dimming?: DashDimming;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  /** Spoken: `80 %`, `16 A`. */
  valueText: (v: number) => string;
  lit?: boolean;
  disabled?: boolean;
  onSet: (value: number) => void;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef(0);
  const span = Math.max(step, max - min);
  const snap = (v: number) => Math.min(max, Math.max(min, Math.round((v - min) / step) * step + min));
  const latest = useRef({ width, onSet, disabled, snap, min, span });
  latest.current = { width, onSet, disabled, snap, min, span };
  const at = (x: number) => {
    const l = latest.current;
    const w = l.width || 1;
    return l.snap(l.min + (Math.min(w, Math.max(0, x)) / w) * l.span);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once; what it reads it reads through refs
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !latest.current.disabled,
        onMoveShouldSetPanResponder: () => !latest.current.disabled,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          start.current = e.nativeEvent.locationX;
          setDrag(at(start.current));
        },
        onPanResponderMove: (_e, g) => setDrag(at(start.current + g.dx)),
        onPanResponderRelease: (_e, g) => {
          setDrag(null);
          if (!latest.current.disabled) latest.current.onSet(at(start.current + g.dx));
        },
        onPanResponderTerminate: () => setDrag(null),
      }),
    [],
  );
  const waiting = drag === null && !!dimming?.waiting && !disabled;
  const level = snap(disabled ? value : (dimming?.level ?? value));
  const shown = drag ?? level;
  const pct = ((shown - min) / span) * 100;
  const color = lit ? theme.chart.chart2 : theme.colors.ink2;
  const tenth = Math.max(step, Math.round(span / 10 / step) * step);
  return (
    <View
      {...responder.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min, max, now: shown, text: valueText(shown) }}
      accessibilityState={{ disabled, busy: waiting }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (disabled) return;
        onSet(snap(shown + (e.nativeEvent.actionName === 'increment' ? tenth : -tenth)));
      }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ height: SLIDER_H, justifyContent: 'center', opacity: disabled ? 0.4 : 1 }}
      testID="dash-slider"
    >
      <View
        pointerEvents="none"
        style={{ height: 8, borderRadius: 999, backgroundColor: theme.colors.line2, overflow: 'hidden' }}
      >
        <View
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: `${waiting ? ((snap(value) - min) / span) * 100 : pct}%`,
            backgroundColor: color,
          }}
        />
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: (SLIDER_H - SLIDER_KNOB) / 2,
          left: (pct / 100) * width - SLIDER_KNOB / 2,
          width: SLIDER_KNOB,
          height: SLIDER_KNOB,
          borderRadius: SLIDER_KNOB / 2,
          borderWidth: 2,
          borderColor: color,
          borderStyle: waiting ? 'dashed' : 'solid',
          backgroundColor: theme.colors.sf,
        }}
      />
    </View>
  );
}

const SPARK_W = 240;
const SPARK_H = 32;

/** Today's line: the day so far with a soft fill under it, the rest of the day dotted. */
export function DashSparkLine({ spark, color }: { spark: DashSpark; color: string }) {
  const theme = useTheme();
  const pts = spark.points.map(([x, y]) => [x * SPARK_W, SPARK_H - 3 - y * (SPARK_H - 8)] as const);
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return null;
  const d = `M${pts.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L')}`;
  return (
    <Svg
      width="100%"
      height={SPARK_H}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      preserveAspectRatio="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Path
        d={`${d} L${last[0].toFixed(1)} ${SPARK_H} L${first[0].toFixed(1)} ${SPARK_H} Z`}
        fill={color}
        opacity={0.1}
      />
      <Path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <Line
        x1={last[0]}
        y1={SPARK_H - 1}
        x2={SPARK_W}
        y2={SPARK_H - 1}
        stroke={theme.colors.line2}
        strokeDasharray="2 3"
      />
    </Svg>
  );
}

/** A square button of 44 with its hairline: a blind's ▲ ■ ▼. */
export function SquareButton({
  label,
  disabled = false,
  onPress,
  children,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      style={{
        width: 44,
        height: 44,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {children}
    </Touchable>
  );
}

/** An outline button with its icon, 44 tall (All off, All lights off). */
export function DashButton({
  icon: Icon,
  label,
  accessibilityLabel,
  busy = false,
  disabled = false,
  onPress,
  testID,
}: {
  icon: LucideIcon;
  label: string;
  accessibilityLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ busy, disabled }}
      disabled={disabled}
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      style={{
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        paddingHorizontal: 13,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        opacity: disabled ? 0.5 : 1,
      }}
      testID={testID}
    >
      <Icon size={16} color={theme.colors.ink2} strokeWidth={1.75} />
      <Text size={13.5} weight={600} numberOfLines={1}>
        {label}
      </Text>
    </Touchable>
  );
}

/** The quiet line a section shows when it has nothing to draw. */
export function DashQuiet({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={14} lh={1.45} color={theme.colors.mut} style={{ paddingVertical: 8, paddingHorizontal: 2 }}>
      {text}
    </Text>
  );
}

/** A line of a dashboard menu: its words and what it does. */
export interface DashMenuItem {
  id: string;
  title: string;
  checked?: boolean;
  destructive?: boolean;
  /** Starts a group of its own, a line above it. */
  separated?: boolean;
  onPick: () => void;
}

/** A button that opens a menu: iOS's own where the app has it, else a sheet. */
export function DashMenu({
  label,
  title,
  items,
  style,
  children,
}: {
  label: string;
  title: string | null;
  items: readonly DashMenuItem[];
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const groups: NativeMenuItem[][] = [];
  for (const it of items) {
    if (it.separated || groups.length === 0) groups.push([]);
    groups[groups.length - 1]?.push({
      id: it.id,
      title: it.title,
      ...(it.checked !== undefined && { checked: it.checked }),
      ...(it.destructive && { destructive: true }),
    });
  }
  const spec = { title, reactions: null, more: null, sections: groups };
  const pick = (id: string) => items.find((it) => it.id === id)?.onPick();
  if (hasNativeMenu)
    return (
      <NativeMenu spec={spec} onPick={pick} trigger="tap" label={label} style={style}>
        <View style={style}>{children}</View>
      </NativeMenu>
    );
  return (
    <>
      <Touchable
        accessibilityLabel={label}
        accessibilityHint={title ?? undefined}
        onPress={() => setOpen(true)}
        feedback="wash"
        ringRadius={12}
        style={style}
      >
        {children}
      </Touchable>
      <MenuSheet
        spec={open ? spec : null}
        visible={open}
        label={label}
        onClose={() => setOpen(false)}
        onPick={pick}
      />
    </>
  );
}

/**
 * A row with a value and its control, as a room page has them: the name (and a small line), the value in mono (and a
 * small line under it), then a switch or ▲ ■ ▼; a slider or a set point goes on its own line under it.
 */
export function DevRow({
  name,
  line,
  value,
  valueSub,
  off = false,
  ctl,
  below,
  first = false,
  testID,
}: {
  name: string;
  line?: string | null;
  value?: string | null;
  valueSub?: string | null;
  off?: boolean;
  ctl?: ReactNode;
  below?: ReactNode;
  first?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        minHeight: 56,
        justifyContent: 'center',
        gap: 4,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
      testID={testID}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={14.5} weight={600} lh={1.35}>
            {name}
          </Text>
          {line ? (
            <Text size={13} color={theme.colors.mut} numberOfLines={1}>
              {line}
            </Text>
          ) : null}
        </View>
        {value ? (
          <View style={{ alignItems: 'flex-end', flexShrink: 1, maxWidth: '50%' }}>
            <Text
              size={14}
              weight={off ? 400 : 500}
              mono
              color={off ? theme.colors.mut : theme.colors.ink}
              style={{ textAlign: 'right' }}
            >
              {value}
            </Text>
            {valueSub ? (
              <Text size={12} color={theme.colors.mut} style={{ marginTop: 2, textAlign: 'right' }}>
                {valueSub}
              </Text>
            ) : null}
          </View>
        ) : null}
        {ctl ?? null}
      </View>
      {below ?? null}
    </View>
  );
}
