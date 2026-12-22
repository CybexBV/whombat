/**
 * Home's default dashboard on the phone, in the approved Pulse Luminous look: the lights hero (the house at dusk, lit by
 * how many lights are on, with the rooms they are on in and a confirmed Turn all off), then the rooms by floor as tiles
 * or a list, each group folding away, with Find a room. A tile opens its room; its bulb switches the room's one lamp, or
 * opens the room's own controls where there are more, never guessing which lamp to switch. Everything drawn here comes from the overview the page already reads (one read
 * for the whole home, none per room).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type DashLightSummary,
  type DashRoomCardView,
  type DashRoomGroup,
  type DashRoomIcon,
  dashRoomIcon,
  dashRoomLamp,
  dashRoomReadings,
  homeDashboardWords,
  lightsOffErrorText,
  lightsOffText,
} from '@whombat/client/home-box-app';
import {
  type DashAct,
  type DashPress,
  lightsWhereKey,
  useHomeLightsOff,
} from '@whombat/client/home-box-app/react';
import { homeDusk as DUSK, homeLights, type NativeTheme, roomTones as TONES } from '@whombat/tokens';
import { Image as PictureView } from 'expo-image';
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, type LayoutChangeEvent, useWindowDimensions, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { Text } from '../../../theme/Text';
import { TextInput } from '../../../theme/TextInput';
import { useTheme } from '../../../theme/theme';
import { textMetrics } from '../../../theme/type';
import {
  Armchair,
  Bath,
  BedDouble,
  ChevronDown,
  ChevronRight,
  CookingPot,
  DoorOpen,
  Droplet,
  Dumbbell,
  Film,
  Gamepad2,
  Grid2x2,
  Lightbulb,
  List,
  type LucideIcon,
  Monitor,
  Moon,
  Power,
  Search,
  Sofa,
  Warehouse,
  WashingMachine,
  WavesLadder,
  X,
} from '../../../ui/icons';
import { Sheet, SheetScrollView } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';
import { useHomeQuickHere } from '../QuickAccess';

/* Colours ------------------------------------------------------------------------------------------------------ */

const ROOM_GLYPHS: Record<DashRoomIcon, { icon: LucideIcon; tone: keyof typeof TONES }> = {
  kitchen: { icon: CookingPot, tone: 'wheat' },
  living: { icon: Sofa, tone: 'sage' },
  entry: { icon: DoorOpen, tone: 'peach' },
  laundry: { icon: WashingMachine, tone: 'sky' },
  pool: { icon: WavesLadder, tone: 'sky' },
  cinema: { icon: Film, tone: 'pink' },
  gym: { icon: Dumbbell, tone: 'sage' },
  bedroom: { icon: BedDouble, tone: 'lilac' },
  bathroom: { icon: Bath, tone: 'sky' },
  play: { icon: Gamepad2, tone: 'sage' },
  office: { icon: Monitor, tone: 'peach' },
  outside: { icon: Warehouse, tone: 'sage' },
  other: { icon: Armchair, tone: 'lilac' },
};

