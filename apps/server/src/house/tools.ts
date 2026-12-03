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
  type DispatchTrigger,
  decodeHouseRoomCursor,
  effectiveClimateLimits,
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
import { and, eq } from 'drizzle-orm';
import type { CommitResult } from '../commit/types';
import { callTarget } from '../connections/call-target';
import type { Db } from '../db/client';
import { agentSchedules, catalogConnections, dispatches, houses, searchAnswers } from '../db/schema/index';
import { badRequest, notFound } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import { loadPrincipalRow, shortName } from '../read/principals';
import type { DispatchRow } from '../runtime/context';
import { outsidersTurn } from '../runtime/person';
import { assertHaWritable, planHouseHaCall } from '../things/kinds/home/ha-plan';
import { houseViewerForPrincipal } from './access';
import { houseAct, validateHouseActionTarget } from './commands-actions';
import { houseAssistantAct, houseAssistantDoor, houseAssistantSceneRun } from './commands-assistant';
import { houseSceneRun } from './commands-scenes';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

export interface HouseAsker {
  principalId: string;
  viewer: HouseViewer;
  capped: boolean;
  /** True only in a person's own chat turn (or a schedule created in one); other turns always ask on a card. */
  ownTurn: boolean;
}

export interface HouseToolsAccess {
  see: boolean;
  use: boolean;
  doors: boolean;
}

const NON_HOUSE_TRIGGERS = new Set(['automation', 'ahead', 'update_note', 'feedback']);

/** Turn triggers started directly by a person in chat (mirrors Finance's own-turn triggers). */
const HOUSE_OWN_TURN_TRIGGERS: ReadonlySet<DispatchTrigger> = new Set<DispatchTrigger>([
  'dm',
  'mention',
  'expand',
  'retry',
  'approval_granted',
  'approval_declined',
]);

/** Maximum hops when following a `retry` chain back to its originating turn. */
const RETRY_DEPTH = 8;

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

/** Follows a retry chain back to the originating turn; returns null if broken or deeper than `RETRY_DEPTH`. */
async function originTurnOf(db: Db, turn: DispatchRow): Promise<DispatchRow | null> {
  let current: DispatchRow = turn;
  for (let i = 0; i < RETRY_DEPTH && current.trigger === 'retry'; i++) {
    if (!current.retryOfId) return null;
    const [earlier] = await db.select().from(dispatches).where(eq(dispatches.id, current.retryOfId));
    if (!earlier || earlier.agentId !== turn.agentId || earlier.conversationId !== turn.conversationId) {
      return null;
    }
    current = earlier;
  }
  return current.trigger === 'retry' ? null : current;
}

/** Resolves a person principal id explicitly recorded on `turn` (or its DM conversation); never defaults to the owner. */
async function recordedAskerOfTurn(
  db: Db,
  turn: DispatchRow,
  origin: DispatchRow,
  accountId: string,
): Promise<string | null> {
  if (turn.askedById) return turn.askedById;
  if (origin.askedById) return origin.askedById;

  const search = turn.search ?? origin.search;
  if (search) {
    const [answer] = await db
      .select({ askedById: searchAnswers.askedById })
      .from(searchAnswers)
      .where(eq(searchAnswers.id, search.answerId));
    if (answer?.askedById) return answer.askedById;
  }

  for (const msgId of [turn.messageId, origin.messageId]) {
    if (!msgId) continue;
    const message = await loadMessageRow(db, msgId);
    if (message && message.authorId !== turn.agentId) {
      const author = await loadPrincipalRow(db, message.authorId);
      if (author?.kind === 'person') return author.id;
    }
  }

  // Only a private DM explicitly names its person (`dmPersonId`) and must match `onBehalfOfAccountId`.
  if (!turn.capped && !origin.capped) {
    const conv = await loadConversationRow(db, origin.conversationId);
    if (conv?.kind === 'dm' && conv.dmPersonId) {
      const dmPerson = await loadPrincipalRow(db, conv.dmPersonId);
      if (dmPerson?.kind === 'person' && dmPerson.memberAccess === null && dmPerson.accountId === accountId) {
        return dmPerson.id;
      }
    }
  }

  return null;
}

