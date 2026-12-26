/**
 * The client's word trees (`../tree.ts`): each screen's table in English and Dutch, side by side in its own file, merged
 * here into the flat catalogs `../catalog.ts` spreads in.
 */
import type { MessageCatalog } from '@whombat/core/i18n';
import { HOME_CONTRACT_ADVISOR_WORDS } from '../../homeBoxApp/contractAdvisorWords';
import { HOME_ENERGY_PROVIDER_WORDS } from '../../homeBoxApp/energyProviderWords';
import { HOME_WORKSHOP_HELPERS_WORDS } from '../../homeBoxApp/workshopHelpersWords';
import { HOME_WORKSHOP_WORDS } from '../../homeBoxApp/workshopWords';
import { ACCOUNT_PAGE_WORDS } from './accountPage';
import { ALL_WHOMBATS_WORDS } from './allWhombats';
import { ASSISTANT_HOST_WORDS } from './assistantHost';
import { BACKUP_CARDS_WORDS } from './backupCards';
import { BACKUP_LOOK_WORDS } from './backupLook';
import { BACKUP_OFFSITE_WORDS } from './backupOffsite';
import { BACKUP_OPTIONS_WORDS } from './backupOptions';
import { BACKUP_PLACES_WORDS } from './backupPlaces';
import { BACKUP_SETUP_WORDS } from './backupSetup';
import { CHANNEL_GROUPS_WORDS } from './channelGroups';
import { CHAT_WORK_AREAS } from './chatWork';
import { CONNECTIONS_HOSTS_AREAS } from './connectionsHosts';
import { DASH_CHARTS_WORDS } from './dashCharts';
import { DASH_COMFORT_WORDS } from './dashComfort';
import { DASH_CONTROLS_WORDS } from './dashControls';
import { DASH_EVERYDAY_WORDS } from './dashEveryday';
import { DASH_HOUSEHOLD_WORDS } from './dashHousehold';
import { DASH_INSIGHTS_WORDS } from './dashInsights';
import { DASH_LAYOUT_WORDS } from './dashLayout';
import { DASH_MEDIA_WORDS } from './dashMedia';
import { DASH_NOTICE_WORDS } from './dashNotice';
import { DASH_OUTDOOR_WORDS } from './dashOutdoor';
import { DASH_ROUTINES_WORDS } from './dashRoutines';
import { DESK_WORDS } from './desk';
import { DESK_SCREENS_WORDS } from './deskScreens';
import { EXPOSURE_PAGE_WORDS } from './exposure';
import { FINANCE_STANDING_WORDS } from './financeStanding';
import { GITHUB_SIGNIN_WORDS } from './github';
import { HOME_ACCESS_WORDS } from './homeAccess';
import { HOME_ADVICE_WORDS } from './homeAdvice';
import { HOME_AGENT_LINK_WORDS } from './homeAgentLink';
import { HOME_AGENT_SETUP_WORDS } from './homeAgentSetup';
import { HOME_ALARM_WORDS } from './homeAlarm';
import { HOME_ALARM_LIVE_WORDS } from './homeAlarmLive';
import { HOME_ALERTS_WORDS } from './homeAlerts';
import { HOME_APP_SENSORS_WORDS } from './homeAppSensors';
import { HOME_ASK_GATE_WORDS } from './homeAskGate';
import { HOME_ASSISTANCE_WORDS } from './homeAssistance';
import { HOME_BIG_HOME_WORDS } from './homeBigHome';
import { HOME_BOX_WORDS } from './homeBox';
import { HOME_BOX_APP_WORDS } from './homeBoxApp';
import { HOME_RULES_WORDS } from './homeBoxRules';
import { HOME_BRING_ALONG_WORDS } from './homeBringAlong';
import { HOME_CAMERAS_WORDS } from './homeCameras';
import { HOME_CHANNELS_WORDS } from './homeChannels';
import { HOME_CHARGER_WORDS } from './homeCharger';
import { HOME_CONNECTIONS_WORDS } from './homeConnections';
import { HOME_CONNECTOR_ADDRESS_WORDS } from './homeConnectorAddress';
import { HOME_CONNECTOR_DIRECTORY_WORDS } from './homeConnectorDirectory';
import { HOME_CONNECTOR_HELP_WORDS } from './homeConnectorHelp';
import { HOME_CONNECTOR_MANAGE_WORDS } from './homeConnectorManage';
import { HOME_CONNECTOR_PAGE_WORDS } from './homeConnectorPage';
import { HOME_CONNECTOR_STORIES_ENERGY } from './homeConnectorStoriesEnergy';
import { HOME_CONNECTOR_STORIES_HOME } from './homeConnectorStoriesHome';
import { HOME_CONNECTOR_STORIES_MEDIA } from './homeConnectorStoriesMedia';
import { HOME_DASHBOARDS_WORDS } from './homeDashboards';
import { HOME_DEVICE_GUIDE_WORDS } from './homeDeviceGuide';
import { HOME_DEVICE_SETUP_WORDS } from './homeDeviceSetup';
import { HOME_DISCOVERY_WORDS } from './homeDiscovery';
import { HOME_DOCTOR_WORDS } from './homeDoctor';
import { HOME_ENERGY_WORDS } from './homeEnergy';
import { HOME_ENERGY_PLAN_WORDS } from './homeEnergyPlan';
import { HOME_ENERGY_PRICES_WORDS } from './homeEnergyPrices';
import { HOME_ENERGY_SETUP_WORDS } from './homeEnergySetup';
import { HOME_ENTITIES_WORDS } from './homeEntities';
import { HOME_EQUIPMENT_REVIEW_WORDS } from './homeEquipmentReview';
import { HOME_EVENTS_SETUP_WORDS } from './homeEventsSetup';
import { HOME_EVERYDAY_WORDS } from './homeEveryday';
import { HOME_FLOWS_WORDS } from './homeFlows';
import { HOME_GROUP_ACTIONS_WORDS } from './homeGroupActions';
import { HOME_GROUPS_WORDS } from './homeGroups';
import { HOME_HANDOFF_WORDS } from './homeHandoff';
import { HOME_HANDOVER_WORDS } from './homeHandover';
import { HOME_HEALTH_WORDS } from './homeHealth';
import { HOME_HOUSEHOLD_WORDS } from './homeHousehold';
import { HOME_HUE_GUIDE_WORDS } from './homeHueGuide';
import { HOME_KNX_DEVICES_WORDS } from './homeKnxDevices';
import { HOME_KNX_SETUP_WORDS } from './homeKnxSetup';
import { HOME_LEDGER_WORDS } from './homeLedger';
import { HOME_LIGHTING_REPAIR_WORDS } from './homeLightingRepair';
import { HOME_LOCAL_VOICE_WORDS } from './homeLocalVoice';
import { HOME_MAINTENANCE_REVIEW_WORDS } from './homeMaintenanceReview';
import { HOME_MEDIA_WORDS } from './homeMedia';
import { HOME_MEDIA_SCENE_WORDS } from './homeMediaScenes';
import { HOME_MIGRATION_READINESS_WORDS } from './homeMigrationReadiness';
import { HOME_MODES_WORDS } from './homeModes';
import { HOME_MOVE_WORDS } from './homeMove';
import { HOME_MOVE_FILE_WORDS } from './homeMoveFile';
import { HOME_NOTIFY_WORDS } from './homeNotify';
import { HOME_ONLINE_WORDS } from './homeOnline';
import { HOME_ONLINE_SIGN_IN_WORDS } from './homeOnlineSignIn';
import { HOME_OPERATION_WORDS } from './homeOperations';
import { HOME_PHONE_MATTER_WORDS } from './homePhoneMatter';
import { HOME_PUSH_WORDS } from './homePushSetup';
import { HOME_QUESTION_WORDS } from './homeQuestion';
import { HOME_QUICK_WORDS } from './homeQuickAccess';
import { HOME_RECOVERY_WORDS } from './homeRecovery';
import { HOME_ROOM_WORDS } from './homeRoom';
import { HOME_ROUTINES_PAGE_WORDS } from './homeRoutinesPage';
import { HOME_RULE_EDITOR_WORDS } from './homeRuleEditor';
import { HOME_RULE_REUSE_WORDS } from './homeRuleReuse';
import { HOME_SAFETY_WORDS } from './homeSafety';
import { HOME_SETUP_WORDS } from './homeSetup';
import { HOME_SPEECH_WORDS } from './homeSpeech';
import { HOME_TEACHING_WORDS } from './homeTeaching';
import { HOME_WEATHER_WORDS } from './homeWeather';
import { HOME_WORKFLOWS_WORDS } from './homeWorkflows';
import { HOME_WORKFLOWS_READY_WORDS } from './homeWorkflowsReady';
import { HOST_MANAGED_AREAS } from './hostManaged';
import { HOST_OPTION_WORDS } from './hostOptions';
import { INFRASTRUCTURE_WORDS } from './infrastructure';
import { LINK_OFFER_WORDS } from './linkOffer';
import { ACCOUNTS_WORDS, MANAGED_STATUS_WORDS } from './managedStatus';
import { MEMBERS_WORDS } from './members';
import { ONE_PASSKEY_WORDS } from './onePasskey';
import { OWN_NAME_WORDS } from './ownName';
import { PASSKEY_SETUP_WORDS } from './passkeySetup';
import { PEOPLE_CARD_WORDS } from './peopleCard';
import { PEOPLE_MOBILE_WORDS } from './peopleMobile';
import { PERSONAL_PASSKEY_WORDS } from './personalPasskey';
import { KIT_BACKUP_WORDS } from './recovery';
import { REMOTE_HELP_CLIENT_WORDS } from './remoteHelp';
import { SECURITY_PAGE_WORDS } from './security';
import { SECURITY_CARD_WORDS } from './securityCard';
import { SETTINGS_ASSISTANT_WORDS } from './settingsAssistant';
import { HERMES_WORDS_TREE, THIS_WHOMBAT_WORDS, WHOMBAT_NAME_WORDS } from './thisWhombat';
import { UNIFIED_WORDS } from './unified';
import { VAULT_ROW_WORDS } from './vaultRow';
import { WHATS_NEW_APPS_WORDS } from './whatsNewApps';
import { WHOMBAT_IDENTITY_WORDS } from './whombatIdentity';

