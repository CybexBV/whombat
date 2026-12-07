/**
 * A room of Whombat Home on the phone (Whombat Home's design reference, room at phone width): its name with its floor,
 * its devices' count and the Home box's state, four tiles (temperature, humidity, lights, power), then its devices by
 * group (Lights, Blinds, Climate, Sensors, Power), each row opening the device, and the quiet line of what Home does
 * with them. While the Home box switches (1.2), a row's name opens the device and its controls sit beside it
 * (`controls.tsx`), and while an owner paused control the page starts with the pause card. Kept current by the Home
 * box's live messages while open.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { homeBoxWords, homeHeaderView, homeRoomPageView, homeSectionNote } from '@whombat/client/home-box';
import { useHomeRoom } from '@whombat/client/home-box/react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { Eye, Info } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { useBottomRoom } from '../../ui/screenBottom';
import { HomeDeviceRow, HomePauseCard, useHomeControls } from './controls';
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

type Props = NativeStackScreenProps<RootStackParamList, 'HomeRoom'>;

export function HomeRoomScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale);
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const o = useHomeOptions();
  const here = useHomeHere();
  const inBox = useHomeBoxScope();
  useHomeLive(here);
  const box = here.box;
  const room = useHomeRoom(here.api, route.params.room, box !== null);
  const { ctx, controls, card } = useHomeControls(here, o);
  const view = box && room.data ? homeRoomPageView(room.data, o, ctx) : null;
  // Pages opened from a Home box's own pages stay that Home box's.
  const boxParam = route.params.homeBox ? { homeBox: route.params.homeBox } : {};
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home'));

  return (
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
            <RefreshControl
              refreshing={room.isRefetching}
              onRefresh={() => void room.refetch()}
              colors={[theme.colors.ink]}
              progressBackgroundColor={theme.colors.sf}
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
        ) : (
          <>
            <View>
              <HomeTitle title={view.name} />
              <HomeSubLine
                parts={[{ text: view.floor }, { text: view.devices }]}
                header={homeHeaderView(box, null, o)}
              />
            </View>
            <HomePauseCard
              card={card}
              onSettings={() =>
                inBox
                  ? navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name })
                  : navigation.navigate('SettingsHomeBox')
              }
            />
            <HomeUnreachableLine box={box} o={o} />
            {view.tiles.length ? <HomeTiles tiles={view.tiles} /> : null}
            {[...view.columns[0], ...view.columns[1]].map((group) => (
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
                      note={row.differs ? w.room.differsFromHa : null}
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
            <HomeQuietLine icon={ctx.switching ? Info : Eye} text={homeSectionNote(ctx.switching, o)} />
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
