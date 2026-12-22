/**
 * A room of Whombat Home as cards, on the phone (the approved room design): the dusk header with the room's picture, its
 * floor and Live, its name to switch rooms and its scenes; then a card for each part of the room in the order the person
 * arranged (Thermostat with its dial and minus and plus, Blinds with the window or a compact row per blind, Lights with
 * All off, Switches, Climate, Readings, Power). Cards and words come from the shared view (`homeRoomPageView`'s
 * `cards`); every control is the one the rest of Home draws (`controls.tsx`), with its pending look, in the room's
 * amber. The dial (`RoomDial`) and the window (`RoomWindow`) are pictures only, for saved dashboards too.
 */
import {
  type HomeHeaderView,
  type HomeRoomBlind,
  type HomeRoomCardKind,
  type HomeRoomCardView,
  type HomeRoomDial,
  type HomeRoomMove,
  type HomeRoomRowView,
  type HomeStepperView,
  type HomeStopView,
  type HomeTemperatureDraft,
  type HomeViewOptions,
  homeBoxWords,
  homeRoomArrange,
  homeRoomOrder,
  homeRoomSorted,
  homeStep,
} from '@whombat/client/home-box';
import {
  type DashSpark,
  fillQuick,
  homeQuickWords,
  type LightsWhere,
  lightsOffErrorText,
  lightsOffText,
} from '@whombat/client/home-box-app';
import { lightsWhereKey, useHomeLightsOff } from '@whombat/client/home-box-app/react';
import { homeDusk as DUSK, homeLights, type NativeTheme } from '@whombat/tokens';
import { Image as PictureView } from 'expo-image';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Alert, type LayoutChangeEvent, View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { homeFill } from '../../data/homeSection';
import type { KeyValueStore } from '../../lib/kv';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Blinds,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  DoorClosed,
  Fan,
  Flame,
  Lightbulb,
  type LucideIcon,
  Minus,
  Pin,
  Plug,
  Plus,
  RotateCcw,
  Square,
  Thermometer,
  ToggleRight,
} from '../../ui/icons';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { Touchable } from '../../ui/Touchable';
import { AccessRows } from './access/AccessRow';
import { type HomeControls, HomeDeviceRow, HomeRowNote, HomeSlider, ValueBlock, WaitMark } from './controls';
import { DashSparkLine } from './dashboards/parts';
import { buttonLines, HomeDot } from './parts';
import { useHomeQuickHere } from './QuickAccess';

type RoomWords = ReturnType<typeof homeBoxWords>['room'];

/* Colours ------------------------------------------------------------------------------------------------------- */

/** The room's amber (a lit light, the warmth, a knob, a blind that moves) and the mark on it, for the theme shown. */
export function roomColors(theme: NativeTheme) {
  const { light, lightInk } = homeLights[theme.dark ? 'dark' : 'light'];
  return { amber: light, onAmber: lightInk, track: theme.colors.line2, dim: theme.colors.mut };
}

/* Pictures ------------------------------------------------------------------------------------------------------ */

const ART = {
  living: require('@whombat/brand/assets/home/room-living.webp'),
  bedroom: require('@whombat/brand/assets/home/room-bedroom.webp'),
  hall: require('@whombat/brand/assets/home/room-hall.webp'),
} as const;
const WINDOW = require('@whombat/brand/assets/home/room-window.webp');
const SLATS = require('@whombat/brand/assets/home/room-slats.webp');

export type RoomArt = keyof typeof ART;

const ARC = 232;
const RADIUS = 71;
const ROUND = 2 * Math.PI * RADIUS;
const TICKS = Array.from({ length: 51 }, (_, i) => i);
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * A thermostat's dial: the ticks, the 232° track with the warmth up to the room's temperature, the mark at what it is
 * set to, the ends of the range under it and the temperature now in the middle. A picture with its words: read as one.
 *
 * `mark` moves the set mark (a fraction of the range) while a new setting waits; else `dial.target`.
 */
