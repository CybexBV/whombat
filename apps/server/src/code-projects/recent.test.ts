import { describe, expect, it } from 'vitest';
import { lastWorkFrom, QUIET_AFTER_MS, quietOf, workedAt } from './recent';

const NOW = new Date('2026-12-15T12:00:00Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

describe('workedAt', () => {
  it('takes a thread’s last change', () => {
    expect(workedAt({ createdAt: ago(80), updatedAt: ago(3), settledAt: null, settled: false })).toEqual(
      ago(3),
    );
  });

  it('doesn’t count a settle as work: a thread whose last change was its settle counts from when it was made', () => {
    const settle = ago(1);
    expect(workedAt({ createdAt: ago(80), updatedAt: settle, settledAt: settle, settled: true })).toEqual(
      ago(80),
    );
    // Work after the settle counts again.
    expect(workedAt({ createdAt: ago(80), updatedAt: ago(1), settledAt: ago(5), settled: true })).toEqual(
      ago(1),
    );
  });

  it('says nothing without a time', () => {
    expect(workedAt({ createdAt: null, updatedAt: null, settledAt: null, settled: false })).toBeNull();
  });
});

describe('quietOf', () => {
  const old = new Date(NOW.getTime() - QUIET_AFTER_MS - 60_000);

  it('folds a project with no work for two days and nothing at work or waiting', () => {
    expect(quietOf({ busy: false, t3: old, seen: null }, NOW)).toBe(true);
    expect(quietOf({ busy: false, t3: null, seen: null }, NOW)).toBe(true);
  });

  it('keeps a project shown while it is busy or worked on in the last two days', () => {
    expect(quietOf({ busy: true, t3: old, seen: null }, NOW)).toBe(false);
    expect(quietOf({ busy: false, t3: ago(47), seen: null }, NOW)).toBe(false);
    expect(quietOf({ busy: false, t3: old, seen: ago(2) }, NOW)).toBe(false);
  });

  it('never folds a starred project', () => {
    expect(quietOf({ busy: false, favorite: true, t3: old, seen: null }, NOW)).toBe(false);
    expect(quietOf({ busy: false, favorite: true, t3: null, seen: null }, NOW)).toBe(false);
  });

  it('shows a project when T3 Code couldn’t say', () => {
    expect(quietOf({ busy: false, t3: undefined, seen: old }, NOW)).toBe(false);
    expect(quietOf({ busy: false, t3: undefined, seen: null }, NOW)).toBe(false);
  });
});

describe('lastWorkFrom', () => {
  const thread = (updated: number, created: number, settled = false) => ({
    createdAt: ago(created).toISOString(),
    updatedAt: ago(updated).toISOString(),
    settled,
    settledAt: settled ? ago(updated).toISOString() : null,
  });
  /** T3 Code's list of one project, newest change first, five a page. */
  const pages = (threads: object[]) => {
    const asked: number[] = [];
    const page = async ({ limit, cursor = 0 }: { limit: number; cursor?: number }) => {
      asked.push(cursor);
      const next = cursor + limit;
      return { threads: threads.slice(cursor, next), nextCursor: next < threads.length ? next : null };
    };
    return { page, asked };
  };

  it('stops at the first page that holds work, not a settle', async () => {
    const { page, asked } = pages([
      thread(1, 2),
      ...Array.from({ length: 9 }, (_, i) => thread(3 + i, 4 + i)),
    ]);
    expect(await lastWorkFrom(page, NOW)).toEqual(ago(1));
    expect(asked).toEqual([0]);
  });

  it('reads past threads tidied up today to the work before them', async () => {
    const tidied = Array.from({ length: 5 }, (_, i) => thread(1 + i, 200, true));
    const { page, asked } = pages([...tidied, thread(30, 31), thread(40, 41)]);
    expect(await lastWorkFrom(page, NOW)).toEqual(ago(30));
    expect(asked).toEqual([0, 5]);
  });

  it('says when a project has no thread, and nothing for a thread without a time', async () => {
    expect(await lastWorkFrom(pages([]).page, NOW)).toBeNull();
    expect(await lastWorkFrom(pages([{ settled: false }]).page, NOW)).toBeUndefined();
  });
});
