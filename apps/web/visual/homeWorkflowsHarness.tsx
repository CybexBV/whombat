/**
 * Home workflows harness (dev only, served by Vite at `/visual/homeWorkflows.html`). Draws climate, water and charging
 * (`features/homeBox/HomeWorkflows.tsx`) and Home's card for them with the app's providers and styles, over a stand-in
 * Home box at 2.33 for Fern Yard, an invented home: a veg patch, a lawn and beds on a rain-tank pump; two heated rooms;
 * a charger on the drive. Everything is a rehearsal on simulated equipment, as Home's contract says; nothing here
 * reaches a device, a payment service or anyone's data.
 *
 *   /visual/homeWorkflows.html?area=owner&theme=dark&lang=nl     one area:
 *
 * `owner` the owner on the home network with water rehearsing; `member` a member through a Whombat (only Stop all
 * watering); `grant` a member on the home network who may water and hold the beds (and pause the drive's charger);
 * `climate` and `charging` the owner on those families (charging with its payment requests); `setup` the
 * owner with water saved but switched off, whose draft can be opened, edited, checked and saved; `card` Home's card;
 * `offline` the session away; `older` a Home box at 2.32. `flow` is `setup` at 2.43, where the lawn's own feedback is a
 * flow switch (`measures: 'flow'`) its form can change; `older-flow` the same setup agreed at 2.42, which can't say what
 * a zone measures, so the lawn is not edited there.
 *
 * The `ready-` areas are the climate of 2.57 and the garden of 2.58, over the apps' own made-up Home box
 * (`home-box-app/fake`): `ready-climate` and `ready-water` its owner at home; `ready-member` a member through a Whombat;
 * `ready-held` a floor that can't tell warm from cold and a valve two really move; `ready-live` the only place that draws
 * real use, from literals: no Home box answers so today; `ready-card` Home's card.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { HomeAppApi, HomeRole, HomeRoute, WorkflowKind } from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import page from '../src/features/homeBox/HomeSection.module.css';
import {
  HomeWorkflows,
  HomeWorkflowsCard,
  type HomeWorkflowsPlace,
} from '../src/features/homeBox/HomeWorkflows';
import f from '../src/features/homeBox/HomeWorkflows.module.css';
import s from '../src/features/homeBox/Household.module.css';
import { useWebI18n } from '../src/i18n/provider';
import { fernYard, SAM } from './homeWorkflowsWorld';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'owner';
writeStoredTheme(theme);
applyTheme(theme);

const AREAS: Record<
  string,
  { minor: number; role: HomeRole; route: HomeRoute; connected: boolean; kind: WorkflowKind }
> = {
  owner: { minor: 33, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  member: { minor: 33, role: 'member', route: 'whombat', connected: true, kind: 'water' },
  grant: { minor: 33, role: 'member', route: 'home_network', connected: true, kind: 'water' },
  climate: { minor: 33, role: 'owner', route: 'home_network', connected: true, kind: 'climate' },
  charging: { minor: 33, role: 'owner', route: 'own_link', connected: true, kind: 'charging' },
  setup: { minor: 33, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  card: { minor: 33, role: 'member', route: 'home_network', connected: true, kind: 'water' },
  offline: { minor: 33, role: 'owner', route: 'home_network', connected: false, kind: 'water' },
  older: { minor: 32, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  flow: { minor: 43, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  'older-flow': { minor: 42, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  'ready-climate': { minor: 60, role: 'owner', route: 'home_network', connected: true, kind: 'climate' },
  'ready-water': { minor: 60, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  'ready-member': { minor: 60, role: 'member', route: 'whombat', connected: true, kind: 'water' },
  'ready-held': { minor: 60, role: 'owner', route: 'home_network', connected: true, kind: 'climate' },
  'ready-live': { minor: 60, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  'ready-card': { minor: 60, role: 'member', route: 'home_network', connected: true, kind: 'climate' },
};
const here = AREAS[area] ?? (AREAS.owner as (typeof AREAS)[string]);
const FLOW = area === 'flow' || area === 'older-flow';

type Call = (name: string, input: Record<string, unknown>) => Promise<unknown>;
interface Entry {
  readonly section: string;
  readonly item: { readonly id?: string; readonly feedback?: Record<string, unknown> | null };
}

/**
 * Fern Yard's water setup with the lawn's own feedback a flow switch (Home API 2.43), as the saved setup holds it: a
 * draft opened from it says so for the lawn until a form puts the lawn back, which then says for itself what it measures.
 */
