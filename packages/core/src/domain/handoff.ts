/**
 * Work the agent handed to another program and is waiting for (Whombat t3code.md T3-24…T3-28, app t3code-handoff.md):
 * a T3 Code thread it started, sent a message or answered from a Whombat thread, until the result came back. The thread's
 * reply row and its end show it, so a thread whose work went on elsewhere doesn't look finished.
 */
import { z } from 'zod';
import { ConversationId, MessageId, PlanId, PrincipalId } from '../ids.js';
import { Count, Timestamp } from './common.js';

/**
 * Where the handed-over work stands: `working`; `finishing` (its run ended and its after-work still runs); `asked` (it
 * asked the agent a question, which the agent answers); `needs_ok` (it waits for the person's OK in T3 Code, which
 * Whombat can't give); `checks` (its run ended waiting for a pull request's checks or reviews); `ended` (its work is over
 * and the agent hasn't said so yet).
 */
export const HANDOFF_STATES = ['working', 'finishing', 'asked', 'needs_ok', 'checks', 'ended'] as const;
export const HandoffState = z.enum(HANDOFF_STATES);
export type HandoffState = z.infer<typeof HandoffState>;

/** How ended work ended. */
export const HANDOFF_OUTCOMES = ['completed', 'failed', 'stopped'] as const;
export const HandoffOutcome = z.enum(HANDOFF_OUTCOMES);
export type HandoffOutcome = z.infer<typeof HandoffOutcome>;

/** At most this many of its latest steps are shown. */
export const HANDOFF_STEPS_MAX = 5;
/** At most this many hand-overs of one conversation are listed. */
export const HANDOFFS_MAX = 20;

/**
 * One step of the work, in plain words (“Running the tests”), with what T3 Code itself said of it (a command, a file's
 * name) for the folded details only.
 */
export const HandoffStep = z.object({
  text: z.string().min(1).max(120),
  detail: z.string().max(200).nullable(),
  done: z.boolean(),
});
export type HandoffStep = z.infer<typeof HandoffStep>;

/* The job's progress (Whombat docs/decisions/t3code.md T3-30…T3-41) --------------------------------------------------- */

/**
 * The stage track of a job, in order: reading the code, planning, editing, running the tests, a review, opening the pull
 * request, its checks, merged. Read from T3 Code's timeline and the pull request; it only moves forward.
 */
export const HANDOFF_STAGES = [
  'reading',
  'plan',
  'editing',
  'tests',
  'review',
  'pull_request',
  'checks',
  'merged',
] as const;
export const HandoffTrackStage = z.enum(HANDOFF_STAGES);
export type HandoffTrackStage = z.infer<typeof HandoffTrackStage>;

/** Where the job is on the track, or how it ended off the track (`failed`, `stopped`). */
export const HandoffStage = z.enum([...HANDOFF_STAGES, 'failed', 'stopped']);
export type HandoffStage = z.infer<typeof HandoffStage>;

/** When the job reached a stage and when it moved past it (null: it is there now, or it ended there). */
export const HandoffStageTime = z.object({
  stage: HandoffTrackStage,
  startedAt: Timestamp,
  endedAt: Timestamp.nullable(),
});
export type HandoffStageTime = z.infer<typeof HandoffStageTime>;

/** At most this many steps of T3 Code's plan are shown. */
export const HANDOFF_PLAN_MAX = 12;

/** One step of T3 Code's own plan, as its program keeps it: done, the one it is on now, or still to come. */
export const HandoffPlanStep = z.object({
  text: z.string().min(1).max(200),
  state: z.enum(['done', 'now', 'next']),
});
export type HandoffPlanStep = z.infer<typeof HandoffPlanStep>;

/** At most this many changed files are listed (the totals count them all). */
export const HANDOFF_FILES_MAX = 20;

