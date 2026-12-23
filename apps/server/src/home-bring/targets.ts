/**
 * Live candidate discovery and target inspection for bringing Whombat connections to Whombat Home.
 *
 * Only the six catalog kinds Home can use (`unifi_protect`, `unifi_network`, `frigate`, `esphome`, `victron`,
 * `victron_evcs`) in the owner's own burrows are ever queried or inspected. Unrelated catalog kinds are never touched.
 * Because `unifi_network` consoles are probed live to check whether Protect accepts their key, the owner's own app
 * could infer from response timing that a console was checked; nobody else may call `bring.candidates`. Probes run
 * concurrently inside one 8-second wall-clock budget so a hanging or failing service never delays or breaks the others.
 */
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { addressIsPublic, catalogEntry, type JsonValue } from '@whombat/core';
import {
  BRING_CANDIDATES_MAX,
  BRING_DEVICES_MAX,
  type BringCandidate,
  type BringCandidates,
  type BringDevice,
  type BringDeviceRef,
  type BringFamily,
  type BringLogin,
  type BringState,
  HomeNetworkAddress,
  WhombatConnectionId,
} from '@whombat/home-api/v2';
import { and, asc, inArray } from 'drizzle-orm';
import { externalEffect } from '../commit/scope';
import { resolveCredential } from '../connections/credentials';
import { connectionPolicy } from '../connections/destination';
import { connectionFetch, pinOf, signedConnectionFetch } from '../connections/http';
import { socketLogin } from '../connections/socket/call';
import { openChannel, SocketClosed, SocketUpgradeRefused } from '../connections/socket/channel';
import { SocketProtocolError, SocketSignInRefused } from '../connections/socket/dialect';
import { esphomeSession } from '../connections/socket/esphome';
import { fillLoginParams, socketHttpUrl } from '../connections/socket/spec';
import { type CatalogConnectionRow, ConnectionAuthError } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import { normalisedPin, type OutboundResponse } from '../lib/outbound';
import type { Services } from '../services';
import { vaultNetOf } from '../vault/net';
import { type ModbusCheck, modbusCheck } from '../victron/check';
import { modbusPort } from '../victron/session';

/** The six catalog kinds a Whombat can bring along to Whombat Home. */
export const BRING_CATALOG_IDS = [
  'unifi_protect',
  'unifi_network',
  'frigate',
  'esphome',
  'victron',
  'victron_evcs',
] as const;
export type BringCatalogId = (typeof BRING_CATALOG_IDS)[number];

/** Overall wall-clock budget for `bring.candidates`, across all connections together. */
export const BRING_CANDIDATES_DEADLINE_MS = 8_000;

/** Fixed ports Whombat Home dials for each kind. */
export const HOME_FIXED_PORTS = {
  unifi: 443,
  frigate: 8971,
  victron: 502,
  esphomeNode: 6053,
} as const;

/** At most this many candidate hostnames are looked up per ESPHome device, and across all devices in one call. */
export const ESPHOME_DEVICE_LOOKUPS_MAX = 4;
export const ESPHOME_TOTAL_LOOKUPS_MAX = 32;

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const MAX_PROBE_BYTES = 256 * 1024;

/** Maps each supported catalog kind to its Home family and login provenance. */
export const CATALOG_TO_BRING: Readonly<Record<BringCatalogId, { family: BringFamily; login: BringLogin }>> =
  {
    unifi_protect: { family: 'unifi_protect', login: 'shared' },
    unifi_network: { family: 'unifi_protect', login: 'shared' },
    frigate: { family: 'frigate', login: 'made' },
    esphome: { family: 'esphome', login: 'own' },
    victron: { family: 'victron', login: 'none' },
    victron_evcs: { family: 'charger', login: 'none' },
  };

export function isBringCatalogId(id: string): id is BringCatalogId {
  return Object.hasOwn(CATALOG_TO_BRING, id);
}

/** A minimal open session to an ESPHome Device Builder WebSocket. */
export interface EsphomeBuilderClient {
  call(
    method: string,
    args?: JsonValue,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string }>;
  close(): void;
}

export type EsphomeOpenErrorKind = 'sign_in' | 'too_old' | 'unreachable';

export class EsphomeOpenError extends Error {
  constructor(
    readonly kind: EsphomeOpenErrorKind,
    message = kind,
  ) {
    super(message);
    this.name = 'EsphomeOpenError';
  }
}

export type BringFetchRequest = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** Pin the socket to this exact resolved IP address (verified against DNS and destination rules). */
  requireAddress?: string;
  /** Without a login only: accept exactly this certificate, whatever name it is for. */
  pin?: string;
  /** Connection `callTarget` fingerprint checked right before signing. */
  target?: string;
};

