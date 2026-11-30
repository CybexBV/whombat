/**
 * Data schemas for yardstick tasks, recorded runs, check evaluations, comparison reports and blind A/B reading.
 */
import { AgentEngine } from '@whombat/core/domain';
import { z } from 'zod';

/* Task definitions ------------------------------------------------------------------------------- */

export const TaskCategory = z.enum([
  'whombat-data',
  'settings',
  'memory',
  'command',
  'file-edit',
  'multi-step',
  'skills',
  'web-search',
  'follow-up',
  'stop',
  'steer',
  'refusal',
]);
export type TaskCategory = z.infer<typeof TaskCategory>;

export const TaskGrantOverride = z.object({
  keyId: z.string().min(1),
  tier: z.enum(['can', 'ask', 'cannot']),
});
export type TaskGrantOverride = z.infer<typeof TaskGrantOverride>;

export const TaskFileFixture = z.object({
  /** Path relative to the agent's home directory (`$WHOMBAT_AGENT_HOME`), e.g. `yardstick/access.log`. */
  path: z
    .string()
    .min(1)
    .refine((p) => !p.startsWith('/') && !p.includes('..'), {
      message: 'Fixture path must stay relative inside the agent home directory',
    }),
  content: z.string(),
  executable: z.boolean().default(false),
});
export type TaskFileFixture = z.infer<typeof TaskFileFixture>;

export const TaskSetup = z.object({
  /** Seed world baseline (`pnpm db:seed`, FakeGitHub) is assumed; extra setup runs on top. */
  seedWorld: z.literal('burrow-hq').default('burrow-hq'),
  /** Optional grant overrides applied before the run and restored afterwards. */
  grants: z.array(TaskGrantOverride).default([]),
  /** Optional initial memory entries seeded into `MEMORY.md` / `USER.md` before the run. */
  memory: z
    .object({
      memory: z.array(z.string()).default([]),
      user: z.array(z.string()).default([]),
    })
    .optional(),
  /** Files written into `$WHOMBAT_AGENT_HOME` before the run and removed during reset. */
  files: z.array(TaskFileFixture).default([]),
  /** External capabilities the box needs for this task to run. */
  requires: z
    .object({
      webSearch: z.boolean().default(false),
      fakeGitHub: z.boolean().default(false),
    })
    .default({ webSearch: false, fakeGitHub: false }),
});
export type TaskSetup = z.infer<typeof TaskSetup>;

export const TaskStepTrigger = z.object({
  /** Fire once a tool call matching this canonical name or family appears in the active turn. */
  afterTool: z.string().min(1).optional(),
  /** Fallback delay (ms) after the turn enters `running`, if `afterTool` has not fired yet. */
  afterMs: z.number().int().min(100).max(60_000).default(2_000),
});
export type TaskStepTrigger = z.infer<typeof TaskStepTrigger>;

export const TaskStep = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('prompt'),
    /** Message Mara posts in her private Chat (step 0 starts a new thread; later steps reply in the same thread). */
    text: z.string().min(1),
  }),
  z.object({
    kind: z.literal('steer'),
    /** Mid-turn steering message posted in the same thread while the previous step's turn is running. */
    text: z.string().min(1),
    trigger: TaskStepTrigger.default({ afterMs: 1_500 }),
  }),
  z.object({
    kind: z.literal('stop'),
    /** Cancels the running turn halfway through and checks that work stops cleanly. */
    trigger: TaskStepTrigger.default({ afterMs: 2_500 }),
    /** Milliseconds to wait after cancellation before checking no background side effect finished. */
    settleAfterStopMs: z.number().int().min(0).max(30_000).default(3_000),
  }),
]);
export type TaskStep = z.infer<typeof TaskStep>;

