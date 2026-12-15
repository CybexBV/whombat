/**
 * A project's live card at the end of its thread (docs/decisions/projects.md): while it runs or is paused, the step at
 * work (and any other step at work beside it), the plan card's word for where it stands, what its builder or reviewer
 * does now, since when it waits, and the T3 Code thread at work. Its one button is the person's Pause or Carry on
 * (`controls.ts`); the project's threads in T3 Code stay Whombat's to drive. Listed beside the conversation's hand-overs
 * (`conversations.handoffs`), and sent again by the project pass whenever what it shows changed (`publishProjectCards`).
 */
import {
  type HandoffPlanStep,
  PROJECT_BESIDE_MAX,
  PROJECT_WORKS_MAX,
  type ProjectControl,
  type ProjectWork,
  type ProjectWorkBeside,
  type ProjectWorkCheck,
  type ProjectWorkHelper,
  type ProjectWorkThread,
  projectsOn,
} from '@whombat/core';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { threadUrl } from '../council/run';
import type { Db, Tx } from '../db/client';
import {
  burrows,
  catalogConnections,
  type ProjectLaunchKind,
  type ProjectLaunchRow,
  type ProjectMilestone,
  type ProjectRow,
  plans,
  projectLaunches,
  projects,
} from '../db/schema/index';
import type { StoredStep } from '../domain/plans';
import { isEnglish, type ServerMessageKey, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import type { Services } from '../services';
import { programOf } from '../t3code/handoff';
import { publishHandoffs } from '../t3code/handoffs';
import { webUrl } from '../things/kinds/business/common';
import { rec, str } from '../things/words';
import { checksOf, workOf } from './live';
import {
  AT_WORK,
  billingHeld,
  FAILED_STEP_PAUSES,
  LANDED,
  landingCommit,
  landingWaitsOnChecks,
  type MilestonePhase,
  milestoneOf,
  openProjects,
  phaseOf,
  stageKey,
} from './record';
import { stepsFromRecord } from './roadmap';
import { stageWord, stepNumber } from './tell';

/** The parts of a project its card is made of. */
export type CardProject = Pick<
  ProjectRow,
  | 'id'
  | 'createdAt'
  | 'burrowId'
  | 'conversationId'
  | 'threadRootId'
  | 'agentId'
  | 'title'
  | 'state'
  | 'pausedWhy'
  | 'pausedFrom'
  | 'pausedAt'
  | 'updatedAt'
  | 'milestones'
  | 'ask'
  | 'planId'
>;

/** A launch as its card reads it: its call's title and AI only (the call itself carries the whole brief). */
export type CardLaunch = Pick<
  ProjectLaunchRow,
  'projectId' | 'milestoneId' | 'kind' | 'state' | 'threadId' | 'sentAt' | 'answeredAt' | 'connectionId'
> & { title: string | null; modelSelection: unknown };

/** Why a project is paused, in a few words for its card; a reason not listed here shows the label alone. */
const WAITING: Record<string, ServerMessageKey> = {
  person: 'project.card.waiting.person',
  signin: 'project.card.waiting.signin',
  launch_lost: 'project.card.waiting.launchLost',
  tries: 'project.card.waiting.tries',
  refused: 'project.card.waiting.refused',
  stage_tries: 'project.card.waiting.stageTries',
  landed_differs: 'project.card.waiting.landedDiffers',
  landed_early: 'project.card.waiting.landedEarly',
  model: 'project.card.waiting.model',
  stalled: 'project.card.waiting.stalled',
  missing_check: 'project.card.waiting.missingCheck',
};

/** States of a launch whose thread is at work for the project now. */
const LIVE_LAUNCH: readonly string[] = ['sent', 'started'];

/** Pauses Whombat lifts by itself at its next pass: they don't wait for the person. */
const LIFTS_ITSELF: readonly string[] = ['missing_check'];

/**
 * Whombat's own note of the checks a step waits for (the project pass writes it in English where the builder's activity
 * goes): every one starts “Waiting for” or “Waiting to”.
 */
const CHECK_NOTE = /^Waiting (for|to) /;

/** The forms of that note that name checks, with the card's own words for each. */
const CHECK_NOTE_WORDS: readonly [RegExp, ServerMessageKey][] = [
  [/^Waiting for checks still running: (.+)$/, 'project.card.checks.running'],
  [/^Waiting for the checks GitHub stopped to run again: (.+)$/, 'project.card.checks.again'],
];

/**
 * Whombat's note of the checks a step waits for in the Whombat's language: as written on an English one, else in its
 * words, with the checks' names where the note names them. Pure.
 */
export function checkNoteIn(note: string, locale: string | null): string {
  if (isEnglish(locale)) return note;
  const parts = note.split('; ').map((part) => {
    for (const [form, key] of CHECK_NOTE_WORDS) {
      const names = form.exec(part)?.[1];
      if (names) return tServer(locale, key, { names });
    }
    return tServer(locale, 'project.card.checks.other');
  });
  return [...new Set(parts)].join('; ');
}

/** How long a card waits for T3 Code's page of its thread before it says T3 Code's address instead. */
const URL_WAIT_MS = 1500;

/** Whether a project shows a card: it runs, or it was paused once its roadmap was under way. Pure. */
export function showsCard(project: Pick<ProjectRow, 'state' | 'pausedFrom'>): boolean {
  if (project.state === 'running') return true;
  return project.state === 'paused' && project.pausedFrom !== 'interview' && project.pausedFrom !== 'roadmap';
}

/**
 * The projects of one conversation whose cards show, at most `PROJECT_WORKS_MAX`: the running ones before the paused
 * ones, each the newest first, so an old paused project never pushes a running one out. Pure.
 */
export function shownProjects<P extends Pick<ProjectRow, 'id' | 'state' | 'pausedFrom' | 'createdAt'>>(
  rows: readonly P[],
): P[] {
  const rank = (p: P) => (p.state === 'running' ? 0 : 1);
  return rows
    .filter(showsCard)
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        b.createdAt.getTime() - a.createdAt.getTime() ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )
    .slice(0, PROJECT_WORKS_MAX);
}

