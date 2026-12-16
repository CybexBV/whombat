/**
 * A Home dashboard in the phone app. Home opens on the person's start dashboard when they chose one (else Home as it
 * was); its nav row has the dashboard's name with a menu of the others and Manage dashboards, the pencil for who may
 * change it, and ⋯ with Rooms and devices, Manage dashboards and Settings. Every other page has Back to the first
 * page, named after it. The pages with `bar` float as a pill bar at the bottom, 14 from the sides. From Home API 2.15
 * each page is read on its own (HOM-267): the bar's pages are read ahead, and a page as a finger presses its link;
 * until a page's answer comes, the frame stays and only its sections wait. While the home moves from Home Assistant
 * (Home API 2.22) the owner's taps on a light Home can't reach itself go through Home Assistant by its row's route, each
 * once, and what came of one that didn't simply go is said; below 2.22 the page is as it was.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type DashboardView,
  type DashLightView,
  type DashSectionView,
  dashBar,
  dashHead,
  dashLightsOffNote,
  dashMayChange,
  dashPage,
  dashResolves,
  dashSceneNote,
  dashSections,
  dashValueNames,
  homeBoxAppWords,
  homeDashboardPagesSpoken,
  homeDashboardsSpoken,
  homeDashboardWords,
  homeMoveInPressNote,
  homeMoveInSpoken,
} from '@whombat/client/home-box-app';
import {
  useHomeDashboard,
  useHomeDashboardAct,
  useHomeDashboardPrefetch,
  useHomeDashboards,
  useHomeMoveInTaps,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../../../data/toast';
import type { HomeBoxHere } from '../../../homeBoxApp/here';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { MoveAsk } from '../../../homeBoxApp/MoveQuestion';
import type { RootStackParamList } from '../../../navigation/routes';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { tint } from '../../../ui/glanceColors';
import { BackBar, Screen } from '../../../ui/headers';
import { ChevronDown, Ellipsis, Pencil } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { useHomeOptions } from '../parts';
import { Aic, DASH_ICONS, DASH_SIDE, DashMenu, DashQuiet, useAccent } from './parts';
import { type DashCtx, type DashRow, DashRowView, dashRows } from './sections';

type Nav = NativeStackScreenProps<RootStackParamList, 'HomeBox'>['navigation'];

/** The Home box these pages are about, when it speaks Home API 2.14; null elsewhere. */

/** The space between a page's rows, as between its sections. */
const RowGap = () => <View style={{ height: 10 }} />;

/** Every value the page's lights name (each light's own, its switch's and its level's), for their move-in routes. */
function pageLightValues(sections: readonly DashSectionView[]): string[] {
  const out = new Set<string>();
  const add = (l: DashLightView) => {
    for (const v of [l.key, l.switch?.value, l.dim?.value]) if (v) out.add(v);
  };
  for (const s of sections) {
    if (s.kind === 'lights') for (const l of [...s.lights, ...(s.all?.lights ?? [])]) add(l);
    if (s.kind === 'all_lights') for (const l of s.lights) add(l);
  }
  return [...out];
}

export function useDashboardsHere(): HomeBoxHere | null {
  const here = useHomeBoxScope();
  if (!here || here.view.notYours) return null;
  const api = here.state.phase === 'open' ? here.state.api : (here.version ?? null);
  return api && homeDashboardsSpoken(api) ? here : null;
}

