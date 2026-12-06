/**
 * What wakes a project's agent (docs/decisions/projects.md): a milestone landed, a stage of it passed, a try of it
 * failed, a periodic progress check-in while it is actively working, or it stalled (no job event for six hours while
 * at work, and not waiting for the person). Each event has a key kept on its milestone, so the same event wakes the
 * agent once whatever runs twice; nothing wakes a paused project. Whombat starts the leads itself: a wake is for what
 * only the agent does (decisions, questions for the person, updates in plain words).
 */
import type { ProjectMilestone, ProjectRow, ProjectStage } from '../db/schema/index';
import type { Services } from '../services';
import { wakeProject } from './commands';
import { projectCommit } from './launch';
import { waitsOnPerson } from './nudges';
import { AT_WORK, LANDED, MAX_FIX_TRIES, MAX_STAGE_FIXES, MAX_TRIES, stageDone, stageWaits } from './record';
import { stepNumber } from './tell';

/** No job event this long while a milestone is at work is a stall. */
export const STALL_MS = 6 * 3600_000;

/** How often Dusty posts a calm progress check-in while a milestone is actively working with no recent thread news. */
export const PROGRESS_WAKE_MS = 30 * 60_000;

export interface WakeEvent {
  stepId: string;
  key: string;
}

/** Whether a milestone is waiting on today's daily launch cap (resumes automatically tomorrow). Pure. */
export function isLaunchCapped(m: Pick<ProjectMilestone, 'handoffs'>, now: Date): boolean {
  return m.handoffs.launchCappedDay === now.toISOString().slice(0, 10);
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
    const before = events.length;
    const capped = isLaunchCapped(m, now);
    if (LANDED.includes(m.state)) add(m, 'woke:landed');
    // A stage that passed its review and checks: the moment for a council it names.
    else if (AT_WORK.includes(m.state))
      for (const st of m.stages) if (stageDone(m, st)) add(m, `woke:stage:${st}`);
    // A landing that didn't go through: the lead fixes what blocked it.
    const landFails = typeof m.handoffs.landFails === 'number' ? m.handoffs.landFails : 0;
    if (m.state === 'running' && landFails > 0) add(m, `woke:landing:${landFails}`);
    if (m.state === 'running' && !waitsOnPerson(project)) {
      const st = m.stage ?? m.stages[0] ?? 'backend';
      const count = m.fails[st];
      if (typeof count === 'number' && count > 0 && !stageDone(m, st)) {
        const key = `woke:failed:${st}:${count}`;
        const legacy = `woke:failed:${count}`;
        // Projects started before per-stage wake keys recorded woke:failed:<count>; skip re-waking that try on upgrade.
        if (!m.handoffs[key] && !(Object.keys(m.fails).length === 1 && m.handoffs[legacy]))
          events.push({ stepId: m.stepId, key });
      }
    }
    const since = typeof m.handoffs.eventAt === 'string' ? m.handoffs.eventAt : null;
    // Waiting on today's launch limit is never a stall: it carries on automatically tomorrow.
    const stalled = !capped && !!since && now.getTime() - Date.parse(since) >= STALL_MS;
    if (
      AT_WORK.includes(m.state) &&
      stalled &&
      // Waiting for the person is never a stall.
      !waitsOnPerson(project)
    )
      add(m, `woke:stall:${since}`);
    // Periodic check-in while actively working, not capped, not stalled, not waiting on the person, and no other wake fired now.
    const progressAt = typeof m.handoffs.progressAt === 'string' ? m.handoffs.progressAt : null;
    if (
      events.length === before &&
      AT_WORK.includes(m.state) &&
      !capped &&
      !stalled &&
      !waitsOnPerson(project) &&
      progressAt &&
      now.getTime() - Date.parse(progressAt) >= PROGRESS_WAKE_MS
    )
      add(m, `woke:progress:${progressAt}`);
  }
  return events;
}

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** Why a try failed and what happens next, in plain words for the turn that tells the person. */
const FAILED: Record<string, string> = {
  review: 'the second reviewer found problems; the builder is fixing them',
  ci: 'the repository’s checks failed; the builder is fixing them',
  target: 'the check didn’t reach its target; the builder is working on it',
  no_number: 'the check printed no number; the builder is fixing it',
  no_check: 'the named check never ran; the builder is fixing it',
  unknown: 'GitHub didn’t have the commit; the builder is pushing it',
  base: 'the commit didn’t build on the stage before it; the builder is redoing it on top',
  order: 'the builder reported a stage out of turn; it is back on the right one',
  unfinished: 'the builder stopped without finishing; a new builder starts the stage again',
  refused: 'T3 Code didn’t start the builder; a new one starts',
  gone: 'GitHub didn’t have the commit to land; a new builder starts the stage again',
};

