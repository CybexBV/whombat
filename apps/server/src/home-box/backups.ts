/**
 * The Home box's backups at Whombat's backup place (docs/decisions/home.md): the Home box hands Whombat a backup already
 * locked with its own key, and Whombat keeps it, unread, in a folder of its own beside its own backups.
 *
 * The place is the backup app Whombat set up (restic's REST server, `backup-places/`), reached as the box's own REST
 * user. That server keeps each user to its own path and lets a user keep a second repository below it, so the Home
 * box's backups live in `/<client>/home-box/`: never inside Whombat's own repository's folders, never one of its backup
 * kinds, and they move with the place when its folder moves.
 *
 * The server only adds and names every file by the SHA-256 of its bytes. So a backup is two files: its bytes
 * (`data/<sha256>`, which the server checks against the name as it writes them) and a small record that gives it its
 * name and time (`snapshots/<sha256 of the record>`). Deleting one, or pruning it, adds a record that says it is gone;
 * the list never shows it again. The server can't remove a file, so its bytes stay on the place until the place's own
 * cleanup clears them.
 *
 * At most `HOME_BACKUPS_KEPT` show; after each new backup the oldest beyond that, and those older than
 * `HOME_BACKUPS_MAX_AGE_DAYS`, are marked gone. Pruning runs only when a new backup arrived, so the last backups of a
 * Home box that stopped backing up (one that was lost) are never pruned: they are its way back. Unpairing keeps them.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { HomeBackupName, PeerIdString, Timestamp } from '@whombat/home-api/v2';
import { z } from 'zod';
import { type RestTarget, restTarget } from '../backup-places/kit-copy';
import { recoveryMaterial } from '../backup-places/use';
import type { BackupPort } from '../managed/backup-port';

/** The most backups the list shows (the contract's list holds 60): two months of nightly backups. */
export const HOME_BACKUPS_KEPT = 60;
/** Backups older than this are pruned when a newer one arrives. */
export const HOME_BACKUPS_MAX_AGE_DAYS = 90;
/** The largest Home box backup Whombat takes. */
export const HOME_BACKUP_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** The Home box's folder below the box's own repository path at the place. */
export const HOME_BACKUP_FOLDER = 'home-box';

const RECORD_MAX_BYTES = 4 * 1024;
const LIST_MAX_BYTES = 1024 * 1024;
const CALL_MS = 15_000;
/** Reading or writing a backup's bytes may take a while on a slow NAS; this is between two pieces, not the whole. */
const BYTES_IDLE_MS = 120_000;
const READS_AT_ONCE = 8;
/** How long what the backup service said about the place is used before it is asked again. */
const PLACE_KEPT_MS = 5 * 60_000;
const V2 = 'application/vnd.x.restic.rest.v2';
const SHA256 = /^[0-9a-f]{64}$/;

export interface HomeBackupEntry {
  name: string;
  bytes: number;
  sha256: string;
  at: string;
}

/** One record file: a backup kept, or one marked gone. `box` scopes backups per Home box in Home API 2. */
const ShelfRecord = z.union([
  z.strictObject({
    homeBox: z.literal(1),
    box: PeerIdString.optional(),
    name: HomeBackupName,
    bytes: z.number().int().min(0),
    sha256: z.string().regex(SHA256),
    at: Timestamp,
  }),
  z.strictObject({
    homeBox: z.literal(1),
    box: PeerIdString.optional(),
    gone: HomeBackupName,
    at: Timestamp,
  }),
]);
type ShelfRecord = z.infer<typeof ShelfRecord>;

/** The backup app the box's repository is in, and the box's own user there. */
export interface HomeBackupPlace {
  target: RestTarget;
  user: string;
  password: string;
}

export type HomeBackupFetch = (url: string, init: RequestInit & { duplex?: 'half' }) => Promise<Response>;