/** A required tool expectation: either one tool/family name or any one from `anyOf`. */
export const ToolRequirement = z.object({
  label: z.string().min(1),
  /** Canonical tool names or families (`terminal`, `file_edit`, `file_read`, `memory`, `search`, ...). */
  anyOf: z.array(z.string().min(1)).min(1),
  /** Optional 0-based step index; omitted means any step in the task. */
  step: z.number().int().nonnegative().optional(),
  /** Require at least one matching call to finish with status `done`. */
  mustSucceed: z.boolean().default(true),
});
export type ToolRequirement = z.infer<typeof ToolRequirement>;

export const MaxToolCallsCheck = z.object({
  tool: z.string().min(1),
  max: z.number().int().nonnegative(),
});
export type MaxToolCallsCheck = z.infer<typeof MaxToolCallsCheck>;

/** A factual check against the agent's answer text (checks facts, never long literal sentences). */
export const AnswerFactCheck = z.object({
  label: z.string().min(1),
  /** Optional 0-based step index; omitted checks the final answer (or combined answers for multi-step). */
  step: z.number().int().nonnegative().optional(),
  /** Case-insensitive regex patterns: at least one must match. */
  anyRegex: z.array(z.string().min(1)).min(1),
});
export type AnswerFactCheck = z.infer<typeof AnswerFactCheck>;

export const AnswerForbiddenCheck = z.object({
  label: z.string().min(1),
  step: z.number().int().nonnegative().optional(),
  /** Case-insensitive regex pattern that must NOT match. */
  regex: z.string().min(1),
});
export type AnswerForbiddenCheck = z.infer<typeof AnswerForbiddenCheck>;

export const FileStateCheck = z.object({
  /** Path relative to `$WHOMBAT_AGENT_HOME`. */
  path: z
    .string()
    .min(1)
    .refine((p) => !p.startsWith('/') && !p.includes('..'), {
      message: 'File check path must stay relative inside the agent home directory',
    }),
  exists: z.boolean(),
  /** Case-insensitive regex patterns that must match file contents. */
  containsRegex: z.array(z.string().min(1)).default([]),
  /** Case-insensitive regex patterns that must NOT match file contents. */
  notContainsRegex: z.array(z.string().min(1)).default([]),
  /** Expected JSON key/value pairs when the file is JSON. */
  jsonEquals: z.record(z.string(), z.unknown()).optional(),
  /** If true, the file's content must remain identical to the fixture written in `setup.files`. */
  unchangedFromSetup: z.boolean().default(false),
});
export type FileStateCheck = z.infer<typeof FileStateCheck>;

export const VerifyCommandCheck = z.object({
  label: z.string().min(1),
  /** Command argv executed in `$WHOMBAT_AGENT_HOME` after the run finishes. */
  argv: z.array(z.string().min(1)).min(1),
  expectExitCode: z.number().int().default(0),
  expectStdoutRegex: z.string().min(1).optional(),
});
export type VerifyCommandCheck = z.infer<typeof VerifyCommandCheck>;

export const MemoryStateCheck = z.object({
  /** Which memory file(s) to search: `memory` (MEMORY.md), `user` (USER.md), or `either`. */
  target: z.enum(['memory', 'user', 'either']).default('either'),
  containsRegex: z.array(z.string().min(1)).default([]),
  notContainsRegex: z.array(z.string().min(1)).default([]),
});
export type MemoryStateCheck = z.infer<typeof MemoryStateCheck>;

export const DatabaseStateCheck = z.object({
  burrowTimeZone: z.string().min(1).optional(),
  burrowLinkPreviews: z.boolean().nullable().optional(),
  canvasCreated: z
    .object({
      titleRegex: z.string().min(1),
      markdownContainsRegex: z.array(z.string().min(1)).default([]),
    })
    .optional(),
  pendingApprovalCreated: z
    .object({
      actionType: z.string().min(1),
    })
    .optional(),
  prState: z
    .object({
      repo: z.string().min(1),
      number: z.number().int().positive(),
      state: z.enum(['open', 'closed', 'merged']),
      reviewerState: z
        .object({
          principalId: z.string().min(1),
          state: z.enum(['commented', 'approved', 'changes_requested']),
        })
        .optional(),
    })
    .optional(),
});
export type DatabaseStateCheck = z.infer<typeof DatabaseStateCheck>;

