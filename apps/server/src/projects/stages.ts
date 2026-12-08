/**
 * A milestone's stages, each watcher pass (docs/decisions/projects.md): one lead works through them in order and stops
 * after each with the commit it pushed. Whombat has a second T3 Code thread review that commit, reads the repository's
 * checks on it (for the optimisation stage, the named check's number before and after), and then tells the same lead to
 * go on, or what to fix. Nothing here waits for the person: they approved the roadmap.
 */
import { eq } from 'drizzle-orm';
import { actionsRunOf } from '../automations/merge';
import type { CatalogConnectionRow } from '../connections/types';
import { placeArgs } from '../council/run';
import {
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
} from '../db/schema/index';
import type { GhCheckRun, GhCommitStatus } from '../github/adapter';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { chooseReviewer, t3Caps } from '../software/choose';
import { reviewLines, withReviewers } from '../software/review';
import { readLastAnswer } from '../t3code/answer';
import { mergeSteps, shownSteps } from '../t3code/handoff';
import { launchTitle, needsOf, stateArgs, threadStateOf } from '../t3code/threads';
import { callT3 } from '../things/kinds/business/t3code';
import { checksRerun, stageChecked } from './checked';
import {
  launchRefused,
  leadActive,
  leadTold,
  pauseProject,
  resumeProject,
  reviewReported,
  stageAdvance,
} from './commands';
import { leadThread, sensitiveFor } from './gate';
import { answerQuestions, launchProjectThread, projectCommit, stillWorking } from './launch';
import { stageSetup } from './models';
import {
  checkNumber,
  hasVerdict,
  loadProject,
  milestoneOf,
  milestoneRepo,
  milestoneT3ProjectId,
  needsChecks,
  projectRequestId,
  REVIEW_FAILED,
  REVIEW_PASSED,
  rerunsOf,
  reviewOf,
  sendRequestId,
  stageDone,
  stageKey,
  stageLine,
  stageWaits,
  targetMet,
} from './record';
import { stepNumber } from './tell';
import type { StageFail } from './tries';

/**
 * How long after the lead handed a commit on its checks may still turn up: with none by then the repository has none to
 * wait for (or they never started); with some that passed, a required one that never started no longer holds the stage.
 */
export const NO_CHECKS_MS = 30 * 60_000;

/** How long a lead or reviewer waiting on its own long command counts as working while its thread shows nothing new. */
export const OWN_WAIT_MS = 2 * 3600_000;

/** How long to wait before asking GitHub again whether an open pull request for a commit has merge conflicts. */
const CONFLICT_RECHECK_MS = 2 * 60_000;

/** Shorter retry while GitHub is still computing `mergeableState` (`unknown`). */
const CONFLICT_UNKNOWN_MS = 30_000;

/** Per-server cooldown per `(repo, commit)` so waiting on checks doesn't hammer GitHub every watcher pass. */
const conflictCheckedUntil = new WeakMap<Services, Map<string, number>>();

/** Conclusions of a check run that GitHub's side ended rather than the code: it runs once more before it counts. */
const STOPPED = ['cancelled', 'timed_out', 'startup_failure', 'stale'];

/** Conclusions that mean a check failed on the code. */
const RED = ['failure', 'action_required'];

/** What each stage is for, as the lead and the reviewer read it. Pure. */
export function stageWork(m: ProjectMilestone, s: ProjectStage): string {
  const fixed = (e: ProjectStage, what: string) => {
    const c = stageDone(m, e);
    return c ? ` against the approved ${what} (commit ${c})` : '';
  };
  switch (s) {
    case 'design':
      return 'Design: commit the mockups to the repository (HTML or pictures, where the repository keeps its designs). Once it passes review, the frontend is built against exactly that commit.';
    case 'contract':
      return 'Contract: commit the contract (the schemas, types or API the parts share) with its tests. Once it passes review, the backend is built against exactly that commit.';
    case 'backend':
      return `Backend: build it${fixed('contract', 'contract')}, with tests. The repository’s checks must pass on your commit.`;
    case 'frontend':
      return `Frontend: build it${fixed('design', 'design')}${fixed('contract', 'contract')}, with tests. The repository’s checks must pass on your commit.`;
    case 'optimisation': {
      const c = m.check;
      return c
        ? `Optimisation: improve what the check “${c.name}” measures. Its summary prints a number, which must reach ${c.target} (${c.better} is better); Whombat reads it before and after your commit.`
        : 'Optimisation: make it measurably faster or smaller, with tests. The repository’s checks must pass on your commit.';
    }
  }
}