/**
 * The step the card is about: the one at work, else the one waiting for the person's yes, one waiting for its
 * repository, the one the project stopped at, or the newest landed one waiting for Beta. A step that waits or failed
 * comes before one that landed earlier: it is the one that moves next, and the one a pause's words are about. Pure.
 */
export function cardMilestone(
  project: Pick<ProjectRow, 'milestones' | 'ask'> & Partial<Pick<ProjectRow, 'state'>>,
): ProjectMilestone | null {
  const ms = project.milestones;
  return (
    ms.find((m) => m.handoffs.pausedHere && project.state === 'paused') ??
    ms.find((m) => AT_WORK.includes(m.state) && typeof m.handoffs.waitingForProject !== 'string') ??
    ms.find((m) => AT_WORK.includes(m.state)) ??
    (project.ask ? milestoneOf(project, project.ask.stepId) : null) ??
    ms.find((m) => m.state === 'queued' && typeof m.handoffs.waitingForProject === 'string') ??
    ms.find((m) => m.state === 'failed' || m.state === 'stopped') ??
    ms.findLast((m) => m.state === 'landed') ??
    null
  );
}

/**
 * Who works on a step in each phase: the builder while it builds, fixes or lands, the reviewer while it reviews. In the
 * other phases nobody does (the checks, the gate, its repository, today's limit, Beta), though the builder's launch
 * stays open once it handed its commit on.
 */
const WORKS_IN: Partial<Record<MilestonePhase, ProjectLaunchKind>> = {
  building: 'lead',
  fixing: 'lead',
  landing: 'lead',
  review: 'review',
};

/**
 * Whether a builder or reviewer works on the step now: the project runs, the step is in a phase someone works in, and
 * the card's thread is that one's launch, still at work on the step. Pure.
 */
