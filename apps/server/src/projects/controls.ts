/**
 * The button on a project's card (docs/decisions/projects.md), for the person the project is for. Pause really stops
 * the work: the project pauses as their own pause does, and its builder and reviewers are interrupted in T3 Code.
 * Carry on and Try again let it go on (`resumeProject`). A builder the pause stopped goes on in its own thread from where
 * it stopped once the project goes on (`goOnAfterPause`, read in the project pass): its run's end is no failed try and no
 * stall. A reviewer the pause stopped gives way to a fresh review of the same commit, as after Cancel.
 */
import { type ConversationHandoffs, type ProjectControlBody, projectsOn } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { CatalogConnectionRow } from '../connections/types';
import {
  burrows,
  catalogConnections,
  type ProjectLaunchRow,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
} from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, forbidden, notFound } from '../lib/errors';
import type { Services } from '../services';
import { conversationWork, publishHandoffs } from '../t3code/handoffs';
import { callT3 } from '../things/kinds/business/t3code';
import { signedOut } from '../things/kinds/business/t3code-signin';
import { resumeProject } from './commands';
import { projectCommit } from './launch';
import {
  AT_WORK,
  attemptOf,
  clearStage,
  LANDED_MARK,
  loadProject,
  type MilestonePhase,
  milestoneOf,
  phaseOf,
  sendRequestId,
  stageKey,
  stageLine,
} from './record';
import { asWhombat, endLeads, endReviews, isEnded, lockProject, pause, saveOne } from './save';

const Id = z.string().min(1).max(64);

/** Phases a step's builder works in, and those its reviewer works in. */
const BUILDER_WORKS: readonly MilestonePhase[] = ['building', 'fixing', 'landing'];
const REVIEWER_WORKS: readonly MilestonePhase[] = ['reviewStart', 'review'];

/** What the person's pause says in T3 Code when it stops a thread. */
const PAUSE_REASON = 'The person paused the project.';

/** A thread the person's pause stops in T3 Code. */
export interface PauseStop {
  stepId: string;
  kind: 'lead' | 'review';
  threadId: string;
  connectionId: string;
  requestId: string;
}

type LiveLaunch = Pick<
  ProjectLaunchRow,
  'requestId' | 'milestoneId' | 'kind' | 'state' | 'threadId' | 'connectionId'
>;

/**
 * Whether a step's builder works on what Whombat last gave it, rather than waiting for its next word: told to land and
 * landing, or building on what it was last told. Pure.
 */
export function builderBusy(m: Pick<ProjectMilestone, 'state' | 'handoffs' | 'approvedCommit'>): boolean {
  if (m.state === 'landing') return !!m.approvedCommit && m.handoffs.landTold === m.approvedCommit;
  const tell = m.handoffs.tell;
  return typeof tell !== 'string' || m.handoffs.told === tell;
}

/**
 * What the person's pause stops, per step at work: its builder while it builds, fixes or lands (the step keeps when,
 * as `pauseStopped`, so the end of that run is read as the pause's), and its reviewer while it reviews (whose launch
 * ends, so the commit gets a fresh review once it goes on). Launches not answered yet have no thread to stop. Pure.
 */
export function pauseStops(
  project: Pick<ProjectRow, 'milestones'>,
  live: readonly LiveLaunch[],
  at: string,
): { milestones: ProjectMilestone[]; stop: PauseStop[]; reviews: { stepId: string; stage: ProjectStage }[] } {
  const stop: PauseStop[] = [];
  const reviews: { stepId: string; stage: ProjectStage }[] = [];
  const threadsOf = (m: ProjectMilestone, kind: 'lead' | 'review') =>
    live.flatMap((l) =>
      l.milestoneId === m.stepId && l.kind === kind && l.state === 'started' && l.threadId
        ? [
            {
              stepId: m.stepId,
              kind,
              threadId: l.threadId,
              connectionId: l.connectionId,
              requestId: l.requestId,
            },
          ]
        : [],
    );
  const milestones = project.milestones.map((m) => {
    if (!AT_WORK.includes(m.state)) return m;
    const phase = phaseOf(m);
    if (phase && REVIEWER_WORKS.includes(phase) && m.stage) {
      reviews.push({ stepId: m.stepId, stage: m.stage });
      stop.push(...threadsOf(m, 'review'));
      return m;
    }
    if (!phase || !BUILDER_WORKS.includes(phase) || !builderBusy(m)) return m;
    const leads = threadsOf(m, 'lead');
    if (!leads.length) return m;
    stop.push(...leads);
    return { ...m, handoffs: { ...m.handoffs, pauseStopped: at } };
  });
  return { milestones, stop, reviews };
}

/**
 * The person's pause, from the card or in their own turn: the project pauses (`person`) and what works on it now is
 * stopped. Returns the threads to interrupt in T3 Code once committed; nothing when it wasn't running.
 */
