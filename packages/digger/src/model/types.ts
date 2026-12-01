/**
 * Engine-internal model transport contract for Digger: a provider-neutral request/event stream
 * that the agent loop calls and concrete transports (Claude Code, and later HTTP adapters) implement.
 */
import type { ProbeUsage } from '@whombat/core';

/** Reasoning effort level accepted by model transports (`none` requests thinking off where supported). */
export const MODEL_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ModelEffort = (typeof MODEL_EFFORTS)[number];

/** Prompt-cache marker attached to a content block or breakpoint. */
export interface CacheControl {
  type: 'ephemeral';
  ttl?: '5m' | '1h';
}

/** Explicit cache breakpoint hint for transports that assemble raw Messages payloads. */
export type ModelCacheBreakpoint =
  | { target: 'tools'; cacheControl?: CacheControl }
  | { target: 'system'; index?: number; cacheControl?: CacheControl }
  | { target: 'message'; messageIndex: number; blockIndex?: number; cacheControl?: CacheControl };

/** Cache controls passed with a model request. */
export interface ModelCacheBreakpoints {
  /** Requested prompt-cache TTL (`5m` for delegated children; omit for transport default). */
  ttl?: '5m' | '1h';
  /** Auxiliary single-shot call (summary, title) whose user turn will never replay: drop message marks. */
  oneShot?: boolean;
  /** Optional explicit breakpoints for transports that construct raw API bodies directly. */
  positions?: readonly ModelCacheBreakpoint[];
}

export interface ModelTextBlock {
  type: 'text';
  text: string;
  cacheControl?: CacheControl;
}

export interface ModelImageBlock {
  type: 'image';
  mediaType: string;
  data: string;
  cacheControl?: CacheControl;
}

export interface ModelImageUrlBlock {
  type: 'image_url';
  url: string;
}

export interface ModelDocumentBlock {
  type: 'document';
  source: Record<string, unknown>;
  cacheControl?: CacheControl;
  [key: string]: unknown;
}

export interface ModelThinkingBlock {
  type: 'thinking';
  thinking: string;
  signature?: string;
}

export interface ModelRedactedThinkingBlock {
  type: 'redacted_thinking';
  data: string;
}

export interface ModelToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
  cacheControl?: CacheControl;
}

export interface ModelToolResultBlock {
  type: 'tool_result';
  toolUseId: string;
  content: string | readonly ModelContentBlock[];
  isError?: boolean;
  cacheControl?: CacheControl;
}

export type ModelContentBlock =
  | ModelTextBlock
  | ModelImageBlock
  | ModelImageUrlBlock
  | ModelDocumentBlock
  | ModelThinkingBlock
  | ModelRedactedThinkingBlock
  | ModelToolUseBlock
  | ModelToolResultBlock;

/** A tool call emitted by the model or carried in assistant history. */
export interface ModelToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Raw unparsed JSON arguments when a streamed call was cut off or malformed; never executed. */
  rawArguments?: string;
  /** True when `rawArguments` failed JSON parsing so the loop knows not to run this call. */
  unparsed?: boolean;
}

/** Visible projection used to verify whether host history edits invalidated a native replay carrier. */
export interface NativeReplayProjection {
  content: string;
  toolCalls: readonly { id: string; name: string; input: Record<string, unknown> }[];
}

/** Opaque signed assistant blocks captured from a native Claude turn for lossless replay. */
export interface NativeReplayCarrier {
  type: 'digger.claude_native_assistant';
  version: 1;
  projection: NativeReplayProjection;
  messages: readonly Record<string, unknown>[];
}

export interface ModelUserMessage {
  role: 'user';
  content: string | readonly ModelContentBlock[];
}

export interface ModelAssistantMessage {
  role: 'assistant';
  content: string | readonly ModelContentBlock[] | null;
  toolCalls?: readonly ModelToolCall[];
  thinking?: string | null;
  refusal?: string | null;
  replayCarrier?: NativeReplayCarrier | null;
}

export interface ModelToolResultMessage {
  role: 'tool';
  toolCallId: string;
  content: string | readonly ModelContentBlock[];
  isError?: boolean;
}

export type ModelMessage = ModelUserMessage | ModelAssistantMessage | ModelToolResultMessage;

