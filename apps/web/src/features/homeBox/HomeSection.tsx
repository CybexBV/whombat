/**
 * Home (docs/decisions/home.md; Whombat Home's design reference): the home as the Home box reads it, for everyone on
 * this Whombat while a Home box is paired. Rooms (five tiles, each floor's rooms as cards, the devices without a room),
 * Devices (filters by maker and what differs, a table), Energy (the Victron GX, the car charger, the Shellys) and
 * Compare (the week against Home Assistant, an earlier day's report; not from Home API 2.23), then a room's page and
 * a device's, and for owners Set up Compare (Bring in is a step of Migrate from Home Assistant). From Home API 1.2, while the Home box
 * switches, a room's rows, a device's page and Energy carry controls (docs/design-handoff/home-controls/), and while an
 * owner has paused control every page starts with a card that says so. A Home box at 1.1 only watches: no controls and
 * the old words. A shared Home box at Home API 2.1 runs automations and scenes by itself: an Automations tab, an
 * automation's page and scene buttons (docs/design-handoff/home-automations/). From
 * Home API 2.13 its start is Home, beside Rooms (with Devices as its other tab), Routines (every automation, in place of
 * the tab), Energy with the house's part of it above, and Activity (docs/design-handoff/home-everywhere/). Every answer is the Home request's (`homeBox.call`), kept only in memory; the live message
 * (`homeBox.message`) changes a value on screen the moment it arrives, and unpairing takes the place and all it read
 * away.
 */

import { Link, Navigate, useNavigate } from '@tanstack/react-router';
import {
  type HomeTab,
  type HomeViewOptions,
  homeBoxWords,
  homeHeaderView,
  homePauseCardView,
  homeSince,
  homeTabsView,
  type Overview,
  type PairedBox,
} from '@whombat/client/home-box';
import { useHomeBoxStatus, useHomeOverview } from '@whombat/client/home-box/react';
import {
  type HomeOverview,
  homeDashboardWords,
  homeDiscoverySpoken,
  homeHouseholdWords,
  homeMoveSpoken,
  homePowers,
  homeQuickWords,
  householdSpoken,
} from '@whombat/client/home-box-app';
import { useHomePlace } from '@whombat/client/home-box-app/react';
import { Ellipsis, TabletSmartphone } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { HomeConnectorsScreen } from '../../app/routing/lazyScreens';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useLocaleWords } from '../../i18n/localeWords';
import { useWebI18n } from '../../i18n/provider';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { HomeMigrateCard } from '../homeBoxApp/HomeMigrateParts';
import { HomeDashboardStart, useDashboardsHere } from '../homeDashboards/HomeDashboard';
import { EverydayOffline } from './EverydayOffline';
import { EverydaySetupCard } from './EverydaySetup';
import { CompareTab } from './HomeCompare';
import { CompareSetupPage } from './HomeCompareSetup';
import { DevicePageView, DevicesTab } from './HomeDevices';
import { EnergyTab } from './HomeEnergy';
import { HomeModes } from './HomeModes';
import { useHomeQuickHere } from './HomeQuick';
import { RoomPageView, RoomsTab } from './HomeRooms';
import { RuleEditorPage } from './HomeRuleEditor';
import { AutomationsTab, HomeRulesProvider, RulePage, useHomeRulesSpoken } from './HomeRules';
import styles from './HomeSection.module.css';
import { HouseholdActivity } from './HouseholdActivity';
import { HouseholdEnergy } from './HouseholdEnergy';
import { HandoverRoomNotice } from './HouseholdHandover';
import { HouseholdHome } from './HouseholdHome';
import { HouseholdRoutines } from './HouseholdRoutines';
import { HomeControlsProvider, PauseCard } from './homeControls';
import {
  type HomeDevicesSearch,
  HomeLink,
  type HomeView,
  headDot,
  Problem,
  problemText,
  type Words,
} from './homeParts';

export type { HomeDevicesSearch, HomeSearch, HomeView } from './homeParts';

