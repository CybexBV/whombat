/** What a builder and its independent reviewer both need to check, including after a handover. */
import type { ProjectDecision, ProjectMilestone, ProjectRow, ProjectStage } from '../db/schema/index';
import { stageKey } from './record';

/** Most decisions and answers a lead's brief carries: the newest. */
const DECIDED_SHOWN = 12;

/** Whether a decision holds for this step's builder: any but a council's on another step. Pure. */
export const forStep = (d: Pick<ProjectDecision, 'stepId'>, stepId: string | undefined): boolean =>
  !stepId || !d.stepId || d.stepId === stepId;

/**
 * What the project decided so far, for a lead or a reviewer: the person's answers to the questions Whombat sent them,
 * and the decisions logged (small ones, a council's), newest last. Empty when there are none. Pure.
 */
export function decidedLines(
  project: Partial<Pick<ProjectRow, 'decisions' | 'questions'>>,
  stepId?: string,
): string[] {
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
  const answered = (project.questions ?? [])
    .filter((q) => q.answer !== null)
    .map((q) => ({
      at: q.answeredAt ?? q.askedAt,
      line: `- The person: ${cut(q.question, 160)} → ${cut(q.answer ?? '', 200)}`,
    }));
  // A person's decision repeats an answer already shown above.
  const logged = (project.decisions ?? [])
    .filter((d) => d.level !== 'person' && forStep(d, stepId))
    .map((d) => ({ at: d.at, line: `- ${d.level}: ${cut(d.title, 120)} → ${cut(d.choice ?? '', 200)}` }));
  const all = [...answered, ...logged].sort((a, b) => a.at.localeCompare(b.at)).slice(-DECIDED_SHOWN);
  return all.length ? ['Decided so far (keep to these):', ...all.map((x) => x.line)] : [];
}

const scenarios: Record<ProjectStage, string> = {
  design:
    'Walk through entry, success, empty, loading, failure and retry. Check long text, both themes, narrow screens and keyboard use where supported.',
  contract:
    'Trace each producer and consumer. Round-trip valid, missing, unknown, invalid and older fields. Check defaults, version compatibility and which callers may read and change each field.',
  bugfix:
    'Reproduce the failure first and keep it as a regression test. Check the cause, not only the symptom, and look for the same fault on paths beside it.',
  backend:
    'Trace each caller through storage and the result people see. Test overlapping requests, duplicates, delays, out-of-order results, partial failure, cancellation and restart. Check who can see or change the result.',
  frontend:
    'Exercise empty, loading, error, retry and success, rapid actions, stale responses, navigation and reload. Check the approved design, keyboard use and supported screen sizes and themes.',
  optimisation:
    'Compare the same workload and environment before and after, repeat the measurement, include a large input and check identical results and failure behaviour.',
};

export function verification(
  stage: ProjectStage,
  role: 'build' | 'fix' | 'review' | 'recheck' = 'build',
): string[] {
  const repeat = role === 'fix' || role === 'recheck';
  const builder = role === 'build' || role === 'fix';
  return [
    repeat
      ? 'Start with the fixes and affected paths. Run the existing regression tests together. Check their assertions against the reported failures. Add separate simulations only for gaps, changed assumptions or uncertain results.'
      : 'Map each applicable done criterion to a test or simulation. Check expected against observed results. Reuse existing tests for cases they cover.',
    scenarios[stage],
    ...(builder
      ? [
          'Fix the shared cause. Test affected variants together, including one ordinary case that must stay unchanged. Keep a regression test for each failure.',
          'Immediately before the stage line, list up to eight key test files as [whombat: tests <space-separated repository-relative paths>]. Omit if none apply.',
        ]
      : []),
    'Batch related reads and checks. Start with file names and targeted excerpts, expanding where needed. Report brief evidence by scenario and any gaps before the final line.',
  ];
}

