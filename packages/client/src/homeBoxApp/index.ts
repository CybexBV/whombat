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
  DashboardForecast,
  DashboardIcon,
  DashboardLightsPlace,
  DashboardPage,
  DashboardSection,
  DashboardSectionKind,
  DashboardsBringInOutput,
  DashboardsList,
  DashboardValue,
  DashboardView,
  DashboardWidgetKind,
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
  HOME_ARRIVAL_MINOR,
  HOME_PLACES_MINOR,
  HOME_PRESENCE_LIVE_MINOR,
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
  type PlaceIcon,
  type PlaceMode,
  type PlaceModeState,
  type PlacePreferences,
  type PresencePlacesInput,
  type PresencePlacesOutput,
  type PresenceState,
  type Proposal,
  type ProposalKind,
  readHomeInviteLink,
  type SavedPlace,
  type ShellyGeneration,
  type WayInKind,
  type You,
} from '@whombat/home-api/v2';
export type { HomeBoxEntry, OwnHomeBox } from '../homeBox/v2/boxes';
export { DASH_MEDIA_WORDS, type DashMediaWords, dashMediaWords } from '../i18n/messages/dashMedia';
export { peopleMobileWords } from '../i18n/messages/peopleMobile';
export * from './accessKinds';
export * from './accessRights';
export * from './accessScene';
export * from './accessSetup';
export * from './accessView';
export * from './advice';
export * from './agentChoice';
export * from './agentDiscovery';
export * from './agentLink';
export * from './alarm';
export * from './alarmLive';
export * from './api';
export * from './appSensors';
export * from './assistance';
export * from './assistanceJourney';
export * from './assistantHost';
export * from './assistantPageWords';
export { HOME_KIT_MAX_BYTES } from './backupKit';
export * from './bigHome';
export * from './bringAlong';
export * from './bringAlongRun';
export * from './cameraLive';
export * from './cameras';
export * from './chargerCharts';
export * from './chargerPlan';
export * from './chargerScene';
export * from './chargerView';
export * from './connection';
export * from './connectionsGuide';
export * from './connectionsSetup';
export * from './connectionsSetupChange';
export * from './connectorAdd';
export * from './connectorAddress';
export * from './connectorDirectory';
export * from './connectorFacts';
export { connectorFit } from './connectorFit';
export * from './connectorHelp';
export * from './connectorInventory';
export * from './connectorLogo';
export * from './connectorManage';
export * from './connectorPage';
export * from './connectorStart';
export * from './connectorStories';
export { contractAdvisorWords } from './contractAdvisorWords';
export * from './dashboardEdit';
export * from './dashboardEnergy';
export * from './dashboardHome';
export * from './dashboardLayout';
export * from './dashboardPreview';
export * from './dashboards';
export * from './dashboardsCache';
export * from './dashboardVisibility';
export { dashboardClockBand, dashboardDateLine, dashboardWidgetRooms } from './dashboardWidgets';
export * from './dashChartWidgets';
export * from './dashComfort';
export * from './dashControls';
export * from './dashEveryday';
export * from './dashHousehold';
export * from './dashInsights';
export * from './dashMediaWidgets';
export * from './dashNotice';
export * from './dashOutdoor';
export type { DashPeopleRow } from './dashPeople';
export * from './dashPeopleCard';
export * from './dashPeopleMap';
export * from './dashRoutines';
export * from './deviceChannels';
export * from './deviceSetup';
export * from './discovery';
export * from './doctor';
export * from './energy';
export * from './energyContract';
export * from './energyPlan';
export * from './energyPrices';
export * from './energyProviderForm';
export * from './energyProviders';
export * from './energyProviderView';
export * from './energySetup';
export * from './energySetupForm';
export * from './entityCoverage';
export * from './equipmentReview';
export * from './etsProject';
export * from './eventsSetup';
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
export * from './heldReview';
export * from './helpQuestion';
export * from './homeAddressFrom';
export * from './homeMove';
export * from './homeMoveCard';
export * from './homeMoveFile';
export * from './homeMoveFolder';
export * from './homeMoveLook';
export * from './homeMoveTakeOver';
export * from './homeQuestion';
export * from './homeSnapshot';
export * from './homeWebHandoff';
export * from './household';
export * from './householdSetup';
export * from './hueGuide';
export * from './icsTimes';
export * from './incidentAlerts';
export * from './join';
export * from './knxDevices';
export * from './knxDevicesForm';
export * from './knxSetup';
export * from './lightingRepair';
export * from './live';
export * from './localSpeech';
export { createLocalVoice, type LocalVoice, type LocalVoiceReply } from './localVoice';
export * from './maintenanceReview';
export * from './media';
export * from './menu';
export * from './migrationLedger';
export * from './migrationReadiness';
export * from './modes';
export * from './notify';
export * from './notifyDevices';
export * from './onlineAccounts';
export * from './onlineSignIn';
export * from './operationReview';
export * from './own';
export * from './ownLink';
export * from './passkey';
export * from './people';
export * from './phoneMatterWords';
export { searchPlaceAddress } from './placeSearch';
export * from './pushSetup';
export * from './quickAccess';
export * from './quickAccessCache';
export * from './remoteHelp';
export * from './roomPilot';
export * from './roomPilotMemory';
export * from './routes';
export * from './rulesCache';
export * from './rulesHelpers';
export * from './safety';
export * from './startCache';
export * from './status';
export type { HomeTeaching, TeachingAction, TeachingPanel } from './teaching';
export * from './weatherSetup';
export * from './words';
export * from './workflows';
export * from './workflowsChecks';
export * from './workflowsControls';
export * from './workflowsReady';
export * from './workflowsSetup';
export * from './workflowsSetupPick';
export { homeWorkflowIdFrom } from './workflowsSetupReady';
export * from './workshop';
export * from './workshopHelpers';
export { HOME_WORKSHOP_WORDS, type HomeWorkshopWords, homeWorkshopWords } from './workshopWords';
