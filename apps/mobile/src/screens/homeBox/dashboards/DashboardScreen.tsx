/**
 * A Home dashboard in the phone app, in Whombat Home's own look (HOM-287). Home opens on the person's start dashboard
 * when they chose one (else the built-in dashboard). On a tab page the nav row has the pencil for who may change it and ⋯ with
 * Manage dashboards and Settings (and Rooms and devices where Home's bar of places isn't under it); under it the dashboard's name is the title, with a menu of the
 * others and Manage dashboards, then the date line and the mode, then underlined tabs. Every other page is
 * pushed: Back to the first page, named after it, its title and its line. The dashboard has no bar of its own: under
 * a start dashboard is Home's (`HomePlacesBar.tsx`). From Home API 2.15
 * each page is read on its own. Tabs and linked rooms are read ahead. While a room's page is on its way,
 * its layout and known readings are shown without controls. From 2.40 a scene's button whose player steps
 * ask the person asks first (`HomeSceneMedia.tsx`), and one with player steps says so.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { type HomeViewOptions, homeBoxWords } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type DashBarItem,
  type DashboardView,
  type DashSectionView,
  dashBar,
  dashboardClockBand,
  dashboardDateLine,
  dashboardLightingBand,
  dashboardSnapshot,
  dashboardWidgetRooms,
  dashGreeting,
  dashHead,
  dashMayChange,
  dashPage,
  dashResolves,
  dashRoomPreview,
  dashSections,
  dashValueNames,
  homeBoxAppWords,
  homeDashboardPagesSpoken,
  homeDashboardsSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  useHomeDashboard,
  useHomeDashboardAct,
  useHomeDashboardLive,
  useHomeDashboardPrefetch,
  useHomeDashboards,
  useHomeRoomPageWarmup,
  useHomeScenes,
  useVisibleDashboardSections,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef } from 'react';
import { FlatList, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../../../data/toast';
import type { HomeBoxHere } from '../../../homeBoxApp/here';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import type { RootStackParamList } from '../../../navigation/routes';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { BackBar, Screen } from '../../../ui/headers';
import { ChevronDown, Ellipsis, Pencil } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { WhombatLogo } from '../../../ui/WhombatLogo';
import { useHomeBack, useHomePlaceAgain, useHomePlacesBar, useRoomOverBar } from '../HomePlacesBar';
import { HomeSceneAskSheet, useHomeScenePlace, useHomeSceneRowsById } from '../HomeSceneMedia';
import { useHomeOptions } from '../parts';
import { useHomeScreenInSight } from '../useHomeScreenInSight';
import { DashboardNotice } from './DashboardNotice';
import { luminousColors } from './luminous';
import { DASH_SIDE, DashMenu, DashQuiet } from './parts';
import {
  DASH_ROW_GAP,
  type DashCtx,
  DashDateLine,
  type DashRow,
  DashRowView,
  DashSections,
  dashPreviewRows,
  dashRows,
} from './sections';

type Nav = NativeStackScreenProps<RootStackParamList, 'HomeBox'>['navigation'];

/** The space between a page's rows: none inside a card that goes on over the next row. */
const RowGap = ({ leadingItem }: { leadingItem?: DashRow }) =>
  leadingItem?.open ? null : <View style={{ height: DASH_ROW_GAP }} />;

/** The Home box these pages are about, when it speaks Home API 2.14; null elsewhere. */
export function useDashboardsHere(): HomeBoxHere | null {
  const here = useHomeBoxScope();
  if (!here || here.view.notYours) return null;
  const api = here.state.phase === 'open' ? here.state.api : (here.version ?? null);
  return api && homeDashboardsSpoken(api) ? here : null;
}

/**
 * A Home box's start: the person's start dashboard, or `fallback` (Home as it was) when they have none, the Home box
 * doesn't speak 2.14 or the list was never read. A tab asked for by name always opens Home as it was.
 */
