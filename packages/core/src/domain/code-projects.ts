/**
 * The Projects place (Whombat docs/decisions/archive/projects-place.md): the person's software work in T3 Code per product or
 * repository (a **code project**, one per T3 Code project), with Dusty as its product manager. Each code project shows
 * what is at work (Dusty's own projects, the threads handed to it, the person's own threads, the jobs started in Chat),
 * what needs the person, today's numbers, what Dusty settled, and one chat with Dusty.
 *
 * A thread of a code project has an **origin**: Whombat started it (`whombat`), the person did (`person`, also when T3
 * Code marks a parentless thread agent-made: the person's own councils and swarms start those), or another agent's
 * thread did (`other_agent`, shown under its parent). Dusty acts only on threads Whombat started and on threads the
 * person handed to it (`handed`); the person's own (`shown`) it only shows.
 */
import { z } from 'zod';
import { CodeProjectId, ConversationId, MessageId, PlanId, ProjectId, StepId } from '../ids.js';
import { Count, IsoDate, RepoFullName, Timestamp } from './common.js';
import { ProjectWork } from './handoff.js';
import { ProjectGoal, ProjectHealth } from './project-management.js';
import { SoftwareCouncil, SoftwareFinishLine, SoftwareKindSetup, WorkKind } from './software.js';

/**
 * A T3 Code thread id's longest length: a delegated thread's id runs past a hundred characters. A longer one is dropped,
 * never cut, so it always names its thread.
 */
export const T3_THREAD_ID_MAX = 300;

/** A T3 Code thread id as T3 Code gives it. */
export const T3ThreadId = z.string().min(1).max(T3_THREAD_ID_MAX);
export type T3ThreadId = z.infer<typeof T3ThreadId>;

/** Who started a thread of a code project. */
export const CODE_THREAD_ORIGINS = ['whombat', 'person', 'other_agent'] as const;
export const CodeThreadOrigin = z.enum(CODE_THREAD_ORIGINS);
export type CodeThreadOrigin = z.infer<typeof CodeThreadOrigin>;

/** Whether Dusty only shows a thread it didn't start, or the person handed it over (until they take it back). */
export const CODE_THREAD_STATES = ['shown', 'handed'] as const;
export const CodeThreadState = z.enum(CODE_THREAD_STATES);
export type CodeThreadState = z.infer<typeof CodeThreadState>;

/**
 * The lighter way row of a thread that isn't one of Dusty's projects: Building › Checks › Landing, and Beta only for
 * Whombat's own repository on a Whombat that follows Beta.
 */
export const LIGHT_STAGES = ['building', 'checks', 'landing', 'beta'] as const;
export const LightStage = z.enum(LIGHT_STAGES);
export type LightStage = z.infer<typeof LightStage>;

/** A code project as every view names it. */
export const CodeProjectRef = z.object({
  id: CodeProjectId,
  /** T3 Code's own id for the project: what the drawer's prompts and their parts are run on. */
  t3ProjectId: z.string().min(1).max(200),
  /** T3 Code's name for the project (“Whombat”). */
  name: z.string().min(1).max(120),
  /** Its GitHub repository (`owner/name`); null when it has none or T3 Code can't say. */
  repo: RepoFullName.nullable(),
  /** Whombat's own repository on a Whombat that follows Beta: the way rows and the numbers show Beta. */
  beta: z.boolean(),
  /** The project in T3 Code (Open in T3 Code ↗); null when the box can't say. */
  url: z.string().max(2000).nullable(),
  /** Other code projects on the same repository (“also in …”), by name. */
  alsoIn: z.array(z.string().max(120)).max(10),
  /**
   * The person starred it: All projects never folds it under its quiet projects, and it comes before the other calm
   * ones. Absent (an older Whombat): no star to show.
   */
  favorite: z.boolean().optional(),
});
export type CodeProjectRef = z.infer<typeof CodeProjectRef>;

/* Today's numbers ------------------------------------------------------------------------------------------------- */

/** The tiles under a project's title, each opening its own list. */
export const CODE_TILES = ['landed', 'fixes', 'features', 'issues', 'beta', 'settled'] as const;
export const CodeTile = z.enum(CODE_TILES);
export type CodeTile = z.infer<typeof CodeTile>;

/** One tile: today, and this week (the six days before plus today), in the person's time zone. */
export const CodeTileCount = z.object({ today: Count, week: Count });
export type CodeTileCount = z.infer<typeof CodeTileCount>;

