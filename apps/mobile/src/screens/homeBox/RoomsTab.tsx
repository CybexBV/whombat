/**
 * Home → Rooms on the phone (Whombat Home's design reference, rooms at phone width): the five tiles (two across, the
 * fifth across the card), each floor with its rooms as cards (the name, its temperature in mono, what stands out:
 * lights in the lit orange while on, blinds, humidity, someone here, power, a door or window, a value that differs in
 * amber), the devices in no room as one row that opens Devices, from Home API 2.14 Manage dashboards (the way into them
 * for someone without a start dashboard), and the quiet line of what Home does with the devices (it only watches, or
 * from 1.2 it switches them; while Home only reads until Take over, the move's line). A Home box that runs automations
 * (2.1) puts the whole home's scenes under the tiles, and its line goes once Home Assistant runs none of what Home
 * brought in. From Home API 2.13, where Home has its own start, the rooms come first: scenes, favourites and managing the
 * home follow them. A floor folds by its heading, and rooms without devices are one line (`RoomsFloors`).
 */
import {
  type HealthCounts,
  type HomeFactView,
  type HomeRoomTileView,
  type HomeTarget,
  type HomeViewOptions,
  homeHealthRoomLabel,
  homeNoRoomView,
  homeSectionNote,
  type Overview,
  overviewTiles,
} from '@whombat/client/home-box';
import { homeDiscoverySpoken, homeFoldFloorsView, householdSpoken } from '@whombat/client/home-box-app';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Eye, Info, Layers, LayoutGrid } from '../../ui/icons';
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
import { FloorSection, useFloorFolds } from './RoomsFloors';

export function RoomsTab({
  overview,
  open,
  dashboards = null,
  manage = null,
  switching = false,
  rules = null,
  reads = null,
  scenes = null,
  favourites = null,
  floorEnd,
  o,
}: {
  /** The `overview` read (its data, whether it failed, and reading it again). */
  overview: { data: Overview | undefined; isError: boolean; refetch: () => unknown };
  open: (to: HomeTarget) => void;
  /** Manage dashboards (Home API 2.14), for everyone: its words and where it goes. */
  dashboards?: { title: string; open: () => void } | null;
  /** First-run discovery / direct room management controls (Home API 2.5). */
  manage?: ReactNode;
  /** The Home box switches (1.2): the closing line says so. */
  switching?: boolean;
  /** The Home box runs automations (2.1): whether Home Assistant still runs any Home brought in. */
  rules?: { stillInHa: boolean } | null;
  /** While Home only reads until Take over (Home API 2.23): the move's line, which closes Rooms instead. */
  reads?: string | null;
  /** The whole home's scenes: under the tiles, or after the rooms where those come first. */
  scenes?: ReactNode;
  /** The person's favourites (2.8): first, or after the rooms where those come first. */
  favourites?: ReactNode;
  /** What stands beside a floor's heading where it has lights: its “All off” (2.8). */
  floorEnd?: (floor: { id: string; name: string }) => ReactNode;
  o: HomeViewOptions;
}) {
  const data = overview.data;
  // From 2.8 the overview counts the devices needing a look.
  const counts = (data as { health?: HealthCounts } | undefined)?.health;
  const health = useHomeHealthHere(counts);
  const here = useHomeBoxScope();
  const { folds, set: setFold } = useFloorFolds(here?.box ?? 'own', data?.floors ?? []);
  if (!data) return <HomeReading failed={overview.isError} onRetry={() => void overview.refetch()} />;
  const version = here?.version ?? (here?.state.phase === 'open' ? here.state.api : null);
  const canManage = !!here?.powers.setUp && homeDiscoverySpoken(version);
  const floors = homeFoldFloorsView(data, { manage: canManage, folds }, o);
  // Where Home has its own start, Rooms is for the rooms: they come before the rest. A home without devices keeps its
  // first steps on top.
  const roomsFirst = householdSpoken(version?.major === 2 ? version.minor : null) && data.devices > 0;
  const noRoom = homeNoRoomView(data, o);
  const note = homeSectionNote(switching, { ...o, rules, reads });
  const lookRooms = healthRooms(health);
  return (
    <>
      {roomsFirst ? null : favourites}
      <HomeTiles tiles={overviewTiles(data, o)} onOpen={(tile) => (tile.to ? open(tile.to) : undefined)} />
      <HomeHealthCard counts={counts} health={health} open={open} o={o} />
      {roomsFirst ? null : manage}
      {roomsFirst ? null : scenes}
      {floors.map((floor) => (
        <FloorSection
          key={floor.id}
          floor={floor}
          onOpen={(on) => setFold(floor.id, on)}
          openRoom={(room) => open({ kind: 'room', room })}
          end={floorEnd && floor.hasLights ? floorEnd({ id: floor.id, name: floor.name }) : null}
        >
          {floor.rooms.map((room) => (
            <RoomCard
              key={room.id}
              room={room}
              look={lookRooms.get(room.id)}
              o={o}
              onPress={() => open({ kind: 'room', room: room.id })}
            />
          ))}
        </FloorSection>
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
      {roomsFirst ? scenes : null}
      {roomsFirst ? favourites : null}
      {roomsFirst ? manage : null}
      {dashboards ? (
        <View style={{ gap: 10, marginTop: 10 }}>
          <HomeLinkRow icon={LayoutGrid} title={dashboards.title} onPress={dashboards.open} />
        </View>
      ) : null}
      {note ? <HomeQuietLine icon={switching && !reads ? Info : Eye} text={note} /> : null}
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
  room: HomeRoomTileView;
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