const AREAS = [
  ASSISTANT_HOST_WORDS,
  DESK_WORDS,
  DESK_SCREENS_WORDS,
  THIS_WHOMBAT_WORDS,
  HERMES_WORDS_TREE,
  WHOMBAT_NAME_WORDS,
  PASSKEY_SETUP_WORDS,
  KIT_BACKUP_WORDS,
  BACKUP_LOOK_WORDS,
  BACKUP_OFFSITE_WORDS,
  BACKUP_CARDS_WORDS,
  LINK_OFFER_WORDS,
  BACKUP_OPTIONS_WORDS,
  BACKUP_PLACES_WORDS,
  BACKUP_SETUP_WORDS,
  MANAGED_STATUS_WORDS,
  ACCOUNTS_WORDS,
  REMOTE_HELP_CLIENT_WORDS,
  ONE_PASSKEY_WORDS,
  PERSONAL_PASSKEY_WORDS,
  OWN_NAME_WORDS,
  ACCOUNT_PAGE_WORDS,
  SETTINGS_ASSISTANT_WORDS,
  EXPOSURE_PAGE_WORDS,
  INFRASTRUCTURE_WORDS,
  SECURITY_PAGE_WORDS,
  SECURITY_CARD_WORDS,
  MEMBERS_WORDS,
  GITHUB_SIGNIN_WORDS,
  HOST_OPTION_WORDS,
  VAULT_ROW_WORDS,
  UNIFIED_WORDS,
  CHANNEL_GROUPS_WORDS,
  WHOMBAT_IDENTITY_WORDS,
  ALL_WHOMBATS_WORDS,
  HOME_BOX_WORDS,
  HOME_ACCESS_WORDS,
  HOME_BOX_APP_WORDS,
  HOME_RULES_WORDS,
  HOME_ROUTINES_PAGE_WORDS,
  HOME_HEALTH_WORDS,
  HOME_DOCTOR_WORDS,
  HOME_ADVICE_WORDS,
  HOME_RULE_EDITOR_WORDS,
  HOME_RULE_REUSE_WORDS,
  HOME_LIGHTING_REPAIR_WORDS,
  HOME_LOCAL_VOICE_WORDS,
  HOME_WORKSHOP_WORDS,
  HOME_WORKSHOP_HELPERS_WORDS,
  HOME_FLOWS_WORDS,
  HOME_SETUP_WORDS,
  HOME_ENERGY_WORDS,
  HOME_ENERGY_PLAN_WORDS,
  HOME_ENERGY_PRICES_WORDS,
  HOME_ENERGY_SETUP_WORDS,
  HOME_CHARGER_WORDS,
  HOME_CONTRACT_ADVISOR_WORDS,
  HOME_ENERGY_PROVIDER_WORDS,
  HOME_MODES_WORDS,
  HOME_QUICK_WORDS,
  HOME_BIG_HOME_WORDS,
  HOME_BRING_ALONG_WORDS,
  HOME_CONNECTOR_HELP_WORDS,
  DASH_HOUSEHOLD_WORDS,
  DASH_CONTROLS_WORDS,
  DASH_INSIGHTS_WORDS,
  DASH_LAYOUT_WORDS,
  DASH_EVERYDAY_WORDS,
  DASH_OUTDOOR_WORDS,
  DASH_ROUTINES_WORDS,
  DASH_COMFORT_WORDS,
  DASH_CHARTS_WORDS,
  DASH_MEDIA_WORDS,
  DASH_NOTICE_WORDS,
  HOME_DASHBOARDS_WORDS,
  PEOPLE_CARD_WORDS,
  PEOPLE_MOBILE_WORDS,
  HOME_ROOM_WORDS,
  HOME_HOUSEHOLD_WORDS,
  HOME_CONNECTIONS_WORDS,
  HOME_CONNECTOR_ADDRESS_WORDS,
  HOME_WEATHER_WORDS,
  HOME_EVENTS_SETUP_WORDS,
  HOME_CONNECTOR_DIRECTORY_WORDS,
  HOME_CONNECTOR_MANAGE_WORDS,
  HOME_CONNECTOR_PAGE_WORDS,
  HOME_CONNECTOR_STORIES_ENERGY,
  HOME_CONNECTOR_STORIES_HOME,
  HOME_CONNECTOR_STORIES_MEDIA,
  HOME_HUE_GUIDE_WORDS,
  HOME_KNX_DEVICES_WORDS,
  HOME_KNX_SETUP_WORDS,
  HOME_HANDOVER_WORDS,
  HOME_ASSISTANCE_WORDS,
  HOME_NOTIFY_WORDS,
  HOME_ALERTS_WORDS,
  HOME_LEDGER_WORDS,
  HOME_MIGRATION_READINESS_WORDS,
  HOME_GROUPS_WORDS,
  HOME_GROUP_ACTIONS_WORDS,
  HOME_CHANNELS_WORDS,
  HOME_PHONE_MATTER_WORDS,
  HOME_PUSH_WORDS,
  HOME_ENTITIES_WORDS,
  HOME_APP_SENSORS_WORDS,
  HOME_CAMERAS_WORDS,
  HOME_ONLINE_WORDS,
  HOME_ONLINE_SIGN_IN_WORDS,
  HOME_MAINTENANCE_REVIEW_WORDS,
  HOME_EQUIPMENT_REVIEW_WORDS,
  HOME_ALARM_WORDS,
  HOME_ALARM_LIVE_WORDS,
  HOME_SAFETY_WORDS,
  HOME_SPEECH_WORDS,
  HOME_MEDIA_WORDS,
  HOME_MEDIA_SCENE_WORDS,
  HOME_WORKFLOWS_WORDS,
  HOME_WORKFLOWS_READY_WORDS,
  HOME_OPERATION_WORDS,
  HOME_MOVE_WORDS,
  HOME_MOVE_FILE_WORDS,
  HOME_QUESTION_WORDS,
  HOME_HANDOFF_WORDS,
  HOME_AGENT_LINK_WORDS,
  HOME_AGENT_SETUP_WORDS,
  HOME_ASK_GATE_WORDS,
  HOME_RECOVERY_WORDS,
  HOME_DEVICE_GUIDE_WORDS,
  HOME_DEVICE_SETUP_WORDS,
  HOME_DISCOVERY_WORDS,
  HOME_TEACHING_WORDS,
  HOME_EVERYDAY_WORDS,
  FINANCE_STANDING_WORDS,
  WHATS_NEW_APPS_WORDS,
  ...CHAT_WORK_AREAS,
  ...CONNECTIONS_HOSTS_AREAS,
  ...HOST_MANAGED_AREAS,
] as const;

function merged(lang: 'en' | 'nl'): MessageCatalog {
  const out: Record<string, MessageCatalog[string]> = {};
  for (const area of AREAS) Object.assign(out, area[lang]);
  return out;
}

/** Every tree's messages, flat: `{ en, nl }`. */
export const WORD_TREES = {
  en: merged('en'),
  nl: merged('nl'),
  prefixes: AREAS.map((a) => a.prefix),
} as const;
