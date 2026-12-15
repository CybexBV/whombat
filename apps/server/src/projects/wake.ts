/**
 * What wakes a project's agent (docs/decisions/projects.md): a step landed, a stage passed that has something to show
 * before the step lands (a design's mockups) or a council to start, a hard try failed or a fresh builder took over, a
 * check-in while it works once something happened since the last word in its thread and half an hour passed since that
 * word (`projects/news.ts`), or a stall Whombat can't start over by itself (no recent progress). Time alone is no news:
 * the card shows the work live. Each event has a key kept on its milestone, so the same event wakes the agent once
 * whatever runs twice; nothing wakes a paused project, and only a Go ahead the person owes holds failures, stalls and
 * check-ins back (questions sent to them don't stop the work, so they don't silence it either). Whombat starts the
 * leads itself: a wake is for what only the agent does (decisions, questions for the person, updates in plain words).
 */
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { councilOfThread } from '../council/context';
import { councilStatusRows } from '../council/reads';
import {
  dispatches,
  messages,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
} from '../db/schema/index';
import type { Services } from '../services';
import { buildFacts } from '../t3code/finish';
import { wakeProject } from './commands';
import { projectCommit } from './launch';
import { newsSince, newsWords } from './news';
import {
  AT_WORK,
  attemptOf,
  billingHeld,
  councilWaitsForTomorrow,
  hardTriesOf,
  LANDED,
  landingBeside,
  landingHeld,
  lastFinished,
  MAX_AT_WORK,
  MAX_FIX_TRIES,
  MAX_RESTARTS,
  MAX_TRIES,
  type MilestonePhase,
  mayWorkBeside,
  needsOf,
  phaseOf,
  readyMilestones,
  restartsOf,
  stageDone,
  stageKey,
  stageTriesOf,
} from './record';
import { PAUSED_WAKE } from './save';
import { stepNumber } from './tell';

/** No job event this long while a milestone is at work is a stall. */
export const STALL_MS = 30 * 60_000;

/** Checks have their own recovery windows. Give a healthy CI run time to finish. */
export function stallLimit(m: ProjectMilestone): number {
  return phaseOf(m) === 'checks' ? 90 * 60_000 : STALL_MS;
}

/**
 * How long after the last word in its thread a check-in may come, while a step works and something happened since that
 * word; the card shows the rest.
 */
export const PROGRESS_WAKE_MS = 30 * 60_000;

/** The longest line a wake turn reads for its event (its pictures come on top). */
const EVENT_SHOWN = 1500;

export interface WakeEvent {
  stepId: string;
  key: string;
}

/** Whether a milestone is waiting on today's daily launch cap (resumes automatically tomorrow). Pure. */
export function isLaunchCapped(m: Pick<ProjectMilestone, 'handoffs'>, now: Date): boolean {
  return m.handoffs.launchCappedDay === now.toISOString().slice(0, 10);
}

/** Waiting for tomorrow's council is no stall either: the step carries on by itself. Pure. */
export const isCouncilCapped = (m: Pick<ProjectMilestone, 'handoffs'>, now: Date): boolean =>
  m.handoffs.councilCappedDay === now.toISOString().slice(0, 10);

/** Why a hard try failed: its stage starts again with a new builder. */
const HARD_FAILS = new Set(['unfinished', 'refused', 'gone', 'stalled']);

/** Whether a step at work has an advisory council still to start: its stage's wake may start it. Pure. */
const advisoryToStart = (m: ProjectMilestone) =>
  m.state === 'running' && m.councils.some((c) => !c.councilId && !c.required && !c.hold);

/** Whether a stage that passed is worth a word before its step lands: a design's mockups, or a council to start. Pure. */
function stageTells(m: ProjectMilestone, st: ProjectStage): boolean {
  if (advisoryToStart(m)) return true;
  return st === 'design' && st !== m.stages.at(-1);
}

/** Whether a wake may start a council: the gate's own, or a stage's while an advisory council is still to start. Pure. */
function startsCouncil(m: ProjectMilestone | undefined, key: string): boolean {
  return key.startsWith('woke:council:') || (!!m && key.startsWith('woke:stage:') && advisoryToStart(m));
}

/**
 * The last word in a project's thread the record knows of (`progressAt`: Whombat's own word that a step started, a
 * check-in's wake), or `said` (the last message posted there) when that is later. Pure.
 */
