/**
 * The pieces a Home dashboard is drawn with in the phone app: the dashboard icons, the accent's colour, the icon tile,
 * a section's label, a card, the switch, the dimmer and today's line. Sizes follow the mock's phone layout: every
 * control a finger touches is at least 44 tall.
 */
import type { DashAccentToken, DashboardIcon, DashSpark } from '@whombat/client/home-box-app';
import type { LucideIcon } from 'lucide-react-native';
import Armchair from 'lucide-react-native/icons/armchair';
import Baby from 'lucide-react-native/icons/baby';
import Bath from 'lucide-react-native/icons/bath';
import BatteryMedium from 'lucide-react-native/icons/battery-medium';
import Bed from 'lucide-react-native/icons/bed';
import Blinds from 'lucide-react-native/icons/blinds';
import Briefcase from 'lucide-react-native/icons/briefcase';
import Camera from 'lucide-react-native/icons/camera';
import Car from 'lucide-react-native/icons/car';
import CarFront from 'lucide-react-native/icons/car-front';
import ChefHat from 'lucide-react-native/icons/chef-hat';
import Clapperboard from 'lucide-react-native/icons/clapperboard';
import Cpu from 'lucide-react-native/icons/cpu';
import DoorOpen from 'lucide-react-native/icons/door-open';
import Droplet from 'lucide-react-native/icons/droplet';
import Droplets from 'lucide-react-native/icons/droplets';
import Dumbbell from 'lucide-react-native/icons/dumbbell';
import EvCharger from 'lucide-react-native/icons/ev-charger';
import Fan from 'lucide-react-native/icons/fan';
import Fence from 'lucide-react-native/icons/fence';
import Flame from 'lucide-react-native/icons/flame';
import Flower2 from 'lucide-react-native/icons/flower-2';
import Footprints from 'lucide-react-native/icons/footprints';
import Gamepad2 from 'lucide-react-native/icons/gamepad-2';
import House from 'lucide-react-native/icons/house';
import Lamp from 'lucide-react-native/icons/lamp';
import LampDesk from 'lucide-react-native/icons/lamp-desk';
import Lightbulb from 'lucide-react-native/icons/lightbulb';
import Lock from 'lucide-react-native/icons/lock';
import Monitor from 'lucide-react-native/icons/monitor';
import Moon from 'lucide-react-native/icons/moon';
import Package from 'lucide-react-native/icons/package';
import Plug from 'lucide-react-native/icons/plug';
import Shield from 'lucide-react-native/icons/shield';
import ShowerHead from 'lucide-react-native/icons/shower-head';
import Snowflake from 'lucide-react-native/icons/snowflake';
import Sofa from 'lucide-react-native/icons/sofa';
import SolarPanel from 'lucide-react-native/icons/solar-panel';
import Spotlight from 'lucide-react-native/icons/spotlight';
import Sprout from 'lucide-react-native/icons/sprout';
import Sun from 'lucide-react-native/icons/sun';
import Tent from 'lucide-react-native/icons/tent';
import Thermometer from 'lucide-react-native/icons/thermometer';
import Toilet from 'lucide-react-native/icons/toilet';
import TreePine from 'lucide-react-native/icons/tree-pine';
import Trees from 'lucide-react-native/icons/trees';
import Users from 'lucide-react-native/icons/users';
import Utensils from 'lucide-react-native/icons/utensils';
import Warehouse from 'lucide-react-native/icons/warehouse';
import WashingMachine from 'lucide-react-native/icons/washing-machine';
import Waves from 'lucide-react-native/icons/waves-horizontal';
import Wrench from 'lucide-react-native/icons/wrench';
import Zap from 'lucide-react-native/icons/zap';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { PanResponder, type StyleProp, View, type ViewStyle } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';
import type { NativeMenuItem } from '../../../data/nativeMenu';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../../../ui/nativeMenu';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';

export const DASH_ICONS: Record<DashboardIcon, LucideIcon> = {
  home: House,
  sofa: Sofa,
  kitchen: ChefHat,
  dining: Utensils,
  bed: Bed,
  kids: Baby,
  bath: Bath,
  shower: ShowerHead,
  toilet: Toilet,
  office: Briefcase,
  desk: Monitor,
  stairs: Footprints,
  hall: DoorOpen,
  door: DoorOpen,
  gate: Fence,
  garage: Warehouse,
  carport: CarFront,
  car: Car,
  charger: EvCharger,
  pool: Waves,
  gym: Dumbbell,
  cinema: Clapperboard,
  game: Gamepad2,
  laundry: WashingMachine,
  storage: Package,
  tools: Wrench,
  technical: Cpu,
  garden: Flower2,
  tree: TreePine,
  greenhouse: Sprout,
  shed: Tent,
  horse: Fence,
  outdoor: Trees,
  terrace: Armchair,
  sun: Sun,
  moon: Moon,
  bolt: Zap,
  battery: BatteryMedium,
  plug: Plug,
  solar: SolarPanel,
  thermometer: Thermometer,
  flame: Flame,
  snowflake: Snowflake,
  fan: Fan,
  water: Droplets,
  drop: Droplet,
  light: Lightbulb,
  lamp: Lamp,
  spot: Spotlight,
  strip: LampDesk,
  blinds: Blinds,
  curtain: Blinds,
  lock: Lock,
  shield: Shield,
  camera: Camera,
  people: Users,
};

/** The page side of the mock's phone layout. */
export const DASH_SIDE = 16;

