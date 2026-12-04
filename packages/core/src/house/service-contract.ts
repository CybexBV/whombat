/**
 * Wire contract between the Whombat server and the house service (`apps/house`) over its Unix socket
 * (`WHOMBAT_HOUSE_SOCKET`, `/run/whombat-house/api.sock`).
 *
 * Newline-delimited JSON (`\n`), versioned via `v` on every frame. The house service accepts both its
 * current protocol version and the previous version (`isAcceptedHouseServiceVersion`). Authentication
 * uses a service token sent in the first `hello` request; a fresh house store hashes and saves the
 * token on its first `hello` and verifies subsequent connections against that hash.
 */
import { z } from 'zod';
import { isTimeZone } from '../automations/schedule.js';
import { AutomationId } from '../domain/automation-common.js';
import { Timestamp } from '../domain/common.js';
import {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseClimateLimits,
  HouseSourceDownReason,
  HouseTempUnit,
} from '../domain/house.js';
import {
  HOUSE_SETUP_STEP_MAX_SECONDS,
  HouseDeviceRemoveOutcome,
  HouseIntegrationId,
  HouseIntegrationSharing,
  HouseNativeDeviceIdentifiers,
  HouseNativeFound,
  HouseNativeInstancePatch,
  HouseNibeRelaySetting,
  HouseNibeRelayStatus,
  HouseSetupAnswer,
  HouseSetupTurn,
  HouseTextKey,
} from '../domain/house-native.js';
import { HouseCapabilityId, HouseDeviceId, HouseId, HouseRoomId, PrincipalId } from '../ids.js';
import {
  HouseAppleHomeBridgeStatus,
  HouseAppleHomePicks,
  HouseAppleHomeSnapshot,
  HouseAppleHomeStateChange,
} from './apple-home.js';
import {
  HouseAlarmStatus,
  HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  HouseAutomationSpot,
  HouseDeadlineId,
  HouseHelperDefinition,
  HouseHelperId,
  HouseHelperOperation,
  HouseHelperState,
  HouseNoticeSeverity,
  HousePresenceState,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  HouseSequenceId,
} from './automations/model.js';

/** Current house-service socket protocol version. */
export const HOUSE_SERVICE_PROTOCOL_VERSION = 2;

/** Maximum line size accepted on an unauthenticated socket before `hello` succeeds (16 KiB). */
export const HOUSE_SERVICE_UNAUTH_MAX_LINE_BYTES = 16 * 1024;

/**
 * Maximum line size on an authenticated socket. Setup files cross in chunks (`setup.file`), so the largest lines are a
 * camera's still picture and a big device list.
 */
export const HOUSE_SERVICE_AUTH_MAX_LINE_BYTES = 16 * 1024 * 1024;

/** Largest raw piece of a setup file in one `setup.file` request (base64 makes the line a third larger). */
export const HOUSE_SERVICE_FILE_CHUNK_BYTES = 1024 * 1024;

/** Largest setup file the house service takes (a KNX project export, a register list). */
export const HOUSE_SERVICE_FILE_MAX_BYTES = 64 * 1024 * 1024;

/** How long the house service gives a door action (a lock, a gate, a garage door) before it is too late to start. */
export const HOUSE_SERVICE_DOOR_ACT_MS = 10_000;
/** How long the house service gives any other action before it is too late to start. */
export const HOUSE_SERVICE_ACT_MS = 20_000;
/** How long past an action's `notAfter` the server waits for the answer before it says "not confirmed". */
export const HOUSE_SERVICE_ACT_GRACE_MS = 2_000;

/** What the house service and its integrations get to remove an instance or a device (and unpair it). */
export const HOUSE_SERVICE_REMOVE_MS = 30_000;
/** How long the server waits for a removal: the house service's own budget and a margin. */
export const HOUSE_SERVER_REMOVE_WAIT_MS = 35_000;

/** How long the house service gives a setup's first turn. */
export const HOUSE_SETUP_BEGIN_MS = 30_000;
/** How long the server waits for a setup's first turn. */
export const HOUSE_SERVER_SETUP_BEGIN_WAIT_MS = HOUSE_SETUP_BEGIN_MS + 5_000;

/**
 * How long the house service gives one setup turn answering `step`: a step that says how long it waits (a button to
 * press, a pairing window, a form whose answer the service needs a while for, such as a Matter pairing) gets its own
 * `seconds`, at most `HOUSE_SETUP_STEP_MAX_SECONDS`, and a margin; everything else a minute.
 */
export function houseSetupTurnLimitMs(step: { kind: string; seconds?: number } | null | undefined): number {
  const waits = Math.min(HOUSE_SETUP_STEP_MAX_SECONDS, step?.seconds ?? 0);
  return Math.max(60_000, waits * 1000 + 20_000);
}

/** How long the server waits for a setup turn: the house service's own limit and a margin. */
export function houseServerSetupTurnWaitMs(
  step: { kind: string; seconds?: number } | null | undefined,
): number {
  return houseSetupTurnLimitMs(step) + 5_000;
}

/** An app's usual wait for a command the box took (the session client's default). */
export const HOUSE_CLIENT_MIN_TURN_WAIT_MS = 10 * 60_000;

/**
 * How long an app waits for the answer to the setup turn that answers `step` once the box took it: the house service's
 * own limit and a minute, so a long pairing window never outlasts the app's patience; never less than its usual wait.
 */
export function houseClientSetupTurnWaitMs(
  step: { kind: string; seconds?: number } | null | undefined,
): number {
  return Math.max(HOUSE_CLIENT_MIN_TURN_WAIT_MS, houseSetupTurnLimitMs(step) + 60_000);
}

/** Safe identifier format for house service instance and setup ids (URL/path safe). */
export const HouseServiceId = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
export type HouseServiceId = z.infer<typeof HouseServiceId>;

/** True when `version` is the current protocol version or its immediately previous version. */
export function isAcceptedHouseServiceVersion(
  version: number,
  current: number = HOUSE_SERVICE_PROTOCOL_VERSION,
): boolean {
  if (!Number.isInteger(version) || version < 1) return false;
  return version === current || (current > 1 && version === current - 1);
}

/** Stable, collision-free external capability id for a native device's capability. */
export function encodeNativeCapabilityId(deviceKey: string, capabilityKey: string): string {
  return `${encodeURIComponent(deviceKey)}/${encodeURIComponent(capabilityKey)}`;
}

