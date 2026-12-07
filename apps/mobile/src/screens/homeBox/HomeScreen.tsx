/**
 * Home (docs/decisions/home.md; Whombat Home's design reference at phone width): the Home section,
 * a place everyone on this Whombat has while a Home box is paired. Its title with the Home box's state, the row of
 * Rooms · Devices · Energy · Compare (Compare's count of today's differences to explain in amber), then the tab's
 * content. Everything is read from the Home box through this Whombat and kept current by its live messages while the
 * page is open. While an owner paused control, every tab starts with the pause card. Unpaired while open, the page says
 * so and nothing of Home stays.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import {
  type HomeTab,
  type HomeTarget,
  homeBoxWords,
  homeHeaderView,
  homeTabsView,
} from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import { QUERY_ROOT } from '@whombat/client/query';
import { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { homeTabOf } from '../../data/homeSection';
import { HomeConnectionLine } from '../../homeBoxApp/ConnectionLine';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n, useMobileT } from '../../i18n';
import { useHomeHere, useHomeLive, useHomeMaySetUp } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { Settings as SettingsIcon } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { CompareTab } from './CompareTab';
import { HomePauseCard, useHomeControls } from './controls';
import { DevicesTab } from './DevicesTab';
import { EnergyTab } from './EnergyTab';
import {
  HOME_SIDE,
  HomeNotPaired,
  HomeReading,
  HomeSubLine,
  HomeTitle,
  HomeUnreachableLine,
  useHomeOptions,
} from './parts';
import { RoomsTab } from './RoomsTab';

/** Home on this Whombat, or a Home box's own Home page (`HomeBox`, inside its `HomeBoxScope`). */
type Props = NativeStackScreenProps<RootStackParamList, 'Home'>;

export function HomeScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale);
  const { t } = useMobileT();
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const qc = useQueryClient();
  const o = useHomeOptions();
  const owner = useHomeMaySetUp();
  const inBox = useHomeBoxScope();
  // Pages opened from a Home box's own pages stay that Home box's.
  const boxParam = inBox ? { homeBox: inBox.box } : {};
  const here = useHomeHere();
  useHomeLive(here);
  const box = here.box;
  const overview = useHomeOverview(here.api, box !== null);
  const { ctx, controls, card } = useHomeControls(here, o);
  const tabs = homeTabsView(overview.data, o);
  const asked = homeTabOf(route.params?.tab);
  const tab: HomeTab = tabs.some((x) => x.id === asked) ? asked : 'rooms';
  const [refreshing, setRefreshing] = useState(false);

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  // A room or a device opened from here says where it goes back to: the tab it was opened from.
  const back =
    tab === 'rooms'
      ? w.section.backToRooms
      : tab === 'devices'
        ? w.section.backToDevices
        : w.section.backToHome;
  const open = (to: HomeTarget) => {
    if (to.kind === 'tab') navigation.setParams({ tab: to.tab });
    else if (to.kind === 'room') navigation.push('HomeRoom', { room: to.room, back, ...boxParam });
    else navigation.push('HomeDevice', { device: to.device, back, ...boxParam });
  };
  const refresh = async () => {
    setRefreshing(true);
    try {
      await qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Screen>
      <BackBar
        label={route.params?.back ?? t('managed.back')}
        onPress={goBack}
        right={
          inBox ? (
            <HomeBoxSettingsButton
              label={homeBoxAppWords(rawLocale).session.settings}
              onPress={() => navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name })}
            />
          ) : (
            <PlacesButton current="home" here={w.section.placeName} />
          )
        }
      />
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
        refreshControl={
          box ? (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void refresh()}
              colors={[theme.colors.ink]}
              progressBackgroundColor={theme.colors.sf}
            />
          ) : undefined
        }
      >
        <View>
          <HomeTitle title={inBox ? inBox.name : w.section.placeName} />
          {box && !inBox ? <HomeSubLine header={homeHeaderView(box, overview.data, o)} showState /> : null}
        </View>
        {inBox ? <HomeConnectionLine here={inBox} /> : null}
        {box ? (
          <>
            <HomeTabsRow
              tabs={tabs}
              current={tab}
              label={w.tabs.label}
              onPick={(id) => navigation.setParams({ tab: id })}
            />
            <HomePauseCard
              card={card}
              onSettings={() =>
                inBox
                  ? navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name })
                  : navigation.navigate('SettingsHomeBox')
              }
            />
            {inBox ? null : <HomeUnreachableLine box={box} o={o} />}
            {tab === 'rooms' ? (
              <RoomsTab
                overview={overview}
                open={open}
                onBringIn={
                  owner
                    ? () => navigation.push('HomeBringIn', { back: w.section.backToRooms, ...boxParam })
                    : undefined
                }
                switching={ctx.switching}
                o={o}
              />
            ) : tab === 'devices' ? (
              <DevicesTab api={here.api} valuesInAll={overview.data?.values ?? null} open={open} o={o} />
            ) : tab === 'energy' ? (
              <EnergyTab api={here.api} open={open} ctx={ctx} controls={controls} o={o} />
            ) : (
              <CompareTab
                api={here.api}
                open={open}
                onSetUp={() => navigation.push('HomeMapping', { back: w.tabs.compare, ...boxParam })}
                o={o}
              />
            )}
          </>
        ) : here.status.isError ? (
          <HomeReading failed onRetry={() => void here.status.refetch()} />
        ) : here.status.isLoading ? (
          <HomeReading failed={false} onRetry={() => void here.status.refetch()} />
        ) : (
          <HomeNotPaired />
        )}
      </ScrollView>
    </Screen>
  );
}

/**
 * Rooms · Devices · Energy · Compare as the design's segmented row: the chosen tab raised on the surface, Compare's
 * count in amber after its name, every tab 44 tall.
 */
function HomeTabsRow({
  tabs,
  current,
  label,
  onPick,
}: {
  tabs: ReturnType<typeof homeTabsView>;
  current: HomeTab;
  label: string;
  onPick: (tab: HomeTab) => void;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        padding: 4,
        gap: 2,
        borderRadius: 14,
        backgroundColor: theme.colors.sf2,
      }}
    >
      {tabs.map((tab) => {
        const on = tab.id === current;
        return (
          <Touchable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={[tab.label, tab.countLabel].filter(Boolean).join(', ')}
            feedback={on ? 'none' : 'wash'}
            ringRadius={10}
            onPress={() => onPick(tab.id)}
            style={{
              flex: 1,
              minHeight: 44,
              paddingHorizontal: 4,
              borderRadius: 10,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              backgroundColor: on ? theme.colors.sf : 'transparent',
            }}
          >
            <Text
              size={14}
              weight={on ? 600 : 500}
              color={on ? theme.colors.ink : theme.colors.ink2}
              numberOfLines={1}
            >
              {tab.label}
            </Text>
            {tab.count !== null ? (
              <Text size={12} weight={600} mono color={theme.colors.warnText}>
                {String(tab.count)}
              </Text>
            ) : null}
          </Touchable>
        );
      })}
    </View>
  );
}

/** A Home box's own settings and People, where a Whombat's Home has Places: 44 square, read by its name. */
function HomeBoxSettingsButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="fade"
      ringRadius={22}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <SettingsIcon size={21} color={theme.colors.ink} strokeWidth={1.9} />
    </Touchable>
  );
}
