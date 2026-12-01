/**
 * Subagent delegation tool (`delegate_task`) for Digger.
 *
 * Matches Hermes's inline `delegate_task` contract: spawns one or more isolated child `runDiggerLoop`
 * runs with their own goal, context, ephemeral session and model-call cap, restricted to a subset of
 * the parent turn's tools (never widening permissions, never allowing child-blocked tools, and never
 * offering `delegate_task` beyond the nesting depth limit). Children run under the parent's fail-closed
 * policy and keyed asks, abort immediately on parent Stop, record their write-capable tool calls in the
 * parent dispatch's durable write record, roll their token/cost usage into the parent turn, and return
 * only their final summary to the parent.
 */
import { randomBytes } from 'node:crypto';
import { runDiggerLoop } from '../loop/runner.js';
import type {
  BeforeToolCallHook,
  DiggerLoopResult,
  LoopTool,
  LoopToolContext,
  LoopToolResult,
  LoopTurnEvent,
  LoopTurnUsage,
} from '../loop/types.js';
import type { ModelEffort, ModelMessage, ModelReasoningOptions, ModelTransport } from '../model/types.js';
import { createDiggerSessionId, DiggerSession, SessionStore } from '../session/store.js';
import type { AppendMessageOptions, SessionMessageEntry } from '../session/types.js';
import { writeLabelForTool } from '../tool-adapter.js';
import { TurnUsageAccumulator } from '../usage/index.js';
import {
  type RecordWriteResultInput,
  type RecordWriteStartInput,
  WriteRecordStore,
} from '../writes/store.js';
import {
  DELEGATED_WRITE_CALL_ID_PREFIX,
  type WriteRecordInspection,
  type WriteResultEntry,
  type WriteStartEntry,
} from '../writes/types.js';
import type { RaiseAsk } from './asks';
import { makeToolResult } from './output';
import { compileToolPolicy, NOBODY_ASKED, NOT_ASKED } from './policy';
import type {
  CompiledToolPolicy,
  DiggerTool,
  JsonSchema,
  Sandbox,
  ToolContext,
  ToolPolicyInput,
} from './types';
import { toolResultModelContent } from './vision';
import { noopWriteRecorder } from './writes';

/** Canonical tool name matching Whombat's policy rules and Hermes's delegation tool. */
export const DELEGATE_TASK_TOOL = 'delegate_task';

/**
 * Maximum nesting depth by default (matches Hermes's `MAX_DEPTH = 1`): depth 0 (the main turn)
 * may spawn depth-1 leaf children; depth-1 children cannot delegate unless `maxDepth` is raised.
 */
export const DEFAULT_DELEGATE_MAX_DEPTH = 1;

/** Default per-child model-call budget, independent of the parent turn's own counter. */
export const DEFAULT_DELEGATE_MAX_MODEL_CALLS = 50;

/** Default maximum tasks accepted in a single `delegate_task` batch call. */
export const DEFAULT_DELEGATE_MAX_CONCURRENT_CHILDREN = 10;

/** Default maximum characters kept per child summary before head+tail trimming. */
export const DEFAULT_DELEGATE_MAX_SUMMARY_CHARS = 24_000;

/**
 * How long Stop waits for a delegate run to wind down. On Stop each child waits for its own tool's clean-up (a command
 * gets SIGTERM, a 3 s grace, then SIGKILL, and Stop waits up to 4 s for it), so the run needs a little longer than that.
 */
export const DELEGATE_ABORT_GRACE_MS = 5_000;

/** Browser tools all act on the turn's one browser page. */
const BROWSER_TOOL_PREFIX = 'browser_';

/**
 * Tools a delegated child may never hold, regardless of what the parent turn has.
 * `delegate_task` itself is gated separately by depth (`childDepth < maxDepth`) and policy.
 */
export const DELEGATE_BLOCKED_TOOLS: ReadonlySet<string> = new Set([
  'clarify',
  'memory',
  'send_message',
  'cronjob_manage',
  'desktop_project',
  'Agent',
  'Task',
]);

export interface DelegateTaskSpec {
  readonly goal: string;
  readonly context?: string;
  /** Optional narrowing list of tool names the child may use (always intersected with parent tools). */
  readonly tools?: readonly string[];
}

export type DelegateTaskStatus = 'completed' | 'interrupted' | 'max_model_calls' | 'error';

export interface DelegateTaskEntry {
  readonly task_index: number;
  readonly status: DelegateTaskStatus;
  readonly summary: string | null;
  readonly error?: string;
  readonly summary_truncated?: boolean;
}

export interface DelegateChildEventMeta {
  readonly subagentId: string;
  readonly taskIndex: number;
  readonly depth: number;
}