export function lastWordOf(
  project: Pick<ProjectRow, 'milestones'>,
  said: string | null = null,
): string | null {
  let last = said;
  for (const m of project.milestones) {
    const at = m.handoffs.progressAt;
    if (typeof at === 'string' && (!last || Date.parse(at) > Date.parse(last))) last = at;
  }
  return last;
}

/** An unexplained wait is a reason to check the plan, never permission to drop a dependency. */
function needsOrderCheck({ milestones }: Pick<ProjectRow, 'milestones'>): boolean {
  const queued = milestones.filter((m) => m.state === 'queued');
  if (queued.length < 2) return false;
  if (milestones.every((m) => !m.needs)) return true;
  const ids = new Set(queued.map((m) => m.stepId));
  return queued.some((m) => !m.uses?.trim() && m.needs?.some((id) => ids.has(id)));
}

/** The longest word on a roadmap's order a wake turn reads: what each step still to come uses, one line each. */
const ORDER_SHOWN = 1900;

/** Keep the instructions ahead of the step list so even a long plan gets them. Pure. */
function orderLine(project: Pick<ProjectRow, 'milestones'> & { repo?: ProjectRow['repo'] }): string {
  const numbers = new Map(project.milestones.map((m, i) => [m.stepId, i + 1]));
  const steps = project.milestones.flatMap((m, i) => {
    if (m.state !== 'queued' && !AT_WORK.includes(m.state)) return [];
    // Its repository when it isn't the project's own, as the summary shows it.
    const repo = m.repo && m.repo !== project.repo ? m.repo : null;
    const at = AT_WORK.includes(m.state) ? ', at work' : '';
    const after = needsOf(project, m).map((id) => numbers.get(id) ?? '?');
    return [
      `- Step ${i + 1}${at}${repo ? ` (${repo})` : ''} uses: ${cut(m.uses || 'unspecified', 100)}; after [${after.join(', ')}]; paths: ${cut(m.paths?.join(', ') || 'unspecified', 100)}`,
    ];
  });
  return [
    'Check for unnecessary waits between queued steps. Verify what each needs and which files it will edit against the repository findings. Missing reasons do not prove independence. Keep real prerequisites, shared writes and uncertain dependencies. Leave started steps alone.',
    'If independent steps can run together, use project_order for the queued steps. Set after to the necessary step numbers and paths to the smallest folders or files covering all edits including tests. Never omit shared code to get parallel work. Tell the person in one sentence what now runs together under their approval. Otherwise stay silent.',
    ...steps,
  ].join('\n');
}

