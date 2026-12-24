/**
 * What the box keeps of the public lists (docs/decisions/security-watch.md): files of its own in
 * `$WHOMBAT_HOME/security`, not the database. They are public, the same for everyone and can be read again at any
 * time, so they belong in no backup of the person's data (`CACHEDIR.TAG` keeps the box's backups out).
 *
 * - `known.json.gz`: every record that names software Whombat knows, kept as long as it lasts (a few a day);
 * - `scores.json.gz`: recent scores and the details of problems that the public distribution lists name;
 * - `history.json.gz`: older scores outside those lists, without their descriptions;
 * - `exploited.json.gz`, `debian.txt.gz`, `debian-lts.txt.gz`: the last copy of the other lists, with their ETag;
 * - `state.json`: which days were read.
 *
 * Without a home folder (tests, a development box without one) everything stays in memory.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import type { Advisory, ReadRecord } from './records';

/** What tells a backup that a folder can be made again (the Cache Directory Tagging Specification). */
const CACHE_TAG =
  'Signature: 8a477f597d28d172789f06886806bc55\n# Public lists of security problems, read again by Whombat when gone.\n';

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** At most this many records of known software: the ones changed longest ago go first. */
const KNOWN_MAX = 20_000;
/** How long the score of any other problem is kept. */
const SCORES_KEEP_MS = 90 * 86_400_000;

export interface FeedState {
  /** The software list's revision these records were read with (`SOFTWARE_REVISION`). */
  revision: number;
  history?: { revision: number; day: string; count: number };
  historyAttempt?: string;
  active?: string[];
  /** Days read whole, `YYYY-MM-DD`. */
  days: string[];
  /** The last hourly list read: `cve_2026-12-23_1200Z`. */
  tag?: string;
  etags: Record<string, string>;
  /** When every list was last read. */
  readAt?: string;
}

type Score = [
  score: number,
  title: string | null,
  seenMs: number,
  text?: string | null,
  vector?: string | null,
];

const EMPTY: FeedState = { revision: 0, days: [], etags: {} };

export class FeedStore {
  readonly active = new Set<string>();
  readonly known = new Map<string, Advisory>();
  readonly #scores = new Map<string, Score>();
  #older = new Map<string, number>();
  #olderDirty = false;
  readonly #texts = new Map<string, string>();
  state: FeedState = { ...EMPTY, days: [], etags: {} };
  #loaded: Promise<void> | null = null;
  #dirty = false;
  #tagged = false;

  /** `folder`: null keeps everything in memory. */
  constructor(private readonly folder: string | null) {}

  load(): Promise<void> {
    this.#loaded ??= this.#load();
    return this.#loaded;
  }

