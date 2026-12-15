/**
 * T3 Code's thread lists, read a page at a time. Each thread in a `t3_thread_list` answer carries its ids, its run and
 * the helpers it waits for: about a kilobyte, a lead with many helpers several. A connection's answer holds at most
 * 64 KiB (`CONNECTION_OUTPUT_MAX`) and one cut short can't be read at all, so a list of 60 or 100 threads in one call
 * fails as soon as T3 Code is busy. Twenty threads a page stay well under it.
 */
import { T3_THREAD_ID_MAX } from '@whombat/core';
import { list, rec } from '../things/words';

/** A T3 Code project id's longest length, as the code project contracts take it. */
const T3_PROJECT_ID_MAX = 200;

/** Whether a listed thread's ids fit the contracts: an id is never cut (a cut one names no thread), only left out. */
export const t3IdsFit = (threadId: string, projectId: string) =>
  threadId.length <= T3_THREAD_ID_MAX && projectId.length <= T3_PROJECT_ID_MAX;

/** Threads asked for in one call. */
export const T3_LIST_PAGE = 20;

export interface ListPagesOptions {
  /** A page that fails ends the read with the pages before it (none: null), instead of failing it. */
  partial?: boolean;
  /** Asked after each page: false stops before the next (a list read only as far as it can matter). */
  more?: (page: unknown) => boolean;
}

/**
 * Up to `total` threads of one list, page after page by T3 Code's `nextCursor`, as one answer of the same shape
 * (`{ threads }`), so whatever reads a `t3_thread_list` answer reads it. `call` makes one `t3_thread_list` call with the
 * arguments it is given; `args` are the list's own (without `limit` and `cursor`).
 */
export async function listPages(
  call: (args: Record<string, unknown>) => Promise<unknown>,
  args: Record<string, unknown>,
  total: number,
  opts: ListPagesOptions & { partial: true },
): Promise<{ threads: unknown[] } | null>;
export async function listPages(
  call: (args: Record<string, unknown>) => Promise<unknown>,
  args: Record<string, unknown>,
  total: number,
  opts?: ListPagesOptions,
): Promise<{ threads: unknown[] }>;
export async function listPages(
  call: (args: Record<string, unknown>) => Promise<unknown>,
  args: Record<string, unknown>,
  total: number,
  opts: ListPagesOptions = {},
): Promise<{ threads: unknown[] } | null> {
  const threads: unknown[] = [];
  let pages = 0;
  let cursor: number | null = null;
  while (threads.length < total) {
    const limit = Math.min(T3_LIST_PAGE, total - threads.length);
    let page: unknown;
    try {
      page = await call({ ...args, limit, ...(cursor !== null ? { cursor } : {}) });
    } catch (err) {
      if (opts.partial) break;
      throw err;
    }
    pages++;
    const got = list(rec(page).threads);
    threads.push(...got.slice(0, limit));
    const next = rec(page).nextCursor;
    if (
      !got.length ||
      typeof next !== 'number' ||
      !Number.isFinite(next) ||
      (cursor !== null && next <= cursor)
    )
      break;
    if (opts.more && !opts.more(page)) break;
    cursor = next;
  }
  return pages ? { threads } : null;
}
