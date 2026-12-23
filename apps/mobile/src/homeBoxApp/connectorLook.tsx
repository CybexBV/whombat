/**
 * How a connector looks on the phone (docs/design-handoff/home-connect in whombat-home): its logo on a light tile, the
 * top of its page in its maker's colour, the bar with its steps, a row for something Home found, and the quiet pieces
 * around them. Nothing here knows what a connector does; the pages do.
 */
import type { ConnectorChip, ConnectorLogo, ConnectorPage, StoryGet } from '@whombat/client/home-box-app';
import { connectorPageWords, LOGO_PAIR_AT } from '@whombat/client/home-box-app';
import { nativeThemes } from '@whombat/tokens';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useI18n, useMobileT } from '../i18n';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BrandMark } from '../ui/BrandMark';
import { mixColor } from '../ui/HomeMark';
import { ChevronDown, ChevronRight, ChevronUp, type LucideIcon } from '../ui/icons';
import { useLargeText } from '../ui/largeText';
import { Touchable } from '../ui/Touchable';
import { type RowWords, useTextRoom, widestWord } from '../ui/textRoom';
import { CONNECTOR_ICON } from './connectorIcons';

/** What a page, a card on it and a row in that card keep free at their sides, with their borders. */
export const ON_PAGE = 32;
export const IN_CARD = ON_PAGE + 2 + 36;
export const ROW_IN_CARD = IN_CARD + 26;
export const ROW_ON_PAGE = ON_PAGE + 26;

/** A logo's tile is paper in both themes: the blue of Hue, UniFi and Victron disappears on a dark one. */
const PAPER = nativeThemes.light.colors;

/** Decorative: the connector's name is always beside it. A connector for two makers has both their names above each other. */
export function LogoTile({ logo, size = 40 }: { logo: ConnectorLogo; size?: number }) {
  const theme = useTheme();
  const Stand = CONNECTOR_ICON[logo.icon];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.25),
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: PAPER.sf,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {logo.marks.map((mark, i) => (
        <View
          key={mark}
          style={
            logo.marks.length > 1
              ? {
                  position: 'absolute',
                  transform: [{ translateY: size * LOGO_PAIR_AT[i ? 1 : 0] }],
                }
              : undefined
          }
        >
          <BrandMark mark={mark} size={Math.round(size * logo.scale)} color={PAPER.ink} />
        </View>
      ))}
      {logo.marks.length ? null : (
        <Stand size={Math.round(size * 0.5)} color={PAPER.ink} strokeWidth={1.75} />
      )}
    </View>
  );
}

/** How much of the maker's colour is in the wash at the logo's side. */
export const WASH = 0.3;

/** The maker's colour, softly, over the card's own from the logo's side. Home's brown where there is no mark. */
function Wash({ color }: { color: string | null }) {
  const theme = useTheme();
  const from = mixColor(color ?? theme.colors.brand, theme.colors.sf, WASH);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="connector-wash" x1="0" y1="0" x2="1" y2="0.25">
            <Stop offset="0" stopColor={from} />
            <Stop offset="0.78" stopColor={theme.colors.sf} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#connector-wash)" />
      </Svg>
    </View>
  );
}

function Chip({ chip }: { chip: ConnectorChip }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        // Not see-through: its words stay readable on every maker's colour.
        backgroundColor: mixColor(theme.colors.ink, theme.colors.sf, 0.07),
        maxWidth: '100%',
      }}
    >
      <Text size={13} lh={1.25} color={chip.tone === 'new' ? theme.colors.warnText : theme.colors.ink2}>
        {chip.label}
      </Text>
    </View>
  );
}

/**
 * The top of a connector's page. `small` while it is being set up: the logo and the name stay in sight and leave the
 * room to the step and the keyboard.
 */
