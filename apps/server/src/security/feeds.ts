/**
 * The hourly read of the public lists (docs/decisions/security-watch.md). Whole lists, the same for every Whombat, so
 * nobody who serves one learns what runs here:
 *
 * - the CVE list's own releases on GitHub (`CVEProject/cvelistV5`): what changed since midnight, every hour, and each
 *   finished day whole. The first time, the last `BACKFILL_DAYS` days;
 * - CISA's list of problems attackers already use;
 * - Debian's advisories (DSA) and its long-term support team's (DLA).
 *
 * A list that didn't change isn't sent again (ETag). One that fails keeps its last copy, and the pass says so.
 */
import { unzipSync } from 'fflate';
import { headerOf, type OpenDataAnswer, openDataGet } from '../lib/open-data';
import type { Services } from '../services';
import type { readHistory } from './history';
import { type DebianFix, readCveRecord, readDebianList, readExploited } from './records';
import { SOFTWARE_REVISION } from './software';
import type { FeedStore } from './store';

const CVE_LIST = 'https://github.com/CVEProject/cvelistV5/releases';
const EXPLOITED_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
const DEBIAN_URLS = {
  debian: 'https://salsa.debian.org/security-tracker-team/security-tracker/-/raw/master/data/DSA/list',
  'debian-lts': 'https://salsa.debian.org/security-tracker-team/security-tracker/-/raw/master/data/DLA/list',
} as const;
/** Where GitHub keeps a release's files; a redirect anywhere else is refused. */
const FILE_HOSTS = new Set([
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);

/** The largest list Whombat takes: a busy day of the CVE list is a few megabytes. */
const LIST_MAX_BYTES = 64 * 1024 * 1024;
/** A record is a few kilobytes; a bigger one is left out. */
const RECORD_MAX_BYTES = 4 * 1024 * 1024;
/** How many days the first read goes back. */
export const BACKFILL_DAYS = 30;
/** Finished days read in one pass, so the first read is spread over a few. */
const DAYS_PER_PASS = 8;
/** Records unpacked before the server gets a turn again. */
const BATCH = 100;

export class FeedError extends Error {}

const LIMITS = { maxBytes: LIST_MAX_BYTES, timeoutMs: 30_000, deadlineMs: 180_000 } as const;

/** A GET that follows a release's file to where GitHub keeps it. */
async function getFile(services: Services, url: string): Promise<OpenDataAnswer> {
  let at = url;
  for (let i = 0; i < 4; i++) {
    const res = await openDataGet(services, at, {}, LIMITS);
    if (res.status < 300 || res.status >= 400) return res;
    const next = new URL(headerOf(res, 'location') ?? '', at);
    if (!FILE_HOSTS.has(next.hostname)) throw new FeedError(`redirected to ${next.hostname}`);
    at = next.href;
  }
  throw new FeedError('too many redirects');
}

/** The newest hourly release's tag: `cve_2026-12-23_1200Z`. */
async function newestTag(services: Services): Promise<{ tag: string; day: string; part: string }> {
  const res = await openDataGet(services, `${CVE_LIST}/latest`, {}, LIMITS);
  const m = /\/tag\/(cve_(\d{4}-\d{2}-\d{2})_(at_end_of_day|\d{4}Z))$/.exec(headerOf(res, 'location') ?? '');
  if (!m) throw new FeedError(`the CVE list named no release (${res.status})`);
  return { tag: m[1] as string, day: m[2] as string, part: m[3] as string };
}

/** Takes in every record of one of the list's files. Returns how many it read. */
async function takeIn(store: FeedStore, zip: Uint8Array, now: Date): Promise<number> {
  const names: string[] = [];
  // Names first, without unpacking; then a batch at a time, so a busy day doesn't hold up the server.
  unzipSync(zip, {
    filter: (f) => {
      if (/(^|\/)CVE-\d{4}-\d+\.json$/.test(f.name) && f.originalSize <= RECORD_MAX_BYTES) names.push(f.name);
      return false;
    },
  });
  const decoder = new TextDecoder();
  let read = 0;
  for (let i = 0; i < names.length; i += BATCH) {
    const batch = new Set(names.slice(i, i + BATCH));
    for (const body of Object.values(unzipSync(zip, { filter: (f) => batch.has(f.name) }))) {
      try {
        const record = readCveRecord(JSON.parse(decoder.decode(body)));
        if (record) {
          store.put(record, now);
          read++;
        }
      } catch {
        // One record that can't be read is one record less.
      }
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  return read;
}

const dayBefore = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/** The finished days still to read, the newest first. */
export function daysToRead(today: string, read: readonly string[], back = BACKFILL_DAYS): string[] {
  const have = new Set(read);
  return Array.from({ length: back }, (_, i) => dayBefore(today, i + 1)).filter((d) => !have.has(d));
}

async function readCves(services: Services, store: FeedStore, now: Date): Promise<{ more: boolean }> {
  const newest = await newestTag(services);
  if (
    store.state.history &&
    store.state.tag &&
    store.state.tag.slice(4, 14) < dayBefore(newest.day, BACKFILL_DAYS)
  )
    delete store.state.history;
  // The same id may be corrected or withdrawn several times. Replay finished days in order,
  // then apply the newest snapshot even if we already read its tag before a missing day arrived.
  const todo = daysToRead(newest.day, store.state.days).reverse();
  for (const day of todo.slice(0, DAYS_PER_PASS)) {
    const res = await getFile(
      services,
      `${CVE_LIST}/download/cve_${day}_at_end_of_day/${day}_delta_CVEs_at_end_of_day.zip`,
    );
    // Yesterday's comes a while after midnight; an older one that isn't there won't come.
    if (res.status === 404 && day === dayBefore(newest.day, 1)) continue;
    if (res.status !== 200 && res.status !== 404) throw new FeedError(`the CVE list answered ${res.status}`);
    if (res.status === 200) {
      delete store.state.tag;
      await takeIn(store, res.body, now);
    }
    store.state.days = [...store.state.days, day].sort().slice(-(BACKFILL_DAYS + 5));
  }
  if (todo.length > DAYS_PER_PASS) return { more: true };
  if (store.state.tag !== newest.tag) {
    const res = await getFile(
      services,
      `${CVE_LIST}/download/${newest.tag}/${newest.day}_delta_CVEs_${newest.part.startsWith('at_') ? '' : 'at_'}${newest.part}.zip`,
    );
    if (res.status !== 200) throw new FeedError(`the CVE list answered ${res.status}`);
    if ((await takeIn(store, res.body, now)) === 0) throw new FeedError('the CVE list had no records');
    store.state.tag = newest.tag;
  }
  return { more: false };
}

// A full midnight archive covers every day before it. Re-read the current delta, including
// withdrawals, even if the live cache already read it while the download was in progress.
export async function finishHistory(
  services: Services,
  store: FeedStore,
  history: Awaited<ReturnType<typeof readHistory>>,
  now: Date,
) {
  const { staged, day, count } = history;
  staged.state.days = daysToRead(day, []);
  const read = await readCves(services, staged, now);
  if (
    read.more ||
    !staged.state.tag ||
    staged.state.tag.slice(4, 14) < day ||
    daysToRead(staged.state.tag.slice(4, 14), staged.state.days).length ||
    (store.state.tag && staged.state.tag < store.state.tag)
  )
    throw new FeedError('CVE history could not catch up');
  store.installHistory(staged, day, count);
  await store.save(now);
}

async function readList(
  services: Services,
  store: FeedStore,
  name: 'exploited' | 'debian' | 'debian-lts',
  url: string,
  check: (text: string) => boolean,
): Promise<void> {
  const etag = (await store.text(name)) === null ? undefined : store.state.etags[name];
  const res = await openDataGet(services, url, etag ? { 'if-none-match': etag } : {}, LIMITS);
  if (res.status === 304) return;
  const text = res.status === 200 ? res.body.toString('utf8') : '';
  if (!text || !check(text)) throw new FeedError(`${new URL(url).hostname} answered ${res.status}`);
  await store.setText(name, text, headerOf(res, 'etag'));
}

const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export interface FeedPass {
  /** The lists that couldn't be read this time, for the log. */
  failed: string[];
  /** The first read isn't finished: read on soon. */
  more: boolean;
}

/** One read of every list. Each stands on its own: one that fails leaves the others. */
export async function readFeeds(services: Services, store: FeedStore, now: Date): Promise<FeedPass> {
  await store.load();
  if (store.state.revision !== SOFTWARE_REVISION) store.startOver(SOFTWARE_REVISION);
  const failed: string[] = [];
  let more = false;
  const part = async (name: string, read: () => Promise<void>) => {
    try {
      await read();
    } catch (err) {
      failed.push(name);
      services.log.warn(
        { err: String(err).slice(0, 200), list: name },
        'security: a public list was not read',
      );
    }
  };
  await part('cve', async () => {
    more = (await readCves(services, store, now)).more;
  });
  await part('exploited', () =>
    readList(services, store, 'exploited', EXPLOITED_URL, (t) => readExploited(json(t)) !== null),
  );
  for (const name of ['debian', 'debian-lts'] as const)
    await part(name, () =>
      readList(services, store, name, DEBIAN_URLS[name], (t) => /^\[\d{2} \w{3} \d{4}\] D[SL]A-/m.test(t)),
    );
  // A failed backfill is incomplete too. Retain the last comparison until the current snapshot arrives.
  if (failed.includes('cve') && !store.state.tag) more = true;
  if (!failed.length && !more) store.state.readAt = now.toISOString();
  await store.save(now);
  return { failed, more };
}

/** The problems attackers already use, by id. */
export async function exploitedIds(store: FeedStore): Promise<ReadonlySet<string>> {
  const text = await store.text('exploited');
  const ids = (text && readExploited(json(text))) || new Set<string>();
  for (const id of store.active) ids.add(id);
  return ids;
}

/** Debian's fixes for these releases. */
export async function debianFixes(store: FeedStore, releases: ReadonlySet<string>): Promise<DebianFix[]> {
  if (!releases.size) return [];
  const out: DebianFix[] = [];
  for (const name of ['debian', 'debian-lts'] as const) {
    const text = await store.text(name);
    if (text) out.push(...readDebianList(text, releases));
  }
  return out;
}

/** One CVE's record, asked by its id: only when the person named it. */
export async function fetchCve(services: Services, id: string): Promise<unknown | null> {
  const m = /^CVE-(\d{4})-(\d+)$/.exec(id);
  if (!m) return null;
  const folder = `${(m[2] as string).slice(0, -3)}xxx`;
  const res = await openDataGet(
    services,
    `https://raw.githubusercontent.com/CVEProject/cvelistV5/main/cves/${m[1]}/${folder}/${id}.json`,
  );
  return res.status === 200 ? json(res.body.toString('utf8')) : null;
}