/** True when `origin` was started directly by `askerPrincipalId` in chat (not a system/background wake). */
async function isDirectOwnTurn(
  db: Db,
  turn: DispatchRow,
  origin: DispatchRow,
  askerPrincipalId: string,
): Promise<boolean> {
  if (turn.mode !== 'reply' || turn.runId || turn.search) return false;
  if (origin.mode !== 'reply' || origin.runId || origin.search) return false;
  if (!HOUSE_OWN_TURN_TRIGGERS.has(origin.trigger)) return false;
  if (origin.trigger === 'mention' && origin.messageId) {
    const message = await loadMessageRow(db, origin.messageId);
    if (!message || message.authorId !== askerPrincipalId) return false;
  }
  return true;
}

/**
 * Resolves the person asking for a turn and their House viewer permissions, or null when House tools
 * are unavailable in this turn (no house, outsiders' turn, automation step, Finance turn, no recorded asker,
 * or no House access).
 *
 * Sets `ownTurn: true` only for turns started directly by the person (or a schedule created in one); every
 * other trigger (`look`, `notify`, `task_finished`, `t3_thread`, `council`, `delegation`, `run_control`,
 * `undo_requested`, etc.) gets `ownTurn: false` so every write tool asks on an approval card.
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

  const origin = await originTurnOf(db, dispatch);
  if (!origin) return null;

  let askerPrincipalId = await recordedAskerOfTurn(db, dispatch, origin, dispatch.onBehalfOfAccountId);
  let ownTurn = false;

  if (origin.trigger === 'schedule') {
    if (origin.scheduleId) {
      const [sched] = await db
        .select()
        .from(agentSchedules)
        .where(and(eq(agentSchedules.id, origin.scheduleId), eq(agentSchedules.burrowId, burrowId)));
      if (sched?.createdByDispatchId) {
        const [creator] = await db
          .select()
          .from(dispatches)
          .where(eq(dispatches.id, sched.createdByDispatchId));
        if (creator) {
          const creatorOrigin = await originTurnOf(db, creator);
          if (creatorOrigin) {
            if (!askerPrincipalId) {
              askerPrincipalId = await recordedAskerOfTurn(
                db,
                creator,
                creatorOrigin,
                dispatch.onBehalfOfAccountId,
              );
            }
            if (askerPrincipalId && !dispatch.runId && dispatch.mode === 'reply') {
              ownTurn = await isDirectOwnTurn(db, creator, creatorOrigin, askerPrincipalId);
            }
          }
        }
      }
    }
  } else if (askerPrincipalId) {
    ownTurn = await isDirectOwnTurn(db, dispatch, origin, askerPrincipalId);
  }

  // Never fall back to the owner when no asker is recorded on the turn.
  if (!askerPrincipalId) return null;

  const viewer = await houseViewerForPrincipal(db, burrowId, askerPrincipalId);
  if (!viewer) return null;
  // A capped turn must never elevate to the owner's standing.
  if (dispatch.capped && viewer.role === 'owner') return null;

  return { principalId: askerPrincipalId, viewer, capped: dispatch.capped, ownTurn };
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

  // Non-everyday actions (climate mode, buttons, scripts/scenes, raw values) always go through a card.
  if (
    action.kind === 'set_climate_mode' ||
    action.kind === 'press' ||
    action.kind === 'activate_scene' ||
    action.kind === 'set_value'
  ) {
    return false;
  }
  if (action.kind === 'toggle') {
    if (cap.kind !== 'light' && cap.kind !== 'fan' && cap.kind !== 'switch') return false;
  } else if (!sceneActionFitsCapability(cap.kind, action)) {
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

  // Inside the person's own turn (or their schedule), every visible scene runs directly as their own tap.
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
    return toOutcome(res, (r) => ({
      sceneId: r.sceneId,
      sceneName: matched.name,
      roomName: matched.roomName,
      ...(matched.builtIn ? { builtIn: matched.builtIn } : {}),
      result: r,
    }));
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
  const countWord = matched.actionCount === 1 ? '1 control' : `${matched.actionCount} controls`;

  const res = await ctx.services.pipeline.commit(
    houseAssistantSceneRun,
    {
      sceneId: matched.id,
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