/** What the job changed: its pull request's files, with the totals and the pull request's Files page. */
export const HandoffChanges = z.object({
  files: z
    .array(z.object({ path: z.string().min(1).max(300), additions: Count, deletions: Count }))
    .max(HANDOFF_FILES_MAX),
  fileCount: Count,
  additions: Count,
  deletions: Count,
  /** The pull request's title: the change in one line. */
  summary: z.string().max(200).nullable(),
  /** The pull request's Files page. */
  url: z.string().max(2000).nullable(),
});
export type HandoffChanges = z.infer<typeof HandoffChanges>;

/** At most this many checks are listed. */
export const HANDOFF_CHECKS_MAX = 20;
export const HANDOFF_CHECK_STATES = ['queued', 'running', 'passed', 'failed', 'skipped'] as const;
export const HandoffCheckState = z.enum(HANDOFF_CHECK_STATES);
export type HandoffCheckState = z.infer<typeof HandoffCheckState>;

export const HandoffCheck = z.object({
  name: z.string().min(1).max(200),
  state: HandoffCheckState,
  url: z.string().max(2000).nullable(),
});
export type HandoffCheck = z.infer<typeof HandoffCheck>;

/**
 * The pull request's checks on its latest commit, as GitHub says. `failing`: the first that failed; `attempts`: how many
 * fixes T3 Code pushed since a check first failed (0 before one).
 */
export const HandoffChecks = z.object({
  runs: z.array(HandoffCheck).max(HANDOFF_CHECKS_MAX),
  failing: z.string().max(200).nullable(),
  attempts: Count,
});
export type HandoffChecks = z.infer<typeof HandoffChecks>;

/**
 * A question T3 Code waits on, which the person may answer from the job (`conversations.handoffAnswer`). A permission
 * request is never one: only T3 Code itself approves it (`state` `needs_ok`).
 */
export const HandoffQuestion = z.object({
  requestId: z.string().min(1).max(2000),
  questionId: z.string().min(1).max(200),
  text: z.string().min(1).max(300),
  options: z
    .array(z.object({ label: z.string().min(1).max(200), description: z.string().max(300).nullable() }))
    .max(10),
  multiSelect: z.boolean(),
});
export type HandoffQuestion = z.infer<typeof HandoffQuestion>;

/** The job's pull request, as T3 Code links it. */
export const HandoffPullRequest = z.object({
  number: z.number().int().positive(),
  url: z.string().min(1).max(500),
  state: z.enum(['open', 'draft', 'merged', 'closed']),
});
export type HandoffPullRequest = z.infer<typeof HandoffPullRequest>;

/**
 * What the job came to, once it ended: its answer's first sentence, how its last tests went, how long it took. The whole
 * answer is the hand-over's `answer`.
 */
export const HandoffReceipt = z.object({
  summary: z.string().max(300).nullable(),
  tests: z.enum(['passed', 'failed']).nullable(),
  durationMs: Count.nullable(),
  /** A picture the job left; null when the box can't read one. */
  screenshot: z.object({ url: z.string().min(1).max(2000), alt: z.string().max(200) }).nullable(),
});
export type HandoffReceipt = z.infer<typeof HandoffReceipt>;

/** At most this many helpers (subagents and background tasks) are listed on a hand-over. */
export const HANDOFF_HELPERS_MAX = 12;
export const HANDOFF_HELPER_STATES = ['working', 'done', 'failed', 'stopped'] as const;
export const HandoffHelperState = z.enum(HANDOFF_HELPER_STATES);
export type HandoffHelperState = z.infer<typeof HandoffHelperState>;

/**
 * One helper (subagent or background command) T3 Code started for this job: what it does, which AI runs it, how far
 * it got, and its own page in T3 Code when it is a subagent thread.
 */
export const HandoffHelper = z.object({
  id: z.string().min(1).max(300),
  title: z.string().min(1).max(160),
  kind: z.enum(['subagent', 'shell']),
  provider: z.string().max(40).nullable(),
  model: z.string().max(80).nullable(),
  state: HandoffHelperState,
  /** Its latest plain-English step or short summary. */
  step: z.string().max(160).nullable(),
  since: Timestamp.nullable(),
  endedAt: Timestamp.nullable(),
  url: z.string().max(2000).nullable(),
});
export type HandoffHelper = z.infer<typeof HandoffHelper>;