export interface DelegateToolOptions {
  /** Model transport used by child runs (shared with the parent turn). */
  transport: ModelTransport;
  /** Durable per-dispatch write store shared with the parent turn. */
  writeStore: WriteRecordStore;
  /** Model id for child runs (inherited from the parent turn). */
  model: string;
  /**
   * Tools available in the parent turn (or a getter returning the current list).
   * Children always receive a subset of these, minus blocked/disallowed tools.
   */
  parentTools: readonly LoopTool[] | (() => readonly LoopTool[]);
  /** Parent turn's fail-closed tool policy (raw or compiled); missing or invalid fails closed. */
  policy: CompiledToolPolicy | ToolPolicyInput | null | undefined;
  /** Parent turn's keyed-ask callback (`web.browse`, `browser.use`). */
  ask?: RaiseAsk;
  /** Working directory for policy path evaluation and workspace guidance. */
  cwd: string;
  /** Agent home used to expand `~` in policy path rules (`WHOMBAT_COMMANDS_HOME`). */
  commandsHome?: string;
  /** Profile root (`$HERMES_HOME`) for policy path expansion when raw policy input is passed. */
  hermesHome?: string;
  /** Environment snapshot for policy path expansion when raw policy input is passed. */
  env?: Readonly<NodeJS.ProcessEnv>;
  /** Parent sandbox posture (`read-only` prevents workspace-write tools in children too). */
  sandbox?: Sandbox;
  /** Optional parent `beforeToolCall` hook chained after policy and keyed-ask evaluation. */
  beforeToolCall?: BeforeToolCallHook;
  /** Optional read-only allowlist passed to child `runDiggerLoop` runs. */
  readOnlyAllowlist?: ReadonlySet<string>;
  /** Reasoning effort inherited by children. */
  effort?: ModelEffort;
  reasoning?: ModelReasoningOptions;
  maxTokens?: number;
  timeoutMs?: number;
  /** Per-child model-call cap (default 50). */
  maxModelCalls?: number;
  /** Maximum nesting depth (default 1: parent depth 0 spawns leaf children at depth 1). */
  maxDepth?: number;
  /** Current nesting depth of the agent holding this tool (default 0). */
  depth?: number;
  /** Maximum tasks in one batch call (default 10). */
  maxConcurrentChildren?: number;
  /** Maximum characters kept per child summary before trimming (default 24,000). */
  maxSummaryChars?: number;
  /** Additional tool names blocked for children beyond `DELEGATE_BLOCKED_TOOLS`. */
  blockedTools?: ReadonlySet<string>;
  /** Optional custom system prompt preamble prepended to the child's instructions. */
  childSystemPrompt?: string;
  /**
   * Optional observer notified as each direct child finishes with its usage.
   * `runDiggerLoop` automatically folds returned `LoopToolResult.usage` into the parent turn total.
   */
  onUsage?: (usage: LoopTurnUsage) => void;
  /** Optional observer for child loop events (never forwarded into the parent turn's event stream). */
  onChildEvent?: (event: LoopTurnEvent, meta: DelegateChildEventMeta) => void;
  /** Clock override for deterministic tests. */
  now?: () => number;
  /**
   * The queue browser calls wait in, shared with the delegate run that started this one so nested children take
   * turns on the page with their parent's siblings. Left out, each delegate run makes its own.
   */
  browserQueue?: CallQueue;
}

export interface DelegateDiggerToolOptions {
  transport: ModelTransport;
  writeStore: WriteRecordStore;
  model: string;
  /** Returns the parent turn's current `DiggerTool` list (for example `() => registry.availableTools()`). */
  parentTools: readonly DiggerTool[] | (() => readonly DiggerTool[]);
  beforeToolCall?: BeforeToolCallHook;
  readOnlyAllowlist?: ReadonlySet<string>;
  effort?: ModelEffort;
  reasoning?: ModelReasoningOptions;
  maxTokens?: number;
  timeoutMs?: number;
  maxModelCalls?: number;
  maxDepth?: number;
  depth?: number;
  maxConcurrentChildren?: number;
  maxSummaryChars?: number;
  blockedTools?: ReadonlySet<string>;
  childSystemPrompt?: string;
  onUsage?: (usage: LoopTurnUsage) => void;
  onChildEvent?: (event: LoopTurnEvent, meta: DelegateChildEventMeta) => void;
  now?: () => number;
}

/** Symbol-keyed metadata attached to adapted tools so read-only sandbox checks stay accurate. */
const REQUIRES_WORKSPACE_WRITE = Symbol('digger.requiresWorkspaceWrite');

interface AdaptedLoopTool extends LoopTool {
  readonly [REQUIRES_WORKSPACE_WRITE]?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWorkspaceWriteTool(tool: LoopTool): boolean {
  if (tool.category === 'edit') return true;
  if ((tool as AdaptedLoopTool)[REQUIRES_WORKSPACE_WRITE] === true) return true;
  const candidate = tool as unknown as { requiresWorkspaceWrite?: unknown };
  return candidate.requiresWorkspaceWrite === true;
}

/** Runs calls one at a time, in the order they arrive. */
export interface CallQueue {
  /** Runs `call` once every call queued before it has finished; null when `signal` aborted while it waited. */
  run<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T | null>;
}

/** Resolves true once `turn` has come, or false as soon as `signal` aborts. */
function waitForTurn(turn: Promise<void>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => resolve(false);
    signal.addEventListener('abort', onAbort, { once: true });
    void turn.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    });
  });
}

function createCallQueue(): CallQueue {
  let tail: Promise<void> = Promise.resolve();
  return {
    async run(signal, call) {
      const before = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (!(await waitForTurn(before, signal))) {
        // A call given up while it waited still holds its place, so the calls behind it keep waiting for those ahead.
        void before.then(release);
        return null;
      }
      try {
        return await call();
      } finally {
        release();
      }
    },
  };
}

