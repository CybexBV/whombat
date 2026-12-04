/**
 * Dusty's Whombat House MCP tool handlers (`house_overview`, `house_room`, `house_device`, `house_act`,
 * `house_scene_run`, `house_door`).
 *
 * Rules:
 * - Reads show the asker exactly what House shows them (viewer projection; hidden/unpermitted items are not found).
 * - Card-free writes run only inside a person's own chat turn (or a schedule / approval follow-up whose origin turn was
 *   started directly by that person), and `house_act` runs card-free only for everyday room controls permitted by the
 *   asker's own House permissions (including Ask members).
 * - Door, lock, gate, and alarm actions through `house_door` always ask the owner on an approval card.
 * - Scripts, HA scenes, valves, sirens, buttons, settings, owner-only or door-device controls, climate mode or
 *   out-of-limit targets, changes beyond a member's House permissions, and every write outside a person's own turn ask
 *   the owner on an approval card.
 * - Every tool reply is short, structured, and capped well below the 64 KiB session message limit (48 KiB).
 */
import {
  type AuditKeyRef,
  buildRoomAllOffScene,
  decodeHouseRoomCursor,
  effectiveClimateLimits,
  encodeHouseRoomCursor,
  HOUSE_TOOL_MAX_BYTES,
  type HouseCapability,
  type HouseDevice,
  type HouseDeviceToolOutput,
  type HouseDoorCommand,
  HouseEverydayAction,
  type HouseOverviewToolOutput,
  type HouseRoomSceneSummary,
  type HouseRoomSummary,
  type HouseRoomToolOutput,
  type HouseSceneRunToolOutput,
  type HouseSnapshot,
  type HouseTechnicalDevice,
  type HouseToolRoomSummary,
  type HouseToolSceneSummary,
  type HouseToolTechnicalSummary,
  type HouseViewer,
  indexSnapshotForScenes,
  isCapabilityAllowedInScene,
  type ProjectedHouseScene,
  parseTempUnit,
  projectDevice,
  projectDeviceDetail,
  projectOverview,
  projectRoom,
  projectScenes,
  projectStoredScene,
  resolveClimateTarget,
  sceneActionFitsCapability,
  utf8ByteLength,
  viewerCanActCapability,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { CommitResult } from '../commit/types';
import { callTarget } from '../connections/call-target';
import { catalogConnections } from '../db/schema/index';
import { badRequest, notFound } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import { loadPrincipalRow, shortName } from '../read/principals';
import { assertHaWritable, planHouseHaCall } from '../things/kinds/home/ha-plan';
import { houseAct, validateHouseActionTarget } from './commands-actions';
import { houseAssistantAct, houseAssistantDoor, houseAssistantSceneRun } from './commands-assistant';
import { houseSceneRun } from './commands-scenes';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';
import {
  type HouseAsker,
  type HouseToolsAccess,
  houseToolsAccessForDispatch,
  resolveHouseAsker,
} from './tools-asker';

export { type HouseAsker, type HouseToolsAccess, houseToolsAccessForDispatch, resolveHouseAsker };

type ToolOutcome<O> =
  | ({ status: 'ok' } & O)
  | {
      status: 'pending_approval';
      approvalId: string;
      approvalNumber: number;
      eventId: string;
      message: string;
    }
  | { status: 'blocked'; keyNeeded: AuditKeyRef; eventId: string; message: string };

function toOutcome<R, O extends object>(res: CommitResult<R>, map: (r: R) => O): ToolOutcome<O> {
  if (res.status === 'ok') return { status: 'ok', ...map(res.result) };
  if (res.status === 'pending_approval') {
    return {
      status: 'pending_approval',
      approvalId: res.approvalId,
      approvalNumber: res.approvalNumber,
      eventId: res.eventId,
      message: res.message,
    };
  }
  return { status: 'blocked', keyNeeded: res.keyNeeded, eventId: res.eventId, message: res.message };
}

function byteSize(value: unknown): number {
  return utf8ByteLength(JSON.stringify(value));
}

function norm(value: string): string {
  return value.trim().toLowerCase();
}

function toToolRoomSummary(room: HouseRoomSummary, groupName: string): HouseToolRoomSummary {
  return {
    id: room.id,
    name: room.name,
    group: groupName,
    lightsOn: room.lightsOn,
    lightsTotal: room.lightsTotal,
    temperature: room.temperature,
    tempUnit: room.tempUnit,
    humidity: room.humidity,
    ...(room.status !== undefined ? { status: room.status } : {}),
    deviceCount: room.deviceCount,
    stale: room.stale,
  };
}

function toToolSceneSummary(
  scene: Pick<
    HouseRoomSceneSummary,
    'id' | 'name' | 'roomId' | 'roomName' | 'builtIn' | 'actionCount' | 'canAct' | 'stale'
  >,
): HouseToolSceneSummary {
  return {
    id: scene.id,
    name: scene.name,
    roomId: scene.roomId,
    roomName: scene.roomName,
    ...(scene.builtIn ? { builtIn: scene.builtIn } : {}),
    actionCount: scene.actionCount,
    canAct: scene.canAct,
    stale: scene.stale,
  };
}

function toToolTechnicalSummary(tech: HouseTechnicalDevice): HouseToolTechnicalSummary {
  return {
    deviceId: tech.deviceId,
    name: tech.name,
    available: tech.available,
    stale: tech.stale,
    ...(tech.status !== undefined ? { status: tech.status } : {}),
    readings: tech.readings.map((r) => ({
      name: r.name,
      value: r.value,
      unit: r.unit,
    })),
  };
}

function findVisibleRoom(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  query: string,
): { room: HouseRoomSummary; groupName: string } {
  const overview = projectOverview(snapshot, viewer, []);
  if (!overview) throw notFound('Room');
  const rooms = overview.groups.flatMap((g) => g.rooms.map((room) => ({ room, groupName: g.name })));
  const trimmed = query.trim();
  const byId = rooms.find((r) => r.room.id === trimmed);
  if (byId) return byId;

  const lower = norm(trimmed);
  const exact = rooms.filter((r) => norm(r.room.name) === lower);
  if (exact.length === 1) return exact[0] as { room: HouseRoomSummary; groupName: string };
  if (exact.length > 1) {
    const list = exact
      .slice(0, 8)
      .map((r) => `${r.room.name} (${r.room.id})`)
      .join(', ');
    throw badRequest(`More than one room matches “${trimmed}”: ${list}. Pass the room id.`);
  }

  const partial = rooms.filter((r) => norm(r.room.name).includes(lower));
  if (partial.length === 1) return partial[0] as { room: HouseRoomSummary; groupName: string };
  if (partial.length > 1) {
    const list = partial
      .slice(0, 8)
      .map((r) => `${r.room.name} (${r.room.id})`)
      .join(', ');
    throw badRequest(`More than one room matches “${trimmed}”: ${list}. Pass the room id.`);
  }

  throw notFound('Room');
}

interface VisibleDeviceMatch {
  device: HouseDevice;
  roomName: string | null;
  visibleCaps: HouseCapability[];
}

/**
 * Collects every device visible to `viewer` using House's own `projectDevice` rules so `house_overview`,
 * `house_room`, `house_device`, `house_act`, and `house_door` show the asker exactly what House shows them
 * (including owner-marked doors for members with `doors` and Technical devices for members with `technical`).
 */
function collectVisibleDevices(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  roomIdFilter?: string,
): VisibleDeviceMatch[] {
  const roomById = new Map(snapshot.rooms.map((r) => [r.id, r]));
  const allCapsById = new Map<string, HouseCapability>();
  for (const d of snapshot.devices) {
    for (const c of d.capabilities) allCapsById.set(c.id, c);
  }
  const houseTempUnit = snapshot.temperatureUnit ?? 'C';
  const out: VisibleDeviceMatch[] = [];

  for (const dev of snapshot.devices) {
    if (roomIdFilter !== undefined && dev.roomId !== roomIdFilter) continue;
    const projected = projectDevice(dev, viewer, {
      houseLimits: snapshot.climateLimits,
      houseTempUnit,
      allCapsById,
      mode: 'all',
    });
    if (!projected) continue;
    const visibleIds = new Set(projected.allCapabilities.map((c) => c.id));
    const visibleCaps = dev.capabilities.filter((c) => visibleIds.has(c.id));
    if (visibleCaps.length === 0) continue;
    out.push({
      device: dev,
      roomName: dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null,
      visibleCaps,
    });
  }
  return out;
}

function formatDeviceChoices(matches: readonly VisibleDeviceMatch[]): string {
  return matches
    .slice(0, 8)
    .map((m) =>
      m.roomName ? `${m.device.name} in ${m.roomName} (${m.device.id})` : `${m.device.name} (${m.device.id})`,
    )
    .join(', ');
}

function findVisibleDevice(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  deviceQuery: string,
  options: { roomQuery?: string; doorsOnly?: boolean } = {},
): VisibleDeviceMatch {
  const roomIdFilter = options.roomQuery
    ? findVisibleRoom(snapshot, viewer, options.roomQuery).room.id
    : undefined;
  let candidates = collectVisibleDevices(snapshot, viewer, roomIdFilter);
  if (options.doorsOnly) {
    candidates = candidates.filter((m) => m.visibleCaps.some((c) => c.meta.doorKind != null));
  }

  const trimmed = deviceQuery.trim();
  const byId = candidates.find((m) => m.device.id === trimmed);
  if (byId) return byId;

  const lower = norm(trimmed);
  const exact = candidates.filter((m) => norm(m.device.name) === lower);
  if (exact.length === 1) return exact[0] as VisibleDeviceMatch;
  if (exact.length > 1) {
    throw badRequest(
      `More than one device matches “${trimmed}”: ${formatDeviceChoices(exact)}. Pass the device id or room.`,
    );
  }

  const partial = candidates.filter((m) => norm(m.device.name).includes(lower));
  if (partial.length === 1) return partial[0] as VisibleDeviceMatch;
  if (partial.length > 1) {
    throw badRequest(
      `More than one device matches “${trimmed}”: ${formatDeviceChoices(partial)}. Pass the device id or room.`,
    );
  }

  throw notFound(options.doorsOnly ? 'Door' : 'Device');
}

function everydayActionFitsCapability(cap: HouseCapability, action: HouseEverydayAction): boolean {
  switch (action.kind) {
    case 'toggle':
      return cap.kind === 'light' || cap.kind === 'switch' || cap.kind === 'fan';
    case 'turn_on':
    case 'turn_off':
      return (
        cap.kind === 'light' ||
        cap.kind === 'switch' ||
        cap.kind === 'fan' ||
        cap.kind === 'media' ||
        cap.kind === 'valve'
      );
    case 'set_brightness':
    case 'set_color_temp':
    case 'set_color':
      return cap.kind === 'light';
    case 'set_cover':
      return cap.kind === 'cover';
    case 'set_temperature':
    case 'set_climate_mode':
      return cap.kind === 'climate';
    case 'press':
      return cap.kind === 'button' || cap.kind === 'scene';
    case 'activate_scene':
      return cap.kind === 'scene';
    case 'set_value':
      return (
        cap.meta.haDomain === 'number' ||
        cap.meta.haDomain === 'input_number' ||
        cap.meta.haDomain === 'select' ||
        cap.meta.haDomain === 'input_select' ||
        cap.meta.haDomain === 'text' ||
        cap.meta.haDomain === 'input_text'
      );
    default:
      return false;
  }
}

function findCapabilityOnDevice(
  match: VisibleDeviceMatch,
  capabilityQuery: string | undefined,
  filter: (cap: HouseCapability) => boolean,
  emptyMessage: string,
): HouseCapability {
  const pool = match.visibleCaps;
  if (capabilityQuery) {
    const trimmed = capabilityQuery.trim();
    const byId = pool.find((c) => c.id === trimmed);
    if (byId) return byId;
    const lower = norm(trimmed);
    const exact = pool.filter((c) => norm(c.name) === lower || c.kind === lower);
    if (exact.length === 1) return exact[0] as HouseCapability;
    if (exact.length > 1) {
      const list = exact
        .slice(0, 6)
        .map((c) => `${c.name} (${c.id})`)
        .join(', ');
      throw badRequest(`More than one control matches “${trimmed}”: ${list}. Pass the capability id.`);
    }
    throw notFound('Capability');
  }

  const matching = pool.filter(filter);
  if (matching.length === 1) return matching[0] as HouseCapability;
  if (matching.length > 1) {
    const list = matching
      .slice(0, 6)
      .map((c) => `${c.name} (${c.id})`)
      .join(', ');
    throw badRequest(
      `${match.device.name} has more than one matching control: ${list}. Pass the capability id.`,
    );
  }
  throw badRequest(emptyMessage);
}

function allVisibleScenesForViewer(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  roomIdFilter?: string,
): ProjectedHouseScene[] {
  const index = indexSnapshotForScenes(snapshot);
  const out: ProjectedHouseScene[] = [];

  const rooms = [...snapshot.rooms]
    .filter((r) => roomIdFilter === undefined || r.id === roomIdFilter)
    .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  for (const room of rooms) {
    const allOff = buildRoomAllOffScene(snapshot, room, viewer);
    if (allOff) out.push(allOff);
  }

  const stored = [...snapshot.scenes]
    .filter((s) => roomIdFilter === undefined || s.roomId === roomIdFilter)
    .sort(
      (a, b) =>
        (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );

  for (const scene of stored) {
    const projected = projectStoredScene(snapshot, scene, viewer, index);
    if (projected) out.push(projected);
  }

  return out;
}

function findVisibleScene(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  sceneQuery: string,
  roomQuery?: string,
): ProjectedHouseScene {
  const roomIdFilter = roomQuery ? findVisibleRoom(snapshot, viewer, roomQuery).room.id : undefined;
  const scenes = allVisibleScenesForViewer(snapshot, viewer, roomIdFilter);

  const trimmed = sceneQuery.trim();
  const byId = scenes.find((s) => s.id === trimmed);
  if (byId) return byId;

  const lower = norm(trimmed);
  const exact = scenes.filter((s) => norm(s.name) === lower);
  if (exact.length === 1) return exact[0] as ProjectedHouseScene;
  if (exact.length > 1) {
    const list = exact
      .slice(0, 8)
      .map((s) => (s.roomName ? `${s.name} — ${s.roomName} (${s.id})` : `${s.name} (${s.id})`))
      .join(', ');
    throw badRequest(`More than one scene matches “${trimmed}”: ${list}. Pass the scene id or room.`);
  }

  const partial = scenes.filter((s) => norm(s.name).includes(lower));
  if (partial.length === 1) return partial[0] as ProjectedHouseScene;
  if (partial.length > 1) {
    const list = partial
      .slice(0, 8)
      .map((s) => (s.roomName ? `${s.name} — ${s.roomName} (${s.id})` : `${s.name} (${s.id})`))
      .join(', ');
    throw badRequest(`More than one scene matches “${trimmed}”: ${list}. Pass the scene id or room.`);
  }

  throw notFound('Scene');
}

/** Names both control and device when distinct (e.g. "Boiler outlet on Kitchen"). */
function controlTargetLabel(deviceName: string, capabilityName: string): string {
  const cap = capabilityName.trim();
  const dev = deviceName.trim();
  if (cap && norm(cap) !== norm(dev)) {
    return `${cap} on ${dev}`;
  }
  return dev;
}

/** Names a door/gate/garage/alarm target clearly, including the kind word when the name omits it. */
function doorTargetLabel(
  device: Pick<HouseDevice, 'name'>,
  cap: Pick<HouseCapability, 'name' | 'meta'>,
): string {
  const base = controlTargetLabel(device.name, cap.name);
  if (/\b(gate|garage|door|alarm|lock|poort)\b/i.test(base)) {
    return base;
  }
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  let noun: string;
  if (dc === 'gate') noun = 'gate';
  else if (dc === 'garage' || dc === 'garage_door') noun = 'garage';
  else if (dc === 'door') noun = 'door';
  else if (cap.meta.doorKind === 'alarm') noun = 'alarm';
  else noun = 'door';
  return `${noun} ${base}`;
}

function describeEverydayAction(
  deviceName: string,
  cap: Pick<HouseCapability, 'name' | 'kind' | 'meta'>,
  action: HouseEverydayAction,
  houseUnit: 'C' | 'F',
): string {
  const target = controlTargetLabel(deviceName, cap.name);
  const haDomain = cap.meta.haDomain?.toLowerCase();
  switch (action.kind) {
    case 'toggle':
      return `Toggle ${target}`;
    case 'turn_on':
      if (cap.kind === 'valve') return `Open valve ${target}`;
      return action.brightness !== undefined
        ? `Turn on ${target} at ${Math.round(action.brightness)}%`
        : `Turn on ${target}`;
    case 'turn_off':
      if (cap.kind === 'valve') return `Close valve ${target}`;
      return `Turn off ${target}`;
    case 'set_brightness':
      return `Set ${target} to ${Math.round(action.brightness)}%`;
    case 'set_color_temp':
      return `Set ${target} to ${Math.round(action.colorTempK)}K`;
    case 'set_color':
      return `Change ${target} colour`;
    case 'set_cover':
      if (action.position !== undefined) return `Set ${target} to ${Math.round(action.position)}%`;
      if (action.tilt !== undefined) return `Set ${target} tilt to ${Math.round(action.tilt)}%`;
      return `${action.command === 'open' ? 'Open' : action.command === 'close' ? 'Close' : 'Stop'} ${target}`;
    case 'set_temperature':
      return `Set ${target} to ${action.temperature}°${action.unit ?? houseUnit}`;
    case 'set_climate_mode':
      return `Set ${target} mode to ${action.mode}`;
    case 'press':
      if (haDomain === 'script') return `Run script ${target}`;
      if (haDomain === 'scene') return `Run Home Assistant scene ${target}`;
      return `Press ${target}`;
    case 'activate_scene':
      return haDomain === 'script' ? `Run script ${target}` : `Run Home Assistant scene ${target}`;
    case 'set_value':
      return `Set ${target} to ${String(action.value)}`;
    default: {
      const unknownKind = (action as { kind?: string }).kind ?? 'unknown';
      throw badRequest(`Unsupported House action kind: ${unknownKind}.`);
    }
  }
}

function describeDoorAction(
  device: Pick<HouseDevice, 'name'>,
  cap: Pick<HouseCapability, 'name' | 'meta'>,
  action: HouseDoorCommand,
): string {
  const target = doorTargetLabel(device, cap);
  switch (action.command) {
    case 'lock':
      return `Lock ${target}`;
    case 'unlock':
      return `Unlock ${target}`;
    case 'open':
      return `Open ${target}`;
    case 'close':
      return `Close ${target}`;
    case 'stop':
      return `Stop ${target}`;
    case 'arm_home':
      return `Arm ${target} at home`;
    case 'arm_away':
      return `Arm ${target} away`;
    case 'disarm':
      return `Disarm ${target}`;
    default: {
      const unknownCommand = (action as { command?: string }).command ?? 'unknown';
      throw badRequest(`Unsupported door command: ${unknownCommand}.`);
    }
  }
}

/**
 * True only when `house_act` may run directly without an approval card:
 * - inside a person's own chat turn (or a schedule they created in one),
 * - on an everyday room capability (lights, fans, media, everyday covers, climate target within limits,
 *   everyday switches — never HA scenes/scripts, valves, sirens, buttons, settings, unclassified controls,
 *   owner-only devices, Technical/unplaced devices, or controls on door devices),
 * - and permitted by the asker's own House permissions.
 */
function canAskerActDirectly(
  snapshot: HouseSnapshot,
  asker: HouseAsker,
  device: HouseDevice,
  cap: HouseCapability,
  action: HouseEverydayAction,
): boolean {
  if (!asker.ownTurn) return false;
  if (device.placement !== 'room') return false;
  if (device.ownerSetClass && device.deviceClass !== 'everyday') return false;
  if (cap.actedWith !== 'use') return false;
  if (!isCapabilityAllowedInScene(cap)) return false;

  // Only explicit everyday actions may run card-free; non-everyday or unknown kinds always go through a card.
  switch (action.kind) {
    case 'toggle':
      if (cap.kind !== 'light' && cap.kind !== 'fan' && cap.kind !== 'switch') return false;
      break;
    case 'turn_on':
    case 'turn_off':
    case 'set_brightness':
    case 'set_color_temp':
    case 'set_color':
    case 'set_cover':
    case 'set_temperature':
      if (!sceneActionFitsCapability(cap.kind, action)) return false;
      break;
    default:
      return false;
  }

  const houseUnit = snapshot.temperatureUnit ?? 'C';
  const capUnit = parseTempUnit(cap.state.unit ?? cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
  const tempUnits = { houseUnit, capabilityUnit: capUnit };
  const effectiveLimits =
    cap.kind === 'climate'
      ? effectiveClimateLimits(
          device.climateLimits,
          snapshot.climateLimits,
          cap.meta.min,
          cap.meta.max,
          tempUnits,
        )
      : null;

  if (action.kind === 'set_temperature') {
    if (
      asker.viewer.role !== 'owner' &&
      !viewerCanActCapability(asker.viewer, cap, undefined, effectiveLimits, tempUnits)
    ) {
      return false;
    }
    const resolved = resolveClimateTarget({
      target: action.temperature,
      targetUnit: action.unit ?? houseUnit,
      sourceUnit: capUnit,
      deviceMin: cap.meta.min ?? (capUnit === 'F' ? 45 : 7),
      deviceMax: cap.meta.max ?? (capUnit === 'F' ? 95 : 35),
      step: cap.meta.step ?? (capUnit === 'F' ? 1 : 0.5),
      deviceLimits: device.climateLimits,
      houseLimits: snapshot.climateLimits,
      // Card-free climate targets stay within configured limits for everyone; exceeding them asks on a card.
      isOwner: false,
    });
    return resolved.ok;
  }

  if (asker.viewer.role === 'owner') return true;
  return viewerCanActCapability(asker.viewer, cap, action, effectiveLimits, tempUnits);
}

/** Resolves an ambiguous `toggle` into concrete `turn_on` or `turn_off` at card ask time. */
function resolveToggleForCard(ctx: ToolContext, cap: HouseCapability): HouseEverydayAction {
  let isOn: boolean | null = typeof cap.state.on === 'boolean' ? cap.state.on : null;
  if (cap.source.engine === 'homeassistant' && cap.source.entityId) {
    const svc = houseServiceFor(ctx.services);
    const raw = svc.ha.rawStateOf(cap.source.sourceId, cap.source.entityId);
    if (raw) {
      const s = raw.s.toLowerCase();
      if (s === 'on') isOn = true;
      else if (s === 'off') isOn = false;
    }
  }
  if (isOn === true) return { kind: 'turn_off' };
  if (isOn === false) return { kind: 'turn_on' };
  throw badRequest(
    `Cannot toggle ${cap.name} because its current state is unknown; ask to turn it on or off instead.`,
  );
}

/** Pre-validates an assistant approval target as the owner so invalid/Look-only actions refuse before asking. */
async function precheckApprovalTarget(
  ctx: ToolContext,
  params: {
    op: 'house.act' | 'house.door';
    deviceId: string;
    capabilityId: string;
    action: HouseEverydayAction | HouseDoorCommand;
  },
): Promise<{ expectedCallTarget: string | null; sourceName: string }> {
  const checked = await validateHouseActionTarget(ctx.services.db, {
    burrowId: ctx.burrowId,
    actorId: ctx.agentId,
    viewer: { role: 'owner' },
    op: params.op,
    deviceId: params.deviceId,
    capabilityId: params.capabilityId,
    action: params.action,
  });
  const svc = houseServiceFor(ctx.services);
  const health = svc.sourceHealthFor(checked.src.id, checked.src.engine);
  if (health && !health.answering) {
    throw badRequest(`${checked.src.name} is not answering just now.`);
  }

  let expectedCallTarget: string | null = null;
  if (checked.src.engine === 'homeassistant') {
    if (!checked.src.connectionId || !checked.cap.entityId) {
      throw badRequest('This device has no Home Assistant entity.');
    }
    const [conn] = await ctx.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, checked.src.connectionId));
    const writable = assertHaWritable(conn);
    expectedCallTarget = callTarget(writable);

    const rawState = svc.ha.rawStateOf(checked.src.id, checked.cap.entityId);
    planHouseHaCall({
      entityId: checked.cap.entityId,
      capabilityKind: checked.cap.kind,
      doorKind: checked.classification.doorKind,
      name: checked.cap.name,
      state: rawState ? { s: rawState.s, a: rawState.a } : null,
      action: params.action,
      deviceClimateLimits: checked.deviceLimits,
      houseClimateLimits: checked.houseLimits,
      isOwner: true,
      targetTemperatureUnit:
        params.action.kind === 'set_temperature'
          ? (params.action.unit ?? checked.house.temperatureUnit)
          : checked.house.temperatureUnit,
      temperatureUnit: checked.capabilityUnit,
      haPlatform: checked.cap.meta.haPlatform,
      mediaSources: checked.cap.meta.mediaSources,
    });
  }

  return { expectedCallTarget, sourceName: checked.src.name };
}

const houseOverviewHandler: ToolHandler<'house_overview'> = async (ctx): Promise<HouseOverviewToolOutput> => {
  const asker = await resolveHouseAsker(ctx.services.db, ctx.burrowId, ctx.dispatch);
  if (!asker) throw notFound('House');

  const snapshot = await loadHouseSnapshot(ctx.services, ctx.burrowId);
  if (!snapshot) throw notFound('House');

  const overview = projectOverview(snapshot, asker.viewer, []);
  if (!overview) throw notFound('House');

  const rooms = overview.groups.flatMap((g) => g.rooms.map((r) => toToolRoomSummary(r, g.name)));
  const doors = overview.doors ? [...overview.doors] : null;
  const technical = overview.technical ? overview.technical.map(toToolTechnicalSummary) : null;
  const scenePage = projectScenes(snapshot, asker.viewer, { limit: 40 });
  const scenes = scenePage ? scenePage.scenes.map(toToolSceneSummary) : [];

  const out: HouseOverviewToolOutput = {
    status: 'ok',
    houseName: overview.name,
    temperatureUnit: overview.temperatureUnit ?? snapshot.temperatureUnit ?? 'C',
    summary: overview.summary,
    rooms,
    doors,
    technical,
    scenes,
    sourcesNotAnswering: overview.sourcesNotAnswering,
    ...(scenePage && scenePage.nextCursor !== null ? { truncated: true } : {}),
  };

  let truncated = out.truncated === true;
  if (byteSize(out) > HOUSE_TOOL_MAX_BYTES && out.technical) {
    while (out.technical.length > 0 && byteSize({ ...out, truncated: true }) > HOUSE_TOOL_MAX_BYTES) {
      out.technical.pop();
      truncated = true;
    }
  }
  if (byteSize(out) > HOUSE_TOOL_MAX_BYTES) {
    while (out.scenes.length > 0 && byteSize({ ...out, truncated: true }) > HOUSE_TOOL_MAX_BYTES) {
      out.scenes.pop();
      truncated = true;
    }
  }
  if (byteSize(out) > HOUSE_TOOL_MAX_BYTES && out.doors) {
    while (out.doors.length > 0 && byteSize({ ...out, truncated: true }) > HOUSE_TOOL_MAX_BYTES) {
      out.doors.pop();
      truncated = true;
    }
  }
  if (byteSize(out) > HOUSE_TOOL_MAX_BYTES) {
    while (out.rooms.length > 0 && byteSize({ ...out, truncated: true }) > HOUSE_TOOL_MAX_BYTES) {
      out.rooms.pop();
      truncated = true;
    }
  }
  if (truncated) out.truncated = true;

  return out;
};

/**
 * Trims a `house_room` tool reply to fit inside `maxBytes`, recomputing `nextCursor` from the last
 * kept device whenever any device is dropped so pagination never skips devices.
 */
export function trimHouseRoomOutput(
  out: HouseRoomToolOutput,
  devicesById: ReadonlyMap<string, Pick<HouseDevice, 'id' | 'name' | 'position'>>,
  maxBytes: number = HOUSE_TOOL_MAX_BYTES,
): HouseRoomToolOutput {
  while (out.scenes.length > 0 && byteSize(out) > maxBytes) {
    out.scenes.pop();
  }
  while (out.devices.length > 1 && byteSize(out) > maxBytes) {
    out.devices.pop();
    const last = out.devices[out.devices.length - 1];
    const raw = last ? devicesById.get(last.id) : undefined;
    if (raw) {
      out.nextCursor = encodeHouseRoomCursor({
        position: raw.position ?? 0,
        name: raw.name,
        id: raw.id,
      });
    }
  }
  return out;
}

/**
 * Trims a `house_scene_run` tool reply to fit inside `maxBytes` (48 KiB), dropping per-action
 * details first and then dropping completed results before failed ones while marking `truncated`.
 */
export function trimHouseSceneRunOutput(
  out: HouseSceneRunToolOutput,
  maxBytes: number = HOUSE_TOOL_MAX_BYTES,
): HouseSceneRunToolOutput {
  if (out.status !== 'ok') return out;
  if (byteSize(out) <= maxBytes) return out;

  const trimmed = {
    ...out,
    result: {
      ...out.result,
      results: out.result.results.map((entry) => ({ ...entry })),
    },
    truncated: true,
  };

  for (let i = trimmed.result.results.length - 1; i >= 0 && byteSize(trimmed) > maxBytes; i--) {
    const entry = trimmed.result.results[i];
    if (entry && entry.detail !== null) {
      entry.detail = null;
    }
  }

  // Prefer keeping failed / unconfirmed entries when dropping results to fit the budget.
  for (let i = trimmed.result.results.length - 1; i >= 0 && byteSize(trimmed) > maxBytes; i--) {
    const entry = trimmed.result.results[i];
    if (entry?.outcome === 'done') {
      trimmed.result.results.splice(i, 1);
    }
  }

  while (trimmed.result.results.length > 0 && byteSize(trimmed) > maxBytes) {
    trimmed.result.results.pop();
  }

  return trimmed;
}

const houseRoomHandler: ToolHandler<'house_room'> = async (ctx, input): Promise<HouseRoomToolOutput> => {
  const asker = await resolveHouseAsker(ctx.services.db, ctx.burrowId, ctx.dispatch);
  if (!asker) throw notFound('Room');

  if (input.cursor !== undefined && !decodeHouseRoomCursor(input.cursor)) {
    throw badRequest('Invalid room page cursor.');
  }

  const initial = await loadHouseSnapshot(ctx.services, ctx.burrowId);
  if (!initial) throw notFound('Room');

  const matched = findVisibleRoom(initial, asker.viewer, input.room);
  const snapshot = await loadHouseSnapshot(ctx.services, ctx.burrowId, {
    resolveCausesForRoomId: matched.room.id,
  });
  if (!snapshot) throw notFound('Room');

  const detail = projectRoom(snapshot, matched.room.id, asker.viewer, {
    cursor: input.cursor,
    limit: input.limit ?? 40,
    includeScenes: true,
  });
  if (!detail) throw notFound('Room');

  const devices = [...detail.devices];
  const scenes = (detail.scenes ?? []).map(toToolSceneSummary);
  const out: HouseRoomToolOutput = {
    status: 'ok',
    room: toToolRoomSummary(detail.room, matched.groupName),
    devices,
    totalDevices: detail.totalDevices ?? devices.length,
    nextCursor: detail.nextCursor ?? null,
    scenes,
    sourcesNotAnswering: detail.sourcesNotAnswering,
  };

  const devicesById = new Map(snapshot.devices.map((d) => [d.id, d]));
  return trimHouseRoomOutput(out, devicesById);
};

const houseDeviceHandler: ToolHandler<'house_device'> = async (
  ctx,
  input,
): Promise<HouseDeviceToolOutput> => {
  const asker = await resolveHouseAsker(ctx.services.db, ctx.burrowId, ctx.dispatch);
  if (!asker) throw notFound('Device');

  if (input.cursor !== undefined && !/^\d+$/.test(input.cursor)) {
    throw badRequest('Invalid device page cursor.');
  }
  const offset = input.cursor ? Number.parseInt(input.cursor, 10) : 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw badRequest('Invalid device page cursor.');
  }

  const snapshot = await loadHouseSnapshot(ctx.services, ctx.burrowId);
  if (!snapshot) throw notFound('Device');

  const matched = findVisibleDevice(snapshot, asker.viewer, input.device, {
    roomQuery: input.room,
  });
  const detail = projectDeviceDetail(snapshot, matched.device.id, asker.viewer, {
    offset,
    limit: input.limit ?? 40,
  });
  if (!detail) throw notFound('Device');

  const readings = [...detail.allReadings];
  const out: HouseDeviceToolOutput = {
    status: 'ok',
    device: detail.device,
    roomName: matched.roomName,
    readings,
    totalReadings: detail.totalReadings,
    nextCursor: detail.nextCursor,
    sourcesNotAnswering: detail.sourcesNotAnswering,
  };

  while (out.readings.length > 1 && byteSize(out) > HOUSE_TOOL_MAX_BYTES) {
    out.readings.pop();
    out.nextCursor = String(offset + out.readings.length);
  }
  return out;
};