/** At most this many touched files are tracked live before a pull request exists. */
export const HANDOFF_TOUCHED_FILES_MAX = 20;

/**
 * One file T3 Code edited in its workspace before a pull request exists: how many times it was edited and, when the
 * tool's diff gave them, its approximate lines added and removed (null when unknown: never guessed).
 */
export const HandoffTouchedFile = z.object({
  path: z.string().min(1).max(300),
  edits: Count,
  additions: Count.nullable(),
  deletions: Count.nullable(),
});
export type HandoffTouchedFile = z.infer<typeof HandoffTouchedFile>;

/** At most this many queued follow-up messages are listed on a hand-over. */
export const HANDOFF_QUEUE_MAX = 10;

/** One queued message waiting in T3 Code (`t3_queue`) for the thread's next turn. */
export const HandoffQueuedMessage = z.object({
  id: z.string().min(1).max(300),
  text: z.string().min(1).max(500),
  at: Timestamp.nullable(),
});
export type HandoffQueuedMessage = z.infer<typeof HandoffQueuedMessage>;

/** At most this many questions in one pending request are carried on a hand-over. */
export const HANDOFF_QUESTIONS_MAX = 4;

/** At most this many inline preview pictures are carried on a hand-over. */
export const HANDOFF_PREVIEWS_MAX = 4;
export const HandoffPreview = z.object({
  id: z.string().min(1).max(200),
  url: z.string().min(1).max(2000),
  alt: z.string().max(200),
});
export type HandoffPreview = z.infer<typeof HandoffPreview>;

/** How far the job goes: a pull request, landed on main, or released to Beta. */
export const HANDOFF_FINISH_LINES = ['pr', 'landed', 'beta'] as const;
export const HandoffFinishLine = z.enum(HANDOFF_FINISH_LINES);
export type HandoffFinishLine = z.infer<typeof HandoffFinishLine>;

/** One live activity entry loaded on demand (`conversations.handoffActivity`), readable away from LAN. */
export const HandoffActivityItem = z.object({
  id: z.string().min(1).max(300),
  position: Count,
  kind: z.enum([
    'message',
    'command',
    'file',
    'helper',
    'plan',
    'tool',
    'thinking',
    'question',
    'approval',
    'other',
  ]),
  text: z.string().min(1).max(2000),
  detail: z.string().max(1000).nullable(),
  status: z.enum(['running', 'waiting', 'done', 'failed']),
  at: Timestamp.nullable(),
  by: z.enum(['user', 'agent', 'system']).nullable(),
});
export type HandoffActivityItem = z.infer<typeof HandoffActivityItem>;

/**
 * What a turn's preface calls the T3 Code threads its Whombat thread already handed work to (`t3Handoffs` in the
 * turn's context): an automation step's prompt names the list by these words.
 */
export const T3_HANDOFFS_HEADING = 'T3 Code threads of this thread';

/** The longest final answer of a job the thread keeps to read (the rest is in T3 Code). */
export const HANDOFF_ANSWER_MAX = 6000;

