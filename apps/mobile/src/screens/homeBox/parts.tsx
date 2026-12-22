/**
 * The pieces of Whombat Home's section on the phone (docs/decisions/home.md; Whombat Home's design reference, its phone
 * width): the title with the Home box's state, the four tiles in a card, cards with a head (an icon tile, lit in the
 * chart orange for lights that are on), rows of a device's name, where it comes from in small mono and its value now,
 * and the quiet line at the end. Nothing here switches anything: Home only reads. Words and figures come from the
 * shared views (`@whombat/client/home-box`); colours only from the theme.
 */
import {
  type HomeFactIcon,
  type HomeFigure,
  type HomeHeaderView,
  type HomeTileView,
  type HomeViewOptions,
  homeBoxWords,
  homeSince,
  type PairedBox,
  type RoomGroup,
  type ValueGroup,
} from '@whombat/client/home-box';
import { type ReactNode, useMemo } from 'react';
import { View } from 'react-native';
import { useBurrowBase, useNow } from '../../data/BurrowProvider';
import { homeFill } from '../../data/homeSection';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import {
  Activity,
  Blinds,
  ChevronRight,
  CircleAlert,
  DoorClosed,
  Droplet,
  Fan,
  Funnel,
  Gauge,
  House,
  Lightbulb,
  type LucideIcon,
  Plug,
  ShieldCheck,
  Thermometer,
  Wind,
} from '../../ui/icons';
import { useLargeText } from '../../ui/largeText';
import { PlaceState } from '../../ui/place';
import { Touchable } from '../../ui/Touchable';

/** The sides of the section's pages (the design's 16 at phone width). */
export const HOME_SIDE = 16;

/** The page's title: “Home” on the section, a room's or a device's name on theirs. */
export function HomeTitle({ title, small = false }: { title: string; small?: boolean }) {
  return (
    <Text size={small ? 24 : 28} weight={700} lh={1.15} tracking={-0.02} accessibilityRole="header">
      {title}
    </Text>
  );
}

/**
 * A status mark: the green dot for a Home box connected, amber while it can't be reached, an empty ring for off and
 * while the session is still being set up (`wait`). Decorative.
 */
export function HomeDot({ tone, size = 8 }: { tone: 'ok' | 'warn' | 'off' | 'wait'; size?: number }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor:
          tone === 'ok' ? theme.colors.ok : tone === 'warn' ? theme.colors.warn : 'transparent',
        borderWidth: tone === 'off' || tone === 'wait' ? 1.5 : 0,
        borderColor: theme.colors.mut,
      }}
    />
  );
}

/**
 * The line under a title: plain parts (“Ground floor”, “14 devices”, a maker in mono), then the Home box's state with
 * its dot (“Home box connected · Live”, or “as of 14:20”). Read as one line.
 */
export function HomeSubLine({
  parts = [],
  header,
  showState = false,
}: {
  parts?: readonly { text: string; mono?: boolean }[];
  header: HomeHeaderView;
  /** The section's own line says the state in words; a room's and a device's only “Live” after the dot. */
  showState?: boolean;
}) {
  const theme = useTheme();
  const spoken = [...parts.map((p) => p.text), ...(showState ? [header.state] : []), header.live].join(', ');
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 14,
        rowGap: 4,
        marginTop: 6,
      }}
    >
      {parts.map((p) => (
        <Text key={p.text} size={p.mono ? 13 : 15} mono={p.mono} color={theme.colors.mut}>
          {p.text}
        </Text>
      ))}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
        <HomeDot tone={header.tone} />
        <Text size={15} color={theme.colors.mut}>
          {showState ? header.state : header.live}
        </Text>
      </View>
      {showState ? (
        <Text size={15} color={theme.colors.mut}>
          {header.live}
        </Text>
      ) : null}
    </View>
  );
}

/** A card of the section: the surface, its hairline and the design's 16 radius. */
export function HomeCard({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: 16,
        overflow: 'hidden',
      }}
    >
      {children}
    </View>
  );
}

/** The icon tile at a card's head: `sf2`, or the lit chart orange on its own wash for lights that are on. */
export function HomeIconTile({
  icon: Icon,
  lit = false,
  warn = false,
  size = 36,
}: {
  icon: LucideIcon;
  lit?: boolean;
  /** Something needs a look: the warning's wash and text colour. */
  warn?: boolean;
  size?: number;
}) {
  const theme = useTheme();
  const lightColor = theme.chart.chart2;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size >= 36 ? 10 : 9,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: lit
          ? tint(lightColor, 0.13)
          : warn
            ? tint(theme.colors.warn, 0.09)
            : theme.colors.sf2,
      }}
    >
      <Icon
        size={18}
        color={lit ? lightColor : warn ? theme.colors.warnText : theme.colors.ink2}
        strokeWidth={1.75}
      />
    </View>
  );
}

