/**
 * What a Home box's own pages stand on (docs/decisions/home.md), as a Home box opens on its own: where they start, and
 * a burrow of the person alone for the Home screens' name, clock and time zone. There is no Whombat client: every read
 * of a Home box goes through the Home box's own session (`HomeBoxScope`).
 */
import type { Bootstrap } from '@whombat/core';
import type { BurrowContexts } from '../data/BurrowProvider';
import { peopleFrom, viewerOf } from '../data/people';
import { createNowStore } from '../lib/now';
import { deviceTimeZone, resolveTimeZone } from '../lib/time';
import type { HomeBoxPlace } from '../navigation/homeBoxPlaces';
import type { RootStackParamList } from '../navigation/routes';
import type { HomePhoneTap } from './notify';

/**
 * Where the Home-only pages start: adding a Home box (with an invite link), or one Home box's Home page, or a page of
 * it over its Home page (`page`: Settings, People, a dashboard, a room, …, as a link names them).
 */
export type HomeOnlyStart =
  | { screen: 'add'; invite?: string }
  | { screen: 'box'; box: string; page?: HomeBoxPlace };

/** The Home-only navigator's pages a start opens, by name with their params. */
type StartScreens = Pick<
  RootStackParamList,
  | 'HomeBoxAdd'
  | 'HomeBox'
  | 'HomeBoxSettings'
  | 'HomeBoxPeople'
  | 'HomeBoxAssistant'
  | 'HomeBoxHandover'
  | 'HomeAlert'
  | 'HomeBoxWorkflows'
  | 'HomeEnergySetup'
  | 'HomeBoxAssistance'
  | 'HomeBoxMigrate'
  | 'HomeBoxChannels'
  | 'HomeMapping'
  | 'HomeBoxDashboards'
  | 'HomeBoxDashboard'
  | 'HomeBoxDashboardEdit'
  | 'HomeRoom'
  | 'HomeDevice'
  | 'HomeRule'
  | 'HomeRuleEdit'
>;
export type HomeOnlyRoute = {
  [N in keyof StartScreens]: { name: N; params: StartScreens[N] };
}[keyof StartScreens];

/** A tap that opens the app starts above its home’s dashboard. Warm taps push above the live stack. */
export function homeStartStack(start: HomeOnlyStart, resume: boolean, tap: HomePhoneTap | null) {
  if (tap)
    return {
      index: 1,
      routes: [
        { name: 'HomeBox', params: { box: tap.box } },
        { name: 'HomeNotification', params: tap },
      ],
    };
  const routes = homeOnlyRoutes(start);
  if (resume && start.screen === 'box' && !start.page && routes[0]?.name === 'HomeBox')
    routes[0].params.resume = true;
  return { index: routes.length - 1, routes };
}

/** Switching or joining a home leaves only its dashboard in the stack, even when opened from Settings. */
export function homeDashboardStack(box: string) {
  return { index: 0, routes: [homeOnlyFirstRoute({ screen: 'box', box })] };
}

/** The first page of the Home-only pages, as the navigator names it. */
export function homeOnlyFirstRoute(start: HomeOnlyStart): HomeOnlyRoute {
  return homeOnlyRoutes(start)[0] as HomeOnlyRoute;
}

/**
 * The pages the Home-only pages open with, the last on top. A page under a home goes over its Home page, so back goes
 * there (a dashboard's editor over the dashboard, an automation's over the automation, the handover over Settings). A
 * dashboard's page and a tab are the Home page itself.
 */