export function ConnectorHero({
  page,
  small = false,
}: {
  page: Pick<ConnectorPage, 'logo' | 'name' | 'line' | 'chips'>;
  small?: boolean;
}) {
  const theme = useTheme();
  const room = useTextRoom();
  const beside = room.beside({
    inset: IN_CARD,
    lead: 64,
    end: 0,
    gap: 16,
    words: [
      { text: page.name, size: 26 },
      { text: page.line, size: 16 },
    ],
  });
  const large = useLargeText() || !beside;
  return (
    <HomeCard>
      <Wash color={page.logo.color} />
      <View
        style={{
          flexDirection: large && !small ? 'column' : 'row',
          alignItems: large && !small ? 'flex-start' : 'center',
          gap: small ? 12 : 16,
          paddingVertical: small ? 12 : 18,
          paddingHorizontal: small ? 14 : 18,
        }}
      >
        <LogoTile logo={page.logo} size={small ? 40 : 64} />
        <View style={{ flexShrink: 1, flexGrow: large && !small ? 0 : 1, minWidth: 0 }}>
          <Text
            size={small ? 20 : 26}
            weight={700}
            lh={1.12}
            tracking={-0.02}
            accessibilityRole="header"
            testID="connector-name"
          >
            {page.name}
          </Text>
          {small ? null : (
            <>
              <Text size={16} lh={1.4} color={theme.colors.ink2} style={{ marginTop: 5 }}>
                {page.line}
              </Text>
              {page.chips.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                  {page.chips.map((chip) => (
                    <Chip key={chip.key} chip={chip} />
                  ))}
                </View>
              ) : null}
            </>
          )}
        </View>
      </View>
    </HomeCard>
  );
}

/** Between the parts of the bar. */
const GAP = 6;

/** Where the person is: a bar for each step with its name, or the one they are at in a line with large text. */
export function StepBar({ steps, at }: { steps: readonly { label: string }[]; at: number }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const room = useTextRoom();
  // A step's part of the bar has to hold its longest word, such as “wachtwoord”.
  const part = (room.width - IN_CARD - GAP * (steps.length - 1)) / steps.length;
  const widest = Math.max(...steps.map((step, i) => widestWord(`${i + 1}. ${step.label}`, 13)));
  const large = useLargeText() || widest * room.scale > part;
  const here = steps[Math.min(at, steps.length - 1)];
  if (!here) return null;
  const n = Math.min(at + 1, steps.length);
  const said = t('homeConnect.step', { n: String(n), of: String(steps.length), label: here.label });
  return (
    <View
      accessible
      accessibilityLabel={said}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: steps.length, now: Math.min(at, steps.length) }}
      testID="connector-steps"
      style={{ gap: 8 }}
    >
      <View style={{ flexDirection: 'row', gap: GAP }}>
        {steps.map((step, i) => {
          const now = i === at;
          const done = i < at;
          return (
            <View key={step.label} style={{ flex: 1, minWidth: 0, gap: 8 }}>
              <View
                style={{
                  height: 3,
                  borderRadius: 2,
                  backgroundColor: done ? theme.colors.ok : now ? theme.colors.btn : theme.colors.line2,
                }}
              />
              {large ? null : (
                <Text
                  size={13}
                  lh={1.25}
                  weight={now ? 600 : 400}
                  color={now ? theme.colors.ink : done ? theme.colors.ink2 : theme.colors.mut}
                >
                  {`${i + 1}. ${step.label}`}
                </Text>
              )}
            </View>
          );
        })}
      </View>
      {large ? (
        <Text size={13} lh={1.3} weight={600}>
          {said}
        </Text>
      ) : null}
    </View>
  );
}

/** What a card says beside an icon: what to do first, or that Home didn't find it. */
export function InfoNote({
  icon: Icon,
  title,
  children,
  live = false,
}: {
  icon: LucideIcon;
  title?: string | null;
  children: string;
  live?: boolean;
}) {
  const theme = useTheme();
  return (
    <View
      style={{ flexDirection: 'row', gap: 10 }}
      {...(live ? { accessibilityLiveRegion: 'polite' as const } : {})}
    >
      <Icon size={18} color={theme.colors.mut} strokeWidth={1.9} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {title ? (
          <Text size={15} weight={600} lh={1.35}>
            {title}
          </Text>
        ) : null}
        <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
          {children}
        </Text>
      </View>
    </View>
  );
}

/**
 * Words with something after them, such as a button. It goes under them as soon as their longest word has no room
 * beside it, whatever the text size: a phone breaks a word that doesn't fit in the middle.
 */