function buildEverydayActionFromToolInput(input: {
  action:
    | 'toggle'
    | 'turn_on'
    | 'turn_off'
    | 'set_brightness'
    | 'set_color_temp'
    | 'set_color'
    | 'set_cover'
    | 'set_temperature'
    | 'set_climate_mode'
    | 'press'
    | 'activate_scene'
    | 'set_value';
  brightness?: number;
  colorTempK?: number;
  rgb?: number[];
  position?: number;
  tilt?: number;
  command?: 'open' | 'close' | 'stop';
  temperature?: number;
  unit?: 'C' | 'F';
  mode?: string;
  value?: number | string;
}): HouseEverydayAction {
  let raw: unknown;
  switch (input.action) {
    case 'toggle':
    case 'turn_off':
    case 'press':
    case 'activate_scene':
      raw = { kind: input.action };
      break;
    case 'turn_on':
      raw = {
        kind: 'turn_on',
        ...(input.brightness !== undefined ? { brightness: input.brightness } : {}),
        ...(input.colorTempK !== undefined ? { colorTempK: input.colorTempK } : {}),
        ...(input.rgb !== undefined ? { rgb: input.rgb } : {}),
      };
      break;
    case 'set_brightness':
      raw = { kind: 'set_brightness', brightness: input.brightness };
      break;
    case 'set_color_temp':
      raw = { kind: 'set_color_temp', colorTempK: input.colorTempK };
      break;
    case 'set_color':
      raw = { kind: 'set_color', rgb: input.rgb };
      break;
    case 'set_cover':
      raw = {
        kind: 'set_cover',
        ...(input.position !== undefined ? { position: input.position } : {}),
        ...(input.tilt !== undefined ? { tilt: input.tilt } : {}),
        ...(input.command !== undefined ? { command: input.command } : {}),
      };
      break;
    case 'set_temperature':
      raw = {
        kind: 'set_temperature',
        temperature: input.temperature,
        ...(input.unit !== undefined ? { unit: input.unit } : {}),
      };
      break;
    case 'set_climate_mode':
      raw = { kind: 'set_climate_mode', mode: input.mode };
      break;
    case 'set_value':
      raw = { kind: 'set_value', value: input.value };
      break;
    default:
      throw badRequest(`Unsupported House action: ${String(input.action)}.`);
  }
  const parsed = HouseEverydayAction.safeParse(raw);
  if (!parsed.success) {
    throw badRequest(`Missing or invalid parameters for ${input.action}.`);
  }
  return parsed.data;
}

