/**
 * Starting a project's T3 Code threads (docs/decisions/projects.md). Whombat starts them itself, not the agent's turn:
 * each launch is written with its request id before the call goes out, its thread kept as soon as T3 Code gives it,
 * and every watcher pass looks again at launches still without an answer. A launch on a sign-in T3 Code no longer has
 * is never sent again; the project pauses for the person instead.
 */
import { eq, inArray } from 'drizzle-orm';
import type { CommitOptions } from '../commit/types';
import type { CatalogConnectionRow } from '../connections/types';
import {
  catalogConnections,
  type ProjectLaunchKind,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
  projects,
} from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import type { T3Status } from '../t3code/status';
import { waitOf } from '../t3code/threads';
import { callT3, requestIdsOf, requestOf, T3Failure } from '../things/kinds/business/t3code';
import { signedOut } from '../things/kinds/business/t3code-signin';
import { rec, str } from '../things/words';
import { stopThreads } from './approvals';
import { type LaunchVerdict, launchAnswered, launchSent, leadActive, pauseProject } from './commands';

/** What became of a launch, for the caller. */
export type LaunchOutcome =
  | { status: 'started'; requestId: string; threadId: string }
  /** The call may or may not have reached T3 Code: the next pass asks again with the same id. */
  | { status: 'unanswered'; requestId: string }
  /** T3 Code said no, with what it said (`why`) when it was this call's answer. */
  | { status: 'refused'; requestId: string; why?: string }
  | { status: 'lost' | 'ended' | 'paused' | 'capped'; requestId: string }
  | { status: 'second_lead' };

export interface ProjectLaunch {
  milestoneId: string;
  stage: ProjectStage;
  attempt: number;
  kind: ProjectLaunchKind;
  /** A reviewer can be named while T3 Code is being asked which models are available. */
  defaultReviewer?: boolean;
  /**
   * The call's arguments as T3 Code takes them (title, message, place, model, runtime mode); for a review round sent to
   * the stage's kept reviewer, the thread (`threadId`), the message and where the thread stood (`from`).
   */
  call: Record<string, unknown>;
  /** What a lead's brief said of a step working beside it: the builder is told again only when that changes. */
  beside?: string;
}

export const projectCommit = (project: Pick<ProjectRow, 'burrowId' | 'agentId'>): CommitOptions => ({
  burrowId: project.burrowId,
  actorId: project.agentId,
});

async function connectionOf(services: Services, id: string): Promise<CatalogConnectionRow | null> {
  const [row] = await services.db.select().from(catalogConnections).where(eq(catalogConnections.id, id));
  return (row as CatalogConnectionRow | undefined) ?? null;
}

/** What T3 Code said when it refused a launch, on one line. Pure. */
export function refusalWords(err: T3Failure): string {
  const said = err.said.replace(/\s+/g, ' ').trim();
  return (said ? `${err.code}: ${said}` : err.code).slice(0, 500);
}

/**
 * What goes to T3 Code for a review round sent to the stage's kept reviewer thread: the send's own arguments. The rest
 * of the launch's call (the thread's title and AI, for the card; where the thread stood) is Whombat's. Pure.
 */
export function keptReviewerSend(call: Record<string, unknown>): Record<string, unknown> {
  const { threadId, message, mode, clientRequestId } = call;
  return { threadId, message, mode, clientRequestId };
}

/**
 * Sends a written launch's call and keeps T3 Code's answer: a thread of its own, or, for a review round whose call
 * names the stage's kept reviewer thread, that thread sent the round. Either goes out again with the same id, which T3
 * Code answers without starting or delivering it twice.
 */
