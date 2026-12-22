/**
 * Examples of every call, error, live message and frame of Home API 2, from the design's made-up home, now shared:
 *
 * - Mara Okafor owns the Home box. She claimed it from her browser through her Whombat at home, which became her link
 *   and does all its jobs.
 * - Teo Lindqvist joined with the letters and Mara's yes, from his browser through his Whombat at home, which became
 *   his link; his Whombat at the office came in later by Mara's invite. His Whombats only carry his sessions until Mara
 *   allows them a job.
 * - Ines Rahman has no Whombat: she joined with the phone app at home and reaches the Home box through its own Link.
 *
 * `CLAIM_RUN` and `JOIN_RUN` are two whole recorded joins to check an implementation against. Whombat's apps, its box
 * and the Home box test their own code against the same examples.
 */

import {
  CALL_EXAMPLES as CALLS_1,
  ERROR_EXAMPLES as ERRORS_1,
  LINK_EXAMPLES as LINK_1,
  RECOVERY_CODE,
} from '../examples.js';
import { ACCESS_EXAMPLES } from './access-examples.js';
import { ALARM_CALL_EXAMPLES, ALARM_REFUSED } from './alarm-examples.js';
import { ALARM_LIVE_CALL_EXAMPLES } from './alarm-live-examples.js';
import { APP_SENSOR_CALL_EXAMPLES, APP_SENSOR_REFUSED } from './app-sensors-examples.js';
import { ASSISTANT_CHOICE_CALL_EXAMPLES, ASSISTANT_CHOICE_REFUSED } from './assistant-choice-examples.js';
import { ASSISTANT_HOST_CALL_EXAMPLES, ASSISTANT_HOST_REFUSED } from './assistant-host-examples.js';
import { BUTTON_LIVE_EXAMPLES, BUTTONS_EXAMPLES, BUTTONS_REFUSED } from './buttons-examples.js';
import type { HomeCallName } from './calls.js';
import { CAMERA_LIVE_CALL_EXAMPLES, CAMERA_LIVE_REFUSED } from './camera-live-examples.js';
import { CAMERA_CALL_EXAMPLES, CAMERAS_REFUSED } from './cameras-examples.js';
import { CHANNEL_SETUP_CALL_EXAMPLES, CHANNEL_SETUP_REFUSED } from './channel-setup-examples.js';
import { CONNECTOR_DIRECTORY_EXAMPLES } from './connector-directory-examples.js';
import { CONNECTOR_REPAIR_CALL_EXAMPLES, CONNECTOR_REPAIR_REFUSED } from './connector-repair-examples.js';
import {
  CONNECTOR_CALL_EXAMPLES,
  CONNECTOR_ERRORS,
  CONNECTOR_LIVE_EXAMPLES,
  CONNECTOR_REFUSED,
} from './connectors-examples.js';
import { DASHBOARD_PLANNER_CALL_EXAMPLES, DASHBOARD_PLANNER_REFUSED } from './dashboard-planner-examples.js';
import { DASHBOARD_CALL_EXAMPLES, DASHBOARD_ERRORS, DASHBOARD_REFUSED } from './dashboards-examples.js';
import {
  DEVICE_SETUP_CALL_EXAMPLES,
  DEVICE_SETUP_ERRORS,
  DEVICE_SETUP_LIVE_EXAMPLES,
  DEVICE_SETUP_REFUSED,
} from './device-setup-examples.js';
import { DISCOVERY_CALL_EXAMPLES } from './discovery-examples.js';
import { ALL_ENERGY_CALLS, ALL_ENERGY_REFUSED } from './energy-examples.js';
import { ENTITY_COVERAGE_CALL_EXAMPLES, ENTITY_COVERAGE_REFUSED } from './entity-coverage-examples.js';
import { EQUIPMENT_CALL_EXAMPLES, EQUIPMENT_REVIEW_REFUSED } from './equipment-review-examples.js';
import type { HomeErrorCode } from './errors.js';
import { FLOW_CALL_EXAMPLES, FLOWS_REFUSED } from './flows-examples.js';
import { GROUP_ACTION_CALL_EXAMPLES, GROUP_ACTIONS_REFUSED } from './group-actions-examples.js';
import { GROUP_CALL_EXAMPLES, GROUPS_REFUSED } from './groups-examples.js';
import { HEALTH_CALL_EXAMPLES, HEALTH_REFUSED } from './health-examples.js';
import { INCIDENT_ALERT_CALL_EXAMPLES, INCIDENT_ALERTS_REFUSED } from './incident-alerts-examples.js';
import { KNX_DEVICES_CALL_EXAMPLES, KNX_DEVICES_REFUSED } from './knx-devices-examples.js';
import { KNX_MAPPING_CALL_EXAMPLES, KNX_MAPPING_REFUSED } from './knx-mapping-examples.js';
import { LIGHTING_CALL_EXAMPLES, LIGHTING_REFUSED } from './lighting-examples.js';
import type { HomeLiveKind } from './live.js';
import { MEDIA_CALL_EXAMPLES, MEDIA_REFUSED } from './media-examples.js';
import { MIGRATION_CALL_EXAMPLES, MIGRATION_NOTIFY, MIGRATION_REFUSED } from './migration-examples.js';
import { MIGRATION_LEDGER_CALL_EXAMPLES, MIGRATION_LEDGER_REFUSED } from './migration-ledger-examples.js';
import {
  MOVE_AI_CALL_EXAMPLES,
  MOVE_AI_ERRORS,
  MOVE_AI_LIVE_EXAMPLES,
  MOVE_AI_REFUSED,
} from './move-ai-examples.js';
import { MOVE_IN_CALL_EXAMPLES, MOVE_IN_REFUSED } from './move-in-examples.js';
import { ONLINE_SIGN_IN_CALL_EXAMPLES, ONLINE_SIGN_IN_REFUSED } from './online-sign-in-examples.js';
import { OPERATION_CALL_EXAMPLES, OPERATION_REFUSED } from './operation-reviews-examples.js';
import { PEOPLE_2_8_CALL_EXAMPLES, PEOPLE_2_8_REFUSED } from './people-2-8-examples.js';
import {
  REMOTE_HELP_CALL_EXAMPLES,
  REMOTE_HELP_ERRORS,
  REMOTE_HELP_REFUSED,
} from './remote-help-examples.js';
import { RULE_CHECK_CALL_EXAMPLES, RULE_CHECK_ERRORS, RULE_CHECK_REFUSED } from './rule-checks-examples.js';
import { RULE_CALL_EXAMPLES, RULE_LIVE_EXAMPLES, RULE_REFUSED } from './rules-examples.js';
import { RULES_HELPERS_CALL_EXAMPLES, RULES_HELPERS_REFUSED } from './rules-helpers-examples.js';
import { WORKSHOP_CALL_EXAMPLES, WORKSHOP_REFUSED } from './rules-workshop-examples.js';
import { SAFETY_CALL_EXAMPLES } from './safety-examples.js';
import {
  CONNECTIONS_SETUP_EXAMPLES,
  EVENTS_SETUP_EXAMPLES,
  WEATHER_SETUP_EXAMPLES,
} from './sources-setup-examples.js';
import { TARGET_CALL_EXAMPLES, TARGET_FIXTURES } from './target-examples.js';
import { VOICE_CALL_EXAMPLES, VOICE_REFUSED } from './voice-examples.js';
import { WORKFLOW_CALL_EXAMPLES, WORKFLOWS_REFUSED } from './workflows-examples.js';
import { WORKFLOW_READY_CALL_EXAMPLES } from './workflows-ready-examples.js';

