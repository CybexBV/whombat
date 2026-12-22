/**
 * A dashboard on the web, in Whombat Home's own look (Home API 2.14; docs/design-handoff/home-dashboards/, HOM-287):
 * Home opens on the person's start dashboard when they have one, with “Rooms and devices” one tap away; any dashboard
 * they may see opens at `dashboards/<id>`. On a tab page the dashboard's name is the title, with its menu (the other
 * dashboards and Manage), Rooms and devices and the pencil at its end; the date line under it; then its tabs, underlined on
 * every screen. Every other page is pushed: Back to the first
 * page, named after it, its title and its line. From Home API 2.15 each page is read on its own. Read tabs and
 * linked rooms ahead and show what the dashboard already knows about a room while its own answer comes.
 */

import { Link, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import { type HomeViewOptions, homeBoxWords } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import type { DashboardView } from '@whombat/client/home-box-app';
import {
  dashBar,
  dashboardClockBand,
  dashboardDateLine,
  dashboardLightingBand,
  dashboardSnapshot,
  dashboardWidgetRooms,
  dashGreeting,
  dashHead,
  dashLayoutWords,
  dashLightSummary,
  dashMayChange,
  dashPage,
  dashResolves,
  dashSections,
  dashValueNames,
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
  useVisibleDashboardSections,
} from '@whombat/client/home-box-app/react';
import {
  Battery,
  Blinds,
  ChevronDown,
  ChevronLeft,
  Cpu,
  EvCharger,
  Fan,
  House,
  Layers,
  Lightbulb,
  Monitor,
  Moon,
  PanelsTopLeft,
  Pencil,
  Plug,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Thermometer,
  Users,
  Zap,
} from 'lucide-react';
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { useTheme } from '../../app/theme';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useThemeWords } from '../../i18n/localeWords';
import { SceneAskDialog, useHomeScenePressOptions, useSceneMediaNames } from '../homeBox/HomeSceneMedia';
import { type HomeBoxHere, useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import { canSwitchLights } from './DashboardLights';
import { DashboardNotice } from './DashboardNotice';
import { type DashCtx, DashDateLine, DashRoomPreview, DashSections } from './dashboardSections';
import { readsAhead } from './dashParts';
import s from './HomeDashboards.module.css';

/** The open Home box when it speaks 2.14, else null: below it nothing here shows. */
export function useDashboardsHere(): HomeBoxHere | null {
  const here = useHomeBoxHere();
  if (!here) return null;
  return homeDashboardsSpoken(homeApiOf(here)) ? here : null;
}

function homeApiOf(here: HomeBoxHere) {
  return here.state.phase === 'open' ? here.state.api : here.version;
}

function tabIcon(page: DashboardView['dashboard']['pages'][number] | undefined) {
  if (page?.sections.some((s) => s.kind === 'all_lights')) return Lightbulb;
  if (page?.sections.some((s) => s.kind === 'charger')) return EvCharger;
  switch (page?.icon) {
    case 'home':
      return House;
    case 'light':
    case 'lamp':
    case 'spot':
    case 'strip':
      return Lightbulb;
    case 'technical':
    case 'tools':
      return Cpu;
    case 'charger':
    case 'car':
      return EvCharger;
    case 'bolt':
    case 'solar':
      return Zap;
    case 'battery':
      return Battery;
    case 'plug':
      return Plug;
    case 'blinds':
    case 'curtain':
      return Blinds;
    case 'fan':
      return Fan;
    case 'thermometer':
      return Thermometer;
    case 'people':
      return Users;
    default:
      return PanelsTopLeft;
  }
}

/**
 * A page link is the current page only on its own page: the first page's link has no `page` in its search, which the
 * router would otherwise count as matching every other page too.
 */
const PAGE_ONLY = { exact: true, includeSearch: true } as const;

/** Whether the element is at most `max` wide, as the dashboard's container query sees it (a phone's layout). */
function useNarrow(ref: RefObject<HTMLElement | null>, max: number): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const check = () => setNarrow(el.clientWidth <= max);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref, max]);
  return narrow;
}

/**
 * Home's start (`/homebox/<key>`): the person's start dashboard, or `fallback` (Home as it was) when they have none,
 * the Home box doesn't speak 2.14 or the list was never read.
 */
export function HomeDashboardStart({ o, fallback }: { o: HomeViewOptions; fallback: ReactNode }) {
  const here = useDashboardsHere();
  const list = useHomeDashboards(here?.app ?? null, here !== null && here.state.phase !== 'connecting');
  const search = useSearch({ strict: false }) as { page?: string };
  // A list that failed after it was read (a refresh whose session didn't open) keeps the start it had.
  const start = here ? list.data?.start : null;
  if (here && start)
    return (
      <HomeDashboardPage
        here={here}
        id={start}
        pageKey={search.page ?? null}
        o={o}
        asStart
        fallback={fallback}
      />
    );
  // Wait for the list once on a cold < 2.18 connect (on 2.18+ fast-start or cached opens, `list.data` is already
  // seeded before frame 0 so the start dashboard renders directly without mounting `fallback`).
  const waiting = here !== null && !list.isError && !list.data;
  return <div style={{ display: waiting ? 'none' : 'contents' }}>{fallback}</div>;
}