export function HomeSectionScreen({
  burrow,
  view,
  devicesSearch = {},
  onDevicesSearch,
  compareDay,
  onCompareDay,
}: {
  burrow: string;
  view: HomeView;
  devicesSearch?: HomeDevicesSearch;
  onDevicesSearch?: (next: HomeDevicesSearch) => void;
  /** The earlier day Compare shows (`?day=`); undefined: today. */
  compareDay?: string | undefined;
  onCompareDay?: (day: string | undefined) => void;
}) {
  const w = useLocaleWords(homeBoxWords);
  const { tag } = useWebI18n();
  const homeBox = useHomeApi();
  const status = useHomeBoxStatus(homeBox);
  const here = useHomeBoxHere();
  const owner = here ? homePowers(here.role ?? 'member').setUp : false;
  const mayPause = here ? homePowers(here.role ?? 'member').decide : false;
  const me = here && here.state.phase === 'open' ? (here.state.you?.name ?? null) : null;
  const box = here && status.data?.paired ? status.data : null;
  const placeSpoken = Boolean(here && here.state.phase === 'open' && homeDiscoverySpoken(here.state.api));
  const place = useHomePlace(here?.app ?? null, placeSpoken);
  const timeZone = place.data?.timeZone;
  const o: HomeViewOptions = useMemo(
    () => (timeZone ? { locale: tag, timeZone } : { locale: tag }),
    [tag, timeZone],
  );

  let page: ReactNode;
  if (status.isError) {
    page = (
      <>
        <div className={styles.top}>
          <h1 className={styles.title}>{w.section.placeName}</h1>
        </div>
        <div className={styles.body}>
          <Problem w={w} onRetry={() => void status.refetch()} text={w.page.loadError} />
        </div>
      </>
    );
  } else if (!box) {
    page = null;
  } else {
    page = (
      <Paired
        burrow={burrow}
        box={box}
        view={view}
        owner={owner}
        mayPause={mayPause}
        me={me}
        o={o}
        w={w}
        devicesSearch={devicesSearch}
        onDevicesSearch={onDevicesSearch ?? (() => {})}
        compareDay={compareDay}
        onCompareDay={onCompareDay ?? (() => {})}
      />
    );
  }

  return (
    <div className={styles.scroll} data-home-section={box ? 'paired' : status.data ? 'unpaired' : 'loading'}>
      <div className={styles.page}>{page}</div>
    </div>
  );
}