export { HA_SUMMARY_EXAMPLE, RECOVERY_CODE, WIDGET_EXAMPLES } from '../examples.js';
export * from './access-examples.js';
export {
  ALARM_CALL_EXAMPLES,
  ALARM_CONFIRM,
  ALARM_DIGESTS,
  ALARM_PEOPLE,
  ALARM_REFUSED,
  HERON_BASE,
  HERON_FEMKE_STATUS,
  HERON_LIEKE_STATUS,
  HERON_NEXT_SETUP,
  HERON_SETUP,
} from './alarm-examples.js';
export * from './alarm-live-examples.js';
export * from './app-inbox-examples.js';
export {
  APP_SENSOR_CALL_EXAMPLES,
  APP_SENSOR_EXAMPLES,
  APP_SENSOR_MARA,
  APP_SENSOR_REFS,
  APP_SENSOR_REFUSED,
} from './app-sensors-examples.js';
export * from './assistant-choice-examples.js';
export * from './assistant-host-examples.js';
export * from './camera-live-examples.js';
export {
  CAMERA_CALL_EXAMPLES,
  CAMERA_GRANTS,
  CAMERA_PEOPLE,
  CAMERA_REFS,
  CAMERA_STREAM_URL,
  CAMERAS_REFUSED,
  FRONT_DOOR_PIECES,
  FRONT_DOOR_RING_SOURCE,
  FRONT_DOOR_SNAPSHOT,
  SAAR_CAMERAS,
} from './cameras-examples.js';
export {
  CHANNEL_EXAMPLES,
  CHANNEL_REFS,
  CHANNEL_ROWS,
  CHANNEL_SETUP_CALL_EXAMPLES,
  CHANNEL_SETUP_REFUSED,
  CHANNEL_SUMMARY,
  CHANNEL_TIES,
  PUSH_EXAMPLES,
  PUSH_REFS,
  PUSH_SUMMARY,
  SETUP_TOKENS,
} from './channel-setup-examples.js';
export * from './charger-examples.js';
export * from './connector-directory-examples.js';
export {
  CONNECTOR_REPAIR_CALL_EXAMPLES,
  CONNECTOR_REPAIR_EXAMPLES,
  CONNECTOR_REPAIR_REFUSED,
} from './connector-repair-examples.js';
export {
  AIR_GRADIENT_REF,
  BUILD_READY,
  BUILD_RUNNING,
  BUILDER_STATUS,
  CONNECTOR_CALL_EXAMPLES,
  CONNECTOR_DEVICE_ROW,
  CONNECTOR_ERRORS,
  CONNECTOR_LIVE_EXAMPLES,
  CONNECTOR_MORE,
  CONNECTOR_OLDER_CALLS,
  CONNECTOR_REFUSED,
  CONNECTOR_SOURCE,
  DISCOVERED_2_9,
} from './connectors-examples.js';
export * from './dashboard-planner-examples.js';
export {
  DASHBOARD_ALL_OFF,
  DASHBOARD_ALL_OFF_VIEW,
  DASHBOARD_CALL_EXAMPLES,
  DASHBOARD_ERRORS,
  DASHBOARD_HOME,
  DASHBOARD_IDS,
  DASHBOARD_KITCHEN_VIEW_2_15,
  DASHBOARD_REFUSED,
  DASHBOARD_WHOLE_VIEW,
} from './dashboards-examples.js';
export {
  DEVICE_SETUP_ERRORS,
  DEVICE_SETUP_LIVE_EXAMPLES,
  DISCOVERED_2_8,
  HA_SUMMARY_2_8_EXAMPLE,
  HUE_LIGHT_ROW,
  HUE_PAIR_PRESS_BUTTON,
  MATTER_PLUG_ROW,
  SOURCES_2_8_EXAMPLES,
  SOURCES_2_8_OLDER_CALL,
  ZIGBEE_STATUS_EXAMPLE,
} from './device-setup-examples.js';
export {
  DISCOVERED_HA,
  DISCOVERED_KNX,
  DISCOVERED_SHELLY,
  DISCOVERED_UNSUPPORTED,
  DISCOVERED_VICTRON,
  DISCOVERY_LIVE,
  DISCOVERY_OLDER_CALLS,
} from './discovery-examples.js';
export {
  ENERGY_OLDER_CALLS,
  ENERGY_SOURCES_EXAMPLE,
  ENERGY_TARIFF_EXAMPLE,
} from './energy-examples.js';
export * from './energy-prices-examples.js';
export * from './energy-providers-examples.js';
export * from './energy-setup-examples.js';
export {
  ENTITY_BUCKETS,
  ENTITY_COVERAGE_CALL_EXAMPLES,
  ENTITY_COVERAGE_REFUSED,
  ENTITY_EARLIER,
  ENTITY_EXAMPLES,
  ENTITY_REFS,
  ENTITY_ROWS,
  ENTITY_SCORE,
  ENTITY_SUMMARY,
  ENTITY_SUMMARY_ACCEPTED,
  ENTITY_SUMMARY_FRESH,
  ENTITY_SUMMARY_UNFROZEN,
  ENTITY_TOKENS,
} from './entity-coverage-examples.js';
export * from './equipment-review-examples.js';
export * from './flows-examples.js';
export {
  GROUP_ACTION_CALL_EXAMPLES,
  GROUP_ACTION_EXAMPLES,
  GROUP_ACTION_REQUESTS,
  GROUP_ACTION_TOKENS,
  GROUP_ACTIONS_REFUSED,
} from './group-actions-examples.js';
export {
  GROUP_CALL_EXAMPLES,
  GROUP_EXAMPLES,
  GROUP_MEMBERS,
  GROUP_REFS,
  GROUP_ROWS,
  GROUP_TOKENS,
  GROUPS_REFUSED,
  GROUPS_SUMMARY,
} from './groups-examples.js';
export {
  HEALTH_BATTERY_LOW_EXAMPLE,
  HEALTH_COUNTS_EXAMPLE,
  HEALTH_LIVE,
  HEALTH_NOT_RESPONDING_EXAMPLE,
  HEALTH_OK_EXAMPLE,
  HEALTH_OLDER_CALLS,
} from './health-examples.js';
export {
  ALERT_PEOPLE,
  ALERT_REFS,
  ALERT_RULES,
  ALERT_WAYS,
  CELLAR_ANSWER_RUN,
  CELLAR_BODY,
  CELLAR_RULE,
  FREEZER_BODY,
  FREEZER_RUNS,
  INCIDENT_ALERT_ANSWERS,
  INCIDENT_ALERT_CALL_EXAMPLES,
  INCIDENT_ALERTS_REFUSED,
  INES_QUIET,
  OPENED_CELLAR,
  PRESENCE_INPUT_REFS,
} from './incident-alerts-examples.js';
export * from './knx-mapping-examples.js';
export * from './lighting-examples.js';
export * from './media-examples.js';
export * from './media-scene-examples.js';
export {
  HA_CONNECTIONS,
  MIGRATION_CARDS,
  MIGRATION_LIVE,
  MIGRATION_NOTIFY,
  MIGRATION_OLDER_CALLS,
  MIGRATION_SHADOW,
} from './migration-examples.js';
export {
  LEDGER_EXAMPLES,
  LEDGER_REFS,
  LEDGER_ROWS,
  LEDGER_SUMMARY,
  LEDGER_SUMMARY_UNFROZEN,
  MIGRATION_LEDGER_CALL_EXAMPLES,
  MIGRATION_LEDGER_REFUSED,
} from './migration-ledger-examples.js';
export {
  MOVE_AI_CALL_EXAMPLES,
  MOVE_AI_DECIDED_SAFETY,
  MOVE_AI_ERRORS,
  MOVE_AI_LIVE_EXAMPLES,
  MOVE_AI_READY,
  MOVE_AI_REFUSED,
  PROPOSAL_IDS,
  PROPOSALS,
} from './move-ai-examples.js';
export {
  MOVE_IN_CALL_EXAMPLES,
  MOVE_IN_EXAMPLES,
  MOVE_IN_KEYS,
  MOVE_IN_OLDER_CALLS,
  MOVE_IN_REFUSED,
  MOVE_IN_ROWS,
} from './move-in-examples.js';
export * from './online-sign-in-examples.js';
export {
  OPERATION_ACCEPTED,
  OPERATION_CALL_EXAMPLES,
  OPERATION_DRAFT_REVIEW,
  OPERATION_EFFECTS,
  OPERATION_GAPS,
  OPERATION_GRANT,
  OPERATION_REFS,
  OPERATION_REFUSALS,
  OPERATION_REFUSED,
  OPERATION_REVIEW_EXAMPLES,
  OPERATION_REVIEW_FIRST,
  OPERATION_REVIEW_REST,
  OPERATION_SCENE_REVIEW,
} from './operation-reviews-examples.js';
export {
  LIGHTS_OFF_EXAMPLES,
  MODE_STATES,
  NOTIFY_STATES,
  NOTIFY_TOKENS,
  PEOPLE_2_8_LIVE,
  PRESENCE_STATES,
} from './people-2-8-examples.js';
export {
  REMOTE_HELP_ERRORS,
  REMOTE_HELP_LIVE,
  REMOTE_HELP_NO_PASSKEY,
  REMOTE_HELP_STATES,
  REMOTE_HELP_TOUCH,
  REMOTE_HELP_VISIT,
} from './remote-help-examples.js';
export {
  RULE_CHECK_CALL_EXAMPLES,
  RULE_CHECK_ERRORS,
  RULE_CHECK_REFUSED,
  RULE_CHECK_ROWS,
} from './rule-checks-examples.js';
export {
  OVERRIDDEN_RULE,
  RULE_2_8_EXAMPLES,
  RULE_IDS,
  RULE_RUNS_NOT_FOR_SCENES,
  SCENE_IDS,
  SET_BY_RULE,
} from './rules-examples.js';
export {
  COFFEE_CUPS,
  FAN_LEVEL,
  GUESTS_TONIGHT,
  IMPORTED_HELPER_REFS,
  IMPORTED_HELPER_ROWS,
  IMPORTED_HELPERS_SUMMARY,
  RULES_HELPERS_CALL_EXAMPLES,
  RULES_HELPERS_EXAMPLES,
  RULES_HELPERS_REFUSED,
} from './rules-helpers-examples.js';
export {
  DOORBELL_SOURCE,
  HALL_TIMER,
  LANDING_BODY,
  MOTION_TEMPLATE,
  WORKSHOP_CALL_EXAMPLES,
  WORKSHOP_EXAMPLES,
  WORKSHOP_IDS,
  WORKSHOP_REFUSED,
} from './rules-workshop-examples.js';
export * from './safety-examples.js';
export * from './target-examples.js';
export { VOICE_LIVE, VOICE_STATES } from './voice-examples.js';
export {
  BEDS_FLOW_ZONE,
  BEDS_ZONE,
  CHARGERS,
  CLIMATE_HOLDS,
  CLIMATE_PREVIEW,
  CLIMATE_PREVIEW_BLOCKED,
  CLIMATE_REHEARSAL,
  CLIMATE_ZONES,
  DRIVE_CHARGER,
  HOUSE_SUPPLY,
  LIVING_VALVE,
  LIVING_ZONE,
  PAYMENT_REQUESTS,
  WATER_INPUTS,
  WATER_QUEUE,
  WATER_SUMMARY,
  WELL_SUPPLY,
  WORKFLOW_CALL_EXAMPLES,
  WORKFLOW_GRANTS,
  WORKFLOW_PEOPLE,
  WORKFLOW_REFS,
  WORKFLOWS_REFUSED,
} from './workflows-examples.js';

