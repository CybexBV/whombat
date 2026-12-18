import type { FigureName } from '@whombat/avatars/figures';
import type { AppProduct } from '@whombat/protocol/session';
import type { ReactNode } from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';
import { WhombatAvatar } from '../avatars/Avatars';
import { DustyFigure } from '../avatars/DustyFigure';
import { useI18n } from '../i18n';
import { mobileTranslator } from '../i18n/translate';
import { PRODUCT } from '../product';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { tint } from '../ui/glanceColors';
import { BackBar, Screen } from '../ui/headers';
import type { LucideIcon } from '../ui/icons';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { RowChevron } from '../ui/ListRow';
import { SectionLabel, StatusDot } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { Touchable } from '../ui/Touchable';
import { FrameBrand, HomeTip } from './productFrame';

export function Frame({
  kicker,
  title,
  sub,
  tip,
  tipFigure,
  back,
  hero,
  children,
}: {
  /** The mono line above the title; none on screens drawn without one (bringing a Whombat back). */
  kicker?: string;
  title: string;
  sub?: string | null;
  tip?: string;
  /** Dusty standing beside the tip in place of his head (the sign-in screen's welcome). */
  tipFigure?: FigureName;
  /**
   * `label` names the place back goes to (“‹ Your homes”, read as “Back to Your homes”). Leave it out where back
   * abandons this step instead: the button then says the app's own Back, and a screen reader never hears “Back to
   * Cancel”.
   */
  back?: { label?: string; onPress: () => void };
  /** A picture between the logo and the kicker (the sign-in screen's, AP-530). */
  hero?: ReactNode;
  children?: ReactNode;
}) {
  const bottomRoom = useBottomRoom();
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const backLabel = back ? (back.label ?? mobileTranslator(rawLocale).t('managed.back')) : '';
  return (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 32 + bottomRoom }}
        >
          {back ? (
            <BackBar label={backLabel} onPress={back.onPress} />
          ) : (
            <View style={{ flexDirection: 'row', paddingHorizontal: 22, paddingTop: 18 }}>
              <FrameBrand />
            </View>
          )}
          {hero ? <View style={{ paddingHorizontal: 22, paddingTop: 22 }}>{hero}</View> : null}
          <View style={{ paddingHorizontal: 22, paddingTop: back ? 4 : 22, gap: 6 }}>
            {kicker ? (
              <Text size={11} weight={500} mono tracking={0.05} color={theme.colors.mut}>
                {kicker}
              </Text>
            ) : null}
            <Text size={30} weight={700} tracking={-0.02} lh={1.15} accessibilityRole="header">
              {title}
            </Text>
            {sub ? (
              <Text size={15} lh={1.5} color={theme.colors.ink2} style={{ paddingTop: 4 }}>
                {sub}
              </Text>
            ) : null}
          </View>
          <View style={{ paddingHorizontal: 22, paddingTop: 18, gap: 16 }}>{children}</View>
          {tip ? <Tip text={tip} figure={tipFigure} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

/** Dusty standing beside a tip, and the screen height below which only his head is drawn (the buttons keep room). */
const TIP_FIGURE = 110;
const TIP_FIGURE_MIN_SCREEN = 640;

/**
 * The agent's tip, as on the web's sign-in aside (app one-agent.md AP-4954, AP-4996): Dusty, before a Whombat
 * and its agent exist — these screens come before both. Decorative: the bubble's words say it. With `figure` he stands
 * beside it, the bubble at his head, where the screen is tall enough. Whombat Home's build has no assistant to speak
 * it: there the tip is Home's plain note.
 */
export function Tip({
  text,
  figure,
  product = PRODUCT,
}: {
  text: string;
  figure?: FigureName;
  product?: AppProduct;
}) {
  const theme = useTheme();
  const { height } = useWindowDimensions();
  if (product === 'home') return <HomeTip text={text} />;
  const standing = figure && height >= TIP_FIGURE_MIN_SCREEN ? figure : null;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: standing ? 'flex-start' : 'flex-end',
        gap: 10,
        paddingHorizontal: 22,
        paddingTop: 28,
      }}
    >
      {standing ? <DustyFigure pose={standing} height={TIP_FIGURE} /> : <WhombatAvatar size={40} />}
      <View
        style={{
          flex: 1,
          // Beside his head, the bubble's small corner towards him.
          marginTop: standing ? 6 : 0,
          paddingVertical: 10,
          paddingHorizontal: 14,
          borderRadius: 16,
          ...(standing ? { borderTopLeftRadius: 6 } : { borderBottomLeftRadius: 6 }),
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {text}
        </Text>
      </View>
    </View>
  );
}

