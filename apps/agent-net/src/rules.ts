/**
 * The wall of the agent's commands (docs/decisions/one-person.md OP-07, OP-S106): what one connection through the
 * commands' proxy may reach. Pure: IPv4 range arithmetic and one decision per destination.
 *
 * - The agent's own services (OP-19): `127.0.0.1` on ports 20000–20099, where the containers publish.
 * - The public space: all of IPv4 minus the special ranges, this host's own addresses, the operator's deny list
 *   (`WHOMBAT_AGENT_NET_DENY`) and the production servers, on every TCP port but 25.
 * - The person's home networks, and with “Agents may reach your local network” every private range (local-network.md
 *   LN-05), minus this host, the deny list, the production servers and the metadata address; every TCP port but 25.
 * - A production server only through an opening the person approved (one-person.md OP-07, OP-S114), on its port or
 *   every port but 25, and only where the rest of the wall would otherwise reach (public, home networks, local network).
 */
/**
 * The local network: every private IPv4 range a LAN may use (RFC 1918 and the shared address
 * space). Never the metadata address inside shared space.
 */
export const PRIVATE_V4: readonly string[] = Object.freeze([
  '10.0.0.0/8',
  '100.64.0.0/10',
  '172.16.0.0/12',
  '192.168.0.0/16',
]);
export const METADATA_V4: readonly string[] = Object.freeze(['100.100.100.200/32', '169.254.169.254/32']);

/** Never public (IANA special-purpose registry, plus 0/8 and the whole multicast/reserved top). */
export const SPECIAL_V4: readonly string[] = Object.freeze([
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
]);

/** The ports the agent's services listen on, on this host's loopback. */
export const SERVICE_PORTS = { first: 20000, last: 20099 } as const;
/** No mail server of the agent's own. */
export const SMTP_PORT = 25;

/** An inclusive IPv4 range as numbers. */
export type Range = [number, number];

/** Strict dotted-decimal IPv4 parser matching `net.isIP(address) === 4` without allocations. */
export function ipv4ToNumber(address: string): number | null {
  if (typeof address !== 'string') return null;
  const len = address.length;
  if (len < 7 || len > 15) return null;
  let result = 0;
  let octet = 0;
  let digits = 0;
  let dots = 0;
  for (let i = 0; i < len; i++) {
    const c = address.charCodeAt(i);
    if (c === 46) {
      if (digits === 0 || ++dots > 3) return null;
      result = result * 256 + octet;
      digits = 0;
      octet = 0;
    } else {
      if (c < 48 || c > 57 || (digits > 0 && octet === 0)) return null;
      digits++;
      octet = octet * 10 + (c - 48);
      if (octet > 255) return null;
    }
  }
  return dots === 3 && digits > 0 ? result * 256 + octet : null;
}

/** `a.b.c.d/n` or a bare address (= /32) → its range; null for anything else (IPv6 included). */
export function parseV4Cidr(text: string): Range | null {
  const trimmed = text.trim();
  const slash = trimmed.indexOf('/');
  if (slash === -1) {
    const base = ipv4ToNumber(trimmed);
    return base === null ? null : [base, base];
  }
  const base = ipv4ToNumber(trimmed.slice(0, slash));
  if (base === null) return null;
  const nextSlash = trimmed.indexOf('/', slash + 1);
  const lenEnd = nextSlash === -1 ? trimmed.length : nextSlash;
  if (lenEnd === slash + 1) return null;
  let prefix = 0;
  for (let i = slash + 1; i < lenEnd; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 48 || c > 57) return null;
    prefix = prefix * 10 + (c - 48);
    if (prefix > 32) return null;
  }
  if (prefix === 32) return [base, base];
  if (prefix === 0) return [0, 0xffffffff];
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  const start = (base & mask) >>> 0;
  return [start, (start | (~mask >>> 0)) >>> 0];
}

/**
 * Compiled IPv4 address and CIDR matcher: O(1) lookup for `/32` addresses and O(log M) binary
 * search over merged disjoint intervals for wider CIDRs.
 */
export class CompiledRanges {
  readonly #single: number;
  readonly #singles: ReadonlySet<number> | null;
  readonly #lo: number;
  readonly #hi: number;
  readonly #bounds: Uint32Array | null;

  constructor(
    single: number,
    singles: ReadonlySet<number> | null,
    lo: number,
    hi: number,
    bounds: Uint32Array | null,
  ) {
    this.#single = single;
    this.#singles = singles;
    this.#lo = lo;
    this.#hi = hi;
    this.#bounds = bounds;
  }

