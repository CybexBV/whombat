/**
 * Confirming a milestone whose work already landed on the repository's default branch (docs/decisions/projects.md):
 * verifies on GitHub that the commit is on the default branch, ends any running threads for that step, marks it
 * landed (or done when it doesn't change this box's runtime), logs the person's decision and lifts a step pause so
 * the project carries on. Used by `project_landed` (person's own turn) and the root socket.
 */
import type { ProjectLandedOutput } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import {
  type ProjectMilestone,
  type ProjectRow,
  type ProjectState,
  projectLaunches,
} from '../db/schema/index';
import { conflict, notFound } from '../lib/errors';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { isOwnRepository } from '../t3code/finish';
import { stopThreads } from './approvals';
import { FINISHED_MILESTONE, finishIfDone } from './commands';
import { AT_WORK, LANDED, milestoneRepo, predecessorsLanded, STEP_PAUSE_REASONS } from './record';
import { clearRepoWait, resumeWork } from './repo-lock';
import { roadmapApproved } from './roadmap';
import { asWhombat, isEnded, lockProject, saveMilestones } from './save';

const Id = z.string().min(1).max(64);
const Commit = z.string().regex(/^[0-9a-f]{7,64}$/i);

type Refusal = Extract<ProjectLandedOutput, { status: 'refused' }>;
const refuse = (reason: Refusal['reason'], message: string): Refusal => ({
  status: 'refused',
  reason,
  message,
});

/** Marks a verified step landed on the default branch, ends its live threads and lifts any step pause. */
export const stepLanded = defineCommand({
  name: 'project.step_landed',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    commit: Commit,
    why: z.string().trim().min(1).max(500),
    runtime: z.boolean().default(true),
    /** When given, verified against the milestone's effective repository under the lock so a concurrent redraft cannot land on another repo's commit. */
    expectedRepo: z.string().min(3).max(200).optional(),
  }),
  async apply(tx, ctx, input): Promise<{ milestoneState: 'landed' | 'done'; projectState: ProjectState }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    const idx = project.milestones.findIndex((x) => x.stepId === input.stepId);
    const m = idx >= 0 ? project.milestones[idx] : null;
    if (!m) throw notFound('Milestone');
    if (LANDED.includes(m.state)) throw conflict('already_landed');
    if (input.expectedRepo !== undefined && milestoneRepo(project, m) !== input.expectedRepo)
      throw conflict('repo_changed');
    if (!predecessorsLanded(project, m)) throw conflict('previous_open');
    const live = await tx
      .select({
        requestId: projectLaunches.requestId,
        threadId: projectLaunches.threadId,
        state: projectLaunches.state,
      })
      .from(projectLaunches)
      .where(
        and(
          eq(projectLaunches.projectId, project.id),
          eq(projectLaunches.milestoneId, m.stepId),
          inArray(projectLaunches.state, ['sent', 'started']),
        ),
      )
      .for('update');
    if (live.length)
      await tx
        .update(projectLaunches)
        .set({ state: 'ended', endedAt: ctx.now })
        .where(
          inArray(
            projectLaunches.requestId,
            live.map((l) => l.requestId),
          ),
        );
    const milestoneState: 'landed' | 'done' = input.runtime ? 'landed' : 'done';
    const commit = input.commit.toLowerCase();
    const next: ProjectMilestone = {
      ...m,
      state: milestoneState,
      runtime: input.runtime,
      approvedCommit: null,
      landedCommit: commit,
      landedAt: ctx.at,
      fails: {},
      handoffs: {
        ...clearRepoWait(m.handoffs),
        ready: null,
        tell: null,
        told: null,
        activity: null,
        launchCappedDay: null,
        fixWhy: null,
        fixDetail: null,
        pausedHere: null,
        stalls: null,
        landFails: null,
        'woke:landed': 'person',
      },
    };
    const milestones = project.milestones.map((x) => (x.stepId === m.stepId ? next : x));
    const decisions = [
      ...project.decisions,
      {
        id: `dec-${project.decisions.length + 1}`,
        level: 'person' as const,
        title: `Step ${idx + 1} confirmed landed on default branch`,
        choice: commit,
        why: input.why,
        at: ctx.at,
      },
    ];
    let ask = project.ask;
    if (ask?.stepId === m.stepId) {
      if (ask.kind === 'roadmap') {
        const nextOpen = milestones.find((x) => !LANDED.includes(x.state));
        ask = nextOpen ? { ...ask, stepId: nextOpen.stepId } : null;
      } else {
        ask = null;
      }
    }
    const liftPause =
      project.state === 'paused' &&
      !!project.pausedWhy &&
      STEP_PAUSE_REASONS.has(project.pausedWhy) &&
      !milestones.some((x) => x.stepId !== m.stepId && x.handoffs.pausedHere) &&
      !milestones.some((x) => x.state === 'failed' || x.state === 'stopped');
    const stateUpdate = liftPause
      ? {
          state: (roadmapApproved(project) ? 'running' : 'roadmap') as ProjectState,
          pausedWhy: null,
          pausedFrom: null,
          pausedAt: null,
        }
      : {};
    const fresh =
      stateUpdate.state === 'running' ? await resumeWork(tx, ctx, project, milestones) : milestones;
    const saved = await saveMilestones(tx, ctx, project, fresh, { decisions, ask, ...stateUpdate });
    await finishIfDone(tx, ctx, saved);
    const started = live.filter((l) => l.state === 'started' && l.threadId);
    if (started.length) {
      const services = ctx.services;
      ctx.background('project: stop landed step threads', () => stopThreads(services, project, started));
    }
    const finished = saved.milestones.every((x) => FINISHED_MILESTONE.includes(x.state));
    return { milestoneState, projectState: finished ? 'finished' : saved.state };
  },
});