/** A card's head: its icon tile, title and small line, and what stands at its right (a count, a chip). */
export function HomeCardHead({
  icon,
  lit = false,
  warn = false,
  title,
  sub,
  right,
}: {
  icon?: LucideIcon;
  lit?: boolean;
  warn?: boolean;
  title: string;
  /** The small line under the title; a node when part of it is in mono. */
  sub?: ReactNode;
  right?: ReactNode;
}) {
  const theme = useTheme();
  const large = useLargeText();
  return (
    <View
      style={{
        flexDirection: 'row',
        // With large text a button beside the words would leave them a letter's width: it goes under them.
        flexWrap: large ? 'wrap' : 'nowrap',
        alignItems: 'center',
        gap: 12,
        paddingTop: 14,
        paddingHorizontal: 16,
        paddingBottom: 10,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          flex: 1,
          minWidth: large ? 220 : 0,
        }}
      >
        {icon ? <HomeIconTile icon={icon} lit={lit} warn={warn} /> : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={16.5} weight={700} tracking={-0.01} accessibilityRole="header">
            {title}
          </Text>
          {sub ? (
            <Text size={13} lh={1.4} color={theme.colors.mut} style={{ marginTop: 1 }}>
              {sub}
            </Text>
          ) : null}
        </View>
      </View>
      {right ?? null}
    </View>
  );
}

/**
 * A row in a card: a name over its small line (where it comes from in mono, the room, the compare word), its value at
 * the right in mono with a small line under it. With `onPress` the row opens what it names.
 */
export function HomeRow({
  name,
  nameAfter,
  where,
  whereAfter,
  whereAfterWarn = false,
  note,
  noteWarn = false,
  value,
  valueSub,
  valueSubWarn = false,
  off = false,
  warn = false,
  plainName = false,
  first = false,
  onPress,
  label,
}: {
  name: string;
  /** Quiet after the name (“· Living room”). */
  nameAfter?: string | null;
  /** In small mono under the name (`KNX 1/1/4`). */
  where?: string | null;
  /** After it, in the sans face (“· Matches”). */
  whereAfter?: string | null;
  /** It says the device differs: in the warning's text colour. */
  whereAfterWarn?: boolean;
  /** A small line under the name in the sans face (a room, “Differs from Home Assistant”). */
  note?: string | null;
  noteWarn?: boolean;
  value?: string | null;
  valueSub?: string | null;
  valueSubWarn?: boolean;
  /** A light that is off: its value quiet. */
  off?: boolean;
  /** The value differs from Home Assistant's: in the warning's text colour. */
  warn?: boolean;
  /** The name in the regular weight (a value's row, not a device's). */
  plainName?: boolean;
  first?: boolean;
  onPress?: () => void;
  label?: string;
}) {
  const theme = useTheme();
  const body = (
    <>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text size={14.5} weight={plainName ? 500 : 600} lh={1.35}>
          {name}
          {nameAfter ? (
            <Text size={14.5} weight={400} color={theme.colors.mut}>
              {` · ${nameAfter}`}
            </Text>
          ) : null}
        </Text>
        {where ? (
          <Text size={13} color={theme.colors.mut}>
            <Text size={12} mono color={theme.colors.mut}>
              {where}
            </Text>
            {whereAfter ? (
              <Text size={13} color={whereAfterWarn ? theme.colors.warnText : theme.colors.mut}>
                {` · ${whereAfter}`}
              </Text>
            ) : null}
          </Text>
        ) : null}
        {note ? (
          <Text size={13} lh={1.4} color={noteWarn ? theme.colors.warnText : theme.colors.mut}>
            {note}
          </Text>
        ) : null}
      </View>
      {value ? (
        <View style={{ alignItems: 'flex-end', flexShrink: 1, maxWidth: '55%' }}>
          <Text
            size={14}
            weight={off ? 400 : 500}
            mono
            color={warn ? theme.colors.warnText : off ? theme.colors.mut : theme.colors.ink}
            style={{ textAlign: 'right' }}
          >
            {value}
          </Text>
          {valueSub ? (
            <Text
              size={12}
              color={valueSubWarn ? theme.colors.warnText : theme.colors.mut}
              style={{ marginTop: 2, textAlign: 'right' }}
            >
              {valueSub}
            </Text>
          ) : null}
        </View>
      ) : null}
    </>
  );
  const style = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.colors.line,
  };
  const spoken =
    label ?? [name, nameAfter, where, whereAfter, note, value, valueSub].filter(Boolean).join(', ');
  return onPress ? (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken}
      feedback="wash"
      onPress={onPress}
      style={style}
    >
      {body}
    </Touchable>
  ) : (
    <View accessible accessibilityLabel={spoken} style={style}>
      {body}
    </View>
  );
}