/** Function tool schema advertised to the model. */
export interface ModelToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  strict?: boolean;
}

/** Structured output specification. */
export type ModelResponseFormat =
  | { type: 'text' }
  | {
      type: 'json_schema';
      name?: string;
      schema: Record<string, unknown>;
      strict?: boolean;
    };

/** Reasoning settings for one model request. */
export interface ModelReasoningOptions {
  enabled?: boolean;
  effort?: ModelEffort;
}

/** Input to a single model call. */
export interface ModelRequest {
  model: string;
  system?: string | readonly ModelTextBlock[];
  messages: readonly ModelMessage[];
  tools?: readonly ModelToolDefinition[];
  effort?: ModelEffort;
  reasoning?: ModelReasoningOptions;
  maxTokens?: number;
  stopSequences?: readonly string[];
  temperature?: number;
  topP?: number;
  responseFormat?: ModelResponseFormat;
  cache?: ModelCacheBreakpoints;
  /** Per-request idle/wall timeout in milliseconds. */
  timeoutMs?: number;
  /** Cancels the model call and tears down any underlying subprocess tree. */
  signal?: AbortSignal;
}

/** Diagnostics recorded by the admission relay for a single model call. */
export interface ModelAdmissionMetadata {
  upstreamRequests: number;
  blockedRequests: number;
  requestId: string | null;
  unrestored?: string | null;
  /** True when this call used a prewarmed spare `claude` process, false when spawned fresh. */
  usedSpare?: boolean;
}

/** Token usage reported for a single model call, including prompt-cache breakdown. */
export interface ModelUsage {
  /** Total input tokens billed for this call: uncached + cacheRead + cacheWrite. */
  inputTokens: number;
  /** Non-cached input tokens (`input_tokens` from Anthropic). */
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens?: number;
  costUsd?: number | null;
  admission?: ModelAdmissionMetadata;
}

/** Subscription rate-limit / extra-usage reading emitted in-stream by Claude Code. */
export interface ModelRateLimitReading {
  window: string;
  status?: string;
  overageStatus: string;
  usingOverage: boolean;
  /** ISO-8601 UTC timestamp when the plan window resets, if reported. */
  resetsAt?: string | null;
  /** ISO-8601 UTC timestamp when the overage allowance resets, if reported. */
  overageResetsAt?: string | null;
  /** Max account-wide utilization fraction (0..1) reported in `unifiedWindows`. */
  utilization?: number | null;
  /** Normalized usage observation compatible with Whombat's `TurnEvent` `rate_limits`. */
  observation?: ProbeUsage | null;
}

export type ModelStopReason =
  | 'end_turn'
  | 'tool_use'
  | 'max_tokens'
  | 'stop_sequence'
  | 'refusal'
  | 'cancelled';

/** Credential signal matching `@whombat/agent-runtime`'s `RunSignalState`. */
export type ModelCredentialState = 'quota_exhausted' | 'auth_expired' | 'auth_revoked' | 'outage';

export type ModelErrorCode =
  | 'extra_usage_blocked'
  | 'extra_usage_unknown'
  | 'rate_limit'
  | 'billing_error'
  | 'authentication_failed'
  | 'logged_out'
  | 'overloaded'
  | 'server_error'
  | 'request_rejected'
  /** The request no longer fits the model's context window ("prompt is too long", `context_length_exceeded`). */
  | 'context_overflow'
  | 'cli_missing'
  | 'gateway_config'
  | 'upstream_incomplete'
  | 'timeout'
  | 'cancelled'
  | 'native_error';

/** Structured model error carrying retryability, credential state, and reset time. */
export interface ModelErrorInfo {
  message: string;
  code: ModelErrorCode;
  retryable: boolean;
  statusCode?: number | null;
  credentialState?: ModelCredentialState | null;
  /** ISO-8601 UTC reset time when a usage/rate limit applies. */
  credentialUntil?: string | null;
  /** Suggested wait in milliseconds before retrying a transient 429/529 (from `Retry-After`). */
  retryAfterMs?: number | null;
  requestId?: string | null;
}

