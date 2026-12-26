/**
 * Lazy screen chunks for the web router: every screen lives in its feature's own chunk so the router loads
 * it with its route (and on hover via `defaultPreload: 'intent'`) without suspending the page it replaces. A screen
 * that shows Finance's or the servers' words fetches them with its chunk (`withCatalogParts`).
 */
import { lazyRouteComponent } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { withCatalogParts } from '../../i18n/parts';
import { fixtureMode } from '../fixtureMode';

export const BranchRoomScreen = lazyRouteComponent(
  () => import('../../features/branch/BranchRoomScreen'),
  'BranchRoomScreen',
);
export const RunScreen = lazyRouteComponent(() => import('../../features/runs/RunScreen'), 'RunScreen');
export const DeploysScreen = lazyRouteComponent(
  () => import('../../features/deploys/DeploysScreen'),
  'DeploysScreen',
);
export const WhatsNewScreen = lazyRouteComponent(
  () => import('../../features/whatsNew/WhatsNewScreen'),
  'WhatsNewScreen',
);
export const CanvasesScreen = lazyRouteComponent(
  () => import('../../features/canvas/CanvasesScreen'),
  'CanvasesScreen',
);
export const CanvasScreen = lazyRouteComponent(
  () => import('../../features/canvas/CanvasScreen'),
  'CanvasScreen',
);
export const AuditLogScreen = lazyRouteComponent(
  () => import('../../features/audit/AuditLogScreen'),
  'AuditLogScreen',
);
/** Settings draws its list and Profile with its own code; every other page fetches its chunk and words as it opens. */
export const SettingsScreen = lazyRouteComponent(
  () => import('../../features/settings/SettingsScreen'),
  'SettingsScreen',
);
export const ScreenEditorPage = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/screens/editor/ScreenEditor')),
  'ScreenEditorPage',
);
export const ScreensPage = lazyRouteComponent(
  () => import('../../features/screens/ScreensPage'),
  'ScreensPage',
);
export const FixtureScreenMode = lazyRouteComponent(async () => {
  const mode = await fixtureMode?.screenMode();
  return { FixtureScreenMode: mode?.FixtureScreenMode ?? NoFixtureScreen };
}, 'FixtureScreenMode');
function NoFixtureScreen(_: { as?: string | undefined }) {
  return null;
}
export const FeedbackNewIntegrationPage = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/feedback/IntegrationPages')),
  'FeedbackNewIntegrationPage',
);
export const FeedbackIntegrationPage = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/feedback/IntegrationPages')),
  'FeedbackIntegrationPage',
);
export const SearchScreen = lazyRouteComponent(
  () => import('../../features/search/SearchScreen'),
  'SearchScreen',
);
export const VaultScreen = lazyRouteComponent(
  () => import('../../features/vault/VaultScreen'),
  'VaultScreen',
);
export const FilesScreen = lazyRouteComponent(
  () => import('../../features/files/FilesScreen'),
  'FilesScreen',
);
export const FilesSpaceScreen = lazyRouteComponent(
  () => import('../../features/files/FilesSpaceScreen'),
  'FilesSpaceScreen',
);
export const FinanceFilesScreen = lazyRouteComponent(
  withCatalogParts(['finance'], () => import('../../features/files/FinanceFilesScreen')),
  'FinanceFilesScreen',
);
export const FinanceScreen = lazyRouteComponent(
  withCatalogParts(['finance'], () => import('../../features/finance/FinanceScreen')),
  'FinanceScreen',
);
export const HomeSectionScreen = lazyRouteComponent(
  () => import('../../features/homeBox/HomeSection'),
  'HomeSectionScreen',
);
/** A shared Home box's wall screen, for a tablet on the wall (Home API 2.8). */
export const HomeWallScreen = lazyRouteComponent(
  () => import('../../features/homeBox/HomeWall'),
  'HomeWallScreen',
);
export const AutomationsScreen = lazyRouteComponent(
  () => import('../../features/automations/AutomationsScreen'),
  'AutomationsScreen',
);
export const AutomationScreen = lazyRouteComponent(
  () => import('../../features/automations/AutomationScreen'),
  'AutomationScreen',
);
export const AutomationRunScreen = lazyRouteComponent(
  () => import('../../features/automations/AutomationRunScreen'),
  'AutomationRunScreen',
);
export const TeamReportsScreen = lazyRouteComponent(
  () => import('../../features/teamReports/TeamReportsScreen'),
  'TeamReportsScreen',
);
export const NewTeamReportScreen = lazyRouteComponent(
  () => import('../../features/teamReports/NewTeamReportScreen'),
  'NewTeamReportScreen',
);
export const TeamReportScreen = lazyRouteComponent(
  () => import('../../features/teamReports/TeamReportScreen'),
  'TeamReportScreen',
);
export const NeedsYouScreen = lazyRouteComponent(
  () => import('../../features/needsYou/NeedsYouScreen'),
  'NeedsYouScreen',
);
export const ConnectionsPages = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/settings/ConnectionsPages')),
  'ConnectionsPages',
);
export const DoneScreen = lazyRouteComponent(() => import('../../features/home/DoneScreen'), 'DoneScreen');
export const ProtectedScreen = lazyRouteComponent(
  () => import('../../features/protected/ProtectedScreen'),
  'ProtectedScreen',
);
export const ChatRoomScreen = lazyRouteComponent(
  () => import('../../features/chats/ChatRoomScreen'),
  'ChatRoomScreen',
);
export const ChannelRoomScreen = lazyRouteComponent(
  () => import('../../features/channels/ChannelRoomScreen'),
  'ChannelRoomScreen',
);
export const ThingScreen = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/things/ThingScreen')),
  'ThingScreen',
);
export const PlaceScreen = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/things/places/ThingPlace')),
  'PlaceScreen',
);
export const ExposureScreen = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/things/exposure/ExposureScreen')),
  'ExposureScreen',
);
export const SecurityScreen = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/things/security/SecurityScreen')),
  'SecurityScreen',
);
export const InfrastructureScreen = lazyRouteComponent(
  withCatalogParts(['servers'], () => import('../../features/things/infrastructure/InfrastructureScreen')),
  'InfrastructureScreen',
);
export const BrandPage = lazyRouteComponent(() => import('../pages/brand/BrandPage'), 'BrandPage');
export const MobileInfoPage = lazyRouteComponent(() => import('../pages/MobileInfoPage'), 'MobileInfoPage');
export const OnboardingScreen = lazyRouteComponent(
  () => import('../../features/onboarding/OnboardingScreen'),
  'OnboardingScreen',
);
export const ConnectAiScreen = lazyRouteComponent(
  () => import('../../features/first-day/ConnectAiScreen'),
  'ConnectAiScreen',
);

