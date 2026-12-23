/**
 * Per-kind login handover for Whombat Home: verifies each lock against the live connection and seals the resulting
 * login so only the Home box's draft can open it. What is asked on the way goes through `asking.ts`: to the lock's own address,
 * and only from the machine with the lock's certificate.
 *
 * - UniFi Protect (and UniFi Network when Protect on port 443 accepts the key): checks that Protect itself takes the
 *   stored API key there, and seals that key.
 * - Frigate: only with an admin login on HTTPS port 8971. Home gets a user of its own that can only look (`frigate.ts`).
 * - ESPHome: reads `devices/list` and each device's Noise encryption key over the Device Builder WebSocket, bounds
 *   hostname lookups; older servers return `too_old`, and devices without encryption or an address cannot come along.
 * - Victron GX and EV Charging Station take no login.
 *
 * Right before anything is sealed the stored connection still has to be the one that was checked (`sealIfUnchanged`).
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
import { keepStoredTarget } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { type Asking, askingAt, problemForChangedConnection } from './asking';
import {
  InvalidLockKeyError,
  lockMatchesCurrentTarget,
  sealLoginForLock,
  verifyConnectionLock,
} from './crypto';
import { homeUserAtFrigate } from './frigate';
import {
  type BringProbeDeps,
  CATALOG_TO_BRING,
  certificateOf,
  defaultOpenEsphome,
  ESPHOME_TOTAL_LOOKUPS_MAX,
  type EsphomeBuilderClient,
  EsphomeOpenError,
  HOME_FIXED_PORTS,
  isBringCatalogId,
  isFrigateAdmin,
  isProtectInfo,
  type LookupBudget,
  type ParsedEsphomeDevice,
  parseEsphomeConfigured,
  parseOrigin,
  resolveEsphomeDeviceAddresses,
  resolveHomeIpv4s,
} from './targets';

const HANDOVER_DEADLINE_MS = 15_000;
const NOISE_KEY_RE = /^[A-Za-z0-9+/]{43}=$/;

export interface HandOverDeps extends BringProbeDeps {
  /** Override per-item network deadline in ms (default 15 s). */
  readonly handOverDeadlineMs?: number;
  /** Override custody secret decryption (used in unit tests without master key). */
  readonly openSecret?: (services: Services, row: CatalogConnectionRow) => string | null;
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

function defaultOpenSecret(services: Services, row: CatalogConnectionRow): string | null {
  if (!row.secretEnc) return null;
  return openConnectionSecret(services.custody, row.id, 'secret', row.secretEnc);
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

/* Over TLS: UniFi and Frigate -------------------------------------------------------------------------------------- */

/**
 * The connection as it is now, for a service Home dials over HTTPS on one fixed port: whom to ask, or why its lock doesn't
 * fit. Nothing was asked yet.
 */
async function serviceAt(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  item: BringItem,
  port: number,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<
  | { readonly ok: true; readonly ask: Asking; readonly pinned: string | null; readonly origin: string }
  | { readonly ok: false; readonly problem: BringProblem }
> {
  const parsed = parseOrigin(row.baseUrl);
  if (parsed?.protocol !== 'https:' || parsed.port !== port) return { ok: false, problem: 'moved' };
  const pinned = certificateOf(row);
  const addresses = await resolveHomeIpv4s(services, parsed.hostname, deadlineAt, deps);
  if (!addresses.length) return { ok: false, problem: 'unreachable' };
  if (!lockMatchesCurrentTarget(item.lock, { addresses, certificate: pinned, expectsTls: true }))
    return { ok: false, problem: 'moved' };
  const { origin } = parsed;
  const at = { row, target, origin, port, lock: item.lock, pinned, deadlineAt };
  return { ok: true, ask: askingAt(services, at, deps), pinned, origin };
}

/**
 * Whether the Home box meets this service at that address too. Home names nobody when it dials, so behind a proxy whose
 * certificate stands for several services it could meet another one. Only asked where the Whombat keeps no certificate: that is
 * where the name decided who it talks to. The service itself says “sign in first”.
 */
async function homeMeetsIt(ask: Asking, path: string): Promise<boolean> {
  const met = await ask.asHome({ path });
  return met.ok && (met.status === 401 || met.status === 403);
}

const PROTECT_INFO = '/proxy/protect/integration/v1/meta/info';

async function handOverUnifi(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  item: BringItem,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<HandOverItemOutcome> {
  const at = await serviceAt(services, row, target, item, HOME_FIXED_PORTS.unifi, deadlineAt, deps);
  if (!at.ok) return { status: 'problem', problem: at.problem };
  if (row.status === 'needs_reauth') return { status: 'problem', problem: 'sign_in' };
  const secret = (deps.openSecret ?? defaultOpenSecret)(services, row);
  if (!secret) return { status: 'problem', problem: 'sign_in' };

  const info = await at.ask.signed({ path: PROTECT_INFO });
  if (!info.ok) return { status: 'problem', problem: info.problem };
  if (info.status === 401 || info.status === 403) return { status: 'problem', problem: 'sign_in' };
  if (info.status === 404) return { status: 'problem', problem: 'too_old' };
  if (info.status !== 200) return { status: 'problem', problem: 'unreachable' };
  if (!isProtectInfo(info.body)) return { status: 'problem', problem: 'too_old' };
  if (!at.pinned && !(await homeMeetsIt(at.ask, PROTECT_INFO)))
    return { status: 'problem', problem: 'moved' };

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

async function handOverFrigate(
  services: Services,
  row: CatalogConnectionRow,
  target: string,
  item: BringItem,
  box: string,
  home: string,
  deadlineAt: number,
  deps: HandOverDeps,
): Promise<HandOverItemOutcome> {
  if (row.signIn === 'none') return { status: 'problem', problem: 'no_login' };
  const at = await serviceAt(services, row, target, item, HOME_FIXED_PORTS.frigate, deadlineAt, deps);
  if (!at.ok) return { status: 'problem', problem: at.problem };
  if (row.status === 'needs_reauth' || !row.secretEnc) return { status: 'problem', problem: 'sign_in' };

  // Who answers there, and whether the Whombat may still make a user, before anything is made.
  const profile = await at.ask.signed({ path: '/api/profile' });
  if (!profile.ok) return { status: 'problem', problem: profile.problem };
  if (profile.status === 401 || profile.status === 403) return { status: 'problem', problem: 'sign_in' };
  if (profile.status === 404) return { status: 'problem', problem: 'too_old' };
  if (profile.status !== 200) return { status: 'problem', problem: 'unreachable' };
  if (!isFrigateAdmin(profile.body)) return { status: 'problem', problem: 'no_login' };
  if (!at.pinned && !(await homeMeetsIt(at.ask, '/api/profile')))
    return { status: 'problem', problem: 'moved' };

  const same = [target, at.origin, item.lock.address, item.lock.certificate].join('\0');
  const made = await homeUserAtFrigate(services, at.ask, { connection: row.id, box, home }, same);
  if (!made.ok) return { status: 'problem', problem: made.problem };

  const login = TypedLogin.safeParse({ kind: 'account', ...made.user });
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
  if (!addresses.length) return { status: 'problem', problem: 'unreachable' };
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
          await handOverFrigate(services, row, target, item, input.box, input.home, deadlineAt, deps),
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
