/**
 * Pure Whombat House scene logic:
 * - Allowed scene capabilities and actions (lights, fans, media, everyday covers, climate targets within
 *   limits, switches marked everyday; never doors, locks, alarms, unclassified controls, or HA scenes/scripts).
 * - Built-in per-room "All off" scene (lights, fans, and media off) with a deterministic `HouseSceneId`.
 * - Dynamic action-by-action viewer evaluation (a member sees and runs a scene only when they may see and
 *   act on every action in it) and bounded paging for `house.scenes`.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  type HouseCapability,
  type HouseCapabilityKind,
  type HouseClimateLimits,
  type HouseDevice,
  type HouseRoom,
  type HouseRoomSceneSummary,
  type HouseScene,
  type HouseSceneAction,
  type HouseSceneActionCommand,
  HouseSceneActionCommand as HouseSceneActionCommandSchema,
  type HouseSnapshot,
  type HouseTempUnit,
  type HouseViewer,
  type ProjectedHouseScene,
  type ProjectedHouseSceneAction,
} from '../domain/house.js';
import { type HouseSceneId, idBody } from '../ids.js';
import { utf8ByteLength } from '../text/utf8.js';
import {
  compareHouseRoomDevices,
  viewerCanActCapability,
  viewerCanPass,
  viewerCanSeeCapability,
  viewerHasHouse,
} from './access.js';
import type { HouseSceneDefinition } from './automations/model.js';
import { parseTempUnit, resolveClimateTarget } from './classify.js';

/** Prefix shared by every built-in per-room All off scene id (`hsc_alloff_<room body or hash>`). */
export const ALL_OFF_SCENE_PREFIX = 'hsc_alloff_';

/** Default number of scenes per `house.scenes` page. */
export const HOUSE_SCENES_PAGE_DEFAULT = 40;

/** Safe byte budget for a `house.scenes` reply, well below the 64 KiB session message limit. */
export const HOUSE_SCENES_MAX_BYTES = 48 * 1024;

/** Maximum capabilities switched off by a single room's built-in All off run (keeps receipts and settle batches bounded). */
export const HOUSE_ALL_OFF_MAX_ACTIONS = 200;

/** Capability kinds that may appear in a Whombat scene. */
export const HOUSE_SCENE_CAPABILITY_KINDS: ReadonlySet<HouseCapabilityKind> = new Set([
  'light',
  'fan',
  'media',
  'cover',
  'climate',
  'switch',
]);

/** Capability kinds switched off by a room's built-in All off scene. */
export const HOUSE_ALL_OFF_CAPABILITY_KINDS: ReadonlySet<HouseCapabilityKind> = new Set([
  'light',
  'fan',
  'media',
]);

function utf8Bytes(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value));
}

/** Deterministic, valid `HouseSceneId` for a room's built-in All off scene. */
export function allOffSceneId(roomId: string): string {
  const body = idBody(roomId);
  // `HouseSceneId` allows up to 64 body chars after `hsc_`; `alloff_` takes 7.
  if (body.length > 0 && body.length <= 57 && /^[A-Za-z0-9_-]+$/.test(body)) {
    return `${ALL_OFF_SCENE_PREFIX}${body}`;
  }
  const digest = bytesToHex(sha256(utf8ToBytes(roomId))).slice(0, 24);
  return `${ALL_OFF_SCENE_PREFIX}${digest}`;
}

/** True when `sceneId` is a built-in per-room All off scene id. */
export function isBuiltInAllOffSceneId(sceneId: string): boolean {
  return sceneId.startsWith(ALL_OFF_SCENE_PREFIX);
}

/** Resolves the room id matching a built-in All off scene id, or null if none matches. */
export function roomIdForAllOffSceneId(
  sceneId: string,
  rooms: readonly Pick<HouseRoom, 'id'>[],
): string | null {
  if (!isBuiltInAllOffSceneId(sceneId)) return null;
  for (const room of rooms) {
    if (allOffSceneId(room.id) === sceneId) return room.id;
  }
  return null;
}

