/**
 * Online accounts and maintenance review harness (dev only, served by Vite at `/visual/homeOnlineMaintenance.html`).
 * Draws the owner's online accounts of Settings (`features/homeBoxApp/HomeOnlineAccounts.tsx`) and the maintenance
 * review of where the move stands (`HomeMaintenanceReview.tsx`) with the app's providers and styles, over a stand-in
 * Home box for Birch Row, an invented home: no provider, no account, no sign-in and no Home Assistant behind it.
 *
 *   /visual/homeOnlineMaintenance.html?area=online&theme=dark&lang=nl
 *
 * Areas: `online` the owner at home at 2.35; `online-relay` the owner through a Whombat (the accounts aren't shown);
 * `online-offline` the session away; `maintenance` the owner at home; `maintenance-admin` an admin (reads, confirms
 * nothing); `maintenance-relay` the owner through a Whombat; `older` a Home box at 2.34 (neither). Every call the page
 * makes is kept in `window.__homeCalls`, so the spec can check that nothing was asked where nothing may be.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import {
  type HomeAppApi,
  type HomeRole,
  type HomeRoute,
  homeMigrateWords,
  type MaintenanceRow,
  type OnlineAccountRow,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import type { HomeBoxHere } from '../src/features/homeBoxApp/context';
import { MaintenanceReview } from '../src/features/homeBoxApp/HomeMaintenanceReview';
import migrate from '../src/features/homeBoxApp/HomeMigrate.module.css';
import { HomeOnlineAccountsCard } from '../src/features/homeBoxApp/HomeOnlineAccounts';
import settings from '../src/features/homeBoxApp/HomePeoplePage.module.css';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'online';
writeStoredTheme(theme);
applyTheme(theme);

declare global {
  interface Window {
    __homeCalls: string[];
  }
}
window.__homeCalls = [];

/* Birch Row, an invented home ------------------------------------------------------------------------------------- */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const revisionOf = (n: number) => n.toString(16).padStart(32, '0');

const ACCOUNTS: OnlineAccountRow[] = [
  {
    account: 'oa_1a2b3c4d5e6f7081',
    provider: 'home_connect',
    label: 'Birch Row kitchen',
    status: 'active',
    on: true,
    requested: ['identify', 'monitor'],
    granted: ['identify', 'monitor'],
    unused: [],
    consentUntil: ahead(64),
    signedIn: ago(60 * 24 * 26),
    revoked: null,
    failure: null,
    quota: { perDay: 300, perMinute: 6, usedToday: 118 },
    lastSuccess: ago(4),
    appliances: [
      {
        appliance: 'oap_9f8e7d6c5b4a3921',
        kind: 'dishwasher',
        connected: true,
        operation: 'run',
        door: 'closed',
        remoteControl: true,
        remoteStart: false,
        localControl: false,
        unsupported: 0,
        observed: ago(4),
        fresh: true,
      },
      {
        appliance: 'oap_8e7d6c5b4a392810',
        kind: 'oven',
        connected: true,
        operation: 'inactive',
        door: 'closed',
        remoteControl: false,
        remoteStart: false,
        localControl: null,
        unsupported: 3,
        observed: ago(95),
        fresh: false,
      },
      {
        appliance: 'oap_7d6c5b4a39281f0e',
        kind: 'washer_dryer',
        connected: false,
        operation: null,
        door: null,
        remoteControl: null,
        remoteStart: null,
        localControl: null,
        unsupported: 0,
        observed: ago(60 * 7),
        fresh: false,
      },
    ],
  },
  {
    account: 'oa_2b3c4d5e6f708192',
    provider: 'home_connect',
    label: 'Utility room',
    status: 'provider_down',
    on: true,
    requested: ['identify', 'monitor'],
    granted: ['identify', 'monitor'],
    unused: [],
    consentUntil: ahead(12),
    signedIn: ago(60 * 24 * 80),
    revoked: null,
    failure: { code: 'provider_error', since: ago(48), count: 5, retryAt: ahead(1 / 96) },
    quota: { perDay: 100, perMinute: 2, usedToday: 100 },
    lastSuccess: ago(60 * 3),
    appliances: [],
  },
  {
    account: 'oa_3c4d5e6f708192a3',
    provider: 'home_connect',
    label: 'Holiday flat appliances, before the move',
    status: 'revoked',
    on: false,
    requested: ['identify'],
    granted: [],
    unused: [],
    consentUntil: ahead(3),
    signedIn: null,
    revoked: { at: ago(60 * 24 * 2), by: 'provider' },
    failure: null,
    quota: { perDay: 300, perMinute: 6, usedToday: 0 },
    lastSuccess: null,
    appliances: [],
  },
];

