/**
 * Projects Whombat runs through T3 Code (docs/decisions/archive/projects.md): the project's own record, tied to the plan whose
 * steps are its milestones, and its launches of T3 Code threads. Written only through `projects/commands.ts`; what the
 * plan shows is the plan's, what the project decided and where each milestone stands is here and nowhere else.
 */
import type { CouncilShotNote, SoftwareKindSetup } from '@whombat/core';
import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { attachments } from './attachments';
import { ts } from './common';
import { catalogConnections } from './connections-catalog';
import { conversations } from './conversations';
import type { CouncilAreaRow } from './councils';
import { principals } from './principals';
import { burrows } from './tenancy';
import { plans } from './work';

/** Where a project stands. `paused` keeps everything and starts nothing until it is let go on. */
export type ProjectState = 'interview' | 'roadmap' | 'running' | 'paused' | 'finished' | 'withdrawn';

/** The stages a milestone may run, always in this order. */
export const PROJECT_STAGES = [
  'design',
  'contract',
  'bugfix',
  'backend',
  'frontend',
  'optimisation',
] as const;
export type ProjectStage = (typeof PROJECT_STAGES)[number];

/** What the interview fills in; the goal, success and the repository are needed before the roadmap is offered. */
export interface ProjectBrief {
  goal?: string;
  audience?: string;
  outOfScope?: string;
  constraints?: string;
  design?: string;
  success?: string;
  /**
   * Who builds and reviews a stage of this project where it differs from Settings → Software development
   * (docs/decisions/archive/software-development.md): the interview asks only whether it should.
   */
  software?: StageModels;
  /**
   * The person's `/code` message the project came from (`projects/code.ts`): its goal is that prompt's words, which
   * its builder reads unchanged.
   */
  fromPrompt?: string;
}

/** Who builds and reviews each stage: Settings → Software development's kinds, a project's own where it differs. */
export type StageModels = Partial<Record<ProjectStage, SoftwareKindSetup>>;

/** Where a milestone stands, from the record only (never from the plan step). */
export type MilestoneState =
  | 'queued'
  | 'running'
  | 'gate'
  | 'landing'
  | 'landed'
  | 'in_beta'
  | 'done'
  | 'failed'
  | 'stopped';

/** The named check an optimisation stage must improve: its summary prints a number and the target. */
export interface MilestoneCheck {
  name: string;
  target: number;
  /** Whether a lower number is better (a time, a size) or a higher one (a score). */
  better: 'lower' | 'higher';
}

/** One milestone: a step of the project's plan, with what the project keeps of it. */
export interface ProjectMilestone {
  /** The plan step it is. */
  stepId: string;
  stages: ProjectStage[];
  /** What “done” means for it, in the roadmap's words. */
  doneCheck: string;
  /**
   * What the person does by hand once it is built, if anything (installing on real hardware, a week of live
   * readings): said before the Go ahead and again at the end, never waited for. Absent: nothing.
   */
  byHand?: string | null;
  /** The milestone it builds on (its step id) and what of it it uses. */
  dependsOn: string | null;
  /** An approved pair shares its predecessors. The step after it needs both. */
  parallelWithPrevious?: boolean;
  /**
   * The steps (their step ids) that must land before this one starts. Absent on a roadmap from before: it waits for
   * every step before it, as it always did (`parallelWithPrevious` pairs aside).
   */
  needs?: string[];
  /**
   * The folders and files of its repository this step works in. Two steps in one repository may work at the same time
   * only when both name paths and none of them overlap.
   */
  paths?: string[];
  uses: string | null;
  /** Paths beyond the project's own list that are sensitive here. */
  sensitive: string[];
  check: MilestoneCheck | null;
  /** Big technical decisions the roadmap puts to a council here (approving the roadmap asks for them). */
  councils: {
    title: string;
    question: string;
    required?: boolean;
    councilId: string | null;
    reviewCommit?: string;
    /** Kept across retries so both the next builder and fresh reviewers see the outstanding conditions. */
    hold?: { commit: string | null; condition: string; findings?: string };
    round?: number;
  }[];
  state: MilestoneState;
  /** The stage at work, or the last one that ran. */
  stage: ProjectStage | null;
  /** Failed tries per stage (a failed review counts). */
  fails: Partial<Record<ProjectStage, number>>;
  /** What each stage handed on: commits, the review's result, the check's numbers. */
  handoffs: Record<string, string | number | boolean | null>;
  /** The commit Whombat let land, and what it found after. */
  approvedCommit: string | null;
  landedCommit: string | null;
  landedAt: string | null;
  inBetaAt: string | null;
  /** Whether it changed what the box runs: only then is Beta needed for it to be finished. */
  runtime: boolean | null;
  /** When Whombat last looked at it on GitHub or this box's build. */
  checkedAt: string | null;
  /**
   * Who builds and reviews its stages, copied when the person approved the roadmap and kept from then on, so a change
   * in Settings never alters a milestone already under way; absent: T3 Code's own choice.
   */
  software?: StageModels | null;
  /**
   * Optional per-milestone T3 Code project and GitHub repository (`owner/name`) when a milestone works in a different
   * repository than the project's default. Null/absent: the project's own `t3ProjectId` and `repo`.
   */
  t3ProjectId?: string | null;
  repo?: string | null;
}

