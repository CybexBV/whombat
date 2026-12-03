/**
 * Dusty's Whombat House MCP tool handlers (`house_overview`, `house_room`, `house_device`, `house_act`,
 * `house_scene_run`, `house_door`).
 *
 * Rules:
 * - Reads show the asker exactly what House shows them (viewer projection; hidden/unpermitted items are not found).
 * - Changes the asker's own House permissions allow run directly as their own tap (`actorId: asker.principalId`),
 *   without an approval card (including for Ask/capped members whose House permissions allow that tap or scene).
 * - Door, lock, gate, and alarm actions through `house_door` always ask the owner on an approval card.
 * - Changes on visible non-door devices that go beyond a member's House permissions ask the owner on an approval card.
 * - Every tool reply is short, structured, and capped well below the 64 KiB session message limit (48 KiB).
 */
import {
  type AuditKeyRef,
  buildRoomAllOffScene,
  decodeHouseRoomCursor,
  effectiveClimateLimits,
  HOUSE_TOOL_MAX_BYTES,
  type HouseCapability,
  type HouseDevice,
  type HouseDeviceToolOutput,
  type HouseDoorCommand,
  HouseEverydayAction,
  type HouseOverviewToolOutput,
  type HouseRoomSummary,
  type HouseRoomToolOutput,
  type HouseSnapshot,
  type HouseTechnicalDevice,
  type HouseToolRoomSummary,
  type HouseToolSceneSummary,
  type HouseToolTechnicalSummary,
  type HouseViewer,
  indexSnapshotForScenes,
  type ProjectedHouseScene,
  parseTempUnit,
  projectDeviceDetail,
  projectOverview,
  projectRoom,
  projectScenes,
  projectStoredScene,
  resolveClimateTarget,
  utf8ByteLength,
  viewerCanActCapability,
  viewerCanSeeCapability,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { CommitResult } from '../commit/types';
import { callTarget } from '../connections/call-target';
import type { Db } from '../db/client';
import { catalogConnections, houses, searchAnswers } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { badRequest, notFound } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import { loadMessageRow } from '../read/messages';
import { loadPrincipalRow, shortName } from '../read/principals';
import type { DispatchRow } from '../runtime/context';
import { outsidersTurn } from '../runtime/person';
import { assertHaWritable, planHouseHaCall } from '../things/kinds/home/ha-plan';
import { houseViewerForPrincipal } from './access';
import { houseAct, validateHouseActionTarget } from './commands-actions';
import { houseAssistantAct, houseAssistantDoor } from './commands-assistant';
import { houseSceneRun } from './commands-scenes';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

export interface HouseAsker {
  principalId: string;
  viewer: HouseViewer;
  capped: boolean;
}

export interface HouseToolsAccess {
  see: boolean;
  use: boolean;
  doors: boolean;
}

const NON_HOUSE_TRIGGERS = new Set(['automation', 'ahead', 'update_note', 'feedback']);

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

/**
 * Resolves the person asking for a turn and their House viewer permissions, or null when House tools
 * are unavailable in this turn (no house, outsiders' turn, automation step, Finance turn, or no House access).
 */
export async function resolveHouseAsker(
  db: Db,
  burrowId: string,
  dispatch: DispatchRow | undefined,
): Promise<HouseAsker | null> {
  if (!dispatch) return null;
  if (dispatch.finance || outsidersTurn(dispatch)) return null;
  if (NON_HOUSE_TRIGGERS.has(dispatch.trigger)) return null;
  if (dispatch.onBehalfOfAccountId === null) return null;

  const [house] = await db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return null;

  let askerPrincipalId: string | null = dispatch.askedById ?? null;
  if (!askerPrincipalId && dispatch.search) {
    const [answer] = await db
      .select({ askedById: searchAnswers.askedById })
      .from(searchAnswers)
      .where(eq(searchAnswers.id, dispatch.search.answerId));
    askerPrincipalId = answer?.askedById ?? null;
  }
  if (!askerPrincipalId && dispatch.messageId) {
    const message = await loadMessageRow(db, dispatch.messageId);
    if (message && message.authorId !== dispatch.agentId) {
      const author = await loadPrincipalRow(db, message.authorId);
      if (author?.kind === 'person') askerPrincipalId = author.id;
    }
  }
  if (!askerPrincipalId && !dispatch.capped) {
    askerPrincipalId = (await thePerson(db, burrowId))?.id ?? null;
  }
  if (!askerPrincipalId) return null;

  const viewer = await houseViewerForPrincipal(db, burrowId, askerPrincipalId);
  if (!viewer) return null;
  // A capped turn must never elevate to the owner's standing.
  if (dispatch.capped && viewer.role === 'owner') return null;

  return { principalId: askerPrincipalId, viewer, capped: dispatch.capped };
}

/** Computes which House tool tiers are served for a turn (`ServedSelection.house`). */
export async function houseToolsAccessForDispatch(
  db: Db,
  burrowId: string,
  dispatch: DispatchRow | undefined,
): Promise<HouseToolsAccess | undefined> {
  const asker = await resolveHouseAsker(db, burrowId, dispatch);
  if (!asker) return undefined;
  if (asker.viewer.role === 'owner') return { see: true, use: true, doors: true };
  return {
    see: asker.viewer.permissions.see,
    use: asker.viewer.permissions.use,
    doors: asker.viewer.permissions.doors,
  };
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

function toToolSceneSummary(scene: ProjectedHouseScene): HouseToolSceneSummary {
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

function collectVisibleDevices(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  roomIdFilter?: string,
): VisibleDeviceMatch[] {
  const roomById = new Map(snapshot.rooms.map((r) => [r.id, r]));
  const out: VisibleDeviceMatch[] = [];

  for (const dev of snapshot.devices) {
    if (dev.hidden || dev.gone) continue;
    if (roomIdFilter !== undefined && dev.roomId !== roomIdFilter) continue;
    if (viewer.role !== 'owner') {
      if (dev.placement === 'unplaced' || dev.placement === 'technical') continue;
      if (dev.ownerSetClass && dev.deviceClass !== 'everyday') continue;
    }
    const visibleCaps = dev.capabilities.filter((c) => viewerCanSeeCapability(viewer, c));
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

function describeEverydayAction(
  deviceName: string,
  action: HouseEverydayAction,
  houseUnit: 'C' | 'F',
): string {
  switch (action.kind) {
    case 'toggle':
      return `Toggle ${deviceName}`;
    case 'turn_on':
      return action.brightness !== undefined
        ? `Turn on ${deviceName} at ${Math.round(action.brightness)}%`
        : `Turn on ${deviceName}`;
    case 'turn_off':
      return `Turn off ${deviceName}`;
    case 'set_brightness':
      return `Set ${deviceName} to ${Math.round(action.brightness)}%`;
    case 'set_color_temp':
      return `Set ${deviceName} to ${Math.round(action.colorTempK)}K`;
    case 'set_color':
      return `Change ${deviceName} colour`;
    case 'set_cover':
      if (action.position !== undefined) return `Set ${deviceName} to ${Math.round(action.position)}%`;
      if (action.tilt !== undefined) return `Set ${deviceName} tilt to ${Math.round(action.tilt)}%`;
      return `${action.command === 'open' ? 'Open' : action.command === 'close' ? 'Close' : 'Stop'} ${deviceName}`;
    case 'set_temperature':
      return `Set ${deviceName} to ${action.temperature}°${action.unit ?? houseUnit}`;
    case 'set_climate_mode':
      return `Set ${deviceName} mode to ${action.mode}`;
    case 'press':
      return `Press ${deviceName}`;
    case 'activate_scene':
      return `Start ${deviceName}`;
    case 'set_value':
      return `Set ${deviceName} to ${String(action.value)}`;
  }
}

function describeDoorAction(deviceName: string, action: HouseDoorCommand): string {
  switch (action.command) {
    case 'lock':
      return `Lock ${deviceName}`;
    case 'unlock':
      return `Unlock ${deviceName}`;
    case 'open':
      return `Open ${deviceName}`;
    case 'close':
      return `Close ${deviceName}`;
    case 'stop':
      return `Stop ${deviceName}`;
    case 'arm_home':
      return `Arm ${deviceName} at home`;
    case 'arm_away':
      return `Arm ${deviceName} away`;
    case 'disarm':
      return `Disarm ${deviceName}`;
  }
}

function canAskerActDirectly(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  device: HouseDevice,
  cap: HouseCapability,
  action: HouseEverydayAction,
): boolean {
  if (viewer.role === 'owner') return true;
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
    if (!viewerCanActCapability(viewer, cap, undefined, effectiveLimits, tempUnits)) return false;
    const resolved = resolveClimateTarget({
      target: action.temperature,
      targetUnit: action.unit ?? houseUnit,
      sourceUnit: capUnit,
      deviceMin: cap.meta.min ?? (capUnit === 'F' ? 45 : 7),
      deviceMax: cap.meta.max ?? (capUnit === 'F' ? 95 : 35),
      step: cap.meta.step ?? (capUnit === 'F' ? 1 : 0.5),
      deviceLimits: device.climateLimits,
      houseLimits: snapshot.climateLimits,
      isOwner: false,
    });
    return resolved.ok;
  }

  return viewerCanActCapability(viewer, cap, action, effectiveLimits, tempUnits);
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

  while (out.scenes.length > 0 && byteSize(out) > HOUSE_TOOL_MAX_BYTES) {
    out.scenes.pop();
  }
  while (out.devices.length > 1 && byteSize(out) > HOUSE_TOOL_MAX_BYTES) {
    out.devices.pop();
  }
  return out;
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

  if (canAskerActDirectly(snapshot, asker.viewer, matched.device, cap, action)) {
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

  // Beyond the member's House permissions on a visible device: validate as owner, then ask the owner on a card.
  const precheck = await precheckApprovalTarget(ctx, {
    op: 'house.act',
    deviceId: matched.device.id,
    capabilityId: cap.id,
    action,
  });
  const askerRow = await loadPrincipalRow(ctx.services.db, asker.principalId);
  const title = describeEverydayAction(matched.device.name, action, snapshot.temperatureUnit ?? 'C');
  const whereLabel = matched.roomName ? `House · ${matched.roomName}` : 'House';

  const res = await ctx.services.pipeline.commit(
    houseAssistantAct,
    {
      deviceId: matched.device.id,
      capabilityId: cap.id,
      action,
      conversationId: ctx.dispatch.conversationId ?? null,
      expectedCallTarget: precheck.expectedCallTarget,
      title: title.slice(0, 160),
      whereLabel: whereLabel.slice(0, 120),
      whatHappens: [`${title} through ${precheck.sourceName}.`],
      askerName: askerRow ? shortName(askerRow) : null,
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

  // Every visible scene is already permitted in full for `asker.viewer`: run directly as their own tap.
  const res = await ctx.services.pipeline.commit(
    houseSceneRun,
    { sceneId: matched.id },
    {
      burrowId: ctx.burrowId,
      actorId: asker.principalId,
      onBehalfOf: ctx.onBehalfOf,
    },
  );
  return toOutcome(res, (r) => ({
    sceneId: r.sceneId,
    sceneName: matched.name,
    roomName: matched.roomName,
    ...(matched.builtIn ? { builtIn: matched.builtIn } : {}),
    result: r,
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
  const title = describeDoorAction(matched.device.name, doorAction);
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
