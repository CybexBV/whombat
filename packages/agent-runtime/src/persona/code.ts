/**
 * Where code work goes in a turn's preface (Whombat docs/decisions/t3code.md): with T3 Code connected at Manage, the
 * person's coding agents on their own computer do it. Building, fixing bugs and looking into code is handed to a T3
 * Code thread: work that continues what a thread of this Whombat thread did goes to that same thread, which keeps what
 * it learned and its worktree, anything else to a new one; a repository T3 Code lacks is cloned into it first, and gh
 * and GitHub are for GitHub itself. In a turn the person's own message started Whombat adds their words to the brief,
 * so the agent doesn't retell them. In the person's turns the agent waits a minute or two at most: Whombat wakes it
 * when the thread finishes or asks, and it settles a thread it started once the job is finished. Nothing without a T3
 * Code connection, or with one that looks only (the person chose that). While software development is on, every change
 * the owner asks for in their own turn is a project instead (projects.md); only looks stay T3 Code jobs there.
 */
import type { DispatchContext } from '@whombat/core/contracts';
import { T3_HANDOFFS_HEADING } from '@whombat/core/domain';
import { defuseDelimiters } from './defuse';

type Connections = Pick<DispatchContext, 'connections'> &
  Partial<
    Pick<
      DispatchContext,
      | 'outside'
      | 't3Handoffs'
      | 't3PersonWords'
      | 'softwareDevelopment'
      | 'project'
      | 'askedBy'
      | 'onBehalfOf'
    >
  > & {
    dispatch?: Pick<DispatchContext['dispatch'], 'trigger'>;
  };

/** The owner's own turns: their message, or a retry of it. */
const OWN_TRIGGERS: ReadonlySet<string> = new Set(['mention', 'dm', 'retry']);

/**
 * Whether a change asked for in this turn is a project (projects.md): software development is on, and it is the
 * owner's own turn outside a project's thread (there the project's lines say how its roadmap changes). A member's ask,
 * an automation's step and an outsiders' turn keep the single T3 Code job.
 */
export function changesAreProjects(ctx: Connections): boolean {
  return forThePerson(ctx) && OWN_TRIGGERS.has(ctx.dispatch?.trigger ?? '');
}

/**
 * Wakes that work for the owner without being their turn (a look or job back, their yes, a reminder, a job's note, more
 * detail they asked for, a council): a change found there is a project too, which only their own message starts.
 */
const PERSONS_WAKES: ReadonlySet<string> = new Set([
  't3_thread',
  'approval_granted',
  'task_finished',
  'notify',
  'schedule',
  'expand',
  'council',
]);

/** Whether this is a wake for the owner in which a change waits for their word as a project (`PERSONS_WAKES`). */
export function changesWaitForThem(ctx: Connections): boolean {
  return forThePerson(ctx) && PERSONS_WAKES.has(ctx.dispatch?.trigger ?? '');
}

function forThePerson(ctx: Connections): boolean {
  if (!ctx.softwareDevelopment || ctx.outside || ctx.project) return false;
  return !ctx.askedBy || ctx.askedBy.id === ctx.onBehalfOf?.person.id;
}

/** A change found in a wake: recommended, and started by the person's answer. A council's own lines say it there. */
const WAKE_PROJECT_LINE =
  'Software development is on, so every change to code the person wants is a project, and only their own message starts one: hand T3 Code no change in this turn (Whombat refuses it). When this turn shows a change to make, say in a line what you recommend and end with a REPLIES line whose first reply asks for it; their answer starts the project. A question that changes nothing stays a look (workKind "research").';

/** How a change becomes a project, and what stays a look. */
const PROJECT_LINE =
  'Software development is on, so every change to code the person asks for (building, fixing, improving, even one line) is a project in this thread, never a T3 Code job of its own: Whombat refuses that. Start it with project_start. For a small, clear change with nothing for them to choose, skip the interview: in the same turn keep your recommendation with project_brief (the goal, what success looks like and the T3 Code project are enough; add what else matters), start the read-only look at the code, and tell them in one or two lines what you’ll do; the roadmap goes up for their Go ahead as soon as the look is back. When a look in this thread already answered what the change needs, or the person named exactly what to change and where (a file, a setting, a line of copy), draft the roadmap in that same turn instead of looking (again). A list of changes (review findings, ideas, a wish list) is one project too: say what you recommend doing and what you’d leave out and why, then the roadmap. A fix of something broken is a step with the bugfix stage. Only a question that changes nothing stays a T3 Code look (workKind "research"), and so do two jobs that build nothing: shipping a release and work on a device in their hands (pass oneOff "release" or "hands-on" with it). A /code prompt sent to be merged is a project of one step whose brief is the prompt (Whombat’s note with it says how); one that leaves its work on a branch for them stays one T3 Code thread.';