const houseActHandler: ToolHandler<'house_act'> = async (ctx, input) => {
  const asker = await resolveHouseAsker(ctx.services.db, ctx.burrowId, ctx.dispatch);
  if (!asker) throw notFound('House');

  const action = buildEverydayActionFromToolInput(input);

  const snapshot = await loadHouseSnapshot(ctx.services, ctx.burrowId);
  if (!snapshot) throw notFound('House');

  const matched = findVisibleDevice(snapshot, asker.viewer, input.device, {
    roomQuery: input.room,
  });
  const cap = findCapabilityOnDevice(
    matched,
    input.capability,
    (c) => c.meta.doorKind == null && everydayActionFitsCapability(c, action),
    `${matched.device.name} has no control that supports ${action.kind}.`,
  );

  if (cap.meta.doorKind != null) {
    if (asker.viewer.role === 'owner' || asker.viewer.permissions.doors) {
      throw badRequest('Door, lock, gate, and alarm controls must use house_door.');
    }
    throw notFound('Device');
  }

  if (canAskerActDirectly(snapshot, asker, matched.device, cap, action)) {
    const res = await ctx.services.pipeline.commit(
      houseAct,
      {
        deviceId: matched.device.id,
        capabilityId: cap.id,
        action,
      },
      {
        burrowId: ctx.burrowId,
        actorId: asker.principalId,
        onBehalfOf: ctx.onBehalfOf,
      },
    );
    return toOutcome(res, (r) => ({
      deviceId: matched.device.id,
      deviceName: matched.device.name,
      capabilityId: cap.id,
      capabilityKind: cap.kind,
      result: r,
    }));
  }

  // Resolve toggle to concrete turn_on / turn_off at ask time so the approval card states exactly what happens.
  const cardAction = action.kind === 'toggle' ? resolveToggleForCard(ctx, cap) : action;

  // Validate as owner before asking so invalid or Look-only actions fail immediately without posting a card.
  const precheck = await precheckApprovalTarget(ctx, {
    op: 'house.act',
    deviceId: matched.device.id,
    capabilityId: cap.id,
    action: cardAction,
  });
  const askerRow = await loadPrincipalRow(ctx.services.db, asker.principalId);
  const title = describeEverydayAction(matched.device.name, cap, cardAction, snapshot.temperatureUnit ?? 'C');
  const whereLabel = matched.roomName ? `House · ${matched.roomName}` : 'House';
  const isDoorDeviceControl =
    cap.actedWith === 'doors' || (matched.device.ownerSetClass && matched.device.deviceClass === 'door');
  const reason = isDoorDeviceControl
    ? ('door_control' as const)
    : !asker.ownTurn
      ? ('non_own_turn' as const)
      : asker.viewer.role === 'owner'
        ? ('owner_control' as const)
        : ('member_permission' as const);

  const res = await ctx.services.pipeline.commit(
    houseAssistantAct,
    {
      deviceId: matched.device.id,
      capabilityId: cap.id,
      action: cardAction,
      reason,
      conversationId: ctx.dispatch.conversationId ?? null,
      expectedCallTarget: precheck.expectedCallTarget,
      title: title.slice(0, 160),
      whereLabel: whereLabel.slice(0, 120),
      whatHappens: [`${title} through ${precheck.sourceName}.`],
      askerName: askerRow && asker.viewer.role !== 'owner' ? shortName(askerRow) : null,
      sourceName: precheck.sourceName,
    },
    {
      burrowId: ctx.burrowId,
      actorId: ctx.agentId,
      onBehalfOf: ctx.onBehalfOf,
    },
  );
  return toOutcome(res, () => ({
    deviceId: matched.device.id,
    deviceName: matched.device.name,
    capabilityId: cap.id,
    capabilityKind: cap.kind,
    result: { actionId: '', outcome: 'not_confirmed' as const, errorCode: null, detail: null },
  }));
};

