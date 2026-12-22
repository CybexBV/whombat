/**
 * Home safety harness (dev only, served by Vite at `/visual/homeSafety.html`). Draws the warnings that stand above every
 * page of a home (`features/homeBox/HomeSafety.tsx`), the card on Home, and the detectors' settings
 * (`HomeSafetySetup.tsx`), with the app's providers and styles over the made-up detectors of the shared fake
 * (`createDemoSafety`), which answers as the contract does.
 *
 *   /visual/homeSafety.html?area=smoke&theme=dark&lang=nl
 *
 * `quiet` nothing goes off and one detector went quiet; `smoke` smoke at night; `leak` a leak whose detector was lost;
 * `both` two at once with a test; `offline` smoke, and then the session went away; `member` a member's card; `settings`
 * the owner's settings; `fresh` and `fresh-settings` the card and the settings before anyone saved them, with a detector
 * Home never heard from; `none-settings` those of a home without any.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { HomeAppApi, HomeRole } from '@whombat/client/home-box-app';
import { createDemoSafety, isSafetyCall } from '@whombat/client/home-box-app/fake-guard';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { HomeSafety, HomeSafetyWarnings } from '../src/features/homeBox/HomeSafety';
import { HomeSafetySetup } from '../src/features/homeBox/HomeSafetySetup';
import page from '../src/features/homeBox/HomeSection.module.css';
import s from '../src/features/homeBox/Household.module.css';
import settings from '../src/features/homeBoxApp/HomePeoplePage.module.css';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'quiet';
writeStoredTheme(theme);
applyTheme(theme);

const PEOPLE = [
  { person: 'hp_femkebrookendaaa', name: 'Femke', role: 'owner' as HomeRole },
  { person: 'hp_joostbrookendaaa', name: 'Joost van der Linden-Bakker', role: 'member' as HomeRole },
];
const me = area === 'member' ? PEOPLE[1] : PEOPLE[0];

function standIn(): HomeAppApi {
  const safety = createDemoSafety({
    now: () => Date.now(),
    people: () => PEOPLE,
    routines: true,
    fresh: area.startsWith('fresh'),
    empty: area.startsWith('none'),
  });
  if (area === 'smoke' || area === 'offline' || area === 'both') safety.goOff('smoke');
  if (area === 'leak' || area === 'both') safety.goOff('water');
  if (area === 'leak') safety.settle('water', 'lost');
  const call = async (name: string, input: Record<string, unknown>) => {
    if (isSafetyCall(name as never)) return safety.answer(name as never, input, me as never);
    if (name === 'people')
      return {
        you: me?.person,
        people: PEOPLE.map((p) => ({ ...p, since: '2026-01-01T10:00:00+01:00', ways: null })),
      };
    throw new Error(`the harness doesn’t answer ${name}`);
  };
  return { call: call as HomeAppApi['call'] };
}

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(standIn);
  const [client] = useState(() => makeHomeBoxQueryClient());
  // The session goes away once the warning was read: it has to stay.
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    if (area !== 'offline') return;
    const id = setTimeout(() => setConnected(false), 600);
    return () => clearTimeout(id);
  }, []);
  const o = useMemo(() => ({ locale: tag, timeZone: 'Europe/Amsterdam' }), [tag]);
  const place = useMemo(
    () => ({ app, version: { major: 2 as const, minor: 59 }, role: me?.role ?? null, connected }),
    [app, connected],
  );
  return (
    <QueryClientProvider client={client}>
      <div className={page.scroll} data-home-safety-area={area}>
        <HomeSafetyWarnings place={place} o={o} />
        {area.endsWith('settings') ? (
          <div className={`${settings.page} ${settings.pageWide}`}>
            <HomeSafetySetup place={place} o={o} />
          </div>
        ) : (
          <div className={page.page}>
            <div className={page.body}>
              <div className={s.root}>
                <div className={s.columns}>
                  <div className={s.column}>
                    <HomeSafety place={place} o={o} setupHref="/settings" />
                  </div>
                </div>
              </div>
            </div>
          </div>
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