const FAIL_WORDS: Record<StageFail, string> = {
  order: 'you reported a stage that isn’t at work now; do only the stage Whombat names',
  review: 'the second reviewer found problems',
  ci: 'the repository’s checks failed on your commit',
  conflict:
    'the pull request has merge conflicts with its base branch, so GitHub’s checks won’t run: merge the base branch into your branch, resolve the conflicts and push',
  target: 'the check didn’t reach its target',
  no_number: 'the check printed no number',
  no_check: 'the named check never ran on your commit',
  stopped: 'GitHub cancelled or timed out a check on your commit, twice',
  unknown: 'GitHub doesn’t have that commit: push it',
  base: 'your commit doesn’t build on the stage that passed before it: start from that commit',
  landing: 'the landing didn’t go through',
  unfinished: 'the run ended without finishing the stage',
  refused: 'T3 Code didn’t start the work',
  gone: 'GitHub doesn’t have the commit to land',
  stalled: 'the earlier builder had no news for six hours: start from its last pushed commit',
};

/** What the lead is sent for the record's `tell`: the next stage, or what to fix. Pure. */
export function tellMessage(m: ProjectMilestone, tell: string): string | null {
  const [what, stage] = tell.split(':') as [string, ProjectStage | undefined];
  if (!stage) return null;
  if (what === 'go')
    return [
      `The stage before passed. Go on with the next stage now, on the same branch.`,
      stageWork(m, stage),
      `When it is pushed, stop and end with a line of its own: ${stageLine(stage)}`,
    ].join('\n');
  if (what === 'fix') {
    const why = FAIL_WORDS[(m.handoffs.fixWhy as StageFail) ?? 'review'] ?? FAIL_WORDS.review;
    const detail = typeof m.handoffs.fixDetail === 'string' ? m.handoffs.fixDetail : '';
    // What blocked the landing is fixed on the branch, and nothing else; the work that passed stays as it is.
    if (m.handoffs.fixWhy === 'landing')
      return [
        'The landing didn’t go through. What you said:',
        ...(detail ? ['', detail, ''] : []),
        'Fix what blocked it on the same branch: only that, nothing else changes. When the repository has no landing set up yet (a new repository), set it up the way its other repositories do. If nothing in the branch needs to change, hand on the same commit again.',
        `Then push, stop and end with a line of its own: ${stageLine(stage)}`,
        'Whombat checks that commit and tells you to land again.',
      ].join('\n');
    // A check GitHub's runners stopped says nothing about the code: run it again rather than change what passed review.
    if (m.handoffs.fixWhy === 'stopped')
      return [
        `The ${stage} stage’s checks didn’t finish: GitHub cancelled or timed out ${detail || 'a check'} on your commit, also when Whombat ran it again.`,
        'That is GitHub’s side, not your code. Run the failed jobs again (`gh run rerun <run id> --failed`) and change nothing unless they then fail for real.',
        `Then hand on the same commit, or your fix, and end with a line of its own: ${stageLine(stage)}`,
        'The same commit goes straight to the checks: its review stays.',
      ].join('\n');
    return [
      `The ${stage} stage didn’t pass: ${why}.`,
      ...(detail ? ['', detail, ''] : []),
      'Fix it on the same branch and push.',
      `Then stop and end with a line of its own: ${stageLine(stage)}`,
    ].join('\n');
  }
  return null;
}

