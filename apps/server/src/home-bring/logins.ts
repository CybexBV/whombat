/**
 * Per-kind login handover for Whombat Home: verifies each lock against the live connection and seals the resulting
 * login so only the Home box's draft can open it.
 *
 * - UniFi Protect (and UniFi Network when Protect on port 443 accepts the key): makes its signed check directly to
 *   `lock.address` over a fresh TLS socket, confirms the socket's leaf certificate matches `lock.certificate` and the
 *   stored connection still matches `callTarget(row)`, and seals Whombat's stored API key.
 * - Frigate: only with an admin login on HTTPS port 8971; connects directly to `lock.address` and checks the socket's
 *   leaf certificate matches `lock.certificate`. Derives the viewer password from this Whombat's master key, the
 *   connection id and the Home box PeerId (`services.custody.mac`), tries at most three existing users whose name
 *   starts with ours before creating a new `viewer` user, coalesces concurrent creations per ticket and connection,
 *   refuses an unreadable user list, and re-checks `keepStoredTarget` right before sealing.
 * - ESPHome: reads `devices/list` and each device's Noise encryption key over the Device Builder WebSocket, bounds
 *   hostname lookups, re-checks `keepStoredTarget` before sealing; older servers return `too_old`, and devices without
 *   encryption or an address cannot come along.
 * - Victron GX and EV Charging Station take no login.
 */
import {
  type BringFamily,
  type BringItem,
  type BringLogin,
  type BringProblem,
  type ConnectionFamily,
  type SealedLogin,
  TypedLogin,
} from '@whombat/home-api/v2';
import { and, inArray } from 'drizzle-orm';
import { ConnectionChangedError, callTarget } from '../connections/call-target';
import { openConnectionSecret } from '../connections/crypto';
import { currentRow, keepStoredTarget } from '../connections/http';
import { candidateNames } from '../connections/provision/home-common';
import { type CatalogConnectionRow, ConnectionAuthError } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import {
  InvalidLockKeyError,
  lockMatchesCurrentTarget,
  lockMatchesVerifiedTlsSocket,
  sealLoginForLock,
  verifyConnectionLock,
} from './crypto';
import {
  type BringProbeDeps,
  CATALOG_TO_BRING,
  certificateOf,
  defaultOpenEsphome,
  defaultSignedFetch,
  defaultUnsignedFetch,
  ESPHOME_TOTAL_LOOKUPS_MAX,
  type EsphomeBuilderClient,
  EsphomeOpenError,
  HOME_FIXED_PORTS,
  isBringCatalogId,
  type LookupBudget,
  type ParsedEsphomeDevice,
  parseEsphomeConfigured,
  parseJsonBody,
  parseOrigin,
  resolveEsphomeDeviceAddresses,
  resolveHomeIpv4s,
} from './targets';

const HANDOVER_DEADLINE_MS = 15_000;
const FRIGATE_NAME_TRIES = 20;
const FRIGATE_NAME_BASE_MAX = 56;
/** Cap on login probes for existing matching Frigate viewer names (Frigate rate-limits wrong logins). */
const FRIGATE_REUSE_TRIES = 3;
const FRIGATE_MAC_PURPOSE = 'home-bring/frigate/1';
const FRIGATE_MAC_ALT_PURPOSE = 'home-bring/frigate/1/alt';
const NOISE_KEY_RE = /^[A-Za-z0-9+/]{43}=$/;

export interface CreatedFrigateAccount {
  readonly username: string;
  readonly password: string;
}

export type FrigateInFlightResult =
  | { readonly ok: true; readonly account: CreatedFrigateAccount }
  | { readonly ok: false; readonly problem: BringProblem };

export interface HandOverDeps extends BringProbeDeps {
  /** Override per-item network deadline in ms (default 15 s). */
  readonly handOverDeadlineMs?: number;
  /** Override custody secret decryption (used in unit tests without master key). */
  readonly openSecret?: (services: Services, row: CatalogConnectionRow) => string | null;
  /** Override Frigate viewer password derivation (tests only). */
  readonly generatePassword?: (connectionId: string, box: string) => string;
  /** Override HPKE ephemeral key seed for deterministic vector tests only. */
  readonly ephemeralIkm?: Uint8Array;
}