/** `a` mixed into `b` by `t` (0–1), both `#rrggbb`; anything else stays `b`. */
function mix(a: string, b: string, t: number): string {
  const rgb = (hex: string) =>
    /^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) : null;
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return b;
  return `#${x
    .map((v, i) =>
      Math.round(v * t + (y[i] ?? 0) * (1 - t))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** The design's lit amber and the surfaces made from it, for the theme shown. */
export function luminousColors(theme: NativeTheme) {
  const { ink, sf } = theme.colors;
  const { light: lit, lightInk: litInk } = homeLights[theme.dark ? 'dark' : 'light'];
  return {
    lit,
    /** The glyph on a lit bulb. */
    litInk,
    /** A lit room's card and its edge. */
    litCard: mix(lit, sf, 0.06),
    litEdge: mix(lit, sf, 0.36),
    /** The unlit bulb's well and the chosen layout's button. */
    inset: mix(ink, sf, 0.05),
    raised: mix(ink, sf, 0.08),
    glyph: (icon: DashRoomIcon) => mix(TONES[ROOM_GLYPHS[icon].tone], ink, theme.dark ? 0.92 : 0.57),
  };
}

/* Small parts -------------------------------------------------------------------------------------------------- */

/** The lit bulb of the design: a soft filled glass with its rays. */
export function GlowBulb({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      <Path
        d="M8.8 15.6c0-2.6-2.2-2.8-2.2-6.2a5.4 5.4 0 1 1 10.8 0c0 3.4-2.2 3.6-2.2 6.2Z"
        fill={color}
        fillOpacity={0.23}
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M9.6 18.7h4.8M11 21.5h2M2 9h1.4M20.6 9H22M4 2.4l1.2 1.2m13.6 0L20 2.4M3.3 15.2l1.2-.8m15 0 1.2.8"
        fill="none"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** A room's glyph in its tone. Only a picture: the name never decides what a tap does. */
function RoomGlyph({ name, size }: { name: string; size: number }) {
  const theme = useTheme();
  const kind = dashRoomIcon(name);
  const Icon = ROOM_GLYPHS[kind].icon;
  return <Icon size={size} color={luminousColors(theme).glyph(kind)} strokeWidth={1.7} />;
}

/** `21.4 °C` as its number and its unit, the unit drawn smaller. */
function Temperature({ text, size, quiet = false }: { text: string; size: number; quiet?: boolean }) {
  const theme = useTheme();
  const m = /^(.*?)\s?(°[CF])$/.exec(text);
  const unitSize = Math.max(12, Math.round(size * 0.76));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 1 }}>
      <Text size={size} mono tracking={-0.05} color={quiet ? theme.colors.mut : theme.colors.ink}>
        {m ? m[1] : text}
      </Text>
      {m ? (
        <Text size={unitSize} mono color={quiet ? theme.colors.mut : theme.colors.ink2}>
          {m[2]}
        </Text>
      ) : null}
    </View>
  );
}

/* The lights hero ---------------------------------------------------------------------------------------------- */

export const PHONE_ART = [
  require('@whombat/brand/assets/home/phone-0.webp'),
  require('@whombat/brand/assets/home/phone-1.webp'),
  require('@whombat/brand/assets/home/phone-2.webp'),
] as const;
export const WIDE_ART = [
  require('@whombat/brand/assets/home/dusk-0.webp'),
  require('@whombat/brand/assets/home/dusk-1.webp'),
  require('@whombat/brand/assets/home/dusk-2.webp'),
] as const;

/** Wider than this the hero draws the wide artwork at its height, its left fading into the sky. */
const WIDE_HERO = 600;

/** The hero's Turn all off: what it says, and whether it may be pressed now. */
export interface HeroOff {
  spoken: string;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}

/**
 * The house at dusk with its windows lit as lights are on (none, one, more), how many are on and where, and Turn all
 * off while any is. Under it, how the last Turn all off went.
 */
export function LightsHero({
  summary,
  o,
  onHeadline,
  onRoom,
  off,
  note,
}: {
  summary: DashLightSummary;
  o: HomeViewOptions;
  /** Where the headline leads (the lights); none draws it as words. */
  onHeadline: (() => void) | null;
  /** Opens a room named in the line. */
  onRoom: ((room: string) => void) | null;
  off: HeroOff | null;
  note?: { text: string; warn: boolean } | null;
}) {
  const theme = useTheme();
  const w = homeDashboardWords(o.locale);
  const [width, setWidth] = useState(0);
  const wide = width > WIDE_HERO;
  const lit = Math.min(summary.on, 2);
  const headline = (
    <>
      {summary.on > 0 ? (
        <GlowBulb size={24} color={DUSK.glow} />
      ) : (
        <Moon size={22} color={DUSK.night} strokeWidth={1.7} />
      )}
      <Text size={22} weight={700} tracking={-0.03} color={DUSK.ink} accessibilityRole="header">
        {summary.title}
      </Text>
      {onHeadline ? <ChevronRight size={16} color={DUSK.chevron} strokeWidth={2} /> : null}
    </>
  );
  const headStyle = { flexDirection: 'row', alignItems: 'center', gap: 7, alignSelf: 'flex-start' } as const;
  return (
    <View style={{ gap: 8 }}>
      <View
        testID="dash-lights-hero"
        onLayout={(e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width))}
        style={{
          minHeight: 144,
          borderRadius: 17,
          borderWidth: 1,
          borderColor: DUSK.edge,
          backgroundColor: DUSK.sky,
          overflow: 'hidden',
          justifyContent: 'center',
        }}
      >
        <View
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
        >
          {wide ? (
            <PictureView
              source={WIDE_ART[lit]}
              contentFit="cover"
              transition={0}
              style={{ position: 'absolute', top: 0, bottom: 0, right: 0, aspectRatio: 1504 / 320 }}
            />
          ) : (
            <PictureView
              source={PHONE_ART[lit]}
              contentFit="cover"
              contentPosition="right"
              transition={0}
              style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
            />
          )}
        </View>
        <View style={{ paddingVertical: 20, paddingHorizontal: 17 }}>
          <View style={{ maxWidth: wide ? '52%' : '65%' }}>
            {onHeadline ? (
              <Touchable
                accessibilityRole="link"
                accessibilityLabel={summary.title}
                feedback="fade"
                ringRadius={8}
                hitSlop={{ top: 8, bottom: 8 }}
                onPress={onHeadline}
                style={headStyle}
              >
                {headline}
              </Touchable>
            ) : (
              <View style={headStyle}>{headline}</View>
            )}
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                columnGap: 4,
                marginTop: 6,
                marginBottom: off ? 16 : 0,
              }}
            >
              {summary.rooms.map((r, i) => (
                <Fragment key={r.room}>
                  {i > 0 ? (
                    <Text size={13} color={DUSK.sub}>
                      ·
                    </Text>
                  ) : null}
                  {onRoom ? (
                    <Touchable
                      accessibilityRole="link"
                      accessibilityLabel={r.name}
                      feedback="fade"
                      ringRadius={6}
                      hitSlop={{ top: 12, bottom: 12 }}
                      onPress={() => onRoom(r.room)}
                    >
                      <Text size={13} lh={1.35} color={DUSK.sub}>
                        {r.name}
                      </Text>
                    </Touchable>
                  ) : (
                    <Text size={13} lh={1.35} color={DUSK.sub}>
                      {r.name}
                    </Text>
                  )}
                </Fragment>
              ))}
              {summary.suffix ? (
                <Text size={13} lh={1.35} weight={summary.rooms.length ? 600 : 400} color={DUSK.sub}>
                  {summary.suffix}
                </Text>
              ) : null}
            </View>
          </View>
          {/* Beside the words' own width: with the largest text “Alles uitzetten” needs more of the card than they do. */}
          {off ? (
            <Touchable
              accessibilityRole="button"
              accessibilityLabel={off.spoken}
              accessibilityState={{ busy: off.busy, disabled: off.disabled }}
              disabled={off.disabled}
              feedback="fade"
              ringRadius={10}
              hitSlop={hitSlopFor(36)}
              onPress={off.onPress}
              style={{
                alignSelf: 'flex-start',
                minHeight: 36,
                paddingHorizontal: 11,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: DUSK.offEdge,
                backgroundColor: DUSK.offFill,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 7,
                opacity: off.disabled && !off.busy ? 0.55 : 1,
              }}
              testID="dash-lights-hero-off"
            >
              <Power size={16} color={DUSK.offInk} strokeWidth={1.9} />
              <Text size={13} weight={600} color={DUSK.offInk} numberOfLines={1} style={{ flexShrink: 1 }}>
                {w.overview.turnOff}
              </Text>
            </Touchable>
          ) : null}
        </View>
      </View>
      {note ? (
        <Text
          size={13}
          lh={1.4}
          color={note.warn ? theme.colors.warnText : theme.colors.ink2}
          accessibilityLiveRegion="polite"
          style={{ marginHorizontal: 2 }}
        >
          {note.text}
        </Text>
      ) : null}
    </View>
  );
}

const DONE_MS = 6000;

/**
 * Turn all off for the whole home through Home's own lights-off call (2.8 and later), asked first with how many are
 * on. Null where Home can't take it or nothing may change now (paused, away, only a cached read).
 */
export function useWholeHomeOff(
  on: number,
  allowed: boolean,
  o: HomeViewOptions,
): { off: HeroOff | null; note: { text: string; warn: boolean } | null } {
  const app = useHomeQuickHere();
  const { last, run, clear } = useHomeLightsOff(app);
  const w = homeDashboardWords(o.locale);
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const mine = last?.key === lightsWhereKey({ home: true }) ? last : null;
  const fine = mine?.state === 'done' && mine.output.failed.length === 0;
  useEffect(() => {
    if (!fine) return;
    const timer = setTimeout(() => clearRef.current(), DONE_MS);
    return () => clearTimeout(timer);
  }, [fine]);
  const busy = mine?.state === 'sending';
  const note =
    mine?.state === 'done'
      ? { text: lightsOffText(mine.output, o.locale), warn: mine.output.failed.length > 0 }
      : mine?.state === 'failed'
        ? { text: lightsOffErrorText(mine.error, o.locale), warn: true }
        : null;
  if (!app || (on <= 0 && !busy)) return { off: null, note };
  return {
    off: {
      spoken: [w.chips.allOff, w.rooms.lightsOn(on, { count: on })].join('. '),
      busy,
      disabled: busy || !allowed,
      onPress: () =>
        Alert.alert(w.lightsOff.title(on, { count: on }), w.lightsOff.home, [
          { text: w.lightsOff.no, style: 'cancel' },
          { text: w.lightsOff.yes, onPress: () => void run({ home: true }) },
        ]),
    },
    note,
  };
}

/* Rooms -------------------------------------------------------------------------------------------------------- */

type Layout = 'grid' | 'list';

/** The person's grid or list, the same on every Home page while the app runs; null until they pick one. */
let chosenLayout: Layout | null = null;
const layoutListeners = new Set<() => void>();
function useRoomLayout(fallback: Layout): [Layout, (next: Layout) => void] {
  const chosen = useSyncExternalStore(
    (listener) => {
      layoutListeners.add(listener);
      return () => layoutListeners.delete(listener);
    },
    () => chosenLayout,
  );
  const set = (next: Layout) => {
    chosenLayout = next;
    for (const listener of layoutListeners) listener();
  };
  return [chosen ?? fallback, set];
}

/** What a room's tile and row do. */
export interface RoomActions {
  /** Starts reading a linked dashboard page as the finger lands. */
  prefetch?: (page: string) => void;
  /** Opens the room (its dashboard page, else its room screen). */
  open: (room: DashRoomCardView) => void;
  /** The bulb: the room's own light controls. */
  lights: (room: DashRoomCardView) => void;
  /** The page's own taps, for the bulb of a room with one lamp; absent while nothing may be switched here. */
  taps?: { act: (key: string, what: DashAct, room: string) => void; press: DashPress | null };
}

/** Groups of rooms (a floor each), with Find a room and grid or list at the top right of the first. */
export function RoomGroups({
  groups,
  findIn = groups,
  o,
  actions,
  tools = true,
}: {
  groups: readonly DashRoomGroup[];
  findIn?: readonly DashRoomGroup[];
  o: HomeViewOptions;
  actions: RoomActions;
  tools?: boolean;
}) {
  const w = homeDashboardWords(o.locale);
  const [layout, setLayout] = useRoomLayout(groups[0]?.style === 'rows' ? 'list' : 'grid');
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [finding, setFinding] = useState(false);
  const shown = groups.filter((g) => g.rooms.length > 0);
  if (shown.length === 0) return null;
  const fold = (key: string) =>
    setFolded((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <View style={{ gap: 16 }}>
      {shown.map((g, i) => (
        <RoomGroupView
          key={g.key}
          group={g}
          open={!folded.has(g.key)}
          onFold={() => fold(g.key)}
          layout={layout}
          actions={actions}
          o={o}
          tools={
            i === 0 && tools ? (
              <RoomTools
                layout={layout}
                onLayout={setLayout}
                onFind={() => setFinding(true)}
                labels={{ find: w.overview.find, grid: w.overview.grid, list: w.overview.list }}
              />
            ) : null
          }
        />
      ))}
      {tools ? (
        <FindRoom
          visible={finding}
          onClose={() => setFinding(false)}
          groups={findIn.filter((g) => g.rooms.length > 0)}
          o={o}
          prefetch={actions.prefetch}
          onOpen={(r) => {
            setFinding(false);
            actions.open(r);
          }}
        />
      ) : null}
    </View>
  );
}

function RoomGroupView({
  group,
  open,
  onFold,
  layout,
  actions,
  o,
  tools,
}: {
  group: DashRoomGroup;
  open: boolean;
  onFold: () => void;
  layout: Layout;
  actions: RoomActions;
  o: HomeViewOptions;
  tools: ReactNode;
}) {
  const theme = useTheme();
  const c = luminousColors(theme);
  const w = homeDashboardWords(o.locale);
  const lit = group.rooms.reduce((n, r) => n + (r.lightsOn ?? 0), 0);
  return (
    <View
      style={
        open ? undefined : { borderBottomWidth: 1, borderBottomColor: theme.colors.line, paddingBottom: 2 }
      }
    >
      {/* A long name, or large text, puts the tools on a line of their own instead of cutting the name. */}
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          minHeight: 44,
          marginBottom: open ? 8 : 0,
        }}
      >
        {group.title || group.rooms.length ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={`${group.title ?? w.overview.rooms}, ${group.count}`}
            accessibilityState={{ expanded: open }}
            feedback="fade"
            ringRadius={8}
            onPress={onFold}
            style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}
          >
            <Text size={19} weight={700} tracking={-0.025} numberOfLines={1} style={{ flexShrink: 1 }}>
              {group.title ?? w.overview.rooms}
            </Text>
            <Text size={13} color={open ? theme.colors.mut : theme.colors.ink2} style={{ marginTop: 3 }}>
              {group.count}
            </Text>
            <View style={{ marginTop: 3, transform: [{ rotate: open ? '0deg' : '-90deg' }] }}>
              <ChevronDown size={16} color={theme.colors.mut} />
            </View>
          </Touchable>
        ) : null}
        {lit > 0 && !tools ? (
          <View
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 13, marginTop: 3 }}
            testID={`dash-group-lit-${group.key}`}
          >
            <GlowBulb size={16} color={c.lit} />
            <Text size={13} weight={500} color={c.lit}>
              {w.rooms.lightsOn(lit, { count: lit })}
            </Text>
          </View>
        ) : null}
        {tools ? <View style={{ marginLeft: 'auto' }}>{tools}</View> : null}
      </View>
      {open ? (
        layout === 'grid' ? (
          <RoomGrid rooms={group.rooms} actions={actions} o={o} />
        ) : (
          <RoomList rooms={group.rooms} actions={actions} o={o} />
        )
      ) : null}
    </View>
  );
}

/** Find a room, then grid or list as a pair of buttons. */
function RoomTools({
  layout,
  onLayout,
  onFind,
  labels,
}: {
  layout: Layout;
  onLayout: (next: Layout) => void;
  onFind: () => void;
  labels: { find: string; grid: string; list: string };
}) {
  const theme = useTheme();
  const c = luminousColors(theme);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={labels.find}
        feedback="wash"
        ringRadius={10}
        onPress={onFind}
        style={{ width: 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }}
        testID="dash-find-room"
      >
        <Search size={19} color={theme.colors.ink2} strokeWidth={1.8} />
      </Touchable>
      <View
        accessibilityRole="radiogroup"
        style={{
          flexDirection: 'row',
          gap: 2,
          padding: 3,
          borderRadius: 11,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
        }}
      >
        {(['grid', 'list'] as const).map((kind) => {
          const on = layout === kind;
          const Icon = kind === 'grid' ? Grid2x2 : List;
          return (
            <Touchable
              key={kind}
              accessibilityRole="radio"
              accessibilityLabel={labels[kind]}
              accessibilityState={{ selected: on, checked: on }}
              feedback="none"
              ringRadius={7}
              // 44 to touch with the pair's own edge: up and down, and each on its own side.
              hitSlop={{ top: 4, bottom: 4, [kind === 'grid' ? 'left' : 'right']: 4 }}
              onPress={() => onLayout(kind)}
              style={{
                width: 40,
                height: 36,
                borderRadius: 7,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: on ? c.raised : 'transparent',
              }}
              testID={`dash-rooms-${kind}`}
            >
              <Icon size={16} color={on ? theme.colors.ink : theme.colors.mut} strokeWidth={1.8} />
            </Touchable>
          );
        })}
      </View>
    </View>
  );
}

/** How many tiles go across: two on a phone, more on a tablet. */
function useColumns(): number {
  const { width } = useWindowDimensions();
  return width >= 1000 ? 4 : width >= 700 ? 3 : 2;
}

function RoomGrid({
  rooms,
  actions,
  o,
}: {
  rooms: readonly DashRoomCardView[];
  actions: RoomActions;
  o: HomeViewOptions;
}) {
  const columns = useColumns();
  const rows: DashRoomCardView[][] = [];
  for (let i = 0; i < rooms.length; i += columns) rows.push(rooms.slice(i, i + columns));
  return (
    <View style={{ gap: 10 }}>
      {rows.map((row) => (
        <View key={row.map((r) => r.room).join(' ')} style={{ flexDirection: 'row', gap: 10 }}>
          {row.map((r) => (
            <RoomTile key={r.room} room={r} actions={actions} o={o} />
          ))}
          {['second', 'third', 'fourth'].slice(0, columns - row.length).map((slot) => (
            <View key={slot} style={{ flex: 1 }} />
          ))}
        </View>
      ))}
    </View>
  );
}

function RoomTile({
  room: r,
  actions,
  o,
}: {
  room: DashRoomCardView;
  actions: RoomActions;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const c = luminousColors(theme);
  const lit = (r.lightsOn ?? 0) > 0;
  const { blinds, humidity, other } = dashRoomReadings(r, o);
  return (
    <View
      testID={`dash-room-${r.room}`}
      style={{
        flex: 1,
        minWidth: 0,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: lit ? c.litEdge : theme.colors.line,
        backgroundColor: lit ? c.litCard : theme.colors.sf,
      }}
    >
      <Touchable
        accessibilityRole="link"
        accessibilityLabel={r.spoken}
        feedback="wash"
        ringRadius={14}
        onPressIn={() => r.page && actions.prefetch?.(r.page)}
        onPress={() => actions.open(r)}
        style={{ flex: 1, minHeight: 112, padding: 13, gap: 9, borderRadius: 13 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 28, paddingRight: 34 }}>
          <RoomGlyph name={r.name} size={22} />
          {blinds ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, flexShrink: 1 }}>
              <Text size={12} color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
                {blinds.text}
              </Text>
            </View>
          ) : null}
        </View>
        <Text size={16} weight={600} lh={1.2} tracking={-0.018} numberOfLines={2}>
          {r.name}
        </Text>
        <View
          style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 'auto' }}
        >
          {r.temperature ? <Temperature text={r.temperature} size={17} /> : null}
          {humidity ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
              <Droplet size={14} color={theme.colors.mut} strokeWidth={1.85} />
              <Text size={13} color={theme.colors.mut}>
                {humidity.text}
              </Text>
            </View>
          ) : null}
          {!r.temperature && !other && !humidity && !blinds ? (
            <Text size={13} color={theme.colors.mut}>
              {homeDashboardWords(o.locale).overview.view}
            </Text>
          ) : null}
          {other ? (
            <Text
              size={13}
              color={other.tone === 'warn' ? theme.colors.warnText : theme.colors.mut}
              numberOfLines={1}
              style={{ flexShrink: 1 }}
            >
              {other.text}
            </Text>
          ) : null}
        </View>
      </Touchable>
      {r.lightsOn !== null ? (
        <View style={{ position: 'absolute', top: 5, right: 3 }}>
          <RoomBulb room={r} actions={actions} o={o} />
        </View>
      ) : null}
    </View>
  );
}

function RoomList({
  rooms,
  actions,
  o,
}: {
  rooms: readonly DashRoomCardView[];
  actions: RoomActions;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const c = luminousColors(theme);
  return (
    <View
      style={{
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      {rooms.map((r, i) => {
        const lit = (r.lightsOn ?? 0) > 0;
        const { blinds, humidity, other } = dashRoomReadings(r, o);
        return (
          <View
            key={r.room}
            testID={`dash-room-${r.room}`}
            style={{
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
              backgroundColor: lit ? c.litCard : 'transparent',
              justifyContent: 'center',
            }}
          >
            <Touchable
              accessibilityRole="link"
              accessibilityLabel={r.spoken}
              feedback="wash"
              onPressIn={() => r.page && actions.prefetch?.(r.page)}
              onPress={() => actions.open(r)}
              style={{ minHeight: 60, paddingVertical: 12, paddingLeft: 14, paddingRight: 54, gap: 5 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
                <RoomGlyph name={r.name} size={20} />
                <Text size={15.5} weight={600} numberOfLines={1} style={{ flexShrink: 1 }}>
                  {r.name}
                </Text>
              </View>
              {r.temperature || humidity || blinds || other ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 31 }}>
                  {r.temperature ? <Temperature text={r.temperature} size={13} quiet /> : null}
                  {humidity ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                      <Droplet size={13} color={theme.colors.mut} strokeWidth={1.85} />
                      <Text size={13} color={theme.colors.mut}>
                        {humidity.text}
                      </Text>
                    </View>
                  ) : null}
                  {blinds ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                      <Text size={13} color={theme.colors.mut}>
                        {blinds.text}
                      </Text>
                    </View>
                  ) : null}
                  {other ? (
                    <Text size={13} color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
                      {other.text}
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </Touchable>
            {r.lightsOn !== null ? (
              <View style={{ position: 'absolute', right: 7 }}>
                <RoomBulb room={r} actions={actions} o={o} />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** A room's bulb: lit while any of its lights is on. The switch of a room's one lamp, else the way to its lights. */
function RoomBulb({
  room: r,
  actions,
  o,
}: {
  room: DashRoomCardView;
  actions: RoomActions;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const c = luminousColors(theme);
  const w = homeDashboardWords(o.locale);
  const on = r.lightsOn ?? 0;
  const label = w.overview.lights.replace('{room}', r.name);
  const { taps } = actions;
  const lamp = taps ? dashRoomLamp(r) : null;
  const waiting = !!lamp && taps?.press?.key === lamp.key && taps.press.state === 'sending';
  return (
    <Touchable
      {...(lamp
        ? {
            accessibilityRole: 'switch',
            accessibilityLabel: lamp.label,
            accessibilityState: { checked: lamp.on, busy: waiting },
            onPress: () => taps?.act(lamp.key, { kind: 'control', ...lamp.set }, r.room),
          }
        : {
            accessibilityRole: 'button',
            accessibilityLabel: on > 0 ? `${label}, ${w.rooms.lightsOn(on, { count: on })}` : label,
            onPress: () => actions.lights(r),
          })}
      feedback="fade"
      ringRadius={22}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      testID={`dash-room-lights-${r.room}`}
    >
      <View
        style={{
          width: 31,
          height: 31,
          borderRadius: 16,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: waiting ? theme.colors.sf : on > 0 ? c.lit : c.inset,
          borderWidth: waiting ? 2 : on > 0 ? 0 : 1,
          borderStyle: waiting ? 'dashed' : 'solid',
          borderColor: waiting ? theme.colors.ink2 : theme.colors.line,
        }}
      >
        {on > 0 && !waiting ? (
          <GlowBulb size={19} color={c.litInk} />
        ) : (
          <Lightbulb size={17} color={theme.colors.ink2} strokeWidth={1.85} />
        )}
      </View>
    </Touchable>
  );
}

/* Find a room -------------------------------------------------------------------------------------------------- */

/** Every word of the search somewhere in the room's name or its floor's. */
function matches(find: string, room: DashRoomCardView, group: DashRoomGroup): boolean {
  const words = find.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const hay = `${room.name} ${group.title ?? ''}`.toLocaleLowerCase();
  return words.every((word) => hay.includes(word));
}

function FindRoom({
  visible,
  onClose,
  groups,
  o,
  prefetch,
  onOpen,
}: {
  visible: boolean;
  onClose: () => void;
  groups: readonly DashRoomGroup[];
  o: HomeViewOptions;
  prefetch: RoomActions['prefetch'];
  onOpen: (room: DashRoomCardView) => void;
}) {
  const theme = useTheme();
  const c = luminousColors(theme);
  const w = homeDashboardWords(o.locale);
  const [find, setFind] = useState('');
  useEffect(() => {
    if (!visible) setFind('');
  }, [visible]);
  const found = useMemo(
    () =>
      groups.flatMap((g) => g.rooms.filter((r) => matches(find, r, g)).map((r) => ({ room: r, group: g }))),
    [groups, find],
  );
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      label={w.overview.find}
      title={w.overview.find}
      maxHeight="90%"
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          marginHorizontal: 20,
          paddingLeft: 12,
          minHeight: 44,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Search size={16} color={theme.colors.mut} strokeWidth={1.75} />
        <TextInput
          value={find}
          onChangeText={setFind}
          placeholder={w.overview.find}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={w.overview.find}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          returnKeyType="go"
          onSubmitEditing={() => {
            const first = found[0];
            if (first) onOpen(first.room);
          }}
          cursorColor={theme.colors.ink}
          selectionColor={theme.colors.brand}
          style={{ flex: 1, minHeight: 44, color: theme.colors.ink, ...textMetrics({ size: 15 }) }}
        />
        {find ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={w.overview.clear}
            feedback="fade"
            ringRadius={22}
            onPress={() => setFind('')}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <X size={16} color={theme.colors.mut} />
          </Touchable>
        ) : null}
      </View>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 24 }}>
        {found.length === 0 ? (
          <Text size={14} color={theme.colors.mut} style={{ marginTop: 12 }}>
            {w.overview.empty}
          </Text>
        ) : null}
        {found.map(({ room: r, group: g }, i) => {
          const on = r.lightsOn ?? 0;
          return (
            <Touchable
              key={r.room}
              accessibilityRole="link"
              accessibilityLabel={r.spoken}
              feedback="wash"
              onPressIn={() => r.page && prefetch?.(r.page)}
              onPress={() => onOpen(r)}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                minHeight: 54,
                paddingHorizontal: 4,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
              testID={`dash-found-${r.room}`}
            >
              <RoomGlyph name={r.name} size={19} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={14.5} weight={600} numberOfLines={1}>
                  {r.name}
                </Text>
                {g.title ? (
                  <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
                    {g.title}
                  </Text>
                ) : null}
              </View>
              {on > 0 ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                  <GlowBulb size={15} color={c.lit} />
                  <Text size={12} weight={500} color={c.lit}>
                    {String(on)}
                  </Text>
                </View>
              ) : null}
              {r.temperature ? <Temperature text={r.temperature} size={14} quiet /> : null}
              <ChevronRight size={16} color={theme.colors.mut} />
            </Touchable>
          );
        })}
      </SheetScrollView>
    </Sheet>
  );
}
