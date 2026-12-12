/**
 * Deleting Hermes sessions (hermes-engine.md HE-40, HE-S113): a deleted thread's and Clear chats' sessions leave the
 * home's Hermes store (the person's, or the outsiders': one-person.md OP-17) the way Hermes 1.0.2's `hermes sessions
 * delete <id> --yes` took them, done by the runner itself with Node's own SQLite (`sessions-legacy-delete.ts`), under
 * the profile's lock (no turn runs on it meanwhile). The runner takes them at once into `pending/<home>.json` and works
 * through them in the background: while a turn holds the profile they are tried again after it (the sweep, every
 * minute), a restart carries on from the file. The lock is taken for one session at a time and never while a turn of
 * the person waits for it, so a long list delays a turn by one delete at most (hermes-native.md HN-K05). A session the
 * store doesn't have is gone; one that keeps failing is given up after `MAX_ATTEMPTS`, and one in a store this code
 * doesn't know (a newer Hermes's) at once. Listing a profile's sessions (`sessions.list`, HN-K09) is `sessions-list.ts`.
 *
 * What is given up stays listed in the profile for Digger's search to leave out (`addForgottenHermesSessions`), and so
 * do the conversations an earlier Whombat could only hide (no Hermes to delete them with): when that list changes (an
 * update to this release, a restore) the ones still in the store are queued again and deleted for good. Digger's own
 * sessions are deleted the same way, from its files.
 */
import { constants } from 'node:fs';
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { addForgottenHermesSessions } from '@whombat/agent-runtime';
import type { HermesHomeArgs, HermesHomeResult } from '@whombat/core';
import {
  DIGGER_SESSION_PREFIX,
  FORGOTTEN_HERMES_SESSIONS_BYTES_MAX,
  FORGOTTEN_HERMES_SESSIONS_FILE,
  ForgottenHermesSessions,
  HERMES_HOMES,
  type HermesHome,
  isDiggerSessionId,
} from '@whombat/core';
import { type HermesHomeContext, HermesHomeError } from './context';
import type { AreaHandlers } from './handlers';
import { presentLegacySessions } from './sessions-legacy';
import { deleteLegacySession } from './sessions-legacy-delete';
import { listSessions } from './sessions-list';

/** Tries of one session's delete before it is given up (a broken store must not be retried forever). */
export const MAX_ATTEMPTS = 20;
/**
 * Bumped when a release can delete stores an earlier one couldn't: the conversations only hidden so far are looked at
 * again once.
 */
const LEGACY_CLEANUP_VERSION = 1;
/** Safe filename segment for Digger session logs and per-dispatch write records. */
const SAFE_FILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

interface Pending {
  id: string;
  attempts: number;
  /** Dispatch ids known to belong to a `digger:` session, so their write records go too. */
  dispatches?: string[];
}

/** The homes, as their pending lists are named in `pending/`. */
const HOMES: readonly HermesHome[] = HERMES_HOMES;

function mergeDispatches(
  existing: readonly string[] | undefined,
  extra: readonly string[] | undefined,
): string[] | undefined {
  if (!extra?.length) return existing?.length ? [...existing] : undefined;
  const merged = [...new Set([...(existing ?? []), ...extra])];
  return merged.length > 0 ? merged : undefined;
}

/** Reads dispatch ids referenced in a Digger session's jsonl log (if present). */
async function dispatchesInSessionLog(sessionPath: string): Promise<string[]> {
  let raw: string;
  try {
    raw = await readFile(sessionPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const found = new Set<string>();
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as { dispatchId?: unknown; dispatch_id?: unknown };
      const id = typeof obj.dispatchId === 'string' ? obj.dispatchId : obj.dispatch_id;
      if (typeof id === 'string' && SAFE_FILE_ID.test(id)) found.add(id);
    } catch {
      // Ignore a partial trailing line left by a crash while still deleting the file.
    }
  }
  return [...found];
}

