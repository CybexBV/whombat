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
 * `offline` the session away; `older` a Home box at 2.32. `flow` is `setup` at 2.42, where the lawn's own feedback is a
 * flow switch (`measures: 'flow'`) its form can change; `older-flow` the same setup agreed at 2.41, which can't say what
 * a zone measures, so the lawn is not edited there.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { HomeAppApi, HomeRole, HomeRoute, WorkflowKind } from '@whombat/client/home-box-app';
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
  flow: { minor: 42, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
  'older-flow': { minor: 41, role: 'owner', route: 'home_network', connected: true, kind: 'water' },
};
const here = AREAS[area] ?? (AREAS.owner as (typeof AREAS)[string]);
const FLOW = area === 'flow' || area === 'older-flow';

type Call = (name: string, input: Record<string, unknown>) => Promise<unknown>;
interface Entry {
  readonly section: string;
  readonly item: { readonly id?: string; readonly feedback?: Record<string, unknown> | null };
}

/**
 * Fern Yard's water setup with the lawn's own feedback a flow switch (Home API 2.42), as the saved setup holds it: a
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

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(() => (FLOW ? withFlowLawn(fernYard('setup')) : fernYard(area)));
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
        {area === 'card' ? (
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