const AT = '2026-12-12T14:32:00+01:00';
const API = { major: 2, minor: 0 } as const;

/** The Home box, as in 1.x's examples. */
const HOME_BOX_PEER_ID = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
export const HOME_BOX = {
  key: HOME_BOX_PEER_ID,
  fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
  handle: 'nhzrp4zb',
  name: 'Linden Lane',
  version: '0.2.0',
} as const;

/** Everyone's made-up keys, as each side sees them in Noise. Mara's Whombat is 1.x's `PAIR_VECTOR` Whombat. */
export const KEYS = {
  maraWhombat: '12D3KooW9w6DSVSH3c1ea57aKZvt1uACiQA5TDwyzeBXD9gjQstH',
  teoHomeWhombat: '12D3KooWAbi3ckEUDr2dZHpxMMxToHUjAaok27KbiGd1cD48C8LT',
  teoOfficeWhombat: '12D3KooWL4jErXWJbtEJbdTyoaTzWVJKXQqns3QBH5QTczcrH1ci',
  inesPhone: '12D3KooWAWgatSRuFFmE4zGbaR6Vn3JSPG3HMgh4pf5zAxpwe4oG',
  teoBrowser: '12D3KooWAeCaWeGnieqcrRQevNQPAJmvscyuU13TZcKQ7BhuDuX9',
  maraBrowser: '12D3KooWAGFm3Q2rV2FhsFasCK3ZaxRME5vuoN6VxtEpxgp8FLeu',
} as const;
/** Their fingerprints, as Whombat's secure channel writes them. */
export const FINGERPRINTS = {
  teoHomeWhombat: 'QUUQI-DUAPN-4QRHH-IYMGY-EWWYI',
  teoOfficeWhombat: '7MWQZ-YJOWP-RG57E-4Z35K-TK56N',
  inesPhone: 'VEBX2-NG5LD-MTTZZ-UEM3L-X6V7R',
  teoBrowser: 'OVY6U-23KBC-4NJRO-PDH3Q-4DXPG',
  maraBrowser: 'DUTDB-I5EHF-DUYDT-ENHEA-XUNW7',
} as const;

export const PEOPLE = {
  mara: { person: 'hp_maraokaforaaaaaa', name: 'Mara Okafor' },
  teo: { person: 'hp_teolindqvistaaaa', name: 'Teo Lindqvist' },
  ines: { person: 'hp_inesrahmanaaaaaa', name: 'Ines Rahman' },
} as const;
export const WAYS = {
  maraWhombat: 'hw_marawhombataaaaa',
  maraPasskey: 'hw_marapasskeyaaaaa',
  maraBrowser: 'hw_marabrowseraaaaa',
  teoHomeWhombat: 'hw_teohomewhombataa',
  teoOfficeWhombat: 'hw_teoofficewhombaa',
  teoBrowser: 'hw_teobrowseraaaaaa',
  inesPhone: 'hw_inesphoneaaaaaaa',
} as const;
const ALL_JOBS = ['backups', 'updates', 'screens', 'agents'] as const;
const JOIN_ID = 'hj_teojoinsaaaaaaaa';
const INVITE_ID = 'hi_teoofficeaaaaaaa';
const INVITE_CODE = 'qrstuvwxyzABCDEFGHIJKL';
const TUNNEL = 'tn_AAECAwQFBgcICQoLDA0ODw';
const NONCE = 'EBESExQVFhcYGRobHB0eHw';
const SEALED = 'AAEC';
/** A made-up Home Assistant token: only its length is real. */
const HA_TOKEN = '0'.repeat(183);

/** What Mara's app sees on the Home box: herself, with all her ways in. */
const maraYou = {
  ...PEOPLE.mara,
  role: 'owner',
  since: '2026-12-09T10:02:00+01:00',
  ways: [
    {
      way: WAYS.maraWhombat,
      kind: 'whombat',
      name: 'Home Whombat',
      key: KEYS.maraWhombat,
      since: '2026-12-09T10:02:00+01:00',
      lastSeen: AT,
      jobs: ALL_JOBS,
      thisOne: false,
    },
    {
      way: WAYS.maraBrowser,
      kind: 'browser',
      name: 'Firefox at home',
      key: KEYS.maraBrowser,
      since: '2026-12-09T10:02:00+01:00',
      lastSeen: AT,
      jobs: [],
      thisOne: true,
    },
    {
      way: WAYS.maraPasskey,
      kind: 'passkey',
      name: 'iCloud Keychain',
      since: '2026-12-09T10:05:00+01:00',
      lastSeen: null,
      jobs: [],
      thisOne: false,
    },
  ],
} as const;

/** Teo as Mara sees him in People: his ways by kind and date, never their names or keys. */
const teoRow = {
  ...PEOPLE.teo,
  role: 'member',
  since: '2026-12-10T19:40:00+01:00',
  ways: [
    {
      way: WAYS.teoHomeWhombat,
      kind: 'whombat',
      since: '2026-12-10T19:40:00+01:00',
      lastSeen: AT,
      jobs: ['screens'],
    },
    {
      way: WAYS.teoOfficeWhombat,
      kind: 'whombat',
      since: '2026-12-11T09:12:00+01:00',
      lastSeen: '2026-12-12T12:01:00+01:00',
      jobs: [],
    },
    { way: WAYS.teoBrowser, kind: 'browser', since: '2026-12-10T19:40:00+01:00', lastSeen: AT, jobs: [] },
  ],
} as const;
const inesRow = {
  ...PEOPLE.ines,
  role: 'admin',
  since: '2026-12-11T08:15:00+01:00',
  ways: [{ way: WAYS.inesPhone, kind: 'phone', since: '2026-12-11T08:15:00+01:00', lastSeen: AT, jobs: [] }],
} as const;
const maraRow = {
  ...PEOPLE.mara,
  role: 'owner',
  since: maraYou.since,
  ways: maraYou.ways.map(({ way, kind, since, lastSeen, jobs }) => ({ way, kind, since, lastSeen, jobs })),
} as const;

const linkedForTeo = {
  state: 'linked',
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: HOME_BOX.name,
  version: HOME_BOX.version,
  api: API,
  link: { state: 'connected', since: '2026-12-12T03:12:00+01:00' },
  you: { ...PEOPLE.teo, role: 'member' },
  jobs: ['screens'],
  since: '2026-12-10T19:40:00+01:00',
} as const;

