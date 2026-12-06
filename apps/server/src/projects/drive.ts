/**
 * Running an approved project, each watcher pass (docs/decisions/projects.md): the end of each lead's run is read once
 * (its report decides: a stage's review and checks, the landing check, or a failed try), the stage at work moves on
 * (`stages.ts`), a milestone at the gate or landing moves on, the next milestone starts when the one before it landed, and the milestone at work gets its lead. Only while projects
 * are on and the project runs; the daily cap, the tries and the person's yes are the record's to enforce.
 */
import type { SoftwareModel } from '@whombat/core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { leadName, placeArgs } from '../council/run';
import {
  catalogConnections,
  type ProjectLaunchRow,
  type ProjectMilestone,
  type ProjectRow,
  plans,
  projectLaunches,
} from '../db/schema/index';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { chooseModel, modelWords, t3Caps } from '../software/choose';
import { readLastAnswer } from '../t3code/answer';
import { mergeSteps, shownSteps } from '../t3code/handoff';
import { launchTitle, needsOf, stateArgs, threadStateOf } from '../t3code/threads';
import { callT3 } from '../things/kinds/business/t3code';
import { signedOut } from '../things/kinds/business/t3code-signin';
import { stopThreads } from './approvals';
import {
  attemptOf,
  launchRefused,
  leadActive,
  leadReported,
  nextMilestone,
  pauseProject,
  startMilestone,
} from './commands';
import { councilsPending } from './councils';
import { followLanding, landingOnMain, runGate, sensitiveFor } from './gate';
import { launchProjectThread, projectCommit, send, stillWorking } from './launch';
import { modelNoted } from './model-note';
import { stageSetup } from './models';
import { sendBundle } from './questions';
import {
  leadReportOf,
  loadProject,
  milestoneOf,
  milestoneRepo,
  milestoneT3ProjectId,
  stageDone,
  stageKey,
  stageLine,
  stageTriesOf,
} from './record';
import { roadmapApproved } from './roadmap';
import { driveStage, previousDone, stageWork } from './stages';
import { stepNumber } from './tell';
import { wakeFor } from './wake';

/** A lead at work is noted as active at most this often. */
const ACTIVE_NOTE_MS = 5 * 60_000;

async function connectionOf(services: Services, id: string | null): Promise<CatalogConnectionRow | null> {
  if (!id) return null;
  const [row] = await services.db.select().from(catalogConnections).where(eq(catalogConnections.id, id));
  return (row as CatalogConnectionRow | undefined) ?? null;
}

const BRIEF_LINES: [keyof ProjectRow['brief'], string][] = [
  ['goal', 'Goal'],
  ['audience', 'For'],
  ['outOfScope', 'Out of scope'],
  ['constraints', 'Constraints'],
  ['design', 'Design'],
  ['success', 'Success'],
];