/** One dashboard, on the page `pageKey` (its first without one). */
export function HomeDashboardPage({
  here,
  id,
  pageKey,
  o,
  asStart = false,
  fallback,
}: {
  here: HomeBoxHere;
  id: string;
  pageKey: string | null;
  o: HomeViewOptions;
  /** Shown as the Home box's start: its pages are at the start's own address. */
  asStart?: boolean;
  /** What the start shows when its dashboard went away. */
  fallback?: ReactNode;
}) {
  const w = homeDashboardWords(o.locale);
  const paged = homeDashboardPagesSpoken(homeApiOf(here));
  const read = useHomeDashboard(
    here.app,
    id,
    here.state.phase !== 'connecting',
    paged ? { page: pageKey } : null,
  );
  const live = useHomeDashboardLive(read, here.state, pageKey);
  const view = read.data && !live ? dashboardSnapshot(read.data) : read.data;
  if (!view)
    return (
      <div className={s.root}>
        <div className={s.dash}>
          {read.isError ? (
            fallback && asStart ? (
              fallback
            ) : (
              <div className={s.state}>
                <p>{w.page.failed}</p>
                <button type="button" className={s.btn} onClick={() => void read.refetch()}>
                  {w.page.retry}
                </button>
              </div>
            )
          ) : (
            <p className={s.state} aria-busy="true">
              {w.page.loading}
            </p>
          )}
        </div>
      </div>
    );
  return (
    <Dashboard
      here={here}
      view={view}
      pageKey={pageKey}
      o={o}
      asStart={asStart}
      paged={paged}
      live={live}
      read={read}
    />
  );
}