/** A previous verdict is a starting point for inspection, never approval of any part of the new commit. */
export function reviewChecks(m: ProjectMilestone, stage: ProjectStage, commit: string): string[] {
  const files = m.handoffs[stageKey(stage, 'TestFiles')];
  const base = m.handoffs[stageKey(stage, 'ResumeCommit')];
  const history = m.handoffs[stageKey(stage, 'Findings')];
  const recheck =
    typeof base === 'string' &&
    /^[a-f0-9]{7,64}$/.test(base) &&
    base !== commit &&
    typeof history === 'string' &&
    history.startsWith(`Commit ${base}:\n`);
  return [
    ...(recheck
      ? [
          `If ${base} is an ancestor, start with git log --first-parent --no-merges --stat ${base}..HEAD (the builder’s own commits since the failed review, without the default branch it merged in) and inspect those changes. Otherwise review from the stage start. Check the whole stage either way.`,
        ]
      : []),
    ...(typeof files === 'string' && files && m.handoffs[stageKey(stage, 'Commit')] === commit
      ? [`Test files suggested by the builder for this commit (verify independently): ${files}`]
      : []),
    ...verification(stage, recheck ? 'recheck' : 'review'),
    ...(recheck
      ? [
          'Only if you independently verified that passing committed tests cover ALL earlier findings, including earlier regressions, list those files immediately before your verdict: [whombat: regressions <space-separated repository-relative test paths>]. Omit if uncertain or more than eight files. Report any remaining or new failures in full.',
        ]
      : []),
  ];
}

/** Keep whole findings together, newest first. A long history must not crowd the brief out. */
export function addFindings(
  m: ProjectMilestone,
  stage: ProjectStage,
  commit: string,
  detail: string,
): string {
  const prior = m.handoffs[stageKey(stage, 'Findings')];
  const entry = `Commit ${commit}:\n${detail.trim()}`;
  if (typeof prior !== 'string') return entry;
  const combined = [entry, ...prior.split(/\n\n(?=Commit [a-f0-9]+:\n)/).filter((x) => x !== entry)];
  while (combined.length > 1 && combined.join('\n\n').length > 12000) combined.pop();
  return combined.join('\n\n');
}

export function priorFindings(
  m: ProjectMilestone,
  stage: ProjectStage,
  audience: 'handover' | 'fix' | 'review',
): string[] {
  const history = m.handoffs[stageKey(stage, 'Findings')];
  const text =
    typeof history === 'string'
      ? history
      : m.stage === stage && m.handoffs.fixWhy === 'review'
        ? m.handoffs.fixDetail
        : null;
  if (typeof text !== 'string' || !text.trim()) return [];
  const tests = m.handoffs[stageKey(stage, 'RegressionTests')];
  const previous = m.handoffs[stageKey(stage, 'ResumeCommit')];
  const detail = m.handoffs.fixDetail;
  // Match the exact report so a heading inside a finding can never hide part of the current review.
  const latest =
    m.handoffs.fixWhy === 'review' &&
    typeof previous === 'string' &&
    typeof detail === 'string' &&
    detail.trim()
      ? `Commit ${previous}:\n${detail.trim()}`
      : null;
  if (!latest || !(text === latest || text.startsWith(`${latest}\n\n`))) {
    return [`Previous findings, newest first. Check for regressions:\n${text}`];
  }
  const older = text.slice(latest.length).trim();
  // Only an independent review can retire the older prose. A fresh lead still gets the complete history.
  const covered = audience !== 'handover' && typeof tests === 'string' && tests;
  return [
    `Last failed review for this stage. Verify each finding:\n${latest}`,
    ...(covered
      ? [
          `Run and inspect these regression tests covering the earlier cases: ${tests}. Check for removed or weakened coverage and investigate any gaps.`,
        ]
      : older.length
        ? [`Earlier cases for regression tests. Reopen only if still broken:\n${older}`]
        : []),
  ];
}
