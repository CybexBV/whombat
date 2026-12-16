/**
 * The agent's tools for a project (Whombat docs/decisions/archive/projects.md): starting one in the person's thread, writing
 * down what the interview found, drafting the roadmap and reading where the project stands. Spread into `MCP_TOOLS`
 * (`./mcp`); `personal: true`, and served only while projects are switched on and a T3 Code connection manages. The
 * roadmap's approval is never a tool: only the person's Go ahead on the plan card gives it, or their own `/code` message
 * when they let it go on with its recommendations.
 */
import { z } from 'zod';
import { SoftwareKindSetup } from '../domain/software.js';
import { PlanId, ProjectId } from '../ids.js';
import type { McpTool } from './mcp.js';
import { PROJECT_THREAD_MCP_TOOLS } from './mcp-project-thread.js';

export * from './mcp-project-thread.js';

/** The stages a milestone may run, always in this order. */
export const ProjectStage = z.enum(['design', 'contract', 'bugfix', 'backend', 'frontend', 'optimisation']);
export type ProjectStage = z.infer<typeof ProjectStage>;

/** The brief's fields, as the interview fills them. */
export const PROJECT_BRIEF_FIELDS = [
  'goal',
  'audience',
  'outOfScope',
  'constraints',
  'design',
  'success',
] as const;
export type ProjectBriefField = (typeof PROJECT_BRIEF_FIELDS)[number];
/**
 * The fields the roadmap waits for: what it is for and how everyone knows it worked. The rest is filled when the
 * interview found something to say, so a small change needs no answers.
 */
export const PROJECT_BRIEF_REQUIRED = ['goal', 'success'] as const satisfies readonly ProjectBriefField[];

/** Longest brief field, milestone text and summary a turn is given. */
export const PROJECT_FIELD_MAX = 2000;
export const PROJECT_SUMMARY_MAX = 1500;
/** Longest event a project's wake reads, its pictures included. */
export const PROJECT_EVENT_MAX = 2000;
/** Most milestones a roadmap has: a plan's steps. */
export const PROJECT_MILESTONES_MAX = 30;

const Refused = z.object({
  status: z.literal('refused'),
  reason: z.enum(['off', 'no_t3', 'not_found', 'missing', 'busy', 'not_now']),
  message: z.string(),
});

const Text = z.string().trim().min(1).max(PROJECT_FIELD_MAX);

/** What a turn is told of the project it works for (the project's thread, or the project's own wake). */
export const ProjectTurnContext = z.object({
  projectId: ProjectId,
  /** `interview`, `roadmap`, `running`, `paused`, `finished`, `withdrawn`. */
  state: z.string(),
  /** Councils of the steps at work (two at most, five each), whose fixes their builders own. */
  councilIds: z.array(z.string()).max(10).optional(),
  /** Where it stands in a few lines, made by Whombat and cut at `PROJECT_SUMMARY_MAX`. */
  summary: z.string().max(PROJECT_SUMMARY_MAX),
  /**
   * In the project's own wake: what woke the agent (a step landed, a hard try failed, a stall, a check-in, the end) in
   * a few lines, with the step's pictures to put on its update when there are any.
   */
  event: z.string().max(PROJECT_EVENT_MAX).nullable().optional(),
});
export type ProjectTurnContext = z.infer<typeof ProjectTurnContext>;

export const ProjectStartInput = z.object({
  /**
   * What it is, in a few of the person's words (“Invoice export redesign”): the thread takes it as its name, so the
   * thread, the project and its plan go by one name.
   */
  title: z.string().trim().min(1).max(160),
  /**
   * What success looks like, when it is clear already (a `/code` prompt that says it); kept in the brief. A `/code`
   * prompt's project without it takes “The change works as asked.”
   */
  success: Text.optional(),
});
export const ProjectStartOutput = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('started'),
    projectId: ProjectId,
    missing: z.array(z.string()),
    message: z.string(),
  }),
  Refused,
]);
export type ProjectStartOutput = z.infer<typeof ProjectStartOutput>;

export const ProjectBriefInput = z.object({
  projectId: ProjectId,
  goal: Text.optional(),
  audience: Text.optional(),
  outOfScope: Text.optional(),
  constraints: Text.optional(),
  design: Text.optional(),
  success: Text.optional(),
  /** The T3 Code project the work happens in: its title, folder or id. */
  project: z.string().trim().min(1).max(300).optional(),
  /**
   * Who builds and reviews a stage of this project, only where the person wants something other than Settings →
   * Software development (the project's summary says what Settings has): T3 Code's provider instance, model and effort.
   */
  software: z.partialRecord(ProjectStage, SoftwareKindSetup).optional(),
});
export const ProjectBriefOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), missing: z.array(z.string()), message: z.string() }),
  Refused,
]);
export type ProjectBriefOutput = z.infer<typeof ProjectBriefOutput>;

