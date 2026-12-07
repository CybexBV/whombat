/**
 * Home's updates through Whombat (docs/decisions/home.md): the Home box never reaches the internet, so it asks Whombat
 * for its release channel's signed papers and the release's file, and Whombat fetches them from the channel set in its
 * server's settings (`WHOMBAT_HOME_RELEASES_URL`) and hands them over unread. The Home box checks every signature
 * against Home's update key, which Whombat doesn't hold; Whombat only reads what it needs to find the file (its name,
 * size and sha256), and passes the file on as it comes, never holding it whole.
 *
 * The channel's layout is the Home box's own: `<url>/<channel>/channel.json` (the channel's signed index),
 * `<url>/<channel>/releases/<version>/release.json` (the release's signed manifest) and the file beside it.
 */
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { type HomeReleaseChannel, Version } from '@whombat/home-api';
import type { z } from 'zod';
import {
  OutboundError,
  type OutboundPolicy,
  outboundConnectOptions,
  outboundErrorOf,
  outboundRequest,
} from '../lib/outbound';

/** The largest signed paper Whombat reads. */
const PAPER_MAX_BYTES = 2 * 1024 * 1024;
/** The largest release file Whombat passes on. */
export const HOME_RELEASE_MAX_BYTES = 4 * 1024 * 1024 * 1024;
const PAPER_MS = 30_000;
/** A release file may take long; this is how long it may stall. */
const FILE_IDLE_MS = 60_000;
const FILENAME = /^[A-Za-z0-9._-]{1,128}$/;
const SHA256 = /^[0-9a-f]{64}$/;

type Channel = z.infer<typeof HomeReleaseChannel>;

export class HomeUpdateError extends Error {
  constructor(
    readonly code: 'no_channel' | 'not_found' | 'offline' | 'too_big',
    message: string,
  ) {
    super(message);
    this.name = 'HomeUpdateError';
  }
}

export interface HomeReleaseFile {
  version: string;
  filename: string;
  bytes: number;
  sha256: string;
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** `a` is a newer `major.minor.patch` than `b`. */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** The release file a release entry names, when it names one Whombat can fetch. */
function fileOf(entry: unknown): HomeReleaseFile | null {
  const e = rec(entry);
  const artifact = rec(e?.artifact);
  const version = e?.version;
  if (typeof version !== 'string' || !Version.safeParse(version).success || !artifact) return null;
  const { filename, bytes, sha256 } = artifact;
  if (typeof filename !== 'string' || !FILENAME.test(filename) || filename === '.' || filename === '..')
    return null;
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null;
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return null;
  return { version, filename, bytes, sha256 };
}

export interface HomeReleasesOptions {
  /** The channel's base URL; undefined: none set. */
  baseUrl: string | undefined;
  /** Where Whombat may fetch from (public https; tests a local fake). */
  policy?: OutboundPolicy;
}

/** Home's release channel as Whombat reads it for the Home box. */
export class HomeReleases {
  constructor(private readonly options: HomeReleasesOptions) {}

  private url(channel: Channel, rest: string): string {
    const base = this.options.baseUrl?.replace(/\/+$/, '');
    if (!base) throw new HomeUpdateError('no_channel', 'No release channel is set.');
    return `${base}/${channel}/${rest}`;
  }

  /** A signed paper as JSON, unread (an object, whatever it says). */
  private async paper(url: string): Promise<Record<string, unknown>> {
    let res: Awaited<ReturnType<typeof outboundRequest>>;
    try {
      res = await outboundRequest(
        url,
        { method: 'GET', headers: { accept: 'application/json', 'user-agent': 'Whombat' } },
        { ...this.options.policy, maxBytes: PAPER_MAX_BYTES, deadlineMs: PAPER_MS, timeoutMs: PAPER_MS },
      );
    } catch (err) {
      if (err instanceof OutboundError && err.reason === 'too_large')
        throw new HomeUpdateError('too_big', 'The release channel sent too much.');
      throw new HomeUpdateError('offline', 'The release channel didn’t answer.');
    }
    if (res.status === 404) throw new HomeUpdateError('not_found', 'The release channel doesn’t have that.');
    if (res.status !== 200) throw new HomeUpdateError('offline', `The release channel said ${res.status}.`);
    let json: unknown;
    try {
      json = JSON.parse(res.body.toString('utf8'));
    } catch {
      json = null;
    }
    const paper = rec(json);
    if (!paper) throw new HomeUpdateError('offline', 'The release channel sent something that isn’t JSON.');
    return paper;
  }

