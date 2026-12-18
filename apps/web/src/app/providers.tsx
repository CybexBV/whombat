import type { AvatarLook } from '@whombat/avatars';
import { AgentLookProvider, useAgentLook } from '@whombat/avatars/look-context';
import { WhombatClientProvider } from '@whombat/client/react';
import { type ReactNode, useMemo } from 'react';
import { ToastProvider } from '../components/Toast';
import { AttachmentSourceProvider } from '../features/messaging/attachmentSource';
import { LanguageBoundary, WebI18nProvider } from '../i18n/provider';
import {
  AppServicesContext,
  useAppServices,
  useAppServicesOrNull,
  useCommunity,
  useEdition,
  useManaged,
  useOptionalAppServices,
} from './appServicesContext';
import type { AppServices } from './services';
import { ThemeProvider } from './theme';

export { useAppServices, useAppServicesOrNull, useCommunity, useEdition, useManaged, useOptionalAppServices };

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