function Paired({
  burrow,
  box,
  view,
  owner,
  mayPause,
  me,
  o,
  w,
  devicesSearch,
  onDevicesSearch,
  compareDay,
  onCompareDay,
}: {
  burrow: string;
  box: PairedBox;
  view: HomeView;
  owner: boolean;
  mayPause: boolean;
  me: string | null;
  o: HomeViewOptions;
  w: Words;
  devicesSearch: HomeDevicesSearch;
  onDevicesSearch: (next: HomeDevicesSearch) => void;
  compareDay: string | undefined;
  onCompareDay: (day: string | undefined) => void;
}) {
  const homeBox = useHomeApi();
  const here = useHomeBoxHere();
  // The overview gives the header its counts and Compare's tab its number, so every tab reads it; it also says whether
  // control is paused, which every page shows.
  const overview = useHomeOverview(homeBox, here?.state.phase !== 'connecting');
  const pause = box.mode === 'switching' ? overview.data?.pause : null;
  // A shared Home box at Home API 2.1 runs automations and scenes; a Whombat's own Home never does.
  const spoken = useHomeRulesSpoken();
  // A shared Home box from 2.4 says where the move from Home Assistant stands: its card leads Rooms, and while Home
  // listens it stands for the pause there (Shadow is control paused).
  const move = here ? (overview.data as HomeOverview | undefined) : undefined;
  // From Home API 2.13 the Home box's start is Home, with Routines and Activity beside it and the house's Energy on
  // top of the Energy tab (docs/design-handoff/home-everywhere/).
  const household = householdSpoken(here?.version?.major === 2 ? here.version.minor : null);
  // On a shared Home box the manual path stands in for the line: what keeps working, and how to get back in.
  const unreachable =
    box.link.state === 'connected' ? null : here ? (
      <EverydayOffline o={o} />
    ) : (
      <section className={styles.card} data-home-unreachable="">
        <div className={styles.notice}>
          <span className={cx(styles.st, styles.stWarn)} aria-hidden="true" />
          <span>{w.section.unreachableBanner.replace('{when}', homeSince(box.link.since, o))}</span>
        </div>
      </section>
    );
  // The pause card and the unreachable line start every page; on Rooms while Home listens the move's card says it.
  const bannerFor = (rooms: boolean): ReactNode => {
    const listening =
      rooms && move?.migration?.state === 'shadow' && overview.data?.pause?.reason === 'shadow';
    const pauseCard = listening ? null : homePauseCardView(pause, { me, owner: mayPause, rules: spoken }, o);
    return unreachable || pauseCard ? (
      <>
        {pauseCard ? <PauseCard view={pauseCard} /> : null}
        {unreachable}
      </>
    ) : null;
  };
  const banner = bannerFor(false);

  let page: ReactNode;
  if (view.kind === 'room')
    page = (
      <RoomPageView
        room={view.room}
        box={box}
        o={o}
        w={w}
        banner={
          <>
            {banner}
            <HandoverRoomNotice room={view.room} />
          </>
        }
      />
    );
  else if (view.kind === 'device')
    page = <DevicePageView device={view.device} box={box} o={o} w={w} banner={banner} />;
  else if (view.kind === 'discover') page = <HomeConnectorsScreen discovery={{ banner }} />;
  else if (view.kind === 'compareSetup')
    page = <CompareSetupPage owner={owner} o={o} w={w} banner={banner} />;
  else if (view.kind === 'rule')
    page = spoken ? <RulePage rule={view.rule} w={w} banner={banner} /> : <ToStart />;
  else if (view.kind === 'ruleEdit')
    page = spoken ? <RuleEditorPage rule={view.rule} w={w} banner={banner} /> : <ToStart />;
  else if (view.kind === 'household')
    page = !household ? (
      <ToStart />
    ) : view.place === 'routines' ? (
      <HouseholdRoutines o={o} w={w} />
    ) : (
      <HouseholdActivity o={o} />
    );
  else if (view.kind === 'home' && household)
    // The person's start dashboard, when they chose one; else Home as it is (Rooms when the house's read fails).
    page = (
      <HomeDashboardStart
        o={o}
        fallback={
          <HouseholdHome
            o={o}
            overview={overview.data}
            live={overview.dataUpdatedAt > 1 && !overview.isError && box.link.state === 'connected'}
            fallback={tabPage('rooms', true)}
          />
        }
      />
    );
  else if (view.kind === 'home') page = <HomeDashboardStart o={o} fallback={tabPage('rooms')} />;
  // Rooms has an address of its own only where Home is the start.
  else if (view.tab === 'rooms' && !household) page = <ToStart />;
  // Routines has every automation there, so the tab's address leads to it.
  else if (view.tab === 'automations' && household) page = <ToRoutines />;
  else if (view.tab === 'energy' && household)
    page = <HouseholdEnergy o={o} existing={<EnergyTab o={o} w={w} />} fallback={tabPage('energy')} />;
  // From Home API 2.23 the move has no Compare: Home only reads until Take over.
  else if (view.tab === 'compare' && here && homeMoveSpoken(here.version)) page = <ToStart />;
  else page = tabPage(view.tab);

  /** A tab's page; `start`: it stands for the Home box's start, so its title stays the home's. */
  function tabPage(tab: HomeTab, start = false): ReactNode {
    const modes = tab === 'rooms' && here ? <HomeModes here={here} o={o} /> : null;
    // Where Home is the start, it has the mode and who's home: Rooms opens on the rooms, and these come after.
    const roomsFirst = household && !start;
    const nav = homeHouseholdWords(o.locale).nav;
    return (
      <>
        <HomeHead
          box={box}
          tab={tab}
          owner={owner}
          o={o}
          w={w}
          overview={overview.data}
          rules={spoken}
          household={household}
          // Where Home is the start, these tabs are Rooms' place, and its title says so; Energy is a place of its own.
          title={household && !start ? (tab === 'energy' ? nav.energy : nav.rooms) : w.section.placeName}
        />
        <div className={styles.body}>
          {bannerFor(tab === 'rooms')}
          {tab === 'rooms' && here ? <EverydaySetupCard o={o} /> : null}
          {tab === 'rooms' && here ? <HomeMigrateCard here={here} overview={move} /> : null}
          {roomsFirst ? null : modes}
          {tab === 'rooms' ? (
            overview.isError ? (
              <Problem
                w={w}
                text={problemText(overview.error, w, o)}
                onRetry={() => void overview.refetch()}
              />
            ) : overview.data ? (
              <RoomsTab overview={overview.data} o={o} />
            ) : null
          ) : tab === 'devices' ? (
            <DevicesTab
              o={o}
              w={w}
              search={devicesSearch}
              onSearch={onDevicesSearch}
              values={overview.data?.values ?? null}
            />
          ) : tab === 'energy' ? (
            <EnergyTab o={o} w={w} />
          ) : tab === 'automations' ? (
            spoken ? (
              <AutomationsTab w={w} />
            ) : (
              <ToStart />
            )
          ) : (
            <CompareTab o={o} w={w} owner={owner} day={compareDay} onDay={onCompareDay} />
          )}
          {roomsFirst ? modes : null}
        </div>
      </>
    );
  }
  const eagerRules = view.kind !== 'home' || !household;
  return (
    <HomeControlsProvider box={box} pause={pause} me={me} o={o}>
      <HomeRulesProvider burrow={burrow} overview={overview.data} o={o} eager={eagerRules}>
        {page}
      </HomeRulesProvider>
    </HomeControlsProvider>
  );
}

