/**
 * A milestone's stages, each watcher pass (docs/decisions/projects.md): one lead works through them in order and stops
 * after each with the commit it pushed. Whombat has a second T3 Code thread review that commit, reads the repository's
 * checks on it (for the optimisation stage, the named check's number before and after), and then tells the same lead to
 * go on, or what to fix. Nothing here waits for the person: they approved the roadmap.
 */
import { eq } from 'drizzle-orm';
import { actionsJobOf, actionsRunOf } from '../automations/merge';
import type { CatalogConnectionRow } from '../connections/types';
import { placeArgs } from '../council/run';
import {
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
} from '../db/schema/index';
import { type GhCheckRun, type GhCommitStatus, GitHubRateLimitedError } from '../github/adapter';
import { githubRefused } from '../github/service';
import { languageOf } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { chooseReviewer, t3Caps } from '../software/choose';
import { reviewLines, withReviewers } from '../software/review';
import { readLastAnswerInfo } from '../t3code/answer';
import { mergeSteps, shownSteps } from '../t3code/handoff';
import { kickPass } from '../t3code/kick';
import { launchTitle, needsOf, stateArgs, threadStateOf } from '../t3code/threads';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { rec, str } from '../things/words';
import { interruptThreads } from './approvals';
import { checkBilling, checksRefused, checksRerun, landingChecksWait, stageChecked } from './checked';
import {
  launchRefused,
  leadActive,
  leadTold,
  pauseProject,
  resumeProject,
  reviewReported,
  stageAdvance,
} from './commands';
import { councilFindings } from './councils';
import { leadThread, sensitiveFor } from './gate';
import {
  answerQuestions,
  launchProjectThread,
  projectCommit,
  stillWorking,
  waitForSilentEnd,
} from './launch';
import { checkRows, noteChecks, readWorkOf, taskListLine } from './live';
import { stageSetup } from './models';
import {
  checkNumber,
  handedAtOf,
  hasVerdict,
  landingCommit,
  loadProject,
  milestoneOf,
  milestoneRepo,
  milestoneT3ProjectId,
  needsChecks,
  projectRequestId,
  provisionalPass,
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
import {
  keptReviewerOf,
  mayReuse,
  reusableFrom,
  reviewerWho,
  roundRan,
  type SentFrom,
  sentFromOf,
} from './review-reuse';
import { stepNumber } from './tell';
import type { StageFail } from './tries';
import { decidedLines, priorFindings, reviewChecks, verification } from './verification';

/**
 * How long after the lead handed a commit on its checks may still turn up: with none by then the repository has none to
 * wait for (or they never started); with some that passed, a required one that never started no longer holds the stage.
 */
export const NO_CHECKS_MS = 30 * 60_000;

/** How long a lead or reviewer waiting on its own long command counts as working while its thread shows nothing new. */
export const OWN_WAIT_MS = 30 * 60_000;

/**
 * The same for a builder landing its step: the repository's landing command queues behind other landings and tests
 * against the newest default branch, which takes an hour or more.
 */
export const LANDING_OWN_WAIT_MS = 90 * 60_000;

/** How long a step's own long command counts as work: longer while it lands. Pure. */
export const ownWaitLimit = (m: Pick<ProjectMilestone, 'state'>) =>
  m.state === 'landing' ? LANDING_OWN_WAIT_MS : OWN_WAIT_MS;

/** How long to wait before asking GitHub again whether an open pull request for a commit has merge conflicts. */
const CONFLICT_RECHECK_MS = 2 * 60_000;

/** Shorter retry while GitHub is still computing `mergeableState` (`unknown`). */
const CONFLICT_UNKNOWN_MS = 30_000;

/**
 * How long after a hand-on a check that GitHub stopped before it is left alone: the builder may have started it again
 * itself (as it is told to), and its new run takes a moment to show.
 */
export const RERUN_SHOWS_MS = 5 * 60_000;

/**
 * Since when a read about a stage's commit kept getting no answer from GitHub (its branch rules, whether its pull request
 * merges), per server, by repository, commit, hand-on and read; forgotten once GitHub answers. A restart only makes the
 * wait longer.
 */
const unansweredReads = new WeakMap<Services, Map<string, number>>();

function unansweredSince(services: Services, key: string, failing: boolean): number | null {
  let seen = unansweredReads.get(services);
  if (!seen) {
    seen = new Map();
    unansweredReads.set(services, seen);
  }
  if (!failing) {
    seen.delete(key);
    return null;
  }
  const since = seen.get(key) ?? services.clock().getTime();
  if (!seen.has(key) && seen.size >= 500) seen.clear();
  seen.set(key, since);
  return since;
}

/** What the builder is told when GitHub kept not answering a read for half an hour past the stage's own half hour. */
const UNANSWERED = {
  rules:
    'Whombat couldn’t read the branch rules on GitHub for half an hour, and no checks started on your commit: make sure its pull request is open and its checks run, then hand it on again.',
  merge:
    'GitHub couldn’t tell for half an hour whether your pull request merges with its base branch: merge the base branch into your branch, push, and hand on the new commit.',
  pulls:
    'Whombat couldn’t read GitHub’s pull requests for half an hour, so it can’t tell whether yours merges with its base branch: make sure its pull request is open, then hand the commit on again.',
} as const;

/** Per-server cooldown per `(repo, commit)` so waiting on checks doesn't hammer GitHub every watcher pass. */
const prMergeCache = new WeakMap<Services, Map<string, { until: number; said: PrMerge }>>();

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
    case 'bugfix':
      return 'Bug fix: find the cause first, write a test that fails without the fix, then fix the cause (not the symptom). The repository’s checks must pass on your commit.';
    case 'backend':
      return `Backend: build it${fixed('contract', 'contract')}, with tests. The repository’s checks must pass on your commit.`;
    case 'frontend':
      return `Frontend: build it${fixed('design', 'design')}${fixed('contract', 'contract')}, with tests. The repository’s checks must pass on your commit.`;
    case 'optimisation': {
      const c = m.check;
      return c
        ? `Optimisation: improve what the check “${c.name}” measures. Its summary prints a number, which must reach ${c.target} (${c.better} is better); Whombat reads it on your commit (and before it, when the base branch already runs that check).`
        : 'Optimisation: make it measurably faster or smaller, with tests. The repository’s checks must pass on your commit.';
    }
  }
}

