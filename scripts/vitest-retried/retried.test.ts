import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  type FinishedTest,
  githubWarnings,
  overCap,
  recordRun,
  retriedReport,
  retriedTests,
} from './retried.js';

const test = (over: Partial<FinishedTest>): FinishedTest => ({
  project: 'p',
  file: 'a.test.ts',
  name: 'works',
  state: 'passed',
  retryCount: 0,
  flaky: false,
  ...over,
});

describe('retried tests', () => {
  it('keeps only tests that passed after a retry, by file and name', () => {
    const found = retriedTests([
      test({ name: 'first time' }),
      test({ file: 'b.test.ts', name: 'late', retryCount: 1, flaky: true }),
      test({ name: 'still failing', state: 'failed', retryCount: 1 }),
      test({ name: 'skipped', state: 'skipped' }),
      test({ file: 'a.test.ts', name: 'twice', retryCount: 2, flaky: true }),
    ]);
    expect(found).toEqual([
      { project: 'p', file: 'a.test.ts', name: 'twice', retries: 2 },
      { project: 'p', file: 'b.test.ts', name: 'late', retries: 1 },
    ]);
  });

  it('counts a test Vitest calls flaky as retried even without a retry count', () => {
    expect(retriedTests([test({ flaky: true })])).toEqual([
      { project: 'p', file: 'a.test.ts', name: 'works', retries: 1 },
    ]);
  });

  it('names each retried test with its project and file, and says nothing without one', () => {
    expect(retriedReport([])).toBe('');
    const report = retriedReport([
      { project: '@whombat/web', file: 'apps/web/src/a.test.tsx', name: 'opens', retries: 1 },
      { project: '', file: 'b.test.ts', name: 'closes', retries: 2 },
    ]);
    expect(report).toContain('2 tests');
    expect(report).toContain('[@whombat/web] apps/web/src/a.test.tsx › opens');
    expect(report).toContain('b.test.ts › closes');
    expect(report).not.toContain('[]');
  });

  it('gives GitHub one warning per retried test, on its file, with a line break kept out of the name', () => {
    expect(githubWarnings([])).toBe('');
    const lines = githubWarnings([
      { project: 'p', file: 'apps/web/src/a.test.tsx', name: 'opens\nfast', retries: 1 },
      { project: 'p', file: 'b.test.ts', name: '50% done', retries: 2 },
    ]).split('\n');
    expect(lines[0]).toMatch(/^::warning file=apps\/web\/src\/a\.test\.tsx,title=[^:]+::opens%0Afast /);
    expect(lines[1]).toMatch(/^::warning file=b\.test\.ts,.*::50%25 done /);
  });

  it('trims the oldest runs beyond the cap, and only run files', () => {
    expect(overCap(['b.json', 'a.json', 'c.json', 'x.json.tmp'], 2)).toEqual(['a.json']);
    expect(overCap(['a.json'], 2)).toEqual([]);
  });
});

describe('the history folder', () => {
  /** The runs' lines, oldest first, as `cat retried-tests/*.json` gives them. */
  const runs = (folder: string) =>
    readdirSync(folder)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => readFileSync(join(folder, name), 'utf8').trim());
  const folder = () => join(mkdtempSync(join(tmpdir(), 'retried-')), 'retried-tests');

  it('keeps the newest runs up to its cap', () => {
    const dir = folder();
    for (let i = 0; i < 12; i++)
      recordRun(dir, `{"run":${i}}`, 10, new Date(Date.UTC(2026, 10, 29, 12, 0, i)));
    expect(runs(dir)).toEqual(Array.from({ length: 10 }, (_, i) => `{"run":${i + 2}}`));
  });

  it('loses no run when several end at once, and trims to the cap', async () => {
    const script = `const { recordRun } = await import(${JSON.stringify(new URL('./retried.ts', import.meta.url).href)});
      for (let i = 0; i < 20; i++) recordRun(process.argv[1], JSON.stringify({ w: process.argv[2], i }), Number(process.argv[3]));`;
    const run = promisify(execFile);
    const writers = (dir: string, keep: number) =>
      Promise.all(
        Array.from({ length: 6 }, (_, w) =>
          run(process.execPath, ['--input-type=module', '-e', script, dir, String(w), String(keep)]),
        ),
      );
    // Both folders fill at the same time: they share nothing, and it halves the wait for the child processes.
    const all = folder();
    const capped = folder();
    await Promise.all([writers(all, 1000), writers(capped, 50)]);
    expect(new Set(runs(all)).size).toBe(120);
    expect(runs(capped)).toHaveLength(50);
  });

  it('removes a temporary file a crashed run left long ago, not one being written', () => {
    const dir = folder();
    recordRun(dir, '{"run":0}');
    const old = join(dir, 'crashed.json.tmp');
    const fresh = join(dir, 'writing.json.tmp');
    writeFileSync(old, '{');
    writeFileSync(fresh, '{');
    const hourAgo = new Date(Date.now() - 3_600_000);
    utimesSync(old, hourAgo, hourAgo);
    recordRun(dir, '{"run":1}');
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(runs(dir)).toHaveLength(2);
  });
});
