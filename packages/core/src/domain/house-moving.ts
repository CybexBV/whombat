/**
 * Whombat House domain model: moving devices off Home Assistant onto Whombat's native integrations.
 *
 * Pure Zod schemas shared across server, web, and phone. Nothing here carries localized prose;
 * every reason, status, and proof kind is a structured key phrased by the apps in EN and NL.
 */
import { z } from 'zod';
import {
  HouseCapabilityId,
  HouseDeviceId,
  HouseId,
  HouseMoveId,
  HouseSceneId,
  HouseSourceId,
  PrincipalId,
} from '../ids.js';
import { AutomationId } from './automation-common.js';
import { Count, Timestamp } from './common.js';
import { HouseCapabilityKind, HouseDeviceMoveOffer } from './house.js';
import { HouseInventoryRelatedRef } from './house-inventory.js';
import { HouseIntegrationSharing, HouseMoveIntegrationId } from './house-native.js';

export { HouseDeviceMoveOffer };

// ---------------------------------------------------------------------------------------------------------------
// Move states, scopes, blocks, and identifier proofs
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_MOVE_SCOPES = ['device', 'integration', 'matched'] as const;
export const HouseMoveScope = z.enum(HOUSE_MOVE_SCOPES);
export type HouseMoveScope = z.infer<typeof HouseMoveScope>;

export const HOUSE_MOVE_STEP_NAMES = ['prepare', 'switch', 'check', 'confirm'] as const;
export const HouseMoveStepName = z.enum(HOUSE_MOVE_STEP_NAMES);
export type HouseMoveStepName = z.infer<typeof HouseMoveStepName>;

export const HOUSE_MOVE_STATES = ['prepared', 'switched', 'checked', 'confirmed', 'rolled_back'] as const;
export const HouseMoveState = z.enum(HOUSE_MOVE_STATES);
export type HouseMoveState = z.infer<typeof HouseMoveState>;

export const HOUSE_MOVE_IDENTIFIER_KINDS = [
  'mac',
  'serial',
  'hue_id',
  'matter_uid',
  'zigbee_ieee',
  'zwave_node',
  'integration_uid',
  'coil_address',
  'owner_confirm',
] as const;
export const HouseMoveIdentifierKind = z.enum(HOUSE_MOVE_IDENTIFIER_KINDS);
export type HouseMoveIdentifierKind = z.infer<typeof HouseMoveIdentifierKind>;

export const HouseMoveMatchProof = z.object({
  kind: HouseMoveIdentifierKind,
  value: z.string().min(1).max(200),
});
export type HouseMoveMatchProof = z.infer<typeof HouseMoveMatchProof>;

export const HOUSE_MOVE_BLOCK_CODES = [
  'no_device_match',
  'ambiguous_device_match',
  'house_automations_required',
  'apple_home_bridge_required',
  'automation_cannot_rewrite',
  'native_source_not_answering',
  'ha_source_not_found',
  'native_source_not_found',
  'move_already_in_progress',
  'device_already_moved',
  'no_devices_to_move',
  'release_gate_closed',
  'ambiguous_capability_match',
  'integration_device_unmatched',
  'move_would_loosen_access',
  // A door, lock, alarm or climate control the native device doesn't have: the move would take it away.
  'move_unmatched_control',
  // A capability the native device doesn't have that something in Whombat uses (a For you door tile).
  'unmatched_capability_in_use',
  // A device pair proven by integration-level evidence (e.g. single Nibe pump + overlapping coil addresses) awaits owner confirmation.
  'owner_confirmation_required',
] as const;
export const HouseMoveBlockCode = z.enum(HOUSE_MOVE_BLOCK_CODES);
export type HouseMoveBlockCode = z.infer<typeof HouseMoveBlockCode>;

export const HOUSE_MOVE_AUTOMATION_REFUSAL_CODES = [
  'unmatched_entity',
  'ha_scene_or_script',
  'action_not_allowed',
  'trigger_state_unsupported',
  'ha_template_reference',
  'unsupported_direct_target',
  'names_native_copy',
] as const;
export const HouseMoveAutomationRefusalCode = z.enum(HOUSE_MOVE_AUTOMATION_REFUSAL_CODES);
export type HouseMoveAutomationRefusalCode = z.infer<typeof HouseMoveAutomationRefusalCode>;