const FAIL_WORDS: Record<StageFail, string> = {
  order: 'you reported a stage that isn’t at work now; do only the stage Whombat names',
  review: 'the second reviewer found problems',
  council:
    'the council requires changes before landing. Address every condition below and push a new commit for verification',
  ci: 'the repository’s checks failed on your commit',
  conflict:
    'the pull request has merge conflicts with its base branch, so GitHub’s checks won’t run: merge the base branch into your branch, resolve the conflicts and push',
  target: 'the check didn’t reach its target',
  no_number: 'the check printed no number',
  no_check: 'the named check never ran on your commit',
  stopped: 'a check on your commit didn’t finish on GitHub’s side',
  unknown: 'GitHub doesn’t have that commit: push it',
  base: 'your commit doesn’t build on the stage that passed before it: start from that commit',
  landing: 'the landing didn’t go through',
  unfinished: 'the run ended without finishing the stage',
  refused: 'T3 Code didn’t start the work',
  gone: 'GitHub doesn’t have the commit to land',
  stalled: 'the earlier builder stopped making progress: start from its last pushed commit',
};

/**
 * What the second reviewer noted without blocking when the stage before `s` passed, for the builder of `s`: suggestions
 * it may take, so a borderline point reaches someone. Empty when it noted nothing. Pure.
 */
export function notesLines(m: Pick<ProjectMilestone, 'stages' | 'handoffs'>, s: ProjectStage): string[] {
  const before = m.stages[m.stages.indexOf(s) - 1];
  const notes = before ? m.handoffs[stageKey(before, 'Notes')] : null;
  if (typeof notes !== 'string' || !notes.trim()) return [];
  return [
    `The second reviewer passed the ${before} stage and noted this besides. These are suggestions: take them in this stage where they are cheap and in its scope, and leave the rest.`,
    notes.trim(),
  ];
}

/** What the lead is sent for the record's `tell`: the next stage, or what to fix. Pure. */
export function tellMessage(m: ProjectMilestone, tell: string): string | null {
  const [what, stage] = tell.split(':') as [string, ProjectStage | undefined];
  if (!stage) return null;
  if (what === 'go')
    return [
      `The stage before passed. Go on with the next stage now, on the same branch.`,
      stageWork(m, stage),
      ...notesLines(m, stage),
      ...verification(stage),
      `When it is pushed, stop and end with a line of its own: ${stageLine(stage)}`,
    ].join('\n');
  if (what === 'fix') {
    const why = FAIL_WORDS[(m.handoffs.fixWhy as StageFail) ?? 'review'] ?? FAIL_WORDS.review;
    const detail =
      m.handoffs.fixWhy === 'council'
        ? councilFindings(m)
        : typeof m.handoffs.fixDetail === 'string'
          ? m.handoffs.fixDetail
          : '';
    // What blocked the landing is fixed on the branch, and nothing else; the work that passed stays as it is.
    if (m.handoffs.fixWhy === 'landing')
      return [
        'The landing didn’t go through. What you said:',
        ...(detail ? ['', detail, ''] : []),
        'Fix what blocked it on the same branch: only that, nothing else changes. When the repository has no landing set up yet (a new repository), set it up the way its other repositories do. If nothing in the branch needs to change, hand on the same commit again.',
        `Then push, stop and end with a line of its own: ${stageLine(stage)}`,
        'Whombat checks that commit and tells you to land again.',
      ].join('\n');
    // A check GitHub's side stopped says little about the code: what happened to each, and what to do, is in the detail.
    if (m.handoffs.fixWhy === 'stopped') {
      const reviewed = m.handoffs[stageKey(stage, 'Reviewed')];
      const stays = typeof reviewed === 'string' && reviewed === m.handoffs[stageKey(stage, 'ResumeCommit')];
      return [
        `The ${stage} stage’s checks didn’t finish on your commit:`,
        detail || 'GitHub stopped a check on your commit.',
        stays
          ? 'Then hand on the same commit, or your fix. The same commit goes straight to the checks: its review passed.'
          : 'Then hand on the same commit, or your fix.',
        `End with a line of its own: ${stageLine(stage)}`,
      ].join('\n');
    }
    return [
      `The ${stage} stage didn’t pass: ${why}.`,
      ...(detail && m.handoffs.fixWhy !== 'review' ? ['', detail, ''] : []),
      ...priorFindings(m, stage, 'fix'),
      ...verification(stage, 'fix'),
      'Fix all outstanding issues on the same branch. Check related paths for the same problem, including other callers, orderings, timings and restarts. Run the required checks and push.',
      `Then stop and end with a line of its own: ${stageLine(stage)}`,
    ].join('\n');
  }
  return null;
}

/**
 * What a stage's commit is checked against. The reviewer reviews by it, and the builder checks its own commit by the
 * same list before it hands it on, so a review round isn't spent on what the builder could have seen. Pure.
 */
export function reviewChecklist(
  project: Pick<ProjectRow, 'sensitive' | 'repo'>,
  m: Pick<ProjectMilestone, 'sensitive' | 'repo'>,
): string[] {
  const sensitive = sensitiveFor(project, m);
  return [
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
  ];
}

/**
 * What fails a review, from the first round on: anything else is a note the builder may take. A stage that failed its
 * first review three times in four spent a third of a step's time on rounds about things that weren't defects.
 */
