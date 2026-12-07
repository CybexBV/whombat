/**
 * Detached post-answer review runner for Digger.
 *
 * Replays a deep-cloned snapshot of the finished turn's messages with Hermes's review prompt
 * and runs strictly the review's own tools (`memory` add-only when memory review is due;
 * `skills_list`, `skill_view` and `skill_manage` with read-before-write when skill review is due),
 * never touching the parent session history, enforcing iteration/token/time budgets, and always
 * returning accumulated usage.
 *
 * Like Hermes, the review shows the model the parent turn's own tool list, so its request starts
 * exactly like the chat's and reads the conversation from the prompt cache instead of paying for
 * it again; any tool outside the review's own set is refused when called.
 */
import { join } from 'node:path';
import { knownContextWindow } from '../compress/compact.js';
import { planModelRequestCache } from '../context/cache.js';
import type { MemoryStore } from '../memory/store.ts';
import { createMemoryTool, type DiggerTool, type MemoryToolInput } from '../memory/tool.ts';
import {
  type ModelAssistantMessage,
  type ModelEffort,
  type ModelEvent,
  type ModelMessage,
  type ModelReasoningOptions,
  type ModelRequest,
  type ModelTextBlock,
  type ModelToolCall,
  type ModelToolDefinition,
  type ModelToolResultMessage,
  type ModelTransport,
  ModelTransportError,
  type ModelUsage,
} from '../model/types.js';
import type { SkillCatalog } from '../skills/catalog.ts';
import { createSkillManageTool } from '../skills/manage-tool.ts';
import { type SkillManager, SkillReadTracker } from '../skills/manager.ts';
import { createSkillsListTool, createSkillViewTool, type SkillViewInput } from '../skills/tool.ts';
import type { CompiledToolPolicy } from '../tools/types.ts';
import { type DiggerTurnUsage, TurnUsageAccumulator } from '../usage/usage.ts';
import { buildReviewPrompt, buildReviewToolDenyMessage } from './prompts.ts';

/** Hermes `_REVIEW_MAX_ITERATIONS`. */
export const DEFAULT_REVIEW_MAX_ITERATIONS = 16;
/** Hermes `_REVIEW_MAX_INPUT_TOKENS_CAP`. */
export const DEFAULT_REVIEW_MAX_INPUT_TOKENS_CAP = 600_000;
/** Hermes `_REVIEW_INPUT_CONTEXT_FRACTION`. */
export const DEFAULT_REVIEW_INPUT_CONTEXT_FRACTION = 0.75;
/** Hermes `_REVIEW_MAX_INPUT_TOKENS_FALLBACK` when neither a context window nor a known model is given. */
export const DEFAULT_REVIEW_MAX_INPUT_TOKENS_FALLBACK = 120_000;
/** Default wall-clock cap for one review pass (2 minutes, matching Whombat's review window). */
export const DEFAULT_REVIEW_TIMEOUT_MS = 120_000;

export type ReviewRunStatus =
  | 'completed'
  | 'cancelled'
  | 'timeout'
  | 'budget_exhausted'
  | 'max_iterations'
  | 'error';

export type ReviewResultKind = 'none' | 'memory' | 'skill' | 'skill+memory';

export interface ReviewActionRecord {
  tool: 'memory' | 'skill_manage';
  summary: string;
}

export interface ReviewOutcome {
  sessionId: string;
  dispatchId?: string;
  status: ReviewRunStatus;
  reviewMemory: boolean;
  reviewSkills: boolean;
  modelCalls: number;
  usage: DiggerTurnUsage | null;
  actions: ReviewActionRecord[];
  resultKind: ReviewResultKind;
  finalText: string;
  error?: string;
}

