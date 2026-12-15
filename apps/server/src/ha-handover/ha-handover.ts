/**
 * The move from Home Assistant through the person's own Whombats (docs/decisions/home.md): the person's app asks each
 * Whombat it holds a session with, for its owner, which Home Assistants it reaches, and has one make the Home box a
 * token of its own. The Whombat and the Home box never talk to each other.
 * - `listHaCandidates`: lists every Home Assistant connection on this Whombat (up to `HA_CANDIDATES_MAX`), testing each
 *   live over its WebSocket API for reachability, authentication and administrator rights, with whether its KNX
 *   integration is set up and counts of rooms, devices, automations and scenes.
 * - `handOverHomeAssistant`: verifies the chosen connection is reachable and authenticated as a Home Assistant
 *   administrator, then mints a fresh long-lived access token named `Whombat Home · <home>` (suffixing ` 2`..` 20` if
 *   taken, never deleting existing tokens) and returns it once. Nothing of the minted token is written to any file,
 *   database row, log, backup or event, and Whombat's own connection token is never copied or returned.
 */
import {
  HA_CANDIDATES_MAX,
  HA_TOKEN_NAME_PREFIX,
  type HaCandidate,
  type HaCandidates,
  type HaHandOver,
  HaInstanceId,
  HaVersion,
  type HomeError,
  WhombatConnectionId,
} from '@whombat/home-api/v2';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { externalEffect } from '../commit/scope';
import { resolveCredential } from '../connections/credentials';
import { signedConnectionFetch } from '../connections/http';
import { candidateNames } from '../connections/provision/home-common';
import { HA_TOKEN_ICON } from '../connections/provision/homeassistant';
import { type CatalogConnectionRow, ConnectionAuthError } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import {
  HA_REGISTRY_MAX_BYTES,
  HaAuthInvalid,
  type HaCommands,
  openHomeAssistant,
} from '../things/kinds/ha-socket';
import { ReadProblem } from '../things/kinds/read';
import { type HaFolderOptions, type HaHint, type HaPlaceHint, haFilesOf } from './ha-folder';

/** Long-lived token lifespan in days, matching Whombat's Home Assistant provisioner (10 years). */
const HA_TOKEN_LIFESPAN_DAYS = 3650;
/** Per-candidate connect and command timeout for live probes. */
const CANDIDATE_DEADLINE_MS = 10_000;
/** Connect and command timeout for minting a hand-over token. */
const HANDOVER_DEADLINE_MS = 15_000;
/** Upper bound on `/api/states` fallback response when `get_states` is unavailable. */
const STATES_MAX_BYTES = 64 * 1024 * 1024;
/** Maximum base name length before an optional ` 2`..` 20` suffix, keeping `tokenName` within 100 chars. */
const TOKEN_NAME_BASE_MAX = 96;

export type HaSocketOpener = (
  services: Services,
  row: CatalogConnectionRow,
  deadlineMs: number,
) => Promise<HaCommands>;

export interface HaHandoverOptions {
  /** Restrict candidates and hand-over to these owner burrows when supplied. */
  readonly burrowIds?: readonly string[];
  /** Override WebSocket opener (used in unit tests without live network). */
  readonly openSocket?: HaSocketOpener;
  /** Override fallback HTTP GET for `/api/states` (used in unit tests). */
  readonly fetchStates?: (
    services: Services,
    row: CatalogConnectionRow,
    deadlineMs: number,
  ) => Promise<{ status: number; json: unknown }>;
  /** Override per-candidate probe timeout in ms. */
  readonly candidateDeadlineMs?: number;
  /** Override hand-over timeout in ms. */
  readonly handOverDeadlineMs?: number;
  /**
   * The owner's account: with `burrowIds`, each candidate also says whether the Whombat reads that Home Assistant's
   * folder over one of the owner's SSH servers (`files`, Home API 2.19). Without it, `files` is left out.
   */
  readonly account?: string;
  /** Override how a candidate's folder is tried (tests). */
  readonly filesOf?: typeof haFilesOf;
  /** Options for the folder's reader (tests). */
  readonly folder?: HaFolderOptions & { readMs?: number };
}