export const CodeToday = z.object({
  /** The day the numbers are for, in the person's time zone. */
  day: IsoDate,
  timeZone: z.string().min(1).max(64),
  /** Changes on the default branch; `byPr`: those that came through a pull request. */
  landed: CodeTileCount.extend({ byPr: Count }),
  fixes: CodeTileCount,
  features: CodeTileCount,
  /** Changes Dusty hasn't yet read for their kind: counted once read. */
  pending: Count,
  /** Issues closed as completed (not “won't do”). */
  issues: CodeTileCount,
  /** Changes that reached Beta; null where Beta isn't shown (not Whombat's own repository, or not a Beta Whombat). */
  beta: CodeTileCount.nullable(),
  /** Threads Dusty settled. */
  settled: CodeTileCount,
  /** Whether the numbers from GitHub are there: false without a repository on GitHub (only Threads settled shows). */
  github: z.boolean(),
  /** When GitHub was last read; null: never. */
  asOf: Timestamp.nullable(),
});
export type CodeToday = z.infer<typeof CodeToday>;

/** How a change's kind was found: the Whombat work that made it, its pull request's labels, its title, Dusty's reading. */
export const CODE_KIND_SOURCES = ['work', 'labels', 'title', 'reading'] as const;
export const CodeKindSource = z.enum(CODE_KIND_SOURCES);
export type CodeKindSource = z.infer<typeof CodeKindSource>;

export const CODE_CHANGE_KINDS = ['fix', 'feature', 'other'] as const;
export const CodeChangeKind = z.enum(CODE_CHANGE_KINDS);
export type CodeChangeKind = z.infer<typeof CodeChangeKind>;

/** One change on the default branch, as the Landed, Fixes and New features lists show it. */
export const CodeChange = z.object({
  sha: z.string().regex(/^[0-9a-f]{7,40}$/),
  repo: RepoFullName,
  /** Its pull request's title, else the commit's first line. */
  title: z.string().min(1).max(300),
  at: Timestamp,
  pullRequest: z.object({ number: z.number().int().positive(), url: z.string().url().max(400) }).nullable(),
  /** Null while Dusty hasn't read it yet. */
  kind: CodeChangeKind.nullable(),
  kindFrom: CodeKindSource.nullable(),
  url: z.string().url().max(400),
});
export type CodeChange = z.infer<typeof CodeChange>;

/** An issue closed as completed. */
export const CodeIssue = z.object({
  number: z.number().int().positive(),
  repo: RepoFullName,
  title: z.string().min(1).max(300),
  closedAt: Timestamp,
  url: z.string().url().max(400),
});
export type CodeIssue = z.infer<typeof CodeIssue>;

/** A change that reached Beta: when it landed, and when the build that brought it first ran on this Whombat. */
export const CodeBetaChange = z.object({
  sha: z.string().regex(/^[0-9a-f]{7,40}$/),
  title: z.string().min(1).max(300),
  landedAt: Timestamp,
  betaAt: Timestamp,
  /** The release that brought it. */
  version: z.string().max(40).nullable(),
  url: z.string().url().max(400),
});
export type CodeBetaChange = z.infer<typeof CodeBetaChange>;

/** Why Dusty settled a thread, or why it holds one back. */
export const CODE_SETTLE_WHYS = [
  /** Its branch is merged, it has been quiet two hours and waits for nothing. */
  'merged',
  /** A step, a council, a checklist or a hand-over of Whombat's finished. */
  'finished',
  /** The person settled it (Settle quiet threads). */
  'person',
  /** The assistant settled it in a turn. */
  'agent',
] as const;
export const CodeSettleWhy = z.enum(CODE_SETTLE_WHYS);
export type CodeSettleWhy = z.infer<typeof CodeSettleWhy>;

/** A thread Dusty settled (What Dusty did, Threads settled). */
export const CodeSettled = z.object({
  threadId: T3ThreadId,
  title: z.string().min(1).max(160),
  origin: CodeThreadOrigin,
  why: CodeSettleWhy,
  at: Timestamp,
  codeProjectId: CodeProjectId.nullable(),
});
export type CodeSettled = z.infer<typeof CodeSettled>;

/**
 * Why a quiet thread isn't settled by itself, for Settle quiet threads: no branch, it worked on the default branch, its
 * branch isn't merged, work after the merge, work not pushed, its history couldn't be read in full, it waits for
 * something, its last run failed or was stopped, or the proof holds and Dusty only lists it (the person's own threads,
 * before Dusty settles them itself).
 */
