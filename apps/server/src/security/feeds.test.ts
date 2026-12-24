/** The hourly read of the public lists, against answers like the real ones: the first weeks, then only what is new. */
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { type OpenDataAnswer, useOpenDataForTests } from '../lib/open-data';
import type { Services } from '../services';
import { BACKFILL_DAYS, daysToRead, debianFixes, exploitedIds, readFeeds } from './feeds';
import { FeedStore } from './store';

const NOW = new Date('2026-12-23T12:40:00Z');
const services = { config: { NODE_ENV: 'test' }, log: { warn: () => {} } } as unknown as Services;

const record = (id: string, lessThan: string) => ({
  cveMetadata: { cveId: id, state: 'PUBLISHED' },
  containers: {
    cna: {
      title: id,
      descriptions: [{ lang: 'en', value: 'x' }],
      affected: [
        { vendor: 'grafana', product: 'grafana', versions: [{ version: '0', status: 'affected', lessThan }] },
      ],
      metrics: [{ cvssV3_1: { baseScore: 9.8 } }],
    },
  },
});
const zip = (...records: ReturnType<typeof record>[]) =>
  zipSync(
    Object.fromEntries([
      ...records.map((r) => [`deltaCves/${r.cveMetadata.cveId}.json`, strToU8(JSON.stringify(r))]),
      ['deltaCves/delta.json', strToU8('{}')],
      ['deltaCves/CVE-2026-9999.json', strToU8('not json')],
    ]),
  );

let asked: string[] = [];
let tag = '1200Z';
let answers: Record<string, () => Partial<OpenDataAnswer>> = {};

beforeEach(() => {
  asked = [];
  tag = '1200Z';
  answers = {
    '/releases/latest': () => ({
      status: 302,
      headers: { location: `https://github.com/CVEProject/cvelistV5/releases/tag/cve_2026-12-23_${tag}` },
    }),
    '_at_end_of_day.zip': () => ({ body: Buffer.from(zip(record('CVE-2026-1000', '12.0.1'))) }),
    'Z.zip': () => ({
      body: Buffer.from(zip(record('CVE-2026-2000', tag === '1200Z' ? '12.0.2' : '12.0.3'))),
    }),
    known_exploited: () => ({
      body: Buffer.from(JSON.stringify({ vulnerabilities: [{ cveID: 'CVE-2026-2000' }] })),
      headers: { etag: '"k1"' },
    }),
    'DSA/list': () => ({
      body: Buffer.from(
        '[22 Dec 2026] DSA-1-1 openssl - security update\n\t{CVE-2026-1}\n\t[trixie] - openssl 3.5.4-1\n',
      ),
    }),
    'DLA/list': () => ({
      body: Buffer.from('[22 Dec 2026] DLA-1-1 zlib - security update\n\t[bookworm] - zlib 1.3\n'),
    }),
  };
  useOpenDataForTests(services, async (url, headers) => {
    asked.push(url);
    const key = Object.keys(answers).find((k) => url.includes(k));
    if (!key) return { status: 404, headers: {}, body: Buffer.alloc(0) };
    if (headers['if-none-match'] === '"k1"' && key === 'known_exploited')
      return { status: 304, headers: {}, body: Buffer.alloc(0) };
    return { status: 200, headers: {}, body: Buffer.alloc(0), ...answers[key]?.() };
  });
});

async function readAll(store: FeedStore) {
  let pass = await readFeeds(services, store, NOW);
  for (let i = 0; pass.more && i < 10; i++) pass = await readFeeds(services, store, NOW);
  return pass;
}