export interface ReviewBudgetOptions {
  /** Maximum model calls in one review pass (default 16). */
  maxIterations?: number;
  /**
   * Explicit aggregate budget of uncached input tokens across all model calls in the review (cache reads and writes
   * don't count, as in Hermes).
   * Values `<= 0` disable the input-token cap; omitted derives `min(600_000, floor(contextWindow * 0.75))`
   * from `contextWindow`, else from the review model's known window, else falls back to `120_000`.
   */
  maxInputTokens?: number | null;
  /** Model context window size in tokens (used to derive default `maxInputTokens`). */
  contextWindow?: number | null;
  /** Wall-clock deadline for the whole review in ms (default 120_000). */
  timeoutMs?: number;
}

export interface RunPostTurnReviewOptions extends ReviewBudgetOptions {
  sessionId: string;
  dispatchId?: string;
  transport: ModelTransport;
  model: string;
  /** Snapshot of the session messages after the finished turn (deep-cloned before use). */
  messages: readonly ModelMessage[];
  /** Same system prompt as the parent turn for prompt-cache prefix parity. */
  systemPrompt?: string | readonly ModelTextBlock[];
  /**
   * The parent turn's tool schemas, advertised as they are so the prompt-cache prefix stays byte-identical
   * while dispatch strictly enforces the review tool allowlist.
   */
  advertisedTools?: readonly ModelToolDefinition[];
  /**
   * Advertise `advertisedTools` on the wire for cache parity (default true). The review's own tools are
   * advertised instead when this is false, when no parent tools are given, or when the parent's list lacks
   * one of the review's tools (the model couldn't call it, and the cache can't match anyway).
   */
  preserveCacheTools?: boolean;
  reviewMemory: boolean;
  reviewSkills: boolean;
  /** Optional explicit focus instruction (manual refine). */
  focus?: string | null;
  /** Attended manual review relaxes Hermes's unattended memory delete gate (default false). */
  attended?: boolean;
  /** Memory store backing the review's `memory` tool. */
  memoryStore?: MemoryStore | null;
  /** Skill catalog backing the review's read-only `skills_list` / `skill_view`. */
  skillCatalog?: SkillCatalog | null;
  /** Skill manager backing the review's `skill_manage` tool. */
  skillManager?: SkillManager | null;
  /** Turn policy enforced fail-closed alongside the review tool allowlist. */
  policy?: CompiledToolPolicy | null;
  cwd?: string;
  commandsHome?: string;
  effort?: ModelEffort;
  reasoning?: ModelReasoningOptions;
  maxTokens?: number;
  cacheTtl?: '5m' | '1h';
  /** External abort signal (new turn on same session, session forget, or engine shutdown). */
  signal?: AbortSignal;
  /** Extra synchronous fence checked before every model call and every tool execution. */
  shouldAbort?: () => boolean;
}

const UNATTENDED_MEMORY_DELETE_ERROR =
  "Background review may not delete memory entries ('patch'/'remove', including in a batch); 'add' is still available.";

/**
 * Resolves Hermes's aggregate budget of uncached input tokens for one review pass (`null` = disabled): 75% of the
 * context window, at most 600k. Without a given window the review model's known window is used; an unknown model
 * keeps the cautious 120k.
 */
export function resolveReviewInputTokenBudget(
  options: ReviewBudgetOptions & { model?: string } = {},
): number | null {
  if (typeof options.maxInputTokens === 'number' && Number.isFinite(options.maxInputTokens)) {
    return options.maxInputTokens > 0 ? Math.trunc(options.maxInputTokens) : null;
  }
  const win =
    typeof options.contextWindow === 'number' && options.contextWindow > 0
      ? options.contextWindow
      : options.model
        ? knownContextWindow(options.model)
        : null;
  if (typeof win === 'number' && Number.isFinite(win) && win > 0) {
    return Math.min(
      DEFAULT_REVIEW_MAX_INPUT_TOKENS_CAP,
      Math.max(1, Math.floor(win * DEFAULT_REVIEW_INPUT_CONTEXT_FRACTION)),
    );
  }
  return DEFAULT_REVIEW_MAX_INPUT_TOKENS_FALLBACK;
}