/** A figure as the tiles draw it: the number in mono with its unit small after it, a state word in the sans face. */
function Figure({ figure, after }: { figure: HomeFigure; after?: string }) {
  const theme = useTheme();
  if (figure.word)
    return (
      <Text size={19} weight={600} style={{ marginTop: 5, marginBottom: 2 }}>
        {figure.value}
      </Text>
    );
  return (
    <Text size={19} weight={500} mono tracking={-0.02} style={{ marginTop: 5, marginBottom: 2 }}>
      {figure.value}
      {figure.unit ? (
        <Text size={14} mono color={theme.colors.mut}>
          {figure.unit}
        </Text>
      ) : null}
      {after ? (
        <Text size={14} mono color={theme.colors.mut}>
          {` ${after}`}
        </Text>
      ) : null}
    </Text>
  );
}

/** What a tile says aloud: its label, its figure with its unit, and its small line. */
export function homeTileSpoken(tile: HomeTileView): string {
  const figure = [tile.figure.value, tile.figure.unit, tile.after].filter(Boolean).join(' ');
  return [tile.label, figure, tile.sub].filter(Boolean).join(', ');
}

/**
 * The tiles in one card, two across with hairlines between them; an odd last one across the whole width (Rooms' five).
 * A tile with somewhere to go opens it.
 */
export function HomeTiles({
  tiles,
  icons = {},
  onOpen,
}: {
  tiles: readonly HomeTileView[];
  /** A small icon before a tile's label, by the tile's id (Energy's sun). */
  icons?: Partial<Record<string, LucideIcon>>;
  onOpen?: (tile: HomeTileView) => void;
}) {
  const theme = useTheme();
  const rows: HomeTileView[][] = [];
  for (let i = 0; i < tiles.length; i += 2) rows.push(tiles.slice(i, i + 2));
  return (
    <HomeCard>
      {rows.map((row, r) => (
        <View
          key={row.map((t) => t.id).join('|')}
          style={{ flexDirection: 'row', borderTopWidth: r === 0 ? 0 : 1, borderTopColor: theme.colors.line }}
        >
          {row.map((tile, c) => {
            const TileIcon = icons[tile.id];
            const inner = (
              <>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                  {TileIcon ? <TileIcon size={12} color={theme.colors.mut} strokeWidth={1.75} /> : null}
                  <Text size={12} weight={500} mono uppercase tracking={0.06} color={theme.colors.mut}>
                    {tile.label}
                  </Text>
                </View>
                <Figure figure={tile.figure} after={tile.after} />
                {tile.sub ? (
                  <Text size={12.5} lh={1.45} color={theme.colors.mut}>
                    {tile.sub}
                  </Text>
                ) : null}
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
            return tile.to && onOpen ? (
              <Touchable
                key={tile.id}
                accessibilityRole="button"
                accessibilityLabel={homeTileSpoken(tile)}
                feedback="wash"
                onPress={() => onOpen(tile)}
                style={{ ...style, minHeight: 44 }}
              >
                {inner}
              </Touchable>
            ) : (
              <View key={tile.id} accessible accessibilityLabel={homeTileSpoken(tile)} style={style}>
                {inner}
              </View>
            );
          })}
        </View>
      ))}
    </HomeCard>
  );
}

/** A quiet line with its icon (the eye for shadow mode, the circled i for how gently Home reads): no banner, no colour. */
export function HomeQuietLine({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 4 }}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ marginTop: 1 }}
      >
        <Icon size={18} color={theme.colors.mut} strokeWidth={1.75} />
      </View>
      <Text size={13.5} lh={1.5} color={theme.colors.mut} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** A heading between cards (a floor, Not in a room) with its quiet count. */
export function HomeHeading({ title, count }: { title: string; count?: string | null }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10, marginHorizontal: 2 }}>
      <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
        {title}
      </Text>
      {count ? (
        <Text size={13.5} color={theme.colors.mut}>
          {count}
        </Text>
      ) : null}
    </View>
  );
}