export const Handoff = z.object({
  /** The program's own id of the work (a T3 Code thread id): the key, never shown. */
  id: z.string().min(1).max(300),
  to: z.literal('t3code'),
  conversationId: ConversationId,
  /** The Whombat thread it was handed over from; null: the top of a conversation without threads. */
  rootId: MessageId.nullable(),
  /** The agent that handed it over. */
  agentId: PrincipalId,
  /** Its title in T3 Code (“Dusty - Fix Settle in the Feedback room”). */
  title: z.string().min(1).max(160),
  state: HandoffState,
  /** When its current run started (the clock); null before T3 Code said. */
  since: Timestamp.nullable(),
  /** When its run ended (`checks`, `ended`). */
  endedAt: Timestamp.nullable(),
  outcome: HandoffOutcome.nullable(),
  /** Its latest steps, oldest first; the last not done is what it does now. */
  steps: z.array(HandoffStep).max(HANDOFF_STEPS_MAX),
  /** What its question asks (`asked`) or what the permission it waits for is about (`needs_ok`), as T3 Code says it. */
  asks: z.string().max(300).nullable(),
  /** The pull requests it waits for (`checks`): their addresses, or `#342`. */
  pullRequests: z.array(z.string().min(1).max(500)).max(5),
  /** The AI program and model it runs on (“Codex · gpt-5.5”). */
  program: z.string().max(80).nullable(),
  /** Its page in T3 Code. */
  url: z.string().max(2000).nullable(),
  /*
   * The job's progress (t3code.md T3-30…T3-41). Absent from a Whombat from before them; null or empty where the box can't
   * read it, and then the apps hide that part.
   */
  stage: HandoffStage.nullable().optional(),
  stages: z.array(HandoffStageTime).max(HANDOFF_STAGES.length).optional(),
  plan: z.array(HandoffPlanStep).max(HANDOFF_PLAN_MAX).optional(),
  changes: HandoffChanges.nullable().optional(),
  checks: HandoffChecks.nullable().optional(),
  question: HandoffQuestion.nullable().optional(),
  /** Every question in the waiting request (multi-question, multi-select and free-text); absent on older boxes. */
  questions: z.array(HandoffQuestion).max(HANDOFF_QUESTIONS_MAX).optional(),
  pullRequest: HandoffPullRequest.nullable().optional(),
  receipt: HandoffReceipt.nullable().optional(),
  /**
   * What T3 Code answered when its run ended, as it wrote it (markdown), for the person to read in the thread; its start
   * when it is longer than `HANDOFF_ANSWER_MAX`. Only on an ended job, each run's end replacing it. Absent from a Whombat
   * from before it; null when the job left none.
   */
  answer: z.string().max(HANDOFF_ANSWER_MAX).nullable().optional(),
  /**
   * The message in the thread that is this job's result (`Message.jobResult`, T3-55), once it ended and Whombat posted
   * one: the apps then draw no receipt or parts for the ended job, the message says it. Absent or null otherwise.
   */
  resultMessageId: MessageId.nullable().optional(),
  /** The T3 Code project name (“Whombat”); null when unknown. */
  project: z.string().max(80).nullable().optional(),
  /** The git branch the thread works on; null when unknown. */
  branch: z.string().max(255).nullable().optional(),
  /** How far the job goes (`pr`, `landed`, `beta`); null when none was set. */
  finishLine: HandoffFinishLine.nullable().optional(),
  /** T3 Code's latest plain-English commentary sentence while working; null when none yet. */
  said: z.string().max(240).nullable().optional(),
  /** Helpers (subagents and background tasks) running or finished during this job. */
  helpers: z.array(HandoffHelper).max(HANDOFF_HELPERS_MAX).optional(),
  /** Files edited in the workspace before a pull request exists. */
  touchedFiles: z.array(HandoffTouchedFile).max(HANDOFF_TOUCHED_FILES_MAX).optional(),
  /** Messages queued in T3 Code (`t3_queue`) for the thread's next turn. */
  queued: z.array(HandoffQueuedMessage).max(HANDOFF_QUEUE_MAX).optional(),
  /** True while a big job's plan waits for the person's go-ahead (`t3_watches.goAheadSince`). */
  planWaiting: z.boolean().optional(),
  /** Total timeline items T3 Code has recorded on this thread (for the Activity counter). */
  itemCount: Count.optional(),
  /** Inline previews or screenshots surfaced from the thread when available. */
  previews: z.array(HandoffPreview).max(HANDOFF_PREVIEWS_MAX).optional(),
});
export type Handoff = z.infer<typeof Handoff>;