export type BringFetchResponse = Pick<
  OutboundResponse,
  'status' | 'body' | 'headers' | 'peerAddress' | 'peerCertSha256'
>;

export interface BringProbeDeps {
  /** Override candidate deadline in ms (default 8 s). */
  readonly candidateDeadlineMs?: number;
  /** Override signed HTTP requests (used in unit tests without sockets). */
  readonly signedFetch?: (
    services: Services,
    row: CatalogConnectionRow,
    req: BringFetchRequest,
    deadlineMs: number,
  ) => Promise<BringFetchResponse>;
  /** Override unsigned HTTP requests (used in unit tests without sockets). */
  readonly unsignedFetch?: (
    services: Services,
    row: CatalogConnectionRow,
    req: BringFetchRequest,
    deadlineMs: number,
  ) => Promise<BringFetchResponse>;
  /** Override opening an ESPHome Device Builder WebSocket (used in unit tests). */
  readonly openEsphome?: (
    services: Services,
    row: CatalogConnectionRow,
    deadlineMs: number,
  ) => Promise<EsphomeBuilderClient>;
  /** Override Modbus check for Victron GX / EVCS (used in unit tests). */
  readonly checkModbus?: (
    services: Services,
    catalogId: string,
    baseUrl: string,
    at: 'save' | 'call',
  ) => Promise<ModbusCheck>;
  /** Override hostname resolution (used in unit tests). */
  readonly resolveHost?: (hostname: string) => Promise<readonly { address: string; family: number }[]>;
}

export interface ParsedOrigin {
  readonly protocol: 'http:' | 'https:';
  readonly host: string;
  readonly hostname: string;
  readonly port: number;
  readonly origin: string;
}

/** Extracts credential-free origin and explicit/default port from an http(s) URL, or null. */
export function parseOrigin(rawUrl: string): ParsedOrigin | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const hostname = u.hostname.replace(/^\[|\]$/g, '');
    if (!hostname) return null;
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
    return {
      protocol: u.protocol,
      host: u.host,
      hostname,
      port,
      origin: `${u.protocol}//${u.host}`,
    };
  } catch {
    return null;
  }
}

/** Formats the connection's pinned SHA-256 certificate (`fields.fingerprint`) as upper-case colon pairs, or null. */
export function certificateOf(row: Pick<CatalogConnectionRow, 'fields'>): string | null {
  const raw = row.fields?.fingerprint;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const hex = normalisedPin(raw);
  if (!hex) return null;
  return hex.match(/../g)?.join(':') ?? null;
}

/** The first `length` bytes as letters and digits, one each. */
export function base32(bytes: Uint8Array, length: number): string {
  return Array.from(bytes.subarray(0, length), (byte) => BASE32[byte & 31]).join('');
}

/** Deterministic Home bring device ref (`bd_<16 base32 chars>`) from connection id and ESPHome YAML configuration. */
export function esphomeDeviceRef(connectionId: string, configuration: string): BringDeviceRef {
  const digest = createHash('sha256')
    .update('whombat-home-bring-device/1\0')
    .update(connectionId)
    .update('\0')
    .update(configuration)
    .digest();
  return `bd_${base32(digest, 16)}` as BringDeviceRef;
}

const UNIFI_SHORTNAMES: Readonly<Record<string, string>> = {
  UNVR: 'UNVR',
  UNVRPRO: 'UNVR Pro',
  UNVRINSTANT: 'UNVR Instant',
  UNVRI: 'UNVR Instant',
  ENVR: 'Enterprise NVR',
  UDM: 'Dream Machine',
  UDMPRO: 'Dream Machine Pro',
  UDMPROSE: 'Dream Machine SE',
  UDMSE: 'Dream Machine SE',
  UDMPROMAX: 'Dream Machine Pro Max',
  UCK: 'Cloud Key',
  UCKG2: 'Cloud Key Gen2',
  UCKG2PLUS: 'Cloud Key Gen2 Plus',
  UCKP: 'Cloud Key Gen2 Plus',
  UCKPLUS: 'Cloud Key Gen2 Plus',
  UCGMAX: 'Cloud Gateway Max',
  UCGULTRA: 'Cloud Gateway Ultra',
  UCGFIBER: 'Cloud Gateway Fiber',
  UDR: 'Dream Router',
  UDR7: 'Dream Router 7',
  UDW: 'Dream Wall',
  UDWPRO: 'Dream Wall Pro',
  UX: 'UniFi Express',
  UX7: 'UniFi Express 7',
  UXGPRO: 'Gateway Pro',
  UXGLITE: 'Gateway Lite',
  UXGMAX: 'Gateway Max',
  UXGFIBER: 'Gateway Fiber',
  UXGENT: 'Enterprise Fortress Gateway',
  EFG: 'Enterprise Fortress Gateway',
};

