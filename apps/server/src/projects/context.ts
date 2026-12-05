/**
 * What a turn is told of its project (docs/decisions/projects.md): a short summary made from the record, cut at
 * `PROJECT_SUMMARY_MAX`, in every turn in the project's thread (the person's, a T3 Code wake, a council's) and in the
 * project's own wakes; never in an outsiders' turn, and nothing while projects are switched off.
 */
import { PROJECT_SUMMARY_MAX, type ProjectTurnContext, projectsOn } from '@whombat/core';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { burrows, type ProjectRow, plans, projects } from '../db/schema/index';
import { missingOf, roadmapApproved } from './roadmap';

const FIELD_SHOWN = 160;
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
    Pick<ProjectRow, 't3ProjectId' | 'repo' | 'decisions'>,
  titles: ReadonlyMap<string, string>,
): string {
  const lines: string[] = [`“${cut(project.title, 120)}”: ${project.state}`];
  if (project.state === 'paused' && project.pausedWhy) lines[0] += ` (${project.pausedWhy})`;
  if (project.repo) lines.push(`Repository: ${project.repo}`);
  const missing = missingOf(project);
  if (missing.length) lines.push(`Still missing from the brief: ${missing.join(', ')}`);
  for (const [field, name] of Object.entries(BRIEF_NAMES)) {
    const value = project.brief[field as keyof typeof project.brief];
    if (value) lines.push(`${name}: ${cut(value.replace(/\s+/g, ' '), FIELD_SHOWN)}`);
  }
  if (project.milestones.length) {
    lines.push(roadmapApproved(project) ? 'Roadmap: approved' : 'Roadmap: not approved yet');
    project.milestones.forEach((m, i) => {
      const stage = m.stage ? `, ${m.stage}` : '';
      lines.push(`${i + 1}. ${cut(titles.get(m.stepId) ?? '', 80)} — ${m.state}${stage}`);
    });
  }
  if (project.ask) {
    const n = project.milestones.findIndex((m) => m.stepId === project.ask?.stepId) + 1;
    lines.push(`Waiting for the person's Go ahead on step ${n}: ${project.ask.kind}`);
  }
  const open = project.questions.filter((q) => !q.answer).length;
  if (open) lines.push(`Open questions for the person: ${open}`);
  if (project.decisions.length) lines.push(`Decisions logged: ${project.decisions.length}`);
  return cut(lines.join('\n'), PROJECT_SUMMARY_MAX);
}

/** A project as a turn reads it. */
export async function projectContext(db: Db, project: ProjectRow): Promise<ProjectTurnContext> {
  const titles = new Map<string, string>();
  if (project.planId) {
    const [plan] = await db.select({ steps: plans.steps }).from(plans).where(eq(plans.id, project.planId));
    for (const s of plan?.steps ?? []) titles.set(s.id, s.title);
  }
  return { projectId: project.id, state: project.state, summary: projectSummary(project, titles) };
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
  dispatch: { burrowId: string; conversationId: string; threadRootId: string | null },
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
  return project ? projectContext(db, project) : null;
}
