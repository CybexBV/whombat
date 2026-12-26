/**
 * Home (docs/decisions/home.md; Whombat Home's design reference at phone width): the Home section,
 * a place everyone on this Whombat has while a Home box is paired. Its title with the Home box's state, the row of
 * Rooms · Devices · Energy · Compare (Compare's count of today's differences to explain in amber; a Home box that runs
 * automations adds Automations after Energy, and the row scrolls sideways once its tabs don't fit), then the tab's
 * content. A Home box's own page at Home API 2.13 (docs/design-handoff/home-everywhere/) has Home, Rooms, Routines,
 * Energy and Activity in the bar under it (`HomePlacesBar.tsx`) instead of that row. Rooms starts with Rooms · Devices
 * (and Compare where the Home box has it), and Routines with the automations, so every link that names one of those
 * still opens it; Settings stays in the header. Everything is read from the Home box through this Whombat and kept current by its live messages while the
 * page is open. While an owner paused control, every tab starts with the pause card. On a Home box's own page, Rooms
 * starts with the move from Home Assistant's card while there is one, and while Home listens (Shadow) that card stands
 * for the pause there. Unpaired while open, the page says so and nothing of Home stays.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import { type HomeTarget, homeBoxWords, homeHeaderView, homeTabsView } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  HOUSEHOLD_PLACES,
  type HomeOverview,
  type HouseholdLink,
  homeBoxAppWords,
  homeChannelSetupOffered,
  homeDashboardWords,
  homeDiscoverySpoken,
  homeHouseholdWords,
  homeMoveSpoken,
  householdSpoken,
} from '@whombat/client/home-box-app';
import { useHomeMoveReadsNote } from '@whombat/client/home-box-app/react';
import { QUERY_ROOT } from '@whombat/client/query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, ScrollView, View } from 'react-native';
import { type HomeHouseholdTab, homeHouseholdTabOf, homeTabOf } from '../../data/homeSection';
import { HomeConnectionLine } from '../../homeBoxApp/ConnectionLine';
import { useHomeDevice } from '../../homeBoxApp/device';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { HomeMoveCard } from '../../homeBoxApp/moveOutside';
import { HomePasskeySignInPart } from '../../homeBoxApp/PasskeyPart';
import { useI18n, useMobileT } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { House, Settings as SettingsIcon } from '../../ui/icons';
import { PlaceState } from '../../ui/place';
import { ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { ActivityTab } from './ActivityTab';
import { AutomationsTab } from './AutomationsTab';
import { CompareTab } from './CompareTab';
import { HomePauseCard, useHomeControls } from './controls';
import { DevicesTab } from './DevicesTab';
import { useDashboardsHere } from './dashboards/DashboardScreen';
import { EnergyTab } from './EnergyTab';
import { EverydayOfflinePart, EverydaySetupPart } from './Everyday';
import { RoomsManageCard } from './HomeManageModals';
import { HomeModesCards } from './HomeModesCards';
import { homePlaceOf, useHomePlaceAgain, useRoomOverBar } from './HomePlacesBar';
import { HomeSpeechButton } from './HomeSpeech';
import { HouseholdEnergyPart } from './HouseholdEnergyCard';
import { HouseholdHomeTab } from './HouseholdHomeTab';
import type { HouseholdBase } from './householdHere';
import {
  HOME_SIDE,
  HomeNotPaired,
  HomeReading,
  HomeSubLine,
  HomeTitle,
  HomeUnreachableLine,
  useHomeOptions,
} from './parts';
import { HomeFavourites, HomeLightsOff } from './QuickAccess';
import { useRoomPilotHere } from './RoomPilot';
import { RoomsTab } from './RoomsTab';
import { RoutinesTab } from './RoutinesTab';
import { HomeScenesHere } from './RulesInRooms';
import { useHomeRulesHere, useHomeStillInHa } from './rulesHere';
import { TabsFade } from './TabsFade';

/** Home on this Whombat, or a Home box's own Home page (`HomeBox`, inside its `HomeBoxScope`). */
type Props = NativeStackScreenProps<RootStackParamList, 'Home'> & { root?: boolean };

