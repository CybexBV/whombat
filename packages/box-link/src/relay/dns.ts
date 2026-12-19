import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { isIP } from 'node:net';

/** Short-lived DNS cache for outbound relay dials so repeated data opens don't block on DNS lookup each time. */
export function createRelayDnsCache(ttlMs = 60_000, resolve: typeof dnsLookup = dnsLookup) {
  type Entry =
    | { all: true; at: number; addresses: LookupAddress[] }
    | { all: false; at: number; address: string; family: number };
  const cache = new Map<string, Entry>();
  const lookup = (
    hostname: string,
    options: LookupOptions,
    callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ): void => {
    if (isIP(hostname) !== 0) {
      resolve(hostname, options, callback as never);
      return;
    }
    const all = options.all === true;
    const key = `${hostname}|${options.family ?? 0}|${options.hints ?? 0}|${all ? 1 : 0}`;
    const hit = cache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < ttlMs) {
      queueMicrotask(() => {
        if (hit.all) callback(null, hit.addresses);
        else callback(null, hit.address, hit.family);
      });
      return;
    }
    resolve(hostname, options, ((err: NodeJS.ErrnoException | null, addr: unknown, family?: number) => {
      if (!err) {
        if (cache.size >= 32) cache.clear();
        if (all && Array.isArray(addr)) cache.set(key, { all: true, at: Date.now(), addresses: addr });
        else if (!all && typeof addr === 'string' && typeof family === 'number')
          cache.set(key, { all: false, at: Date.now(), address: addr, family });
      }
      callback(err, addr as string | LookupAddress[], family);
    }) as never);
  };
  return {
    lookup,
    invalidate(hostname: string): void {
      const prefix = `${hostname}|`;
      for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
    },
    clear(): void {
      cache.clear();
    },
  };
}