/**
 * Makes a browser tool wait its turn: the children of a delegate run share the turn's one browser page, and a call
 * that ran while another was still going would act on the other's page (its navigation, its element references).
 */
function takingTurnsOnThePage(tool: LoopTool, queue: CallQueue): LoopTool {
  return {
    ...tool,
    async run(input, ctx) {
      const result = await queue.run(ctx.signal, async () => tool.run(input, ctx));
      return result ?? { content: 'Tool call cancelled.', isError: true, outcome: { error: 'cancelled' } };
    },
  };
}

type ChildSessionState = ConstructorParameters<typeof DiggerSession>[1];

/**
 * In-memory `SessionStore` for delegated children so ephemeral subagent transcripts never write
 * files into `<profile>/digger/sessions/` or appear in the person's session list.
 */
class EphemeralChildSessionStore extends SessionStore {
  readonly #clock: () => number;

  constructor(now: () => number = Date.now) {
    super('', { now });
    this.#clock = now;
  }

  override async create(explicitId?: string): Promise<DiggerSession> {
    const id = explicitId ?? createDiggerSessionId();
    const state: ChildSessionState = {
      id,
      createdAtMs: this.#clock(),
      entries: [],
      messages: [],
      nextSeq: 1,
      revision: 0,
      lastResumeInfo: { fromWarmCache: false, recoveredTornLine: false },
    };
    return new DiggerSession(this, state);
  }

  override async resume(): Promise<DiggerSession | null> {
    return null;
  }

  override async _appendBatch(
    state: ChildSessionState,
    messages: readonly ModelMessage[],
    options: AppendMessageOptions,
  ): Promise<readonly SessionMessageEntry[]> {
    if (messages.length === 0) return [];
    const atMs = options.atMs ?? this.#clock();
    const added: SessionMessageEntry[] = [];
    for (const message of messages) {
      const entry: SessionMessageEntry = {
        v: 1,
        type: 'message',
        seq: state.nextSeq++,
        message,
        ...(options.dispatchId !== undefined ? { dispatchId: options.dispatchId } : {}),
        atMs,
      };
      state.entries.push(entry);
      state.messages.push(message);
      added.push(entry);
    }
    return added;
  }
}

/**
 * Write-record proxy that logs every write-capable child tool call directly into the parent
 * dispatch's durable write record with a collision-free prefixed `callId` and the parent's attempt.
 */
class ChildWriteRecordStore extends WriteRecordStore {
  readonly #parent: WriteRecordStore;
  readonly #parentDispatchId: string;
  readonly #parentAttempt: number;
  readonly #callIdPrefix: string;

  constructor(
    parent: WriteRecordStore,
    parentDispatchId: string,
    parentAttempt: number,
    callIdPrefix: string,
  ) {
    super(parent.profileDir);
    this.#parent = parent;
    this.#parentDispatchId = parentDispatchId;
    this.#parentAttempt = parentAttempt;
    this.#callIdPrefix = callIdPrefix;
  }

  override pathFor(dispatchId: string): string {
    return this.#parent.pathFor(dispatchId);
  }

  override recordStart(_dispatchId: string, input: RecordWriteStartInput): Promise<WriteStartEntry> {
    return this.#parent.recordStart(this.#parentDispatchId, {
      ...input,
      callId: `${this.#callIdPrefix}:${input.callId}`,
      attempt: this.#parentAttempt,
    });
  }

  override recordResult(_dispatchId: string, input: RecordWriteResultInput): Promise<WriteResultEntry> {
    return this.#parent.recordResult(this.#parentDispatchId, {
      ...input,
      callId: `${this.#callIdPrefix}:${input.callId}`,
      attempt: this.#parentAttempt,
    });
  }

  override inspect(dispatchId: string): Promise<WriteRecordInspection> {
    return this.#parent.inspect(dispatchId);
  }
}

function parseOptionalStringArray(
  value: unknown,
  label: string,
): { ok: true; value: string[] | undefined } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (!Array.isArray(value)) {
    return { ok: false, error: `${label} must be an array of tool names.` };
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      return { ok: false, error: `${label} entries must be non-empty strings.` };
    }
    out.push(item.trim());
  }
  return { ok: true, value: out };
}