/** True when a capability may be controlled by a Whombat scene (never doors, HA scenes/scripts, or the owner's controls). */
export function isCapabilityAllowedInScene(
  cap: Pick<HouseCapability, 'kind' | 'readOnly' | 'actedWith' | 'meta'>,
): boolean {
  if (cap.readOnly) return false;
  if (cap.meta.doorKind != null || cap.actedWith === 'doors') return false;
  const haDomain = cap.meta.haDomain?.toLowerCase();
  if (haDomain === 'scene' || haDomain === 'script') return false;
  if (!HOUSE_SCENE_CAPABILITY_KINDS.has(cap.kind)) return false;
  // Switches and covers must be everyday (`houseClassOf`); never a door or the owner's.
  if ((cap.kind === 'switch' || cap.kind === 'cover') && cap.actedWith !== 'use') {
    return false;
  }
  return true;
}

/** True when `action` is a valid scene action for a capability of `kind`. */
export function sceneActionFitsCapability(
  kind: HouseCapabilityKind,
  action: HouseSceneActionCommand,
): boolean {
  switch (kind) {
    case 'light':
      return (
        action.kind === 'turn_on' ||
        action.kind === 'turn_off' ||
        action.kind === 'set_brightness' ||
        action.kind === 'set_color_temp' ||
        action.kind === 'set_color'
      );
    case 'fan':
    case 'media':
    case 'switch':
      if (action.kind === 'turn_off') return true;
      if (action.kind === 'turn_on') {
        return action.brightness === undefined && action.colorTempK === undefined && action.rgb === undefined;
      }
      return false;
    case 'cover':
      return (
        action.kind === 'set_cover' &&
        (action.position !== undefined || action.tilt !== undefined || action.command !== undefined)
      );
    case 'climate':
      return action.kind === 'set_temperature';
    default:
      return false;
  }
}

export type SceneActionDenialReason =
  | 'hidden'
  | 'door'
  | 'unsupported'
  | 'read_only'
  | 'not_allowed'
  | 'out_of_range';

export interface SceneActionEvaluation {
  allowed: boolean;
  reason?: SceneActionDenialReason;
  available: boolean;
  stale: boolean;
}

/**
 * Evaluates one scene action against the current device, capability, limits, and viewer.
 * Checks device visibility, capability safety (no doors or HA scenes/scripts), action fit, viewer gates,
 * and unit-aware climate bounds (device range for owners, effective member limits for members).
 */
export function evaluateSceneActionForViewer(input: {
  device: Pick<
    HouseDevice,
    | 'hidden'
    | 'gone'
    | 'placement'
    | 'deviceClass'
    | 'ownerSetClass'
    | 'climateLimits'
    | 'available'
    | 'stale'
  >;
  capability: Pick<
    HouseCapability,
    | 'kind'
    | 'readOnly'
    | 'seenWith'
    | 'alsoSeenWith'
    | 'actedWith'
    | 'modeActedWith'
    | 'meta'
    | 'source'
    | 'available'
    | 'state'
  >;
  action: HouseSceneActionCommand;
  viewer: HouseViewer;
  houseLimits: HouseClimateLimits | null;
  houseTempUnit: HouseTempUnit;
}): SceneActionEvaluation {
  const { device, capability: cap, action, viewer, houseLimits, houseTempUnit } = input;
  const available = device.available && cap.available;
  const stale = device.stale || cap.state.stale;

  if (device.hidden || device.gone) {
    return { allowed: false, reason: 'hidden', available: false, stale };
  }
  if (
    cap.meta.doorKind != null ||
    cap.actedWith === 'doors' ||
    (device.ownerSetClass && device.deviceClass === 'door')
  ) {
    return { allowed: false, reason: 'door', available, stale };
  }
  if (cap.readOnly) {
    return { allowed: false, reason: 'read_only', available, stale };
  }
  if (!isCapabilityAllowedInScene(cap)) {
    return { allowed: false, reason: 'not_allowed', available, stale };
  }
  if (!sceneActionFitsCapability(cap.kind, action)) {
    return { allowed: false, reason: 'unsupported', available, stale };
  }
  if (viewer.role !== 'owner') {
    if (device.placement === 'unplaced' || device.placement === 'technical') {
      return { allowed: false, reason: 'not_allowed', available, stale };
    }
    if (device.ownerSetClass && device.deviceClass !== 'everyday') {
      return { allowed: false, reason: 'not_allowed', available, stale };
    }
  }
  if (!viewerCanSeeCapability(viewer, cap)) {
    return { allowed: false, reason: 'not_allowed', available, stale };
  }
  if (!viewerCanActCapability(viewer, cap)) {
    return { allowed: false, reason: 'not_allowed', available, stale };
  }
  if (action.kind === 'set_temperature') {
    const capUnit =
      parseTempUnit(cap.state.unit ?? cap.meta.unit) ?? cap.source.temperatureUnit ?? houseTempUnit;
    const targetUnit = action.unit ?? houseTempUnit;
    const resolved = resolveClimateTarget({
      target: action.temperature,
      targetUnit,
      sourceUnit: capUnit,
      deviceMin: cap.meta.min ?? (capUnit === 'F' ? 45 : 7),
      deviceMax: cap.meta.max ?? (capUnit === 'F' ? 95 : 35),
      step: cap.meta.step ?? (capUnit === 'F' ? 1 : 0.5),
      deviceLimits: device.climateLimits,
      houseLimits,
      isOwner: viewer.role === 'owner',
    });
    if (!resolved.ok) {
      return { allowed: false, reason: 'out_of_range', available, stale };
    }
  }

  return { allowed: true, available, stale };
}

