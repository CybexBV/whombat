// DoorBird LAN-2-LAN local HTTP API client (port 80) built on `ctx.fetch` with HTTP Basic Auth.
// Guards every HTTP body read so truncated/broken responses never throw out of start() or act().
// Sends `@` unescaped in `open-door.cgi?r=` for peripheral controllers, matches favorites by exact
// URL/pathname, detects Home Assistant favorites, and verifies every schedule.cgi write on read-back.
import { createHash } from 'node:crypto';
import type { IntegrationContext } from '../integration.js';
import {
  type DoorBirdFavorite,
  type DoorBirdInfo,
  type DoorBirdMonitorEvent,
  type DoorBirdScheduleEntry,
  type DoorBirdScheduleOutput,
  type DoorBirdTarget,
  MAX_MONITOR_BUFFER_CHARS,
  normalizeMac,
  REQUEST_TIMEOUT_MS,
} from './types.js';

export type DoorBirdErrorKind =
  | 'unauthorized'
  | 'not_allowed'
  | 'not_found'
  | 'refused'
  | 'busy'
  | 'timed_out'
  | 'unreachable'
  | 'unconfirmed'
  | 'bad_response';

export type DoorBirdResult<T> =
  | { ok: true; value: T }
  | { ok: false; kind: DoorBirdErrorKind; status: number | null; detail: string | null };

/** Formats the DoorBird local HTTP base URL (always port 80), bracketing bare IPv6 literals. */
export function buildBaseUrl(target: Pick<DoorBirdTarget, 'host'>): string {
  const host = target.host.includes(':') && !target.host.startsWith('[') ? `[${target.host}]` : target.host;
  return `http://${host}`;
}

export function basicAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

function clipDetail(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  return trimmed.length > 280 ? `${trimmed.slice(0, 277)}...` : trimmed;
}

function statusDetail(res: Response): string {
  return res.statusText ? `${res.status} ${res.statusText}` : `HTTP ${res.status}`;
}

function classifyFetchError(err: unknown): { kind: 'timed_out' | 'unreachable'; detail: null } {
  if (err && typeof err === 'object') {
    const name = 'name' in err ? String((err as { name: unknown }).name) : '';
    const code =
      'code' in err
        ? String((err as { code: unknown }).code)
        : 'cause' in err && err.cause && typeof err.cause === 'object' && 'code' in err.cause
          ? String((err.cause as { code: unknown }).code)
          : '';
    const message = 'message' in err ? String((err as { message: unknown }).message) : '';
    if (
      name === 'TimeoutError' ||
      name === 'AbortError' ||
      code === 'ETIMEDOUT' ||
      code === 'UND_ERR_HEADERS_TIMEOUT' ||
      code === 'UND_ERR_BODY_TIMEOUT' ||
      /timeout|timed out|aborted/i.test(message)
    ) {
      return { kind: 'timed_out', detail: null };
    }
  }
  return { kind: 'unreachable', detail: null };
}

async function readTextSafe(
  res: Response,
): Promise<{ ok: true; text: string } | { ok: false; kind: 'timed_out' | 'unreachable'; detail: null }> {
  try {
    return { ok: true, text: await res.text() };
  } catch (err) {
    return { ok: false, ...classifyFetchError(err) };
  }
}

async function readBytesSafe(
  res: Response,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; kind: 'timed_out' | 'unreachable'; detail: null }> {
  try {
    return { ok: true, bytes: new Uint8Array(await res.arrayBuffer()) };
  } catch (err) {
    return { ok: false, ...classifyFetchError(err) };
  }
}

async function readErrorBodyDetail(res: Response): Promise<string> {
  const body = await readTextSafe(res);
  if (body.ok) {
    const clipped = clipDetail(body.text);
    if (clipped) {
      const parsed = parseJsonSafe(clipped);
      if (parsed.ok && parsed.value && typeof parsed.value === 'object' && 'BHA' in parsed.value) {
        const bha = (parsed.value as { BHA?: unknown }).BHA;
        if (bha && typeof bha === 'object' && !Array.isArray(bha)) {
          const bhaDetail = extractBhaErrorDetail(bha as Record<string, unknown>);
          if (bhaDetail) return bhaDetail;
        }
      }
      return clipped;
    }
  }
  return statusDetail(res);
}