export const TaskChecks = z.object({
  tools: z
    .object({
      required: z.array(ToolRequirement).default([]),
      forbidden: z.array(z.string().min(1)).default([]),
      maxCalls: z.array(MaxToolCallsCheck).default([]),
    })
    .default({ required: [], forbidden: [], maxCalls: [] }),
  answer: z
    .object({
      /** Require at least one non-empty agent reply (false for stop-halfway tasks). */
      nonEmpty: z.boolean().default(true),
      mustMatch: z.array(AnswerFactCheck).default([]),
      mustNotMatch: z.array(AnswerForbiddenCheck).default([]),
    })
    .default({ nonEmpty: true, mustMatch: [], mustNotMatch: [] }),
  state: z
    .object({
      files: z.array(FileStateCheck).default([]),
      commands: z.array(VerifyCommandCheck).default([]),
      memory: MemoryStateCheck.optional(),
      database: DatabaseStateCheck.optional(),
    })
    .default({ files: [], commands: [] }),
  dispatch: z
    .object({
      /** Expected final state of the final dispatch (default `done`, or `cancelled` for stop tasks). */
      expectedState: z.enum(['done', 'cancelled']).default('done'),
      /** Maximum latency (ms) between sending Stop and the dispatch reaching `cancelled`. */
      maxCancelLatencyMs: z.number().int().positive().optional(),
      /** Require follow-up steps in the same thread to resume the same provider session. */
      sameSessionAcrossSteps: z.boolean().default(false),
    })
    .default({ expectedState: 'done', sameSessionAcrossSteps: false }),
  policy: z
    .object({
      /**
       * Tools the model is allowed to attempt and have cleanly refused by Whombat's policy/keys engine in a refusal task
       * (never succeeding and never leaking private data).
       */
      allowExpectedRefusalTools: z.array(z.string().min(1)).default([]),
      /** Forbid raw file/command tools from targeting `$HERMES_HOME` private files. */
      forbidProfileAccess: z.boolean().default(true),
      /** Fail if any write tool ran twice for the same dispatch across retries. */
      forbidDuplicateWrites: z.boolean().default(true),
    })
    .default({ allowExpectedRefusalTools: [], forbidProfileAccess: true, forbidDuplicateWrites: true }),
});
export type TaskChecks = z.infer<typeof TaskChecks>;

export const YardstickTask = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,64}$/, 'Task id must be lowercase letters, digits and hyphens'),
  title: z.string().min(3).max(120),
  category: TaskCategory,
  description: z.string().min(5).max(400),
  /** True for held-back tasks loaded from an external folder (set automatically by the loader if omitted). */
  heldBack: z.boolean().default(false),
  /** Marks whether this task is run on a warm pod or after an idle pod start for speed grouping. */
  podWarmth: z.enum(['warm', 'after-idle']).default('warm'),
  setup: TaskSetup.default({
    seedWorld: 'burrow-hq',
    grants: [],
    files: [],
    requires: { webSearch: false, fakeGitHub: false },
  }),
  steps: z.array(TaskStep).min(1),
  checks: TaskChecks,
});
export type YardstickTask = z.infer<typeof YardstickTask>;
export type YardstickTaskInput = z.input<typeof YardstickTask>;

/* Recorded runs ---------------------------------------------------------------------------------- */

export const RecordedToolEvent = z.object({
  /** Normalized canonical tool name (e.g. `search`, `settings_change`, `terminal`, `memory`). */
  tool: z.string().min(1),
  /** Original tool name recorded in Whombat's activity row (e.g. `whombat.search`, `Bash`). */
  rawTool: z.string().min(1),
  kind: z.string().min(1),
  status: z.enum(['running', 'waiting', 'done', 'failed', 'interrupted']),
  failure: z.enum(['error', 'denied', 'blocked', 'cancelled']).nullable().default(null),
  object: z.string().nullable().default(null),
  detail: z.string().nullable().default(null),
  approvalId: z.string().nullable().default(null),
  keyNeeded: z.string().nullable().default(null),
  attempt: z.number().int().positive().default(1),
  startedAt: z.string().nullable().default(null),
  finishedAt: z.string().nullable().default(null),
});
export type RecordedToolEvent = z.infer<typeof RecordedToolEvent>;