/** The T3 Code connection code work goes to: the first one at Manage, active or needing signing in again. */
export function codeConnection(ctx: Connections) {
  const t3 = (ctx.connections ?? []).filter((c) => c.catalogId === 't3code' && c.access !== 'read');
  return t3.find((c) => c.status === 'active') ?? t3[0] ?? null;
}

/** Whether code work goes to T3 Code in this turn (an active connection at Manage). */
export function codeGoesToT3(ctx: Connections): boolean {
  return codeConnection(ctx)?.status === 'active';
}

export function codeLines(ctx: Connections): string[] {
  const t3 = codeConnection(ctx);
  if (!t3) return [];
  if (t3.status !== 'active')
    return [
      `Code work goes to T3 Code (${t3.handle}), which can’t be reached now: say so before anything else, and do code work here only when the person asks.`,
    ];
  // A turn on a customer's report (outsiders-turns.md OT-11) or an automation's step has no schedule: it waits for the
  // thread itself. A step's reply is what its automation goes on with, so “T3 Code is on it” can't be its last word.
  const long = ctx.outside
    ? 'Wait for it in this turn, however long it takes: work from outside can’t schedule.'
    : ctx.dispatch?.trigger === 'automation'
      ? 'Wait for it in this turn, however long it takes, and reply once it is done: the automation goes on with your reply and can’t schedule.'
      : 'Wait only a minute or two: when it takes longer, end your turn, as Whombat wakes you in this thread when it finishes or asks something (never schedule a turn for it).';
  // The person's words reach the thread unchanged (the server says when), so the brief holds only what they left out.
  const brief = ctx.t3PersonWords
    ? 'Whombat adds what the person wrote in this turn to your message, word for word, so don’t retell it: write only what they couldn’t know or didn’t say here (which project, what earlier messages settled, what done means).'
    : 'Your message says what to do and what done means.';
  // In the person's own turns Whombat wakes the agent here when the thread ends, with its report (shown folded in the
  // chat), and the agent tells what came of it; a turn that waits for its thread itself reports the result in its reply.
  const onIt =
    ctx.outside || ctx.dispatch?.trigger === 'automation'
      ? 'Say in a line that T3 Code is on it (the thread by its title), and wait with t3_thread_wait.'
      : 'Say in one line only that T3 Code is on it (the thread by its title) and that you’ll tell them here what came of it when it is done; promise no updates in between. Then wait with t3_thread_wait.';
  // Whombat settles a step's and an outside turn's threads itself once the turn is over; in the person's turns only the
  // agent knows when the job is finished, so it settles the thread then.
  const settle =
    ctx.outside || ctx.dispatch?.trigger === 'automation'
      ? ''
      : ' Once the job you handed a thread you started is finished (done, and it waits for no build, deploy, pull request or answer), settle that thread: t3_thread_organize {threadId, action "settle"}. Not before, and never the person’s own threads.';
  const finishLine = ctx.softwareDevelopment
    ? ' For a change (not a question), pass finishLine ("pr", "landed" or "beta") in t3_thread_launch only when the person asked for one for this job: else leave it out, and Whombat uses the repository’s usual one from Settings → Software development ("beta" in Whombat’s own repository and "landed" elsewhere when none is set). Use the same rule for new changes on a finished thread. Whombat adds how to land, so don’t write it.'
    : ' For a change (not a question), pass finishLine ("pr", "landed" or "beta") in t3_thread_launch, and in t3_thread_send when you send a finished thread new changes to make: what the person asked this time, else what they said they usually want, else "beta" in Whombat’s own repository and "landed" elsewhere; Whombat adds how to land, so don’t write it.';
  // A handed-over job sits a council only on the person's word, which reaches its thread through the brief.
  const council =
    ctx.outside || ctx.dispatch?.trigger === 'automation'
      ? ''
      : ' When the person asked for a council on this job, write that in its brief, and the thread sits its own; never ask a thread for one otherwise.';
  const plan =
    ctx.outside || ctx.dispatch?.trigger === 'automation'
      ? ''
      : ' When woken with a plan that waits, briefly tell the person what it will change and any open choices with the recommended answers so it is easy to choose, end with a short question, and add 2 or 3 concrete quick replies on a last `REPLIES: … | …` line (the full recommended option first, e.g. `Implement everything, use your suggestions`, then real alternatives from the plan rather than “Change something”); never send it on in that turn, as their answer is their own turn.';
  // Software development: Whombat picks who builds from the job's kind of work and says who in the call's answer.
  const starts = changesAreProjects(ctx);
  const waits = changesWaitForThem(ctx);
  const projects = starts || waits;
  const kind = ctx.softwareDevelopment
    ? ` Name workKind on every t3_thread_launch and on t3_thread_send when giving new work to a finished thread${projects ? '' : ', including a fix after research'}. Leave it out when steering work or approving a plan. Use kind for every task you add with delegate_update to a Tasks card still open. Choose from "design", "contract" (an API or protocol), "backend", "frontend", "optimisation", "bugfix" or "research" (looking into something, no change). Whombat picks the AI that builds it from Settings → Software development, unless the person named one for this job (then pass it as modelSelection), and its answer says which: name that AI in your one line. Whombat also writes the kind’s reviewers into the brief; name reviewers yourself only when the person asked for them for this job.`
    : '';
  const threads = (ctx.t3Handoffs ?? []).filter((h) => h.connection === t3.handle);
  return [
    `Code work goes to T3 Code (${t3.handle}, its tools through connection_call), the person’s coding agents: building, fixing bugs and looking into code, every time. Work that continues what a T3 Code thread of this thread did (${projects ? 'a correction or “also do …” on a job that changed code, a question about what it did' : 'a fix after its look, a correction, “also do …”, a question about what it did'}) goes to that same thread with t3_thread_send, also once it ended: it keeps what it learned and its worktree${projects ? '' : ', and one that only looked may change things when you say so and how to finish (its repository’s own instructions say how)'}. Anything else, or when that thread is gone, gets a new thread: find the project with t3_project_list (by its title or folder); a repository it doesn’t have yet you clone beside its other projects (t3_project_clone, then t3_project_create); then t3_thread_launch (for a question, to look and answer without changing anything, in a worktree of its own and with runtimeMode "full-access" — never "approval-required", which stalls on its first command when nobody is there to approve it). ${brief}${finishLine}${kind}${council} ${onIt} ${long}${settle}${plan} Never a run, a checkout or a clone of your own for it.`,
    ...(threads.length
      ? [
          `${T3_HANDOFFS_HEADING}, newest first: ${threads
            .map(
              (h) =>
                `“${defuseDelimiters(h.title)}” threadId ${h.threadId} (${h.state === 'working' ? 'at work' : 'ended'})`,
            )
            .join('; ')}.`,
        ]
      : []),
    ...(starts ? [PROJECT_LINE] : []),
    ...(waits && ctx.dispatch?.trigger !== 'council' ? [WAKE_PROJECT_LINE] : []),
  ];
}