export const CODE_QUIET_REASONS = [
  'no_branch',
  'on_main',
  'not_merged',
  'after_merge',
  'unpushed',
  'unreadable',
  'waiting',
  'stopped',
  'would_settle',
] as const;
export const CodeQuietReason = z.enum(CODE_QUIET_REASONS);
export type CodeQuietReason = z.infer<typeof CodeQuietReason>;

/** A quiet thread Dusty didn't settle by itself. */
export const CodeQuietThread = z.object({
  threadId: T3ThreadId,
  title: z.string().min(1).max(160),
  url: z.string().max(2000).nullable(),
  origin: CodeThreadOrigin,
  codeProjectId: CodeProjectId.nullable(),
  quietSince: Timestamp,
  reason: CodeQuietReason,
});
export type CodeQuietThread = z.infer<typeof CodeQuietThread>;

/** At most this many settled threads and quiet threads a settle line carries. */
export const CODE_SETTLE_LOG_MAX = 30;
export const CODE_QUIET_MAX = 50;
/** At most this many entries of What Dusty did a settle line carries. */
export const CODE_DUSTY_DID_MAX = 30;

const DustyDidThread = {
  threadId: T3ThreadId,
  title: z.string().min(1).max(160),
  codeProjectId: CodeProjectId.nullable(),
  at: Timestamp,
};

/**
 * One thing Dusty did today with a thread, for What Dusty did: settled it (not the person's own picks: why and who
 * started it), sent a handed thread one of its fixed messages, an option or the person's words (`intent`, a
 * `ProjectThreadIntent`: `go_on`, `fix_checks`, `finish`, `anything_unpushed`, `option`, `person_words`), took a thread
 * over (`how`: the person handed it, or the own-threads switch after two quiet hours), or the person took one back.
 */
export const CodeDustyDid = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('settled'), ...DustyDidThread, origin: CodeThreadOrigin, why: CodeSettleWhy }),
  z.object({ kind: z.literal('sent'), ...DustyDidThread, intent: z.string().min(1).max(40) }),
  z.object({ kind: z.literal('handed'), ...DustyDidThread, how: z.enum(['person', 'switch']) }),
  z.object({ kind: z.literal('taken_back'), ...DustyDidThread }),
]);
export type CodeDustyDid = z.infer<typeof CodeDustyDid>;

/** The settle line: what Dusty settled today, its log, and the quiet threads it left for the person. */
export const CodeSettleLine = z.object({
  /**
   * Threads Dusty settled today: Whombat's own finished jobs, the person's own threads proven merged, and the agent's
   * settles in a turn. Not the person's own picks from Settle quiet threads. Each passed the live check: nothing in it
   * still ran or waited.
   */
  today: Count,
  /** Every thread settled today, the person's picks included, the newest first. */
  log: z.array(CodeSettled).max(CODE_SETTLE_LOG_MAX),
  /** What Dusty did today, the newest first; absent from a Whombat before it said. */
  did: z.array(CodeDustyDid).max(CODE_DUSTY_DID_MAX).optional(),
  quiet: z.array(CodeQuietThread).max(CODE_QUIET_MAX),
  /** Dusty only lists the person's own threads it would settle, and settles none of them itself yet. */
  listOnly: z.boolean(),
});
export type CodeSettleLine = z.infer<typeof CodeSettleLine>;

/* Work ------------------------------------------------------------------------------------------------------------ */

/** What a thread does now. */
export const CODE_THREAD_STATUSES = ['working', 'waiting', 'idle', 'failed'] as const;
export const CodeThreadStatus = z.enum(CODE_THREAD_STATUSES);
export type CodeThreadStatus = z.infer<typeof CodeThreadStatus>;

