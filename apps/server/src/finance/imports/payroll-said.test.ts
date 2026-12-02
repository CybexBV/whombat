import type { ImportProblem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { changedRunAt, earlierWordsAmbiguous, runAt, saidRuns, shownRuns } from './payroll-said';
import { shownProblems } from './work';

/** Two references of the most a run's reference holds, alike in their first 76 characters. */
const LONG_A = `${'LR2026/'.padEnd(76, 'X')}0001`;
const LONG_B = `${'LR2026/'.padEnd(76, 'X')}0002`;
/** How a preview kept before the exact references said a changed run: cut at 80, losing the end. */
const earlierWords = (ref: string) => ({
  code: 'duplicate' as const,
  at: `${`run ${ref}`.slice(0, 80)} changed`.slice(0, 80),
  blocking: false,
});

describe('how a problem names a payroll run', () => {
  it('names a run whole when its reference fits', () => {
    expect(runAt('LR2026/01', 3)).toBe('run LR2026/01');
    expect(changedRunAt('LR2026/01', 3)).toBe('run LR2026/01 changed');
  });

  it('tells apart two long references alike in their start, by the line each starts on, and still says “changed”', () => {
    const a = changedRunAt(LONG_A, 2);
    const b = changedRunAt(LONG_B, 4);
    expect(a).not.toBe(b);
    for (const [at, line] of [
      [a, 2],
      [b, 4],
    ] as const) {
      expect(at.length).toBeLessThanOrEqual(80);
      expect(at.startsWith('run LR2026/')).toBe(true);
      expect(at.endsWith(`… line ${line} changed`)).toBe(true);
    }
    expect(runAt(LONG_A, 2)).not.toBe(runAt(LONG_B, 4));
  });
});

describe('which changed runs a preview said', () => {
  const said = (ref: string, line: number): [ImportProblem, string] => [
    { code: 'duplicate', at: changedRunAt(ref, line), blocking: false },
    ref,
  ];

  it('keeps the runs whose own warning the list shows, by their full reference', () => {
    const warnings = new Map(Array.from({ length: 201 }, (_, i) => said(`LR${i}`, i + 2)));
    const shown = shownProblems([], [...warnings.keys()]);
    const refs = [...warnings.values()];
    expect(shownRuns(warnings, shown)).toEqual(refs.slice(0, 200));
    // A warning in the same words that isn't the run's own says nothing about it.
    const own = said('LR0', 2);
    expect(shownRuns(new Map([own]), [{ ...own[0] }])).toEqual([]);
  });

  it('reads a new preview by the references it kept, never by its words', () => {
    const depends = { payrollSaid: [LONG_A], payrollChanged: [LONG_A, LONG_B] };
    expect([...saidRuns(depends, [])]).toEqual([LONG_A]);
    expect(earlierWordsAmbiguous(depends)).toBe(false);
  });

  it('reads an earlier preview by its words only where they name one run', () => {
    // Its list showed one warning in words both long references share: it said neither of them.
    const depends = { payrollChanged: [LONG_A, LONG_B, 'LR2026/03'] };
    const problems = [earlierWords(LONG_A), earlierWords('LR2026/03')];
    expect([...saidRuns(depends, problems)]).toEqual(['LR2026/03']);
    expect(earlierWordsAmbiguous(depends)).toBe(true);
    expect(earlierWordsAmbiguous({ payrollChanged: [LONG_A, 'LR2026/03'] })).toBe(false);
    expect([...saidRuns({ payrollChanged: [LONG_A] }, problems)]).toEqual([LONG_A]);
    // A blocking problem in the same words says nothing.
    expect([...saidRuns({ payrollChanged: ['LR0'] }, [{ ...earlierWords('LR0'), blocking: true }])]).toEqual(
      [],
    );
  });
});
