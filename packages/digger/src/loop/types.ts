/**
 * Local interfaces for Digger's agent loop (`packages/digger/src/loop/`).
 * Event shapes and timing phase names match `@whombat/agent-runtime`'s `TurnEvent` and `TIMING_PHASES`
 * structurally so the engine/runner can wire them directly without extra translation.
 */
import type { ProbeUsage } from '@whombat/core';
import type {
  ModelContentBlock,
  ModelCredentialState,
  ModelEffort,
  ModelErrorInfo,
  ModelMessage,
  ModelReasoningOptions,
  ModelResponseFormat,
  ModelTextBlock,
  ModelToolCall,
  ModelToolDefinition,
  ModelTransport,
} from '../model/types.js';
import type { DiggerSession, SessionStore } from '../session/store.js';
import type { DiggerTurnErrorEvent, DiggerTurnUsage } from '../usage/index.js';
import type { WriteRecordStore } from '../writes/store.js';
import type { UncertainWrite } from '../writes/types.js';
import type { LoopMessageQueue } from './queues.js';

/** Standard turn timing phase names matching `@whombat/agent-runtime`'s `TIMING_PHASES`. */
export const LOOP_TIMING_PHASES = {
  ready: 'ready',
  firstModelRequest: 'first_model_request',
  modelRequest: 'model_request',
  modelResponse: 'model_response',
  waitedSetup: 'waited_setup',
} as const;

export type LoopTimingPhase = (typeof LOOP_TIMING_PHASES)[keyof typeof LOOP_TIMING_PHASES];

/** Default cap on model calls in a single turn. */
export const DEFAULT_MAX_MODEL_CALLS = 50;

/** Longest tool output tail attached to a `tool_result` event outcome. */
export const TOOL_OUTPUT_TAIL = 8000;

/** Built-in pure read-only tool names eligible for parallel execution by default. */
export const DEFAULT_READ_ONLY_ALLOWLIST: ReadonlySet<string> = new Set([
  'read_file',
  'search_files',
  'skills_list',
  'skill_view',
  'session_search',
]);

export type LoopToolCategory = 'read' | 'edit' | 'command' | 'search' | 'web' | 'delegate' | 'mcp' | 'other';

export interface LoopToolOutcome {
  exitCode?: number;
  error?: 'error' | 'denied' | 'cancelled';
  output?: string;
  structured?: Record<string, unknown>;
}

/** Cumulative token usage for a turn, unified with `usage/usage.ts` (`DiggerTurnUsage`). */
export type LoopTurnUsage = DiggerTurnUsage;

/** Turn-level events emitted by the loop, structurally compatible with `@whombat/agent-runtime`'s `TurnEvent`. */
export type LoopTurnEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'timing'; phase: string; atMs: number; usedSpare?: boolean }
  | { type: 'thinking' }
  | { type: 'text_delta'; text: string }
  | {
      type: 'tool_call';
      name: string;
      input: unknown;
      category?: LoopToolCategory;
      paths?: string[];
      id?: string;
      parentId?: string;
    }
  | {
      type: 'tool_result';
      name: string;
      ok: boolean;
      outcome?: LoopToolOutcome;
      id?: string;
      parentId?: string;
    }
  | {
      type: 'permission';
      tool: string;
      allowed: boolean;
      reason?: string;
      target?: string;
      id?: string;
      parentId?: string;
    }
  | { type: 'rate_limits'; usage: ProbeUsage }
  | { type: 'final'; text: string; usage?: LoopTurnUsage }
  | { type: 'answered' }
  | { type: 'steered'; id: string }
  | {
      type: 'error';
      message: string;
      retryable: boolean;
      credentialState?: ModelCredentialState;
      credentialUntil?: string;
      code?: string;
    };

export type LoopEventSink = (event: LoopTurnEvent) => void | Promise<void>;

/** Per-invocation context passed to `LoopTool.run`. */
export interface LoopToolContext {
  callId: string;
  signal: AbortSignal;
  dispatchId: string;
  sessionId: string;
  attempt: number;
}

/** Result returned by `LoopTool.run`. */
export interface LoopToolResult {
  /** Content returned to the model in the `tool_result` message. */
  content: string | readonly ModelContentBlock[];
  /** True when the tool failed (reported to the model with `isError: true` and to the UI with `ok: false`). */
  isError?: boolean;
  /** Optional structured metadata forwarded on the `tool_result` TurnEvent. */
  outcome?: LoopToolOutcome;
  /** Hint to end the tool loop after the current batch (honored when every result in the batch sets it). */
  terminate?: boolean;
  /** Optional nested model usage (for example from a delegated child run) folded into the parent turn total. */
  usage?: LoopTurnUsage;
}

