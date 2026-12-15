/**
 * Reading a project's record (docs/decisions/projects.md): where it stands, its milestones and launches. Pure helpers
 * and plain reads; every write goes through `projects/commands.ts`.
 */
import { createHash } from 'node:crypto';
import type { ProjectPhase } from '@whombat/core';
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  type MilestoneCheck,
  PROJECT_STAGES,
  type ProjectDay,
  type ProjectLaunchKind,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
  projects,
} from '../db/schema/index';
import { notFound } from '../lib/errors';

/**
 * What is sensitive in Whombat's own repository unless the person widened it: migrations, the protocol and contract
 * packages, keys, money and the commit pipeline. A list only grows without the person's word.
 */
export const WHOMBAT_SENSITIVE: readonly string[] = [
  'apps/server/src/db/migrations/',
  'packages/protocol/',
  'packages/core/src/contracts/',
  'packages/control-contracts/',
  'packages/secure-channel/',
  'contracts/',
  'apps/server/src/keys/',
  'packages/core/src/keys/',
  'apps/server/src/vault/',
  'packages/core/src/vault/',
  'apps/server/src/finance/',
  'packages/core/src/finance/',
  'apps/server/src/commit/',
];

/** States in which a milestone is at work, and after which dependent steps may start. */
export const AT_WORK: readonly string[] = ['running', 'gate', 'landing'];
export const LANDED: readonly string[] = ['landed', 'in_beta', 'done'];

/** States in which a project is over: nothing of it runs or is followed any more. */
export const PROJECT_ENDED = ['finished', 'withdrawn'] as const;

/** Brake pauses caused by a step failing or stopping: tapping Go ahead on a redraft carries on from these. */
export const FAILED_STEP_PAUSES: ReadonlySet<string> = new Set([
  'tries',
  'stage_tries',
  'refused',
  'stalled',
]);

/**
 * Failed-step brakes Whombat lifts by itself: the step starts again with a fresh builder from its last pushed commit,
 * up to `MAX_RESTARTS` times, before it pauses for the person. A refusal T3 Code repeats won't change by itself, so it
 * isn't one.
 */
export const SELF_RESTARTS: ReadonlySet<string> = new Set(['tries', 'stage_tries', 'stalled']);

/** How often a stopped step starts again by itself before the project pauses for the person. */
export const MAX_RESTARTS = 2;

/** How often a step started again by itself since the person last let it go on. Pure. */
export const restartsOf = (m: Pick<ProjectMilestone, 'handoffs'>) =>
  typeof m.handoffs.restarts === 'number' ? m.handoffs.restarts : 0;

/** Pause reasons tied to one step's failure or early/differing landing: confirming that step landed lifts them. */
export const STEP_PAUSE_REASONS: ReadonlySet<string> = new Set([
  ...FAILED_STEP_PAUSES,
  'landed_early',
  'landed_differs',
]);

/**
 * The `clientRequestId` of one launch: from the record (project, milestone, stage, attempt, kind), never from a turn,
 * so every try of the same launch, before or after a restart, carries the same id. Pure.
 */
export function projectRequestId(input: {
  projectId: string;
  milestoneId: string;
  stage: ProjectStage;
  attempt: number;
  kind: ProjectLaunchKind;
}): string {
  const hash = createHash('sha256')
    .update([input.projectId, input.milestoneId, input.stage, String(input.attempt), input.kind].join('\n'))
    .digest('hex');
  return `wbp-${hash.slice(0, 40)}`;
}

/**
 * The `clientRequestId` of one message Whombat sends a project's thread, from what it says and where: sent again after
 * a restart, T3 Code knows it already and doesn't deliver it twice. Pure.
 */
export function sendRequestId(...parts: string[]): string {
  return `wbs-${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 40)}`;
}

/** Whether `path` is under one of the sensitive prefixes (a prefix ending in `/` is a folder, else one file). Pure. */
export function isSensitivePath(path: string, sensitive: readonly string[]): boolean {
  return sensitive.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
}

/**
 * The sensitive list of one milestone: Whombat's own in its own repository, the project's and the milestone's. A list
 * only grows. Pure.
 */
export function sensitiveOf(
  project: Pick<ProjectRow, 'sensitive'>,
  milestone?: Pick<ProjectMilestone, 'sensitive'>,
  ownRepository = false,
): string[] {
  return [
    ...new Set([
      ...(ownRepository ? WHOMBAT_SENSITIVE : []),
      ...project.sensitive,
      ...(milestone?.sensitive ?? []),
    ]),
  ];
}

export async function loadProject(db: Db | Tx, burrowId: string, id: string): Promise<ProjectRow | null> {
  const [row] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.burrowId, burrowId)));
  return row ?? null;
}

