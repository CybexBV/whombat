/**
 * A Whombat Home box's own pages on the web (docs/decisions/home.md): on app.whombat.com, `/homebox/<key>` (Home,
 * People, Settings) and its invites (`/home/join`), over a router of their own and never inside a Whombat's pages, as a
 * Home box works on its own. The Home box is reached with this browser's own key: at its own address through its own
 * Link, and through one of the person's Whombats only as the last way in when the app holds them (`unified`, with the
 * app's Home boxes service). Anything else, and the menu's way back, leaves for the person's Whombats.
 */

import {
  type AnyRouter,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import type { UnifiedSwitch } from '../unified/unifiedSwitch';
import { HomeFrameSwitchProvider } from './context';
import { HomePushKeyProvider } from './HomeNotifyParts';
import { homeOnlyHub, noWhombatSession } from './homeOnly';
import type { HomeBoxHub } from './hub';
import { homeBoxRoutes, homeJoinRoute } from './routes';

const LeaveContext = createContext<() => void>(() => {});

/** Where the Home-only pages have nothing: back to the account site's Whombats. */
function Leave() {
  const leave = useContext(LeaveContext);
  useEffect(() => leave(), [leave]);
  return null;
}

function homeOnlyRouter(services: AppServices, initial?: string): AnyRouter {
  const root = createRootRoute({ component: Outlet, notFoundComponent: Leave });
  const index = createRoute({ getParentRoute: () => root, path: '/', component: Leave });
  const tree = root.addChildren([index, homeJoinRoute(() => root), homeBoxRoutes(() => root)]);
  return createRouter({
    routeTree: tree,
    context: { services },
    ...(initial && { history: createMemoryHistory({ initialEntries: [initial] }) }),
    defaultPreloadStaleTime: 0,
  });
}

export function HomeOnlyApp({
  onLeave,
  hub: given,
  unified,
  initial,
  pushVapidKey,
}: {
  /** Leaves the Home-only pages for the account site's Whombats. */
  onLeave: () => void;
  /** The Home boxes service: the app's, over the person's Whombats, where it holds them; this browser's own by default. */
  hub?: HomeBoxHub;
  /** The person's Whombats as the app holds them, for the name's menu; absent with none here. */
  unified?: UnifiedSwitch;
  /** Starts at this address in memory (tests); the browser's address by default. */
  initial?: string;
  /** Control's VAPID key, for this browser's messages from a Home box; absent where no control is behind the page. */
  pushVapidKey?: () => Promise<string | null>;
}) {
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;
  const [leave] = useState(() => () => leaveRef.current());
  const [made] = useState(() => {
    const holder: { router: AnyRouter | null } = { router: null };
    const hub =
      given ??
      homeOnlyHub({
        open: (box, path) => void holder.router?.navigate({ to: homeBoxPath(box, path) }),
        leave,
      });
    const services = createAppServices({ session: noWhombatSession(), realtime: null, homeBoxes: hub });
    holder.router = homeOnlyRouter(services, initial);
    return { services, router: holder.router };
  });
  return (
    <LeaveContext.Provider value={leave}>
      <HomeFrameSwitchProvider value={unified ?? null}>
        <Providers services={made.services}>
          <HomePushKeyProvider value={pushVapidKey ?? null}>
            <RouterProvider router={made.router} />
          </HomePushKeyProvider>
        </Providers>
      </HomeFrameSwitchProvider>
    </LeaveContext.Provider>
  );
}