const houseSceneRunHandler: ToolHandler<'house_scene_run'> = async (ctx, input) => {
  const asker = await resolveHouseAsker(ctx.services.db, ctx.burrowId, ctx.dispatch);
  if (!asker) throw notFound('Scene');
  if (asker.viewer.role !== 'owner' && !asker.viewer.permissions.use) throw notFound('Scene');

  const snapshot = await loadHouseSnapshot(ctx.services, ctx.burrowId);
  if (!snapshot) throw notFound('Scene');

  const matched = findVisibleScene(snapshot, asker.viewer, input.scene, input.room);

  // Inside the person's own turn (or their schedule / approval follow-up), every visible scene runs directly.
  if (asker.ownTurn) {
    const res = await ctx.services.pipeline.commit(
      houseSceneRun,
      { sceneId: matched.id },
      {
        burrowId: ctx.burrowId,
        actorId: asker.principalId,
        onBehalfOf: ctx.onBehalfOf,
      },
    );
    return trimHouseSceneRunOutput(
      toOutcome(res, (r) => ({
        sceneId: r.sceneId,
        sceneName: matched.name,
        roomName: matched.roomName,
        ...(matched.builtIn ? { builtIn: matched.builtIn } : {}),
        result: r,
      })),
    );
  }

  // Outside a person's own turn (look, notify, task_finished, etc.), ask the owner on a card first.
  const askerRow = await loadPrincipalRow(ctx.services.db, asker.principalId);
  const title =
    matched.builtIn === 'all_off' && matched.roomName
      ? `Run All off in ${matched.roomName}`
      : matched.roomName
        ? `Run scene ${matched.name} in ${matched.roomName}`
        : `Run scene ${matched.name}`;
  const whereLabel = matched.roomName ? `House · ${matched.roomName}` : 'House';
  const capabilityIds = matched.actions.map((a) => a.capabilityId);
  const countWord = capabilityIds.length === 1 ? '1 control' : `${capabilityIds.length} controls`;

  const res = await ctx.services.pipeline.commit(
    houseAssistantSceneRun,
    {
      sceneId: matched.id,
      capabilityIds,
      conversationId: ctx.dispatch.conversationId ?? null,
      title: title.slice(0, 160),
      whereLabel: whereLabel.slice(0, 120),
      whatHappens: [`${title} (${countWord}).`],
      askerName: askerRow && asker.viewer.role !== 'owner' ? shortName(askerRow) : null,
    },
    {
      burrowId: ctx.burrowId,
      actorId: ctx.agentId,
      onBehalfOf: ctx.onBehalfOf,
    },
  );
  return toOutcome(res, () => ({
    sceneId: matched.id,
    sceneName: matched.name,
    roomName: matched.roomName,
    ...(matched.builtIn ? { builtIn: matched.builtIn } : {}),
    result: { sceneId: matched.id, outcome: 'not_confirmed' as const, results: [] },
  }));
};

