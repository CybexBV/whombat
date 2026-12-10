/**
 * Home (docs/decisions/home.md; Whombat Home's design reference): the home as the Home box reads it, for everyone on
 * this Whombat while a Home box is paired. Rooms (five tiles, each floor's rooms as cards, the devices without a room),
 * Devices (filters by maker and what differs, a table), Energy (the Victron GX, the car charger, the Shellys) and
 * Compare (the week against Home Assistant, an earlier day's report, the shadow week), then a room's page and a
 * device's, and for owners Bring in from Home Assistant and Set up Compare. From Home API 1.2, while the Home box
 * switches, a room's rows, a device's page and Energy carry controls (docs/design-handoff/home-controls/), and while an
 * owner has paused control every page starts with a card that says so. A Home box at 1.1 only watches: no controls and
 * the old words. A shared Home box at Home API 2.1 runs automations and scenes by itself: an Automations tab, an
 * automation's page, the switch-over from Home Assistant and scene buttons (docs/design-handoff/home-automations/). Every answer is the Home request's (`homeBox.call`), kept only in memory; the live message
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
  homePlaceShown,
  homeSetupWords,
  homeSince,
  homeTabsView,
  type Overview,
  type PairedBox,
} from '@whombat/client/home-box';
import { useHomeBoxLive, useHomeBoxStatus, useHomeOverview } from '@whombat/client/home-box/react';
import { type HomeOverview, homePowers, homeQuickWords } from '@whombat/client/home-box-app';
import { useBootstrap, useMyRole, useSessionProtocol } from '@whombat/client/react';
import { Ellipsis, Home, TabletSmartphone } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { HomeMigrateCard, HomeMigrateShadowLine } from '../homeBoxApp/HomeMigrateParts';
import { BringInPage } from './HomeBringIn';
import { CompareTab } from './HomeCompare';
import { CompareSetupPage } from './HomeCompareSetup';
import { DevicePageView, DevicesTab } from './HomeDevices';
import { DiscoveryPage } from './HomeDiscovery';
import { EnergyTab } from './HomeEnergy';
import { HomeModes } from './HomeModes';
import { useHomeQuickHere } from './HomeQuick';
import { RoomPageView, RoomsTab } from './HomeRooms';
import { RuleEditorPage } from './HomeRuleEditor';
import { AutomationsTab, HomeRulesProvider, RulePage, SwitchOverPage, useHomeRulesSpoken } from './HomeRules';
import styles from './HomeSection.module.css';
import { HomeControlsProvider, PauseCard } from './homeControls';
import {
  type HomeDevicesSearch,
  HomeLink,
  type HomeView,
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
  const protocol = useSessionProtocol();
  const status = useHomeBoxStatus(homeBox);
  const here = useHomeBoxHere();
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const role = useMyRole(burrow);
  // In a shared Home box what the person may set up is their role there, never their role on the Whombat.
  const owner = here ? homePowers(here.role ?? 'member').setUp : role.known && role.role === 'owner';
  // Pausing control is the owner's: on a shared Home box its owner, on a Whombat's own Home the Whombat's owners.
  const mayPause = here ? homePowers(here.role ?? 'member').decide : owner;
  // The name the Home box writes for this person, so a change of their own reads “You set …”.
  const me = here
    ? ((here.state.phase === 'open' ? here.state.you?.name : null) ?? here.entry.you?.name ?? null)
    : (bootstrap?.me.name ?? null);
  // A shared Home box speaks for itself; the Whombat's version only decides its own one Home box.
  const shown = here ? status.data?.paired === true : homePlaceShown({ protocol, status: status.data });
  const box = shown && status.data?.paired ? status.data : null;
  // The live topic only while Home is open and paired: unpairing (or leaving) unsubscribes at once.
  // A shared Home box's messages come in its own session, never on the Whombat's topics.
  useHomeBoxLive(bootstrap?.burrow.id, box !== null && here === null);
  const o: HomeViewOptions = useMemo(() => ({ locale: tag }), [tag]);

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
  } else if (!status.data) {
    page = null;
  } else if (!box) {
    page = <NotPaired w={w} owner={owner} />;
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

function NotPaired({ w, owner }: { w: Words; owner: boolean }) {
  return (
    <>
      <div className={styles.top}>
        <h1 className={styles.title}>{w.section.placeName}</h1>
      </div>
      <div className={styles.body}>
        <section className={styles.card} data-home-not-paired="">
          <div className={cx(styles.lr, styles.first)}>
            <span className={styles.ic} aria-hidden="true">
              <Icon icon={Home} size={18} />
            </span>
            <div className={styles.tx}>
              <b>{w.section.notPairedTitle}</b>
              <small>{w.section.notPairedLine}</small>
            </div>
            {owner ? (
              <Link
                to="/settings"
                search={{ tab: 'homebox' } as never}
                className={cx(styles.btn, styles.small)}
              >
                {w.page.pair}
              </Link>
            ) : null}
          </div>
        </section>
      </div>
    </>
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
  // The overview gives the header its counts and Compare's tab its number, so every tab reads it; it also says whether
  // control is paused, which every page shows.
  const overview = useHomeOverview(homeBox);
  const pause = box.mode === 'switching' ? overview.data?.pause : null;
  // A shared Home box at Home API 2.1 runs automations and scenes; a Whombat's own Home never does.
  const spoken = useHomeRulesSpoken();
  const here = useHomeBoxHere();
  // A shared Home box from 2.4 says where the move from Home Assistant stands: its card leads Rooms, and while Home
  // listens it stands for the pause there (Shadow is control paused).
  const move = here ? (overview.data as HomeOverview | undefined) : undefined;
  const rooms = view.kind === 'tab' && view.tab === 'rooms';
  const listening = rooms && move?.migration?.state === 'shadow' && overview.data?.pause?.reason === 'shadow';
  const pauseCard = listening ? null : homePauseCardView(pause, { me, owner: mayPause, rules: spoken }, o);
  const unreachable =
    box.link.state === 'connected' ? null : (
      <section className={styles.card} data-home-unreachable="">
        <div className={styles.notice}>
          <span className={cx(styles.st, styles.stWarn)} aria-hidden="true" />
          <span>{w.section.unreachableBanner.replace('{when}', homeSince(box.link.since, o))}</span>
        </div>
      </section>
    );
  const banner =
    unreachable || pauseCard ? (
      <>
        {pauseCard ? <PauseCard view={pauseCard} /> : null}
        {unreachable}
      </>
    ) : null;

  let page: ReactNode;
  if (view.kind === 'room') page = <RoomPageView room={view.room} box={box} o={o} w={w} banner={banner} />;
  else if (view.kind === 'device')
    page = <DevicePageView device={view.device} box={box} o={o} w={w} banner={banner} />;
  else if (view.kind === 'bringIn') page = <BringInPage owner={owner} o={o} w={w} banner={banner} />;
  else if (view.kind === 'discover') page = <DiscoveryPage owner={owner} o={o} w={w} banner={banner} />;
  else if (view.kind === 'compareSetup')
    page = <CompareSetupPage owner={owner} o={o} w={w} banner={banner} />;
  else if (view.kind === 'rule')
    page = spoken ? <RulePage rule={view.rule} w={w} banner={banner} /> : <NoAutomations />;
  else if (view.kind === 'ruleEdit')
    page = spoken ? <RuleEditorPage rule={view.rule} w={w} banner={banner} /> : <NoAutomations />;
  else if (view.kind === 'switchOver')
    page = spoken ? <SwitchOverPage w={w} banner={banner} /> : <NoAutomations />;
  else {
    const tab = view.tab;
    page = (
      <>
        <HomeHead box={box} tab={tab} owner={owner} o={o} w={w} overview={overview.data} rules={spoken} />
        <div className={styles.body}>
          {banner}
          {tab === 'rooms' && here ? <HomeMigrateCard here={here} overview={move} /> : null}
          {tab === 'rooms' && here ? <HomeModes here={here} o={o} /> : null}
          {tab === 'rooms' ? (
            overview.isError ? (
              <Problem
                w={w}
                text={problemText(overview.error, w, o)}
                onRetry={() => void overview.refetch()}
              />
            ) : overview.data ? (
              <>
                <RoomsTab overview={overview.data} o={o} />
                <HomeMigrateShadowLine overview={move} />
              </>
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
              <NoAutomations />
            )
          ) : (
            <CompareTab o={o} w={w} owner={owner} day={compareDay} onDay={onCompareDay} />
          )}
        </div>
      </>
    );
  }
  return (
    <HomeControlsProvider box={box} pause={pause} me={me}>
      <HomeRulesProvider burrow={burrow} overview={overview.data} o={o}>
        {page}
      </HomeRulesProvider>
    </HomeControlsProvider>
  );
}

/**
 * An automations address on a Home box that has none: waits while its session first opens (the Home API it speaks
 * isn't known yet), then goes to the home's Rooms.
 */