export const HouseMoveBlock = z.object({
  code: HouseMoveBlockCode,
  deviceId: HouseDeviceId.optional(),
  deviceName: z.string().max(120).optional(),
  automationId: AutomationId.optional(),
  automationName: z.string().max(160).optional(),
  entityId: z.string().max(256).optional(),
  capabilityId: HouseCapabilityId.optional(),
  capabilityName: z.string().max(120).optional(),
  refusalCode: HouseMoveAutomationRefusalCode.optional(),
  allowlistCode: z.string().max(80).optional(),
});
export type HouseMoveBlock = z.infer<typeof HouseMoveBlock>;

// ---------------------------------------------------------------------------------------------------------------
// Capability matching & per-device move plan
// ---------------------------------------------------------------------------------------------------------------

export const HouseCapabilityMatch = z.object({
  haCapabilityId: HouseCapabilityId,
  haExternalId: z.string().min(1).max(256),
  haEntityId: z.string().max(256).nullable(),
  haName: z.string().min(1).max(120),
  nativeCapabilityKey: z.string().min(1).max(200),
  nativeExternalId: z.string().min(1).max(256),
  nativeName: z.string().min(1).max(120),
  kind: HouseCapabilityKind,
  deviceClass: z.string().max(64).nullable(),
  unit: z.string().max(32).nullable(),
});
export type HouseCapabilityMatch = z.infer<typeof HouseCapabilityMatch>;

export const HouseUnmatchedHaCapability = z.object({
  capabilityId: HouseCapabilityId,
  entityId: z.string().max(256).nullable(),
  name: z.string().min(1).max(120),
  kind: HouseCapabilityKind,
  deviceClass: z.string().max(64).nullable(),
  unit: z.string().max(32).nullable(),
});
export type HouseUnmatchedHaCapability = z.infer<typeof HouseUnmatchedHaCapability>;

export const HouseUnmatchedNativeCapability = z.object({
  capabilityKey: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  kind: HouseCapabilityKind,
  deviceClass: z.string().max(64).nullable(),
  unit: z.string().max(32).nullable(),
});
export type HouseUnmatchedNativeCapability = z.infer<typeof HouseUnmatchedNativeCapability>;

/**
 * Guided network handover for a single-target UDP gateway (NibeGW).
 * Keeps the gateway's previous target (usually Home Assistant) for rollback, the box's own address/ports to point the
 * gateway at, any active read-only relay destination for Home Assistant, and live reading/setting check counts.
 */
export const HouseMoveGatewayHandover = z.object({
  kind: z.literal('nibegw'),
  gatewayHost: z.string().min(1).max(255).nullable(),
  boxAddress: z.string().min(1).max(255).nullable(),
  listenPort: z.number().int().min(1).max(65535),
  readPort: z.number().int().min(1).max(65535),
  writePort: z.number().int().min(1).max(65535),
  /** Where the gateway pointed before the move (usually Home Assistant), noted by the owner for rollback. */
  previousTarget: z.string().min(1).max(255).nullable(),
  /** Active read-only relay target (`host:port`) when forwarding NibeGW frames to Home Assistant side by side. */
  relayTarget: z.string().min(1).max(255).nullable(),
  /** Always true: Home Assistant receives frames and read replies over the relay while Whombat alone writes. */
  relayReadOnly: z.literal(true),
  /** True once Whombat has seen live heat-pump traffic on the native integration. */
  liveReadVerified: z.boolean(),
  checkedReadings: Count,
  totalReadings: Count,
  checkedSettings: Count,
  totalSettings: Count,
});
export type HouseMoveGatewayHandover = z.infer<typeof HouseMoveGatewayHandover>;