/**
 * Whether `entry` is a repo-relative file or folder path (like `apps/server/src/db/` or `package.json`), rather than
 * a prose sentence or an invalid path traversal. Pure.
 */
const SENSITIVE_PATH_RE = /^(?!\/)(?!.*\/\/)(?!.*\.\.)[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*\/?$/;
export function isValidSensitivePath(entry: string): boolean {
  const s = entry.trim();
  return s.length > 0 && s.length <= 200 && !s.startsWith('./') && SENSITIVE_PATH_RE.test(s);
}

export const ProjectMilestoneInput = z.object({
  title: z.string().trim().min(1).max(160),
  /**
   * The stages it runs, in any order (they run design, contract, bugfix, backend, frontend, optimisation). A bug fix
   * is its own stage (`bugfix`: the cause found, a test that failed before the fix), with the builder Settings has for
   * bug fixes.
   * Use `design` only for UI/screen mockups (HTML or pictures approved before `frontend`) — never for architecture
   * decisions or API specs (use `contract` or `backend` for those).
   */
  stages: z.array(ProjectStage).min(1).max(6),
  /** What “done” means for it, checked before it counts as finished. */
  doneCheck: Text,
  /** What it uses of the steps it needs (the link kept with it); null when it needs none. */
  uses: Text.nullable().optional(),
  /**
   * The earlier steps it needs landed before it starts, by number (1 is the first step). Left out: every earlier step.
   * `[]`: it starts with the first. Steps that don't need each other run at the same time, two at most.
   */
  after: z.array(z.number().int().min(1).max(PROJECT_MILESTONES_MAX)).max(PROJECT_MILESTONES_MAX).optional(),
  /**
   * The repo-relative folders or files it works in (`server/`, `android/app/`). Two steps in the same repository run
   * at the same time only when both name paths and none overlap; otherwise one waits for the other.
   */
  paths: z
    .array(
      z.string().trim().min(1).max(200).refine(isValidSensitivePath, 'A repo-relative file or folder path.'),
    )
    .max(20)
    .optional(),
  /** The older form of `after`: together with the preceding step, for independent work in two repositories. */
  parallelWithPrevious: z.boolean().optional(),
  /**
   * What the person does by hand once it is built, if anything (installing on real hardware, a week of live readings),
   * in a plain sentence: said before the Go ahead and again at the end. Whombat never waits for it.
   */
  byHand: z.string().trim().min(1).max(300).optional(),
  /** Optional T3 Code project name when this milestone runs in a different repository than the project's default. */
  project: z.string().trim().min(1).max(300).optional(),
  /** Repo-relative file or folder paths (e.g. `src/auth/` or `package.json`) that are sensitive for this milestone. */
  sensitive: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  /** For an optimisation stage: the named check whose summary prints the number and the target to meet. */
  check: z
    .object({
      name: z.string().trim().min(1).max(200),
      target: z.number(),
      better: z.enum(['lower', 'higher']),
    })
    .optional(),
  /** Big technical decisions this milestone puts to a council, named here so approving the roadmap asks for them. */
  councils: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        question: Text,
        required: z.boolean().optional(),
      }),
    )
    .max(5)
    .optional(),
});
export type ProjectMilestoneInput = z.infer<typeof ProjectMilestoneInput>;

export const ProjectRoadmapInput = z.object({
  projectId: ProjectId,
  milestones: z.array(ProjectMilestoneInput).min(1).max(PROJECT_MILESTONES_MAX),
  /** Repo-relative file or folder paths (not sentences) to add to the project's sensitive list. */
  sensitive: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
});
export const ProjectRoadmapOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('drafted'), planId: PlanId, message: z.string() }),
  Refused,
]);
export type ProjectRoadmapOutput = z.infer<typeof ProjectRoadmapOutput>;

/** One step's order: the earlier steps it needs and the folders it works in. */
export const ProjectOrderStep = z.object({
  /** The step, by number (1 is the first). */
  step: z.number().int().min(1).max(PROJECT_MILESTONES_MAX),
  /** The earlier steps it needs landed before it starts, by number; `[]` for none. */
  after: z.array(z.number().int().min(1).max(PROJECT_MILESTONES_MAX)).max(PROJECT_MILESTONES_MAX),
  /** The repo-relative folders or files it works in; left out, the ones it has stay. */
  paths: ProjectMilestoneInput.shape.paths,
});