export function HomeBoxStart({
  navigation,
  page,
  tab,
  fallback,
}: {
  navigation: Nav;
  page: string | undefined;
  tab: string | undefined;
  fallback: ReactNode;
}) {
  const scope = useHomeBoxScope();
  const here = useDashboardsHere();
  const asked = here !== null && tab === undefined;
  const list = useHomeDashboards(here?.app ?? null, asked);
  // A list that failed after it was read (a refresh whose session didn't open) keeps the start it had.
  const start = asked ? list.data?.start : null;
  if (here && start)
    return (
      <DashboardScreen
        here={here}
        id={start}
        pageKey={page ?? null}
        asStart
        navigation={navigation}
        fallback={fallback}
      />
    );
  // While the dashboard list hasn't arrived yet (first-ever cold connect with no cached snapshot), avoid mounting the
  // fallback Home screen hidden underneath so we don't fire its 6-RPC waterfall (overview/favourites/mode/presence/pause/targets).
  const waiting = asked && here?.state.phase === 'open' && !list.isError && !list.data;
  // Opening the app before the saved copy is read: which Home API this box speaks, so whether it has a start dashboard
  // and which tabs its Home page has, isn't known yet. Wait for the copy or the first try rather than draw Home as it
  // was and swap it. A try that failed shows Home as it was, also while the next one connects.
  const unknown =
    scope !== null &&
    !scope.view.notYours &&
    scope.state.phase === 'connecting' &&
    (scope.version ?? null) === null &&
    !scope.away?.failed;
  if (waiting || unknown) return <Screen>{null}</Screen>;
  return <View style={{ flex: 1 }}>{fallback}</View>;
}

/** One dashboard, on the page `pageKey` (its first without one). */
export function DashboardScreen({
  here,
  id,
  pageKey,
  asStart,
  navigation,
  fallback,
  back,
}: {
  here: HomeBoxHere;
  id: string;
  pageKey: string | null;
  asStart: boolean;
  navigation: Nav;
  fallback?: ReactNode;
  /** The “‹ …” label of a dashboard pushed from somewhere else. */
  back?: string;
}) {
  const o = useHomeOptions();
  const w = homeDashboardWords(o.locale);
  const apiVersion = here.state.phase === 'open' ? here.state.api : (here.version ?? null);
  const paged = Boolean(apiVersion && homeDashboardPagesSpoken(apiVersion));
  const read = useHomeDashboard(here.app, id, true, paged ? { page: pageKey } : null);
  const live = useHomeDashboardLive(read, here.state, pageKey);
  if (!read.data) {
    if (read.isError && asStart && fallback) return <>{fallback}</>;
    return (
      <Screen>
        {back ? <BackBar label={back} onPress={() => navigation.goBack()} /> : null}
        <View style={{ padding: DASH_SIDE, gap: 12 }}>
          {read.isError ? (
            <>
              <DashQuiet text={w.page.failed} />
              <Button label={w.page.retry} onPress={() => void read.refetch()} />
            </>
          ) : (
            <DashQuiet text={w.page.loading} />
          )}
        </View>
      </Screen>
    );
  }
  return (
    <Dashboard
      here={here}
      view={live ? read.data : dashboardSnapshot(read.data)}
      live={live}
      pageKey={pageKey}
      o={o}
      asStart={asStart}
      paged={paged}
      read={read}
      navigation={navigation}
      {...(back !== undefined && { back })}
    />
  );
}

