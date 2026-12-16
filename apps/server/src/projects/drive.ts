/**
 * Running an approved project, each watcher pass (docs/decisions/projects.md): the end of each lead's run is read once
 * (its report decides: a stage's review and checks, the landing check, or a failed try), the stage at work moves on
 * (`stages.ts`), a milestone at the gate or landing moves on, the next milestone starts when the one before it landed, and the milestone at work gets its lead. Only while projects
 * are on and the project runs; the daily cap, the tries and the person's yes are the record's to enforce.
 */
import type { SoftwareModel } from '@whombat/core';
import { and, desc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { projectMemoryForWork } from '../code-projects/memory-context';
import type { CatalogConnectionRow } from '../connections/types';
import { leadName, placeArgs } from '../council/run';
import { councilWays } from '../council/ways';
import {
  catalogConnections,
  type ProjectLaunchRow,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  plans,
  projectLaunches,
} from '../db/schema/index';
import { SHOT_SIZE, SHOTS_DIR } from '../delegate/briefs';
import { languageOf } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { chooseModel, modelWords, t3Caps } from '../software/choose';
import { readLastAnswerInfo } from '../t3code/answer';
import { mergeSteps, shownSteps } from '../t3code/handoff';
import { kickPass } from '../t3code/kick';
import { subagentRules } from '../t3code/subagents';
import { launchTitle, needsOf, stateArgs, threadStateOf } from '../t3code/threads';
import { callT3 } from '../things/kinds/business/t3code';
import { signedOut } from '../things/kinds/business/t3code-signin';
import { interruptThreads, stopThreads } from './approvals';
import {
  attemptOf,
  launchRefused,
  leadActive,
  leadReported,
  pauseProject,
  stageStalled,
  startMilestone,
} from './commands';
import { goOnAfterPause, stoppedByPause } from './controls';
import { councilBarrier, councilFindings, resolveCouncil } from './councils';
import { followLanding, landingOnMain, runGate, sensitiveFor } from './gate';
import {
  answerQuestions,
  launchProjectThread,
  projectCommit,
  send,
  stillWorking,
  waitForSilentEnd,
} from './launch';
import { readWorkOf, taskListLine } from './live';
import { modelNoted } from './model-note';
import { stageSetup } from './models';
import { decisionSent, sendBundle } from './questions';
import {
  AT_WORK,
  billingHeld,
  LANDED,
  landingBeside,
  landingCommit,
  landingInProject,
  leadReportOf,
  loadProject,
  mayWorkBeside,
  milestoneOf,
  milestoneRepo,
  milestoneT3ProjectId,
  projectRequestId,
  readyMilestones,
  sendRequestId,
  stageDone,
  stageKey,
  stageLine,
  stageTriesOf,
  stageWaits,
  testFilesOf,
  waitsFor,
  waitsToLand,
} from './record';
import { peekLandingHolder } from './repo-lock';
import { roadmapApproved, workGoesOn } from './roadmap';
import { PROJECT_SETTLE_TIMES } from './settle';
import { PROJECT_SHOTS_MAX } from './shots';
import {
  checksHoldForLanding,
  driveStage,
  notesLines,
  noteWaiting,
  onDefaultBranch,
  previousDone,
  reviewChecklist,
  stageWork,
} from './stages';
import { stepNumber } from './tell';
import { landingTurn, repoTurn } from './turns';
import { picturePath } from './upload';
import { decidedLines, forStep, priorFindings, verification } from './verification';
import { isLaunchCapped, stallLimit, wakeFor } from './wake';

/** A lead at work is noted as active at most this often. */
const ACTIVE_NOTE_MS = 60_000;

/** Why a superseded or failed builder thread is interrupted. */
const REPLACED_LEAD_REASON = 'Whombat ended this builder attempt because another attempt replaced it.';

/** Hard-failure reasons whose ended lead was replaced rather than asked to wrap up after Cancel. */
const HARD_REPLACED: ReadonlySet<string> = new Set(['unfinished', 'stalled', 'gone', 'refused']);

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

export { decidedLines };

/**
 * The project's brief as its builder reads it. A `/code` prompt's goal is the person's own prompt, given as they wrote
 * it, on lines of its own. Pure.
 */
export function briefLines(brief: ProjectRow['brief']): string[] {
  return BRIEF_LINES.flatMap(([k, name]) => {
    const value = brief[k];
    if (typeof value !== 'string' || !value) return [];
    if (k === 'goal' && brief.fromPrompt) return ['Goal: the person’s own prompt, as they wrote it:', value];
    return [`${name}: ${value}`];
  });
}

/** Where a lead sends its pictures: the box's addresses it may reach, and its own link's path. */
export interface PictureLink {
  bases: readonly string[];
  path: string;
}

/**
 * How a lead sends pictures of what it builds, so the person sees the step in the project's thread: a design's mockups
 * as after pictures, a changed screen before and after, a new screen after alone. Pure.
 */
export function pictureLines(link: PictureLink | null): string[] {
  if (!link?.bases.length) return [];
  const [base] = link.bases;
  return [
    'Pictures, only when your work is something people see (a screen, a page, a mockup), so the person sees the step in their chat:',
    `- A design stage: take a screenshot of each mockup screen (${SHOT_SIZE}, in light and dark where it has both) and send it as an after picture.`,
    `- Building or changing screens: before you change anything, take a screenshot of each screen you will change; when you are done, take the same screenshots again (same size, same state). A new screen has only an after picture. At most ${PROJECT_SHOTS_MAX} screens a stage.`,
    `- Save them as PNG in ${SHOTS_DIR}/ and add \`.whombat/\` to .git/info/exclude. Name each screen in a few plain words (“Rooms · light”).`,
    `- Send each one to Whombat, trying these addresses in order until one answers: ${link.bases.join(', ')}`,
    `  curl -sS --fail-with-body -X POST -H 'content-type: image/png' --data-binary @<file> '<address>${link.path}/shot?when=<before or after>&view=<screen name, URL-encoded>'`,
    '  The answer to an after picture of a screen that has a before lists the numbered areas that changed.',
    '- Then send one short note per number, in plain words for someone who isn’t a developer (“The rooms list is new.”):',
    `  curl -sS --fail-with-body -X POST -H 'content-type: application/json' --data '{"view":"<screen name>","notes":{"1":"…"}}' '${base}${link.path}/notes'`,
    '- When no address answers, say so in your report and go on: pictures never hold a stage up.',
  ];
}

/**
 * What a builder must know when another step of the project may work in the same repository at the same time: the
 * folders that are its own and the ones that are the other step's. Pure.
 */
export function besideLines(project: Pick<ProjectRow, 'milestones' | 'repo'>, m: ProjectMilestone): string[] {
  if (!m.paths?.length) return [];
  const repo = milestoneRepo(project, m)?.trim().toLowerCase();
  const others = project.milestones.filter(
    (x) =>
      x.stepId !== m.stepId &&
      !LANDED.includes(x.state) &&
      !!x.paths?.length &&
      milestoneRepo(project, x)?.trim().toLowerCase() === repo &&
      !waitsFor(project, x, m) &&
      !waitsFor(project, m, x) &&
      mayWorkBeside(project, x, m),
  );
  if (!others.length) return [];
  return [
    `- This step works in ${m.paths.join(', ')}. Another step of this project may work in this repository at the same time, in ${[...new Set(others.flatMap((x) => x.paths ?? []))].join(', ')}: leave those alone, and change shared files outside your paths (lockfiles, changelogs, numbered migrations or decisions) only where this step needs it. Merge the default branch into your branch before a stage line only when it changed files you change too; the landing merges the rest.`,
  ];
}

/**
 * What a builder whose step names its folders is told when no step of its own project works beside it: another
 * project's step may work in the same repository at the same time, in folders that don't overlap. Pure.
 */
export function pathsLines(m: Pick<ProjectMilestone, 'paths'>): string[] {
  if (!m.paths?.length) return [];
  return [
    `- This step works in ${m.paths.join(', ')}. Other work may go on in this repository at the same time, in other folders: keep your changes to yours, change shared files outside them (lockfiles, changelogs, numbered migrations or decisions) only where this step needs it, and merge the default branch into your branch before a stage line only when it changed files you change too; the landing merges the rest.`,
  ];
}

/** How many code-writing helpers a project's builder may run at once, as a checklist's lead does. */
const BUILDER_HELPERS = 3;

/** What a builder was told of the steps beside it, kept short (the list itself can be long): empty when nothing. Pure. */
export function besideKey(project: Pick<ProjectRow, 'milestones' | 'repo'>, m: ProjectMilestone): string {
  const text = besideLines(project, m).join('\n');
  return text ? sendRequestId('beside', text) : '';
}

/** The lead's brief for a milestone: the step, the project's brief, its stages and the rules of landing. Pure. */
export function leadBrief(
  project: Pick<ProjectRow, 'title' | 'brief' | 'milestones' | 'sensitive' | 'repo'> &
    Partial<Pick<ProjectRow, 'decisions' | 'questions'>>,
  m: ProjectMilestone,
  stepTitle: string,
  attempt: number,
  pictures: PictureLink | null = null,
  language: 'en' | 'nl' = 'en',
  memory: string | null = null,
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
    ...(councilFindings(m) ? [`Resolve every council finding before landing:\n${councilFindings(m)}`] : []),
    ...(m.uses ? [`Build on: ${m.uses}`] : []),
    `Stages, in this order: ${m.stages.join(', ')}.`,
    ...(done.length ? [`Done already, build on them: ${done.join(', ')}.`] : []),
    ...(resumeCommit
      ? [
          `An earlier builder worked on the ${stage} stage up to commit ${resumeCommit}, which is where your worktree starts. Continue from that commit — do not rewrite from scratch.`,
          ...(fixDetail && m.handoffs.fixWhy !== 'review'
            ? [`Fix these remaining issues from the last check/review:\n${fixDetail}`]
            : []),
        ]
      : retry
        ? [`This is try ${attempt}: an earlier try didn't finish.`]
        : []),
    ...priorFindings(m, stage, 'handover'),
    ...(m.byHand ? [`Left for the person by hand once it is built (never wait for it): ${m.byHand}`] : []),
    // The builder has no way into the Whombat's connections; its agent does the live part once the step lands.
    'You work here, in the repository on this computer. Live changes through the Whombat’s connections (its servers, routers and devices) are its agent’s once the step lands: build and test what they need (scripts, a dry run), and say in your last message exactly what the agent must run, where and in what order.',
    '',
    'The project:',
    ...briefLines(project.brief),
    ...(decidedLines(project, m.stepId).length ? ['', ...decidedLines(project, m.stepId)] : []),
    ...(memory ? ['', memory] : []),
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
    ...(() => {
      const beside = besideLines(project, m);
      return beside.length ? beside : pathsLines(m);
    })(),
    taskListLine(language),
    "- If you can't finish, say why in a few lines and end without a stage line.",
    '- Before each stage line, check your commit against the second reviewer’s checklist below yourself and fix what it finds first. A review’s notes besides its blocking problems are suggestions: take them where they are cheap and in this stage’s scope.',
    '- Before each stage line, say in two or three plain sentences what you built and what the person can try, and what is left for them by hand, if anything.',
    '',
    'The second reviewer’s checklist (yours too):',
    ...reviewChecklist(project, m),
    '',
    // A step may hold several grouped fixes (a council's findings become one or two steps): helpers take its
    // independent parts the way a checklist's lead uses them.
    ...subagentRules(BUILDER_HELPERS),
    ...(pictureLines(pictures).length ? ['', ...pictureLines(pictures)] : []),
    '',
    ...verification(stage, resumeCommit && m.handoffs.fixWhy === 'review' ? 'fix' : 'build'),
    `Start with this stage. ${stageWork(m, stage)}`,
    ...notesLines(m, stage),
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

/** Decisions made after the brief go to the builder between tools. Never start a turn for a decision. */
async function steerBuilder(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
  launch: ProjectLaunchRow,
): Promise<void> {
  if (
    !launch.threadId ||
    m.state !== 'running' ||
    stageWaits(m) !== 'work' ||
    (m.handoffs.tell && m.handoffs.tell !== m.handoffs.told)
  )
    return;
  // A step that may come to work beside this one in its repository after its brief: its builder hears whose folders
  // are whose.
  const beside = besideLines(project, m).join('\n');
  const told = besideKey(project, m);
  if (beside && told !== (m.handoffs.besideSent ?? '') && roadmapApproved(project)) {
    await callT3(
      services,
      connection,
      't3_thread_send',
      {
        threadId: launch.threadId,
        mode: 'steer',
        message: `Another step of this project may now work in this repository beside this one. Keep the same stage, checks and handoff.\n${beside}`,
        clientRequestId: sendRequestId(launch.requestId, 'beside', beside),
      },
      'things.action',
    );
    await services.pipeline.commit(
      decisionSent,
      { projectId: project.id, requestId: launch.requestId, beside: told },
      projectCommit(project),
    );
  }
  // A lead already at work during the update has no count. Its brief included earlier decisions.
  const from =
    typeof m.handoffs.decisionsSent === 'number'
      ? m.handoffs.decisionsSent
      : project.decisions.findIndex((d) => Date.parse(d.at) > launch.sentAt.getTime());
  if (from < 0) return;
  for (const [i, d] of project.decisions.slice(from).entries()) {
    // A condition on the council of the step beside it is that step's builder's to fix.
    if (!forStep(d, m.stepId)) {
      await services.pipeline.commit(
        decisionSent,
        { projectId: project.id, requestId: launch.requestId, count: from + i + 1 },
        projectCommit(project),
      );
      continue;
    }
    const message = [
      'A decision for this project. Apply it where relevant within the approved step. Keep the same stage, checks and handoff.',
      d.title,
      d.choice,
      d.why,
    ]
      .filter(Boolean)
      .join('\n');
    await callT3(
      services,
      connection,
      't3_thread_send',
      {
        threadId: launch.threadId,
        mode: 'steer',
        message,
        clientRequestId: sendRequestId(launch.requestId, 'decision', d.id),
      },
      'things.action',
    );
    await services.pipeline.commit(
      decisionSent,
      {
        projectId: project.id,
        requestId: launch.requestId,
        count: from + i + 1,
      },
      projectCommit(project),
    );
  }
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
  // Nobody watches a project's lead live: a question it asks is answered with its own first choice, else told to
  // decide from the brief, so it never waits for a person who isn't there.
  if (needs.kind === 'pending' && state.activity.asks)
    await answerQuestions(services, connection, launch.threadId).catch((err: unknown) =>
      services.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'project: a lead’s question'),
    );
  if (needs.kind !== 'ended') {
    if (state.status === 'running' && needs.kind === 'nothing')
      await steerBuilder(services, connection, project, m, launch).catch((err: unknown) => {
        if (signedOut(err)) throw err;
        // The turn may have just finished. Keep reading progress and retry on the next working turn.
        services.log.warn(
          { projectId: project.id, err: err instanceof Error ? err.name : 'error' },
          'project: decision not sent',
        );
      });
    // Its task list and helpers, for the work on top of the project's thread.
    const taskChanged = await readWorkOf(services, connection, launch.threadId, state.items);
    // Work going on is a job event: a long run isn't a stall. Ordinary activity is noted at most once a minute.
    const at = typeof m.handoffs.eventAt === 'string' ? Date.parse(m.handoffs.eventAt) : 0;
    const activity = activitySummary(raw);
    const moved = state.items !== m.handoffs.items || (activity !== null && activity !== m.handoffs.activity);
    if (taskChanged || (moved && services.clock().getTime() - at >= ACTIVE_NOTE_MS))
      await services.pipeline.commit(
        leadActive,
        {
          projectId: project.id,
          stepId: m.stepId,
          items: state.items,
          moved: taskChanged,
          ...(activity ? { activity } : {}),
        },
        projectCommit(project),
      );
    return;
  }
  const runId = needs.runId ?? '-';
  if (m.handoffs.leadRun === runId) return;
  // A lead waiting on its own tests or helpers hasn't answered yet: its report comes in the run they start. That wait
  // is work going on, so a long build isn't taken for a stall (unless it hangs).
  if (await stillWorking(services, connection, launch.threadId)) {
    await noteWaiting(services, project, m, 'Builder waiting on its own long command', {
      id: launch.threadId,
      items: state.items,
    });
    return;
  }
  const answerInfo = await readLastAnswerInfo(services, connection, launch.threadId, state.items);
  const answer = answerInfo?.text ?? null;
  let report = leadReportOf(answer);
  // Told to land, it didn't say what landed: when the default branch holds the approved commit, it landed all the
  // same, and what landed is checked rather than the work done again.
  if (report.kind === 'none' && m.state === 'landing' && m.approvedCommit) {
    const seen = typeof m.handoffs.mainSeen === 'string' ? m.handoffs.mainSeen : null;
    const head = await landedHead(services, project, m, m.approvedCommit, seen);
    if (head) report = { kind: 'landed', commit: head };
  }
  // The person's pause stopped this run: the builder goes on from where it stopped, which is no failed try.
  if (report.kind === 'none' && stoppedByPause(m, launch)) {
    await goOnAfterPause(services, connection, project, m, launch, runId);
    return;
  }
  const answeredThisRun =
    !!answerInfo && (!answerInfo.runId || !needs.runId || answerInfo.runId === needs.runId);
  const expectsReport =
    (m.state === 'landing' && typeof m.handoffs.landTold === 'string') ||
    (m.state === 'running' && stageWaits(m) === 'work');
  // A completed/idle wake turn with no reply of its own can be a quiet mid-turn pause (long streaming or compaction)
  // that resumes seconds later: re-check for a short window before counting a hard failure and replacing the builder.
  if (
    report.kind === 'none' &&
    expectsReport &&
    !answeredThisRun &&
    (await waitForSilentEnd(services, project, m, {
      status: state.status,
      key: `lead:${launch.threadId}#${runId}#${state.items}`,
      items: state.items,
    }))
  )
    return;
  // GitHub answers some reads only for the full id, so a short one is kept as GitHub has it.
  if (report.kind !== 'none') {
    const full = await fullSha(services, project, m, report.commit);
    if (!full) return;
    report = { ...report, commit: full };
  }
  // What the lead said: why, when it didn't finish what it was told (the person hears it); else what it built and what
  // is left by hand, for the agent's word when the step lands and at the end.
  const unfinished = report.kind === 'none' || (m.state === 'landing' && report.kind !== 'landed');
  const said = unfinished && answeredThisRun ? answer?.trim().slice(0, 2000) : undefined;
  const summary = unfinished ? undefined : leadSummaryOf(answer);
  const testFiles = report.kind === 'stage' ? testFilesOf(answer) : undefined;
  const read = await services.pipeline.commit(
    leadReported,
    {
      projectId: project.id,
      stepId: m.stepId,
      runId,
      report,
      ...(said ? { detail: said } : {}),
      ...(summary ? { summary } : {}),
      ...(testFiles ? { testFiles } : {}),
    },
    projectCommit(project),
  );
  // Interrupt an ended attempt right away (no-op if idle) so one that wakes up mid-flight cannot keep working.
  if (read.status === 'ok' && (read.result.next === 'retry' || read.result.next === 'stopped'))
    await interruptThreads(services, project, [launch], REPLACED_LEAD_REASON, connection);
  // The report moved the step (to its review, the landing check, a fix or a new builder): its next hop runs right after
  // this pass rather than at the next tick.
  if (read.status === 'ok' && read.result.next !== 'seen') kickPass(services);
}

/** What a lead said before its stage or landing line, short, for the agent: the last few lines of prose. Pure. */
export function leadSummaryOf(answer: string | null | undefined): string | null {
  const lines = (answer ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\[whombat:/i.test(l.replace(/^[`*_\s]+/, '')) && !l.startsWith('```'));
  const text = lines.slice(-6).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.length > 600 ? `…${text.slice(-599)}` : text;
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
 * Checks recent unsettled ended leads of a milestone and interrupts any that are still working (or woke back up after
 * a replacement started). Never interrupts a thread that currently owns a live launch of the project. Returns true
 * while any earlier lead is still working or unreachable, so a replacement waits to start beside it.
 */
async function earlierLeadWorks(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
  opts: { hasLive?: boolean } = {},
): Promise<boolean> {
  const cutoff = new Date(services.clock().getTime() - PROJECT_SETTLE_TIMES.giveUpMs);
  const ended = await services.db
    .select()
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, project.id),
        eq(projectLaunches.milestoneId, m.stepId),
        eq(projectLaunches.kind, 'lead'),
        eq(projectLaunches.state, 'ended'),
        isNull(projectLaunches.settledAt),
        gt(projectLaunches.endedAt, cutoff),
      ),
    )
    .orderBy(desc(projectLaunches.endedAt), desc(projectLaunches.sentAt))
    .limit(20);
  if (!ended.length) return false;
  const liveRows = await services.db
    .select({ threadId: projectLaunches.threadId })
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, project.id),
        inArray(projectLaunches.state, ['sent', 'started']),
        isNotNull(projectLaunches.threadId),
      ),
    );
  const liveThreads = new Set(liveRows.map((r) => r.threadId).filter((id): id is string => !!id));
  const seen = new Set<string>();
  let busy = false;
  for (const prev of ended) {
    if (!prev.threadId) {
      // Cancel ended it before T3 Code answered: it may have started all the same. Asked again under the same id, T3
      // Code gives back that thread (which is told to stop) or says it started none; the next lead waits until it
      // knows. Only on the sign-in it went out on: on another, T3 Code doesn't know the id and would start it anew.
      if (
        opts.hasLive ||
        prev.answeredAt ||
        !project.connectionId ||
        prev.credentialVersion !== connection.credentialVersion
      )
        continue;
      const out = await send(services, project, project.connectionId, prev.requestId, prev.call);
      if (out.status !== 'refused') busy = true;
      continue;
    }
    if (liveThreads.has(prev.threadId) || seen.has(prev.threadId)) continue;
    seen.add(prev.threadId);
    // T3 Code not reachable now: wait rather than start a lead beside one that may still work.
    const working = await stillWorking(services, connection, prev.threadId).catch((err: unknown) => {
      if (signedOut(err)) throw err;
      return null;
    });
    if (working === false) continue;
    if (working === true) {
      // Once a replacement is live, or when a hard failure ended the attempt, stop immediately so two builders cannot
      // run side by side. After Cancel with no replacement yet, repeat the safe-point stop so it can finish pushing.
      const hardStop =
        opts.hasLive || (typeof m.handoffs.fixWhy === 'string' && HARD_REPLACED.has(m.handoffs.fixWhy));
      if (hardStop) await interruptThreads(services, project, [prev], REPLACED_LEAD_REASON, connection);
      else await stopThreads(services, project, [prev]);
    }
    busy = true;
  }
  return busy;
}

/**
 * The picture link of a lead launch: the box's addresses the person's computer may reach, and the launch's own path.
 * Made from the launch's request id, so the call sent again after a restart carries the same link. Null when the box
 * has no address to give.
 */
function pictureLink(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
  stage: ProjectStage,
  attempt: number,
): PictureLink | null {
  const bases = councilWays(services, connection.baseUrl);
  if (!bases.length) return null;
  const requestId = projectRequestId({
    projectId: project.id,
    milestoneId: m.stepId,
    stage,
    attempt,
    kind: 'lead',
  });
  return { bases, path: picturePath(services, requestId) };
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
        eq(projectLaunches.milestoneId, m.stepId),
        eq(projectLaunches.kind, 'lead'),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    )
    .limit(1);
  // Re-check unsettled ended leads even when a replacement is already live, in case one woke up after launch.
  const earlierBusy = await earlierLeadWorks(services, connection, project, m, { hasLive: !!live });
  if (live || earlierBusy) return;
  const attempt = Math.max(1, attemptOf(m));
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  // Who builds this stage, as the milestone's copy of Settings says and T3 Code runs now.
  const k = stageSetup(m, stage);
  const choice = chooseModel(
    k.builder,
    k.fallback,
    k.builder
      ? await t3Caps(services, project.burrowId, [k.builder, ...(k.fallback ? [k.fallback] : [])])
      : null,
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
  let effectiveResume = resumeCommit;
  if (effectiveResume && (await onDefaultBranch(services, project, m, effectiveResume).catch(() => null))) {
    if (m.handoffs.earlyOk !== effectiveResume) {
      await services.pipeline.commit(
        pauseProject,
        { projectId: project.id, why: 'landed_early', stepId: m.stepId },
        projectCommit(project),
      );
      return;
    }
    // The person looked at work already on the default branch and chose to carry on building: start fresh from main.
    effectiveResume = null;
  }
  const leadMilestone: ProjectMilestone =
    effectiveResume === resumeCommit
      ? m
      : { ...m, handoffs: { ...m.handoffs, [stageKey(stage, 'ResumeCommit')]: null } };
  // Continue from the last pushed commit on a handover/resume, else from what passed before, else fresh.
  const builtOn = effectiveResume || (m.stage && previousDone(m, m.stage)) || null;
  const base = builtOn ? { baseRef: builtOn } : await freshBase(services, project, m);
  const out = await launchProjectThread(services, project, {
    milestoneId: m.stepId,
    stage,
    attempt,
    kind: 'lead',
    beside: besideKey(project, leadMilestone),
    call: {
      ...placeArgs({ kind: 'worktree', projectId: t3ProjectId, ...base }),
      title: launchTitle(await leadName(services.db, project.agentId), title),
      message: leadBrief(
        project,
        leadMilestone,
        title,
        attempt,
        pictureLink(services, connection, project, m, stage, attempt),
        languageOf(await burrowLocale(services, project.burrowId)),
        await projectMemoryForWork(services.db, {
          burrowId: project.burrowId,
          connectionId: connection.id,
          t3ProjectId,
        }),
      ),
      // Nobody is there to approve its commands: a narrower mode stalls on the first one.
      runtimeMode: 'full-access',
      ...(choice.use === 'model' ? { modelSelection: choice.selection } : {}),
    },
  });
  // T3 Code said no: a failed try, and the next lead goes out under a new id.
  if (out.status === 'refused')
    await services.pipeline.commit(
      launchRefused,
      { projectId: project.id, stepId: m.stepId, kind: 'lead', ...(out.why ? { detail: out.why } : {}) },
      projectCommit(project),
    );
}

/**
 * Where a step starts when nothing passed before it: the repository's default branch as GitHub names it, fetched fresh
 * from the remote. A folder linked to GitHub after `git init` has no `origin/HEAD` (only a clone sets it), and T3 Code
 * refuses that base at once; `origin/HEAD` stays the way while GitHub can't say.
 */
async function freshBase(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<{ baseRef: string; fromOrigin?: boolean }> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return { baseRef: 'origin/HEAD' };
  try {
    const { defaultBranch } = await githubScope.run({ burrowId: project.burrowId }, () =>
      adapter.getRepo(repo),
    );
    return defaultBranch ? { baseRef: defaultBranch, fromOrigin: true } : { baseRef: 'origin/HEAD' };
  } catch {
    return { baseRef: 'origin/HEAD' };
  }
}

/**
 * Work that exceeded its idle limit starts over once by itself (a fresh builder or reviewer); the second time the
 * milestone stops and the person is told. A step waiting for the person's own Go ahead, or for tomorrow's launch limit,
 * isn't stalled.
 */
async function recoverStalls(services: Services, project: ProjectRow): Promise<void> {
  const now = services.clock();
  for (const m of project.milestones) {
    if (
      !AT_WORK.includes(m.state) ||
      typeof m.handoffs.waitingForProject === 'string' ||
      billingHeld(m) ||
      isLaunchCapped(m, now) ||
      // Waiting at the gate while the step beside it lands is no stall: its checks are read again after.
      landingBeside(project, m) ||
      project.ask?.stepId === m.stepId
    )
      continue;
    const since = typeof m.handoffs.eventAt === 'string' ? m.handoffs.eventAt : null;
    if (!since || now.getTime() - Date.parse(since) < stallLimit(m)) continue;
    const res = await services.pipeline.commit(
      stageStalled,
      { projectId: project.id, stepId: m.stepId, since },
      projectCommit(project),
    );
    if (res.status === 'ok' && res.result.stop.length) await stopThreads(services, project, res.result.stop);
  }
}

/**
 * Whether another project's step lands in the repository where this step waits to land: at the gate, or through it
 * with its order to land still to go out (its project went on again after a pause). Landings go one at a time per
 * repository. Asked under the repository's lock (`landingTurn`) only when the answer may change something: such a
 * landing is seen now, or was before.
 */
async function landingElsewhere(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<boolean> {
  if (!waitsToLand(m)) return false;
  if (
    typeof m.handoffs.landingHeldBy !== 'string' &&
    !(await peekLandingHolder(services.db, project, m, services.clock()))
  )
    return false;
  const res = await services.pipeline.commit(
    landingTurn,
    { projectId: project.id, stepId: m.stepId },
    projectCommit(project),
  );
  return res.status !== 'ok' || res.result.waiting;
}

/**
 * A resumed step may wait on another project. Its independent partner can keep working.
 */
async function waitsItsTurn(services: Services, project: ProjectRow): Promise<ProjectRow | null> {
  const held = project.milestones.filter(
    (m) => AT_WORK.includes(m.state) && typeof m.handoffs.waitingForProject === 'string',
  );
  if (!held.length) return project;
  for (const step of held)
    await services.pipeline.commit(
      repoTurn,
      { projectId: project.id, stepId: step.stepId },
      projectCommit(project),
    );
  const now = await loadProject(services.db, project.burrowId, project.id);
  return now?.state === 'running' ? now : null;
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
    let project = await waitsItsTurn(services, start);
    if (!project) return;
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
    for (const l of leads) {
      if (typeof milestoneOf(project, l.milestoneId)?.handoffs.waitingForProject === 'string') continue;
      await readLead(services, connection, project, l);
      project = await reload();
      if (project?.state !== 'running') return;
    }
    // Nothing starts without the roadmap's approval as it stands now; while a redraft waits for it, the milestone at
    // work goes on under the approval it started with.
    if (project?.state !== 'running') return;
    const live = project;
    if (!roadmapApproved(live) && !live.milestones.some((m) => workGoesOn(live, m))) return;
    const titles = await stepTitles(services, project);
    for (const step of project.milestones.filter((x) => AT_WORK.includes(x.state))) {
      const m = milestoneOf(project, step.stepId);
      if (!m || typeof m.handoffs.waitingForProject === 'string') continue;
      if (!workGoesOn(project, m)) continue;
      const commit = landingCommit(m);
      if (commit && m.councils.length) {
        const barrier = await councilBarrier(services.db, m, commit);
        if (barrier) {
          if (barrier.kind !== 'wait')
            await services.pipeline.commit(
              resolveCouncil,
              { projectId: project.id, stepId: m.stepId },
              projectCommit(project),
            );
          project = await reload();
          if (project?.state !== 'running') return;
          continue;
        }
      }
      if (m.state === 'running')
        await driveStage(services, connection, project, m, titles.get(m.stepId) ?? project.title);
      // A Go ahead asked at the gate on a record from before doesn't hold it: the gate withdraws that ask. A pass the
      // half hour gave is read again before every order to land: at the gate, right before the first goes out, and
      // when T3 Code missed the order and it goes out again.
      else if (
        m.state === 'gate' &&
        typeof m.handoffs.ready === 'string' &&
        !landingInProject(project, m) &&
        !(await landingElsewhere(services, project, m)) &&
        (await checksHoldForLanding(services, project, m))
      )
        await runGate(services, connection, project, m, (p, x) => checksHoldForLanding(services, p, x));
      else if (
        m.state === 'landing' &&
        !(await landingElsewhere(services, project, m)) &&
        (await checksHoldForLanding(services, project, m))
      )
        await followLanding(services, connection, project, m);
      project = await reload();
      if (project?.state !== 'running') return;
      // A stage that passed its last review and checks reached the gate: the gate runs in the pass right after this
      // one, which reads the checks again of its own before the order to land, rather than at the next tick.
      if (m.state === 'running' && milestoneOf(project, m.stepId)?.state === 'gate') kickPass(services);
    }
    await recoverStalls(services, project);
    project = await reload();
    if (project?.state !== 'running') return;
    for (const next of readyMilestones(project)) {
      await services.pipeline.commit(
        startMilestone,
        { projectId: project.id, stepId: next.stepId },
        projectCommit(project),
      );
      project = await reload();
      if (project?.state !== 'running') return;
    }
    for (const step of project.milestones.filter((m) => m.state === 'running')) {
      if (typeof step.handoffs.waitingForProject === 'string') continue;
      await lead(services, connection, project, step);
      project = await reload();
      if (project?.state !== 'running') return;
    }
    // Questions for the person go out together, at most once a day; then the agent hears of what happened.
    if (project.questions.some((q) => q.bundle === null && q.answer === null)) {
      await services.pipeline.commit(sendBundle, { projectId: project.id }, projectCommit(project));
      project = await reload();
      if (project?.state !== 'running') return;
    }
    await wakeFor(services, project);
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