export const pauseWork = defineCommand({
  name: 'project.pause_work',
  schema: z.object({ projectId: Id }),
  async apply(tx, ctx, input): Promise<{ paused: boolean; stop: PauseStop[] }> {
    const project = await lockProject(tx, ctx, input.projectId);
    if (ctx.actor.kind === 'person' && ctx.actor.id !== project.personId)
      throw forbidden('Only the person the project is for pauses it.');
    if (project.state !== 'running') return { paused: false, stop: [] };
    const live = await tx
      .select({
        requestId: projectLaunches.requestId,
        milestoneId: projectLaunches.milestoneId,
        kind: projectLaunches.kind,
        state: projectLaunches.state,
        threadId: projectLaunches.threadId,
        connectionId: projectLaunches.connectionId,
      })
      .from(projectLaunches)
      .where(
        and(eq(projectLaunches.projectId, project.id), inArray(projectLaunches.state, ['sent', 'started'])),
      )
      .for('update');
    const stops = pauseStops(project, live, ctx.at);
    for (const r of stops.reviews) await endReviews(tx, ctx, project.id, r.stepId, r.stage);
    const paused = await pause(tx, ctx, { ...project, milestones: stops.milestones }, 'person');
    return { paused, stop: paused ? stops.stop : [] };
  },
});

/**
 * Interrupts the threads the person's pause stopped. One T3 Code can't reach now ends its run by itself, and its end
 * waits until the project goes on.
 */
export async function stopForPause(
  services: Services,
  projectId: string,
  stops: readonly PauseStop[],
): Promise<void> {
  const connections = new Map<string, CatalogConnectionRow | null>();
  for (const s of stops) {
    if (!connections.has(s.connectionId)) {
      const [row] = await services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, s.connectionId));
      connections.set(s.connectionId, (row as CatalogConnectionRow | undefined) ?? null);
    }
    const connection = connections.get(s.connectionId);
    if (!connection) continue;
    await callT3(
      services,
      connection,
      't3_thread_interrupt',
      { threadId: s.threadId, stop: true, reason: PAUSE_REASON },
      'things.action',
    ).catch((err: unknown) =>
      services.log.warn(
        { projectId, requestId: s.requestId, err: err instanceof Error ? err.name : 'error' },
        'project: a thread could not be stopped for the pause',
      ),
    );
  }
}

/* Going on after the pause ----------------------------------------------------------------------------------------- */

/** What a builder the person's pause stopped is told once the project goes on. Pure. */
export function goOnMessage(m: Pick<ProjectMilestone, 'state' | 'stage' | 'stages'>): string {
  if (m.state === 'landing')
    return [
      'The person paused the project while you were landing, which stopped your run. It goes on now.',
      'Carry on with the landing you were told to do, from where you stopped: first check what your branch and the default branch hold now.',
      `When it landed, end with a line of its own: ${LANDED_MARK} <the commit the landing pushed>]`,
    ].join('\n');
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  return [
    'The person paused the project, which stopped your run. It goes on now.',
    `Carry on with the ${stage} stage from where you stopped: first check what is committed and pushed on your branch, then finish what is left.`,
    `When it is pushed, stop and end with a line of its own: ${stageLine(stage)}`,
  ].join('\n');
}

/**
 * A fresh builder for a step whose builder couldn't go on after the pause: from the last pushed commit the record has
 * (a landing from the commit that passed, as after a stall), under a new launch id. No try is counted. Pure.
 */
export function freshAfterPause(m: ProjectMilestone): ProjectMilestone {
  const attempt = attemptOf(m) + 1;
  if (m.state !== 'landing') return { ...m, handoffs: { ...m.handoffs, attempt, tell: null, told: null } };
  const stage = m.stages.at(-1) ?? m.stage ?? 'backend';
  return {
    ...m,
    state: 'running',
    stage,
    approvedCommit: null,
    handoffs: {
      ...clearStage(m, stage),
      ...(m.approvedCommit ? { [stageKey(stage, 'ResumeCommit')]: m.approvedCommit } : {}),
      attempt,
      ready: null,
      landTold: null,
      landedReport: null,
      landingOk: null,
      tell: null,
      told: null,
    },
  };
}

/**
 * The end of the run the person's pause stopped, read once the project goes on: its builder was told to go on in the
 * same thread (`told`), or, when T3 Code didn't take that, a fresh builder starts from the last pushed commit (`fresh`).
 * Either way the run counts as seen and no try or stall is counted.
 */