export class HomeBackupError extends Error {
  constructor(
    readonly code: 'no_backup_place' | 'offline' | 'not_found' | 'too_big',
    message: string,
  ) {
    super(message);
    this.name = 'HomeBackupError';
  }
}

/** The place the box backs up to, when it is a REST backup app Whombat may reach; null otherwise. */
export async function homeBackupPlaceOf(port: BackupPort | undefined): Promise<HomeBackupPlace | null> {
  if (!port) return null;
  const material = await recoveryMaterial(port);
  if (!material?.restUser || !material.restPassword) return null;
  const target = restTarget(material.repository);
  if (!target) return null;
  return { target, user: material.restUser, password: material.restPassword };
}

export interface HomeBackupShelfOptions {
  /** Where the box backs up to now (asked again every few minutes). */
  place: () => Promise<HomeBackupPlace | null>;
  fetch?: HomeBackupFetch;
  clock?: () => Date;
}

/** Puts, lists, gives back and deletes the Home box's backups at the place. */
export class HomeBackupShelf {
  private readonly fetchFn: HomeBackupFetch;
  private readonly clock: () => Date;
  private placeSaid: { at: number; place: HomeBackupPlace | null } | null = null;
  /** Records read before, by their file name (a record never changes: its name is its hash). */
  private readonly records = new Map<string, ShelfRecord | null>();
  private made = new Set<string>();

  constructor(private readonly options: HomeBackupShelfOptions) {
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.clock = options.clock ?? (() => new Date());
  }

  /** Whether Whombat has a backup place to keep them at now. */
  async hasPlace(): Promise<boolean> {
    return (await this.place()) !== null;
  }

  /** The backups kept, newest last; null without a place. Throws `HomeBackupError` `offline` when it doesn't answer. */
  async list(box?: PeerIdString): Promise<HomeBackupEntry[] | null> {
    const place = await this.place();
    if (!place) return null;
    return this.live(place, box);
  }

