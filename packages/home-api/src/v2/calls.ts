/**
 * Every call of Home API 2: its input, its output, who answers it, the least role that may make it, who else may ask
 * it over a link, and what it changes.
 *
 * Two kinds of call. A Whombat answers its own, through Whombat's one session request for Home
 * (`HOME_IN_WHOMBAT.op`): which Home boxes it links for its person, the Home boxes waiting on its network, opening a
 * link its person's app named when it joined, leaving one, carrying a sealed tunnel, and the sealed backups it keeps.
 * They need no role on a Home box. Anyone signed in to the Whombat may find Home boxes and open tunnels; the rest are
 * for the Whombat's owner, the person its links are for (`whombatOwner`). Joining itself is the app's, through a
 * `letters` tunnel or straight on the home network (`join.ts`), never the Whombat's. The Home
 * box answers every other call itself, inside the person's sealed app session, after checking that person's role:
 * a Whombat never passes such a call on for a person. A linked Whombat may ask a few of them over the link, for its
 * screens (`screens`) or its assistant (`agents`), when the owner allowed it that job.
 *
 * A call changes nothing (it may be asked again after a lost answer), the Home box's own records, a device (`control`,
 * as 1.2: everyone on the Home box may control, and a Whombat's screen what it shows; from 2.1 `scenes.apply` too), its
 * people (people, roles, ways in, invites, joins, links' jobs), from 2.1 the rules and scenes it runs (`rules`), the
 * backups a Whombat keeps, a Whombat's links, or a tunnel. Only a rule's calls and the move's steps change Home
 * Assistant: switching a rule on switches the automations and energy manager switches it takes over off there, and
 * switching it off or deleting it switches them on again (`rules.ts`); `migration.set` does the same for a room or the
 * energy manager at once (`migration.ts`). From 2.4 a Whombat also mints a token for a Home box in a Home Assistant its
 * connection reaches (`ha.handOver`), for its owner, and keeps nothing of it. From 2.22 the owner's `migration.control`
 * switches a light through the Home box's own Home Assistant connection while compatibility is on (`move-in.ts`).
 *
 * The Home box reads Home Assistant itself, through a connection an admin gives it (`homeAssistant.set`), for Bring in
 * and Compare; no Whombat reads it for the Home box, so a home without one works the same. A zip of Home Assistant's
 * configuration comes in the admin's own session, as the call's `chunk`s.
 */