export function RoomDial({
  dial,
  label,
  mark,
  height = 162,
}: {
  dial: HomeRoomDial;
  /** “Room now”. */
  label: string;
  mark?: number | null;
  height?: number;
}) {
  const theme = useTheme();
  const c = roomColors(theme);
  const at = mark ?? dial.target;
  const warm = clamp01(dial.current);
  return (
    <View
      accessible
      accessibilityLabel={`${label} ${dial.temperature} °C`}
      style={{ height, alignItems: 'center', justifyContent: 'center' }}
    >
      <Svg
        viewBox="-125 -96 250 156"
        width="100%"
        height="100%"
        style={{ maxWidth: 280 }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Defs>
          <LinearGradient id="roomWarm" x1="0.94" y1="0.9" x2="0.22" y2="1">
            <Stop offset={0} stopColor={homeLights.light.light} />
            <Stop offset={0.7} stopColor={DUSK.glow} />
            <Stop offset={1} stopColor={homeLights.dark.light} />
          </LinearGradient>
        </Defs>
        <G stroke={c.dim} strokeWidth={1.25} opacity={0.55}>
          {TICKS.map((i) => (
            <Path
              key={i}
              d={`M0 -88v${i % 5 === 0 ? 8 : 4}`}
              transform={`rotate(${(-116 + (ARC * i) / 50).toFixed(2)})`}
            />
          ))}
        </G>
        <G transform="rotate(154)">
          <Circle
            r={RADIUS}
            fill="none"
            stroke={c.track}
            strokeWidth={8}
            strokeLinecap="round"
            strokeDasharray={`${(ROUND * ARC) / 360} ${ROUND}`}
          />
          <Circle
            r={RADIUS}
            fill="none"
            stroke="url(#roomWarm)"
            strokeWidth={8}
            strokeLinecap="round"
            strokeDasharray={`${Math.max(1, (ROUND * ARC * warm) / 360)} ${ROUND}`}
          />
        </G>
        {at !== null && at !== undefined ? (
          <G transform={`rotate(${-116 + ARC * clamp01(at)})`}>
            <Circle r={8} cy={-RADIUS} fill={theme.colors.sf} stroke={c.amber} strokeWidth={2.75} />
            <Circle r={3.5} cy={-RADIUS} fill={c.amber} />
          </G>
        ) : null}
        <SvgText x={-61} y={54} fontSize={12} fill={c.dim} textAnchor="middle">
          {dial.min}
        </SvgText>
        <SvgText x={64} y={54} fontSize={12} fill={c.dim} textAnchor="middle">
          {dial.max}
        </SvgText>
      </Svg>
      <View
        pointerEvents="none"
        style={{ position: 'absolute', top: '40%', left: 0, right: 0, alignItems: 'center' }}
      >
        <Text size={14} color={c.dim}>
          {label}
        </Text>
        <Figure value={dial.temperature} unit="°C" size={37} />
      </View>
    </View>
  );
}

/** A figure with its unit drawn small and raised beside it, as the dial and the stepper draw them. */
function Figure({ value, unit, size, color }: { value: string; unit: string; size: number; color?: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
      <Text size={size} mono tracking={-0.06} lh={1.2} color={color ?? theme.colors.ink}>
        {value}
      </Text>
      <Text
        size={Math.round(size * 0.52)}
        mono
        color={color ?? theme.colors.ink}
        style={{ marginLeft: 2, marginTop: Math.round(size * 0.2) }}
      >
        {unit}
      </Text>
    </View>
  );
}

/**
 * A window with its blind down to `closed` (0 open, 100 closed): the sunset window and the slats over it from the top,
 * both drawn at the window's full size and the slats cut at the blind's edge. A picture only.
 */
export function RoomWindow({ closed, maxWidth = 250 }: { closed: number; maxWidth?: number }) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const height = width / 2.5;
  const down = Math.min(100, Math.max(0, closed));
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
      style={{ width: '100%', maxWidth, aspectRatio: 260 / 104, alignSelf: 'center' }}
    >
      <View
        style={{
          flex: 1,
          borderRadius: 7,
          borderWidth: 3,
          borderColor: theme.colors.line2,
          overflow: 'hidden',
          backgroundColor: DUSK.sky,
        }}
      >
        <PictureView
          source={WINDOW}
          contentFit="fill"
          transition={0}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        />
        <View
          testID="room-window-blind"
          style={{ position: 'absolute', top: 0, left: 0, right: 0, height: `${down}%`, overflow: 'hidden' }}
        >
          <PictureView
            source={SLATS}
            contentFit="fill"
            transition={0}
            style={{ position: 'absolute', top: 0, left: 0, right: 0, height: height || '100%' }}
          />
        </View>
      </View>
    </View>
  );
}

/* The dusk header ----------------------------------------------------------------------------------------------- */

export interface RoomChoice {
  id: string;
  name: string;
  floor: string;
}

/**
 * The room's dusk header: its picture at the right fading into the sky, the floor with the Home box's Live, the room's
 * name (a tap chooses another room of this Home box), and under them its scenes (`children`).
 */