function Dashboard({
  here,
  view,
  live,
  pageKey,
  o,
  asStart,
  paged,
  read,
  navigation,
  back,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  live: boolean;
  pageKey: string | null;
  o: HomeViewOptions;
  asStart: boolean;
  /** Each page is read on its own (Home API 2.15). */
  paged: boolean;
  /** The page's own read, so an old page says from when it is. */
  read: ReturnType<typeof useHomeDashboard>;
  navigation: Nav;
  back?: string;
}) {
  const theme = useTheme();
  const bottomRoom = useRoomOverBar(useSafeAreaInsets().bottom);
  const list = useRef<FlatList<DashRow>>(null);
  useHomePlaceAgain(() => list.current?.scrollToOffset({ offset: 0, animated: true }));
  const w = homeDashboardWords(o.locale);
  const overview = useHomeOverview(here.api);
  const lights = overview.data?.tiles.lights;
  const lightsOn = lights?.on;
  const lightsOf = lights?.of;
  const lightsRooms = lights?.rooms;
  const homeLights = useMemo(
    () =>
      lightsOn !== undefined && lightsOf !== undefined
        ? { on: lightsOn, of: lightsOf, ...(lightsRooms !== undefined ? { rooms: lightsRooms } : {}) }
        : null,
    [lightsOn, lightsOf, lightsRooms],
  );
  const names = useMemo(() => dashValueNames(view), [view]);
  const page = dashPage(view, pageKey);
  const first = view.dashboard.pages[0];
  const id = view.dashboard.id;
  // Another page's answer can supply readings but never the controls for this page.
  const ready = dashResolves(view, pageKey);
  const rooms = overview.data ?? null;
  const rawSections = useMemo(
    () => (page && ready ? dashSections({ view, page, homeLights, overview: rooms, o }) : []),
    [view, page, ready, homeLights, rooms, o],
  );
  const sections = useVisibleDashboardSections(
    rawSections,
    view,
    overview.isError ? undefined : lightsOn,
    here.app,
    here.state,
  );
  const still =
    !ready ||
    !live ||
    overview.dataUpdatedAt <= 1 ||
    overview.isError ||
    rooms?.mode !== 'switching' ||
    !!rooms.pause?.paused;
  const place = useHomeScenePlace();
  const { press, act, ask, answer, dimmers } = useHomeDashboardAct(
    still ? null : here.app,
    names,
    still ? undefined : place.options,
    sections,
  );
  // From 2.40 the scenes' rows say which buttons also use players and screens, and hold what a press asks about.
  const sceneButtons = place.spoken && sections.some((s) => s.kind === 'scenes');
  const scenes = useHomeScenes(here.app, undefined, sceneButtons);
  const sceneRows = useHomeSceneRowsById(scenes.data);
  const readAhead = useHomeDashboardPrefetch(here.app, id, paged && here.state.phase === 'open');
  const firstKey = first?.key;
  const prefetch = useCallback(
    (key: string) => readAhead(key === firstKey ? null : key),
    [readAhead, firstKey],
  );
  const visible = useHomeScreenInSight();
  useHomeRoomPageWarmup(view, pageKey, visible && live && ready && paged && !!page, prefetch);

  // A page of this dashboard: the tabs change in place; the others open over this one, with Back to it.
  const setPage = (key: string) =>
    navigation.setParams({ page: key === first?.key ? undefined : key } as never);
  const open = (key: string) => {
    if (key === page?.key) return;
    navigation.push('HomeBoxDashboard', { box: here.box, dashboard: id, page: key, back: page?.title ?? '' });
  };
  // The first page in the default dashboard's look: the lights hero and the rooms as tiles, from the overview read above.
  const roomGroups = useMemo(
    () => sections.filter((s): s is Extract<DashSectionView, { kind: 'rooms' }> => s.kind === 'rooms'),
    [sections],
  );
  const onFirst = page !== null && page.key === first?.key;
  const clock = onFirst || page?.bar ? dashboardClockBand(sections) : null;
  const lifted = clock ?? (rooms && (onFirst || page?.bar) ? dashboardLightingBand(sections) : null);
  const openRoom = (room: string) =>
    navigation.push('HomeRoom', { room, back: page?.title || view.dashboard.name, homeBox: here.box });
  const widgetRooms = useMemo(() => dashboardWidgetRooms(view, rooms), [view, rooms]);
  const mayChange = dashMayChange({ shared: view.dashboard.shared, mine: view.mine }, here.role);
  const ctx: DashCtx = {
    peopleActive: true,
    homeLightsOn: lightsOn,
    ...(mayChange
      ? {
          configureWidget: () =>
            navigation.push('HomeBoxDashboardEdit', { box: here.box, dashboard: id, page: page?.key }),
        }
      : {}),
    widgetRooms,
    view,
    o,
    w,
    app: here.app,
    api: here.api,
    act: (key, what) => void act(key, what),
    press,
    dimmers,
    open,
    prefetch,
    canSetMode: live && ready && !!here.role,
    still,
    ...(sceneButtons && scenes.data ? { sceneRows } : {}),
    ...((onFirst || lifted) && rooms
      ? {
          luminous: {
            overview: rooms,
            groups: roomGroups,
            openRoom,
            hero: sections.find((s) => s.kind === 'chips' && s.tiles.some((t) => t.lights))?.key,
          },
        }
      : {}),
  };

  // A tap that didn't go says so once. What All off and a scene left undone is said beside their buttons.
  const told = useRef<typeof press>(null);
  useEffect(() => {
    if (!press || press === told.current) return;
    told.current = press;
    if (press.state === 'paused') showToast(w.page.paused);
    else if (press.state === 'failed') showToast(w.page.failedAct);
    else if (press.state === 'not_confirmed')
      showToast(homeBoxWords(o.locale).control.notConfirmedNote.other);
  }, [press, w, o.locale]);
  const rows = useMemo(() => {
    if (!page) return [];
    if (!ready) return dashPreviewRows(dashRoomPreview({ view, page, homeLights, overview: rooms, o }));
    return dashRows(lifted ? sections.filter((s) => s !== lifted) : sections);
  }, [page, ready, view, homeLights, rooms, o, sections, lifted]);

  const current = page?.key ?? '';
  const bar = dashBar(view, current, homeLights);
  const head = page ? dashHead(view, page, homeLights, o) : null;
  const greeting = dashGreeting(sections);
  const headerLine =
    !ready && rows.length > 0 ? (
      <DashQuiet text={w.page.loading} />
    ) : greeting ? (
      <DashDateLine section={greeting} ctx={ctx} />
    ) : null;
  const placesBar = useHomePlacesBar();
  const notice = (
    <DashboardNotice
      here={here}
      overview={overview}
      read={read}
      o={o}
      open={(to) => {
        const from = { box: here.box, back: view.dashboard.name };
        if (to === 'control') navigation.push('HomeBoxSettings', { ...from, section: 'control' });
        else if (to === 'people') navigation.push('HomeBoxPeople', from);
        // Over the bar Rooms is a place of this same page, as its own tab opens it.
        else if (placesBar) navigation.setParams({ tab: 'rooms', page: undefined });
        else navigation.push('HomeBox', { ...from, tab: 'rooms' });
      }}
    />
  );
  // The first page and the tabs are drawn under the dashboard's name; every other page is pushed.
  const tabPage = !head || head.tab;
  // The tabs' other pages, read ahead once this one is here, so a tap on a tab opens at once.
  const barKeys = bar.map((b) => b.key).join(' ');
  useEffect(() => {
    if (!visible || !tabPage || !ready || !live) return;
    for (const key of barKeys.split(' ')) if (key && key !== current) prefetch(key);
  }, [visible, tabPage, ready, live, barKeys, current, prefetch]);

  return (
    <Screen>
      <NavRow
        here={here}
        view={view}
        o={o}
        navigation={navigation}
        edit={mayChange && tabPage}
        page={current}
        backTo={
          // A dashboard pushed over another screen (a room card, a page row, the menu) goes back to it; on the start
          // dashboard a pushed page goes back to the first page.
          !asStart && (back !== undefined || !tabPage)
            ? {
                label: back || head?.back || w.top.back,
                // Opened from a link with nothing under it: its first page.
                go: () => (navigation.canGoBack() ? navigation.goBack() : setPage(first?.key ?? '')),
              }
            : asStart && !tabPage
              ? { label: head?.back || w.top.back, go: () => setPage(first?.key ?? '') }
              : null
        }
      />
      {/* A page may list up to 96 lights: a list draws only the rows on screen. */}
      <FlatList<DashRow>
        ref={list}
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: DASH_SIDE,
          paddingTop: tabPage ? 0 : 6,
          paddingBottom: 28 + bottomRoom,
        }}
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={ctx}
        initialNumToRender={12}
        windowSize={9}
        renderItem={({ item }) => <DashRowView row={item} ctx={ctx} />}
        ItemSeparatorComponent={RowGap}
        ListHeaderComponent={
          tabPage ? (
            <View>
              {lifted ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <WhombatLogo product="home" height={25} />
                  <View style={{ flex: 1 }}>
                    <DashboardName here={here} view={view} o={o} navigation={navigation} />
                    {!greeting ? (
                      <Text size={13} color={theme.colors.mut}>
                        {w.top.home}
                        {clock
                          ? o.timeZone
                            ? ` · ${o.timeZone.split('/').at(-1)?.replaceAll('_', ' ')}`
                            : ''
                          : ` · ${dashboardDateLine(o)}`}
                      </Text>
                    ) : null}
                  </View>
                </View>
              ) : (
                <DashboardName here={here} view={view} o={o} navigation={navigation} />
              )}
              {headerLine}
              {/* Above the picture, which on these pages stands above the tabs. */}
              {lifted ? notice : null}
              {lifted ? (
                <View style={{ marginTop: 14 }}>
                  <DashSections sections={[lifted]} ctx={ctx} />
                </View>
              ) : null}
              {bar.length > 1 ? (
                <Tabs
                  bar={bar}
                  label={w.top.pagesLabel}
                  lightsOn={(n) => w.rooms.lightsOn(n)}
                  onPressIn={prefetch}
                  onPress={setPage}
                />
              ) : null}
              {lifted ? null : notice}
            </View>
          ) : head ? (
            <View style={{ gap: 4 }}>
              <Text size={28} weight={700} tracking={-0.02} accessibilityRole="header">
                {head.title}
              </Text>
              {head.line.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14 }}>
                  {head.line.map((part) => (
                    <Text key={part} size={14} lh={1.45} color={theme.colors.mut}>
                      {part}
                    </Text>
                  ))}
                </View>
              ) : null}
              {headerLine}
              {notice}
            </View>
          ) : null
        }
        ListHeaderComponentStyle={{ marginBottom: 18 }}
        ListEmptyComponent={
          !page ? (
            <View style={{ gap: 12 }}>
              <DashQuiet text={w.page.noPage} />
              <Button label={first?.title ?? w.top.back} onPress={() => setPage(first?.key ?? '')} />
            </View>
          ) : (
            <DashQuiet text={ready ? w.page.empty : w.page.loading} />
          )
        }
      />
      <HomeSceneAskSheet ask={still ? null : ask} answer={answer} o={o} />
    </Screen>
  );
}