/** Finds any per-dispatch write records whose entries reference this Digger session id. */
async function writesReferencingSession(
  writesDir: string,
  bareId: string,
  alreadyKnown: ReadonlySet<string>,
): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(writesDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const fullId = `${DIGGER_SESSION_PREFIX}${bareId}`;
  const found: string[] = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const dispatchId = name.slice(0, -'.jsonl'.length);
    if (!SAFE_FILE_ID.test(dispatchId) || alreadyKnown.has(dispatchId)) continue;
    let raw: string;
    try {
      raw = await readFile(join(writesDir, name), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed) as { sessionId?: unknown; session_id?: unknown };
        const sid = typeof obj.sessionId === 'string' ? obj.sessionId : obj.session_id;
        if (sid === bareId || sid === fullId) {
          found.push(dispatchId);
          break;
        }
      } catch {
        // Ignore a torn line.
      }
    }
  }
  return found;
}

type Outcome = 'done' | 'retry' | 'unsupported';

/** The forgotten list as it is on disk now (`null` without one): a change means a look at it again. */
async function forgottenSignature(profileDir: string): Promise<string | null> {
  const st = await lstat(join(profileDir, FORGOTTEN_HERMES_SESSIONS_FILE)).catch(() => null);
  return st ? `${LEGACY_CLEANUP_VERSION}:${st.ino}:${st.size}:${st.mtimeMs}` : null;
}

/** The ids on the profile's forgotten list (no link followed), `null` when it is there but can't be trusted. */
async function readForgotten(profileDir: string): Promise<string[] | null> {
  let fh: FileHandle;
  try {
    fh = await open(
      join(profileDir, FORGOTTEN_HERMES_SESSIONS_FILE),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > FORGOTTEN_HERMES_SESSIONS_BYTES_MAX) return null;
    const parsed = ForgottenHermesSessions.safeParse(JSON.parse(await fh.readFile('utf8')));
    return parsed.success ? parsed.data.ids : null;
  } catch {
    return null;
  } finally {
    await fh.close().catch(() => {});
  }
}

export class SessionDeleter {
  /** The pass working through a home's list now, if one is. */
  private readonly draining = new Map<HermesHome, Promise<void>>();
  /** Serializes a pending file's read-modify-write. */
  private readonly fileQueue = new Map<HermesHome, Promise<unknown>>();

  constructor(private readonly ctx: HermesHomeContext) {}

  private file(home: HermesHome): string {
    return join(this.ctx.dir('pending'), `${home}.json`);
  }

