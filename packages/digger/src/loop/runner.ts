/**
 * Digger's agent turn loop, modelled on Pi's `pi-agent-core` with Whombat's crash-safety,
 * timing, prompt-cache, steering, and per-request tool/effort semantics.
 */
import { planModelRequestCache } from '../context/cache.js';
import {
  type ModelAssistantMessage,
  type ModelContentBlock,
  type ModelErrorInfo,
  type ModelEvent,
  type ModelMessage,
  type ModelRequest,
  type ModelStopReason,
  type ModelTextBlock,
  type ModelToolCall,
  type ModelToolDefinition,
  type ModelToolResultMessage,
  type ModelTransport,
  ModelTransportError,
  type ModelUsage,
} from '../model/types.js';
import type { DiggerSession } from '../session/store.js';
import { mapModelErrorInfo, mapModelFailure, TurnUsageAccumulator } from '../usage/index.js';
import {
  type CompletedWrite,
  formatUncertainWriteRefusal,
  UNCERTAIN_WRITE_ERROR_CODE,
} from '../writes/types.js';
import {
  createRepeatGuardState,
  formatRepeatStopMessage,
  resetRepeatGuardState,
  resolveRepeatGuardConfig,
  TOOL_REPEAT_LIMIT_CODE,
} from './repeat-guard.js';
import { executeToolBatch } from './tools.js';
import {
  DEFAULT_MAX_MODEL_CALLS,
  type DiggerLoopResult,
  LOOP_TIMING_PHASES,
  type LoopEventSink,
  type LoopRetryOptions,
  type LoopTool,
  type QueuedMessage,
  type RunDiggerLoopOptions,
} from './types.js';

const MAX_MODEL_CALLS_ERROR_CODE = 'max_model_calls';
const DEFAULT_STREAM_CANCEL_GRACE_MS = 3000;
const DEFAULT_RETRY_BASE_MS = 1000;
const DEFAULT_RETRY_MAX_MS = 30_000;

async function closeIteratorWithGrace(
  iterator: AsyncIterator<ModelEvent> | null,
  graceMs = DEFAULT_STREAM_CANCEL_GRACE_MS,
): Promise<void> {
  if (!iterator?.return) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const closing = Promise.resolve(iterator.return()).catch(() => {});
    await Promise.race([
      closing,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, graceMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal.addEventListener('abort', done, { once: true });
  });
}

function isRetryableTransientModelError(error: ModelErrorInfo): boolean {
  if (!error.retryable) return false;
  if (
    error.credentialState === 'quota_exhausted' ||
    error.credentialState === 'auth_revoked' ||
    error.credentialState === 'auth_expired'
  ) {
    return false;
  }
  return (
    error.code === 'overloaded' ||
    error.code === 'rate_limit' ||
    error.statusCode === 429 ||
    error.statusCode === 529
  );
}

function computeRetryDelayMs(
  error: ModelErrorInfo,
  retryIndex: number,
  retryOpts: Required<Pick<LoopRetryOptions, 'baseDelayMs' | 'maxDelayMs'>>,
  nowMs: number,
): number {
  const exp = Math.min(retryOpts.maxDelayMs, Math.round(retryOpts.baseDelayMs * 2 ** retryIndex));
  let hintMs = 0;
  if (
    typeof error.retryAfterMs === 'number' &&
    Number.isFinite(error.retryAfterMs) &&
    error.retryAfterMs > 0
  ) {
    hintMs = Math.round(error.retryAfterMs);
  } else if (error.credentialUntil) {
    const until = Date.parse(error.credentialUntil);
    if (!Number.isNaN(until) && until > nowMs) {
      hintMs = Math.round(until - nowMs);
    }
  }
  if (hintMs > 0) {
    return Math.min(retryOpts.maxDelayMs, Math.max(exp, hintMs));
  }
  return exp;
}