export interface HandOverAuditDetail {
  readonly row: CatalogConnectionRow;
  readonly family: BringFamily;
  readonly loginKind: Exclude<BringLogin, 'none'>;
  readonly deviceName?: string;
}

export type HandOverItemOutcome =
  | { readonly status: 'sealed'; readonly login: SealedLogin; readonly audit: HandOverAuditDetail }
  | { readonly status: 'problem'; readonly problem: BringProblem };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Builds a Frigate-safe ASCII `[a-z0-9_]` username base from a home name (max 56 chars, leaving room for `_20`). */
export function frigateUsernameBase(home: string): string {
  const slug = home
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = slug ? `whombat_home_${slug}` : 'whombat_home';
  return base.slice(0, FRIGATE_NAME_BASE_MAX).replace(/_+$/g, '') || 'whombat_home';
}

function defaultOpenSecret(services: Services, row: CatalogConnectionRow): string | null {
  if (!row.secretEnc) return null;
  return openConnectionSecret(services.custody, row.id, 'secret', row.secretEnc);
}

/**
 * Derives a deterministic, high-entropy password for Frigate's viewer user for `(this Whombat, connection, Home box)`
 * using a labelled HMAC under custody key material. Never stored, never logged, and never equal to Whombat's own
 * Frigate password.
 */
function deriveFrigatePassword(
  services: Services,
  connectionId: string,
  box: string,
  ownPassword: string | null,
  deps: HandOverDeps,
): string {
  const message = `${connectionId}\0${box}`;
  const primary = deps.generatePassword
    ? deps.generatePassword(connectionId, box)
    : services.custody.mac(FRIGATE_MAC_PURPOSE, message);
  if (!ownPassword || primary !== ownPassword) return primary;
  return services.custody.mac(FRIGATE_MAC_ALT_PURPOSE, message);
}