export const HouseMoveDevicePlan = z.object({
  deviceId: HouseDeviceId,
  deviceName: z.string().min(1).max(120),
  haDeviceId: z.string().max(256).nullable(),
  haExternalId: z.string().min(1).max(256),
  haEntityIds: z.array(z.string().min(1).max(256)),
  nativeSourceId: HouseSourceId,
  nativeIntegration: HouseMoveIntegrationId,
  nativeDeviceKey: z.string().min(1).max(200),
  nativeDeviceName: z.string().min(1).max(120),
  proofs: z.array(HouseMoveMatchProof),
  matchedCapabilities: z.array(HouseCapabilityMatch),
  unmatchedHaCapabilities: z.array(HouseUnmatchedHaCapability),
  unmatchedNativeCapabilities: z.array(HouseUnmatchedNativeCapability),
  exposedToAppleHome: z.boolean(),
  /** Guided gateway handover metadata persisted with the move plan when moving a NibeGW pump. */
  handover: HouseMoveGatewayHandover.optional(),
});
export type HouseMoveDevicePlan = z.infer<typeof HouseMoveDevicePlan>;

// ---------------------------------------------------------------------------------------------------------------
// Dependants & older Whombat automation rewrite plan
// ---------------------------------------------------------------------------------------------------------------

export const HouseMoveAutomationPlan = z.object({
  automationId: AutomationId,
  name: z.string().min(1).max(160),
  enabled: z.boolean(),
  canRewrite: z.boolean(),
  refusalCode: HouseMoveAutomationRefusalCode.nullable(),
  entityId: z.string().max(256).nullable(),
  stepId: z.string().max(64).nullable(),
  allowlistCode: z.string().max(80).nullable(),
});
export type HouseMoveAutomationPlan = z.infer<typeof HouseMoveAutomationPlan>;

export const HouseMoveDependants = z.object({
  haAccessDenied: z.boolean(),
  /**
   * Home Assistant didn't answer for every moving device in time, so what uses them comes from the inventory Whombat
   * read from it earlier (which finds automations by their entities and devices).
   */
  haFromStoredList: z.boolean().optional(),
  haAutomations: z.array(HouseInventoryRelatedRef),
  haScripts: z.array(HouseInventoryRelatedRef),
  haScenes: z.array(HouseInventoryRelatedRef),
  haGroups: z.array(HouseInventoryRelatedRef),
  haAreas: z.array(HouseInventoryRelatedRef),
  appleHomeBridges: z.array(HouseInventoryRelatedRef),
  whombatScenes: z.array(z.object({ id: HouseSceneId, name: z.string().min(1).max(120) })),
  whombatForYouCount: Count,
  whombatScreens: z.array(z.object({ id: z.string().min(1).max(128), name: z.string().min(1).max(120) })),
  whombatAutomations: z.array(HouseMoveAutomationPlan),
});
export type HouseMoveDependants = z.infer<typeof HouseMoveDependants>;

// ---------------------------------------------------------------------------------------------------------------
// Preview, check, HA automation handoff, match list, and saved move record
// ---------------------------------------------------------------------------------------------------------------

/**
 * When Move back works: until the owner confirms (a shared integration, which Home Assistant keeps running), or only
 * once Home Assistant answers for the devices again (a take-over integration, whose network Whombat runs alone then).
 */
export const HouseMoveBackRule = z.enum(['until_confirmed', 'needs_home_assistant']);
export type HouseMoveBackRule = z.infer<typeof HouseMoveBackRule>;

/**
 * Why a Home Assistant entity of a take-over integration stays with Home Assistant when the rest moves (KNX, whose
 * entities move one by one): made in Home Assistant's screens (a random id, no group address in it), given its own id
 * in Home Assistant's settings, its group address isn't in the project Whombat has, Whombat reads that address as
 * something else, Home Assistant's own readings about its connection, it pairs but its Home Assistant device has
 * other entities that stay (the device stays whole), or a thermostat sets its temperature through a setpoint shift,
 * which Whombat doesn't do yet, or through other addresses than Whombat's; or it can't be told which native part
 * or device it is (`unclear`, which also stops the move).
 */
export const HOUSE_MOVE_STAYING_REASONS = [
  'made_in_ha_ui',
  'own_unique_id',
  'not_in_project',
  'read_differently',
  'ha_connection',
  'with_its_device',
  'setpoint_shift',
  'setpoint_differs',
  'unclear',
] as const;
export const HouseMoveStayingReason = z.enum(HOUSE_MOVE_STAYING_REASONS);
export type HouseMoveStayingReason = z.infer<typeof HouseMoveStayingReason>;

