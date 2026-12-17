/**
 * Equipment review harness (dev only, served by Vite at `/visual/homeEquipmentReview.html`). Draws the owner's equipment
 * review of Energy (`features/homeBox/HomeEquipmentReview.tsx`) in the Home page's layout and tokens with the app's
 * providers and styles, over the made-up Home box of the client's fake (`createDemoEquipment`): invented equipment, no
 * Victron, charger or ventilation and no Home box behind it.
 *
 *   /visual/homeEquipmentReview.html?area=owner&theme=dark&lang=nl
 *
 * Areas: `owner` the owner at home at 2.37 (one device pinned, the charger waiting, the ventilation kept); `fresh` a new
 * or restored Home box where all three wait; `invalid` a pin that no longer holds and a device that only reads; `admin`
 * an admin; `relay` the owner through a Whombat; `older` a Home box at 2.36. Every call the page makes is kept in
 * `window.__homeCalls`, so the spec can check that nothing was asked where nothing may be.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { HomeAppApi, HomeRole } from '@whombat/client/home-box-app';
import { createDemoEquipment, type FakeEquipmentState } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { EquipmentReview } from '../src/features/homeBox/HomeEquipmentReview';
import page from '../src/features/homeBox/HomeSection.module.css';
import type { HomeBoxHere } from '../src/features/homeBoxApp/context';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'owner';
writeStoredTheme(theme);
applyTheme(theme);

declare global {
  interface Window {
    __homeCalls: string[];
  }
}
window.__homeCalls = [];

type Route = Extract<HomeBoxHere['state'], { phase: 'open' }>['route'];
type Start = Partial<Record<'victron-gx' | 'car-charger' | 'ventilation', FakeEquipmentState>>;

const FRESH: Start = {
  'victron-gx': { status: 'missing' },
  'car-charger': { status: 'missing' },
  ventilation: { status: 'missing' },
};
const INVALID: Start = {
  'victron-gx': { status: 'invalid', why: 'pin_stale' },
  'car-charger': { status: 'read_only' },
  ventilation: { status: 'invalid', why: 'source_mismatch' },
};

const SETUP: Record<string, { minor: number; role: HomeRole; route: Route; start?: Start }> = {
  owner: { minor: 37, role: 'owner', route: 'home_network' },
  fresh: { minor: 37, role: 'owner', route: 'home_network', start: FRESH },
  invalid: { minor: 37, role: 'owner', route: 'home_network', start: INVALID },
  admin: { minor: 37, role: 'admin', route: 'home_network' },
  relay: { minor: 37, role: 'owner', route: 'whombat' },
  older: { minor: 36, role: 'owner', route: 'home_network' },
};
const setup = SETUP[area] ?? (SETUP.owner as (typeof SETUP)[string]);

/** The made-up Home box, answering as the owner's session at home would. */
function standIn(): HomeAppApi {
  const box = createDemoEquipment({ now: () => Date.now(), start: setup.start });
  const call = async (name: string, input: unknown) => {
    window.__homeCalls.push(name);
    if (name !== 'equipment.review') throw new Error(`the harness doesn’t answer ${name}`);
    return box.answer(input, { person: 'hp_harnessowneraaa', role: setup.role, route: setup.route });
  };
  return { call: call as HomeAppApi['call'] };
}

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(standIn);
  const [client] = useState(() => makeHomeBoxQueryClient());
  const o = useMemo(() => ({ locale: tag, timeZone: 'Europe/Amsterdam' }), [tag]);
  const here = useMemo(() => {
    const version = { major: 2, minor: setup.minor };
    return {
      box: 'hb_birchrow',
      role: setup.role,
      version,
      app,
      connection: { onLive: () => () => {} },
      state: { phase: 'open', route: setup.route, api: version, you: null, reach: null },
    } as unknown as HomeBoxHere;
  }, [app]);
  return (
    <QueryClientProvider client={client}>
      <div className={page.page} data-home-equipment-area={area}>
        <div className={page.stack}>
          <EquipmentReview here={here} o={o} />
        </div>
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