export function EndRow({
  lead = null,
  leadWidth = 0,
  words,
  end,
  endWidth,
  inset,
  gap = 12,
  indent = 0,
  children,
}: {
  /** Before the words: a logo or an icon, `leadWidth` wide. */
  lead?: ReactNode;
  leadWidth?: number;
  /** What `children` say, to measure. */
  words: readonly RowWords[];
  end: ReactNode;
  endWidth: number;
  /** What is free at both sides of the row together (`ROW_IN_CARD`). */
  inset: number;
  gap?: number;
  /** How far in it starts under them: where the words do, past an icon or a tick. */
  indent?: number;
  children: ReactNode;
}) {
  const room = useTextRoom();
  const before = leadWidth ? leadWidth + gap : 0;
  const beside = !end || room.beside({ inset, lead: before, end: endWidth, gap, words });
  return (
    <View
      testID={beside ? 'row-beside' : 'row-under'}
      style={{
        flexDirection: beside ? 'row' : 'column',
        alignItems: beside ? 'center' : 'stretch',
        gap,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap,
          ...(beside && { flex: 1, minWidth: 0 }),
        }}
      >
        {lead}
        <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
      </View>
      {beside || !end ? end : <View style={{ alignItems: 'flex-start', paddingLeft: indent }}>{end}</View>}
    </View>
  );
}

/** One thing to go on with: its logo, name and what tells it apart, and its own button. */
export function ConnectorRow({
  logo,
  name,
  detail,
  note,
  tone = 'plain',
  open,
  inset = ROW_IN_CARD,
  children,
  button,
}: {
  logo: ConnectorLogo;
  name: string;
  detail?: string | null;
  note?: string | null;
  tone?: 'plain' | 'ok' | 'warn';
  /** What the row itself opens: the one device it is. */
  open?: { label: string; run: () => void } | null;
  inset?: number;
  /** Under it: the devices of a connection. */
  children?: ReactNode;
  /** Its button, and the words on it. */
  button?: { label: string; draw: ReactNode } | null;
}) {
  const theme = useTheme();
  const room = useTextRoom();
  const color =
    tone === 'warn' ? theme.colors.warnText : tone === 'ok' ? theme.colors.okText : theme.colors.ink2;
  const words = (
    <View style={{ gap: 2 }}>
      <Text size={15} weight={600} lh={1.3}>
        {name}
      </Text>
      {detail ? (
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {detail}
        </Text>
      ) : null}
      {note ? (
        <Text size={13.5} lh={1.4} color={color}>
          {note}
        </Text>
      ) : null}
    </View>
  );
  const chevron = open ? 17 + 12 : 0;
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: theme.colors.line2,
        borderRadius: 12,
        backgroundColor: theme.colors.sel,
        overflow: 'hidden',
      }}
    >
      <View style={{ padding: 12 }}>
        <EndRow
          inset={inset}
          lead={open ? null : <LogoTile logo={logo} />}
          // A row that opens something holds its own logo and chevron.
          leadWidth={open ? 0 : 40}
          words={[
            { text: name, size: 15 },
            { text: detail, size: 13.5 },
            { text: note, size: 13.5 },
          ]}
          end={button?.draw ?? null}
          endWidth={button ? room.button(button.label) + (open ? 40 + 12 + chevron : 0) : 0}
        >
          {open ? (
            <Touchable
              accessibilityRole="button"
              accessibilityLabel={open.label}
              accessibilityHint={[detail, note].filter(Boolean).join(', ')}
              feedback="fade"
              ringRadius={12}
              onPress={open.run}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
            >
              <LogoTile logo={logo} />
              <View style={{ flex: 1, minWidth: 0 }}>{words}</View>
              <ChevronRight size={17} color={theme.colors.mut} />
            </Touchable>
          ) : (
            words
          )}
        </EndRow>
      </View>
      {children}
    </View>
  );
}

/** A button without a frame, for what isn't the next step: a whole line of 44 to press. */
export function QuietButton({
  icon: Icon,
  label,
  accessibilityLabel = label,
  onPress,
  disabled = false,
  busy = false,
  hint,
  expanded,
  testID,
}: {
  icon?: LucideIcon;
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  hint?: string;
  expanded?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={hint}
      accessibilityState={{ disabled, busy, ...(expanded !== undefined && { expanded }) }}
      disabled={disabled}
      feedback="fade"
      ringRadius={8}
      onPress={onPress}
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        alignSelf: 'flex-start',
        gap: 8,
        minHeight: 44,
        maxWidth: '100%',
        opacity: disabled ? 0.6 : 1,
      }}
    >
      {Icon ? <Icon size={16} color={theme.colors.mut} strokeWidth={1.9} /> : null}
      <Text size={14.5} lh={1.35} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </Touchable>
  );
}