export function RoomBanner({
  art,
  name,
  floor,
  devices,
  header,
  rooms,
  current,
  onRoom,
  children,
  o,
}: {
  art: RoomArt;
  name: string;
  floor: string | null;
  devices: string | null;
  header: HomeHeaderView;
  /** The Home box's rooms to switch to; with fewer than two the name is only a heading. */
  rooms: readonly RoomChoice[];
  current: string;
  onRoom: (room: string) => void;
  children?: ReactNode;
  o: HomeViewOptions;
}) {
  const w = homeBoxWords(o.locale).room;
  const [width, setWidth] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const phone = width > 0 && width <= 595;
  const narrow = width > 0 && width <= 440;
  const tiny = width > 0 && width <= 347;
  const artHeight = narrow ? 105 : phone ? 126 : null;
  const spoken = [floor, devices, header.live].filter(Boolean).join(', ');
  const title = (
    <Text
      size={tiny ? 26 : 29}
      weight={700}
      lh={1.1}
      tracking={-0.04}
      color={DUSK.ink}
      style={{ flexShrink: 1 }}
    >
      {name}
    </Text>
  );
  return (
    <View
      testID="room-banner"
      onLayout={(e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={{
        borderRadius: 20,
        borderWidth: 1,
        borderColor: DUSK.edge,
        backgroundColor: DUSK.sky,
        overflow: 'hidden',
        minHeight: 158,
        paddingHorizontal: tiny ? 13 : 16,
        paddingTop: 16,
        paddingBottom: 16,
        gap: narrow ? 16 : 22,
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
        <PictureView
          source={ART[art]}
          contentFit="cover"
          contentPosition="right"
          transition={0}
          style={
            artHeight
              ? {
                  position: 'absolute',
                  top: 0,
                  right: tiny ? -38 : narrow ? -16 : -20,
                  height: artHeight,
                  aspectRatio: 442 / 168,
                }
              : { position: 'absolute', top: 0, bottom: 0, right: 0, aspectRatio: 442 / 168 }
          }
        />
        {artHeight ? (
          // The picture's foot fades into the sky over the scenes, and its left behind the words.
          <Svg width="100%" height="100%" style={{ position: 'absolute', top: 0, left: 0 }}>
            <Defs>
              <LinearGradient id="roomFoot" x1="0" y1="0" x2="0" y2="1">
                <Stop offset={0} stopColor={DUSK.sky} stopOpacity={0} />
                <Stop offset={1} stopColor={DUSK.sky} stopOpacity={1} />
              </LinearGradient>
              <LinearGradient id="roomSide" x1="0" y1="0" x2="1" y2="0">
                <Stop offset={0} stopColor={DUSK.sky} stopOpacity={1} />
                <Stop offset={narrow ? 0.32 : 0.3} stopColor={DUSK.sky} stopOpacity={1} />
                <Stop offset={narrow ? 0.45 : 0.5} stopColor={DUSK.sky} stopOpacity={narrow ? 0.8 : 0.5} />
                <Stop offset={0.7} stopColor={DUSK.sky} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect x={0} y={artHeight * 0.83} width="100%" height={artHeight * 0.17} fill="url(#roomFoot)" />
            <Rect x={0} y={0} width="100%" height="100%" fill="url(#roomSide)" />
          </Svg>
        ) : null}
      </View>
      <View style={{ maxWidth: phone ? '78%' : '58%' }}>
        <View
          accessible
          accessibilityLabel={spoken}
          accessibilityLiveRegion="polite"
          style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 2 }}
        >
          {floor ? (
            <Text size={14} color={DUSK.sub}>
              {floor}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <HomeDot tone={header.tone} size={7} />
            <Text size={14} color={DUSK.sub}>
              {header.live}
            </Text>
          </View>
        </View>
        {rooms.length > 1 ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${w.chooseRoom}`}
            feedback="fade"
            ringRadius={8}
            onPress={() => setChoosing(true)}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              minHeight: 44,
              alignSelf: 'flex-start',
            }}
          >
            {title}
            <ChevronDown size={22} color={DUSK.sub} strokeWidth={1.9} style={{ marginTop: 3 }} />
          </Touchable>
        ) : (
          <View accessibilityRole="header" style={{ minHeight: 44, justifyContent: 'center' }}>
            {title}
          </View>
        )}
      </View>
      {children}
      <RoomPicker
        visible={choosing}
        rooms={rooms}
        current={current}
        label={w.chooseRoom}
        onClose={() => setChoosing(false)}
        onRoom={(room) => {
          setChoosing(false);
          if (room !== current) onRoom(room);
        }}
      />
    </View>
  );
}

/** The Home box's rooms, floor by floor, the one shown ticked: a tap opens that room in its place. */
function RoomPicker({
  visible,
  rooms,
  current,
  label,
  onClose,
  onRoom,
}: {
  visible: boolean;
  rooms: readonly RoomChoice[];
  current: string;
  label: string;
  onClose: () => void;
  onRoom: (room: string) => void;
}) {
  const theme = useTheme();
  const floors: string[] = [];
  for (const r of rooms) if (!floors.includes(r.floor)) floors.push(r.floor);
  return (
    <Sheet visible={visible} onClose={onClose} label={label}>
      <SheetScrollView
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 14 }}
      >
        <Text size={17} weight={600} accessibilityRole="header">
          {label}
        </Text>
        {floors.map((floor) => (
          <View key={floor} style={{ gap: 2 }}>
            {floors.length > 1 && floor ? (
              <Text size={13} color={theme.colors.mut} style={{ marginBottom: 4 }}>
                {floor}
              </Text>
            ) : null}
            {rooms
              .filter((r) => r.floor === floor)
              .map((r) => {
                const on = r.id === current;
                return (
                  <Touchable
                    key={r.id}
                    accessibilityRole="button"
                    accessibilityLabel={r.name}
                    accessibilityState={{ selected: on }}
                    feedback="wash"
                    ringRadius={10}
                    onPress={() => onRoom(r.id)}
                    style={{
                      minHeight: 48,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      paddingHorizontal: 10,
                      borderRadius: 10,
                    }}
                  >
                    <Text size={16} weight={on ? 600 : 500} style={{ flex: 1 }}>
                      {r.name}
                    </Text>
                    {on ? <Check size={18} color={theme.colors.ink} strokeWidth={2} /> : null}
                  </Touchable>
                );
              })}
          </View>
        ))}
      </SheetScrollView>
    </Sheet>
  );
}

/* The order of the cards ---------------------------------------------------------------------------------------- */

/** The cards' order on this phone, the same for every room; nothing else is kept. */
const ORDER_KEY = 'whombat.room-card-order';

/** The phone's secure store, loaded only when the page asks (the tests have none). */
function orderStore(): KeyValueStore | null {
  try {
    return (require('../../lib/storage') as typeof import('../../lib/storage')).secureStore;
  } catch {
    return null;
  }
}

/** The order the person arranged the room cards in on this phone, and how to change it or go back to the start. */
export function useRoomCardOrder(store: KeyValueStore | null = orderStore()) {
  const [order, setOrder] = useState<HomeRoomCardKind[]>(() => homeRoomOrder(null));
  const kept = useRef(store);
  useEffect(() => {
    let alive = true;
    kept.current?.get(ORDER_KEY).then(
      (raw) => {
        if (alive && raw) setOrder(homeRoomOrder(raw));
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, []);
  const keep = useCallback((next: HomeRoomCardKind[]) => {
    setOrder(next);
    void kept.current?.set(ORDER_KEY, JSON.stringify(next)).catch(() => {});
  }, []);
  const reset = useCallback(() => {
    setOrder(homeRoomOrder(null));
    void kept.current?.remove(ORDER_KEY).catch(() => {});
  }, []);
  return { order, keep, reset };
}

/* The cards ----------------------------------------------------------------------------------------------------- */

const CARD_ICONS: Record<HomeRoomCardKind, LucideIcon> = {
  access: DoorClosed,
  thermostat: Thermometer,
  blinds: Blinds,
  lights: Lightbulb,
  switches: ToggleRight,
  readings: Activity,
  climate: Fan,
  power: Plug,
};

/** A card with something to show: rows, or readings. */
function hasContent(card: HomeRoomCardView): boolean {
  return card.rows.length > 0 || card.readings.length > 0;
}

/**
 * The room's cards in the person's order, each with what it holds; with more than one, Arrange cards at the end, which
 * puts Move up, Move down and Pin first on each card, and Done and Reset order at the end.
 */
export function RoomCards({
  cards,
  room,
  roomName,
  controls,
  o,
  onOpen,
  store,
  sparks,
}: {
  sparks?: ReadonlyMap<string, DashSpark>;
  cards: readonly HomeRoomCardView[];
  room: string;
  roomName: string;
  controls: HomeControls;
  o: HomeViewOptions;
  /** Opens a device's page. */
  onOpen: (device: string) => void;
  /** Where the order is kept; the phone's secure store unless given. */
  store?: KeyValueStore | null;
}) {
  const theme = useTheme();
  const w = homeBoxWords(o.locale).room;
  const { order, keep, reset } = useRoomCardOrder(store === undefined ? orderStore() : store);
  const [arranging, setArranging] = useState(false);
  const shown = homeRoomSorted(cards.filter(hasContent), order);
  if (shown.length === 0) return null;
  const move = (kind: HomeRoomCardKind, action: 'up' | 'down' | 'pin') =>
    keep(homeRoomArrange(order, kind, action, shown));
  return (
    <View style={{ gap: 12 }}>
      {shown.map((card, i) => (
        <RoomCardFrame
          key={card.kind}
          card={card}
          lit={!!card.lights?.on}
          right={
            card.kind === 'lights' ? (
              <RoomLightsOff where={{ room }} roomName={roomName} card={card} o={o} w={w} />
            ) : (
              <CardStatus card={card} />
            )
          }
          arrange={
            arranging && shown.length > 1
              ? {
                  first: i === 0,
                  last: i === shown.length - 1,
                  onMove: (action) => move(card.kind, action),
                }
              : null
          }
          w={w}
        >
          <CardBody card={card} sparks={sparks} controls={controls} w={w} onOpen={onOpen} />
        </RoomCardFrame>
      ))}
      {shown.length > 1 ? (
        arranging ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <QuietButton label={w.done} icon={Check} filled onPress={() => setArranging(false)} />
            <QuietButton label={w.reset} icon={RotateCcw} onPress={reset} />
          </View>
        ) : (
          <View style={{ alignItems: 'center' }}>
            <Touchable
              accessibilityRole="button"
              accessibilityLabel={w.arrange}
              feedback="wash"
              ringRadius={10}
              onPress={() => setArranging(true)}
              style={{
                minHeight: 44,
                paddingHorizontal: 12,
                borderRadius: 10,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <ChevronsUpDown size={16} color={theme.colors.mut} strokeWidth={1.8} />
              <Text size={13.5} weight={600} color={theme.colors.mut}>
                {w.arrange}
              </Text>
            </Touchable>
          </View>
        )
      ) : null}
    </View>
  );
}

/** A button of the room's own (Done, Reset order, All off): 44 tall, outlined, or filled for the one to press. */
function QuietButton({
  label,
  spoken,
  icon: Icon,
  onPress,
  filled = false,
  disabled = false,
  busy = false,
  small = false,
}: {
  label: string;
  spoken?: string;
  icon?: LucideIcon;
  onPress: () => void;
  filled?: boolean;
  disabled?: boolean;
  busy?: boolean;
  small?: boolean;
}) {
  const theme = useTheme();
  const fg = filled ? theme.colors.btnfg : theme.colors.ink;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      feedback={filled ? 'fade' : 'wash'}
      ringRadius={10}
      onPress={onPress}
      style={{
        minHeight: small ? 36 : 44,
        paddingHorizontal: small ? 11 : 14,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: filled ? 'transparent' : theme.colors.line,
        backgroundColor: filled ? theme.colors.btn : theme.colors.sf2,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        opacity: disabled ? 0.52 : 1,
      }}
      hitSlop={small ? { top: 4, bottom: 4 } : undefined}
    >
      {busy ? <WaitMark size={12} /> : Icon ? <Icon size={15} color={fg} strokeWidth={1.9} /> : null}
      <Text size={14} weight={600} color={fg} numberOfLines={buttonLines(label)}>
        {label}
      </Text>
    </Touchable>
  );
}

/** A card's frame: the surface, its head (icon, title, what stands at its right) and, while arranging, its moves. */
function RoomCardFrame({
  card,
  lit,
  right,
  arrange,
  w,
  children,
}: {
  card: HomeRoomCardView;
  lit: boolean;
  right: ReactNode;
  arrange: { first: boolean; last: boolean; onMove: (action: 'up' | 'down' | 'pin') => void } | null;
  w: RoomWords;
  children: ReactNode;
}) {
  const theme = useTheme();
  const c = roomColors(theme);
  const Icon = CARD_ICONS[card.kind];
  return (
    <View
      testID={`room-card-${card.kind}`}
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: 20,
        paddingTop: 14,
        paddingHorizontal: 18,
        paddingBottom: card.kind === 'lights' || card.kind === 'readings' ? 10 : 17,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          columnGap: 6,
          rowGap: 8,
          minHeight: 36,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 }}>
          <Icon size={21} color={lit ? c.amber : theme.colors.ink} strokeWidth={1.75} />
          <Text size={19} weight={600} tracking={-0.025} accessibilityRole="header" style={{ flexShrink: 1 }}>
            {card.title}
          </Text>
          {card.kind === 'lights' && card.sub ? (
            <Text size={14} color={c.dim}>
              {card.sub}
            </Text>
          ) : null}
        </View>
        {right}
      </View>
      {arrange ? (
        <View
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8, marginBottom: 4 }}
          accessibilityRole="toolbar"
        >
          <QuietButton
            label={w.up}
            spoken={`${w.up}, ${card.title}`}
            icon={ChevronUp}
            disabled={arrange.first}
            small
            onPress={() => arrange.onMove('up')}
          />
          <QuietButton
            label={w.down}
            spoken={`${w.down}, ${card.title}`}
            icon={ChevronDown}
            disabled={arrange.last}
            small
            onPress={() => arrange.onMove('down')}
          />
          <QuietButton
            label={w.pin}
            spoken={`${w.pin}, ${card.title}`}
            icon={Pin}
            disabled={arrange.first}
            small
            onPress={() => arrange.onMove('pin')}
          />
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** What stands at a card's right: whether the heating is on (in amber), else its small line. */
function CardStatus({ card }: { card: HomeRoomCardView }) {
  const theme = useTheme();
  const c = roomColors(theme);
  const heating =
    card.kind === 'thermostat' ? (card.rows.find((r) => r.dial?.heating)?.dial?.heating ?? null) : null;
  const text =
    heating ?? card.sub ?? (card.kind === 'blinds' && card.rows.length === 1 ? card.rows[0]?.name : null);
  if (!text) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 }}>
      {heating ? <Flame size={16} color={c.amber} strokeWidth={1.9} /> : null}
      <Text size={14} color={heating ? c.amber : c.dim} style={{ flexShrink: 1 }}>
        {text}
      </Text>
    </View>
  );
}

function CardBody({
  sparks,
  card,
  controls,
  w,
  onOpen,
}: {
  sparks: ReadonlyMap<string, DashSpark> | undefined;
  card: HomeRoomCardView;
  controls: HomeControls;
  w: RoomWords;
  onOpen: (device: string) => void;
}) {
  const theme = useTheme();
  const c = roomColors(theme);
  const row = (r: HomeRoomRowView, first: boolean) => (
    <HomeDeviceRow
      key={r.id}
      row={r}
      controls={controls}
      first={first}
      bare
      accent={c.amber}
      differsNote={w.differsFromHa}
      onOpen={() => onOpen(r.id)}
    />
  );
  if (card.kind === 'access')
    return <AccessRows devices={card.rows.map((r) => r.id)} names={card.rows} onOpen={onOpen} />;
  if (card.kind === 'thermostat') {
    return (
      <View>
        {card.rows.map((r, i) =>
          r.dial ? (
            <ThermostatRow
              key={r.id}
              row={r}
              dial={r.dial}
              first={i === 0}
              many={card.rows.length > 1}
              controls={controls}
              w={w}
              onOpen={() => onOpen(r.id)}
            />
          ) : (
            row(r, i === 0)
          ),
        )}
        <Readings readings={card.readings} first={false} />
      </View>
    );
  }
  if (card.kind === 'blinds') {
    const solo = card.rows.length === 1 ? card.rows[0] : undefined;
    const blind = solo?.blind ?? null;
    if (solo && blind && blind.closed !== null) {
      return (
        <SoloBlind
          row={solo}
          blind={blind}
          closed={blind.closed}
          controls={controls}
          w={w}
          onOpen={() => onOpen(solo.id)}
        />
      );
    }
    return (
      <View style={{ marginTop: 4 }}>
        {card.rows.map((r, i) =>
          r.blind ? (
            <CompactBlind
              key={r.id}
              row={r}
              blind={r.blind}
              first={i === 0}
              controls={controls}
              w={w}
              onOpen={() => onOpen(r.id)}
            />
          ) : (
            row(r, i === 0)
          ),
        )}
      </View>
    );
  }
  return (
    <View style={{ marginTop: 6 }}>
      <Readings readings={card.readings} first />
      {card.rows.map((r, i) => {
        const spark = r.meter && sparks?.get(r.meter);
        const device = row(r, i === 0 && card.readings.length === 0);
        return spark ? (
          <View key={r.id}>
            {device}
            <DashSparkLine spark={spark} color={theme.chart.chart1} />
          </View>
        ) : (
          device
        );
      })}
    </View>
  );
}

/** A card's readings: a label and its value, a line between. */
function Readings({ readings, first }: { readings: HomeRoomCardView['readings']; first: boolean }) {
  const theme = useTheme();
  return (
    <>
      {readings.map((r, i) => (
        <View
          key={r.label}
          accessible
          accessibilityLabel={`${r.label}, ${r.value}`}
          style={{
            minHeight: 48,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            borderTopWidth: i === 0 && first ? 0 : 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={15} weight={500} style={{ flexShrink: 1 }}>
            {r.label}
          </Text>
          <Text
            size={15}
            mono
            tracking={-0.035}
            style={{ textAlign: 'right', flexShrink: 0, maxWidth: '55%' }}
          >
            {r.value}
          </Text>
        </View>
      ))}
    </>
  );
}

/**
 * Under a dial or a window: the device's name, which opens it, with what differs or its health, and what was asked
 * while it waits (`line`), then its note.
 */
function RowFoot({
  row,
  w,
  value,
  onOpen,
}: {
  row: HomeRoomRowView;
  w: RoomWords;
  /** Its value beside the name (a blind's words), where nothing else says it. */
  value?: boolean;
  onOpen: () => void;
}) {
  const theme = useTheme();
  const note = [row.differs ? w.differsFromHa : null, row.health?.label].filter(Boolean).join(' · ') || null;
  const line = row.controls?.line ?? null;
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={[row.name, note].filter(Boolean).join(', ')}
          feedback="wash"
          ringRadius={8}
          onPress={onOpen}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 44,
            justifyContent: 'center',
            borderRadius: 8,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
            <Text size={14.5} weight={600} style={{ flexShrink: 1 }}>
              {row.name}
            </Text>
            <ChevronRight size={15} color={theme.colors.mut} strokeWidth={1.8} />
          </View>
          {note ? (
            <Text size={13} lh={1.4} color={theme.colors.warnText}>
              {note}
            </Text>
          ) : null}
        </Touchable>
        {value || line || row.sub ? (
          <ValueBlock
            value={value ? row.value : null}
            line={line}
            sub={row.sub}
            warn={row.differs}
            label={[value ? row.value : null, line?.text ?? row.sub].filter(Boolean).join(', ')}
          />
        ) : null}
      </View>
      {row.controls?.note ? <HomeRowNote note={row.controls.note} /> : null}
    </View>
  );
}

/* Thermostat ---------------------------------------------------------------------------------------------------- */

function ThermostatRow({
  row,
  dial,
  first,
  many,
  controls,
  w,
  onOpen,
}: {
  row: HomeRoomRowView;
  dial: HomeRoomDial;
  first: boolean;
  many: boolean;
  controls: HomeControls;
  w: RoomWords;
  onOpen: () => void;
}) {
  const theme = useTheme();
  const slot = row.controls?.slot;
  const stepper = slot?.kind === 'stepper' ? slot : null;
  const waiting = stepper ? stepper.want !== null && stepper.want !== stepper.now : false;
  const shown = stepper ? (waiting ? (stepper.want as number) : stepper.now) : null;
  const span = stepper ? stepper.range.max - stepper.range.min || 1 : 1;
  const mark = stepper && shown !== null ? (shown - stepper.range.min) / span : null;
  return (
    <View
      style={{
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
        paddingTop: first ? 0 : 10,
        marginTop: first ? 0 : 6,
      }}
    >
      {many || !stepper ? <RowFoot row={row} w={w} onOpen={onOpen} /> : null}
      <RoomDial dial={dial} label={w.now} mark={mark} />
      {stepper ? (
        <RoomStepper
          view={stepper}
          label={w.target}
          onStep={(by) => controls.step(stepper.target, stepper.want ?? stepper.now, by)}
        />
      ) : null}
      {dial.draft ? (
        <TemperatureChoice
          key={dial.draft.target.value}
          draft={dial.draft}
          w={w}
          disabled={!!row.controls?.line?.busy}
          onSet={controls.tap}
        />
      ) : null}
      {!many && stepper ? <RowFoot row={row} w={w} onOpen={onOpen} /> : null}
    </View>
  );
}

export function TemperatureChoice({
  draft,
  w,
  disabled,
  onSet,
}: {
  draft: HomeTemperatureDraft;
  w: RoomWords;
  disabled: boolean;
  onSet: (target: HomeTemperatureDraft['target'], value: number) => void;
}) {
  const [value, setValue] = useState<number | null>(null);
  const off = draft.disabled || disabled;
  if (value === null)
    return <QuietButton label={w.chooseTemperature} disabled={off} onPress={() => setValue(draft.initial)} />;
  return (
    <View style={{ gap: 8 }}>
      <RoomStepper
        view={{ ...draft, disabled: off, now: value, want: null }}
        label={w.newTarget}
        onStep={(by) => setValue(homeStep(draft.range, value, by))}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
        <QuietButton label={w.cancel} onPress={() => setValue(null)} />
        <QuietButton
          label={w.applyTarget}
          filled
          disabled={off}
          onPress={() => {
            onSet(draft.target, value);
            setValue(null);
          }}
        />
      </View>
    </View>
  );
}

/**
 * The thermostat's minus and plus, round, around what it is set to: the same steps as everywhere (`controls.step`), the
 * figure in amber with the small waiting mark until the device reports it.
 */
function RoomStepper({
  view,
  label,
  onStep,
}: {
  view: HomeStepperView;
  label: string;
  onStep: (by: -1 | 1) => void;
}) {
  const theme = useTheme();
  const c = roomColors(theme);
  const waiting = view.want !== null && view.want !== view.now;
  const shown = waiting ? (view.want as number) : view.now;
  const text = view.textOf(shown);
  const m = /^(.*?)\s?(°[CF])$/.exec(text);
  const button = (by: -1 | 1) => {
    const end = by < 0 ? shown <= view.range.min : shown >= view.range.max;
    const off = view.disabled || end;
    const Icon = by < 0 ? Minus : Plus;
    return (
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={by < 0 ? view.lowerLabel : view.raiseLabel}
        accessibilityHint={view.disabledWhy ?? undefined}
        accessibilityState={{ disabled: off }}
        disabled={off}
        feedback="wash"
        ringRadius={24}
        onPress={() => onStep(by)}
        style={{
          width: 48,
          height: 48,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf2,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: off ? 0.52 : 1,
        }}
      >
        <Icon size={22} color={theme.colors.ink} strokeWidth={1.75} />
      </Touchable>
    );
  };
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 4,
        paddingHorizontal: 9,
        opacity: view.disabled ? 0.6 : 1,
      }}
    >
      {button(-1)}
      <View
        accessible
        accessibilityLabel={`${view.label}, ${text}`}
        accessibilityHint={view.disabledWhy ?? undefined}
        accessibilityLiveRegion="polite"
        accessibilityState={{ busy: waiting }}
        style={{ alignItems: 'center', flexShrink: 1 }}
      >
        <Text size={13} color={c.dim}>
          {label}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {waiting ? <WaitMark size={11} /> : null}
          {m ? (
            <Figure value={m[1] ?? text} unit={m[2] ?? ''} size={23} {...(waiting && { color: c.amber })} />
          ) : (
            <Text size={23} mono color={waiting ? c.amber : theme.colors.ink}>
              {text}
            </Text>
          )}
        </View>
      </View>
      {button(1)}
    </View>
  );
}

/* Blinds -------------------------------------------------------------------------------------------------------- */

/** Open or Close, sent as the blind's own move; words beside the arrow, or the arrow alone in a compact row. */
function MoveButton({
  move,
  icon: Icon,
  word,
  controls,
}: {
  move: HomeRoomMove;
  icon: LucideIcon;
  /** The visible word (Open, Close); none in a compact row, where the move's label says it. */
  word?: string;
  controls: HomeControls;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={move.label}
      accessibilityState={{ disabled: move.disabled }}
      disabled={move.disabled}
      feedback="wash"
      ringRadius={12}
      onPress={() => controls.tap(move.target, move.value)}
      style={{
        minHeight: word ? 48 : 44,
        ...(word ? { flex: 1, paddingHorizontal: 4 } : { width: 44 }),
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf2,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        opacity: move.disabled ? 0.52 : 1,
      }}
    >
      <Icon size={17} color={theme.colors.ink} strokeWidth={1.9} />
      {word ? (
        <Text size={14} weight={600} numberOfLines={1}>
          {word}
        </Text>
      ) : null}
    </Touchable>
  );
}

/** A blind's Stop (`controls.stop`): filled in amber while it moves. */
function StopButton({ view, word, controls }: { view: HomeStopView; word?: string; controls: HomeControls }) {
  const theme = useTheme();
  const c = roomColors(theme);
  const fg = view.moving ? c.onAmber : theme.colors.ink;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={view.label}
      accessibilityHint={view.disabledWhy ?? undefined}
      accessibilityState={{ disabled: view.disabled }}
      disabled={view.disabled}
      feedback="wash"
      ringRadius={12}
      onPress={() => controls.tap(view.target, view.word)}
      style={{
        minHeight: word ? 48 : 44,
        ...(word ? { flex: 1, paddingHorizontal: 4 } : { width: 44 }),
        borderRadius: 12,
        borderWidth: 1,
        borderColor: view.moving ? 'transparent' : theme.colors.line,
        backgroundColor: view.moving ? c.amber : theme.colors.sf2,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        opacity: view.disabled ? 0.52 : 1,
      }}
    >
      <Square size={word ? 13 : 14} color={fg} fill={fg} strokeWidth={2} />
      {word ? (
        <Text size={14} weight={600} color={fg} numberOfLines={1}>
          {word}
        </Text>
      ) : null}
    </Touchable>
  );
}

/** One blind: the window drawn as far down as it reports, its slider and words, then Open, Stop and Close. */
function SoloBlind({
  row,
  blind,
  closed,
  controls,
  w,
  onOpen,
}: {
  row: HomeRoomRowView;
  blind: HomeRoomBlind;
  closed: number;
  controls: HomeControls;
  w: RoomWords;
  onOpen: () => void;
}) {
  const theme = useTheme();
  const c = roomColors(theme);
  const slot = row.controls?.slot;
  const stop = row.controls?.stop ?? null;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ minHeight: 120, justifyContent: 'center', marginTop: 6 }}>
        <RoomWindow closed={closed} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {slot?.kind === 'slider' ? <HomeSlider view={slot} controls={controls} accent={c.amber} /> : null}
        </View>
        <Text size={14} weight={600} style={{ minWidth: 78, textAlign: 'right' }}>
          {row.value}
        </Text>
      </View>
      {blind.open || stop || blind.close ? (
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {blind.open ? (
            <MoveButton move={blind.open} icon={ArrowUp} word={w.open} controls={controls} />
          ) : null}
          {stop ? <StopButton view={stop} word={w.stop} controls={controls} /> : null}
          {blind.close ? (
            <MoveButton move={blind.close} icon={ArrowDown} word={w.close} controls={controls} />
          ) : null}
        </View>
      ) : null}
      <RowFoot row={row} w={w} onOpen={onOpen} />
    </View>
  );
}

/** One of several blinds: its name and words, then its slider with Open, Stop and Close as arrows. */
function CompactBlind({
  row,
  blind,
  first,
  controls,
  w,
  onOpen,
}: {
  row: HomeRoomRowView;
  blind: HomeRoomBlind;
  first: boolean;
  controls: HomeControls;
  w: RoomWords;
  onOpen: () => void;
}) {
  const theme = useTheme();
  const c = roomColors(theme);
  const slot = row.controls?.slot;
  const stop = row.controls?.stop ?? null;
  const any = blind.open || stop || blind.close;
  return (
    <View
      style={{
        paddingVertical: 6,
        gap: 2,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <RowFoot row={row} w={w} value onOpen={onOpen} />
      {slot?.kind === 'slider' || any ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            {slot?.kind === 'slider' ? <HomeSlider view={slot} controls={controls} accent={c.amber} /> : null}
          </View>
          <View style={{ flexDirection: 'row', gap: 4 }}>
            {blind.open ? <MoveButton move={blind.open} icon={ArrowUp} controls={controls} /> : null}
            {stop ? <StopButton view={stop} controls={controls} /> : null}
            {blind.close ? <MoveButton move={blind.close} icon={ArrowDown} controls={controls} /> : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/* Lights -------------------------------------------------------------------------------------------------------- */

/** How long the line after a fine All off stays. */
const DONE_MS = 6000;

/**
 * The room's All off at the lights card's right: asked once first, naming the room and the lights that are on; the line
 * after it (sending, done, what failed) under it. Nothing on a Home box without it (below 2.8).
 */
function RoomLightsOff({
  where,
  roomName,
  card,
  o,
  w,
}: {
  where: LightsWhere;
  roomName: string;
  card: HomeRoomCardView;
  o: HomeViewOptions;
  w: RoomWords;
}) {
  const app = useHomeQuickHere();
  const theme = useTheme();
  const words = homeQuickWords(o.locale).lightsOff;
  const { last, run, clear } = useHomeLightsOff(app);
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const key = lightsWhereKey(where);
  const mine = last?.key === key ? last : null;
  const fine = mine?.state === 'done' && mine.output.failed.length === 0;
  useEffect(() => {
    if (!fine) return;
    const timer = setTimeout(() => clearRef.current(), DONE_MS);
    return () => clearTimeout(timer);
  }, [fine]);
  if (!app || !card.lights || card.lights.allOff === 'hidden') return null;
  const busy = mine?.state === 'sending';
  const line =
    mine?.state === 'done'
      ? lightsOffText(mine.output, o.locale)
      : mine?.state === 'failed'
        ? lightsOffErrorText(mine.error, o.locale)
        : null;
  const warn = mine?.state === 'failed' || (mine?.state === 'done' && mine.output.failed.length > 0);
  const lit = card.lights.names;
  const ask = () =>
    Alert.alert(homeFill(w.confirmOff, { room: roomName }), lit.join(' · '), [
      { text: w.cancel, style: 'cancel' },
      { text: w.switchOff, style: 'destructive', onPress: () => void run(where) },
    ]);
  return (
    <View style={{ alignItems: 'flex-end', gap: 4, flexShrink: 1, marginLeft: 'auto' }}>
      <QuietButton
        label={w.allOff}
        spoken={fillQuick(words.room, { room: roomName })}
        small
        busy={busy}
        disabled={card.lights.allOff !== 'enabled' || busy}
        onPress={ask}
      />
      {line ? (
        <Text
          size={13}
          color={warn ? theme.colors.warnText : theme.colors.ink2}
          accessibilityLiveRegion="polite"
          style={{ textAlign: 'right' }}
        >
          {line}
        </Text>
      ) : null}
    </View>
  );
}