const job = (over: Partial<MaintenanceRow> & Pick<MaintenanceRow, 'ref' | 'name'>): MaintenanceRow => ({
  source: 'automation',
  enabled: true,
  outcome: 'obsolete',
  maintenance: 'obsolete',
  effects: ['history_kept'],
  steps: [
    {
      path: 'actions[0]',
      service: 'recorder.purge',
      effect: 'history_kept',
      outcome: 'obsolete',
      reason: 'own_history',
    },
  ],
  moreSteps: 0,
  needsOwner: true,
  confirmed: null,
  ...over,
});

const JOBS: MaintenanceRow[] = [
  job({ ref: 'lo_birchprunehistry', name: 'Prune old history every night' }),
  job({
    ref: 'lo_birchbackupnight',
    name: 'Back up at night and reload the automations afterwards',
    enabled: false,
    outcome: 'home_feature',
    maintenance: 'home_feature',
    effects: ['backup_made', 'none'],
    steps: [
      {
        path: 'actions[0]',
        service: 'hassio.backup_full',
        effect: 'backup_made',
        outcome: 'home_feature',
        reason: 'own_backups',
      },
      {
        path: 'actions[1].then[0]',
        service: 'automation.reload',
        effect: 'none',
        outcome: 'obsolete',
        reason: 'applied_on_save',
      },
    ],
    moreSteps: 2,
    confirmed: { at: ago(60 * 24 * 3) },
  }),
  job({
    ref: 'lp_birchcleanupfile',
    source: 'script',
    name: 'Tidy the downloads',
    outcome: 'stays',
    maintenance: 'stays',
    effects: ['unknown'],
    steps: [
      {
        path: 'sequence[0]',
        service: 'shell_command.*',
        effect: 'unknown',
        outcome: 'stays',
        reason: 'runs_code',
      },
    ],
    needsOwner: false,
  }),
  job({
    ref: 'lo_birchlightsweek',
    name: 'Weekly lights and restart',
    outcome: 'mixed',
    maintenance: 'obsolete',
    effects: ['system_restarted'],
    steps: [
      {
        path: 'actions[2]',
        service: 'homeassistant.restart',
        effect: 'system_restarted',
        outcome: 'obsolete',
        reason: 'self_restarting',
      },
    ],
  }),
];