  /** The channel's signed index, and the release's signed manifest when a version is named. */
  async signed(
    channel: Channel,
    version: string | null,
  ): Promise<{ channel: Record<string, unknown>; release: Record<string, unknown> | null }> {
    const index = await this.paper(this.url(channel, 'channel.json'));
    const release = version ? await this.paper(this.url(channel, `releases/${version}/release.json`)) : null;
    return { channel: index, release };
  }

  /** Whether the channel's latest release is newer than `current`, and its file's size and sha256. */
  async check(
    channel: Channel,
    current: string,
  ): Promise<{ available: { version: string; bytes: number; sha256: string } | null }> {
    const index = await this.paper(this.url(channel, 'channel.json'));
    const signed = rec(index.signed);
    const latest = signed?.latest;
    if (typeof latest !== 'string' || !Version.safeParse(latest).success || !newerVersion(latest, current))
      return { available: null };
    const releases = Array.isArray(signed?.releases) ? signed.releases : [];
    const file = releases.map(fileOf).find((f) => f?.version === latest);
    return { available: file ? { version: file.version, bytes: file.bytes, sha256: file.sha256 } : null };
  }

  /** A release's file as it comes, with its size and sha256 as its manifest names them. */
  async file(
    channel: Channel,
    version: string,
  ): Promise<{ file: HomeReleaseFile; body: AsyncIterable<Uint8Array> }> {
    const manifest = await this.paper(this.url(channel, `releases/${version}/release.json`));
    const file = fileOf(rec(rec(manifest.signed)?.release));
    if (!file || file.version !== version)
      throw new HomeUpdateError('not_found', 'That release names no file Whombat can fetch.');
    if (file.bytes > HOME_RELEASE_MAX_BYTES) throw new HomeUpdateError('too_big', 'That release is too big.');
    const res = await this.stream(this.url(channel, `releases/${version}/${file.filename}`));
    return { file, body: capped(res, file.bytes) };
  }

  /** A GET whose body is read as it comes, under the same policy as the papers. */
  private stream(url: string): Promise<IncomingMessage> {
    let target: ReturnType<typeof outboundConnectOptions>;
    try {
      target = outboundConnectOptions(url, this.options.policy ?? {});
    } catch {
      return Promise.reject(
        new HomeUpdateError('offline', 'Whombat may not fetch from the release channel.'),
      );
    }
    const transport = target.url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const req = transport.request(
        target.url,
        {
          method: 'GET',
          headers: { 'user-agent': 'Whombat' },
          lookup: target.lookup,
          agent: target.agent ?? false,
        },
        (res) => {
          if (res.statusCode === 200) {
            resolve(res);
            return;
          }
          res.resume();
          reject(
            new HomeUpdateError(
              res.statusCode === 404 ? 'not_found' : 'offline',
              `The release channel said ${res.statusCode ?? 0}.`,
            ),
          );
        },
      );
      req.setTimeout(FILE_IDLE_MS, () => req.destroy(new OutboundError('timeout', 'It stalled.')));
      req.on('error', (err) =>
        reject(
          new HomeUpdateError(
            'offline',
            `The release channel didn’t answer (${outboundErrorOf(err).reason}).`,
          ),
        ),
      );
      req.end();
    });
  }
}

/** The body, failing once it holds more than `max` bytes; the response goes when the reading stops. */
async function* capped(res: IncomingMessage, max: number): AsyncGenerator<Uint8Array> {
  let seen = 0;
  try {
    for await (const piece of res as AsyncIterable<Buffer>) {
      seen += piece.byteLength;
      if (seen > max)
        throw new HomeUpdateError('too_big', 'The release file is bigger than its manifest says.');
      yield piece;
    }
  } finally {
    res.destroy();
  }
}