export function cardLive(
  project: Pick<ProjectRow, 'state'>,
  m: ProjectMilestone | null,
  launch: Pick<CardLaunch, 'milestoneId' | 'state' | 'kind'> | null,
): boolean {
  if (project.state !== 'running' || !m || !AT_WORK.includes(m.state)) return false;
  const phase = phaseOf(m);
  const worker = phase ? WORKS_IN[phase] : undefined;
  return (
    !!worker &&
    !!launch &&
    launch.kind === worker &&
    launch.milestoneId === m.stepId &&
    LIVE_LAUNCH.includes(launch.state)
  );
}

/**
 * The launch whose thread the card names: the newest at work on the step (a reviewer starts after its builder), else
 * the step's builder, else its newest. Only one T3 Code gave a thread to. Pure.
 */
export function cardLaunch<L extends CardLaunch>(launches: readonly L[], stepId: string): L | null {
  const mine = launches
    .filter((l) => l.milestoneId === stepId && l.threadId)
    .sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  return (
    mine.find((l) => LIVE_LAUNCH.includes(l.state)) ?? mine.find((l) => l.kind === 'lead') ?? mine[0] ?? null
  );
}

/** The thread part of a card; its page (`url`) only the box's T3 Code connection knows. Pure. */
export function cardThread(launch: CardLaunch, url: string | null = null): ProjectWorkThread {
  const selection = rec(launch.modelSelection);
  const instance = str(selection.instanceId);
  return {
    kind: launch.kind,
    title: (launch.title?.trim() || 'A T3 Code thread').slice(0, 160),
    url,
    // The AI the launch asked for; none: T3 Code chose.
    program: instance
      ? programOf({ thread: { providerInstanceId: instance, model: str(selection.model) } })
      : null,
    since: (launch.answeredAt ?? launch.sentAt).toISOString(),
  };
}

const isoOf = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/**
 * Since when a step waits in its phase, for the card's “Waiting for checks · 12m”: its checks from when its commit was
 * handed on (they start with the review), and the gate, the landing's checks and Beta from when it got there; null in
 * the phases someone works in, and when the record didn't keep it. Pure.
 */
export function phaseSince(
  m: Pick<ProjectMilestone, 'state' | 'stage' | 'handoffs' | 'approvedCommit' | 'landedAt'>,
  phase: MilestonePhase | null,
): string | null {
  if (phase === 'checks') {
    if (landingWaitsOnChecks(m)) return isoOf(m.handoffs[m.state === 'gate' ? 'gateAt' : 'landingAt']);
    return m.stage ? isoOf(m.handoffs[stageKey(m.stage, 'At')]) : null;
  }
  if (phase === 'gate') return isoOf(m.handoffs.gateAt);
  if (phase === 'beta') return isoOf(m.landedAt);
  return null;
}

/**
 * The card's button for the person the project is for: Pause while it runs, Try again while a step that kept failing
 * or stalling stopped it (its go-on starts a fresh builder from the last pushed commit), else Carry on. Pure.
 */
export function cardControl(project: Pick<ProjectRow, 'state' | 'pausedWhy'>): ProjectControl | null {
  if (project.state === 'running') return 'pause';
  if (project.state !== 'paused') return null;
  return project.pausedWhy && FAILED_STEP_PAUSES.has(project.pausedWhy) ? 'tryAgain' : 'carryOn';
}

/**
 * A project's card, or null when it shows none (it hasn't started, or it ended). `steps`: the plan's steps (their
 * titles); `launch`: the one `cardLaunch` picked; `locale`: the Whombat's. Pure.
 */