/** Error class thrown by `collectCompletion` or synchronous transport validation. */
export class ModelTransportError extends Error {
  readonly code: ModelErrorCode;
  readonly retryable: boolean;
  readonly statusCode: number | null;
  readonly credentialState: ModelCredentialState | null;
  readonly credentialUntil: string | null;
  readonly retryAfterMs: number | null;
  readonly requestId: string | null;

  constructor(info: ModelErrorInfo, options?: { cause?: unknown }) {
    super(info.message, options);
    this.name = 'ModelTransportError';
    this.code = info.code;
    this.retryable = info.retryable;
    this.statusCode = info.statusCode ?? null;
    this.credentialState = info.credentialState ?? null;
    this.credentialUntil = info.credentialUntil ?? null;
    this.retryAfterMs = info.retryAfterMs ?? null;
    this.requestId = info.requestId ?? null;
  }

  toErrorInfo(): ModelErrorInfo {
    return {
      message: this.message,
      code: this.code,
      retryable: this.retryable,
      statusCode: this.statusCode,
      credentialState: this.credentialState,
      credentialUntil: this.credentialUntil,
      ...(this.retryAfterMs !== null ? { retryAfterMs: this.retryAfterMs } : {}),
      requestId: this.requestId,
    };
  }
}

/** Events streamed from a single `ModelTransport.stream(request)` call. */
export type ModelEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_call_start'; index: number; id: string; name: string }
  | { type: 'tool_call_delta'; index: number; id: string; argumentsDelta: string }
  | { type: 'tool_call'; call: ModelToolCall }
  | { type: 'progress' }
  | { type: 'rate_limit'; reading: ModelRateLimitReading }
  | {
      type: 'message_complete';
      message: ModelAssistantMessage;
      stopReason: ModelStopReason;
      usage: ModelUsage;
      refusal?: string | null;
      requestId?: string | null;
      /** The model the provider says answered (a plan's default resolves to a real model only here). */
      model?: string | null;
    }
  | { type: 'error'; error: ModelErrorInfo };

/** Final result assembled from a `ModelTransport.stream` call. */
export interface ModelCompletion {
  text: string;
  thinking: string | null;
  toolCalls: readonly ModelToolCall[];
  message: ModelAssistantMessage;
  stopReason: ModelStopReason;
  usage: ModelUsage;
  rateLimits: readonly ModelRateLimitReading[];
  refusal: string | null;
  requestId: string | null;
}

/** Provider-agnostic model transport called by Digger's agent loop. */
export interface ModelTransport {
  readonly name: string;
  stream(request: ModelRequest): AsyncIterable<ModelEvent>;
  close?(): Promise<void> | void;
}

/** Consumes a model event stream into a single `ModelCompletion`, throwing `ModelTransportError` on failure. */
export async function collectCompletion(events: AsyncIterable<ModelEvent>): Promise<ModelCompletion> {
  let streamedText = '';
  let streamedThinking = '';
  const rateLimits: ModelRateLimitReading[] = [];
  let completion: Extract<ModelEvent, { type: 'message_complete' }> | null = null;

  for await (const event of events) {
    if (event.type === 'text_delta') {
      streamedText += event.text;
    } else if (event.type === 'thinking_delta') {
      streamedThinking += event.text;
    } else if (event.type === 'rate_limit') {
      rateLimits.push(event.reading);
    } else if (event.type === 'error') {
      throw new ModelTransportError(event.error);
    } else if (event.type === 'message_complete') {
      completion = event;
    }
  }

  if (!completion) {
    throw new ModelTransportError({
      message: 'Model stream ended without a final message.',
      code: 'upstream_incomplete',
      retryable: true,
    });
  }

  const text =
    typeof completion.message.content === 'string'
      ? completion.message.content
      : Array.isArray(completion.message.content)
        ? completion.message.content
            .filter((b): b is ModelTextBlock => b.type === 'text')
            .map((b) => b.text)
            .join('')
        : streamedText;

  return {
    text,
    thinking: completion.message.thinking ?? (streamedThinking || null),
    toolCalls: completion.message.toolCalls ?? [],
    message: completion.message,
    stopReason: completion.stopReason,
    usage: completion.usage,
    rateLimits,
    refusal: completion.refusal ?? completion.message.refusal ?? null,
    requestId: completion.requestId ?? completion.usage.admission?.requestId ?? null,
  };
}
