import {
  type HostFacts,
  METADATA_V4,
  PRIVATE_V4,
  type Range,
  SERVICE_PORTS,
  SMTP_PORT,
  SPECIAL_V4,
  type Verdict,
  type WallPolicy,
} from '../../../apps/agent-net/src/rules.ts';
import { ipv4ToNumberBaseline, parseV4CidrBaseline } from '../baselines/09-agent-net-baseline.ts';

export function strictIPv4(text: string): number | null {
  if (text.length < 7 || text.length > 15) return null;
  let result = 0,
    octet = 0,
    digits = 0,
    dots = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 46) {
      if (!digits || ++dots > 3) return null;
      result = result * 256 + octet;
      digits = octet = 0;
    } else {
      if (c < 48 || c > 57 || (digits && octet === 0)) return null;
      digits++;
      octet = octet * 10 + c - 48;
      if (octet > 255) return null;
    }
  }
  return dots === 3 && digits ? result * 256 + octet : null;
}

function compile(list: readonly string[], sorted: boolean) {
  const singles = new Set<number>(),
    ranges: Range[] = [];
  for (const text of list) {
    const r = parseV4CidrBaseline(text);
    if (!r) continue;
    if (r[0] === r[1]) singles.add(r[0]);
    else ranges.push(r);
  }
  if (!sorted)
    return (n: number) => {
      if (singles.has(n)) return true;
      for (const r of ranges) if (n >= r[0] && n <= r[1]) return true;
      return false;
    };
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: number[] = [];
  for (const [lo, hi] of ranges) {
    const last = merged.length - 1;
    if (last >= 0 && lo <= (merged[last] as number) + 1) merged[last] = Math.max(hi, merged[last] as number);
    else merged.push(lo, hi);
  }
  const bounds = Uint32Array.from(merged);
  return (n: number) => {
    if (singles.has(n)) return true;
    let l = 0,
      h = bounds.length / 2;
    while (l < h) {
      const m = (l + h) >>> 1;
      if (n < (bounds[m * 2] as number)) h = m;
      else if (n > (bounds[m * 2 + 1] as number)) l = m + 1;
      else return true;
    }
    return false;
  };
}

// One instance per daemon. Lists are immutable snapshots. HeldPolicy.get creates
// a wrapper and fresh openings each time, while retaining the other arrays.
export function makeWall(variant: '9a' | '9b') {
  const sorted = variant === '9b';
  const parse = sorted ? strictIPv4 : ipv4ToNumberBaseline;
  const cache = new WeakMap<readonly string[], (n: number) => boolean>();
  function lookup(list: readonly string[]) {
    let check = cache.get(list);
    if (!check) {
      check = compile(list, sorted);
      cache.set(list, check);
    }
    return check;
  }
  // A renewed policy can arrive over JSON with a new array containing
  // exactly the same addresses. Compare it once on receipt, never per lookup.
  let previous: readonly string[] | undefined;
  let previousCheck: ReturnType<typeof compile> | undefined;
  let compilations = 0;
  function production(list: readonly string[]) {
    if (
      previousCheck &&
      previous &&
      (list === previous ||
        (list.length === previous.length && list.every((item, i) => item === previous?.[i])))
    ) {
      previous = list;
      return previousCheck;
    }
    previous = list;
    if (!cache.has(list)) compilations++;
    previousCheck = lookup(list);
    return previousCheck;
  }
  const metadata = lookup(METADATA_V4),
    special = lookup(SPECIAL_V4),
    privateRanges = lookup(PRIVATE_V4);
  const refuse = (reason: string): Verdict => ({ ok: false, reason });
  return {
    get productionCompilations() {
      return compilations;
    },
    prepare(policy: WallPolicy, host: HostFacts) {
      production(policy.production);
      for (const list of [policy.homeNetworks, host.deny, host.hostAddresses]) lookup(list);
    },
    decide(address: string, port: number, policy: WallPolicy, host: HostFacts): Verdict {
      if (!Number.isInteger(port) || port < 1 || port > 65535) return refuse(`bad port ${port}`);
      const n = parse(address);
      if (n === null) return refuse('only IPv4 addresses are reachable');
      if (address === '127.0.0.1' && port >= SERVICE_PORTS.first && port <= SERVICE_PORTS.last)
        return { ok: true };
      if (address.startsWith('127.') || metadata(n) || lookup(host.hostAddresses)(n) || lookup(host.deny)(n))
        return refuse(`${address} is never reachable from here`);
      if (special(n) && !lookup(policy.homeNetworks)(n) && !(policy.lan && privateRanges(n)))
        return refuse(`${address} is outside what the agent may reach`);
      for (const o of policy.open)
        if (o.address === address && (o.port === null ? port !== SMTP_PORT : o.port === port))
          return { ok: true };
      if (production(policy.production)(n))
        return refuse(`${address} is a production server: a person has to approve the command first`);
      if (port === SMTP_PORT) return refuse('port 25 (mail) isn’t reachable');
      return { ok: true };
    },
  };
}

export const addressAt = (i: number) => `10.100.${i >>> 5}.${(i % 32) * 8 + 1}`;
export function productionList(size: number) {
  return Array.from({ length: size }, (_, i) => addressAt(i) + ['/30', '', '/32', '/29', '/32'][i % 5]);
}
