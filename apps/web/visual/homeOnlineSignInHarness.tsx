/**
 * Online sign-in harness (dev only, served by Vite at `/visual/homeOnlineSignIn.html`). Draws the owner's online
 * accounts of Settings (`features/homeBoxApp/HomeOnlineAccounts.tsx`) at Home API 2.41, with the sign-in sheet
 * (`HomeOnlineSignIn.tsx`), in the app's providers and styles, over the stand-in Home box and provider of
 * `@whombat/client/home-box-app/fake` for Birch Row, an invented home: no real provider, account or address behind it.
 *
 *   /visual/homeOnlineSignIn.html?area=offered&theme=dark&lang=nl
 *
 * Areas: `offered` the owner at home with sign-in offered for Home Connect; `away` the owner through the box's own Link
 * (sign in at home); `missing` the owner at home on a Home box with no sign-in set up. Every call the page makes is kept
 * in `window.__homeCalls`, and `window.__homeSignIn` plays the owner at the stand-in provider's page (`approve`,
 * `deny`), makes the provider fail, and starts a new session, so the spec can drive every state without a real one.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { HomeRoute, OnlineAccountRow } from '@whombat/client/home-box-app';
import {
  createFakeOnlineHome,
  type FakeOnlineHome,
  type FakeOnlineProviderFault,
} from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import type { HomeBoxHere } from '../src/features/homeBoxApp/context';
import { HomeOnlineAccountsCard } from '../src/features/homeBoxApp/HomeOnlineAccounts';
import settings from '../src/features/homeBoxApp/HomePeoplePage.module.css';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'offered';
writeStoredTheme(theme);
applyTheme(theme);

declare global {
  interface Window {
    __homeCalls: string[];
    __homeSignIn: {
      /** Plays the owner saying yes, or no, on the provider's page for the newest code. */
      approve: () => boolean;
      deny: () => boolean;
      /** Makes the stand-in provider's next answer at `endpoint` go wrong. */
      fail: (endpoint: 'authorize' | 'token', fault: FakeOnlineProviderFault) => void;
      /** A new session with the same Home box, as after the app reconnects. */
      newSession: () => void;
    };
  }
}
window.__homeCalls = [];

/* Birch Row, an invented home ------------------------------------------------------------------------------------- */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const KITCHEN: OnlineAccountRow = {
  account: 'oa_1a2b3c4d5e6f7081',
  provider: 'home_connect',
  label: 'Birch Row kitchen',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: ahead(90),
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
};

const ACCOUNTS: OnlineAccountRow[] = [
  KITCHEN,
  {
    ...KITCHEN,
    account: 'oa_2b3c4d5e6f708192',
    label: 'Utility room, the washer and dryer by the back door',
    status: 'active',
    granted: ['identify', 'monitor'],
    consentUntil: ahead(40),
    signedIn: ago(60 * 24 * 12),
    lastSuccess: ago(6),
  },
  {
    ...KITCHEN,
    account: 'oa_3c4d5e6f708192a3',
    label: 'Holiday flat',
    status: 'active',
    requested: ['identify'],
    granted: ['identify'],
    consentUntil: ago(60 * 24),
    signedIn: ago(60 * 24 * 91),
    lastSuccess: ago(60 * 25),
  },
];

/** The same made-up bytes every time, so a code and its handle look alike from one run to the next. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return (bytes: number) => {
    const out = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i += 1) {
      s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
      out[i] = s >>> 24;
    }
    return out;
  };
}

const ROUTES: Record<string, HomeRoute> = {
  offered: 'home_network',
  away: 'own_link',
  missing: 'home_network',
};

function standIn(): FakeOnlineHome {
  const box = createFakeOnlineHome({
    rows: ACCOUNTS,
    route: ROUTES[area] ?? 'home_network',
    settings: area === 'missing' ? [] : undefined,
    random: seeded(17),
    provider: { random: seeded(40) },
  });
  const call = box.api.call;
  box.api.call = ((name: Parameters<typeof call>[0], input: Parameters<typeof call>[1]) => {
    window.__homeCalls.push(name);
    return call(name, input);
  }) as typeof call;
  return box;
}

function Area() {
  const [box] = useState(standIn);
  const [client] = useState(() => makeHomeBoxQueryClient());
  const [session, setSession] = useState(0);
  useEffect(() => {
    window.__homeSignIn = {
      approve: () => {
        const [code] = box.provider.open().slice(-1);
        return code ? box.provider.approve(code) : false;
      },
      deny: () => {
        const [code] = box.provider.open().slice(-1);
        return code ? box.provider.deny(code) : false;
      },
      fail: (endpoint, fault) => box.provider.fail(endpoint, fault),
      newSession: () => setSession((n) => n + 1),
    };
  }, [box]);
  const here = useMemo(() => {
    const version = { major: 2, minor: 41 };
    return {
      box: 'hb_birchrow',
      base: '/homebox/hb_birchrow',
      role: 'owner',
      version,
      app: box.api,
      // A new object for each session, as the connection makes one.
      state: {
        phase: 'open',
        route: ROUTES[area] ?? 'home_network',
        api: version,
        you: null,
        reach: null,
        session,
      },
    } as unknown as HomeBoxHere;
  }, [box, session]);
  return (
    <QueryClientProvider client={client}>
      <div data-home-online-area={area}>
        <div className={`${settings.page} ${settings.pageWide}`}>
          <HomeOnlineAccountsCard here={here} />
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