/** Validates and normalizes `delegate_task` arguments (both `tasks: [...]` and single-task `goal` forms). */
export function parseDelegateInput(
  input: unknown,
  maxConcurrentChildren: number = DEFAULT_DELEGATE_MAX_CONCURRENT_CHILDREN,
): { ok: true; tasks: DelegateTaskSpec[] } | { ok: false; error: string } {
  if (!isPlainObject(input)) {
    return { ok: false, error: 'delegate_task expects an object with tasks or a goal.' };
  }

  const rawTasks = input.tasks;
  const rawGoal = input.goal;
  const rawContext = input.context;

  if (rawTasks !== undefined && rawTasks !== null) {
    if (!Array.isArray(rawTasks)) {
      return { ok: false, error: 'tasks must be an array of task objects.' };
    }
    if (rawTasks.length > 0) {
      if (rawTasks.length > maxConcurrentChildren) {
        return {
          ok: false,
          error: `Too many delegated tasks (${rawTasks.length}): at most ${maxConcurrentChildren} may run in one call.`,
        };
      }
      const parsed: DelegateTaskSpec[] = [];
      for (let i = 0; i < rawTasks.length; i++) {
        const entry = rawTasks[i];
        if (!isPlainObject(entry)) {
          return { ok: false, error: `Task ${i} must be an object with a goal.` };
        }
        if (typeof entry.goal !== 'string' || !entry.goal.trim()) {
          return { ok: false, error: `Task ${i} requires a non-empty goal.` };
        }
        if (entry.context !== undefined && entry.context !== null && typeof entry.context !== 'string') {
          return { ok: false, error: `Task ${i} context must be a string.` };
        }
        const toolsCheck = parseOptionalStringArray(entry.tools, `Task ${i} tools`);
        if (!toolsCheck.ok) return toolsCheck;
        const context = typeof entry.context === 'string' && entry.context.trim() ? entry.context : undefined;
        parsed.push({
          goal: entry.goal.trim(),
          ...(context !== undefined ? { context } : {}),
          ...(toolsCheck.value !== undefined ? { tools: toolsCheck.value } : {}),
        });
      }
      return { ok: true, tasks: parsed };
    }
  }

  if (typeof rawGoal === 'string' && rawGoal.trim()) {
    if (rawContext !== undefined && rawContext !== null && typeof rawContext !== 'string') {
      return { ok: false, error: 'context must be a string.' };
    }
    const toolsCheck = parseOptionalStringArray(input.tools, 'tools');
    if (!toolsCheck.ok) return toolsCheck;
    const context = typeof rawContext === 'string' && rawContext.trim() ? rawContext : undefined;
    return {
      ok: true,
      tasks: [
        {
          goal: rawGoal.trim(),
          ...(context !== undefined ? { context } : {}),
          ...(toolsCheck.value !== undefined ? { tools: toolsCheck.value } : {}),
        },
      ],
    };
  }

  return {
    ok: false,
    error: 'Provide either tasks: [{ goal, context? }] or a top-level goal.',
  };
}

/** Builds the focused system prompt for a delegated child run. */
export function buildChildSystemPrompt(options: {
  cwd?: string;
  canDelegate: boolean;
  customPrompt?: string;
}): string {
  const parts: string[] = [];
  if (options.customPrompt?.trim()) {
    parts.push(options.customPrompt.trim());
  }
  parts.push(
    'You are a focused subagent completing one delegated task for the parent assistant. ' +
      'You do not see the parent conversation; rely on the goal, context, and the tools available to you.',
  );
  if (options.cwd?.trim()) {
    parts.push(`Working directory: ${options.cwd.trim()}`);
  }
  parts.push(
    'When finished, reply with a concise, plain-English summary covering:\n' +
      '- What you did and what you found\n' +
      '- Any files created or changed\n' +
      '- Any issues or blockers encountered\n\n' +
      'Only your final summary returns to the parent; keep it tight and lead with the outcome.',
  );
  if (options.canDelegate) {
    parts.push('You may use delegate_task to split independent subtasks if needed.');
  }
  return parts.join('\n\n');
}

/** Builds the child's first user message from its goal and optional background context. */
export function buildChildGoalPrompt(task: DelegateTaskSpec): string {
  if (!task.context?.trim()) {
    return `Goal: ${task.goal}`;
  }
  return `Goal: ${task.goal}\n\nContext:\n${task.context.trim()}`;
}

/** Caps an overlong child summary to a head+tail window so a child cannot overflow parent context. */
export function trimChildSummary(
  summary: string,
  maxChars: number = DEFAULT_DELEGATE_MAX_SUMMARY_CHARS,
): { text: string; truncated: boolean } {
  if (maxChars <= 0 || summary.length <= maxChars) {
    return { text: summary, truncated: false };
  }
  const headBudget = Math.max(1, Math.floor(maxChars * 0.75));
  const tailBudget = Math.max(1, maxChars - headBudget);
  let head = summary.slice(0, headBudget);
  let tail = summary.slice(-tailBudget);
  const headNl = head.lastIndexOf('\n');
  if (headNl > headBudget * 0.5) head = head.slice(0, headNl);
  const tailNl = tail.indexOf('\n');
  if (tailNl >= 0 && tailNl < tailBudget * 0.5) tail = tail.slice(tailNl + 1);
  return {
    text: `${head}\n\n[... summary trimmed (${summary.length} chars total) ...]\n\n${tail}`,
    truncated: true,
  };
}

export interface FilterChildToolsOptions {
  parentTools: readonly LoopTool[];
  policy: CompiledToolPolicy;
  sandbox?: Sandbox;
  blockedTools?: ReadonlySet<string>;
  requestedTools?: readonly string[];
}

/**
 * Computes the strictly restricted tool list for a child run:
 * - starts only from `parentTools` (a child can never gain a tool the parent lacks);
 * - removes `DELEGATE_BLOCKED_TOOLS`, `delegate_task` (handled separately by depth), and `blockedTools`;
 * - removes tools disallowed by the parent's fail-closed policy;
 * - removes workspace-write tools in a `read-only` sandbox;
 * - if `requestedTools` is given, intersects with that list.
 */