/** The second reviewer's brief for a stage's commit: read only, with the discipline checklist. Pure. */
export function reviewBrief(
  project: Pick<ProjectRow, 'title' | 'repo' | 'milestones' | 'sensitive'>,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  stepTitle: string,
  round = 1,
): string {
  const sensitive = sensitiveFor(project, m);
  const prevFindings =
    round > 1 && m.handoffs.fixWhy === 'review' && typeof m.handoffs.fixDetail === 'string'
      ? m.handoffs.fixDetail.trim()
      : '';
  return [
    `You are the second reviewer of the ${s} stage of step ${stepNumber(project, m.stepId)} of “${project.title}”: ${stepTitle}.`,
    `Your worktree starts at commit ${commit}; if it doesn’t, fetch and check out that commit.`,
    'Read only: never commit, push, land or change any branch. Whombat reads only your verdict.',
    '',
    `What the stage is for: ${stageWork(m, s)}`,
    `Done when (the whole step): ${m.doneCheck}`,
    ...(round > 1
      ? [
          '',
          `This is review round ${round} for this stage.`,
          ...(prevFindings ? [`Previous review asked to fix:\n${prevFindings}`] : []),
          'Check first that any earlier review findings are fixed. Do not fail the review for minor style preferences or fresh nitpicks that were not blocking before — fail only for real bugs, broken tests or builds, spec/contract violations, security or sensitive-file issues, or unfixed items from above.',
          ...(round >= 4
            ? [
                'This stage has already been through several review rounds. Focus strictly on blocking correctness, safety, sensitive files and contract compliance; pass once no real defect remains.',
              ]
            : []),
        ]
      : []),
    '',
    'Checklist:',
    '- The commit does what the stage is for, and only that.',
    '- It follows the fixed versions named above (the approved design and contract), where there are any.',
    '- Tests cover what changed, and they pass when you run them.',
    '- It follows the repository’s own instructions (its CLAUDE.md or AGENTS.md) and decisions.',
    '- No secrets, debug leftovers, commented-out code or unrelated changes.',
    '- If the done check mentions physical hardware or a multi-day live run, verify the code, builds, automated/simulated tests and runbooks; don’t fail solely because the physical step itself can’t be run here.',
    ...(sensitive.files.length
      ? [
          `- Sensitive files (${sensitive.files.join(', ')}): each change there is needed for this stage and right, line by line. Nobody else looks before it lands, so on any doubt it doesn’t pass.`,
        ]
      : []),
    ...(sensitive.rules.length ? ['- These rules hold:', ...sensitive.rules.map((r) => `  - ${r}`)] : []),
    '',
    'List the problems you found, most important first, in a few short lines.',
    `End with a line of its own: ${REVIEW_PASSED} when it may go on, else ${REVIEW_FAILED}.`,
  ].join('\n');
}

async function reviewThread(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  round: number,
): Promise<{ state: string; threadId: string | null } | null> {
  const requestId = projectRequestId({
    projectId: project.id,
    milestoneId: m.stepId,
    stage: s,
    attempt: round,
    kind: 'review',
  });
  const [row] = await services.db
    .select({ state: projectLaunches.state, threadId: projectLaunches.threadId })
    .from(projectLaunches)
    .where(eq(projectLaunches.requestId, requestId));
  return row ?? null;
}

/** Whether GitHub has the commit; null when there is no GitHub to ask. */
async function known(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  commit: string,
): Promise<boolean | null> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return null;
  return githubScope.run(
    { burrowId: project.burrowId },
    async () => !!(await adapter.commitParents(repo, commit)),
  );
}

/** The commit the stage before this one handed on, if any. Pure. */
export function previousDone(
  m: Pick<ProjectMilestone, 'stages' | 'handoffs'>,
  s: ProjectStage,
): string | null {
  return (
    m.stages
      .slice(0, m.stages.indexOf(s))
      .reverse()
      .map((e) => stageDone(m, e))
      .find((c): c is string => !!c) ?? null
  );
}

/** Whether `commit` holds `base`; true when there is no GitHub to ask (the review and checks still look). */
async function holds(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  base: string,
  commit: string,
): Promise<boolean> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return true;
  return githubScope.run({ burrowId: project.burrowId }, async () => {
    const status = await adapter.compareStatus(repo, base, commit);
    return status === 'ahead' || status === 'identical';
  });
}

/** Whether the default branch holds the commit already; null when there is no GitHub to ask. */
async function onDefaultBranch(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  commit: string,
): Promise<boolean | null> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return null;
  return githubScope.run({ burrowId: project.burrowId }, async () => {
    const [head] = await adapter.listCommits(repo, { limit: 1 });
    if (!head) return null;
    const status = await adapter.compareStatus(repo, commit, head.sha);
    return status === 'ahead' || status === 'identical';
  });
}

/**
 * Notes that a lead or reviewer waits on its own long command: work going on, at most every few minutes, while its
 * thread showed something new within `OWN_WAIT_MS`. A command that hangs longer stops counting as work, so the stall
 * rule can start the work over.
 */
export async function noteWaiting(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  activity: string,
  thread: { id: string; items: number },
): Promise<void> {
  const now = services.clock().getTime();
  const at = typeof m.handoffs.eventAt === 'string' ? Date.parse(m.handoffs.eventAt) : 0;
  if (now - at < 5 * 60_000) return;
  const ownWait = `${thread.id}#${thread.items}`;
  const since = m.handoffs.ownWait === ownWait ? Date.parse(String(m.handoffs.ownWaitSince)) : Number.NaN;
  if (now - since >= OWN_WAIT_MS) return;
  await services.pipeline.commit(
    leadActive,
    {
      projectId: project.id,
      stepId: m.stepId,
      items: typeof m.handoffs.items === 'number' ? m.handoffs.items : 0,
      activity,
      moved: true,
      ownWait,
    },
    projectCommit(project),
  );
}

