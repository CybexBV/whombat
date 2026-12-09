/**
 * The web's Home-only pages (docs/decisions/home.md): on app.whombat.com, a person with no Whombat in this browser opens
 * their Whombat Home box's pages (`/homebox/<key>`: Home, People, Settings) and its invites (`/home/join`). The same
 * frame and pages as inside a Whombat, over a router of their own: the Home box is reached straight at its own address
 * through its own Link, with this browser's own key. Anything else, and the menu's way back, leaves for the account
 * site's Whombats.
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
  initial,
}: {
  /** Leaves the Home-only pages for the account site's Whombats. */
  onLeave: () => void;
  /** The Home boxes service (tests); this browser's own by default. */
  hub?: HomeBoxHub;
  /** Starts at this address in memory (tests); the browser's address by default. */
  initial?: string;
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
      <Providers services={made.services}>
        <RouterProvider router={made.router} />
      </Providers>
    </LeaveContext.Provider>
  );
}