export function filterChildTools(options: FilterChildToolsOptions): LoopTool[] {
  const requestedSet = options.requestedTools ? new Set(options.requestedTools) : null;
  const seen = new Set<string>();
  const out: LoopTool[] = [];

  for (const tool of options.parentTools) {
    if (seen.has(tool.name)) continue;
    if (tool.name === DELEGATE_TASK_TOOL) continue;
    if (DELEGATE_BLOCKED_TOOLS.has(tool.name)) continue;
    if (options.blockedTools?.has(tool.name)) continue;
    if (!options.policy.canAllowTool(tool.name)) continue;
    if (options.sandbox === 'read-only' && isWorkspaceWriteTool(tool)) continue;
    if (requestedSet && !requestedSet.has(tool.name)) continue;
    seen.add(tool.name);
    out.push(tool);
  }

  return out;
}

export interface BuildDelegateBeforeToolCallOptions {
  policy: CompiledToolPolicy;
  ask?: RaiseAsk;
  cwd: string;
  commandsHome?: string;
  sandbox?: Sandbox;
  blockedTools?: ReadonlySet<string>;
  allowNestedDelegate: boolean;
  parentBeforeToolCall?: BeforeToolCallHook;
}

/**
 * Builds the fail-closed `BeforeToolCallHook` enforced on every tool call inside a delegated child:
 * enforces blocked-tool and depth guards, read-only sandbox, parent tool policy, parent keyed asks,
 * and any parent `beforeToolCall` hook.
 */
export function buildDelegateBeforeToolCall(options: BuildDelegateBeforeToolCallOptions): BeforeToolCallHook {
  return async (call, tool, ctx) => {
    if (ctx.signal.aborted) {
      return { allow: false, reason: 'Tool call cancelled.', errorKind: 'cancelled' };
    }

    if (
      DELEGATE_BLOCKED_TOOLS.has(call.name) ||
      options.blockedTools?.has(call.name) ||
      (call.name === DELEGATE_TASK_TOOL && !options.allowNestedDelegate)
    ) {
      return {
        allow: false,
        reason: `Tool "${call.name}" is not available to delegated subagents.`,
        errorKind: 'denied',
      };
    }

    if (options.sandbox === 'read-only' && tool && isWorkspaceWriteTool(tool)) {
      return {
        allow: false,
        reason: 'This turn runs in a read-only sandbox; files cannot be created or edited.',
        errorKind: 'denied',
      };
    }

    const decision = await options.policy.evaluate(call.name, call.input, {
      cwd: options.cwd,
      ...(options.commandsHome ? { commandsHome: options.commandsHome } : {}),
    });

    if (decision.action === 'block') {
      return {
        allow: false,
        reason: decision.message,
        errorKind: 'denied',
        ...(decision.target !== undefined ? { target: decision.target } : {}),
      };
    }

    let permission: { reason?: string; target?: string } | undefined;
    if (decision.action === 'approve') {
      if (!options.ask) {
        return {
          allow: false,
          reason: NOBODY_ASKED,
          errorKind: 'denied',
          ...(decision.detail ? { target: decision.detail } : {}),
        };
      }
      const answer = await options.ask(
        {
          keyId: decision.keyId,
          tool: call.name,
          detail: decision.detail,
        },
        ctx.signal,
      );
      if (ctx.signal.aborted) {
        return {
          allow: false,
          reason: answer.message || 'Tool call cancelled.',
          errorKind: 'cancelled',
          ...(decision.detail ? { target: decision.detail } : {}),
        };
      }
      if (!answer.allow) {
        return {
          allow: false,
          reason: answer.message || NOT_ASKED,
          errorKind: 'denied',
          ...(decision.detail ? { target: decision.detail } : {}),
        };
      }
      permission = {
        reason: answer.reason,
        ...(decision.detail ? { target: decision.detail } : {}),
      };
    }

    if (options.parentBeforeToolCall) {
      const parentDecision = await options.parentBeforeToolCall(call, tool, ctx);
      if (!parentDecision.allow) return parentDecision;
      return {
        allow: true,
        ...(parentDecision.input ? { input: parentDecision.input } : {}),
        ...(parentDecision.permission || permission
          ? { permission: parentDecision.permission ?? permission }
          : {}),
      };
    }

    return {
      allow: true,
      ...(permission ? { permission } : {}),
    };
  };
}

/**
 * Adapts a `DiggerTool` into a `LoopTool` so `ToolRegistry` tools can be passed into `runDiggerLoop`
 * and `createDelegateTool` without double-checking policy or double-recording writes.
 */
export function adaptDiggerToolToLoopTool(
  tool: DiggerTool,
  baseCtx: Omit<ToolContext, 'signal' | 'dispatchId' | 'attempt' | 'recordWrite'>,
): LoopTool {
  // A child's tools follow the same rules as in the parent turn (`adaptRegistryToLoopTools`): a tool that may ask, or
  // that reads but isn't safe beside another call (the browser's one page), runs on its own; Stop waits for its
  // clean-up; its events and an unfinished write keep the names the parent's would.
  const mayAsk = baseCtx.policy?.canAskTool?.(tool.name) === true;
  const writeLabel = tool.readOnly ? undefined : writeLabelForTool(tool.name);
  const adapted: AdaptedLoopTool = {
    name: tool.name,
    ...(tool.eventName ? { eventName: tool.eventName } : {}),
    description: tool.description,
    inputSchema: tool.inputSchema,
    readOnly: tool.readOnly,
    asks: mayAsk || (tool.readOnly && tool.parallelSafe !== true),
    category: tool.category,
    ...(writeLabel ? { writeLabel } : {}),
    ...(tool.abortGraceMs !== undefined ? { abortGraceMs: tool.abortGraceMs } : {}),
    [REQUIRES_WORKSPACE_WRITE]: tool.requiresWorkspaceWrite === true,
    async run(input, loopCtx): Promise<LoopToolResult> {
      const result = await tool.run(input, {
        ...baseCtx,
        signal: loopCtx.signal,
        dispatchId: loopCtx.dispatchId,
        attempt: loopCtx.attempt,
        recordWrite: noopWriteRecorder,
      });
      return {
        content: toolResultModelContent(result),
        isError: !result.ok,
        outcome: result.outcome,
        ...(result.usage ? { usage: result.usage } : {}),
      };
    },
  };
  return adapted;
}