/** Notes which checks a stage waits on, only when the wording changes, so stuck checks still trigger a stall. */
async function noteCheckWaiting(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  activity: string,
): Promise<void> {
  if (m.handoffs.activity === activity) return;
  await services.pipeline.commit(
    leadActive,
    {
      projectId: project.id,
      stepId: m.stepId,
      items: typeof m.handoffs.items === 'number' ? m.handoffs.items : 0,
      activity,
    },
    projectCommit(project),
  );
}

/** Starts the stage's review once (a thread per handed-on commit), then reads its verdict when its run ended. */
async function review(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  stepTitle: string,
): Promise<void> {
  const round = Number(m.handoffs[stageKey(s, 'Round')] ?? 1);
  const existing = await reviewThread(services, project, m, s, round);
  if (!existing) {
    if ((await known(services, project, m, commit)) === false) {
      await fail(services, project, m, s, commit, 'unknown');
      return;
    }
    // Each stage builds on what passed before it: a commit without it would drop approved work.
    const before = previousDone(m, s);
    if (before && !(await holds(services, project, m, before, commit))) {
      await fail(services, project, m, s, commit, 'base', { detail: before });
      return;
    }
    // A lead lands only on Whombat's word, after the gate: work on the default branch already got there without it.
    if (m.handoffs.earlyOk !== commit && (await onDefaultBranch(services, project, m, commit))) {
      await services.pipeline.commit(
        pauseProject,
        { projectId: project.id, why: 'landed_early', stepId: m.stepId },
        projectCommit(project),
      );
      return;
    }
    const t3ProjectId = milestoneT3ProjectId(project, m);
    if (!t3ProjectId) return;
    // The stage's reviewer as the milestone's copy of Settings names it, else T3 Code's own choice.
    const k = stageSetup(m, s);
    const reviewer = k.reviewers[0] ?? null;
    const caps = reviewer ? await t3Caps(services, project.burrowId) : null;
    const ai = reviewer ? chooseReviewer(reviewer, caps) : null;
    const out = await launchProjectThread(services, project, {
      milestoneId: m.stepId,
      stage: s,
      attempt: round,
      kind: 'review',
      call: {
        ...placeArgs({ kind: 'worktree', projectId: t3ProjectId, baseRef: commit }),
        title: launchTitle('Review', stepTitle),
        // The stage's other reviewers are started by this one, and every one of them must pass.
        message: withReviewers(
          reviewBrief(project, m, s, commit, stepTitle, round),
          reviewLines(k, caps, 'project'),
        ) as string,
        runtimeMode: 'full-access',
        ...(ai?.use === 'model' ? { modelSelection: ai.selection } : {}),
      },
    });
    if (out.status === 'refused')
      await services.pipeline.commit(
        launchRefused,
        { projectId: project.id, stepId: m.stepId, kind: 'review', round, refused: true },
        projectCommit(project),
      );
    return;
  }
  // A review Cancel ended, or one T3 Code refused, has no verdict to read: the same commit gets a new review. A refusal
  // is a failed try; Cancel isn't.
  if (existing.state === 'ended' || existing.state === 'refused') {
    await services.pipeline.commit(
      launchRefused,
      {
        projectId: project.id,
        stepId: m.stepId,
        kind: 'review',
        round,
        refused: existing.state === 'refused',
      },
      projectCommit(project),
    );
    return;
  }
  if (existing.state !== 'started' || !existing.threadId) return;
  const raw = await callT3(
    services,
    connection,
    't3_thread_read',
    stateArgs(existing.threadId, 0),
    'things.read',
  );
  const state = threadStateOf(raw);
  if (!state) return;
  const needs = needsOf(state);
  // A reviewer's question waits for nobody: it is answered as a lead's is.
  if (needs.kind === 'pending' && state.activity.asks)
    await answerQuestions(services, connection, existing.threadId).catch((err: unknown) =>
      services.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'project: a reviewer’s question'),
    );
  if (needs.kind !== 'ended') {
    const at = typeof m.handoffs.eventAt === 'string' ? Date.parse(m.handoffs.eventAt) : 0;
    if (services.clock().getTime() - at >= 5 * 60_000) {
      const steps = shownSteps(mergeSteps([], raw));
      const detail = steps
        .slice(-2)
        .map((x) => x.text)
        .join(' · ');
      const activity = detail ? `Reviewer: ${detail}` : 'Second reviewer checking the commit';
      await services.pipeline.commit(
        leadActive,
        {
          projectId: project.id,
          stepId: m.stepId,
          items: typeof m.handoffs.items === 'number' ? m.handoffs.items : 0,
          activity: activity.slice(0, 200),
        },
        projectCommit(project),
      );
    }
    return;
  }
  // A reviewer waiting on its own long build is work going on, not a stall.
  if (await stillWorking(services, connection, existing.threadId)) {
    await noteWaiting(services, project, m, 'Second reviewer waiting on its own long build', {
      id: existing.threadId,
      items: state.items,
    });
    return;
  }
  const answer = await readLastAnswer(services, connection, existing.threadId, state.items);
  // A run that ended without a verdict line (it crashed, or was stopped) said nothing about the commit: the same
  // commit gets a new review, counted as a hard try, rather than the builder fixing findings nobody wrote.
  if (!hasVerdict(answer)) {
    await services.pipeline.commit(
      launchRefused,
      { projectId: project.id, stepId: m.stepId, kind: 'review', round, refused: true, why: 'no_verdict' },
      projectCommit(project),
    );
    return;
  }
  const { passed, findings } = reviewOf(answer);
  await services.pipeline.commit(
    reviewReported,
    { projectId: project.id, stepId: m.stepId, stage: s, commit, passed, findings },
    projectCommit(project),
  );
}

