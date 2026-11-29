import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { type FinishedTest, keptLines, recordRun, retriedReport, retriedTests } from './retried.js';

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

  it('says nothing when no test needed a retry', () => {
    expect(retriedReport([])).toBe('');
  });

  it('names each retried test with its project and file', () => {
    const report = retriedReport([
      { project: '@whombat/web', file: 'apps/web/src/a.test.tsx', name: 'opens', retries: 1 },
      { project: '', file: 'b.test.ts', name: 'closes', retries: 2 },
    ]);
    expect(report).toContain('2 tests');
    expect(report).toContain('[@whombat/web] apps/web/src/a.test.tsx › opens');
    expect(report).toContain('b.test.ts › closes');
    expect(report).not.toContain('[]');
  });

  it('keeps the newest history lines only', () => {
    expect(keptLines('', 'a')).toBe('a\n');
    expect(keptLines('a\nb\n\n', 'c', 2)).toBe('b\nc\n');
  });
});

describe('the history file', () => {
  const lines = (file: string) => readFileSync(file, 'utf8').trim().split('\n');

  it('keeps the newest runs up to its cap', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'retried-')), 'retried-tests.jsonl');
    for (let i = 0; i < 12; i++) recordRun(file, `{"run":${i}}`, 10);
    expect(lines(file)).toEqual(Array.from({ length: 10 }, (_, i) => `{"run":${i + 2}}`));
  });

  it('loses no run when several end at once', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'retried-')), 'retried-tests.jsonl');
    const script = `const { recordRun } = await import(${JSON.stringify(new URL('./retried.ts', import.meta.url).href)});
      for (let i = 0; i < 20; i++) recordRun(process.argv[1], JSON.stringify({ w: process.argv[2], i }), 1000);`;
    const run = promisify(execFile);
    await Promise.all(
      Array.from({ length: 6 }, (_, w) =>
        run(process.execPath, ['--input-type=module', '-e', script, file, String(w)]),
      ),
    );
    expect(new Set(lines(file)).size).toBe(120);
  });

  it('appends its run when another holds the file too long', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'retried-')), 'retried-tests.jsonl');
    writeFileSync(file, '{"run":0}\n');
    writeFileSync(`${file}.lock`, '');
    recordRun(file, '{"run":1}', 500, 50);
    expect(lines(file)).toEqual(['{"run":0}', '{"run":1}']);
  });
});