function hasDestructiveMemoryOp(input: MemoryToolInput): boolean {
  if (Array.isArray(input.operations)) {
    return input.operations.some((op) => {
      const act = typeof op?.action === 'string' ? op.action.trim() : '';
      return act === 'patch' || act === 'remove' || act === 'replace';
    });
  }
  const act = typeof input.action === 'string' ? input.action.trim() : '';
  return act === 'patch' || act === 'remove' || act === 'replace';
}

/**
 * Wraps Digger's `memory` tool with Hermes's unattended review gate: `add` works normally while
 * `patch` and `remove` (single or inside a batch) are refused so an unattended review never deletes
 * existing memory entries.
 */
export function createReviewMemoryTool(
  store: MemoryStore | null,
  options: { attended?: boolean } = {},
): DiggerTool<MemoryToolInput> {
  const inner = createMemoryTool(store);
  if (options.attended) return inner;
  return {
    ...inner,
    async run(input: MemoryToolInput, ctx) {
      if (input && hasDestructiveMemoryOp(input)) {
        return {
          content: JSON.stringify({ success: false, error: UNATTENDED_MEMORY_DELETE_ERROR }),
          isError: true,
        };
      }
      return inner.run(input, ctx);
    },
  };
}

/**
 * Wraps `skill_view` to record viewed skill files into `readTracker` for read-before-write enforcement. The skill
 * reads as it did in the chat: `sessionId` (the reviewed chat's) fills `${HERMES_SESSION_ID}` in its text.
 */
export function createReviewSkillViewTool(
  catalog: SkillCatalog,
  readTracker: SkillReadTracker,
  sessionId?: string | null,
): DiggerTool<SkillViewInput> {
  const inner = createSkillViewTool(catalog);
  return {
    ...inner,
    async run(input: SkillViewInput) {
      const name = typeof input?.name === 'string' ? input.name : '';
      const filePath =
        typeof input?.file_path === 'string' && input.file_path.trim() ? input.file_path.trim() : undefined;
      const result = await catalog.view(name, filePath, { sessionId: sessionId ?? null });
      if (result.success && result.skill_dir) {
        const viewedPath = filePath ? join(result.skill_dir, filePath) : join(result.skill_dir, 'SKILL.md');
        await readTracker.markRead(viewedPath);
      }
      return {
        content: JSON.stringify(result),
        ...(result.success ? {} : { isError: true }),
      };
    },
  };
}

function cloneMessages(messages: readonly ModelMessage[]): ModelMessage[] {
  try {
    return structuredClone(messages) as ModelMessage[];
  } catch {
    return JSON.parse(JSON.stringify(messages)) as ModelMessage[];
  }
}

function extractText(message: ModelAssistantMessage, fallback: string): string {
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((b): b is ModelTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
  return fallback;
}

type StreamOutcome =
  | {
      kind: 'complete';
      message: ModelAssistantMessage;
      text: string;
      toolCalls: readonly ModelToolCall[];
      usage: ModelUsage;
    }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string };

async function nextWithAbort(
  iterator: AsyncIterator<ModelEvent>,
  signal: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; result: IteratorResult<ModelEvent> }> {
  if (signal.aborted) return { aborted: true };
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve({ aborted: true });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    iterator.next().then(
      (result) => {
        signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        resolve({ aborted: false, result });
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        reject(err);
      },
    );
  });
}