async function fail(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  why: Exclude<StageFail, 'order' | 'review'>,
  more: { detail?: string; before?: number | null; after?: number | null; base?: string } = {},
): Promise<void> {
  await services.pipeline.commit(
    stageChecked,
    { projectId: project.id, stepId: m.stepId, stage: s, commit, ok: false, why, ...more },
    projectCommit(project),
  );
}

/** A commit status that failed. */
const RED_STATUS = ['failure', 'error'];

const finished = (r: GhCheckRun) => r.status === 'completed';
const isRed = (r: GhCheckRun) => finished(r) && RED.includes(r.conclusion ?? '');
const isStopped = (r: GhCheckRun) => finished(r) && STOPPED.includes(r.conclusion ?? '');

/** What the checks on a commit say so far. */
export interface CheckVerdict {
  /** Each check run by its newest run of that name. */
  runs: GhCheckRun[];
  /** Checks that failed on the code, by name: a finished one counts at once, whatever still runs beside it. */
  red: string[];
  /** Finished check runs GitHub's side ended (cancelled, timed out, never started): they run once more first. */
  stopped: GhCheckRun[];
  /** Checks still running, by name. */
  pending: string[];
  /** How many passed. */
  passed: number;
  /** Every check that reported on the commit, by name. */
  reported: Set<string>;
}

/** The checks on a commit, one verdict for every reader: a check run again counts by its newest run. Pure. */
export function checkVerdict(
  all: readonly GhCheckRun[],
  statuses: readonly Pick<GhCommitStatus, 'context' | 'state'>[],
): CheckVerdict {
  const runs = [...new Map([...all].sort((a, b) => a.id - b.id).map((r) => [r.name, r] as const)).values()];
  return {
    runs,
    red: [
      ...runs.filter(isRed).map((r) => r.name),
      ...statuses.filter((x) => RED_STATUS.includes(x.state)).map((x) => x.context),
    ],
    stopped: runs.filter(isStopped),
    pending: [
      ...runs.filter((r) => !finished(r)).map((r) => r.name),
      ...statuses.filter((x) => x.state === 'pending').map((x) => x.context),
    ],
    passed:
      runs.filter((r) => finished(r) && !isRed(r) && !isStopped(r)).length +
      statuses.filter((x) => x.state === 'success').length,
    reported: new Set([...runs.map((r) => r.name), ...statuses.map((x) => x.context)]),
  };
}

/**
 * An open pull request for `commit` whose mergeability is `dirty` (merge conflicts with its base branch). GitHub
 * Actions `pull_request` workflows never start while a pull request conflicts, so a stage must not pass on the checks
 * that did run. Returns null when no conflicting PR matches or GitHub couldn't answer.
 */