export function Dashboard({
  here,
  view,
  pageKey,
  o,
  asStart,
  paged,
  live = false,
  preview = false,
  read = null,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  pageKey: string | null;
  o: HomeViewOptions;
  asStart: boolean;
  /** Each page is read on its own (Home API 2.15). */
  paged: boolean;
  /** A cached answer being checked again still shows its readings, but cannot enable a control. */
  live?: boolean;
  preview?: boolean;
  /** The page's own read, so a page that couldn't be read again says from when it is. */
  read?: ReturnType<typeof useHomeDashboard> | null;
}) {
  const w = homeDashboardWords(o.locale);
  const api = useHomeApi();
  const overview = useHomeOverview(api, here.state.phase !== 'connecting');
  const toast = useToast();
  const names = useMemo(() => dashValueNames(view), [view]);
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
  const page = dashPage(view, pageKey);
  // Only the requested page's own answer can supply controls and charts.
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
  const canSwitch =
    live &&
    ready &&
    !preview &&
    !!here.role &&
    !!rooms &&
    canSwitchLights(rooms, overview.dataUpdatedAt > 1 && !overview.isError);
  // Drop a pending scene question too when its controls are no longer available.
  const pressOptions = useHomeScenePressOptions();
  const { press, act, ask, answer, dimmers } = useHomeDashboardAct(
    canSwitch ? here.app : null,
    names,
    canSwitch ? pressOptions : undefined,
    sections,
  );
  const askNames = useSceneMediaNames(ask !== null);
  const first = view.dashboard.pages[0];
  const at = asStart ? here.base : `${here.base}/dashboards/${view.dashboard.id}`;
  const link = (key: string) => ({ to: at, search: key === first?.key ? {} : { page: key } });
  const warm = live && ready && paged && !preview;
  const readAhead = useHomeDashboardPrefetch(here.app, view.dashboard.id, warm);
  const firstKey = first?.key;
  const prefetch = useCallback(
    (key: string) => readAhead(key === firstKey ? null : key),
    [readAhead, firstKey],
  );
  useHomeRoomPageWarmup(view, pageKey, warm, prefetch);
  const lifted = page && (page === first || page.bar) ? dashboardLightingBand(sections) : null;
  const clock = page && (page === first || page.bar) ? dashboardClockBand(sections) : null;
  const illustrated = clock ?? lifted;
  const [phone, setPhone] = useState(false);
  const navigate = useNavigate();
  const band =
    lifted ??
    (page === first ? sections.find((s) => s.kind === 'chips' && s.tiles.some((t) => t.lights)) : null);
  const summary = band && rooms ? dashLightSummary(rooms, o) : null;
  const startLights = summary && band ? { section: band.key, summary } : null;
  const widgetRooms = useMemo(() => dashboardWidgetRooms(view, rooms), [view, rooms]);
  const may = dashMayChange({ shared: view.dashboard.shared, mine: view.mine }, here.role);
  const onDashboard = useLocation({
    select: ({ pathname }) => pathname === at || pathname === `${at}/`,
  });
  const ctx: DashCtx = {
    peopleActive: !preview && onDashboard,
    ...(may && !preview
      ? {
          configureWidget: () =>
            void navigate({
              to: `${here.base}/dashboards/${view.dashboard.id}/edit` as never,
              search: (page?.key && page !== first ? { page: page.key } : {}) as never,
            }),
        }
      : {}),
    widgetRooms,
    canSetMode: live && ready && !preview && !!here.role,
    canSwitch,
    startLights,
    view,
    o,
    w,
    app: here.app,
    api,
    act: canSwitch ? act : () => {},
    press,
    dimmers,
    link,
    homeLights,
    prefetch,
  };

  // A tap that didn't go says so once. What All off and a scene left undone is said beside their buttons.
  const told = useRef<typeof press>(null);
  useEffect(() => {
    if (!press || press === told.current) return;
    told.current = press;
    if (press.state === 'paused') toast.show(w.page.paused);
    else if (press.state === 'failed') toast.show(w.page.failedAct);
    else if (press.state === 'not_confirmed')
      toast.show(homeBoxWords(o.locale).control.notConfirmedNote.other);
  }, [press, toast, w, o.locale]);

  const current = page?.key ?? '';
  const bar = dashBar(view, current, homeLights);
  // The tabs' other pages, read ahead once this one is here, so a tap on a tab opens at once.
  const barKeys = bar.map((b) => b.key).join(' ');
  useEffect(() => {
    if (!warm) return;
    for (const key of barKeys.split(' ')) if (key && key !== current) prefetch(key);
  }, [warm, barKeys, current, prefetch]);
  const root = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(root, 600);
  const head = page ? dashHead(view, page, homeLights, o) : null;
  const greeting = dashGreeting(sections);
  const notice = preview ? null : <DashboardNotice here={here} overview={overview} read={read} o={o} />;
  const edit =
    may && (!head || head.tab) ? (
      <Link
        to={`${here.base}/dashboards/${view.dashboard.id}/edit` as never}
        search={(current && current !== first?.key ? { page: current } : {}) as never}
        className={cx(s.btn, s.btnSm, !illustrated && s.btnIcon)}
        aria-label={w.top.edit}
        data-dash-edit=""
      >
        <Icon icon={illustrated ? SlidersHorizontal : Pencil} size={16} />
        {illustrated ? w.top.edit : null}
      </Link>
    ) : null;
  return (
    <div
      ref={root}
      className={cx(s.root, phone && clock && s.phoneLayout)}
      data-dash={view.dashboard.id}
      data-dash-page={current}
    >
      <div className={s.dash}>
        {!head || head.tab ? (
          <>
            <div className={cx(s.top, illustrated && s.widgetTop)}>
              {illustrated ? <WhombatLogo product="home" height={narrow ? 23 : 30} /> : null}
              <div className={s.dashboardHeading}>
                <h1 className={s.title}>
                  <DashboardMenu here={here} view={view} o={o} narrow={narrow} />
                </h1>
                {illustrated && !greeting ? (
                  <p className={s.widgetWhen}>
                    {w.top.home}
                    {clock
                      ? o.timeZone
                        ? ` · ${o.timeZone.split('/').at(-1)?.replaceAll('_', ' ')}`
                        : ''
                      : ` · ${dashboardDateLine(o)}`}
                  </p>
                ) : null}
              </div>
              <div className={s.acts}>
                {clock ? (
                  <button
                    type="button"
                    className={cx(s.btn, s.btnSm, s.btnIcon, s.phoneToggle)}
                    aria-label={phone ? dashLayoutWords(o.locale).desktop : dashLayoutWords(o.locale).phone}
                    onClick={() => setPhone((v) => !v)}
                  >
                    <Icon icon={phone ? Monitor : Smartphone} size={16} />
                  </button>
                ) : null}
                {illustrated ? <DashboardTheme /> : null}
                <RoomsAndDevices here={here} label={w.top.roomsDevices} />
                {edit}
              </div>
            </div>
            {greeting ? <DashDateLine section={greeting} ctx={ctx} /> : null}
            {/* Above the picture, which on these pages stands above the tabs. */}
            {illustrated ? notice : null}
            {clock ? (
              <div className={s.widgetHero}>
                <DashSections sections={[clock]} ctx={ctx} />
              </div>
            ) : lifted && summary ? (
              <div className={s.widgetHero}>
                <DashSections sections={[lifted]} ctx={ctx} />
              </div>
            ) : null}
            {bar.length > 1 ? (
              <nav className={cx(s.tabs, illustrated && s.widgetTabs)} aria-label={w.top.pagesLabel}>
                {bar.map((b) => (
                  <Link
                    key={b.key}
                    to={link(b.key).to as never}
                    search={link(b.key).search as never}
                    className={s.tab}
                    activeOptions={PAGE_ONLY}
                    aria-current={b.current ? 'page' : undefined}
                    data-dash-tab={b.key}
                    {...readsAhead(prefetch, b.key)}
                  >
                    {!illustrated ? (
                      <Icon icon={tabIcon(view.dashboard.pages.find((p) => p.key === b.key))} size={17} />
                    ) : null}
                    {b.title}
                    {b.count !== null ? (
                      <>
                        <span className={s.n} aria-hidden="true">
                          {b.count}
                        </span>
                        <span className={s.sr}>{w.rooms.lightsOn(b.count, { count: b.count })}</span>
                      </>
                    ) : null}
                  </Link>
                ))}
              </nav>
            ) : null}
            {illustrated ? null : notice}
          </>
        ) : (
          <>
            <Link to={at as never} className={s.back} activeOptions={PAGE_ONLY}>
              <Icon icon={ChevronLeft} size={16} />
              {head.back}
            </Link>
            <div className={s.top}>
              <h1 className={cx(s.title, s.titleSmall)}>{head.title}</h1>
            </div>
            {head.line.length > 0 ? (
              <p className={s.sub}>
                {head.line.map((part) => (
                  <span key={part}>{part}</span>
                ))}
              </p>
            ) : null}
            {greeting ? <DashDateLine section={greeting} ctx={ctx} /> : null}
            {notice}
          </>
        )}
        <div className={s.body}>
          {!page ? (
            <div className={s.state}>
              <p>{w.page.noPage}</p>
              <Link to={at as never} className={s.btn}>
                {first?.title ?? w.top.back}
              </Link>
            </div>
          ) : !ready ? (
            <>
              <p className={s.quiet} aria-busy="true">
                {w.page.loading}
              </p>
              <DashRoomPreview view={view} page={page} homeLights={homeLights} overview={rooms} o={o} />
            </>
          ) : sections.filter((x) => x.kind !== 'greeting').length === 0 ? (
            <p className={s.quiet}>{w.page.empty}</p>
          ) : (
            <DashSections
              key={current}
              sections={
                clock
                  ? sections.filter((s) => s !== clock)
                  : lifted && summary
                    ? sections.filter((s) => s !== lifted)
                    : sections
              }
              ctx={ctx}
            />
          )}
        </div>
      </div>
      {canSwitch ? <SceneAskDialog ask={ask} answer={answer} names={askNames} o={o} /> : null}
    </div>
  );
}

