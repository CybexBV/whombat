/**
 * Context and read hooks for `AppServices`, kept separate from `providers.tsx` so Home-only
 * and shared shell components can read optional managed/session context without statically
 * importing Work's `WhombatClientProvider` or messaging attachment providers.
 */
import type { Edition } from '@whombat/protocol/session';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { AppServices } from './services';

export const AppServicesContext = createContext<AppServices | null>(null);

/** The managed context when running over an appliance session, else null (works outside <Providers> too). */
export function useManaged(): AppServices['managed'] {
  return useContext(AppServicesContext)?.managed ?? null;
}

/**
 * The open box's edition (HE-58; AP-5429): what its page learnt before connecting, else what the session's welcome says
 * (`commercial` until one opened, and in fixture mode). A community box has no relay, control, remote help, licence or
 * phone push, so what needs them isn't shown.
 */
export function useEdition(): Edition {
  const services = useContext(AppServicesContext);
  const session = services?.managed ? services.session : null;
  const said = useSyncExternalStore(
    (change) => (session ? session.onState(change) : () => {}),
    () => {
      const s = session?.state();
      return s?.status === 'open' ? s.info.edition : null;
    },
  );
  return services?.managed?.edition ?? said ?? 'commercial';
}

/** Whether the open box is the community edition (`useEdition`). */
export function useCommunity(): boolean {
  return useEdition() === 'community';
}

/** The app's services, or null outside <Providers> (stories, isolated component tests). */
export function useOptionalAppServices(): AppServices | null {
  return useContext(AppServicesContext);
}

/** The services where there are some: parts the app shows before a Whombat's are ready read null. */
export function useAppServicesOrNull(): AppServices | null {
  return useContext(AppServicesContext);
}

export function useAppServices(): AppServices {
  const services = useContext(AppServicesContext);
  if (!services) throw new Error('useAppServices must be used inside <Providers>');
  return services;
}
