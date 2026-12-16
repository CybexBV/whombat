/**
 * What a turn is told of its project (docs/decisions/projects.md): a short summary made from the record, cut at
 * `PROJECT_SUMMARY_MAX`, in every turn in the project's thread (the person's, a T3 Code wake, a council's) and in the
 * project's own wakes; never in an outsiders' turn, and nothing while projects are switched off.
 */
import {
  type HandoffPlanStep,
  PROJECT_EVENT_MAX,
  PROJECT_SUMMARY_MAX,
  type ProjectTurnContext,
  projectsOn,
  type SoftwareSetup,
  withProjectOverrides,
} from '@whombat/core';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { projectMemoryForWork } from '../code-projects/memory-context';
import { overridesByT3 } from '../code-projects/settings-overrides';
import type { Db } from '../db/client';
import {
  burrows,
  type ProjectMilestone,
  type ProjectRow,
  plans,
  projectLaunches,
  projects,
} from '../db/schema/index';
import { promptOptionsOf } from '../domain/agent-brief';
import { loadSoftware } from '../software/setup';
import { cardMilestone } from './card';
import { workOf } from './live';
import { stageModelsLine, stageModelsOf } from './models';
import { AT_WORK, hardTriesOf, MAX_TRIES, stageDone } from './record';
import { missingOf, roadmapApproved } from './roadmap';
import { picturesLine } from './shots';
import { eventOfWake, phaseWords } from './wake';

const FIELD_SHOWN = 160;
const DECISIONS_SHOWN = 5;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** How the summary marks a task: done, the one at work now, or one still to come. */
const TASK_MARK: Record<HandoffPlanStep['state'], string> = { done: 'done: ', now: 'now: ', next: '' };

const BRIEF_NAMES: Record<string, string> = {
  goal: 'Goal',
  audience: 'For',
  outOfScope: 'Out of scope',
  constraints: 'Constraints',
  design: 'Design',
  success: 'Success',
};

/**
 * Why a stopped step stopped, as its last failed try kept it (what T3 Code, the builder or the review said): the agent
 * says why when the person asks, instead of guessing. Pure.
 */
function stoppedWhy(m: ProjectMilestone): string {
  const why = typeof m.handoffs.fixWhy === 'string' ? m.handoffs.fixWhy : null;
  if (!why) return '';
  const detail =
    typeof m.handoffs.fixDetail === 'string' ? m.handoffs.fixDetail.replace(/\s+/g, ' ').trim() : '';
  return ` (last try: ${why}${detail ? `: ${cut(detail, 300)}` : ''})`;
}

