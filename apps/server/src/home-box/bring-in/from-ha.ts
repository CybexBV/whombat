/**
 * The summary through this Whombat's Home Assistant connection. Registries and config entries come over the websocket;
 * KNX comes from the KNX integration's diagnostics (its `knx:` configuration with includes read in, the entities made
 * in Home Assistant's screens and the interface's host), which Home Assistant shows to administrators only;
 * automations and scenes are counted from the states. Nothing here writes to Home Assistant.
 */
import type { HomeAssistantSummary } from '@whombat/home-api';
import { HA_REGISTRY_MAX_BYTES, HaAuthInvalid, type HaCommands } from '../../things/kinds/ha-socket';
import { HaReadError } from './errors';
import { buildSummary, type RawHome } from './summary';

export interface HaReadAccess {
  /**
   * GET a path under Home Assistant's base URL as the connection: the status and the parsed JSON (null when it isn't
   * JSON). Throws `HaReadError('unreachable' | 'refused')` when Home Assistant can't be reached or turns the token away.
   */
  getJson(path: string, maxBytes: number): Promise<{ status: number; json: unknown }>;
  /** A signed-in websocket. */
  socket(): Promise<Pick<HaCommands, 'call' | 'close'>>;
}

const COMMAND_MS = 30_000;
/** All states of a large home, attributes included, stay well under this. */
const STATES_MAX_BYTES = 64 * 1024 * 1024;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function asHaReadError(err: unknown): HaReadError {
  if (err instanceof HaReadError) return err;
  if (err instanceof HaAuthInvalid) return new HaReadError('refused');
  return new HaReadError('unreachable');
}

async function list(
  socket: Pick<HaCommands, 'call'>,
  type: string,
  options: { missingIsEmpty?: boolean } = {},
): Promise<unknown[]> {
  const answer = await socket.call(type, {}, COMMAND_MS);
  if (!answer.success) {
    if (answer.code === 'unauthorized') throw new HaReadError('not_admin');
    // Floors came to Home Assistant in 2024.4; an older one has none.
    if (options.missingIsEmpty && answer.code === 'unknown_command') return [];
    throw new HaReadError('unreachable');
  }
  if (!Array.isArray(answer.result)) throw new HaReadError('unreachable');
  return answer.result;
}

async function readSocket(ha: HaReadAccess) {
  const socket = await ha.socket();
  try {
    const entries = await list(socket, 'config_entries/get');
    const knx = entries.find((e) => isRecord(e) && e.domain === 'knx' && e.state === 'loaded');
    if (!isRecord(knx) || typeof knx.entry_id !== 'string' || knx.entry_id === '')
      throw new HaReadError('no_knx');
    return {
      knxEntryId: knx.entry_id,
      configEntries: entries.filter(isRecord).map((e) => ({ entry_id: e.entry_id, domain: e.domain })),
      areas: await list(socket, 'config/area_registry/list'),
      floors: await list(socket, 'config/floor_registry/list', { missingIsEmpty: true }),
      devices: await list(socket, 'config/device_registry/list'),
      entities: await list(socket, 'config/entity_registry/list'),
    };
  } finally {
    socket.close();
  }
}

/** What the KNX integration's diagnostics say; Home Assistant answers them to administrators only. */
async function readKnxDiagnostics(ha: HaReadAccess, entryId: string) {
  const { status, json } = await ha.getJson(
    `/api/diagnostics/config_entry/${encodeURIComponent(entryId)}`,
    HA_REGISTRY_MAX_BYTES,
  );
  if (status === 401 || status === 403) throw new HaReadError('not_admin');
  if (status !== 200 || !isRecord(json)) throw new HaReadError('unreachable');
  const data = isRecord(json.data) ? json.data : {};
  const entryData = isRecord(data.config_entry_data) ? data.config_entry_data : {};
  return { yaml: data.configuration_yaml ?? null, ui: data.config_store ?? null, host: entryData.host };
}

async function countStates(ha: HaReadAccess) {
  const { status, json } = await ha.getJson('/api/states', STATES_MAX_BYTES);
  if (status === 401 || status === 403) throw new HaReadError('refused');
  if (status !== 200 || !Array.isArray(json)) throw new HaReadError('unreachable');
  let automations = 0;
  let scenes = 0;
  for (const state of json) {
    const entityId = isRecord(state) ? state.entity_id : null;
    if (typeof entityId !== 'string') continue;
    if (entityId.startsWith('automation.')) automations++;
    else if (entityId.startsWith('scene.')) scenes++;
  }
  return { automations, scenes };
}

export async function summaryFromHomeAssistant(
  ha: HaReadAccess,
  readAt: Date,
): Promise<HomeAssistantSummary> {
  let read: Awaited<ReturnType<typeof readAll>>;
  try {
    read = await readAll(ha);
  } catch (err) {
    throw asHaReadError(err);
  }
  return buildSummary(read, 'home_assistant', readAt);
}

async function readAll(ha: HaReadAccess): Promise<RawHome> {
  const { knxEntryId, ...registries } = await readSocket(ha);
  const knx = await readKnxDiagnostics(ha, knxEntryId);
  const counts = await countStates(ha);
  return { ...registries, knxYaml: knx.yaml, knxUi: knx.ui, knxHost: knx.host, ...counts };
}
