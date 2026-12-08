/**
 * How an import's problems name a payroll run, and which changed runs a preview said (docs/architecture/finance.md,
 * Imports, payroll runs). A run's reference may fill all 80 characters a problem's place has, so a problem names a
 * run whole when it fits, and otherwise by the reference's start. Either way the line the run starts on in the file,
 * which no other run of the file shares, goes beside those words in the problem's own `line`: a run whose reference
 * only reads like another's cut one is still told apart. Which changed runs a preview said is kept by their full
 * references, never read back from those words; a preview kept before that is read by its words only where they name
 * a single run. Pure.
 */
import type { ImportProblem } from '@whombat/core';
import { type ImportDepends, PAYROLL_RUN_LINES_MAX } from './work';

/** The most characters a problem's place holds (the contract's). */
const AT_MAX = 80;

/** A problem's place for a payroll run: `run <ref>`, or the reference's start and `…` when it doesn't fit. */
export function runAt(runRef: string, after = ''): string {
  const whole = `run ${runRef}${after}`;
  if (whole.length <= AT_MAX) return whole;
  const tail = `…${after}`;
  return `run ${runRef.slice(0, AT_MAX - 'run '.length - tail.length)}${tail}`;
}

/** A problem about a payroll run: named by its reference, with the line it starts on beside it (when known). */
export function runProblem(
  code: ImportProblem['code'],
  run: { runRef: string; line?: number | null },
  blocking: boolean,
): ImportProblem {
  return { code, at: runAt(run.runRef), ...(run.line == null ? {} : { line: run.line }), blocking };
}

/** The runs with more lines than one run may have, each named: refused before any chunk is stored. */
export function oversizedRuns(
  runs: readonly { runRef: string; line?: number | null; lines: readonly unknown[] }[],
): ImportProblem[] {
  return runs
    .filter((r) => r.lines.length > PAYROLL_RUN_LINES_MAX)
    .map((r) => runProblem('too_large', r, true));
}

/** A run that changed since it was imported, as the preview says it and the chunk that refuses it does. */
export function changedRunProblem(
  run: { runRef: string; line?: number | null },
  blocking: boolean,
): ImportProblem {
  return { ...runProblem('duplicate', run, blocking), at: runAt(run.runRef, ' changed') };
}

/** The words a preview kept before this said a changed run with: cut at 80, so two long references could share them. */
const earlierChangedRunAt = (runRef: string): string =>
  `${`run ${runRef}`.slice(0, AT_MAX)} changed`.slice(0, AT_MAX);

function runsPerWords(changed: readonly string[]): Map<string, number> {
  const runs = new Map<string, number>();
  for (const runRef of changed) {
    const at = earlierChangedRunAt(runRef);
    runs.set(at, (runs.get(at) ?? 0) + 1);
  }
  return runs;
}

/**
 * The changed runs a preview said, by their full references: the only ones a chunk leaves as they were. A preview
 * kept before it kept them exactly says a run only where its list shows the run's words and those words name no other
 * run it kept.
 */
export function saidRuns(
  depends: ImportDepends | undefined,
  problems: readonly ImportProblem[],
): Set<string> {
  if (depends?.payrollSaid) return new Set(depends.payrollSaid);
  const changed = depends?.payrollChanged ?? [];
  const shown = new Set(problems.filter((p) => p.code === 'duplicate' && !p.blocking).map((p) => p.at));
  const runs = runsPerWords(changed);
  return new Set(
    changed.filter((runRef) => {
      const at = earlierChangedRunAt(runRef);
      return runs.get(at) === 1 && shown.has(at);
    }),
  );
}

/**
 * Whether a preview kept before the exact references names two of its changed runs in the same words: nobody could
 * tell which run a warning was about, so only a new preview says them.
 */
export function earlierWordsAmbiguous(depends: ImportDepends | undefined): boolean {
  if (!depends?.payrollChanged || depends.payrollSaid) return false;
  return [...runsPerWords(depends.payrollChanged).values()].some((n) => n > 1);
}

/** Of the warnings running a payroll file relies on, by the run each is about, the runs whose warning the list shows. */
export function shownRuns(
  said: ReadonlyMap<ImportProblem, string>,
  problems: readonly ImportProblem[],
): string[] {
  const shown = new Set(problems);
  return [...said].filter(([problem]) => shown.has(problem)).map(([, runRef]) => runRef);
}