export function homeOnlyRoutes(start: HomeOnlyStart): HomeOnlyRoute[] {
  if (start.screen === 'add')
    return [{ name: 'HomeBoxAdd', params: start.invite ? { invite: start.invite } : undefined }];
  const { box, page } = start;
  const home: HomeOnlyRoute = { name: 'HomeBox', params: { box } };
  if (!page) return [home];
  if (page === 'settings') return [home, { name: 'HomeBoxSettings', params: { box } }];
  if (page === 'people') return [home, { name: 'HomeBoxPeople', params: { box } }];
  const homeBox = box;
  switch (page.at) {
    case 'settings': {
      // A browser or another platform's registration is manageable from the list of devices.
      const section =
        page.section === 'web' || page.section === 'android' || page.section === 'ios'
          ? 'devices'
          : page.section;
      return [
        home,
        { name: 'HomeBoxSettings', params: { box } },
        { name: 'HomeBoxSettings', params: { box, section } },
      ];
    }
    case 'start':
      return [{ name: 'HomeBox', params: { box, page: page.page } }];
    case 'tab':
      return [{ name: 'HomeBox', params: { box, tab: page.tab } }];
    case 'handover':
      return [
        home,
        { name: 'HomeBoxSettings', params: { box } },
        { name: 'HomeBoxHandover', params: { box } },
      ];
    case 'alert':
      return [home, { name: 'HomeAlert', params: { box, ref: page.ref } }];
    case 'assistant':
      return [home, { name: 'HomeBoxAssistant', params: { box, ...(page.setup && { setup: true }) } }];
    case 'workflows':
      return [home, { name: 'HomeBoxWorkflows', params: { box, ...(page.kind && { kind: page.kind }) } }];
    case 'energySetup':
      return [
        home,
        { name: 'HomeBox', params: { box, tab: 'energy' } },
        { name: 'HomeEnergySetup', params: { box, ...(page.unit && { unit: page.unit }) } },
      ];
    case 'help':
      return [home, { name: 'HomeBoxAssistance', params: { box, start: page.start } }];
    case 'migrate':
      return [
        home,
        {
          name: 'HomeBoxMigrate',
          params: {
            box,
            ...(page.step && { step: page.step }),
            ...(page.status && { status: true }),
            ...(page.manual && { manual: true }),
          },
        },
      ];
    case 'channels':
      return [home, { name: 'HomeBoxChannels', params: { box, ...(page.push && { push: true }) } }];
    case 'compareSetup':
      return [home, { name: 'HomeMapping', params: { homeBox } }];
    case 'dashboards':
      return [home, { name: 'HomeBoxDashboards', params: { box } }];
    case 'dashboard':
    case 'dashboardEdit': {
      const params = { box, dashboard: page.dashboard, ...(page.page && { page: page.page }) };
      const dashboard: HomeOnlyRoute = { name: 'HomeBoxDashboard', params };
      return page.at === 'dashboard'
        ? [home, dashboard]
        : [home, dashboard, { name: 'HomeBoxDashboardEdit', params }];
    }
    case 'room':
      return [home, { name: 'HomeRoom', params: { room: page.room, homeBox } }];
    case 'device':
      return [home, { name: 'HomeDevice', params: { device: page.device, homeBox } }];
    case 'rule':
      return [home, { name: 'HomeRule', params: { rule: page.rule, homeBox } }];
    case 'ruleEdit':
      return page.rule
        ? [
            home,
            { name: 'HomeRule', params: { rule: page.rule, homeBox } },
            { name: 'HomeRuleEdit', params: { rule: page.rule, homeBox } },
          ]
        : [home, { name: 'HomeRuleEdit', params: { homeBox } }];
  }
}

/**
 * A burrow of the person alone, for the Home screens' name, clock and time zone: no agent, no conversations, the
 * phone's own time zone. The Home box's own pages say who the person is there from the Home box's session.
 */
export function homeOnlyBurrow(input: { name: string; clock?: () => Date; locale?: string }): BurrowContexts {
  const clock = input.clock ?? (() => new Date());
  const timeZone = resolveTimeZone([deviceTimeZone()]);
  const at = new Date(0).toISOString();
  const me = { id: 'prn_home_only', kind: 'person', handle: 'you', name: input.name, avatar: null };
  const bootstrap = {
    burrow: { id: 'brw_home_only', slug: 'home', name: input.name, timeZone, createdAt: at },
    me,
    principals: [me],
    sidebar: { branchRooms: [], dms: [] },
    preferences: { timeZone },
    serverTime: at,
    realtime: { path: '', topics: [] },
  } as unknown as Bootstrap;
  const people = peopleFrom(bootstrap.principals, input.locale);
  return {
    base: {
      slug: 'home',
      mode: 'managed',
      people,
      viewer: viewerOf(bootstrap),
      me: bootstrap.me,
      timeZone,
      clock,
      currentBootstrap: () => bootstrap,
    },
    bootstrap,
    now: createNowStore(clock),
  };
}