/** An accent as a colour: the chart colours, cyan as blue and green mixed, rose as `bad`. */
export function useAccent(): (accent: DashAccentToken) => string {
  const theme = useTheme();
  return (accent) => {
    switch (accent) {
      case 'chart1':
      case 'chart2':
      case 'chart3':
      case 'chart4':
        return theme.chart[accent];
      case 'cyan':
        return mix(theme.chart.chart1, theme.chart.chart3);
      case 'bad':
        return theme.colors.bad;
      default:
        return theme.colors.ink2;
    }
  };
}

/** Two `#rrggbb` colours half and half; anything else keeps the first. */
function mix(a: string, b: string): string {
  const hex = /^#([0-9a-f]{6})$/i;
  const ma = hex.exec(a);
  const mb = hex.exec(b);
  if (!ma?.[1] || !mb?.[1]) return a;
  const pa = Number.parseInt(ma[1], 16);
  const pb = Number.parseInt(mb[1], 16);
  const ch = (shift: number) => Math.round((((pa >> shift) & 255) + ((pb >> shift) & 255)) / 2);
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`;
}

/** The icon tile: the accent on its own wash, or quiet on `sf2` (`off`). */
export function Aic({
  icon: Icon,
  color,
  off = false,
  size = 36,
  iconSize,
}: {
  icon: LucideIcon;
  color?: string;
  off?: boolean;
  size?: number;
  iconSize?: number;
}) {
  const theme = useTheme();
  const c = color ?? theme.colors.ink2;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size >= 44 ? 14 : 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: off ? theme.colors.sf2 : tint(c, 0.14),
      }}
    >
      <Icon size={iconSize ?? Math.round(size / 2)} color={off ? theme.colors.ink2 : c} strokeWidth={1.75} />
    </View>
  );
}

/** A section's label in the mono face, with what stands at its right. */
export function DashLabel({ children, right }: { children: string; right?: string | null }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 12,
        marginBottom: 2,
        paddingHorizontal: 2,
      }}
    >
      <Text
        size={10.5}
        weight={500}
        mono
        uppercase
        tracking={0.14}
        color={theme.colors.mut}
        accessibilityRole="header"
        style={{ flex: 1 }}
      >
        {children}
      </Text>
      {right ? (
        <Text size={10.5} weight={500} mono uppercase tracking={0.14} color={theme.colors.mut}>
          {right}
        </Text>
      ) : null}
    </View>
  );
}

/** A card: `sf` with its hairline, or lit (the lit orange's wash and line) for a light that is on. */
export function DashCard({
  children,
  lit = false,
  style,
}: {
  children: ReactNode;
  lit?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const l = theme.chart.chart2;
  return (
    <View
      style={[
        {
          backgroundColor: lit ? tint(l, 0.08) : theme.colors.sf,
          borderWidth: 1,
          borderColor: lit ? tint(l, 0.45) : theme.colors.line,
          borderRadius: 16,
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const SWITCH_W = 48;
const SWITCH_H = 30;
const KNOB = 24;

/** The mock's switch: the lit orange for a light, the app's green for anything else. */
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

const DIM_H = 44;
const DIM_KNOB = 26;

/** A dimmer, 0–100, on its own line under a light: sent once when let go; a screen reader moves it by tens. */
export function DashDimmer({
  level,
  on,
  label,
  disabled = false,
  onSet,
}: {
  level: number;
  on: boolean;
  label: string;
  disabled?: boolean;
  onSet: (level: number) => void;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef(0);
  const latest = useRef({ width, onSet, disabled });
  latest.current = { width, onSet, disabled };
  const at = (x: number) => {
    const w = latest.current.width || 1;
    return Math.round((Math.min(w, Math.max(0, x)) / w) * 100);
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
          latest.current.onSet(at(start.current + g.dx));
        },
        onPanResponderTerminate: () => setDrag(null),
      }),
    [],
  );
  const shown = drag ?? (on ? level : 0);
  const accent = on ? theme.chart.chart2 : theme.colors.line2;
  return (
    <View
      {...responder.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: shown }}
      accessibilityState={{ disabled }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (disabled) return;
        const by = e.nativeEvent.actionName === 'increment' ? 10 : -10;
        onSet(Math.max(0, Math.min(100, shown + by)));
      }}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ height: DIM_H, justifyContent: 'center', opacity: disabled ? 0.4 : 1 }}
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
            width: `${shown}%`,
            backgroundColor: accent,
          }}
        />
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: (DIM_H - DIM_KNOB) / 2,
          left: (shown / 100) * width - DIM_KNOB / 2,
          width: DIM_KNOB,
          height: DIM_KNOB,
          borderRadius: DIM_KNOB / 2,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.knob,
        }}
      />
    </View>
  );
}

const SPARK_W = 240;
const SPARK_H = 40;

/** Today's line: the day so far with a soft fill under it, the rest of the day dotted. */
export function DashSparkLine({ spark, color }: { spark: DashSpark; color: string }) {
  const theme = useTheme();
  const pts = spark.points.map(([x, y]) => [x * SPARK_W, SPARK_H - 4 - y * (SPARK_H - 12)] as const);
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
        opacity={0.13}
      />
      <Path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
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

/** A round button of 44: a blind's ▲ ■ ▼, a set point's − +. */
export function RoundButton({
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
      ringRadius={22}
      style={{
        width: 44,
        height: 44,
        borderRadius: 22,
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