export async function send(
  services: Services,
  project: ProjectRow,
  connectionId: string,
  requestId: string,
  call: Record<string, unknown>,
): Promise<LaunchOutcome> {
  const connection = await connectionOf(services, connectionId);
  if (connection?.status !== 'active') {
    await services.pipeline.commit(
      pauseProject,
      { projectId: project.id, why: 'signin' },
      projectCommit(project),
    );
    return { status: 'paused', requestId };
  }
  const kept = typeof call.threadId === 'string' ? call.threadId : null;
  let threadId: string | null;
  try {
    if (kept) {
      await callT3(services, connection, 't3_thread_send', keptReviewerSend(call), 'things.action');
      threadId = kept;
    } else {
      const body = await callT3(services, connection, 't3_thread_launch', call, 'things.action');
      threadId = str(rec(body).threadId) ?? null;
    }
  } catch (err) {
    if (err instanceof T3Failure) {
      // T3 Code answered and said no: nothing started.
      await services.pipeline.commit(launchAnswered, { requestId, threadId: null }, projectCommit(project));
      services.log.warn(
        { projectId: project.id, requestId, code: err.code },
        'project: T3 Code refused a launch',
      );
      // Kept for the agent: without it, it can only guess why the builder never started.
      return { status: 'refused', requestId, why: refusalWords(err) };
    }
    if (signedOut(err)) {
      // The launch stays written; it goes out again only on this same sign-in, never on a new one.
      await services.pipeline.commit(
        pauseProject,
        { projectId: project.id, why: 'signin' },
        projectCommit(project),
      );
      return { status: 'paused', requestId };
    }
    services.log.warn(
      { projectId: project.id, requestId, err: err instanceof Error ? err.name : 'error' },
      'project: a launch had no answer',
    );
    return { status: 'unanswered', requestId };
  }
  if (!threadId) return { status: 'unanswered', requestId };
  const answered = await services.pipeline.commit(
    launchAnswered,
    { requestId, threadId },
    projectCommit(project),
  );
  // Withdrawn while the call was out: the thread T3 Code started is told to stop at once.
  if (answered.status === 'ok' && answered.result.state === 'stop') {
    await stopThreads(services, project, [{ threadId, requestId }]);
    return { status: 'ended', requestId };
  }
  return { status: 'started', requestId, threadId };
}

/** Starts (or finds again) one thread of a project. Safe to call again at any point: it never starts two. */
export async function launchProjectThread(
  services: Services,
  project: ProjectRow,
  launch: ProjectLaunch,
): Promise<LaunchOutcome> {
  let verdict: LaunchVerdict;
  try {
    const res = await services.pipeline.commit(
      launchSent,
      {
        projectId: project.id,
        milestoneId: launch.milestoneId,
        stage: launch.stage,
        attempt: launch.attempt,
        kind: launch.kind,
        defaultReviewer: launch.defaultReviewer,
        decisionCount: project.decisions.length,
        ...(launch.beside !== undefined ? { beside: launch.beside } : {}),
        call: launch.call,
      },
      projectCommit(project),
    );
    if (res.status !== 'ok') return { status: 'paused', requestId: '' };
    verdict = res.result;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'conflict' && err.message === 'second_lead')
      return { status: 'second_lead' };
    throw err;
  }
  if (verdict.status !== 'send') return verdict;
  if (!project.connectionId) return { status: 'paused', requestId: verdict.requestId };
  return send(services, project, project.connectionId, verdict.requestId, verdict.call);
}

/**
 * Every watcher pass: each launch still without an answer, of a project that isn't paused, is looked at again. On the
 * same sign-in its call goes out again with the same id (T3 Code gives back the thread it started for it, or starts it
 * once); on another, it is lost and the project pauses.
 */
export async function reconcileLaunches(services: Services, on: ReadonlySet<string>): Promise<void> {
  const rows = await services.db
    .select({ launch: projectLaunches, project: projects })
    .from(projectLaunches)
    .innerJoin(projects, eq(projects.id, projectLaunches.projectId))
    .where(inArray(projectLaunches.state, ['sent']));
  for (const { launch, project } of rows) {
    if (project.state === 'paused' || project.endedAt || !on.has(project.burrowId)) continue;
    try {
      await launchProjectThread(services, project, {
        milestoneId: launch.milestoneId,
        stage: launch.stage,
        attempt: launch.attempt,
        kind: launch.kind,
        call: launch.call,
      });
    } catch (err) {
      services.log.warn(
        {
          projectId: project.id,
          requestId: launch.requestId,
          err: err instanceof Error ? err.name : 'error',
        },
        'project: a launch could not be looked at again',
      );
    }
  }
}