/** What the milestone keeps of its last failure, on one line. Pure. */
const fixDetailOf = (m: ProjectMilestone | undefined) =>
  typeof m?.handoffs.fixDetail === 'string' && m.handoffs.fixDetail.trim()
    ? m.handoffs.fixDetail.replace(/\s+/g, ' ').trim()
    : null;

const HARD_FAILS = new Set(['unfinished', 'refused', 'gone']);

function phaseOf(m: ProjectMilestone, day?: string | null): string {
  if (m.state === 'landing') return 'landing on main';
  if (m.state === 'gate') return 'checking before landing';
  const stage = m.stage ?? 'work';
  if (typeof m.handoffs.launchCappedDay === 'string' && (!day || m.handoffs.launchCappedDay === day))
    return `${stage} stage, waiting for tomorrow’s launch limit`;
  const waits = stageWaits(m);
  if (waits === 'review') return `${stage} stage, second reviewer checking`;
  if (waits === 'checks') return `${stage} stage, waiting on repository checks`;
  return `${stage} stage, builder working`;
}

/** The line a wake turn reads for its event. Pure. */
export function wakeLine(
  project: Pick<ProjectRow, 'milestones'> & { day?: ProjectRow['day'] },
  stepId: string,
  key: string,
): string {
  const n = stepNumber(project, stepId);
  const m = project.milestones.find((x) => x.stepId === stepId);
  if (key === 'woke:landed') return `Step ${n} landed.`;
  if (key.startsWith('woke:stage:'))
    return `Step ${n}: its ${key.slice('woke:stage:'.length)} stage passed its review and checks.`;
  if (key.startsWith('woke:failed:')) {
    const rest = key.slice('woke:failed:'.length);
    const parts = rest.split(':');
    const stage = parts.length === 2 ? (parts[0] as ProjectStage) : (m?.stage ?? null);
    const count = parts.length === 2 ? parts[1] : parts[0];
    const why = typeof m?.handoffs.fixWhy === 'string' ? m.handoffs.fixWhy : null;
    const detail = fixDetailOf(m);
    const num = Number(count);
    const isHard = why !== null && HARD_FAILS.has(why);
    const head =
      !isHard && num === MAX_FIX_TRIES
        ? `Step ${n}${stage ? `’s ${stage} stage` : ''} didn’t pass after ${MAX_FIX_TRIES} tries (${(why && FAILED[why]) ?? 'it is being fixed'}); a fresh builder is taking over from the last commit.`
        : `Try ${count} of ${isHard ? MAX_TRIES : num > MAX_FIX_TRIES ? MAX_STAGE_FIXES : MAX_FIX_TRIES} for step ${n}${stage ? `’s ${stage} stage` : ''} failed: ${(why && FAILED[why]) ?? 'it is being fixed'}.`;
    return cut(detail ? `${head} What failed: ${detail}` : head, 580);
  }
  if (key.startsWith('woke:landing:')) {
    const detail = fixDetailOf(m);
    const head = `Step ${n} passed but couldn’t land yet (${key.slice('woke:landing:'.length)} of ${MAX_TRIES}); the builder is fixing what blocked the landing, and the work that passed stays.`;
    return cut(detail ? `${head} What the builder said: ${detail}` : head, 580);
  }
  if (key.startsWith('woke:progress:')) {
    const phase = m ? phaseOf(m, project.day?.day ?? null) : 'working';
    const activity =
      typeof m?.handoffs.activity === 'string' && m.handoffs.activity.trim()
        ? m.handoffs.activity.trim()
        : null;
    const line = `Periodic check-in for step ${n} (${phase}${activity ? `; recent activity: ${activity}` : ''}). Post a brief 1–2 sentence plain-English progress update for the person.`;
    return cut(line, 580);
  }
  if (key.startsWith('woke:stall:')) return `Step ${n} has had no news for six hours.`;
  return `Step ${n} moved on.`;
}

/** The event a project's wake turn was started for, from the keys its milestones keep. Pure. */
export function eventOfWake(
  project: Pick<ProjectRow, 'milestones'> & { day?: ProjectRow['day'] },
  dispatchId: string,
): string | null {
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