import { z } from 'zod';
import {
  Compare,
  CompareDay,
  CompareInput,
  DevicePage,
  DevicesInput,
  DevicesList,
  Difference,
  HomeBoxSettings,
  ImportPreview,
  RoomPage,
} from '../calls.js';
import {
  Bytes,
  Count,
  DeviceId,
  DifferenceId,
  HomeBackupName,
  HomeReleaseChannel,
  Name,
  PreviewId,
  RoomId,
  RuleId,
  SceneId,
  Timestamp,
  Version,
} from '../common.js';
import { ControlOutput, PauseSetInput, PauseState } from '../control.js';
import { HomeAssistantAccess } from '../link.js';
import { DeviceRow } from '../model.js';
import { BoxHandle, Fingerprint, PeerIdString } from '../pairing.js';
import {
  HomeBackups,
  HomeSources,
  MapInput,
  Mapping,
  MappingInput,
  RecoveryCode,
  RestoreInput,
  ShadowCheck,
  ShadowWeek,
  SourceSettings,
} from '../setup.js';
import { HomeApiVersion } from '../version.js';
import { HomeWidgetRef, HomeWidgetView } from '../widgets.js';
import { ACCESS_CALL_SPECS } from './access.js';
import { ADVICE_CALL_SPECS } from './advice.js';
import { ALARM_CALL_SPECS } from './alarm.js';
import { ALARM_LIVE_CALL_SPECS } from './alarm-live.js';
import { AppSensorsInput, AppSensorsOutput, HOME_APP_SENSORS_MINOR } from './app-sensors.js';
import { HOME_PASSKEY_RP_IDS, PasskeyRegistration } from './app-session.js';
import { ASSISTANT_CHOICE_CALL_SPECS } from './assistant-choice.js';
import { ASSISTANT_HOST_CALL_SPECS } from './assistant-host.js';
import { BRING_CALL_SPECS } from './bring-along.js';
import { BUTTON_CALL_SPECS } from './buttons.js';
import { type HomeCallSpec, read, whombat } from './call-spec.js';
import { CAMERA_LIVE_CALL_SPECS } from './camera-live.js';
import { CAMERA_CALL_SPECS } from './cameras.js';
import { CHARGER_CALL_SPECS } from './charger.js';
import { ClearImportInput, ClearImportResult, HOME_CLEAR_IMPORT_MINOR } from './clear-import.js';
import { CONNECTIONS_SETUP_CALL_SPECS } from './connections-setup.js';
import { CONNECTOR_ADDRESS_CALL_SPECS } from './connector-address.js';
import { CONNECTOR_CALL_SPECS, CONNECTOR_SETUP_CALL_SPECS } from './connector-calls.js';
import { CONTRACT_ADVISOR_CALL_SPECS } from './contract-advisor.js';
import {
  DashboardPlanner,
  DashboardPlannerInput,
  HOME_DASHBOARD_PLANNER_MINOR,
} from './dashboard-planner.js';
import {
  Dashboard,
  DashboardRef,
  DashboardsBringInInput,
  DashboardsBringInOutput,
  DashboardsDeleteOutput,
  DashboardsList,
  DashboardsSaveInput,
  DashboardsStartSetInput,
  DashboardsStartSetOutput,
  DashboardView,
  DashboardViewInput,
  dashboardsSaveNeed,
  HaDashboards,
  HOME_DASHBOARDS_MINOR,
  HomeDashboardsNothing,
} from './dashboards.js';
import { DeviceChannelsInput, DeviceChannelsOutput, HOME_CHANNEL_SETUP_MINOR } from './device-channels.js';
import {
  DeviceGuideInput,
  DeviceGuideOutput,
  DeviceReplaceInput,
  DeviceReplaceOutput,
  HOME_DEVICE_GUIDE_MINOR,
} from './device-guide.js';
import {
  HOME_DEVICE_SETUP_MINOR,
  HuePairInput,
  HuePairOutput,
  MatterCommissionInput,
  MatterCommissionOutput,
  ZigbeePermitJoinInput,
  ZigbeeStatus,
} from './device-setup.js';
import {
  DeviceDeleteInput,
  DeviceUpdateInput,
  DiscoveryAddInput,
  DiscoveryAddManualInput,
  DiscoveryAddManualOutput,
  DiscoveryAddOutput,
  DiscoveryIgnoreInput,
  DiscoveryIgnoreOutput,
  DiscoveryInput,
  DiscoveryList,
  DiscoveryScanInput,
  FloorCreateInput,
  FloorDeleteInput,
  FloorRenameInput,
  FloorSummary,
  HOME_DISCOVERY_MINOR,
  HomePlace,
  PlaceSetInput,
  RoomCreateInput,
  RoomDeleteInput,
  RoomSummary,
  RoomUpdateInput,
} from './discovery.js';
import {
  EnergySources,
  EnergySourcesSetInput,
  EnergyTariffOutput,
  EnergyTariffSetInput,
  HOME_ENERGY_MINOR,
  HomeEnergy,
  HomeEnergyInput,
  HomeHistory,
  HomeHistoryInput,
} from './energy.js';
import { ENERGY_PRICE_CALL_SPECS } from './energy-prices.js';
import { ENERGY_PROVIDER_CALL_SPECS } from './energy-providers.js';
import { ENERGY_SETUP_CALL_SPECS } from './energy-setup.js';
import {
  HOME_ENTITY_COVERAGE_MINOR,
  MigrationEntitiesInput,
  MigrationEntitiesOutput,
  migrationEntitiesNeed,
} from './entity-coverage.js';
import { EquipmentReviewInput, EquipmentReviewOutput, HOME_EQUIPMENT_MINOR } from './equipment-review.js';
import { EVENTS_SETUP_CALL_SPECS } from './events-setup.js';
import {
  FavouritesOutput,
  FavouritesSetInput,
  HOME_FAVOURITES_MINOR,
  HomeFavouritesNothing,
} from './favourites.js';
import { FLOW_CALL_SPECS } from './flows-call.js';
import { GroupActionsInput, GroupActionsOutput, HOME_GROUP_ACTIONS_MINOR } from './group-actions.js';
import { GroupsInput, GroupsOutput, HOME_GROUPS_MINOR } from './groups.js';
import { HealthInput, HealthList, HOME_HEALTH_MINOR } from './health.js';
import {
  HOME_INCIDENT_ALERT_CALLS_MINOR,
  NotifyAlertOpenInput,
  NotifyAlertOpenOutput,
  NotifyAlertReplyInput,
  NotifyAlertReplyOutput,
} from './incident-alerts.js';
import { INSIGHTS_CALL_SPECS } from './insights.js';
import { JoinApproval } from './join.js';
import { KNX_DEVICES_CALL_SPECS } from './knx-devices.js';
import { KNX_MAPPING_CALL_SPECS } from './knx-mapping.js';
import { LIGHTING_CALL_SPECS } from './lighting.js';
import {
  HOME_LIGHTS_OFF_MINOR,
  LightResults,
  LightResultsInput,
  LightsOffInput,
  LightsOffOutput,
} from './lights.js';
import { MAINTENANCE_REVIEW_CALL_SPECS } from './maintenance-review.js';
import { MEDIA_CALL_SPECS } from './media.js';
import {
  DevicePlaced,
  DevicePlaceInput,
  HaCandidates,
  HaHandOver,
  HaHandOverInput,
  HOME_MIGRATION_MINOR,
  ImportReview,
  ImportReviewCheckInput,
  ImportReviewInput,
  ImportReviewItem,
  Migration,
  MigrationSetInput,
  migrationSetNeed,
} from './migration.js';
import {
  HOME_MIGRATION_LEDGER_MINOR,
  MigrationLedgerInput,
  MigrationLedgerOutput,
  migrationLedgerNeed,
} from './migration-ledger.js';
import { HOME_MODE_MINOR, HomeModeNothing, PlaceModeSetInput, PlaceModeState } from './mode.js';
import {
  HOME_MOVE_AI_MINOR,
  MoveAi,
  MoveAiCancelInput,
  MoveAiDecided,
  MoveAiDecideInput,
  MoveAiProposals,
  MoveAiProposalsInput,
  MoveAiStartInput,
} from './move-ai.js';
import {
  HOME_MOVE_IN_MINOR,
  MigrationCompatibilitySetInput,
  MigrationControlInput,
  MigrationControlOutput,
  MigrationStatus,
  MigrationStatusInput,
  MoveInCompatibility,
  migrationStatusNeed,
} from './move-in.js';
import { NativeControlInput } from './native-control.js';
import {
  HOME_NOTIFY_MINOR,
  HOME_NOTIFY_TEST_MINOR,
  HomeNotifyNothing,
  NotifyDevicesOutput,
  NotifyRegisterInput,
  NotifyRegisterOutput,
  NotifySettings,
  NotifySettingsSetInput,
  NotifyTestInput,
  NotifyTestOutput,
  NotifyUnregisterInput,
  NotifyUnregisterOutput,
} from './notify.js';
import { ONLINE_CALL_SPECS } from './online-services.js';
import { ONLINE_SIGN_IN_CALL_SPECS } from './online-sign-in.js';
import {
  HOME_OPERATION_REVIEWS_MINOR,
  ImportCommitted,
  RuleSaveOutput,
  RuleSaveReviewedInput,
  RuleSwitchOutput,
  RuleSwitchReviewedInput,
  RulesOperationsInput,
  RulesOperationsOutput,
  SceneSaveOutput,
} from './operation-reviews.js';
import { HomeOverview } from './overview.js';
import {
  HOME_PASSKEY_MINOR,
  PersonalPasskeyBeginInput,
  PersonalPasskeyBeginOutput,
  PersonalPasskeyLinkInput,
  PersonalPasskeyRecordInput,
  PersonalPasskeyRecordOutput,
  PersonalPasskeyRegisterInput,
  PersonalPasskeyWay,
} from './passkeys.js';
import {
  GivenRole,
  HOME_INVITES_MAX,
  HOME_JOINS_WAITING_MAX,
  HOME_PEOPLE_MAX,
  HomeInvite,
  HomeRole,
  INVITE_DAYS_DEFAULT,
  INVITE_DAYS_MAX,
  InviteId,
  InviteRow,
  JoinId,
  JoinRow,
  LinkJobs,
  OwnWayIn,
  PersonId,
  PersonRow,
  WayInId,
  You,
} from './people.js';
import { PlansInput, PlansPage } from './plans.js';
import {
  HOME_PRESENCE_MINOR,
  HomePresenceNothing,
  PresenceOutput,
  PresenceReportInput,
  PresenceReportOutput,
  PresenceShareSetInput,
  PresenceShareSetOutput,
} from './presence.js';
import {
  HOME_PRESENCE_INPUTS_MINOR,
  PresenceInputsInput,
  PresenceInputsOutput,
  PresenceInputsSetInput,
  PresenceInputsSetOutput,
} from './presence-inputs.js';
import { HOME_PRESENCE_LIVE_MINOR, PresenceLiveInput, PresenceLiveOutput } from './presence-live.js';
import {
  HOME_PRESENCE_LOCATION_MINOR,
  PresenceLocationInput,
  PresenceLocationOutput,
} from './presence-location.js';
import {
  HOME_PLACES_MINOR,
  PresencePhotoInput,
  PresencePhotoOutput,
  PresencePlacesInput,
  PresencePlacesOutput,
} from './presence-places.js';
import { PREVENTION_CALL_SPECS } from './prevention.js';
import { PushSetupInput, PushSetupOutput } from './push-setup.js';
import {
  HOME_REMOTE_HELP_MINOR,
  HomeRemoteHelpConfirmBeginInput,
  HomeRemoteHelpConfirmBeginOutput,
  HomeRemoteHelpNothing,
  HomeRemoteHelpStartInput,
  HomeRemoteHelpState,
  HomeRemoteHelpTranscriptInput,
  HomeRemoteHelpTranscriptSlice,
  HomeRemoteHelpVisits,
  HomeRemoteHelpVisitsInput,
} from './remote-help.js';
import {
  DeviceImpact,
  DeviceImpactInput,
  EnergyDiagnostics,
  RuleDecisions,
  RuleDecisionsInput,
} from './reports.js';
import { HOME_RULE_CHECKS_MINOR, RuleCheckDetail, RulesCheckInput } from './rule-checks.js';
import { HOME_RULE_REUSE_MINOR, RuleReuseInput, RuleReuseOutput } from './rule-reuse.js';
import {
  HOME_RULES_MINOR,
  RuleDeleteOutput,
  RuleDetail,
  RuleDraft,
  RuleDraftInput,
  RuleRuns,
  RuleRunsInput,
  RulesInput,
  RulesList,
  rulesSwitchNeed,
  SceneApplyInput,
  SceneApplyOutput,
  SceneDeleteOutput,
  SceneDraft,
  SceneDraftInput,
  ScenesInput,
  ScenesList,
} from './rules.js';
import { HOME_RULES_HELPERS_MINOR, RulesHelpersInput, RulesHelpersOutput } from './rules-helpers.js';
import {
  HOME_RULES_WORKSHOP_MINOR,
  RulesWorkshopInput,
  RulesWorkshopOutput,
  rulesWorkshopNeed,
} from './rules-workshop.js';
import { SAFETY_CALL_SPECS } from './safety.js';
import {
  HOME_TARGETS_MINOR,
  SharedTargetsInput,
  SharedTargetsPage,
  TargetChoiceInput,
  TargetChoiceResult,
  TargetRequest,
  TargetReview,
  TargetsInput,
  TargetsPage,
} from './targets.js';
import { HomeRoute, OwnLinkHost, SealedData, SealedSeq, TunnelId } from './tunnel.js';
import { HOME_VOICE_MINOR, VoiceSetInput, VoiceState } from './voice.js';
import { WEATHER_SETUP_CALL_SPECS } from './weather-setup.js';
import { WORKFLOW_CALL_SPECS } from './workflows-calls.js';
import { WORKFLOW_READY_CALL_SPECS } from './workflows-ready-calls.js';

