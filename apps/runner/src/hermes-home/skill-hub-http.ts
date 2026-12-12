/**
 * How the skill hub reaches the network: only HTTPS, only the hosts its three sources live on, every redirect checked
 * again, never a sign-in (no token, no cookie: GitHub is asked anonymously), bodies capped, and every request stopped
 * when its step's time is up. Hermes's hub checked each hop against its URL safety and website policy; a fixed list of
 * hosts is stricter and fails closed. A small JSON cache on disk keeps listings between steps, as Hermes's did.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** `fetch` as the hub calls it (tests hand in their own). */
export type HubFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The hosts the hub may reach: GitHub's API and raw files, skills.sh, Hermes's skills index. */
export const HUB_HOSTS: ReadonlySet<string> = new Set([
  'api.github.com',
  'raw.githubusercontent.com',
  'skills.sh',
  'www.skills.sh',
  'hermes-agent.nousresearch.com',
]);

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
/** Most bytes one answer may have unless the caller says otherwise. */
export const BODY_MAX_BYTES = 16 * 1024 * 1024;

/** A request that couldn't be made or didn't finish (Hermes's transport error). */
export class HubTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HubTransportError';
  }
}

/** A request the hub refuses to make: another host, plain HTTP, a broken redirect. */
export class HubBlockedError extends HubTransportError {
  constructor(message: string) {
    super(message);
    this.name = 'HubBlockedError';
  }
}

export interface HubResponse {
  status: number;
  headers: Headers;
  body: Buffer;
  url: string;
}

export interface GetOptions {
  headers?: Record<string, string>;
  /** Query parameters of the first request (a redirect's location is a whole address). */
  params?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  /** Stops this request early besides the step's own signal. */
  signal?: AbortSignal;
}

/** The address if the hub may ask it, else `HubBlockedError`. */
export function checkHop(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new HubBlockedError(`Not an address: ${url}`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port)
    throw new HubBlockedError(`Refused: ${parsed.origin}`);
  if (!HUB_HOSTS.has(parsed.hostname.toLowerCase())) throw new HubBlockedError(`Refused: ${parsed.hostname}`);
  return parsed;
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    throw new HubTransportError('The answer is too large.');
  }
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > max) throw new HubTransportError('The answer is too large.');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

const SAFE_KEY = /[^A-Za-z0-9._-]/g;

export interface HubHttpOptions {
  fetch: HubFetch;
  /** The step's signal: aborted when its time is up or it ends. */
  signal: AbortSignal;
  /** Where listings are cached (the runner's own state, never the skills folder). */
  cacheDir: string;
}

/** The hub's network and cache for one step. */
export class HubHttp {
  readonly signal: AbortSignal;
  readonly cacheDir: string;
  private readonly doFetch: HubFetch;

  constructor(options: HubHttpOptions) {
    this.doFetch = options.fetch;
    this.signal = options.signal;
    this.cacheDir = options.cacheDir;
  }

  /** One GET, its redirects followed and checked; `HubTransportError` when it can't be made. */
  async get(url: string, options: GetOptions = {}): Promise<HubResponse> {
    const signals = [this.signal, AbortSignal.timeout(options.timeoutMs ?? 20_000)];
    if (options.signal) signals.push(options.signal);
    const signal = AbortSignal.any(signals);
    let current = checkHop(url);
    if (options.params) for (const [k, v] of Object.entries(options.params)) current.searchParams.set(k, v);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let res: Response;
      try {
        res = await this.doFetch(current.href, {
          method: 'GET',
          redirect: 'manual',
          signal,
          headers: { 'User-Agent': 'whombat-skill-hub', ...options.headers },
        });
      } catch (err) {
        throw new HubTransportError(`${current.hostname}: ${(err as Error).message}`);
      }
      const location = REDIRECTS.has(res.status) ? res.headers.get('location') : null;
      if (!location) {
        try {
          return {
            status: res.status,
            headers: res.headers,
            body: await readCapped(res, options.maxBytes ?? BODY_MAX_BYTES),
            url: current.href,
          };
        } catch (err) {
          if (err instanceof HubTransportError) throw err;
          throw new HubTransportError(`${current.hostname}: ${(err as Error).message}`);
        }
      }
      await res.body?.cancel().catch(() => {});
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new HubBlockedError(`A broken redirect from ${current.hostname}.`);
      }
      current = checkHop(next.href);
    }
    throw new HubTransportError(`More than ${MAX_REDIRECTS} redirects from ${url}.`);
  }

  /** `get`, or null when it couldn't be made (Hermes's `_guarded_http_get`). */
  async tryGet(url: string, options: GetOptions = {}): Promise<HubResponse | null> {
    try {
      return await this.get(url, options);
    } catch (err) {
      if (err instanceof HubTransportError) return null;
      throw err;
    }
  }

  /** The text of a 200 answer, else null. */
  async text(url: string, options: GetOptions = {}): Promise<string | null> {
    const res = await this.tryGet(url, options);
    return res?.status === 200 ? res.body.toString('utf8') : null;
  }

  /** The JSON of a 200 answer, else null. */
  async json(url: string, options: GetOptions = {}): Promise<unknown> {
    const res = await this.tryGet(url, options);
    if (res?.status !== 200) return null;
    try {
      return JSON.parse(res.body.toString('utf8'));
    } catch {
      return null;
    }
  }

  /** Waits `ms` unless the step ends first (then it throws). */
  sleep(ms: number): Promise<void> {
    return delay(Math.max(0, ms), undefined, { signal: this.signal });
  }

  /* The cache ----------------------------------------------------------------------------------------------------- */

  cacheFile(key: string): string {
    return join(this.cacheDir, `${key.replace(SAFE_KEY, '_')}.json`);
  }

  /** A cached value younger than `ttlMs` (`Infinity`: any age), else null. */
  async readCache(key: string, ttlMs: number): Promise<unknown> {
    return readJsonIfFresh(this.cacheFile(key), ttlMs);
  }

  async writeCache(key: string, data: unknown): Promise<void> {
    await writeJsonAtomic(this.cacheFile(key), data).catch(() => {});
  }

  /** The cached value when `valid` takes it, else `compute()`, cached when it isn't null (`_memo_json`). */
  async memo<T>(
    key: string,
    ttlMs: number,
    compute: () => Promise<T | null>,
    valid: (v: unknown) => boolean,
  ) {
    const cached = await this.readCache(key, ttlMs);
    if (valid(cached)) return cached as T;
    const data = await compute();
    if (data !== null && data !== undefined) await this.writeCache(key, data);
    return data;
  }
}

/** A JSON file younger than `ttlMs`, else null. */
export async function readJsonIfFresh(path: string, ttlMs: number): Promise<unknown> {
  try {
    const info = await stat(path);
    if (Date.now() - info.mtimeMs > ttlMs) return null;
    return JSON.parse((await readFile(path, 'utf8')).replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

/** Writes JSON beside its place and renames it there, so a reader never sees half of it. */
export async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  const dir = join(path, '..');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
  await rename(tmp, path);
}

/** Seconds a `Retry-After` header asks to wait, or null. */
export function retryAfterSeconds(headers: Headers): number | null {
  const raw = headers.get('retry-after')?.trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw);
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : null;
}
