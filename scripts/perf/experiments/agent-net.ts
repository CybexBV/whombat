/** Experiments on snapshots. Only the daemon's HeldPolicy decides when an opening expires. */
import {
  type HostFacts,
  ipv4ToNumber,
  METADATA_V4,
  PRIVATE_V4,
  parseV4Cidr,
  type Range,
  SERVICE_PORTS,
  SMTP_PORT,
  SPECIAL_V4,
  type Verdict,
  type WallPolicy,
} from '../../../apps/agent-net/src/rules.ts';

const last = 0xffff_ffff;
function parse(text: string): Range | null {
  // The wall trims list entries and reads only the first two slash-separated fields.
  const [addr, len] = text.trim().split('/', 2);
  const base = ipv4ToNumber(addr ?? '');
  if (base === null) return null;
  if (len === undefined) return [base, base];
  if (!/^\d+$/.test(len)) return null;
  const bits = Number(len);
  if (bits > 32) return null;
  if (bits === 0) return [0, last];
  const mask = last << (32 - bits);
  return [(base & mask) >>> 0, (base | ~mask) >>> 0];
}

function intervals(list: readonly string[]): Uint32Array {
  const ranges: Range[] = [];
  let previous = -1,
    sorted = true;
  for (const text of list) {
    const range = parse(text);
    if (!range) continue;
    if (previous > range[0]) sorted = false;
    previous = range[0];
    ranges.push(range);
  }
  if (!sorted) ranges.sort((a, b) => a[0] - b[0]);
  const out = new Uint32Array(2 * ranges.length);
  let length = 0;
  for (const [start, end] of ranges) {
    const curEnd = out[length - 1] as number;
    if (length && (start <= curEnd || (curEnd !== last && start === curEnd + 1))) {
      if (end > curEnd) out[length - 1] = end;
    } else {
      out[length++] = start;
      out[length++] = end;
    }
  }
  return out.subarray(0, length);
}

function contains(n: number, table: Uint32Array): boolean {
  let lo = 0,
    hi = table.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (n < (table[mid * 2] as number)) hi = mid;
    else if (n > (table[mid * 2 + 1] as number)) lo = mid + 1;
    else return true;
  }
  return false;
}
const metadata = intervals(METADATA_V4);
const special = intervals(SPECIAL_V4);
const privateRanges = intervals(PRIVATE_V4);

export function compileHostFacts(host: HostFacts) {
  return { hostAddresses: intervals(host.hostAddresses), deny: intervals(host.deny) };
}
type CompiledHost = ReturnType<typeof compileHostFacts>;

function openings(policy: WallPolicy) {
  const map = new Map<string, Set<number | null>>();
  for (const { address, port } of policy.open) {
    let ports = map.get(address);
    if (!ports) {
      ports = new Set();
      map.set(address, ports);
    }
    ports.add(port);
  }
  return map;
}

export function compileWallPolicy(policy: WallPolicy) {
  return {
    home: intervals(policy.homeNetworks),
    production: intervals(policy.production),
    open: openings(policy),
    lan: policy.lan,
  };
}
type CompiledPolicy = ReturnType<typeof compileWallPolicy>;

const refuse = (reason: string): Verdict => ({ ok: false, reason });
const productionReason = (address: string) =>
  refuse(`${address} is a production server: a person has to approve the command first`);
const mail = () => refuse('port 25 (mail) isn’t reachable');
function checked(address: string, port: number): number | Verdict {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return refuse(`bad port ${port}`);
  const n = ipv4ToNumber(address);
  if (n === null) return refuse('only IPv4 addresses are reachable');
  if (address === '127.0.0.1' && port >= SERVICE_PORTS.first && port <= SERVICE_PORTS.last)
    return { ok: true };
  return n;
}
function decideSnapshot(
  address: string,
  port: number,
  policy: CompiledPolicy | RadixPolicy,
  host: CompiledHost,
): Verdict {
  const n = checked(address, port);
  if (typeof n !== 'number') return n;
  if (
    contains(n, host.hostAddresses) ||
    contains(n, host.deny) ||
    contains(n, metadata) ||
    address.startsWith('127.')
  )
    return refuse(`${address} is never reachable from here`);
  const home = policy.home;
  if (
    contains(n, special) &&
    !('directory' in home ? inRadix(n, home) : contains(n, home)) &&
    !(policy.lan && contains(n, privateRanges))
  )
    return refuse(`${address} is outside what the agent may reach`);
  const ports = policy.open.get(address);
  if (ports && (ports.has(port) || (port !== SMTP_PORT && ports.has(null)))) return { ok: true };
  if ('directory' in policy.production ? inRadix(n, policy.production) : contains(n, policy.production))
    return productionReason(address);
  return port === SMTP_PORT ? mail() : { ok: true };
}

