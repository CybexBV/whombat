/**
 * Deleting Hermes sessions (hermes-engine.md HE-40, HE-S113): a deleted thread's and Clear chats' sessions go the Hermes
 * way, `hermes sessions delete <id> --yes` with the home's profile as `HERMES_HOME` (the person's, or the outsiders':
 * one-person.md OP-17), under the profile's lock (no Hermes runs on it meanwhile). The runner takes them at once into
 * `pending/<home>.json` and works through them in the background: while a turn holds the profile they are tried again
 * after it (the sweep, every minute), a restart carries on from the file. The lock is taken for one session at a time and never while a turn of the person waits for it, so a long list
 * delays a turn by one delete at most (hermes-native.md HN-K05). A session Hermes doesn't know is gone; one that keeps
 * failing is given up after `MAX_ATTEMPTS`. Listing a profile's sessions (`sessions.list`, HN-K09) is `sessions-list.ts`.
 *
 * A Whombat without Hermes (Digger alone) can't take Hermes's conversations out of Hermes's store: they wait, spending
 * no tries and never stopping the person's pod for them, until a Hermes runs here again. Meanwhile they, and any given
 * up, are listed in the profile for Digger's search to leave out (`addForgottenHermesSessions`). Digger's own sessions
 * are deleted either way.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { addForgottenHermesSessions } from '@whombat/agent-runtime';
import type { HermesHomeArgs, HermesHomeResult } from '@whombat/core';
import { DIGGER_SESSION_PREFIX, HERMES_HOMES, type HermesHome, isDiggerSessionId } from '@whombat/core';
import { type HermesHomeContext, HermesHomeError } from './context';
import type { AreaHandlers } from './handlers';
import { listSessions } from './sessions-list';

/** Tries of one session's delete before it is given up (a broken store must not be retried forever). */
export const MAX_ATTEMPTS = 20;
/** One `hermes sessions delete` at most. */
const DELETE_TIMEOUT_MS = 60_000;
/** Safe filename segment for Digger session logs and per-dispatch write records. */
const SAFE_FILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

interface Pending {
  id: string;
  attempts: number;
  /** Dispatch ids known to belong to a `digger:` session, so their write records go too. */
  dispatches?: string[];
}

/** Hermes's answer for a session it doesn't have (`hermes_cli/sessions_cmd.py` `_not_found`). */
const NOT_FOUND = /^No session '/m;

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

  /** Changes a home's pending list, one change at a time. */
  private update<T>(
    home: HermesHome,
    change: (list: Pending[]) => { list: Pending[]; value: T },
  ): Promise<T> {
    const next = (this.fileQueue.get(home) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const { list, value } = change(await this.read(home));
        await this.write(home, list);
        return value;
      });
    this.fileQueue.set(home, next);
    return next;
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

  /** Whether this Whombat has a Hermes to delete Hermes's conversations with. */
  private async hermesHere(): Promise<boolean> {
    try {
      await access(this.ctx.bin, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** Lists Hermes conversations for Digger's search to leave out: `ids`, or all of the home's waiting ones. */
  private async leaveOut(home: HermesHome, ids?: readonly string[]): Promise<void> {
    const hermesIds = (ids ?? (await this.pending(home))).filter((id) => !isDiggerSessionId(id));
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
      await addForgottenHermesSessions(dir, hermesIds);
    } catch (err) {
      this.ctx.log(
        'warn',
        `hermes-home · leaving deleted Hermes conversations out: ${(err as Error).message}`,
      );
    }
  }

  private async pass(home: HermesHome): Promise<void> {
    const hermes = await this.hermesHere();
    if (!hermes) await this.leaveOut(home);
    for (;;) {
      const next = (await this.read(home)).find((p) => hermes || isDiggerSessionId(p.id));
      if (!next) return;
      let outcome: 'done' | 'retry';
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
      await this.update(home, (list) => ({
        list:
          outcome === 'done' || next.attempts + 1 >= MAX_ATTEMPTS
            ? list.filter((p) => p.id !== next.id)
            : [...list.filter((p) => p.id !== next.id), { ...next, attempts: next.attempts + 1 }],
        value: null,
      }));
      if (outcome !== 'done' && next.attempts + 1 >= MAX_ATTEMPTS) {
        this.ctx.log('warn', `hermes-home · gave up deleting a session (${next.id})`);
        await this.leaveOut(home, [next.id]);
      }
      if (outcome === 'retry') return;
    }
  }

  /** `done` (deleted or not there), or `retry` (couldn't delete now: busy/timeout/I/O error). */
  private deleteOne(which: HermesHome, home: string, entry: Pending): Promise<'done' | 'retry'> {
    if (isDiggerSessionId(entry.id)) {
      return this.deleteDiggerOne(
        which,
        home,
        entry.id.slice(DIGGER_SESSION_PREFIX.length),
        entry.dispatches ?? [],
      );
    }
    return new Promise((resolve) => {
      execFile(
        this.ctx.bin,
        ['sessions', 'delete', entry.id, '--yes'],
        { env: this.ctx.hermesEnv(home), cwd: home, timeout: DELETE_TIMEOUT_MS, maxBuffer: 256 * 1024 },
        (error, stdout) => {
          if (!error || NOT_FOUND.test(String(stdout))) resolve('done');
          else {
            this.ctx.log(
              'warn',
              `hermes-home · hermes sessions delete: ${String(stdout).trim().slice(0, 300)}`,
            );
            resolve('retry');
          }
        },
      );
    });
  }

  /** Removes a Digger session log and its dispatches' write records, and asks the person pod to drop any warm copy. */
  private async deleteDiggerOne(
    which: HermesHome,
    profileDir: string,
    bareId: string,
    knownDispatches: readonly string[],
  ): Promise<'done' | 'retry'> {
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