/** Minimal tool contract consumed by Digger's agent loop. */
export interface LoopTool {
  readonly name: string;
  /** Optional bare name reported on `tool_call`/`tool_result`/`permission` events (e.g. `post_message` for Whombat MCP). */
  readonly eventName?: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /**
   * True only for pure read-only tools safe to execute in parallel and skip the per-dispatch write record.
   * Absent or false fails closed: runs sequentially and is logged in the per-dispatch write record.
   */
  readonly readOnly?: boolean;
  /**
   * True when this tool may pause to ask the person for permission.
   * Always runs sequentially even when `readOnly` is true so interactive asks never overlap.
   */
  readonly asks?: boolean;
  /**
   * True when the tool wrapper itself records start/result in `WriteRecordStore` (for example via
   * `executeToolCall` after policy and keyed-ask checks). The loop still runs retry deduplication
   * against `priorSucceededWrites` but skips duplicate `recordStart`/`recordResult` writes.
   */
  readonly managesWriteRecord?: boolean;
  readonly category?: LoopToolCategory;
  /** Optional plain-English action phrase used in uncertain-write refusals (e.g. "saving a file"). */
  readonly writeLabel?: string;
  /** True for intentional polling tools that are exempt from the repeated-call guard. */
  readonly repeatable?: boolean;
  /**
   * Optional milliseconds to wait for this tool to tear down child processes after `signal` aborts
   * before unblocking Stop. Omit for tools that should unblock immediately on Stop.
   */
  readonly abortGraceMs?: number;
  /** Optional argument validator returning an error message when invalid, or null/undefined when valid. */
  validate?(input: Record<string, unknown>): string | null | undefined;
  /** Optional helper extracting file/target paths for `tool_call` TurnEvents. */
  paths?(input: Record<string, unknown>): string[] | undefined;
  /** Executes the tool call. Must respect `ctx.signal`. */
  run(input: Record<string, unknown>, ctx: LoopToolContext): Promise<LoopToolResult> | LoopToolResult;
}

export type BeforeToolCallDecision =
  | {
      allow: true;
      input?: Record<string, unknown>;
      permission?: { reason?: string; target?: string };
    }
  | {
      allow: false;
      reason: string;
      errorKind?: 'denied' | 'error' | 'cancelled';
      target?: string;
      terminate?: boolean;
    };

/** Hook invoked in model order before each tool executes (for policy checks, keyed asks, or input transforms). */
export type BeforeToolCallHook = (
  call: ModelToolCall,
  tool: LoopTool | undefined,
  ctx: LoopToolContext,
) => Promise<BeforeToolCallDecision> | BeforeToolCallDecision;

/** A steering message injected between model calls; carries an id reported back via `{ type: 'steered', id }`. */
export interface SteerMessage {
  id: string;
  content: string | readonly ModelContentBlock[];
}

/** A follow-up message run after the agent would otherwise stop with its answer. */
export interface QueuedMessage {
  id?: string;
  content: string | readonly ModelContentBlock[];
}

export type QueueDrainMode = 'all' | 'one-at-a-time';

export interface RepeatGuardConfig {
  /** Consecutive identical calls before appending a redirect note (default 3). */
  warnAt?: number;
  /** Consecutive identical calls before blocking the call and stopping a stuck batch (default 5). */
  stopAt?: number;
}

/** Backoff and retry limits for transient retryable 429/529 model responses inside one turn. */
export interface LoopRetryOptions {
  /** Maximum retries per model call after the initial attempt (default 0). */
  maxRetries?: number;
  /** Initial exponential backoff delay in milliseconds (default 1000). */
  baseDelayMs?: number;
  /** Upper bound on any single backoff delay in milliseconds (default 30_000). */
  maxDelayMs?: number;
  /** Injectable abortable sleep for deterministic backoff testing without real timers. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface LoopCacheOptions {
  ttl?: '5m' | '1h';
  oneShot?: boolean;
  /** Optional late `<turn-context>` block attached via the unified cache planner. */
  lateBlock?: string;
}

/** Snapshot of the previous model call's reported token usage (anchor for compaction checks). */
export interface BeforeModelCallUsageAnchor {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly measuredMessageCount: number;
}