export function decideCompiled(
  address: string,
  port: number,
  compiledPolicy: CompiledPolicy,
  compiledHost: CompiledHost,
): Verdict {
  return decideSnapshot(address, port, compiledPolicy, compiledHost);
}

// Isolate the effect of increasing only the parse cache. Every list still has linear lookup.
const fifo = new Map<string, Range | null>();
function scan(n: number, list: readonly string[]): boolean {
  for (const text of list) {
    let range = fifo.get(text);
    if (range === undefined) {
      range = parseV4Cidr(text);
      if (fifo.size >= 8192) {
        const first = fifo.keys().next().value;
        if (first !== undefined) fifo.delete(first);
      }
      fifo.set(text, range);
    }
    if (range && n >= range[0] && n <= range[1]) return true;
  }
  return false;
}
export function decideLargerFifoCache(
  address: string,
  port: number,
  policy: WallPolicy,
  host: HostFacts,
): Verdict {
  const n = checked(address, port);
  if (typeof n !== 'number') return n;
  if (scan(n, host.hostAddresses) || scan(n, host.deny) || scan(n, METADATA_V4) || address.startsWith('127.'))
    return refuse(`${address} is never reachable from here`);
  if (scan(n, SPECIAL_V4) && !scan(n, policy.homeNetworks) && !(policy.lan && scan(n, PRIVATE_V4)))
    return refuse(`${address} is outside what the agent may reach`);
  if (
    policy.open.some((o) => o.address === address && (o.port === null ? port !== SMTP_PORT : o.port === port))
  )
    return { ok: true };
  if (scan(n, policy.production)) return productionReason(address);
  return port === SMTP_PORT ? mail() : { ok: true };
}

// Whole /16s need no bitmap. Only partial pages occupy 8192 bytes each.
type Directory = { directory: (true | Uint32Array | undefined)[] };
function radixTable(list: readonly string[]): Directory {
  const directory: Directory['directory'] = new Array(65536);
  const ranges = intervals(list);
  for (let i = 0; i < ranges.length; i += 2) {
    const start = ranges[i] as number,
      end = ranges[i + 1] as number;
    const first = start >>> 16,
      final = end >>> 16;
    for (let page = first; page <= final; page++) {
      const lo = page === first ? start & 65535 : 0;
      const hi = page === final ? end & 65535 : 65535;
      if (!lo && hi === 65535) {
        directory[page] = true;
        continue;
      }
      const bits = directory[page] ?? new Uint32Array(2048);
      if (bits === true) continue;
      directory[page] = bits;
      const a = lo >>> 5,
        b = hi >>> 5;
      const left = last << (lo & 31),
        right = last >>> (31 - (hi & 31));
      if (a === b) bits[a] = (bits[a] as number) | (left & right);
      else {
        bits[a] = (bits[a] as number) | left;
        bits.fill(last, a + 1, b);
        bits[b] = (bits[b] as number) | right;
      }
    }
  }
  return { directory };
}
function inRadix(n: number, table: Directory): boolean {
  const page = table.directory[n >>> 16];
  return (
    page === true || (page !== undefined && ((page[(n & 65535) >>> 5] as number) & (1 << (n & 31))) !== 0)
  );
}
export function compileWallPolicyRadix(policy: WallPolicy) {
  return {
    home: radixTable(policy.homeNetworks),
    production: radixTable(policy.production),
    open: openings(policy),
    lan: policy.lan,
  };
}
type RadixPolicy = ReturnType<typeof compileWallPolicyRadix>;
export function decideRadix(
  address: string,
  port: number,
  compiledPolicy: RadixPolicy,
  compiledHost: CompiledHost,
): Verdict {
  return decideSnapshot(address, port, compiledPolicy, compiledHost);
}