/** Sanitizes a short display name or label to one line with no control characters. */
function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw
    .replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .slice(0, max)
    .trim();
  return text.length > 0 ? text : null;
}

export function candidateName(label: string, fallback: string): string {
  return cleanText(label, 80) ?? fallback;
}

export function clipLabel(raw: unknown): string | null {
  return cleanText(raw, 40);
}

/** Formats UniFi's `/api/system` `hardware.shortname` using the same names as Whombat Home, or returns it sanitized. */
export function formatUnifiShortname(raw: unknown): string | null {
  const cleaned = cleanText(raw, 40);
  if (!cleaned) return null;
  const key = cleaned.replace(/[\s_-]+/g, '').toUpperCase();
  return UNIFI_SHORTNAMES[key] ?? cleaned;
}

/** Runs `promise` bounded by `ms`; resolves to `fallback` when the deadline passes without throwing. */
export async function raceDeadline<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  if (ms <= 0) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Resolves a host literal or DNS name to its current home-network IPv4 addresses within `deadlineAt`. */
export async function resolveHomeIpv4s(
  services: Services,
  hostname: string,
  deadlineAt: number,
  deps: Pick<BringProbeDeps, 'resolveHost'> = {},
): Promise<string[]> {
  const clean = hostname.trim().replace(/^\[|\]$/g, '');
  if (!clean) return [];
  const ipKind = isIP(clean);
  if (ipKind === 4) return HomeNetworkAddress.safeParse(clean).success ? [clean] : [];
  if (ipKind === 6) return [];

  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return [];
  const resolve = deps.resolveHost ?? ((host: string) => vaultNetOf(services).resolve(host));
  let records: readonly { address: string; family: number }[];
  try {
    records = await raceDeadline(resolve(clean), remaining, []);
  } catch {
    return [];
  }
  if (records.length === 0) return [];
  // Never treat a hostname that resolves to a public address as a home-network device.
  if (records.some((r) => addressIsPublic(r.address))) return [];
  const out: string[] = [];
  for (const r of records) {
    if (r.family !== 4 && isIP(r.address) !== 4) continue;
    if (HomeNetworkAddress.safeParse(r.address).success && !out.includes(r.address)) {
      out.push(r.address);
    }
  }
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseJsonBody(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
}

/** Whether this is UniFi Protect's own answer. A console without Protect may answer any path with a page. */
export function isProtectInfo(body: Buffer): boolean {
  const info = parseJsonBody(body);
  return (
    isRecord(info) && typeof info.applicationVersion === 'string' && info.applicationVersion.trim() !== ''
  );
}

/** Who Frigate says is signed in, in lower case, or null when it doesn't. */
export function frigateProfile(body: Buffer): { username: string; role: string } | null {
  const profile = parseJsonBody(body);
  if (!isRecord(profile)) return null;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
  return { username: text(profile.username), role: text(profile.role) };
}

/** Only an admin's own login can make a user for Home. */
export function isFrigateAdmin(body: Buffer): boolean {
  const profile = frigateProfile(body);
  return profile?.role === 'admin' && profile.username !== 'anonymous';
}

export async function defaultSignedFetch(
  services: Services,
  row: CatalogConnectionRow,
  req: BringFetchRequest,
  deadlineMs: number,
): Promise<BringFetchResponse> {
  return signedConnectionFetch(
    services,
    row,
    {
      method: req.method,
      url: req.url,
      ...(req.headers ? { headers: req.headers } : {}),
      ...(req.body !== undefined ? { body: req.body } : {}),
    },
    {
      deadlineMs,
      maxBytes: MAX_PROBE_BYTES,
      ...(req.requireAddress ? { requireAddress: req.requireAddress } : {}),
      ...(req.target ? { target: req.target } : {}),
    },
  );
}

export async function defaultUnsignedFetch(
  services: Services,
  row: CatalogConnectionRow,
  req: BringFetchRequest,
  deadlineMs: number,
): Promise<BringFetchResponse> {
  return connectionFetch(
    services,
    req.url,
    {
      method: req.method,
      ...(req.headers ? { headers: req.headers } : {}),
      ...(req.body !== undefined ? { body: req.body } : {}),
    },
    {
      effect: 'home_bring.probe',
      deadlineMs,
      maxBytes: MAX_PROBE_BYTES,
      ...(req.pin ? { pinnedCertSha256: req.pin } : pinOf(row)),
      ...(req.requireAddress ? { requireAddress: req.requireAddress } : {}),
    },
  );
}

/** Opens the ESPHome Device Builder WebSocket as the connection, mapping failures to `EsphomeOpenError`. */
export async function defaultOpenEsphome(
  services: Services,
  row: CatalogConnectionRow,
  deadlineMs: number,
): Promise<EsphomeBuilderClient> {
  const spec = catalogEntry('esphome')?.socket;
  if (!spec) throw new EsphomeOpenError('unreachable');
  if (row.status === 'needs_reauth') throw new EsphomeOpenError('sign_in');
  const deadlineAt = Date.now() + deadlineMs;
  let credential: Awaited<ReturnType<typeof resolveCredential>>['credential'];
  try {
    ({ credential } = await resolveCredential(services, row));
  } catch (err) {
    if (err instanceof ConnectionAuthError) throw new EsphomeOpenError('sign_in');
    throw new EsphomeOpenError('unreachable');
  }
  const login = socketLogin(credential, row.fields);
  const url = socketHttpUrl(row.baseUrl, spec);
  let channel: Awaited<ReturnType<typeof openChannel>>;
  try {
    const policy = await connectionPolicy(services, url, { ...pinOf(row), deadlineMs });
    channel = await externalEffect(
      'home_bring.esphome',
      () => openChannel(url, policy, { connectMs: Math.min(deadlineMs, 5_000) }),
      { idempotent: true },
    );
  } catch (err) {
    if (err instanceof SocketUpgradeRefused) {
      throw new EsphomeOpenError(err.refused ? 'sign_in' : 'too_old');
    }
    throw new EsphomeOpenError('unreachable');
  }

  try {
    const session = await esphomeSession(channel, deadlineAt);
    const signIn = spec.login;
    if (signIn && (signIn.when !== 'asked' || session.hello.asksSignIn)) {
      if (!login) throw new SocketSignInRefused('needed');
      const params = fillLoginParams(signIn.params, login);
      if (params === null) throw new SocketSignInRefused('needed');
      await session.signIn(signIn.method, params, deadlineAt);
    }
    return {
      async call(method, args) {
        const reply = await session.call(method, args ?? {}, { deadlineAt });
        if (!reply.ok) return { ok: false, code: reply.code ?? 'error' };
        return { ok: true, result: reply.result };
      },
      close() {
        channel.close();
      },
    };
  } catch (err) {
    channel.close();
    if (err instanceof SocketSignInRefused) throw new EsphomeOpenError('sign_in');
    if (err instanceof SocketProtocolError)
      throw new EsphomeOpenError(err.missing && !err.silent ? 'too_old' : 'unreachable');
    if (err instanceof SocketClosed) throw new EsphomeOpenError('unreachable');
    throw new EsphomeOpenError('unreachable');
  }
}

export interface ParsedEsphomeDevice {
  readonly config: string;
  readonly device: BringDeviceRef;
  readonly name: string;
  readonly rawAddresses: readonly string[];
  readonly noEncryption: boolean;
}

/** Parses ESPHome Device Builder's `devices/list` payload into normalized device metadata. */
export function parseEsphomeConfigured(connectionId: string, raw: unknown): ParsedEsphomeDevice[] {
  const configured = isRecord(raw) && Array.isArray(raw.configured) ? raw.configured : [];
  const out: ParsedEsphomeDevice[] = [];
  for (const item of configured) {
    if (!isRecord(item)) continue;
    const config = typeof item.configuration === 'string' ? item.configuration.trim() : '';
    if (!config) continue;
    const rs = isRecord(item.runtime_state) ? item.runtime_state : null;
    const rawAddresses: string[] = [];
    if (rs && Array.isArray(rs.ip_addresses)) {
      for (const addr of rs.ip_addresses) {
        if (typeof addr === 'string' && addr.trim()) rawAddresses.push(addr.trim());
      }
    }
    for (const candidate of [item.ip, item.address]) {
      if (typeof candidate === 'string' && candidate.trim() && !rawAddresses.includes(candidate.trim())) {
        rawAddresses.push(candidate.trim());
      }
    }
    const noEncryption =
      item.has_encryption === false ||
      item.encryption === false ||
      item.api_encryption === false ||
      item.encrypted === false ||
      rs?.has_encryption === false ||
      rs?.encryption === false;
    const name =
      cleanText(item.friendly_name, 80) ??
      cleanText(item.name, 80) ??
      cleanText(config, 80) ??
      'ESPHome device';
    out.push({
      config,
      device: esphomeDeviceRef(connectionId, config),
      name,
      rawAddresses,
      noEncryption,
    });
    if (out.length >= BRING_DEVICES_MAX) break;
  }
  return out;
}

/** Shared lookup budget across all ESPHome devices in one call. */
export interface LookupBudget {
  remaining: number;
}

/** Resolves one ESPHome device's current home-network IPv4 addresses within per-device and shared lookup limits. */
export async function resolveEsphomeDeviceAddresses(
  services: Services,
  device: Pick<ParsedEsphomeDevice, 'rawAddresses'>,
  deadlineAt: number,
  deps: Pick<BringProbeDeps, 'resolveHost'> = {},
  options: { budget?: LookupBudget; stopAtFirst?: boolean } = {},
): Promise<string[]> {
  const out: string[] = [];
  const names: string[] = [];
  // Prefer direct private IPv4 literals without spending DNS lookups.
  for (const raw of device.rawAddresses) {
    const kind = isIP(raw);
    if (kind === 4) {
      if (HomeNetworkAddress.safeParse(raw).success && !out.includes(raw)) out.push(raw);
      continue;
    }
    if (kind === 6) continue;
    if (names.length < ESPHOME_DEVICE_LOOKUPS_MAX && !names.includes(raw)) {
      names.push(raw);
    }
  }
  if (options.stopAtFirst && out.length > 0) return out;

  const budget = options.budget ?? { remaining: ESPHOME_TOTAL_LOOKUPS_MAX };
  for (const name of names) {
    if (Date.now() >= deadlineAt || budget.remaining <= 0) break;
    budget.remaining -= 1;
    const resolved = await resolveHomeIpv4s(services, name, deadlineAt, deps);
    for (const ip of resolved) {
      if (!out.includes(ip)) out.push(ip);
    }
    if (options.stopAtFirst && out.length > 0) break;
  }
  return out;
}

/* Per-kind live probes for `bring.candidates` --------------------------------------------------------------------- */

async function readUnifiAbout(
  services: Services,
  row: CatalogConnectionRow,
  origin: string,
  deadlineAt: number,
  deps: BringProbeDeps,
): Promise<string | null> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return null;
  const fetchUnsigned = deps.unsignedFetch ?? defaultUnsignedFetch;
  try {
    const res = await raceDeadline(
      fetchUnsigned(
        services,
        row,
        { method: 'GET', url: `${origin}/api/system`, headers: { Accept: 'application/json' } },
        remaining,
      ),
      remaining,
      null,
    );
    if (res?.status !== 200) return null;
    const json = parseJsonBody(res.body);
    if (!isRecord(json)) return null;
    const hw = isRecord(json.hardware) ? json.hardware : null;
    return formatUnifiShortname(hw?.shortname);
  } catch {
    return null;
  }
}

