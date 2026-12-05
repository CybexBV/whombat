/**
 * What wakes a project's agent (docs/decisions/projects.md): a milestone landed, a stage of it passed, a try of it
 * failed, or it stalled (no job event for six hours while at work, and not waiting for the person). Each event has a
 * key kept on its milestone, so the same event wakes the agent once whatever runs twice; nothing wakes a paused project. Whombat starts the leads
 * itself: a wake is for what only the agent does (decisions, questions for the person, a word to them).
 */
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import type { Services } from '../services';
import { wakeProject } from './commands';
import { projectCommit } from './launch';
import { waitsOnPerson } from './nudges';
import { AT_WORK, LANDED, stageDone, triesOf } from './record';
import { stepNumber } from './tell';

/** No job event this long while a milestone is at work is a stall. */
export const STALL_MS = 6 * 3600_000;

export interface WakeEvent {
  stepId: string;
  key: string;
}

/** The events of a project that haven't woken its agent yet. Pure. */
export function wakeEvents(
  project: Pick<ProjectRow, 'state' | 'milestones' | 'ask' | 'questions'>,
  now: Date,
): WakeEvent[] {
  if (project.state !== 'running') return [];
  const events: WakeEvent[] = [];
  const add = (m: ProjectMilestone, key: string) => {
    if (!m.handoffs[key]) events.push({ stepId: m.stepId, key });
  };
  for (const m of project.milestones) {
    if (LANDED.includes(m.state)) add(m, 'woke:landed');
    // A stage that passed its review and checks (and the person's approval): the moment for a council it names.
    else if (AT_WORK.includes(m.state))
      for (const st of m.stages) if (stageDone(m, st)) add(m, `woke:stage:${st}`);
    const tries = triesOf(m);
    if (tries > 0 && m.state === 'running') add(m, `woke:failed:${tries}`);
    const since = typeof m.handoffs.eventAt === 'string' ? m.handoffs.eventAt : null;
    if (
      AT_WORK.includes(m.state) &&
      since &&
      now.getTime() - Date.parse(since) >= STALL_MS &&
      // Waiting for the person is never a stall.
      !waitsOnPerson(project)
    )
      add(m, `woke:stall:${since}`);
  }
  return events;
}

/** The line a wake turn reads for its event. Pure. */
export function wakeLine(project: Pick<ProjectRow, 'milestones'>, stepId: string, key: string): string {
  const n = stepNumber(project, stepId);
  if (key === 'woke:landed') return `Step ${n} landed.`;
  if (key.startsWith('woke:stage:'))
    return `Step ${n}: its ${key.slice('woke:stage:'.length)} stage passed its review and checks.`;
  if (key.startsWith('woke:failed:'))
    return `Try ${key.slice('woke:failed:'.length)} of step ${n} failed; Whombat starts the next one.`;
  if (key.startsWith('woke:stall:')) return `Step ${n} has had no news for six hours.`;
  return `Step ${n} moved on.`;
}

/** The event a project's wake turn was started for, from the keys its milestones keep. Pure. */
export function eventOfWake(project: Pick<ProjectRow, 'milestones'>, dispatchId: string): string | null {
  for (const m of project.milestones)
    for (const [key, value] of Object.entries(m.handoffs))
      if (key.startsWith('woke:') && value === dispatchId) return wakeLine(project, m.stepId, key);
  return null;
}

/** Each pass: wakes the agent once for each new event of a running project. */
export async function wakeFor(services: Services, project: ProjectRow): Promise<void> {
  for (const e of wakeEvents(project, services.clock())) {
    const res = await services.pipeline.commit(
      wakeProject,
      { projectId: project.id, stepId: e.stepId, key: e.key },
      projectCommit(project),
    );
    // Over the day's wakes: the rest wait for tomorrow.
    if (res.status === 'ok' && res.result.status === 'capped') return;
  }
}