/**
 * Builds the built-in All off scene for `room` from the lights, fans, and media in that room that `viewer`
 * may see and switch off. Returns null when the viewer has no such controls in the room.
 */
export function buildRoomAllOffScene(
  snapshot: HouseSnapshot,
  room: HouseRoom,
  viewer: HouseViewer,
): ProjectedHouseScene | null {
  if (!viewerHasHouse(viewer)) return null;

  const roomDevices = snapshot.devices
    .filter((d) => !d.hidden && !d.gone && d.placement === 'room' && d.roomId === room.id)
    .sort((a, b) =>
      compareHouseRoomDevices(
        { position: a.position ?? 0, name: a.name, id: a.id },
        { position: b.position ?? 0, name: b.name, id: b.id },
      ),
    );

  const actions: ProjectedHouseSceneAction[] = [];
  let anyAvailableAndFresh = false;
  let anyStale = false;

  for (const dev of roomDevices) {
    if (actions.length >= HOUSE_ALL_OFF_MAX_ACTIONS) break;
    if (dev.ownerSetClass && dev.deviceClass === 'door') continue;
    if (viewer.role !== 'owner' && dev.ownerSetClass && dev.deviceClass !== 'everyday') continue;
    for (const cap of dev.capabilities) {
      if (actions.length >= HOUSE_ALL_OFF_MAX_ACTIONS) break;
      if (!HOUSE_ALL_OFF_CAPABILITY_KINDS.has(cap.kind)) continue;
      if (!isCapabilityAllowedInScene(cap)) continue;
      if (!viewerCanSeeCapability(viewer, cap)) continue;
      if (!viewerCanActCapability(viewer, cap, { kind: 'turn_off' })) continue;

      actions.push({
        deviceId: dev.id,
        deviceName: dev.name,
        capabilityId: cap.id,
        capabilityKind: cap.kind,
        capabilityName: cap.name,
        action: { kind: 'turn_off' },
      });
      const stale = dev.stale || cap.state.stale;
      if (stale) anyStale = true;
      if (dev.available && cap.available && !stale) anyAvailableAndFresh = true;
    }
  }

  if (actions.length === 0) return null;

  return {
    id: allOffSceneId(room.id),
    name: 'All off',
    roomId: room.id,
    roomName: room.name,
    icon: 'power',
    position: 0,
    builtIn: 'all_off',
    actionCount: actions.length,
    actions,
    canAct: anyAvailableAndFresh,
    stale: anyStale,
  };
}

export interface SceneProjectionIndex {
  roomsById: ReadonlyMap<string, HouseRoom>;
  devicesById: ReadonlyMap<string, HouseDevice>;
  capsById: ReadonlyMap<string, { device: HouseDevice; capability: HouseCapability }>;
}

