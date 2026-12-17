/**
 * A shared Home box's addresses (docs/decisions/home.md): `/homebox/<key>` (Home from Home API 2.13, Rooms below it),
 * `/homebox/<key>/<tab>` (Rooms at `rooms` from 2.13), Routines and Activity (2.13), a room's
 * and a device's page, an automation's page (`automations/<rule>`) and the switch-over from Home Assistant
 * (`automations/switch-over`), an incident alert opened from its notification (`alerts/<ref>`, from Home API 2.30),
 * Bring in, Set up Compare, People, its settings and the owner's handover rehearsal
 * under them (`settings/handover`), climate, water and charging (`workflows`, from Home API 2.33), optional help under Routines (`routines/help`, the saved routine at
 * `routines/help/routine`, a new one at `routines/help/new`), the move from Home Assistant
 * (`migrate`), the owner's channels and local MQTT and ESPHome devices (`channels`, from Home API 2.25), the wall
 * screen (`wall`) and the dashboards (`dashboards`, `dashboards/bring-in`, `dashboards/<id>` and
 * its editor at `dashboards/<id>/edit`, from Home API 2.14). They sit beside the Whombat's pages, not in
 * them: a Home box has a frame and a menu of its own, and anyone on it may open it, whatever their role on the Whombat
 * that carries the session. The Home pages are Whombat Home's own screens, reading the Home box through its session.
 */
import { type AnyRoute, createRoute, notFound, useSearch } from '@tanstack/react-router';
import { HOME_TABS } from '@whombat/client/home-box/api';
import {
  HomeAlertScreen,
  HomeAssistanceScreen,
  HomeBoxSettingsScreen,
  HomeBoxShellScreen,
  HomeChannelSetupScreen,
  HomeDashboardsScreen,
  HomeHandoverScreen,
  HomeJoinScreen,
  HomeMigrateScreen,
  HomePeopleScreen,
  HomeSectionScreen,
  HomeWallScreen,
  HomeWorkflowsScreen,
  withScreens,
} from '../../app/routing/lazyScreens';
import { useSearchUpdate } from '../../app/routing/navigation';
import type { HomeSearch, HomeView } from '../homeBox/homeParts';
import { homeTabOf, validateHomeSearch } from '../homeBox/search';
import { useHomeBurrow } from './context';

function HomeBoxPage({ view }: { view: HomeView }) {
  const burrow = useHomeBurrow();
  const search = useSearch({ strict: false }) as HomeSearch;
  const updateSearch = useSearchUpdate();
  return (
    <HomeSectionScreen
      burrow={burrow}
      view={view}
      devicesSearch={search}
      onDevicesSearch={(next) =>
        updateSearch(
          (prev) => ({
            ...prev,
            maker: next.maker,
            differs: next.differs ? true : undefined,
            find: next.find,
          }),
          { replace: true },
        )
      }
      compareDay={search.day}
      onCompareDay={(day) => updateSearch((prev) => ({ ...prev, day }))}
    />
  );
}

/**
 * An invite link opened on the web (`/home/join#<box>.<code>[.<host>]`), beside the Whombat's pages and outside them:
 * it works with no Whombat open, and a static path wins over Home's own `/home/<tab>`.
 */
export function homeJoinRoute<P extends AnyRoute>(parent: () => P) {
  return createRoute({
    getParentRoute: parent,
    path: 'home/join',
    component: withScreens([HomeJoinScreen], function HomeJoinRoute() {
      return <HomeJoinScreen />;
    }),
  });
}