function buildDelegateSchema(maxConcurrentChildren: number): JsonSchema {
  return {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        minItems: 1,
        maxItems: maxConcurrentChildren,
        description:
          `Subtasks to run in isolated child contexts (up to ${maxConcurrentChildren} in parallel). ` +
          'Each child gets its own goal and context and returns only its final summary.',
        items: {
          type: 'object',
          properties: {
            goal: {
              type: 'string',
              description: 'Specific, self-contained objective for this subagent.',
            },
            context: {
              type: 'string',
              description: 'Background this subagent needs: file paths, constraints, and expected output.',
            },
            tools: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional subset of parent tool names this subagent may use.',
            },
          },
          required: ['goal'],
        },
      },
      goal: {
        type: 'string',
        description: 'Single-task shorthand when spawning one subagent instead of passing tasks[].',
      },
      context: {
        type: 'string',
        description: 'Optional background for a single-task goal.',
      },
      tools: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional subset of parent tool names for a single-task goal.',
      },
    },
  };
}

function buildDelegateDescription(maxDepth: number, currentDepth: number): string {
  const childCanDelegate = currentDepth + 1 < maxDepth;
  const rules = [
    'Spawn one or more isolated subagents to handle focused subtasks and return only their final summaries.',
    'Each subagent starts with a fresh conversation, its own model-call budget, and a restricted subset of your tools.',
    childCanDelegate
      ? `Children may delegate further while below depth ${maxDepth}, and cannot use memory or clarify.`
      : 'Children cannot call delegate_task, memory, or clarify.',
    'Pass all needed background in context; children do not see this conversation.',
  ];
  return rules.join(' ');
}

function mapChildResultToEntry(
  taskIndex: number,
  result: DiggerLoopResult,
  maxSummaryChars: number,
): DelegateTaskEntry {
  const rawSummary = result.finalText.trim();
  const trimmed = rawSummary ? trimChildSummary(rawSummary, maxSummaryChars) : null;

  if (result.status === 'done') {
    return {
      task_index: taskIndex,
      status: 'completed',
      summary: trimmed ? trimmed.text : '',
      ...(trimmed?.truncated ? { summary_truncated: true } : {}),
    };
  }

  if (result.status === 'cancelled') {
    return {
      task_index: taskIndex,
      status: 'interrupted',
      summary: trimmed ? trimmed.text : null,
      error: 'Subagent stopped because the turn was cancelled.',
      ...(trimmed?.truncated ? { summary_truncated: true } : {}),
    };
  }

  if (result.status === 'max_model_calls') {
    return {
      task_index: taskIndex,
      status: 'max_model_calls',
      summary: trimmed ? trimmed.text : null,
      error: 'Subagent reached its model-call limit before finishing.',
      ...(trimmed?.truncated ? { summary_truncated: true } : {}),
    };
  }

  return {
    task_index: taskIndex,
    status: 'error',
    summary: trimmed ? trimmed.text : null,
    error: result.error?.message || 'Subagent failed before producing a final answer.',
    ...(trimmed?.truncated ? { summary_truncated: true } : {}),
  };
}

/**
 * Creates Digger's `delegate_task` `LoopTool`.
 *
 * Runs sequentially (`asks: true`) so interactive keyed asks and parent tool barriers never overlap,
 * while recording each child's actual write-capable tool calls individually in the parent dispatch's
 * durable write record rather than logging a spurious wrapper write for read-only delegations.
 */