/** The events of a project that haven't woken its agent yet; `said` is when something was last posted in its thread. Pure. */
export function wakeEvents(
  project: Pick<ProjectRow, 'state' | 'milestones' | 'ask'> & Partial<Pick<ProjectRow, 'day' | 'repo'>>,
  now: Date,
  said: string | null = null,
): WakeEvent[] {
  if (project.state !== 'running') return [];
  const events: WakeEvent[] = [];
  const word = lastWordOf(project, said);
  const add = (m: ProjectMilestone, key: string) => {
    if (!m.handoffs[key]) events.push({ stepId: m.stepId, key });
  };
  const held = !!project.ask;
  for (const m of project.milestones) {
    if (typeof m.handoffs.waitingForProject === 'string') continue;
    const before = events.length;
    const capped = isLaunchCapped(m, now) || isCouncilCapped(m, now);
    if (LANDED.includes(m.state)) {
      add(m, 'woke:landed');
      // Release tracking can outlive every builder. A missed release must still reach the agent.
      if (
        m.state === 'landed' &&
        m.runtime === true &&
        m.landedAt &&
        m.handoffs['woke:landed'] &&
        now.getTime() - Date.parse(m.landedAt) >= 60 * 60_000
      )
        add(m, 'woke:beta');
    } else if (AT_WORK.includes(m.state))
      for (const st of m.stages) if (stageDone(m, st) && stageTells(m, st)) add(m, `woke:stage:${st}`);
    if (m.state === 'gate') {
      const i = m.councils.findIndex((c) => !c.councilId);
      const entry = m.councils[i];
      if (entry) {
        const today = now.toISOString().slice(0, 10);
        if (councilWaitsForTomorrow(project, entry, now.toISOString())) continue;
        add(m, `woke:council:${i}:${entry.round ?? 0}:${today}`);
      }
    }
    // A landing that didn't go through: the lead fixes what blocked it.
    const landFails = typeof m.handoffs.landFails === 'number' ? m.handoffs.landFails : 0;
    if (m.state === 'running' && landFails > 0) add(m, `woke:landing:${landFails}`);
    if (m.state === 'running' && !held) {
      const st = m.stage ?? m.stages[0] ?? 'backend';
      const why = typeof m.handoffs.fixWhy === 'string' ? m.handoffs.fixWhy : null;
      // Keyed by the new builder's attempt: each hard try is told once.
      if (why && HARD_FAILS.has(why) && hardTriesOf(m, st) > 0) add(m, `woke:hard:${st}:${attemptOf(m)}`);
      const handovers = m.handoffs[stageKey(st, 'Handover')];
      // A record from before told its handover under the failed try's own key.
      if (
        typeof handovers === 'number' &&
        handovers > 0 &&
        !stageDone(m, st) &&
        !m.handoffs[`woke:failed:${st}:${MAX_FIX_TRIES}`]
      )
        add(m, `woke:handover:${st}:${attemptOf(m)}`);
    }
    // A step a brake stopped that Whombat started again by itself: told once per restart.
    if (typeof m.handoffs.restartAt === 'string' && !LANDED.includes(m.state) && !held)
      add(m, `woke:restart:${m.handoffs.restartAt}`);
    const since = typeof m.handoffs.eventAt === 'string' ? m.handoffs.eventAt : null;
    // Waiting on today's launch limit is never a stall: it carries on automatically tomorrow.
    if (billingHeld(m)) continue;
    // Nor is waiting at the gate while the step beside it lands in the same repository.
    const stalled =
      !capped && !landingBeside(project, m) && !!since && now.getTime() - Date.parse(since) >= stallLimit(m);
    if (AT_WORK.includes(m.state) && stalled && !held) add(m, `woke:stall:${since}`);
    // A check-in half an hour after the last word, while it works, something happened since that word and nothing else
    // woke the agent for it now.
    if (
      events.length === before &&
      AT_WORK.includes(m.state) &&
      !capped &&
      !stalled &&
      !held &&
      word &&
      now.getTime() - Date.parse(word) >= PROGRESS_WAKE_MS &&
      newsSince(m, word).length > 0
    )
      add(m, `woke:progress:${word}`);
  }
  const first = project.milestones[0];
  if (first && !held && needsOrderCheck(project)) add(first, 'woke:order');
  // The check-in is for the whole thread. A pair needs only one, and any real event takes priority.
  const real = events.filter((event) => !event.key.startsWith('woke:progress:'));
  return real.length ? real : events.slice(0, 1);
}

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** Why a try failed and what happens next, in plain words for the turn that tells the person. */
const FAILED: Record<string, string> = {
  review: 'the second reviewer found problems; the builder is fixing them',
  ci: 'the repository’s checks failed; the builder is fixing them',
  conflict:
    'the pull request has merge conflicts so GitHub’s checks won’t run; the builder is merging the base branch and resolving them',
  target: 'the check didn’t reach its target; the builder is working on it',
  no_number: 'the check printed no number; the builder is fixing it',
  no_check: 'the named check never ran; the builder is fixing it',
  stopped:
    'a check didn’t finish on GitHub’s side (cancelled, timed out or couldn’t start); the builder runs it again or fixes what stops it',
  unknown: 'GitHub didn’t have the commit; the builder is pushing it',
  base: 'the commit didn’t build on the stage before it; the builder is redoing it on top',
  order: 'the builder reported a stage out of turn; it is back on the right one',
  unfinished: 'the builder stopped without finishing; a new builder starts the stage again',
  refused: 'T3 Code didn’t start the builder; a new one starts',
  gone: 'GitHub didn’t have the commit to land; a new builder starts the stage again',
  stalled:
    'the builder had no recent progress; a new builder starts the stage again from its last pushed commit',
};

/** Why a stopped step started again by itself, by its brake. */
const RESTART_WORDS: Record<string, string> = {
  stage_tries: 'work didn’t pass review and checks after all its rounds and a fresh builder',
  tries: 'builders stopped without finishing three times',
  stalled: 'work had no recent progress twice',
};