/** A decision the project took: small ones logged, big technical ones by a council, product ones by the person. */
export interface ProjectDecision {
  id: string;
  level: 'small' | 'council' | 'person';
  title: string;
  /** What was chosen and why. */
  choice: string | null;
  why: string | null;
  at: string;
  /** For a council's: the council; for the person's: the bundle it went in. */
  councilId?: string | null;
  bundle?: string | null;
  /** For a council's: the step whose council it was, so only that step's builder is held to it. */
  stepId?: string | null;
}

/** A question for the person, waiting for the next bundle or answered. */
export interface ProjectQuestion {
  id: string;
  question: string;
  /** What Whombat recommends, and why. */
  recommendation: string;
  bundle: string | null;
  answer: string | null;
  askedAt: string;
  answeredAt: string | null;
}

/** How much the project used today (the daily caps), as of `day` (the box's date). */
export interface ProjectDay {
  day: string;
  launches: number;
  councils: number;
  wakes: number;
}

/**
 * What waits for the person's Go ahead on the plan card: the roadmap (as drafted, by its fingerprint), a milestone's
 * design or contract commit, or a sensitive change before it lands.
 */
export interface ProjectAsk {
  kind: 'roadmap' | 'design' | 'contract' | 'sensitive';
  stepId: string;
  fingerprint: string | null;
  commit: string | null;
  at: string;
}

/** The person's approval of the roadmap, as it was when they gave it. */
export interface ProjectApproval {
  fingerprint: string;
  at: string;
  by: string;
  /** The person's `/code` message that gave it in advance; absent for a Go ahead on the plan card. */
  message?: string;
}

