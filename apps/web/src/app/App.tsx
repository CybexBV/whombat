import { createMemoryHistory, type RouterHistory, RouterProvider } from '@tanstack/react-router';
import { bindBrowserLifecycle } from '@whombat/client/web';
import { useEffect, useLayoutEffect, useState } from 'react';
import { Providers } from './providers';
import { type AppRouter, createAppRouter } from './router';
import { rememberPlace } from './routing/lastPlace';
import { bindReadingPosition, showReadingPlace } from './routing/readingPosition';
import { type AppServices, createAppServices } from './services';

export interface AppProps {
  /** Defaults to fixture mode's (`VITE_FIXTURES=1`); a box's session comes from the managed root. */
  services?: AppServices;
  /** Memory history in tests and Storybook. */
  history?: RouterHistory;
}

declare global {
  interface Window {
    /** Dev only: the running app's services and router (visual tests, debugging). */
    __WHOMBAT__?: { services: AppServices; router: AppRouter };
  }
}

export function App({ services: given, history }: AppProps) {
  const [services] = useState(() => given ?? createAppServices());
  const [router, setRouter] = useState(() => (history ? createAppRouter({ services, history }) : null));

  // The browser router wraps pushState and listens to Back. Give those hooks the same lifetime as
  // this box's screen. Creating one in render leaks a listener per switch and per discarded render.
  useLayoutEffect(() => {
    if (history) return;
    const active = createAppRouter({ services });
    const stopReading = services.managed && bindReadingPosition(services.queryClient);
    setRouter(active);
    return () => {
      stopReading?.();
      active.history.flush();
      active.history.destroy();
      // A loader can still redirect after unmount. It must not move the next box's page.
      active.update({
        context: { services },
        history: createMemoryHistory({ initialEntries: [active.history.location.href] }),
      });
    };
  }, [services, history]);

  useEffect(() => {
    const device = services.managed?.applianceId;
    if (!device || !router || history) return;
    return router.subscribe('onResolved', ({ toLocation }) => {
      if (!router.state.matches.every((match) => match.status === 'success')) return;
      // The session that just left can finish loading after a switch. Only tag the entry we still show.
      const current = window.history.state;
      if (!current?.__TSR_key || current.__TSR_key !== toLocation.state.__TSR_key) return;
      if (!current.whombatSelection) {
        History.prototype.replaceState.call(
          window.history,
          {
            ...current,
            whombatSelection: { kind: 'box', device },
          },
          '',
        );
      }
      const place = rememberPlace(services.queryClient, toLocation.href);
      showReadingPlace(services.queryClient, current.__TSR_key, place);
    });
  }, [router, services, history]);

  useEffect(() => (services.realtime ? bindBrowserLifecycle(services.realtime) : undefined), [services]);

  useEffect(() => {
    if (!import.meta.env.DEV || !router) return;
    window.__WHOMBAT__ = { services, router };
    return () => {
      if (window.__WHOMBAT__?.router === router) delete window.__WHOMBAT__;
    };
  }, [services, router]);

  if (!router) return null;
  return (
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>
  );
}
