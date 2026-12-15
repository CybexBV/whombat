/**
 * When each code project was last worked on, from T3 Code's newest threads of it (docs/decisions/projects-place.md):
 * All projects folds a project nobody worked on for two days under its quiet projects. Each project's threads are read
 * at most every ten minutes, a few projects at a time, and only as far back as matters; what the views see at work in
 * between keeps the date fresh.
 */
import { inArray } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db } from '../db/client';
import { conversations } from '../db/schema/index';
import type { Services } from '../services';
import { callT3 } from '../things/kinds/business/t3code';
import { dateOf, list, rec } from '../things/words';
import type { CodeProjectRow } from './store';

/** A project with no work for this long, and nothing at work or waiting, folds away on All projects. */
export const QUIET_AFTER_MS = 2 * 86_400_000;
/** Each project's newest threads are read again after this long; after a failed read, sooner. */
const READ_EVERY_MS = 10 * 60_000;
const RETRY_MS = 60_000;
/** Threads asked for in one call, and the most calls for one project. */
const PAGE = 5;
const PAGES_MAX = 4;
/** Projects read at the same time. */
const AT_ONCE = 6;
/** How long All projects waits for never-read projects on a cold start; stale reads refresh in the background. */
const COLD_WAIT_MS = 500;
/** A settle this close to a thread's last change was that change. */
const SETTLE_SAME_MS = 2000;

/** What a project's newest threads said: when it was last worked on, null with no thread, undefined: couldn't tell. */
type Last = Date | null | undefined;

interface Kept {
  at: number;
  last: Last;
  pending: Promise<void> | null;
}

const kept = new WeakMap<Services, Map<string, Kept>>();

function keptOf(services: Services): Map<string, Kept> {
  let all = kept.get(services);
  if (!all) {
    all = new Map();
    kept.set(services, all);
  }
  return all;
}

/** A thread of a list as this reads it. */
interface Times {
  createdAt: Date | null;
  updatedAt: Date | null;
  settledAt: Date | null;
  settled: boolean;
}

/** Whether the thread's last change was its settle. Pure. */
function settleWasLast(t: Times): boolean {
  return (
    t.settled &&
    t.updatedAt !== null &&
    t.settledAt !== null &&
    Math.abs(t.updatedAt.getTime() - t.settledAt.getTime()) <= SETTLE_SAME_MS
  );
}

/**
 * When a listed thread was last worked on: its last change, unless that change was its settle (tidying up, by Dusty or
 * the person, isn't work on the project), then when it was made. Null: T3 Code gave no time. Pure.
 */
export function workedAt(t: Times): Date | null {
  if (settleWasLast(t)) return t.createdAt;
  return t.updatedAt ?? t.createdAt;
}

/**
 * Whether All projects folds a project away: nothing at work or waiting (`busy`), not starred by the person
 * (`favorite`), and no work in the last two days, neither in T3 Code (`t3`) nor anything else the view saw (`seen`).
 * Never when T3 Code couldn't say (`t3` undefined) and nothing else is recent: a project is shown rather than folded on
 * a guess. Pure.
 */
export function quietOf(
  p: { busy: boolean; favorite?: boolean; t3: Last; seen: Date | null },
  now: Date,
): boolean {
  if (p.busy || p.favorite) return false;
  const cutoff = now.getTime() - QUIET_AFTER_MS;
  const recent = (d: Last) => !!d && d.getTime() > cutoff;
  if (recent(p.seen) || recent(p.t3)) return false;
  return p.t3 !== undefined;
}

function timesOf(raw: unknown): Times {
  const t = rec(raw);
  return {
    createdAt: dateOf(t.createdAt),
    updatedAt: dateOf(t.updatedAt),
    settledAt: dateOf(t.settledAt),
    settled: t.settled === true,
  };
}

/**
 * When one project was last worked on, from its newest threads newest change first, a page at a time (`page` asks for
 * the one at `cursor`): reads on only while every thread so far changed last by its settle (the work came before it)
 * and is still recent. Undefined when a thread carries no time.
 */