type HaProblem = 'unreachable' | 'refused' | 'not_admin';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Normalizes a connection base URL into a credential-free http(s) URL, or null when unusable. */
export function publicHaUrl(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function candidateName(label: string): string {
  const trimmed = label.trim().slice(0, 80);
  return trimmed.length > 0 ? trimmed : 'Home Assistant';
}

function isRefusedError(err: unknown): boolean {
  if (err instanceof ConnectionAuthError || err instanceof HaAuthInvalid) return true;
  return err instanceof ReadProblem && err.refused;
}

function isTransportWsCode(code: string): boolean {
  return code === 'timeout' || code === 'closed' || code === 'not_sent';
}

function parseVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return HaVersion.safeParse(trimmed).success ? trimmed : null;
}

function parseInstanceId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  return HaInstanceId.safeParse(normalized).success ? normalized : null;
}

function extractInstanceId(configResult: unknown, analyticsResult: unknown): string | null {
  if (isRecord(configResult)) {
    const fromConfig = parseInstanceId(configResult.uuid) ?? parseInstanceId(configResult.instance_id);
    if (fromConfig) return fromConfig;
  }
  if (isRecord(analyticsResult)) {
    const direct = parseInstanceId(analyticsResult.uuid);
    if (direct) return direct;
    if (isRecord(analyticsResult.data)) {
      const nested = parseInstanceId(analyticsResult.data.uuid);
      if (nested) return nested;
    }
  }
  return null;
}

function hasLoadedKnx(entries: readonly unknown[]): boolean {
  return entries.some(
    (e) =>
      isRecord(e) &&
      e.domain === 'knx' &&
      e.state === 'loaded' &&
      typeof e.entry_id === 'string' &&
      e.entry_id.length > 0,
  );
}

function countAutomationsAndScenes(states: readonly unknown[]): { automations: number; scenes: number } {
  let automations = 0;
  let scenes = 0;
  for (const state of states) {
    const entityId = isRecord(state) ? state.entity_id : null;
    if (typeof entityId !== 'string') continue;
    if (entityId.startsWith('automation.')) automations++;
    else if (entityId.startsWith('scene.')) scenes++;
  }
  return { automations, scenes };
}

function countAreas(areas: readonly unknown[]): number {
  let count = 0;
  for (const area of areas) {
    if (!isRecord(area)) continue;
    const areaId = area.area_id ?? area.id;
    if (typeof areaId === 'string' && areaId.length > 0) count++;
  }
  return count;
}

function countDevices(devices: readonly unknown[]): number {
  let count = 0;
  for (const device of devices) {
    if (!isRecord(device)) continue;
    if (typeof device.id === 'string' && device.id.length > 0) count++;
  }
  return count;
}