const inviteRow = {
  invite: INVITE_ID,
  person: PEOPLE.teo.person,
  personName: PEOPLE.teo.name,
  kind: 'whombat',
  made: '2026-12-11T09:02:00+01:00',
  until: '2026-12-18T09:02:00+01:00',
} as const;

const joinRow = {
  join: JOIN_ID,
  name: PEOPLE.teo.name,
  kind: 'browser',
  link: true,
  fingerprint: 'OVY6U 23KBC 4NJRO',
  at: '2026-12-10T19:31:00+01:00',
  until: '2026-12-10T19:41:00+01:00',
} as const;

const passkeyRegistration = {
  id: 'AbCdEf012345',
  rawId: 'AbCdEf012345',
  type: 'public-key',
  response: { clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0', attestationObject: 'o2NmbXRkbm9uZQ' },
  clientExtensionResults: {},
  authenticatorAttachment: 'platform',
} as const;

const assertion = {
  id: 'AbCdEf012345',
  rawId: 'AbCdEf012345',
  type: 'public-key',
  response: {
    clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
    authenticatorData: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ',
    signature: 'MEUCIQ',
    userHandle: 'MDEyMzQ1Njc4OWFiY2RlZg',
  },
  clientExtensionResults: {},
} as const;

/** A nonce of Whombat's passkey ceremonies (the Home box's clock, then random). */
const TOUCH_NONCE = '0000019b2a6f3c80a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718';

/** Mara's list of the boxes her passkey opens, as the Home box carries it (it checks the rest with Whombat's code). */
const OWNER_RECORD = {
  kind: 'whombat.owner-passkey/1',
  credentialId: 'AbCdEf012345',
  appliances: [HOME_BOX_PEER_ID],
  revision: 2,
} as const;

const backups = {
  backups: [{ name: 'home-20261212T021000Z.backup', bytes: 224_395_264, at: '2026-12-12T03:10:00+01:00' }],
  place: true,
} as const;

/** One input and one answer for every call. The home's own calls are 1.x's examples. */
export const CALL_EXAMPLES = {
  boxes: { input: {}, output: { boxes: [linkedForTeo] } },
  'join.find': {
    input: {},
    output: {
      waiting: [
        { box: HOME_BOX.handle, address: '10.100.20.40', since: '2026-12-12T14:30:00+01:00', claimed: true },
      ],
    },
  },
  'boxes.add': {
    input: { box: HOME_BOX.key, via: { route: 'home_network', handle: HOME_BOX.handle } },
    output: {
      state: 'waiting_approval',
      box: HOME_BOX.key,
      fingerprint: HOME_BOX.fingerprint,
      until: '2026-12-10T19:41:00+01:00',
    },
  },
  unlink: { input: { box: HOME_BOX.key }, output: { unlinked: true } },
  'tunnel.open': {
    input: { to: 'home_box', box: HOME_BOX.key },
    output: { tunnel: TUNNEL, route: 'whombat' },
  },
  'tunnel.send': { input: { tunnel: TUNNEL, seq: 0, data: SEALED }, output: { sent: true } },
  'tunnel.close': { input: { tunnel: TUNNEL }, output: { closed: true } },
  backups: { input: { box: HOME_BOX.key }, output: backups },
  'backups.delete': {
    input: { box: HOME_BOX.key, name: 'home-20261212T021000Z.backup' },
    output: { deleted: true },
  },

  overview: CALLS_1.overview,
  devices: CALLS_1.devices,
  device: CALLS_1.device,
  history: CALLS_1.history,
  energy: CALLS_1.energy,
  compare: CALLS_1.compare,
  'shadow.week': CALLS_1['shadow.week'],
  'compare.homeIsRight': CALLS_1['compare.homeIsRight'],
  'import.preview': CALLS_1['import.preview'],
  'import.commit': CALLS_1['import.commit'],
  settings: CALLS_1.settings,
  sources: CALLS_1.sources,
  homeAssistant: {
    input: {},
    output: {
      connection: { url: 'http://10.100.20.10:8123', state: 'ok', checked: '2026-12-12T14:31:00+01:00' },
    },
  },
  'homeAssistant.set': {
    input: { connection: { url: 'http://10.100.20.10:8123', token: HA_TOKEN } },
    output: {
      connection: { url: 'http://10.100.20.10:8123', state: 'ok', checked: '2026-12-12T14:32:00+01:00' },
    },
  },
  'sources.set': CALLS_1['sources.set'],
  'compare.mapping': CALLS_1['compare.mapping'],
  'compare.map': CALLS_1['compare.map'],
  'shadow.check': CALLS_1['shadow.check'],

  me: { input: {}, output: maraYou },
  'me.rename': { input: { name: 'Mara Okafor' }, output: maraYou },
  'me.ways.rename': { input: { way: WAYS.maraPasskey, name: 'iCloud Keychain' }, output: maraYou },
  'me.ways.remove': {
    input: { way: WAYS.maraPasskey },
    output: { ...maraYou, ways: [maraYou.ways[0], maraYou.ways[1]] },
  },
  'me.passkey.begin': {
    input: {},
    output: {
      challenge: 'ICEiIyQlJicoKSorLC0uLw',
      rpIds: ['app.whombat.com'],
      user: { id: 'MDEyMzQ1Njc4OWFiY2RlZg', name: PEOPLE.mara.name },
      exclude: ['AbCdEf012345'],
      until: '2026-12-12T14:34:00+01:00',
    },
  },
  'me.passkey.add': {
    input: { name: 'iCloud Keychain', rpId: 'app.whombat.com', registration: passkeyRegistration },
    output: { way: maraYou.ways[2] },
  },
  'personalPasskey.begin': {
    input: { rpId: 'whombat.app' },
    output: {
      nonce: TOUCH_NONCE,
      rpId: 'whombat.app',
      appliance: HOME_BOX.key,
      host: 'linden.whombat.app',
      user: { name: PEOPLE.mara.name },
      excludeCredentialIds: [],
      timeoutMs: 120_000,
    },
  },
  'personalPasskey.record': {
    input: {
      nonce: TOUCH_NONCE,
      items: [{ appliance: HOME_BOX.key, nonce: TOUCH_NONCE }],
      response: assertion,
    },
    output: {
      record: OWNER_RECORD,
      places: [{ appliance: HOME_BOX.key, host: 'linden.whombat.app' }],
      homeBoxes: [HOME_BOX.key],
    },
  },
  'personalPasskey.link': {
    input: {
      nonce: TOUCH_NONCE,
      items: [{ appliance: HOME_BOX.key, nonce: TOUCH_NONCE }],
      response: assertion,
      record: OWNER_RECORD,
      name: 'Mara’s iPhone',
    },
    output: { way: maraYou.ways[2] },
  },
  'personalPasskey.register': {
    input: {
      nonce: TOUCH_NONCE,
      response: passkeyRegistration,
      record: OWNER_RECORD,
      name: 'Mara’s iPhone',
    },
    output: { way: maraYou.ways[2] },
  },
  'me.leave': { input: {}, output: { left: true } },
  people: { input: {}, output: { you: PEOPLE.mara.person, people: [maraRow, teoRow, inesRow] } },

  'people.role': { input: { person: PEOPLE.ines.person, role: 'admin' }, output: inesRow },
  'people.remove': { input: { person: PEOPLE.ines.person }, output: { removed: true } },
  'people.ways.remove': {
    input: { person: PEOPLE.teo.person, way: WAYS.teoOfficeWhombat },
    output: { removed: true },
  },
  'people.jobs': {
    input: { way: WAYS.teoHomeWhombat, jobs: ['screens'] },
    output: { way: WAYS.teoHomeWhombat, jobs: ['screens'] },
  },
  invites: { input: {}, output: { invites: [inviteRow] } },
  'invites.make': {
    input: { person: PEOPLE.teo.person, kind: 'whombat', days: 7 },
    output: { invite: inviteRow, link: { box: HOME_BOX.key, code: INVITE_CODE } },
  },
  'invites.cancel': { input: { invite: INVITE_ID }, output: { cancelled: true } },
  joins: { input: {}, output: { joins: [joinRow] } },
  'joins.approve': {
    input: { join: JOIN_ID, role: 'member' },
    output: {
      ...PEOPLE.teo,
      role: 'member',
      since: '2026-12-10T19:40:00+01:00',
      ways: [
        {
          way: WAYS.teoBrowser,
          kind: 'browser',
          since: '2026-12-10T19:40:00+01:00',
          lastSeen: null,
          jobs: [],
        },
        {
          way: WAYS.teoHomeWhombat,
          kind: 'whombat',
          since: '2026-12-10T19:40:00+01:00',
          lastSeen: null,
          jobs: [],
        },
      ],
    },
  },
  'joins.refuse': { input: { join: JOIN_ID }, output: { refused: true } },
  'recovery.written': CALLS_1['recovery.written'],
  'backup.list': { input: {}, output: { backups: backups.backups } },
  'backup.recovery.check': { input: { recoveryCode: RECOVERY_CODE }, output: { valid: true } },
  'updates.internet': { input: {}, output: { on: false, available: true } },
  'updates.internet.set': { input: { on: true }, output: { on: true, available: true } },
  'backup.restore': CALLS_1['backup.restore'],
  control: CALLS_1.control,
  pause: CALLS_1.pause,
  'pause.set': CALLS_1['pause.set'],
  ownLink: {
    input: {},
    output: { on: true, state: 'connected', since: '2026-12-11T08:00:00+01:00', host: 'linden.whombat.app' },
  },
  'ownLink.set': {
    input: { on: true },
    output: {
      on: true,
      state: 'connecting',
      since: '2026-12-11T08:00:00+01:00',
      host: null,
      pending: {
        code: 'KXQM-TRWA',
        url: 'https://app.whombat.com/link',
        expiresAt: '2026-12-11T08:15:00+01:00',
      },
    },
  },
  'updates.channel.set': {
    input: { channel: 'beta' },
    output: { channel: 'beta', state: 'up_to_date', available: null, checkedAt: '2026-12-11T08:00:00+01:00' },
  },
  ...RULE_CALL_EXAMPLES,
  ...MIGRATION_CALL_EXAMPLES,
  ...DISCOVERY_CALL_EXAMPLES,
  ...REMOTE_HELP_CALL_EXAMPLES,
  ...HEALTH_CALL_EXAMPLES,
  ...DEVICE_SETUP_CALL_EXAMPLES,
  ...VOICE_CALL_EXAMPLES,
  ...ALL_ENERGY_CALLS,
  ...PEOPLE_2_8_CALL_EXAMPLES,
  ...CONNECTOR_CALL_EXAMPLES,
  ...TARGET_CALL_EXAMPLES,
  ...DASHBOARD_CALL_EXAMPLES,
  ...MOVE_AI_CALL_EXAMPLES,
  ...RULE_CHECK_CALL_EXAMPLES,
  'rules.reuse': {
    input: { action: 'list' },
    output: { status: 'list', rooms: [{ room: 'hall', name: 'Hall' }], sources: [], next: null },
  },
  ...WORKSHOP_CALL_EXAMPLES,
  ...CONNECTOR_REPAIR_CALL_EXAMPLES,
  ...MOVE_IN_CALL_EXAMPLES,
  ...MIGRATION_LEDGER_CALL_EXAMPLES,
  ...CHANNEL_SETUP_CALL_EXAMPLES,
  ...GROUP_CALL_EXAMPLES,
  ...ENTITY_COVERAGE_CALL_EXAMPLES,
  ...APP_SENSOR_CALL_EXAMPLES,
  ...OPERATION_CALL_EXAMPLES,
  ...GROUP_ACTION_CALL_EXAMPLES,
  ...RULES_HELPERS_CALL_EXAMPLES,
  ...INCIDENT_ALERT_CALL_EXAMPLES,
  ...CAMERA_CALL_EXAMPLES,
  ...CAMERA_LIVE_CALL_EXAMPLES,
  ...LIGHTING_CALL_EXAMPLES,
  ...WORKFLOW_CALL_EXAMPLES,
  ...WORKFLOW_READY_CALL_EXAMPLES,
  ...ALARM_CALL_EXAMPLES,
  ...ALARM_LIVE_CALL_EXAMPLES,
  ...SAFETY_CALL_EXAMPLES,
  ...MEDIA_CALL_EXAMPLES,
  ...FLOW_CALL_EXAMPLES,
  ...EQUIPMENT_CALL_EXAMPLES,
  ...DASHBOARD_PLANNER_CALL_EXAMPLES,
  ...ONLINE_SIGN_IN_CALL_EXAMPLES,
  ...ASSISTANT_HOST_CALL_EXAMPLES,
  ...ASSISTANT_CHOICE_CALL_EXAMPLES,
  ...KNX_MAPPING_CALL_EXAMPLES,
  ...KNX_DEVICES_CALL_EXAMPLES,
  ...BUTTONS_EXAMPLES,
  'connections.setup': CONNECTIONS_SETUP_EXAMPLES.summary,
  'weather.setup': WEATHER_SETUP_EXAMPLES.status,
  'events.setup': EVENTS_SETUP_EXAMPLES.list,
  ...CONNECTOR_DIRECTORY_EXAMPLES,
  ...ACCESS_EXAMPLES,
  'migration.clearImport': {
    input: {},
    output: {
      state: 'preview',
      confirm: 'a'.repeat(64),
      devices: 12,
      rooms: 3,
      floors: 1,
      dashboards: 2,
      rules: 4,
      scenes: 0,
    },
  },
} as const satisfies { [N in HomeCallName]: { input: unknown; output: unknown } };

/** One of every reason a call gets no answer. */
export const ERROR_EXAMPLES = {
  not_linked: { code: 'not_linked' },
  unreachable: { code: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
  unsupported_version: { code: 'unsupported_version', homeBox: API, whoMustUpdate: 'whombat' },
  unknown_call: { code: 'unknown_call', call: 'lights.switch' },
  not_allowed: { code: 'not_allowed', need: 'owner' },
  not_found: { code: 'not_found', what: 'person' },
  invalid_input: { code: 'invalid_input', paths: ['person'] },
  job_off: { code: 'job_off', job: 'backups' },
  no_box_waiting: { code: 'no_box_waiting' },
  wrong_letters: { code: 'wrong_letters' },
  too_many_tries: { code: 'too_many_tries', until: '2026-12-10T19:35:00+01:00' },
  already_joined: { code: 'already_joined' },
  waiting_approval: { code: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
  not_approved: { code: 'not_approved' },
  invite: { code: 'invite', problem: 'expired' },
  removed: { code: 'removed' },
  full: { code: 'full', what: 'people' },
  only_owner: { code: 'only_owner' },
  tunnel: { code: 'tunnel', problem: 'too_many' },
  expired: { code: 'expired' },
  busy: { code: 'busy', until: '2026-12-09T10:15:00+01:00' },
  home_assistant: { code: 'home_assistant', problem: 'refused' },
  too_big: { code: 'too_big' },
  import_source: { code: 'import_source', source: 'zip', problem: 'no_config' },
  wrong_recovery_code: { code: 'wrong_recovery_code' },
  paused: ERRORS_1.paused,
  out_of_range: ERRORS_1.out_of_range,
  not_controllable: ERRORS_1.not_controllable,
  not_confirmed: ERRORS_1.not_confirmed,
  migration: { code: 'migration', problem: 'control_first' },
  remote_help: REMOTE_HELP_ERRORS.linkOff,
  matter: DEVICE_SETUP_ERRORS.matter,
  connector: CONNECTOR_ERRORS.connector,
  conflict: DASHBOARD_ERRORS.conflict,
  rule_not_editable: RULE_CHECK_ERRORS.ruleNotEditable,
  check_needed: RULE_CHECK_ERRORS.checkNeeded,
  move_ai: MOVE_AI_ERRORS.moveAi,
  held: TARGET_FIXTURES.held,
  confirm_control: {
    code: 'confirm_control',
    value: 'reading-lamp.colour-temp',
    request: 'lamp_warmth_01',
    name: 'Reading lamp',
    setting: 'Colour temperature',
    range: { kind: 'number', min: 2200, max: 6500, step: 50, unit: 'K' },
    set: 3000,
    at: '2026-12-19T13:42:00Z',
    expires: '2026-12-19T13:42:30Z',
    review: 'bddee5b1-b0f2-4c57-ba74-3bfabc082de7',
    nextRequest: 'lamp_warmth_02',
  },
} as const satisfies { [C in HomeErrorCode]: { code: C; [field: string]: unknown } };

/** One live message of every kind. */
export const LIVE_EXAMPLES = {
  links: { kind: 'links' },
  link: { kind: 'link', box: HOME_BOX.key, state: 'unreachable', since: '2026-12-12T14:20:00+01:00' },
  sealed: { kind: 'sealed', tunnel: TUNNEL, seq: 0, data: SEALED },
  sealed_closed: { kind: 'sealed_closed', tunnel: TUNNEL, why: 'idle' },
  values: {
    kind: 'values',
    at: AT,
    changes: [
      {
        value: 'kitchen-thermostat.temperature',
        device: 'kitchen-thermostat',
        reading: { kind: 'number', value: 21.9, unit: '°C' },
        compare: 'matches',
      },
    ],
  },
  compare: { kind: 'compare', toExplain: 3, values: { total: 412, match: 409, differ: 3 }, cleanInARow: 3 },
  box: {
    kind: 'box',
    version: HOME_BOX.version,
    updates: 'up_to_date',
    lastBackup: { at: '2026-12-12T03:10:00+01:00', bytes: 224_395_264 },
  },
  control: { kind: 'control', paused: true, since: '2026-12-12T14:02:00+01:00', by: PEOPLE.mara.name },
  changed: { kind: 'changed', what: ['people', 'joins'] },
  join_waiting: { kind: 'join_waiting', join: JOIN_ID, name: PEOPLE.teo.name },
  ...RULE_LIVE_EXAMPLES,
  ...DEVICE_SETUP_LIVE_EXAMPLES,
  ...CONNECTOR_LIVE_EXAMPLES,
  ...MOVE_AI_LIVE_EXAMPLES,
  ...BUTTON_LIVE_EXAMPLES,
} as const satisfies { [K in HomeLiveKind]: { kind: K; [field: string]: unknown } };

/** One frame of each kind on the link, from Teo's Whombat at home. */
export const LINK_EXAMPLES = [
  { t: 'hello', api: API, whombat: { version: '3.270.0' } },
  {
    t: 'welcome',
    api: API,
    homeBox: { version: HOME_BOX.version, mode: 'switching', name: HOME_BOX.name },
    link: { ...PEOPLE.teo, role: 'member', way: WAYS.teoHomeWhombat, jobs: ['screens'] },
  },
  { t: 'refused', reason: 'unsupported_version', api: API, whoMustUpdate: 'whombat' },
  { t: 'refused', reason: 'not_linked' },
  { t: 'refused', reason: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
  { t: 'refused', reason: 'removed' },
  {
    t: 'ask',
    id: 'ask-00000001',
    asker: { who: 'screen', screen: 'scr_kitchen', locked: true },
    minor: 0,
    lang: 'en',
    call: 'widget',
    input: { ref: 'homebox:room:kitchen' },
    deadlineMs: 5_000,
  },
  { t: 'answer', id: 'ask-00000001', result: { ok: false, error: { code: 'job_off', job: 'screens' } } },
  {
    t: 'ask',
    id: 'ask-00000002',
    asker: { who: 'agent' },
    minor: 0,
    lang: 'nl',
    call: 'energy',
    input: {},
    deadlineMs: 10_000,
  },
  { t: 'live', seq: 0, message: { kind: 'changed', what: ['rooms'] } },
  { t: 'box_ask', id: 'box-00000001', ask: 'time', input: {} },
  { t: 'box_answer', id: 'box-00000001', result: { ok: true, output: { now: AT } } },
  {
    t: 'box_ask',
    id: 'box-00000002',
    ask: 'backup.put',
    input: { name: 'home-20261212T021000Z.backup', bytes: 3, sha256: 'a'.repeat(64) },
  },
  { t: 'chunk', id: 'box-00000002', seq: 0, last: true, data: 'AAEC' },
  { t: 'box_answer', id: 'box-00000002', result: { ok: false, error: { code: 'job_off' } } },
  {
    t: 'box_ask',
    id: 'box-00000003',
    ask: 'notify',
    input: { what: 'join_waiting', join: JOIN_ID, name: PEOPLE.teo.name, until: '2026-12-10T19:41:00+01:00' },
  },
  { t: 'box_answer', id: 'box-00000003', result: { ok: true, output: { told: true } } },
  MIGRATION_NOTIFY,
  { t: 'box_answer', id: 'box-00000004', result: { ok: true, output: { told: true } } },
  { t: 'jobs', jobs: ['screens', 'agents'] },
  { t: 'sealed_open', tunnel: TUNNEL },
  { t: 'sealed', tunnel: TUNNEL, seq: 0, data: SEALED },
  { t: 'sealed_close', tunnel: TUNNEL, why: 'closed' },
  { t: 'unlinked', why: 'removed' },
  { t: 'ping', n: 7 },
  { t: 'pong', n: 7 },
] as const;

/** One frame of each kind in an app session: Teo's new browser, signing in with his passkey through his Whombat. */
export const APP_EXAMPLES = [
  {
    t: 'app_ready',
    api: API,
    nonce: NONCE,
    homeBox: { kind: 'homebox', name: HOME_BOX.name, version: HOME_BOX.version },
  },
  {
    t: 'app_hello',
    api: API,
    lang: 'en',
    app: { kind: 'browser', version: '3.270.0' },
    passkey: assertion,
    device: 'Firefox on the laptop',
  },
  {
    t: 'app_welcome',
    api: API,
    you: { ...PEOPLE.teo, role: 'member' },
    way: WAYS.teoBrowser,
    route: 'whombat',
  },
  { t: 'app_refused', reason: 'unsupported_version', api: API, whoMustUpdate: 'whombat' },
  { t: 'app_refused', reason: 'unknown_key' },
  { t: 'app_refused', reason: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
  { t: 'app_refused', reason: 'removed' },
  { t: 'app_refused', reason: 'passkey' },
  { t: 'app_refused', reason: 'full' },
  { t: 'call', id: 'call-00000001', call: 'people', input: {} },
  {
    t: 'result',
    id: 'call-00000001',
    result: { ok: false, error: { code: 'not_allowed', need: 'owner' } },
  },
  { t: 'live', seq: 0, message: { kind: 'changed', what: ['you'] } },
  /** Bring in from a zip: the call, then the zip (here an empty one) as its chunks. */
  {
    t: 'call',
    id: 'call-00000002',
    call: 'import.preview',
    input: {
      from: {
        kind: 'zip',
        bytes: 22,
        sha256: '8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85',
      },
    },
  },
  { t: 'chunk', id: 'call-00000002', seq: 0, last: true, data: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==' },
  { t: 'ping', n: 1 },
  { t: 'pong', n: 1 },
  { t: 'bye', reason: 'role_changed' },
] as const;

/**
 * Mara's browser claims the Home box through a `letters` tunnel of her Whombat at home, and names that Whombat as her
 * link: the first join, with no one to ask. The CPace values are a real run with these scalars (as hex), as 1.x's
 * `PAIR_VECTOR`. After `join_done` her browser opens its app session (`session`) and her Whombat its link
 * (`boxes.add`, then `link`).
 */
export const CLAIM_RUN = {
  homeBoxPeerId: HOME_BOX.key,
  joinerPeerId: KEYS.maraBrowser,
  letters: 'KXQMTR',
  pairId: 'sbKztLW2t7i5uru8vb6_wA',
  joinerScalar: '33'.repeat(32),
  homeBoxScalar: '44'.repeat(32),
  joinerShare: 'IC9h6vpIKcG4MFbAaqJYXyOt8frcgjcn81VinaQjFF0',
  homeBoxShare: 'VA4RQOUtSPA3vTG-XKSfnqx9M0PwGSH_NYtDrtxBC18',
  joinerConfirm: 'Yk9R4USTDpup6UXGZGePEyLFBMhuh1Aa_BkC--u2PA4',
  homeBoxConfirm: 'rJZinh32CTEdn8jlrNwfIxJzo3lYAhBHwVomjPWf1H4',
  frames: [
    {
      from: 'home_box',
      frame: { t: 'pair_ready', api: API, pairId: 'sbKztLW2t7i5uru8vb6_wA', claimed: false },
    },
    {
      from: 'joiner',
      frame: {
        t: 'join_start',
        api: API,
        suite: 'CPACE-RISTR255-SHA512',
        share: 'IC9h6vpIKcG4MFbAaqJYXyOt8frcgjcn81VinaQjFF0',
        as: 'join',
        name: PEOPLE.mara.name,
        joiner: { kind: 'browser', device: 'Firefox at home' },
        link: { key: KEYS.maraWhombat, device: 'Home Whombat' },
      },
    },
    { from: 'home_box', frame: { t: 'join_share', share: 'VA4RQOUtSPA3vTG-XKSfnqx9M0PwGSH_NYtDrtxBC18' } },
    { from: 'joiner', frame: { t: 'join_confirm', confirm: 'Yk9R4USTDpup6UXGZGePEyLFBMhuh1Aa_BkC--u2PA4' } },
    {
      from: 'home_box',
      frame: {
        t: 'join_proved',
        confirm: 'rJZinh32CTEdn8jlrNwfIxJzo3lYAhBHwVomjPWf1H4',
        homeBox: { version: HOME_BOX.version, api: API, name: HOME_BOX.name },
      },
    },
    {
      from: 'home_box',
      frame: {
        t: 'join_done',
        ...PEOPLE.mara,
        role: 'owner',
        way: WAYS.maraBrowser,
        link: { way: WAYS.maraWhombat, key: KEYS.maraWhombat, jobs: ALL_JOBS },
      },
    },
  ],
  /** What Mara's browser asks her Whombat to carry the letters, and to open her link after `join_done`. */
  whombat: [
    {
      call: 'join.find',
      input: {},
      output: {
        waiting: [
          {
            box: HOME_BOX.handle,
            address: '10.100.20.40',
            since: '2026-12-09T10:00:00+01:00',
            claimed: false,
          },
        ],
      },
    },
    {
      call: 'tunnel.open',
      input: { to: 'letters', box: HOME_BOX.handle },
      output: { tunnel: TUNNEL, route: 'whombat' },
    },
    {
      call: 'boxes.add',
      input: { box: HOME_BOX.key, via: { route: 'home_network', handle: HOME_BOX.handle } },
      output: {
        state: 'linked',
        box: HOME_BOX.key,
        fingerprint: HOME_BOX.fingerprint,
        name: HOME_BOX.name,
        version: HOME_BOX.version,
        api: API,
        link: { state: 'connected', since: '2026-12-09T10:02:00+01:00' },
        you: { ...PEOPLE.mara, role: 'owner' },
        jobs: ALL_JOBS,
        since: '2026-12-09T10:02:00+01:00',
      },
    },
  ],
  /** Her browser's first app session with its new key, straight after `join_done`: no passkey needed. */
  session: [
    {
      from: 'home_box',
      frame: {
        t: 'app_ready',
        api: API,
        nonce: NONCE,
        homeBox: { kind: 'homebox', name: HOME_BOX.name, version: HOME_BOX.version },
      },
    },
    {
      from: 'app',
      frame: { t: 'app_hello', api: API, lang: 'en', app: { kind: 'browser', version: '3.270.0' } },
    },
    {
      from: 'home_box',
      frame: {
        t: 'app_welcome',
        api: API,
        you: { ...PEOPLE.mara, role: 'owner' },
        way: WAYS.maraBrowser,
        route: 'whombat',
      },
    },
    { from: 'app', frame: { t: 'call', id: 'call-00000001', call: 'me.passkey.begin', input: {} } },
    {
      from: 'home_box',
      frame: {
        t: 'result',
        id: 'call-00000001',
        result: { ok: true, output: CALL_EXAMPLES['me.passkey.begin'].output },
      },
    },
  ],
  /** Mara's Whombat opens her link once `boxes.add` names the Home box. */
  link: [
    { from: 'whombat', frame: LINK_EXAMPLES[0] },
    {
      from: 'home_box',
      frame: {
        t: 'welcome',
        api: API,
        homeBox: { version: HOME_BOX.version, mode: 'switching', name: HOME_BOX.name },
        link: { ...PEOPLE.mara, role: 'owner', way: WAYS.maraWhombat, jobs: ALL_JOBS },
      },
    },
  ],
} as const;

/**
 * Teo's browser joins the shared Home box through his Whombat at home and names it as his link, end to end: the letters
 * both ways, the wait, Mara's yes in her own sealed session, the Home box's `join_done`, his browser's first app
 * session, and the link that opens after it.
 */
export const JOIN_RUN = {
  homeBoxPeerId: HOME_BOX.key,
  joinerPeerId: KEYS.teoBrowser,
  letters: 'RTWKPA',
  pairId: 'wcLDxMXGx8jJysvMzc7P0A',
  joinerScalar: '55'.repeat(32),
  homeBoxScalar: '66'.repeat(32),
  joinerShare: 'gMuszGT_mpkqMAVjStStDPG6M0JTDS-zyUiD0gb7Ajw',
  homeBoxShare: 'vI-0MDWB_itkqDoO4WdGc2zE80XzyzoY3U6TZ-ASNz4',
  joinerConfirm: 'Z01r_R36qLl7eDRpDBPMg-0-Ao0IY7Sk9DXAGC6n7D0',
  homeBoxConfirm: '8FgsDrDw-_b4-PB-ZZZzd-ieDN7BRGOQu3VOgeFrf8E',
  /** Teo's browser asks his Whombat for a `letters` tunnel, then to open the link the join named. */
  whombat: [
    {
      call: 'tunnel.open',
      input: { to: 'letters', box: HOME_BOX.handle },
      output: { tunnel: TUNNEL, route: 'whombat' },
    },
    { call: 'boxes.add', input: CALL_EXAMPLES['boxes.add'].input, output: linkedForTeo },
  ],
  frames: [
    {
      from: 'home_box',
      frame: { t: 'pair_ready', api: API, pairId: 'wcLDxMXGx8jJysvMzc7P0A', claimed: true },
    },
    {
      from: 'joiner',
      frame: {
        t: 'join_start',
        api: API,
        suite: 'CPACE-RISTR255-SHA512',
        share: 'gMuszGT_mpkqMAVjStStDPG6M0JTDS-zyUiD0gb7Ajw',
        as: 'join',
        name: PEOPLE.teo.name,
        joiner: { kind: 'browser', device: 'Firefox on the laptop' },
        link: { key: KEYS.teoHomeWhombat, device: 'Home Whombat' },
      },
    },
    { from: 'home_box', frame: { t: 'join_share', share: 'vI-0MDWB_itkqDoO4WdGc2zE80XzyzoY3U6TZ-ASNz4' } },
    { from: 'joiner', frame: { t: 'join_confirm', confirm: 'Z01r_R36qLl7eDRpDBPMg-0-Ao0IY7Sk9DXAGC6n7D0' } },
    {
      from: 'home_box',
      frame: {
        t: 'join_proved',
        confirm: '8FgsDrDw-_b4-PB-ZZZzd-ieDN7BRGOQu3VOgeFrf8E',
        homeBox: { version: HOME_BOX.version, api: API, name: HOME_BOX.name },
      },
    },
    { from: 'home_box', frame: { t: 'join_waiting', join: JOIN_ID, until: '2026-12-10T19:41:00+01:00' } },
    {
      from: 'home_box',
      frame: {
        t: 'join_done',
        ...PEOPLE.teo,
        role: 'member',
        way: WAYS.teoBrowser,
        link: { way: WAYS.teoHomeWhombat, key: KEYS.teoHomeWhombat, jobs: [] },
      },
    },
  ],
  /** What Mara's app sees and says, in her own sealed session, between `join_waiting` and `join_done`. */
  owner: [
    { from: 'home_box', frame: { t: 'live', seq: 41, message: LIVE_EXAMPLES.join_waiting } },
    { from: 'app', frame: { t: 'call', id: 'call-00000042', call: 'joins', input: {} } },
    {
      from: 'home_box',
      frame: { t: 'result', id: 'call-00000042', result: { ok: true, output: CALL_EXAMPLES.joins.output } },
    },
    {
      from: 'app',
      frame: {
        t: 'call',
        id: 'call-00000043',
        call: 'joins.approve',
        input: CALL_EXAMPLES['joins.approve'].input,
      },
    },
    {
      from: 'home_box',
      frame: {
        t: 'result',
        id: 'call-00000043',
        result: { ok: true, output: CALL_EXAMPLES['joins.approve'].output },
      },
    },
  ],
  /** His browser's first app session with its new key. */
  session: [
    { from: 'home_box', frame: APP_EXAMPLES[0] },
    {
      from: 'app',
      frame: { t: 'app_hello', api: API, lang: 'en', app: { kind: 'browser', version: '3.270.0' } },
    },
    {
      from: 'home_box',
      frame: {
        t: 'app_welcome',
        api: API,
        you: { ...PEOPLE.teo, role: 'member' },
        way: WAYS.teoBrowser,
        route: 'whombat',
      },
    },
  ],
  /** Teo's Whombat opens the link once `boxes.add` names the Home box. */
  link: [
    { from: 'whombat', frame: LINK_EXAMPLES[0] },
    {
      from: 'home_box',
      frame: {
        t: 'welcome',
        api: API,
        homeBox: { version: HOME_BOX.version, mode: 'switching', name: HOME_BOX.name },
        link: { ...PEOPLE.teo, role: 'member', way: WAYS.teoHomeWhombat, jobs: [] },
      },
    },
  ],
} as const;

/** Every refusal of the letters channel. */
export const JOIN_REFUSALS = [
  { t: 'join_refused', reason: 'wrong_letters' },
  { t: 'join_refused', reason: 'too_many_tries', until: '2026-12-10T19:35:00+01:00' },
  { t: 'join_refused', reason: 'already_joined' },
  { t: 'join_refused', reason: 'not_approved' },
  { t: 'join_refused', reason: 'invite', problem: 'used' },
  { t: 'join_refused', reason: 'full', what: 'joins' },
  { t: 'join_refused', reason: 'wrong_recovery_code' },
  { t: 'pair_refused', reason: 'too_many_tries', until: '2026-12-10T19:35:00+01:00' },
  { t: 'pair_refused', reason: 'unsupported_version', api: API, whoMustUpdate: 'whombat' },
] as const;

/**
 * Teo's office Whombat comes in by Mara's invite, from anywhere: his browser, already his way in, names it as a new
 * link. And Mara gets the Home box back.
 */
export const OTHER_JOINS = [
  {
    t: 'join_invite',
    api: API,
    code: INVITE_CODE,
    joiner: { kind: 'browser', device: 'Firefox on the laptop' },
    link: { key: KEYS.teoOfficeWhombat, device: 'Office Whombat' },
  },
  { t: 'join_recover', recoveryCode: RECOVERY_CODE },
] as const;

/** Inputs every answering side must refuse with `invalid_input`. */
export const REFUSED = [
  {
    call: 'boxes.add',
    input: { box: HOME_BOX.key, via: { route: 'home_network' } },
    why: 'on the home network the Whombat needs the handle the app joined through',
  },
  {
    call: 'boxes.add',
    input: { box: HOME_BOX.handle, via: { route: 'own_link' } },
    why: 'a link names the key',
  },
  {
    call: 'tunnel.open',
    input: { to: 'letters', box: HOME_BOX.key },
    why: 'letters go to a Home box waiting on the network, by its handle',
  },
  { call: 'people.role', input: { person: PEOPLE.teo.person, role: 'owner' }, why: 'there is one owner' },
  { call: 'joins.approve', input: { join: JOIN_ID, role: 'owner' }, why: 'nobody joins as owner' },
  {
    call: 'people.jobs',
    input: { way: WAYS.teoHomeWhombat, jobs: ['screens', 'screens'] },
    why: 'each job once',
  },
  {
    call: 'people.jobs',
    input: { way: WAYS.teoHomeWhombat, jobs: ['shell'] },
    why: 'no job beyond the four',
  },
  {
    call: 'invites.make',
    input: { person: PEOPLE.teo.person, kind: 'app', days: 30 },
    why: 'two weeks at most',
  },
  {
    call: 'people.jobs',
    input: { way: WAYS.teoHomeWhombat, jobs: ['home_assistant'] },
    why: 'the Home box reads it',
  },
  {
    call: 'import.preview',
    input: { from: { kind: 'github', repo: 'example/home-assistant' } },
    why: 'Bring in reads the Home box’s own connection or a zip',
  },
  {
    call: 'import.preview',
    input: { from: { kind: 'zip', bytes: 268_435_457, sha256: 'a'.repeat(64) } },
    why: 'a zip is at most 256 MiB',
  },
  { call: 'tunnel.send', input: { tunnel: TUNNEL, seq: 0, data: '' }, why: 'a piece carries bytes' },
  {
    call: 'tunnel.send',
    input: { tunnel: TUNNEL, seq: 0, data: 'A'.repeat(43_696) },
    why: 'a piece is at most 32 KiB',
  },
  {
    call: 'tunnel.open',
    input: { to: 'home_box', box: HOME_BOX.handle },
    why: 'a linked Home box by its key',
  },
  { call: 'tunnel.open', input: { box: HOME_BOX.key }, why: 'a tunnel says where it goes' },
  ...RULE_REFUSED,
  ...MIGRATION_REFUSED,
  ...REMOTE_HELP_REFUSED,
  ...HEALTH_REFUSED,
  ...DEVICE_SETUP_REFUSED,
  ...VOICE_REFUSED,
  ...ALL_ENERGY_REFUSED,
  ...PEOPLE_2_8_REFUSED,
  ...CONNECTOR_REFUSED,
  ...DASHBOARD_REFUSED,
  ...MOVE_AI_REFUSED,
  ...RULE_CHECK_REFUSED,
  ...WORKSHOP_REFUSED,
  ...CONNECTOR_REPAIR_REFUSED,
  ...MOVE_IN_REFUSED,
  ...MIGRATION_LEDGER_REFUSED,
  ...CHANNEL_SETUP_REFUSED,
  ...GROUPS_REFUSED,
  ...ENTITY_COVERAGE_REFUSED,
  ...APP_SENSOR_REFUSED,
  ...OPERATION_REFUSED,
  ...GROUP_ACTIONS_REFUSED,
  ...RULES_HELPERS_REFUSED,
  ...INCIDENT_ALERTS_REFUSED,
  ...CAMERAS_REFUSED,
  ...CAMERA_LIVE_REFUSED,
  ...LIGHTING_REFUSED,
  ...WORKFLOWS_REFUSED,
  ...ALARM_REFUSED,
  ...MEDIA_REFUSED,
  ...FLOWS_REFUSED,
  ...EQUIPMENT_REVIEW_REFUSED,
  ...DASHBOARD_PLANNER_REFUSED,
  ...ONLINE_SIGN_IN_REFUSED,
  ...ASSISTANT_HOST_REFUSED,
  ...ASSISTANT_CHOICE_REFUSED,
  ...KNX_MAPPING_REFUSED,
  ...KNX_DEVICES_REFUSED,
  ...BUTTONS_REFUSED,
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];

/** 1.x's link `hello`, `ask` from a person and pairing start, which a 2.x side refuses. */
export const FROM_1X = {
  hello: LINK_1[0],
  personAsk: LINK_1[3],
} as const;

/**
 * The link files Teo's two Whombats keep: the one at home reaches the Home box on its network, the office one through
 * the Home box's own Link; and the one whose join still waits for Mara's yes.
 */
export const LINK_FILE_EXAMPLES = {
  teoHome: {
    v: 1,
    box: HOME_BOX.key,
    fingerprint: HOME_BOX.fingerprint,
    reach: { route: 'home_network', handle: HOME_BOX.handle, address: '10.100.20.40', port: 4791 },
    whombat: KEYS.teoHomeWhombat,
    principal: 'prn_teoaaaaaaaaaaaaaaaaaaa',
    link: { state: 'linked', name: HOME_BOX.name, you: { ...PEOPLE.teo, role: 'member' }, jobs: ['screens'] },
    version: HOME_BOX.version,
    api: API,
    since: '2026-12-10T19:40:00+01:00',
    seen: '2026-12-12T03:12:00+01:00',
  },
  teoOffice: {
    v: 1,
    box: HOME_BOX.key,
    fingerprint: HOME_BOX.fingerprint,
    reach: { route: 'own_link' },
    whombat: KEYS.teoOfficeWhombat,
    principal: 'prn_teoofficeaaaaaaaaaaaa',
    link: { state: 'linked', name: HOME_BOX.name, you: { ...PEOPLE.teo, role: 'member' }, jobs: [] },
    version: HOME_BOX.version,
    api: API,
    since: '2026-12-11T09:05:00+01:00',
    seen: null,
  },
  waiting: {
    v: 1,
    box: HOME_BOX.key,
    fingerprint: HOME_BOX.fingerprint,
    reach: { route: 'home_network', handle: HOME_BOX.handle, address: '10.100.20.40', port: 4791 },
    whombat: KEYS.teoOfficeWhombat,
    principal: 'prn_teoofficeaaaaaaaaaaaa',
    link: { state: 'waiting_approval', until: '2026-12-10T19:41:00+01:00' },
    version: null,
    api: null,
    since: '2026-12-10T19:31:00+01:00',
    seen: null,
  },
} as const;