export const HouseMoveStayingEntity = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  name: z.string().min(1).max(120),
  entityId: z.string().max(256).nullable(),
  kind: HouseCapabilityKind,
  reason: HouseMoveStayingReason,
});
export type HouseMoveStayingEntity = z.infer<typeof HouseMoveStayingEntity>;

/** The Home Assistant entities of an integration whose entities move one by one: how many move, and which stay. */
export const HouseMoveEntities = z.object({
  total: Count,
  moving: Count,
  staying: z.array(HouseMoveStayingEntity).max(2000),
});
export type HouseMoveEntities = z.infer<typeof HouseMoveEntities>;

/** Why a Home Assistant device of a shared integration stays in Home Assistant during a `matched` move. */
export const HOUSE_MOVE_STAYING_DEVICE_REASONS = [
  'unmatched',
  'ambiguous',
  'moving',
  'other_source',
  'needs_attention',
] as const;
export const HouseMoveStayingDeviceReason = z.enum(HOUSE_MOVE_STAYING_DEVICE_REASONS);
export type HouseMoveStayingDeviceReason = z.infer<typeof HouseMoveStayingDeviceReason>;

export const HouseMoveStayingDevice = z.object({
  deviceId: HouseDeviceId,
  deviceName: z.string().min(1).max(120),
  reason: HouseMoveStayingDeviceReason,
});
export type HouseMoveStayingDevice = z.infer<typeof HouseMoveStayingDevice>;

/** Device pairing backed by coil-address overlap that still needs the owner to confirm it is the same unit. */
export const HouseMoveOwnerConfirm = z.object({
  deviceId: HouseDeviceId,
  deviceName: z.string().min(1).max(120),
  nativeDeviceKey: z.string().min(1).max(200),
  nativeDeviceName: z.string().min(1).max(120),
  matchedCoilCount: Count,
  sampleCoils: z.array(z.number().int().min(0).max(65535)).max(8),
  confirmed: z.boolean(),
});
export type HouseMoveOwnerConfirm = z.infer<typeof HouseMoveOwnerConfirm>;

export const HouseMovePreview = z.object({
  houseId: HouseId,
  scope: HouseMoveScope,
  haSourceId: HouseSourceId,
  nativeSourceId: HouseSourceId,
  nativeIntegration: HouseMoveIntegrationId,
  sharing: HouseIntegrationSharing,
  moveBack: HouseMoveBackRule,
  canProceed: z.boolean(),
  blocks: z.array(HouseMoveBlock),
  devices: z.array(HouseMoveDevicePlan),
  dependants: HouseMoveDependants,
  existingMoveId: HouseMoveId.nullable(),
  /** For an integration whose entities move one by one (KNX): the count and what stays with Home Assistant. */
  entities: HouseMoveEntities.optional(),
  /** For `scope: 'matched'` on a shared integration: devices of that integration staying in Home Assistant. */
  stayingDevices: z.array(HouseMoveStayingDevice).max(2000).optional(),
  /** When the device pair is proven by coil addresses and requires explicit owner confirmation before moving. */
  ownerConfirm: HouseMoveOwnerConfirm.nullable().optional(),
  /** Guided UDP gateway handover details for NibeGW moves. */
  handover: HouseMoveGatewayHandover.nullable().optional(),
});
export type HouseMovePreview = z.infer<typeof HouseMovePreview>;

export const HouseMoveDeviceCheck = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  available: z.boolean(),
  liveCapabilities: Count,
  totalCapabilities: Count,
  lastChanged: Timestamp.nullable(),
  /** Breakdown for heating moves: how many moved readings answered live. */
  liveReadings: Count.optional(),
  totalReadings: Count.optional(),
  /** Breakdown for heating moves: how many moved bounded settings answered live. */
  liveSettings: Count.optional(),
  totalSettings: Count.optional(),
});
export type HouseMoveDeviceCheck = z.infer<typeof HouseMoveDeviceCheck>;