async function probeUnifiProtectKey(
  services: Services,
  row: CatalogConnectionRow,
  origin: string,
  deadlineAt: number,
  deps: BringProbeDeps,
): Promise<BringState> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return 'unreachable';
  const fetchSigned = deps.signedFetch ?? defaultSignedFetch;
  try {
    const res = await raceDeadline(
      fetchSigned(
        services,
        row,
        {
          method: 'GET',
          url: `${origin}/proxy/protect/integration/v1/meta/info`,
          headers: { Accept: 'application/json' },
        },
        remaining,
      ),
      remaining,
      null,
    );
    if (!res) return 'unreachable';
    if (res.status === 200) return isProtectInfo(res.body) ? 'ready' : 'too_old';
    if (res.status === 401 || res.status === 403) return 'sign_in';
    if (res.status === 404) return 'too_old';
    return 'unreachable';
  } catch (err) {
    if (err instanceof ConnectionAuthError) return 'sign_in';
    return 'unreachable';
  }
}

async function probeUnifiProtect(
  services: Services,
  row: CatalogConnectionRow,
  parsed: ParsedOrigin,
  address: string,
  deadlineAt: number,
  deps: BringProbeDeps,
): Promise<BringCandidate> {
  const isHomePort = parsed.protocol === 'https:' && parsed.port === HOME_FIXED_PORTS.unifi;
  const base: Omit<BringCandidate, 'about' | 'state'> = {
    connection: row.id,
    family: 'unifi_protect',
    name: candidateName(row.label, 'UniFi Protect'),
    address,
    certificate: isHomePort ? certificateOf(row) : null,
    login: 'shared',
    devices: [],
  };
  // Home dials UniFi Protect only over HTTPS on port 443.
  if (!isHomePort) {
    return { ...base, about: null, state: 'unreachable' };
  }
  if (row.status === 'needs_reauth' || !row.secretEnc) {
    const about = await readUnifiAbout(services, row, parsed.origin, deadlineAt, deps);
    return { ...base, about, state: 'sign_in' };
  }
  const [state, about] = await Promise.all([
    probeUnifiProtectKey(services, row, parsed.origin, deadlineAt, deps),
    readUnifiAbout(services, row, parsed.origin, deadlineAt, deps),
  ]);
  return { ...base, about, state };
}