const Nothing = z.object({});

/* A Whombat's own calls: its links, joining, tunnels and the backups it keeps ------------------------------------ */

/** The most Home boxes one Whombat links for its person. */
export const HOME_BOXES_PER_WHOMBAT_MAX = 8;

/** A Home box this Whombat links, or one its person's app joined that waits for the Home box owner's yes. */
export const LinkedBox = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('linked'),
    box: PeerIdString,
    fingerprint: Fingerprint,
    /** The home's name, as the Home box gives it; it names the Home box in the name menu and All Whombats. */
    name: Name,
    /** Null until this Whombat has reached it once after joining. */
    version: Version.nullable(),
    api: HomeApiVersion.nullable(),
    link: z.object({ state: z.enum(['connected', 'unreachable']), since: Timestamp }),
    /** Who this link is for on the Home box. */
    you: z.object({ person: PersonId, name: Name, role: HomeRole }),
    jobs: LinkJobs,
    since: Timestamp,
  }),
  z.object({
    state: z.literal('waiting_approval'),
    box: PeerIdString,
    fingerprint: Fingerprint,
    until: Timestamp,
  }),
]);
export type LinkedBox = z.infer<typeof LinkedBox>;

export const Boxes = z.object({ boxes: z.array(LinkedBox).max(HOME_BOXES_PER_WHOMBAT_MAX) });

export const JoinFindOutput = z.object({
  /** Home boxes showing letters on the home network now; `claimed` once one has an owner. */
  waiting: z
    .array(z.object({ box: BoxHandle, address: z.ipv4(), since: Timestamp, claimed: z.boolean() }))
    .max(8),
});

/** Where a tunnel goes: a Home box showing letters on this Whombat's network, or a Home box it links. */
export const TunnelOpenInput = z.discriminatedUnion('to', [
  z.object({ to: z.literal('letters'), box: BoxHandle }),
  z.object({ to: z.literal('home_box'), box: PeerIdString }),
]);

/**
 * The person's app joined a Home box and named this Whombat as its link: the Whombat opens the link (`hello`) and keeps
 * it once welcomed. The app says where it reached the Home box: on this Whombat's network (by the handle it joined
 * through) or through the Home box's own Link.
 */
export const BoxesAddInput = z.object({
  box: PeerIdString,
  via: z.discriminatedUnion('route', [
    z.object({ route: z.literal('home_network'), handle: BoxHandle }),
    z.object({ route: z.literal('own_link'), host: OwnLinkHost.optional() }),
  ]),
});

export const TunnelSendInput = z.object({ tunnel: TunnelId, seq: SealedSeq, data: SealedData });

/* Home Assistant ------------------------------------------------------------------------------------------------- */

/** The largest zip of Home Assistant's configuration Bring in takes. */
export const HOME_IMPORT_ZIP_MAX_BYTES = 256 * 1024 * 1024;

/**
 * Where Bring in reads Home Assistant: through the Home box's own connection (the default), or a zip of Home
 * Assistant's configuration the admin's app sends after the call, as `chunk`s with the call's id, `bytes` long with this
 * `sha256`. From a zip the Home box opens only `configuration.yaml` (its `knx:` part and what that includes) and the
 * registries, never `secrets.yaml`, the login files or a `!secret`, and keeps nothing of it after the preview.
 *
 * From 2.22 (`move-in.ts`) a zip may say `combineLive`: Bring in reads the Home box's own connection too, and makes one
 * preview of both: the connection's registries, states and automations, and the folder's YAML entities and the
 * dashboards people open first. Without a working connection that is `home_assistant` `not_connected`. An asker below
 * 2.22 can't send it (`readCall`).
 */
export const ImportFrom = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('home_assistant') }),
  z.object({
    kind: z.literal('zip'),
    bytes: z.number().int().min(22).max(HOME_IMPORT_ZIP_MAX_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    combineLive: z.boolean().optional(),
  }),
]);
export const ImportPreviewInput = z.object({ from: ImportFrom.default({ kind: 'home_assistant' }) });

/**
 * The Home box's own Home Assistant connection, as an admin sees it: its address and how it went the last time, never
 * its token. `null`: none yet.
 */
export const HomeAssistantConnection = z.object({
  connection: z
    .object({
      url: z.url({ protocol: /^https?$/ }),
      state: z.enum(['ok', 'unreachable', 'refused', 'not_admin']),
      checked: Timestamp,
    })
    .nullable(),
});

/**
 * Give the Home box its Home Assistant connection (an administrator's long-lived token; Bring in reads what only
 * administrators see), or take it away (`null`). The Home box checks it before it keeps it and never shows the token
 * again.
 */
export const HomeAssistantSetInput = z.object({ connection: HomeAssistantAccess.nullable() });

/* People --------------------------------------------------------------------------------------------------------- */

export const People = z.object({ you: PersonId, people: z.array(PersonRow).min(1).max(HOME_PEOPLE_MAX) });

export const PasskeyBegin = z.object({
  /** `homePasskeyChallenge`'s cousin for a registration: fresh random bytes, unpadded base64url. */
  challenge: z.string().regex(/^[A-Za-z0-9_-]{22,86}$/),
  rpIds: z.array(z.enum(HOME_PASSKEY_RP_IDS)).min(1).max(HOME_PASSKEY_RP_IDS.length),
  /** The passkey's user handle: the person's own, random, never their name. */
  user: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{22,86}$/), name: Name }),
  /** The person's passkeys already in, so the browser doesn't make one twice. */
  exclude: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,1364}$/)).max(16),
  until: Timestamp,
});

export const InviteMakeInput = z.object({
  /** Anyone on the Home box, the owner too: an invite is how the owner adds a Whombat or an app from away. */
  person: PersonId,
  kind: z.enum(['whombat', 'app']),
  days: z.number().int().min(1).max(INVITE_DAYS_MAX).default(INVITE_DAYS_DEFAULT),
});

/**
 * The code the Home box got from Whombat's account service when its Link started and no account has it yet (2.3): the
 * owner enters it at `url` (the account site's Link page) to add the Home box to their Whombat account, and the Link
 * waits until they do or it runs out at `expiresAt`. `XXXX-XXXX` in the account service's link alphabet.
 */
export const OwnLinkPending = z.object({
  code: z.string().regex(/^[ABCDEFGHJKMNPQRTVWXY]{4}-[ABCDEFGHJKMNPQRTVWXY]{4}$/),
  url: z.string().url().max(512),
  expiresAt: Timestamp,
});
export type OwnLinkPending = z.infer<typeof OwnLinkPending>;

/**
 * The Home box's own Link to Whombat's relay: off until the owner switches it on. `host`: its own address
 * (`<label>.whombat.app`) once its Link has one and the Home box serves it with its certificate, which the owner's apps
 * keep to reach it straight and put in invites; absent while it has none, and from an older Home box. `pending` (2.3):
 * the code to add it to the owner's Whombat account while that still waits; absent or null otherwise.
 */
export const OwnLink = z.object({
  on: z.boolean(),
  state: z.enum(['off', 'connecting', 'connected', 'unreachable']),
  since: Timestamp.nullable(),
  host: OwnLinkHost.nullable().optional(),
  pending: OwnLinkPending.nullable().optional(),
});

/* The table ------------------------------------------------------------------------------------------------------ */

export type { HomeCallSpec } from './call-spec.js';

