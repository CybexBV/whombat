/**
 * A shared Home box in the apps (docs/decisions/home.md): the person's Home boxes in the name menu, their own sealed
 * session with each (over the home network or one of their Whombats), the Home screens' calls over it, People, and
 * adding a Home box by its letters or an invite. Pure and shared by the web and the phone; the platforms bring their
 * own stores for the device's key and its own list.
 */

/** The dashboard shapes the apps draw (2.14 to 2.16), so they need no direct dependency on the Home API package. */
export type {
  AppHelloStart,
  AppWelcomeStart,
  Dashboard,
  DashboardAccent,
  DashboardIcon,
  DashboardLightsPlace,
  DashboardPage,
  DashboardSection,
  DashboardSectionKind,
  DashboardsBringInOutput,
  DashboardsList,
  DashboardView,
  HaDashboard,
} from '@whombat/home-api/v2';
// The contract's names the apps use with these, so an app needs no dependency of its own on the contract.
export {
  type BoxHandle,
  type BrandSlug,
  type DiscoveredDevice,
  type DiscoveryList,
  type DiscoveryNeed,
  type FavouriteRef,
  type FavouriteRow,
  HOME_RULE_REUSE_MINOR,
  HOME_TARGETS_MINOR,
  type HomeApiVersion,
  type HomeError,
  type HomeInvite,
  type HomeOverview,
  type HomePlace,
  type HomeRole,
  homeInviteLink,
  type InviteRow,
  type JoinRow,
  LINK_JOBS,
  type LightsOffOutput,
  type LightsWhere,
  type LinkedBox,
  type LinkJob,
  type ManualProbeProblem,
  type Migration,
  type MigrationStep,
  type MoveAi,
  type MoveAiPart,
  type NotifyDeviceRow,
  type NotifyRegisterOutput,
  type NotifySettings,
  type OwnWayIn,
  type PairLetters,
  type PeerIdString,
  type PersonRow,
  type PlaceMode,
  type PlaceModeState,
  type PresenceState,
  type Proposal,
  type ProposalKind,
  readHomeInviteLink,
  type ShellyGeneration,
  type WayInKind,
  type You,
} from '@whombat/home-api/v2';
export type { HomeBoxEntry, OwnHomeBox } from '../homeBox/v2/boxes';
export * from './alarm';
export * from './api';
export * from './appSensors';
export * from './assistance';
export * from './assistanceJourney';
export { HOME_KIT_MAX_BYTES } from './backupKit';
export * from './bringInFolder';
export * from './cameras';
export * from './clearImport';
export * from './connection';
export * from './dashboardEdit';
export * from './dashboardEnergy';
export * from './dashboards';
export * from './dashboardsCache';
export * from './deviceChannels';
export * from './deviceSetup';
export * from './discovery';
export * from './energy';
export * from './entityCoverage';
export * from './everydayAccess';
export * from './everydayMatter';
export * from './everydayNow';
export * from './everydayOffline';
export * from './everydayRepair';
export * from './everydaySetup';
export * from './flows';
export * from './flowsForm';
export * from './geofence';
export * from './groupActions';
export * from './groups';
export * from './handover';
export * from './homeQuestion';
export * from './homeSnapshot';
export * from './household';
export * from './householdSetup';
export * from './incidentAlerts';
export * from './join';
export * from './lightingRepair';
export * from './live';
export * from './maintenanceReview';
export * from './media';
export * from './menu';
export * from './migrate';
export * from './migrateCard';
export * from './migrationLedger';
export * from './modes';
export * from './moveAi';
export * from './moveAiDoes';
export * from './moveIn';
export * from './moveInLight';
export * from './notify';
export * from './onlineAccounts';
export * from './operationReview';
export * from './own';
export * from './ownLink';
export * from './passkey';
export * from './people';
export * from './pushSetup';
export * from './quickAccess';
export * from './quickAccessCache';
export * from './remoteHelp';
export * from './roomPilot';
export * from './roomPilotMemory';
export * from './routes';
export * from './rulesCache';
export * from './rulesHelpers';
export * from './startCache';
export * from './status';
export type { HomeTeaching, TeachingAction, TeachingPanel } from './teaching';
export * from './words';
export * from './workflows';
export * from './workflowsControls';
export * from './workflowsSetup';
export * from './workshop';
export * from './workshopHelpers';
export { HOME_WORKSHOP_WORDS, type HomeWorkshopWords, homeWorkshopWords } from './workshopWords';