function NoAutomations() {
  const here = useHomeBoxHere();
  const base = useHomeBase();
  if (!here || here.version === null) return null;
  return <Navigate to={base as never} replace />;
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
}: {
  box: PairedBox;
  tab: HomeTab;
  owner: boolean;
  o: HomeViewOptions;
  w: Words;
  overview: Overview | undefined;
  /** The Home box runs automations: Automations is a tab, between Energy and Compare. */
  rules: boolean;
}) {
  const navigate = useNavigate();
  const menu = useRowMenu();
  const base = useHomeBase();
  const setup = useLocaleWords(homeSetupWords);
  const head = homeHeaderView(box, overview, o);
  const tabs = homeTabsView(overview, { ...o, rules });
  const quick = useHomeQuickHere();
  const quickWords = useLocaleWords(homeQuickWords);
  return (
    <>
      <div className={styles.top}>
        <h1 className={styles.title}>{w.section.placeName}</h1>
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
                      {
                        label: setup.bringIn.menu,
                        onSelect: () => void navigate({ to: `${base}/bring-in` } as never),
                      },
                      {
                        label: w.section.settingsLink,
                        onSelect: () =>
                          void navigate({ to: '/settings', search: { tab: 'homebox' } } as never),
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
          <span
            className={cx(styles.st, head.tone === 'ok' ? styles.stOk : styles.stWarn)}
            aria-hidden="true"
          />
          {head.state}
        </span>
        <span>{head.live}</span>
        {head.counts ? <span className={styles.hidePhone}>{head.counts}</span> : null}
      </p>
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
    </>
  );
}