/**
 * A Home box's start: the person's start dashboard, or `fallback` (Home as it was) when they have none, the Home box
 * doesn't speak 2.14 or the list can't be read. A tab asked for by name always opens Home as it was.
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
  const here = useDashboardsHere();
  const asked = here !== null && tab === undefined;
  const list = useHomeDashboards(here?.app ?? null, asked);
  const start = asked && !list.isError ? list.data?.start : null;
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
  if (waiting) return <Screen>{null}</Screen>;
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
      view={read.data}
      pageKey={pageKey}
      o={o}
      asStart={asStart}
      paged={paged}
      navigation={navigation}
      {...(back !== undefined && { back })}
    />
  );
}

function Dashboard({
  here,
  view,
  pageKey,
  o,
  asStart,
  paged,
  navigation,
  back,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  pageKey: string | null;
  o: HomeViewOptions;
  asStart: boolean;
  /** Each page is read on its own (Home API 2.15). */
  paged: boolean;
  navigation: Nav;
  back?: string;
}) {
  const theme = useTheme();
  const accent = useAccent();
  const insets = useSafeAreaInsets();
  const w = homeDashboardWords(o.locale);
  const overview = useHomeOverview(here.api);
  const lightsOn = overview.data?.tiles.lights.on;
  const lightsOf = overview.data?.tiles.lights.of;
  const homeLights = useMemo(
    () => (lightsOn !== undefined && lightsOf !== undefined ? { on: lightsOn, of: lightsOf } : null),
    [lightsOn, lightsOf],
  );
  const names = useMemo(() => dashValueNames(view), [view]);
  const page = dashPage(view, pageKey);
  const first = view.dashboard.pages[0];
  const id = view.dashboard.id;
  // The page's own answer, or another page's standing in while it comes: then only the frame is drawn.
  const ready = dashResolves(view, pageKey);
  const sections = useMemo(
    () => (page && ready ? dashSections({ view, page, homeLights, o }) : []),
    [view, page, ready, homeLights, o],
  );
  // While the home moves from Home Assistant (2.22): the routes of the owner's taps on this page's lights, read for the
  // lights it shows. Anyone else's taps, and every tap below 2.22, are Home's own as before.
  const apiVersion = here.state.phase === 'open' ? here.state.api : (here.version ?? null);
  const moveIn = homeMoveInSpoken(apiVersion);
  const lightValues = useMemo(() => (moveIn ? pageLightValues(sections) : []), [moveIn, sections]);
  const taps = useHomeMoveInTaps(here.app, lightValues, here.role, moveIn && here.state.phase === 'open');
  const { press, act } = useHomeDashboardAct(here.app, names, taps);
  const readAhead = useHomeDashboardPrefetch(here.app, id, paged);
  const firstKey = first?.key;
  const prefetch = useCallback(
    (key: string) => readAhead(key === firstKey ? null : key),
    [readAhead, firstKey],
  );

  // A page of this dashboard: the bar's pages change in place; the others open over this one, with Back to it.
  const setPage = (key: string) =>
    navigation.setParams({ page: key === first?.key ? undefined : key } as never);
  const open = (key: string) => {
    if (key === page?.key) return;
    navigation.push('HomeBoxDashboard', { box: here.box, dashboard: id, page: key, back: page?.title ?? '' });
  };
  const ctx: DashCtx = {
    view,
    o,
    w,
    app: here.app,
    api: here.api,
    act: (key, what) => void act(key, what),
    press,
    open,
    prefetch,
    still: here.state.phase !== 'open',
    moveIn,
    taps,
  };

  // A tap that didn't go says so once.
  const told = useRef<typeof press>(null);
  useEffect(() => {
    if (!press || press === told.current) return;
    told.current = press;
    if (press.state === 'paused') showToast(w.page.paused);
    else if (press.state === 'failed') showToast(w.page.failedAct);
    else if (press.state === 'done' && press.lightsOff) {
      // All off went, but a light or two didn't switch off: name them.
      const note = dashLightsOffNote(press.lightsOff, o);
      if (note) showToast(note);
    } else if (press.state === 'done' && press.scene) {
      // The scene went partly: what wasn't set and what didn't report back, by name.
      const note = dashSceneNote(press.scene, o);
      if (note) showToast(note);
    } else {
      // Through Home Assistant without its confirmation, refused and why, or only shown here and why (2.22).
      const note = homeMoveInPressNote(press, o);
      if (note) showToast(note);
    }
    // A light Home Assistant switched shows its row's last reading: read the rows again to show the confirmed one.
    if (press.state !== 'sending' && taps?.rows.has(press.key)) taps.stale();
  }, [press, w, o, taps]);
  const rows = useMemo(() => dashRows(sections), [sections]);

  const current = page?.key ?? '';
  const bar = dashBar(view, current, homeLights);
  const head = page ? dashHead(view, page, homeLights, o) : null;
  const showBar = bar.length > 1;
  const onFirst = !page || head?.first === true;
  // The bar's other pages, read ahead once this one is here, so a tap on the bar opens at once.
  const barKeys = bar.map((b) => b.key).join(' ');
  useEffect(() => {
    if (!ready) return;
    for (const key of barKeys.split(' ')) if (key && key !== current) prefetch(key);
  }, [ready, barKeys, current, prefetch]);

  return (
    <Screen>
      <NavRow
        here={here}
        view={view}
        o={o}
        navigation={navigation}
        backTo={
          // A dashboard pushed over another screen (a room tile, a page row, the menu) goes back to it, whatever page
          // its bar moved to; the start dashboard goes back to its first page.
          !asStart
            ? back !== undefined || !onFirst
              ? {
                  label: back || head?.back || w.top.back,
                  // Opened from a link with nothing under it: its first page.
                  go: () => (navigation.canGoBack() ? navigation.goBack() : setPage(first?.key ?? '')),
                }
              : null
            : onFirst
              ? null
              : { label: head?.back ?? w.top.back, go: () => setPage(first?.key ?? '') }
        }
      />
      {/* A page may list up to 96 lights: a list draws only the rows on screen. */}
      <FlatList<DashRow>
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: DASH_SIDE,
          paddingTop: 6,
          paddingBottom: (showBar ? 96 : 28) + insets.bottom,
        }}
        data={page && ready ? rows : []}
        keyExtractor={(row) => row.key}
        extraData={ctx}
        initialNumToRender={12}
        windowSize={9}
        renderItem={({ item }) => <DashRowView row={item} ctx={ctx} />}
        ItemSeparatorComponent={RowGap}
        ListHeaderComponent={
          head && !head.first ? (
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 4 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={28} weight={700} tracking={-0.02} accessibilityRole="header">
                  {head.title}
                </Text>
                {head.line ? (
                  <Text size={14} color={theme.colors.mut} style={{ marginTop: 4 }}>
                    {head.line}
                  </Text>
                ) : null}
              </View>
              <View>
                <Aic icon={DASH_ICONS[head.icon]} size={52} iconSize={24} color={accent(head.accent)} />
                {head.lit ? (
                  <View
                    style={{
                      position: 'absolute',
                      right: -2,
                      top: -2,
                      width: 10,
                      height: 10,
                      borderRadius: 5,
                      borderWidth: 2,
                      borderColor: theme.colors.bg,
                      backgroundColor: theme.chart.chart2,
                    }}
                  />
                ) : null}
              </View>
            </View>
          ) : null
        }
        ListHeaderComponentStyle={head && !head.first ? { marginBottom: 10 } : undefined}
        ListFooterComponent={
          // A dashboard brought in from Home Assistant: help to make it more like the old one, from its shape alone
          // (owners and admins with their own Whombat's Chat, from 2.22), below its first page.
          moveIn && onFirst && ready && view.dashboard.madeBy === 'bring_in' ? (
            <View style={{ marginTop: 16 }} testID="dash-move-help">
              <MoveAsk
                start={{ kind: 'dashboard' }}
                layout={{
                  pages: view.dashboard.pages,
                  madeBy: view.dashboard.madeBy,
                  missing: view.missing.length,
                }}
              />
            </View>
          ) : null
        }
        ListEmptyComponent={
          !page ? (
            <View style={{ gap: 12 }}>
              <DashQuiet text={w.page.noPage} />
              <Button label={first?.title ?? w.top.back} onPress={() => setPage(first?.key ?? '')} />
            </View>
          ) : !ready ? (
            <DashQuiet text={w.page.loading} />
          ) : (
            <DashQuiet text={w.page.empty} />
          )
        }
      />
      {showBar ? (
        <View
          accessibilityRole="tablist"
          accessibilityLabel={w.top.pagesLabel}
          style={{
            position: 'absolute',
            left: 14,
            right: 14,
            bottom: Math.max(14, insets.bottom),
            flexDirection: 'row',
            padding: 6,
            gap: 4,
            borderRadius: 24,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
            shadowColor: '#000',
            shadowOpacity: 0.18,
            shadowRadius: 18,
            shadowOffset: { width: 0, height: 8 },
            elevation: 8,
          }}
        >
          {bar.map((b) => {
            const Icon = DASH_ICONS[b.icon];
            const color = b.current ? accent(b.accent) : theme.colors.ink2;
            return (
              <Touchable
                key={b.key}
                accessibilityRole="tab"
                accessibilityLabel={b.count ? `${b.title}, ${w.chips.lights(b.count)}` : b.title}
                accessibilityState={{ selected: b.current }}
                onPressIn={() => prefetch(b.key)}
                onPress={() => setPage(b.key)}
                feedback="wash"
                ringRadius={18}
                style={{
                  flex: 1,
                  minHeight: 52,
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  borderRadius: 18,
                  backgroundColor: b.current ? tint(accent(b.accent), 0.14) : 'transparent',
                }}
              >
                <View>
                  <Icon size={20} color={color} strokeWidth={1.75} />
                  {b.count ? (
                    <View
                      style={{
                        position: 'absolute',
                        top: -6,
                        right: -12,
                        minWidth: 18,
                        height: 18,
                        paddingHorizontal: 4,
                        borderRadius: 9,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: theme.chart.chart2,
                      }}
                    >
                      <Text size={11} weight={700} color={theme.colors.btnfg}>
                        {String(b.count)}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text size={11.5} weight={b.current ? 600 : 500} color={color} numberOfLines={1}>
                  {b.title}
                </Text>
              </Touchable>
            );
          })}
        </View>
      ) : null}
    </Screen>
  );
}

