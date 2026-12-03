/**
 * Lazy screen chunks for the web router: every screen lives in its feature's own chunk so the router loads
 * it with its route (and on hover via `defaultPreload: 'intent'`) without suspending the page it replaces.
 */
import { lazyRouteComponent } from '@tanstack/react-router';
import type { ReactNode } from 'react';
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
export const SettingsScreen = lazyRouteComponent(
  () => import('../../features/settings/SettingsScreen'),
  'SettingsScreen',
);
export const ScreenEditorPage = lazyRouteComponent(
  () => import('../../features/screens/editor/ScreenEditor'),
  'ScreenEditorPage',
);
export const FixtureScreenMode = lazyRouteComponent(async () => {
  const mode = await fixtureMode?.screenMode();
  return { FixtureScreenMode: mode?.FixtureScreenMode ?? NoFixtureScreen };
}, 'FixtureScreenMode');
function NoFixtureScreen(_: { as?: string | undefined }) {
  return null;
}
export const FeedbackNewIntegrationPage = lazyRouteComponent(
  () => import('../../features/feedback/IntegrationPages'),
  'FeedbackNewIntegrationPage',
);
export const FeedbackIntegrationPage = lazyRouteComponent(
  () => import('../../features/feedback/IntegrationPages'),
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
  () => import('../../features/files/FinanceFilesScreen'),
  'FinanceFilesScreen',
);
export const FinanceScreen = lazyRouteComponent(
  () => import('../../features/finance/FinanceScreen'),
  'FinanceScreen',
);
export const HousePageScreen = lazyRouteComponent(
  () => import('../../features/house/HousePageScreen'),
  'HousePageScreen',
);
export const HouseSetupScreen = lazyRouteComponent(
  () => import('../../features/house/HouseSetupScreen'),
  'HouseSetupScreen',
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
  () => import('../../features/settings/ConnectionsPages'),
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
  () => import('../../features/things/ThingScreen'),
  'ThingScreen',
);
export const PlaceScreen = lazyRouteComponent(
  () => import('../../features/things/places/ThingPlace'),
  'PlaceScreen',
);
export const ExposureScreen = lazyRouteComponent(
  () => import('../../features/things/exposure/ExposureScreen'),
  'ExposureScreen',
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
