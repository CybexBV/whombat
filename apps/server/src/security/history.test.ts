import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { useOpenDataForTests } from '../lib/open-data';
import type { Services } from '../services';
import { finishHistory } from './feeds';
import { readHistory } from './history';
import { FeedStore } from './store';

it('loads the entire checked archive once, then applies corrections before publishing it', async () => {
  const now = new Date('2026-12-24T11:00:00Z');
  const services = { config: { NODE_ENV: 'test' }, clock: () => now } as unknown as Services;
  const tag = 'cve_2026-12-24_1000Z';
  const record = (n: number, known: boolean) =>
    strToU8(
      JSON.stringify({
        cveMetadata: { cveId: `CVE-2019-100${n}`, state: 'PUBLISHED' },
        containers: {
          cna: {
            descriptions: [{ lang: 'en', value: 'A remote visitor could read data.' }],
            metrics: [{ cvssV3_1: { baseScore: 8, vectorString: 'CVSS:3.1/AV:N' } }],
            affected: [
              {
                vendor: 'grafana',
                product: known ? 'grafana' : 'something else',
                versions: [{ version: '1.0', status: 'affected' }],
              },
            ],
          },
        },
      }),
    );
  const files = Object.fromEntries(
    [1, 2, 3, 4].map((n) => [`cves/2019/1xxx/CVE-2019-100${n}.json`, record(n, n <= 2)]),
  );
  const archive = Buffer.from(zipSync({ 'cves.zip': zipSync(files) }));
  let digest = createHash('sha256').update(archive).digest('hex');
  const latest = 'cve_2026-12-24_1100Z';
  useOpenDataForTests(services, async (url, headers) => {
    if (url.includes('api.github.com'))
      return {
        status: 200,
        headers: {},
        body: Buffer.from(
          JSON.stringify({
            tag_name: tag,
            assets: [
              {
                name: '2026-12-24_all_CVEs_at_midnight.zip.zip',
                size: archive.length,
                digest: 'sha256:' + digest,
              },
            ],
          }),
        ),
      };
    if (url.endsWith('zip.zip')) {
      expect(headers.range).toBe(`bytes=0-${archive.length - 1}`);
      return {
        status: 206,
        headers: { 'content-range': `bytes 0-${archive.length - 1}/${archive.length}` },
        body: archive,
      };
    }
    if (url.endsWith('/latest'))
      return {
        status: 302,
        headers: { location: `https://github.com/CVEProject/cvelistV5/releases/tag/${latest}` },
        body: Buffer.alloc(0),
      };
    expect(url).toContain('1100Z.zip');
    return {
      status: 200,
      headers: {},
      body: Buffer.from(
        zipSync({
          'CVE-2019-1002.json': strToU8(
            JSON.stringify({ cveMetadata: { cveId: 'CVE-2019-1002', state: 'REJECTED' } }),
          ),
        }),
      ),
    };
  });
  const dir = await mkdtemp(join(tmpdir(), 'history-'));
  const load = () => readHistory(services, tag, new Set(['CVE-2019-1003']), new AbortController().signal);
  const staged = await load();
  const store = new FeedStore(dir);
  expect(store.known.size).toBe(0);
  await finishHistory(services, store, staged, now);
  const next = new FeedStore(dir);
  await next.load();
  expect(next.state.history).toMatchObject({ count: 4, day: '2026-12-24' });
  expect(next.state.tag).toBe(latest);
  expect([...next.known.keys()]).toEqual(['CVE-2019-1001']);
  expect(next.scoreOf('CVE-2019-1002')).toBeNull();
  expect(next.scoreOf('CVE-2019-1003')).toMatchObject({
    score: 8,
    vector: 'CVSS:3.1/AV:N',
    text: expect.stringContaining('visitor'),
  });
  expect(next.scoreOf('CVE-2019-1004')?.score).toBe(8);
  digest = '0'.repeat(64);
  await expect(load()).rejects.toThrow(/archive/);
});

it('retains the last good release list when a distribution is unavailable', async () => {
  const { releasesFor } = await import('./releases');
  const services = {
    clock: () => new Date(86400000),
    config: { NODE_ENV: 'test' },
    log: { warn: () => {} },
  } as unknown as Services;
  const store = new FeedStore(null);
  const release = 'alpine:3.22';
  const fixes = [{ source: 'example', release, fixed: '1.0-r2', cves: ['CVE-2026-1111'] }];
  await store.saveDistribution(release, JSON.stringify({ at: 0, list: { release, cursor: {}, fixes } }));
  const asked: string[] = [];
  useOpenDataForTests(services, async (url) => {
    asked.push(url);
    return { status: 503, headers: {}, body: Buffer.alloc(0) };
  });
  const result = await releasesFor(services, store, new Set([release]), true);
  expect(result.fixes).toEqual(fixes);
  expect(result.stale.has(release)).toBe(true);
  expect(asked.length).toBeGreaterThan(0);
  expect(
    asked.every((url) => /^https:\/\/secdb\.alpinelinux\.org\/v3\.22\/(main|community)\.json$/.test(url)),
  ).toBe(true);
});