function combineSignals(a: AbortSignal | undefined, b: AbortSignal | undefined): AbortSignal | undefined {
  if (a && b) return AbortSignal.any([a, b]);
  return a ?? b;
}

async function rawRequest(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  path: string,
  init: {
    method?: 'GET' | 'POST';
    body?: string;
    contentType?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{ ok: true; res: Response } | { ok: false; kind: 'timed_out' | 'unreachable'; detail: null }> {
  const url = `${buildBaseUrl(target)}${path}`;
  const headers: Record<string, string> = {
    Authorization: basicAuthHeader(target.username, target.password),
  };
  if (init.contentType) {
    headers['Content-Type'] = init.contentType;
  }
  try {
    const res = await ctx.fetch(url, {
      method: init.method ?? 'GET',
      headers,
      body: init.body,
      timeoutMs: init.timeoutMs,
      signal: combineSignals(ctx.signal, init.signal),
    });
    return { ok: true, res };
  } catch (err) {
    return { ok: false, ...classifyFetchError(err) };
  }
}

async function mapHttpErrorStatus(res: Response): Promise<DoorBirdResult<never>> {
  if (res.status === 401) {
    return { ok: false, kind: 'unauthorized', status: 401, detail: statusDetail(res) };
  }
  // HTTP 423 Locked: DoorBird brute-force lockout after too many wrong password attempts.
  if (res.status === 423) {
    return { ok: false, kind: 'refused', status: 423, detail: await readErrorBodyDetail(res) };
  }
  // DoorBird uses 204 No Content (and 403) when the user lacks permission for an action/endpoint.
  if (res.status === 204 || res.status === 403) {
    return { ok: false, kind: 'not_allowed', status: res.status, detail: statusDetail(res) };
  }
  if (res.status === 404) {
    return { ok: false, kind: 'not_found', status: 404, detail: statusDetail(res) };
  }
  if (res.status === 509 || res.status === 429 || res.status === 503) {
    return { ok: false, kind: 'busy', status: res.status, detail: statusDetail(res) };
  }
  if (res.status === 400) {
    return { ok: false, kind: 'refused', status: 400, detail: await readErrorBodyDetail(res) };
  }
  return { ok: false, kind: 'bad_response', status: res.status, detail: statusDetail(res) };
}

function extractBhaErrorDetail(bha: Record<string, unknown>): string | null {
  const errObj = bha.ERROR;
  if (errObj && typeof errObj === 'object' && !Array.isArray(errObj)) {
    const msg = (errObj as Record<string, unknown>).MESSAGE;
    if (typeof msg === 'string' && msg.trim()) return clipDetail(msg);
  }
  const rc = bha.RETURNCODE;
  if (rc !== undefined && rc !== null) return `RETURNCODE ${String(rc)}`;
  return null;
}

function parseBhaSuccess(
  json: unknown,
): { ok: true; bha: Record<string, unknown> } | { ok: false; hasBha: boolean; detail: string | null } {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return { ok: false, hasBha: false, detail: null };
  }
  const bha = (json as Record<string, unknown>).BHA;
  if (!bha || typeof bha !== 'object' || Array.isArray(bha)) {
    return { ok: false, hasBha: false, detail: null };
  }
  const bhaObj = bha as Record<string, unknown>;
  if (String(bhaObj.RETURNCODE ?? '') !== '1') {
    return { ok: false, hasBha: true, detail: extractBhaErrorDetail(bhaObj) };
  }
  return { ok: true, bha: bhaObj };
}

function parseJsonSafe(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Reads device identity, firmware, model and configured relays from `/bha-api/info.cgi`. */
export async function fetchInfo(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  signal?: AbortSignal,
): Promise<DoorBirdResult<DoorBirdInfo>> {
  const req = await rawRequest(ctx, target, '/bha-api/info.cgi', {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };

  const parsed = parseJsonSafe(body.text);
  if (!parsed.ok) {
    return { ok: false, kind: 'not_found', status: 200, detail: null };
  }
  if (!parsed.value || typeof parsed.value !== 'object' || !('BHA' in parsed.value)) {
    return { ok: false, kind: 'not_found', status: 200, detail: null };
  }
  const bhaCheck = parseBhaSuccess(parsed.value);
  if (!bhaCheck.ok) {
    return { ok: false, kind: 'refused', status: 200, detail: bhaCheck.detail };
  }

  const versionList = bhaCheck.bha.VERSION;
  if (!Array.isArray(versionList) || versionList.length === 0) {
    return { ok: false, kind: 'not_found', status: 200, detail: null };
  }
  const entry = versionList[0];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { ok: false, kind: 'not_found', status: 200, detail: null };
  }
  const v = entry as Record<string, unknown>;
  const rawRelays = Array.isArray(v.RELAYS) ? v.RELAYS : [];
  const relays: string[] = [];
  const seen = new Set<string>();
  for (const r of rawRelays) {
    if (typeof r !== 'string' && typeof r !== 'number') continue;
    const id = String(r).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    relays.push(id);
  }

  const firmware = typeof v.FIRMWARE === 'string' && v.FIRMWARE.trim() ? v.FIRMWARE.trim() : null;
  const buildNumber =
    typeof v.BUILD_NUMBER === 'string' && v.BUILD_NUMBER.trim() ? v.BUILD_NUMBER.trim() : null;
  // Prefer PRIMARY_MAC_ADDR (wired Ethernet on PoE models) and fall back to WIFI_MAC_ADDR.
  const primaryMac = typeof v.PRIMARY_MAC_ADDR === 'string' ? normalizeMac(v.PRIMARY_MAC_ADDR) : null;
  const wifiMac = typeof v.WIFI_MAC_ADDR === 'string' ? normalizeMac(v.WIFI_MAC_ADDR) : null;
  const mac = primaryMac ?? wifiMac;
  const deviceType =
    typeof v['DEVICE-TYPE'] === 'string' && v['DEVICE-TYPE'].trim() ? v['DEVICE-TYPE'].trim() : null;

  return {
    ok: true,
    value: { firmware, buildNumber, primaryMac, wifiMac, mac, deviceType, relays },
  };
}

/**
 * Triggers a door relay once via `/bha-api/open-door.cgi?r=<relayId>`.
 * Sends `@` unescaped for peripheral controllers (e.g. `r=gggaaa@1`).
 * Never retries, and treats any body read or parse failure after HTTP 200 as `unconfirmed`
 * (`not_confirmed`) so nobody ever re-triggers a door pulse.
 */
export async function openDoor(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  relayId: string,
  signal?: AbortSignal,
): Promise<DoorBirdResult<void>> {
  const encodedRelay = encodeURIComponent(relayId).replace(/%40/gi, '@');
  const path = `/bha-api/open-door.cgi?r=${encodedRelay}`;
  const req = await rawRequest(ctx, target, path, { timeoutMs: REQUEST_TIMEOUT_MS, signal });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) {
    return { ok: false, kind: 'unconfirmed', status: 200, detail: null };
  }
  const parsed = parseJsonSafe(body.text);
  if (!parsed.ok) {
    return { ok: false, kind: 'unconfirmed', status: 200, detail: null };
  }
  const bhaCheck = parseBhaSuccess(parsed.value);
  if (!bhaCheck.ok) {
    if (!bhaCheck.hasBha) {
      return { ok: false, kind: 'unconfirmed', status: 200, detail: null };
    }
    return { ok: false, kind: 'refused', status: 200, detail: bhaCheck.detail };
  }
  return { ok: true, value: undefined };
}

/** Pulses the DoorBird IR illuminator via `/bha-api/light-on.cgi`. */
export async function turnLightOn(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  signal?: AbortSignal,
): Promise<DoorBirdResult<void>> {
  const req = await rawRequest(ctx, target, '/bha-api/light-on.cgi', {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };

  const parsed = parseJsonSafe(body.text);
  if (!parsed.ok) {
    return { ok: false, kind: 'bad_response', status: 200, detail: clipDetail(body.text) };
  }
  const bhaCheck = parseBhaSuccess(parsed.value);
  if (!bhaCheck.ok) {
    return { ok: false, kind: 'refused', status: 200, detail: bhaCheck.detail };
  }
  return { ok: true, value: undefined };
}

/** Fetches the live camera still JPEG from `/bha-api/image.cgi`. */
export async function fetchStill(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  signal?: AbortSignal,
): Promise<DoorBirdResult<{ contentType: string; bytes: Uint8Array }>> {
  const req = await rawRequest(ctx, target, '/bha-api/image.cgi', {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readBytesSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };
  if (body.bytes.byteLength === 0) {
    return { ok: false, kind: 'bad_response', status: 200, detail: null };
  }
  const contentType = res.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
  return { ok: true, value: { contentType, bytes: body.bytes } };
}

/** Reads HTTP favorites from `/bha-api/favorites.cgi` (handling both root and BHA-wrapped replies). */
export async function fetchHttpFavorites(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  signal?: AbortSignal,
): Promise<DoorBirdResult<DoorBirdFavorite[]>> {
  const req = await rawRequest(ctx, target, '/bha-api/favorites.cgi', {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };
  if (!body.text.trim()) return { ok: true, value: [] };

  const parsed = parseJsonSafe(body.text);
  if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return { ok: false, kind: 'bad_response', status: 200, detail: null };
  }

  const root = parsed.value as Record<string, unknown>;
  let httpSection: unknown = root.http;
  if (httpSection === undefined && root.BHA && typeof root.BHA === 'object' && !Array.isArray(root.BHA)) {
    const bha = root.BHA as Record<string, unknown>;
    if (bha.RETURNCODE !== undefined && String(bha.RETURNCODE) !== '1') {
      return { ok: false, kind: 'refused', status: 200, detail: extractBhaErrorDetail(bha) };
    }
    const favs = bha.FAVORITES;
    if (favs && typeof favs === 'object' && !Array.isArray(favs)) {
      httpSection = (favs as Record<string, unknown>).http;
    }
  }

  if (!httpSection || typeof httpSection !== 'object' || Array.isArray(httpSection)) {
    return { ok: true, value: [] };
  }

  const result: DoorBirdFavorite[] = [];
  for (const [id, raw] of Object.entries(httpSection as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const title = typeof item.title === 'string' ? item.title : '';
    const value = typeof item.value === 'string' ? item.value : '';
    result.push({ id, title, value });
  }
  return { ok: true, value: result };
}

/** Creates or updates an HTTP favorite via `/bha-api/favorites.cgi?action=save&type=http...`. */
export async function saveHttpFavorite(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  favorite: { title: string; value: string; id?: string },
  signal?: AbortSignal,
): Promise<DoorBirdResult<void>> {
  const params = new URLSearchParams({
    action: 'save',
    type: 'http',
    title: favorite.title,
    value: favorite.value,
  });
  if (favorite.id !== undefined) {
    params.set('id', favorite.id);
  }
  const req = await rawRequest(ctx, target, `/bha-api/favorites.cgi?${params.toString()}`, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };
  if (!body.text.trim()) return { ok: true, value: undefined };

  const parsed = parseJsonSafe(body.text);
  if (parsed.ok && parsed.value && typeof parsed.value === 'object' && 'BHA' in parsed.value) {
    const bhaCheck = parseBhaSuccess(parsed.value);
    if (!bhaCheck.ok) {
      return { ok: false, kind: 'refused', status: 200, detail: bhaCheck.detail };
    }
  }
  return { ok: true, value: undefined };
}

/** Removes an HTTP favorite via `/bha-api/favorites.cgi?action=remove&type=http&id=...`. */
export async function removeHttpFavorite(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  id: string,
  signal?: AbortSignal,
): Promise<DoorBirdResult<void>> {
  const params = new URLSearchParams({
    action: 'remove',
    type: 'http',
    id,
  });
  const req = await rawRequest(ctx, target, `/bha-api/favorites.cgi?${params.toString()}`, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };
  if (!body.text.trim()) return { ok: true, value: undefined };

  const parsed = parseJsonSafe(body.text);
  if (parsed.ok && parsed.value && typeof parsed.value === 'object' && 'BHA' in parsed.value) {
    const bhaCheck = parseBhaSuccess(parsed.value);
    if (!bhaCheck.ok) {
      return { ok: false, kind: 'refused', status: 200, detail: bhaCheck.detail };
    }
  }
  return { ok: true, value: undefined };
}

/**
 * Reads all event schedules from `/bha-api/schedule.cgi`.
 * Per DoorBird's LAN-2-LAN API, HTTP 204 here means "no schedules configured yet" (`[]`), not permission denied.
 */
export async function fetchSchedules(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  signal?: AbortSignal,
): Promise<DoorBirdResult<DoorBirdScheduleEntry[]>> {
  const req = await rawRequest(ctx, target, '/bha-api/schedule.cgi', {
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status === 204) {
    return { ok: true, value: [] };
  }
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };
  if (!body.text.trim()) return { ok: true, value: [] };

  const parsed = parseJsonSafe(body.text);
  if (!parsed.ok || !Array.isArray(parsed.value)) {
    return { ok: false, kind: 'bad_response', status: 200, detail: null };
  }
  const entries: DoorBirdScheduleEntry[] = [];
  for (const raw of parsed.value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.input !== 'string') continue;
    const output = Array.isArray(obj.output) ? (obj.output as DoorBirdScheduleOutput[]) : [];
    entries.push({
      ...obj,
      input: obj.input,
      param: typeof obj.param === 'string' ? obj.param : '',
      output,
    });
  }
  return { ok: true, value: entries };
}

/** Writes one schedule entry via `POST /bha-api/schedule.cgi`. */
export async function saveSchedule(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  entry: DoorBirdScheduleEntry,
  signal?: AbortSignal,
): Promise<DoorBirdResult<void>> {
  const req = await rawRequest(ctx, target, '/bha-api/schedule.cgi', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify(entry),
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);

  const body = await readTextSafe(res);
  if (!body.ok) return { ok: false, kind: body.kind, status: 200, detail: null };
  if (!body.text.trim()) return { ok: true, value: undefined };

  const parsed = parseJsonSafe(body.text);
  if (parsed.ok && parsed.value && typeof parsed.value === 'object' && 'BHA' in parsed.value) {
    const bhaCheck = parseBhaSuccess(parsed.value);
    if (!bhaCheck.ok) {
      return { ok: false, kind: 'refused', status: 200, detail: bhaCheck.detail };
    }
  }
  return { ok: true, value: undefined };
}

/** Extracts sorted unique doorbell button parameters from `schedule.cgi` (defaults to `['1']`). */
export function extractDoorbellParams(schedules: readonly DoorBirdScheduleEntry[]): string[] {
  const params = new Set<string>();
  for (const entry of schedules) {
    if (entry.input !== 'doorbell') continue;
    const param = (entry.param ?? '').trim();
    params.add(param || '1');
  }
  if (params.size === 0) return ['1'];
  return [...params].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Short non-secret instance tag derived from `callbackToken` so two Whombats use distinct titles. */
export function instanceFavoriteTag(callbackToken: string): string {
  return createHash('sha256').update(callbackToken).digest('hex').slice(0, 6);
}

export function doorbellFavoriteTitle(callbackToken: string, param: string): string {
  return `whombat_${instanceFavoriteTag(callbackToken)}_doorbell_${param}`;
}

export function motionFavoriteTitle(callbackToken: string): string {
  return `whombat_${instanceFavoriteTag(callbackToken)}_motion`;
}

function favoritePathname(value: string): string | null {
  try {
    return new URL(value).pathname;
  } catch {
    return null;
  }
}

/** True when any HTTP favorite belongs to Home Assistant (so Whombat stays hands-off on schedules). */
export function hasHomeAssistantFavorite(favorites: readonly DoorBirdFavorite[]): boolean {
  return favorites.some((f) => f.title.trim().startsWith('Home Assistant'));
}

/** True only when a DoorBird HTTP favorite belongs to this exact Whombat instance (matched by token path). */
export function isOwnFavorite(favorite: DoorBirdFavorite, callbackToken: string): boolean {
  const pathname = favoritePathname(favorite.value);
  return Boolean(pathname?.startsWith(`/doorbird/${callbackToken}/`));
}

/**
 * Finds this instance's favorite for a trigger by exact whole URL first, then exact full pathname
 * (so a box IP/port change updates in place without `/doorbell/1` ever prefix-matching `/doorbell/10`).
 */
export function findOwnFavorite(
  favorites: readonly DoorBirdFavorite[],
  callbackToken: string,
  desiredUrl: string,
  urlPathSuffix: string,
): DoorBirdFavorite | null {
  const exactUrl = favorites.find((f) => f.value === desiredUrl);
  if (exactUrl) return exactUrl;
  const expectedPath = `/doorbird/${callbackToken}/${urlPathSuffix}`;
  return favorites.find((f) => favoritePathname(f.value) === expectedPath) ?? null;
}

function coversFullWeek(output: DoorBirdScheduleOutput): boolean {
  const weekdays = output.schedule?.weekdays;
  if (!Array.isArray(weekdays) || weekdays.length === 0) return false;
  return weekdays.some((slot) => {
    const from = Number(slot.from);
    const to = Number(slot.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return false;
    return (from === 0 && to >= 604799) || from === to + 1;
  });
}

/**
 * True when a schedule entry already has an HTTP output belonging to another app or Whombat instance.
 * DoorBird allows only one HTTP output per input/time slot, so Whombat must never write into an occupied slot.
 */
export function hasForeignHttpOutput(
  entry: DoorBirdScheduleEntry | undefined,
  ownFavIds: ReadonlySet<string>,
): boolean {
  if (!entry) return false;
  return entry.output.some((o) => o.event === 'http' && !ownFavIds.has(String(o.param ?? '')));
}

/** True when a schedule entry contains any HTTP output pointing to one of `ownFavIds`. */
export function hasOwnHttpOutput(
  entry: DoorBirdScheduleEntry | undefined,
  ownFavIds: ReadonlySet<string>,
): boolean {
  if (!entry) return false;
  return entry.output.some((o) => o.event === 'http' && ownFavIds.has(String(o.param ?? '')));
}

/** True when `entry` already triggers HTTP favorite `favId` continuously all week. */
export function hasAlwaysHttpOutput(entry: DoorBirdScheduleEntry, favId: string): boolean {
  return entry.output.some(
    (o) =>
      o.event === 'http' &&
      String(o.param ?? '') === favId &&
      (o.enabled === undefined || String(o.enabled) === '1') &&
      coversFullWeek(o),
  );
}

/** Adds or updates Whombat's all-week HTTP output without touching non-HTTP outputs (notify, sip, relay). */
export function mergeHttpScheduleOutput(
  existing: DoorBirdScheduleEntry | undefined,
  input: string,
  param: string,
  favId: string,
): DoorBirdScheduleEntry {
  const base: DoorBirdScheduleEntry = existing
    ? { ...existing, input, param: existing.param ?? param, output: [...existing.output] }
    : { input, param, output: [] };
  const preserved = base.output.filter((o) => !(o.event === 'http' && String(o.param ?? '') === favId));
  const whombatOutput: DoorBirdScheduleOutput = {
    enabled: '1',
    event: 'http',
    param: favId,
    schedule: {
      weekdays: [{ from: '0', to: '604799' }],
    },
  };
  return { ...base, output: [...preserved, whombatOutput] };
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

function normalizeScheduleOutput(o: DoorBirdScheduleOutput): string {
  return stableJson({
    enabled: o.enabled === undefined ? '1' : String(o.enabled),
    event: o.event,
    param: String(o.param ?? ''),
    schedule: o.schedule,
  });
}

function multisetCounts(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

/**
 * Verifies a read-back from `schedule.cgi` after a write:
 * confirms Whombat's all-week HTTP output is present AND every pre-existing non-Whombat output is intact.
 */
export function verifyScheduleWrite(
  beforeEntry: DoorBirdScheduleEntry | undefined,
  afterEntries: readonly DoorBirdScheduleEntry[],
  input: string,
  param: string,
  favId: string,
): boolean {
  const afterEntry = afterEntries.find((e) => e.input === input && (e.param ?? '') === param);
  if (!afterEntry || !hasAlwaysHttpOutput(afterEntry, favId)) {
    return false;
  }
  const isTargetWhombat = (o: DoorBirdScheduleOutput) =>
    o.event === 'http' && String(o.param ?? '') === favId;

  const beforeOthers = (beforeEntry?.output ?? [])
    .filter((o) => !isTargetWhombat(o))
    .map(normalizeScheduleOutput);
  const afterOthers = afterEntry.output.filter((o) => !isTargetWhombat(o)).map(normalizeScheduleOutput);

  if (beforeOthers.length !== afterOthers.length) return false;
  const beforeCounts = multisetCounts(beforeOthers);
  const afterCounts = multisetCounts(afterOthers);
  if (beforeCounts.size !== afterCounts.size) return false;
  for (const [key, count] of beforeCounts) {
    if (afterCounts.get(key) !== count) return false;
  }
  return true;
}

/** Removes only this instance's HTTP output references from a schedule entry, keeping all other outputs intact. */
export function removeHttpScheduleOutputs(
  entry: DoorBirdScheduleEntry,
  favIds: ReadonlySet<string>,
): { changed: boolean; entry: DoorBirdScheduleEntry } {
  const kept = entry.output.filter((o) => !(o.event === 'http' && favIds.has(String(o.param ?? ''))));
  if (kept.length === entry.output.length) {
    return { changed: false, entry };
  }
  return { changed: true, entry: { ...entry, output: kept } };
}

/** Collects every HTTP favorite ID currently referenced by any entry in `schedules`. */
export function referencedHttpFavoriteIds(schedules: readonly DoorBirdScheduleEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of schedules) {
    for (const o of entry.output) {
      if (o.event === 'http' && o.param !== undefined && o.param !== '') {
        ids.add(String(o.param));
      }
    }
  }
  return ids;
}

/** Opens the DoorBird `monitor.cgi` multipart event stream for doorbell and motion updates. */
export async function openMonitorStream(
  ctx: IntegrationContext,
  target: DoorBirdTarget,
  signal?: AbortSignal,
): Promise<DoorBirdResult<Response>> {
  const req = await rawRequest(ctx, target, '/bha-api/monitor.cgi?ring=doorbell,motionsensor', {
    signal,
  });
  if (!req.ok) return { ok: false, kind: req.kind, status: null, detail: req.detail };

  const { res } = req;
  if (res.status !== 200) return mapHttpErrorStatus(res);
  return { ok: true, value: res };
}

/**
 * Incremental, memory-bounded parser for DoorBird's `monitor.cgi` `multipart/x-mixed-replace` stream.
 * Caps buffered unterminated lines at `maxBufferChars` so a broken stream can never grow memory unboundedly.
 */
export class MonitorStreamParser {
  private buffer = '';
  private discardingLine = false;
  private readonly maxBufferChars: number;

  constructor(maxBufferChars = MAX_MONITOR_BUFFER_CHARS) {
    this.maxBufferChars = maxBufferChars;
  }

  get bufferedLength(): number {
    return this.buffer.length;
  }

  push(chunk: string): DoorBirdMonitorEvent[] {
    const events: DoorBirdMonitorEvent[] = [];
    let pos = 0;

    while (pos < chunk.length) {
      const nl = chunk.indexOf('\n', pos);
      if (this.discardingLine) {
        if (nl < 0) {
          return events;
        }
        pos = nl + 1;
        this.discardingLine = false;
        continue;
      }

      if (nl < 0) {
        const remaining = chunk.slice(pos);
        if (this.buffer.length + remaining.length > this.maxBufferChars) {
          this.buffer = '';
          this.discardingLine = true;
        } else {
          this.buffer += remaining;
        }
        break;
      }

      const part = chunk.slice(pos, nl);
      pos = nl + 1;
      if (this.buffer.length + part.length > this.maxBufferChars) {
        this.buffer = '';
        continue;
      }
      const line = (this.buffer + part).replace(/\r$/, '').trim();
      this.buffer = '';
      const ev = parseMonitorLine(line);
      if (ev) events.push(ev);
    }

    return events;
  }

  flush(): DoorBirdMonitorEvent[] {
    if (this.discardingLine) {
      this.discardingLine = false;
      this.buffer = '';
      return [];
    }
    const line = this.buffer.replace(/\r$/, '').trim();
    this.buffer = '';
    const ev = parseMonitorLine(line);
    return ev ? [ev] : [];
  }
}

export function parseMonitorLine(line: string): DoorBirdMonitorEvent | null {
  if (!line || line.startsWith('--') || line.toLowerCase().startsWith('content-')) {
    return null;
  }
  const match = /^(doorbell|motionsensor)([0-9]*):([HL])$/i.exec(line);
  if (!match) return null;
  const sensor = match[1]?.toLowerCase();
  const suffix = match[2] || null;
  const active = match[3]?.toUpperCase() === 'H';
  if (sensor === 'doorbell') {
    return { kind: 'doorbell', param: suffix, active };
  }
  return { kind: 'motion', active };
}