export function projectWorkOf(
  project: CardProject,
  steps: readonly StoredStep[],
  launch: CardLaunch | null,
  locale: string | null,
  url: string | null = null,
  now: CardNow = NOTHING_NOW,
): ProjectWork | null {
  if (!showsCard(project)) return null;
  const paused = project.state === 'paused';
  const m = cardMilestone(project);
  const planStep = m
    ? (steps.find((s) => s.id === m.stepId) ??
      ({ id: m.stepId, title: '', state: 'queued', stateLabel: null, note: null } as unknown as StoredStep))
    : null;
  // The plan card's own words for the step, so the two never disagree.
  const shown = m && planStep ? stepsFromRecord(project, [planStep], locale)[0] : undefined;
  const why = paused ? WAITING[project.pausedWhy ?? 'person'] : undefined;
  const waiting = why ? tServer(locale, why) : (shown?.note ?? null);
  const live = cardLive(project, m, launch);
  // What the builder last did is news only while it works: not while the step waits for its turn or the limit. While
  // the checks run, Whombat's own note of the check it waits for shows instead, so the person sees what holds the step.
  const said = m && typeof m.handoffs.activity === 'string' ? m.handoffs.activity : null;
  const shownActivity = live
    ? said
    : said && project.state === 'running' && m && phaseOf(m) === 'checks' && CHECK_NOTE.test(said)
      ? checkNoteIn(said, locale)
      : null;
  const activity = shownActivity ? shownActivity.replace(/\s+/g, ' ').trim().slice(0, 200) || null : null;
  const phase = project.state === 'running' && m ? phaseOf(m) : null;
  const phaseAt = m ? phaseSince(m, phase) : null;
  const next = nextMilestone(project, m);
  const nextTitle = next ? steps.find((s) => s.id === next.stepId)?.title.trim() : undefined;
  const label = shown?.stateLabel ? shown.stateLabel.slice(0, 160) : null;
  // The label starts with the step's kind of work while it runs (“Optimisation · Building”): the apps name the kind
  // elsewhere, so the status is what follows it.
  const kind = m?.stage ? `${stageWord(locale, m.stage)} · ` : null;
  const status = label && kind && label.startsWith(kind) ? label.slice(kind.length) || label : label;
  return {
    id: project.id,
    conversationId: project.conversationId,
    rootId: project.threadRootId,
    agentId: project.agentId,
    title: project.title.trim().slice(0, 160) || 'A project',
    state: paused ? 'paused' : 'running',
    needsYou:
      (paused &&
        !!project.pausedWhy &&
        project.pausedWhy !== 'person' &&
        !LIFTS_ITSELF.includes(project.pausedWhy)) ||
      !!project.ask ||
      (!paused &&
        ((!!m && billingHeld(m)) ||
          project.milestones.some((x) => AT_WORK.includes(x.state) && billingHeld(x)))),
    live,
    steps: project.milestones.length,
    done: project.milestones.filter((x) => LANDED.includes(x.state)).length,
    step: m
      ? {
          n: stepNumber(project, m.stepId),
          title: (planStep?.title.trim() || project.title.trim() || m.stepId).slice(0, 200),
        }
      : null,
    label,
    waiting: waiting ? waiting.slice(0, 300) : null,
    activity,
    activityAt: activity && m ? isoOf(m.handoffs.eventAt) : null,
    thread: launch ? cardThread(launch, url) : null,
    phase,
    // The worker's own list only while it works; the checks only while the step waits for them.
    tasks: live ? now.tasks : [],
    helpers: live ? now.helpers : [],
    checks: phase === 'checks' ? now.checks : [],
    next: next && nextTitle ? { n: stepNumber(project, next.stepId), title: nextTitle.slice(0, 200) } : null,
    planId: project.planId ?? null,
    // A pause from before its time was kept counts from the project's last change.
    pausedAt: paused ? (project.pausedAt ?? project.updatedAt).toISOString() : null,
    phaseAt,
    control: cardControl(project),
    beside: besideSteps(project, m, steps, locale),
    status,
  };
}

/**
 * The project's other steps at work beside the card's (two steps may work side by side), with the plan card's words for
 * each; none while it is paused, as nothing of it works then. Pure.
 */