function withFlowLawn(app: HomeAppApi): HomeAppApi {
  let flow = new Set<string>();
  const call: Call = async (name, input) => {
    const out = await (app.call as unknown as Call)(name, input);
    if (name !== 'workflows.setup' || input.kind !== 'water') return out;
    const answer = out as { status?: string; items?: readonly Entry[] };
    if (input.action === 'open' && answer.status === 'draft')
      flow = new Set(input.from === 'saved' ? ['lawn'] : []);
    const put = input.put as Entry | undefined;
    if (input.action === 'put' && answer.status === 'draft' && put?.section === 'zone' && put.item.id)
      flow.delete(put.item.id);
    if (input.action !== 'read' || answer.status !== 'items' || !answer.items) return out;
    return {
      ...answer,
      items: answer.items.map((it) =>
        it.section === 'zone' && it.item.id && flow.has(it.item.id) && it.item.feedback
          ? { ...it, item: { ...it.item, feedback: { ...it.item.feedback, measures: 'flow' } } }
          : it,
      ),
    };
  };
  return { call: call as HomeAppApi['call'] };
}

type Rows = Record<string, unknown>;

/** The made-up Home box of 2.57 and 2.58 for a `ready-` area, with what only that area shows put over its answers. */
function readyHome(lang: string | undefined): HomeAppApi {
  const { session } = createFakeHomeApp({
    as: here.role === 'member' ? 'member' : 'owner',
    // The made-up box has no relay; which controls a Whombat's route opens is the app's to know.
    route: here.route === 'whombat' ? 'own_link' : here.route,
    lang: lang?.startsWith('nl') ? 'nl' : 'en',
  });
  const ask = session.call as unknown as Call;
  const over = (out: Rows, name: string, input: Rows): Rows => {
    if (area === 'ready-held' && name === 'workflows') {
      const rows = (key: string, change: (row: Rows, i: number) => Rows) => ({
        ...out,
        [key]: (out[key] as Rows[]).map(change),
      });
      if (input.part === 'circuits')
        return rows('circuits', (r) => ({
          ...r,
          now: null,
          want: 'heating',
          phase: 'held',
          waits: 'mode_unknown',
        }));
      if (input.part === 'comfort')
        return rows('comfort', (r, i) =>
          i === 0
            ? r
            : {
                ...r,
                does: 'waits',
                why: i === 1 ? 'dew_point' : 'no_reading',
                ...(i > 1 && { temperatureC: null }),
              },
        );
      if (input.part === 'owners')
        return rows('owners', (r, i) =>
          i === 0 ? { ...r, writers: ['climate', 'floor_rule', 'rules'], sends: 'rules', conflict: true } : r,
        );
    }
    if (area === 'ready-live') {
      // Drawn from literals: the only picture of real use, which no Home box answers today.
      const live = { effects: 'real', outstanding: [] };
      if (name === 'workflows' && input.part === 'summary')
        return { ...out, live, gaps: [], counts: { ...(out.counts as Rows), gaps: 0 } };
      if (name === 'workflows' && input.part === 'garden')
        return { ...out, garden: (out.garden as Rows[]).map((r) => ({ ...r, simulated: false })) };
      if (name === 'workflows.live')
        return {
          ...out,
          now: 'live',
          since: new Date(Date.now() - 9 * 86_400_000).toISOString(),
          release: { outstanding: [] },
          blockers: [],
          total: 0,
        };
    }
    return out;
  };
  const call: Call = async (name, input) => over((await ask(name, input)) as Rows, name, input);
  return { call: call as HomeAppApi['call'] };
}

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(() =>
    area.startsWith('ready-') ? readyHome(tag) : FLOW ? withFlowLawn(fernYard('setup')) : fernYard(area),
  );
  const [client] = useState(() => makeHomeBoxQueryClient());
  const [kind, setKind] = useState<WorkflowKind>(here.kind);
  const o = useMemo(() => ({ locale: tag, timeZone: 'Europe/Amsterdam' }), [tag]);
  const place: HomeWorkflowsPlace = useMemo(
    () => ({
      app,
      box: 'hb_fern',
      version: { major: 2, minor: here.minor },
      role: here.role,
      route: here.connected ? here.route : null,
      connected: here.connected,
      session: here.connected ? `${SAM}|${here.role}|${here.route}` : null,
      base: '/homebox/fern',
    }),
    [app],
  );
  return (
    <QueryClientProvider client={client}>
      <div className={f.scroll} data-home-workflows-area={area}>
        {area === 'card' || area === 'ready-card' ? (
          <div className={page.page}>
            <div className={page.body}>
              <div className={s.root}>
                <div className={s.columns}>
                  <div className={s.column}>
                    <HomeWorkflowsCard place={place} o={o} />
                  </div>
                  <div className={s.column} />
                </div>
              </div>
            </div>
          </div>
        ) : (
          <HomeWorkflows place={place} o={o} kind={kind} onKind={setKind} />
        )}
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