/** The dashboard's name as the title: it opens a menu of the other dashboards and Manage dashboards. */
function DashboardName({
  here,
  view,
  o,
  navigation,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  o: HomeViewOptions;
  navigation: Nav;
}) {
  const theme = useTheme();
  const w = homeDashboardWords(o.locale);
  const list = useHomeDashboards(here.app);
  const others = (list.data?.dashboards ?? []).filter((d) => d.id !== view.dashboard.id);
  return (
    <DashMenu
      label={view.dashboard.name}
      title={w.top.menuLabel}
      items={[
        ...others.map((d) => ({
          id: d.id,
          title: d.name,
          onPick: () =>
            navigation.push('HomeBoxDashboard', {
              box: here.box,
              dashboard: d.id,
              back: view.dashboard.name,
            }),
        })),
        {
          id: 'manage',
          title: w.top.manage,
          separated: others.length > 0,
          onPick: () => navigation.push('HomeBoxDashboards', { box: here.box, back: view.dashboard.name }),
        },
      ]}
      style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 }}
    >
      <Text size={28} weight={700} tracking={-0.02} accessibilityRole="header" numberOfLines={1}>
        {view.dashboard.name}
      </Text>
      <ChevronDown size={22} color={theme.colors.mut} />
    </DashMenu>
  );
}