export const HouseMoveCheckResult = z.object({
  checkedAt: Timestamp,
  nativeAnswering: z.boolean(),
  devices: z.array(HouseMoveDeviceCheck),
});
export type HouseMoveCheckResult = z.infer<typeof HouseMoveCheckResult>;

export const HOUSE_HA_AUTOMATION_HANDOFF_STATUSES = [
  'waiting_replacement',
  'offer_turn_off',
  // Whombat is switching it off in Home Assistant now: recorded before the call, settled after it.
  'turning_off',
  'turned_off',
  'manual_required',
  'manual_done',
] as const;
export const HouseHaAutomationHandoffStatus = z.enum(HOUSE_HA_AUTOMATION_HANDOFF_STATUSES);
export type HouseHaAutomationHandoffStatus = z.infer<typeof HouseHaAutomationHandoffStatus>;

export const HouseHaAutomationHandoff = z.object({
  moveId: HouseMoveId,
  haSourceId: HouseSourceId,
  haAutomationEntityId: z.string().min(1).max(256),
  haAutomationName: z.string().min(1).max(160),
  replacementAutomationId: AutomationId.nullable(),
  replacementOn: z.boolean(),
  status: HouseHaAutomationHandoffStatus,
  haContextId: z.string().max(128).nullable(),
  turnedOffAt: Timestamp.nullable(),
  updatedAt: Timestamp,
});
export type HouseHaAutomationHandoff = z.infer<typeof HouseHaAutomationHandoff>;

export const HouseMoveRecord = z.object({
  id: HouseMoveId,
  houseId: HouseId,
  scope: HouseMoveScope,
  state: HouseMoveState,
  haSourceId: HouseSourceId,
  nativeSourceId: HouseSourceId,
  nativeIntegration: HouseMoveIntegrationId,
  sharing: HouseIntegrationSharing,
  deviceIds: z.array(HouseDeviceId),
  devices: z.array(HouseMoveDevicePlan),
  dependants: HouseMoveDependants,
  checkResult: HouseMoveCheckResult.nullable(),
  haAutomationHandoffs: z.array(HouseHaAutomationHandoff),
  rewrittenAutomationIds: z.array(AutomationId),
  canRollback: z.boolean(),
  createdById: PrincipalId,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  switchedAt: Timestamp.nullable(),
  checkedAt: Timestamp.nullable(),
  confirmedAt: Timestamp.nullable(),
  rolledBackAt: Timestamp.nullable(),
  /** Guided UDP gateway handover details for NibeGW moves, including the owner's noted rollback target. */
  handover: HouseMoveGatewayHandover.nullable().optional(),
});
export type HouseMoveRecord = z.infer<typeof HouseMoveRecord>;

export const HouseMoveMatchItem = z.object({
  deviceId: HouseDeviceId,
  deviceName: z.string().min(1).max(120),
  haSourceId: HouseSourceId,
  haDeviceId: z.string().max(256).nullable(),
  haIntegrationDomain: z.string().max(120).nullable(),
  nativeSourceId: HouseSourceId.nullable(),
  nativeIntegration: HouseMoveIntegrationId.nullable(),
  sharing: HouseIntegrationSharing.nullable(),
  scope: HouseMoveScope.nullable(),
  status: z.enum(['matched', 'ambiguous', 'unmatched']),
  nativeDeviceKey: z.string().max(200).nullable(),
  nativeDeviceName: z.string().max(120).nullable(),
  proofs: z.array(HouseMoveMatchProof),
  candidateKeys: z.array(z.string().min(1).max(200)),
  activeMoveId: HouseMoveId.nullable(),
  /** True when the device pair needs owner confirmation in preview (e.g. Nibe single-pump + coil overlap). */
  requiresOwnerConfirm: z.boolean().optional(),
  /** True when a matched shared-integration device has a per-device problem that keeps it out of a batch move. */
  needsAttention: z.boolean().optional(),
  /** Normalized hardware/protocol proof tokens (`mac:...`, `serial:...`, `integration_uid:...`) for take-over matching. */
  haTokens: z.array(z.string().min(1).max(200)).max(32).optional(),
});
export type HouseMoveMatchItem = z.infer<typeof HouseMoveMatchItem>;