/** The project's summary for a turn, from its record and its plan's titles, most pressing first. Pure. */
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
  /** The task list of whoever works on the step at work now, as the person sees it on top of the thread. */
  tasks: readonly HandoffPlanStep[] = [],
): string {
  const lines: string[] = [`“${cut(project.title, 120)}”: ${project.state}`];
  if (project.state === 'paused' && project.pausedWhy) lines[0] += ` (${project.pausedWhy})`;
  if (project.repo) lines.push(`Repository: ${project.repo}`);
  const title = (stepId: string) => cut(titles.get(stepId) ?? '', 80);
  const day = project.day?.day ?? null;
  // The step at work first, so the cut never hides it: where it is, its rounds and tries, and the last news of it.
  project.milestones.forEach((m, i) => {
    if (!AT_WORK.includes(m.state)) return;
    const stage = m.stage ?? m.stages[0] ?? null;
    const hard = stage ? hardTriesOf(m, stage) : 0;
    const news =
      typeof m.handoffs.eventAt === 'string' ? `, last news ${m.handoffs.eventAt.slice(0, 16)}Z` : '';
    lines.push(
      `Now: step ${i + 1}. ${title(m.stepId)} — ${phaseWords(m, day)}${hard ? `, hard try ${hard} of ${MAX_TRIES}` : ''}${news}`,
    );
    const activity = typeof m.handoffs.activity === 'string' ? m.handoffs.activity.trim() : '';
    if (activity) lines.push(`   Recent: ${cut(activity.replace(/\s+/g, ' '), 160)}`);
    // Its worker's own task list, so the agent answers “what is it doing?” with what the person sees.
    if (tasks.length && m === cardMilestone(project))
      lines.push(`   Its tasks: ${cut(tasks.map((x) => `${TASK_MARK[x.state]}${x.text}`).join('; '), 300)}`);
    // What its stages handed on so far, and the councils the roadmap named for it.
    const handed = m.stages.flatMap((st) => {
      const c = stageDone(m, st);
      if (!c) return [];
      const numbers =
        st === 'optimisation' && typeof m.handoffs.optimisationAfter === 'number'
          ? ` ${m.handoffs.optimisationBefore ?? '?'}→${m.handoffs.optimisationAfter}`
          : '';
      return [`${st} ${c.slice(0, 10)}${numbers}`];
    });
    if (handed.length) lines.push(`   Handed on: ${handed.join(', ')}`);
    for (const c of m.councils) {
      const status = c.councilId ? `started ${c.councilId}` : 'not started (the step lands only after it)';
      const required = c.required || c.hold || c.reviewCommit;
      const fixes =
        c.hold && m.state !== 'landing' ? ` · fixes to verify: ${cut(c.hold.condition, 300)}` : '';
      lines.push(
        `   Council “${c.title}”: ${status}${required ? ' · required clearance on final commit' : ''}${fixes}`,
      );
    }
  });
  if (project.state === 'running' && !project.milestones.some((m) => AT_WORK.includes(m.state))) {
    project.milestones.forEach((m, i) => {
      if (m.state !== 'queued' || typeof m.handoffs.waitingForProject !== 'string') return;
      const repo = typeof m.handoffs.waitingForRepo === 'string' ? m.handoffs.waitingForRepo : project.repo;
      const paused = m.handoffs.waitingForPaused ? ', which is paused,' : '';
      lines.push(
        `Waiting: step ${i + 1}. ${title(m.stepId)} — waiting for “${cut(m.handoffs.waitingForProject, 80)}”${paused} to finish on ${repo ?? 'the repository'}`,
      );
    });
  }
  if (project.ask) {
    const n = project.milestones.findIndex((m) => m.stepId === project.ask?.stepId) + 1;
    const goesOn = !!project.approval && project.milestones.some((m) => AT_WORK.includes(m.state));
    lines.push(
      `Waiting for the person's Go ahead on step ${n}: ${project.ask.kind}${project.ask.kind === 'roadmap' && goesOn ? ' (the step at work goes on meanwhile; nothing new starts before it)' : ''}`,
    );
  }
  const sent = project.questions.filter((q) => q.bundle && !q.answer);
  const queued = project.questions.filter((q) => !q.bundle && !q.answer).length;
  for (const q of sent) lines.push(`Waiting for the person's answer (${q.id}): ${cut(q.question, 120)}`);
  if (queued) lines.push(`Questions for the next bundle: ${queued}`);
  if (project.milestones.length) {
    lines.push(roadmapApproved(project) ? 'Roadmap: approved' : 'Roadmap: not approved yet');
    // Before the Go ahead and at the end, what each step leaves for the person by hand.
    const byHandShown = !roadmapApproved(project) || project.state === 'finished';
    let doneFrom: number | null = null;
    const flushDone = (to: number) => {
      if (doneFrom === null) return;
      lines.push(doneFrom === to ? `${to}. done` : `${doneFrom}–${to}. done`);
      doneFrom = null;
    };
    project.milestones.forEach((m, i) => {
      const n = i + 1;
      const finished = m.state === 'done' || m.state === 'in_beta';
      if (finished && !(byHandShown && m.byHand)) {
        doneFrom ??= n;
        return;
      }
      flushDone(n - 1);
      if (AT_WORK.includes(m.state)) return;
      const repoNote = m.repo && m.repo !== project.repo ? ` [${m.repo}]` : '';
      const state = m.state === 'landed' ? 'landed, waiting for Beta' : m.state;
      lines.push(
        `${n}. ${title(m.stepId)}${repoNote} — ${state}${m.state === 'failed' ? stoppedWhy(m) : ''}`,
      );
      if (byHandShown && m.byHand) lines.push(`   By hand: ${cut(m.byHand, 200)}`);
    });
    flushDone(project.milestones.length);
  }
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
  if (project.decisions.length) {
    // The newest few, each with its level: small (logged), council, or the person's.
    const shown = project.decisions.slice(-DECISIONS_SHOWN);
    lines.push(`Decisions (${project.decisions.length}):`);
    for (const d of shown) lines.push(`- ${d.level}: ${cut(d.title, 80)} → ${cut(d.choice ?? '', 80)}`);
  }
  return cut(lines.join('\n'), PROJECT_SUMMARY_MAX);
}

/** The task list of the builder or reviewer at work on the project's step now, as the pass last read it. */
async function tasksOf(db: Db, project: ProjectRow): Promise<HandoffPlanStep[]> {
  const m = cardMilestone(project);
  if (!m || project.state !== 'running') return [];
  const [launch] = await db
    .select({ connectionId: projectLaunches.connectionId, threadId: projectLaunches.threadId })
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, project.id),
        eq(projectLaunches.milestoneId, m.stepId),
        isNotNull(projectLaunches.threadId),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    )
    .orderBy(desc(projectLaunches.sentAt))
    .limit(1);
  return launch?.threadId ? (workOf(launch.connectionId, launch.threadId)?.tasks ?? []) : [];
}