/** Pause causes the restart words don't cover, for the pause's wake. */
const PAUSED_WORDS: Record<string, string> = {
  refused: 'builder wasn’t started by T3 Code, twice for the same reason',
};

/** Where a milestone stands, in words for the agent. */
const PHASE_WORDS: Record<MilestonePhase, string> = {
  repo: 'waiting for its turn: another project’s step works on its repository',
  building: 'the builder is building',
  fixing: 'the builder is fixing what the review or checks found',
  reviewStart: 'the second reviewer hasn’t started yet',
  review: 'the second reviewer is checking',
  checks: 'review passed, waiting on the repository’s checks',
  capped: 'waiting for tomorrow’s launch limit (it carries on by itself)',
  gate: 'Whombat is checking it before it lands',
  landing: 'landing on the main branch',
  beta: 'landed, waiting for Beta',
};

/** Where a milestone stands in plain words: its stage, the phase and the round it is in. Pure. */
export function phaseWords(
  m: Pick<ProjectMilestone, 'state' | 'stage' | 'stages' | 'handoffs' | 'fails' | 'approvedCommit'>,
  day: string | null = null,
): string {
  if (billingHeld(m))
    return 'GitHub Actions stopped for billing. Check the account or rerun the blocked jobs after fixing billing. Whombat watches for recovery. Do not start another builder or change spending limits.';
  const phase = phaseOf(m, day);
  if (!phase) return m.state;
  if (phase === 'repo' && typeof m.handoffs.waitingForProject === 'string')
    return m.handoffs.waitingForPaused
      ? `waiting for its turn: “${m.handoffs.waitingForProject}”, which is paused, holds its repository until it goes on or a day has passed`
      : `waiting for its turn: “${m.handoffs.waitingForProject}” works on its repository`;
  // Landings go one at a time per repository.
  if (landingHeld(m))
    return `passed, waiting to land: “${m.handoffs.landingHeldBy}” lands in its repository first`;
  const stage = m.stage && m.state === 'running' ? `${m.stage} stage: ` : '';
  const fixes = m.stage ? stageTriesOf(m, m.stage) : 0;
  const round =
    phase === 'fixing'
      ? ` (fix round ${fixes})`
      : phase === 'review' && fixes > 0
        ? ` (review round ${fixes + 1})`
        : '';
  return `${stage}${PHASE_WORDS[phase]}${round}`;
}

/** What a milestone keeps of its last failure, on one line. Pure. */
const fixDetailOf = (m: ProjectMilestone | undefined) =>
  typeof m?.handoffs.fixDetail === 'string' && m.handoffs.fixDetail.trim()
    ? m.handoffs.fixDetail.replace(/\s+/g, ' ').trim()
    : null;

/** What the builder said it built, as it handed on its last stage. Pure. */
const saidOf = (m: ProjectMilestone | undefined) =>
  typeof m?.handoffs.leadSaid === 'string' && m.handoffs.leadSaid.trim() ? m.handoffs.leadSaid.trim() : null;

/** The word for a step that landed: how many rounds it took, what the builder said, what is left by hand. Pure. */
function landedLine(
  project: Pick<ProjectRow, 'milestones'> & Partial<Pick<ProjectRow, 'repo'>>,
  m: ProjectMilestone,
  n: number,
): string {
  const parts = [`Step ${n} landed.`];
  const rounds = m.stages.reduce(
    (sum, st) => sum + Math.max(stageTriesOf(m, st), Number(m.handoffs[stageKey(st, 'Round')] ?? 1) - 1),
    0,
  );
  const lastFix = [...m.stages]
    .reverse()
    .map((st) => m.handoffs[stageKey(st, 'LastFix')])
    .find((v): v is string => typeof v === 'string' && !!v);
  if (rounds)
    parts.push(
      `It took ${rounds} extra round${rounds === 1 ? '' : 's'} after review or checks${lastFix ? `; the last was about ${lastFix}` : ''}.`,
    );
  const said = saidOf(m);
  if (said) parts.push(`The builder said: ${said}`);
  if (m.handoffs.sensitiveLanded === true)
    parts.push(
      'It changed files on the sensitive list; its reviewer checked them closely: say so in a few words.',
    );
  if (m.byHand) parts.push(`Left for the person by hand: ${m.byHand}`);
  const active = project.milestones.flatMap((step, i) => (AT_WORK.includes(step.state) ? [i + 1] : []));
  // What can start now: at most the room left beside the steps at work, each able to work beside the others.
  const starting: ProjectMilestone[] = [];
  for (const x of readyMilestones(project))
    if (active.length + starting.length < MAX_AT_WORK && starting.every((y) => mayWorkBeside(project, x, y)))
      starting.push(x);
  const ready = starting.map((x) => project.milestones.indexOf(x) + 1);
  if (active.length)
    parts.push(`Work continues on step${active.length > 1 ? 's' : ''} ${active.join(' and ')}.`);
  if (ready.length)
    parts.push(
      ready.length > 1
        ? `Steps ${ready.join(' and ')} start next, at the same time.`
        : `Step ${ready[0]} starts next${active.length ? ', beside it' : ''}.`,
    );
  else if (!active.length) {
    const next = project.milestones.findIndex((x) => x.state === 'queued');
    parts.push(next >= 0 ? `Step ${next + 1} starts next.` : 'That was the last step.');
  }
  return parts.join(' ');
}