export function createDelegateTool(options: DelegateToolOptions): LoopTool {
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? DEFAULT_DELEGATE_MAX_DEPTH));
  const currentDepth = Math.max(0, Math.floor(options.depth ?? 0));
  const maxModelCalls = Math.max(1, Math.floor(options.maxModelCalls ?? DEFAULT_DELEGATE_MAX_MODEL_CALLS));
  const maxConcurrentChildren = Math.max(
    1,
    Math.floor(options.maxConcurrentChildren ?? DEFAULT_DELEGATE_MAX_CONCURRENT_CHILDREN),
  );
  const maxSummaryChars = Math.max(
    0,
    Math.floor(options.maxSummaryChars ?? DEFAULT_DELEGATE_MAX_SUMMARY_CHARS),
  );
  const compiledPolicy = compileToolPolicy(options.policy, {
    ...(options.env ? { env: options.env } : {}),
    ...(options.hermesHome ? { hermesHome: options.hermesHome } : {}),
  });

  const resolveParentTools = (): readonly LoopTool[] =>
    typeof options.parentTools === 'function' ? options.parentTools() : options.parentTools;

  return {
    name: DELEGATE_TASK_TOOL,
    description: buildDelegateDescription(maxDepth, currentDepth),
    inputSchema: buildDelegateSchema(maxConcurrentChildren),
    // Child write-capable calls are recorded individually in the parent dispatch's write record;
    // `asks: true` keeps `delegate_task` strictly sequential in the parent tool batch.
    readOnly: true,
    asks: true,
    category: 'delegate',
    abortGraceMs: DELEGATE_ABORT_GRACE_MS,
    async run(input: Record<string, unknown>, ctx: LoopToolContext): Promise<LoopToolResult> {
      if (currentDepth >= maxDepth) {
        return {
          content: `Delegation depth limit reached (depth=${currentDepth}, maxDepth=${maxDepth}). Complete this work directly without delegating further.`,
          isError: true,
          outcome: { error: 'denied' },
        };
      }

      if (ctx.signal.aborted) {
        return {
          content: 'Delegation cancelled.',
          isError: true,
          outcome: { error: 'cancelled' },
        };
      }

      const parsed = parseDelegateInput(input, maxConcurrentChildren);
      if (!parsed.ok) {
        return {
          content: parsed.error,
          isError: true,
          outcome: { error: 'error' },
        };
      }

      const childDepth = currentDepth + 1;
      const snapshotParentTools = resolveParentTools();
      // One queue per delegate run (shared with any run nested in it), so its children take turns on the page.
      const browserQueue = options.browserQueue ?? createCallQueue();

      // Link a dedicated child AbortController so Stop reaches every child synchronously.
      const childController = new AbortController();
      const onParentAbort = () => {
        if (!childController.signal.aborted) {
          childController.abort(ctx.signal.reason ?? 'parent turn stopped');
        }
      };
      ctx.signal.addEventListener('abort', onParentAbort, { once: true });
      if (ctx.signal.aborted) onParentAbort();

      const usageAcc = new TurnUsageAccumulator();
      let anyUsage = false;

      const runOne = async (task: DelegateTaskSpec, taskIndex: number): Promise<DelegateTaskEntry> => {
        const subagentId = `sa-${taskIndex}-${randomBytes(4).toString('hex')}`;
        const callIdPrefix = `${DELEGATED_WRITE_CALL_ID_PREFIX}${ctx.callId}:${taskIndex}:${subagentId}`;
        const childWriteStore = new ChildWriteRecordStore(
          options.writeStore,
          ctx.dispatchId,
          ctx.attempt,
          callIdPrefix,
        );
        const childSessionStore = new EphemeralChildSessionStore(options.now);

        const baseChildTools = filterChildTools({
          parentTools: snapshotParentTools,
          policy: compiledPolicy,
          ...(options.sandbox ? { sandbox: options.sandbox } : {}),
          ...(options.blockedTools ? { blockedTools: options.blockedTools } : {}),
          ...(task.tools ? { requestedTools: task.tools } : {}),
        });

        const allowNestedDelegate =
          childDepth < maxDepth &&
          compiledPolicy.canAllowTool(DELEGATE_TASK_TOOL) &&
          (!task.tools || task.tools.includes(DELEGATE_TASK_TOOL));

        const childTools: LoopTool[] = [
          ...baseChildTools.map((tool) =>
            tool.name.startsWith(BROWSER_TOOL_PREFIX) ? takingTurnsOnThePage(tool, browserQueue) : tool,
          ),
          ...(allowNestedDelegate
            ? [
                createDelegateTool({
                  ...options,
                  // Nested children inherit only this child's already-narrowed tools and scoped write store. They get
                  // the tools before the queue wraps them: wrapped twice, a call would wait for its own turn.
                  parentTools: baseChildTools,
                  writeStore: childWriteStore,
                  policy: compiledPolicy,
                  depth: childDepth,
                  maxDepth,
                  // Omit parent's `onUsage` at depth > 0 so usage is never double-counted when rolled up.
                  onUsage: undefined,
                  browserQueue,
                }),
              ]
            : []),
        ];

        const childBeforeToolCall = buildDelegateBeforeToolCall({
          policy: compiledPolicy,
          ...(options.ask ? { ask: options.ask } : {}),
          cwd: options.cwd,
          ...(options.commandsHome ? { commandsHome: options.commandsHome } : {}),
          ...(options.sandbox ? { sandbox: options.sandbox } : {}),
          ...(options.blockedTools ? { blockedTools: options.blockedTools } : {}),
          allowNestedDelegate,
          ...(options.beforeToolCall ? { parentBeforeToolCall: options.beforeToolCall } : {}),
        });

        const childResult = await runDiggerLoop({
          transport: options.transport,
          sessionStore: childSessionStore,
          writeStore: childWriteStore,
          dispatchId: ctx.dispatchId,
          // Always attempt 1 for a fresh sub-run so it does not run parent-retry reconciliation;
          // `ChildWriteRecordStore` stamps the parent's `ctx.attempt` on every recorded write.
          attempt: 1,
          model: options.model,
          system: buildChildSystemPrompt({
            cwd: options.cwd,
            canDelegate: allowNestedDelegate,
            ...(options.childSystemPrompt ? { customPrompt: options.childSystemPrompt } : {}),
          }),
          prompt: buildChildGoalPrompt(task),
          tools: childTools,
          ...(options.readOnlyAllowlist ? { readOnlyAllowlist: options.readOnlyAllowlist } : {}),
          ...(options.effort !== undefined ? { effort: options.effort } : {}),
          ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
          ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
          ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
          cache: { ttl: '5m' },
          maxModelCalls,
          beforeToolCall: childBeforeToolCall,
          signal: childController.signal,
          ...(options.now ? { now: options.now } : {}),
          emit: (event) => {
            options.onChildEvent?.(event, { subagentId, taskIndex, depth: childDepth });
          },
        });

        if (
          childResult.modelCalls > 0 ||
          childResult.usage.inputTokens > 0 ||
          childResult.usage.outputTokens > 0 ||
          (childResult.usage.costUsd ?? 0) > 0
        ) {
          anyUsage = true;
          usageAcc.recordSubRun(childResult.usage);
          options.onUsage?.(childResult.usage);
        }

        return mapChildResultToEntry(taskIndex, childResult, maxSummaryChars);
      };

      try {
        const results = await Promise.all(parsed.tasks.map((task, index) => runOne(task, index)));
        const anyCancelled =
          childController.signal.aborted || results.some((r) => r.status === 'interrupted');
        const allFailed = results.every((r) => r.status !== 'completed');
        const content = JSON.stringify({ results });
        const usage = anyUsage ? usageAcc.snapshotOrZero() : undefined;

        return {
          content,
          isError: anyCancelled || allFailed,
          ...(anyCancelled
            ? { outcome: { error: 'cancelled' as const } }
            : allFailed
              ? { outcome: { error: 'error' as const } }
              : {}),
          ...(usage ? { usage } : {}),
        };
      } finally {
        ctx.signal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

/**
 * Creates a `DiggerTool` wrapper around `createDelegateTool` for callers wiring `delegate_task`
 * directly through `ToolRegistry`.
 */
export function createDelegateDiggerTool(options: DelegateDiggerToolOptions): DiggerTool {
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? DEFAULT_DELEGATE_MAX_DEPTH));
  const currentDepth = Math.max(0, Math.floor(options.depth ?? 0));
  const maxConcurrentChildren = Math.max(
    1,
    Math.floor(options.maxConcurrentChildren ?? DEFAULT_DELEGATE_MAX_CONCURRENT_CHILDREN),
  );

  return {
    name: DELEGATE_TASK_TOOL,
    description: buildDelegateDescription(maxDepth, currentDepth),
    inputSchema: buildDelegateSchema(maxConcurrentChildren),
    readOnly: true,
    parallelSafe: false,
    category: 'delegate',
    abortGraceMs: DELEGATE_ABORT_GRACE_MS,
    async run(input: unknown, ctx: ToolContext) {
      const { signal, dispatchId, attempt, recordWrite: _rw, ...baseCtx } = ctx;
      const resolveTools = () => {
        const raw = typeof options.parentTools === 'function' ? options.parentTools() : options.parentTools;
        return raw.map((t) => adaptDiggerToolToLoopTool(t, baseCtx));
      };
      const loopTool = createDelegateTool({
        transport: options.transport,
        writeStore: options.writeStore,
        model: options.model,
        parentTools: resolveTools,
        policy: ctx.policy,
        ask: ctx.ask,
        cwd: ctx.cwd,
        ...(ctx.commandsHome ? { commandsHome: ctx.commandsHome } : {}),
        ...(ctx.hermesHome ? { hermesHome: ctx.hermesHome } : {}),
        ...(ctx.env ? { env: ctx.env } : {}),
        sandbox: ctx.sandbox,
        ...(options.beforeToolCall ? { beforeToolCall: options.beforeToolCall } : {}),
        ...(options.readOnlyAllowlist ? { readOnlyAllowlist: options.readOnlyAllowlist } : {}),
        ...(options.effort !== undefined ? { effort: options.effort } : {}),
        ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.maxModelCalls !== undefined ? { maxModelCalls: options.maxModelCalls } : {}),
        maxDepth,
        depth: currentDepth,
        maxConcurrentChildren,
        ...(options.maxSummaryChars !== undefined ? { maxSummaryChars: options.maxSummaryChars } : {}),
        ...(options.blockedTools ? { blockedTools: options.blockedTools } : {}),
        ...(options.childSystemPrompt ? { childSystemPrompt: options.childSystemPrompt } : {}),
        ...(options.onUsage ? { onUsage: options.onUsage } : {}),
        ...(options.onChildEvent ? { onChildEvent: options.onChildEvent } : {}),
        ...(options.now ? { now: options.now } : {}),
      });

      const callId = randomBytes(12).toString('hex');
      const res = await loopTool.run(isPlainObject(input) ? input : {}, {
        callId,
        signal,
        dispatchId,
        sessionId: ctx.turnSession ?? dispatchId,
        attempt,
      });

      return {
        ...makeToolResult({
          ok: !res.isError,
          output: typeof res.content === 'string' ? res.content : JSON.stringify(res.content),
          ...(res.outcome?.error ? { error: res.outcome.error } : {}),
        }),
        ...(res.usage ? { usage: res.usage } : {}),
      };
    },
  };
}