/**
 * An address on a Home box that has no page there (automations below Home API 2.1; Rooms, Routines and Activity below
 * 2.13): waits while its session first opens (the Home API it speaks isn't known yet), then goes to the home's start.
 */
function ToStart() {
  const here = useHomeBoxHere();
  const base = useHomeBase();
  if (!here || here.version === null) return null;
  return <Navigate to={base as never} replace />;
}

/** From the Automations tab's address to Routines, with what follows it (`#…`, `?…`) kept. */
function ToRoutines() {
  const base = useHomeBase();
  return <Navigate to={`${base}/routines` as never} search={true as never} hash={true} replace />;
}

/* Header ------------------------------------------------------------------------------------------------------- */

function HomeHead({
  box,
  tab,
  owner,
  o,
  w,
  overview,
  rules,
  household,
  title,
}: {
  box: PairedBox;
  tab: HomeTab;
  owner: boolean;
  o: HomeViewOptions;
  w: Words;
  overview: Overview | undefined;
  /** The Home box runs automations: Automations is a tab, between Energy and Compare. */
  rules: boolean;
  /** The Home box has a place of its own for Energy and for its routines, so neither is a tab of Rooms. */
  household: boolean;
  title: string;
}) {
  const navigate = useNavigate();
  const menu = useRowMenu();
  const base = useHomeBase();
  const dashWords = useLocaleWords(homeDashboardWords);
  // From Home API 2.14, Manage dashboards: the way into them for someone without a start dashboard.
  const dashboards = useDashboardsHere() !== null;
  const here = useHomeBoxHere();
  const head = homeHeaderView(box, overview, o, here?.state.phase === 'connecting');
  const compare = !here || !homeMoveSpoken(here.version);
  const tabs = homeTabsView(overview, { ...o, rules: rules && !household }).filter(
    (t) => (compare || t.id !== 'compare') && !(household && t.id === 'energy'),
  );
  const quick = useHomeQuickHere();
  const quickWords = useLocaleWords(homeQuickWords);
  return (
    <>
      <div className={styles.top}>
        <h1 className={styles.title}>{title}</h1>
        {owner || quick ? (
          <div className={styles.acts}>
            {quick ? (
              <Link
                to={`${base}/wall` as never}
                className={cx(styles.btn, styles.small)}
                title={quickWords.wall.openLine}
                data-home-wall-link=""
              >
                <Icon icon={TabletSmartphone} size={16} />
                {quickWords.wall.open}
              </Link>
            ) : null}
            {owner ? (
              <button
                type="button"
                className={cx(styles.btn, styles.iconBtn)}
                aria-label={w.section.more}
                aria-haspopup="menu"
                onClick={(e) =>
                  menu.openFrom(
                    e.currentTarget,
                    'home-more',
                    w.section.more,
                    [
                      ...(dashboards
                        ? [
                            {
                              label: dashWords.top.manage,
                              onSelect: () => void navigate({ to: `${base}/dashboards` } as never),
                            },
                          ]
                        : []),
                      {
                        label: w.section.settingsLink,
                        onSelect: () => void navigate({ to: `${base}/settings` } as never),
                      },
                    ],
                    'end',
                  )
                }
              >
                <Icon icon={Ellipsis} size={18} />
              </button>
            ) : null}
            {menu.element}
          </div>
        ) : null}
      </div>
      <p className={styles.sub}>
        <span className={styles.live} data-home-link={box.link.state}>
          <span className={cx(styles.st, headDot(head.tone))} aria-hidden="true" />
          {head.state}
        </span>
        <span>{head.live}</span>
        {head.counts ? <span className={styles.hidePhone}>{head.counts}</span> : null}
      </p>
      {tabs.some((t) => t.id === tab) ? (
        <nav className={styles.tabs} aria-label={w.tabs.label}>
          {tabs.map((t) => (
            <HomeLink
              key={t.id}
              target={{ kind: 'tab', tab: t.id }}
              className={styles.tab}
              {...(t.id === tab ? { 'aria-current': 'page' as const } : {})}
            >
              {t.label}
              {t.count !== null ? (
                <small className={styles.tabCount} title={t.countLabel ?? undefined}>
                  {t.count}
                </small>
              ) : null}
            </HomeLink>
          ))}
        </nav>
      ) : null}
    </>
  );
}