describe('the hourly read', () => {
  it('reads the last weeks once, then only what changed', async () => {
    const store = new FeedStore(null);
    expect(await readAll(store)).toEqual({ failed: [], more: false });
    expect([...store.known.keys()].sort()).toEqual(['CVE-2026-1000', 'CVE-2026-2000']);
    expect(asked.filter((u) => u.endsWith('at_end_of_day.zip'))).toHaveLength(BACKFILL_DAYS);
    expect(await exploitedIds(store)).toEqual(new Set(['CVE-2026-2000']));
    expect(await debianFixes(store, new Set(['trixie', 'bookworm']))).toHaveLength(2);

    asked = [];
    await readFeeds(services, store, NOW);
    expect(asked.some((u) => u.endsWith('.zip'))).toBe(false);
    // A later hour changes the record that was there.
    tag = '1300Z';
    await readFeeds(services, store, NOW);
    expect(store.known.get('CVE-2026-2000')?.software[0]?.versions[0]?.lessThan).toBe('12.0.3');
    expect(store.state.readAt).toBe(NOW.toISOString());
  });

  it('never lets an older day undo a correction from today or a later day', async () => {
    const store = new FeedStore(null);
    const same = 'CVE-2026-2000';
    answers['_at_end_of_day.zip'] = () => ({
      body: Buffer.from(zip(record(same, '10.0'), record('CVE-2026-1000', '10.0'))),
    });
    // Prefer the dated fixture over the general end-of-day one.
    answers = {
      '2026-12-22_delta': () => ({
        body: Buffer.from(zip(record(same, '11.0'), record('CVE-2026-1000', '12.3'))),
      }),
      ...answers,
    };
    await readAll(store);
    expect(store.known.get(same)?.software[0]?.versions[0]?.lessThan).toBe('12.0.2');
    expect(store.known.get('CVE-2026-1000')?.software[0]?.versions[0]?.lessThan).toBe('12.3');
  });

  it('waits for the latest snapshot before comparing, even after a failed download', async () => {
    const store = new FeedStore(null);
    const hourly = answers['Z.zip'];
    expect((await readFeeds(services, store, NOW)).more).toBe(true);
    expect(store.state.readAt).toBeUndefined();
    delete answers['Z.zip'];
    for (let i = 0; i < 2; i++) await readFeeds(services, store, NOW);
    expect(await readFeeds(services, store, NOW)).toEqual({ more: true, failed: ['cve'] });
    expect(store.state.readAt).toBeUndefined();
    if (hourly) answers['Z.zip'] = hourly;
    expect(await readFeeds(services, store, NOW)).toEqual({ more: false, failed: [] });
    expect(store.state.readAt).toBe(NOW.toISOString());
  });

  it('keeps the last copy of a list that fails, says which, and goes on with the others', async () => {
    const store = new FeedStore(null);
    await readAll(store);
    delete answers['DSA/list'];
    answers['known_exploited'] = () => ({ body: Buffer.from('<html>busy</html>') });
    store.state.etags = {};
    expect((await readFeeds(services, store, NOW)).failed.sort()).toEqual(['debian', 'exploited']);
    expect(await debianFixes(store, new Set(['trixie']))).toHaveLength(1);
    expect(await exploitedIds(store)).toEqual(new Set(['CVE-2026-2000']));
  });

  it('follows a file only to where GitHub keeps them', async () => {
    const store = new FeedStore(null);
    answers['Z.zip'] = () => ({ status: 302, headers: { location: 'https://files.example.com/list.zip' } });
    expect((await readAll(store)).failed).toEqual(['cve']);
    expect(asked.some((u) => u.includes('files.example.com'))).toBe(false);
  });

  it('finds its files again after a restart, in a folder backups leave out', async () => {
    const folder = join(await mkdtemp(join(tmpdir(), 'security-')), 'security');
    await readAll(new FeedStore(folder));
    asked = [];
    const again = new FeedStore(folder);
    await readFeeds(services, again, NOW);
    expect(asked.some((u) => u.endsWith('.zip'))).toBe(false);
    expect([...again.known.keys()].sort()).toEqual(['CVE-2026-1000', 'CVE-2026-2000']);
    expect(again.scoreOf('CVE-2026-1000')?.score).toBe(9.8);
    expect(await readFile(join(folder, 'CACHEDIR.TAG'), 'utf8')).toMatch(
      /^Signature: 8a477f597d28d172789f06886806bc55/,
    );
  });

  it('knows which days are left', () => {
    expect(daysToRead('2026-12-23', ['2026-12-22', '2026-12-20'], 4)).toEqual(['2026-12-21', '2026-12-19']);
  });
});

it('keeps active attacks on distribution-only records even without a score and drops withdrawals', async () => {
  const store = new FeedStore(null);
  const id = 'CVE-2026-1234';
  const raw = {
    cveMetadata: { cveId: id, state: 'PUBLISHED' },
    containers: {
      adp: [
        {
          metrics: [
            {
              other: {
                type: 'ssvc',
                content: { options: [{ Exploitation: 'poc' }, { Exploitation: 'active' }] },
              },
            },
          ],
        },
      ],
    },
  };
  const { readCveRecord } = await import('./records');
  const r = readCveRecord(raw);
  if (!r) throw new Error('invalid fixture');
  store.putHistorical(r, NOW, false);
  expect(await exploitedIds(store)).toContain(id);
  store.put({ id, rejected: true, advisory: null, score: null }, NOW);
  expect(await exploitedIds(store)).not.toContain(id);
});