/** A fold inside a card: a line of 44 with its chevron. */
export function QuietFold({
  title,
  icon: Icon,
  children,
  open: startOpen = false,
  inset = 0,
  testID,
}: {
  title: string;
  icon?: LucideIcon;
  children: ReactNode;
  open?: boolean;
  inset?: number;
  testID?: string;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(startOpen);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View testID={testID}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: open }}
        feedback="wash"
        ringRadius={8}
        onPress={() => setOpen(!open)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          minHeight: 46,
          paddingHorizontal: inset,
        }}
      >
        {Icon ? <Icon size={16} color={theme.colors.mut} strokeWidth={1.9} /> : null}
        <Text size={14.5} lh={1.35} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
          {title}
        </Text>
        <Chevron size={16} color={theme.colors.mut} />
      </Touchable>
      {open ? <View style={{ paddingHorizontal: inset, paddingBottom: 12, gap: 12 }}>{children}</View> : null}
    </View>
  );
}

/** An icon on its own quiet tile, before something the person gets or can do. */
export function StoryTile({ icon }: { icon: StoryGet['icon'] }) {
  const theme = useTheme();
  const Icon = CONNECTOR_ICON[icon];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 36,
        height: 36,
        borderRadius: 10,
        backgroundColor: theme.colors.sel,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon size={18} color={theme.colors.brand} strokeWidth={1.9} />
    </View>
  );
}

function Get({ get }: { get: StoryGet }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = connectorPageWords(rawLocale).example;
  const line = (word: string, text: string) => (
    <View
      style={{
        backgroundColor: theme.colors.sel,
        borderRadius: 8,
        paddingVertical: 6,
        paddingHorizontal: 9,
        alignSelf: 'flex-start',
        maxWidth: '100%',
      }}
    >
      <Text size={13.5} lh={1.35} color={theme.colors.ink2}>
        <Text size={13.5} weight={500} color={theme.colors.mut}>{`${word} `}</Text>
        {text}
      </Text>
    </View>
  );
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <StoryTile icon={get.icon} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15} weight={600} lh={1.35}>
          {get.title}
        </Text>
        {get.text ? (
          <Text size={14} lh={1.45} color={theme.colors.mut}>
            {get.text}
          </Text>
        ) : null}
        {get.example ? (
          <View style={{ gap: 5, marginTop: 5 }}>
            {line(w.when, get.example.when)}
            {line(w.does, get.example.does)}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** What the person gets, what to know before they start, and the technical facts, folded. */
export function ConnectorGets({ page }: { page: Pick<ConnectorPage, 'gets' | 'know' | 'technical'> }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = connectorPageWords(rawLocale).title;
  return (
    <HomeCard>
      <View style={{ padding: 18, paddingBottom: page.technical.length ? 6 : 18, gap: 14 }}>
        <Text size={18} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
          {w.gets}
        </Text>
        {page.gets.map((get) => (
          <Get key={get.title} get={get} />
        ))}
        {page.know.length ? (
          <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 14, gap: 8 }}>
            <Text size={15} weight={600} accessibilityRole="header">
              {w.know}
            </Text>
            {page.know.map((line) => (
              <Text key={line} size={14} lh={1.45} color={theme.colors.ink2}>
                {line}
              </Text>
            ))}
          </View>
        ) : null}
        {page.technical.length ? (
          <QuietFold title={w.details} testID="connector-technical">
            {page.technical.map(([label, value]) => (
              <View key={label} style={{ gap: 1 }}>
                <Text size={13} color={theme.colors.mut}>
                  {label}
                </Text>
                <Text size={14} lh={1.45} color={theme.colors.ink2}>
                  {value}
                </Text>
              </View>
            ))}
          </QuietFold>
        ) : null}
      </View>
    </HomeCard>
  );
}
