/**
 * Frozen pre-optimization Path 09 baseline (exact behavior at commit `813c9ef153`, before
 * compiled `/32` Set + merged sorted `Uint32Array` intervals, strict IPv4 parsing, and
 * frozen policy snapshot reuse in `HeldPolicy`).
 *
 * Used by `scripts/perf/paths/09-agent-net-firewall.ts` and `scripts/perf/tests/09-agent-net.test.ts`
 * so reproducible before/after benchmarks and equivalence checks compare the actual integrated
 * `@whombat/agent-net` implementation against the original baseline.
 */
import { isIP } from 'node:net';
import {
  type HostFacts,
  METADATA_V4,
  type NetPolicy,
  PRIVATE_V4,
  type Range,
  SERVICE_PORTS,
  SMTP_PORT,
  SPECIAL_V4,
  type TimedOpening,
  type Verdict,
  type WallPolicy,
} from '../../../apps/agent-net/src/rules.ts';

export function ipv4ToNumberBaseline(address: string): number | null {
  if (isIP(address) !== 4) return null;
  return address.split('.').reduce((n, o) => n * 256 + Number(o), 0);
}

export function parseV4CidrBaseline(text: string): Range | null {
  const [addr, len] = text.trim().split('/');
  const base = ipv4ToNumberBaseline(addr ?? '');
  if (base === null) return null;
  const prefix = len === undefined ? 32 : Number(len);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32 || (len !== undefined && !/^\d+$/.test(len)))
    return null;
  const size = 2 ** (32 - prefix);
  const start = Math.floor(base / size) * size;
  return [start, start + size - 1];
}

const parsedRanges = new Map<string, Range | null>();
const PARSED_RANGE_MAX = 1024;

function containsBaseline(n: number, list: readonly string[]): boolean {
  for (const cidr of list) {
    let range = parsedRanges.get(cidr);
    if (range === undefined) {
      range = parseV4CidrBaseline(cidr);
      if (parsedRanges.size >= PARSED_RANGE_MAX) {
        const oldest = parsedRanges.keys().next().value;
        if (oldest !== undefined) parsedRanges.delete(oldest);
      }
      parsedRanges.set(cidr, range);
    }
    if (range !== null && n >= range[0] && n <= range[1]) return true;
  }
  return false;
}

export function inAnyBaseline(address: string, list: readonly string[]): boolean {
  const n = ipv4ToNumberBaseline(address);
  return n !== null && containsBaseline(n, list);
}

const refuse = (reason: string): Verdict => ({ ok: false, reason });

export function decideBaseline(address: string, port: number, policy: WallPolicy, host: HostFacts): Verdict {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return refuse(`bad port ${port}`);
  const n = ipv4ToNumberBaseline(address);
  if (n === null) return refuse('only IPv4 addresses are reachable');
  if (address === '127.0.0.1' && port >= SERVICE_PORTS.first && port <= SERVICE_PORTS.last)
    return { ok: true };
  if (
    containsBaseline(n, host.hostAddresses) ||
    containsBaseline(n, host.deny) ||
    containsBaseline(n, METADATA_V4) ||
    address.startsWith('127.')
  )
    return refuse(`${address} is never reachable from here`);
  const reachable =
    !containsBaseline(n, SPECIAL_V4) ||
    containsBaseline(n, policy.homeNetworks) ||
    (policy.lan && containsBaseline(n, PRIVATE_V4));
  if (!reachable) return refuse(`${address} is outside what the agent may reach`);
  const opened = policy.open.some(
    (o) => o.address === address && (o.port === null ? port !== SMTP_PORT : o.port === port),
  );
  if (opened) return { ok: true };
  if (containsBaseline(n, policy.production))
    return refuse(`${address} is a production server: a person has to approve the command first`);
  if (port === SMTP_PORT) return refuse('port 25 (mail) isn’t reachable');
  return { ok: true };
}

const monotonic = () => performance.now();

export class HeldPolicyBaseline {
  readonly #now: () => number;
  #policy: NetPolicy | null = null;
  #open: { opening: TimedOpening; until: number }[] = [];

  constructor(now: () => number = monotonic) {
    this.#now = now;
  }

  set(policy: NetPolicy): void {
    const now = this.#now();
    this.#policy = policy;
    this.#open = policy.open.map((opening) => ({ opening, until: now + opening.ttlMs }));
  }

  get(): NetPolicy | null {
    if (!this.#policy) return null;
    const now = this.#now();
    return {
      ...this.#policy,
      open: this.#open
        .filter((o) => o.until > now)
        .map((o) => ({ ...o.opening, ttlMs: Math.ceil(o.until - now) })),
    };
  }
}
