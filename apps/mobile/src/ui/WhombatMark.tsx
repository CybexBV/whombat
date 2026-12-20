import {
  type WhombatHealthTone,
  type WhombatIcon,
  type WhombatIdentityChoice,
  whombatIdentity,
} from '@whombat/client/unified';
import type { AgentLook, BurrowAccent } from '@whombat/core';
import type { NativeTheme } from '@whombat/tokens';
import Briefcase from 'lucide-react-native/icons/briefcase';
import { useContext, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { useManaged } from '../managed/context';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { mixColor } from './HomeMark';
import {
  Banknote,
  Camera,
  Code2,
  Globe,
  Headset,
  House,
  type LucideIcon,
  Music,
  Server,
  Star,
  Zap,
} from './icons';
import { WhombatNames } from './useWhombatNames';
import { whombatIdentities } from './whombatIdentity';

const GLYPHS = {
  house: House,
  briefcase: Briefcase,
  server: Server,
  code: Code2,
  headset: Headset,
  banknote: Banknote,
  star: Star,
  globe: Globe,
  music: Music,
  camera: Camera,
  zap: Zap,
} satisfies Record<Exclude<WhombatIcon, 'letter'>, LucideIcon>;

/** Match the six accent swatches on the web. */
export function whombatAccentColor(accent: BurrowAccent | null | undefined, theme: NativeTheme): string {
  switch (accent) {
    case 'green':
      return theme.faces.banjo.accent;
    case 'blue':
      return theme.chart.chart1;
    case 'amber':
      return theme.faces.neo.accent;
    case 'purple':
      return theme.chart.chart4;
    case 'teal':
      return mixColor(theme.chart.chart3, theme.chart.chart1, 0.58);
    default:
      return theme.colors.mut;
  }
}

function accentInk(accent: BurrowAccent, theme: NativeTheme) {
  const { colors, chart } = theme;
  switch (accent) {
    case 'green':
      return colors.okText;
    case 'amber':
      return colors.warnText;
    case 'blue':
      return mixColor(chart.chart1, colors.ink, 0.76);
    case 'purple':
      return mixColor(chart.chart4, colors.ink, 0.72);
    case 'teal':
      return mixColor(chart.chart3, colors.ink, 0.52);
    case 'slate':
      return colors.ink2;
  }
}

/** Letters and small text need more contrast than the swatch itself. */
export function whombatAccentText(accent: BurrowAccent, theme: NativeTheme) {
  return mixColor(accentInk(accent, theme), theme.colors.ink, 0.82);
}

export function useWhombatIdentity(device?: string, peerId?: string | null) {
  const managed = useManaged();
  const peer =
    peerId ||
    (device &&
      ((managed?.applianceId === device && managed.appliancePeerId) ||
        managed?.whombats?.known(device)?.peerId ||
        device));
  const read = () => whombatIdentities.get(peer);
  return useSyncExternalStore(whombatIdentities.subscribe, read, read);
}

interface MarkProps {
  name: string;
  device?: string | undefined;
  peerId?: string | null | undefined;
  accent?: BurrowAccent | null | undefined;
  choice?: WhombatIdentityChoice;
  size?: number;
  online?: boolean | null;
  health?: WhombatHealthTone | null;
  ring?: string;
  soft?: boolean;
  agent?: { look: AgentLook; name: string } | null;
}

/** A Whombat's icon on its own tint. Decorative beside the Whombat's name, including in compact buttons. */
export function WhombatMark(props: MarkProps) {
  return props.choice ? <Tile {...props} /> : <SavedMark {...props} />;
}

function SavedMark(props: MarkProps) {
  const choice = useWhombatIdentity(props.device, props.peerId);
  return <Tile {...props} choice={choice} />;
}

function Tile({ name, device, accent, choice, size = 26, online = null, health, ring }: MarkProps) {
  const theme = useTheme();
  const { colors, radii } = theme;
  const display = useContext(WhombatNames).get(device ?? '');
  const mark = whombatIdentity(display?.label === name ? display.name : name, accent, choice);
  const fill = whombatAccentColor(mark.accent, theme);
  const ink = whombatAccentText(mark.accent, theme);
  const Glyph = mark.icon === 'letter' ? null : GLYPHS[mark.icon];
  const dot = Math.max(8, Math.round(size * 0.28));
  const radius =
    size <= 18
      ? radii.tag
      : size <= 24
        ? radii.tagLarge
        : size <= 30
          ? radii.small
          : size <= 38
            ? radii.button
            : radii.buttonLarge;
  return (
    <View
      testID={`whombat-mark-${mark.icon}-${mark.accent}`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: mixColor(fill, colors.sf, 0.16),
      }}
    >
      {Glyph ? (
        <Glyph size={Math.max(11, Math.round(size * 0.55))} color={ink} strokeWidth={2} />
      ) : (
        <Text
          size={Math.max(10, size * 0.48)}
          weight={700}
          color={ink}
          maxFontSizeMultiplier={1}
          numberOfLines={1}
        >
          {mark.letter}
        </Text>
      )}
      {online === null ? null : (
        <View
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            borderWidth: 2,
            borderColor: ring ?? colors.bg,
            backgroundColor: online ? colors[health ?? 'ok'] : colors.mut,
          }}
        />
      )}
    </View>
  );
}