/** The lead's brief for a milestone: the step, the project's brief, its stages and the rules of landing. Pure. */
export function leadBrief(
  project: Pick<ProjectRow, 'title' | 'brief' | 'milestones' | 'sensitive' | 'repo'>,
  m: ProjectMilestone,
  stepTitle: string,
  attempt: number,
): string {
  const sensitive = sensitiveFor(project, m);
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  const done = m.stages.flatMap((s) => {
    const c = stageDone(m, s);
    return c ? [`${s} (commit ${c})`] : [];
  });
  const resumeCommit =
    typeof m.handoffs[stageKey(stage, 'ResumeCommit')] === 'string'
      ? (m.handoffs[stageKey(stage, 'ResumeCommit')] as string)
      : null;
  const fixDetail =
    typeof m.handoffs.fixDetail === 'string' && m.handoffs.fixDetail.trim()
      ? m.handoffs.fixDetail.trim()
      : null;
  const retry = !resumeCommit && (stageTriesOf(m, stage) > 0 || (attempt > 1 && !done.length));
  return [
    `You lead step ${stepNumber(project, m.stepId)} of “${project.title}”, a project Whombat runs for its person: ${stepTitle}.`,
    `Done when: ${m.doneCheck}`,
    ...(m.uses ? [`Build on: ${m.uses}`] : []),
    `Stages, in this order: ${m.stages.join(', ')}.`,
    ...(done.length ? [`Done already, build on them: ${done.join(', ')}.`] : []),
    ...(resumeCommit
      ? [
          `An earlier builder worked on the ${stage} stage up to commit ${resumeCommit}, which is where your worktree starts. Continue from that commit — do not rewrite from scratch.`,
          ...(fixDetail ? [`Fix these remaining issues from the last check/review:\n${fixDetail}`] : []),
        ]
      : retry
        ? [`This is try ${attempt}: an earlier try didn't finish.`]
        : []),
    '',
    'The project:',
    ...BRIEF_LINES.flatMap(([k, name]) => (project.brief[k] ? [`${name}: ${project.brief[k]}`] : [])),
    '',
    'Rules:',
    '- Work in this worktree on its own branch. Commit, and push the branch to GitHub.',
    '- Open one draft pull request for the branch after the first push, so the repository’s checks run on each commit. Never merge it.',
    '- One stage at a time. After each, push and stop: a second reviewer looks at that commit and Whombat reads its checks, then tells you to go on or what to fix. Nobody approves stages by hand: decide what the brief leaves open yourself and say what you chose.',
    '- Never land, merge or push to the default branch yourself: Whombat reads the whole branch first and tells you when to land. You land with the repository’s own landing command; when the repository has none set up yet (a new repository), set it up in your first stage the way its other repositories do, so the landing can run.',
    '- If the done check includes physical hardware or a multi-day live run (such as flashing a USB installer onto a real machine or observing live data for a week), build, test and verify everything that can be automated in the repository (scripts, automated checks, VM/simulated tests, and a short verification runbook), push that commit, and note in your report what remains for the person on the real hardware.',
    ...(sensitive.files.length
      ? [
          `- These files are sensitive: ${sensitive.files.join(', ')}. Change them only where this step needs it and say what you changed there and why: the reviewer checks those changes line by line.`,
        ]
      : []),
    ...(sensitive.rules.length
      ? ['- These rules always hold:', ...sensitive.rules.map((r) => `  - ${r}`)]
      : []),
    "- If you can't finish, say why in a few lines and end without a stage line.",
    '',
    `Start with this stage. ${stageWork(m, stage)}`,
    `When it is pushed, stop and end with a line of its own: ${stageLine(stage)}`,
  ].join('\n');
}

/** The commit that brought `commit` to the default branch, else null. */
async function landedHead(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  commit: string,
  mainSeen: string | null,
): Promise<string | null> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return null;
  return githubScope.run({ burrowId: project.burrowId }, async () => {
    const [head] = await adapter.listCommits(repo, { limit: 1 });
    return head ? landingOnMain(adapter, repo, commit, head.sha, mainSeen) : null;
  });
}

/**
 * The full id of a commit a lead named by a short one, as GitHub has it; the id as named when GitHub doesn't have it
 * (its check says so), and null when GitHub didn't answer: the report is read again on the next pass.
 */
async function fullSha(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  commit: string,
): Promise<string | null> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo || commit.length >= 40) return commit;
  try {
    const [c] = await githubScope.run({ burrowId: project.burrowId }, () =>
      adapter.listCommits(repo, { sha: commit, limit: 1 }),
    );
    return c?.sha.toLowerCase().startsWith(commit) ? c.sha.toLowerCase() : commit;
  } catch {
    return null;
  }
}

/** Short plain-word summary of the latest steps in a T3 Code thread read. */
function activitySummary(body: unknown): string | null {
  const steps = shownSteps(mergeSteps([], body));
  if (!steps.length) return null;
  const text = steps
    .slice(-2)
    .map((s) => s.text)
    .join(' · ');
  return text.length > 200 ? `${text.slice(0, 199).trimEnd()}…` : text;
}