async function conflictingPr(
  services: Services,
  adapter: NonNullable<Services['github']['adapter']>,
  repo: string,
  commit: string,
  force = false,
): Promise<{ number: number; baseRef: string } | null> {
  const now = services.clock().getTime();
  let cache = conflictCheckedUntil.get(services);
  if (!cache) {
    cache = new Map();
    conflictCheckedUntil.set(services, cache);
  }
  const key = `${repo.toLowerCase()}@${commit.toLowerCase()}`;
  const until = cache.get(key);
  if (!force && until !== undefined && now < until && until - now <= CONFLICT_RECHECK_MS) return null;
  if (cache.size >= 200) {
    for (const [k, t] of cache) if (t <= now) cache.delete(k);
    if (cache.size >= 500) cache.clear();
  }
  const open = await adapter.openPullRequests(repo, []).catch(() => null);
  if (!open?.modified) {
    cache.set(key, now + CONFLICT_RECHECK_MS);
    return null;
  }
  const sha = commit.toLowerCase();
  const matches = open.data.filter((pr) => pr.headSha.toLowerCase() === sha);
  let unknown = false;
  for (const pr of matches) {
    const full = await adapter.getPullRequest(repo, pr.number).catch(() => null);
    if (full?.state !== 'open' || full.headSha.toLowerCase() !== sha) continue;
    if (full.mergeableState === 'dirty') {
      cache.delete(key);
      return { number: full.number, baseRef: full.baseRef };
    }
    if (!full.mergeableState || full.mergeableState === 'unknown') unknown = true;
  }
  cache.set(key, now + (unknown ? CONFLICT_UNKNOWN_MS : CONFLICT_RECHECK_MS));
  return null;
}

/** An open pull request whose head is `commit`, if any. */
async function openPrForCommit(
  adapter: NonNullable<Services['github']['adapter']>,
  repo: string,
  commit: string,
): Promise<{ number: number; baseRef: string } | null> {
  const open = await adapter.openPullRequests(repo, []).catch(() => null);
  if (!open?.modified) return null;
  const sha = commit.toLowerCase();
  const match = open.data.find((pr) => pr.headSha.toLowerCase() === sha);
  return match ? { number: match.number, baseRef: match.baseRef } : null;
}

/**
 * Projects paused because a required check never reported, from before such a check stopped holding a stage: each
 * carries on by itself, and its checks are read again the way they are now. True when one went on, so the same pass
 * drives it.
 */
export async function resumeCheckPauses(services: Services, open: readonly ProjectRow[]): Promise<boolean> {
  let any = false;
  for (const project of open) {
    if (project.state !== 'paused' || project.pausedWhy !== 'missing_check') continue;
    const res = await services.pipeline
      .commit(resumeProject, { projectId: project.id, onlyWhy: 'missing_check' }, projectCommit(project))
      .catch((err: unknown) => {
        services.log.warn(
          { projectId: project.id, err: err instanceof Error ? err.name : 'error' },
          'project: an old check pause did not go on',
        );
        return null;
      });
    if (res?.status === 'ok' && res.result.resumed) any = true;
  }
  return any;
}

/**
 * Checks GitHub's side stopped on a stage's commit (cancelled, timed out, never started) say nothing about the code:
 * each runs once more, asked once per commit and check, kept on the record so a restart doesn't ask again. Null while
 * that settles; else the checks that still count against the commit: stopped again, never shown again, or ones GitHub
 * wouldn't run again.
 */
async function runStoppedAgain(
  services: Services,
  adapter: NonNullable<Services['github']['adapter']>,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  stopped: readonly GhCheckRun[],
): Promise<string[] | null> {
  const repo = milestoneRepo(project, m) as string;
  const asked = rerunsOf(m, commit);
  const now = services.clock().getTime();
  const lost: string[] = [];
  const ask: GhCheckRun[] = [];
  for (const r of stopped) {
    const was = asked[r.name];
    if (!was) ask.push(r);
    // A newer run of it ended the same way, or the old one is still the newest long after asking.
    else if (was.id !== r.id || now - Date.parse(was.at) >= NO_CHECKS_MS) lost.push(r.name);
  }
  if (lost.length) return lost;
  if (!ask.length) return null;
  const kept = await services.pipeline.commit(
    checksRerun,
    {
      projectId: project.id,
      stepId: m.stepId,
      stage: s,
      commit,
      runs: ask.map((r) => ({ name: r.name, id: r.id })),
    },
    projectCommit(project),
  );
  const mine = new Set(kept.status === 'ok' ? kept.result.ask : []);
  // One ask per workflow run: its failed jobs all run again together.
  const workflows = new Map<number, string[]>();
  for (const r of ask) {
    if (!mine.has(r.name)) continue;
    const id = actionsRunOf(r.url, repo);
    if (id === null) lost.push(r.name);
    else workflows.set(id, [...(workflows.get(id) ?? []), r.name]);
  }
  for (const [id, names] of workflows)
    await adapter.rerunFailedJobs(repo, id).catch((err: unknown) => {
      services.log.warn(
        { projectId: project.id, err: err instanceof Error ? err.name : 'error' },
        'project: GitHub would not run stopped checks again',
      );
      lost.push(...names);
    });
  return lost.length ? lost : null;
}