export function besideSteps(
  project: CardProject,
  m: ProjectMilestone | null,
  steps: readonly StoredStep[],
  locale: string | null,
): ProjectWorkBeside[] {
  if (project.state !== 'running' || !m) return [];
  return project.milestones
    .filter((x) => x.stepId !== m.stepId && AT_WORK.includes(x.state))
    .slice(0, PROJECT_BESIDE_MAX)
    .map((x) => {
      const planStep =
        steps.find((s) => s.id === x.stepId) ??
        ({ id: x.stepId, title: '', state: 'queued', stateLabel: null, note: null } as unknown as StoredStep);
      const shown = stepsFromRecord(project, [planStep], locale)[0];
      const phase = phaseOf(x);
      return {
        n: stepNumber(project, x.stepId),
        title: (planStep.title.trim() || x.stepId).slice(0, 200),
        label: shown?.stateLabel ? shown.stateLabel.slice(0, 160) : null,
        phase,
        phaseAt: phaseSince(x, phase),
      };
    });
}

/** What is being done on the card's step now, from the project pass's last reads (`live.ts`). */
export interface CardNow {
  tasks: HandoffPlanStep[];
  helpers: ProjectWorkHelper[];
  checks: ProjectWorkCheck[];
}

const NOTHING_NOW: CardNow = { tasks: [], helpers: [], checks: [] };

/** The step after the card's that hasn't started yet: the next one in the plan's order, else none. Pure. */
export function nextMilestone(
  project: Pick<ProjectRow, 'milestones'>,
  m: ProjectMilestone | null,
): ProjectMilestone | null {
  const from = m ? project.milestones.findIndex((x) => x.stepId === m.stepId) + 1 : 0;
  return project.milestones.slice(from).find((x) => x.state === 'queued') ?? null;
}

/** The commit whose checks the step waits for: the one it lands, while that read waits, else its stage's. Pure. */
function checkedCommit(m: ProjectMilestone): string | null {
  if (landingWaitsOnChecks(m)) return landingCommit(m);
  const stage = m.stage ?? m.stages[0];
  const commit = stage ? m.handoffs[stageKey(stage, 'Commit')] : null;
  return typeof commit === 'string' ? commit : null;
}

/** What the project pass last read of the step's work: its worker's tasks and helpers, and its checks. */
function nowOf(project: CardProject, m: ProjectMilestone | null, launch: CardLaunch | null): CardNow {
  const work = launch?.threadId ? workOf(launch.connectionId, launch.threadId) : null;
  return {
    tasks: work?.tasks ?? [],
    helpers: work?.helpers ?? [],
    checks: m ? checksOf(project.id, m.stepId, checkedCommit(m)) : [],
  };
}

/* Reading the cards ----------------------------------------------------------------------------------------------- */

interface Card {
  project: CardProject;
  work: ProjectWork;
  launch: CardLaunch | null;
}

/** The cards of these projects, without their threads' pages: their plans' steps and their launches read at once. */
async function cardsOf(db: Db | Tx, rows: readonly CardProject[], locale: string): Promise<Card[]> {
  const shown = rows.filter(showsCard);
  if (!shown.length) return [];
  const planIds = shown.flatMap((p) => (p.planId ? [p.planId] : []));
  const planRows = planIds.length
    ? await db.select({ id: plans.id, steps: plans.steps }).from(plans).where(inArray(plans.id, planIds))
    : [];
  const stepIds = shown.flatMap((p) => {
    const m = cardMilestone(p);
    return m ? [m.stepId] : [];
  });
  const launches: CardLaunch[] = stepIds.length
    ? await db
        .select({
          projectId: projectLaunches.projectId,
          milestoneId: projectLaunches.milestoneId,
          kind: projectLaunches.kind,
          state: projectLaunches.state,
          threadId: projectLaunches.threadId,
          sentAt: projectLaunches.sentAt,
          answeredAt: projectLaunches.answeredAt,
          connectionId: projectLaunches.connectionId,
          // Only what the card names: the call itself carries the whole brief.
          title: sql<string | null>`${projectLaunches.call}->>'title'`,
          modelSelection: sql<unknown>`${projectLaunches.call}->'modelSelection'`,
        })
        .from(projectLaunches)
        .where(
          and(
            inArray(
              projectLaunches.projectId,
              shown.map((p) => p.id),
            ),
            inArray(projectLaunches.milestoneId, stepIds),
            isNotNull(projectLaunches.threadId),
          ),
        )
        .orderBy(desc(projectLaunches.sentAt))
    : [];
  return shown.flatMap((project) => {
    const m = cardMilestone(project);
    const launch = m
      ? cardLaunch(
          launches.filter((l) => l.projectId === project.id),
          m.stepId,
        )
      : null;
    const steps = planRows.find((r) => r.id === project.planId)?.steps ?? [];
    const work = projectWorkOf(project, steps, launch, locale, null, nowOf(project, m, launch));
    return work ? [{ project, work, launch }] : [];
  });
}