/** A thread handed to Dusty or one of the person's own, as its card shows it. */
export const CodeThreadCard = z.object({
  threadId: T3ThreadId,
  /** T3 Code's own title for it. */
  title: z.string().min(1).max(160),
  url: z.string().max(2000).nullable(),
  origin: CodeThreadOrigin,
  state: CodeThreadState,
  status: CodeThreadStatus,
  /** Where it is on the lighter way row; null before it builds anything. */
  stage: LightStage.nullable(),
  /** What it does now, in a few words, and when Whombat last saw that. */
  activity: z.string().max(200).nullable(),
  activityAt: Timestamp.nullable(),
  /** The AI program and model it runs on; null: unknown. */
  program: z.string().max(80).nullable(),
  branch: z.string().max(255).nullable(),
  since: Timestamp,
  handedAt: Timestamp.nullable(),
  /** The thread it hangs under (another agent's), when it has one. */
  parentThreadId: T3ThreadId.nullable(),
  pullRequest: z
    .object({
      number: z.number().int().positive(),
      url: z.string().url().max(400),
      state: z.enum(['open', 'merged', 'closed']),
    })
    .nullable(),
});
export type CodeThreadCard = z.infer<typeof CodeThreadCard>;

/** A job started in Chat on this project (a hand-over or a project of the person's Chat), shown with a link back. */
export const CodeChatWork = z.object({
  kind: z.enum(['handoff', 'project']),
  title: z.string().min(1).max(200),
  conversationId: ConversationId,
  rootId: MessageId.nullable(),
  /** Where it stands in a few words (“Being reviewed”); null: nothing to say. */
  label: z.string().max(160).nullable(),
  stage: LightStage.nullable(),
  live: z.boolean(),
  needsYou: z.boolean(),
  since: Timestamp,
  /**
   * Started in this project's own chat (a job or `/code` from the project page), so it is Dusty's work there and opens
   * in the project chat; absent from an older box, which counts it as started in Chat.
   */
  inProject: z.boolean().optional(),
});
export type CodeChatWork = z.infer<typeof CodeChatWork>;

/** More of the person's own threads than this fold into one row. */
export const CODE_OWN_CARDS_MAX = 8;

export const CodeProjectWork = z.object({
  /** Dusty's own projects on this code project, as their cards in a thread show them. */
  dusty: z.array(ProjectWork).max(20),
  /** Threads handed to Dusty. */
  handed: z.array(CodeThreadCard).max(40),
  /** The person's own threads while at work or waiting for them, and other agents' threads under them. */
  own: z.array(CodeThreadCard).max(CODE_OWN_CARDS_MAX * 2),
  /** How many more of the person's own threads are at work than `own` shows. */
  ownMore: Count,
  /** Jobs started in Chat. */
  chat: z.array(CodeChatWork).max(20),
});
export type CodeProjectWork = z.infer<typeof CodeProjectWork>;

/* Needs you ------------------------------------------------------------------------------------------------------- */

/** One of the options a thread's own question offers. */
export const CodeAskOption = z.object({
  label: z.string().min(1).max(200),
  description: z.string().max(400).nullable(),
});
export type CodeAskOption = z.infer<typeof CodeAskOption>;

/**
 * A question, a plan or a permission a thread waits on, from a handed thread (answered here or in the project chat, also
 * in Inbox) or from the person's own thread (answered in T3 Code; only on the project page).
 */
export const CodeProjectAsk = z.object({
  /** A key for the list: the thread's id and what it asks. */
  id: z.string().min(1).max(400),
  threadId: T3ThreadId,
  threadTitle: z.string().min(1).max(160),
  origin: CodeThreadOrigin,
  state: CodeThreadState,
  kind: z.enum(['question', 'plan', 'permission']),
  /** The question in the thread's words; for a plan or a permission, what it waits for. */
  text: z.string().min(1).max(2000),
  /** A question's options; empty for a free-text question, a plan or a permission. */
  options: z.array(CodeAskOption).max(8),
  url: z.string().max(2000).nullable(),
  at: Timestamp,
});
export type CodeProjectAsk = z.infer<typeof CodeProjectAsk>;

/* Ideas and done -------------------------------------------------------------------------------------------------- */

/** An idea: a project of Dusty's still a discussion; Go once its roadmap is drafted. */
export const CodeProjectIdea = z.object({
  projectId: ProjectId,
  title: z.string().min(1).max(200),
  state: z.enum(['interview', 'roadmap']),
  /** Its roadmap is drafted: Go starts it (the roadmap's Go ahead). */
  drafted: z.boolean(),
  planId: PlanId.nullable(),
  /** The roadmap's step that waits for Go: Go is the plan card's Go ahead on it (`plans.startStep`); null until drafted. */
  stepId: StepId.nullable(),
  /** The roadmap's approval, when one waits (`approvals.decide`). */
  approvalNumber: z.number().int().positive().nullable(),
  /** Its thread in the project chat. */
  conversationId: ConversationId,
  rootId: MessageId.nullable(),
  at: Timestamp,
});
export type CodeProjectIdea = z.infer<typeof CodeProjectIdea>;