/**
 * The repository's checks on a stage's commit, one verdict each pass. A check that failed on the code fails the stage at
 * once; one GitHub stopped runs once more first. Once the checks that started all passed, the stage passes when every
 * check the default branch requires reported, or half an hour after it was handed on: a required check that never
 * started doesn't hold it, as the landing enforces what the default branch requires. With no checks at all after that
 * half hour, the repository has none (it requires none) or they never started (the builder looks). The optimisation
 * stage reads its named check's number on the commit and on the version before it.
 */
async function checks(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
): Promise<void> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return;
  await githubScope.run({ burrowId: project.burrowId }, async () => {
    if (!(await adapter.commitParents(repo, commit))) return fail(services, project, m, s, commit, 'unknown');
    // A read GitHub didn't answer is no answer: the stage waits for the next pass, never passes on an empty list.
    const runsOf = async (sha: string) => {
      const res = await adapter.checkRuns(repo, sha, null).catch(() => null);
      return res?.modified ? res.data : null;
    };
    const all = await runsOf(commit);
    // Statuses are the older way a CI reports on a commit: they count as much as check runs.
    const statuses = await adapter.commitStatuses(repo, commit).catch(() => null);
    if (!all || !statuses) return;
    const v = checkVerdict(all, statuses);
    const handedAt = Date.parse(String(m.handoffs[stageKey(s, 'At')] ?? '')) || 0;
    const late = services.clock().getTime() - handedAt >= NO_CHECKS_MS;
    const ok = (more: { before?: number | null; after?: number | null; base?: string } = {}) =>
      services.pipeline.commit(
        stageChecked,
        { projectId: project.id, stepId: m.stepId, stage: s, commit, ok: true, ...more },
        projectCommit(project),
      );
    // Named once the review is done, so the agent tells the person what holds the step rather than guessing; only when
    // the words change, so checks stuck for hours still count as a stall.
    const waiting = async (note: string) => {
      if (stageWaits(m) === 'checks') await noteCheckWaiting(services, project, m, note.slice(0, 200));
    };
    const conflicted = async (force: boolean): Promise<boolean> => {
      const pr = await conflictingPr(services, adapter, repo, commit, force);
      if (!pr) return false;
      await fail(services, project, m, s, commit, 'conflict', {
        detail: `PR #${pr.number} has merge conflicts with ${pr.baseRef}`,
      });
      return true;
    };
    const named = s === 'optimisation' ? m.check : null;
    const namedRun = named ? v.runs.find((r) => r.name === named.name) : undefined;
    const afterOf = (r: GhCheckRun | undefined) =>
      r && finished(r) ? (checkNumber(r.outputSummary) ?? checkNumber(r.outputTitle)) : undefined;
    if (v.red.length)
      return fail(services, project, m, s, commit, 'ci', {
        detail: v.red.join(', '),
        ...(named ? { after: afterOf(namedRun) ?? null } : {}),
      });
    if (v.pending.length) return waiting(`Waiting for checks still running: ${v.pending.join(', ')}`);
    if (v.stopped.length) {
      const lost = await runStoppedAgain(services, adapter, project, m, s, commit, v.stopped);
      if (lost) return fail(services, project, m, s, commit, 'stopped', { detail: lost.join(', ') });
      return waiting(`Running again the checks GitHub stopped: ${v.stopped.map((r) => r.name).join(', ')}`);
    }
    /** Passes once every required check reported, or once the half hour is over with no conflicting pull request. */
    const passWhenDue = async (
      more: { before?: number | null; after?: number | null; base?: string } = {},
    ) => {
      const required = await adapter
        .getRepo(repo)
        .then((r) => adapter.requiredStatusChecks(repo, r.defaultBranch))
        .catch(() => null);
      const missing = required ? required.filter((name) => !v.reported.has(name)) : null;
      if (missing && !missing.length) return ok(more);
      if (await conflicted(late)) return;
      if (late) return ok(more);
      const others = `${v.passed} other check${v.passed === 1 ? '' : 's'} passed`;
      return waiting(
        missing
          ? `Waiting for the required check ${missing.join(', ').slice(0, 100)}: it hasn’t reported yet (${others})`
          : `Waiting to read the repository’s required checks from GitHub (${others})`,
      );
    };
    if (s === 'optimisation') {
      if (!named) return fail(services, project, m, s, commit, 'no_check', { detail: 'no named check' });
      if (!namedRun) {
        if (await conflicted(late)) return;
        return late ? fail(services, project, m, s, commit, 'no_check', { detail: named.name }) : undefined;
      }
      const after = afterOf(namedRun) ?? null;
      if (after === null) return fail(services, project, m, s, commit, 'no_number', { detail: named.name });
      // Before: the version the stage started from, kept once read so it doesn't move: the stage before it, or where
      // the branch left the default branch.
      const kept = m.handoffs.optimisationBase;
      const head = (await adapter.listCommits(repo, { limit: 1 }))[0]?.sha;
      const base =
        (typeof kept === 'string' ? kept : null) ??
        previousDone(m, s) ??
        (head ? await adapter.mergeBase(repo, head, commit) : null);
      const beforeRun = base
        ? (await runsOf(base))?.filter((r) => r.name === named.name).sort((a, b) => b.id - a.id)[0]
        : undefined;
      const before = afterOf(beforeRun) ?? null;
      // Without the number before, there is no before and after to show: wait for it a while, then it failed.
      if (before === null || !base)
        return late
          ? fail(services, project, m, s, commit, 'no_number', { detail: `${named.name} before`, after })
          : undefined;
      if (!targetMet(named, after))
        return fail(services, project, m, s, commit, 'target', {
          detail: `${named.name}: ${after}, target ${named.target}`,
          before,
          after,
          base,
        });
      return passWhenDue({ before, after, base });
    }
    if (v.reported.size) return passWhenDue();
    // No checks at all: none to wait for once the half hour is over when the repository requires none, else they never
    // started and the builder looks (a missing draft pull request, a trigger that didn't fire).
    if (await conflicted(late)) return;
    if (!late) return waiting('Waiting for the repository’s checks to start');
    const required = await adapter
      .getRepo(repo)
      .then((r) => adapter.requiredStatusChecks(repo, r.defaultBranch))
      .catch(() => null);
    if (required && !required.length) return ok();
    const pr = await openPrForCommit(adapter, repo, commit);
    const names = required ? ` (required: ${required.join(', ')})` : '';
    return fail(services, project, m, s, commit, 'ci', {
      detail: pr
        ? `no checks started on PR #${pr.number} within 30 minutes${names}`
        : `no open pull request or checks found for commit ${commit.slice(0, 10)} within 30 minutes${names}`,
    });
  });
}