/** Reads a lead's thread; once a run ended, its report goes to the record (each run once). */
async function readLead(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  launch: ProjectLaunchRow,
): Promise<void> {
  const m = milestoneOf(project, launch.milestoneId);
  if (!m || !launch.threadId) return;
  const knownItems = typeof m.handoffs.items === 'number' ? m.handoffs.items : 0;
  const raw = await callT3(
    services,
    connection,
    't3_thread_read',
    stateArgs(launch.threadId, knownItems),
    'things.read',
  );
  const state = threadStateOf(raw);
  if (!state) return;
  const needs = needsOf(state);
  if (needs.kind !== 'ended') {
    // Work going on is a job event: a long run isn't a stall. Noted at most every few minutes.
    const at = typeof m.handoffs.eventAt === 'string' ? Date.parse(m.handoffs.eventAt) : 0;
    const activity = activitySummary(raw);
    const moved = state.items !== m.handoffs.items || (activity !== null && activity !== m.handoffs.activity);
    if ((moved || !m.handoffs.progressAt) && services.clock().getTime() - at >= ACTIVE_NOTE_MS)
      await services.pipeline.commit(
        leadActive,
        { projectId: project.id, stepId: m.stepId, items: state.items, ...(activity ? { activity } : {}) },
        projectCommit(project),
      );
    return;
  }
  const runId = needs.runId ?? '-';
  if (m.handoffs.leadRun === runId) return;
  // A lead waiting on its own tests or helpers hasn't answered yet: its report comes in the run they start.
  if (await stillWorking(services, connection, launch.threadId)) return;
  const answer = await readLastAnswer(services, connection, launch.threadId, state.items);
  let report = leadReportOf(answer);
  // Told to land, it didn't say what landed: when the default branch holds the approved commit, it landed all the
  // same, and what landed is checked rather than the work done again.
  if (report.kind === 'none' && m.state === 'landing' && m.approvedCommit) {
    const seen = typeof m.handoffs.mainSeen === 'string' ? m.handoffs.mainSeen : null;
    const head = await landedHead(services, project, m, m.approvedCommit, seen);
    if (head) report = { kind: 'landed', commit: head };
  }
  // GitHub answers some reads only for the full id, so a short one is kept as GitHub has it.
  if (report.kind !== 'none') {
    const full = await fullSha(services, project, m, report.commit);
    if (!full) return;
    report = { ...report, commit: full };
  }
  // What the lead said is kept only when it didn't finish what it was told: the person hears why.
  const unfinished = report.kind === 'none' || (m.state === 'landing' && report.kind !== 'landed');
  const said = unfinished ? answer?.trim().slice(0, 2000) : undefined;
  await services.pipeline.commit(
    leadReported,
    { projectId: project.id, stepId: m.stepId, runId, report, ...(said ? { detail: said } : {}) },
    projectCommit(project),
  );
}

async function stepTitles(services: Services, project: ProjectRow): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  if (!project.planId) return titles;
  const [plan] = await services.db
    .select({ steps: plans.steps })
    .from(plans)
    .where(eq(plans.id, project.planId));
  for (const s of plan?.steps ?? []) titles.set(s.id, s.title);
  return titles;
}

/**
 * Whether an earlier lead of the milestone still works (Cancel told it to stop, but the word may not have reached it):
 * it is told again, under the same request id, and the next lead waits for it to settle.
 */
async function earlierLeadWorks(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<boolean> {
  const [prev] = await services.db
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, project.id),
        eq(projectLaunches.milestoneId, m.stepId),
        eq(projectLaunches.kind, 'lead'),
        eq(projectLaunches.state, 'ended'),
      ),
    )
    .orderBy(desc(projectLaunches.sentAt))
    .limit(1);
  if (!prev) return false;
  if (!prev.threadId) {
    // Cancel ended it before T3 Code answered: it may have started all the same. Asked again under the same id, T3
    // Code gives back that thread (which is told to stop) or says it started none; the next lead waits until it knows.
    // Only on the sign-in it went out on: on another, T3 Code doesn't know the id and would start it anew.
    if (prev.answeredAt || !project.connectionId || prev.credentialVersion !== connection.credentialVersion)
      return false;
    const out = await send(services, project, project.connectionId, prev.requestId, prev.call);
    return out.status !== 'refused';
  }
  // T3 Code not reachable now: wait rather than start a lead beside one that may still work.
  if (!(await stillWorking(services, connection, prev.threadId).catch(() => true))) return false;
  await stopThreads(services, project, [prev]);
  return true;
}