function extractAssistantText(message: ModelAssistantMessage, fallback: string): string {
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((b): b is ModelTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
  return fallback;
}

type StreamConsumeResult =
  | {
      kind: 'complete';
      message: ModelAssistantMessage;
      text: string;
      toolCalls: readonly ModelToolCall[];
      stopReason: ModelStopReason;
      usage: ModelUsage;
      refusal: string | null;
    }
  | { kind: 'cancelled' }
  | { kind: 'error'; error: ModelErrorInfo; emittedText: boolean };

async function nextEventWithAbort(
  iterator: AsyncIterator<ModelEvent>,
  signal: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; result: IteratorResult<ModelEvent> }> {
  if (signal.aborted) return { aborted: true };
  return await new Promise((resolve, reject) => {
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

async function consumeModelStream(
  transport: ModelTransport,
  request: ModelRequest,
  signal: AbortSignal,
  emit: LoopEventSink,
  now: () => number,
): Promise<StreamConsumeResult> {
  let streamedText = '';
  let emittedThinking = false;
  const streamedToolCalls: ModelToolCall[] = [];
  let completion: Extract<ModelEvent, { type: 'message_complete' }> | null = null;
  let responseTimingEmitted = false;

  const emitResponseTiming = async (usedSpare?: boolean) => {
    if (responseTimingEmitted) return;
    responseTimingEmitted = true;
    await emit({
      type: 'timing',
      phase: LOOP_TIMING_PHASES.modelResponse,
      atMs: now(),
      ...(usedSpare !== undefined ? { usedSpare } : {}),
    });
  };

  let iterator: AsyncIterator<ModelEvent> | null = null;
  try {
    iterator = transport.stream(request)[Symbol.asyncIterator]();
    while (true) {
      const step = await nextEventWithAbort(iterator, signal);
      if (step.aborted || signal.aborted) return { kind: 'cancelled' };
      if (step.result.done) break;
      const ev = step.result.value;

      switch (ev.type) {
        case 'text_delta':
          streamedText += ev.text;
          await emit({ type: 'text_delta', text: ev.text });
          break;
        case 'thinking_delta':
          if (!emittedThinking) {
            emittedThinking = true;
            await emit({ type: 'thinking' });
          }
          break;
        case 'progress':
          await emit({ type: 'thinking' });
          break;
        case 'rate_limit':
          if (ev.reading.observation) {
            await emit({ type: 'rate_limits', usage: ev.reading.observation });
          }
          break;
        case 'tool_call':
          streamedToolCalls.push(ev.call);
          break;
        case 'message_complete':
          completion = ev;
          await emitResponseTiming(ev.usage.admission?.usedSpare);
          break;
        case 'error':
          await emitResponseTiming();
          if (signal.aborted || ev.error.code === 'cancelled') return { kind: 'cancelled' };
          return { kind: 'error', error: ev.error, emittedText: streamedText.length > 0 };
        default:
          break;
      }
    }
  } catch (err) {
    if (signal.aborted) return { kind: 'cancelled' };
    await emitResponseTiming();
    if (err instanceof ModelTransportError) {
      return { kind: 'error', error: err.toErrorInfo(), emittedText: streamedText.length > 0 };
    }
    return {
      kind: 'error',
      error: {
        message: err instanceof Error ? err.message : String(err),
        code: 'native_error',
        retryable: false,
      },
      emittedText: streamedText.length > 0,
    };
  } finally {
    // Every way out closes the stream. A transport holds a model slot, a process and a temp folder until its own
    // cleanup runs, and a stream left waiting after its error event never runs it. Closing a finished stream does
    // nothing.
    await closeIteratorWithGrace(iterator);
  }

  if (signal.aborted) return { kind: 'cancelled' };

  if (!completion) {
    await emitResponseTiming();
    return {
      kind: 'error',
      error: {
        message: 'Model stream ended without a final message.',
        code: 'upstream_incomplete',
        retryable: true,
      },
      emittedText: streamedText.length > 0,
    };
  }

  if (completion.stopReason === 'cancelled') {
    return { kind: 'cancelled' };
  }

  const text = extractAssistantText(completion.message, streamedText);
  const toolCalls =
    completion.message.toolCalls && completion.message.toolCalls.length > 0
      ? completion.message.toolCalls
      : streamedToolCalls;
  const message: ModelAssistantMessage =
    toolCalls.length > 0 && (!completion.message.toolCalls || completion.message.toolCalls.length === 0)
      ? { ...completion.message, toolCalls }
      : completion.message;

  return {
    kind: 'complete',
    message,
    text,
    toolCalls,
    stopReason: completion.stopReason,
    usage: completion.usage,
    refusal: completion.refusal ?? completion.message.refusal ?? null,
  };
}

/** Finds any `tool_use` calls on the trailing assistant block that lack a matching `tool` result. */
function findDanglingToolCalls(messages: readonly ModelMessage[]): ModelToolCall[] {
  if (messages.length === 0) return [];
  // Walk back past any trailing tool results to see the immediately preceding assistant message.
  let idx = messages.length - 1;
  const answeredIds = new Set<string>();
  while (idx >= 0) {
    const current = messages[idx];
    if (current?.role !== 'tool') break;
    answeredIds.add(current.toolCallId);
    idx -= 1;
  }
  const msg = messages[idx];
  if (msg?.role !== 'assistant' || !msg.toolCalls || msg.toolCalls.length === 0) {
    return [];
  }
  return msg.toolCalls.filter((tc) => !answeredIds.has(tc.id));
}

/**
 * Ensures any dangling `tool_use` calls left by a prior crash are closed with tool results,
 * and on a retry reconciles completed writes from the per-dispatch write record into session history
 * before calling the model so completed writes are known as done and never re-run.
 */
async function prepareSessionHistoryForTurn(
  session: DiggerSession,
  prompt: string | readonly ModelContentBlock[],
  dispatchId: string,
  attempt: number,
  completedWrites: readonly CompletedWrite[],
): Promise<void> {
  if (attempt <= 1) {
    // Defensively close any dangling tool_use from a previous turn that crashed before closing.
    const dangling = findDanglingToolCalls(session.messages);
    if (dangling.length > 0) {
      await session.appendMany(
        dangling.map((tc) => ({
          role: 'tool' as const,
          toolCallId: tc.id,
          content: 'Previous tool call was interrupted.',
          isError: true,
        })),
        { dispatchId },
      );
    }
    await session.append({ role: 'user', content: prompt }, { dispatchId });
    return;
  }

  // Retry (attempt > 1): keep the resumed session, ensure the dispatch's trigger user prompt is present,
  // and ensure every completed write from the write record appears as done in history.
  const hasDispatchPrompt = session.entries.some(
    (entry) => entry.dispatchId === dispatchId && entry.message.role === 'user',
  );
  if (!hasDispatchPrompt) {
    // Close any dangling tool calls from an earlier unrelated turn before appending this dispatch's user prompt.
    const earlierDangling = findDanglingToolCalls(session.messages);
    if (earlierDangling.length > 0) {
      await session.appendMany(
        earlierDangling.map((tc) => ({
          role: 'tool' as const,
          toolCallId: tc.id,
          content: 'Previous tool call was interrupted.',
          isError: true,
        })),
        { dispatchId },
      );
    }
    await session.append({ role: 'user', content: prompt }, { dispatchId });
  }

  const completedById = new Map<string, CompletedWrite>();
  for (const write of completedWrites) completedById.set(write.callId, write);

  // Pair any dangling tool_use on the trailing assistant message with recorded write results (or interrupted error).
  const dangling = findDanglingToolCalls(session.messages);
  if (dangling.length > 0) {
    const repairMessages: ModelToolResultMessage[] = dangling.map((tc) => {
      const done = completedById.get(tc.id);
      if (done) {
        return {
          role: 'tool',
          toolCallId: done.callId,
          content: done.content,
          ...(done.isError ? { isError: true } : {}),
        };
      }
      return {
        role: 'tool',
        toolCallId: tc.id,
        content: 'This tool call did not finish because the previous attempt was interrupted.',
        isError: true,
      };
    });
    await session.appendMany(repairMessages, { dispatchId });
  }

  // If any completed writes are still absent from session history (for example, a retry whose session was
  // missing the assistant/tool pair), synthesize the completed pair so the model sees them as done.
  const recordedToolResultIds = new Set<string>();
  for (const msg of session.messages) {
    if (msg.role === 'tool') recordedToolResultIds.add(msg.toolCallId);
  }
  const missingWrites = completedWrites.filter((w) => !recordedToolResultIds.has(w.callId));
  if (missingWrites.length > 0) {
    const syntheticAssistant: ModelAssistantMessage = {
      role: 'assistant',
      content: null,
      toolCalls: missingWrites.map((w) => ({
        id: w.callId,
        name: w.tool,
        input: w.input ?? {},
      })),
    };
    const syntheticResults: ModelToolResultMessage[] = missingWrites.map((w) => ({
      role: 'tool',
      toolCallId: w.callId,
      content: w.content,
      ...(w.isError ? { isError: true } : {}),
    }));
    await session.appendMany([syntheticAssistant, ...syntheticResults], { dispatchId });
  }

  // Anthropic rejects histories ending in an assistant message: guarantee a trailing user or tool message.
  const last = session.messages[session.messages.length - 1];
  if (!last || last.role === 'assistant') {
    await session.append({ role: 'user', content: prompt }, { dispatchId });
  }
}

/**
 * Runs one complete Digger agent turn against `ModelTransport`, managing session persistence,
 * per-dispatch write safety, parallel read-only / sequential write tool batches, steering & follow-up
 * queues, repeat guard, call cap, Stop via AbortSignal, timing phases, and cumulative token usage.
 */
export async function runDiggerLoop(options: RunDiggerLoopOptions): Promise<DiggerLoopResult> {
  const {
    transport,
    sessionStore,
    writeStore,
    dispatchId,
    resumeSessionId,
    freshIfSessionGone = false,
    queue,
    queueMode = 'all',
    emit,
  } = options;

  const attempt = Math.max(1, Math.floor(options.attempt ?? 1));
  const maxModelCalls = Math.max(1, Math.floor(options.maxModelCalls ?? DEFAULT_MAX_MODEL_CALLS));
  const repeatConfig = resolveRepeatGuardConfig(options.repeatGuard);
  const now = options.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;

  const usageAcc = new TurnUsageAccumulator();
  let modelCalls = 0;
  let lastFinalText = '';
  let activeSessionId: string | null = resumeSessionId ?? null;
  let lastCallUsage: { inputTokens: number; outputTokens: number; measuredMessageCount: number } | null =
    null;

  const finishCancelled = (): DiggerLoopResult => {
    queue?.close();
    return {
      status: 'cancelled',
      sessionId: activeSessionId,
      finalText: lastFinalText,
      modelCalls,
      usage: usageAcc.snapshotOrZero(),
    };
  };

  const finishError = async (
    error:
      | ModelErrorInfo
      | {
          message: string;
          code?: string;
          retryable: boolean;
          credentialState?: 'quota_exhausted' | 'auth_expired' | 'auth_revoked' | 'outage';
          credentialUntil?: string;
        },
    status: DiggerLoopResult['status'] = 'error',
  ): Promise<DiggerLoopResult> => {
    queue?.close();
    const credentialState = 'credentialState' in error ? error.credentialState : undefined;
    const credentialUntil = 'credentialUntil' in error ? error.credentialUntil : undefined;
    await emit({
      type: 'error',
      message: error.message,
      retryable: error.retryable,
      ...(error.code ? { code: error.code } : {}),
      ...(credentialState ? { credentialState } : {}),
      ...(credentialUntil ? { credentialUntil } : {}),
    });
    return {
      status,
      sessionId: activeSessionId,
      finalText: lastFinalText,
      modelCalls,
      usage: usageAcc.snapshotOrZero(),
      error: {
        message: error.message,
        code: error.code ?? 'error',
        retryable: error.retryable,
      },
    };
  };

  if (signal.aborted) {
    return finishCancelled();
  }

  // 1. Open or resume the Digger session.
  let session: DiggerSession | null = null;
  if (resumeSessionId) {
    session = await sessionStore.resume(resumeSessionId);
    if (!session) {
      if (freshIfSessionGone) {
        session = await sessionStore.create();
      } else {
        return await finishError({
          message: 'Session could not be found on this host.',
          code: 'session_not_found',
          retryable: true,
        });
      }
    }
  } else {
    session = await sessionStore.create();
  }

  activeSessionId = session.id;
  await emit({ type: 'session', sessionId: session.id });
  await emit({ type: 'timing', phase: LOOP_TIMING_PHASES.ready, atMs: now() });

  if (signal.aborted) {
    return finishCancelled();
  }

  // 2. On retry (attempt > 1), inspect the per-dispatch write record BEFORE calling the model.
  let priorCompletedWrites: readonly CompletedWrite[] = [];
  const priorSucceededWrites = new Map<string, CompletedWrite>();

  if (attempt > 1) {
    const inspection = await writeStore.inspect(dispatchId);
    if (inspection.uncertain.length > 0) {
      queue?.close();
      const refusal = formatUncertainWriteRefusal(inspection.uncertain);
      const err = {
        message: refusal,
        code: UNCERTAIN_WRITE_ERROR_CODE,
        retryable: false,
      };
      await emit({
        type: 'error',
        message: err.message,
        code: err.code,
        retryable: err.retryable,
      });
      return {
        status: 'uncertain_write',
        sessionId: session.id,
        finalText: '',
        modelCalls: 0,
        usage: usageAcc.snapshotOrZero(),
        error: err,
        uncertainWrites: inspection.uncertain,
      };
    }

    priorCompletedWrites = inspection.completed;
    for (const write of inspection.completed) {
      if (write.ok && write.attempt < attempt) {
        priorSucceededWrites.set(`${write.tool}\0${write.inputDigest}`, write);
      }
    }
  }

  // 3. Reconcile history & append this turn's prompt.
  await prepareSessionHistoryForTurn(session, options.prompt, dispatchId, attempt, priorCompletedWrites);

  const repeatState = createRepeatGuardState();

  const resolveTools = (): readonly LoopTool[] => {
    const raw = options.tools;
    if (!raw) return [];
    return typeof raw === 'function' ? raw() : raw;
  };

  const resolveSystem = (): string | readonly ModelTextBlock[] | undefined => {
    const raw = options.system;
    if (raw === undefined) return undefined;
    return typeof raw === 'function' ? raw() : raw;
  };

  const injectQueuedMessages = async (messages: readonly QueuedMessage[]): Promise<void> => {
    if (messages.length === 0) return;
    resetRepeatGuardState(repeatState);
    const modelMsgs: ModelMessage[] = messages.map((m) => ({
      role: 'user',
      content: m.content,
    }));
    await session.appendMany(modelMsgs, { dispatchId });
    for (const msg of messages) {
      if (msg.id) {
        await emit({ type: 'steered', id: msg.id });
      }
    }
  };

  // Pick up any steering messages queued before the first model call.
  if (queue) {
    const earlySteers = queue.drainSteer(queueMode);
    if (earlySteers.length > 0) {
      await injectQueuedMessages(earlySteers);
    }
  }

  // 4. Outer loop: handles follow-up messages after the agent would otherwise finish.
  while (true) {
    let continueInner = true;

    // Inner loop: runs model calls, tool batches, and mid-turn steering messages.
    while (continueInner) {
      if (signal.aborted) {
        return finishCancelled();
      }

      if (modelCalls >= maxModelCalls) {
        return await finishError(
          {
            message:
              'I reached the step limit for one turn before finishing. Ask me to continue if you want me to keep going.',
            code: MAX_MODEL_CALLS_ERROR_CODE,
            retryable: false,
          },
          'max_model_calls',
        );
      }

      const currentTools = resolveTools();
      let currentSystem = resolveSystem();
      let toolDefs: readonly ModelToolDefinition[] = currentTools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      let messagesSnapshot: readonly ModelMessage[] = session.messages;

      if (options.beforeModelCall) {
        const patch = await options.beforeModelCall({
          session,
          messages: messagesSnapshot,
          system: currentSystem,
          tools: toolDefs,
          model: options.model,
          modelCalls,
          usage: usageAcc.snapshotOrZero(),
          lastCallUsage,
          signal,
        });
        if (signal.aborted) {
          return finishCancelled();
        }
        if (patch?.usage) {
          usageAcc.recordSubRun(patch.usage);
        }
        if (patch?.messages) {
          if (patch.messages !== messagesSnapshot) lastCallUsage = null;
          messagesSnapshot = patch.messages;
        }
        if (patch?.system !== undefined) currentSystem = patch.system;
        if (patch?.tools) toolDefs = patch.tools;
      }

      const plannedCache = planModelRequestCache({
        system: currentSystem,
        tools: toolDefs,
        messages: messagesSnapshot,
        ttl: options.cache?.ttl,
        oneShot: options.cache?.oneShot,
        lateBlock: options.cache?.lateBlock,
      });

      const request: ModelRequest = {
        model: options.model,
        ...(currentSystem !== undefined ? { system: currentSystem } : {}),
        messages: plannedCache.messages,
        ...(toolDefs.length > 0 ? { tools: toolDefs } : {}),
        ...(options.effort !== undefined ? { effort: options.effort } : {}),
        ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.stopSequences !== undefined ? { stopSequences: options.stopSequences } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.topP !== undefined ? { topP: options.topP } : {}),
        ...(options.responseFormat !== undefined ? { responseFormat: options.responseFormat } : {}),
        cache: plannedCache.cache,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        signal,
      };

      const maxRetries = Math.max(0, Math.floor(options.retry?.maxRetries ?? 0));
      const baseDelayMs = Math.max(0, Math.floor(options.retry?.baseDelayMs ?? DEFAULT_RETRY_BASE_MS));
      const maxDelayMs = Math.max(baseDelayMs, Math.floor(options.retry?.maxDelayMs ?? DEFAULT_RETRY_MAX_MS));
      const retrySleep = options.retry?.sleep ?? abortableSleep;

      modelCalls += 1;
      await emit({
        type: 'timing',
        phase: modelCalls === 1 ? LOOP_TIMING_PHASES.firstModelRequest : LOOP_TIMING_PHASES.modelRequest,
        atMs: now(),
      });

      let streamResult = await consumeModelStream(transport, request, signal, emit, now);
      let retryIndex = 0;
      while (
        streamResult.kind === 'error' &&
        !streamResult.emittedText &&
        retryIndex < maxRetries &&
        isRetryableTransientModelError(streamResult.error) &&
        !signal.aborted
      ) {
        const delayMs = computeRetryDelayMs(
          streamResult.error,
          retryIndex,
          { baseDelayMs, maxDelayMs },
          now(),
        );
        await retrySleep(delayMs, signal);
        if (signal.aborted) {
          return finishCancelled();
        }
        retryIndex += 1;
        streamResult = await consumeModelStream(transport, request, signal, emit, now);
      }

      if (streamResult.kind === 'cancelled') {
        return finishCancelled();
      }
      if (streamResult.kind === 'error') {
        const mapped = options.mapModelError
          ? options.mapModelError(streamResult.error)
          : mapModelErrorInfo(streamResult.error, { model: options.model, now: new Date(now()) });
        return await finishError(mapped, 'error');
      }

      usageAcc.recordCall(streamResult.usage);
      lastCallUsage = {
        inputTokens: streamResult.usage.inputTokens,
        outputTokens: streamResult.usage.outputTokens,
        measuredMessageCount: messagesSnapshot.length,
      };

      if (streamResult.stopReason === 'refusal') {
        const refusalText =
          streamResult.refusal?.trim() ||
          streamResult.text.trim() ||
          'The model declined to answer this request.';
        const mapped = mapModelFailure({ kind: 'refused', detail: refusalText, code: 'refusal' });
        return await finishError(mapped, 'error');
      }

      // Persist the assistant message BEFORE executing any tool (crash durability invariant).
      await session.append(streamResult.message, { dispatchId });

      if (streamResult.toolCalls.length > 0) {
        // Never start tools when no model call remains to observe their results.
        if (modelCalls >= maxModelCalls) {
          const capResults: ModelToolResultMessage[] = streamResult.toolCalls.map((tc) => ({
            role: 'tool',
            toolCallId: tc.id,
            content: 'Turn step limit reached; tool was not executed.',
            isError: true,
          }));
          await session.appendMany(capResults, { dispatchId });
          return await finishError(
            {
              message:
                'I reached the step limit for one turn before finishing. Ask me to continue if you want me to keep going.',
              code: MAX_MODEL_CALLS_ERROR_CODE,
              retryable: false,
            },
            'max_model_calls',
          );
        }

        const batch = await executeToolBatch({
          toolCalls: streamResult.toolCalls,
          stopReason: streamResult.stopReason,
          tools: currentTools,
          readOnlyAllowlist: options.readOnlyAllowlist,
          beforeToolCall: options.beforeToolCall,
          repeatState,
          repeatConfig,
          writeStore,
          priorSucceededWrites,
          dispatchId,
          sessionId: session.id,
          attempt,
          signal,
          emit,
        });

        // Fold any nested model usage reported by tools (such as delegated children) into this turn.
        for (const childUsage of batch.usages) {
          usageAcc.recordSubRun(childUsage);
        }

        // Save results strictly in the order the model asked.
        await session.appendMany(batch.messages, { dispatchId });

        if (batch.aborted || signal.aborted) {
          return finishCancelled();
        }

        if (batch.repeatHalted) {
          return await finishError(
            {
              message: formatRepeatStopMessage(),
              code: TOOL_REPEAT_LIMIT_CODE,
              retryable: false,
            },
            'repeat_limit',
          );
        }

        if (batch.terminate) {
          lastFinalText = streamResult.text;
          await emit({ type: 'final', text: lastFinalText, usage: usageAcc.snapshotOrZero() });
          continueInner = false;
        } else {
          // Inject any steers that arrived during tool execution before the next model call.
          if (queue) {
            const steers = queue.drainSteer(queueMode);
            if (steers.length > 0) {
              await injectQueuedMessages(steers);
            }
          }
          continueInner = true;
        }
      } else {
        // Model answered without tool calls: emit `final` with the answer so far and cumulative usage.
        lastFinalText = streamResult.text;
        await emit({ type: 'final', text: lastFinalText, usage: usageAcc.snapshotOrZero() });

        // Only absorb a steer after `final` if another model call fits inside the turn's call cap;
        // otherwise close and let the answer stand so the steer runs as its own turn.
        if (queue && modelCalls < maxModelCalls) {
          const steers = queue.drainSteer(queueMode);
          if (steers.length > 0) {
            await injectQueuedMessages(steers);
            continueInner = true;
            continue;
          }
        }
        continueInner = false;
      }
    }

    if (signal.aborted) {
      return finishCancelled();
    }

    // Agent has no more tool calls and no steering messages: check the follow-up queue.
    if (queue && modelCalls < maxModelCalls) {
      const followUps = queue.drainFollowUp(queueMode);
      if (followUps.length > 0) {
        await injectQueuedMessages(followUps);
        continue;
      }
    }

    // Close queues atomically right before declaring that the final answer stands.
    queue?.close();
    await emit({ type: 'answered' });
    return {
      status: 'done',
      sessionId: session.id,
      finalText: lastFinalText,
      modelCalls,
      usage: usageAcc.snapshotOrZero(),
    };
  }
}