export const ProjectOrderInput = z.object({
  projectId: ProjectId,
  steps: z.array(ProjectOrderStep).min(1).max(PROJECT_MILESTONES_MAX),
});
export const ProjectOrderOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('drafted'), message: z.string() }),
  Refused,
]);
export type ProjectOrderOutput = z.infer<typeof ProjectOrderOutput>;

export const ProjectReadInput = z.object({ projectId: ProjectId.optional() });
export const ProjectReadOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), project: ProjectTurnContext }),
  Refused,
]);
export type ProjectReadOutput = z.infer<typeof ProjectReadOutput>;

export const ProjectDecideInput = z.object({
  projectId: ProjectId,
  /** `small`: yours to take, logged with its reason. `council`: the outcome of a council the roadmap named. */
  level: z.enum(['small', 'council']),
  /** Accept a condition before finishing the named council. */
  councilId: z.string().trim().min(1).max(64).optional(),
  blocking: z.boolean().optional(),
  title: z.string().trim().min(1).max(160),
  choice: Text,
  why: Text,
});
export const ProjectDecideOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('logged'), decisionId: z.string(), message: z.string() }),
  Refused,
]);
export type ProjectDecideOutput = z.infer<typeof ProjectDecideOutput>;

export const ProjectAskInput = z.object({
  projectId: ProjectId,
  /** A product choice only the person makes, in one plain sentence. */
  question: z.string().trim().min(1).max(500),
  /** What you recommend, and why, in a line. */
  recommendation: z.string().trim().min(1).max(500),
});
export const ProjectAskOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('queued'), questionId: z.string(), message: z.string() }),
  Refused,
]);
export type ProjectAskOutput = z.infer<typeof ProjectAskOutput>;

export const ProjectAnswerInput = z.object({
  projectId: ProjectId,
  questionId: z.string().min(1).max(64),
  /** The person's answer, in their words or as the choice they took. */
  answer: z.string().trim().min(1).max(1000),
});
export const ProjectAnswerOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), open: z.number().int(), message: z.string() }),
  Refused,
]);
export type ProjectAnswerOutput = z.infer<typeof ProjectAnswerOutput>;

export const ProjectPauseInput = z.object({
  projectId: ProjectId,
  /** true: pause it, keeping everything; false: let it go on from where it was. */
  pause: z.boolean(),
});
export const ProjectPauseOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ok'), state: z.string(), message: z.string() }),
  Refused,
]);
export type ProjectPauseOutput = z.infer<typeof ProjectPauseOutput>;

export const ProjectLandedInput = z.object({
  projectId: ProjectId,
  /** 1-based step number on the roadmap (defaults to the first unfinished step). */
  step: z.number().int().min(1).max(PROJECT_MILESTONES_MAX).optional(),
  /** Commit SHA already on the repository’s default branch that landed this step’s work. */
  commit: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{7,64}$/i),
  /** Short reason why this step was landed outside Whombat’s gate (logged as the person’s decision). */
  why: z.string().trim().min(1).max(500),
});
export const ProjectLandedOutput = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    step: z.number().int(),
    milestoneState: z.enum(['landed', 'done']),
    projectState: z.string(),
    commit: z.string(),
    message: z.string(),
  }),
  Refused,
]);
export type ProjectLandedOutput = z.infer<typeof ProjectLandedOutput>;