export function indexSnapshotForScenes(snapshot: HouseSnapshot): SceneProjectionIndex {
  const roomsById = new Map(snapshot.rooms.map((r) => [r.id, r]));
  const devicesById = new Map<string, HouseDevice>();
  const capsById = new Map<string, { device: HouseDevice; capability: HouseCapability }>();
  for (const dev of snapshot.devices) {
    devicesById.set(dev.id, dev);
    for (const cap of dev.capabilities) {
      capsById.set(cap.id, { device: dev, capability: cap });
    }
  }
  return { roomsById, devicesById, capsById };
}

/**
 * Projects one stored Whombat scene for `viewer`.
 * Members see the scene ONLY when they may see and perform every action in it; owners always see their
 * saved scenes (with `canAct: false` if any action is broken, disallowed, or every target is unavailable).
 */
export function projectStoredScene(
  snapshot: HouseSnapshot,
  scene: HouseScene,
  viewer: HouseViewer,
  index: SceneProjectionIndex = indexSnapshotForScenes(snapshot),
): ProjectedHouseScene | null {
  if (!viewerHasHouse(viewer)) return null;

  const roomName = scene.roomId ? (index.roomsById.get(scene.roomId)?.name ?? null) : null;

  // Legacy snapshot fixtures without explicit actions fall back to the scene's static gates.
  if (scene.actions === undefined) {
    if (!viewerCanPass(viewer, scene.seenWith)) return null;
    if (scene.alsoSeenWith?.some((g) => !viewerCanPass(viewer, g))) return null;
    return {
      id: scene.id,
      name: scene.name,
      roomId: scene.roomId,
      roomName,
      icon: scene.icon ?? null,
      position: scene.position ?? 0,
      ...(scene.builtIn ? { builtIn: scene.builtIn } : {}),
      actionCount: 0,
      actions: [],
      canAct: viewerCanPass(viewer, scene.actedWith),
      stale: false,
    };
  }

  if (scene.actions.length === 0) {
    if (viewer.role !== 'owner') return null;
    return {
      id: scene.id,
      name: scene.name,
      roomId: scene.roomId,
      roomName,
      icon: scene.icon ?? null,
      position: scene.position ?? 0,
      actionCount: 0,
      actions: [],
      canAct: false,
      stale: false,
    };
  }

  const houseTempUnit: HouseTempUnit = snapshot.temperatureUnit ?? 'C';
  const projectedActions: ProjectedHouseSceneAction[] = [];
  let allAllowed = true;
  let anyAvailableAndFresh = false;
  let anyStale = false;

  for (const item of scene.actions) {
    const dev = index.devicesById.get(item.deviceId);
    const capEntry = index.capsById.get(item.capabilityId);
    if (!dev || !capEntry || capEntry.device.id !== dev.id) {
      if (viewer.role !== 'owner') return null;
      allAllowed = false;
      continue;
    }

    const evalRes = evaluateSceneActionForViewer({
      device: dev,
      capability: capEntry.capability,
      action: item.action,
      viewer,
      houseLimits: snapshot.climateLimits,
      houseTempUnit,
    });
    if (!evalRes.allowed) {
      if (viewer.role !== 'owner') return null;
      allAllowed = false;
    }
    if (evalRes.stale) anyStale = true;
    if (evalRes.allowed && evalRes.available && !evalRes.stale) anyAvailableAndFresh = true;

    projectedActions.push({
      deviceId: dev.id,
      deviceName: dev.name,
      capabilityId: capEntry.capability.id,
      capabilityKind: capEntry.capability.kind,
      capabilityName: capEntry.capability.name,
      action: item.action,
    });
  }

  return {
    id: scene.id,
    name: scene.name,
    roomId: scene.roomId,
    roomName,
    icon: scene.icon ?? null,
    position: scene.position ?? 0,
    ...(scene.builtIn ? { builtIn: scene.builtIn } : {}),
    actionCount: scene.actions.length,
    actions: projectedActions,
    canAct: allAllowed && anyAvailableAndFresh,
    stale: anyStale,
  };
}

