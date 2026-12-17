/**
 * A room of Whombat Home on the phone (the approved room design, `RoomCards`): the dusk header with the room's picture,
 * its floor and Live, its name (a tap chooses another room of the same Home box) and its scenes, then its cards in the
 * order the person arranged (Thermostat, Blinds, Lights with All off, Readings, Switches, Climate, Power), each row
 * opening the device, and the quiet line of what Home does with them. While the Home box switches (1.2), a row's name
 * opens the device and its controls sit beside it (`controls.tsx`), and while an owner paused control the page starts with the pause card. A Home box that runs
 * automations (2.1) puts the room's scenes in the dusk header and closes the page with Automations here. Kept current by
 * the Home box's live messages while open. A room Home puts in the room pilot (2.13) opens room-first (`RoomPilot`):
 * its lights, Good night and Activity take the place of the dusk header and the Lights card; the other cards stay below.
 * Where the app was handed a handover rehearsal (the demo world), the room's line about its light routines sits under
 * its heading while they are paused or unknown (`HandoverRoomLine`).
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { homeBoxWords, homeHeaderView, homeRoomPageView, homeSectionNote } from '@whombat/client/home-box';
import { useHomeRoom } from '@whombat/client/home-box/react';
import { useHomeRoomSparks, useRoomPilotChoice } from '@whombat/client/home-box-app/react';
import { useMemo } from 'react';
import { ScrollView } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { BackBar, Screen } from '../../ui/headers';
import { Eye, Info } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { HomePauseCard, useHomeControls } from './controls';
import { HandoverRoomLine } from './HouseholdHandover';
import {
  HOME_SIDE,
  HomeNotPaired,
  HomeQuietLine,
  HomeReading,
  HomeUnreachableLine,
  useHomeOptions,
} from './parts';
import { RoomBanner, RoomCards, type RoomChoice } from './RoomCards';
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
  const { ctx, controls, card, overview } = useHomeControls(here, o);
  const view = box && room.data ? homeRoomPageView(room.data, o, ctx) : null;
  const sparks = useHomeRoomSparks(here.api, view?.cards, o);
  // The Home box's rooms, floor by floor, to switch to from the room's name.
  const floors = overview.data?.floors;
  const rooms = useMemo<RoomChoice[]>(
    () => (floors ?? []).flatMap((f) => f.rooms.map((r) => ({ id: r.id, name: r.name, floor: f.name }))),
    [floors],
  );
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

  const openDevice = (device: string) =>
    navigation.push('HomeDevice', { device, back: view?.name ?? '', ...boxParam });

  // The room's scenes: in the dusk header, or as their card under a pilot room's own heading.
  const scenes = (look: 'card' | 'dusk') =>
    rules && view ? (
      <HomeScenesHere
        rules={rules}
        room={route.params.room}
        roomName={view.name}
        scenes={room.data?.scenes ?? null}
        paused={ctx.paused}
        o={o}
        navigation={navigation}
        back={view.name}
        look={look}
      />
    ) : null;

  // Under the heading: the pause card, the cards (a pilot room's lights are the pilot's own), its automations.
  const rest = (pilot: RoomPilotState | null) => {
    if (!view || !box) return null;
    return (
      <>
        <HomePauseCard
          card={card}
          {...(inBox && {
            onSettings: () => navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name }),
          })}
        />
        <HomeUnreachableLine box={box} o={o} />
        {pilot ? scenes('card') : null}
        <RoomCards
          sparks={sparks}
          cards={pilot ? view.cards.filter((c) => c.kind !== 'lights') : view.cards}
          room={route.params.room}
          roomName={view.name}
          controls={controls}
          o={o}
          onOpen={openDevice}
        />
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
            <RoomBanner
              art={view.art}
              name={view.name}
              floor={view.floor}
              devices={view.devices}
              header={homeHeaderView(box, null, o)}
              rooms={rooms}
              current={route.params.room}
              onRoom={(next) => navigation.setParams({ room: next })}
              o={o}
            >
              {scenes('dusk')}
            </RoomBanner>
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