async function probeUnifiNetwork(
  services: Services,
  row: CatalogConnectionRow,
  parsed: ParsedOrigin,
  address: string,
  deadlineAt: number,
  deps: BringProbeDeps,
): Promise<BringCandidate | null> {
  // UniFi Network counts only on port 443 when Protect on the same console accepts its stored key.
  if (parsed.protocol !== 'https:' || parsed.port !== HOME_FIXED_PORTS.unifi) return null;
  if (row.status === 'needs_reauth' || !row.secretEnc) return null;
  const [state, about] = await Promise.all([
    probeUnifiProtectKey(services, row, parsed.origin, deadlineAt, deps),
    readUnifiAbout(services, row, parsed.origin, deadlineAt, deps),
  ]);
  if (state !== 'ready') return null;
  return {
    connection: row.id,
    family: 'unifi_protect',
    name: candidateName(row.label, 'UniFi Protect'),
    about,
    address,
    certificate: certificateOf(row),
    login: 'shared',
    state: 'ready',
    devices: [],
  };
}

async function probeFrigate(
  services: Services,
  row: CatalogConnectionRow,
  parsed: ParsedOrigin,
  address: string,
  deadlineAt: number,
  deps: BringProbeDeps,
): Promise<BringCandidate> {
  const isHomePort = parsed.protocol === 'https:' && parsed.port === HOME_FIXED_PORTS.frigate;
  const base: Omit<BringCandidate, 'state'> = {
    connection: row.id,
    family: 'frigate',
    name: candidateName(row.label, 'Frigate'),
    about: null,
    address,
    certificate: isHomePort ? certificateOf(row) : null,
    login: 'made',
    devices: [],
  };
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return { ...base, state: 'unreachable' };

  // Unauthenticated Frigate (typically port 5000): address comes along, person fills in the login on Home.
  if (row.signIn === 'none') {
    const fetchUnsigned = deps.unsignedFetch ?? defaultUnsignedFetch;
    try {
      const res = await raceDeadline(
        fetchUnsigned(
          services,
          row,
          { method: 'GET', url: `${parsed.origin}/api/version`, headers: { Accept: 'application/json' } },
          remaining,
        ),
        remaining,
        null,
      );
      return { ...base, state: res && res.status >= 200 && res.status < 300 ? 'no_login' : 'unreachable' };
    } catch {
      return { ...base, state: 'unreachable' };
    }
  }

  // Home reaches Frigate only over HTTPS on port 8971.
  if (!isHomePort) {
    return { ...base, state: 'unreachable' };
  }
  if (row.status === 'needs_reauth' || !row.secretEnc) {
    return { ...base, state: 'sign_in' };
  }

  const fetchSigned = deps.signedFetch ?? defaultSignedFetch;
  try {
    const res = await raceDeadline(
      fetchSigned(
        services,
        row,
        { method: 'GET', url: `${parsed.origin}/api/profile`, headers: { Accept: 'application/json' } },
        remaining,
      ),
      remaining,
      null,
    );
    if (!res) return { ...base, state: 'unreachable' };
    if (res.status === 401 || res.status === 403) return { ...base, state: 'sign_in' };
    if (res.status === 404) return { ...base, state: 'too_old' };
    if (res.status !== 200) return { ...base, state: 'unreachable' };
    return { ...base, state: isFrigateAdmin(res.body) ? 'ready' : 'no_login' };
  } catch (err) {
    if (err instanceof ConnectionAuthError) return { ...base, state: 'sign_in' };
    return { ...base, state: 'unreachable' };
  }
}