/** The dashboard's name as the title: it opens a menu of the other dashboards and Manage dashboards. */
function DashboardMenu({
  here,
  view,
  o,
  narrow,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  o: HomeViewOptions;
  narrow: boolean;
}) {
  const w = homeDashboardWords(o.locale).top;
  const list = useHomeDashboards(here.app);
  const menu = useRowMenu();
  const ref = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const go = (to: string) => void navigate({ to: to as never });
  const others = (list.data?.dashboards ?? []).filter((d) => d.id !== view.dashboard.id);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={s.name}
        aria-haspopup="menu"
        aria-label={`${view.dashboard.name}. ${w.menuLabel}`}
        data-dash-menu=""
        onClick={() =>
          ref.current &&
          menu.openFrom(ref.current, 'dashboards', w.menuLabel, [
            ...others.map((d) => ({
              label: d.name,
              onSelect: () => go(d.id === list.data?.start ? here.base : `${here.base}/dashboards/${d.id}`),
            })),
            { label: w.manage, onSelect: () => go(`${here.base}/dashboards`), separated: others.length > 0 },
          ])
        }
      >
        {view.dashboard.name}
        <Icon icon={ChevronDown} size={narrow ? 20 : 24} />
      </button>
      {menu.element}
    </>
  );
}

/** “Rooms and devices”: Home's tabs as they were, words at desktop width and the icon alone on a phone. */
export function RoomsAndDevices({ here, label }: { here: HomeBoxHere; label: string }) {
  return (
    <Link
      to={`${here.base}/rooms` as never}
      className={cx(s.btn, s.btnSm)}
      aria-label={label}
      data-dash-rooms=""
    >
      <Icon icon={Layers} size={16} />
      <span className={s.rdLabel}>{label}</span>
    </Link>
  );
}

function DashboardTheme() {
  const { theme, toggleTheme } = useTheme();
  const words = useThemeWords();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className={cx(s.btn, s.btnGhost, s.btnSm, s.btnIcon)}
      onClick={toggleTheme}
      aria-label={dark ? words.choices.light : words.choices.dark}
    >
      <Icon icon={dark ? Sun : Moon} size={18} />
    </button>
  );
}