/** Snapshot passed to `beforeModelCall` right before each model request (compression seam). */
export interface BeforeModelCallContext {
  readonly session: DiggerSession;
  readonly messages: readonly ModelMessage[];
  readonly system: string | readonly ModelTextBlock[] | undefined;
  readonly tools: readonly ModelToolDefinition[];
  readonly model: string;
  readonly modelCalls: number;
  readonly usage: LoopTurnUsage;
  readonly lastCallUsage?: BeforeModelCallUsageAnchor | null;
  readonly signal: AbortSignal;
  /**
   * The previous request was refused because the conversation no longer fits the model's context window: compact now,
   * whatever the usual threshold says.
   */
  readonly forceCompaction?: boolean;
  /** The context limit the provider named in that refusal, in tokens, when it named one. */
  readonly overflowLimitTokens?: number;
}

/** Optional overrides returned by `beforeModelCall` for the upcoming model request. */
export interface BeforeModelCallPatch {
  messages?: readonly ModelMessage[];
  system?: string | readonly ModelTextBlock[];
  tools?: readonly ModelToolDefinition[];
  /** Optional auxiliary model usage spent inside `beforeModelCall` (such as in-turn compaction). */
  usage?: LoopTurnUsage;
}

/** Hook invoked before each model call (for context compression or request shaping). */
export type BeforeModelCallHook = (
  ctx: BeforeModelCallContext,
) => Promise<BeforeModelCallPatch | undefined> | BeforeModelCallPatch | undefined;

/** Configuration for a single `runDiggerLoop` turn execution. */
export interface RunDiggerLoopOptions {
  transport: ModelTransport;
  sessionStore: SessionStore;
  writeStore: WriteRecordStore;
  dispatchId: string;
  /** 1-based dispatch attempt number (default 1). Attempts > 1 check the write record before calling the model. */
  attempt?: number;
  /** Existing `digger:<uuid>` session id to resume; omit to create a fresh session. */
  resumeSessionId?: string;
  /** When true and `resumeSessionId` is missing or forgotten, start a fresh session instead of failing. */
  freshIfSessionGone?: boolean;
  model: string;
  /** Static system prompt or getter called on every model request. */
  system?: string | readonly ModelTextBlock[] | (() => string | readonly ModelTextBlock[] | undefined);
  /** Trigger user message for this turn. */
  prompt: string | readonly ModelContentBlock[];
  /** Current tools available for this turn (or getter called on every model request). */
  tools?: readonly LoopTool[] | (() => readonly LoopTool[]);
  /**
   * Optional explicit allowlist of tool names permitted to run in parallel (in addition to `tool.readOnly === true`).
   * When omitted, any tool declaring `readOnly: true` (and not `asks` or `category: 'edit'`) may run in parallel.
   */
  readOnlyAllowlist?: ReadonlySet<string>;
  effort?: ModelEffort;
  reasoning?: ModelReasoningOptions;
  maxTokens?: number;
  stopSequences?: readonly string[];
  temperature?: number;
  topP?: number;
  responseFormat?: ModelResponseFormat;
  cache?: LoopCacheOptions;
  timeoutMs?: number;
  /** Maximum model calls allowed in this turn (default 50). */
  maxModelCalls?: number;
  repeatGuard?: RepeatGuardConfig;
  /** Live steering and follow-up queue for this turn. */
  queue?: LoopMessageQueue;
  /** How many queued messages to drain at each drain point (default `'all'`). */
  queueMode?: QueueDrainMode;
  beforeToolCall?: BeforeToolCallHook;
  /** Optional seam run right before each model call (for example context compression). */
  beforeModelCall?: BeforeModelCallHook;
  /** Optional custom model error mapper (defaults to `mapModelErrorInfo` from `usage/failures.ts`). */
  mapModelError?: (error: ModelErrorInfo) => DiggerTurnErrorEvent;
  /** Optional retry/backoff policy for transient retryable 429 and 529 model errors (default: no retries). */
  retry?: LoopRetryOptions;
  /** Cancels the turn immediately, aborting any in-flight model request and running tools. */
  signal?: AbortSignal;
  /** Injectable epoch-ms clock for timing events (default `Date.now`). */
  now?: () => number;
  emit: LoopEventSink;
}

export type DiggerLoopStatus =
  | 'done'
  | 'cancelled'
  | 'error'
  | 'uncertain_write'
  | 'max_model_calls'
  | 'repeat_limit';

export interface DiggerLoopResult {
  status: DiggerLoopStatus;
  sessionId: string | null;
  finalText: string;
  modelCalls: number;
  usage: LoopTurnUsage;
  error?: ModelErrorInfo | { message: string; code: string; retryable: boolean };
  uncertainWrites?: readonly UncertainWrite[];
}
