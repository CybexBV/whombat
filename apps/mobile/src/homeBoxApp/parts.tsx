/**
 * The Home box screens' small parts on the phone, drawn as the Home box mockups draw them (docs/design-handoff/home-box,
 * the phone's screens): a home's mark (a house on Home's wood tone with its state dot), a person's face, a way in's
 * tile, the mono labels and hints over cards, outlined and danger buttons, a select that unfolds its choices in place
 * and the two-part switch. Colours only from the theme's tokens.
 */
import { initialsFor, toneFor } from '@whombat/avatars';
import type { WayRowView } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Globe,
  House,
  KeyRound,
  type LucideIcon,
  Smartphone,
} from '../ui/icons';
import { Touchable } from '../ui/Touchable';
import { WhombatLogo } from '../ui/WhombatLogo';

type WayInKind = WayRowView['kind'];

/** `a` at `share` (0–1) over `b`, both `#rrggbb` (the tokens' colours); `a` itself for any other colour. */
export function mixColor(a: string, b: string, share: number): string {
  const hex = /^#([0-9a-f]{6})$/i;
  const x = hex.exec(a)?.[1];
  const y = hex.exec(b)?.[1];
  if (!x || !y) return a;
  const channel = (i: number) => {
    const p = Number.parseInt(x.slice(i, i + 2), 16);
    const q = Number.parseInt(y.slice(i, i + 2), 16);
    return Math.round(p * share + q * (1 - share))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

/** Home's wood tone for a home's mark: the wall at 16 % over the surface, the glyph 72 % toward ink. */
export function useHomeTint(surface?: string): { fill: string; glyph: string } {
  const theme = useTheme();
  const wall = theme.room.roomWall;
  return {
    fill: mixColor(wall, surface ?? theme.colors.sf, 0.16),
    glyph: mixColor(wall, theme.colors.ink, 0.72),
  };
}

/**
 * A Home box's mark: a house on Home's wood tone, round like a Whombat's letter mark, with its state dot (green while a
 * way reaches it, grey when none does, none while a join waits), ringed in the surface's colour. Decorative.
 */
export function HomeMark({
  size = 36,
  dot = null,
  ring,
}: {
  size?: number;
  dot?: 'on' | 'off' | null;
  /** The surface around the mark, which also rings the dot. Default `sf`. */
  ring?: string;
}) {
  const theme = useTheme();
  const around = ring ?? theme.colors.sf;
  const tint = useHomeTint(around);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tint.fill,
      }}
    >
      <House size={size >= 36 ? 18 : 16} color={tint.glyph} strokeWidth={2} />
      {dot ? (
        <View
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: 10,
            height: 10,
            borderRadius: 5,
            borderWidth: 2,
            borderColor: around,
            backgroundColor: dot === 'on' ? theme.colors.ok : theme.colors.mut,
          }}
        />
      ) : null}
    </View>
  );
}

/** A person's face: their initials on a human tone, in the avatars' ink. Decorative: their name is beside it. */
export function Face({ name, size = 36 }: { name: string; size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: toneFor(name),
      }}
    >
      <Text size={size >= 36 ? 13 : 12} weight={600} color={theme.colors.avatarInk} maxFontSizeMultiplier={1}>
        {initialsFor(name)}
      </Text>
    </View>
  );
}

const KIND_ICON: Record<Exclude<WayInKind, 'whombat'>, LucideIcon> = {
  phone: Smartphone,
  browser: Globe,
  passkey: KeyRound,
};

/** A way in's tile: the Whombat mark for a Whombat, else its kind's glyph, on `sf2`. Decorative. */
export function WayTile({ kind, icon: Icon }: { kind?: WayInKind; icon?: LucideIcon }) {
  const theme = useTheme();
  const Glyph = Icon ?? (kind && kind !== 'whombat' ? KIND_ICON[kind] : null);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 32,
        height: 32,
        borderRadius: theme.radii.small,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.sf2,
      }}
    >
      {Glyph ? <Glyph size={16} color={theme.colors.ink2} strokeWidth={2} /> : <WhombatLogo height={16} />}
    </View>
  );
}

/** A mono label over a card or inside one (“WAITING TO JOIN”, “YOUR WAYS IN”). */
export function Label({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut} accessibilityRole="header">
      {children.toUpperCase()}
    </Text>
  );
}

/** The line under a label that says what to do or what this is. */
export function Hint({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
      {children}
    </Text>
  );
}

/** A section: its label, an optional hint, then what it holds, 10 apart. */
export function Section({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <View style={{ gap: 10 }} accessibilityLabel={label}>
      <Label>{label}</Label>
      {hint ? <Hint>{hint}</Hint> : null}
      {children}
    </View>
  );
}

/** A card of rows: a hairline border, 16 corners, the raised surface. */
export function RowCard({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.card,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      {children}
    </View>
  );
}

/** A row's title over its meta (15/600 over 13.5 mut), with what sits beside the title. */
export function RowWords({
  title,
  meta,
  extra,
  beside,
}: {
  title: string;
  meta?: string | null;
  /** A third line in `ink2` (“Does: Screens”). */
  extra?: string | null;
  beside?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        {beside}
      </View>
      {meta ? (
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {meta}
        </Text>
      ) : null}
      {extra ? (
        <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
          {extra}
        </Text>
      ) : null}
    </View>
  );
}

