/**
 * Core interfaces for Digger's tool layer: what the agent loop calls, what every tool receives in its context,
 * and the plain data shape the model client sends with each request.
 */
import type { DiggerTurnUsage } from '../usage/usage.js';

export type Sandbox = 'read-only' | 'workspace-write';

/** Matches the runner's tool categories so activity rows classify every call without guessing from names. */
export type ToolCategory = 'read' | 'edit' | 'command' | 'search' | 'web' | 'delegate' | 'mcp' | 'other';

/** Longest output tail kept on a `ToolOutcome` for runner activity evidence (the runner redacts and bounds it again). */
export const TOOL_OUTPUT_TAIL = 8000;

/** A finished tool call's outcome for the runner's `tool_result` event. */
export interface ToolOutcome {
  exitCode?: number;
  error?: 'error' | 'denied' | 'cancelled';
  /** The tail of what the tool returned (at most TOOL_OUTPUT_TAIL chars), unredacted. */
  output?: string;
  /** A Whombat MCP tool's structured result (for example: ok, pending_approval, blocked). */
  structured?: Record<string, unknown>;
  /** Whombat's tool said the owner's books are in view from this answer on (`FINANCE_TURN_META`). */
  financeTurn?: true;
}

/** Keys that can pause a tool call to ask a person first. */
export type ToolAskKeyId = 'web.browse' | 'browser.use';

/** One tool call held back by a key set to Ask. */
export interface ToolAsk {
  keyId: ToolAskKeyId;
  tool: string;
  /** What the call looks at (URL, query, target), trimmed to at most 300 characters; empty when absent. */
  detail: string;
  /** Unique ask identifier for matching a request with its answer over the pod protocol. */
  id?: string;
}

/** A person's answer to a keyed ask. */
export interface ToolAskAnswer {
  allow: boolean;
  reason: string;
  /** What the model reads when the call did not run; absent falls back to a plain refusal. */
  message?: string;
  /** When true, the turn remembers this answer so later matching asks do not prompt again. */
  remember?: boolean;
  /** Whether a remembered answer applies to the whole key (default) or only this tool. */
  rememberScope?: 'key' | 'tool';
}

/** A permission decision emitted for a refused call or answered keyed ask. */
export interface PermissionEvent {
  type: 'permission';
  tool: string;
  allowed: boolean;
  reason?: string;
  target?: string;
  id?: string;
  parentId?: string;
}

/** JSON Schema object describing a tool's input parameters. */
export interface JsonSchema {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: readonly string[];
  additionalProperties?: boolean;
  [key: string]: unknown;
}

