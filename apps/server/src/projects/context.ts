/**
 * What a turn is told of its project (docs/decisions/projects.md): a short summary made from the record, cut at
 * `PROJECT_SUMMARY_MAX`, in every turn in the project's thread (the person's, a T3 Code wake, a council's) and in the
 * project's own wakes; never in an outsiders' turn, and nothing while projects are switched off.
 */
import { PROJECT_SUMMARY_MAX, type ProjectTurnContext, projectsOn, type SoftwareSetup } from '@whombat/core';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { burrows, type ProjectRow, plans, projects } from '../db/schema/index';
import { loadSoftware } from '../software/setup';
import { stageModelsLine, stageModelsOf } from './models';
import { AT_WORK, stageDone } from './record';
import { missingOf, roadmapApproved } from './roadmap';
import { eventOfWake } from './wake';

const FIELD_SHOWN = 160;
const DECISIONS_SHOWN = 5;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const BRIEF_NAMES: Record<string, string> = {
  goal: 'Goal',
  audience: 'For',
  outOfScope: 'Out of scope',
  constraints: 'Constraints',
  design: 'Design',
  success: 'Success',
};

/** The project's summary for a turn, from its record and its plan's titles. Pure. */
export function projectSummary(
  project: Pick<
    ProjectRow,
    | 'title'
    | 'state'
    | 'pausedWhy'
    | 'brief'
    | 'milestones'
    | 'ask'
    | 'approval'
    | 'fingerprint'
    | 'questions'
  > &
    Pick<ProjectRow, 't3ProjectId' | 'repo' | 'decisions'> & { day?: ProjectRow['day'] },
  titles: ReadonlyMap<string, string>,
  /** Settings → Software development, while it is on: the interview shows who would build each stage. */
  setup: SoftwareSetup | null = null,
): string {
  const lines: string[] = [`“${cut(project.title, 120)}”: ${project.state}`];
  if (project.state === 'paused' && project.pausedWhy) lines[0] += ` (${project.pausedWhy})`;
  if (project.repo) lines.push(`Repository: ${project.repo}`);
  const missing = missingOf(project);
  if (missing.length) lines.push(`Still missing from the brief: ${missing.join(', ')}`);
  for (const [field, name] of Object.entries(BRIEF_NAMES)) {
    const value = project.brief[field as Exclude<keyof typeof project.brief, 'software'>];
    if (value) lines.push(`${name}: ${cut(value.replace(/\s+/g, ' '), FIELD_SHOWN)}`);
  }
  // Before the roadmap is approved, who would build each stage: the interview asks only whether this project differs.
  if (setup && (project.state === 'interview' || project.state === 'roadmap')) {
    const who = stageModelsLine(stageModelsOf(setup, project.brief));
    lines.push(
      `Who builds (Settings → Software development${project.brief.software ? ', with this project’s own' : ''}): ${who ? cut(who, 400) : 'T3 Code’s own choice for every stage'}`,
    );
  }
  if (project.milestones.length) {
    lines.push(roadmapApproved(project) ? 'Roadmap: approved' : 'Roadmap: not approved yet');
    project.milestones.forEach((m, i) => {
      const stage = m.stage ? `, ${m.stage}` : '';
      const repoNote = m.repo && m.repo !== project.repo ? ` [${m.repo}]` : '';
      lines.push(`${i + 1}. ${cut(titles.get(m.stepId) ?? '', 80)}${repoNote} — ${m.state}${stage}`);
      if (!AT_WORK.includes(m.state)) return;
      // What its stages handed on so far, and the councils the roadmap named for it.
      const handed = m.stages.flatMap((s) => {
        const c = stageDone(m, s);
        if (!c) return [];
        const numbers =
          s === 'optimisation' && typeof m.handoffs.optimisationAfter === 'number'
            ? ` ${m.handoffs.optimisationBefore ?? '?'}→${m.handoffs.optimisationAfter}`
            : '';
        return [`${s} ${c.slice(0, 10)}${numbers}`];
      });
      if (handed.length) lines.push(`   Handed on: ${handed.join(', ')}`);
      if (
        typeof m.handoffs.launchCappedDay === 'string' &&
        (!project.day || m.handoffs.launchCappedDay === project.day.day)
      )
        lines.push('   Waiting for tomorrow’s launch limit (resumes automatically).');
      for (const c of m.councils)
        lines.push(
          `   Council “${cut(c.title, 80)}”: ${c.councilId ? 'started' : 'not started (the step lands only after it)'}`,
        );
    });
  }
  if (project.ask) {
    const n = project.milestones.findIndex((m) => m.stepId === project.ask?.stepId) + 1;
    lines.push(`Waiting for the person's Go ahead on step ${n}: ${project.ask.kind}`);
  }
  const sent = project.questions.filter((q) => q.bundle && !q.answer);
  const queued = project.questions.filter((q) => !q.bundle && !q.answer).length;
  for (const q of sent) lines.push(`Waiting for the person's answer (${q.id}): ${cut(q.question, 120)}`);
  if (queued) lines.push(`Questions for the next bundle: ${queued}`);
  if (project.decisions.length) {
    // The newest few, each with its level: small (logged), council, or the person's.
    const shown = project.decisions.slice(-DECISIONS_SHOWN);
    lines.push(`Decisions (${project.decisions.length}):`);
    for (const d of shown) lines.push(`- ${d.level}: ${cut(d.title, 80)} → ${cut(d.choice ?? '', 80)}`);
  }
  return cut(lines.join('\n'), PROJECT_SUMMARY_MAX);
}

/** Settings → Software development while it is on, else null. */
async function softwareOf(db: Db, burrowId: string): Promise<SoftwareSetup | null> {
  const s = await loadSoftware(db, burrowId);
  return s?.on ? s.setup : null;
}

/** A project as a turn reads it; its own wake's turn also reads what woke it. */
export async function projectContext(
  db: Db,
  project: ProjectRow,
  wakeId?: string,
): Promise<ProjectTurnContext> {
  const titles = new Map<string, string>();
  if (project.planId) {
    const [plan] = await db.select({ steps: plans.steps }).from(plans).where(eq(plans.id, project.planId));
    for (const s of plan?.steps ?? []) titles.set(s.id, s.title);
  }
  const event = wakeId ? eventOfWake(project, wakeId) : null;
  return {
    projectId: project.id,
    state: project.state,
    summary: projectSummary(project, titles, await softwareOf(db, project.burrowId)),
    ...(event ? { event } : {}),
  };
}

/** The open project of a thread, if any. */
export async function projectOfChatThread(
  db: Db,
  burrowId: string,
  conversationId: string,
  threadRootId: string | null,
): Promise<ProjectRow | null> {
  if (!threadRootId) return null;
  const [row] = await db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, burrowId),
        eq(projects.conversationId, conversationId),
        eq(projects.threadRootId, threadRootId),
        isNull(projects.endedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The project a turn works for: its thread's, while projects are on. Outsiders' turns never ask. */
export async function projectOfTurn(
  db: Db,
  dispatch: {
    id: string;
    trigger: string;
    burrowId: string;
    conversationId: string;
    threadRootId: string | null;
  },
): Promise<ProjectTurnContext | null> {
  const [burrow] = await db
    .select({ projects: burrows.projects })
    .from(burrows)
    .where(eq(burrows.id, dispatch.burrowId));
  if (!projectsOn(burrow)) return null;
  const project = await projectOfChatThread(
    db,
    dispatch.burrowId,
    dispatch.conversationId,
    dispatch.threadRootId,
  );
  return project
    ? projectContext(db, project, dispatch.trigger === 'project' ? dispatch.id : undefined)
    : null;
}