export async function lastWorkFrom(
  page: (args: { limit: number; cursor?: number }) => Promise<unknown>,
  now: Date,
): Promise<Last> {
  const cutoff = now.getTime() - QUIET_AFTER_MS;
  let last: Date | null = null;
  let cursor: number | null = null;
  for (let read = 0; read < PAGES_MAX; read++) {
    const body = rec(await page({ limit: PAGE, ...(cursor !== null ? { cursor } : {}) }));
    const threads = list(body.threads).map(timesOf);
    for (const t of threads) {
      const at = workedAt(t);
      // A thread without a time says nothing: shown rather than folded on a guess.
      if (!at) return undefined;
      if (!last || at > last) last = at;
    }
    const next = body.nextCursor;
    const oldest = threads.at(-1)?.updatedAt?.getTime() ?? 0;
    if (
      threads.length < PAGE ||
      threads.some((t) => !settleWasLast(t)) ||
      oldest <= cutoff ||
      typeof next !== 'number' ||
      (cursor !== null && next <= cursor)
    )
      break;
    cursor = next;
  }
  return last;
}

/**
 * When each of a connection's projects was last worked on in T3 Code, by code project id: null when it has no thread;
 * left out when T3 Code couldn't say. A project read in the last ten minutes isn't asked again; stale entries refresh
 * in the background without blocking, while never-attempted projects are waited for briefly on a cold start.
 */
export async function lastWorkOf(
  services: Services,
  connection: CatalogConnectionRow,
  rows: readonly CodeProjectRow[],
): Promise<Map<string, Date | null>> {
  const all = keptOf(services);
  const now = services.clock();
  const nowMs = now.getTime();
  const queue: { row: CodeProjectRow; entry: Kept; finish: () => void }[] = [];
  const waitFor: Promise<void>[] = [];
  for (const r of rows) {
    let entry = all.get(r.id);
    if (!entry) {
      entry = { at: 0, last: undefined, pending: null };
      all.set(r.id, entry);
    }
    const cold = entry.at === 0 && entry.last === undefined;
    if (!entry.pending && nowMs - entry.at >= READ_EVERY_MS) {
      let finish!: () => void;
      entry.pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      queue.push({ row: r, entry, finish });
    }
    if (cold && entry.pending) waitFor.push(entry.pending);
  }
  if (queue.length) {
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const { row, entry, finish } = queue[next++] as {
          row: CodeProjectRow;
          entry: Kept;
          finish: () => void;
        };
        const page = (args: { limit: number; cursor?: number }) =>
          callT3(services, connection, 't3_thread_list', {
            projectId: row.t3ProjectId,
            includeSubagents: true,
            ...args,
          });
        try {
          const last = await lastWorkFrom(page, now).catch(() => undefined);
          // What the view saw in between still counts when it is newer; a failed read keeps what was known.
          if (last !== undefined) entry.last = laterOf(last, entry.last);
          entry.at = last === undefined ? Math.max(1, nowMs - READ_EVERY_MS + RETRY_MS) : Math.max(1, nowMs);
        } finally {
          entry.pending = null;
          finish();
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, worker));
  }
  if (waitFor.length) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, COLD_WAIT_MS);
      timer.unref?.();
    });
    try {
      await Promise.race([Promise.all(waitFor), late]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  const out = new Map<string, Date | null>();
  for (const r of rows) {
    const last = all.get(r.id)?.last;
    if (last !== undefined) out.set(r.id, last);
  }
  return out;
}

/** When each project's chat with the assistant last had a message, by code project id. */
export async function chatLastOf(db: Db, rows: readonly CodeProjectRow[]): Promise<Map<string, Date>> {
  const chats = new Map(
    rows.flatMap((r) => (r.chatConversationId ? [[r.chatConversationId, r.id] as const] : [])),
  );
  if (!chats.size) return new Map();
  const found = await db
    .select({ id: conversations.id, at: conversations.lastMessageAt })
    .from(conversations)
    .where(inArray(conversations.id, [...chats.keys()]));
  return new Map(
    found.flatMap((c) => {
      const id = chats.get(c.id);
      return id && c.at ? [[id, new Date(c.at)] as const] : [];
    }),
  );
}

/** Keeps what the view saw of a project's work (a thread at work, Dusty's job), so a read before it doesn't fold it. */
export function noteWork(services: Services, codeProjectId: string, at: Date | null): void {
  const entry = keptOf(services).get(codeProjectId);
  if (at && entry && entry.last !== undefined) entry.last = laterOf(at, entry.last);
}

function laterOf(a: Date | null, b: Last): Date | null {
  if (!b) return a;
  if (!a) return b;
  return a > b ? a : b;
}
