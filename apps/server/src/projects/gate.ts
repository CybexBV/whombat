/**
 * The brakes on a milestone's landing (docs/decisions/projects.md), read on GitHub. Before landing: the whole branch
 * against the default branch, for sensitive files the person is told about. After: whether what landed holds the approved commit with only the
 * default branch merged in, the What's new lines and the translations on top.
 */
import { isValidSensitivePath } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import {
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
} from '../db/schema/index';
import type { GitHubAdapter } from '../github/adapter';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { affectsRuntime, isOwnRepository } from '../t3code/finish';
import { kickPass } from '../t3code/kick';
import { callT3 } from '../things/kinds/business/t3code';
import { gateDecided, landedChecked, landingNoted } from './commands';
import { councilBarrier } from './councils';
import { projectCommit } from './launch';
import {
  billingHeld,
  isSensitivePath,
  LANDED_MARK,
  loadProject,
  milestoneOf,
  milestoneRepo,
  onlyLandingFiles,
  sendRequestId,
  sensitiveOf,
  stageLine,
} from './record';
import { workGoesOn } from './roadmap';

const contains = (status: string) => status === 'ahead' || status === 'identical';
/** The same commit, also when one side is the short form a lead may report. */
const sameSha = (a: string, b: string) => {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
};

/**
 * A milestone's sensitive list as its lead and reviewer read it: the files, and the rules a roadmap drafted before only
 * paths were taken wrote there as sentences (no file matches those, so they are read as rules). Pure.
 */
export function sensitiveFor(
  project: Pick<ProjectRow, 'sensitive' | 'repo'>,
  m: Pick<ProjectMilestone, 'sensitive' | 'repo'>,
): { files: string[]; rules: string[] } {
  const list = sensitiveOf(project, m, isOwnRepository(milestoneRepo(project, m)));
  return {
    files: list.filter((x) => isValidSensitivePath(x)),
    rules: list.filter((x) => !isValidSensitivePath(x)),
  };
}

/** What the lead is told once its commit passed the gate; `stage` is the milestone's last. */
export function landNow(commit: string, stage: ProjectStage): string {
  return [
    `Whombat checked commit ${commit}. Land exactly that commit now with the repository's landing command.`,
    'Change nothing else: no new commits besides what the landing adds by itself (the default branch merged in, What’s new, translations, lockfile/fixed hashes, or the app version bump).',
    // A builder that read “no production releases” in the brief landed with shipping turned off, and the step sat waiting for Beta.
    'Let the landing ship what it lands as it does by itself (to where people try it, never production): don’t turn that part off. Whombat waits for the step to get there.',
    `When it landed, end with a line of its own: ${LANDED_MARK} <the commit the landing pushed>]`,
    `If the landing can’t run because of something in the branch (a new repository without its landing set up, a check the landing runs that fails), fix only that on the same branch, push, and end with ${stageLine(stage)} instead. Whombat checks the new commit and tells you to land again. If it is blocked by something outside the branch, say what in a few lines and end without a line.`,
  ].join('\n');
}

/** The lead thread of a milestone at work, if one is started. */
export async function leadThread(
  services: Services,
  project: ProjectRow,
  stepId: string,
): Promise<string | null> {
  const [row] = await services.db
    .select({ threadId: projectLaunches.threadId })
    .from(projectLaunches)
    .where(
      and(
        eq(projectLaunches.projectId, project.id),
        eq(projectLaunches.milestoneId, stepId),
        eq(projectLaunches.kind, 'lead'),
        eq(projectLaunches.state, 'started'),
      ),
    )
    .limit(1);
  return row?.threadId ?? null;
}

function github(
  services: Services,
  project: ProjectRow,
  m: ProjectMilestone,
): { adapter: GitHubAdapter; repo: string } | null {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  return adapter && repo ? { adapter, repo } : null;
}