/** `component` with the `preload` of the lazy screens it renders. */
export function withScreens<C extends (props: never) => ReactNode>(
  screens: readonly { preload?: () => Promise<void> | undefined }[],
  component: C,
): C & { preload: () => Promise<void> } {
  return Object.assign(component, {
    preload: async () => {
      await Promise.all(screens.map((screen) => screen.preload?.()));
    },
  });
}

/**
 * A shared Home box's pages (docs/decisions/home.md): its frame, People, its settings and the move from Home Assistant,
 * each in its own chunk.
 */
export const HomeBoxShellScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeBoxShell'),
  'HomeBoxShell',
);
export const HomePeopleScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomePeoplePage'),
  'HomePeoplePage',
);
export const HomeConnectorsScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeConnectorsPage'),
  'HomeConnectorsPage',
);
export const HomeBoxSettingsScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeBoxSettingsPage'),
  'HomeBoxSettingsPage',
);
/** A shared Home box's assistant: which of the person's Whombats answers for it, and what it may do there. */
export const HomeAssistantScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeAssistantPage'),
  'HomeAssistantPage',
);
/** An incident alert opened from its notification on a shared Home box (Home API 2.30). */
export const HomeAlertScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeAlertPage'),
  'HomeAlertPage',
);
/** Routines → Optional help on a shared Home box (fixture mode hands the made-up help). */
export const HomeAssistanceScreen = lazyRouteComponent(
  () => import('../../features/homeBox/HouseholdAssistance'),
  'HomeAssistancePage',
);
/** Settings → Owner tools → Control handover on a shared Home box (a rehearsal fixture mode hands it). */
export const HomeHandoverScreen = lazyRouteComponent(
  () => import('../../features/homeBox/HouseholdHandover'),
  'HomeHandoverPage',
);
/** Climate, water and charging on a shared Home box, from Home API 2.33: a rehearsal on simulated equipment. */
export const HomeWorkflowsScreen = lazyRouteComponent(
  () => import('../../features/homeBox/HomeWorkflows'),
  'HomeWorkflowsPage',
);
/** What Home may do with the energy of a shared Home box (Home API 2.56). */
export const HomeEnergySetupScreen = lazyRouteComponent(
  () => import('../../features/homeEnergy/EnergySetupPage'),
  'EnergySetupPage',
);
export const HomeMigrateScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeMigratePage'),
  'HomeMigratePage',
);
/** A Home box's channels and local MQTT and ESPHome devices, for its owner (Home API 2.25). */
export const HomeChannelSetupScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeChannelSetupPage'),
  'HomeChannelSetupPage',
);
/** A Home box's dashboards: Manage, Bring in, one dashboard and its editor (Home API 2.14). */
export const HomeDashboardsScreen = lazyRouteComponent(
  () => import('../../features/homeDashboards/HomeDashboardsScreen'),
  'HomeDashboardsScreen',
);
/** An invite link to a Home box opened on the web (`/home/join`). */
export const HomeJoinScreen = lazyRouteComponent(
  () => import('../../features/homeBoxApp/HomeJoinPage'),
  'HomeJoinPage',
);