/** Plain, JSON-serializable tool metadata sent to the model with every request. */
export interface ModelToolSchema {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

/** Record written before a write-capable tool runs so retries detect uncertain side effects after a crash. */
export interface WriteStartRecord {
  callId: string;
  dispatchId: string;
  sessionId?: string;
  attempt: number;
  tool: string;
  category: ToolCategory;
  input: unknown;
  startedAt: string;
}

/** Record written after a write-capable tool finishes (whether it succeeded or failed). */
export interface WriteEndRecord {
  callId: string;
  dispatchId: string;
  attempt: number;
  tool: string;
  ok: boolean;
  outcome: ToolOutcome;
  finishedAt: string;
}

/** Hooks called around write-capable tool executions; the loop supplies the durable store. */
export interface WriteRecorder {
  before(record: WriteStartRecord): Promise<void> | void;
  after(record: WriteEndRecord): Promise<void> | void;
}

/** Policy rule action: allow directly, ask a person via a keyed ask, or refuse. */
export type ToolPolicyAction = 'allow' | 'approve' | 'block';

/** Raw policy rule as passed from the runner or read from JSON. */
export interface ToolPolicyRuleInput {
  tools: string | readonly string[];
  action: ToolPolicyAction;
  message?: string;
  key?: string;
  paths?: readonly string[];
}

/** Raw turn tool policy; defaults to fail-closed (`block`) when `default` is omitted. */
export interface ToolPolicyInput {
  rules: readonly ToolPolicyRuleInput[];
  default?: ToolPolicyAction;
  review?: boolean;
  /**
   * Tools whose results stay out of memory (Whombat's Finance tools): once one is called in the turn, `memory` and
   * `skill_manage` are refused with `message` and the post-answer review is off (`CompiledToolPolicy.review`); with
   * `allow` (Finance's short list), every tool none of its patterns matches is refused with `refused` too.
   */
  privateTools?: { tools: readonly string[]; message: string; allow?: readonly string[]; refused?: string };
}

/** Result of evaluating the turn policy for a single tool call. */
export type PolicyDecision =
  | { action: 'allow'; rule: string }
  | {
      action: 'approve';
      keyId: ToolAskKeyId;
      detail: string;
      rule: string;
      message: string;
    }
  | {
      action: 'block';
      reason: string;
      message: string;
      rule: string;
      target?: string;
    };

/** Compiled, fail-closed policy evaluator for a single turn. */
export interface CompiledToolPolicy {
  readonly valid: boolean;
  /** Whether the post-answer review may run; turns false once a private tool ran (`ToolPolicyInput.privateTools`). */
  readonly review: boolean;
  readonly defaultAction: ToolPolicyAction;
  /** Evaluates a specific call asynchronously (resolving path symlinks for path-scoped rules). */
  evaluate(toolName: string, input: unknown, context: PolicyEvalContext): Promise<PolicyDecision>;
  /** Static check: whether any call to `toolName` could be allowed or asked under this policy. */
  canAllowTool(toolName: string): boolean;
  /** Static check: whether any rule could require a keyed ask (`approve`) for `toolName`. */
  canAskTool?(toolName: string): boolean;
  /**
   * Whombat's tool said its answer holds private results (`FINANCE_TURN_META`): from now on as after a private tool ran
   * (`ToolPolicyInput.privateTools`). Absent: the policy has no private tools.
   */
  markPrivate?(): void;
  /**
   * A private tool ran in this turn or Whombat's answer said its results hold private ones (`markPrivate`), a helper's
   * call included: what each tool gives back from then on says so (`ToolOutcome.financeTurn`). Absent: no private tools.
   */
  readonly privateInView?: boolean;
}

/** Contextual paths needed to evaluate path-scoped policy rules. */
export interface PolicyEvalContext {
  cwd: string;
  commandsHome?: string;
}

/** Result returned by a tool or by the tool execution pipeline. */
export interface ToolResult {
  ok: boolean;
  /** Output returned to the model (capped to avoid unbounded memory or context blowup). */
  output: string;
  /** Outcome sent on the runner's `tool_result` event (`output` tail-capped to TOOL_OUTPUT_TAIL). */
  outcome: ToolOutcome;
  /** Resolved paths touched by the call, when applicable. */
  paths?: string[];
  /** Permission event produced when policy refused the call or asked the person. */
  permission?: PermissionEvent;
  /** Optional nested model usage (for example from `delegate_task`) folded into the parent turn total. */
  usage?: DiggerTurnUsage;
}

/** One incoming tool call from the model. */
export interface ToolCallRequest {
  id?: string;
  parentId?: string;
  name: string;
  input: unknown;
}

/** Per-turn context passed to every tool execution. */
export interface ToolContext {
  /** Aborts in-flight tool executions, commands, MCP calls and pending asks when Stop is pressed. */
  signal: AbortSignal;
  /** Dispatch identifier for this turn (scopes per-dispatch write records). */
  dispatchId: string;
  /** Owning Digger session identifier, when executing inside a session loop. */
  sessionId?: string;
  /** Lease attempt number for this dispatch. */
  attempt: number;
  /** Working directory for relative file paths and commands. */
  cwd: string;
  /** Read-only blocks workspace file writes; workspace-write allows edits inside allowed folders. */
  sandbox: Sandbox;
  /** Whether the turn has network access for web/browser tools. */
  network: boolean;
  /** Compiled fail-closed tool policy for this turn. */
  policy: CompiledToolPolicy;
  /** Raises a keyed ask for this turn, waits with the abort signal, and honours remembered answers. */
  ask(ask: ToolAsk, signal: AbortSignal): Promise<ToolAskAnswer>;
  /** Hooks invoked before a write-capable tool runs and after its result arrives. */
  recordWrite: WriteRecorder;
  /** Session or attempt routing token passed to the commands launcher as WHOMBAT_TURN_SESSION. */
  turnSession?: string;
  /** Directories file tools may read and write (defaults to `[cwd]` plus `commandsHome` if set). */
  allowedRoots?: readonly string[];
  /** Additional read-only roots file tools may read (for example `$HERMES_HOME/skills`). */
  readOnlyRoots?: readonly string[];
  /** Paths file tools may never read or write (for example credential homes). */
  forbiddenPaths?: readonly string[];
  /** Active profile root (`$HERMES_HOME`), closed to file tools except read-only `skills/`. */
  hermesHome?: string;
  /** Agent home used to expand `~` (`WHOMBAT_COMMANDS_HOME`). */
  commandsHome?: string;
  /** Environment snapshot for tools and policy expansion (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Optional listener for permission events as they happen. */
  onEvent?: (event: PermissionEvent) => void;
  /** Optional streaming output listener for commands. */
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  /** Clock override for deterministic timestamps in tests. */
  now?: () => Date;
}

/** A single tool registered in Digger's turn registry. */
export interface DiggerTool {
  /** Name sent to the model and matched against the tool policy. */
  readonly name: string;
  /** Optional bare name for runner `tool_call`/`tool_result` events (e.g. `post_message` for Whombat MCP). */
  readonly eventName?: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  /**
   * True only for side-effect-free tools. Non-read-only tools run sequentially and trigger `recordWrite` hooks.
   */
  readonly readOnly: boolean;
  /**
   * True only for explicitly allowlisted read-only tools that are safe to execute concurrently in a batch.
   */
  readonly parallelSafe?: boolean;
  /** True for tools that mutate files in the workspace and must refuse in a `read-only` sandbox. */
  readonly requiresWorkspaceWrite?: boolean;
  /**
   * Optional milliseconds the loop waits for this tool to finish tearing down child processes after
   * `signal` aborts before returning cancelled. Omit for tools that should unblock immediately on Stop.
   */
  readonly abortGraceMs?: number;
  readonly category: ToolCategory;
  run(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}