/**
 * The gate: reads the branch's files and lets the record decide; tells the lead to land when it may and `holds` (the
 * checks read again) lets the order go out. The gate's reads take a moment: a check that started meanwhile counts too.
 */
export async function runGate(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
  holds: (project: ProjectRow, m: ProjectMilestone) => Promise<boolean>,
): Promise<void> {
  const gh = github(services, project, m);
  const commit = m.handoffs.ready;
  if (!gh || typeof commit !== 'string') return;
  const decided = await githubScope.run({ burrowId: project.burrowId }, async () => {
    const [head] = await gh.adapter.listCommits(gh.repo, { limit: 1 });
    const found = head ? await gh.adapter.compareFiles(gh.repo, head.sha, commit) : null;
    const list = sensitiveOf(project, m, isOwnRepository(gh.repo));
    const sensitive = !!found && (found.truncated || found.files.some((f) => isSensitivePath(f, list)));
    // The lead may only land on Whombat's word: a commit the default branch holds already got there without it.
    const early = !!head && !!found && contains(await gh.adapter.compareStatus(gh.repo, commit, head.sha));
    return services.pipeline.commit(
      gateDecided,
      {
        projectId: project.id,
        stepId: m.stepId,
        commit,
        unknown: !found,
        sensitive,
        early,
        ...(head ? { mainSeen: head.sha } : {}),
        fingerprint: project.fingerprint,
      },
      projectCommit(project),
    );
  });
  if (decided.status !== 'ok' || decided.result.next !== 'land') return;
  const now = await loadProject(services.db, project.burrowId, project.id);
  const landing = now && milestoneOf(now, m.stepId);
  if (now && landing && (await holds(now, landing)))
    await tellLand(services, connection, project, m.stepId, commit.toLowerCase());
}

/**
 * Tells the lead to land the approved commit; a send that fails is tried again next pass. Its caller reads a pass the
 * half hour gave once more before each send (`checksHoldForLanding`).
 */
export async function tellLand(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  stepId: string,
  commit: string,
): Promise<void> {
  const threadId = await leadThread(services, project, stepId);
  if (!threadId) return;
  // Read again just before it goes out: a pause, a Cancel or a new roadmap since the pass began stops the order.
  const now = await loadProject(services.db, project.burrowId, project.id);
  const m = now ? milestoneOf(now, stepId) : null;
  if (
    now?.state !== 'running' ||
    !workGoesOn(now, m) ||
    m?.state !== 'landing' ||
    m.approvedCommit !== commit ||
    m.handoffs.landTold === commit ||
    billingHeld(m) ||
    (await councilBarrier(services.db, m, commit))
  )
    return;
  // After a landing that didn't go through, the same commit is a new order: T3 Code would drop a send it already took.
  const again =
    typeof m.handoffs.landFails === 'number' && m.handoffs.landFails > 0 ? [`${m.handoffs.landFails}`] : [];
  await callT3(
    services,
    connection,
    't3_thread_send',
    {
      threadId,
      message: landNow(commit, m.stages.at(-1) ?? m.stage ?? 'backend'),
      clientRequestId: sendRequestId(project.id, stepId, threadId, 'land', commit, ...again),
    },
    'things.action',
  );
  await services.pipeline.commit(
    landingNoted,
    { projectId: project.id, stepId, commit, told: true },
    projectCommit(project),
  );
}

/**
 * While a milestone lands: the lead told (once), the default branch's newest commit noted while it doesn't hold the
 * approved one yet, and, once the lead said what it landed, the check.
 */