/** Inverse of {@link encodeNativeCapabilityId}; returns null if malformed. */
export function decodeNativeCapabilityId(
  externalId: string,
): { deviceKey: string; capabilityKey: string } | null {
  const sep = externalId.indexOf('/');
  if (sep <= 0 || sep === externalId.length - 1 || externalId.indexOf('/', sep + 1) !== -1) {
    return null;
  }
  try {
    const deviceKey = decodeURIComponent(externalId.slice(0, sep));
    const capabilityKey = decodeURIComponent(externalId.slice(sep + 1));
    if (!deviceKey || !capabilityKey) return null;
    return { deviceKey, capabilityKey };
  } catch {
    return null;
  }
}

/** Stable external area id derived from an integration's suggested room name. */
export function nativeRoomAreaId(suggestedRoom: string): string | null {
  const normalized = suggestedRoom.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return null;
  return `native_room:${normalized.slice(0, 200)}`;
}

export const HOUSE_SERVICE_ERROR_CODES = [
  'unauthorized',
  'unsupported_version',
  'bad_request',
  'not_found',
  'already_exists',
  'already_set_up',
  'busy',
  'paused',
  'integration_not_found',
  'setup_not_found',
  'instance_not_found',
  'instance_disabled',
  'not_supported',
  'export_failed',
  'internal',
] as const;
export const HouseServiceErrorCode = z.enum(HOUSE_SERVICE_ERROR_CODES);
export type HouseServiceErrorCode = z.infer<typeof HouseServiceErrorCode>;

export const HouseServiceError = z.object({
  code: HouseServiceErrorCode,
  message: z.string().max(400),
});
export type HouseServiceError = z.infer<typeof HouseServiceError>;

export const HouseServiceNativeCapability = z.object({
  key: z.string().min(1).max(200),
  kind: HouseCapabilityKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  meta: HouseCapabilityMeta,
  /**
   * The `unique_id`s Home Assistant's own integration gives this capability's entity, when the integration can build
   * them: the proof that pairs one channel of a device with the right Home Assistant entity when it moves. Each
   * integration's shape is in docs/architecture/house.md (“The proof fields”).
   */
  haUniqueIds: z.array(z.string().min(1).max(255)).max(8).optional(),
  /**
   * The channel number in the device's own numbering (a Shelly's relay 0), as it ends Home Assistant's `unique_id`
   * for the entity. Never the number in an entity id or a name: Home Assistant counts those from 1.
   */
  channel: z.number().int().min(0).max(4096).optional(),
  /**
   * Numeric register/coil address in the device's own protocol table (such as a Nibe heat pump coil address `40004` or
   * `47370`), used to pair readings and settings against Home Assistant entities by exact address.
   */
  registerAddress: z.number().int().min(0).max(65535).optional(),
});
export type HouseServiceNativeCapability = z.infer<typeof HouseServiceNativeCapability>;

export const HouseServiceNativeDevice = z.object({
  key: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  manufacturer: z.string().max(120).nullable(),
  model: z.string().max(120).nullable(),
  suggestedRoom: z.string().max(120).nullable(),
  /** Optional hardware/protocol identifiers used for strict matching when moving from Home Assistant. */
  identifiers: HouseNativeDeviceIdentifiers.optional(),
  capabilities: z.array(HouseServiceNativeCapability),
});
export type HouseServiceNativeDevice = z.infer<typeof HouseServiceNativeDevice>;

export const HouseServiceIntegrationInfo = z.object({
  id: HouseIntegrationId,
  sharing: HouseIntegrationSharing,
  textKeys: z.array(HouseTextKey),
  canDiscover: z.boolean(),
  /** One instance per box; later setups add devices to the running instance. */
  single: z.boolean().optional(),
});
export type HouseServiceIntegrationInfo = z.infer<typeof HouseServiceIntegrationInfo>;

export const HouseServiceInstanceInfo = z.object({
  id: HouseServiceId,
  integration: HouseIntegrationId,
  title: z.string().min(1).max(120),
  uniqueKey: z.string().min(1).max(200),
  enabled: z.boolean(),
  answering: z.boolean(),
  downSince: Timestamp.nullable(),
  reason: HouseSourceDownReason.nullable().optional(),
  deviceCount: z.number().int().min(0),
  /** Optional protocol variant (`nibegw` vs `modbus` for Nibe). */
  protocol: z.string().min(1).max(40).nullable().optional(),
  /** Gateway IP/host for a single-target gateway instance (e.g. NibeGW). */
  gatewayHost: z.string().min(1).max(255).nullable().optional(),
  /** Read-only side-by-side relay target when active on a NibeGW instance. */
  relay: HouseNibeRelaySetting.nullable().optional(),
  /** Live runtime status of the NibeGW read-only relay (active, fault, or external controller detected). */
  relayStatus: HouseNibeRelayStatus.nullable().optional(),
});
export type HouseServiceInstanceInfo = z.infer<typeof HouseServiceInstanceInfo>;

export const HouseServiceDeviceWithStates = HouseServiceNativeDevice.extend({
  states: z.record(z.string().min(1).max(200), HouseCapabilityState),
});
export type HouseServiceDeviceWithStates = z.infer<typeof HouseServiceDeviceWithStates>;

export const HouseServiceInstanceDevices = z.object({
  instanceId: HouseServiceId,
  integration: HouseIntegrationId,
  title: z.string().min(1).max(120),
  enabled: z.boolean(),
  answering: z.boolean(),
  downSince: Timestamp.nullable(),
  reason: HouseSourceDownReason.nullable().optional(),
  devices: z.array(HouseServiceDeviceWithStates),
});
export type HouseServiceInstanceDevices = z.infer<typeof HouseServiceInstanceDevices>;

// ---------------------------------------------------------------------------------------------------------------
// Request parameter & result schemas
// ---------------------------------------------------------------------------------------------------------------

export const HouseServiceHelloParams = z.object({
  token: z.string().min(32).max(512),
  quarantined: z.boolean().default(false),
  /** Box's own LAN IPv4 address for integration callback URLs, when known by the server. */
  localAddress: z.string().trim().max(255).nullable().optional(),
  /** When true, holds new automation triggers until `automations.sync` delivers the newest revisions. */
  syncAutomations: z.boolean().optional(),
});
export const HouseServiceHelloResult = z.object({
  v: z.number().int().min(1),
  ready: z.boolean(),
  paused: z.boolean(),
  /** Since when a copy taken back from a backup file waits for its owner (ms); absent or null: not held. */
  heldSince: z.number().int().nonnegative().nullable().optional(),
  storeVersion: z.number().int().min(1),
  storeFloor: z.number().int().min(1),
  integrations: z.array(HouseServiceIntegrationInfo),
});
export type HouseServiceHelloResult = z.infer<typeof HouseServiceHelloResult>;