/** The word for a project that finished: what is left by hand, step by step. Pure. */
function finishedLine(project: Pick<ProjectRow, 'milestones'>): string {
  const byHand = project.milestones.flatMap((m, i) => (m.byHand ? [`step ${i + 1}: ${m.byHand}`] : []));
  const said = saidOf(lastFinished(project.milestones));
  return [
    'Every step is done: the project finished.',
    byHand.length
      ? `Left for the person by hand: ${byHand.join('; ')}.`
      : 'Nothing is left for the person by hand.',
    ...(said ? [`The last builder said: ${said}`] : []),
  ].join(' ');
}

/**
 * A check-in's word: what happened to each step since the last word in the thread (`since`), and where each step at
 * work is now. It is told only when the person would want to know; else the agent stays silent. Pure.
 */
function checkInLine(
  project: Pick<ProjectRow, 'milestones'> & { day?: ProjectRow['day'] },
  since: string,
): string {
  const steps = project.milestones.map((x, i) => ({ x, n: i + 1 }));
  const news = steps.flatMap(({ x, n }) => newsWords(x, since).map((w) => `- Step ${n}: ${w}.`));
  const now = steps
    .filter(({ x }) => AT_WORK.includes(x.state))
    .map(({ x, n }) => `- Step ${n}: ${phaseWords(x, project.day?.day ?? null)}.`);
  return [
    'Check-in. Since your last word in this thread:',
    ...(news.length ? news : ['- nothing the person would notice.']),
    ...(now.length ? ['Where the work is now:', ...now] : []),
    'Tell the person in one or two plain sentences what this means for them, only when it is worth a message (a stage done, a problem found and being fixed, what the builder built and what they can try). When it isn’t, post nothing.',
  ].join('\n');
}