export async function followLanding(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<void> {
  const approved = m.approvedCommit;
  const gh = github(services, project, m);
  if (!approved || !gh) return;
  if (m.handoffs.landTold !== approved) {
    await tellLand(services, connection, project, m.stepId, approved);
    return;
  }
  await githubScope.run({ burrowId: project.burrowId }, async () => {
    const [head] = await gh.adapter.listCommits(gh.repo, { limit: 1 });
    if (!head) return;
    const landed = m.handoffs.landedReport;
    if (typeof landed !== 'string') {
      // Not landed yet: the newest commit without it is what the landing may merge in.
      if (
        m.handoffs.mainSeen !== head.sha.toLowerCase() &&
        !contains(await gh.adapter.compareStatus(gh.repo, approved, head.sha))
      )
        await services.pipeline.commit(
          landingNoted,
          { projectId: project.id, stepId: m.stepId, commit: approved, mainSeen: head.sha },
          projectCommit(project),
        );
      return;
    }
    const onMain =
      sameSha(landed, head.sha) || contains(await gh.adapter.compareStatus(gh.repo, landed, head.sha));
    const mainSeen = typeof m.handoffs.mainSeen === 'string' ? m.handoffs.mainSeen : null;
    // The person let a landing that differed go on: it counts, but only once it is on the default branch; until then it
    // is followed, not checked again.
    const accepted = m.handoffs.landingOk === landed;
    if (accepted && !onMain) return;
    // What landed is read from the default branch, not taken from the lead's line: a line naming the approved commit
    // or a commit of its branch would otherwise skip whatever the landing merge added. Unread, nothing is confirmed.
    const checked = onMain ? await landingOnMain(gh.adapter, gh.repo, approved, head.sha, mainSeen) : null;
    const before = checked ? await landedAsApproved(gh.adapter, gh.repo, checked, approved, mainSeen) : null;
    // Work the person let go on after it reached the default branch early: it was there before the gate already, so
    // there is no landing of its own to check, and what it changed is unknown (it must reach Beta).
    const earlyAccepted =
      checked !== null &&
      typeof m.handoffs.earlyOk === 'string' &&
      sameSha(m.handoffs.earlyOk, approved) &&
      mainSeen !== null &&
      contains(await gh.adapter.compareStatus(gh.repo, approved, mainSeen)) &&
      // What it accepted is what the default branch held at the gate: anything that came after is checked as usual.
      (sameSha(checked, mainSeen) || contains(await gh.adapter.compareStatus(gh.repo, checked, mainSeen)));
    // What the milestone changed decides whether it must reach Beta: only Whombat's own runtime files do. When the
    // default branch held the approved commit before the landing (it got there early), what it changed is unknown.
    const early = before !== null && contains(await gh.adapter.compareStatus(gh.repo, approved, before));
    const own = before && !early ? await gh.adapter.compareFiles(gh.repo, before, approved) : null;
    const runtime = isOwnRepository(gh.repo) && affectsRuntime(own?.files ?? null, own?.truncated ?? true);
    const read = await services.pipeline.commit(
      landedChecked,
      {
        projectId: project.id,
        stepId: m.stepId,
        landed,
        ...(checked ? { checked } : {}),
        ok: before !== null || (checked !== null && (accepted || earlyAccepted)),
        runtime,
      },
      projectCommit(project),
    );
    // The step landed (or the project paused on it): the next step, its turn on the repository and the word to the
    // person go on right after this pass rather than at the next tick.
    if (read.status === 'ok' && read.result.next !== 'stale') kickPass(services);
  });
}

/** Most commits between the approved one and what landed that the check reads: more means it isn't a landing. */
const LANDING_DEPTH = 50;

/**
 * The commit that brought `approved` to the default branch: from its newest commit back along first parents, past the
 * merges of other landings on top (their first parent holds it and what Whombat last saw there), to the first commit
 * that isn't one (the landing merge, or the pushed branch's tip). Null when the default branch doesn't hold it, or it is
 * further back than a landing goes: then nothing is confirmed.
 */
export async function landingOnMain(
  adapter: GitHubAdapter,
  repo: string,
  approved: string,
  head: string,
  mainSeen: string | null,
): Promise<string | null> {
  const holds = async (base: string, sha: string) =>
    sameSha(base, sha) || contains(await adapter.compareStatus(repo, base, sha));
  const both = async (sha: string) =>
    (await holds(approved, sha)) && (!mainSeen || (await holds(mainSeen, sha)));
  if (!(await holds(approved, head))) return null;
  let at = head;
  for (let n = 0; n < LANDING_DEPTH; n++) {
    const parents = await adapter.commitParents(repo, at);
    if (!parents) return null;
    const first = parents[0];
    if (parents.length < 2 || !first || !(await both(first))) return at;
    at = first;
  }
  return null;
}

/**
 * Whether `landed` holds `approved` with nothing else of its own; then the default branch as it was just before the
 * landing, else null. That is the landing merge's parent without the approved commit (how a landing step merges a
 * branch), else the newest commit Whombat saw there. Every commit from the approved one up to what landed is a merge
 * whose other parents the default branch held then, or a commit of What's new and translations only; and every file
 * the landing changed on top of the approved commit is one of those, so a merge can't slip in a change of its own.
 */
export async function landedAsApproved(
  adapter: GitHubAdapter,
  repo: string,
  landed: string,
  approved: string,
  mainSeen: string | null,
): Promise<string | null> {
  const holds = async (base: string, head: string) =>
    sameSha(base, head) || contains(await adapter.compareStatus(repo, base, head));
  if (!(await holds(approved, landed))) return null;
  let before: string | null = null;
  // A fast-forward has no landing merge: its parents are the branch's own, so the default branch is what Whombat saw.
  if (!sameSha(landed, approved))
    for (const p of (await adapter.commitParents(repo, landed)) ?? [])
      if (!(await holds(approved, p))) {
        before = p;
        break;
      }
  before ??= mainSeen;
  if (!before || !mainSeen) return null;
  // What it merged as the default branch must be the default branch: what Whombat last saw there, or that with only
  // other landings merged on top (a commit of the lead's own there would pass as the default branch's).
  for (let at = before, n = 0; !sameSha(at, mainSeen); n++) {
    const parents = (await adapter.commitParents(repo, at)) ?? [];
    if (n >= LANDING_DEPTH || parents.length < 2 || !parents[0]) return null;
    at = parents[0];
  }
  const seen = new Set<string>();
  const queue = [landed];
  while (queue.length) {
    const sha = queue.shift() as string;
    if (sameSha(sha, approved) || seen.has(sha)) continue;
    if (seen.size >= LANDING_DEPTH) return null;
    seen.add(sha);
    const parents = (await adapter.commitParents(repo, sha)) ?? [];
    if (!parents.length) return null;
    const towards: string[] = [];
    for (const p of parents) {
      if (await holds(approved, p)) towards.push(p);
      else if (!(await holds(p, before))) return null;
    }
    if (!towards.length) return null;
    if (parents.length === 1) {
      const own = await adapter.compareFiles(repo, parents[0] as string, sha);
      if (!own || own.truncated || !onlyLandingFiles(own.files)) return null;
    }
    queue.push(...towards);
  }
  const added = await adapter.compareFiles(repo, approved, landed);
  const fromMain = await adapter.compareFiles(repo, approved, before);
  // And what the landing brought to the default branch is what the branch changed, besides What's new.
  const brought = await adapter.compareFiles(repo, before, landed);
  const branch = await adapter.compareFiles(repo, before, approved);
  const lists = [added, fromMain, brought, branch];
  if (lists.some((l) => !l || l.truncated)) return null;
  const merged = new Set(fromMain?.files);
  const own = new Set(branch?.files);
  const fits = (files: readonly string[] | undefined, ok: Set<string>) =>
    (files ?? []).every((f) => ok.has(f) || onlyLandingFiles([f]));
  // Every file the branch changed must reach the default branch changed: a merge that kept the default branch's copy
  // of one dropped the reviewed work.
  const reached = fits(branch?.files, new Set(brought?.files));
  return fits(added?.files, merged) && fits(brought?.files, own) && reached ? before : null;
}