export const HouseServiceStatusParams = z.object({});
export const HouseServiceStatusResult = z.object({
  ready: z.boolean(),
  paused: z.boolean(),
  heldSince: z.number().int().nonnegative().nullable().optional(),
  storeVersion: z.number().int().min(1),
  storeFloor: z.number().int().min(1),
  integrations: z.array(HouseServiceIntegrationInfo),
  instances: z.array(HouseServiceInstanceInfo),
});
export type HouseServiceStatusResult = z.infer<typeof HouseServiceStatusResult>;

export const HouseServiceDiscoverParams = z.object({
  integration: HouseIntegrationId.optional(),
  timeoutMs: z.number().int().min(200).max(30_000).optional(),
});
export const HouseServiceDiscoverResult = z.object({
  found: z.array(HouseNativeFound),
});
export type HouseServiceDiscoverResult = z.infer<typeof HouseServiceDiscoverResult>;

export const HouseServiceSetupBeginParams = z.object({
  integration: HouseIntegrationId,
  found: HouseNativeFound.nullable(),
  host: z.string().trim().max(255).nullable(),
});
export const HouseServiceSetupContinueParams = z.object({
  setupId: HouseServiceId,
  answer: HouseSetupAnswer,
});
export const HouseServiceSetupCancelParams = z.object({
  setupId: HouseServiceId,
});
export const HouseServiceSetupCancelResult = z.object({
  cancelled: z.boolean(),
});
/**
 * One piece of a setup file, in order from offset 0. `size` is the whole file's and the same in every piece; the house
 * service keeps the pieces until `setup.fileDone`.
 */