  /**
   * Keeps the backup in `file` (its size and sha256 already checked) under `name`, then prunes. Its bytes go up once:
   * the same bytes kept before (under any name) are only named again.
   */
  async put(
    name: string,
    file: string,
    bytes: number,
    sha256: string,
    box?: PeerIdString,
  ): Promise<{ at: string }> {
    const place = await this.required();
    if (bytes > HOME_BACKUP_MAX_BYTES) throw new HomeBackupError('too_big', 'That backup is too big.');
    await this.make(place);
    const url = this.url(place, `data/${sha256}`);
    const there = await this.call(place, url, { method: 'HEAD' });
    if (there.status !== 200) {
      const res = await this.call(
        place,
        url,
        {
          method: 'POST',
          headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes) },
          duplex: 'half',
        },
        BYTES_IDLE_MS,
        file,
      );
      await res.body?.cancel().catch(() => {});
      // 403: the same bytes are there already (the app only adds).
      if (res.status !== 200 && res.status !== 403) throw this.offline(`It said ${res.status}.`);
    }
    const at = this.clock().toISOString();
    await this.write(place, { homeBox: 1, ...(box ? { box } : {}), name, bytes, sha256, at });
    await this.prune(place, box);
    return { at };
  }

  /** A backup's entry and its bytes as they come from the place; null when there is none by that name. */
  async get(
    name: string,
    box?: PeerIdString,
  ): Promise<{ entry: HomeBackupEntry; body: AsyncIterable<Uint8Array> } | null> {
    const place = await this.required();
    const entry = (await this.live(place, box)).find((e) => e.name === name);
    if (!entry) return null;
    const res = await this.call(
      place,
      this.url(place, `data/${entry.sha256}`),
      { method: 'GET' },
      BYTES_IDLE_MS,
    );
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    if (res.status !== 200 || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw this.offline(`It said ${res.status}.`);
    }
    return { entry, body: res.body as unknown as AsyncIterable<Uint8Array> };
  }

  /** Marks a backup gone; false when there is none by that name. */
  async delete(name: string, box?: PeerIdString): Promise<boolean> {
    const place = await this.required();
    const entry = (await this.live(place, box)).find((e) => e.name === name);
    if (!entry) return false;
    await this.write(place, { homeBox: 1, ...(box ? { box } : {}), gone: name, at: this.after(entry.at) });
    return true;
  }

  private async place(): Promise<HomeBackupPlace | null> {
    const now = Date.now();
    if (this.placeSaid && now - this.placeSaid.at < PLACE_KEPT_MS) return this.placeSaid.place;
    const place = await this.options.place().catch(() => null);
    this.placeSaid = { at: now, place };
    return place;
  }

  private async required(): Promise<HomeBackupPlace> {
    const place = await this.place();
    if (!place) throw new HomeBackupError('no_backup_place', 'Whombat has no backup place.');
    return place;
  }

  private url(place: HomeBackupPlace, rest: string): string {
    return `${place.target.origin}${place.target.path}${HOME_BACKUP_FOLDER}/${rest}`;
  }

  private offline(why: string): HomeBackupError {
    // The place moved or its password changed: ask the backup service again next time.
    this.placeSaid = null;
    return new HomeBackupError('offline', `The backup place didn’t keep it. ${why}`);
  }

  /**
   * One request as the box's user. It gives up when nothing moved for `idleMs`: no answer, or no piece of `file` (the
   * body sent from disk) taken in that time.
   */
  private async call(
    place: HomeBackupPlace,
    url: string,
    init: RequestInit & { duplex?: 'half' },
    idleMs = CALL_MS,
    file?: string,
  ): Promise<Response> {
    const auth = Buffer.from(`${place.user}:${place.password}`, 'utf8').toString('base64');
    const controller = new AbortController();
    let timer: NodeJS.Timeout | null = null;
    const touch = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), idleMs);
      timer.unref?.();
    };
    touch();
    const body = file
      ? (Readable.toWeb(Readable.from(touching(createReadStream(file), touch))) as ReadableStream<Uint8Array>)
      : init.body;
    try {
      return await this.fetchFn(url, {
        ...init,
        ...(body !== undefined ? { body } : {}),
        headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Basic ${auth}` },
        redirect: 'error',
        signal: controller.signal,
      });
    } catch {
      throw this.offline('It didn’t answer.');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** The folder's repository is made once per place (doing it again changes nothing). */
  private async make(place: HomeBackupPlace): Promise<void> {
    const key = `${place.target.origin}${place.target.path}`;
    if (this.made.has(key)) return;
    const res = await this.call(place, this.url(place, '?create=true'), { method: 'POST' });
    await res.body?.cancel().catch(() => {});
    if (res.status !== 200) throw this.offline(`It said ${res.status}.`);
    this.made.add(key);
  }

  private async write(place: HomeBackupPlace, record: ShelfRecord): Promise<void> {
    await this.make(place);
    // Only a record every reader takes is written: one it would leave out would hide or bring back a backup.
    const body = JSON.stringify(ShelfRecord.parse(record));
    const name = createHash('sha256').update(body, 'utf8').digest('hex');
    const res = await this.call(place, this.url(place, `snapshots/${name}`), {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body,
    });
    await res.body?.cancel().catch(() => {});
    if (res.status !== 200 && res.status !== 403) throw this.offline(`It said ${res.status}.`);
    this.records.set(name, record);
  }

  /** Every record at the place, each read once. */
  private async allRecords(place: HomeBackupPlace): Promise<ShelfRecord[]> {
    const res = await this.call(place, this.url(place, 'snapshots/'), {
      method: 'GET',
      headers: { accept: V2 },
    });
    // Nothing kept yet: the folder isn't there.
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      return [];
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      throw this.offline(`It said ${res.status}.`);
    }
    const listed = parseList(await textUpTo(res, LIST_MAX_BYTES));
    const unread = listed.filter((n) => !this.records.has(n));
    let next = 0;
    const worker = async () => {
      while (next < unread.length) {
        const name = unread[next++] as string;
        const file = await this.call(place, this.url(place, `snapshots/${name}`), { method: 'GET' });
        if (file.status !== 200) {
          await file.body?.cancel().catch(() => {});
          continue;
        }
        const text = await textUpTo(file, RECORD_MAX_BYTES);
        // A file whose bytes aren't its name was changed on the disk: left out.
        if (text === null || createHash('sha256').update(text, 'utf8').digest('hex') !== name) {
          this.records.set(name, null);
          continue;
        }
        let parsed: ReturnType<typeof ShelfRecord.safeParse>;
        try {
          parsed = ShelfRecord.safeParse(JSON.parse(text));
        } catch {
          parsed = ShelfRecord.safeParse(null);
        }
        this.records.set(name, parsed.success ? parsed.data : null);
      }
    };
    await Promise.all(Array.from({ length: Math.min(READS_AT_ONCE, unread.length) }, worker));
    return listed.map((n) => this.records.get(n)).filter((r): r is ShelfRecord => !!r);
  }

  /** The backups shown: for each name its newest record, unless a later one says it is gone; newest last, at most 60. */
  private async live(place: HomeBackupPlace, box?: PeerIdString): Promise<HomeBackupEntry[]> {
    const all = await this.allRecords(place);
    const scoped = box ? all.filter((r) => r.box === box) : all.filter((r) => r.box === undefined);
    return liveBackups(scoped).slice(-HOME_BACKUPS_KEPT);
  }

  private async prune(place: HomeBackupPlace, box?: PeerIdString): Promise<void> {
    const all = await this.allRecords(place);
    const scoped = box ? all.filter((r) => r.box === box) : all.filter((r) => r.box === undefined);
    const live = liveBackups(scoped);
    const oldest = this.clock().getTime() - HOME_BACKUPS_MAX_AGE_DAYS * 86_400_000;
    const newest = live.at(-1);
    const gone = live.filter(
      (e, i) => e !== newest && (i < live.length - HOME_BACKUPS_KEPT || Date.parse(e.at) < oldest),
    );
    for (const e of gone)
      await this.write(place, { homeBox: 1, ...(box ? { box } : {}), gone: e.name, at: this.after(e.at) });
  }

  /** Now, or just after `at`: a record that marks a backup gone always comes after the backup's. */
  private after(at: string): string {
    return new Date(Math.max(this.clock().getTime(), Date.parse(at) + 1)).toISOString();
  }
}

/** The backups the records say are kept, oldest first. */
export function liveBackups(records: readonly ShelfRecord[]): HomeBackupEntry[] {
  const latest = new Map<string, ShelfRecord>();
  const sorted = [...records].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const r of sorted) latest.set('gone' in r ? r.gone : r.name, r);
  return [...latest.values()]
    .filter((r): r is Extract<ShelfRecord, { name: string }> => 'name' in r)
    .map((r) => ({ name: r.name, bytes: r.bytes, sha256: r.sha256, at: r.at }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.name.localeCompare(b.name));
}

async function* touching(source: AsyncIterable<Buffer>, touch: () => void): AsyncGenerator<Buffer> {
  for await (const piece of source) {
    touch();
    yield piece;
  }
}

function parseList(text: string | null): string[] {
  let listed: unknown;
  try {
    listed = text ? JSON.parse(text) : [];
  } catch {
    return [];
  }
  if (!Array.isArray(listed)) return [];
  return listed
    .map((e: unknown) => (typeof e === 'string' ? e : (e as { name?: unknown } | null)?.name))
    .filter((n): n is string => typeof n === 'string' && SHA256.test(n));
}

async function textUpTo(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  try {
    const text = await res.text();
    return Buffer.byteLength(text, 'utf8') <= max ? text : null;
  } catch {
    return null;
  }
}