export function HomeScreen({ navigation, route, root }: Props) {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale);
  const { t } = useMobileT();
  const bottomRoom = useRoomOverBar(useBottomRoom());
  const qc = useQueryClient();
  // The page's scroll, so a tab can take the person to a part of itself far down (Templates and helpers).
  const page = useRef<ScrollView>(null);
  const toTop = () => page.current?.scrollTo({ y: 0, animated: true });
  useHomePlaceAgain(toTop);
  const o = useHomeOptions();
  const inBox = useHomeBoxScope();
  // A Home box at 2.14 or later: Rooms has the way into its dashboards, also for someone without a start.
  const dashboardsHere = useDashboardsHere();
  const homeDevice = useHomeDevice();
  // Pages opened from a Home box's own pages stay that Home box's.
  const boxParam = inBox ? { homeBox: inBox.box } : {};
  const here = useHomeHere();
  useHomeLive(here);
  // The Home box doesn't know this phone yet: nothing here can be read, so the page says why and what to do instead.
  const notYours = inBox?.view.notYours === true;
  const box = notYours ? null : here.box;
  const overview = useHomeOverview(here.api, box !== null);
  const { ctx, controls, card } = useHomeControls(here, o);
  // A Home box that runs automations (2.1): the Automations tab, scene buttons, and the 2.1 words.
  const rules = useHomeRulesHere();
  const stillInHa = useHomeStillInHa(rules);
  // A Home box's own page at 2.13 starts with the household's places; older ones and a Whombat's Home keep today's.
  const pilotHere = useRoomPilotHere();
  const household = inBox !== null && !notYours && householdSpoken(pilotHere.minor);
  // From Home API 2.23 the move has no Compare: Home only reads until Take over.
  const compare =
    !inBox || !homeMoveSpoken(inBox.version ?? (inBox.state.phase === 'open' ? inBox.state.api : null));
  const tabs = homeTabsOf(overview.data, { ...o, rules: rules !== null }, household).filter(
    (t) => compare || t.id !== 'compare',
  );
  const named = household ? homeHouseholdTabOf(route.params?.tab) : homeTabOf(route.params?.tab);
  // The automations are the first part of Routines there: a link that names them opens Routines. One to Compare opens
  // Rooms once the home has none, as the bar says.
  const asked =
    household && named === 'automations' ? 'routines' : named === 'compare' && !compare ? 'rooms' : named;
  const tab: HomeHouseholdTab = tabs.some((x) => x.id === asked) ? asked : household ? 'home' : 'rooms';
  // The bar under the page has the five places, so the row keeps only the parts of Rooms.
  const row = household
    ? homePlaceOf(tab) === 'rooms'
      ? tabs.filter((t) => homePlaceOf(t.id) === 'rooms')
      : []
    : tabs;
  // Another tab opens at its top, as a page of its own would, however it was chosen (the row, a link in a tab, a
  // notice). A redraw, or coming back from a room, a device or an automation and its editor, leaves the page where it
  // was. Before the frame is drawn, so the new tab never shows at the old one's height.
  const shownTab = useRef(tab);
  useLayoutEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    page.current?.scrollTo({ y: 0, animated: false });
  }, [tab]);
  // A Home box says where the move from Home Assistant stands; while Home only reads until Take over, its card stands
  // for the pause on Rooms (control rests until then).
  const move = inBox ? (overview.data as HomeOverview | undefined) : undefined;
  const listening = tab === 'rooms' && move?.migration?.state === 'shadow' && move.pause?.reason === 'shadow';
  // While Home only reads until Take over (2.23), the move's line closes Rooms.
  const reads = useHomeMoveReadsNote(
    inBox?.app ?? null,
    inBox ? (inBox.version ?? (inBox.state.phase === 'open' ? inBox.state.api : null)) : null,
    inBox?.role,
    move?.migration?.state,
    o,
  );
  const [refreshing, setRefreshing] = useState(false);
  const canDiscover =
    inBox?.powers.setUp && inBox.state.phase === 'open' && homeDiscoverySpoken(inBox.state.api);
  // The owner of a Home box at 2.25: channel review and their own MQTT and ESPHome devices.
  const setupChannels =
    inBox &&
    homeChannelSetupOffered(inBox.state.phase === 'open' ? inBox.state.api : inBox.version, inBox.role)
      ? () => navigation.push('HomeBoxChannels', { box: inBox.box, back: w.tabs.devices })
      : undefined;
  const overviewFloors = (overview.data?.floors ?? []).map((f) => ({ id: f.id, name: f.name }));
  const roomNames = useMemo(
    () => new Map((overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => [r.id, r.name] as const))),
    [overview.data],
  );
  const isHomeEmpty =
    Boolean(overview.data?.floors.every((f) => f.rooms.length === 0)) && overview.data?.noRoom.devices === 0;

  const goBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else if (!inBox) navigation.navigate('Tabs');
  };
  // A room or a device opened from here says where it goes back to: the tab it was opened from.
  const back =
    tab === 'rooms'
      ? w.section.backToRooms
      : tab === 'devices'
        ? w.section.backToDevices
        : w.section.backToHome;
  const connectors = () => {
    if (inBox && canDiscover)
      navigation.push('HomeBoxSettings', {
        box: inBox.box,
        section: 'connectors',
        addHomeDevice: true,
        back,
      });
  };
  const open = (to: HomeTarget) => {
    if (to.kind === 'tab') navigation.setParams({ tab: to.tab });
    else if (to.kind === 'room') navigation.push('HomeRoom', { room: to.room, back, ...boxParam });
    else navigation.push('HomeDevice', { device: to.device, back, ...boxParam });
  };
  // Where a household row or notice leads: a place of this page, a room or Settings.
  const go = (to: HouseholdLink) => {
    if (!to) return;
    if (to.kind === 'room') navigation.push('HomeRoom', { room: to.room, back, ...boxParam });
    else if (to.place !== 'settings') navigation.setParams({ tab: to.place });
    else if (inBox) navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name });
  };
  const base: HouseholdBase | null =
    household && inBox
      ? {
          here: pilotHere,
          phase: inBox.state.phase,
          reconnect: () => inBox.connection.retry(),
          o,
          rooms: roomNames,
          pauseShown: !listening && card !== null,
          go,
        }
      : null;
  const refresh = async () => {
    setRefreshing(true);
    try {
      await qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
    } finally {
      setRefreshing(false);
    }
  };

  const automations =
    rules && inBox ? (
      <AutomationsTab
        rules={rules}
        o={o}
        navigation={navigation}
        homeBox={inBox.box}
        scrollTo={(y) => page.current?.scrollTo({ y, animated: true })}
      />
    ) : null;
  const modes =
    tab === 'rooms' && inBox ? (
      <HomeModesCards
        here={inBox}
        o={o}
        onSettings={() =>
          navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name, section: 'details' })
        }
      />
    ) : null;
  const settings = inBox ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <HomeSpeechButton here={inBox} compact={!root} />
      <HomeBoxSettingsButton
        label={homeBoxAppWords(rawLocale).session.settings}
        onPress={() => navigation.push('HomeBoxSettings', { box: inBox.box, back: inBox.name })}
      />
    </View>
  ) : undefined;
  return (
    <Screen>
      {root ? (
        <View
          style={{
            minHeight: 52,
            justifyContent: 'center',
            alignItems: 'flex-end',
            paddingHorizontal: HOME_SIDE - 8,
          }}
        >
          {settings}
        </View>
      ) : (
        <BackBar label={route.params?.back ?? t('managed.back')} onPress={goBack} right={settings} />
      )}
      <ScrollView
        ref={page}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
        refreshControl={
          box ? <ThemedRefreshControl refreshing={refreshing} onRefresh={() => void refresh()} /> : undefined
        }
      >
        <View>
          <HomeTitle title={inBox ? inBox.name : w.section.placeName} />
          {box && !inBox ? <HomeSubLine header={homeHeaderView(box, overview.data, o)} showState /> : null}
        </View>
        {inBox && !notYours ? <HomeConnectionLine here={inBox} /> : null}
        {inBox && !notYours ? <EverydayOfflinePart here={inBox} o={o} /> : null}
        {inBox && notYours ? (
          <View style={{ gap: 16 }}>
            <PlaceState
              kind="empty"
              icon={House}
              title={inBox.view.line}
              line={inBox.view.detail}
              action={{
                label: homeBoxAppWords(rawLocale).session.notYoursAdd,
                onPress: () => navigation.push('HomeBoxAdd', undefined),
              }}
            />
            {/* The person's passkey lets this phone in, at home without the internet too. */}
            <HomePasskeySignInPart here={inBox} device={homeDevice} />
          </View>
        ) : box ? (
          <>
            {row.length ? (
              <HomeTabsRow
                tabs={row}
                current={tab}
                label={household ? homeHouseholdWords(rawLocale).nav.rooms : w.tabs.label}
                onPick={(id) => navigation.setParams({ tab: id })}
                tall={household}
              />
            ) : null}
            <HomePauseCard
              card={listening ? null : card}
              {...(inBox && {
                onSettings: () =>
                  navigation.push('HomeBoxSettings', {
                    section: 'control',
                    box: inBox.box,
                    back: inBox.name,
                  }),
              })}
            />
            {inBox ? null : <HomeUnreachableLine box={box} o={o} />}
            {inBox && tab === (household ? 'home' : 'rooms') ? (
              <EverydaySetupPart
                here={inBox}
                overview={move}
                ctx={ctx}
                controls={controls}
                go={{
                  people: () => navigation.push('HomeBoxPeople', { box: inBox.box, back: inBox.name }),
                  discover: canDiscover ? connectors : null,
                  rooms: () => navigation.setParams({ tab: 'rooms' }),
                  routine: rules
                    ? (rule) =>
                        rule
                          ? navigation.push('HomeRule', { rule, back: inBox.name, homeBox: inBox.box })
                          : navigation.push('HomeRuleEdit', { back: inBox.name, homeBox: inBox.box })
                    : null,
                }}
                o={o}
              />
            ) : null}
            {tab === 'rooms' && inBox ? <HomeMoveCard here={inBox} overview={move} /> : null}
            {/* With a place of its own for Home, Rooms starts with the rooms; these cards come after them. */}
            {household ? null : modes}
            {tab === 'rooms' ? (
              <RoomsTab
                overview={overview}
                open={open}
                dashboards={
                  dashboardsHere
                    ? {
                        title: homeDashboardWords(rawLocale).top.manage,
                        open: () =>
                          navigation.push('HomeBoxDashboards', {
                            box: dashboardsHere.box,
                            back: w.section.backToRooms,
                          }),
                      }
                    : null
                }
                manage={
                  canDiscover && inBox ? (
                    <RoomsManageCard
                      here={inBox}
                      floors={overviewFloors}
                      empty={isHomeEmpty}
                      onDiscover={connectors}
                    />
                  ) : null
                }
                switching={ctx.switching}
                rules={stillInHa}
                reads={reads}
                favourites={
                  <HomeFavourites
                    open={open}
                    paused={ctx.paused || !ctx.reachable}
                    roomNames={roomNames}
                    o={o}
                  />
                }
                floorEnd={(floor) => <HomeLightsOff where={{ floor: floor.id }} name={floor.name} o={o} />}
                scenes={
                  rules ? (
                    <HomeScenesHere
                      rules={rules}
                      room={null}
                      roomName={null}
                      paused={ctx.paused}
                      o={o}
                      navigation={navigation}
                      back={rules.home}
                    />
                  ) : null
                }
                o={o}
              />
            ) : base && tab === 'home' ? (
              <HouseholdHomeTab
                base={base}
                show={route.params?.show}
                overview={overview.data}
                canSwitch={
                  overview.dataUpdatedAt > 1 &&
                  !overview.isError &&
                  overview.data?.mode === 'switching' &&
                  !overview.data.pause?.paused
                }
              />
            ) : base && tab === 'routines' ? (
              <>
                {automations}
                <RoutinesTab base={base} rules={rules} />
              </>
            ) : base && tab === 'activity' ? (
              <ActivityTab base={base} rules={rules} />
            ) : tab === 'automations' && automations ? (
              automations
            ) : tab === 'devices' ? (
              <DevicesTab
                api={here.api}
                valuesInAll={overview.data?.values ?? null}
                open={open}
                onDiscover={canDiscover ? connectors : undefined}
                onSetup={setupChannels}
                o={o}
              />
            ) : tab === 'energy' ? (
              <>
                {base ? <HouseholdEnergyPart base={base} api={here.api} /> : null}
                <EnergyTab
                  api={here.api}
                  open={open}
                  ctx={ctx}
                  controls={controls}
                  o={o}
                  onDiscover={canDiscover ? connectors : undefined}
                />
              </>
            ) : (
              <CompareTab
                api={here.api}
                open={open}
                onSetUp={() => navigation.push('HomeMapping', { back: w.tabs.compare, ...boxParam })}
                o={o}
              />
            )}
            {household ? modes : null}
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

/** A tab of the row: its words, and Compare's count of today's differences to explain. */
interface HomeTabItem {
  id: HomeHouseholdTab;
  label: string;
  count: number | null;
  countLabel: string | null;
}

/**
 * What the page can show: today's Rooms · Devices · Energy · (Automations ·) Compare, or on a Home box at 2.13 Home,
 * Rooms, Routines, Energy and Activity first, then Devices, Automations and Compare where the Home box has them.
 */
function homeTabsOf(
  overview: Parameters<typeof homeTabsView>[0],
  o: Parameters<typeof homeTabsView>[1] & object,
  household: boolean,
): HomeTabItem[] {
  const today = homeTabsView(overview, o);
  if (!household) return today;
  const nav = homeHouseholdWords(o.locale).nav;
  const places: HomeTabItem[] = HOUSEHOLD_PLACES.map((id) => ({
    id,
    label: nav[id],
    count: null,
    countLabel: null,
  }));
  return [...places, ...today.filter((t) => t.id !== 'rooms' && t.id !== 'energy')];
}

/**
 * The tabs as the design's segmented row: the chosen tab raised on the surface, Compare's count in amber after its
 * name, every tab 44 tall (48 on a Home box at 2.13, the household reference's phone target). Once the tabs don't fit
 * it scrolls sideways, each tab as wide as its word, the chosen one kept in view and the edge faded where more tabs are.
 */
function HomeTabsRow({
  tabs,
  current,
  label,
  onPick,
  tall = false,
}: {
  tabs: readonly HomeTabItem[];
  current: HomeHouseholdTab;
  label: string;
  onPick: (tab: HomeHouseholdTab) => void;
  tall?: boolean;
}) {
  const theme = useTheme();
  const scroll = useRef<ScrollView>(null);
  const spots = useRef(new Map<HomeHouseholdTab, { x: number; width: number }>());
  const [frame, setFrame] = useState({ view: 0, content: 0, x: 0 });
  const [laidOut, setLaidOut] = useState(0);
  // The chosen tab scrolls into view: when it changes, and once the row knows where its tabs are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `laidOut` says the spots were measured
  useEffect(() => {
    const spot = spots.current.get(current);
    if (!spot || frame.view === 0) return;
    if (spot.x < frame.x) scroll.current?.scrollTo({ x: Math.max(0, spot.x - 24), animated: true });
    else if (spot.x + spot.width > frame.x + frame.view)
      scroll.current?.scrollTo({ x: spot.x + spot.width - frame.view + 24, animated: true });
  }, [current, frame.view, laidOut]);
  const fadeLeft = frame.x > 1;
  const fadeRight = frame.content > 0 && frame.x + frame.view < frame.content - 1;
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{ borderRadius: 14, backgroundColor: theme.colors.sf2, overflow: 'hidden' }}
    >
      <ScrollView
        ref={scroll}
        horizontal
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={32}
        onLayout={(e: LayoutChangeEvent) => {
          const view = e.nativeEvent.layout.width;
          setFrame((f) => (f.view === view ? f : { ...f, view }));
        }}
        onContentSizeChange={(content: number) =>
          setFrame((f) => (f.content === content ? f : { ...f, content }))
        }
        onScroll={(e) => {
          const x = e.nativeEvent.contentOffset.x;
          setFrame((f) => (Math.abs(f.x - x) < 1 ? f : { ...f, x }));
        }}
        contentContainerStyle={{ flexGrow: 1, padding: 4, gap: 2 }}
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
              onLayout={(e: LayoutChangeEvent) => {
                const { x, width } = e.nativeEvent.layout;
                spots.current.set(tab.id, { x, width });
                setLaidOut((n) => n + 1);
              }}
              style={{
                flexGrow: 1,
                minHeight: tall ? 48 : 44,
                paddingHorizontal: 12,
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
      </ScrollView>
      {fadeLeft ? <TabsFade side="left" color={theme.colors.bg} /> : null}
      {fadeRight ? <TabsFade side="right" color={theme.colors.bg} /> : null}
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