async function probeEsphome(
  services: Services,
  row: CatalogConnectionRow,
  deadlineAt: number,
  deps: BringProbeDeps,
): Promise<BringCandidate> {
  const base: Omit<BringCandidate, 'state' | 'devices'> = {
    connection: row.id,
    family: 'esphome',
    name: candidateName(row.label, 'ESPHome'),
    about: null,
    address: null,
    certificate: null,
    login: 'own',
  };
  if (row.status === 'needs_reauth') return { ...base, state: 'sign_in', devices: [] };
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return { ...base, state: 'unreachable', devices: [] };

  const open = deps.openEsphome ?? defaultOpenEsphome;
  let client: EsphomeBuilderClient | null = null;
  let timedOut = false;
  try {
    const opening = open(services, row, remaining);
    // If opening finishes after the deadline already returned null, close the late socket immediately.
    void opening.then(
      (c) => {
        if (timedOut) c.close();
      },
      () => {},
    );
    client = await raceDeadline(opening, remaining, null);
    if (!client) {
      timedOut = true;
      return { ...base, state: 'unreachable', devices: [] };
    }
    const listRemaining = deadlineAt - Date.now();
    if (listRemaining <= 0) return { ...base, state: 'unreachable', devices: [] };
    const reply = await raceDeadline(client.call('devices/list', {}), listRemaining, null);
    if (!reply) return { ...base, state: 'unreachable', devices: [] };
    if (!reply.ok) {
      if (reply.code === 'unknown_command') return { ...base, state: 'too_old', devices: [] };
      if (reply.code === 'not_authenticated') return { ...base, state: 'sign_in', devices: [] };
      return { ...base, state: 'unreachable', devices: [] };
    }
    const parsed = parseEsphomeConfigured(row.id, reply.result);
    // Devices that explicitly report no encryption cannot come along to Home.
    const encrypted = parsed.filter((d) => !d.noEncryption);
    const lookupBudget: LookupBudget = { remaining: ESPHOME_TOTAL_LOOKUPS_MAX };
    const devices: BringDevice[] = await Promise.all(
      encrypted.map(async (d): Promise<BringDevice> => {
        const ips = await resolveEsphomeDeviceAddresses(services, d, deadlineAt, deps, {
          budget: lookupBudget,
          stopAtFirst: true,
        });
        return { device: d.device, name: d.name, address: ips[0] ?? null };
      }),
    );
    return { ...base, state: 'ready', devices };
  } catch (err) {
    if (err instanceof EsphomeOpenError) return { ...base, state: err.kind, devices: [] };
    return { ...base, state: 'unreachable', devices: [] };
  } finally {
    client?.close();
  }
}