const houseDoorHandler: ToolHandler<'house_door'> = async (ctx, input) => {
  const asker = await resolveHouseAsker(ctx.services.db, ctx.burrowId, ctx.dispatch);
  if (!asker) throw notFound('Door');
  if (asker.viewer.role !== 'owner' && !asker.viewer.permissions.doors) throw notFound('Door');

  const snapshot = await loadHouseSnapshot(ctx.services, ctx.burrowId);
  if (!snapshot) throw notFound('Door');

  const matched = findVisibleDevice(snapshot, asker.viewer, input.device, {
    roomQuery: input.room,
    doorsOnly: true,
  });
  const cap = findCapabilityOnDevice(
    matched,
    input.capability,
    (c) => c.meta.doorKind != null,
    `${matched.device.name} has no door, lock, gate, or alarm control.`,
  );
  const doorKind = cap.meta.doorKind;
  if (!doorKind) {
    throw badRequest(`${cap.name} is not a door, lock, gate, or alarm control.`);
  }

  const doorAction: HouseDoorCommand = { kind: 'door', command: input.command };
  const precheck = await precheckApprovalTarget(ctx, {
    op: 'house.door',
    deviceId: matched.device.id,
    capabilityId: cap.id,
    action: doorAction,
  });
  const askerRow = await loadPrincipalRow(ctx.services.db, asker.principalId);
  const title = describeDoorAction(matched.device, cap, doorAction);
  const whereLabel = matched.roomName ? `House · ${matched.roomName}` : 'House';

  const res = await ctx.services.pipeline.commit(
    houseAssistantDoor,
    {
      deviceId: matched.device.id,
      capabilityId: cap.id,
      action: doorAction,
      conversationId: ctx.dispatch.conversationId ?? null,
      expectedCallTarget: precheck.expectedCallTarget,
      title: title.slice(0, 160),
      whereLabel: whereLabel.slice(0, 120),
      whatHappens: [`${title} through ${precheck.sourceName}.`],
      askerName: askerRow && asker.viewer.role !== 'owner' ? shortName(askerRow) : null,
      sourceName: precheck.sourceName,
    },
    {
      burrowId: ctx.burrowId,
      actorId: ctx.agentId,
      onBehalfOf: ctx.onBehalfOf,
    },
  );
  return toOutcome(res, () => ({
    deviceId: matched.device.id,
    deviceName: matched.device.name,
    capabilityId: cap.id,
    doorKind,
  }));
};

export const HOUSE_TOOL_HANDLERS = {
  house_overview: houseOverviewHandler,
  house_room: houseRoomHandler,
  house_device: houseDeviceHandler,
  house_act: houseActHandler,
  house_scene_run: houseSceneRunHandler,
  house_door: houseDoorHandler,
} satisfies {
  house_overview: ToolHandler<'house_overview'>;
  house_room: ToolHandler<'house_room'>;
  house_device: ToolHandler<'house_device'>;
  house_act: ToolHandler<'house_act'>;
  house_scene_run: ToolHandler<'house_scene_run'>;
  house_door: ToolHandler<'house_door'>;
};
