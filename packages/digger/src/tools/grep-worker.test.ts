import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  GrepDeadline,
  GrepWorkerPool,
  LineMatcher,
  LineMatchStopped,
  MAX_GREP_POOL_SIZE,
} from './grep-worker';

const execFileAsync = promisify(execFile);

async function bundleGrepWorker(outFile: string): Promise<void> {
  const req = createRequire(import.meta.url);
  const esbuild = createRequire(req.resolve('tsx'))('esbuild') as {
    build(options: Record<string, unknown>): Promise<unknown>;
  };
  await esbuild.build({
    entryPoints: [resolve(import.meta.dirname, 'grep-worker.ts')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    logLevel: 'error',
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const until = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= until) throw new Error(`condition not met within ${timeoutMs}ms`);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

describe('Grep’s line matcher', () => {
  it('agrees with Grep’s own line splitting on awkward line endings and stops at the number asked for', async () => {
    // How `Grep` splits a file for its output (`splitLines` in files.ts).
    const grepLines = (content: string): string[] => {
      if (content.length === 0) return [];
      const normalized = content.replace(/\r\n/g, '\n');
      const lines = normalized.split('\n');
      if (normalized.endsWith('\n')) lines.pop();
      return lines;
    };
    const texts = [
      '\n',
      '\n\n',
      'a',
      'a\n',
      'a\r\nb',
      '\r\r\n',
      'a\r',
      'a\rb\r\n\r\n',
      'b\n\nb\r\n',
      ' \r\n\n',
    ];
    for (const source of ['', '^$', '\\r', 'b']) {
      const matcher = new LineMatcher({
        source,
        flags: '',
        deadlineMs: 10_000,
        signal: new AbortController().signal,
      });
      try {
        const pattern = new RegExp(source);
        for (const text of texts) {
          const expected = grepLines(text).flatMap((line, i) => (pattern.test(line) ? [i] : []));
          expect(await matcher.matchingLines(text, 1000), JSON.stringify({ source, text })).toEqual(expected);
        }
        if (source === 'b') expect(await matcher.matchingLines('b\nb\nb', 2)).toEqual([0, 1]);
      } finally {
        matcher.close();
      }
    }
  });

  it('ends a match that would never finish as soon as Stop comes', async () => {
    const stop = new AbortController();
    const matcher = new LineMatcher({
      source: '(a+)+$',
      flags: '',
      deadlineMs: 600_000,
      signal: stop.signal,
    });
    // A quick match first, so the worker is up when the endless one is handed over.
    expect(await matcher.matchingLines('aaa', 1)).toEqual([0]);

    const endless = matcher.matchingLines(`${'a'.repeat(60)}b`, 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    stop.abort();

    await expect(endless).rejects.toMatchObject({ reason: 'cancelled' });
    await expect(matcher.matchingLines('aaa', 1)).rejects.toBeInstanceOf(LineMatchStopped);
    matcher.close();
  });
});

describe('GrepDeadline', () => {
  it('charges only active matching intervals, ignores idle gaps, and counts overlapping jobs once', () => {
    const deadline = new GrepDeadline(100);
    expect(deadline.active).toBe(false);
    expect(deadline.remainingMs(0)).toBe(100);
    // Leaving while inactive is a safe no-op.
    expect(deadline.leave(50)).toBe(100);

    // Overlapping intervals [10, 70] and [30, 90] cover 80 ms total, not 60 + 60 = 120 ms.
    expect(deadline.enter(10)).toBe(100);
    expect(deadline.active).toBe(true);
    expect(deadline.enter(30)).toBe(80);
    expect(deadline.leave(70)).toBe(40);
    expect(deadline.active).toBe(true);
    expect(deadline.leave(90)).toBe(20);
    expect(deadline.active).toBe(false);

    // A 10-second idle gap (folder walk / file reads) does not consume any matching budget.
    expect(deadline.remainingMs(10_090)).toBe(20);

    // A later 20 ms matching interval exhausts the remaining budget cleanly.
    expect(deadline.enter(10_090)).toBe(20);
    expect(deadline.remainingMs(10_105)).toBe(5);
    expect(deadline.leave(10_115)).toBe(0);
    expect(deadline.active).toBe(false);
    expect(deadline.remainingMs(20_000)).toBe(0);

    // `expire()` zeroes remaining budget immediately (covering early timer jitter) while keeping `active` accurate.
    const jittered = new GrepDeadline(50);
    jittered.enter(0);
    jittered.enter(10);
    jittered.expire();
    expect(jittered.remainingMs(49)).toBe(0);
    expect(jittered.active).toBe(true);
    expect(jittered.leave(49)).toBe(0);
    expect(jittered.active).toBe(true);
    expect(jittered.leave(50)).toBe(0);
    expect(jittered.active).toBe(false);
    expect(jittered.remainingMs(100)).toBe(0);
  });
});

describe('GrepWorkerPool', () => {
  it('spawns lazily up to the configured cap, excludes cold boot from short deadlines, and evicts idle workers', async () => {
    const clamped = new GrepWorkerPool({ size: 99 });
    expect(clamped.size).toBe(MAX_GREP_POOL_SIZE);
    await clamped.close();

    const pool = new GrepWorkerPool({ size: 3, idleMs: 50 });
    try {
      expect(pool.activeWorkerCount).toBe(0);

      // Cold search with a tight deadline still succeeds because boot time is not counted as matching time.
      const single = await pool.matchLines({
        source: 'needle',
        flags: '',
        text: 'one\nneedle\nthree\n',
        max: 10,
        deadline: new GrepDeadline(25),
        signal: new AbortController().signal,
      });
      expect(single).toEqual([1]);
      expect(pool.activeWorkerCount).toBe(1);

      // Warm burst fans out without ever exceeding pool.size.
      const burst = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          pool.matchLines({
            source: `hit_${i}`,
            flags: '',
            text: `a\nhit_${i}\n`,
            max: 5,
            deadline: new GrepDeadline(5_000),
            signal: new AbortController().signal,
          }),
        ),
      );
      expect(burst).toEqual(Array.from({ length: 12 }, () => [1]));
      expect(pool.activeWorkerCount).toBeLessThanOrEqual(3);

      // Long patterns (> 16 KiB) still match accurately without being cached.
      const longToken = `prefix_${'x'.repeat(20_000)}_end`;
      expect(
        await pool.matchLines({
          source: longToken,
          flags: '',
          text: `no\n${longToken}\n`,
          max: 2,
          deadline: new GrepDeadline(5_000),
          signal: new AbortController().signal,
        }),
      ).toEqual([1]);

      await waitUntil(() => pool.activeWorkerCount === 0);
    } finally {
      await pool.close();
      await pool.close();
    }
  });

  it('handles invalid patterns without poisoning the worker and enforces queue limits', async () => {
    const pool = new GrepWorkerPool({ size: 1, maxQueueSize: 1, idleMs: 0 });
    const stopA = new AbortController();
    const stopB = new AbortController();
    try {
      await expect(
        pool.matchLines({
          source: '[unclosed',
          flags: '',
          text: 'hello\n',
          max: 5,
          deadline: new GrepDeadline(5_000),
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ reason: 'failed' });

      expect(
        await pool.matchLines({
          source: 'hello',
          flags: '',
          text: 'hello\n',
          max: 5,
          deadline: new GrepDeadline(5_000),
          signal: new AbortController().signal,
        }),
      ).toEqual([0]);

      const running = pool.matchLines({
        source: '(a+)+$',
        flags: '',
        text: `${'a'.repeat(50)}!`,
        max: 1,
        deadline: new GrepDeadline(30_000),
        signal: stopA.signal,
      });
      const queued = pool.matchLines({
        source: 'x',
        flags: '',
        text: 'x',
        max: 1,
        deadline: new GrepDeadline(30_000),
        signal: stopB.signal,
      });
      expect(pool.queuedCount).toBe(1);
      await expect(
        pool.matchLines({
          source: 'y',
          flags: '',
          text: 'y',
          max: 1,
          deadline: new GrepDeadline(30_000),
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ reason: 'failed' });

      // Cancelling the queued job drops it immediately without touching the running worker.
      stopB.abort();
      await expect(queued).rejects.toMatchObject({ reason: 'cancelled' });
      expect(pool.queuedCount).toBe(0);
      expect(pool.busyWorkerCount).toBe(1);

      // Retiring while busy terminates the worker once its job stops.
      pool.discardIdle();
      stopA.abort();
      await expect(running).rejects.toMatchObject({ reason: 'cancelled' });
      expect(pool.activeWorkerCount).toBe(0);
    } finally {
      await pool.close();
    }
  });

  it('closes cleanly while jobs are in flight and queued, and supports discardIdle', async () => {
    const pool = new GrepWorkerPool({ size: 2, idleMs: 0 });
    await pool.warmup();
    expect(pool.activeWorkerCount).toBe(2);
    pool.discardIdle();
    expect(pool.activeWorkerCount).toBe(0);

    await pool.warmup();
    const pending = pool
      .matchLines({
        source: '(a+)+$',
        flags: '',
        text: `${'a'.repeat(50)}!`,
        max: 1,
        deadline: new GrepDeadline(30_000),
        signal: new AbortController().signal,
      })
      .then(
        () => null,
        (err: unknown) => err,
      );
    const queued = pool
      .matchLines({
        source: '(a+)+$',
        flags: '',
        text: `${'a'.repeat(50)}!`,
        max: 1,
        deadline: new GrepDeadline(30_000),
        signal: new AbortController().signal,
      })
      .then(
        () => null,
        (err: unknown) => err,
      );
    const overflow = pool
      .matchLines({
        source: 'ok',
        flags: '',
        text: 'ok',
        max: 1,
        deadline: new GrepDeadline(30_000),
        signal: new AbortController().signal,
      })
      .then(
        () => null,
        (err: unknown) => err,
      );
    await pool.close();
    expect(await pending).toMatchObject({ reason: 'cancelled' });
    expect(await queued).toMatchObject({ reason: 'cancelled' });
    expect(await overflow).toMatchObject({ reason: 'cancelled' });
    expect(pool.activeWorkerCount).toBe(0);
    await expect(
      pool.matchLines({
        source: 'ok',
        flags: '',
        text: 'ok',
        max: 1,
        deadline: new GrepDeadline(5_000),
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ reason: 'cancelled' });
  });

  it('keeps warmup/close ref’d during top-level await while letting idle workers exit in plain Node', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'grep-pool-ref-'));
    const bundle = join(dir, 'grep-worker.mjs');
    try {
      await bundleGrepWorker(bundle);
      const url = JSON.stringify(pathToFileURL(bundle).href);
      const runSnippet = async (body: string) =>
        execFileAsync(process.execPath, ['--input-type=module', '-e', body], { timeout: 10_000 });

      const r1 = await runSnippet(
        `import { GrepWorkerPool } from ${url};
         const p = new GrepWorkerPool({ size: 2 });
         await p.warmup();
         await p.close();
         console.log('ok1');`,
      );
      expect(r1.stdout.trim()).toBe('ok1');

      // Leaving a warmed pool unclosed must not keep the Node process alive (workers and timers are unref'd).
      const r2 = await runSnippet(
        `import { GrepWorkerPool, GrepDeadline } from ${url};
         const p = new GrepWorkerPool({ size: 2, idleMs: 60_000 });
         await p.warmup();
         const hits = await p.matchLines({
           source: 'hi', flags: '', text: 'no\\nhi\\n', max: 5,
           deadline: new GrepDeadline(5000), signal: new AbortController().signal,
         });
         console.log('ok2:' + hits.join(','));`,
      );
      expect(r2.stdout.trim()).toBe('ok2:1');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('does not drain a shared deadline while idle between calls, but still cuts off cumulative or parallel matching', async () => {
    const pool = new GrepWorkerPool({ size: 2, idleMs: 0 });
    try {
      await pool.warmup();
      const deadline = new GrepDeadline(60);

      expect(
        await pool.matchLines({
          source: 'hit',
          flags: '',
          text: 'hit\n',
          max: 5,
          deadline,
          signal: new AbortController().signal,
        }),
      ).toEqual([0]);
      expect(deadline.active).toBe(false);

      // Idle longer than the entire 60 ms budget between batches.
      await new Promise<void>((resolve) => setTimeout(resolve, 90));
      expect(deadline.remainingMs()).toBeGreaterThan(20);

      expect(
        await pool.matchLines({
          source: 'hit',
          flags: '',
          text: 'no\nhit\n',
          max: 5,
          deadline,
          signal: new AbortController().signal,
        }),
      ).toEqual([1]);
      expect(deadline.active).toBe(false);

      // Parallel backtracking jobs sharing one deadline both stop when the active budget expires.
      const shared = new GrepDeadline(80);
      const capture = <T>(p: Promise<T>) =>
        p.then(
          () => null,
          (err: unknown) => err,
        );
      const t0 = performance.now();
      const [e1, e2] = await Promise.all([
        capture(
          pool.matchLines({
            source: '(a+)+$',
            flags: '',
            text: `${'a'.repeat(50)}!`,
            max: 1,
            deadline: shared,
            signal: new AbortController().signal,
          }),
        ),
        capture(
          pool.matchLines({
            source: '(a+)+$',
            flags: '',
            text: `${'a'.repeat(50)}!`,
            max: 1,
            deadline: shared,
            signal: new AbortController().signal,
          }),
        ),
      ]);
      const elapsed = performance.now() - t0;
      expect(e1).toMatchObject({ reason: 'deadline' });
      expect(e2).toMatchObject({ reason: 'deadline' });
      expect(elapsed).toBeGreaterThanOrEqual(65);
      expect(elapsed).toBeLessThan(1500);
      expect(shared.active).toBe(false);
    } finally {
      await pool.close();
    }
  });

  it('does not charge queue wait behind another search and immediately evicts expired queued siblings', async () => {
    const capture = <T>(p: Promise<T>): Promise<unknown> =>
      p.then(
        () => null,
        (err: unknown) => err,
      );

    // Case 1: search B waits behind search A longer than B's own entire budget, yet still gets its full budget.
    const pool = new GrepWorkerPool({ size: 1, idleMs: 0 });
    try {
      await pool.warmup();
      const deadlineA = new GrepDeadline(300);
      const deadlineB = new GrepDeadline(100);
      const t0 = performance.now();
      const jobA = capture(
        pool.matchLines({
          source: '(a+)+$',
          flags: '',
          text: `${'a'.repeat(50)}!`,
          max: 1,
          deadline: deadlineA,
          signal: new AbortController().signal,
        }),
      );
      const jobB = pool.matchLines({
        source: 'needle',
        flags: '',
        text: 'no\nneedle\n',
        max: 5,
        deadline: deadlineB,
        signal: new AbortController().signal,
      });
      // Queued sibling of A placed behind B must still be rejected as soon as A's budget runs out.
      const siblingA = capture(
        pool.matchLines({
          source: 'never-runs',
          flags: '',
          text: 'never-runs\n',
          max: 1,
          deadline: deadlineA,
          signal: new AbortController().signal,
        }),
      );
      expect(pool.queuedCount).toBe(2);
      expect(deadlineA.active).toBe(true);
      expect(deadlineB.active).toBe(false);
      expect(deadlineB.remainingMs()).toBe(100);

      const [errA, errSiblingA, hitsB] = await Promise.all([jobA, siblingA, jobB]);
      const elapsed = performance.now() - t0;
      expect(elapsed).toBeGreaterThanOrEqual(250);
      expect(errA).toMatchObject({ reason: 'deadline' });
      expect(errSiblingA).toMatchObject({ reason: 'deadline' });
      expect(hitsB).toEqual([1]);
      expect(deadlineA.active).toBe(false);
      expect(deadlineA.remainingMs()).toBe(0);
      expect(deadlineB.active).toBe(false);
      expect(deadlineB.remainingMs()).toBeGreaterThan(0);
    } finally {
      await pool.close();
    }

    // Case 2: queued sibling sharing an expired deadline is evicted before pumping so no replacement worker spawns.
    const pool2 = new GrepWorkerPool({ size: 1, idleMs: 0 });
    try {
      await pool2.warmup();
      const shared = new GrepDeadline(60);
      const first = capture(
        pool2.matchLines({
          source: '(a+)+$',
          flags: '',
          text: `${'a'.repeat(50)}!`,
          max: 1,
          deadline: shared,
          signal: new AbortController().signal,
        }),
      );
      const second = capture(
        pool2.matchLines({
          source: 'abc',
          flags: '',
          text: 'abc\n',
          max: 1,
          deadline: shared,
          signal: new AbortController().signal,
        }),
      );
      expect(await first).toMatchObject({ reason: 'deadline' });
      expect(await second).toMatchObject({ reason: 'deadline' });
      expect(pool2.queuedCount).toBe(0);
      expect(pool2.activeWorkerCount).toBe(0);
      expect(shared.active).toBe(false);
      expect(shared.remainingMs()).toBe(0);
    } finally {
      await pool2.close();
    }

    // Case 3: queued sibling behind a still-running unrelated job is evicted right away without waiting for it.
    const pool3 = new GrepWorkerPool({ size: 1, idleMs: 0 });
    const stopB = new AbortController();
    try {
      await pool3.warmup();
      const shared = new GrepDeadline(60);
      const firstA = capture(
        pool3.matchLines({
          source: '(a+)+$',
          flags: '',
          text: `${'a'.repeat(50)}!`,
          max: 1,
          deadline: shared,
          signal: new AbortController().signal,
        }),
      );
      const slowB = capture(
        pool3.matchLines({
          source: '(a+)+$',
          flags: '',
          text: `${'a'.repeat(50)}!`,
          max: 1,
          deadline: new GrepDeadline(30_000),
          signal: stopB.signal,
        }),
      );
      const queuedA = capture(
        pool3.matchLines({
          source: 'abc',
          flags: '',
          text: 'abc\n',
          max: 1,
          deadline: shared,
          signal: new AbortController().signal,
        }),
      );
      expect(await firstA).toMatchObject({ reason: 'deadline' });
      expect(await queuedA).toMatchObject({ reason: 'deadline' });
      expect(pool3.queuedCount).toBe(0);
      stopB.abort();
      expect(await slowB).toMatchObject({ reason: 'cancelled' });
    } finally {
      await pool3.close();
    }
  });
});