/** The project whose roadmap a plan is, locked for the caller's commit when `lock`. */
export async function projectOfPlan(db: Db | Tx, planId: string, lock = false): Promise<ProjectRow | null> {
  const q = db.select().from(projects).where(eq(projects.planId, planId));
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

/** The project a T3 Code thread was started for, if any. */
export async function projectOfThread(
  db: Db | Tx,
  connectionId: string,
  threadId: string,
): Promise<{ projectId: string; kind: ProjectLaunchKind } | null> {
  const [row] = await db
    .select({ projectId: projectLaunches.projectId, kind: projectLaunches.kind })
    .from(projectLaunches)
    .where(and(eq(projectLaunches.connectionId, connectionId), eq(projectLaunches.threadId, threadId)));
  return row ?? null;
}

/** The projects of a burrow that haven't ended, oldest first. */
export async function openProjects(db: Db | Tx, burrowId?: string): Promise<ProjectRow[]> {
  return db
    .select()
    .from(projects)
    .where(
      burrowId ? and(isNull(projects.endedAt), eq(projects.burrowId, burrowId)) : isNull(projects.endedAt),
    )
    .orderBy(asc(projects.createdAt), asc(projects.id));
}

export function milestoneOf(
  project: Pick<ProjectRow, 'milestones'>,
  stepId: string,
): ProjectMilestone | null {
  return project.milestones.find((m) => m.stepId === stepId) ?? null;
}

/** A milestone changed in place; unknown steps are refused. Pure. */
export function withMilestone(
  project: Pick<ProjectRow, 'milestones'>,
  stepId: string,
  change: (m: ProjectMilestone) => ProjectMilestone,
): ProjectMilestone[] {
  let found = false;
  const next = project.milestones.map((m) => {
    if (m.stepId !== stepId) return m;
    found = true;
    return change(m);
  });
  if (!found) throw notFound('Milestone');
  return next;
}

type Schedule = Pick<ProjectRow, 'milestones'> & Partial<Pick<ProjectRow, 'repo'>>;

/** Recheck the repositories at start too, in case the project changed its default repository. */
export function independentPair(
  project: Schedule,
  first: ProjectMilestone,
  second: ProjectMilestone,
): boolean {
  const a = (first.repo ?? project.repo)?.trim().toLowerCase();
  const b = (second.repo ?? project.repo)?.trim().toLowerCase();
  return (
    !!a &&
    !!b &&
    a !== b &&
    !!second.parallelWithPrevious &&
    !first.parallelWithPrevious &&
    !second.uses &&
    !first.councils.length &&
    !second.councils.length &&
    project.milestones.indexOf(second) === project.milestones.indexOf(first) + 1
  );
}

/**
 * At most this many steps of one project work at the same time: every builder, reviewer and council runs on the
 * person's own computer, and each extra step is one more thing to follow.
 */
export const MAX_AT_WORK = 2;

/**
 * A path as a list of folder names, for comparing: `server/`, `server` and `./server` are the same, and `.` is the
 * whole repository (no names, so it overlaps every path). Case is ignored: on a Mac `App` and `app` are one folder.
 * Pure.
 */
const segments = (path: string) =>
  path
    .trim()
    .toLowerCase()
    .split('/')
    .filter((part) => part && part !== '.');

/** Whether two repo-relative paths touch the same files: one is the other or lies inside it. Pure. */
export function pathsOverlap(a: string, b: string): boolean {
  const x = segments(a);
  const y = segments(b);
  const n = Math.min(x.length, y.length);
  return x.slice(0, n).every((part, i) => part === y[i]);
}

/** Whether `inner` is `outer` or lies inside it. Pure. */
const pathWithin = (inner: string, outer: string) => {
  const x = segments(inner);
  const y = segments(outer);
  return y.length <= x.length && y.every((part, i) => part === x[i]);
};

/**
 * Whether a step's folders, changed from `was` to `next`, now cover files they didn't: a new folder outside the old
 * ones, or none named any more (the whole repository). A step that named none already works everywhere. Pure.
 */
export function pathsWiden(was: readonly string[] | undefined, next: readonly string[] | undefined): boolean {
  const a = was ?? [];
  const b = next ?? [];
  if (!a.length) return false;
  return !b.length || b.some((y) => !a.some((x) => pathWithin(y, x)));
}

/**
 * Whether two steps may work at the same time, besides what they need of each other: in different repositories, or in
 * one when both name the paths they work in and none of them overlap. A roadmap from before says so only for an
 * approved pair. Pure.
 */
export function mayWorkBeside(project: Schedule, a: ProjectMilestone, b: ProjectMilestone): boolean {
  if (!a.needs || !b.needs) return independentPair(project, a, b) || independentPair(project, b, a);
  const ra = milestoneRepo({ repo: project.repo ?? null }, a)
    ?.trim()
    .toLowerCase();
  const rb = milestoneRepo({ repo: project.repo ?? null }, b)
    ?.trim()
    .toLowerCase();
  if (!ra || !rb) return false;
  if (ra !== rb) return true;
  return pathsApart(a.paths, b.paths);
}

/**
 * Whether two steps in one repository keep out of each other's files: both name the folders they work in and none of
 * them overlap. A step that names none works in the whole repository. The same rule holds for two steps of one project
 * and for steps of two projects. Pure.
 */
export function pathsApart(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const pa = a ?? [];
  const pb = b ?? [];
  return !!pa.length && !!pb.length && pa.every((x) => pb.every((y) => !pathsOverlap(x, y)));
}

/**
 * Whether a step waits for its turn to land: at the gate, or through it with its order to land still to go out (its
 * project paused before the order, or T3 Code missed it). Pure.
 */
export const waitsToLand = (m: Pick<ProjectMilestone, 'state' | 'approvedCommit' | 'handoffs'>) =>
  m.state === 'gate' || (m.state === 'landing' && m.handoffs.landTold !== m.approvedCommit);

/** Whether a pass saw another project's step landing where this one waits to land (`landingHeldBy`). Pure. */
export const landingHeld = (m: Pick<ProjectMilestone, 'state' | 'approvedCommit' | 'handoffs'>) =>
  waitsToLand(m) && typeof m.handoffs.landingHeldBy === 'string';

/**
 * A step that no longer waits to land (it was told to, left the gate, went back to its builder or started over)
 * forgets whose landing it waited for: a name left behind would hide a real stall. Pure.
 */
export const forgetLandingWait = (m: ProjectMilestone): ProjectMilestone =>
  m.handoffs.landingHeldBy != null && !waitsToLand(m)
    ? { ...m, handoffs: { ...m.handoffs, landingHeldBy: null } }
    : m;

/**
 * Whether another step is landing in this step's repository: two land one after the other, and the second waits
 * meanwhile without that counting as a stall. Another project's step counts too, once a pass saw it landing there
 * (`landingHeld`): then it waits at the gate, or with its order to land held back. Pure.
 */
export function landingBeside(project: Schedule, m: ProjectMilestone): boolean {
  return landingHeld(m) || landingInProject(project, m);
}

/** Whether another step of the same project is landing in this step's repository while it waits at the gate. Pure. */
export function landingInProject(project: Schedule, m: ProjectMilestone): boolean {
  if (m.state !== 'gate') return false;
  const repo = milestoneRepo({ repo: project.repo ?? null }, m)
    ?.trim()
    .toLowerCase();
  return (
    !!repo &&
    project.milestones.some(
      (x) =>
        x.stepId !== m.stepId &&
        x.state === 'landing' &&
        milestoneRepo({ repo: project.repo ?? null }, x)
          ?.trim()
          .toLowerCase() === repo,
    )
  );
}

/**
 * The milestones about to be saved, with the clock started again for a step waiting at the gate in a repository where
 * another step just stopped landing (it landed, or went back to work): the wait doesn't read as a stall before its gate
 * runs. Pure.
 */
export function afterLanding(
  project: Schedule,
  milestones: ProjectMilestone[],
  at: string,
): ProjectMilestone[] {
  const key = (x: ProjectMilestone) =>
    milestoneRepo({ repo: project.repo ?? null }, x)
      ?.trim()
      .toLowerCase();
  const was = new Map(project.milestones.map((x) => [x.stepId, x.state]));
  const ended = new Set(
    milestones.flatMap((x) => (was.get(x.stepId) === 'landing' && x.state !== 'landing' ? [key(x)] : [])),
  );
  ended.delete(undefined);
  ended.delete('');
  if (!ended.size) return milestones;
  return milestones.map((x) =>
    x.state === 'gate' && ended.has(key(x)) ? { ...x, handoffs: { ...x.handoffs, eventAt: at } } : x,
  );
}

/** The step that finished last: with steps side by side, not always the roadmap's last one. Pure. */
export function lastFinished(milestones: readonly ProjectMilestone[]): ProjectMilestone | undefined {
  const when = (m: ProjectMilestone) => m.inBetaAt ?? m.landedAt ?? '';
  return milestones.reduce<ProjectMilestone | undefined>(
    (a, b) => (!a || when(b) >= when(a) ? b : a),
    undefined,
  );
}

/**
 * The steps a step waits for: what its roadmap says, or on a roadmap from before every earlier step except the other
 * half of an approved pair. Pure.
 */
export function needsOf(project: Schedule, m: ProjectMilestone): string[] {
  if (m.needs) return m.needs;
  const i = project.milestones.indexOf(m);
  const previous = project.milestones[i - 1];
  const together = !!previous && independentPair(project, previous, m);
  return project.milestones.slice(0, Math.max(0, together ? i - 1 : i)).map((x) => x.stepId);
}

/** Whether step `a` waits for step `b`, directly or through the steps it needs. Pure. */
export function waitsFor(project: Schedule, a: ProjectMilestone, b: ProjectMilestone): boolean {
  const seen = new Set<string>();
  const queue = [...needsOf(project, a)];
  while (queue.length) {
    const id = queue.shift() as string;
    if (id === b.stepId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const x = project.milestones.find((y) => y.stepId === id);
    if (x) queue.push(...needsOf(project, x));
  }
  return false;
}

/** No later work (including a manual landing) can skip a step it needs. */
export function predecessorsLanded(project: Schedule, m: ProjectMilestone): boolean {
  const i = project.milestones.indexOf(m);
  if (i < 0) return false;
  const landed = (id: string) => project.milestones.some((x) => x.stepId === id && LANDED.includes(x.state));
  if (m.needs) return m.needs.every(landed);
  // A roadmap from before: every earlier step, except the other half of an approved pair.
  const previous = project.milestones[i - 1];
  const together = previous && independentPair(project, previous, m);
  return (
    project.milestones.slice(0, together ? i - 1 : i).every((x) => LANDED.includes(x.state)) &&
    (!m.dependsOn || landed(m.dependsOn))
  );
}

/**
 * The queued steps that may start now: what they need has landed, fewer than `MAX_AT_WORK` steps are at work, and each
 * step at work may work beside them. Starting one is read again under the project's lock, so two that couldn't work
 * beside each other never both start. Pure.
 */
export function readyMilestones(project: Schedule): ProjectMilestone[] {
  const active = project.milestones.filter((m) => AT_WORK.includes(m.state));
  if (active.length >= MAX_AT_WORK) return [];
  return project.milestones.filter(
    (m) =>
      m.state === 'queued' &&
      predecessorsLanded(project, m) &&
      active.every((x) => mayWorkBeside(project, x, m)),
  );
}

export function nextMilestone(project: Schedule): ProjectMilestone | null {
  return readyMilestones(project)[0] ?? null;
}

/** A milestone as it starts: queued, nothing tried. */
export function newMilestone(
  input: Pick<ProjectMilestone, 'stepId' | 'stages' | 'doneCheck'> & Partial<ProjectMilestone>,
): ProjectMilestone {
  return {
    dependsOn: null,
    uses: null,
    sensitive: [],
    check: null,
    councils: [],
    state: 'queued',
    stage: null,
    fails: {},
    handoffs: {},
    approvedCommit: null,
    landedCommit: null,
    landedAt: null,
    inBetaAt: null,
    runtime: null,
    checkedAt: null,
    ...input,
  };
}

/* The brakes ---------------------------------------------------------------------------------- */

/** The GitHub repository (`owner/name`) a milestone runs in: its own, else the project's default. Pure. */
export const milestoneRepo = (
  project: Pick<ProjectRow, 'repo'>,
  m: Pick<ProjectMilestone, 'repo'>,
): string | null => m.repo ?? project.repo ?? null;

/** The T3 Code project id a milestone launches in: its own, else the project's default. Pure. */
export const milestoneT3ProjectId = (
  project: Pick<ProjectRow, 't3ProjectId'>,
  m: Pick<ProjectMilestone, 't3ProjectId'>,
): string | null => m.t3ProjectId ?? project.t3ProjectId ?? null;

/** Minimum daily budgets, reset at UTC midnight. */
export const DAY_CAPS = { launches: 100, councils: 2, wakes: 120 } as const;
export type DayCounter = keyof typeof DAY_CAPS;

/**
 * A required council sits again after the builder fixed its findings. Those re-checks of the same council don't wait
 * for tomorrow: the first three are outside the day's councils, so a nearly finished step isn't held half a day.
 * Later ones count again, which keeps a council that can't agree from sitting without end.
 */
export const FREE_COUNCIL_RECHECKS = 3;

/** Whether this sitting of a roadmap council counts in the day's councils. Pure. */
export const councilSittingCounts = (entry: Pick<ProjectMilestone['councils'][number], 'round'>): boolean => {
  const round = entry.round ?? 0;
  return round === 0 || round > FREE_COUNCIL_RECHECKS;
};

/** Whether this council's next sitting has to wait for tomorrow. Pure. */
export function councilWaitsForTomorrow(
  project: { day?: ProjectRow['day'] },
  entry: Pick<ProjectMilestone['councils'][number], 'round'>,
  at: string,
): boolean {
  return councilSittingCounts(entry) && dayOf({ day: project.day ?? null }, at).councils >= DAY_CAPS.councils;
}

/** Daily wakes reserved for real milestone events so periodic check-ins never starve them. */
export const RESERVED_EVENT_WAKES = 24;

/** Today's counts: a day that isn't today counts nothing. Pure. */
export function dayOf(project: Pick<ProjectRow, 'day'>, at: string): ProjectDay {
  const day = at.slice(0, 10);
  return project.day?.day === day ? project.day : { day, launches: 0, councils: 0, wakes: 0 };
}

type Budget = Pick<ProjectRow, 'day'> & Partial<Pick<ProjectRow, 'milestones' | 'approval' | 'fingerprint'>>;

/** Allow a builder and a full set of reviews per approved stage. A redraft can't grant more launches. */
export function launchLimit(project: Budget): number {
  if (!project.approval || project.approval.fingerprint !== project.fingerprint) return DAY_CAPS.launches;
  const stages = project.milestones?.reduce((n, m) => n + m.stages.length, 0) ?? 0;
  return Math.min(300, Math.max(DAY_CAPS.launches, stages * (1 + MAX_STAGE_FIXES)));
}

export function spendDay(project: Budget, at: string, what: DayCounter): ProjectDay | null {
  const today = dayOf(project, at);
  if (today[what] >= (what === 'launches' ? launchLimit(project) : DAY_CAPS[what])) return null;
  return { ...today, [what]: today[what] + 1 };
}

/** A stage is stopped after this many hard failures (unfinished, refused, gone, landing) and the person is asked. */
export const MAX_TRIES = 3;

/** Review/CI fix rounds on the same lead before handing over automatically to a fresh lead from the last commit. */
export const MAX_FIX_TRIES = 6;

/** Extra review/CI fix rounds given to one automatic fresh-lead handover before stopping and asking the person. */
export const HANDOVER_TRIES = 3;

/** Total review/CI fix rounds across the first lead and its automatic fresh-lead handover before pausing. */
export const MAX_STAGE_FIXES = MAX_FIX_TRIES + HANDOVER_TRIES;

/** Failed tries of a milestone, all stages together. Pure. */
export const triesOf = (m: Pick<ProjectMilestone, 'fails'>) =>
  Object.values(m.fails).reduce<number>((n, f) => n + (f ?? 0), 0);

/** Failed tries of one stage of a milestone. Pure. */
export const stageTriesOf = (m: Pick<ProjectMilestone, 'fails'>, stage: ProjectStage) => m.fails[stage] ?? 0;

/**
 * Hard failures of one stage (a run that ended unfinished or stopped moving, a launch or review T3 Code refused, a
 * review that gave no verdict): counted apart from review and check rounds, so rounds the stage may still use never
 * spend its three hard tries. Pure.
 */
export const hardTriesOf = (m: Pick<ProjectMilestone, 'handoffs'>, stage: ProjectStage) => {
  const n = m.handoffs[stageKey(stage, 'Hard')];
  return typeof n === 'number' ? n : 0;
};

/**
 * What a lead says at the end of a run, on a line of its own: a stage is done and pushed (`stage`, with the stage and
 * the commit), or it landed (`landed`, with the commit the landing pushed). The last such line counts.
 */
export const STAGE_MARK = '[whombat: stage';
export const LANDED_MARK = '[whombat: landed';

/** The line a lead ends a stage with. Pure. */
export const stageLine = (s: ProjectStage) => `${STAGE_MARK} ${s} done <the commit you pushed>]`;
const MARK =
  /^[\s`*_]*\[whombat: (?:stage (design|contract|bugfix|backend|frontend|optimisation) done|(landed)) `?([0-9a-f]{7,64})`?\][\s`*_.]*$/gim;

export type LeadReport =
  | { kind: 'stage'; stage: ProjectStage; commit: string }
  | { kind: 'landed'; commit: string }
  | { kind: 'none' };

/** The lead's report in its answer. Pure. */
export function leadReportOf(answer: string | null | undefined): LeadReport {
  let last: LeadReport = { kind: 'none' };
  for (const m of (answer ?? '').matchAll(MARK)) {
    const commit = (m[3] ?? '').toLowerCase();
    last = m[2]
      ? { kind: 'landed', commit }
      : { kind: 'stage', stage: (m[1] ?? '').toLowerCase() as ProjectStage, commit };
  }
  return last;
}

/** How a stage's second reviewer ends its answer. */
export const REVIEW_PASSED = '[whombat: review passed]';
export const REVIEW_FAILED = '[whombat: review failed]';
// Lenient about the markdown around it, as a lead's line is.
const REVIEW = /^[\s`*_]*\[whombat: review (passed|failed)\][\s`*_.]*$/gim;

/** Whether a reviewer's answer has a verdict line at all. Pure. */
export const hasVerdict = (answer: string | null | undefined) => (answer ?? '').match(REVIEW) !== null;

/** A test list belongs only to the report it immediately precedes. Ignore the whole list on any bad path. */
export function testFilesOf(
  answer: string | null | undefined,
  kind: 'tests' | 'regressions' = 'tests',
): string | undefined {
  const marker = kind === 'tests' ? '[whombat: tests ' : '[whombat: regressions ';
  const lines = answer
    ?.trim()
    .split(/\r?\n/)
    .filter((line) => line.trim());
  const last = lines?.at(-1);
  const line = lines?.at(-2)?.trim();
  if (!last || !line?.startsWith(marker) || !line.endsWith(']')) return;
  if (
    kind === 'tests' ? leadReportOf(last).kind !== 'stage' : !hasVerdict(last) || !/review failed/i.test(last)
  )
    return;
  const paths = line.slice(marker.length, -1);
  const files = paths.split(/\s+/);
  if (
    paths.length > 1000 ||
    files.length > 8 ||
    files.some((file) => !/^\w[\w./-]*\.\w+$/.test(file) || file.split('/').includes('..'))
  )
    return;
  return [...new Set(files)].join(' ');
}

/** The reviewer's verdict (the last line counts; none is a failed review) and what it found, short. Pure. */
export function reviewOf(
  answer: string | null | undefined,
  worktree?: string | null,
): { passed: boolean; findings: string; regressionTests?: string } {
  let passed = false;
  for (const m of (answer ?? '').matchAll(REVIEW)) passed = m[1]?.toLowerCase() === 'passed';
  // The next reader has a different worktree. Keep file locations portable and leave room for every finding.
  const root = worktree?.replace(/\/+$/, '');
  const regressionTests = testFilesOf(answer, 'regressions');
  const body = (answer ?? '').replace(REVIEW, '').trim();
  const report = regressionTests ? body.slice(0, body.lastIndexOf('[whombat: regressions ')).trimEnd() : body;
  const findings = root ? report.replaceAll(`](${root}/`, '](') : report;
  return {
    passed,
    findings: findings.slice(0, 4000),
    ...(regressionTests && findings ? { regressionTests } : {}),
  };
}

/** How much of a passing review's notes the next stage's builder is given. */
const NOTES_MAX = 1200;

/**
 * What a passing review noted without blocking, for the next stage's builder: the part under its “Notes” heading when
 * it has one, else the whole report, cut short. Null when it said nothing. Pure.
 */
export function reviewNotesOf(findings: string): string | null {
  const heading = /^[\s#*_-]*notes\b[*_]*:?[*_]*[ \t]*$/im.exec(findings);
  const notes = (heading ? findings.slice(heading.index + heading[0].length) : findings).trim();
  if (!notes) return null;
  return notes.length > NOTES_MAX ? `${notes.slice(0, NOTES_MAX).trimEnd()}…` : notes;
}

/* Stages --------------------------------------------------------------------------------------------- */

/** Stages whose commit must pass the repository's checks (the optimisation stage: its named check). */
const CHECKED_STAGES: readonly ProjectStage[] = ['bugfix', 'backend', 'frontend', 'optimisation'];

export const needsChecks = (s: ProjectStage) => CHECKED_STAGES.includes(s);

/**
 * A handoff key of one stage: its commit, the review's, the checks', its end. `Approved` is only read from records
 * made while a design or contract still waited for the person. `Provisional` is the commit whose checks passed only
 * because the half hour was over. `Notes` is what a passing review noted without blocking, for the next stage.
 * `Reviewer` is the reviewer thread a failed review keeps for the stage's next round (`projects/review-reuse.ts`).
 */
export const stageKey = (
  s: ProjectStage,
  what:
    | 'Commit'
    | 'Reviewed'
    | 'Checked'
    | 'Approved'
    | 'Done'
    | 'Round'
    | 'At'
    | 'ResumeCommit'
    | 'Handover'
    | 'Hard'
    | 'Findings'
    | 'TestFiles'
    | 'RegressionTests'
    | 'LastFix'
    | 'ReviewSent'
    | 'Provisional'
    | 'Notes'
    | 'Reviewer',
) => `${s}${what}`;

const handoff = (m: Pick<ProjectMilestone, 'handoffs'>, key: string) => {
  const v = m.handoffs[key];
  return typeof v === 'string' ? v : null;
};

/** The commit a stage handed on, once it passed everything. Pure. */
export const stageDone = (m: Pick<ProjectMilestone, 'handoffs'>, s: ProjectStage) =>
  handoff(m, stageKey(s, 'Done'));

/**
 * Whether a stage may start: every stage before it in the milestone is done (a design or contract is done once its
 * review passed: the person approved the roadmap, not each stage). Pure.
 */
export function stageMayStart(m: Pick<ProjectMilestone, 'stages' | 'handoffs'>, s: ProjectStage): boolean {
  const at = m.stages.indexOf(s);
  if (at < 0) return false;
  return m.stages.slice(0, at).every((e) => !!stageDone(m, e));
}

/**
 * What the stage at work still waits for, on the commit its lead handed on: nothing yet to look at (`work`), the
 * second reviewer, the checks, or nothing (`passed`). Pure.
 */
export function stageWaits(
  m: Pick<ProjectMilestone, 'stage' | 'handoffs'>,
): 'work' | 'review' | 'checks' | 'passed' {
  const s = m.stage;
  if (!s) return 'work';
  const commit = handoff(m, stageKey(s, 'Commit'));
  if (!commit) return 'work';
  if (handoff(m, stageKey(s, 'Reviewed')) !== commit) return 'review';
  if (needsChecks(s) && handoff(m, stageKey(s, 'Checked')) !== commit) return 'checks';
  return 'passed';
}

/**
 * Whether the second reviewer of the stage at work was started on the commit it waits on (its launch went out). A record
 * from before this was kept counts as started. Pure.
 */
export function reviewStarted(m: Pick<ProjectMilestone, 'stage' | 'handoffs'>): boolean {
  if (!m.stage) return false;
  const sent = m.handoffs[stageKey(m.stage, 'ReviewSent')];
  if (sent === undefined) return true;
  return sent === Number(m.handoffs[stageKey(m.stage, 'Round')] ?? 1);
}

/**
 * Where a milestone stands inside its state, for the plan card's label and the agent's summary: waiting for its turn on
 * a repository another project works on, the builder building or fixing what a review or check found, the review being
 * started or under way, the repository's checks, today's launch limit, the gate, the landing, or a landed step waiting
 * for Beta. Null for a step not at work. Pure.
 */
export type MilestonePhase = ProjectPhase;

export function phaseOf(
  m: Pick<ProjectMilestone, 'state' | 'stage' | 'stages' | 'handoffs' | 'fails' | 'approvedCommit'>,
  day: string | null = null,
): MilestonePhase | null {
  if (AT_WORK.includes(m.state) && typeof m.handoffs.waitingForProject === 'string') return 'repo';
  if (billingHeld(m)) return 'checks';
  if (landingWaitsOnChecks(m)) return 'checks';
  if (m.state === 'landing') return 'landing';
  if (m.state === 'gate') return 'gate';
  if (m.state === 'landed') return 'beta';
  if (m.state !== 'running') return null;
  if (typeof m.handoffs.launchCappedDay === 'string' && (!day || m.handoffs.launchCappedDay === day))
    return 'capped';
  const waits = stageWaits(m);
  if (waits === 'review') return reviewStarted(m) ? 'review' : 'reviewStart';
  if (waits === 'checks' || checksReadAgain(m)) return 'checks';
  const stage = m.stage ?? m.stages[0];
  return stage && stageTriesOf(m, stage) > 0 ? 'fixing' : 'building';
}

/**
 * The first number a check's summary (else its title) prints, as the optimisation stage reads it: one standing on its
 * own, so the 95 of a “p95” label isn't it; a comma may be its decimal point. Pure.
 */
export function checkNumber(text: string | null | undefined): number | null {
  const m = /(?<![\w.,])-?\d+(?:[.,]\d+)?/.exec(text ?? '');
  return m ? Number(m[0].replace(',', '.')) : null;
}

/** Only the blocked revision waits. A fresh handoff always gets its own check. */
export function billingHeld(
  m: Pick<ProjectMilestone, 'state' | 'stage' | 'handoffs' | 'approvedCommit'>,
): boolean {
  const sha = m.handoffs.billingCommit;
  return (
    typeof sha === 'string' &&
    !!m.stage &&
    (m.state === 'running' ? m.handoffs[stageKey(m.stage, 'Commit')] === sha : landingCommit(m) === sha)
  );
}

/**
 * Whether the checks on a stage's commit passed only because the half hour was over: a check that starts after that must
 * still pass, so they are read again before the stage moves on and before its landing. Pure.
 */
export const provisionalPass = (m: Pick<ProjectMilestone, 'handoffs'>, s: ProjectStage, commit: string) =>
  m.handoffs[stageKey(s, 'Checked')] === commit && m.handoffs[stageKey(s, 'Provisional')] === commit;

/**
 * Whether the stage at work passed its review and its checks only on the half hour: it moves on once they are read
 * again, so while that read waits on a check that started since, it still waits on its checks, for the plan card and
 * for the stall timer alike. Pure.
 */
export function checksReadAgain(m: Pick<ProjectMilestone, 'stage' | 'handoffs'>): boolean {
  const s = m.stage;
  const commit = s ? handoff(m, stageKey(s, 'Commit')) : null;
  return !!s && !!commit && stageWaits(m) === 'passed' && provisionalPass(m, s, commit);
}

/**
 * The last stage's commit while its order to land is still to go out: at the gate, or approved and not told yet. A pass
 * the half hour gave is read once more before that order. Pure.
 */
export function landingCommit(
  m: Pick<ProjectMilestone, 'state' | 'handoffs' | 'approvedCommit'>,
): string | null {
  if (m.state === 'gate') return typeof m.handoffs.ready === 'string' ? m.handoffs.ready : null;
  if (m.state === 'landing' && m.approvedCommit && m.handoffs.landTold !== m.approvedCommit)
    return m.approvedCommit;
  return null;
}

/**
 * Whether that read before the order to land waits on a check that started since (or on GitHub's answer): the step
 * waits on its checks then, for the plan card and the stall timer, rather than deciding or landing. Pure.
 */
export function landingWaitsOnChecks(
  m: Pick<ProjectMilestone, 'state' | 'handoffs' | 'approvedCommit'>,
): boolean {
  const commit = landingCommit(m);
  return !!commit && m.handoffs.landingChecks === commit;
}

/**
 * A check Whombat asked GitHub to run once more on a stage's commit: the run that stopped, when it first asked, whether
 * GitHub refused, and whether GitHub didn't answer the last ask (`again`: asked once more next pass, its first ask's
 * time kept, so a GitHub that never answers can't keep the step waiting).
 */
export interface CheckRerun {
  id: number;
  at: string;
  refused?: boolean;
  again?: boolean;
}

/**
 * The checks Whombat asked GitHub to run once more on `commit` since its lead last handed it on, by name; kept on the
 * record as one line. Each hand-on gets its own: the same commit handed on again has its stopped checks run once more,
 * not counted against it for an ask made before. Pure.
 */
export function rerunsOf(
  m: Pick<ProjectMilestone, 'handoffs'>,
  s: ProjectStage,
  commit: string,
): Record<string, CheckRerun> {
  const raw = m.handoffs.checkReruns;
  if (typeof raw !== 'string') return {};
  try {
    const kept = JSON.parse(raw) as { commit?: unknown; handedAt?: unknown; runs?: unknown };
    if (kept.commit !== commit.toLowerCase() || kept.handedAt !== handedAtOf(m, s)) return {};
    if (!kept.runs || typeof kept.runs !== 'object') return {};
    return kept.runs as Record<string, CheckRerun>;
  } catch {
    return {};
  }
}

/** When the lead last handed the stage's commit on, as kept on the record; null before it did. Pure. */
export const handedAtOf = (m: Pick<ProjectMilestone, 'handoffs'>, s: ProjectStage): string | null => {
  const at = m.handoffs[stageKey(s, 'At')];
  return typeof at === 'string' ? at : null;
};

/** A launch's try number: every new lead takes the next, so its request id is never one used before. Pure. */
export const attemptOf = (m: Pick<ProjectMilestone, 'handoffs'>) =>
  typeof m.handoffs.attempt === 'number' ? m.handoffs.attempt : 0;

/** The stage's own handoffs cleared for another go: its commit and what passed on it. Pure. */
export const clearStage = (m: ProjectMilestone, s: ProjectStage): ProjectMilestone['handoffs'] => ({
  ...m.handoffs,
  billingCommit: null,
  billingJob: null,
  billingName: null,
  [stageKey(s, 'Commit')]: null,
  [stageKey(s, 'TestFiles')]: null,
  [stageKey(s, 'Reviewed')]: null,
  [stageKey(s, 'Checked')]: null,
  [stageKey(s, 'Done')]: null,
});

/** Resets a failed milestone back to queued for another go, keeping its launch attempt counter. Pure. */
export function resetFailedMilestone(m: ProjectMilestone): ProjectMilestone {
  return {
    ...m,
    state: 'queued',
    fails: {},
    handoffs: {
      ...m.handoffs,
      // A step that starts again gets a fresh reviewer too.
      ...(m.stage
        ? {
            [stageKey(m.stage, 'Handover')]: null,
            [stageKey(m.stage, 'Hard')]: null,
            [stageKey(m.stage, 'Reviewer')]: null,
          }
        : {}),
      stalls: null,
      tell: null,
      told: null,
      landFails: null,
      pausedHere: null,
      activity: null,
      silentEnd: null,
      silentEndSince: null,
      launchCappedDay: null,
      restarts: null,
      landingHeldBy: null,
    },
  };
}

const STAGE_HANDOFF_PARTS = [
  'Commit',
  'Reviewed',
  'Checked',
  'Approved',
  'Done',
  'At',
  'ResumeCommit',
  'Handover',
  'Hard',
  'Findings',
  'TestFiles',
  'RegressionTests',
  'LastFix',
  'ReviewSent',
  'Provisional',
  'Notes',
  'Reviewer',
] as const;

const TRANSIENT_STAGE_HANDOFFS = [
  'fixWhy',
  'fixDetail',
  'tell',
  'told',
  'ready',
  'activity',
  'silentEnd',
  'silentEndSince',
  'checkReruns',
  'billingCommit',
  'billingJob',
  'billingName',
  'earlyOk',
  'landFails',
  'landTold',
  'landedReport',
  'landingOk',
  'landingChecks',
  'stalls',
  'launchCappedDay',
  'landingHeldBy',
] as const;

/**
 * Cleans stale stage and handoff state when a failed or stopped milestone is revised in a roadmap redraft. Keeps
 * `attempt` and per-stage `Round` counters so future launch request ids never collide with past rows. Pure.
 */
export function redraftStoppedMilestone(
  kept: ProjectMilestone,
  nextStages: readonly ProjectStage[],
  nextCheck: MilestoneCheck | null,
  nextPlace: { t3ProjectId: string | null; repo: string | null },
): Pick<ProjectMilestone, 'stage' | 'fails' | 'handoffs' | 'approvedCommit'> {
  const repoChanged =
    nextPlace.repo !== (kept.repo ?? null) || nextPlace.t3ProjectId !== (kept.t3ProjectId ?? null);
  const stagesChanged = nextStages.join(',') !== kept.stages.join(',');
  const checkChanged =
    (kept.check?.name ?? null) !== (nextCheck?.name ?? null) ||
    (kept.check?.target ?? null) !== (nextCheck?.target ?? null) ||
    (kept.check?.better ?? null) !== (nextCheck?.better ?? null);

  if (repoChanged) {
    const handoffs: ProjectMilestone['handoffs'] = { attempt: attemptOf(kept) };
    for (const st of PROJECT_STAGES) {
      const r = kept.handoffs[stageKey(st, 'Round')];
      if (typeof r === 'number') handoffs[stageKey(st, 'Round')] = r;
    }
    return { stage: null, fails: {}, handoffs, approvedCommit: null };
  }

  if (stagesChanged) {
    let prefix = 0;
    while (
      prefix < kept.stages.length &&
      prefix < nextStages.length &&
      kept.stages[prefix] === nextStages[prefix] &&
      stageDone(kept, kept.stages[prefix] as ProjectStage)
    )
      prefix++;
    const valid = new Set(kept.stages.slice(0, prefix));
    const fails: ProjectMilestone['fails'] = {};
    for (const st of valid) if (kept.fails[st]) fails[st] = kept.fails[st];
    const handoffs: ProjectMilestone['handoffs'] = { ...kept.handoffs };
    for (const st of PROJECT_STAGES) {
      if (valid.has(st)) continue;
      for (const part of STAGE_HANDOFF_PARTS) delete handoffs[stageKey(st, part)];
      delete handoffs[`${st}Review`];
      if (st === 'optimisation') {
        delete handoffs.optimisationBase;
        delete handoffs.optimisationBefore;
        delete handoffs.optimisationAfter;
      }
    }
    for (const k of TRANSIENT_STAGE_HANDOFFS) delete handoffs[k];
    return { stage: null, fails, handoffs, approvedCommit: null };
  }

  if (checkChanged && nextStages.includes('optimisation')) {
    const handoffs: ProjectMilestone['handoffs'] = { ...kept.handoffs };
    delete handoffs.optimisationFindings;
    delete handoffs.optimisationTestFiles;
    delete handoffs.optimisationRegressionTests;
    delete handoffs.optimisationChecked;
    delete handoffs.optimisationProvisional;
    delete handoffs.optimisationDone;
    if ((kept.check?.name ?? null) !== (nextCheck?.name ?? null)) {
      delete handoffs.optimisationBase;
      delete handoffs.optimisationBefore;
      delete handoffs.optimisationAfter;
    }
    return {
      stage: kept.stage && nextStages.includes(kept.stage) ? kept.stage : null,
      fails: kept.fails,
      handoffs,
      approvedCommit: kept.approvedCommit,
    };
  }

  return {
    stage: kept.stage && nextStages.includes(kept.stage) ? kept.stage : null,
    fails: kept.fails,
    handoffs: kept.handoffs,
    approvedCommit: kept.approvedCommit,
  };
}

/**
 * A milestone Cancel stopped, started again under a new approval: the stage it was at starts over (nobody looked its
 * commit through to the end), from the last stage that passed; one past its last stage does that one again, so the new
 * lead has its own commit to land. Pure.
 */
export function restarted(m: ProjectMilestone): ProjectMilestone {
  const open = m.stages.find((s) => !stageDone(m, s)) ?? m.stages.at(-1) ?? null;
  const round = open ? stageKey(open, 'Round') : null;
  return {
    ...m,
    state: 'queued',
    approvedCommit: null,
    handoffs: {
      ...(open ? clearStage(m, open) : m.handoffs),
      // A review sent before Cancel is never this one's.
      ...(round ? { [round]: Number(m.handoffs[round] ?? 1) + 1 } : {}),
      ...(open
        ? {
            [stageKey(open, 'ResumeCommit')]: null,
            [stageKey(open, 'Handover')]: null,
            [stageKey(open, 'Reviewer')]: null,
          }
        : {}),
      attempt: attemptOf(m) + 1,
      ready: null,
      landTold: null,
      landedReport: null,
      landingOk: null,
      tell: null,
      told: null,
      earlyOk: null,
      startedTold: null,
      activity: null,
      silentEnd: null,
      silentEndSince: null,
      fixWhy: null,
      fixDetail: null,
      launchCappedDay: null,
      landingHeldBy: null,
    },
  };
}

/** Whether `after` meets the milestone's target. Pure. */
export const targetMet = (check: Pick<MilestoneCheck, 'target' | 'better'>, after: number) =>
  check.better === 'lower' ? after <= check.target : after >= check.target;

/**
 * What a landing may add on top of the approved commit besides merging the default branch in: the What's new lines,
 * the translations' bookkeeping, the lockfile and its fixed hashes, and the app version bump (`land --app`). Anything
 * else means what landed isn't what was checked.
 */
const AFTER_LANDING: readonly RegExp[] = [
  /^docs\/changelog\.md$/,
  /^docs\/changelog\.d\//,
  /^CHANGELOG\.md$/i,
  /^scripts\/i18n\/source-hashes\.json$/,
  /^pnpm-lock\.yaml$/,
  /^apps\/web\/package\.json$/,
  /^appliance\/nix\/fixed-hashes\.json$/,
];

/** Whether a commit's files are only what a landing adds by itself. Pure. */
export const onlyLandingFiles = (files: readonly string[]) =>
  files.every((f) => AFTER_LANDING.some((re) => re.test(f)));

/**
 * Every T3 Code thread a project started, with the T3 Code project it works in, for the Projects place's record of who
 * started each thread (`code-projects/origins.ts`).
 */
export async function projectThreadsStarted(
  db: Db | Tx,
): Promise<{ burrowId: string; connectionId: string; threadId: string; t3ProjectId: string | null }[]> {
  const rows = await db
    .select({
      burrowId: projectLaunches.burrowId,
      connectionId: projectLaunches.connectionId,
      threadId: projectLaunches.threadId,
      t3ProjectId: sql<string | null>`${projectLaunches.call}->>'projectId'`,
    })
    .from(projectLaunches)
    .where(isNotNull(projectLaunches.threadId));
  return rows.flatMap((r) => (r.threadId ? [{ ...r, threadId: r.threadId }] : []));
}
