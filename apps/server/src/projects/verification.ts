/** What a builder and its independent reviewer both need to check, including after a handover. */
import type { ProjectMilestone, ProjectRow, ProjectStage } from '../db/schema/index';
import { stageKey } from './record';

/** Most decisions and answers a lead's brief carries: the newest. */
const DECIDED_SHOWN = 12;

/**
 * What the project decided so far, for a lead or a reviewer: the person's answers to the questions Whombat sent them,
 * and the decisions logged (small ones, a council's), newest last. Empty when there are none. Pure.
 */
export function decidedLines(project: Partial<Pick<ProjectRow, 'decisions' | 'questions'>>): string[] {
  const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
  const answered = (project.questions ?? [])
    .filter((q) => q.answer !== null)
    .map((q) => ({
      at: q.answeredAt ?? q.askedAt,
      line: `- The person: ${cut(q.question, 160)} → ${cut(q.answer ?? '', 200)}`,
    }));
  // A person's decision repeats an answer already shown above.
  const logged = (project.decisions ?? [])
    .filter((d) => d.level !== 'person')
    .map((d) => ({ at: d.at, line: `- ${d.level}: ${cut(d.title, 120)} → ${cut(d.choice ?? '', 200)}` }));
  const all = [...answered, ...logged].sort((a, b) => a.at.localeCompare(b.at)).slice(-DECIDED_SHOWN);
  return all.length ? ['Decided so far (keep to these):', ...all.map((x) => x.line)] : [];
}

const scenarios: Record<ProjectStage, string> = {
  design:
    'Walk through entry, success, empty, loading, failure and retry. Check long text, both themes, narrow screens and keyboard use where supported.',
  contract:
    'Trace each producer and consumer. Round-trip valid, missing, unknown, invalid and older fields. Check defaults, version compatibility and which callers may read and change each field.',
  backend:
    'Trace each caller through storage and the result people see. Test overlapping requests, duplicates, delays, out-of-order results, partial failure, cancellation and restart. Check who can see or change the result.',
  frontend:
    'Exercise empty, loading, error, retry and success, rapid actions, stale responses, navigation and reload. Check the approved design, keyboard use and supported screen sizes and themes.',
  optimisation:
    'Compare the same workload and environment before and after, repeat the measurement, include a large input and check identical results and failure behaviour.',
};

export function verification(stage: ProjectStage): string[] {
  return [
    'For this stage, turn each relevant done criterion into a concrete scenario before you start. Check the expected result against the observed result. Use the repository’s tests or a simulation for external systems.',
    scenarios[stage],
    'Before handing off, give concise evidence for each applicable scenario and identify anything unverified. Keep evidence in your report, before its final line.',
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

export function priorFindings(m: ProjectMilestone, stage: ProjectStage): string[] {
  const history = m.handoffs[stageKey(stage, 'Findings')];
  const text =
    typeof history === 'string'
      ? history
      : m.stage === stage && m.handoffs.fixWhy === 'review'
        ? m.handoffs.fixDetail
        : null;
  return typeof text === 'string' && text.trim()
    ? [
        `Previous review findings, newest first. Recheck each case for regressions and keep fixes that already work:\n${text}`,
      ]
    : [];
}