async function callModelOnce(
  transport: ModelTransport,
  request: ModelRequest,
  signal: AbortSignal,
): Promise<StreamOutcome> {
  let streamedText = '';
  const streamedCalls: ModelToolCall[] = [];
  let completion: Extract<ModelEvent, { type: 'message_complete' }> | null = null;
  let iterator: AsyncIterator<ModelEvent> | null = null;

  try {
    iterator = transport.stream(request)[Symbol.asyncIterator]();
    while (true) {
      const step = await nextWithAbort(iterator, signal);
      if (step.aborted || signal.aborted) return { kind: 'cancelled' };
      if (step.result.done) break;
      const ev = step.result.value;
      if (ev.type === 'text_delta') {
        streamedText += ev.text;
      } else if (ev.type === 'tool_call') {
        streamedCalls.push(ev.call);
      } else if (ev.type === 'message_complete') {
        completion = ev;
      } else if (ev.type === 'error') {
        if (signal.aborted || ev.error.code === 'cancelled') return { kind: 'cancelled' };
        return { kind: 'error', message: ev.error.message };
      }
    }
  } catch (err) {
    if (signal.aborted) return { kind: 'cancelled' };
    if (err instanceof ModelTransportError) {
      return err.code === 'cancelled' ? { kind: 'cancelled' } : { kind: 'error', message: err.message };
    }
    return { kind: 'error', message: err instanceof Error ? err.message : String(err) };
  } finally {
    // Every way out closes the stream, so the transport's own cleanup (its model slot, process and temp folder) runs
    // even after an error event left it waiting. Not awaited: a stream still waiting on its model closes by itself
    // once its pending read settles.
    void iterator?.return?.().catch(() => {});
  }

  if (signal.aborted) return { kind: 'cancelled' };
  if (!completion) return { kind: 'error', message: 'Review model stream ended without a final message.' };
  if (completion.stopReason === 'cancelled') return { kind: 'cancelled' };

  const text = extractText(completion.message, streamedText);
  const toolCalls =
    completion.message.toolCalls && completion.message.toolCalls.length > 0
      ? completion.message.toolCalls
      : streamedCalls;
  const message: ModelAssistantMessage =
    toolCalls.length > 0 && (!completion.message.toolCalls || completion.message.toolCalls.length === 0)
      ? { ...completion.message, toolCalls }
      : completion.message;

  return { kind: 'complete', message, text, toolCalls, usage: completion.usage };
}

function summarizeAction(toolName: string, rawContent: string): ReviewActionRecord | null {
  if (toolName !== 'memory' && toolName !== 'skill_manage') return null;
  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(rawContent) as unknown;
    if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
    parsed = val as Record<string, unknown>;
  } catch {
    return null;
  }
  if (parsed.success !== true) return null;

  if (toolName === 'memory') {
    const target = typeof parsed.target === 'string' ? parsed.target : 'memory';
    const label = target === 'user' ? 'User profile' : 'Memory';
    const msg = typeof parsed.message === 'string' && parsed.message ? parsed.message : `${label} updated`;
    return { tool: 'memory', summary: msg };
  }

  if (Array.isArray(parsed.results) && parsed.operations_applied) {
    const parts: string[] = [];
    for (const row of parsed.results) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      if (r.success !== true) continue;
      const nm = typeof r.name === 'string' ? r.name : '';
      const act = typeof r.action === 'string' ? r.action : '';
      if (nm && act) parts.push(`Skill '${nm}' (${act})`);
    }
    if (parts.length > 0) return { tool: 'skill_manage', summary: parts.join(', ') };
  }

  const msg = typeof parsed.message === 'string' && parsed.message ? parsed.message : 'Skill updated';
  return { tool: 'skill_manage', summary: msg };
}

function classifyActions(actions: readonly ReviewActionRecord[]): ReviewResultKind {
  const hasMemory = actions.some((a) => a.tool === 'memory');
  const hasSkill = actions.some((a) => a.tool === 'skill_manage');
  if (hasMemory && hasSkill) return 'skill+memory';
  if (hasSkill) return 'skill';
  if (hasMemory) return 'memory';
  return 'none';
}

/**
 * Runs one detached Hermes-style review pass over a cloned snapshot of the finished turn.
 * Never throws; always returns a `ReviewOutcome` containing all accumulated model usage.
 */