  private async read(home: HermesHome): Promise<Pending[]> {
    try {
      const list = JSON.parse(await readFile(this.file(home), 'utf8')) as unknown;
      if (!Array.isArray(list)) return [];
      const out: Pending[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const p = item as { id?: unknown; attempts?: unknown; dispatches?: unknown };
        if (typeof p.id !== 'string' || typeof p.attempts !== 'number') continue;
        const dispatches = Array.isArray(p.dispatches)
          ? p.dispatches.filter((d): d is string => typeof d === 'string' && SAFE_FILE_ID.test(d))
          : undefined;
        out.push({
          id: p.id,
          attempts: p.attempts,
          ...(dispatches?.length ? { dispatches } : {}),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private async write(home: HermesHome, list: Pending[]): Promise<void> {
    const path = this.file(home);
    if (list.length === 0) {
      await rm(path, { force: true });
      return;
    }
    await mkdir(this.ctx.dir('pending'), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(list), { mode: 0o600 });
    await rename(tmp, path);
  }

  private serialize<T>(home: HermesHome, fn: () => Promise<T>): Promise<T> {
    const next = (this.fileQueue.get(home) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.fileQueue.set(home, next);
    return next;
  }

  /** Changes a home's pending list, one change at a time. */
  private update<T>(
    home: HermesHome,
    change: (list: Pending[]) => { list: Pending[]; value: T },
  ): Promise<T> {
    return this.serialize(home, async () => {
      const { list, value } = change(await this.read(home));
      await this.write(home, list);
      return value;
    });
  }

  /** Takes sessions for deletion; how many are new. The work starts at once. */
  async queue(
    home: HermesHome,
    ids: readonly string[],
    dispatches?: Readonly<Record<string, readonly string[]>>,
  ): Promise<number> {
    const unique = [...new Set(ids)];
    // Capture dispatch ids from any on-disk Digger session log before `forgetSession` removes the file, so the
    // queued delete pass never loses track of per-dispatch write journals.
    const logDispatches = new Map<string, string[]>();
    const sessionsDir = join(this.ctx.profileDir(home), 'digger', 'sessions');
    for (const id of unique) {
      if (!isDiggerSessionId(id)) continue;
      const bare = id.slice(DIGGER_SESSION_PREFIX.length);
      if (!SAFE_FILE_ID.test(bare)) continue;
      try {
        const fromLog = await dispatchesInSessionLog(join(sessionsDir, `${bare}.jsonl`));
        if (fromLog.length > 0) logDispatches.set(id, fromLog);
      } catch {
        // Best-effort snapshot; `deleteDiggerOne` still reads the log under lock if it remains on disk.
      }
    }
    const added = await this.update(home, (list) => {
      const byId = new Map(list.map((p) => [p.id, p]));
      let fresh = 0;
      for (const id of unique) {
        const extra = mergeDispatches(dispatches?.[id], logDispatches.get(id));
        const existing = byId.get(id);
        if (existing) {
          const merged = mergeDispatches(existing.dispatches, extra);
          byId.set(id, merged ? { ...existing, dispatches: merged } : existing);
        } else {
          const merged = mergeDispatches(undefined, extra);
          byId.set(id, { id, attempts: 0, ...(merged ? { dispatches: merged } : {}) });
          fresh++;
        }
      }
      return { list: [...byId.values()], value: fresh };
    });
    await this.serialize(home, () => this.leaveOut(home, unique));
    // Tell a running person-pod Digger engine to drop any warm in-memory copy straight away; outsider turns run
    // ephemerally outside the pod, so an outsider delete never touches the person's pod.
    if (home === 'person' && this.ctx.digger) {
      for (const id of unique) {
        if (!isDiggerSessionId(id)) continue;
        const bare = id.slice(DIGGER_SESSION_PREFIX.length);
        if (!SAFE_FILE_ID.test(bare)) continue;
        try {
          await this.ctx.digger.forgetSession(bare);
        } catch (err) {
          this.ctx.log('warn', `hermes-home · digger forgetSession(${bare}): ${(err as Error).message}`);
        }
      }
    }
    void this.drain(home);
    return added;
  }

  async pending(home: HermesHome): Promise<string[]> {
    return (await this.read(home)).map((p) => p.id);
  }

  /** Works through a home's list (the pass running now, if one is). */
  drain(home: HermesHome): Promise<void> {
    const running = this.draining.get(home);
    if (running) return running;
    const pass = this.pass(home).finally(() => this.draining.delete(home));
    this.draining.set(home, pass);
    return pass;
  }

  /** The marker of the forgotten list `pending/` saw last (`forgottenSignature`). */
  private marker(home: HermesHome): string {
    return join(this.ctx.dir('pending'), `${home}.forgotten`);
  }

  private async writeMarker(home: HermesHome, signature: string): Promise<void> {
    await mkdir(this.ctx.dir('pending'), { recursive: true, mode: 0o700 });
    const path = this.marker(home);
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, signature, { mode: 0o600 });
    await rename(tmp, path);
  }

  /** Lists Hermes conversations for Digger's search to leave out while deletion waits or if it fails. */
  private async leaveOut(home: HermesHome, ids: readonly string[]): Promise<void> {
    const hermesIds = ids.filter((id) => !isDiggerSessionId(id));
    if (hermesIds.length === 0) return;
    const dir = this.ctx.profileDir(home);
    // A home never made has no Hermes store to leave anything out of.
    if (
      !(await stat(dir).then(
        (s) => s.isDirectory(),
        () => false,
      ))
    )
      return;
    try {
      const before = await forgottenSignature(dir);
      const seen = await readFile(this.marker(home), 'utf8').catch(() => null);
      await addForgottenHermesSessions(dir, hermesIds);
      // Our own addition isn't news: what was given up isn't queued again until the list changes otherwise.
      if (seen === before) await this.writeMarker(home, (await forgottenSignature(dir)) ?? '');
    } catch (err) {
      this.ctx.log(
        'warn',
        `hermes-home · leaving deleted Hermes conversations out: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Queues the conversations the profile's forgotten list names that are still in Hermes's store: deleted by the person
   * but only hidden so far (an earlier Whombat without Hermes, a delete given up, a home restored from a backup). Once
   * per change of the list.
   */
  private async adoptForgotten(home: HermesHome): Promise<void> {
    const dir = this.ctx.profileDir(home);
    const signature = await forgottenSignature(dir);
    if (signature === null) return;
    if ((await readFile(this.marker(home), 'utf8').catch(() => null)) === signature) return;
    const ids = await readForgotten(dir);
    if (ids === null) {
      this.ctx.log('warn', 'hermes-home · the list of deleted Hermes conversations can’t be read');
      return;
    }
    const found = await presentLegacySessions(dir, ids);
    if (found.kind === 'busy') return;
    if (found.kind === 'unsupported')
      this.ctx.log(
        'warn',
        `hermes-home · Hermes’s ${home} session store can’t be changed here: ${found.why}`,
      );
    if (found.kind === 'ok' && found.present.length > 0) {
      const added = await this.update(home, (list) => {
        const known = new Set(list.map((p) => p.id));
        const fresh = found.present.filter((id) => !known.has(id)).map((id) => ({ id, attempts: 0 }));
        return { list: [...list, ...fresh], value: fresh.length };
      });
      if (added > 0)
        this.ctx.log('info', `hermes-home · ${added} hidden Hermes conversations queued for deletion`);
    }
    await this.serialize(home, () => this.writeMarker(home, signature));
  }

  private async pass(home: HermesHome): Promise<void> {
    try {
      // Include deletes that were queued by an older release.
      await this.serialize(home, async () => this.leaveOut(home, await this.pending(home)));
      await this.adoptForgotten(home);
    } catch (err) {
      this.ctx.log('warn', `hermes-home · looking at hidden Hermes conversations: ${(err as Error).message}`);
    }
    for (;;) {
      const next = (await this.read(home))[0];
      if (!next) return;
      let outcome: Outcome;
      try {
        // One session per hold of the lock, never waiting for a turn nor taking it while one waits: the sweep comes
        // back after the turn.
        outcome = await this.ctx.withProfile((dir) => this.deleteOne(home, dir, next), {
          waitMs: 0,
          polite: true,
          holder: 'hermes-home:sessions',
          home,
        });
      } catch (err) {
        if (!(err instanceof HermesHomeError && err.code === 'busy'))
          this.ctx.log('warn', `hermes-home · deleting ${home} sessions: ${(err as Error).message}`);
        return;
      }
      const givenUp = outcome === 'unsupported' || (outcome === 'retry' && next.attempts + 1 >= MAX_ATTEMPTS);
      await this.update(home, (list) => ({
        list:
          outcome === 'done' || givenUp
            ? list.filter((p) => p.id !== next.id)
            : [...list.filter((p) => p.id !== next.id), { ...next, attempts: next.attempts + 1 }],
        value: null,
      }));
      if (givenUp) {
        this.ctx.log('warn', `hermes-home · gave up deleting a session (${next.id})`);
      }
      if (outcome === 'retry') return;
    }
  }

  /**
   * `done` (deleted or not there), `retry` (couldn't delete now: a busy store, an I/O error), or `unsupported` (a store
   * this code doesn't know: trying again won't help).
   */
  private async deleteOne(which: HermesHome, home: string, entry: Pending): Promise<Outcome> {
    if (isDiggerSessionId(entry.id)) {
      return this.deleteDiggerOne(
        which,
        home,
        entry.id.slice(DIGGER_SESSION_PREFIX.length),
        entry.dispatches ?? [],
      );
    }
    try {
      const outcome = await deleteLegacySession(home, entry.id, { log: this.ctx.log });
      if (outcome.kind === 'deleted' || outcome.kind === 'gone') return 'done';
      if (outcome.kind === 'busy') return 'retry';
      this.ctx.log(
        'warn',
        `hermes-home · Hermes’s ${which} session store can’t be changed here: ${outcome.why}`,
      );
      return 'unsupported';
    } catch (err) {
      this.ctx.log('warn', `hermes-home · deleting a Hermes session: ${(err as Error).message}`);
      return 'retry';
    }
  }

  /** Removes a Digger session log and its dispatches' write records, and asks the person pod to drop any warm copy. */
  private async deleteDiggerOne(
    which: HermesHome,
    profileDir: string,
    bareId: string,
    knownDispatches: readonly string[],
  ): Promise<Outcome> {
    if (!SAFE_FILE_ID.test(bareId)) {
      this.ctx.log('warn', `hermes-home · ignoring unsafe digger session id (${bareId})`);
      return 'done';
    }
    try {
      if (which === 'person') {
        await this.ctx.digger?.forgetSession(bareId);
      }
      const diggerDir = join(profileDir, 'digger');
      const sessionPath = join(diggerDir, 'sessions', `${bareId}.jsonl`);
      const writesDir = join(diggerDir, 'writes');
      const dispatchIds = new Set<string>();
      for (const id of knownDispatches) if (SAFE_FILE_ID.test(id)) dispatchIds.add(id);
      for (const id of await dispatchesInSessionLog(sessionPath)) dispatchIds.add(id);
      for (const id of await writesReferencingSession(writesDir, bareId, dispatchIds)) dispatchIds.add(id);
      await rm(sessionPath, { force: true });
      for (const dispatchId of dispatchIds) {
        await rm(join(writesDir, `${dispatchId}.jsonl`), { force: true });
      }
      return 'done';
    } catch (err) {
      this.ctx.log('warn', `hermes-home · digger session delete (${bareId}): ${(err as Error).message}`);
      return 'retry';
    }
  }

  /** The sessions still to delete, tried once more (the worker's minute sweep). */
  async sweep(): Promise<void> {
    for (const home of HOMES) await this.drain(home);
  }

  /** Waits for the passes running now (tests, shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.draining.values()]);
  }
}

const deleters = new WeakMap<HermesHomeContext, SessionDeleter>();

/** The context's deleter (one per service). */
export function sessionDeleter(ctx: HermesHomeContext): SessionDeleter {
  let d = deleters.get(ctx);
  if (!d) {
    d = new SessionDeleter(ctx);
    deleters.set(ctx, d);
  }
  return d;
}

async function del(
  ctx: HermesHomeContext,
  p: HermesHomeArgs<'sessions.delete'>,
): Promise<HermesHomeResult<'sessions.delete'>> {
  return { queued: await sessionDeleter(ctx).queue(p.home, p.sessions, p.dispatches) };
}

async function pending(
  ctx: HermesHomeContext,
  p: HermesHomeArgs<'sessions.pending'>,
): Promise<HermesHomeResult<'sessions.pending'>> {
  return { sessions: await sessionDeleter(ctx).pending(p.home) };
}

async function list(
  ctx: HermesHomeContext,
  p: HermesHomeArgs<'sessions.list'>,
): Promise<HermesHomeResult<'sessions.list'>> {
  return listSessions(ctx, p.home);
}

export const sessionHandlers: AreaHandlers<'sessions.delete' | 'sessions.pending' | 'sessions.list'> = {
  'sessions.delete': del,
  'sessions.pending': pending,
  'sessions.list': list,
};