/** The nav row: the name with its menu, the pencil and ⋯ on the first page; Back to it on the others. */
function NavRow({
  here,
  view,
  o,
  navigation,
  backTo,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  o: HomeViewOptions;
  navigation: Nav;
  backTo: { label: string; go: () => void } | null;
}) {
  const theme = useTheme();
  const w = homeDashboardWords(o.locale);
  const list = useHomeDashboards(here.app);
  const id = view.dashboard.id;
  const others = (list.data?.dashboards ?? []).filter((d) => d.id !== id);
  const manage = () => navigation.push('HomeBoxDashboards', { box: here.box, back: view.dashboard.name });
  const mayChange = dashMayChange({ shared: view.dashboard.shared, mine: view.mine }, here.role);
  const more = (
    <DashMenu
      label={w.top.menuLabel}
      title={view.dashboard.name}
      items={[
        {
          id: 'rooms',
          title: w.top.roomsDevices,
          onPick: () =>
            navigation.push('HomeBox', { box: here.box, tab: 'rooms', back: view.dashboard.name }),
        },
        { id: 'manage', title: w.top.manage, onPick: manage },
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
  );
  if (backTo) return <BackBar label={backTo.label} onPress={backTo.go} right={more} />;
  return (
    <View
      style={{
        height: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: DASH_SIDE - 8,
      }}
    >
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
          { id: 'manage', title: w.top.manage, separated: others.length > 0, onPick: manage },
        ]}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 8 }}
      >
        <Text size={17} weight={600}>
          {view.dashboard.name}
        </Text>
        <ChevronDown size={16} color={theme.colors.mut} />
      </DashMenu>
      <View style={{ flex: 1 }} />
      {mayChange ? (
        <Touchable
          accessibilityLabel={w.top.edit}
          onPress={() => navigation.push('HomeBoxDashboardEdit', { box: here.box, dashboard: id })}
          feedback="wash"
          ringRadius={22}
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <Pencil size={20} color={theme.colors.ink2} />
        </Touchable>
      ) : null}
      {more}
    </View>
  );
}
