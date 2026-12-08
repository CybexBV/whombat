import type { ImportProblem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { parsePayrollCsv } from '../formats/payroll-csv';
import {
  changedRunProblem,
  earlierWordsAmbiguous,
  oversizedRuns,
  runAt,
  runProblem,
  saidRuns,
  shownRuns,
} from './payroll-said';
import { PAYROLL_RUN_LINES_MAX, shownProblems } from './work';

/** Two references of the most a run's reference holds, alike in their first 76 characters. */
const LONG_A = `${'LR2026/'.padEnd(76, 'X')}0001`;
const LONG_B = `${'LR2026/'.padEnd(76, 'X')}0002`;
/** How a preview kept before the exact references said a changed run: cut at 80, losing the end. */
const earlierWords = (ref: string) => ({
  code: 'duplicate' as const,
  at: `${`run ${ref}`.slice(0, 80)} changed`.slice(0, 80),
  blocking: false,
});
/** How a problem is told apart on the card: its words and the line beside them. */
const label = (p: { at: string | null; line?: number }) => `${p.at} · line ${p.line ?? '-'}`;

describe('how a problem names a payroll run', () => {
  it('names a run whole when its reference fits, with the line it starts on beside the words', () => {
    expect(runAt('LR2026/01')).toBe('run LR2026/01');
    expect(runProblem('before_start', { runRef: 'LR2026/01', line: 3 }, false)).toEqual({
      code: 'before_start',
      at: 'run LR2026/01',
      line: 3,
      blocking: false,
    });
    expect(changedRunProblem({ runRef: 'LR2026/01', line: 3 }, false)).toMatchObject({
      at: 'run LR2026/01 changed',
      line: 3,
    });
    // A run cut before its line was kept has none to give.
    expect(changedRunProblem({ runRef: 'LR2026/01' }, true)).not.toHaveProperty('line');
  });

  it('tells apart two long references alike in their start, by the line each starts on, and still says “changed”', () => {
    const a = changedRunProblem({ runRef: LONG_A, line: 2 }, false);
    const b = changedRunProblem({ runRef: LONG_B, line: 4 }, false);
    expect(label(a)).not.toBe(label(b));
    for (const p of [a, b]) {
      expect(p.at?.length).toBeLessThanOrEqual(80);
      expect(p.at?.startsWith('run LR2026/')).toBe(true);
      expect(p.at?.endsWith('… changed')).toBe(true);
    }
  });

  it('never says a run whose reference reads like a cut one the same as the long run it looks like', () => {
    type Run = { runRef: string; line: number };
    const long: Run = { runRef: LONG_A, line: 2 };
    const kinds: [(run: Run) => ImportProblem, string][] = [
      [(run) => runProblem('before_start', run, false), ''],
      [(run) => changedRunProblem(run, false), ' changed'],
    ];
    for (const [make, after] of kinds) {
      const words = make(long).at ?? '';
      // Another run of the file whose own reference is exactly what the long run's words say of it.
      const lookalike: Run = { runRef: words.slice('run '.length, words.length - after.length), line: 7 };
      const [a, b] = [make(long), make(lookalike)];
      expect(label(a)).not.toBe(label(b));
      expect([a.line, b.line]).toEqual([2, 7]);
    }
  });
});

describe('which changed runs a preview said', () => {
  const said = (ref: string, line: number): [ImportProblem, string] => [
    changedRunProblem({ runRef: ref, line }, false),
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

describe('a payroll run too long for one chunk', () => {
  it('is refused by name before anything is stored, and a run at the limit is not', () => {
    const rows = (run: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${run};2027-01;4000;Loon ${i};1,00;;`).join('\n');
    const csv = `Run;Periode;Rekening;Omschrijving;Debet;Credit;Werknemer\n${rows('LR-BIG', PAYROLL_RUN_LINES_MAX + 1)}\n${rows('LR-OK', PAYROLL_RUN_LINES_MAX)}\n`;
    const parsed = parsePayrollCsv(Buffer.from(csv), 'EUR');
    expect(parsed.runs.map((r) => r.runRef).sort()).toEqual(['LR-BIG', 'LR-OK']);
    expect(oversizedRuns(parsed.runs)).toEqual([
      { code: 'too_large', at: 'run LR-BIG', line: 2, blocking: true },
    ]);
  });
});