async function probeVictron(
  services: Services,
  row: CatalogConnectionRow,
  address: string,
  deadlineAt: number,
  deps: BringProbeDeps,
): Promise<BringCandidate> {
  const isEvcs = row.catalogId === 'victron_evcs';
  const base: Omit<BringCandidate, 'about' | 'state'> = {
    connection: row.id,
    family: isEvcs ? 'charger' : 'victron',
    name: candidateName(row.label, isEvcs ? 'Victron EV Charging Station' : 'Victron Energy'),
    address,
    certificate: null,
    login: 'none',
    devices: [],
  };
  // Home dials Victron Modbus TCP only on fixed port 502.
  if (modbusPort(row.baseUrl) !== HOME_FIXED_PORTS.victron) {
    return { ...base, about: null, state: 'unreachable' };
  }
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return { ...base, about: null, state: 'unreachable' };
  const runCheck = deps.checkModbus ?? modbusCheck;
  try {
    const result = await raceDeadline(
      runCheck(services, row.catalogId, row.baseUrl, 'call'),
      remaining,
      null,
    );
    if (!result?.ok) return { ...base, about: null, state: 'unreachable' };
    const about = isEvcs ? clipLabel(result.json.model) : null;
    return { ...base, about, state: 'ready' };
  } catch {
    return { ...base, about: null, state: 'unreachable' };
  }
}

/* Public entry point ---------------------------------------------------------------------------------------------- */

/**
 * Lists every connection in `burrowIds` that Home can use too, probed live in parallel within 8 seconds total.
 * Connections of any other kind, or without a resolvable home-network IPv4 address (except ESPHome), are left out.
 */