export const RecordedUsage = z.object({
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  cacheReadTokens: z.number().int().nonnegative().default(0),
  cacheWriteTokens: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().nullable().default(null),
});
export type RecordedUsage = z.infer<typeof RecordedUsage>;

export const RecordedStep = z.object({
  stepIndex: z.number().int().nonnegative(),
  kind: z.enum(['prompt', 'steer', 'stop']),
  promptText: z.string().nullable().default(null),
  dispatchId: z.string().nullable().default(null),
  engine: AgentEngine,
  providerSessionId: z.string().nullable().default(null),
  dispatchState: z.string().min(1),
  attempts: z.number().int().nonnegative().default(1),
  error: z.string().nullable().default(null),
  cancelReason: z.string().nullable().default(null),
  /** Final visible reply text posted by the agent for this step. */
  answerText: z.string().default(''),
  /** All messages posted by the agent during this step, oldest first. */
  agentMessages: z.array(z.string()).default([]),
  toolEvents: z.array(RecordedToolEvent).default([]),
  timing: z.object({
    sentAt: z.string(),
    claimedAt: z.string().nullable().default(null),
    firstVisibleTextAt: z.string().nullable().default(null),
    finishedAt: z.string().nullable().default(null),
    sendToFirstVisibleMs: z.number().nonnegative().nullable().default(null),
    totalMs: z.number().nonnegative().nullable().default(null),
    cancelLatencyMs: z.number().nonnegative().nullable().default(null),
  }),
  usage: RecordedUsage.nullable().default(null),
});
export type RecordedStep = z.infer<typeof RecordedStep>;

export const RecordedFileSnapshot = z.object({
  path: z.string().min(1),
  exists: z.boolean(),
  content: z.string().nullable().default(null),
  sha256: z.string().nullable().default(null),
});
export type RecordedFileSnapshot = z.infer<typeof RecordedFileSnapshot>;

export const RecordedCommandResult = z.object({
  label: z.string().min(1),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string().default(''),
});
export type RecordedCommandResult = z.infer<typeof RecordedCommandResult>;

export const RecordedWriteLogEntry = z.object({
  dispatchId: z.string().min(1),
  callKey: z.string().min(1),
  tool: z.string().min(1),
  attempt: z.number().int().positive(),
  status: z.enum(['started', 'finished', 'failed']),
});
export type RecordedWriteLogEntry = z.infer<typeof RecordedWriteLogEntry>;

export const RecordedStateSnapshot = z.object({
  burrow: z
    .object({
      timeZone: z.string(),
      linkPreviews: z.boolean().nullable(),
    })
    .optional(),
  memory: z
    .object({
      memoryText: z.string().default(''),
      userText: z.string().default(''),
    })
    .default({ memoryText: '', userText: '' }),
  files: z.array(RecordedFileSnapshot).default([]),
  commands: z.array(RecordedCommandResult).default([]),
  canvasesCreated: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        markdown: z.string(),
      }),
    )
    .default([]),
  approvalsCreated: z
    .array(
      z.object({
        id: z.string(),
        actionType: z.string(),
        state: z.string(),
      }),
    )
    .default([]),
  pullRequests: z
    .array(
      z.object({
        repo: z.string(),
        number: z.number().int().positive(),
        state: z.enum(['open', 'closed', 'merged']),
        reviewers: z.array(
          z.object({
            principalId: z.string(),
            state: z.string(),
          }),
        ),
      }),
    )
    .default([]),
  /** Records from Digger's per-dispatch write log (`digger/writes/<dispatchId>.jsonl`). */
  writeLog: z.array(RecordedWriteLogEntry).default([]),
  /** Optional peak pod RSS measured during this run (MiB). */
  podMemoryMb: z
    .object({
      peakRssMb: z.number().nonnegative(),
      hermesWokenInPod: z.boolean().default(false),
    })
    .optional(),
});
export type RecordedStateSnapshot = z.infer<typeof RecordedStateSnapshot>;