function standIn(): HomeAppApi {
  let online = 1;
  let review = 7;
  let accounts = ACCOUNTS;
  let on = true;
  let jobs = JOBS;
  const call = async (name: string, input: Record<string, unknown>) => {
    window.__homeCalls.push(name);
    switch (name) {
      case 'online':
        return {
          status: 'accounts',
          revision: revisionOf(online),
          on,
          accounts,
          providers: [{ provider: 'home_connect', offered: ['identify', 'monitor'], signIn: 'not_offered' }],
        };
      case 'online.set': {
        if (input.revision !== revisionOf(online))
          return { status: 'refused', why: 'stale', revision: revisionOf(online) };
        online += 1;
        if (input.action === 'switch') on = Boolean(input.on);
        if (input.action === 'forget') accounts = accounts.filter((a) => a.account !== input.account);
        if (input.action === 'revoke')
          accounts = accounts.map((a) =>
            a.account === input.account
              ? { ...a, status: 'revoked', on: false, revoked: { at: new Date().toISOString(), by: 'owner' } }
              : a,
          );
        return { status: 'done', revision: revisionOf(online), account: null };
      }
      case 'migration.maintenance':
        return {
          status: 'review',
          revision: review,
          version: 2,
          totals: {
            sources: 23,
            maintenance: 4,
            obsolete: 1,
            homeFeature: 1,
            stays: 1,
            mixed: 1,
            notMaintenance: 18,
            unjudged: 1,
            confirmed: jobs.filter((j) => j.confirmed).length,
          },
          skipped: 2,
          rows: jobs,
          next: null,
        };
      case 'migration.maintenance.confirm': {
        if (input.revision !== review) return { status: 'refused', why: 'stale', revision: review };
        review += 1;
        jobs = jobs.map((j) =>
          j.ref === input.ref
            ? { ...j, confirmed: input.confirm ? { at: new Date().toISOString() } : null }
            : j,
        );
        const row = jobs.find((j) => j.ref === input.ref);
        return row
          ? { status: 'done', revision: review, row }
          : { status: 'refused', why: 'unknown_original', revision: review };
      }
      default:
        throw new Error(`the harness doesn’t answer ${name}`);
    }
  };
  return { call: call as HomeAppApi['call'] };
}

const SETUP: Record<string, { minor: number; role: HomeRole; route: HomeRoute; connected: boolean }> = {
  online: { minor: 35, role: 'owner', route: 'home_network', connected: true },
  'online-relay': { minor: 35, role: 'owner', route: 'whombat', connected: true },
  'online-offline': { minor: 35, role: 'owner', route: 'home_network', connected: false },
  maintenance: { minor: 35, role: 'owner', route: 'home_network', connected: true },
  'maintenance-admin': { minor: 35, role: 'admin', route: 'home_network', connected: true },
  'maintenance-relay': { minor: 35, role: 'owner', route: 'whombat', connected: true },
  older: { minor: 34, role: 'owner', route: 'home_network', connected: true },
};
const setup = SETUP[area] ?? (SETUP.online as (typeof SETUP)[string]);

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(standIn);
  const [client] = useState(() => makeHomeBoxQueryClient());
  const o = useMemo(() => ({ locale: tag, timeZone: 'Europe/Amsterdam' }), [tag]);
  const here = useMemo(() => {
    const version = { major: 2, minor: setup.minor };
    return {
      box: 'hb_birchrow',
      base: '/homebox/hb_birchrow',
      role: setup.role,
      version,
      app,
      state: setup.connected
        ? { phase: 'open', route: setup.route, api: version, you: null, reach: null }
        : { phase: 'closed', why: 'unreachable', since: new Date().toISOString(), retryAt: null },
    } as unknown as HomeBoxHere;
  }, [app]);
  const ctx = useMemo(
    () => ({ here, home: 'Birch Row', o, w: homeMigrateWords(tag), later: () => {} }),
    [here, o, tag],
  );
  const online = area.startsWith('online') || area === 'older';
  return (
    <QueryClientProvider client={client}>
      <div data-home-online-area={area}>
        {online ? (
          <div className={`${settings.page} ${settings.pageWide}`}>
            <HomeOnlineAccountsCard here={here} />
          </div>
        ) : null}
        {!online || area === 'older' ? (
          <div className={migrate.page}>
            <MaintenanceReview ctx={ctx} />
          </div>
        ) : null}
      </div>
    </QueryClientProvider>
  );
}

function Harness() {
  const [services] = useState(() => createAppServices({ fixtures: true }));
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({ component: Area }),
      history: createMemoryHistory({ initialEntries: ['/'] }),
      notFoundMode: 'root',
    }),
  );
  return (
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