/** A row that opens a list (Not in a room → Devices): an icon tile, its words, a chevron. */
export function HomeLinkRow({
  icon,
  title,
  line,
  onPress,
}: {
  icon: LucideIcon;
  title: string;
  line?: string | null;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <HomeCard>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={[title, line].filter(Boolean).join(', ')}
        feedback="wash"
        onPress={onPress}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: 56,
          paddingVertical: 12,
          paddingHorizontal: 16,
        }}
      >
        <HomeIconTile icon={icon} size={34} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={14.5} weight={600}>
            {title}
          </Text>
          {line ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {line}
            </Text>
          ) : null}
        </View>
        <ChevronRight size={18} color={theme.colors.mut} />
      </Touchable>
    </HomeCard>
  );
}

/**
 * How many lines a button's words may take: short ones keep to one, as Android measures some two words a hair too narrow
 * and would put the second on a line nobody sees. Longer ones may wrap with large text.
 */
export const buttonLines = (label: string): 1 | undefined => (label.length <= 16 ? 1 : undefined);

/** A small button of the section (Home is right, Open, Show more): 44 tall, bordered or quiet in the brand colour. */
export function HomeSmallButton({
  label,
  onPress,
  ghost = false,
  disabled = false,
  accessibilityLabel,
}: {
  label: string;
  onPress?: () => void;
  ghost?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled || !onPress}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={{
        minHeight: 44,
        paddingHorizontal: 14,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: ghost ? 'transparent' : theme.colors.line2,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text
        size={13.5}
        weight={600}
        color={ghost ? theme.colors.brand : theme.colors.ink}
        numberOfLines={buttonLines(label)}
        style={{ textAlign: 'center' }}
      >
        {label}
      </Text>
    </Touchable>
  );
}

/** A room's fact's icon, as the design draws them: the bulb, the blind, the drop, the pulse, the plug, the door. */
export const HOME_FACT_ICONS: Record<HomeFactIcon, LucideIcon> = {
  lights: Lightbulb,
  blinds: Blinds,
  humidity: Droplet,
  someone: Activity,
  power: Plug,
  contact: DoorClosed,
  value: Gauge,
};

/** A room page's group's icon. */
export const HOME_GROUP_ICONS: Record<RoomGroup, LucideIcon> = {
  lights: Lightbulb,
  blinds: Blinds,
  climate: Thermometer,
  sensors: Activity,
  power: Plug,
};

/** The ventilation's value groups' icons. */
export const HOME_VALUE_GROUP_ICONS: Record<ValueGroup, LucideIcon> = {
  air: Wind,
  heat_pump: Fan,
  filters: Funnel,
  alarms: CircleAlert,
  safety: ShieldCheck,
};

/** What the shared views need to say times and figures here: the app's language, its clock and the time zone. */
export function useHomeOptions(): HomeViewOptions {
  const { rawLocale } = useI18n();
  const now = useNow();
  const { timeZone } = useBurrowBase();
  return useMemo(() => ({ locale: rawLocale, now, timeZone }), [rawLocale, now, timeZone]);
}

/** The section once no Home box is paired (it was unpaired while a Home page was open): nothing of Home stays. */
export function HomeNotPaired() {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale).section;
  return <PlaceState kind="empty" icon={House} title={w.notPairedTitle} line={w.notPairedLine} />;
}

/** A read still on its way, or one that failed with its Try again. */
export function HomeReading({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale).section;
  return failed ? (
    <PlaceState kind="failed" icon={House} title={w.loadError} retryLabel={w.retry} onRetry={onRetry} />
  ) : (
    <PlaceState kind="loading" icon={House} title={w.placeName} />
  );
}

/** The quiet line while the Home box can't be reached: since when, and that the values shown are as of then. */
export function HomeUnreachableLine({ box, o }: { box: PairedBox; o: HomeViewOptions }) {
  const scope = useHomeBoxScope();
  // While the session is being set up the connection line says so: not reaching the Home box isn't news yet.
  if (box.link.state === 'connected' || scope?.state.phase === 'connecting') return null;
  const w = homeBoxWords(o.locale).section;
  return (
    <View accessibilityLiveRegion="polite">
      <HomeQuietLine
        icon={CircleAlert}
        text={homeFill(w.unreachableBanner, { when: homeSince(box.link.since, o) })}
      />
    </View>
  );
}