export const REAL_DEFECTS =
  'Fail the review only for real defects: wrong behaviour, missing or failing tests for what the stage changes, a broken contract or requirement, a security problem, a sensitive file changed without reason, a break of the repository’s own rules, or what the checklist rules out (secrets, debug leftovers, commented-out code, changes outside the stage). Everything else (style, naming, a nicer way, unrelated improvements) goes in your report as notes the builder may take, never as a reason to fail.';

/** Which tests a reviewer runs: the builder's own run and GitHub's checks cover the rest. */
export const REVIEW_TESTS =
  'Run the tests this change touches and the ones you need to check a finding, never the whole suite: the builder’s own run and GitHub’s checks cover the rest.';

type BriefProject = Pick<ProjectRow, 'title' | 'repo' | 'milestones' | 'sensitive'> &
  Partial<Pick<ProjectRow, 'decisions' | 'questions'>>;

/** The second reviewer's brief for a stage's commit: read only, with the discipline checklist. Pure. */
export function reviewBrief(
  project: BriefProject,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  stepTitle: string,
  round = 1,
  language: 'en' | 'nl' = 'en',
): string {
  return [
    `You are the second reviewer of the ${s} stage of step ${stepNumber(project, m.stepId)} of “${project.title}”: ${stepTitle}.`,
    `Your worktree starts at commit ${commit}; if it doesn’t, fetch and check out that commit.`,
    'Read only: never commit, push, land or change any branch. Whombat reads only your verdict.',
    '',
    `What the stage is for: ${stageWork(m, s)}`,
    `Done when (the whole step): ${m.doneCheck}`,
    ...reviewRound(project, m, s, commit, round, language),
  ].join('\n');
}

/**
 * A later round sent to the reviewer that found what the new commit fixes, in its own thread: it knows the stage and the
 * change already, so it hears of the new commit, what changed since the review that failed, the earlier findings and
 * the checklist. Pure.
 */
export function reReviewBrief(
  project: BriefProject,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  round: number,
  language: 'en' | 'nl' = 'en',
): string {
  return [
    `The builder handed on a new commit for the ${s} stage of step ${stepNumber(project, m.stepId)}: ${commit}. Review it as you did the last one.`,
    `Fetch it and check out exactly that commit in your worktree (git fetch origin ${commit}, then git checkout --detach ${commit}).`,
    'Read only: never commit, push, land or change any branch. Whombat reads only your verdict on this commit.',
    '',
    ...reviewRound(project, m, s, commit, round, language),
  ].join('\n');
}

/** What every review round reads after its opening: the checks, the findings so far and the checklist. Pure. */
function reviewRound(
  project: BriefProject,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  round: number,
  language: 'en' | 'nl',
): string[] {
  return [
    ...decidedLines(project, m.stepId),
    ...reviewChecks(m, s, commit),
    ...priorFindings(m, s, 'review'),
    '',
    ...(round > 1 ? [`This is review round ${round} for this stage.`] : []),
    REAL_DEFECTS,
    ...(round >= 4
      ? [
          'This stage has already been through several review rounds. Focus strictly on blocking correctness, safety, sensitive files and contract compliance; pass once no real defect remains.',
        ]
      : []),
    REVIEW_TESTS,
    '',
    'Checklist:',
    ...reviewChecklist(project, m),
    '',
    taskListLine(language),
    // One blocker a round made a step take a dozen rounds: each fix met the next finding the review hadn't named yet.
    'Review the whole stage in one pass. Check related paths for the same failure across callers, orderings and restarts. Batch related probes using the repository’s fixtures.',
    'List every blocking problem, most important first. Group by cause with repository-relative file and line, minimal inputs, expected and actual results. Put notes that don’t block under “Notes” after them. Keep the report under 4000 characters.',
    `End with a line of its own: ${REVIEW_PASSED} when it may go on, else ${REVIEW_FAILED}.`,
  ];
}