/** What a member reads of the home, which a linked Whombat's assistant may read too. */
const home = <I extends z.ZodType, O extends z.ZodType>(input: I, output: O) => ({
  ...read(input, output),
  agents: true,
});
const admin = { need: 'admin' as const };
const RULES = HOME_RULES_MINOR;
const MIGRATION = HOME_MIGRATION_MINOR;
const DISCOVERY = HOME_DISCOVERY_MINOR;
const REMOTE_HELP = HOME_REMOTE_HELP_MINOR;
const HEALTH = HOME_HEALTH_MINOR;
const DEVICE_SETUP = HOME_DEVICE_SETUP_MINOR;
const VOICE = HOME_VOICE_MINOR;
const ENERGY = HOME_ENERGY_MINOR;
const NOTIFY = HOME_NOTIFY_MINOR;
const MODE = HOME_MODE_MINOR;
const PRESENCE = HOME_PRESENCE_MINOR;
const FAVOURITES = HOME_FAVOURITES_MINOR;
const LIGHTS_OFF = HOME_LIGHTS_OFF_MINOR;
const DASHBOARDS = HOME_DASHBOARDS_MINOR;
const MOVE_AI = HOME_MOVE_AI_MINOR;
const RULE_CHECKS = HOME_RULE_CHECKS_MINOR;
const owner = { need: 'owner' as const };

/** The owner's direct backup and update choices, negotiated independently of the Whombat session. */
export const HOME_MAINTENANCE_MINOR = 10;
const InternetUpdates = z.strictObject({ on: z.boolean(), available: z.boolean() });
const BackupList = z.object({
  backups: z
    .array(
      z.object({
        name: HomeBackupName,
        at: Timestamp,
        bytes: Bytes,
        where: z.literal('link').optional(),
        from: z.string().max(256).optional(),
      }),
    )
    .max(256),
  placeOffline: z.enum(['nas', 'cloud']).optional(),
  truncated: z.literal(true).optional(),
});

/** The minor of major 2 that lets the owner choose the update channel (`updates.channel.set`). */
export const HOME_UPDATE_CHANNEL_MINOR = 2;

/**
 * The minor of major 2 for a Home box without a Whombat: its letters on the app port on the home network and the code that
 * adds its own Link to the owner's account (`OwnLink.pending`). No new call.
 */
export const HOME_STANDALONE_MINOR = 3;
/** What the Home box's settings say of its updates (`settings`' `updates`). */
export const HomeBoxUpdates = HomeBoxSettings.shape.updates;
export type HomeBoxUpdates = z.infer<typeof HomeBoxUpdates>;
export const UpdatesChannelSetInput = z.object({ channel: HomeReleaseChannel });
export type UpdatesChannelSetInput = z.infer<typeof UpdatesChannelSetInput>;

export { HomeOverview };