/** A shared Home box's routes, beside the Whombat's (under the root). */
export function homeBoxRoutes<P extends AnyRoute>(parent: () => P) {
  const shell = createRoute({
    getParentRoute: parent,
    path: 'homebox/$box',
    component: withScreens([HomeBoxShellScreen], function HomeBoxShellRoute() {
      return <HomeBoxShellScreen />;
    }),
  });

  const start = createRoute({
    getParentRoute: () => shell,
    path: '/',
    component: withScreens([HomeSectionScreen], function HomeBoxStartRoute() {
      return <HomeBoxPage view={{ kind: 'home' }} />;
    }),
  });

  // Rooms' own address, where Home is the start (Home API 2.13); below that the page goes to the start, which is Rooms.
  const rooms = createRoute({
    getParentRoute: () => shell,
    path: 'rooms',
    component: withScreens([HomeSectionScreen], function HomeBoxRoomsRoute() {
      return <HomeBoxPage view={{ kind: 'tab', tab: 'rooms' }} />;
    }),
  });

  const routines = createRoute({
    getParentRoute: () => shell,
    path: 'routines',
    component: withScreens([HomeSectionScreen], function HomeBoxRoutinesRoute() {
      return <HomeBoxPage view={{ kind: 'household', place: 'routines' }} />;
    }),
  });

  // Optional help for one light, under Routines; the page itself says when this Home box has none.
  const help = createRoute({
    getParentRoute: () => shell,
    path: 'routines/help',
    component: withScreens([HomeAssistanceScreen], function HomeBoxHelpRoute() {
      return <HomeAssistanceScreen start="help" />;
    }),
  });
  const helpRoutine = createRoute({
    getParentRoute: () => shell,
    path: 'routines/help/routine',
    component: withScreens([HomeAssistanceScreen], function HomeBoxHelpRoutineRoute() {
      return <HomeAssistanceScreen start="routine" />;
    }),
  });
  const helpNew = createRoute({
    getParentRoute: () => shell,
    path: 'routines/help/new',
    component: withScreens([HomeAssistanceScreen], function HomeBoxHelpNewRoute() {
      return <HomeAssistanceScreen start="manual" />;
    }),
  });

  const activity = createRoute({
    getParentRoute: () => shell,
    path: 'activity',
    component: withScreens([HomeSectionScreen], function HomeBoxActivityRoute() {
      return <HomeBoxPage view={{ kind: 'household', place: 'activity' }} />;
    }),
  });

  // Static paths win over `$tab`, so `rooms`, `people`, `settings`, `bring-in` and `migrate` are never taken for a tab.
  const people = createRoute({
    getParentRoute: () => shell,
    path: 'people',
    component: withScreens([HomePeopleScreen], function HomeBoxPeopleRoute() {
      return <HomePeopleScreen />;
    }),
  });

  const settings = createRoute({
    getParentRoute: () => shell,
    path: 'settings',
    component: withScreens([HomeBoxSettingsScreen], function HomeBoxSettingsRoute() {
      return <HomeBoxSettingsScreen />;
    }),
  });

  // An incident alert opened from its notification (2.30): the person's own, by its push's ref.
  const alert = createRoute({
    getParentRoute: () => shell,
    path: 'alerts/$ref',
    component: withScreens([HomeAlertScreen], function HomeBoxAlertRoute() {
      return <HomeAlertScreen />;
    }),
  });

  // The owner's handover rehearsal, under Settings; the page itself says when this Home box has none.
  const handover = createRoute({
    getParentRoute: () => shell,
    path: 'settings/handover',
    component: withScreens([HomeHandoverScreen], function HomeBoxHandoverRoute() {
      return <HomeHandoverScreen />;
    }),
  });

  // Climate, water and charging (2.33), one family at a time; the page itself says when this Home box has none.
  const workflows = createRoute({
    getParentRoute: () => shell,
    path: 'workflows',
    validateSearch: (search: Record<string, unknown>): { kind?: 'climate' | 'water' | 'charging' } =>
      search.kind === 'climate' || search.kind === 'water' || search.kind === 'charging'
        ? { kind: search.kind }
        : {},
    component: withScreens([HomeWorkflowsScreen], function HomeBoxWorkflowsRoute() {
      return <HomeWorkflowsScreen />;
    }),
  });

  const moveFlags = [
    'take',
    'pick',
    'sort',
    'starts',
    'status',
    'bring',
    'review',
    'improve',
    'restart',
    'clear',
    'ledger',
    'entities',
    'maintenance',
  ] as const;
  const migrate = createRoute({
    getParentRoute: () => shell,
    path: 'migrate',
    // `take`: straight to Take over's steps (Take over on Home's card or in Settings); `pick`: another Home Assistant.
    // From Home API 2.22: `starts` the start screens, `status` where each thing stands, and from there `bring` and
    // `review` (Bring in and its guesses again); `improve` Home's AI with Home Assistant's dashboards alone ticked.
    // `restart` opens the confirmation. The URL alone never starts a new move. `clear` (2.23, the owner's) previews
    // clearing the Home Assistant import; only its confirmation clears. `ledger` (2.24, with `status`) shows Home
    // Assistant's automations one by one, `entities` (2.27, with `status`) its entries by what each needs, `maintenance`
    // (2.35, with `status`) its maintenance jobs.
    validateSearch: (search: Record<string, unknown>) => {
      const out: Partial<Record<(typeof moveFlags)[number], true>> = {};
      for (const key of moveFlags) if (search[key]) out[key] = true;
      return out;
    },
    component: withScreens([HomeMigrateScreen], function HomeBoxMigrateRoute() {
      return <HomeMigrateScreen />;
    }),
  });

  // The wall screen for a tablet on the wall: the shell drops its menu here.
  const wall = createRoute({
    getParentRoute: () => shell,
    path: 'wall',
    component: withScreens([HomeWallScreen], function HomeBoxWallRoute() {
      return <HomeWallScreen />;
    }),
  });

  const bringIn = createRoute({
    getParentRoute: () => shell,
    path: 'bring-in',
    component: withScreens([HomeSectionScreen], function HomeBoxBringInRoute() {
      return <HomeBoxPage view={{ kind: 'bringIn' }} />;
    }),
  });

  const discover = createRoute({
    getParentRoute: () => shell,
    path: 'discover',
    component: withScreens([HomeSectionScreen], function HomeBoxDiscoverRoute() {
      return <HomeBoxPage view={{ kind: 'discover' }} />;
    }),
  });

  // The owner's channels and local MQTT and ESPHome devices (2.25): `push` opens the second view.
  const channels = createRoute({
    getParentRoute: () => shell,
    path: 'channels',
    validateSearch: (search: Record<string, unknown>): { push?: true } => (search.push ? { push: true } : {}),
    component: withScreens([HomeChannelSetupScreen], function HomeBoxChannelsRoute() {
      return <HomeChannelSetupScreen />;
    }),
  });

  const compareSetup = createRoute({
    getParentRoute: () => shell,
    path: 'compare/setup',
    component: withScreens([HomeSectionScreen], function HomeBoxCompareSetupRoute() {
      return <HomeBoxPage view={{ kind: 'compareSetup' }} />;
    }),
  });

  // Static paths again: `dashboards` wins over `$tab`, `bring-in` over a dashboard's id (`hb_…`).
  const dashboards = createRoute({
    getParentRoute: () => shell,
    path: 'dashboards',
    component: withScreens([HomeDashboardsScreen], function HomeBoxDashboardsRoute() {
      return <HomeDashboardsScreen view={{ kind: 'manage' }} />;
    }),
  });

  const dashboardsBringIn = createRoute({
    getParentRoute: () => shell,
    path: 'dashboards/bring-in',
    component: withScreens([HomeDashboardsScreen], function HomeBoxDashboardsBringInRoute() {
      return <HomeDashboardsScreen view={{ kind: 'bringIn' }} />;
    }),
  });

  const dashboard = createRoute({
    getParentRoute: () => shell,
    path: 'dashboards/$dashboard',
    component: withScreens([HomeDashboardsScreen], function HomeBoxDashboardRoute() {
      const { dashboard: id } = dashboard.useParams() as { dashboard: string };
      return <HomeDashboardsScreen view={{ kind: 'dashboard', id }} />;
    }),
  });

  const dashboardEdit = createRoute({
    getParentRoute: () => shell,
    path: 'dashboards/$dashboard/edit',
    component: withScreens([HomeDashboardsScreen], function HomeBoxDashboardEditRoute() {
      const { dashboard: id } = dashboardEdit.useParams() as { dashboard: string };
      return <HomeDashboardsScreen view={{ kind: 'edit', id }} />;
    }),
  });

  const tab = createRoute({
    getParentRoute: () => shell,
    path: '$tab',
    validateSearch: validateHomeSearch,
    beforeLoad: ({ params }) => {
      const { tab: name } = params as { box: string; tab: string };
      if (!(HOME_TABS as readonly string[]).includes(name)) throw notFound();
    },
    component: withScreens([HomeSectionScreen], function HomeBoxTabRoute() {
      const { tab: name } = tab.useParams() as { tab: string };
      return <HomeBoxPage view={{ kind: 'tab', tab: homeTabOf(name) }} />;
    }),
  });

  const room = createRoute({
    getParentRoute: () => shell,
    path: 'rooms/$room',
    component: withScreens([HomeSectionScreen], function HomeBoxRoomRoute() {
      const { room: id } = room.useParams() as { room: string };
      return <HomeBoxPage key={id} view={{ kind: 'room', room: id }} />;
    }),
  });

  const device = createRoute({
    getParentRoute: () => shell,
    path: 'devices/$device',
    component: withScreens([HomeSectionScreen], function HomeBoxDeviceRoute() {
      const { device: id } = device.useParams() as { device: string };
      return <HomeBoxPage key={id} view={{ kind: 'device', device: id }} />;
    }),
  });

  // The static path wins over `automations/$rule`, and a rule's id (`hr_…`) is never `switch-over`.
  const switchOver = createRoute({
    getParentRoute: () => shell,
    path: 'automations/switch-over',
    component: withScreens([HomeSectionScreen], function HomeBoxSwitchOverRoute() {
      return <HomeBoxPage view={{ kind: 'switchOver' }} />;
    }),
  });

  // A new automation's editor: a static path, so `new` is never taken for a rule's id.
  const ruleNew = createRoute({
    getParentRoute: () => shell,
    path: 'automations/new',
    component: withScreens([HomeSectionScreen], function HomeBoxRuleNewRoute() {
      return <HomeBoxPage view={{ kind: 'ruleEdit', rule: null }} />;
    }),
  });

  const ruleEdit = createRoute({
    getParentRoute: () => shell,
    path: 'automations/$rule/edit',
    component: withScreens([HomeSectionScreen], function HomeBoxRuleEditRoute() {
      const { rule: id } = ruleEdit.useParams() as { rule: string };
      return <HomeBoxPage key={id} view={{ kind: 'ruleEdit', rule: id }} />;
    }),
  });

  const rule = createRoute({
    getParentRoute: () => shell,
    path: 'automations/$rule',
    component: withScreens([HomeSectionScreen], function HomeBoxRuleRoute() {
      const { rule: id } = rule.useParams() as { rule: string };
      return <HomeBoxPage key={id} view={{ kind: 'rule', rule: id }} />;
    }),
  });

  return shell.addChildren([
    start,
    rooms,
    routines,
    activity,
    people,
    settings,
    alert,
    handover,
    workflows,
    help,
    helpRoutine,
    helpNew,
    migrate,
    wall,
    bringIn,
    discover,
    channels,
    compareSetup,
    dashboards,
    dashboardsBringIn,
    dashboardEdit,
    dashboard,
    tab,
    room,
    device,
    switchOver,
    ruleNew,
    ruleEdit,
    rule,
  ]);
}