/** T3 Code's page of a card's thread, not waited for long: a cold read says T3 Code's address and warms the next. */
async function pageOf(
  services: Services,
  launch: CardLaunch,
  known?: { id: string; baseUrl: string } | null,
): Promise<string | null> {
  if (!launch.threadId) return null;
  const connection =
    known && known.id === launch.connectionId
      ? (known as typeof catalogConnections.$inferSelect)
      : (
          await services.db
            .select()
            .from(catalogConnections)
            .where(eq(catalogConnections.id, launch.connectionId))
        )[0];
  if (!connection) return null;
  const fallback = webUrl(connection.baseUrl);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string | null>((resolve) => {
    timer = setTimeout(() => resolve(fallback), URL_WAIT_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([threadUrl(services, connection, launch.threadId).catch(() => fallback), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The projects at work from a conversation, each one's card, in `shownProjects`' order: only on a Whombat with projects
 * switched on (off, nothing of a project runs).
 */
export async function conversationProjects(
  services: Services,
  burrowId: string,
  conversationId: string,
): Promise<ProjectWork[]> {
  const [burrow] = await services.db
    .select({ software: burrows.software })
    .from(burrows)
    .where(eq(burrows.id, burrowId));
  if (!projectsOn(burrow)) return [];
  const rows = await services.db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, burrowId),
        eq(projects.conversationId, conversationId),
        isNull(projects.endedAt),
        inArray(projects.state, ['running', 'paused']),
      ),
    );
  const cards = await cardsOf(services.db, shownProjects(rows), await burrowLocale(services, burrowId));
  const out: ProjectWork[] = [];
  for (const card of cards) {
    const url = card.launch ? await pageOf(services, card.launch) : null;
    out.push(card.work.thread ? { ...card.work, thread: { ...card.work.thread, url } } : card.work);
  }
  return out;
}

/* Sending them again --------------------------------------------------------------------------------------------- */

interface SentCard {
  burrowId: string;
  conversationId: string;
  key: string;
}

/** What each project's card said when its conversation was last sent, per server (a restart sends each once more). */
const sentCards = new WeakMap<Services, Map<string, SentCard>>();

/**
 * Sends the hand-overs again of each conversation whose project card changed since the last pass (its step, phase,
 * activity, pause or thread) or whose project no longer shows one (it ended, or software development was switched off), so the
 * card at the thread's end follows the work without a reload. A conversation whose cards couldn't be sent counts as
 * not sent: the next pass tries again. `on`: the burrows with software development switched on.
 */
export async function publishProjectCards(services: Services, on: ReadonlySet<string>): Promise<void> {
  const before = sentCards.get(services) ?? new Map<string, SentCard>();
  if (!on.size && !before.size) return;
  const rows = on.size ? (await openProjects(services.db)).filter((p) => on.has(p.burrowId)) : [];
  const cards = rows.length ? await cardsOf(services.db, rows, await burrowLocale(services)) : [];
  const now = new Map<string, SentCard>();
  const due = new Map<string, string>();
  for (const { project, work } of cards) {
    const sent = {
      burrowId: project.burrowId,
      conversationId: project.conversationId,
      key: JSON.stringify(work),
    };
    now.set(project.id, sent);
    if (before.get(project.id)?.key !== sent.key) due.set(sent.conversationId, sent.burrowId);
  }
  for (const [id, sent] of before) if (!now.has(id)) due.set(sent.conversationId, sent.burrowId);
  sentCards.set(services, now);
  for (const [conversationId, burrowId] of due) {
    if (await publishHandoffs(services, burrowId, conversationId)) continue;
    // Not sent: no card of it matches what the apps were told, and one that ended stays to be taken away.
    for (const [id, sent] of before)
      if (sent.conversationId === conversationId && !now.has(id)) now.set(id, { ...sent, key: '' });
    for (const [id, sent] of now)
      if (sent.conversationId === conversationId) now.set(id, { ...sent, key: '' });
  }
}

/* The Projects place --------------------------------------------------------------------------------------------- */

/** A project at work on a T3 Code project, as the Projects place shows it under the code project it builds. */
export interface T3ProjectCard {
  work: ProjectWork;
  conversationId: string;
  rootId: string | null;
  /** The T3 Code projects it works on: its own and its steps'. */
  t3ProjectIds: string[];
  /** The T3 Code thread at work on its step (or the last one), when it has one. */
  threadId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The projects at work on these T3 Code projects of a connection (the project's own, or one of its steps'), each one's
 * card, running ones first. `pages`: with each card's T3 Code page (one project's page), else without it (All
 * projects reads every project at once). Only on a Whombat with projects switched on.
 */
export async function t3ProjectCards(
  services: Services,
  burrowId: string,
  connectionId: string,
  t3ProjectIds: readonly string[],
  opts: { pages: boolean; connection?: typeof catalogConnections.$inferSelect | null },
): Promise<T3ProjectCard[]> {
  if (!t3ProjectIds.length) return [];
  const [burrow] = await services.db
    .select({ software: burrows.software })
    .from(burrows)
    .where(eq(burrows.id, burrowId));
  if (!projectsOn(burrow)) return [];
  const ids = sql.join(
    t3ProjectIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = await services.db
    .select()
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, burrowId),
        isNull(projects.endedAt),
        inArray(projects.state, ['running', 'paused']),
        sql`(${projects.connectionId} = ${connectionId} or ${projects.connectionId} is null)`,
        sql`(${projects.t3ProjectId} in (${ids}) or exists (select 1 from jsonb_array_elements(${projects.milestones}) m
              where m->>'t3ProjectId' in (${ids})))`,
      ),
    );
  // `shownProjects` keeps a conversation's few: here every conversation's projects on these T3 Code projects count, the
  // running ones first, each the newest first.
  const rank = (p: ProjectRow) => (p.state === 'running' ? 0 : 1);
  const shown = rows
    .filter(showsCard)
    .sort((a, b) => rank(a) - rank(b) || b.createdAt.getTime() - a.createdAt.getTime());
  const cards = await cardsOf(services.db, shown, await burrowLocale(services, burrowId));
  const wanted = new Set(t3ProjectIds);
  const byId = new Map(shown.map((r) => [r.id, r]));
  const connections = new Map<string, typeof catalogConnections.$inferSelect>();
  if (opts.connection) connections.set(opts.connection.id, opts.connection);
  if (opts.pages) {
    const missing = [
      ...new Set(
        cards.map((c) => c.launch?.connectionId).filter((id): id is string => !!id && !connections.has(id)),
      ),
    ];
    if (missing.length) {
      const loaded = await services.db
        .select()
        .from(catalogConnections)
        .where(inArray(catalogConnections.id, missing));
      for (const c of loaded) connections.set(c.id, c);
    }
  }
  const urls = opts.pages
    ? await Promise.all(
        cards.map((card) =>
          card.launch ? pageOf(services, card.launch, connections.get(card.launch.connectionId)) : null,
        ),
      )
    : [];
  const out: T3ProjectCard[] = [];
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i] as Card;
    const row = byId.get(card.project.id);
    if (!row) continue;
    const on = [row.t3ProjectId, ...row.milestones.map((m) => m.t3ProjectId)].filter(
      (id): id is string => !!id && wanted.has(id),
    );
    const url = urls[i] ?? null;
    out.push({
      work:
        card.work.thread && opts.pages ? { ...card.work, thread: { ...card.work.thread, url } } : card.work,
      conversationId: row.conversationId,
      rootId: row.threadRootId,
      t3ProjectIds: [...new Set(on)],
      threadId: card.launch?.threadId ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
  return out;
}