  has(n: number): boolean {
    if (n === this.#single) return true;
    if (this.#singles?.has(n)) return true;
    if (n >= this.#lo && n <= this.#hi) return true;
    const bounds = this.#bounds;
    if (bounds === null) return false;
    let l = 0;
    let h = bounds.length >>> 1;
    while (l < h) {
      const m = (l + h) >>> 1;
      const i = m << 1;
      if (n < (bounds[i] as number)) h = m;
      else if (n > (bounds[i + 1] as number)) l = m + 1;
      else return true;
    }
    return false;
  }
}

const EMPTY_RANGES = new CompiledRanges(-1, null, 1, 0, null);

/** Compiles an IPv4 address/CIDR list into an immutable `/32` set plus merged sorted intervals. */
export function compileRanges(list: readonly string[]): CompiledRanges {
  if (list.length === 0) return EMPTY_RANGES;
  let single = -1;
  let singles: Set<number> | null = null;
  let ranges: Range[] | null = null;
  for (let i = 0; i < list.length; i++) {
    const r = parseV4Cidr(list[i] as string);
    if (r === null) continue;
    if (r[0] === r[1]) {
      const v = r[0];
      if (singles !== null) {
        singles.add(v);
      } else if (single === -1 || single === v) {
        single = v;
      } else {
        singles = new Set<number>([single, v]);
        single = -1;
      }
    } else if (ranges === null) {
      ranges = [r];
    } else {
      ranges.push(r);
    }
  }
  if (single === -1 && singles === null && ranges === null) return EMPTY_RANGES;
  if (ranges === null) return new CompiledRanges(single, singles, 1, 0, null);
  if (ranges.length === 1) {
    const only = ranges[0] as Range;
    return new CompiledRanges(single, singles, only[0], only[1], null);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: number[] = [];
  for (let i = 0; i < ranges.length; i++) {
    const [lo, hi] = ranges[i] as Range;
    const last = merged.length - 1;
    if (last >= 0 && lo <= (merged[last] as number) + 1) {
      if (hi > (merged[last] as number)) merged[last] = hi;
    } else {
      merged.push(lo, hi);
    }
  }
  if (merged.length === 2) {
    return new CompiledRanges(single, singles, merged[0] as number, merged[1] as number, null);
  }
  return new CompiledRanges(single, singles, 1, 0, Uint32Array.from(merged));
}

/** Element-wise equality for address/CIDR snapshots so unchanged renewals skip recompilation. */
export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// Compiled matchers are cached only for frozen arrays, which cannot be mutated in place.
// Mutable arrays fall back to the bounded per-CIDR parse cache so in-place edits take effect immediately.
const frozenRangeCache = new WeakMap<readonly string[], CompiledRanges>();
const COMPILED_PRIVATE_V4 = compileRanges(PRIVATE_V4);
const COMPILED_METADATA_V4 = compileRanges(METADATA_V4);
const COMPILED_SPECIAL_V4 = compileRanges(SPECIAL_V4);
frozenRangeCache.set(PRIVATE_V4, COMPILED_PRIVATE_V4);
frozenRangeCache.set(METADATA_V4, COMPILED_METADATA_V4);
frozenRangeCache.set(SPECIAL_V4, COMPILED_SPECIAL_V4);

/** Precompiles a frozen address/CIDR list into the cache so lookups never pay compilation latency. */
export function precompileFrozenRanges(list: readonly string[]): CompiledRanges {
  if (list.length === 0) return EMPTY_RANGES;
  let compiled = frozenRangeCache.get(list);
  if (compiled !== undefined) return compiled;
  compiled = compileRanges(list);
  if (Object.isFrozen(list)) frozenRangeCache.set(list, compiled);
  return compiled;
}

// Cache CIDR parsing for mutable lists, never a policy decision. Sized well above the max policy list
// so large unfrozen policies do not thrash the cache.
const parsedRanges = new Map<string, Range | null>();
const PARSED_RANGE_MAX = 8192;

function parseCached(cidr: string): Range | null {
  let range = parsedRanges.get(cidr);
  if (range === undefined) {
    range = parseV4Cidr(cidr);
    if (parsedRanges.size >= PARSED_RANGE_MAX) {
      const oldest = parsedRanges.keys().next().value;
      if (oldest !== undefined) parsedRanges.delete(oldest);
    }
    parsedRanges.set(cidr, range);
  }
  return range;
}

function contains(n: number, list: readonly string[]): boolean {
  const len = list.length;
  if (len === 0) return false;
  if (len === 1) {
    const range = parseCached(list[0] as string);
    return range !== null && n >= range[0] && n <= range[1];
  }
  const compiled = frozenRangeCache.get(list);
  if (compiled !== undefined) return compiled.has(n);
  if (Object.isFrozen(list)) {
    const built = compileRanges(list);
    frozenRangeCache.set(list, built);
    return built.has(n);
  }
  for (let i = 0; i < len; i++) {
    const range = parseCached(list[i] as string);
    if (range !== null && n >= range[0] && n <= range[1]) return true;
  }
  return false;
}

/** Whether `address` lies in any of `list` (CIDRs or addresses). */
export function inAny(address: string, list: readonly string[]): boolean {
  const n = ipv4ToNumber(address);
  return n !== null && contains(n, list);
}

/** An opening a person approved for a production server: an address, one port or every port but 25. */
export interface Opening {
  address: string;
  port: number | null;
}

/** The longest an opening may hold without the runner saying so again. */
export const OPENING_TTL_MAX_MS = 5 * 60_000;

/**
 * An opening as the runner sends it: with how long it holds from the moment the daemon takes it. The daemon closes it
 * then by itself, so an opening the runner failed to remove, or stopped renewing, can't stay open.
 */
export interface TimedOpening extends Opening {
  ttlMs: number;
}

/**
 * The most production addresses a policy carries. A turn names up to 200 production servers of up to 16 addresses each
 * (3,200), and their names may resolve to more here; the runner keeps the ones named most recently when it has more.
 */
export const PRODUCTION_ADDRESSES_MAX = 4096;

/** Maximum length of any single address/CIDR string in a policy. */
export const POLICY_ADDRESS_MAX_LEN = 60;
/** Maximum home-network CIDR entries in a policy. */
export const HOME_NETWORKS_MAX = 64;
/** Maximum concurrent timed openings in a policy. */
export const OPENINGS_MAX = 256;

/**
 * What the runner sets (over `control.sock`): the person's home networks (IPv4 CIDRs), the local network switch, the
 * production servers' addresses (closed), and the openings of the commands running now.
 */
export interface NetPolicy {
  homeNetworks: string[];
  lan: boolean;
  production: string[];
  open: TimedOpening[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function parseAddressList(value: unknown, maxItems: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const out = new Array<string>(value.length);
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== 'string' || item.length > POLICY_ADDRESS_MAX_LEN) return null;
    out[i] = item;
  }
  return out;
}

/** Validates and strips a single timed opening; returns null on any schema violation. */
export function parseTimedOpening(value: unknown): TimedOpening | null {
  if (!isRecord(value)) return null;
  const address = value.address;
  const port = value.port;
  const ttlMs = value.ttlMs;
  if (typeof address !== 'string' || address.length > POLICY_ADDRESS_MAX_LEN) return null;
  if (port !== null && !isIntInRange(port, 1, 65535)) return null;
  if (!isIntInRange(ttlMs, 1, OPENING_TTL_MAX_MS)) return null;
  return { address, port, ttlMs };
}

/** Validates and strips a runner network policy without external runtime dependencies; returns null when invalid. */
export function parseNetPolicy(value: unknown): NetPolicy | null {
  if (!isRecord(value)) return null;
  const homeNetworks = parseAddressList(value.homeNetworks, HOME_NETWORKS_MAX);
  if (homeNetworks === null) return null;
  if (typeof value.lan !== 'boolean') return null;
  const production = parseAddressList(value.production, PRODUCTION_ADDRESSES_MAX);
  if (production === null) return null;
  if (!Array.isArray(value.open) || value.open.length > OPENINGS_MAX) return null;
  const open = new Array<TimedOpening>(value.open.length);
  for (let i = 0; i < value.open.length; i++) {
    const parsed = parseTimedOpening(value.open[i]);
    if (parsed === null) return null;
    open[i] = parsed;
  }
  return { homeNetworks, lan: value.lan, production, open };
}

/** What the wall decides on: a policy whose openings are the ones holding now. */
export type WallPolicy = Omit<NetPolicy, 'open'> & { open: Opening[] };

/** Nothing set yet: only the public space and the agent's own services. */
export const EMPTY_POLICY: NetPolicy = { homeNetworks: [], lan: false, production: [], open: [] };

/** What the daemon knows of this host: its own addresses and the operator's deny list. */
export interface HostFacts {
  hostAddresses: readonly string[];
  deny: readonly string[];
}

export type Verdict = { ok: true } | { ok: false; reason: string };

const refuse = (reason: string): Verdict => ({ ok: false, reason });

/** The wall's decision for TCP to `address:port` (IPv4 only: the commands' network has no IPv6 of its own). */
export function decide(address: string, port: number, policy: WallPolicy, host: HostFacts): Verdict {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return refuse(`bad port ${port}`);
  const n = ipv4ToNumber(address);
  if (n === null) return refuse('only IPv4 addresses are reachable');
  // The agent's own services on this host's loopback.
  if (n === 0x7f000001 && port >= SERVICE_PORTS.first && port <= SERVICE_PORTS.last) return { ok: true };
  if (
    n >>> 24 === 127 ||
    COMPILED_METADATA_V4.has(n) ||
    contains(n, host.hostAddresses) ||
    contains(n, host.deny)
  )
    return refuse(`${address} is never reachable from here`);
  if (
    COMPILED_SPECIAL_V4.has(n) &&
    !contains(n, policy.homeNetworks) &&
    !(policy.lan && COMPILED_PRIVATE_V4.has(n))
  )
    return refuse(`${address} is outside what the agent may reach`);
  const open = policy.open;
  for (let i = 0; i < open.length; i++) {
    const o = open[i] as Opening;
    if (o.address === address && (o.port === null ? port !== SMTP_PORT : o.port === port))
      return { ok: true };
  }
  if (contains(n, policy.production))
    return refuse(`${address} is a production server: a person has to approve the command first`);
  if (port === SMTP_PORT) return refuse('port 25 (mail) isn’t reachable');
  return { ok: true };
}