// Name the two parts so the declaration file keeps every call's exact schema without expanding the whole
// registry into one declaration, which exceeds TypeScript's size limit (TS7056).
const earlierCalls = {
  /** From 2.46 every target Home controls is changed through `targets.review` and `targets.choose` (`native-control.ts`). */
  targets: { ...read(TargetsInput, TargetsPage), since: HOME_TARGETS_MINOR },
  'targets.shared': {
    ...read(SharedTargetsInput, SharedTargetsPage),
    screens: true,
    since: HOME_TARGETS_MINOR,
  },
  'targets.review': { ...read(TargetRequest, TargetReview), since: HOME_TARGETS_MINOR },
  'targets.choose': {
    ...read(TargetChoiceInput, TargetChoiceResult),
    changes: 'devices',
    since: HOME_TARGETS_MINOR,
  },
  'lights.results': { ...read(LightResultsInput, LightResults), since: HOME_TARGETS_MINOR },
  'rules.decisions': { ...read(RuleDecisionsInput, RuleDecisions), since: HOME_TARGETS_MINOR },
  'devices.impact': { ...read(DeviceImpactInput, DeviceImpact), ...admin, since: HOME_TARGETS_MINOR },
  'energy.diagnostics': {
    ...read(z.strictObject({}), EnergyDiagnostics),
    ...admin,
    since: HOME_TARGETS_MINOR,
  },
  plans: { ...read(PlansInput, PlansPage), since: HOME_TARGETS_MINOR },
  /* A Whombat's own. */
  boxes: whombat(Nothing, Boxes),
  'boxes.add': whombat(BoxesAddInput, LinkedBox, 'links'),
  'join.find': whombat(Nothing, JoinFindOutput, 'nothing', false),
  unlink: whombat(z.object({ box: PeerIdString }), z.object({ unlinked: z.literal(true) }), 'links'),
  'tunnel.open': whombat(
    TunnelOpenInput,
    z.object({ tunnel: TunnelId, route: z.literal(HomeRoute.enum.whombat) }),
    'tunnel',
    false,
  ),
  'tunnel.send': whombat(TunnelSendInput, z.object({ sent: z.literal(true) }), 'tunnel', false),
  'tunnel.close': whombat(
    z.object({ tunnel: TunnelId }),
    z.object({ closed: z.literal(true) }),
    'tunnel',
    false,
  ),
  /** The Home box's sealed backups this Whombat keeps, with the `backups` job; kept after it unlinks. */
  backups: whombat(z.object({ box: PeerIdString }), HomeBackups),
  'backups.delete': whombat(
    z.object({ box: PeerIdString, name: HomeBackupName }),
    z.object({ deleted: z.literal(true) }),
    'home_backups',
  ),

  /* The home, for everyone on the Home box. */
  overview: home(Nothing, HomeOverview),
  room: home(z.object({ room: RoomId }), RoomPage),
  devices: home(DevicesInput, DevicesList),
  device: home(z.object({ device: DeviceId }), DevicePage),
  history: home(HomeHistoryInput, HomeHistory),
  energy: home(HomeEnergyInput, HomeEnergy),
  compare: home(CompareInput, Compare),
  'shadow.week': home(Nothing, ShadowWeek),
  widget: { ...home(z.object({ ref: HomeWidgetRef }), HomeWidgetView), screens: true },

  /* Setting the home up: admins and the owner. */
  'compare.homeIsRight': {
    ...read(z.object({ difference: DifferenceId }), z.object({ difference: Difference, day: CompareDay })),
    ...admin,
    changes: 'home_records',
  },
  'import.preview': { ...read(ImportPreviewInput, ImportPreview), ...admin },
  /** From 2.28 the answer counts the operations Bring in left in Home Assistant and its partial scenes. */
  'import.commit': {
    ...read(z.object({ preview: PreviewId }), ImportCommitted),
    ...admin,
    changes: 'home_records',
  },
  settings: { ...read(Nothing, HomeBoxSettings), ...admin },
  sources: { ...read(Nothing, HomeSources), ...admin },
  homeAssistant: { ...read(Nothing, HomeAssistantConnection), ...admin },
  'homeAssistant.set': {
    ...read(HomeAssistantSetInput, HomeAssistantConnection),
    ...admin,
    changes: 'home_records',
  },
  'sources.set': { ...read(SourceSettings, HomeSources), ...admin, changes: 'home_records' },
  'compare.mapping': { ...read(MappingInput, Mapping), ...admin },
  'compare.map': {
    ...read(MapInput, z.object({ mapped: Count, unmapped: Count })),
    ...admin,
    changes: 'home_records',
  },
  'shadow.check': { ...read(Nothing, ShadowCheck), ...admin },

  /* Yourself. */
  me: read(Nothing, You),
  'me.rename': { ...read(z.object({ name: Name }), You), changes: 'people' },
  'me.ways.rename': { ...read(z.object({ way: WayInId, name: Name }), You), changes: 'people' },
  /** Take away one of your own ways in; not the one this session came in by. */
  'me.ways.remove': { ...read(z.object({ way: WayInId }), You), changes: 'people' },
  'me.passkey.begin': read(Nothing, PasskeyBegin),
  'me.passkey.add': {
    ...read(
      z.object({ name: Name, rpId: z.enum(HOME_PASSKEY_RP_IDS), registration: PasskeyRegistration }),
      z.object({ way: OwnWayIn }),
    ),
    changes: 'people',
  },
  /* Your passkey of Whombat's (2.5, `passkeys.ts`): anyone, for themselves. */
  'personalPasskey.begin': {
    ...read(PersonalPasskeyBeginInput, PersonalPasskeyBeginOutput),
    since: HOME_PASSKEY_MINOR,
  },
  'personalPasskey.record': {
    ...read(PersonalPasskeyRecordInput, PersonalPasskeyRecordOutput),
    since: HOME_PASSKEY_MINOR,
  },
  'personalPasskey.link': {
    ...read(PersonalPasskeyLinkInput, PersonalPasskeyWay),
    changes: 'people',
    since: HOME_PASSKEY_MINOR,
  },
  'personalPasskey.register': {
    ...read(PersonalPasskeyRegisterInput, PersonalPasskeyWay),
    changes: 'people',
    since: HOME_PASSKEY_MINOR,
  },
  /** Leave the Home box: every way in goes. The owner can't (`only_owner`). */
  'me.leave': { ...read(Nothing, z.object({ left: z.literal(true) })), changes: 'people' },
  /** Who is on the Home box; the owner sees each person's ways in too. */
  people: read(Nothing, People),

  /* The owner's. */
  'people.role': {
    ...read(z.object({ person: PersonId, role: GivenRole }), PersonRow),
    ...owner,
    changes: 'people',
  },
  'people.remove': {
    ...read(z.object({ person: PersonId }), z.object({ removed: z.literal(true) })),
    ...owner,
    changes: 'people',
  },
  /** Remove one of someone's ways in: a link, a phone, a browser, a passkey. Their other ways stay. */
  'people.ways.remove': {
    ...read(z.object({ person: PersonId, way: WayInId }), z.object({ removed: z.literal(true) })),
    ...owner,
    changes: 'people',
  },
  /** Set what a linked Whombat may do. */
  'people.jobs': {
    ...read(z.object({ way: WayInId, jobs: LinkJobs }), z.object({ way: WayInId, jobs: LinkJobs })),
    ...owner,
    changes: 'people',
  },
  invites: { ...read(Nothing, z.object({ invites: z.array(InviteRow).max(HOME_INVITES_MAX) })), ...owner },
  /** An invite to add a way in for someone already here; its code shows this once. */
  'invites.make': {
    ...read(InviteMakeInput, z.object({ invite: InviteRow, link: HomeInvite })),
    ...owner,
    changes: 'people',
  },
  'invites.cancel': {
    ...read(z.object({ invite: InviteId }), z.object({ cancelled: z.literal(true) })),
    ...owner,
    changes: 'people',
  },
  joins: { ...read(Nothing, z.object({ joins: z.array(JoinRow).max(HOME_JOINS_WAITING_MAX) })), ...owner },
  'joins.approve': { ...read(JoinApproval, PersonRow), ...owner, changes: 'people' },
  'joins.refuse': {
    ...read(z.object({ join: JoinId }), z.object({ refused: z.literal(true) })),
    ...owner,
    changes: 'people',
  },
  'recovery.written': {
    ...read(Nothing, z.object({ recovery: z.literal('written') })),
    ...owner,
    changes: 'home_records',
  },
  'backup.list': { ...read(Nothing, BackupList), ...owner, since: HOME_MAINTENANCE_MINOR },
  'backup.recovery.check': {
    ...read(z.strictObject({ recoveryCode: RecoveryCode }), z.strictObject({ valid: z.boolean() })),
    ...owner,
    since: HOME_MAINTENANCE_MINOR,
  },
  'updates.internet': { ...read(Nothing, InternetUpdates), ...owner, since: HOME_MAINTENANCE_MINOR },
  'updates.internet.set': {
    ...read(z.strictObject({ on: z.boolean() }), InternetUpdates),
    ...owner,
    changes: 'home_records',
    since: HOME_MAINTENANCE_MINOR,
  },
  'backup.restore': {
    ...read(RestoreInput, z.object({ restored: z.literal(true), from: Timestamp })),
    ...owner,
    changes: 'home_records',
  },
  /**
   * Control, as 1.2: everyone may control, a screen what it shows; only the owner pauses it. From 2.46 a value a target
   * names goes through Home's engine as that target's unconfirmed `set`, and answers `held` when it sent nothing.
   */
  control: { ...read(NativeControlInput, ControlOutput), screens: true, changes: 'devices' },
  pause: { ...read(Nothing, PauseState), ...owner },
  'pause.set': { ...read(PauseSetInput, PauseState), ...owner, changes: 'home_records' },
  ownLink: { ...read(Nothing, OwnLink), ...owner },
  'ownLink.set': { ...read(z.object({ on: z.boolean() }), OwnLink), ...owner, changes: 'home_records' },
  /**
   * From 2.2: the release channel the Home box takes its updates from, Production (`stable`) or Beta (`beta`). The
   * Home box keeps the choice and checks that channel from then on. Moving to Production never installs an older
   * version: the Home box stays on the one it runs until Production has a newer one.
   */
  'updates.channel.set': {
    ...read(UpdatesChannelSetInput, HomeBoxUpdates),
    ...owner,
    changes: 'home_records',
    since: HOME_UPDATE_CHANNEL_MINOR,
  },

  /*
   * From 2.1, rules and scenes. Everyone reads them and applies scenes (a screen its rooms' scenes); admins and the
   * owner draft, save, switch and delete. The assistant reads and drafts, as its person and never more than their
   * role, and never saves, switches, deletes or applies: a person confirms in their own session.
   */
  rules: { ...home(RulesInput, RulesList), since: RULES },
  rule: { ...home(z.object({ rule: RuleId }), RuleDetail), since: RULES },
  'rules.runs': { ...home(RuleRunsInput, RuleRuns), since: RULES },
  'rules.draft': { ...home(RuleDraftInput, RuleDraft), ...admin, changes: 'home_records', since: RULES },
  /** From 2.28 with the review the person saw (`reviewed`), answering the grant it stored (`operation-reviews.ts`). */
  'rules.save': { ...read(RuleSaveReviewedInput, RuleSaveOutput), ...admin, changes: 'rules', since: RULES },
  /**
   * From 2.14 the owner's with `anyway` (taking over without a matched check, `rule-checks.ts`). From 2.28 switching on
   * names the review the person saw and answers the grant it stored. From 2.46 an owner may also confirm
   * the unresolved ownership problem Home showed for this exact switch with `confirmOwnership`.
   */
  'rules.switch': {
    ...read(RuleSwitchReviewedInput, RuleSwitchOutput),
    ...admin,
    needFor: rulesSwitchNeed,
    changes: 'rules',
    since: RULES,
  },
  'rules.delete': {
    ...read(z.strictObject({ rule: RuleId }), RuleDeleteOutput),
    ...admin,
    changes: 'rules',
    since: RULES,
  },
  scenes: { ...home(ScenesInput, ScenesList), since: RULES },
  'scenes.draft': { ...home(SceneDraftInput, SceneDraft), ...admin, changes: 'home_records', since: RULES },
  'scenes.save': {
    ...read(RuleSaveReviewedInput, SceneSaveOutput),
    ...admin,
    changes: 'rules',
    since: RULES,
  },
  'scenes.delete': {
    ...read(z.strictObject({ scene: SceneId }), SceneDeleteOutput),
    ...admin,
    changes: 'rules',
    since: RULES,
  },
  'scenes.apply': {
    ...read(SceneApplyInput, SceneApplyOutput),
    screens: true,
    changes: 'devices',
    since: RULES,
  },

  /*
   * From 2.4, the move from Home Assistant (`migration.ts`). A Whombat's own, for its owner: the Home Assistants its
   * connections reach, tested live, and a token it mints in one for a Home box, which the person's app gives to the
   * Home box (`homeAssistant.set`). On the Home box, owners and admins: where the move stands and each step of it
   * (taking control over is the owner's), Bring in's guesses to check, and putting a device in a room.
   */
  'ha.candidates': { ...whombat(Nothing, HaCandidates), since: MIGRATION },
  'ha.handOver': { ...whombat(HaHandOverInput, HaHandOver, 'home_assistant'), since: MIGRATION },
  migration: { ...read(Nothing, Migration), ...admin, since: MIGRATION },
  'migration.set': {
    ...read(MigrationSetInput, Migration),
    ...admin,
    needFor: migrationSetNeed,
    changes: 'rules',
    since: MIGRATION,
  },
  'import.review': { ...read(ImportReviewInput, ImportReview), ...admin, since: MIGRATION },
  'import.review.check': {
    ...read(ImportReviewCheckInput, ImportReviewItem),
    ...admin,
    changes: 'home_records',
    since: MIGRATION,
  },
  'devices.place': {
    ...read(DevicePlaceInput, DevicePlaced),
    ...admin,
    changes: 'home_records',
    since: MIGRATION,
  },
  /*
   * From 2.22, the familiar move-in (`move-in.ts`): where each thing of the house stands, owners and admins (naming
   * native values is the owner's); switching compatibility and controlling through it, the owner's.
   */
  'migration.status': {
    ...read(MigrationStatusInput, MigrationStatus),
    ...admin,
    needFor: migrationStatusNeed,
    since: HOME_MOVE_IN_MINOR,
  },
  'migration.clearImport': {
    ...read(ClearImportInput, ClearImportResult),
    ...owner,
    changes: 'home_records',
    since: HOME_CLEAR_IMPORT_MINOR,
  },
  /*
   * From 2.24, the migration ledger (`migration-ledger.ts`): one row per original, the essential tasks and the groups
   * that move together, for owners and admins; choosing and adding essential tasks and accepting a changed source are
   * the owner's.
   */
  'migration.ledger': {
    ...read(MigrationLedgerInput, MigrationLedgerOutput),
    ...admin,
    needFor: migrationLedgerNeed,
    changes: 'home_records',
    since: HOME_MIGRATION_LEDGER_MINOR,
  },
  'migration.compatibility': {
    ...read(MigrationCompatibilitySetInput, MoveInCompatibility),
    ...owner,
    changes: 'home_records',
    since: HOME_MOVE_IN_MINOR,
  },
  'migration.control': {
    ...read(MigrationControlInput, MigrationControlOutput),
    ...owner,
    changes: 'devices',
    since: HOME_MOVE_IN_MINOR,
  },

  /*
   * From 2.6, passive-first network discovery and direct home management (`discovery.ts`): the home's own name,
   * time zone and coordinates (`place`, `place.set`), floor/room/device management, and spotting/adding devices on the
   * home network without needing Home Assistant.
   */
  place: { ...home(Nothing, HomePlace), since: DISCOVERY },
  'place.set': { ...read(PlaceSetInput, HomePlace), ...admin, changes: 'home_records', since: DISCOVERY },
  'floors.create': {
    ...read(FloorCreateInput, FloorSummary),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'floors.rename': {
    ...read(FloorRenameInput, FloorSummary),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'floors.delete': {
    ...read(FloorDeleteInput, z.object({ deleted: z.literal(true) })),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'rooms.create': {
    ...read(RoomCreateInput, RoomSummary),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'rooms.update': {
    ...read(RoomUpdateInput, RoomSummary),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'rooms.delete': {
    ...read(RoomDeleteInput, z.object({ deleted: z.literal(true) })),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'devices.update': {
    ...read(DeviceUpdateInput, z.object({ device: DeviceRow })),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'devices.delete': {
    ...read(DeviceDeleteInput, z.object({ deleted: z.literal(true) })),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  discovery: { ...read(DiscoveryInput, DiscoveryList), ...admin, since: DISCOVERY },
  'discovery.scan': { ...read(DiscoveryScanInput, DiscoveryList), ...admin, since: DISCOVERY },
  'discovery.add': {
    ...read(DiscoveryAddInput, DiscoveryAddOutput),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'discovery.addManual': {
    ...read(DiscoveryAddManualInput, DiscoveryAddManualOutput),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },
  'discovery.ignore': {
    ...read(DiscoveryIgnoreInput, DiscoveryIgnoreOutput),
    ...admin,
    changes: 'home_records',
    since: DISCOVERY,
  },

  /*
   * From 2.7, remote help (`remote-help.ts`), the owner's alone: Whombat support let into the Home box for a while,
   * confirmed with the owner's passkey here (or a dialog without one), who is connected, what they did, and stopping it.
   * A begin only keeps a nonce in the session; a new one replaces it.
   */
  remoteHelp: { ...read(HomeRemoteHelpNothing, HomeRemoteHelpState), ...owner, since: REMOTE_HELP },
  'remoteHelp.confirmBegin': {
    ...read(HomeRemoteHelpConfirmBeginInput, HomeRemoteHelpConfirmBeginOutput),
    ...owner,
    since: REMOTE_HELP,
  },
  'remoteHelp.start': {
    ...read(HomeRemoteHelpStartInput, HomeRemoteHelpState),
    ...owner,
    changes: 'home_records',
    since: REMOTE_HELP,
  },
  /** Stop it now, closing every connection. Never asks; already off answers the state. */
  'remoteHelp.stop': {
    ...read(HomeRemoteHelpNothing, HomeRemoteHelpState),
    ...owner,
    changes: 'home_records',
    since: REMOTE_HELP,
  },
  'remoteHelp.visits': {
    ...read(HomeRemoteHelpVisitsInput, HomeRemoteHelpVisits),
    ...owner,
    since: REMOTE_HELP,
  },
  'remoteHelp.transcript': {
    ...read(HomeRemoteHelpTranscriptInput, HomeRemoteHelpTranscriptSlice),
    ...owner,
    since: REMOTE_HELP,
  },

  /*
   * From 2.8, device health (`health.ts`): devices needing a look (not responding first, then battery low).
   */
  health: { ...home(HealthInput, HealthList), since: HEALTH },

  /*
   * From 2.8, adding Zigbee, Philips Hue and Matter devices (`device-setup.ts`): owners and admins only.
   */
  zigbee: { ...read(z.strictObject({}), ZigbeeStatus), ...admin, since: DEVICE_SETUP },
  'zigbee.permitJoin': {
    ...read(ZigbeePermitJoinInput, ZigbeeStatus),
    ...admin,
    changes: 'home_records',
    since: DEVICE_SETUP,
  },
  'hue.pair': {
    ...read(HuePairInput, HuePairOutput),
    ...admin,
    changes: 'home_records',
    since: DEVICE_SETUP,
  },
  'matter.commission': {
    ...read(MatterCommissionInput, MatterCommissionOutput),
    ...admin,
    changes: 'home_records',
    since: DEVICE_SETUP,
  },

  /*
   * From 2.8, voice assistants through the on-box Matter bridge (`voice.ts`): owners and admins read status and
   * change per-device exposure via `devices.update`; only the owner switches the bridge on/off or opens pairing.
   */
  voice: { ...read(z.strictObject({}), VoiceState), ...admin, since: VOICE },
  'voice.set': {
    ...read(VoiceSetInput, VoiceState),
    ...owner,
    changes: 'home_records',
    since: VOICE,
  },

  /*
   * From 2.8, energy for any home (`energy.ts`): role-based energy sources and fixed EUR tariff.
   */
  'energy.sources': { ...read(z.strictObject({}), EnergySources), ...admin, since: ENERGY },
  'energy.sources.set': {
    ...read(EnergySourcesSetInput, EnergySources),
    ...admin,
    changes: 'home_records',
    since: ENERGY,
  },
  'energy.tariff': { ...home(z.strictObject({}), EnergyTariffOutput), since: ENERGY },
  'energy.tariff.set': {
    ...read(EnergyTariffSetInput, EnergyTariffOutput),
    ...admin,
    changes: 'home_records',
    since: ENERGY,
  },

  /*
   * From 2.8, people and automations: per-person push registration and notification settings (`notify.ts`), home modes
   * and guests (`mode.ts`), opt-in home/away presence (`presence.ts`), per-person favourites (`favourites.ts`), and
   * switching all lights off in a home, floor or room (`lights.ts`).
   */
  'notify.devices': { ...read(HomeNotifyNothing, NotifyDevicesOutput), since: NOTIFY },
  'notify.register': {
    ...read(NotifyRegisterInput, NotifyRegisterOutput),
    changes: 'people',
    since: NOTIFY,
  },
  'notify.unregister': {
    ...read(NotifyUnregisterInput, NotifyUnregisterOutput),
    changes: 'people',
    since: NOTIFY,
  },
  'notify.settings': { ...read(HomeNotifyNothing, NotifySettings), since: NOTIFY },
  /** From 2.59. One marked message to the phone or browser that asks. */
  'notify.test': { ...read(NotifyTestInput, NotifyTestOutput), since: HOME_NOTIFY_TEST_MINOR },
  'notify.settings.set': {
    ...read(NotifySettingsSetInput, NotifySettings),
    changes: 'people',
    since: NOTIFY,
  },
  mode: { ...home(HomeModeNothing, PlaceModeState), since: MODE },
  'mode.set': { ...read(PlaceModeSetInput, PlaceModeState), changes: 'home_records', since: MODE },
  presence: { ...home(HomePresenceNothing, PresenceOutput), since: PRESENCE },
  'presence.report': {
    ...read(PresenceReportInput, PresenceReportOutput),
    changes: 'people',
    since: PRESENCE,
  },
  'presence.share.set': {
    ...read(PresenceShareSetInput, PresenceShareSetOutput),
    changes: 'people',
    since: PRESENCE,
  },
  'presence.places': {
    ...read(PresencePlacesInput, PresencePlacesOutput),
    changes: 'people',
    since: HOME_PLACES_MINOR,
  },
  'presence.photo': {
    ...read(PresencePhotoInput, PresencePhotoOutput),
    changes: 'people',
    since: HOME_PLACES_MINOR,
  },
  'presence.live': {
    ...read(PresenceLiveInput, PresenceLiveOutput),
    changes: 'people',
    since: HOME_PRESENCE_LIVE_MINOR,
  },
  'presence.location': {
    ...read(PresenceLocationInput, PresenceLocationOutput),
    changes: 'people',
    since: HOME_PRESENCE_LOCATION_MINOR,
  },
  favourites: { ...read(HomeFavouritesNothing, FavouritesOutput), since: FAVOURITES },
  'favourites.set': {
    ...read(FavouritesSetInput, FavouritesOutput),
    changes: 'people',
    since: FAVOURITES,
  },
  'lights.off': {
    ...read(LightsOffInput, LightsOffOutput),
    screens: true,
    changes: 'devices',
    since: LIGHTS_OFF,
  },

  ...CONNECTOR_CALL_SPECS,

  /*
   * From 2.14, dashboards (`dashboards.ts`): everyone reads the ones they may see, chooses their own start and keeps
   * personal ones; shared ones, and bringing one in from Home Assistant, are the owner's and admins'. The Home box
   * checks the stored dashboard too: someone else's personal one is `not_found`, a shared one needs an admin.
   */
  dashboards: { ...read(HomeDashboardsNothing, DashboardsList), since: DASHBOARDS },
  /* From 2.15 `dashboard` answers one page at a time (`dashboard-pages.ts`); below it there is no `page`. */
  dashboard: { ...read(DashboardViewInput, DashboardView), since: DASHBOARDS },
  'dashboards.save': {
    ...read(DashboardsSaveInput, Dashboard),
    needFor: dashboardsSaveNeed,
    changes: 'home_records',
    since: DASHBOARDS,
  },
  'dashboards.delete': {
    ...read(DashboardRef, DashboardsDeleteOutput),
    changes: 'home_records',
    since: DASHBOARDS,
  },
  'dashboards.start.set': {
    ...read(DashboardsStartSetInput, DashboardsStartSetOutput),
    changes: 'people',
    since: DASHBOARDS,
  },
  'ha.dashboards': { ...read(HomeDashboardsNothing, HaDashboards), ...admin, since: DASHBOARDS },
  'dashboards.bringIn': {
    ...read(DashboardsBringInInput, DashboardsBringInOutput),
    ...admin,
    changes: 'home_records',
    since: DASHBOARDS,
  },

  /*
   * From 2.14, the AI move from Home Assistant (`move-ai.ts`): owners and admins start it, read it and decide; stopping
   * it is the owner's and the admin's who started it, and accepting a safety suggestion the owner's (the Home box checks
   * both). From 2.14 too, a rule's check (`rule-checks.ts`).
   */
  'move.ai': { ...read(z.strictObject({}), MoveAi), ...admin, since: MOVE_AI },
  'move.ai.start': {
    ...read(MoveAiStartInput, MoveAi),
    ...admin,
    changes: 'home_records',
    since: MOVE_AI,
  },
  'move.ai.cancel': {
    ...read(MoveAiCancelInput, MoveAi),
    ...admin,
    changes: 'home_records',
    since: MOVE_AI,
  },
  'move.ai.proposals': { ...read(MoveAiProposalsInput, MoveAiProposals), ...admin, since: MOVE_AI },
  'move.ai.decide': {
    ...read(MoveAiDecideInput, MoveAiDecided),
    ...admin,
    changes: 'rules',
    since: MOVE_AI,
  },
  'rules.reuse': {
    ...read(RuleReuseInput, RuleReuseOutput),
    ...admin,
    changes: 'rules',
    since: HOME_RULE_REUSE_MINOR,
  },
  'rules.check': { ...read(RulesCheckInput, RuleCheckDetail), ...admin, since: RULE_CHECKS },
  /*
   * From 2.21, the routine workshop (`rules-workshop.ts`): owners and admins, in their own session on the home network
   * or the box's own Link; who hears an event source is the owner's.
   */
  'rules.workshop': {
    ...read(RulesWorkshopInput, RulesWorkshopOutput),
    ...admin,
    needFor: rulesWorkshopNeed,
    changes: 'rules',
    since: HOME_RULES_WORKSHOP_MINOR,
  },
  /*
   * From 2.25, what stands behind each value and who writes it (`device-channels.ts`), and local push setup
   * (`push-setup.ts`): the owner's alone, reads too, in their own session on the home network or the box's own Link.
   */
  'devices.guide': {
    ...read(DeviceGuideInput, DeviceGuideOutput),
    ...owner,
    changes: 'devices',
    since: HOME_DEVICE_GUIDE_MINOR,
  },
  'devices.replace': {
    ...read(DeviceReplaceInput, DeviceReplaceOutput),
    ...owner,
    changes: 'devices',
    since: HOME_DEVICE_GUIDE_MINOR,
  },
  'devices.channels': {
    ...read(DeviceChannelsInput, DeviceChannelsOutput),
    ...owner,
    changes: 'devices',
    since: HOME_CHANNEL_SETUP_MINOR,
  },
  'push.setup': {
    ...read(PushSetupInput, PushSetupOutput),
    ...owner,
    changes: 'devices',
    since: HOME_CHANNEL_SETUP_MINOR,
  },
  /*
   * From 2.26, groups (`groups.ts`): imported groups, aggregates and area selections with their changes reviewed, and
   * the owner's own local groups of outputs. The owner's alone, reads too, on the home network or the box's own Link.
   */
  groups: {
    ...read(GroupsInput, GroupsOutput),
    ...owner,
    changes: 'rules',
    since: HOME_GROUPS_MINOR,
  },
  /*
   * From 2.27, entity coverage (`entity-coverage.ts`): the summary and the queue for owners and admins by any route; an
   * entry's details and the baseline the owner's, on the home network or the box's own Link. And app sensors
   * (`app-sensors.ts`): each person binds their own phone, reports from it and reads what people share.
   */
  'migration.entities': {
    ...read(MigrationEntitiesInput, MigrationEntitiesOutput),
    ...admin,
    needFor: migrationEntitiesNeed,
    changes: 'home_records',
    since: HOME_ENTITY_COVERAGE_MINOR,
  },
  'app.sensors': {
    ...read(AppSensorsInput, AppSensorsOutput),
    changes: 'people',
    since: HOME_APP_SENSORS_MINOR,
  },
  /*
   * From 2.28, operation reviews (`operation-reviews.ts`): the ordered effects of a rule, a scene or a draft before it
   * is switched on or saved, and the calls Bring in found Home has no exact operation for. Owners and admins, who save
   * and switch, by any route of their own session.
   */
  'rules.operations': {
    ...read(RulesOperationsInput, RulesOperationsOutput),
    ...admin,
    since: HOME_OPERATION_REVIEWS_MINOR,
  },
  /**
   * From 2.29, a group's actions (`group-actions.ts`): previewed, run once and read back, or made into ordinary steps
   * for a rule, the owner's alone on the home network or the box's own Link, as `groups`. And counters, numbers
   * without a unit and what Bring in did with each helper (`rules-helpers.ts`): owners' and admins', as the workshop.
   */
  'groups.actions': {
    ...read(GroupActionsInput, GroupActionsOutput),
    ...owner,
    changes: 'devices',
    since: HOME_GROUP_ACTIONS_MINOR,
  },
  'rules.helpers': {
    ...read(RulesHelpersInput, RulesHelpersOutput),
    ...admin,
    changes: 'rules',
    since: HOME_RULES_HELPERS_MINOR,
  },
  /**
   * From 2.30, a recipient's own incident alert (`incident-alerts.ts`): opened (its delivery on that device) and
   * answered, once per revision, only on the device it was accepted for and only while the person is still bound to
   * it. And each person's own consent to the presence inputs bound to them (`presence-inputs.ts`). Everyone's own,
   * never a linked Whombat's screen's or assistant's.
   */
  'notify.alert.open': {
    ...read(NotifyAlertOpenInput, NotifyAlertOpenOutput),
    changes: 'home_records',
    since: HOME_INCIDENT_ALERT_CALLS_MINOR,
  },
  'notify.alert.reply': {
    ...read(NotifyAlertReplyInput, NotifyAlertReplyOutput),
    changes: 'home_records',
    since: HOME_INCIDENT_ALERT_CALLS_MINOR,
  },
  'presence.inputs': {
    ...read(PresenceInputsInput, PresenceInputsOutput),
    since: HOME_PRESENCE_INPUTS_MINOR,
  },
  'presence.inputs.set': {
    ...read(PresenceInputsSetInput, PresenceInputsSetOutput),
    changes: 'people',
    since: HOME_PRESENCE_INPUTS_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;

const callsFrom231 = {
  /** From 2.31, cameras (`cameras.ts`): event state for people and screens, media per person by the owner's grant. */
  ...CAMERA_CALL_SPECS,
  /** From 2.32, lighting routines (`lighting.ts`): options, reading, comparing and repairing them, for owners and admins. */
  ...LIGHTING_CALL_SPECS,
  /**
   * From 2.33, Home workflows (`workflows-calls.ts`): climate, water and charging set up, rehearsed, reviewed and
   * controlled on the Home box, effects simulated, payment requests apart.
   */
  ...WORKFLOW_CALL_SPECS,
  /** From 2.34, the local alarm, disconnected (`alarm.ts`): each person's own grants; the setup the owner's at home. */
  ...ALARM_CALL_SPECS,
  /** 2.59. The alarm for real: its steps, going live, codes, panic and its log. */
  ...ALARM_LIVE_CALL_SPECS,
  /** 2.59. Safety sensors: smoke, heat, carbon monoxide, gas and water, warned about at any time. */
  ...SAFETY_CALL_SPECS,
  /** From 2.35: media and displays, online accounts and the maintenance review (`media.ts`, `online-services.ts`, …). */
  ...MEDIA_CALL_SPECS,
  ...ONLINE_CALL_SPECS,
  ...MAINTENANCE_REVIEW_CALL_SPECS,
  /** From 2.36, flows and the scripts they reuse (`flows-call.ts`), for owners and admins. */
  ...FLOW_CALL_SPECS,
  /**
   * From 2.37, the owner's review of a fixed Modbus device missing its pin (`equipment-review.ts`): on the home network
   * only, listing, previewing and storing in one call, counted as a change of devices.
   */
  'equipment.review': {
    ...read(EquipmentReviewInput, EquipmentReviewOutput),
    ...owner,
    changes: 'devices',
    since: HOME_EQUIPMENT_MINOR,
  },
  /**
   * From 2.39, a dashboard's household board (`dashboard-planner.ts`): its calendar, shared lists and timers, for
   * whoever may see the dashboard and only while it has that widget. The Home box checks the dashboard and who added
   * what. A personal dashboard's board is its maker's alone.
   */
  'dashboard.planner': {
    ...read(DashboardPlannerInput, DashboardPlanner),
    changes: 'home_records',
    since: HOME_DASHBOARD_PLANNER_MINOR,
  },
  /** From 2.41, a person's own live camera view on the home network. */
  ...CAMERA_LIVE_CALL_SPECS,
  /** From 2.42, the owner's sign-in of an online account, on the home network only (`online-sign-in.ts`). */
  ...ONLINE_SIGN_IN_CALL_SPECS,
  /** 2.47. Owner approval at the machine and each person's private choice of assistant. */
  ...ASSISTANT_HOST_CALL_SPECS,
  ...ASSISTANT_CHOICE_CALL_SPECS,
  ...KNX_MAPPING_CALL_SPECS,
  ...KNX_DEVICES_CALL_SPECS,
  ...BUTTON_CALL_SPECS,
  /** 2.60. What an operator used to place on the box, set up by the owner in the app. */
  ...CONNECTIONS_SETUP_CALL_SPECS,
  /* From 2.61, a device of a ready-made connector added by its address (`connector-address.ts`). */
  ...CONNECTOR_ADDRESS_CALL_SPECS,
  /* From 2.62, a Whombat's own for its owner: what it is connected to that Home can use too (`bring-along.ts`). */
  ...BRING_CALL_SPECS,
  ...INSIGHTS_CALL_SPECS,
  ...PREVENTION_CALL_SPECS,
  ...ADVICE_CALL_SPECS,
  ...WEATHER_SETUP_CALL_SPECS,
  ...EVENTS_SETUP_CALL_SPECS,
  ...CONNECTOR_SETUP_CALL_SPECS,
  /** 2.48. Dutch electricity prices for members and the dynamic contract for admins. */
  ...ENERGY_PRICE_CALL_SPECS,
  /** 2.49. Admins can choose a dated Dutch plan from a local catalogue. */
  ...CONTRACT_ADVISOR_CALL_SPECS,
  ...ENERGY_PROVIDER_CALL_SPECS,
  /** 2.52. A car charger, what past charges took and how Home charges the car. */
  ...CHARGER_CALL_SPECS,
  /** 2.55. Gates, garage doors and locks: everyone reads them, a right of one's own opens them, the owner sets them up. */
  ...ACCESS_CALL_SPECS,
  /** 2.56. Which equipment does what for the energy manager, the home's limits and what Home does now. */
  ...ENERGY_SETUP_CALL_SPECS,
  /** 2.57. Checks on the real equipment, rehearsal or real, and what a value could be in a setup. */
  ...WORKFLOW_READY_CALL_SPECS,
} as const satisfies Record<string, HomeCallSpec>;

export const HOME_CALLS: typeof earlierCalls & typeof callsFrom231 = { ...earlierCalls, ...callsFrom231 };
export type HomeCallName = keyof typeof HOME_CALLS;
export const HOME_CALL_NAMES = Object.keys(HOME_CALLS) as HomeCallName[];
export type HomeCallInput<N extends HomeCallName> = z.input<(typeof HOME_CALLS)[N]['input']>;
export type HomeCallOutput<N extends HomeCallName> = z.output<(typeof HOME_CALLS)[N]['output']>;

export function isHomeCallName(name: string): name is HomeCallName {
  return Object.hasOwn(HOME_CALLS, name);
}