/* A project at work (Whombat docs/decisions/archive/projects.md) ---------------------------------------------------------------- */

/** At most this many projects of one conversation are listed beside its hand-overs. */
export const PROJECT_WORKS_MAX = 5;

/**
 * Where a project's step stands, from its record: waiting for its repository, its builder building or fixing, its review
 * starting or under way, GitHub's checks, today's limit, the gate, landing, or waiting for Beta.
 */
export const PROJECT_PHASES = [
  'repo',
  'building',
  'fixing',
  'reviewStart',
  'review',
  'checks',
  'capped',
  'gate',
  'landing',
  'beta',
] as const;
export const ProjectPhase = z.enum(PROJECT_PHASES);
export type ProjectPhase = z.infer<typeof ProjectPhase>;

/** At most this many helpers and checks a project's work shows. */
export const PROJECT_HELPERS_MAX = 6;
export const PROJECT_CHECKS_MAX = 12;

/** Something the thread at work runs beside its own task: a subagent or a command in the background. */
export const ProjectWorkHelper = z.object({
  /** What it does, in T3 Code's words (“Checking the Dutch words”). */
  title: z.string().min(1).max(160),
  kind: z.enum(['subagent', 'shell']),
  state: HandoffHelperState,
  since: Timestamp.nullable(),
});
export type ProjectWorkHelper = z.infer<typeof ProjectWorkHelper>;

/** One of GitHub's checks on the step's commit as the project's pass last read it; `again`: GitHub stopped it, it runs once more. */
export const ProjectWorkCheck = z.object({
  name: z.string().min(1).max(200),
  state: z.enum(['running', 'passed', 'failed', 'again']),
});
export type ProjectWorkCheck = z.infer<typeof ProjectWorkCheck>;

/**
 * The one button a project's card shows the person it is for: `pause` while it runs, `carryOn` while it is paused,
 * `tryAgain` while a step that kept failing or stalling stopped it (a fresh builder from its last pushed commit).
 */
export const PROJECT_CONTROLS = ['pause', 'carryOn', 'tryAgain'] as const;
export const ProjectControl = z.enum(PROJECT_CONTROLS);
export type ProjectControl = z.infer<typeof ProjectControl>;

/** At most this many other steps of a project show beside its card's own step. */
export const PROJECT_BESIDE_MAX = 3;

/** Another step of the project at work beside the card's own: its number and title, and where it stands. */
export const ProjectWorkBeside = z.object({
  n: z.number().int().positive(),
  title: z.string().min(1).max(200),
  /** What the plan card says of it now (“Backend · Being reviewed”). */
  label: z.string().max(160).nullable(),
  phase: ProjectPhase.nullable(),
  /** When it entered the phase it waits in (its checks, the final check, Beta); null otherwise. */
  phaseAt: Timestamp.nullable(),
});
export type ProjectWorkBeside = z.infer<typeof ProjectWorkBeside>;

/** The T3 Code thread at work on a project's step: its builder (`lead`) or its second reviewer (`review`). */
export const ProjectWorkThread = z.object({
  kind: z.enum(['lead', 'review']),
  /** Its title in T3 Code (“Dusty - Rooms page”): the name the person finds it by there. */
  title: z.string().min(1).max(160),
  /** Its page in T3 Code; null when the box can't say. */
  url: z.string().max(2000).nullable(),
  /** The AI program and model it runs on (“Claude · claude-opus-5-5”); null: T3 Code's own choice. */
  program: z.string().max(80).nullable(),
  /** When it started. */
  since: Timestamp,
});
export type ProjectWorkThread = z.infer<typeof ProjectWorkThread>;

/**
 * A software project Whombat runs from a thread, while it runs or is paused: the thread's live card at its end, which
 * only shows (its T3 Code threads are Whombat's to drive). Those threads have no hand-over of their own, so a project is
 * listed beside the hand-overs (`ConversationHandoffs.projects`), where an app that doesn't know it never sees it.
 */
