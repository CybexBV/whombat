/**
 * The small pieces of a pilot room on the phone (docs/design-handoff/home-room/, its phone width): the design's
 * 48-tall buttons, the round and square marks with a light's or an event's picture, a report line of Good night, the
 * notice above the room and what a screen reader hears. Pictures never carry a state alone: every one has its words
 * beside it. Colours only from the theme.
 */
import type { RoomActivityGlyph, RoomGlyph, RoomTone } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import {
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Clock3,
  ClockPlus,
  LampCeiling,
  LampDesk,
  LampFloor,
  Lightbulb,
  type LucideIcon,
  MoonStar,
  Play,
  ToggleRight,
  WifiOff,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';

/** The design's phone targets: every control at least this tall and wide. */
export const PILOT_TARGET = 48;

/** A light's picture. */
export const LIGHT_ICONS: Record<RoomGlyph, LucideIcon> = {
  floor: LampFloor,
  ceiling: LampCeiling,
  desk: LampDesk,
  bulb: Lightbulb,
};

/** An activity row's picture. */
export const ACTIVITY_ICONS: Record<RoomActivityGlyph, LucideIcon> = {
  moon: MoonStar,
  check: CircleCheck,
  alert: CircleAlert,
  offline: WifiOff,
  help: CircleHelp,
  toggle: ToggleRight,
  bulb: Lightbulb,
  clock: Clock3,
  play: Play,
  clockPlus: ClockPlus,
};

/** Tells a screen reader an outcome once. */
export function announce(text: string | null | undefined): void {
  if (text) AccessibilityInfo.announceForAccessibility(text);
}

/** The colour a tone's words take: the light's orange is only for pictures, its words read in the warning's text. */
export function useToneText(tone: RoomTone): string {
  const theme = useTheme();
  if (tone === 'ok') return theme.colors.okText;
  if (tone === 'warn' || tone === 'lit') return theme.colors.warnText;
  return theme.colors.ink;
}

/** A picture in its tile: square for a light, round on a timeline; lit in the chart orange, a result in its tone. */
export function PilotMark({
  icon: Icon,
  tone = null,
  size = 36,
  round = false,
}: {
  icon: LucideIcon;
  tone?: RoomTone;
  size?: number;
  round?: boolean;
}) {
  const theme = useTheme();
  const lit = theme.chart.chart2;
  const background =
    tone === 'lit' ? tint(lit, 0.14) : tone === 'ok' ? tint(theme.colors.ok, 0.11) : theme.colors.sf2;
  const color =
    tone === 'lit'
      ? lit
      : tone === 'ok'
        ? theme.colors.okText
        : tone === 'warn'
          ? theme.colors.warnText
          : theme.colors.ink2;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: round ? size / 2 : theme.radii.buttonLarge,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: background,
      }}
    >
      <Icon size={Math.round(size / 2)} color={color} strokeWidth={1.75} />
    </View>
  );
}

/**
 * A button of the room: 48 tall, bordered, or filled in the button colour (`primary`), or bare in the brand colour
 * (`bare`, See all and View results). Its words wrap rather than shrink.
 */
export function PilotButton({
  label,
  spoken,
  icon: Icon,
  onPress,
  kind = 'plain',
  busy = false,
  disabled = false,
  grow = false,
  after = false,
}: {
  label: string;
  /** What a screen reader hears, when it says more than the words (the light it acts on). */
  spoken?: string;
  icon?: LucideIcon;
  onPress: () => void;
  kind?: 'plain' | 'primary' | 'bare';
  busy?: boolean;
  disabled?: boolean;
  /** Shares the row's width with its neighbours. */
  grow?: boolean;
  /** The picture after the words (See all →). */
  after?: boolean;
}) {
  const theme = useTheme();
  const primary = kind === 'primary';
  const bare = kind === 'bare';
  const color = primary ? theme.colors.btnfg : bare ? theme.colors.brand : theme.colors.ink;
  const off = disabled || busy;
  const picture = Icon ? <Icon size={bare ? 16 : 17} color={color} strokeWidth={1.9} /> : null;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      feedback={primary ? 'fade' : 'wash'}
      ringRadius={theme.radii.button}
      onPress={onPress}
      style={{
        minHeight: PILOT_TARGET,
        minWidth: PILOT_TARGET,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: bare ? 'flex-start' : 'center',
        gap: 6,
        paddingVertical: bare ? 0 : 9,
        paddingHorizontal: bare ? 0 : 12,
        borderRadius: theme.radii.button,
        borderWidth: primary || bare ? 0 : 1,
        borderColor: theme.colors.line2,
        backgroundColor: primary ? theme.colors.btn : 'transparent',
        opacity: off ? 0.55 : 1,
        ...(grow ? { flexGrow: 1 } : null),
      }}
    >
      {after ? null : picture}
      <Text size={bare ? 14.5 : 15} weight={600} lh={1.25} color={color} style={{ flexShrink: 1 }}>
        {label}
      </Text>
      {after ? picture : null}
    </Touchable>
  );
}

/** A row of buttons that wraps, each sharing the width. */
export function PilotActions({ children, top = 16 }: { children: ReactNode; top?: number }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: top }}>{children}</View>;
}

/** The mono label over a part (Right now, Living room · 22:00). */
export function PilotEyebrow({
  icon: Icon,
  text,
  color,
  top = 0,
}: {
  icon?: LucideIcon;
  text: string;
  color?: string;
  top?: number;
}) {
  const theme = useTheme();
  const c = color ?? theme.colors.mut;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: top }}>
      {Icon ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Icon size={17} color={c} strokeWidth={1.75} />
        </View>
      ) : null}
      <Text
        size={11.5}
        weight={500}
        mono
        uppercase
        tracking={0.06}
        lh={1.4}
        color={c}
        style={{ flexShrink: 1 }}
      >
        {text}
      </Text>
    </View>
  );
}

/** A line of a Good night report: the light's picture, its name and line, and its value at the right in its tone. */
export function PilotReportLine({
  icon,
  name,
  detail,
  value,
  tone,
  first,
}: {
  icon: LucideIcon;
  name: string;
  detail: string;
  value: string;
  tone: RoomTone;
  first: boolean;
}) {
  const theme = useTheme();
  const valueColor = useToneText(tone);
  return (
    <View
      accessible
      accessibilityLabel={`${name}, ${value}, ${detail}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        paddingVertical: 9,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <PilotMark icon={icon} tone={tone} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15.5} weight={600} lh={1.35}>
          {name}
        </Text>
        <Text size={14} lh={1.4} color={theme.colors.mut} style={{ marginTop: 2 }}>
          {detail}
        </Text>
      </View>
      <Text
        size={14.5}
        weight={600}
        lh={1.35}
        color={valueColor}
        style={{ maxWidth: '38%', textAlign: 'right' }}
      >
        {value}
      </Text>
    </View>
  );
}

/** The notice above the room: the owner's pause, or what happened to the last try. */
export function PilotNotice({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 14,
        paddingHorizontal: 16,
        borderWidth: 1,
        borderColor: theme.colors.warn,
        borderRadius: theme.radii.panel,
      }}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon size={18} color={theme.colors.warnText} strokeWidth={1.75} />
      </View>
      <Text size={15} lh={1.45} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}
