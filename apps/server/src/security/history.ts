/** The CVE List's complete midnight release. Stream the outer zip in fixed-size ranges. The inner
 * zip holds hundreds of thousands of records, so unpack one at a time and never extract paths. */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';
import { z } from 'zod';
import { headerOf, openDataGet } from '../lib/open-data';
import type { Services } from '../services';
import { readCveRecord } from './records';
import { FeedStore } from './store';

const PART = 8 * 1024 * 1024;
const MAX_RECORD = 4 * 1024 * 1024;
const MAX_ARCHIVE = 1536 * 1024 * 1024;
const MAX_EXPANDED = 12 * 1024 ** 3;
const Release = z.object({
  tag_name: z.string(),
  assets: z.array(z.object({ name: z.string(), size: z.number().int(), digest: z.string().nullable() })),
});

type Asset = { url: string; size: number; digest: string };

async function assetOf(services: Services, tag: string, day: string): Promise<Asset> {
  const response = await openDataGet(
    services,
    `https://api.github.com/repos/CVEProject/cvelistV5/releases/tags/${tag}`,
  );
  if (response.status !== 200) throw new Error(`CVE archive metadata answered ${response.status}`);
  const release = Release.parse(JSON.parse(response.body.toString('utf8')));
  const name = `${day}_all_CVEs_at_midnight.zip.zip`;
  const asset = release.assets.find((a) => a.name === name);
  if (
    release.tag_name !== tag ||
    !asset?.digest?.match(/^sha256:[a-f0-9]{64}$/) ||
    asset.size <= 0 ||
    asset.size > MAX_ARCHIVE
  )
    throw new Error('Missing or invalid CVE archive metadata');
  return {
    url: `https://github.com/CVEProject/cvelistV5/releases/download/${tag}/${name}`,
    size: asset.size,
    digest: asset.digest,
  };
}

/** GitHub's signed download location can expire on a slow link. Never log the redirect URL. */
async function* parts(services: Services, asset: Asset, signal: AbortSignal) {
  let url = asset.url;
  const hash = createHash('sha256');
  for (let offset = 0; offset < asset.size; offset += PART) {
    const end = Math.min(asset.size, offset + PART) - 1;
    for (let retry = 0; ; retry++) {
      signal.throwIfAborted();
      const res = await openDataGet(
        services,
        url,
        { range: `bytes=${offset}-${end}` },
        { maxBytes: PART, timeoutMs: 30_000, deadlineMs: 120_000 },
      );
      if (
        res.status === 206 &&
        headerOf(res, 'content-range') === `bytes ${offset}-${end}/${asset.size}` &&
        res.body.length === end - offset + 1
      ) {
        hash.update(res.body);
        yield res.body;
        break;
      }
      const location = headerOf(res, 'location');
      if (retry < 3 && res.status >= 300 && res.status < 400 && location) {
        const next = new URL(location, url);
        if (
          next.protocol !== 'https:' ||
          !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname)
        )
          throw new Error('Unexpected CVE archive redirect');
        url = next.href;
      } else if (retry < 2 && url !== asset.url && [401, 403, 618].includes(res.status)) url = asset.url;
      else throw new Error(`CVE archive range answered ${res.status}`);
    }
  }
  if (`sha256:${hash.digest('hex')}` !== asset.digest) throw new Error('Incomplete CVE archive');
}

/** The inner zip is an ordinary zip with sizes in its local headers, including on ZIP64 releases.
 * A change of format or damaged record leaves the previous comparison in place. */
async function readRecords(
  chunks: AsyncIterable<Buffer>,
  store: FeedStore,
  now: Date,
  needed: ReadonlySet<string>,
) {
  let rest: Buffer = Buffer.alloc(0);
  let count = 0;
  let directory = false;
  let expanded = 0;
  let input = 0;
  for await (const chunk of chunks) {
    input += chunk.length;
    if (input > MAX_ARCHIVE * 2) throw new Error('CVE archive is too large');
    if (directory) continue;
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    while (rest.length >= 30) {
      const sig = rest.readUInt32LE(0);
      if (sig === 0x02014b50) {
        directory = true;
        rest = Buffer.alloc(0);
        break;
      }
      const method = rest.readUInt16LE(8);
      const size = rest.readUInt32LE(18);
      const original = rest.readUInt32LE(22);
      const nameLength = rest.readUInt16LE(26);
      const start = 30 + nameLength + rest.readUInt16LE(28);
      if (sig !== 0x04034b50 || rest.readUInt16LE(6) & 9 || ![0, 8].includes(method) || size > MAX_RECORD)
        throw new Error('Unsupported CVE archive entry');
      if (rest.length < start + size) break;
      const name = rest.toString('utf8', 30, 30 + nameLength);
      const expected = rest.readUInt32LE(14);
      const data = rest.subarray(start, start + size);
      rest = rest.subarray(start + size);
      const id = /^cves\/\d{4}\/\d+xxx\/(CVE-\d{4}-\d{4,7})\.json$/.exec(name)?.[1];
      if (!id || original > MAX_RECORD) continue;
      expanded += original;
      if (expanded > MAX_EXPANDED) throw new Error('Expanded CVE list exceeds the limit');
      const body = method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_RECORD }) : data;
      if (body.length !== original || crc32(body) !== expected) throw new Error('Damaged CVE archive entry');
      const r = readCveRecord(JSON.parse(body.toString('utf8')));
      if (r && r.id === id) {
        store.putHistorical(r, now, needed.has(id));
        if (++count % 128 === 0) await new Promise((resolve) => setImmediate(resolve));
      }
    }
  }
  if (!directory || !count) throw new Error('Truncated CVE list');
  return count;
}

/** Never expose a half-loaded baseline. The caller applies subsequent deltas before installing it. */
export async function readHistory(
  services: Services,
  tag: string,
  needed: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const day = /^cve_(\d{4}-\d{2}-\d{2})_\d{4}Z$/.exec(tag)?.[1];
  if (!day) throw new Error('Expected an hourly CVE release');
  const asset = await assetOf(services, tag, day);
  const staged = new FeedStore(null);
  const now = services.clock();
  // The outer zip has one deflated member with a data descriptor. Consume the entire download,
  // including the directory after the deflate stream, before accepting the published digest.
  let checked = false;
  async function* compressed() {
    let first = true;
    for await (const part of parts(services, asset, signal)) {
      if (!first) {
        yield part;
        continue;
      }
      first = false;
      if (
        part.length < 38 ||
        part.readUInt32LE(0) !== 0x04034b50 ||
        part.readUInt16LE(8) !== 8 ||
        part.readUInt16LE(26) !== 8 ||
        part.toString('utf8', 30, 38) !== 'cves.zip'
      )
        throw new Error('Unexpected CVE release format');
      yield part.subarray(38 + part.readUInt16LE(28));
    }
    checked = true;
  }
  const count = await pipeline(
    Readable.from(compressed(), { objectMode: false }),
    createInflateRaw({ chunkSize: 64 * 1024 }),
    (source) => readRecords(source, staged, now, needed),
    { signal },
  );
  if (!checked) throw new Error('Missing CVE archive digest');
  return { staged, day, count };
}