export const leadGoesOn = defineCommand({
  name: 'project.lead_goes_on',
  schema: z.object({ projectId: Id, stepId: Id, runId: z.string().min(1).max(300), fresh: z.boolean() }),
  async apply(tx, ctx, input): Promise<{ next: 'seen' | 'told' | 'fresh' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (
      !m ||
      project.state !== 'running' ||
      !AT_WORK.includes(m.state) ||
      m.handoffs.leadRun === input.runId ||
      typeof m.handoffs.pauseStopped !== 'string'
    )
      return { next: 'seen' };
    const seen: ProjectMilestone = {
      ...m,
      handoffs: { ...m.handoffs, leadRun: input.runId, pauseStopped: null, activity: null },
    };
    if (!input.fresh) {
      await saveOne(tx, ctx, project, seen);
      return { next: 'told' };
    }
    await endLeads(tx, ctx, project.id, m.stepId);
    await saveOne(tx, ctx, project, freshAfterPause(seen));
    return { next: 'fresh' };
  },
});

/**
 * Whether the run that just ended is the one the person's pause stopped: the step keeps when the pause stopped its
 * builder, and this builder was launched before that. Pure.
 */
export function stoppedByPause(
  m: Pick<ProjectMilestone, 'handoffs'>,
  launch: Pick<ProjectLaunchRow, 'sentAt'>,
): boolean {
  const at = m.handoffs.pauseStopped;
  return typeof at === 'string' && launch.sentAt.getTime() <= Date.parse(at);
}

/**
 * The project pass, reading a builder's run that ended without its line while the person's pause had stopped it: the
 * builder is told to go on from where it stopped, in the same thread; a fresh builder when T3 Code won't take that.
 */
export async function goOnAfterPause(
  services: Services,
  connection: CatalogConnectionRow,
  project: ProjectRow,
  m: ProjectMilestone,
  launch: Pick<ProjectLaunchRow, 'threadId' | 'requestId'>,
  runId: string,
): Promise<void> {
  if (!launch.threadId) return;
  const sent = await callT3(
    services,
    connection,
    't3_thread_send',
    {
      threadId: launch.threadId,
      message: goOnMessage(m),
      clientRequestId: sendRequestId(launch.requestId, 'go-on', String(m.handoffs.pauseStopped)),
    },
    'things.action',
  ).then(
    (body) => (body as { status?: unknown } | null)?.status !== 'rejected',
    (err: unknown) => {
      if (signedOut(err)) throw err;
      services.log.warn(
        { projectId: project.id, err: err instanceof Error ? err.name : 'error' },
        'project: a builder could not be told to go on after the pause',
      );
      return false;
    },
  );
  await services.pipeline.commit(
    leadGoesOn,
    { projectId: project.id, stepId: m.stepId, runId, fresh: !sent },
    projectCommit(project),
  );
}

/* The card's press ---------------------------------------------------------------------------------------------------- */

/** Who presses: the Whombat and the principal of the session. */
export interface ControlViewer {
  burrowId: string;
  principal: { id: string };
}

/**
 * `conversations.projectControl`: the person a project is for pauses it from its card, or lets it go on. A press the
 * project moved past meanwhile (it paused or went on already, or paused again) changes nothing and says so in plain
 * words. Dusty isn't woken: the card shows what changed. Answers with the conversation's hand-overs, and sends them to
 * the person's other devices.
 */
export async function controlProject(
  services: Services,
  viewer: ControlViewer,
  conversationId: string,
  body: ProjectControlBody,
): Promise<ConversationHandoffs> {
  const locale = await burrowLocale(services, viewer.burrowId);
  const project = await loadProject(services.db, viewer.burrowId, body.projectId);
  if (!project || project.conversationId !== conversationId || isEnded(project))
    throw notFound(tServer(locale, 'project.control.gone'));
  if (project.personId !== viewer.principal.id) throw forbidden(tServer(locale, 'project.control.notYours'));
  const [burrow] = await services.db
    .select({ software: burrows.software })
    .from(burrows)
    .where(eq(burrows.id, viewer.burrowId));
  if (!projectsOn(burrow)) throw conflict(tServer(locale, 'project.control.off'));
  const as = { burrowId: viewer.burrowId, actorId: viewer.principal.id };
  if (body.action === 'pause') {
    const res = await services.pipeline.commit(pauseWork, { projectId: project.id }, as);
    if (res.status === 'ok' && !res.result.paused)
      throw conflict(tServer(locale, 'project.control.notRunning'));
    if (res.status === 'ok') await stopForPause(services, project.id, res.result.stop);
  } else {
    const res = await services.pipeline.commit(
      resumeProject,
      { projectId: project.id, ...(body.pausedAt ? { pausedAt: body.pausedAt } : {}) },
      as,
    );
    if (res.status === 'ok' && !res.result.resumed)
      throw conflict(
        tServer(locale, res.result.changed ? 'project.control.pausedAgain' : 'project.control.notPaused'),
      );
  }
  await publishHandoffs(services, viewer.burrowId, conversationId);
  return conversationWork(services, viewer.burrowId, conversationId);
}