/** Something done today on the project. */
export const CodeProjectDone = z.object({
  at: Timestamp,
  kind: z.enum(['landed', 'beta', 'finished', 'settled']),
  title: z.string().min(1).max(300),
  url: z.string().max(2000).nullable(),
});
export type CodeProjectDone = z.infer<typeof CodeProjectDone>;

/* Views ----------------------------------------------------------------------------------------------------------- */

/** A piece of work as a project's card on All projects names it. */
export const CodeWorkPeek = z.object({
  title: z.string().min(1).max(200),
  origin: z.enum(['dusty', 'handed', 'own', 'chat']),
  /** Where it stands in a few words; null: nothing to say. */
  label: z.string().max(160).nullable(),
  stage: LightStage.nullable(),
  needsYou: z.boolean(),
});
export type CodeWorkPeek = z.infer<typeof CodeWorkPeek>;

/** A code project's card on All projects. */
export const CodeProjectSummary = z.object({
  goal: ProjectGoal.nullable().optional(),
  health: ProjectHealth.optional(),
  project: CodeProjectRef,
  /** Something at work or waiting for the person: busy projects come first and show in the sidebar. */
  busy: z.boolean(),
  /** Dusty's one line on it; null: nothing to say. */
  line: z.string().max(300).nullable(),
  today: CodeToday,
  needsYou: Count,
  atWork: Count,
  work: z.array(CodeWorkPeek).max(6),
  /** When anything last happened on it. */
  lastAt: Timestamp.nullable(),
  /**
   * All projects folds idle, unstarred projects after two quiet days. A current goal or a problem keeps a project
   * visible. Absent (an older Whombat): shown.
   */
  quiet: z.boolean().optional(),
});
export type CodeProjectSummary = z.infer<typeof CodeProjectSummary>;

/** Whether T3 Code can be asked now. */
export const CodeT3State = z.enum(['ready', 'not_connected', 'unreachable']);
export type CodeT3State = z.infer<typeof CodeT3State>;

/* Project settings ------------------------------------------------------------------------------------------------ */

/**
 * A code project's own choices, over Settings → Software development: per kind of work its builder, reviewers and
 * fallback (a kind left out follows Settings), the council (null: Settings'), and the usual finish line (null: Settings'
 * line for its repository).
 */
export const ProjectSoftwareOverrides = z.object({
  kinds: z.partialRecord(WorkKind, SoftwareKindSetup).default({}),
  council: SoftwareCouncil.nullable().default(null),
  finishLine: SoftwareFinishLine.nullable().default(null),
});
export type ProjectSoftwareOverrides = z.infer<typeof ProjectSoftwareOverrides>;
export type ProjectSoftwareOverridesInput = z.input<typeof ProjectSoftwareOverrides>;

/** No choices of its own: everything follows Settings. */
export function emptyOverrides(): ProjectSoftwareOverrides {
  return ProjectSoftwareOverrides.parse({});
}

/** Whether a project has any choice of its own. */
export function hasOverrides(o: ProjectSoftwareOverrides | null | undefined): boolean {
  return !!o && (Object.keys(o.kinds).length > 0 || o.council !== null || o.finishLine !== null);
}

/** The project chat's room key (`taskKey`): one chat with Dusty per code project. */
export function codeProjectRoomKey(id: CodeProjectId | string): string {
  return `${CODE_PROJECT_ROOM_PREFIX}${id}`;
}

/** What every project chat's room key starts with: Chat's lists leave those rooms out by it. */
export const CODE_PROJECT_ROOM_PREFIX = 'code-project:';

/** The code project a room key names, or null. */
export function codeProjectOfRoomKey(key: string | null | undefined): string | null {
  const m = /^code-project:(cdp_[A-Za-z0-9_-]{1,64})$/.exec(key ?? '');
  return m ? (m[1] ?? null) : null;
}

/**
 * A code project's page in the Projects place (`/projects/<id>`), at a thread of its chat when `rootId` is given
 * (`?thread=<rootId>`, the thread's first message): where an Inbox question asked in a project chat opens.
 */
export function codeProjectHref(id: CodeProjectId | string, rootId?: string | null): string {
  const page = `/projects/${encodeURIComponent(id)}`;
  return rootId ? `${page}?thread=${encodeURIComponent(rootId)}` : page;
}