function extractSetCookieValue(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | null {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const prefix = `${name}=`;
  for (const header of list) {
    const first = header.split(';', 1)[0]?.trim() ?? '';
    if (first.startsWith(prefix)) {
      const value = first.slice(prefix.length).trim();
      if (value) return value;
    }
  }
  return null;
}

function extractNoiseKey(raw: unknown): string | null {
  let candidate: unknown = raw;
  if (isRecord(raw)) {
    candidate = raw.key ?? raw.encryption_key ?? raw.api_key ?? null;
  }
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  return NOISE_KEY_RE.test(trimmed) ? trimmed : null;
}

function alreadyExistsBody(body: Buffer): boolean {
  const text = body.toString('utf8').toLowerCase();
  return /exist|duplicate|already|taken|unique|conflict/.test(text);
}

/**
 * Strictly parses Frigate's `GET /api/users` response: it must be an array of usernames or objects with a non-empty
 * string `username`. Any other shape returns null so we refuse rather than treat an unreadable response as empty.
 */
function parseFrigateUsernames(json: unknown): string[] | null {
  if (!Array.isArray(json)) return null;
  const names: string[] = [];
  for (const entry of json) {
    if (typeof entry === 'string' && entry.trim()) {
      names.push(entry.trim());
    } else if (isRecord(entry) && typeof entry.username === 'string' && entry.username.trim()) {
      names.push(entry.username.trim());
    } else {
      return null;
    }
  }
  return names;
}

/** Picks up to `FRIGATE_REUSE_TRIES` existing Frigate usernames that start with our base (`base` or `base_*`), exact first. */
function reusableFrigateNames(existing: readonly string[], base: string): string[] {
  const lowerBase = base.toLowerCase();
  const prefix = `${lowerBase}_`;
  const exact: string[] = [];
  const suffixed: string[] = [];
  const seen = new Set<string>();
  for (const name of existing) {
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    if (lower === lowerBase) {
      seen.add(lower);
      exact.push(name);
    } else if (lower.startsWith(prefix)) {
      seen.add(lower);
      suffixed.push(name);
    }
  }
  return [...exact, ...suffixed].slice(0, FRIGATE_REUSE_TRIES);
}

/** Maps a `ConnectionChangedError` to `not_connected` when the connection was removed, or `moved` when edited. */
async function problemForChangedConnection(services: Services, connectionId: string): Promise<BringProblem> {
  const live = await currentRow(services, connectionId);
  return live ? 'moved' : 'not_connected';
}

async function sealIfUnchanged(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  item: BringItem,
  login: TypedLogin,
  audit: HandOverAuditDetail,
  deps: HandOverDeps,
): Promise<HandOverItemOutcome> {
  try {
    await keepStoredTarget(services, row.id, target);
  } catch (err) {
    if (err instanceof ConnectionChangedError) {
      return { status: 'problem', problem: await problemForChangedConnection(services, row.id) };
    }
    throw err;
  }
  try {
    const sealed = await sealLoginForLock(item.lock, login, deps.ephemeralIkm);
    return { status: 'sealed', login: sealed, audit };
  } catch (err) {
    if (err instanceof InvalidLockKeyError) return { status: 'problem', problem: 'lock' };
    throw err;
  }
}

/* UniFi Protect & UniFi Network ----------------------------------------------------------------------------------- */

async function handOverUnifi(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  item: BringItem,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<HandOverItemOutcome> {
  const parsed = parseOrigin(row.baseUrl);
  // Home dials UniFi Protect only over HTTPS on port 443.
  if (parsed?.protocol !== 'https:' || parsed.port !== HOME_FIXED_PORTS.unifi) {
    return { status: 'problem', problem: 'moved' };
  }
  const pinned = certificateOf(row);
  const addresses = await resolveHomeIpv4s(services, parsed.hostname, deadlineAt, deps);
  if (
    !lockMatchesCurrentTarget(item.lock, {
      addresses,
      certificate: pinned,
      expectsTls: true,
    })
  ) {
    return { status: 'problem', problem: 'moved' };
  }
  if (row.status === 'needs_reauth') return { status: 'problem', problem: 'sign_in' };
  const secret = (deps.openSecret ?? defaultOpenSecret)(services, row);
  if (!secret) return { status: 'problem', problem: 'sign_in' };

  const remaining = Math.max(1, deadlineAt - Date.now());
  const fetchSigned = deps.signedFetch ?? defaultSignedFetch;
  let res: Awaited<ReturnType<typeof defaultSignedFetch>>;
  try {
    res = await fetchSigned(
      services,
      row,
      {
        method: 'GET',
        url: `${parsed.origin}/proxy/protect/integration/v1/meta/info`,
        headers: { Accept: 'application/json' },
        requireAddress: item.lock.address,
        target,
      },
      remaining,
    );
  } catch (err) {
    if (err instanceof ConnectionChangedError) {
      return { status: 'problem', problem: await problemForChangedConnection(services, row.id) };
    }
    if (err instanceof ConnectionAuthError) return { status: 'problem', problem: 'sign_in' };
    return { status: 'problem', problem: 'unreachable' };
  }

  if (res.status === 401 || res.status === 403) return { status: 'problem', problem: 'sign_in' };
  if (res.status === 404) return { status: 'problem', problem: 'too_old' };
  if (res.status !== 200) return { status: 'problem', problem: 'unreachable' };

  if (
    !lockMatchesVerifiedTlsSocket(item.lock, {
      peerAddress: res.peerAddress,
      peerCertSha256: res.peerCertSha256,
      pinnedCertificate: pinned,
    })
  ) {
    return { status: 'problem', problem: 'moved' };
  }

  const login = TypedLogin.safeParse({ kind: 'api_key', key: secret });
  if (!login.success) return { status: 'problem', problem: 'refused' };
  return sealIfUnchanged(
    services,
    row,
    target,
    item,
    login.data,
    { row, family: 'unifi_protect', loginKind: 'shared' },
    deps,
  );
}

/* Frigate --------------------------------------------------------------------------------------------------------- */

/**
 * Tests whether a Frigate viewer account exists with our derived HMAC password at `lock.address` and the exact
 * certificate in `lock`. Because the password is a 256-bit HMAC bound to `(Whombat, connection, box)`, a 200 login
 * proves it is our own viewer user. Logs out the temporary probe session quietly.
 */
async function confirmCreatedFrigateUser(
  services: Services,
  row: CatalogConnectionRow,
  origin: string,
  account: CreatedFrigateAccount,
  lock: BringItem['lock'],
  pinned: string | null,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<boolean> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return false;
  const fetchUnsigned = deps.unsignedFetch ?? defaultUnsignedFetch;
  try {
    const res = await fetchUnsigned(
      services,
      row,
      {
        method: 'POST',
        url: `${origin}/api/login`,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ user: account.username, password: account.password }),
        requireAddress: lock.address,
      },
      remaining,
    );
    if (res.status < 200 || res.status >= 300) return false;
    if (
      !lockMatchesVerifiedTlsSocket(lock, {
        peerAddress: res.peerAddress,
        peerCertSha256: res.peerCertSha256,
        pinnedCertificate: pinned,
      })
    ) {
      return false;
    }
    const token = extractSetCookieValue(res.headers, 'frigate_token');
    if (token) {
      const logoutMs = Math.min(2_000, Math.max(200, deadlineAt - Date.now()));
      await fetchUnsigned(
        services,
        row,
        {
          method: 'GET',
          url: `${origin}/api/logout`,
          headers: { Cookie: `frigate_token=${token}` },
          requireAddress: lock.address,
        },
        logoutMs,
      ).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

async function resolveOrCreateFrigateAccount(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  origin: string,
  pinned: string | null,
  lock: BringItem['lock'],
  box: string,
  home: string,
  cacheKey: string,
  frigateCreated: Map<string, CreatedFrigateAccount>,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<FrigateInFlightResult> {
  const fetchSigned = deps.signedFetch ?? defaultSignedFetch;

  // List existing users strictly: an unreadable shape stops with `refused` rather than acting as empty.
  let existingNames: string[];
  const usersRemaining = Math.max(1, deadlineAt - Date.now());
  try {
    const usersRes = await fetchSigned(
      services,
      row,
      {
        method: 'GET',
        url: `${origin}/api/users`,
        headers: { Accept: 'application/json' },
        requireAddress: lock.address,
        target,
      },
      usersRemaining,
    );
    if (usersRes.status === 401) return { ok: false, problem: 'sign_in' };
    if (usersRes.status === 403) return { ok: false, problem: 'no_login' };
    if (usersRes.status === 404) return { ok: false, problem: 'too_old' };
    if (usersRes.status !== 200) return { ok: false, problem: 'unreachable' };
    if (
      !lockMatchesVerifiedTlsSocket(lock, {
        peerAddress: usersRes.peerAddress,
        peerCertSha256: usersRes.peerCertSha256,
        pinnedCertificate: pinned,
      })
    ) {
      return { ok: false, problem: 'moved' };
    }
    const parsedUsers = parseFrigateUsernames(parseJsonBody(usersRes.body));
    if (!parsedUsers) return { ok: false, problem: 'refused' };
    existingNames = parsedUsers;
  } catch (err) {
    if (err instanceof ConnectionChangedError) {
      return { ok: false, problem: await problemForChangedConnection(services, row.id) };
    }
    if (err instanceof ConnectionAuthError) return { ok: false, problem: 'sign_in' };
    return { ok: false, problem: 'unreachable' };
  }

  const base = frigateUsernameBase(home);
  const ownPassword = (deps.openSecret ?? defaultOpenSecret)(services, row);
  const password = deriveFrigatePassword(services, row.id, box, ownPassword, deps);

  // First try to reuse an existing viewer user we created earlier for this box (at most 3 tries so Frigate never locks out).
  for (const existingUser of reusableFrigateNames(existingNames, base)) {
    const candidate: CreatedFrigateAccount = { username: existingUser, password };
    if (await confirmCreatedFrigateUser(services, row, origin, candidate, lock, pinned, deadlineAt, deps)) {
      frigateCreated.set(cacheKey, candidate);
      return { ok: true, account: candidate };
    }
  }

  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  for (const username of candidateNames(base, '_', FRIGATE_NAME_TRIES)) {
    if (taken.has(username.toLowerCase())) continue;

    const createRemaining = Math.max(1, deadlineAt - Date.now());
    try {
      const res = await fetchSigned(
        services,
        row,
        {
          method: 'POST',
          url: `${origin}/api/users`,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ username, password, role: 'viewer' }),
          requireAddress: lock.address,
          target,
        },
        createRemaining,
      );
      if (res.status >= 200 && res.status < 300) {
        if (
          !lockMatchesVerifiedTlsSocket(lock, {
            peerAddress: res.peerAddress,
            peerCertSha256: res.peerCertSha256,
            pinnedCertificate: pinned,
          })
        ) {
          return { ok: false, problem: 'moved' };
        }
        const created: CreatedFrigateAccount = { username, password };
        frigateCreated.set(cacheKey, created);
        return { ok: true, account: created };
      }
      if (res.status === 409 || ((res.status === 400 || res.status === 422) && alreadyExistsBody(res.body))) {
        taken.add(username.toLowerCase());
        continue;
      }
      if (res.status === 401) return { ok: false, problem: 'sign_in' };
      if (res.status === 404) return { ok: false, problem: 'too_old' };
      return { ok: false, problem: 'refused' };
    } catch (err) {
      if (err instanceof ConnectionChangedError) {
        return { ok: false, problem: await problemForChangedConnection(services, row.id) };
      }
      if (err instanceof ConnectionAuthError) return { ok: false, problem: 'sign_in' };
      // The creation answer may have been lost after Frigate created the user: check once with our derived password.
      const created: CreatedFrigateAccount = { username, password };
      if (await confirmCreatedFrigateUser(services, row, origin, created, lock, pinned, deadlineAt, deps)) {
        frigateCreated.set(cacheKey, created);
        return { ok: true, account: created };
      }
      return { ok: false, problem: 'unreachable' };
    }
  }

  return { ok: false, problem: 'refused' };
}

async function handOverFrigate(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  item: BringItem,
  box: string,
  home: string,
  frigateCreated: Map<string, CreatedFrigateAccount>,
  frigateInFlight: Map<string, Promise<FrigateInFlightResult>>,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<HandOverItemOutcome> {
  if (row.signIn === 'none') return { status: 'problem', problem: 'no_login' };
  const parsed = parseOrigin(row.baseUrl);
  if (parsed?.protocol !== 'https:' || parsed.port !== HOME_FIXED_PORTS.frigate) {
    return { status: 'problem', problem: 'moved' };
  }
  const pinned = certificateOf(row);
  const addresses = await resolveHomeIpv4s(services, parsed.hostname, deadlineAt, deps);
  if (
    !lockMatchesCurrentTarget(item.lock, {
      addresses,
      certificate: pinned,
      expectsTls: true,
    })
  ) {
    return { status: 'problem', problem: 'moved' };
  }
  if (row.status === 'needs_reauth' || !row.secretEnc) return { status: 'problem', problem: 'sign_in' };

  // Verify live admin role AND exact TLS socket certificate at `lock.address` before reusing or creating a user.
  const fetchSigned = deps.signedFetch ?? defaultSignedFetch;
  const profileRemaining = Math.max(1, deadlineAt - Date.now());
  try {
    const profileRes = await fetchSigned(
      services,
      row,
      {
        method: 'GET',
        url: `${parsed.origin}/api/profile`,
        headers: { Accept: 'application/json' },
        requireAddress: item.lock.address,
        target,
      },
      profileRemaining,
    );
    if (profileRes.status === 401 || profileRes.status === 403) {
      return { status: 'problem', problem: 'sign_in' };
    }
    if (profileRes.status === 404) return { status: 'problem', problem: 'too_old' };
    if (profileRes.status !== 200) return { status: 'problem', problem: 'unreachable' };
    if (
      !lockMatchesVerifiedTlsSocket(item.lock, {
        peerAddress: profileRes.peerAddress,
        peerCertSha256: profileRes.peerCertSha256,
        pinnedCertificate: pinned,
      })
    ) {
      return { status: 'problem', problem: 'moved' };
    }
    const profile = parseJsonBody(profileRes.body);
    const role =
      isRecord(profile) && typeof profile.role === 'string' ? profile.role.trim().toLowerCase() : '';
    const who =
      isRecord(profile) && typeof profile.username === 'string' ? profile.username.trim().toLowerCase() : '';
    if (role !== 'admin' || who === 'anonymous') return { status: 'problem', problem: 'no_login' };
  } catch (err) {
    if (err instanceof ConnectionChangedError) {
      return { status: 'problem', problem: await problemForChangedConnection(services, row.id) };
    }
    if (err instanceof ConnectionAuthError) return { status: 'problem', problem: 'sign_in' };
    return { status: 'problem', problem: 'unreachable' };
  }

  const cacheKey = `${row.id}|${parsed.origin}|${item.lock.address}|${item.lock.certificate ?? ''}`;
  let account = frigateCreated.get(cacheKey);
  if (!account) {
    let inflight = frigateInFlight.get(cacheKey);
    if (!inflight) {
      inflight = resolveOrCreateFrigateAccount(
        services,
        row,
        target,
        parsed.origin,
        pinned,
        item.lock,
        box,
        home,
        cacheKey,
        frigateCreated,
        deadlineAt,
        deps,
      ).finally(() => {
        if (frigateInFlight.get(cacheKey) === inflight) frigateInFlight.delete(cacheKey);
      });
      frigateInFlight.set(cacheKey, inflight);
    }
    const resolved = await inflight;
    if (!resolved.ok) return { status: 'problem', problem: resolved.problem };
    account = resolved.account;
  }

  const login = TypedLogin.safeParse({
    kind: 'account',
    username: account.username,
    password: account.password,
  });
  if (!login.success) return { status: 'problem', problem: 'refused' };
  return sealIfUnchanged(
    services,
    row,
    target,
    item,
    login.data,
    { row, family: 'frigate', loginKind: 'made' },
    deps,
  );
}

/* ESPHome --------------------------------------------------------------------------------------------------------- */

interface OpenEsphomeCacheEntry {
  readonly client: EsphomeBuilderClient;
  readonly devices: readonly ParsedEsphomeDevice[];
}

type OpenEsphomeResult =
  | { readonly ok: true; readonly entry: OpenEsphomeCacheEntry }
  | { readonly ok: false; readonly problem: BringProblem };

async function openAndListEsphome(
  services: Services,
  row: CatalogConnectionRow,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<OpenEsphomeResult> {
  if (row.status === 'needs_reauth') return { ok: false, problem: 'sign_in' };
  const open = deps.openEsphome ?? defaultOpenEsphome;
  let client: EsphomeBuilderClient;
  try {
    client = await open(services, row, Math.max(1, deadlineAt - Date.now()));
  } catch (err) {
    if (err instanceof EsphomeOpenError) return { ok: false, problem: err.kind };
    return { ok: false, problem: 'unreachable' };
  }

  try {
    const listed = await client.call('devices/list', {});
    if (!listed.ok) {
      client.close();
      if (listed.code === 'unknown_command') return { ok: false, problem: 'too_old' };
      if (listed.code === 'not_authenticated') return { ok: false, problem: 'sign_in' };
      return { ok: false, problem: 'unreachable' };
    }
    const devices = parseEsphomeConfigured(row.id, listed.result);
    return { ok: true, entry: { client, devices } };
  } catch {
    client.close();
    return { ok: false, problem: 'unreachable' };
  }
}

async function handOverEsphome(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  item: BringItem,
  esphomeCache: Map<string, Promise<OpenEsphomeResult>>,
  lookupBudget: LookupBudget,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<HandOverItemOutcome> {
  if (!item.device) return { status: 'problem', problem: 'lock' };
  // ESPHome nodes use Noise over TCP 6053 and carry no TLS certificate.
  if (item.lock.certificate !== null) return { status: 'problem', problem: 'moved' };

  let pending = esphomeCache.get(row.id);
  if (!pending) {
    pending = openAndListEsphome(services, row, deadlineAt, deps);
    esphomeCache.set(row.id, pending);
  }
  const opened = await pending;
  if (!opened.ok) return { status: 'problem', problem: opened.problem };

  const device = opened.entry.devices.find((d) => d.device === item.device);
  if (!device) return { status: 'problem', problem: 'not_connected' };
  if (device.noEncryption) return { status: 'problem', problem: 'no_login' };

  const addresses = await resolveEsphomeDeviceAddresses(services, device, deadlineAt, deps, {
    budget: lookupBudget,
  });
  if (
    !lockMatchesCurrentTarget(item.lock, {
      addresses,
      certificate: null,
      expectsTls: false,
    })
  ) {
    return { status: 'problem', problem: 'moved' };
  }

  let keyReply: Awaited<ReturnType<EsphomeBuilderClient['call']>>;
  try {
    keyReply = await opened.entry.client.call('devices/get_encryption_key', {
      configuration: device.config,
    });
    if (!keyReply.ok && keyReply.code === 'unknown_command') {
      keyReply = await opened.entry.client.call('devices/get_api_key', {
        configuration: device.config,
      });
    }
  } catch {
    return { status: 'problem', problem: 'unreachable' };
  }

  if (!keyReply.ok) {
    if (keyReply.code === 'unknown_command') return { status: 'problem', problem: 'too_old' };
    if (keyReply.code === 'not_authenticated') return { status: 'problem', problem: 'sign_in' };
    if (
      keyReply.code === 'not_found' ||
      keyReply.code === 'no_encryption' ||
      keyReply.code === 'no_api_key'
    ) {
      return { status: 'problem', problem: 'no_login' };
    }
    return { status: 'problem', problem: 'refused' };
  }

  const key = extractNoiseKey(keyReply.result);
  if (!key) return { status: 'problem', problem: 'no_login' };

  const login = TypedLogin.safeParse({ kind: 'noise_key', key });
  if (!login.success) return { status: 'problem', problem: 'no_login' };
  return sealIfUnchanged(
    services,
    row,
    target,
    item,
    login.data,
    { row, family: 'esphome', loginKind: 'own', deviceName: device.name },
    deps,
  );
}

/* Batch execution for `bring.handOver` ---------------------------------------------------------------------------- */

/**
 * Processes every requested lock item in order after the ticket and passkey touch have already been verified.
 * Re-reads connections live from Postgres so any rename, move or revocation since `bring.candidates` is honored.
 */
export async function handOverItems(
  services: Services,
  burrowIds: readonly string[],
  input: {
    readonly box: string;
    readonly home: string;
    readonly items: readonly BringItem[];
    readonly frigateCreated: Map<string, CreatedFrigateAccount>;
    readonly frigateInFlight: Map<string, Promise<FrigateInFlightResult>>;
  },
  deps: HandOverDeps = {},
): Promise<HandOverItemOutcome[]> {
  if (burrowIds.length === 0) {
    return input.items.map(() => ({ status: 'problem', problem: 'not_connected' }));
  }
  const connectionIds = [...new Set(input.items.map((i) => i.connection))];
  const rows = await services.db
    .select()
    .from(catalogConnections)
    .where(
      and(
        inArray(catalogConnections.id, connectionIds),
        inArray(catalogConnections.burrowId, [...burrowIds]),
      ),
    );
  const byId = new Map<string, CatalogConnectionRow>(rows.map((r) => [r.id, r]));

  const deadlineMs = deps.handOverDeadlineMs ?? HANDOVER_DEADLINE_MS;
  const deadlineAt = Date.now() + deadlineMs;
  const now = services.clock();
  const esphomeCache = new Map<string, Promise<OpenEsphomeResult>>();
  const esphomeLookupBudget: LookupBudget = { remaining: ESPHOME_TOTAL_LOOKUPS_MAX };

  const outcomes: HandOverItemOutcome[] = [];
  try {
    for (const item of input.items) {
      const row = byId.get(item.connection);
      if (!row || !isBringCatalogId(row.catalogId)) {
        outcomes.push({ status: 'problem', problem: 'not_connected' });
        continue;
      }
      const { family } = CATALOG_TO_BRING[row.catalogId];
      // Victron takes no login and is not a `ConnectionFamily`, so no draft lock can match it.
      if (family !== 'unifi_protect' && family !== 'frigate' && family !== 'esphome') {
        outcomes.push({ status: 'problem', problem: 'lock' });
        continue;
      }
      const verified = verifyConnectionLock(item.lock, {
        box: input.box,
        family: family as ConnectionFamily,
        now,
      });
      if (!verified.ok) {
        outcomes.push({ status: 'problem', problem: verified.problem });
        continue;
      }

      const target = callTarget(row);
      if (row.catalogId === 'unifi_protect' || row.catalogId === 'unifi_network') {
        outcomes.push(await handOverUnifi(services, row, target, item, deadlineAt, deps));
      } else if (row.catalogId === 'frigate') {
        outcomes.push(
          await handOverFrigate(
            services,
            row,
            target,
            item,
            input.box,
            input.home,
            input.frigateCreated,
            input.frigateInFlight,
            deadlineAt,
            deps,
          ),
        );
      } else {
        outcomes.push(
          await handOverEsphome(
            services,
            row,
            target,
            item,
            esphomeCache,
            esphomeLookupBudget,
            deadlineAt,
            deps,
          ),
        );
      }
    }
  } finally {
    for (const pending of esphomeCache.values()) {
      const res = await pending.catch(() => null);
      if (res?.ok) res.entry.client.close();
    }
  }

  return outcomes;
}