/** Underlined tabs stay reachable at large text sizes and on small phones. */
export function Tabs({
  bar,
  label,
  lightsOn,
  onPressIn,
  onPress,
}: {
  bar: readonly DashBarItem[];
  label: string;
  lightsOn: (n: number) => string;
  onPressIn: (key: string) => void;
  onPress: (key: string) => void;
}) {
  const theme = useTheme();
  const c = luminousColors(theme);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{ marginTop: 10, borderBottomWidth: 1, borderBottomColor: theme.colors.line }}
      contentContainerStyle={{ flexGrow: 1, justifyContent: 'space-between', gap: 18 }}
    >
      {bar.map((b) => (
        <Touchable
          key={b.key}
          accessibilityRole="tab"
          accessibilityLabel={b.count ? `${b.title}, ${lightsOn(b.count)}` : b.title}
          accessibilityState={{ selected: b.current }}
          onPressIn={() => onPressIn(b.key)}
          onPress={() => onPress(b.key)}
          feedback="wash"
          ringRadius={9}
          style={{
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 5,
            paddingHorizontal: 2,
            borderBottomWidth: 2,
            borderBottomColor: b.current ? c.lit : 'transparent',
          }}
          testID={`dash-tab-${b.key}`}
        >
          <Text
            size={14}
            weight={b.current ? 600 : 500}
            color={b.current ? theme.colors.ink : theme.colors.ink2}
            numberOfLines={1}
          >
            {b.title}
          </Text>
          {b.count ? (
            <Text
              size={11}
              mono
              color={c.lit}
              style={{
                paddingHorizontal: 5,
                paddingVertical: 2,
                borderRadius: 6,
                backgroundColor: c.litCard,
              }}
            >
              {String(b.count)}
            </Text>
          ) : null}
        </Touchable>
      ))}
    </ScrollView>
  );
}