/**
 * Settings → Software development while it is on, with the own choices of the project's code project over them (so the
 * interview reads who would build each stage there), else null.
 */
async function softwareOf(
  db: Db,
  project: Pick<ProjectRow, 'burrowId' | 'connectionId' | 't3ProjectId' | 'repo'>,
): Promise<SoftwareSetup | null> {
  const s = await loadSoftware(db, project.burrowId);
  if (!s?.on) return null;
  const own = project.t3ProjectId
    ? (await overridesByT3(db, project.connectionId, [project.t3ProjectId])).get(project.t3ProjectId)
    : null;
  return withProjectOverrides(s.setup, own, project.repo);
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
  const councilIds = project.milestones
    .filter((x) => AT_WORK.includes(x.state))
    .flatMap((x) => x.councils.flatMap((c) => (c.councilId ? [c.councilId] : [])));
  const woke = wakeId ? eventOfWake(project, wakeId) : null;
  // The step's pictures offered to this wake go with its event.
  const pictures = woke && wakeId ? await picturesLine(db, wakeId) : null;
  const event = woke ? cut([woke, pictures].filter(Boolean).join('\n'), PROJECT_EVENT_MAX) : null;
  return {
    projectId: project.id,
    state: project.state,
    ...(councilIds?.length ? { councilIds } : {}),
    summary: projectSummary(project, titles, await softwareOf(db, project), await tasksOf(db, project)),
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

/**
 * The project thread a turn's top-level post into its own conversation belongs in, or null. A project's turn that
 * posts without a thread would put its question where the person's answer can't reach the project, so the post goes
 * into the project's thread: an open project's, or the one whose closing word a project wake writes.
 */
export async function projectThreadForPost(
  db: Db,
  dispatch: { trigger: string; burrowId: string; conversationId: string; threadRootId: string | null },
  conversationId: string,
): Promise<string | null> {
  if (!dispatch.threadRootId || conversationId !== dispatch.conversationId) return null;
  const [row] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, dispatch.burrowId),
        eq(projects.conversationId, conversationId),
        eq(projects.threadRootId, dispatch.threadRootId),
        dispatch.trigger === 'project' ? undefined : isNull(projects.endedAt),
      ),
    )
    .limit(1);
  return row ? dispatch.threadRootId : null;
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
    .select({ software: burrows.software })
    .from(burrows)
    .where(eq(burrows.id, dispatch.burrowId));
  if (!projectsOn(burrow)) return null;
  const project =
    (await projectOfChatThread(db, dispatch.burrowId, dispatch.conversationId, dispatch.threadRootId)) ??
    (dispatch.trigger === 'project' ? await finishedFor(db, dispatch) : null);
  return project
    ? projectContext(db, project, dispatch.trigger === 'project' ? dispatch.id : undefined)
    : null;
}

/** A new /code prompt names its destination even before the project has a brief. */
export async function projectMemoryOfTurn(
  db: Db,
  turn: {
    burrowId: string;
    conversationId: string;
    threadRootId: string | null;
    agentId: string;
    messageId: string | null;
  },
): Promise<string | null> {
  const prompt = turn.messageId
    ? await promptOptionsOf(db, turn.burrowId, turn.messageId, turn.agentId)
    : null;
  if (prompt)
    return projectMemoryForWork(db, {
      burrowId: turn.burrowId,
      connectionId: prompt.connectionId,
      t3ProjectId: prompt.projectId,
    });
  const project = await projectOfChatThread(db, turn.burrowId, turn.conversationId, turn.threadRootId);
  return project ? projectMemoryForWork(db, project) : null;
}

/** The project that just ended in a thread, when this turn is the wake for its closing word. */
async function finishedFor(
  db: Db,
  dispatch: { id: string; burrowId: string; conversationId: string; threadRootId: string | null },
): Promise<ProjectRow | null> {
  if (!dispatch.threadRootId) return null;
  const [row] = await db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, dispatch.burrowId),
        eq(projects.conversationId, dispatch.conversationId),
        eq(projects.threadRootId, dispatch.threadRootId),
        isNotNull(projects.endedAt),
      ),
    )
    .orderBy(desc(projects.endedAt))
    .limit(1);
  return row?.milestones.some((m) => m.handoffs['woke:finished'] === dispatch.id) ? row : null;
}
