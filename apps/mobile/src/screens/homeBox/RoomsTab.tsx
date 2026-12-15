/**
 * Home → Rooms on the phone (Whombat Home's design reference, rooms at phone width): the five tiles (two across, the
 * fifth across the card), each floor with its rooms as cards (the name, its temperature in mono, what stands out:
 * lights in the lit orange while on, blinds, humidity, someone here, power, a door or window, a value that differs in
 * amber), the devices in no room as one row that opens Devices, from Home API 2.14 Manage dashboards (the way into them
 * for someone without a start dashboard), for an owner Bring in from Home Assistant, and the
 * quiet line of what Home does with the devices (it only watches, or from 1.2 it switches them). A Home box that runs
 * automations (2.1) puts the whole home's scenes under the tiles, and its line goes once Home Assistant runs none of
 * what Home brought in.
 */
import {
  type HealthCounts,
  type HomeFactView,
  type HomeRoomCardView,
  type HomeTarget,
  type HomeViewOptions,
  homeFloorsView,
  homeHealthRoomLabel,
  homeNoRoomView,
  homeSectionNote,
  homeSetupWords,
  type Overview,
  overviewTiles,
} from '@whombat/client/home-box';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Download, Eye, Info, Layers, LayoutGrid } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HomeHealthCard, healthRooms, RoomHealthMark, useHomeHealthHere } from './HomeHealth';
import {
  HOME_FACT_ICONS,
  HomeCard,
  HomeHeading,
  HomeLinkRow,
  HomeQuietLine,
  HomeReading,
  HomeTiles,
} from './parts';

export function RoomsTab({
  overview,
  open,
  onBringIn,
  dashboards = null,
  manage = null,
  switching = false,
  rules = null,
  scenes = null,
  favourites = null,
  floorEnd,
  o,
}: {
  /** The `overview` read (its data, whether it failed, and reading it again). */
  overview: { data: Overview | undefined; isError: boolean; refetch: () => unknown };
  open: (to: HomeTarget) => void;
  /** Bring in from Home Assistant, for an owner. */
  onBringIn?: () => void;
  /** Manage dashboards (Home API 2.14), for everyone: its words and where it goes. */
  dashboards?: { title: string; open: () => void } | null;
  /** First-run discovery / direct room management controls (Home API 2.5). */
  manage?: ReactNode;
  /** The Home box switches (1.2): the closing line says so. */
  switching?: boolean;
  /** The Home box runs automations (2.1): whether Home Assistant still runs any Home brought in. */
  rules?: { stillInHa: boolean } | null;
  /** The whole home's scenes, under the tiles. */
  scenes?: ReactNode;
  /** The person's favourites, first (2.8). */
  favourites?: ReactNode;
  /** What stands under a floor's heading where it has lights: its “All off” (2.8). */
  floorEnd?: (floor: { id: string; name: string }) => ReactNode;
  o: HomeViewOptions;
}) {
  const data = overview.data;
  // From 2.8 the overview counts the devices needing a look.
  const counts = (data as { health?: HealthCounts } | undefined)?.health;
  const health = useHomeHealthHere(counts);
  if (!data) return <HomeReading failed={overview.isError} onRetry={() => void overview.refetch()} />;
  const floors = homeFloorsView(data, o);
  const noRoom = homeNoRoomView(data, o);
  const note = homeSectionNote(switching, { ...o, rules });
  const lit = new Set(
    data.floors.filter((f) => f.rooms.some((r) => r.facts.some((x) => x.fact === 'lights'))).map((f) => f.id),
  );
  const lookRooms = healthRooms(health);
  return (
    <>
      {favourites}
      <HomeTiles tiles={overviewTiles(data, o)} onOpen={(tile) => (tile.to ? open(tile.to) : undefined)} />
      <HomeHealthCard counts={counts} health={health} open={open} o={o} />
      {manage}
      {scenes}
      {floors.map((floor) => (
        <View key={floor.id} style={{ gap: 10, marginTop: 10 }}>
          <HomeHeading title={floor.name} count={floor.count} />
          {floorEnd && lit.has(floor.id) ? floorEnd({ id: floor.id, name: floor.name }) : null}
          {floor.rooms.map((room) => (
            <RoomCard
              key={room.id}
              room={room}
              look={lookRooms.get(room.id)}
              o={o}
              onPress={() => open({ kind: 'room', room: room.id })}
            />
          ))}
        </View>
      ))}
      {noRoom ? (
        <View style={{ gap: 10, marginTop: 10 }}>
          <HomeHeading title={noRoom.title} count={noRoom.count} />
          <HomeLinkRow
            icon={Layers}
            title={noRoom.row}
            line={noRoom.line}
            onPress={() => open({ kind: 'tab', tab: 'devices' })}
          />
        </View>
      ) : null}
      {dashboards || onBringIn ? (
        <View style={{ gap: 10, marginTop: 10 }}>
          {dashboards ? (
            <HomeLinkRow icon={LayoutGrid} title={dashboards.title} onPress={dashboards.open} />
          ) : null}
          {onBringIn ? (
            <HomeLinkRow icon={Download} title={homeSetupWords(o.locale).bringIn.menu} onPress={onBringIn} />
          ) : null}
        </View>
      ) : null}
      {note ? <HomeQuietLine icon={switching ? Info : Eye} text={note} /> : null}
    </>
  );
}

/** A room as a card: its name and temperature, then what stands out there; it opens the room. */
function RoomCard({
  room,
  look,
  o,
  onPress,
}: {
  room: HomeRoomCardView;
  /** How many of its devices need a look (Home API 2.8). */
  look: number | undefined;
  o: HomeViewOptions;
  onPress: () => void;
}) {
  const spoken = [
    room.name,
    room.temperature,
    ...room.facts.map((f) => f.text),
    look ? homeHealthRoomLabel(look, o) : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <HomeCard>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={spoken}
        feedback="wash"
        onPress={onPress}
        style={{ minHeight: 56, paddingTop: 14, paddingBottom: 14, paddingHorizontal: 16, gap: 8 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text size={16.5} weight={700} tracking={-0.01} numberOfLines={1} style={{ flex: 1 }}>
            {room.name}
          </Text>
          {room.temperature ? (
            <Text size={19} weight={500} mono tracking={-0.02}>
              {room.temperature}
            </Text>
          ) : null}
        </View>
        {room.facts.length || look ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 5 }}>
            {room.facts.map((fact) => (
              <Fact key={fact.key} fact={fact} />
            ))}
            <RoomHealthMark count={look} o={o} />
          </View>
        ) : null}
      </Touchable>
    </HomeCard>
  );
}

/** One thing a room card says, with its icon: the bulb lit while lights are on, amber where it differs. */
function Fact({ fact }: { fact: HomeFactView }) {
  const theme = useTheme();
  const Icon = HOME_FACT_ICONS[fact.icon];
  const iconColor =
    fact.tone === 'on' ? theme.chart.chart2 : fact.tone === 'warn' ? theme.colors.warnText : theme.colors.mut;
  const textColor =
    fact.tone === 'warn' ? theme.colors.warnText : fact.tone === 'em' ? theme.colors.ink : theme.colors.ink2;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <Icon size={14} color={iconColor} strokeWidth={1.75} />
      <Text size={13} weight={fact.tone === 'em' ? 500 : 400} color={textColor}>
        {fact.text}
      </Text>
    </View>
  );
}