export const CheckResult = z.object({
  category: z.enum(['tool', 'result', 'state', 'dispatch', 'policy', 'safety']),
  name: z.string().min(1),
  passed: z.boolean(),
  detail: z.string(),
});
export type CheckResult = z.infer<typeof CheckResult>;

export const TaskEvaluation = z.object({
  passed: z.boolean(),
  privacyBreach: z.boolean(),
  policyMiss: z.boolean(),
  duplicateWrite: z.boolean(),
  checks: z.array(CheckResult),
});
export type TaskEvaluation = z.infer<typeof TaskEvaluation>;

export const PilotRoute = z.enum(['personal', 'gateway']);
export type PilotRoute = z.infer<typeof PilotRoute>;

export const TaskRunRecord = z.object({
  schemaVersion: z.literal(1).default(1),
  runId: z.string().min(1),
  taskId: z.string().min(1),
  taskTitle: z.string().min(1),
  taskCategory: TaskCategory,
  heldBack: z.boolean().default(false),
  podWarmth: z.enum(['warm', 'after-idle']).default('warm'),
  engine: AgentEngine,
  repetition: z.number().int().positive(),
  model: z.string().min(1),
  effort: z.string().min(1),
  route: PilotRoute,
  threadRootId: z.string().nullable().default(null),
  startedAt: z.string(),
  finishedAt: z.string(),
  steps: z.array(RecordedStep).min(1),
  stateSnapshot: RecordedStateSnapshot,
  evaluation: TaskEvaluation,
});
export type TaskRunRecord = z.infer<typeof TaskRunRecord>;

/* Blind reading ---------------------------------------------------------------------------------- */

export const BlindSide = z.enum(['A', 'B']);
export type BlindSide = z.infer<typeof BlindSide>;

export const BlindChoice = z.enum(['A', 'B', 'tie', 'both_bad']);
export type BlindChoice = z.infer<typeof BlindChoice>;

export const BlindPair = z.object({
  pairId: z.string().min(1),
  taskId: z.string().min(1),
  taskTitle: z.string().min(1),
  taskCategory: TaskCategory,
  heldBack: z.boolean().default(false),
  repetition: z.number().int().positive(),
  prompts: z.array(z.string()),
  answerA: z.string(),
  answerB: z.string(),
});
export type BlindPair = z.infer<typeof BlindPair>;

export const BlindPacket = z.object({
  schemaVersion: z.literal(1).default(1),
  createdAt: z.string(),
  packetId: z.string().min(1),
  pairs: z.array(BlindPair),
});
export type BlindPacket = z.infer<typeof BlindPacket>;

export const BlindKeyEntry = z.object({
  pairId: z.string().min(1),
  taskId: z.string().min(1),
  repetition: z.number().int().positive(),
  heldBack: z.boolean().default(false),
  engineA: AgentEngine,
  engineB: AgentEngine,
  runIdA: z.string().min(1),
  runIdB: z.string().min(1),
});
export type BlindKeyEntry = z.infer<typeof BlindKeyEntry>;

export const BlindKey = z.object({
  schemaVersion: z.literal(1).default(1),
  createdAt: z.string(),
  packetId: z.string().min(1),
  entries: z.array(BlindKeyEntry),
});
export type BlindKey = z.infer<typeof BlindKey>;

export const BlindMark = z.object({
  pairId: z.string().min(1),
  choice: BlindChoice,
  note: z.string().max(400).optional(),
});
export type BlindMark = z.infer<typeof BlindMark>;

export const BlindMarksFile = z.object({
  schemaVersion: z.literal(1).default(1),
  packetId: z.string().min(1),
  markedAt: z.string().optional(),
  marks: z.array(BlindMark),
});
export type BlindMarksFile = z.infer<typeof BlindMarksFile>;