/** The line a wake turn reads for its event. Pure. */
export function wakeLine(
  project: Pick<ProjectRow, 'milestones'> & {
    day?: ProjectRow['day'];
    repo?: ProjectRow['repo'];
    state?: ProjectRow['state'];
  },
  stepId: string,
  key: string,
): string {
  const n = stepNumber(project, stepId);
  const m = project.milestones.find((x) => x.stepId === stepId);
  if (key === 'woke:beta')
    return m?.state === 'landed'
      ? `Step ${n} landed over an hour ago but this box still has no Beta build with it. Check the release and update status now. Use the repository’s normal Beta recovery only within the approved scope. Never publish to production. Report any remaining blocker plainly.`
      : `Step ${n} has reached this box.`;
  if (key === 'woke:finished') return cut(finishedLine(project), EVENT_SHOWN);
  if (key === 'woke:order') return cut(orderLine(project), ORDER_SHOWN);
  if (key === 'woke:landed') return m ? cut(landedLine(project, m, n), EVENT_SHOWN) : `Step ${n} landed.`;
  if (key.startsWith('woke:council:')) {
    const entry = m?.councils[Number(key.split(':')[2])];
    return entry && !entry.councilId
      ? `Step ${n} passed its checks. Start council “${entry.title}” now with council_start${entry.required || entry.hold || entry.reviewCommit ? ' as a review of the final commit' : ''}. The council card is the update.`
      : `Step ${n} already started its council.`;
  }
  if (key.startsWith('woke:stage:')) {
    const said = saidOf(m);
    const head = `Step ${n}: its ${key.slice('woke:stage:'.length)} stage passed its review and checks.`;
    return cut(said ? `${head} The builder said: ${said}` : head, EVENT_SHOWN);
  }
  const why = typeof m?.handoffs.fixWhy === 'string' ? m.handoffs.fixWhy : null;
  const detail = fixDetailOf(m);
  if (key.startsWith('woke:hard:')) {
    const stage = key.split(':')[2] as ProjectStage;
    const tries = m ? Math.max(1, hardTriesOf(m, stage)) : 1;
    const head = `Step ${n}’s ${stage} stage: ${(why && FAILED[why]) ?? 'the builder stopped'} (hard try ${tries} of ${MAX_TRIES}).`;
    return cut(detail ? `${head} What it said: ${detail}` : head, 1000);
  }
  if (key.startsWith('woke:handover:')) {
    const stage = key.split(':')[2] as ProjectStage;
    const rounds = m ? stageTriesOf(m, stage) : MAX_FIX_TRIES;
    const head = `Step ${n}’s ${stage} stage didn’t pass after ${rounds} rounds of review and checks; a fresh builder takes over from the last pushed commit.`;
    return cut(detail ? `${head} What the last round found: ${detail}` : head, 1000);
  }
  // A wake from before review rounds went quiet.
  if (key.startsWith('woke:failed:')) {
    const head = `Step ${n}: a try failed: ${(why && FAILED[why]) ?? 'it is being fixed'}.`;
    return cut(detail ? `${head} What failed: ${detail}` : head, 1000);
  }
  if (key.startsWith('woke:restart:')) {
    const times = m ? restartsOf(m) : 1;
    const cause = RESTART_WORDS[String(m?.handoffs.restartWhy)] ?? RESTART_WORDS.tries;
    const head = `Step ${n}’s ${cause}, so Whombat started the step again by itself with a fresh builder from its last pushed commit (restart ${times} of ${MAX_RESTARTS}); the person isn’t asked. If the findings show the builder needs a direction, log it now with project_decide so the new builder reads it. Tell the person in one or two calm sentences what went wrong and that it carries on by itself.`;
    return cut(detail ? `${head} What the last round found: ${detail}` : head, EVENT_SHOWN);
  }
  if (key.startsWith(PAUSED_WAKE)) {
    // The person let it go on before this turn came: there is nothing to explain any more.
    if (project.state !== undefined && project.state !== 'paused')
      return `Step ${n} paused earlier, and the person has let the project go on since: say nothing about the pause.`;
    const pausedFor = key.slice(PAUSED_WAKE.length).split(':')[0] ?? '';
    const cause = RESTART_WORDS[pausedFor] ?? PAUSED_WORDS[pausedFor] ?? 'work stopped';
    const head = `The project paused at step ${n}: its ${cause}, and Whombat restarts it no more by itself. Find out what stopped it (the step’s last try below, t3_thread_read on its threads). Tell the person in one to three plain sentences what went wrong and what you recommend, ending with a REPLIES: line whose first reply takes your recommendation. When a change to the step would fix it, redraft it with project_roadmap now and recommend carrying on with it; when it only needs another go, recommend that. Their yes lets it go on.`;
    return cut(detail ? `${head} Its last try: ${why ? `${why}: ` : ''}${detail}` : head, EVENT_SHOWN);
  }
  if (key.startsWith('woke:landing:')) {
    const head = `Step ${n} passed but couldn’t land yet (${key.slice('woke:landing:'.length)} of ${MAX_TRIES}); the builder is fixing what blocked the landing, and the work that passed stays.`;
    return cut(detail ? `${head} What the builder said: ${detail}` : head, 1000);
  }
  if (key.startsWith('woke:progress:'))
    return cut(checkInLine(project, key.slice('woke:progress:'.length)), 1500);
  if (key.startsWith('woke:stall:')) return `Step ${n} has had no recent progress.`;
  return `Step ${n} moved on.`;
}