export const HouseServiceSetupFileParams = z.object({
  setupId: HouseServiceId,
  size: z.number().int().min(1).max(HOUSE_SERVICE_FILE_MAX_BYTES),
  offset: z.number().int().min(0),
  bytesBase64: z
    .string()
    .min(1)
    .max(Math.ceil(HOUSE_SERVICE_FILE_CHUNK_BYTES / 3) * 4),
});
export const HouseServiceSetupFileResult = z.object({
  received: z.number().int().min(0),
});
/** The setup file is whole: its name and sha256, answering the setup's file step. */
export const HouseServiceSetupFileDoneParams = z.object({
  setupId: HouseServiceId,
  name: z.string().min(1).max(255),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export const HouseServiceInstanceIdParams = z.object({
  instanceId: HouseServiceId,
});
export const HouseServiceInstanceRemoveResult = z.object({
  removed: z.boolean(),
});
export const HouseServiceDeviceRemoveParams = z.object({
  instanceId: HouseServiceId,
  deviceKey: z.string().min(1).max(200),
});
export const HouseServiceDeviceRemoveResult = z.object({
  removed: z.boolean(),
  outcome: HouseDeviceRemoveOutcome,
  detail: z.string().max(300).nullable(),
});
export type HouseServiceDeviceRemoveResult = z.infer<typeof HouseServiceDeviceRemoveResult>;
export const HouseServiceInstanceToggleResult = z.object({
  instance: HouseServiceInstanceInfo,
});
export const HouseServiceInstanceConfigureParams = z.object({
  instanceId: HouseServiceId,
  patch: HouseNativeInstancePatch,
});
export type HouseServiceInstanceConfigureParams = z.infer<typeof HouseServiceInstanceConfigureParams>;
export const HouseServiceInstanceConfigureResult = z.object({
  instance: HouseServiceInstanceInfo,
});
export type HouseServiceInstanceConfigureResult = z.infer<typeof HouseServiceInstanceConfigureResult>;

export const HouseServiceDevicesParams = z.object({
  instanceId: HouseServiceId.optional(),
});
export const HouseServiceDevicesResult = z.object({
  instances: z.array(HouseServiceInstanceDevices),
});
export type HouseServiceDevicesResult = z.infer<typeof HouseServiceDevicesResult>;

/** A watering valve's or siren's switch-off time, as either engine keeps it. */
export const HouseServiceDeadline = z.object({
  id: HouseDeadlineId,
  kind: z.enum(['watering', 'siren']),
  deviceId: z.string().min(1).max(80),
  capabilityId: z.string().min(1).max(80),
  automationId: z.string().max(80).nullable(),
  runId: z.string().max(80).nullable(),
  startedAt: z.number().int().nonnegative(),
  deadlineAt: z.number().int().nonnegative(),
  shutoffCommand: HouseActionCommand,
});
export type HouseServiceDeadline = z.infer<typeof HouseServiceDeadline>;

export const HouseServiceActParams = z.object({
  instanceId: HouseServiceId,
  deviceKey: z.string().min(1).max(200),
  capabilityKey: z.string().min(1).max(200),
  kind: HouseCapabilityKind,
  action: HouseActionCommand,
  /**
   * Milliseconds since the epoch on the box's clock (the server's and the house service's are the same): the action
   * starts only before it; later the answer is `not_reached` and nothing is sent.
   */
  notAfter: z.number().int().positive(),
  /**
   * The switch-off time of a valve or siren the server's engine turns on here: the house service keeps it and switches
   * the device off itself when the server is down by then.
   */
  deadline: HouseServiceDeadline.optional(),
});
export const HouseServiceActResult = z.object({
  outcome: HouseActionOutcome,
  errorCode: HouseActionErrorCode.nullable(),
  detail: z.string().max(300).nullable(),
});
export type HouseServiceActResult = z.infer<typeof HouseServiceActResult>;

export const HouseServiceStillParams = z.object({
  instanceId: HouseServiceId,
  deviceKey: z.string().min(1).max(200),
  capabilityKey: z.string().min(1).max(200),
});
export const HouseServiceStillResult = z.object({
  still: z
    .object({
      contentType: z.string().min(1).max(80),
      bytesBase64: z.string(),
    })
    .nullable(),
});
export type HouseServiceStillResult = z.infer<typeof HouseServiceStillResult>;

export const HouseServiceExportParams = z.object({
  checkpointId: z.string().min(1).max(128).nullable().optional(),
});
export const HouseServiceExportResult = z.object({
  path: z.string().min(1),
  dir: z.string().regex(/^[0-9a-f]{16}$/),
  storeVersion: z.number().int().min(1),
  storeFloor: z.number().int().min(1),
  writtenAt: Timestamp,
  exportedAt: Timestamp,
  checkpointId: z.string().min(1).max(128).nullable(),
  dbSha256: z.string().regex(/^[0-9a-f]{64}$/),
  keySha256: z.string().regex(/^[0-9a-f]{64}$/),
  dataSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .optional(),
});
export type HouseServiceExportResult = z.infer<typeof HouseServiceExportResult>;

export const HouseServiceQuarantineParams = z.object({
  paused: z.boolean(),
});
export const HouseServiceQuarantineResult = z.object({
  paused: z.boolean(),
});
export type HouseServiceQuarantineResult = z.infer<typeof HouseServiceQuarantineResult>;

// ---------------------------------------------------------------------------------------------------------------
// The house service's copy for a backup file: its instances with their config and keys opened (the file is
// encrypted; the house service that takes it back seals them again under its own key), the service's own sealed
// parts (the Apple Home bridge's pairing) and the instances' data folders as a ustar of regular files, read and
// written in pieces.
// ---------------------------------------------------------------------------------------------------------------

/** The copy's format id. */
export const HOUSE_SERVICE_COPY_FORMAT = 'whombat.house-service-copy/1';
/** Largest data folders a copy carries (bytes of their ustar). */
export const HOUSE_SERVICE_COPY_DATA_MAX_BYTES = 1024 * 1024 * 1024;
/** Most raw bytes in one `copy.read` or `copy.write` piece. */
export const HOUSE_SERVICE_COPY_PIECE_BYTES = 1024 * 1024;

export const HouseServiceCopyKey = z.object({
  key: z.string().min(1).max(512),
  value: z.string().max(8 * 1024 * 1024),
});
export type HouseServiceCopyKey = z.infer<typeof HouseServiceCopyKey>;

export const HouseServiceCopyInstance = z.object({
  id: HouseServiceId,
  integration: HouseIntegrationId,
  configVersion: z.number().int().min(0),
  title: z.string().min(1).max(200),
  uniqueKey: z.string().min(1).max(200),
  enabled: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  config: z.unknown(),
  keys: z.array(HouseServiceCopyKey).max(100_000).default([]),
  /** The devices it last reported, so the house keeps them while the restored service waits to start. */
  devices: z.array(HouseServiceNativeDevice).max(5_000).default([]),
});
export type HouseServiceCopyInstance = z.infer<typeof HouseServiceCopyInstance>;

export const HouseServiceCopyServiceKey = HouseServiceCopyKey.extend({
  scope: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
});
export type HouseServiceCopyServiceKey = z.infer<typeof HouseServiceCopyServiceKey>;

export const HouseServiceCopy = z.object({
  format: z.literal(HOUSE_SERVICE_COPY_FORMAT),
  storeVersion: z.number().int().min(1),
  madeAt: Timestamp,
  instances: z.array(HouseServiceCopyInstance).max(500),
  service: z.array(HouseServiceCopyServiceKey).max(10_000).default([]),
});
export type HouseServiceCopy = z.infer<typeof HouseServiceCopy>;

/** The data folders' ustar: its size and sha256 (null: no instance keeps files). */
export const HouseServiceCopyData = z
  .object({
    size: z.number().int().min(1).max(HOUSE_SERVICE_COPY_DATA_MAX_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .nullable();
export type HouseServiceCopyData = z.infer<typeof HouseServiceCopyData>;

export const HouseServiceCopyExportParams = z.object({});
export const HouseServiceCopyExportResult = z.object({
  copyId: HouseServiceId,
  copy: HouseServiceCopy,
  data: HouseServiceCopyData,
});
export type HouseServiceCopyExportResult = z.infer<typeof HouseServiceCopyExportResult>;

export const HouseServiceCopyReadParams = z.object({
  copyId: HouseServiceId,
  offset: z.number().int().min(0),
});
export const HouseServiceCopyReadResult = z.object({
  /** Base64 of at most `HOUSE_SERVICE_COPY_PIECE_BYTES` raw bytes. */
  data: z.string().max(((HOUSE_SERVICE_COPY_PIECE_BYTES + 2) / 3) * 4 + 4),
  /** The last piece: the house service has removed its copy. */
  end: z.boolean(),
});
export type HouseServiceCopyReadResult = z.infer<typeof HouseServiceCopyReadResult>;

export const HouseServiceCopyWriteParams = z.object({
  copyId: HouseServiceId,
  offset: z.number().int().min(0),
  data: z
    .string()
    .min(1)
    .max(((HOUSE_SERVICE_COPY_PIECE_BYTES + 2) / 3) * 4 + 4),
});
export const HouseServiceCopyWriteResult = z.object({ received: z.number().int().min(0) });
export type HouseServiceCopyWriteResult = z.infer<typeof HouseServiceCopyWriteResult>;

export const HouseServiceCopyImportParams = z.object({
  /** The id the data folders were written under (`copy.write`); unused when `data` is null. */
  copyId: HouseServiceId,
  copy: HouseServiceCopy,
  data: HouseServiceCopyData,
});

/**
 * What became of each instance of a copy: `added` (sealed under this service's key, waiting with the service held),
 * `here` (this service has it already and keeps its own), `taken` (another instance here has the same device) or
 * `unknown` (this service has no such integration).
 */
export const HouseServiceCopyOutcome = z.enum(['added', 'here', 'taken', 'unknown']);
export type HouseServiceCopyOutcome = z.infer<typeof HouseServiceCopyOutcome>;

export const HouseServiceCopyImportResult = z.object({
  instances: z.array(z.object({ id: HouseServiceId, outcome: HouseServiceCopyOutcome })),
  /** The service's own parts taken back (scopes this service didn't have yet). */
  serviceScopes: z.array(z.string()),
  heldSince: z.number().int().nonnegative().nullable(),
});
export type HouseServiceCopyImportResult = z.infer<typeof HouseServiceCopyImportResult>;

export const HouseServiceCopyReleaseParams = z.object({});
export const HouseServiceCopyReleaseResult = z.object({ paused: z.boolean() });
export type HouseServiceCopyReleaseResult = z.infer<typeof HouseServiceCopyReleaseResult>;

export const HouseServiceNetworkParams = z.object({
  localAddress: z.string().trim().max(255).nullable(),
});
export const HouseServiceNetworkResult = z.object({
  localAddress: z.string().nullable(),
});
export type HouseServiceNetworkResult = z.infer<typeof HouseServiceNetworkResult>;

// ---------------------------------------------------------------------------------------------------------------
// Apple Home bridge: the server tells the house service what to show; the bridge's writes come back as pushes that
// the server answers with `homekit.answer`, so every write from Apple Home runs through the server's own action path.
// ---------------------------------------------------------------------------------------------------------------

/** Id of one write from Apple Home waiting for the server's answer. */
export const HouseAppleHomeRequestId = HouseServiceId;

/**
 * Turns the bridge on or off for one house and hands it the owner's picks and, when known, the picked devices. Sent
 * on every hello and whenever the owner changes Apple Home.
 */
export const HouseServiceHomeKitConfigureParams = z.object({
  enabled: z.boolean(),
  houseId: HouseId.nullable(),
  picks: HouseAppleHomePicks,
  snapshot: HouseAppleHomeSnapshot.nullable(),
});
export const HouseServiceHomeKitStatusResult = HouseAppleHomeBridgeStatus;

/** Most changed states one `homekit.update` carries; the server sends the whole house instead of more. */
export const HOUSE_SERVICE_HOMEKIT_STATES_MAX = 4000;

/** A newer house for the bridge (devices, rooms, names), or only changed capability states. */
export const HouseServiceHomeKitUpdateParams = z.object({
  houseId: HouseId,
  snapshot: HouseAppleHomeSnapshot.optional(),
  states: z.array(HouseAppleHomeStateChange).max(HOUSE_SERVICE_HOMEKIT_STATES_MAX).optional(),
});
export const HouseServiceHomeKitUpdateResult = z.object({ accepted: z.boolean() });

/** The bridge's status; `withPairing` adds the setup code and QR payload (the owner's read only). */
export const HouseServiceHomeKitStatusParams = z.object({ withPairing: z.boolean().default(false) });

/** Removes one paired Apple device, or every one when `controllerId` is left out; the setup code stays. */
export const HouseServiceHomeKitUnpairParams = z.object({
  controllerId: z.string().min(1).max(64).optional(),
});

/** Forgets every pairing and makes a new bridge with a new setup code. */
export const HouseServiceHomeKitResetParams = z.object({});

/** The server's answer to one `homekit_act` push. */
export const HouseServiceHomeKitAnswerParams = z.object({
  requestId: HouseAppleHomeRequestId,
  outcome: HouseActionOutcome,
  errorCode: HouseActionErrorCode.nullable(),
  detail: z.string().max(300).nullable(),
});
export const HouseServiceHomeKitAnswerResult = z.object({ delivered: z.boolean() });

// ---------------------------------------------------------------------------------------------------------------
// House automations sync & runtime schemas (protocol v2)
// ---------------------------------------------------------------------------------------------------------------

export const HouseServiceCapabilityMapping = z.object({
  instanceId: HouseServiceId,
  deviceKey: z.string().min(1).max(200),
  capabilityKey: z.string().min(1).max(200),
  info: HouseAutomationCapabilityInfo,
});
export type HouseServiceCapabilityMapping = z.infer<typeof HouseServiceCapabilityMapping>;

export const HouseServiceHelperEntry = z.object({
  definition: HouseHelperDefinition,
  state: HouseHelperState,
});
export type HouseServiceHelperEntry = z.infer<typeof HouseServiceHelperEntry>;

export const HouseServiceAutomationRunStepTarget = z.object({
  deviceId: z.string().min(1).max(120),
  capabilityId: z.string().min(1).max(120),
  commandKind: z.string().min(1).max(40).optional(),
  brightness: z.number().min(0).max(100).optional(),
});
export type HouseServiceAutomationRunStepTarget = z.infer<typeof HouseServiceAutomationRunStepTarget>;

export const HouseServiceAutomationRunStepRecord = z.object({
  stepIndex: z.number().int().nonnegative(),
  actionKind: z.string().min(1).max(40),
  outcome: z.enum(['succeeded', 'failed', 'refused', 'uncertain', 'skipped']),
  refusalCode: z.string().max(64).nullable().optional(),
  /** Why a step that was sent didn't work, as the device (or Whombat's own alarm) said. */
  errorCode: z.string().max(64).nullable().optional(),
  /** Device and control a capability step acted on. */
  deviceId: z.string().min(1).max(120).optional(),
  capabilityId: z.string().min(1).max(120).optional(),
  commandKind: z.string().min(1).max(40).optional(),
  brightness: z.number().min(0).max(100).optional(),
  /** Scene a scene step ran, and the device controls it actually executed. */
  sceneId: z.string().min(1).max(120).optional(),
  targets: z.array(HouseServiceAutomationRunStepTarget).max(200).optional(),
  at: z.number().int().nonnegative(),
});
export type HouseServiceAutomationRunStepRecord = z.infer<typeof HouseServiceAutomationRunStepRecord>;

export const HouseServiceAutomationRunRecord = z.object({
  runId: z.string().min(1).max(80),
  automationId: AutomationId.nullable(),
  sequenceId: HouseSequenceId.nullable(),
  revision: z.number().int().min(1),
  triggerKind: z.string().min(1).max(40),
  status: z.enum(['running', 'succeeded', 'failed', 'stopped']),
  stopReason: z.string().max(64).nullable().optional(),
  refusalCode: z.string().max(64).nullable().optional(),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().nullable(),
  steps: z.array(HouseServiceAutomationRunStepRecord).max(100),
});
export type HouseServiceAutomationRunRecord = z.infer<typeof HouseServiceAutomationRunRecord>;

export const HouseServiceAutomationNoticeRecord = z.object({
  ownerKey: z.string().min(1).max(120),
  automationId: AutomationId.nullable(),
  sequenceId: HouseSequenceId.nullable(),
  runId: z.string().min(1).max(80),
  occurredAt: z.number().int().nonnegative(),
  title: z.string().max(120).optional(),
  message: z.string().min(1).max(500),
  roomId: HouseRoomId.nullable().optional(),
  severity: HouseNoticeSeverity,
  delayed: z.boolean().default(false),
});
export type HouseServiceAutomationNoticeRecord = z.infer<typeof HouseServiceAutomationNoticeRecord>;

export const HouseServiceAutomationsSyncParams = z.object({
  automations: z.array(HouseAutomationEntry),
  removedIds: z.array(AutomationId).default([]),
  sequences: z.array(HouseSequenceDefinition).default([]),
  scenes: z.array(HouseSceneDefinition).default([]),
  capabilities: z.array(HouseServiceCapabilityMapping).default([]),
  helpers: z.array(HouseServiceHelperEntry).default([]),
  spot: HouseAutomationSpot.nullable().optional(),
  timeZone: z
    .string()
    .min(1)
    .max(64)
    .refine((tz) => isTimeZone(tz), { message: 'Unknown IANA time zone' })
    .optional(),
  presence: z.record(z.string().min(1).max(80), HousePresenceState).optional(),
  /** When the server last changed `presence`: an older one never replaces a newer `automations.presence`. */
  presenceVersion: z.number().int().nonnegative().optional(),
  climateLimits: HouseClimateLimits.nullable().optional(),
  tempUnit: HouseTempUnit.optional(),
  alarmStatus: HouseAlarmStatus.optional(),
  /** The server engine's switch-off times still kept: one the house service took over and that isn't here is gone. */
  serverDeadlineIds: z.array(HouseDeadlineId).max(500).optional(),
});
export type HouseServiceAutomationsSyncParams = z.infer<typeof HouseServiceAutomationsSyncParams>;

export const HouseServiceAutomationsSyncResult = z.object({
  ackRevisions: z.record(z.string(), z.number().int().min(1)),
  stoppedIds: z.array(AutomationId),
  helpers: z.record(z.string(), HouseHelperState),
  /** Finished runs not yet recorded, oldest first, at most a page: `automations.ackRuns` with `page` gives the next. */
  unsyncedRuns: z.array(HouseServiceAutomationRunRecord),
  pendingNotices: z.array(HouseServiceAutomationNoticeRecord),
});
export type HouseServiceAutomationsSyncResult = z.infer<typeof HouseServiceAutomationsSyncResult>;

export const HouseServiceAutomationsUpsertParams = z.object({
  entry: HouseAutomationEntry,
  capabilities: z.array(HouseServiceCapabilityMapping).optional(),
});
export type HouseServiceAutomationsUpsertParams = z.infer<typeof HouseServiceAutomationsUpsertParams>;

export const HouseServiceAutomationsUpsertResult = z.object({
  automationId: AutomationId,
  revision: z.number().int().min(1),
  stopped: z.boolean(),
});
export type HouseServiceAutomationsUpsertResult = z.infer<typeof HouseServiceAutomationsUpsertResult>;

export const HouseServiceAutomationsRemoveParams = z.object({
  automationId: AutomationId,
  revision: z.number().int().min(1).optional(),
});
export type HouseServiceAutomationsRemoveParams = z.infer<typeof HouseServiceAutomationsRemoveParams>;

export const HouseServiceAutomationsRemoveResult = z.object({
  automationId: AutomationId,
  removed: z.boolean(),
  stopped: z.boolean(),
});
export type HouseServiceAutomationsRemoveResult = z.infer<typeof HouseServiceAutomationsRemoveResult>;

export const HouseServiceAutomationsPresenceParams = z.object({
  personId: PrincipalId.optional(),
  state: HousePresenceState.optional(),
  all: z.record(z.string().min(1).max(80), HousePresenceState).optional(),
  /** When the server changed it (as `presenceVersion` on sync). */
  version: z.number().int().nonnegative().optional(),
});
export type HouseServiceAutomationsPresenceParams = z.infer<typeof HouseServiceAutomationsPresenceParams>;

export const HouseServiceAutomationsPresenceResult = z.object({
  applied: z.boolean(),
});
export type HouseServiceAutomationsPresenceResult = z.infer<typeof HouseServiceAutomationsPresenceResult>;

export const HouseServiceAutomationsSpotParams = z.object({
  spot: HouseAutomationSpot.nullable(),
  timeZone: z
    .string()
    .min(1)
    .max(64)
    .refine((tz) => isTimeZone(tz), { message: 'Unknown IANA time zone' })
    .optional(),
});
export type HouseServiceAutomationsSpotParams = z.infer<typeof HouseServiceAutomationsSpotParams>;

export const HouseServiceAutomationsSpotResult = z.object({
  applied: z.boolean(),
});
export type HouseServiceAutomationsSpotResult = z.infer<typeof HouseServiceAutomationsSpotResult>;

export const HouseServiceAutomationsHelperParams = z.object({
  helperId: HouseHelperId,
  definition: HouseHelperDefinition.optional(),
  state: HouseHelperState.optional(),
  changedAt: z.number().int().nonnegative().optional(),
  operation: HouseHelperOperation.optional(),
  remove: z.boolean().optional(),
});
export type HouseServiceAutomationsHelperParams = z.infer<typeof HouseServiceAutomationsHelperParams>;

export const HouseServiceAutomationsHelperResult = z.object({
  applied: z.boolean(),
  state: HouseHelperState.nullable(),
});
export type HouseServiceAutomationsHelperResult = z.infer<typeof HouseServiceAutomationsHelperResult>;

export const HouseServiceAutomationsRunNowParams = z.object({
  automationId: AutomationId,
});
export type HouseServiceAutomationsRunNowParams = z.infer<typeof HouseServiceAutomationsRunNowParams>;

export const HouseServiceAutomationsRunNowResult = z.object({
  started: z.boolean(),
});
export type HouseServiceAutomationsRunNowResult = z.infer<typeof HouseServiceAutomationsRunNowResult>;

export const HouseServiceAutomationsAckRunsParams = z.object({
  runIds: z.array(z.string().min(1).max(80)).max(200),
  /** Also answer with the next page of finished runs not yet recorded (catching up after an outage). */
  page: z.boolean().optional(),
});
export type HouseServiceAutomationsAckRunsParams = z.infer<typeof HouseServiceAutomationsAckRunsParams>;
export const HouseServiceAutomationsAckResult = z.object({
  acked: z.number().int().min(0),
});
export type HouseServiceAutomationsAckResult = z.infer<typeof HouseServiceAutomationsAckResult>;
export const HouseServiceAutomationsAckRunsResult = HouseServiceAutomationsAckResult.extend({
  next: z.array(HouseServiceAutomationRunRecord).optional(),
});
export type HouseServiceAutomationsAckRunsResult = z.infer<typeof HouseServiceAutomationsAckRunsResult>;

/** The server engine cleared a switch-off time it handed over with an action: the house service drops it too. */
export const HouseServiceAutomationsDropDeadlineParams = z.object({
  deadlineId: HouseDeadlineId,
});
export type HouseServiceAutomationsDropDeadlineParams = z.infer<
  typeof HouseServiceAutomationsDropDeadlineParams
>;
export const HouseServiceAutomationsDropDeadlineResult = z.object({
  dropped: z.boolean(),
});
export type HouseServiceAutomationsDropDeadlineResult = z.infer<
  typeof HouseServiceAutomationsDropDeadlineResult
>;

/** The server recorded these valve and siren alerts (`automation_deadline_failed`): settled ones can go. */
export const HouseServiceAutomationsAckDeadlinesParams = z.object({
  deadlineIds: z.array(HouseDeadlineId).max(200),
});
export type HouseServiceAutomationsAckDeadlinesParams = z.infer<
  typeof HouseServiceAutomationsAckDeadlinesParams
>;

export const HouseServiceAutomationsAckNoticesParams = z.object({
  ownerKeys: z.array(z.string().min(1).max(120)).max(200),
});
export type HouseServiceAutomationsAckNoticesParams = z.infer<typeof HouseServiceAutomationsAckNoticesParams>;

// ---------------------------------------------------------------------------------------------------------------
// Wire frames: Requests, Responses, and Pushes
// ---------------------------------------------------------------------------------------------------------------

const reqBase = {
  kind: z.literal('req'),
  id: z.string().min(1).max(64),
  v: z.number().int().min(1),
};

export const HouseServiceRequest = z.discriminatedUnion('method', [
  z.object({ ...reqBase, method: z.literal('hello'), params: HouseServiceHelloParams }),
  z.object({ ...reqBase, method: z.literal('status'), params: HouseServiceStatusParams }),
  z.object({ ...reqBase, method: z.literal('discover'), params: HouseServiceDiscoverParams }),
  z.object({ ...reqBase, method: z.literal('setup.begin'), params: HouseServiceSetupBeginParams }),
  z.object({ ...reqBase, method: z.literal('setup.continue'), params: HouseServiceSetupContinueParams }),
  z.object({ ...reqBase, method: z.literal('setup.cancel'), params: HouseServiceSetupCancelParams }),
  z.object({ ...reqBase, method: z.literal('setup.file'), params: HouseServiceSetupFileParams }),
  z.object({ ...reqBase, method: z.literal('setup.fileDone'), params: HouseServiceSetupFileDoneParams }),
  z.object({ ...reqBase, method: z.literal('instance.remove'), params: HouseServiceInstanceIdParams }),
  z.object({ ...reqBase, method: z.literal('device.remove'), params: HouseServiceDeviceRemoveParams }),
  z.object({ ...reqBase, method: z.literal('instance.enable'), params: HouseServiceInstanceIdParams }),
  z.object({ ...reqBase, method: z.literal('instance.disable'), params: HouseServiceInstanceIdParams }),
  z.object({
    ...reqBase,
    method: z.literal('instance.configure'),
    params: HouseServiceInstanceConfigureParams,
  }),
  z.object({ ...reqBase, method: z.literal('devices'), params: HouseServiceDevicesParams }),
  z.object({ ...reqBase, method: z.literal('act'), params: HouseServiceActParams }),
  z.object({ ...reqBase, method: z.literal('still'), params: HouseServiceStillParams }),
  z.object({ ...reqBase, method: z.literal('export'), params: HouseServiceExportParams }),
  z.object({ ...reqBase, method: z.literal('quarantine'), params: HouseServiceQuarantineParams }),
  z.object({ ...reqBase, method: z.literal('network'), params: HouseServiceNetworkParams }),
  z.object({ ...reqBase, method: z.literal('copy.export'), params: HouseServiceCopyExportParams }),
  z.object({ ...reqBase, method: z.literal('copy.read'), params: HouseServiceCopyReadParams }),
  z.object({ ...reqBase, method: z.literal('copy.write'), params: HouseServiceCopyWriteParams }),
  z.object({ ...reqBase, method: z.literal('copy.import'), params: HouseServiceCopyImportParams }),
  z.object({ ...reqBase, method: z.literal('copy.release'), params: HouseServiceCopyReleaseParams }),
  z.object({
    ...reqBase,
    method: z.literal('homekit.configure'),
    params: HouseServiceHomeKitConfigureParams,
  }),
  z.object({ ...reqBase, method: z.literal('homekit.update'), params: HouseServiceHomeKitUpdateParams }),
  z.object({ ...reqBase, method: z.literal('homekit.status'), params: HouseServiceHomeKitStatusParams }),
  z.object({ ...reqBase, method: z.literal('homekit.unpair'), params: HouseServiceHomeKitUnpairParams }),
  z.object({ ...reqBase, method: z.literal('homekit.reset'), params: HouseServiceHomeKitResetParams }),
  z.object({ ...reqBase, method: z.literal('homekit.answer'), params: HouseServiceHomeKitAnswerParams }),
  z.object({ ...reqBase, method: z.literal('automations.sync'), params: HouseServiceAutomationsSyncParams }),
  z.object({
    ...reqBase,
    method: z.literal('automations.upsert'),
    params: HouseServiceAutomationsUpsertParams,
  }),
  z.object({
    ...reqBase,
    method: z.literal('automations.remove'),
    params: HouseServiceAutomationsRemoveParams,
  }),
  z.object({
    ...reqBase,
    method: z.literal('automations.presence'),
    params: HouseServiceAutomationsPresenceParams,
  }),
  z.object({ ...reqBase, method: z.literal('automations.spot'), params: HouseServiceAutomationsSpotParams }),
  z.object({
    ...reqBase,
    method: z.literal('automations.helper'),
    params: HouseServiceAutomationsHelperParams,
  }),
  z.object({
    ...reqBase,
    method: z.literal('automations.runNow'),
    params: HouseServiceAutomationsRunNowParams,
  }),
  z.object({
    ...reqBase,
    method: z.literal('automations.ackRuns'),
    params: HouseServiceAutomationsAckRunsParams,
  }),
  z.object({
    ...reqBase,
    method: z.literal('automations.ackNotices'),
    params: HouseServiceAutomationsAckNoticesParams,
  }),
  z.object({
    ...reqBase,
    method: z.literal('automations.dropDeadline'),
    params: HouseServiceAutomationsDropDeadlineParams,
  }),
  z.object({
    ...reqBase,
    method: z.literal('automations.ackDeadlines'),
    params: HouseServiceAutomationsAckDeadlinesParams,
  }),
]);
export type HouseServiceRequest = z.infer<typeof HouseServiceRequest>;
export type HouseServiceMethod = HouseServiceRequest['method'];

export const HouseServiceResponse = z.discriminatedUnion('ok', [
  z.object({
    kind: z.literal('res'),
    id: z.string().min(1).max(64),
    v: z.number().int().min(1),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    kind: z.literal('res'),
    id: z.string().min(1).max(64),
    v: z.number().int().min(1),
    ok: z.literal(false),
    error: HouseServiceError,
  }),
]);
export type HouseServiceResponse = z.infer<typeof HouseServiceResponse>;

const pushBase = {
  kind: z.literal('push'),
  v: z.number().int().min(1),
};

export const HouseServicePush = z.discriminatedUnion('event', [
  z.object({
    ...pushBase,
    event: z.literal('devices_changed'),
    instanceId: HouseServiceId,
    devices: z.array(HouseServiceNativeDevice),
  }),
  z.object({
    ...pushBase,
    event: z.literal('state_changed'),
    instanceId: HouseServiceId,
    deviceKey: z.string().min(1).max(200),
    capabilityKey: z.string().min(1).max(200),
    state: HouseCapabilityState,
  }),
  z.object({
    ...pushBase,
    event: z.literal('health_changed'),
    instanceId: HouseServiceId,
    answering: z.boolean(),
    downSince: Timestamp.nullable(),
    reason: HouseSourceDownReason.nullable().optional(),
  }),
  z.object({
    ...pushBase,
    event: z.literal('event'),
    instanceId: HouseServiceId,
    deviceKey: z.string().min(1).max(200),
    capabilityKey: z.string().min(1).max(200),
    deviceEvent: z.object({
      kind: z.string().min(1).max(80),
      at: z.number().int(),
    }),
  }),
  z.object({
    ...pushBase,
    event: z.literal('homekit_act'),
    requestId: HouseAppleHomeRequestId,
    houseId: HouseId,
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    action: HouseActionCommand,
    /** Past this moment the write is too late to send to the device. */
    notAfter: Timestamp,
  }),
  z.object({
    ...pushBase,
    event: z.literal('homekit_status'),
    status: HouseAppleHomeBridgeStatus,
  }),
  z.object({
    ...pushBase,
    event: z.literal('automation_run'),
    run: HouseServiceAutomationRunRecord,
  }),
  z.object({
    ...pushBase,
    event: z.literal('automation_notice'),
    notice: HouseServiceAutomationNoticeRecord,
  }),
  z.object({
    ...pushBase,
    event: z.literal('automation_helper'),
    helperId: HouseHelperId,
    state: HouseHelperState,
    changedAt: z.number().int().nonnegative(),
  }),
  z.object({
    ...pushBase,
    event: z.literal('automation_deadline_failed'),
    deadlineId: HouseDeadlineId,
    kindOfDeadline: z.enum(['watering', 'siren']),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    automationId: AutomationId.nullable(),
    at: z.number().int().nonnegative(),
    /** It is off after all (a later try worked). */
    resolved: z.boolean().optional(),
  }),
]);
export type HouseServicePush = z.infer<typeof HouseServicePush>;

export const HouseServiceServerMessage = z.union([HouseServiceResponse, HouseServicePush]);
export type HouseServiceServerMessage = z.infer<typeof HouseServiceServerMessage>;

/** Result schema per RPC method, used by both client and tests to validate typed replies. */
export const HOUSE_SERVICE_RESULT_SCHEMAS = {
  hello: HouseServiceHelloResult,
  status: HouseServiceStatusResult,
  discover: HouseServiceDiscoverResult,
  'setup.begin': HouseSetupTurn,
  'setup.continue': HouseSetupTurn,
  'setup.cancel': HouseServiceSetupCancelResult,
  'setup.file': HouseServiceSetupFileResult,
  'setup.fileDone': HouseSetupTurn,
  'instance.remove': HouseServiceInstanceRemoveResult,
  'device.remove': HouseServiceDeviceRemoveResult,
  'instance.enable': HouseServiceInstanceToggleResult,
  'instance.disable': HouseServiceInstanceToggleResult,
  'instance.configure': HouseServiceInstanceConfigureResult,
  devices: HouseServiceDevicesResult,
  act: HouseServiceActResult,
  still: HouseServiceStillResult,
  export: HouseServiceExportResult,
  quarantine: HouseServiceQuarantineResult,
  network: HouseServiceNetworkResult,
  'copy.export': HouseServiceCopyExportResult,
  'copy.read': HouseServiceCopyReadResult,
  'copy.write': HouseServiceCopyWriteResult,
  'copy.import': HouseServiceCopyImportResult,
  'copy.release': HouseServiceCopyReleaseResult,
  'homekit.configure': HouseServiceHomeKitStatusResult,
  'homekit.update': HouseServiceHomeKitUpdateResult,
  'homekit.status': HouseServiceHomeKitStatusResult,
  'homekit.unpair': HouseServiceHomeKitStatusResult,
  'homekit.reset': HouseServiceHomeKitStatusResult,
  'homekit.answer': HouseServiceHomeKitAnswerResult,
  'automations.sync': HouseServiceAutomationsSyncResult,
  'automations.upsert': HouseServiceAutomationsUpsertResult,
  'automations.remove': HouseServiceAutomationsRemoveResult,
  'automations.presence': HouseServiceAutomationsPresenceResult,
  'automations.spot': HouseServiceAutomationsSpotResult,
  'automations.helper': HouseServiceAutomationsHelperResult,
  'automations.runNow': HouseServiceAutomationsRunNowResult,
  'automations.ackRuns': HouseServiceAutomationsAckRunsResult,
  'automations.ackNotices': HouseServiceAutomationsAckResult,
  'automations.dropDeadline': HouseServiceAutomationsDropDeadlineResult,
  'automations.ackDeadlines': HouseServiceAutomationsAckResult,
} as const;

export type HouseServiceResultMap = {
  [K in keyof typeof HOUSE_SERVICE_RESULT_SCHEMAS]: z.output<(typeof HOUSE_SERVICE_RESULT_SCHEMAS)[K]>;
};