/** The green mono chip beside the way in use now (“THIS ONE”). */
export function ThisOneChip({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: theme.radii.pill,
        backgroundColor: mixColor(theme.colors.ok, theme.colors.sf, 0.16),
      }}
    >
      <Text size={10.5} weight={500} mono tracking={0.05} color={theme.colors.okText}>
        {children.toUpperCase()}
      </Text>
    </View>
  );
}

/**
 * A button in the mock's phone language: 44 high, 10 corners; `filled` the one main action, else outlined; `danger`
 * puts its words in the danger colour (Remove elsewhere, Leave this home).
 */
export function PlainButton({
  label,
  onPress,
  filled = false,
  danger = false,
  disabled = false,
  icon: Icon,
  after: After,
  accessibilityLabel,
  expanded,
  testID,
  grow = true,
}: {
  label: string;
  onPress: () => void;
  filled?: boolean;
  danger?: boolean;
  disabled?: boolean;
  icon?: LucideIcon;
  /** A glyph after the words (the chevron of What it may do). */
  after?: LucideIcon;
  accessibilityLabel?: string;
  expanded?: boolean;
  testID?: string;
  /** Takes its share of the line. */
  grow?: boolean;
}) {
  const theme = useTheme();
  const color = filled ? theme.colors.btnfg : danger ? theme.colors.bad : theme.colors.ink;
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled}
      feedback={filled ? 'fade' : 'wash'}
      ringRadius={theme.radii.button}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      {...(expanded !== undefined && { accessibilityState: { expanded } })}
      {...(testID && { testID })}
      style={{
        ...(grow && { flex: 1 }),
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        paddingHorizontal: 12,
        borderRadius: theme.radii.button,
        borderWidth: filled ? 0 : 1,
        borderColor: theme.colors.line2,
        backgroundColor: filled ? theme.colors.btn : 'transparent',
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {Icon ? <Icon size={14} color={color} strokeWidth={2} /> : null}
      <Text size={13.5} weight={filled ? 600 : 500} color={color} numberOfLines={1}>
        {label}
      </Text>
      {After ? <After size={14} color={color} strokeWidth={2} /> : null}
    </Touchable>
  );
}

/** “What it may do ⌄”: the chevron turns when it is unfolded. */
export function foldIcon(open: boolean): LucideIcon {
  return open ? ChevronUp : ChevronDown;
}

/**
 * A select's field: its value and a chevron, 44 high. A tap unfolds its choices (`Choices`), drawn by the page where
 * they fit.
 */
export function SelectField({
  value,
  label,
  open,
  onPress,
  surface,
}: {
  value: string;
  /** What it chooses, for a screen reader (“Role”, “For”). */
  label: string;
  open: boolean;
  onPress: () => void;
  surface?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="wash"
      ringRadius={theme.radii.button}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      accessibilityState={{ expanded: open }}
      style={{
        flex: 1,
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingHorizontal: 12,
        borderRadius: theme.radii.button,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: surface ?? theme.colors.sf,
      }}
    >
      <Text size={14} weight={500} numberOfLines={1} style={{ flex: 1 }}>
        {value}
      </Text>
      {open ? (
        <ChevronUp size={14} color={theme.colors.mut} strokeWidth={2} />
      ) : (
        <ChevronDown size={14} color={theme.colors.mut} strokeWidth={2} />
      )}
    </Touchable>
  );
}

/** A select's choices, unfolded under it: one 44 row each, the chosen one ticked. */
export function Choices<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        borderWidth: 1,
        borderColor: theme.colors.line2,
        borderRadius: theme.radii.button,
        backgroundColor: theme.colors.bg,
        overflow: 'hidden',
      }}
    >
      {options.map((o, i) => (
        <Touchable
          key={String(o.value)}
          onPress={() => onChange(o.value)}
          feedback="wash"
          accessibilityRole="radio"
          accessibilityState={{ selected: o.value === value }}
          accessibilityLabel={o.label}
          style={{
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingHorizontal: 12,
            borderTopWidth: i === 0 ? 0 : 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={14.5} weight={o.value === value ? 600 : 400} style={{ flex: 1 }}>
            {o.label}
          </Text>
          {o.value === value ? <Check size={16} color={theme.colors.ink} strokeWidth={2.25} /> : null}
        </Touchable>
      ))}
    </View>
  );
}

/** The two-part switch (“A phone or browser” | “A Whombat”): the chosen part filled. */
export function TwoPart<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        gap: 4,
        padding: 3,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        borderRadius: theme.radii.segmented,
        backgroundColor: theme.colors.bg,
      }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Touchable
            key={o.value}
            onPress={() => onChange(o.value)}
            feedback={on ? 'fade' : 'wash'}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            // Up to 44 tall within the strip's own padding: the options sit side by side, so only up and down.
            hitSlop={{ top: 2, bottom: 2 }}
            style={{
              flex: 1,
              minHeight: 40,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 10,
              borderRadius: 8,
              backgroundColor: on ? theme.colors.btn : 'transparent',
            }}
          >
            <Text
              size={13.5}
              weight={on ? 600 : 500}
              color={on ? theme.colors.btnfg : theme.colors.ink2}
              numberOfLines={1}
            >
              {o.label}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/** A form's field label (13.5/600 ink), as the mock's Add a Whombat Home and Make an invite set them. */
export function FieldLabel({ children }: { children: string }) {
  return (
    <Text size={13.5} weight={600}>
      {children}
    </Text>
  );
}

/** A quiet note on `sf2` (“The letters go straight to the Home box …”). */
export function NoteBox({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: theme.radii.panel,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
        {children}
      </Text>
    </View>
  );
}