export async function listBringCandidates(
  services: Services,
  burrowIds: readonly string[],
  deps: BringProbeDeps = {},
): Promise<BringCandidates> {
  if (burrowIds.length === 0) return { candidates: [] };
  const deadlineMs = deps.candidateDeadlineMs ?? BRING_CANDIDATES_DEADLINE_MS;
  const deadlineAt = Date.now() + deadlineMs;

  const rows = await services.db
    .select()
    .from(catalogConnections)
    .where(
      and(
        inArray(catalogConnections.catalogId, [...BRING_CATALOG_IDS]),
        inArray(catalogConnections.burrowId, [...burrowIds]),
      ),
    )
    .orderBy(asc(catalogConnections.createdAt));

  const validRows = rows.filter(
    (row): row is CatalogConnectionRow & { catalogId: BringCatalogId } =>
      isBringCatalogId(row.catalogId) && WhombatConnectionId.safeParse(row.id).success,
  );
  if (validRows.length === 0) return { candidates: [] };

  // Resolve hostnames for all non-ESPHome connections in parallel first so we know which consoles are covered
  // by `unifi_protect` before deciding whether to probe `unifi_network`.
  const resolved = await Promise.all(
    validRows.map(async (row) => {
      if (row.catalogId === 'esphome') {
        return { row, parsed: parseOrigin(row.baseUrl), ips: [] as string[] };
      }
      const parsed = parseOrigin(row.baseUrl);
      if (!parsed) return { row, parsed: null, ips: [] as string[] };
      const ips = await resolveHomeIpv4s(services, parsed.hostname, deadlineAt, deps);
      return { row, parsed, ips };
    }),
  );

  const protectIps = new Set<string>();
  const protectHosts = new Set<string>();
  for (const entry of resolved) {
    if (entry.row.catalogId !== 'unifi_protect') continue;
    if (entry.parsed) protectHosts.add(entry.parsed.hostname.toLowerCase());
    for (const ip of entry.ips) protectIps.add(ip);
  }

  // Probe every eligible connection concurrently; one hanging or throwing never breaks the others.
  const probed = await Promise.all(
    resolved.map(async ({ row, parsed, ips }): Promise<BringCandidate | null> => {
      try {
        if (row.catalogId === 'esphome') {
          return await raceDeadline(
            probeEsphome(services, row, deadlineAt, deps),
            Math.max(1, deadlineAt - Date.now()),
            {
              connection: row.id,
              family: 'esphome',
              name: candidateName(row.label, 'ESPHome'),
              about: null,
              address: null,
              certificate: null,
              login: 'own',
              state: 'unreachable',
              devices: [],
            },
          );
        }
        const address = ips[0];
        if (!parsed || !address) return null;

        if (row.catalogId === 'unifi_network') {
          if (protectHosts.has(parsed.hostname.toLowerCase()) || ips.some((ip) => protectIps.has(ip))) {
            return null;
          }
          return await raceDeadline(
            probeUnifiNetwork(services, row, parsed, address, deadlineAt, deps),
            Math.max(1, deadlineAt - Date.now()),
            null,
          );
        }

        const fallback: BringCandidate = {
          connection: row.id,
          family: CATALOG_TO_BRING[row.catalogId].family,
          name: candidateName(row.label, row.catalogId),
          about: null,
          address,
          certificate:
            row.catalogId === 'unifi_protect' || row.catalogId === 'frigate' ? certificateOf(row) : null,
          login: CATALOG_TO_BRING[row.catalogId].login,
          state: 'unreachable',
          devices: [],
        };

        const task =
          row.catalogId === 'unifi_protect'
            ? probeUnifiProtect(services, row, parsed, address, deadlineAt, deps)
            : row.catalogId === 'frigate'
              ? probeFrigate(services, row, parsed, address, deadlineAt, deps)
              : probeVictron(services, row, address, deadlineAt, deps);

        return await raceDeadline(task, Math.max(1, deadlineAt - Date.now()), fallback);
      } catch {
        if (row.catalogId === 'unifi_network') return null;
        if (row.catalogId === 'esphome') {
          return {
            connection: row.id,
            family: 'esphome',
            name: candidateName(row.label, 'ESPHome'),
            about: null,
            address: null,
            certificate: null,
            login: 'own',
            state: 'unreachable',
            devices: [],
          };
        }
        const address = ips[0];
        if (!address) return null;
        return {
          connection: row.id,
          family: CATALOG_TO_BRING[row.catalogId].family,
          name: candidateName(row.label, row.catalogId),
          about: null,
          address,
          certificate:
            row.catalogId === 'unifi_protect' || row.catalogId === 'frigate' ? certificateOf(row) : null,
          login: CATALOG_TO_BRING[row.catalogId].login,
          state: 'unreachable',
          devices: [],
        };
      }
    }),
  );

  // Deduplicate multiple `unifi_network` rows targeting the same console IP.
  const seenNetworkProtectIps = new Set<string>();
  const candidates: BringCandidate[] = [];
  for (let i = 0; i < probed.length; i++) {
    const c = probed[i];
    if (!c) continue;
    const src = resolved[i];
    if (src?.row.catalogId === 'unifi_network' && c.address) {
      if (seenNetworkProtectIps.has(c.address)) continue;
      seenNetworkProtectIps.add(c.address);
    }
    candidates.push(c);
    if (candidates.length >= BRING_CANDIDATES_MAX) break;
  }

  return { candidates };
}
