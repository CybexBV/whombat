import { describe, expect, it } from 'vitest';
import { type FinishedTest, keptLines, retriedReport, retriedTests } from './retried.js';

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