/** Projects a single scene by id (stored scene or built-in room All off) for `viewer`, or null. */
export function projectSceneById(
  snapshot: HouseSnapshot,
  sceneId: string,
  viewer: HouseViewer,
  index: SceneProjectionIndex = indexSnapshotForScenes(snapshot),
): ProjectedHouseScene | null {
  if (!viewerHasHouse(viewer)) return null;
  const builtInRoomId = roomIdForAllOffSceneId(sceneId, snapshot.rooms);
  if (builtInRoomId) {
    const room = index.roomsById.get(builtInRoomId);
    return room ? buildRoomAllOffScene(snapshot, room, viewer) : null;
  }
  const stored = snapshot.scenes.find((s) => s.id === sceneId);
  if (!stored) return null;
  return projectStoredScene(snapshot, stored, viewer, index);
}

/** Strips the full actions list from a projected scene for compact room-sheet summaries. */
export function toHouseRoomSceneSummary(scene: ProjectedHouseScene): HouseRoomSceneSummary {
  return {
    id: scene.id,
    name: scene.name,
    roomId: scene.roomId,
    roomName: scene.roomName,
    icon: scene.icon,
    position: scene.position,
    ...(scene.builtIn ? { builtIn: scene.builtIn } : {}),
    actionCount: scene.actionCount,
    canAct: scene.canAct,
    stale: scene.stale,
  };
}

/** Projects all scenes visible to `viewer` for one room (room's stored scenes plus its built-in All off). */
export function projectRoomScenes(
  snapshot: HouseSnapshot,
  roomId: string,
  viewer: HouseViewer,
  index: SceneProjectionIndex = indexSnapshotForScenes(snapshot),
): ProjectedHouseScene[] {
  if (!viewerHasHouse(viewer)) return [];
  const room = index.roomsById.get(roomId);
  if (!room) return [];

  const out: ProjectedHouseScene[] = [];
  const allOff = buildRoomAllOffScene(snapshot, room, viewer);
  if (allOff) out.push(allOff);

  const stored = snapshot.scenes.filter((s) => s.roomId === roomId).sort((a, b) => compareScenes(a, b));
  for (const scene of stored) {
    const projected = projectStoredScene(snapshot, scene, viewer, index);
    if (projected) out.push(projected);
  }
  return out;
}

/** Projects compact scene summaries visible to `viewer` for one room (for `house.room` first page). */
export function projectRoomSceneSummaries(
  snapshot: HouseSnapshot,
  roomId: string,
  viewer: HouseViewer,
  index: SceneProjectionIndex = indexSnapshotForScenes(snapshot),
): HouseRoomSceneSummary[] {
  return projectRoomScenes(snapshot, roomId, viewer, index).map(toHouseRoomSceneSummary);
}

