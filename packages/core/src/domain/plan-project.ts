/**
 * The software project a plan is the roadmap of (Whombat docs/decisions/archive/projects.md), as the plan's card and pane show
 * it: what it is for, where it works, each step with who builds and reviews it and what came out of it, and what
 * happened when. It rides on the plan (`Plan.project`), so an app that doesn't know it shows the plan as before, and a
 * Whombat from before it sends none. What is being done right now is the project's live work (`ProjectWork`), sent
 * beside the hand-overs; this part changes only when a step moves on.
 */
import { z } from 'zod';
import { MessageId, StepId } from '../ids.js';
import { RepoFullName, Timestamp } from './common.js';
import { WorkKind } from './software.js';

/**
 * Where the project stands: its interview, its roadmap waiting for the person's Go ahead, running, paused, finished
 * (every step landed), or withdrawn.
 */
export const PLAN_PROJECT_STATES = [
  'interview',
  'roadmap',
  'running',
  'paused',
  'finished',
  'withdrawn',
] as const;
export const PlanProjectState = z.enum(PLAN_PROJECT_STATES);
export type PlanProjectState = z.infer<typeof PlanProjectState>;

/**
 * Where one step stands: not started, at work (building, being reviewed, its checks, landing), landed and waiting for
 * Beta, on Beta, done, or failed or stopped.
 */
export const PLAN_PROJECT_STEP_STATES = [
  'queued',
  'working',
  'landed',
  'inBeta',
  'done',
  'failed',
  'stopped',
] as const;
export const PlanProjectStepState = z.enum(PLAN_PROJECT_STEP_STATES);
export type PlanProjectStepState = z.infer<typeof PlanProjectStepState>;

/** The named number an optimisation step must improve, before and after. */
export const PlanProjectMeasure = z.object({
  name: z.string().min(1).max(200),
  before: z.number().nullable(),
  after: z.number().nullable(),
  target: z.number(),
  better: z.enum(['lower', 'higher']),
});
export type PlanProjectMeasure = z.infer<typeof PlanProjectMeasure>;

/** One step of the project: the plan step of the same id, with what the project keeps of it. */
export const PlanProjectStep = z.object({
  stepId: StepId,
  state: PlanProjectStepState,
  /** The kinds of work it runs, in their order. */
  kinds: z.array(WorkKind).max(8),
  /** The AI that builds it now (the stage at work, else its first); null: T3 Code's own choice. */
  builder: z.string().max(80).nullable(),
  /** The AIs that review it. */
  reviewers: z.array(z.string().max(80)).max(6),
  /** A council must agree before it lands. */
  council: z.boolean(),
  /** Its repository when it isn't the project's own. */
  repo: RepoFullName.nullable(),
  landedAt: Timestamp.nullable(),
  inBetaAt: Timestamp.nullable(),
  /** What its builder said it did, once it handed its work on. */
  summary: z.string().max(600).nullable(),
  /** The number an optimisation step improves, once it was measured. */
  measure: PlanProjectMeasure.nullable(),
  /** Its landed change on GitHub. */
  change: z.string().url().max(400).nullable(),
  /** What the person does by hand once it is built. */
  byHand: z.string().max(400).nullable(),
});
export type PlanProjectStep = z.infer<typeof PlanProjectStep>;

/** The moments a project's history names. */
export const PLAN_PROJECT_EVENTS = [
  'made',
  'approved',
  'started',
  'landed',
  'inBeta',
  'decided',
  'paused',
  'finished',
  'withdrawn',
] as const;
export const PlanProjectEventKind = z.enum(PLAN_PROJECT_EVENTS);
export type PlanProjectEventKind = z.infer<typeof PlanProjectEventKind>;

/** At most this many moments of its history a project's plan carries, the newest. */
export const PLAN_PROJECT_HISTORY_MAX = 40;

/** One moment of the project, from its record. */
export const PlanProjectEvent = z.object({
  at: Timestamp,
  kind: PlanProjectEventKind,
  /** The step's number on the plan, for a step's moment. */
  n: z.number().int().positive().nullable(),
  /** A decision's title. */
  text: z.string().max(200).nullable(),
});
export type PlanProjectEvent = z.infer<typeof PlanProjectEvent>;

export const PlanProject = z.object({
  /** The project's id: the key, never shown. */
  id: z.string().min(1).max(64),
  state: PlanProjectState,
  /** Its GitHub repository (`owner/name`). */
  repo: RepoFullName.nullable(),
  /** What it is for, in a sentence or two: what counts as done, else the start of the person's request. */
  goal: z.string().max(600).nullable(),
  /** The person's message it came from. */
  request: MessageId.nullable(),
  /** When the person said Go ahead; null before. */
  startedAt: Timestamp.nullable(),
  endedAt: Timestamp.nullable(),
  /** Its steps, in the plan's order. */
  steps: z.array(PlanProjectStep).max(30),
  /** What happened, the newest first. */
  history: z.array(PlanProjectEvent).max(PLAN_PROJECT_HISTORY_MAX),
});
export type PlanProject = z.infer<typeof PlanProject>;