/** The nav row: the pencil (on a tab page, for who may change it) and ⋯; Back on a pushed page. */
function NavRow({
  here,
  view,
  o,
  navigation,
  edit,
  page,
  backTo,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  o: HomeViewOptions;
  navigation: Nav;
  edit: boolean;
  /** The page shown, so Edit opens on it. */
  page: string;
  backTo: { label: string; go: () => void } | null;
}) {
  const theme = useTheme();
  const w = homeDashboardWords(o.locale);
  const id = view.dashboard.id;
  const bar = useHomePlacesBar();
  // Home is the first page there: Android's Back goes to it from another page before it leaves.
  useHomeBack(
    navigation,
    bar && page !== view.dashboard.pages[0]?.key ? () => navigation.setParams({ page: undefined }) : null,
  );
  const right = (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      {edit ? (
        <Touchable
          accessibilityLabel={w.top.edit}
          onPress={() =>
            navigation.push('HomeBoxDashboardEdit', { box: here.box, dashboard: id, page: page || undefined })
          }
          feedback="wash"
          ringRadius={22}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <Pencil size={20} color={theme.colors.ink2} />
        </Touchable>
      ) : null}
      <DashMenu
        label={w.top.menuLabel}
        title={view.dashboard.name}
        items={[
          ...(bar
            ? []
            : [
                {
                  id: 'rooms',
                  title: w.top.roomsDevices,
                  onPick: () =>
                    navigation.push('HomeBox', { box: here.box, tab: 'rooms', back: view.dashboard.name }),
                },
              ]),
          {
            id: 'manage',
            title: w.top.manage,
            onPick: () => navigation.push('HomeBoxDashboards', { box: here.box, back: view.dashboard.name }),
          },
          {
            id: 'settings',
            title: homeBoxAppWords(o.locale).session.settings,
            separated: true,
            onPick: () => navigation.push('HomeBoxSettings', { box: here.box, back: view.dashboard.name }),
          },
        ]}
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <Ellipsis size={22} color={theme.colors.ink2} />
      </DashMenu>
    </View>
  );
  if (backTo) return <BackBar label={backTo.label} onPress={backTo.go} right={right} />;
  return (
    <View
      style={{
        height: 52,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        paddingHorizontal: DASH_SIDE - 8,
      }}
    >
      {right}
    </View>
  );
}