export const projects = pgTable(
  'projects',
  {
    id: text('id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** The plan whose steps are the milestones; null until the roadmap is drafted. */
    planId: text('plan_id').references(() => plans.id, { onDelete: 'set null' }),
    /** The project's thread in the person's Chat or in a project chat of theirs, the agent and the person it is for. */
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    threadRootId: text('thread_root_id'),
    agentId: text('agent_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    /** Where the work happens: the T3 Code connection, its project and the GitHub repository (`owner/name`). */
    connectionId: text('connection_id').references(() => catalogConnections.id, { onDelete: 'set null' }),
    t3ProjectId: text('t3_project_id'),
    repo: text('repo'),
    state: text('state').$type<ProjectState>().notNull().default('interview'),
    /** Why it is paused, as a short code (`switch_off`, `signin`, `launch_lost`, `caps`, `landed_differs`, …). */
    pausedWhy: text('paused_why'),
    /** The state to go back to when the pause is lifted. */
    pausedFrom: text('paused_from').$type<ProjectState>(),
    /** When it paused: a step at work keeps its repository only for a while of pause (`projects/repo-lock.ts`). */
    pausedAt: ts('paused_at'),
    brief: jsonb('brief').$type<ProjectBrief>().notNull().default({}),
    /** The roadmap as drafted now (`projects/roadmap.ts`), and the person's approval of one. */
    fingerprint: text('fingerprint'),
    approval: jsonb('approval').$type<ProjectApproval>(),
    /** What waits for the person's Go ahead now; null: nothing. */
    ask: jsonb('ask').$type<ProjectAsk>(),
    /** Paths whose changes the reviewer checks line by line and the person is told about (never shrunk without them). */
    sensitive: jsonb('sensitive').$type<string[]>().notNull().default([]),
    milestones: jsonb('milestones').$type<ProjectMilestone[]>().notNull().default([]),
    decisions: jsonb('decisions').$type<ProjectDecision[]>().notNull().default([]),
    questions: jsonb('questions').$type<ProjectQuestion[]>().notNull().default([]),
    /** The person's messages that weren't answers, approvals or yeses (the pilot's “nudges”). */
    nudges: integer('nudges').notNull().default(0),
    day: jsonb('day').$type<ProjectDay>(),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
    endedAt: ts('ended_at'),
  },
  (t) => [
    uniqueIndex('projects_plan_idx').on(t.planId).where(sql`${t.planId} is not null`),
    index('projects_open_idx').on(t.burrowId).where(sql`${t.endedAt} is null`),
  ],
);
export type ProjectRow = typeof projects.$inferSelect;

/** What a launch is for: the milestone's lead, a stage's second reviewer. */
export type ProjectLaunchKind = 'lead' | 'review';

/**
 * `sent`: written, the call may have gone out; `started`: T3 Code gave its thread; `ended`: the project is done with
 * it; `lost`: it can't be found again (the project paused); `refused`: T3 Code said no.
 */
export type ProjectLaunchState = 'sent' | 'started' | 'ended' | 'lost' | 'refused';

/**
 * Each T3 Code thread a project starts. The request id comes from the record (project, milestone, stage, attempt,
 * kind), never from a turn, and is written before the call goes out, so a restart anywhere finds the same launch.
 */
export const projectLaunches = pgTable(
  'project_launches',
  {
    requestId: text('request_id').primaryKey(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    milestoneId: text('milestone_id').notNull(),
    stage: text('stage').$type<ProjectStage>().notNull(),
    attempt: integer('attempt').notNull(),
    kind: text('kind').$type<ProjectLaunchKind>().notNull(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => catalogConnections.id, { onDelete: 'cascade' }),
    /** The connection's sign-in when it was sent: T3 Code knows the id only within that sign-in. */
    credentialVersion: integer('credential_version').notNull(),
    state: text('state').$type<ProjectLaunchState>().notNull().default('sent'),
    /**
     * The call exactly as it goes out (title, brief, place, model, `clientRequestId`): a try after a restart sends the
     * same call, which T3 Code answers with the thread it already started for that id.
     */
    call: jsonb('call').$type<Record<string, unknown>>().notNull(),
    threadId: text('thread_id'),
    sentAt: ts('sent_at').notNull(),
    answeredAt: ts('answered_at'),
    endedAt: ts('ended_at'),
    /** When Whombat settled its thread in T3 Code, or found T3 Code no longer has it (`projects/settle.ts`). */
    settledAt: ts('settled_at'),
    /** When a settle of its ended thread last had to wait (the thread still at work): looked at again a minute later. */
    settleLookedAt: ts('settle_looked_at'),
  },
  (t) => [
    index('project_launches_project_idx').on(t.projectId, t.sentAt),
    uniqueIndex('project_launches_thread_idx')
      .on(t.connectionId, t.threadId)
      .where(sql`${t.threadId} is not null`),
  ],
);
export type ProjectLaunchRow = typeof projectLaunches.$inferSelect;

/**
 * A milestone's pictures (docs/decisions/archive/projects.md): what its lead sent of a screen it built or changed, before and
 * after, a design's mockup as an after alone, and the one picture Whombat drew of a before and after with its numbered
 * changes and the lead's note per number. They wait here, unsent, until the step's next word to the person carries
 * them (`toldAt`); the shots a drawn picture came from go then.
 */
export const projectShots = pgTable(
  'project_shots',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    milestoneId: text('milestone_id').notNull(),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    /**
     * The screen's name; a stage after the milestone's first keeps its screens under its own name for them
     * (`screenKey` in projects/shots.ts), so each stage has its own screens under this key.
     */
    view: text('view').notNull(),
    /** The stage that sent it (a design's mockups, a frontend's screens). */
    stage: text('stage').$type<ProjectStage>().notNull(),
    /** Its place among the milestone's screens: the order they first came in. */
    position: integer('position').notNull(),
    beforeId: text('before_id').references(() => attachments.id, { onDelete: 'set null' }),
    afterId: text('after_id').references(() => attachments.id, { onDelete: 'set null' }),
    compareId: text('compare_id').references(() => attachments.id, { onDelete: 'set null' }),
    width: integer('width'),
    height: integer('height'),
    areas: jsonb('areas').$type<CouncilAreaRow[]>().notNull().default(sql`'[]'::jsonb`),
    notes: jsonb('notes').$type<CouncilShotNote[]>().notNull().default(sql`'[]'::jsonb`),
    /** The agent's turn its pictures were offered to, for its word to the person. */
    offeredTo: text('offered_to'),
    /** When the pictures went on a message in the project's thread. */
    toldAt: ts('told_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'project_shots_pk', columns: [t.projectId, t.milestoneId, t.view] }),
    index('project_shots_project_idx').on(t.projectId),
  ],
);
export type ProjectShotRow = typeof projectShots.$inferSelect;