/** How long a pass waits to hear whether a thread's delegated work or background commands are still going. */
const SETTLE_PROBE_MS = 1000;

/**
 * How long Whombat waits before failing a `completed` or `idle` run that produced no assistant message from that run.
 * Gives T3 Code time to resume an in-flight wake turn after a quiet streaming or compaction pause before restarting.
 */
export const SILENT_END_GRACE_MS = 120_000;

const SILENT_END_KEY_MAX = 700;

/** Whether a silent run end needs recording, waiting, or is ready to count as unfinished (`no`). Pure. */
export function silentEndWait(
  handoffs: ProjectMilestone['handoffs'],
  key: string,
  status: T3Status,
  nowMs: number,
  graceMs: number = SILENT_END_GRACE_MS,
): 'record' | 'wait' | 'no' {
  if (status !== 'completed' && status !== 'idle') return 'no';
  if (handoffs.silentEnd === key && typeof handoffs.silentEndSince === 'string') {
    const since = Date.parse(handoffs.silentEndSince);
    if (Number.isFinite(since)) return nowMs - since >= graceMs ? 'no' : 'wait';
  }
  return 'record';
}

/**
 * Holds off treating a silent `completed`/`idle` run as unfinished until `SILENT_END_GRACE_MS` passes without the run
 * resuming. Records the first sighting once without bumping `eventAt`. Returns true while waiting.
 */
export async function waitForSilentEnd(
  services: Services,
  project: Pick<ProjectRow, 'id' | 'burrowId' | 'agentId'>,
  m: Pick<ProjectMilestone, 'stepId' | 'handoffs'>,
  input: { status: T3Status; key: string; items: number },
): Promise<boolean> {
  const key = input.key.slice(0, SILENT_END_KEY_MAX);
  const action = silentEndWait(m.handoffs, key, input.status, services.clock().getTime());
  if (action === 'no') return false;
  if (action === 'record')
    await services.pipeline.commit(
      leadActive,
      { projectId: project.id, stepId: m.stepId, items: input.items, silentEnd: key },
      projectCommit(project),
    );
  return true;
}

/**
 * Whether a thread whose run ended still has work going on (a helper it delegated, a command it waits for): its
 * result comes in a run of its own, so the run's end isn't its answer yet. A T3 Code without that wait says no.
 */
export async function stillWorking(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<boolean> {
  const settled = await callT3(
    services,
    connection,
    't3_thread_wait',
    { threadId, timeoutMs: SETTLE_PROBE_MS, untilDelegatedWorkSettled: true },
    'things.read',
  ).then(waitOf, (err: unknown) => {
    if (err instanceof T3Failure) return null;
    throw err;
  });
  return settled?.timedOut === true;
}

/** The answer a project gives a question nobody is there to answer. */
const DECIDE_YOURSELF =
  'Nobody watches this project live. Decide yourself from the brief, say in your report what you chose, and carry on.';

/**
 * Answers each question a project's thread waits on (a lead's or a reviewer's): nobody watches it live, so it gets its
 * own first choice (the one it puts first), else the word to decide from the brief, and never waits for a person who
 * isn't there. A permission request isn't a question: only T3 Code answers those.
 */
export async function answerQuestions(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<void> {
  const call = (args: Record<string, unknown>, label?: 'things.action') =>
    callT3(services, connection, 't3_pending_request', { threadId, ...args }, label);
  for (const requestId of requestIdsOf(await call({ action: 'list' })).slice(0, 3)) {
    const request = requestOf(await call({ action: 'read', requestId }), threadId);
    if (!request) continue;
    const answers = Object.fromEntries(
      request.questions.map((q) => {
        const first = q.options[0]?.label;
        return [q.id, first ? (q.multiSelect ? [first] : first) : DECIDE_YOURSELF] as const;
      }),
    );
    await call({ action: 'respond', requestId, answers }, 'things.action');
  }
}