export function Field({
  label,
  value,
  onChangeText,
  mono,
  hint,
  ...input
}: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  mono?: boolean;
  hint?: string;
  /** The input itself, so a form can move on to its next field. */
  ref?: React.Ref<TextInput>;
} & React.ComponentProps<typeof TextInput>) {
  const theme = useTheme();
  const metrics = textMetrics({ size: 16, family: mono ? 'mono' : 'sans' });
  return (
    <View style={{ gap: 2 }}>
      <SectionLabel>{label.toUpperCase()}</SectionLabel>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        accessibilityLabel={label}
        placeholderTextColor={theme.colors.placeholder}
        selectionColor={theme.colors.brand}
        style={{
          minHeight: 48,
          paddingHorizontal: 14,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
          color: theme.colors.ink,
          fontFamily: metrics.fontFamily,
          fontSize: metrics.fontSize,
          includeFontPadding: false,
        }}
        {...input}
      />
      {hint ? (
        <Text size={12.5} color={theme.colors.mut} style={{ paddingHorizontal: 6, paddingTop: 4 }}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

export function ErrorLine({ text }: { text: string | null | undefined }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text
      size={14}
      lh={1.45}
      color={theme.colors.bad}
      accessibilityLiveRegion="assertive"
      accessibilityRole="alert"
    >
      {text}
    </Text>
  );
}

export function Note({ text }: { text: string | null | undefined }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text size={14} lh={1.45} color={theme.colors.ink2} accessibilityLiveRegion="polite">
      {text}
    </Text>
  );
}

/** A grouped card of rows (settings' language). */
export function Card({ label, children }: { label?: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View>
      {label ? <SectionLabel>{label}</SectionLabel> : null}
      <View
        style={{
          borderRadius: 20,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        {children}
      </View>
    </View>
  );
}

export type Dot = 'ok' | 'warn' | 'bad' | 'mut';

export function dotColor(theme: ReturnType<typeof useTheme>, dot: Dot): string {
  return dot === 'ok'
    ? theme.colors.ok
    : dot === 'warn'
      ? theme.colors.warn
      : dot === 'bad'
        ? theme.colors.bad
        : theme.colors.mut;
}

/** A row: optional status dot, title over mono meta, an optional action on the right. */
export function Row({
  dot,
  dotLabel,
  kicker = null,
  title,
  body = null,
  meta,
  action,
  first,
  muted = false,
  children,
}: {
  dot?: Dot;
  /** What the dot means, for TalkBack (defaults to the title). */
  dotLabel?: string;
  /** A small mono line above the title (Reach's “Easy · Whombat Link”). */
  kicker?: string | null;
  title: string;
  /** A plain line under the title, before the mono `meta` (VERSION's “What your assistant runs on”). */
  body?: string | null;
  meta?: string | null;
  action?: ReactNode;
  first?: boolean;
  /** Something that can't be used any more (a retired Whombat, AP-696): its title in the muted color. */
  muted?: boolean;
  /** More under the words, in their column (Reach's “What you get”). */
  children?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {dot ? <StatusDot color={dotColor(theme, dot)} label={dotLabel ?? title} /> : null}
      <View style={{ flex: 1, gap: 3 }}>
        {kicker ? (
          <Text size={11.5} mono lh={1.4} color={theme.colors.mut}>
            {kicker}
          </Text>
        ) : null}
        <Text size={15} weight={500} lh={1.35} {...(muted && { color: theme.colors.mut })}>
          {title}
        </Text>
        {body ? (
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {body}
          </Text>
        ) : null}
        {meta ? (
          <Text size={12} mono lh={1.45} color={theme.colors.mut}>
            {meta}
          </Text>
        ) : null}
        {children}
      </View>
      {action}
    </View>
  );
}

/**
 * An icon on a rounded tile: in its tone's colour on a wash of it (ok, warn, bad), or quiet on the chips' surface
 * (`mut`, or no tone). What it shows is said in words next to it, so it is hidden from TalkBack and VoiceOver.
 */
export function IconTile({
  icon: Icon,
  tone = null,
  size = 36,
}: {
  icon: LucideIcon;
  tone?: Dot | null;
  size?: number;
}) {
  const theme = useTheme();
  const color = tone && tone !== 'mut' ? dotColor(theme, tone) : theme.colors.ink2;
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tone && tone !== 'mut' ? tint(color, 0.14) : theme.colors.sf2,
      }}
    >
      <Icon size={Math.round(size * 0.5)} color={color} strokeWidth={1.8} />
    </View>
  );
}

/**
 * A row that opens a screen (This Whombat's AT A GLANCE, this-whombat-sections-android.md AP-1244): a `Row`'s look with
 * a chevron at the end, the whole 56dp row one button read as `label` (its title and line; the dot is in the words).
 * With `icon`, an icon tile in the dot's tone takes the dot's place.
 */
export function LinkRow({
  dot,
  icon,
  title,
  body = null,
  meta,
  label,
  first,
  onPress,
}: {
  dot?: Dot | null;
  icon?: LucideIcon;
  title: string;
  /** A plain line under the title, before the mono `meta`, as a `Row` has it. */
  body?: string | null;
  meta?: string | null;
  label: string;
  first?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      feedback="wash"
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {icon ? (
        <IconTile icon={icon} tone={dot ?? null} />
      ) : dot ? (
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor(theme, dot) }} />
      ) : null}
      <View style={{ flex: 1, gap: 3 }}>
        <Text size={15} weight={500} lh={1.35}>
          {title}
        </Text>
        {body ? (
          <Text size={13} lh={1.4} color={theme.colors.mut} numberOfLines={2}>
            {body}
          </Text>
        ) : null}
        {meta ? (
          <Text size={12} mono lh={1.45} color={theme.colors.mut}>
            {meta}
          </Text>
        ) : null}
      </View>
      <RowChevron />
    </Touchable>
  );
}