async function defaultFetchStates(
  services: Services,
  row: CatalogConnectionRow,
  deadlineMs: number,
): Promise<{ status: number; json: unknown }> {
  const base = row.baseUrl.replace(/\/+$/, '');
  const res = await externalEffect(
    'things.read',
    () =>
      signedConnectionFetch(
        services,
        row,
        { method: 'GET', url: `${base}/api/states`, headers: { Accept: 'application/json' } },
        { deadlineMs, maxBytes: STATES_MAX_BYTES },
      ),
    { idempotent: true },
  );
  let json: unknown = null;
  try {
    json = JSON.parse(res.body.toString('utf8'));
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const defaultOpenSocket: HaSocketOpener = (services, row, deadlineMs) =>
  openHomeAssistant(services, row, deadlineMs, { maxPayload: HA_REGISTRY_MAX_BYTES });

/** What `get_config`'s answer says for finding the folder, into `hint`. */
function fillHint(hint: HaHint, configRes: Awaited<ReturnType<HaCommands['call']>>): void {
  hint.configDir = configDirOf(configRes.success ? configRes.result : null);
  hint.place = placeOfConfig(configRes.success ? configRes.result : null);
}

/**
 * Reads metadata, administrator status and KNX presence on an open Home Assistant WebSocket. A home without KNX is
 * offered too: Bring in takes it (docs/decisions/home.md).
 */
async function inspectSocket(
  ws: HaCommands,
  timeoutMs: number,
  hint?: HaHint,
  hinted: () => void = () => {},
): Promise<
  | { ok: true; ha: string | null; version: string | null; knx: boolean }
  | { ok: false; ha: string | null; version: string | null; problem: HaProblem }
> {
  // `hint` as soon as `get_config` answers, not once the other questions have.
  const config = ws.call('get_config', {}, timeoutMs).then((res) => {
    if (hint) {
      fillHint(hint, res);
      hinted();
    }
    return res;
  });
  const [configRes, userRes, entriesRes, analyticsRes] = await Promise.all([
    config,
    ws.call('auth/current_user', {}, timeoutMs),
    ws.call('config_entries/get', {}, timeoutMs),
    ws.call('analytics', {}, timeoutMs),
  ]);

  const version =
    parseVersion(configRes.success && isRecord(configRes.result) ? configRes.result.version : null) ??
    parseVersion(ws.haVersion);
  const ha = extractInstanceId(
    configRes.success ? configRes.result : null,
    analyticsRes.success ? analyticsRes.result : null,
  );
  if (userRes.success && isRecord(userRes.result) && userRes.result.is_admin === false) {
    return { ok: false, ha, version, problem: 'not_admin' };
  }
  if (!entriesRes.success) {
    return {
      ok: false,
      ha,
      version,
      problem: entriesRes.code === 'unauthorized' ? 'not_admin' : 'unreachable',
    };
  }
  if (!Array.isArray(entriesRes.result)) {
    return { ok: false, ha, version, problem: 'unreachable' };
  }
  return { ok: true, ha, version, knx: hasLoadedKnx(entriesRes.result) };
}

/**
 * Where Home Assistant says its home is (`get_config`), when it keeps that in `.storage/core.config`
 * (`config_source: storage`); null when its place is set in YAML, which that file then needn't hold.
 */
function placeOfConfig(config: unknown): HaPlaceHint | null {
  if (!isRecord(config) || config.config_source !== 'storage') return null;
  return {
    name: typeof config.location_name === 'string' ? config.location_name : null,
    latitude: typeof config.latitude === 'number' ? config.latitude : null,
    longitude: typeof config.longitude === 'number' ? config.longitude : null,
    timeZone: typeof config.time_zone === 'string' ? config.time_zone : null,
  };
}

/** Where Home Assistant says its folder is (`get_config`'s `config_dir`), or null. */
function configDirOf(config: unknown): string | null {
  const dir = isRecord(config) ? config.config_dir : null;
  return typeof dir === 'string' && dir.startsWith('/') && dir.length <= 512 ? dir : null;
}

/**
 * What a Home Assistant says of itself for finding its folder (only `get_config`): where its folder is and its home's
 * place, or nulls when it can't be asked now. Never past `until` (a time in ms).
 */
export async function haHintOf(
  services: Services,
  row: CatalogConnectionRow,
  options: HaHandoverOptions = {},
  until = Number.POSITIVE_INFINITY,
): Promise<HaHint> {
  const hint: HaHint = { configDir: null, place: null };
  const left = () =>
    Math.max(1, Math.min(options.candidateDeadlineMs ?? CANDIDATE_DEADLINE_MS, until - Date.now()));
  let ws: HaCommands;
  try {
    ws = await (options.openSocket ?? defaultOpenSocket)(services, row, left());
  } catch {
    return hint;
  }
  try {
    fillHint(hint, await ws.call('get_config', {}, left()));
  } catch {
    // What it said before it failed is kept.
  } finally {
    ws.close();
  }
  return hint;
}

/**
 * Tests one Home Assistant connection live and returns its `HaCandidate` entry; with the owner's account, also whether
 * the Whombat reads its folder (`files`), asked at the same time and within `HA_FILES_PROBE_MS`.
 */
async function probeCandidate(
  services: Services,
  row: CatalogConnectionRow,
  url: string,
  options: HaHandoverOptions,
): Promise<HaCandidate> {
  const hint: HaHint = { configDir: null, place: null };
  let told: () => void = () => {};
  // What Home Assistant says of itself, as soon as it said it (not once the whole test is done), or once the test ends.
  const said = new Promise<HaHint>((resolve) => {
    told = () => resolve(hint);
  });
  const testing = testCandidate(services, row, url, options, hint, () => told());
  void testing.then(told, told);
  if (!options.account || !options.burrowIds) return testing;
  // The folder's sign-in starts at once; what Home Assistant says of itself is waited for only to look for the folder.
  const [tested, files] = await Promise.all([
    testing,
    (options.filesOf ?? haFilesOf)(
      services,
      { account: options.account, burrowIds: options.burrowIds },
      url,
      said,
      {
        ...options.folder,
        deadlineMs: options.folder?.deadlineMs ?? options.candidateDeadlineMs ?? CANDIDATE_DEADLINE_MS,
      },
    ).catch(() => undefined),
  ]);
  return files === undefined ? tested : { ...tested, files };
}

/**
 * Tests one Home Assistant connection live over its WebSocket API; `hint` gets what it says of itself, and `hinted` is
 * called once it has.
 */
async function testCandidate(
  services: Services,
  row: CatalogConnectionRow,
  url: string,
  options: HaHandoverOptions,
  hint: HaHint,
  hinted: () => void = () => {},
): Promise<HaCandidate> {
  const name = candidateName(row.label);
  const deadlineMs = options.candidateDeadlineMs ?? CANDIDATE_DEADLINE_MS;
  const openSocket = options.openSocket ?? defaultOpenSocket;
  const fetchStates = options.fetchStates ?? defaultFetchStates;

  const cantUse = (
    problem: HaProblem,
    ha: string | null = null,
    version: string | null = null,
  ): HaCandidate => ({
    connection: row.id,
    name,
    url,
    ha,
    version,
    test: { state: 'cant_use', checked: services.clock().toISOString(), problem },
  });

  if (row.status === 'needs_reauth') {
    return cantUse('refused');
  }

  let ws: HaCommands;
  try {
    ws = await openSocket(services, row, deadlineMs);
  } catch (err) {
    return cantUse(isRefusedError(err) ? 'refused' : 'unreachable');
  }

  try {
    const inspected = await inspectSocket(ws, deadlineMs, hint, hinted);
    if (!inspected.ok) {
      return cantUse(inspected.problem, inspected.ha, inspected.version);
    }

    const [areasRes, devicesRes, statesRes] = await Promise.all([
      ws.call('config/area_registry/list', {}, deadlineMs),
      ws.call('config/device_registry/list', {}, deadlineMs),
      ws.call('get_states', {}, deadlineMs),
    ]);

    if (
      (!areasRes.success && areasRes.code === 'unauthorized') ||
      (!devicesRes.success && devicesRes.code === 'unauthorized') ||
      (!statesRes.success && statesRes.code === 'unauthorized')
    ) {
      return cantUse('not_admin', inspected.ha, inspected.version);
    }

    if (
      !areasRes.success ||
      !Array.isArray(areasRes.result) ||
      !devicesRes.success ||
      !Array.isArray(devicesRes.result)
    ) {
      return cantUse('unreachable', inspected.ha, inspected.version);
    }

    let statesList: unknown[];
    if (statesRes.success && Array.isArray(statesRes.result)) {
      statesList = statesRes.result;
    } else if (!statesRes.success && statesRes.code === 'unknown_command') {
      try {
        const httpStates = await fetchStates(services, row, deadlineMs);
        if (httpStates.status === 401 || httpStates.status === 403) {
          return cantUse('refused', inspected.ha, inspected.version);
        }
        if (httpStates.status !== 200 || !Array.isArray(httpStates.json)) {
          return cantUse('unreachable', inspected.ha, inspected.version);
        }
        statesList = httpStates.json;
      } catch (err) {
        return cantUse(isRefusedError(err) ? 'refused' : 'unreachable', inspected.ha, inspected.version);
      }
    } else {
      return cantUse('unreachable', inspected.ha, inspected.version);
    }

    const { automations, scenes } = countAutomationsAndScenes(statesList);
    return {
      connection: row.id,
      name,
      url,
      ha: inspected.ha,
      version: inspected.version,
      test: {
        state: 'works',
        checked: services.clock().toISOString(),
        found: {
          devices: countDevices(devicesRes.result),
          rooms: countAreas(areasRes.result),
          automations,
          scenes,
          knx: inspected.knx,
        },
      },
    };
  } finally {
    ws.close();
  }
}

/** Lists every Home Assistant connection on this Whombat and tests each live. */
export async function listHaCandidates(
  services: Services,
  options: HaHandoverOptions = {},
): Promise<HaCandidates> {
  if (options.burrowIds && options.burrowIds.length === 0) return { candidates: [] };
  const rows = await services.db
    .select()
    .from(catalogConnections)
    .where(
      options.burrowIds
        ? and(
            eq(catalogConnections.catalogId, 'homeassistant'),
            inArray(catalogConnections.burrowId, [...options.burrowIds]),
          )
        : eq(catalogConnections.catalogId, 'homeassistant'),
    )
    .orderBy(asc(catalogConnections.createdAt))
    .limit(HA_CANDIDATES_MAX);

  const usable = rows
    .map((row) => ({ row, url: publicHaUrl(row.baseUrl) }))
    .filter(
      (item): item is { row: CatalogConnectionRow; url: string } =>
        item.url !== null && WhombatConnectionId.safeParse(item.row.id).success,
    );

  const candidates = await Promise.all(
    usable.map(({ row, url }) => probeCandidate(services, row, url, options)),
  );
  return { candidates };
}

/** Returns the connection's current Bearer token if available, so hand-over can refuse any echoed copy. */
async function currentBearerToken(services: Services, row: CatalogConnectionRow): Promise<string | null> {
  try {
    const { credential } = await resolveCredential(services, row);
    const header = Object.entries(credential.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
    return header?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Mints a fresh long-lived Home Assistant access token for the home `homeName` (the Home box `box`) over the specified
 * connection. Never persists or logs the minted token, and never copies or returns Whombat's own token.
 */
export async function handOverHomeAssistant(
  services: Services,
  connectionId: string,
  box: string,
  homeName: string,
  options: HaHandoverOptions = {},
): Promise<{ ok: true; output: HaHandOver } | { ok: false; error: HomeError }> {
  if (options.burrowIds && options.burrowIds.length === 0) {
    return { ok: false, error: { code: 'home_assistant', problem: 'not_connected' } };
  }
  const [row] = await services.db
    .select()
    .from(catalogConnections)
    .where(
      options.burrowIds
        ? and(
            eq(catalogConnections.id, connectionId),
            inArray(catalogConnections.burrowId, [...options.burrowIds]),
          )
        : eq(catalogConnections.id, connectionId),
    )
    .limit(1);

  if (row?.catalogId !== 'homeassistant') {
    return { ok: false, error: { code: 'home_assistant', problem: 'not_connected' } };
  }

  const url = publicHaUrl(row.baseUrl);
  if (!url) {
    return { ok: false, error: { code: 'home_assistant', problem: 'not_connected' } };
  }
  if (row.status === 'needs_reauth') {
    return { ok: false, error: { code: 'home_assistant', problem: 'refused' } };
  }

  const deadlineMs = options.handOverDeadlineMs ?? HANDOVER_DEADLINE_MS;
  const openSocket = options.openSocket ?? defaultOpenSocket;

  let ws: HaCommands;
  try {
    ws = await openSocket(services, row, deadlineMs);
  } catch (err) {
    return {
      ok: false,
      error: { code: 'home_assistant', problem: isRefusedError(err) ? 'refused' : 'unreachable' },
    };
  }

  try {
    const inspected = await inspectSocket(ws, deadlineMs);
    if (!inspected.ok) {
      return { ok: false, error: { code: 'home_assistant', problem: inspected.problem } };
    }

    const listed = await ws.call('auth/refresh_tokens', {}, deadlineMs);
    if (!listed.success) {
      return {
        ok: false,
        error: {
          code: 'home_assistant',
          problem: isTransportWsCode(listed.code) ? 'unreachable' : 'refused',
        },
      };
    }
    if (!Array.isArray(listed.result)) {
      return { ok: false, error: { code: 'home_assistant', problem: 'refused' } };
    }

    const taken = new Set(
      listed.result
        .filter((t): t is Record<string, unknown> => isRecord(t) && t.type === 'long_lived_access_token')
        .map((t) => t.client_name),
    );
    const trimmedHome = homeName.trim() || 'Home';
    const baseName = `${HA_TOKEN_NAME_PREFIX}${trimmedHome}`.slice(0, TOKEN_NAME_BASE_MAX).trim();
    const tokenName = [...candidateNames(baseName, ' ')].find((candidate) => !taken.has(candidate));
    if (!tokenName) {
      return { ok: false, error: { code: 'home_assistant', problem: 'refused' } };
    }

    const minted = await ws.call(
      'auth/long_lived_access_token',
      {
        client_name: tokenName,
        client_icon: HA_TOKEN_ICON,
        lifespan: HA_TOKEN_LIFESPAN_DAYS,
      },
      deadlineMs,
    );
    if (!minted.success) {
      return {
        ok: false,
        error: {
          code: 'home_assistant',
          problem: isTransportWsCode(minted.code) ? 'unreachable' : 'refused',
        },
      };
    }

    const token = typeof minted.result === 'string' ? minted.result : null;
    if (!token || token.length < 16 || token.length > 1024) {
      return { ok: false, error: { code: 'home_assistant', problem: 'refused' } };
    }

    // Never copy or return Whombat's own connection token.
    const ownToken = await currentBearerToken(services, row);
    if (ownToken && ownToken === token) {
      return { ok: false, error: { code: 'home_assistant', problem: 'refused' } };
    }

    services.log.info(
      { connection: row.id, box, tokenName },
      'ha-handover: minted a Home Assistant token for a Home box',
    );
    return {
      ok: true,
      output: {
        connection: { url, token },
        tokenName,
        ha: inspected.ha,
      },
    };
  } finally {
    ws.close();
  }
}