/** Verifies `input.commit` is on the repository's default branch on GitHub, then commits `stepLanded`. */
export async function confirmStepLanded(
  services: Services,
  project: ProjectRow,
  input: { step?: number; commit: string; why: string },
  actor: { burrowId: string; actorId: string },
): Promise<ProjectLandedOutput> {
  const open = project.milestones.filter((x) => !LANDED.includes(x.state));
  const atWork = open.filter((x) => AT_WORK.includes(x.state));
  const could = open.filter((x) => predecessorsLanded(project, x));
  // With steps side by side the first one not landed may not be the one meant: then the number is needed.
  if (
    input.step === undefined &&
    (could.length > 1 || atWork.length > 1 || (atWork.length === 1 && atWork[0] !== open[0]))
  )
    return refuse('missing', 'More than one step could be the one that landed: give its number.');
  const idx =
    input.step !== undefined ? input.step - 1 : project.milestones.indexOf(open[0] as ProjectMilestone);
  const m = idx >= 0 ? project.milestones[idx] : null;
  if (!m) return refuse('not_found', 'That step isn’t on this roadmap.');
  if (LANDED.includes(m.state)) return refuse('busy', `Step ${idx + 1} is already landed.`);
  if (!predecessorsLanded(project, m))
    return refuse('not_now', 'Confirm or finish the step before this one first.');
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo)
    return refuse(
      'missing',
      'GitHub isn’t connected for this step’s repository, so Whombat can’t verify the commit.',
    );
  const given = input.commit.trim().toLowerCase();
  const resolved = await githubScope
    .run({ burrowId: project.burrowId }, async () => {
      const [head] = await adapter.listCommits(repo, { limit: 1 });
      if (!head) return { ok: false as const, why: `GitHub has no commits on ${repo}’s default branch.` };
      let full = given;
      if (full.length < 40) {
        const [found] = await adapter.listCommits(repo, { sha: full, limit: 1 }).catch(() => []);
        if (!found?.sha.toLowerCase().startsWith(full))
          return { ok: false as const, why: `GitHub doesn’t have commit ${input.commit} in ${repo}.` };
        full = found.sha.toLowerCase();
      } else {
        const parents = await adapter.commitParents(repo, full).catch(() => null);
        if (!parents)
          return { ok: false as const, why: `GitHub doesn’t have commit ${input.commit} in ${repo}.` };
      }
      const headSha = head.sha.toLowerCase();
      const onMain =
        full === headSha || ['ahead', 'identical'].includes(await adapter.compareStatus(repo, full, headSha));
      if (!onMain)
        return {
          ok: false as const,
          why: `Commit ${full.slice(0, 10)} isn’t on ${repo}’s default branch yet.`,
        };
      return { ok: true as const, commit: full };
    })
    .catch(() => ({
      ok: false as const,
      why: `Whombat couldn’t check commit ${input.commit} on GitHub right now.`,
    }));
  if (!resolved.ok) return refuse('missing', resolved.why);
  const runtime = isOwnRepository(repo);
  const res = await services.pipeline.commit(
    stepLanded,
    {
      projectId: project.id,
      stepId: m.stepId,
      commit: resolved.commit,
      why: input.why,
      runtime,
      expectedRepo: repo,
    },
    actor,
  );
  if (res.status !== 'ok') return refuse('not_now', 'That step couldn’t be marked landed now.');
  const { milestoneState, projectState } = res.result;
  const after = project.milestones.findIndex((x, i) => i !== idx && !LANDED.includes(x.state));
  const nextStep = after >= 0 ? after + 1 : null;
  const message =
    projectState === 'finished'
      ? `Step ${idx + 1} confirmed landed (${resolved.commit.slice(0, 10)}): every step is done.`
      : projectState === 'running' && nextStep
        ? `Step ${idx + 1} confirmed landed (${resolved.commit.slice(0, 10)}). Step ${nextStep} carries on next.`
        : projectState === 'roadmap'
          ? `Step ${idx + 1} confirmed landed (${resolved.commit.slice(0, 10)}). The roadmap waits for Go ahead on the plan card.`
          : `Step ${idx + 1} confirmed landed (${resolved.commit.slice(0, 10)}).`;
  return {
    status: 'ok',
    step: idx + 1,
    milestoneState,
    projectState,
    commit: resolved.commit,
    message,
  };
}