export const PROJECT_MCP_TOOLS = {
  project_start: {
    name: 'project_start',
    title: 'Start a project',
    description:
      'Starts a project in this thread, under a short name of a few words that the thread takes too: any change to code while software development is on, or work the person asks to run as one, which Whombat runs through T3 Code from a brief to Beta. Works in the person’s own turn, or when a council they asked for wraps up; elsewhere it is refused, and then never say it started. For a small, clear change keep your recommendation with project_brief and start the read-only look in the same turn; otherwise interview first: every open choice at once, each with your suggestion and one quick reply to take them all; then the roadmap. For the person’s /code prompt sent to be merged, Whombat takes the brief from the prompt: no interview and no look, draft its one step with project_roadmap right after.',
    input: ProjectStartInput,
    output: ProjectStartOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectStartInput, typeof ProjectStartOutput> & { personal: true },
  project_brief: {
    name: 'project_brief',
    title: 'Write down the project’s brief',
    description:
      'Keeps what the interview found: the goal, who it is for, what is out of scope, constraints, the design direction, how success is measured, and the T3 Code project. Say only what you learned; it answers what is still missing.',
    input: ProjectBriefInput,
    output: ProjectBriefOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectBriefInput, typeof ProjectBriefOutput> & { personal: true },
  project_roadmap: {
    name: 'project_roadmap',
    title: 'Draft the project’s roadmap',
    description:
      'Drafts or redrafts the roadmap as the project’s plan, one milestone per step, once the brief is complete. For every council set required true if the step needs clearance to land, false for advice. Ground it in a read-only look at the repository first (not for a /code prompt: its words say what to do). Use the `design` stage only for UI/screen mockups (use `contract` or `backend` for architecture decisions and APIs), pass only repo-relative file or folder paths in `sensitive` (never sentences), and set a milestone’s `project` field when it belongs in another T3 Code repository. Give each milestone `after` (only real prerequisites by number, [] for none), explain each wait in `uses`, and list in `paths` the smallest folders or files covering its edits (e.g. apps/server/src/audit, not all apps): steps that don’t need each other run at the same time, two at most, when they are in different repositories or their paths don’t overlap. Post it as soon as it is drafted, without asking first: the person approves it with Go ahead on the plan card. After that, a change that keeps the brief and the repository goes on under their approval; only a change to either, a step in another repository or a dropped required council waits for Go ahead again.',
    input: ProjectRoadmapInput,
    output: ProjectRoadmapOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectRoadmapInput, typeof ProjectRoadmapOutput> & { personal: true },
  project_order: {
    name: 'project_order',
    title: 'Set the order of the roadmap’s steps',
    description:
      'Sets which earlier steps a step needs (`after`, by number; [] for none) and the folders it works in (`paths`), and leaves the rest of the roadmap as it is: use this to remove unnecessary waits. Verify dependencies and name precise files or feature folders covering all edits, including tests. Keep shared writes in order. A step left out keeps its order (in a roadmap without one: every earlier step); a step at work or landed needs nothing more but may be given paths. Steps that don’t need each other run at the same time, two at most, in different repositories or in folders that don’t overlap. The new order goes on under the person’s approval, with nothing for them to press.',
    input: ProjectOrderInput,
    output: ProjectOrderOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectOrderInput, typeof ProjectOrderOutput> & { personal: true },
  project_decide: {
    name: 'project_decide',
    title: 'Log a project decision',
    description:
      'Logs a decision the project took, with its reason: a small one that is yours to take, or the outcome of a council the roadmap named. Before council_finish, record any condition you accept for landing with level council, its councilId, blocking true, and every required fix in choice. A product choice is the person’s: queue it with project_ask instead.',
    input: ProjectDecideInput,
    output: ProjectDecideOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectDecideInput, typeof ProjectDecideOutput> & { personal: true },
  project_ask: {
    name: 'project_ask',
    title: 'Ask the person a product choice',
    description:
      'Queues a product choice for the person with your recommendation. Whombat sends the waiting ones together, at most once a day; don’t ask them in the chat yourself.',
    input: ProjectAskInput,
    output: ProjectAskOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectAskInput, typeof ProjectAskOutput> & { personal: true },
  project_answer: {
    name: 'project_answer',
    title: 'Keep the person’s answer',
    description:
      'Keeps the person’s answer to a question Whombat sent them, as a decision of theirs. Only in their own turn, from what they said.',
    input: ProjectAnswerInput,
    output: ProjectAnswerOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectAnswerInput, typeof ProjectAnswerOutput> & { personal: true },
  project_pause: {
    name: 'project_pause',
    title: 'Pause a project or let it go on',
    description:
      'Pauses a project when the person asks (everything is kept, nothing starts), or lets a paused one go on from where it was once they say so, also after Whombat paused it and told them why. Only in their own turn.',
    input: ProjectPauseInput,
    output: ProjectPauseOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectPauseInput, typeof ProjectPauseOutput> & { personal: true },
  project_landed: {
    name: 'project_landed',
    title: 'Confirm a step already landed on the default branch',
    description:
      'Marks a project step as landed once the person confirms its work is already merged into the repository’s default branch (for example after merging a pull request by hand). Whombat verifies on GitHub that the commit is on the default branch, ends any running threads for that step, logs the person’s decision and carries on to the next step. Only in the person’s own turn.',
    input: ProjectLandedInput,
    output: ProjectLandedOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectLandedInput, typeof ProjectLandedOutput> & { personal: true },
  project_read: {
    name: 'project_read',
    title: 'Read a project',
    description: 'Where a project stands: this thread’s, or the one named.',
    input: ProjectReadInput,
    output: ProjectReadOutput,
    requiredKey: null,
    readOnly: true,
    personal: true,
  } satisfies McpTool<typeof ProjectReadInput, typeof ProjectReadOutput> & { personal: true },
  // Writing to a thread the person handed over: served with the project tools.
  ...PROJECT_THREAD_MCP_TOOLS,
};

export const PROJECT_TOOL_NAMES = Object.keys(PROJECT_MCP_TOOLS) as (keyof typeof PROJECT_MCP_TOOLS)[];
