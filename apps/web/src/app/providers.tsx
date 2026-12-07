import type { AvatarLook } from '@whombat/avatars';
import { AgentLookProvider, useAgentLook } from '@whombat/avatars/look-context';
import { WhombatClientProvider } from '@whombat/client/react';
import type { Edition } from '@whombat/protocol/session';
import { createContext, type ReactNode, useContext, useMemo, useSyncExternalStore } from 'react';
import { ToastProvider } from '../components/Toast';
import { AttachmentSourceProvider } from '../features/messaging/attachmentSource';
import { LanguageBoundary, WebI18nProvider } from '../i18n/provider';
import type { AppServices } from './services';
import { ThemeProvider } from './theme';

const AppServicesContext = createContext<AppServices | null>(null);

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

/** The app's services (client, realtime, query cache, fixture flag). */
/** The services where there are some: parts the app shows before a Whombat's are ready read null. */
export function useAppServicesOrNull(): AppServices | null {
  return useContext(AppServicesContext);
}

export function useAppServices(): AppServices {
  const services = useContext(AppServicesContext);
  if (!services) throw new Error('useAppServices must be used inside <Providers>');
  return services;
}

/**
 * App-wide providers: data (`@whombat/client` + TanStack Query), language, theme and toasts. The socket is
 * opened by the burrow shell once it knows which burrow to connect to (`connect={false}` here).
 */
export function Providers({ services, children }: { services: AppServices; children: ReactNode }) {
  return (
    <AppServicesContext.Provider value={services}>
      <WebI18nProvider boxId={services.managed?.applianceId ?? null} queryClient={services.queryClient}>
        <BoxProviders services={services}>
          <ThemeProvider>
            <ToastProvider>
              <LanguageBoundary>{children}</LanguageBoundary>
            </ToastProvider>
          </ThemeProvider>
        </BoxProviders>
      </WebI18nProvider>
    </AppServicesContext.Provider>
  );
}

/**
 * One Whombat's data: its services, client, query cache and files. Inside `Providers`, and on its own around one
 * Whombat's rows and thread in All Whombats (unified-app.md), where the page's language, theme and toasts stay. `pipe`
 * false: another scope of the same Whombat already puts its events into its cache. `look`: its agent's, for every
 * picture of the agent in there (All Whombats shows several Whombats' agents side by side).
 */
export function BoxProviders({
  services,
  pipe = true,
  look,
  children,
}: {
  services: AppServices;
  pipe?: boolean;
  look?: AvatarLook | null | undefined;
  children: ReactNode;
}) {
  // Without its own look, the one around it (a Whombat's own app sets it under the router).
  const around = useAgentLook();
  const attachmentSource = useMemo(
    () =>
      services.resources
        ? ({ mode: 'session', session: services.session, resources: services.resources } as const)
        : ({ mode: 'url' } as const),
    [services],
  );
  return (
    <AppServicesContext.Provider value={services}>
      <WhombatClientProvider
        client={services.client}
        realtime={services.realtime}
        queryClient={services.queryClient}
        connect={false}
        commands={services.managed ? services.commands : null}
        pipe={pipe}
      >
        <AttachmentSourceProvider value={attachmentSource}>
          <AgentLookProvider value={look ?? around}>{children}</AgentLookProvider>
        </AttachmentSourceProvider>
      </WhombatClientProvider>
    </AppServicesContext.Provider>
  );
}