  async #load(): Promise<void> {
    const state = await this.#read('state.json', false);
    if (state) {
      const s = JSON.parse(state) as Partial<FeedState>;
      this.state = { ...EMPTY, ...s, days: s.days ?? [], etags: s.etags ?? {} };
    }
    for (const id of this.state.active ?? []) this.active.add(id);
    const known = await this.#read('known.json.gz');
    const scores = await this.#read('scores.json.gz');
    const history = await this.#read('history.json.gz');
    if (!history || !known || !scores) delete this.state.history;
    if (history) this.#older = new Map(JSON.parse(history) as [string, number][]);
    for (const a of JSON.parse(known ?? '[]') as Advisory[]) this.known.set(a.id, a);
    for (const [id, ...s] of JSON.parse(scores ?? '[]') as [string, ...Score][]) this.#scores.set(id, s);
  }

  /** A file's text; null when it isn't there or can't be read (it is then read from the internet again). */
  async #read(name: string, packed = true): Promise<string | null> {
    if (!this.folder) return this.#texts.get(name) ?? null;
    try {
      const body = await readFile(join(this.folder, name));
      return (packed ? await unzip(body) : body).toString('utf8');
    } catch {
      return null;
    }
  }

  async #write(name: string, text: string, packed = true): Promise<void> {
    if (!this.folder) {
      this.#texts.set(name, text);
      return;
    }
    if (!this.#tagged) {
      await mkdir(this.folder, { recursive: true, mode: 0o700 });
      await writeFile(join(this.folder, 'CACHEDIR.TAG'), CACHE_TAG, { mode: 0o600 });
      this.#tagged = true;
    }
    const path = join(this.folder, name);
    const part = `${path}.part`;
    await writeFile(part, packed ? await zip(text) : text, { mode: 0o600 });
    await rename(part, path);
  }

  /** Full-list imports keep version ranges for our catalog and impact details for distro advisories.
   * For all other software a number suffices if a later distribution list names it. */
  putHistorical(r: ReadRecord, now: Date, needed: boolean): void {
    if (r.advisory || r.active || needed) {
      this.put(r, now);
      const score = this.#scores.get(r.id);
      if (score) score[2] = 0;
    } else if (r.score) this.#older.set(r.id, r.score.score);
  }

  installHistory(staged: FeedStore, day: string, count: number): void {
    this.active.clear();
    for (const id of staged.active) this.active.add(id);
    this.known.clear();
    this.#scores.clear();
    for (const [id, a] of staged.known) this.known.set(id, a);
    for (const [id, s] of staged.#scores) this.#scores.set(id, s);
    this.#older = staged.#older;
    this.#olderDirty = true;
    this.#dirty = true;
    this.state = {
      ...this.state,
      days: staged.state.days,
      ...(staged.state.tag ? { tag: staged.state.tag } : {}),
      history: { day, count, revision: this.state.revision },
    };
  }

  /** Takes in one record as read; a withdrawn one goes. */
  put(r: ReadRecord, now: Date): void {
    this.#dirty = true;
    if (this.#older.delete(r.id)) this.#olderDirty = true;
    if (r.active) this.active.add(r.id);
    else this.active.delete(r.id);
    if (r.rejected) {
      this.known.delete(r.id);
      this.#scores.delete(r.id);
      return;
    }
    if (r.advisory) this.known.set(r.id, r.advisory);
    else this.known.delete(r.id);
    if (r.score)
      this.#scores.set(r.id, [
        r.score.score,
        r.score.title ?? null,
        this.#scores.get(r.id)?.[2] === 0 ? 0 : now.getTime(),
        r.score.text ?? null,
        r.score.vector ?? null,
      ]);
    else this.#scores.delete(r.id);
  }

  /** How bad a problem is and what it is called, when it was read lately. */
  scoreOf(id: string) {
    const s = this.#scores.get(id);
    if (s) return { score: s[0], title: s[1], text: s[3] ?? null, vector: s[4] ?? null };
    const older = this.#older.get(id);
    return older === undefined ? null : { score: older, title: null, text: null, vector: null };
  }

  /** Only public, release-wide data. A release must never be treated as a path. */
  async distribution(release: string): Promise<string | null> {
    return this.#read(`distro-${encodeURIComponent(release)}.json.gz`);
  }

  async saveDistribution(release: string, json: string): Promise<void> {
    await this.#write(`distro-${encodeURIComponent(release)}.json.gz`, json);
  }

  /** The last copy of a list, or null. */
  text(name: 'exploited' | 'debian' | 'debian-lts'): Promise<string | null> {
    return this.#read(`${name}.gz`);
  }

  async setText(name: 'exploited' | 'debian' | 'debian-lts', text: string, etag?: string): Promise<void> {
    await this.#write(`${name}.gz`, text);
    if (etag) this.state.etags[name] = etag;
    else delete this.state.etags[name];
  }

  /** Forgets which days were read: they are read again with the software list as it is now. */
  startOver(revision: number): void {
    this.state = { ...this.state, revision, days: [] };
    delete this.state.tag;
  }

  async save(now: Date): Promise<void> {
    if (this.#dirty) {
      if (this.known.size > KNOWN_MAX) {
        const old = [...this.known.values()].sort((a, b) => (a.updated ?? '').localeCompare(b.updated ?? ''));
        for (const a of old.slice(0, this.known.size - KNOWN_MAX)) this.known.delete(a.id);
      }
      for (const [id, s] of this.#scores)
        if (s[2] && now.getTime() - s[2] > SCORES_KEEP_MS) {
          this.#older.set(id, s[0]);
          this.#olderDirty = true;
          this.#scores.delete(id);
        }
      if (this.#olderDirty) {
        await this.#write('history.json.gz', JSON.stringify([...this.#older]));
        this.#olderDirty = false;
      }
      await this.#write('known.json.gz', JSON.stringify([...this.known.values()]));
      await this.#write('scores.json.gz', JSON.stringify([...this.#scores].map(([id, s]) => [id, ...s])));
      this.#dirty = false;
    }
    this.state.active = [...this.active];
    await this.#write('state.json', JSON.stringify(this.state), false);
  }
}