export const ProjectWork = z.object({
  /** The project's id: the key, never shown. */
  id: z.string().min(1).max(64),
  conversationId: ConversationId,
  /** The project's Whombat thread; null: the top of a conversation without threads. */
  rootId: MessageId.nullable(),
  /** The agent that runs it. */
  agentId: PrincipalId,
  /** The project's title (“Whombat Home stage two”). */
  title: z.string().min(1).max(160),
  /** `running`, or `paused` (by the person, or by Whombat itself with `waiting` saying why). */
  state: z.enum(['running', 'paused']),
  /** It waits for the person: Whombat paused it, or a step waits for their yes. */
  needsYou: z.boolean(),
  /**
   * Its builder or reviewer is at work on the step now: only then does the card's dot glow and its clock run. Not while
   * the step waits for its repository, for today's limit or for Beta, nor once its thread ended.
   */
  live: z.boolean(),
  /** How many steps the roadmap has, and how many of them landed. */
  steps: Count,
  done: Count,
  /** The step at work, or the one it paused at: its number on the plan and its title; null between steps. */
  step: z.object({ n: z.number().int().positive(), title: z.string().min(1).max(200) }).nullable(),
  /** What the plan card says of that step now (“Frontend · Being reviewed”), in the Whombat's language. */
  label: z.string().max(160).nullable(),
  /** Why it is paused, in one short sentence; null while it runs or when nothing needs saying. */
  waiting: z.string().max(300).nullable(),
  /** What its builder or reviewer does now, in a few words, and when Whombat last saw that; null while it isn't live. */
  activity: z.string().max(200).nullable(),
  activityAt: Timestamp.nullable(),
  /** The T3 Code thread at work on the step (or, paused, the last one that was); null before one started. */
  thread: ProjectWorkThread.nullable(),
  /*
   * What is being done now, shown on top of the project's thread. Absent from a Whombat from before them, and empty
   * where nothing is to show; the apps then show the activity line.
   */
  /** Where the step stands (what comes next is said from it); null while the project is paused. */
  phase: ProjectPhase.nullable().optional(),
  /** The task list of the builder or reviewer at work, as T3 Code keeps it (done, now, next); only while one works. */
  tasks: z.array(HandoffPlanStep).max(HANDOFF_PLAN_MAX).optional(),
  /** Its subagents and background commands that still work. */
  helpers: z.array(ProjectWorkHelper).max(PROJECT_HELPERS_MAX).optional(),
  /** GitHub's checks on the step's commit, while the step waits for them. */
  checks: z.array(ProjectWorkCheck).max(PROJECT_CHECKS_MAX).optional(),
  /** The next step that hasn't started: its number on the plan and its title. */
  next: z
    .object({ n: z.number().int().positive(), title: z.string().min(1).max(200) })
    .nullable()
    .optional(),
  /** The project's plan, whose card in the thread lists every step. */
  planId: PlanId.nullable().optional(),
  /*
   * From session minor 135 (`PROJECT_CONTROLS_MINOR`); absent from a Whombat from before them.
   */
  /** Since when it is paused; null while it runs. */
  pausedAt: Timestamp.nullable().optional(),
  /** When the step entered the phase it waits in (its checks, the final check, Beta), for how long; null otherwise. */
  phaseAt: Timestamp.nullable().optional(),
  /** The button the card shows the person it is for (`conversations.projectControl`); null for anyone else. */
  control: ProjectControl.nullable().optional(),
  /** The project's other steps at work beside this one. */
  beside: z.array(ProjectWorkBeside).max(PROJECT_BESIDE_MAX).optional(),
  /*
   * Absent from a Whombat from before them.
   */
  /** Where the step stands in a few words, without its kind of work (“Being reviewed”, not “Frontend · Being reviewed”). */
  status: z.string().max(160).nullable().optional(),
});
export type ProjectWork = z.infer<typeof ProjectWork>;