function compareScenes(
  a: Pick<HouseScene, 'position' | 'name' | 'id'>,
  b: Pick<HouseScene, 'position' | 'name' | 'id'>,
): number {
  const pa = a.position ?? 0;
  const pb = b.position ?? 0;
  if (pa !== pb) return pa - pb;
  const al = a.name.toLowerCase();
  const bl = b.name.toLowerCase();
  if (al !== bl) return al < bl ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface ProjectedScenesPage {
  houseId: string;
  revision: number;
  liveVersion: number;
  serverStartId: string;
  scenes: ProjectedHouseScene[];
  totalScenes: number;
  nextCursor: string | null;
}

/**
 * Projects visible Whombat scenes (stored scenes and optionally built-in per-room All off scenes) for `viewer`,
 * offset-paged under a 48 KiB budget so huge houses stay well within the 64 KiB session message limit.
 */
export function projectScenes(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  options: {
    roomId?: string;
    includeBuiltIn?: boolean;
    offset?: number;
    limit?: number;
    maxBytes?: number;
  } = {},
): ProjectedScenesPage | null {
  if (!viewerHasHouse(viewer)) return null;

  const index = indexSnapshotForScenes(snapshot);
  const includeBuiltIn = options.includeBuiltIn ?? true;

  if (options.roomId && !index.roomsById.has(options.roomId)) {
    return null;
  }

  const all: ProjectedHouseScene[] = [];

  // Stored scenes first (whole-house and room scenes in stable order).
  const stored = snapshot.scenes
    .filter((s) => (options.roomId ? s.roomId === options.roomId : true))
    .sort((a, b) => compareScenes(a, b));
  for (const scene of stored) {
    const projected = projectStoredScene(snapshot, scene, viewer, index);
    if (projected) all.push(projected);
  }

  // Built-in per-room All off scenes (in group/room display order).
  if (includeBuiltIn) {
    const rooms = options.roomId
      ? [index.roomsById.get(options.roomId)].filter((r): r is HouseRoom => Boolean(r))
      : [...snapshot.rooms].sort((a, b) => {
          const ga = snapshot.groups.find((g) => g.id === a.groupId)?.position ?? 0;
          const gb = snapshot.groups.find((g) => g.id === b.groupId)?.position ?? 0;
          if (ga !== gb) return ga - gb;
          if (a.position !== b.position) return a.position - b.position;
          return a.name.localeCompare(b.name);
        });
    for (const room of rooms) {
      const allOff = buildRoomAllOffScene(snapshot, room, viewer);
      if (allOff) all.push(allOff);
    }
  }

  const totalScenes = all.length;
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.max(1, options.limit ?? HOUSE_SCENES_PAGE_DEFAULT);
  const maxBytes = Math.max(4096, options.maxBytes ?? HOUSE_SCENES_MAX_BYTES);

  const liveVersion = snapshot.liveVersion ?? 1;
  const serverStartId = snapshot.serverStartId ?? 'local';
  const overheadBytes =
    utf8Bytes({
      houseId: snapshot.houseId,
      revision: snapshot.revision,
      liveVersion,
      serverStartId,
      scenes: [],
      totalScenes,
      nextCursor: null,
    }) + 64;

  const page: ProjectedHouseScene[] = [];
  let runningBytes = overheadBytes;
  const end = Math.min(totalScenes, offset + limit);
  for (let i = offset; i < end; i++) {
    const scene = all[i];
    if (!scene) break;
    const itemBytes = utf8Bytes(scene) + 1;
    if (page.length > 0 && runningBytes + itemBytes > maxBytes) break;
    page.push(scene);
    runningBytes += itemBytes;
  }

  const nextCursor = offset + page.length < totalScenes ? String(offset + page.length) : null;

  return {
    houseId: snapshot.houseId,
    revision: snapshot.revision,
    liveVersion,
    serverStartId,
    scenes: page,
    totalScenes,
    nextCursor,
  };
}

/** Checks that a scene's action list has no duplicate `(deviceId, capabilityId)` entries. */
export function hasDuplicateSceneActions(
  actions: readonly Pick<HouseSceneAction, 'deviceId' | 'capabilityId'>[],
): boolean {
  const seen = new Set<string>();
  for (const a of actions) {
    const key = `${a.deviceId}:${a.capabilityId}`;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/** Converts a stored Whombat scene (`{ action }`) into the automation engine's `HouseSceneDefinition` (`{ command }`). */
export function houseSceneToDefinition(
  scene: Pick<HouseScene, 'id' | 'name'> & { actions?: readonly HouseSceneAction[] | null },
): HouseSceneDefinition {
  const name = scene.name.trim().slice(0, 120) || scene.id;
  return {
    id: scene.id as HouseSceneId,
    name,
    actions: (scene.actions ?? []).map((a) => ({
      deviceId: a.deviceId,
      capabilityId: a.capabilityId,
      command: a.action,
    })),
  };
}

/**
 * Converts an automation `HouseSceneDefinition` (`{ command }`) into stored Whombat scene actions (`{ action }`).
 * Returns null if any action uses a command that Whombat scenes do not allow (such as doors, locks, alarms, or climate modes).
 */
export function houseSceneDefinitionToActions(def: HouseSceneDefinition): HouseSceneAction[] | null {
  const out: HouseSceneAction[] = [];
  for (const target of def.actions) {
    if (target.durationSeconds !== undefined) return null;
    const parsed = HouseSceneActionCommandSchema.safeParse(target.command);
    if (!parsed.success) return null;
    out.push({
      deviceId: target.deviceId,
      capabilityId: target.capabilityId,
      action: parsed.data,
    });
  }
  return out;
}
