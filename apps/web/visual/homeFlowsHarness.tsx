/**
 * Home flows harness (dev only, served by Vite at `/visual/homeFlows.html`). Draws the Flows and Scripts cards of
 * Automations (`features/homeBox/HomeFlows.tsx`) with the app's providers and styles over the stand-in Home box of
 * flows (`createFakeFlows`, whose every answer is read through the contract's schema), so a flow's editor, its review,
 * the try-out and a script's editor are on one page with controlled data and their buttons work. The home and
 * everything in it are invented. The column is Home's own (HomeSection's page and body), so 390 and 1440 wide draw as
 * the tab does.
 *
 *   /visual/homeFlows.html?area=flows&theme=dark&lang=nl     one area: flows, admin, offline, older, member
 *
 * `flows` is an owner on a Home box at 2.36, `admin` the same for an admin, `offline` the session away (read only),
 * `older` a Home box at 2.35 and `member` a member (neither sees the cards).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { HomeAppApi, HomeRole } from '@whombat/client/home-box-app';
import { createFakeFlows } from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { HomeFlowsFor } from '../src/features/homeBox/HomeFlows';
import styles from '../src/features/homeBox/HomeSection.module.css';
import { RulesContext } from '../src/features/homeBox/homeRulesContext';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'flows';
writeStoredTheme(theme);
applyTheme(theme);

/* An invented home ----------------------------------------------------------------------------------------------- */

const ROOMS = [
  { id: 'bedroom', name: 'Bedroom' },
  { id: 'kitchen', name: 'Kitchen' },
  { id: 'living-room', name: 'Living room' },
  { id: 'bathroom', name: 'Bathroom' },
  { id: 'garden', name: 'Garden' },
];
const roomName = (id: string) => ROOMS.find((r) => r.id === id)?.name ?? id;

const light = (id: string, name: string, room: string) => ({
  id,
  name,
  room,
  roomName: roomName(room),
  main: {
    id: `${id}.on`,
    name: 'Light',
    reading: { kind: 'on', on: false },
    range: { kind: 'on' },
    writable: true,
  },
  more: [],
});
const reads = (id: string, name: string, room: string, value: string, word: string, reading: object) => ({
  id,
  name,
  room,
  roomName: roomName(room),
  main: { id: `${id}.${value}`, name: word, reading, writable: false },
  more: [],
});

const DEVICES = [
  light('bedroom-lamp', 'Bedside lamp', 'bedroom'),
  light('kitchen-ceiling', 'Ceiling', 'kitchen'),
  light('kitchen-island', 'Island', 'kitchen'),
  light('kitchen-dining-table', 'Dining table', 'kitchen'),
  light('living-reading-lamp', 'Reading lamp', 'living-room'),
  reads('bathroom-thermostat', 'Thermostat', 'bathroom', 'temperature', 'Temperature', {
    kind: 'number',
    value: 22.5,
    unit: '°C',
  }),
  reads('bathroom-window', 'Window', 'bathroom', 'open', 'Open', { kind: 'open', open: false }),
  reads('garden-weather', 'Weather', 'garden', 'humidity', 'Humidity', {
    kind: 'number',
    value: 71,
    unit: '%',
  }),
];

const SETUP: Record<string, { minor: number; role: HomeRole; connected: boolean }> = {
  flows: { minor: 36, role: 'owner', connected: true },
  admin: { minor: 36, role: 'admin', connected: true },
  offline: { minor: 36, role: 'owner', connected: false },
  older: { minor: 35, role: 'owner', connected: true },
  member: { minor: 36, role: 'member', connected: true },
};
const setup = SETUP[area] ?? (SETUP.flows as (typeof SETUP)[string]);

/**
 * The stand-in Home box: flows and scripts in memory, and the review of a flow's draft, as the Home box's own calls
 * answer an owner. Anything else is turned away as a Home box turns away a call it doesn't know.
 */
function standIn(): HomeAppApi {
  const fake = createFakeFlows({ now: () => new Date() });
  const call = async (name: string, input: Record<string, unknown>) => {
    if (name === 'rules.flows') return fake.answer(input);
    if (name === 'rules.operations') {
      const review = fake.review(input);
      if (review) return review;
    }
    if (name === 'rules') return { rules: [], total: 0, next: null };
    throw Object.assign(new Error(`${name} isn't in this harness`), { code: 'unknown_call' });
  };
  return { call: call as HomeAppApi['call'], reviewSession: () => () => true };
}

function Tab() {
  const { language } = useWebI18n();
  const [app] = useState(standIn);
  const [client] = useState(() => makeHomeBoxQueryClient());
  const r = useMemo(
    () =>
      ({
        app,
        base: '/homebox/harness',
        role: setup.role,
        minor: setup.minor,
        may: setup.role !== 'member',
        home: 'Home',
        o: { locale: language, timeZone: 'Europe/Amsterdam' },
        roomOrder: ROOMS.map((room) => room.id),
        rooms: ROOMS,
        devices: DEVICES,
        rules: { data: { rules: [] } },
        switching: null,
      }) as never,
    [app, language],
  );
  return (
    <QueryClientProvider client={client}>
      <div className={styles.scroll} data-home-flows-area={area}>
        <div className={styles.page}>
          <div className={styles.body}>
            <RulesContext.Provider value={r}>
              <HomeFlowsFor r={r} connected={setup.connected} />
            </RulesContext.Provider>
          </div>
        </div>
      </div>
    </QueryClientProvider>
  );
}

function Harness() {
  const [services] = useState(() => createAppServices({ fixtures: true }));
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({ component: Tab }),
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