/** Starts the lead of the milestone at work when it has none. */
async function lead(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<void> {
  const t3ProjectId = milestoneT3ProjectId(project, m);
  if (!t3ProjectId) return;
  const [live] = await services.db
    .select({ requestId: projectLaunches.requestId })
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, project.id),
        eq(projectLaunches.kind, 'lead'),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    )
    .limit(1);
  if (live) return;
  if (await earlierLeadWorks(services, connection, project, m)) return;
  const attempt = Math.max(1, attemptOf(m));
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  // Who builds this stage, as the milestone's copy of Settings says and T3 Code runs now.
  const k = stageSetup(m, stage);
  const choice = chooseModel(
    k.builder,
    k.fallback,
    k.builder ? await t3Caps(services, project.burrowId) : null,
  );
  if (choice.use === 'wait') {
    await services.pipeline.commit(
      pauseProject,
      { projectId: project.id, why: 'model', stepId: m.stepId },
      projectCommit(project),
    );
    return;
  }
  if (
    (choice.use === 'model' && choice.fellBack && choice.builder) ||
    (choice.use === 'default' && choice.why === 'gone')
  )
    await services.pipeline.commit(
      modelNoted,
      choice.use === 'model'
        ? {
            projectId: project.id,
            stepId: m.stepId,
            stage,
            notice: 'project.model.fellBack',
            builder: modelWords(choice.builder as SoftwareModel),
            fallback: choice.label,
          }
        : {
            projectId: project.id,
            stepId: m.stepId,
            stage,
            notice: 'project.model.gone',
            builder: modelWords(choice.saved as SoftwareModel),
          },
      projectCommit(project),
    );
  const title = (await stepTitles(services, project)).get(m.stepId) ?? project.title;
  const resumeCommit =
    typeof m.handoffs[stageKey(stage, 'ResumeCommit')] === 'string'
      ? (m.handoffs[stageKey(stage, 'ResumeCommit')] as string)
      : null;
  const baseRef = resumeCommit || (m.stage && previousDone(m, m.stage)) || 'origin/HEAD';
  const out = await launchProjectThread(services, project, {
    milestoneId: m.stepId,
    stage,
    attempt,
    kind: 'lead',
    call: {
      // Continue from the last pushed commit on a handover/resume, else from what passed before.
      ...placeArgs({
        kind: 'worktree',
        projectId: t3ProjectId,
        baseRef,
      }),
      title: launchTitle(await leadName(services.db, project.agentId), title),
      message: leadBrief(project, m, title, attempt),
      // Nobody is there to approve its commands: a narrower mode stalls on the first one.
      runtimeMode: 'full-access',
      ...(choice.use === 'model' ? { modelSelection: choice.selection } : {}),
    },
  });
  // T3 Code said no: a failed try, and the next lead goes out under a new id.
  if (out.status === 'refused')
    await services.pipeline.commit(
      launchRefused,
      { projectId: project.id, stepId: m.stepId, kind: 'lead' },
      projectCommit(project),
    );
}

/** One pass over one running project. */
async function driveOne(services: Services, start: ProjectRow): Promise<void> {
  const connection = await connectionOf(services, start.connectionId);
  if (!connection) return;
  if (connection.status !== 'active') {
    await services.pipeline.commit(
      pauseProject,
      { projectId: start.id, why: 'signin' },
      projectCommit(start),
    );
    return;
  }
  const reload = () => loadProject(services.db, start.burrowId, start.id);
  try {
    const leads = await services.db
      .select()
      .from(projectLaunches)
      .where(
        and(
          eq(projectLaunches.projectId, start.id),
          eq(projectLaunches.kind, 'lead'),
          eq(projectLaunches.state, 'started'),
        ),
      );
    for (const l of leads) await readLead(services, connection, start, l);
    let project = await reload();
    // Nothing starts or goes on without the roadmap's approval as it stands now.
    if (project?.state !== 'running' || !roadmapApproved(project)) return;
    const titles = await stepTitles(services, project);
    for (const m of project.milestones) {
      if (m.state === 'running')
        await driveStage(services, connection, project, m, titles.get(m.stepId) ?? project.title);
      // A Go ahead asked at the gate on a record from before doesn't hold it: the gate withdraws that ask.
      else if (
        m.state === 'gate' &&
        typeof m.handoffs.ready === 'string' &&
        !(await councilsPending(services.db, m))
      )
        await runGate(services, connection, project, m);
      else if (m.state === 'landing') await followLanding(services, connection, project, m);
    }
    project = await reload();
    if (project?.state !== 'running') return;
    const next = nextMilestone(project);
    if (next) {
      await services.pipeline.commit(
        startMilestone,
        { projectId: project.id, stepId: next.stepId },
        projectCommit(project),
      );
      project = await reload();
      if (project?.state !== 'running') return;
    }
    const atWork = project.milestones.find((m) => m.state === 'running');
    if (atWork) await lead(services, connection, project, atWork);
    // Questions for the person go out together, at most once a day; then the agent hears of what happened.
    if (project.questions.some((q) => q.bundle === null && q.answer === null))
      await services.pipeline.commit(sendBundle, { projectId: project.id }, projectCommit(project));
    const fresh = await reload();
    if (fresh?.state === 'running') await wakeFor(services, fresh);
  } catch (err) {
    if (signedOut(err)) {
      await services.pipeline.commit(
        pauseProject,
        { projectId: start.id, why: 'signin' },
        projectCommit(start),
      );
      return;
    }
    throw err;
  }
}

/** Each watcher pass: every running project of a Whombat with projects on. */
export async function driveProjects(services: Services, open: readonly ProjectRow[]): Promise<void> {
  for (const project of open) {
    if (project.state !== 'running') continue;
    await driveOne(services, project).catch((err: unknown) =>
      services.log.warn(
        { projectId: project.id, err: err instanceof Error ? err.name : 'error' },
        'project: a pass could not run',
      ),
    );
  }
}