export async function runPostTurnReview(options: RunPostTurnReviewOptions): Promise<ReviewOutcome> {
  const maxIterations = Math.max(1, Math.trunc(options.maxIterations ?? DEFAULT_REVIEW_MAX_ITERATIONS));
  const inputTokenBudget = resolveReviewInputTokenBudget(options);
  const timeoutMs = options.timeoutMs ?? DEFAULT_REVIEW_TIMEOUT_MS;

  const usageAcc = new TurnUsageAccumulator();
  const actions: ReviewActionRecord[] = [];
  let modelCalls = 0;
  let lastText = '';

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    if (!controller.signal.aborted) controller.abort(options.signal?.reason ?? 'cancelled');
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0 && Number.isFinite(timeoutMs)
      ? setTimeout(() => {
          timedOut = true;
          if (!controller.signal.aborted) controller.abort('review_timeout');
        }, timeoutMs)
      : null;
  timer?.unref?.();

  const isAborted = (): boolean => controller.signal.aborted || Boolean(options.shouldAbort?.());

  const makeOutcome = (status: ReviewRunStatus, error?: string): ReviewOutcome => ({
    sessionId: options.sessionId,
    ...(options.dispatchId ? { dispatchId: options.dispatchId } : {}),
    status,
    reviewMemory: options.reviewMemory,
    reviewSkills: options.reviewSkills,
    modelCalls,
    usage: usageAcc.snapshot(),
    actions,
    resultKind: classifyActions(actions),
    finalText: lastText,
    ...(error ? { error } : {}),
  });

  try {
    if (isAborted()) return makeOutcome(timedOut ? 'timeout' : 'cancelled');

    const memoryStoreReady =
      Boolean(options.memoryStore) &&
      Boolean(options.memoryStore?.memoryEnabled || options.memoryStore?.userProfileEnabled);
    const memoryAllowed =
      options.reviewMemory && memoryStoreReady && (!options.policy || options.policy.canAllowTool('memory'));

    const skillsAllowed =
      options.reviewSkills &&
      Boolean(options.skillManager) &&
      (!options.policy || options.policy.canAllowTool('skill_manage'));

    if (!memoryAllowed && !skillsAllowed) {
      return makeOutcome('completed');
    }

    // Build strictly the review's own tool instances.
    const readTracker = new SkillReadTracker();
    // biome-ignore lint/suspicious/noExplicitAny: review tool registry holds heterogeneously typed DiggerTool instances
    const reviewTools = new Map<string, DiggerTool<any>>();

    if (memoryAllowed && options.memoryStore) {
      reviewTools.set('memory', createReviewMemoryTool(options.memoryStore, { attended: options.attended }));
    }
    if (skillsAllowed && options.skillManager) {
      if (options.skillCatalog) {
        if (!options.policy || options.policy.canAllowTool('skills_list')) {
          reviewTools.set('skills_list', createSkillsListTool(options.skillCatalog));
        }
        if (!options.policy || options.policy.canAllowTool('skill_view')) {
          reviewTools.set(
            'skill_view',
            createReviewSkillViewTool(options.skillCatalog, readTracker, options.sessionId),
          );
        }
      }
      reviewTools.set(
        'skill_manage',
        createSkillManageTool(options.skillManager, {
          origin: 'background_review',
          readTracker,
        }),
      );
    }

    const reviewToolDefs: ModelToolDefinition[] = [...reviewTools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));

    // Advertise the parent's exact tools[] for prompt-cache parity; dispatch always enforces reviewTools.
    const parentTools = options.advertisedTools ?? [];
    const parentNames = new Set(parentTools.map((t) => t.name));
    const advertisedTools: readonly ModelToolDefinition[] =
      options.preserveCacheTools !== false &&
      parentTools.length > 0 &&
      reviewToolDefs.every((t) => parentNames.has(t.name))
        ? parentTools
        : reviewToolDefs;

    const reviewPrompt = buildReviewPrompt({
      reviewMemory: options.reviewMemory,
      reviewSkills: options.reviewSkills,
      memoryAllowed,
      skillsAllowed,
      focus: options.focus,
    });

    // Deep-clone parent messages so the review can NEVER mutate live session history.
    const messages: ModelMessage[] = [
      ...cloneMessages(options.messages),
      { role: 'user', content: reviewPrompt },
    ];

    let totalInputTokens = 0;

    while (true) {
      if (isAborted()) return makeOutcome(timedOut ? 'timeout' : 'cancelled');
      if (modelCalls >= maxIterations) return makeOutcome('max_iterations');
      if (inputTokenBudget !== null && totalInputTokens >= inputTokenBudget) {
        return makeOutcome('budget_exhausted');
      }

      const planned = planModelRequestCache({
        system: options.systemPrompt,
        tools: advertisedTools,
        messages,
        ttl: options.cacheTtl,
        oneShot: false,
      });

      const request: ModelRequest = {
        model: options.model,
        ...(options.systemPrompt !== undefined ? { system: options.systemPrompt } : {}),
        messages: [...planned.messages],
        tools: advertisedTools,
        ...(options.effort !== undefined ? { effort: options.effort } : {}),
        ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        cache: planned.cache,
        ...(timeoutMs > 0 ? { timeoutMs } : {}),
        signal: controller.signal,
      };

      modelCalls += 1;
      const result = await callModelOnce(options.transport, request, controller.signal);

      if (result.kind === 'cancelled') {
        return makeOutcome(timedOut ? 'timeout' : 'cancelled');
      }
      if (result.kind === 'error') {
        return makeOutcome('error', result.message);
      }

      usageAcc.recordCall({
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        cacheReadTokens: result.usage.cacheReadTokens,
        cacheWriteTokens: result.usage.cacheWriteTokens,
        ...(typeof result.usage.costUsd === 'number' ? { costUsd: result.usage.costUsd } : {}),
      });
      // Only input the model hadn't cached counts, as in Hermes: replaying a long chat from the cache would
      // otherwise use the whole budget on the first call and leave the review no room to save anything.
      totalInputTokens += result.usage.uncachedInputTokens;
      lastText = result.text;

      messages.push(result.message);

      if (result.toolCalls.length === 0) {
        return makeOutcome('completed');
      }

      // Check before executing tools that we are neither aborted nor out of iterations/budget.
      if (isAborted()) return makeOutcome(timedOut ? 'timeout' : 'cancelled');

      const toolResults: ModelToolResultMessage[] = [];
      for (const call of result.toolCalls) {
        if (isAborted()) return makeOutcome(timedOut ? 'timeout' : 'cancelled');

        const tool = reviewTools.get(call.name);
        if (!tool) {
          toolResults.push({
            role: 'tool',
            toolCallId: call.id,
            content: buildReviewToolDenyMessage(call.name, { memoryAllowed, skillsAllowed }),
            isError: true,
          });
          continue;
        }

        if (call.unparsed) {
          toolResults.push({
            role: 'tool',
            toolCallId: call.id,
            content: `Malformed JSON arguments for tool '${call.name}'.`,
            isError: true,
          });
          continue;
        }

        // Fail-closed policy check; interactive asks auto-deny in unattended reviews.
        if (options.policy) {
          const decision = await options.policy.evaluate(call.name, call.input, {
            cwd: options.cwd ?? process.cwd(),
            ...(options.commandsHome ? { commandsHome: options.commandsHome } : {}),
          });
          if (decision.action !== 'allow') {
            toolResults.push({
              role: 'tool',
              toolCallId: call.id,
              content:
                decision.action === 'block'
                  ? decision.message
                  : `Background review auto-denied interactive approval for '${call.name}'.`,
              isError: true,
            });
            continue;
          }
        }

        if (isAborted()) return makeOutcome(timedOut ? 'timeout' : 'cancelled');

        try {
          const out = await tool.run(call.input, { signal: controller.signal });
          toolResults.push({
            role: 'tool',
            toolCallId: call.id,
            content: out.content,
            ...(out.isError ? { isError: true } : {}),
          });
          if (!out.isError) {
            const actionRec = summarizeAction(call.name, out.content);
            if (actionRec) actions.push(actionRec);
          }
        } catch (err) {
          toolResults.push({
            role: 'tool',
            toolCallId: call.id,
            content: JSON.stringify({
              success: false,
              error: err instanceof Error ? err.message : String(err),
            }),
            isError: true,
          });
        }
      }

      messages.push(...toolResults);
    }
  } catch (err) {
    return makeOutcome('error', err instanceof Error ? err.message : String(err));
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onExternalAbort);
  }
}