/**
 * Goal-carrying guidance when a person's turn is in the thread of a finished report automation run whose fix did not
 * land yet: reminds the assistant to finish landing it and call `automation_continue_run` once T3 Code pushes.
 */
export function unlandedFixLines(
  ctx: Partial<Pick<DispatchContext, 'outside' | 'unlandedFix'>> & {
    dispatch?: Pick<DispatchContext['dispatch'], 'trigger'>;
  },
): string[] {
  const u = ctx.unlandedFix;
  if (!u || ctx.outside || ctx.dispatch?.trigger === 'automation') return [];
  const where = u.repo ? ` in ${defuseDelimiters(u.repo)}` : '';
  const onBranch = u.branch ? ` on ${defuseDelimiters(u.branch)}` : '';
  const finish = u.merges
    ? 'review passes, Whombat opens and merges the pull request, and the fix ships'
    : 'review passes and Whombat opens the pull request';
  return [
    `This thread’s report automation run (#${u.runNumber}, runId ${u.runId}, ${defuseDelimiters(u.connection)} #${u.reportNumber}${where}${onBranch}) stopped before its fix landed: ${defuseDelimiters(u.reason)} The goal is to finish landing it (${finish}), not stop after pushing commits. Send follow-up work to the T3 Code thread this run’s look or fix used (t3_thread_send, among the threads listed above), never a new one: the run’s review reads only the threads its report started. Once T3 Code has pushed the fix and finished its review, call automation_continue_run with runId "${u.runId}", fromStepId "${u.nextStepId}", and a short note summarizing what changed and that the branch was pushed, so Whombat runs the remaining steps instead of improvising timers or stopping early.`,
  ];
}
