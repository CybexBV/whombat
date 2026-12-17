/**
 * Small pieces the phone's climate, water and charging screens share: the rehearsal line, a choice row (radio or check
 * box, a whole 48pt target read with its state), the household tone of a workflow tone and each row's picture.
 */
import type {
  HomeWorkflowGlyph,
  HomeWorkflowTone,
  HouseholdTone,
  WorkflowKind,
} from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  Circle,
  CircleAlert,
  CircleDot,
  CirclePause,
  Cloud,
  Droplet,
  Droplets,
  Euro,
  Fan,
  Flame,
  Gauge,
  Hand,
  History,
  type LucideIcon,
  Plug,
  PlugZap,
  Send,
  ShieldCheck,
  Square,
  SquareCheck,
  Thermometer,
  Zap,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { PILOT_TARGET } from './roomPilotParts';

export const WORKFLOW_ICONS: Record<HomeWorkflowGlyph, LucideIcon> = {
  gauge: Gauge,
  shield: ShieldCheck,
  pause: CirclePause,
  hand: Hand,
  send: Send,
  thermometer: Thermometer,
  valve: CircleDot,
  flame: Flame,
  pump: Droplet,
  fan: Fan,
  droplets: Droplets,
  alert: CircleAlert,
  history: History,
  plug: Plug,
  zap: Zap,
  cloud: Cloud,
  euro: Euro,
};

export const FAMILY_ICONS: Record<WorkflowKind, LucideIcon> = {
  climate: Thermometer,
  water: Droplets,
  charging: PlugZap,
};

/** The household's tones: calm has none, good is sage, anything needing a look is amber. */
export function workflowTone(tone: HomeWorkflowTone): HouseholdTone {
  return tone === 'good' ? 'sage' : tone === 'warn' || tone === 'alert' ? 'amber' : null;
}

/** “Rehearsal only”: the line over every workflow page, read as one. */
export function RehearsalLine({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={text}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 24 }}
    >
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <ShieldCheck size={16} color={theme.colors.okText} strokeWidth={1.75} />
      </View>
      <Text size={12.5} mono lh={1.45} color={theme.colors.mut} style={{ flexShrink: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** One choice of a list: a radio (one of them) or a check box (any of them), the whole row the target. */
export function ChoiceRow({
  label,
  detail,
  checked,
  kind,
  first = false,
  onPress,
  testID,
}: {
  label: string;
  detail?: string | null;
  checked: boolean;
  kind: 'radio' | 'checkbox';
  first?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const theme = useTheme();
  const Icon = kind === 'radio' ? (checked ? CircleDot : Circle) : checked ? SquareCheck : Square;
  return (
    <Touchable
      accessibilityRole={kind}
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      accessibilityState={{ checked }}
      feedback="wash"
      ringRadius={theme.radii.button}
      onPress={onPress}
      {...(testID !== undefined && { testID })}
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
        minHeight: PILOT_TARGET,
        paddingVertical: 12,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ paddingTop: 1 }}
      >
        <Icon size={20} color={checked ? theme.colors.brand : theme.colors.mut} strokeWidth={1.9} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15.5} weight={checked ? 600 : 400} lh={1.4}>
          {label}
        </Text>
        {detail ? (
          <Text size={14} lh={1.4} color={theme.colors.mut} style={{ marginTop: 2 }}>
            {detail}
          </Text>
        ) : null}
      </View>
    </Touchable>
  );
}

/** A small heading inside a card. */
export function PartHeading({ text, top = 12 }: { text: string; top?: number }) {
  return (
    <Text
      size={16}
      weight={700}
      lh={1.3}
      accessibilityRole="header"
      style={{ marginTop: top, marginBottom: 4 }}
    >
      {text}
    </Text>
  );
}

/** A quiet line under a heading or in a form. */
export function NoteLine({ text, warn = false }: { text: string; warn?: boolean }) {
  const theme = useTheme();
  return (
    <Text
      size={14}
      lh={1.45}
      color={warn ? theme.colors.warnText : theme.colors.mut}
      style={{ marginTop: 4 }}
    >
      {text}
    </Text>
  );
}

/** A row of choices where one is chosen (a list's filter): each a whole 48pt button read with its chosen state. */
export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  const theme = useTheme();
  return (
    <View accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {options.map((opt) => {
        const selected = opt.key === value;
        return (
          <Touchable
            key={opt.key}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${opt.label}`}
            accessibilityState={{ selected }}
            feedback={selected ? 'none' : 'wash'}
            ringRadius={theme.radii.button}
            onPress={() => onChange(opt.key)}
            style={{
              minHeight: PILOT_TARGET,
              justifyContent: 'center',
              paddingHorizontal: 16,
              borderRadius: theme.radii.button,
              borderWidth: 1,
              borderColor: selected ? theme.colors.btn : theme.colors.line2,
              backgroundColor: selected ? theme.colors.btn : theme.colors.sf,
            }}
          >
            <Text size={15} weight={600} lh={1.3} color={selected ? theme.colors.btnfg : theme.colors.ink}>
              {opt.label}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/** A labelled group of fields: a heading and the hairline-led rows under it. */
export function Group({ label, children }: { label: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLabel={label}
      style={{ gap: 4, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: theme.colors.line2 }}
    >
      <Text size={14.5} weight={600} lh={1.35}>
        {label}
      </Text>
      {children}
    </View>
  );
}