async function reviewThread(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  round: number,
): Promise<{ state: string; threadId: string | null; call: Record<string, unknown> } | null> {
  const requestId = projectRequestId({
    projectId: project.id,
    milestoneId: m.stepId,
    stage: s,
    attempt: round,
    kind: 'review',
  });
  const [row] = await services.db
    .select({ state: projectLaunches.state, threadId: projectLaunches.threadId, call: projectLaunches.call })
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
export async function onDefaultBranch(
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
 * thread showed something new within `OWN_WAIT_MS` (`LANDING_OWN_WAIT_MS` while the step lands). A command that hangs
 * longer stops counting as work, so the stall rule can start the work over.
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
  if (now - since >= ownWaitLimit(m)) return;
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

/**
 * Where the stage's kept reviewer thread stands when it may take this round; null when it can't (gone, at work, waiting
 * on a question, or its last run didn't end cleanly): then a fresh reviewer starts.
 */
async function keptReviewerFrom(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<SentFrom | null> {
  try {
    const raw = await callT3(services, connection, 't3_thread_read', stateArgs(threadId, 0), 'things.read');
    return reusableFrom(threadStateOf(raw));
  } catch (err) {
    if (err instanceof T3Failure) return null;
    throw err;
  }
}

/**
 * Starts the stage's review once per handed-on commit, then reads its verdict when its run ended. The first round
 * launches a reviewer thread; a later round goes to the reviewer kept from the round before while it may take it
 * (`projects/review-reuse.ts`), else to a fresh one.
 */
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
    const caps = reviewer ? await t3Caps(services, project.burrowId, k.reviewers) : null;
    const ai = reviewer ? chooseReviewer(reviewer, caps) : null;
    const selection = ai?.use === 'model' ? ai.selection : null;
    const language = languageOf(await burrowLocale(services, project.burrowId));
    // The stage's other reviewers are started by the first, and every one of them must pass.
    const others = reviewLines(k, caps, 'project');
    const kept = keptReviewerOf(m, s);
    const from = mayReuse(kept, reviewerWho(selection))
      ? await keptReviewerFrom(services, connection, kept.threadId)
      : null;
    const out = await launchProjectThread(services, project, {
      milestoneId: m.stepId,
      stage: s,
      attempt: round,
      kind: 'review',
      defaultReviewer: !reviewer,
      call:
        kept && from
          ? {
              threadId: kept.threadId,
              message: withReviewers(reReviewBrief(project, m, s, commit, round, language), others) as string,
              mode: 'auto',
              // For the card: the thread's own title and AI.
              title: launchTitle('Review', stepTitle),
              ...(selection ? { modelSelection: selection } : {}),
              from,
            }
          : {
              ...placeArgs({ kind: 'worktree', projectId: t3ProjectId, baseRef: commit }),
              title: launchTitle('Review', stepTitle),
              message: withReviewers(
                reviewBrief(project, m, s, commit, stepTitle, round, language),
                others,
              ) as string,
              runtimeMode: 'full-access',
              ...(selection ? { modelSelection: selection } : {}),
            },
    });
    // A refused launch is a hard try; a round the kept reviewer couldn't take goes to a fresh one, which is none.
    if (out.status === 'refused')
      await services.pipeline.commit(
        launchRefused,
        { projectId: project.id, stepId: m.stepId, kind: 'review', round, refused: !from },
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
  // A round sent to the kept reviewer: until its own run shows, the thread still shows the round before's.
  const sentFrom = sentFromOf(existing.call);
  if (sentFrom && !roundRan(state, sentFrom)) return;
  const needs = needsOf(state);
  // A reviewer's question waits for nobody: it is answered as a lead's is.
  if (needs.kind === 'pending' && state.activity.asks)
    await answerQuestions(services, connection, existing.threadId).catch((err: unknown) =>
      services.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'project: a reviewer’s question'),
    );
  if (needs.kind !== 'ended') {
    // Its task list and helpers, for the work on top of the project's thread.
    const taskChanged = await readWorkOf(services, connection, existing.threadId, state.items);
    const at = typeof m.handoffs.eventAt === 'string' ? Date.parse(m.handoffs.eventAt) : 0;
    if (taskChanged || services.clock().getTime() - at >= 60_000) {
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
          items: state.items,
          moved: taskChanged,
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
  // Only this round's answer: one given before its commit was sent there is the round before's.
  const answerInfo = await readLastAnswerInfo(
    services,
    connection,
    existing.threadId,
    state.items,
    undefined,
    sentFrom?.items,
  );
  const answer = answerInfo?.text ?? null;
  // A run that ended without a verdict line (it crashed, or was stopped) said nothing about the commit: the same
  // commit gets a new review, counted as a hard try, rather than the builder fixing findings nobody wrote.
  if (!hasVerdict(answer)) {
    const answeredThisRun =
      !!answerInfo && (!answerInfo.runId || !needs.runId || answerInfo.runId === needs.runId);
    if (
      !answeredThisRun &&
      (await waitForSilentEnd(services, project, m, {
        status: state.status,
        key: `review:${existing.threadId}#${needs.runId ?? '-'}#${state.items}`,
        items: state.items,
      }))
    )
      return;
    const refused = await services.pipeline.commit(
      launchRefused,
      { projectId: project.id, stepId: m.stepId, kind: 'review', round, refused: true, why: 'no_verdict' },
      projectCommit(project),
    );
    if (refused.status === 'ok' && (refused.result.next === 'again' || refused.result.next === 'stopped'))
      await interruptThreads(
        services,
        project,
        [existing],
        'Whombat ended this review attempt because another attempt replaced it.',
        connection,
      );
    return;
  }
  const verdict = reviewOf(answer, str(rec(rec(raw).thread).worktreePath));
  // The thread that gave it, kept for the next round should this one fail: how many rounds it reviewed, and who.
  const kept = keptReviewerOf(m, s);
  const rounds = sentFrom && kept?.threadId === existing.threadId ? kept.rounds + 1 : sentFrom ? 2 : 1;
  const read = await services.pipeline.commit(
    reviewReported,
    {
      projectId: project.id,
      stepId: m.stepId,
      stage: s,
      commit,
      ...verdict,
      reviewer: {
        threadId: existing.threadId,
        rounds,
        who: reviewerWho(existing.call.modelSelection),
      },
    },
    projectCommit(project),
  );
  // The verdict moved the stage (on, or back to its builder): the next hop runs right after this pass, not at the
  // next tick.
  if (read.status === 'ok' && read.result.next !== 'stale') kickPass(services);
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
  const detail = more.detail === undefined ? {} : { detail: more.detail.slice(0, 1000) };
  const read = await services.pipeline.commit(
    stageChecked,
    { projectId: project.id, stepId: m.stepId, stage: s, commit, ok: false, why, ...more, ...detail },
    projectCommit(project),
  );
  // The stage went back to its builder (or stopped): what to fix goes out right after this pass, not at the next tick.
  if (read.status === 'ok' && read.result.next !== 'stale') kickPass(services);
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
 * What GitHub says of an open pull request for a commit: there is none, it can merge, it conflicts, or no answer yet
 * (`unread`: Whombat couldn't read the pull requests, rather than GitHub not having judged one yet).
 */
type PrMerge =
  | { kind: 'none' }
  | { kind: 'unknown'; unread?: true }
  | { kind: 'clean'; number: number }
  | { kind: 'dirty'; number: number; baseRef: string };

/**
 * Whether an open pull request for `commit` has merge conflicts with its base branch (`dirty`). GitHub Actions
 * `pull_request` workflows never start while a pull request conflicts, so a stage must not pass on the checks that did
 * run. A read GitHub didn't answer, and a pull request GitHub hasn't judged yet, are `unknown`: never taken as clean.
 * Asked at most every few minutes per commit, unless `force`.
 */
async function prMergeOf(
  services: Services,
  adapter: NonNullable<Services['github']['adapter']>,
  repo: string,
  commit: string,
  force = false,
): Promise<PrMerge> {
  const now = services.clock().getTime();
  let cache = prMergeCache.get(services);
  if (!cache) {
    cache = new Map();
    prMergeCache.set(services, cache);
  }
  const key = `${repo.toLowerCase()}@${commit.toLowerCase()}`;
  const hit = cache.get(key);
  // Forced before a decision, a fresh answer is read; GitHub still working it out is asked again only after a moment.
  if (
    hit &&
    (!force || hit.said.kind === 'unknown') &&
    now < hit.until &&
    hit.until - now <= CONFLICT_RECHECK_MS
  )
    return hit.said;
  if (cache.size >= 200) {
    for (const [k, t] of cache) if (t.until <= now) cache.delete(k);
    if (cache.size >= 500) cache.clear();
  }
  const keep = (said: PrMerge): PrMerge => {
    if (said.kind === 'dirty') cache.delete(key);
    else
      cache.set(key, {
        until: now + (said.kind === 'unknown' ? CONFLICT_UNKNOWN_MS : CONFLICT_RECHECK_MS),
        said,
      });
    return said;
  };
  const open = await adapter.openPullRequests(repo, []).catch(() => null);
  if (!open?.modified) return keep({ kind: 'unknown', unread: true });
  const sha = commit.toLowerCase();
  let said: PrMerge = { kind: 'none' };
  for (const pr of open.data.filter((p) => p.headSha.toLowerCase() === sha)) {
    const full = await adapter.getPullRequest(repo, pr.number).catch(() => null);
    if (!full) {
      said = { kind: 'unknown', unread: true };
      continue;
    }
    if (full.state !== 'open' || full.headSha.toLowerCase() !== sha) continue;
    if (full.mergeableState === 'dirty')
      return keep({ kind: 'dirty', number: full.number, baseRef: full.baseRef });
    if (!full.mergeableState || full.mergeableState === 'unknown') {
      if (said.kind !== 'unknown') said = { kind: 'unknown' };
    } else if (said.kind === 'none') said = { kind: 'clean', number: full.number };
  }
  return keep(said);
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

/** A check that still counts against a stage's commit after Whombat's one try to run it again, and why. */
export interface LostCheck {
  name: string;
  /** How GitHub's side ended its newest run: `cancelled`, `timed_out`, `startup_failure` or `stale`. */
  conclusion: string;
  /**
   * It stopped again after Whombat ran it again; no new run came of Whombat's ask; GitHub wouldn't run it again; or it
   * isn't a GitHub Actions check, which Whombat can't run again.
   */
  why: 'again' | 'no_run' | 'refused' | 'elsewhere';
}

const STOPPED_HOW: Record<string, string> = {
  cancelled: 'was cancelled',
  timed_out: 'timed out',
  startup_failure: 'couldn’t start',
  stale: 'went stale',
};

/**
 * What the builder is told of checks that didn't finish: for each, what happened (saying Whombat ran it again only when
 * it did) and what to do: a workflow that can't start may be broken, one that timed out twice hangs, and GitHub's own
 * hiccups are run again without changing the code. Pure.
 */
export function stoppedDetail(lost: readonly LostCheck[]): string {
  const rerun = '`gh run rerun <run id> --failed`';
  return lost
    .map((c) => {
      const how = STOPPED_HOW[c.conclusion] ?? 'was stopped';
      const name = `“${c.name}”`;
      const what =
        c.why === 'again'
          ? `${name} ${how} again after Whombat ran it again.`
          : c.why === 'no_run'
            ? `${name} ${how}, and no new run started when Whombat asked GitHub to run it again.`
            : c.why === 'refused'
              ? `${name} ${how}, and GitHub wouldn’t let Whombat run it again.`
              : `${name} ${how}. It isn’t a GitHub Actions check, so Whombat can’t run it again: start it again where it runs.`;
      const next =
        c.conclusion === 'startup_failure'
          ? 'Its workflow may be broken: check the workflow files your branch changed.'
          : c.conclusion === 'timed_out' && c.why === 'again'
            ? 'Look for a test or step that hangs, and fix it.'
            : c.conclusion === 'timed_out'
              ? `Run it again${c.why === 'elsewhere' ? '' : ` (${rerun})`}; if it times out again, look for a test or step that hangs.`
              : c.why === 'elsewhere'
                ? 'Change nothing unless it then fails for real.'
                : `That is usually GitHub’s side, not your code: run it again (${rerun}) and change nothing unless it then fails for real.`;
      return `${what} ${next}`;
    })
    .join('\n');
}

/**
 * Checks GitHub's side stopped on a stage's commit (cancelled, timed out, never started) say nothing about the code:
 * each runs once more as soon as it ended, asked once per hand-on of the commit and check, kept on the record so a
 * restart doesn't ask again. GitHub runs a workflow run's failed jobs again only once none of its jobs still runs, so
 * the ask waits for that. One that stopped before the latest hand-on is left a few minutes first: the builder may have
 * started it again itself. Returns the checks that still count against the commit: stopped again, never shown again
 * half an hour after the ask, ones GitHub wouldn't run again, and ones that aren't GitHub Actions checks.
 */
async function runStoppedAgain(
  services: Services,
  adapter: NonNullable<Services['github']['adapter']>,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
  stopped: readonly GhCheckRun[],
  runs: readonly GhCheckRun[],
): Promise<LostCheck[]> {
  const repo = milestoneRepo(project, m) as string;
  const asked = rerunsOf(m, s, commit);
  const now = services.clock().getTime();
  const handedAt = Date.parse(handedAtOf(m, s) ?? '') || 0;
  const lost: LostCheck[] = [];
  const ask: GhCheckRun[] = [];
  const lose = (r: GhCheckRun, why: LostCheck['why']) =>
    lost.push({ name: r.name, conclusion: r.conclusion ?? 'stopped', why });
  // The workflow runs that still have a job going: read from every run on the commit, as a job of the same name in
  // another workflow may be the newest of that name.
  const running = new Set<number>();
  for (const r of runs) {
    const run = actionsRunOf(r.url, repo);
    if (run !== null && !finished(r)) running.add(run);
  }
  for (const r of stopped) {
    const was = asked[r.name];
    // GitHub never answered the asks for half an hour: no run is coming.
    if (was?.again && was.id === r.id && now - Date.parse(was.at) >= NO_CHECKS_MS) lose(r, 'no_run');
    else if (!was || (was.again && was.id === r.id)) {
      const ended = Date.parse(r.completedAt ?? '');
      if (ended <= handedAt && now - handedAt < RERUN_SHOWS_MS) continue;
      const run = actionsRunOf(r.url, repo);
      if (run === null) lose(r, 'elsewhere');
      else if (!running.has(run)) ask.push(r);
    }
    // A newer run of it ended the same way, GitHub wouldn't run it again, or the old one is still the newest long after
    // asking.
    else if (was.id !== r.id) lose(r, 'again');
    else if (was.refused) lose(r, 'refused');
    else if (now - Date.parse(was.at) >= NO_CHECKS_MS) lose(r, 'no_run');
  }
  if (!ask.length) return lost;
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
  const workflows = new Map<number, GhCheckRun[]>();
  for (const r of ask) {
    const id = actionsRunOf(r.url, repo);
    if (mine.has(r.name) && id !== null) workflows.set(id, [...(workflows.get(id) ?? []), r]);
  }
  const refused: string[] = [];
  const unanswered: string[] = [];
  for (const [id, jobs] of workflows)
    await adapter.rerunFailedJobs(repo, id).catch((err: unknown) => {
      // Only GitHub saying no is a refusal; a network error, its own failure or its rate limit is asked again.
      const no = githubRefused(err) && !(err instanceof GitHubRateLimitedError);
      services.log.warn(
        { projectId: project.id, err: err instanceof Error ? err.name : 'error' },
        no ? 'project: GitHub would not run stopped checks again' : 'project: GitHub did not answer a re-run',
      );
      for (const r of jobs) {
        if (no) lose(r, 'refused');
        (no ? refused : unanswered).push(r.name);
      }
    });
  // Kept, so a review still under way doesn't turn it into a wait for a run that never comes.
  if (refused.length)
    await services.pipeline.commit(
      checksRefused,
      { projectId: project.id, stepId: m.stepId, stage: s, commit, names: refused },
      projectCommit(project),
    );
  // Forgotten, so the next pass asks again.
  if (unanswered.length)
    await services.pipeline.commit(
      checksRefused,
      { projectId: project.id, stepId: m.stepId, stage: s, commit, names: unanswered, forget: true },
      projectCommit(project),
    );
  return lost;
}

/** Only GitHub's refusal before running a step is a billing hold. Output from a failing test is not evidence. */
async function billingRefusal(
  adapter: Pick<NonNullable<Services['github']['adapter']>, 'actionsJob'>,
  repo: string,
  r: GhCheckRun,
): Promise<boolean> {
  const jobId = actionsJobOf(r.url, repo);
  if (jobId === null || (!isRed(r) && r.conclusion !== 'startup_failure')) return false;
  const job = await adapter.actionsJob(repo, jobId).catch(() => null);
  return (
    !!job &&
    job.id === jobId &&
    job.runId === actionsRunOf(r.url, repo) &&
    job.status === 'completed' &&
    job.conclusion === r.conclusion &&
    job.steps.length === 0 &&
    job.annotations.some((note) =>
      /the job was not started because (?:recent account payments have failed|your account is locked due to a billing issue)|spending limit needs to be increased/i.test(
        note,
      ),
    )
  );
}

// The blocked job is checked on every pass. A default branch probe is only a hint to
// retry, so bound the extra reads even if GitHub is down or the account stays locked.
const billingProbes = new WeakMap<Services, Map<string, number>>();

/** A green Actions run on the default branch after the refusal lets us retry once on the same revision. */
async function billingRecovered(
  services: Services,
  adapter: NonNullable<Services['github']['adapter']>,
  repo: string,
  blocked: GhCheckRun,
): Promise<boolean> {
  const at = Date.parse(blocked.completedAt ?? '');
  if (!Number.isFinite(at)) return false;
  const probes = billingProbes.get(services) ?? new Map<string, number>();
  billingProbes.set(services, probes);
  const key = repo + '@' + blocked.id;
  const now = services.clock().getTime();
  if ((probes.get(key) ?? 0) > now) return false;
  if (probes.size >= 500) probes.clear();
  probes.set(key, now + 5 * 60_000);
  const [head] = await adapter.listCommits(repo, { limit: 1 });
  if (!head || head.sha === blocked.headSha) return false;
  const checks = await adapter.checkRuns(repo, head.sha, null);
  return (
    checks.modified &&
    checks.data.some(
      (r) =>
        r.conclusion === 'success' &&
        actionsRunOf(r.url, repo) !== null &&
        Date.parse(r.startedAt ?? '') > at,
    )
  );
}

/** What one read of a stage's checks came to: passed (for now, when provisional), failed, or still waiting. */
export type ChecksRead = 'passed' | 'failed' | 'wait';

/**
 * The repository's checks on a stage's commit, one verdict each pass. A check that failed on the code fails the stage at
 * once; one GitHub stopped runs once more as soon as it ended. Once the checks that started all passed, the stage passes
 * when every check the default branch requires reported, or, provisionally, half an hour after it was handed on when no
 * open pull request for the commit conflicts or might: a required check that never started doesn't hold it, as the
 * landing enforces what the default branch requires. A provisional pass is read again before the stage moves on and
 * before it lands, so a check that started since must pass too. With no checks at all after that half hour, the
 * repository has none (it requires none) or they never started (the builder looks); a GitHub read that wasn't answered
 * is no answer, and the next pass asks again. The optimisation stage reads its named check's number on the commit and on
 * the version before it.
 */
async function checks(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
  s: ProjectStage,
  commit: string,
): Promise<ChecksRead> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return 'wait';
  return githubScope.run({ burrowId: project.burrowId }, async (): Promise<ChecksRead> => {
    const failed = async (
      why: Exclude<StageFail, 'order' | 'review'>,
      more: { detail?: string; before?: number | null; after?: number | null; base?: string } = {},
    ): Promise<ChecksRead> => {
      await fail(services, project, m, s, commit, why, more);
      return 'failed';
    };
    if (!(await adapter.commitParents(repo, commit))) return failed('unknown');
    // A read GitHub didn't answer is no answer: the stage waits for the next pass, never passes on an empty list.
    const runsOf = async (sha: string) => {
      const res = await adapter.checkRuns(repo, sha, null).catch(() => null);
      return res?.modified ? res.data : null;
    };
    const all = await runsOf(commit);
    // Statuses are the older way a CI reports on a commit: they count as much as check runs.
    const statuses = await adapter.commitStatuses(repo, commit).catch(() => null);
    if (!all || !statuses) return 'wait';
    const v = checkVerdict(all, statuses);
    // Each check as it stands, for the work on top of the project's thread.
    noteChecks(project.id, m.stepId, commit, checkRows(v, statuses), services.clock());
    const now = services.clock().getTime();
    const handedAt = Date.parse(String(m.handoffs[stageKey(s, 'At')] ?? '')) || 0;
    const late = now - handedAt >= NO_CHECKS_MS;
    // A read GitHub keeps not answering waits one more half hour after the stage's own; then the builder is told.
    const gaveUp = { rules: false, merge: false };
    const answered = (what: keyof typeof gaveUp, failing: boolean) => {
      const key = `${repo.toLowerCase()}@${commit.toLowerCase()}@${handedAt}#${what}`;
      const since = unansweredSince(services, key, failing);
      gaveUp[what] = since !== null && now - Math.max(since, handedAt + NO_CHECKS_MS) >= NO_CHECKS_MS;
    };
    const ok = async (
      more: { before?: number | null; after?: number | null; base?: string } = {},
      provisional = false,
    ): Promise<ChecksRead> => {
      const res = await services.pipeline.commit(
        stageChecked,
        { projectId: project.id, stepId: m.stepId, stage: s, commit, ok: true, provisional, ...more },
        projectCommit(project),
      );
      return res.status === 'ok' && res.result.next === 'passed' ? 'passed' : 'wait';
    };
    // Named once the review is done, so the agent tells the person what holds the step rather than guessing; only when
    // the words change, so checks stuck for hours still count as a stall.
    const waiting = async (note: string): Promise<ChecksRead> => {
      if (stageWaits(m) !== 'review') await noteCheckWaiting(services, project, m, note.slice(0, 200));
      return 'wait';
    };
    // Whether the last read of the pull request failed, rather than GitHub not having judged it: its own words.
    let unread = false;
    const merge = async (force: boolean) => {
      const pr = await prMergeOf(services, adapter, repo, commit, force);
      answered('merge', pr.kind === 'unknown');
      unread = pr.kind === 'unknown' && !!pr.unread;
      return pr;
    };
    const unansweredMerge = () => (unread ? UNANSWERED.pulls : UNANSWERED.merge);
    const conflict = (pr: Extract<PrMerge, { kind: 'dirty' }>) =>
      failed('conflict', { detail: `PR #${pr.number} has merge conflicts with ${pr.baseRef}` });
    const requiredChecks = async () => {
      const required = await adapter
        .getRepo(repo)
        .then((r) => adapter.requiredStatusChecks(repo, r.defaultBranch))
        .catch(() => null);
      answered('rules', required === null);
      return required;
    };
    const named = s === 'optimisation' ? m.check : null;
    const namedRun = named ? v.runs.find((r) => r.name === named.name) : undefined;
    const afterOf = (r: GhCheckRun | undefined) =>
      r && finished(r) ? (checkNumber(r.outputSummary) ?? checkNumber(r.outputTitle)) : undefined;
    const held = m.handoffs.billingCommit === commit;
    const markBilling = async (blocked: GhCheckRun | null) =>
      services.pipeline.commit(
        checkBilling,
        {
          projectId: project.id,
          stepId: m.stepId,
          stage: s,
          commit,
          blocked: blocked ? { name: blocked.name, id: blocked.id } : null,
        },
        projectCommit(project),
      );
    // Keep watching the exact job. An empty page cannot clear a known refusal, even after the provisional deadline.
    const old = held ? v.runs.find((r) => r.name === m.handoffs.billingName) : null;
    if (held && !old) return 'wait';
    const blocked =
      old && old.id === m.handoffs.billingJob && (isRed(old) || old.conclusion === 'startup_failure')
        ? old
        : null;
    if (blocked) {
      const asked = rerunsOf(m, s, commit)[blocked.name];
      if (
        (!asked || asked.again) &&
        (await billingRecovered(services, adapter, repo, blocked).catch(() => false))
      )
        await runStoppedAgain(services, adapter, project, m, s, commit, [blocked], all);
      return 'wait';
    }
    for (const run of v.runs) {
      if (await billingRefusal(adapter, repo, run)) {
        await markBilling(run);
        return 'wait';
      }
    }
    if (held) await markBilling(null);
    if (v.red.length)
      return failed('ci', {
        detail: v.red.join(', '),
        ...(named ? { after: afterOf(namedRun) ?? null } : {}),
      });
    if (v.stopped.length) {
      const lost = await runStoppedAgain(services, adapter, project, m, s, commit, v.stopped, all);
      // A review still under way isn't thrown away for it: the stage fails once its verdict is in.
      if (lost.length && stageWaits(m) !== 'review')
        return failed('stopped', { detail: stoppedDetail(lost) });
    }
    if (v.pending.length || v.stopped.length)
      return waiting(
        [
          ...(v.pending.length ? [`Waiting for checks still running: ${v.pending.join(', ')}`] : []),
          ...(v.stopped.length
            ? [
                `Waiting for the checks GitHub stopped to run again: ${v.stopped.map((r) => r.name).join(', ')}`,
              ]
            : []),
        ].join('; '),
      );
    const others = `${v.passed} other check${v.passed === 1 ? '' : 's'} passed`;
    /**
     * Passes once every required check reported; else, provisionally, once the half hour is over and GitHub said no
     * open pull request for the commit conflicts.
     */
    const passWhenDue = async (
      more: { before?: number | null; after?: number | null; base?: string } = {},
    ): Promise<ChecksRead> => {
      const required = await requiredChecks();
      const missing = required ? required.filter((name) => !v.reported.has(name)) : null;
      if (missing && !missing.length) return ok(more);
      const pr = await merge(late);
      if (pr.kind === 'dirty') return conflict(pr);
      if (late && pr.kind !== 'unknown') return ok(more, true);
      if (gaveUp.merge) return failed('ci', { detail: unansweredMerge(), ...more });
      return waiting(
        late
          ? `Waiting for GitHub to say whether the pull request can merge (${others})`
          : missing
            ? `Waiting for the required check ${missing.join(', ').slice(0, 100)}: it hasn’t reported yet (${others})`
            : `Waiting to read the repository’s required checks from GitHub (${others})`,
      );
    };
    if (s === 'optimisation') {
      if (!named) return failed('no_check', { detail: 'no named check' });
      if (!namedRun) {
        const pr = await merge(late);
        if (pr.kind === 'dirty') return conflict(pr);
        if (gaveUp.merge) return failed('ci', { detail: unansweredMerge() });
        return late && pr.kind !== 'unknown'
          ? failed('no_check', { detail: named.name })
          : waiting(`Waiting for the named check ${named.name} to run (${others})`);
      }
      const after = afterOf(namedRun) ?? null;
      if (after === null) return failed('no_number', { detail: named.name });
      // Before: the version the stage started from, kept once read so it doesn't move: the stage before it, or where
      // the branch left the default branch. When the base commit never ran that check (a milestone introducing the
      // check itself), judge `after` against the target with `before: null` once base's checks have settled.
      const kept = m.handoffs.optimisationBase;
      const prev = previousDone(m, s);
      let base: string | null = (typeof kept === 'string' ? kept : null) ?? prev;
      if (!base) {
        const heads = await adapter.listCommits(repo, { limit: 1 }).catch(() => null);
        if (!heads) return waiting(`Waiting to read the base branch for ${named.name}`);
        const head = heads[0]?.sha;
        if (head) {
          const mb = await adapter.mergeBase(repo, head, commit).catch(() => undefined);
          if (mb === undefined) return waiting(`Waiting to read the base commit for ${named.name}`);
          base = mb;
        }
      }
      let before: number | null = null;
      if (base) {
        const baseRuns = await runsOf(base);
        if (!baseRuns) return waiting(`Waiting to read ${named.name} on the base commit`);
        const beforeRun = baseRuns.filter((r) => r.name === named.name).sort((a, b) => b.id - a.id)[0];
        before = afterOf(beforeRun) ?? null;
        if (before === null && !late && (baseRuns.length === 0 || baseRuns.some((r) => !finished(r))))
          return waiting(`Waiting for ${named.name} on the base commit (${base.slice(0, 10)})`);
      }
      const baseMore = base ? { base } : {};
      if (!targetMet(named, after))
        return failed('target', {
          detail: `${named.name}: ${after}, target ${named.target}`,
          before,
          after,
          ...baseMore,
        });
      return passWhenDue({ before, after, ...baseMore });
    }
    if (v.reported.size) return passWhenDue();
    // No checks at all: none to wait for once the half hour is over when the repository requires none, else they never
    // started and the builder looks (a missing draft pull request, a trigger that didn't fire).
    const required = late ? await requiredChecks() : null;
    // Read fresh only when the answer decides: while the branch rules can't be read, the last answer will do.
    const pr = await merge(late && required !== null);
    if (pr.kind === 'dirty') return conflict(pr);
    if (!late) return waiting('Waiting for the repository’s checks to start');
    if (!required && gaveUp.rules) return failed('ci', { detail: UNANSWERED.rules });
    if (pr.kind === 'unknown' && gaveUp.merge) return failed('ci', { detail: unansweredMerge() });
    if (!required || pr.kind === 'unknown')
      return waiting('Waiting to read the repository’s required checks and pull request from GitHub');
    if (!required.length) return ok({}, true);
    const names = ` (required: ${required.join(', ')})`;
    return failed('ci', {
      detail:
        pr.kind === 'clean'
          ? `no checks started on PR #${pr.number} within 30 minutes${names}`
          : `no open pull request or checks found for commit ${commit.slice(0, 10)} within 30 minutes${names}`,
    });
  });
}

/**
 * Before every order to land, at the gate, right before the first goes out and before one sent again because T3 Code
 * missed it: when the last stage's checks passed only on the half hour, they are read once more, so a check that
 * started since must pass (still running: it waits, as the step's checks, for the card and the stall timer; red: the
 * stage goes back to its builder). True when the order may go out, and once it went out.
 */
export async function checksHoldForLanding(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<boolean> {
  const s = m.stage;
  const commit = landingCommit(m);
  if (!s || !commit || !needsChecks(s)) return true;
  if (!provisionalPass(m, s, commit)) return true;
  const read = await checks(services, project, m, s, commit);
  if (read === 'wait' && m.handoffs.landingChecks !== commit)
    await services.pipeline.commit(
      landingChecksWait,
      { projectId: project.id, stepId: m.stepId, stage: s, commit },
      projectCommit(project),
    );
  return read === 'passed';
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
  // A pass the half hour gave holds only while nothing that started since went red or still runs: read again right
  // before the stage moves on.
  else if (
    waits === 'passed' &&
    needsChecks(s) &&
    provisionalPass(cur, s, commit) &&
    (await checks(services, project, cur, s, commit)) !== 'passed'
  )
    return;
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