/** Sends the lead what the record has for it, once. */
async function tellLead(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<void> {
  const tell = m.handoffs.tell;
  if (typeof tell !== 'string' || m.handoffs.told === tell) return;
  const message = tellMessage(m, tell);
  const threadId = await leadThread(services, project, m.stepId);
  if (!message || !threadId) return;
  const clientRequestId = sendRequestId(project.id, m.stepId, threadId, tell);
  await callT3(
    services,
    connection,
    't3_thread_send',
    { threadId, message, clientRequestId },
    'things.action',
  );
  await services.pipeline.commit(
    leadTold,
    { projectId: project.id, stepId: m.stepId, tell },
    projectCommit(project),
  );
}

/** One pass over the stage at work of a running milestone. */
export async function driveStage(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
  stepTitle: string,
): Promise<void> {
  await tellLead(services, connection, project, m);
  const s = m.stage;
  const commit = s ? m.handoffs[stageKey(s, 'Commit')] : null;
  if (!s || typeof commit !== 'string') return;
  let cur = m;
  let waits = stageWaits(cur);
  // The review and the checks run side by side; whichever fails first sends the lead back.
  if (waits === 'review') {
    await review(services, connection, project, cur, s, commit, stepTitle);
    const fresh = await loadProject(services.db, project.burrowId, project.id);
    const now = fresh?.state === 'running' ? milestoneOf(fresh, m.stepId) : null;
    if (!now || now.stage !== s || now.handoffs[stageKey(s, 'Commit')] !== commit) return;
    cur = now;
    waits = stageWaits(cur);
  }
  const checked = cur.handoffs[stageKey(s, 'Checked')] === commit;
  if ((waits === 'review' || waits === 'checks') && needsChecks(s) && !checked)
    await checks(services, project, cur, s, commit);
  const moved = await services.pipeline.commit(
    stageAdvance,
    { projectId: project.id, stepId: m.stepId },
    projectCommit(project),
  );
  // The lead hears of its next stage in the same pass.
  if (moved.status === 'ok' && moved.result.next === 'stage') {
    const fresh = await loadProject(services.db, project.burrowId, project.id);
    const now = fresh && milestoneOf(fresh, m.stepId);
    if (fresh && now) await tellLead(services, connection, fresh, now);
  }
}