/** The event a project's wake turn was started for, from the keys its milestones keep. Pure. */
export function eventOfWake(
  project: Pick<ProjectRow, 'milestones'> & {
    day?: ProjectRow['day'];
    repo?: ProjectRow['repo'];
    state?: ProjectRow['state'];
  },
  dispatchId: string,
): string | null {
  for (const m of project.milestones)
    for (const [key, value] of Object.entries(m.handoffs))
      if (key.startsWith('woke:') && value === dispatchId) return wakeLine(project, m.stepId, key);
  return null;
}

/** When something was last posted in a project's thread by anyone but its person: Whombat's lines and the agent's words. */
async function lastSaid(services: Services, project: ProjectRow): Promise<string | null> {
  const [row] = await services.db
    .select({ at: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, project.conversationId),
        project.threadRootId
          ? eq(messages.threadRootId, project.threadRootId)
          : isNull(messages.threadRootId),
        ne(messages.authorId, project.personId),
        isNull(messages.deletedAt),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  return row?.at.toISOString() ?? null;
}

/**
 * Whether a council wake has to wait: a council is at work in the thread (one of the project's, or any other), or
 * another council's wake went out and its turn hasn't finished, so that council may still start. Two steps at work can
 * both be ready for their council; the second goes once the first one's council is done.
 */
async function councilWaits(
  services: Services,
  project: ProjectRow,
  stepId: string,
  key: string,
): Promise<boolean> {
  const here = await councilOfThread(
    services.db,
    project.burrowId,
    project.conversationId,
    project.threadRootId,
  );
  if (here?.state === 'active') return true;
  const ids = project.milestones.flatMap((x) =>
    x.councils.flatMap((c) => (c.councilId ? [c.councilId] : [])),
  );
  if ((await councilStatusRows(services.db, ids)).some((r) => r.state === 'active')) return true;
  const sent = project.milestones.flatMap((x) =>
    Object.entries(x.handoffs).flatMap(([k, v]) => {
      if (typeof v !== 'string' || (x.stepId === stepId && k === key)) return [];
      // A stage's wake may start its step's advisory council while its turn runs.
      if (k.startsWith('woke:stage:'))
        return AT_WORK.includes(x.state) && x.councils.some((c) => !c.councilId && !c.required && !c.hold)
          ? [v]
          : [];
      if (!k.startsWith('woke:council:')) return [];
      const [, , index, round] = k.split(':');
      // A wake counts only for the sitting its council is at now (earlier sittings are over), and only while its
      // turn runs.
      const entry = x.councils[Number(index)];
      return entry && !entry.councilId && Number(round) === (entry.round ?? 0) ? [v] : [];
    }),
  );
  if (!sent.length) return false;
  const turns = await services.db
    .select({ state: dispatches.state })
    .from(dispatches)
    .where(inArray(dispatches.id, sent));
  return turns.some((t) => !['done', 'failed', 'cancelled'].includes(t.state));
}

/** Each pass: wakes the agent once for each new event of a running project. */
export async function wakeFor(services: Services, project: ProjectRow): Promise<void> {
  const now = services.clock();
  let events = wakeEvents(project, now);
  // The record says a check-in is due: a word posted in the thread since (an answer to the person) puts it off.
  if (events.some((e) => e.key.startsWith('woke:progress:')))
    events = wakeEvents(project, now, await lastSaid(services, project));
  let councilWoken = false;
  // Steps whose council starts now or waits its turn: neither is a stall.
  const waiting = new Set<string>();
  for (const e of events) {
    if (e.key === 'woke:beta' && (await buildFacts(services).channel()) !== 'development') continue;
    if (e.key.startsWith('woke:stall:') && waiting.has(e.stepId)) continue;
    // Only one council can run in a thread, whichever step it is for. Keep the next wake unspent until its
    // predecessor has finished, and wake for one council a pass.
    const m = project.milestones.find((x) => x.stepId === e.stepId);
    if (startsCouncil(m, e.key)) {
      waiting.add(e.stepId);
      if (councilWoken || (await councilWaits(services, project, e.stepId, e.key))) continue;
      councilWoken = true;
    }
    const res = await services.pipeline.commit(
      wakeProject,
      { projectId: project.id, stepId: e.stepId, key: e.key },
      projectCommit(project),
    );
    // Over the day's wakes: the rest wait for tomorrow.
    if (res.status === 'ok' && res.result.status === 'capped') return;
  }
}
