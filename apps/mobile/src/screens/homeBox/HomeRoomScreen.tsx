/**
 * A room of Whombat Home on the phone (Whombat Home's design reference, room at phone width): its name with its floor,
 * its devices' count and the Home box's state, four tiles (temperature, humidity, lights, power), then its devices by
 * group (Lights, Blinds, Climate, Sensors, Power), each row opening the device, and the quiet line of what Home does
 * with them. While the Home box switches (1.2), a row's name opens the device and its controls sit beside it
 * (`controls.tsx`), and while an owner paused control the page starts with the pause card. A Home box that runs
 * automations (2.1) puts the room's scenes under the tiles and closes the page with Automations here. Kept current by
 * the Home box's live messages while open. A room Home puts in the room pilot (2.13) opens room-first (`RoomPilot`):
 * its lights, Good night and Activity take the place of the title and the Lights group; everything else stays below.
 * Where the app was handed a handover rehearsal (the demo world), the room's line about its light routines sits under
 * its heading while they are paused or unknown (`HandoverRoomLine`).
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { homeBoxWords, homeHeaderView, homeRoomPageView, homeSectionNote } from '@whombat/client/home-box';
import { useHomeRoom } from '@whombat/client/home-box/react';
import { useRoomPilotChoice } from '@whombat/client/home-box-app/react';
import { ScrollView, View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { BackBar, Screen } from '../../ui/headers';
import { Eye, Info } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { HomeDeviceRow, HomePauseCard, useHomeControls } from './controls';
import { HandoverRoomLine } from './HouseholdHandover';
import {
  HOME_GROUP_ICONS,
  HOME_SIDE,
  HomeCard,
  HomeCardHead,
  HomeNotPaired,
  HomeQuietLine,
  HomeReading,
  HomeRow,
  HomeSubLine,
  HomeTiles,
  HomeTitle,
  HomeUnreachableLine,
  useHomeOptions,
} from './parts';
import { HomeLightsOff } from './QuickAccess';
import { RoomPilotHost, RoomPilotSection, type RoomPilotState, useRoomPilotHere } from './RoomPilot';
import { HomeRoomRulesHere, HomeScenesHere } from './RulesInRooms';
import { useHomeRulesHere, useHomeStillInHa } from './rulesHere';

type Props = NativeStackScreenProps<RootStackParamList, 'HomeRoom'>;

export function HomeRoomScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale);
  const bottomRoom = useBottomRoom();
  const o = useHomeOptions();
  const here = useHomeHere();
  const inBox = useHomeBoxScope();
  useHomeLive(here);
  const box = here.box;
  const room = useHomeRoom(here.api, route.params.room, box !== null);
  const { ctx, controls, card } = useHomeControls(here, o);
  const view = box && room.data ? homeRoomPageView(room.data, o, ctx) : null;
  // A Home box that runs automations (2.1): the room's scenes, its automations, and the 2.1 words.
  const rules = useHomeRulesHere();
  const stillInHa = useHomeStillInHa(rules);
  const note = homeSectionNote(ctx.switching, { ...o, rules: stillInHa });
  // Pages opened from a Home box's own pages stay that Home box's.
  const boxParam = route.params.homeBox ? { homeBox: route.params.homeBox } : {};
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home'));
  // A Home box that puts this room in the room pilot (2.13); every other room, and every older Home box, keeps the page.
  const pilotHere = useRoomPilotHere();
  const pilotChoice = useRoomPilotChoice(pilotHere, route.params.room);

  // What stays of today's page under a pilot room: everything but its lights, which the pilot's own page shows.
  const rest = (pilot: RoomPilotState | null) => {
    if (!view || !box) return null;
    const tiles = pilot ? view.tiles.filter((t) => t.id !== 'lights') : view.tiles;
    return (
      <>
        <HomePauseCard
          card={card}
          {...(inBox && {
            onSettings: () => navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name }),
          })}
        />
        <HomeUnreachableLine box={box} o={o} />
        {!pilot && room.data?.tiles.lights ? (
          <HomeLightsOff where={{ room: route.params.room }} name={view.name} o={o} />
        ) : null}
        {tiles.length ? <HomeTiles tiles={tiles} /> : null}
        {rules ? (
          <HomeScenesHere
            rules={rules}
            room={route.params.room}
            roomName={view.name}
            scenes={room.data?.scenes ?? null}
            paused={ctx.paused}
            o={o}
            navigation={navigation}
            back={view.name}
          />
        ) : null}
        {[...view.columns[0], ...view.columns[1]]
          .filter((group) => !pilot || group.group !== 'lights')
          .map((group) => (
            <HomeCard key={group.group}>
              <HomeCardHead
                icon={HOME_GROUP_ICONS[group.group]}
                lit={group.lit}
                title={group.title}
                sub={group.sub}
              />
              {group.rows.map((row, i) =>
                ctx.switching ? (
                  <HomeDeviceRow
                    key={row.id}
                    first={i === 0}
                    row={row}
                    controls={controls}
                    differsNote={w.room.differsFromHa}
                    onOpen={() =>
                      navigation.push('HomeDevice', { device: row.id, back: view.name, ...boxParam })
                    }
                  />
                ) : (
                  <HomeRow
                    key={row.id}
                    first={i === 0}
                    name={row.name}
                    where={row.where}
                    note={
                      [row.differs ? w.room.differsFromHa : null, row.health?.label]
                        .filter(Boolean)
                        .join(' · ') || null
                    }
                    noteWarn
                    value={row.value}
                    valueSub={row.sub}
                    off={row.off}
                    warn={row.differs}
                    onPress={() =>
                      navigation.push('HomeDevice', { device: row.id, back: view.name, ...boxParam })
                    }
                  />
                ),
              )}
            </HomeCard>
          ))}
        {rules && inBox ? (
          <HomeRoomRulesHere
            rules={rules}
            room={route.params.room}
            o={o}
            navigation={navigation}
            homeBox={inBox.box}
            back={view.name}
            onAll={() =>
              navigation.navigate({
                name: 'HomeBox',
                params: { box: inBox.box, tab: 'automations' },
                merge: true,
              })
            }
          />
        ) : null}
        {note ? <HomeQuietLine icon={ctx.switching ? Info : Eye} text={note} /> : null}
      </>
    );
  };

  const page = (pilot: RoomPilotState | null) => (
    <Screen>
      <BackBar
        label={route.params.back ?? w.section.backToHome}
        onPress={goBack}
        right={<PlacesButton current="home" here={view?.name ?? w.section.placeName} />}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
        refreshControl={
          box ? (
            <ThemedRefreshControl
              refreshing={room.isRefetching}
              onRefresh={() => {
                void room.refetch();
                if (pilot) void pilot.retry();
              }}
            />
          ) : undefined
        }
      >
        {!box ? (
          here.status.isLoading ? (
            <HomeReading failed={false} onRetry={() => void here.status.refetch()} />
          ) : here.status.isError ? (
            <HomeReading failed onRetry={() => void here.status.refetch()} />
          ) : (
            <HomeNotPaired />
          )
        ) : !view ? (
          <HomeReading failed={room.isError} onRetry={() => void room.refetch()} />
        ) : pilot ? (
          <RoomPilotSection
            pilot={pilot}
            roomName={view.name}
            floor={view.floor}
            locale={o.locale}
            top={<HandoverRoomLine room={route.params.room} />}
          >
            {rest(pilot)}
          </RoomPilotSection>
        ) : (
          <>
            <View>
              <HomeTitle title={view.name} />
              <HomeSubLine
                parts={[{ text: view.floor }, { text: view.devices }]}
                header={homeHeaderView(box, null, o)}
              />
            </View>
            <HandoverRoomLine room={route.params.room} />
            {rest(null)}
          </>
        )}
      </ScrollView>
    </Screen>
  );

  return pilotChoice === 'pilot' ? (
    <RoomPilotHost here={pilotHere} room={route.params.room} roomName={view?.name ?? ''} o={o}>
      {page}
    </RoomPilotHost>
  ) : (
    page(null)
  );
}
