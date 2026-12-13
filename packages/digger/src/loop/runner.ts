/**
 * Digger's agent turn loop, modelled on Pi's `pi-agent-core` with Whombat's crash-safety,
 * timing, prompt-cache, steering, and per-request tool/effort semantics, and Hermes's robustness: failed model calls
 * are retried, half-done answers get the model going again, a conversation that outgrew the context window is
 * compacted and retried, and a turn that runs out of steps or keeps repeating itself ends with a summary.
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
import {
  CONTEXT_OVERFLOW_ERROR_CODE,
  contextOverflowOf,
  mapModelErrorInfo,
  mapModelFailure,
  TurnUsageAccumulator,
} from '../usage/index.js';
import { editedFileOf, writeEffectOf } from '../writes/effects.js';
import {
  type CompletedWrite,
  DELEGATED_WRITE_CALL_ID_PREFIX,
  formatUncertainWriteRefusal,
  UNCERTAIN_WRITE_ERROR_CODE,
  type UncertainWrite,
} from '../writes/types.js';
import {
  ACT_NOW_NOTE,
  AFTER_ANSWER_NOW_NOTE,
  ANSWER_NOW_NOTE,
  announcesActionWithoutDoingIt,
  boostedOutputLimit,
  CONTINUE_NOTE,
  EMPTY_AFTER_TOOLS_NOTE,
  EMPTY_REPLY_NOTE,
  isSilentReply,
  joinAnswerTexts,
  loopText,
  MAX_ACT_NUDGES,
  MAX_CONTINUATIONS,
  MAX_CUT_OFF_TOOL_REPLIES,
  MAX_CUT_OFF_TOOL_RETRIES,
  MAX_EMPTY_RETRIES,
  MAX_OVERFLOW_RECOVERIES,
  runtimeNote,
  type WrapUpReason,
  wrapUpFallbackText,
  wrapUpNote,
} from './answers.js';
import { createRepeatGuardState, resetRepeatGuardState, resolveRepeatGuardConfig } from './repeat-guard.js';
import { nextRetryDelayMs, resolveRetryPolicy, retryKindOf } from './retry.js';
import { executeToolBatch } from './tools.js';
import {
  DEFAULT_STEP_LIMIT,
  type DiggerLoopResult,
  LOOP_TIMING_PHASES,
  type LoopEventSink,
  type LoopTool,
  type QueuedMessage,
  type RunDiggerLoopOptions,
} from './types.js';

const MAX_MODEL_CALLS_ERROR_CODE = 'max_model_calls';
const DEFAULT_STREAM_CANCEL_GRACE_MS = 3000;
/** While waiting to retry, the loop says it is still busy at least this often, so nothing takes it for stalled. */
const RETRY_HEARTBEAT_MS = 15_000;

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

/** The words of a message's content, whether plain text or blocks. */
function contentText(content: string | readonly ModelContentBlock[] | null | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is ModelTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

/** What the resumed turn reads about a file change that a crash cut off part-way. */
function interruptedEditText(write: UncertainWrite): string {
  const file = editedFileOf(write.input);
  const what = file ? `the change to ${file}` : 'a file change';
  return `The previous attempt was interrupted during ${what}. It may or may not have been made: check the file before doing it again.`;
}

const HELPER_WRITES_LISTED = 20;
const HELPER_WRITE_DETAIL_CHARS = 120;

/**
 * What a cut-off delegate call's helpers had already done. Their calls live only in the helper's own history, so
 * without this the retry would know nothing of them and a new helper could do them again.
 */
function helperWritesText(callId: string, completedWrites: readonly CompletedWrite[]): string {
  const prefix = `${DELEGATED_WRITE_CALL_ID_PREFIX}${callId}:`;
  const done = completedWrites.filter((w) => w.callId.startsWith(prefix) && w.ok && !w.isError);
  if (done.length === 0) return '';
  const lines = done.slice(0, HELPER_WRITES_LISTED).map((w) => {
    const command = typeof w.input?.command === 'string' ? w.input.command : undefined;
    const raw = editedFileOf(w.input) ?? command ?? (w.input ? JSON.stringify(w.input) : '');
    const detail = raw.replace(/\s+/g, ' ').trim();
    const cut =
      detail.length > HELPER_WRITE_DETAIL_CHARS ? `${detail.slice(0, HELPER_WRITE_DETAIL_CHARS)}…` : detail;
    return `- ${w.label ?? w.tool}${cut ? `: ${cut}` : ''}`;
  });
  const more = done.length > HELPER_WRITES_LISTED ? `\n- and ${done.length - HELPER_WRITES_LISTED} more` : '';
  return `\nBefore that, its helpers had already finished these; don't do them again unless they really must happen again:\n${lines.join('\n')}${more}`;
}

/**
 * Ensures any dangling `tool_use` calls left by a prior crash are closed with tool results,
 * and on a retry reconciles completed writes from the per-dispatch write record into session history
 * before calling the model so completed writes are known as done and never re-run. A file edit the crash cut off is
 * named in a note, so the model checks the file instead of the whole turn being refused. Returns whether this call saved
 * the turn's prompt.
 */
async function prepareSessionHistoryForTurn(
  session: DiggerSession,
  prompt: string | readonly ModelContentBlock[],
  dispatchId: string,
  attempt: number,
  completedWrites: readonly CompletedWrite[],
  interruptedEdits: readonly UncertainWrite[] = [],
  unfinishedIds: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  let promptSaved = false;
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
    return (await session.append({ role: 'user', content: prompt }, { dispatchId })) !== null;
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
    promptSaved = (await session.append({ role: 'user', content: prompt }, { dispatchId })) !== null;
  }

  const completedById = new Map<string, CompletedWrite>();
  for (const write of completedWrites) completedById.set(write.callId, write);
  const interruptedById = new Map<string, UncertainWrite>();
  for (const write of interruptedEdits) interruptedById.set(write.callId, write);

  // Pair any dangling tool_use on the trailing assistant message with recorded write results (or interrupted error).
  const dangling = findDanglingToolCalls(session.messages);
  if (dangling.length > 0) {
    const repairMessages: ModelToolResultMessage[] = dangling.map((tc) => {
      // A call id can come back in a later reply. A call left without a result is the one cut off when a start under
      // its id never finished: closing it with an earlier call's result would tell the model it was made.
      const done = unfinishedIds.has(tc.id) ? undefined : completedById.get(tc.id);
      if (done) {
        return {
          role: 'tool',
          toolCallId: done.callId,
          content: done.content,
          ...(done.isError ? { isError: true } : {}),
        };
      }
      const interrupted = interruptedById.get(tc.id);
      return {
        role: 'tool',
        toolCallId: tc.id,
        content: interrupted
          ? interruptedEditText(interrupted)
          : `This tool call did not finish because the previous attempt was interrupted.${helperWritesText(tc.id, completedWrites)}`,
        isError: true,
      };
    });
    await session.appendMany(repairMessages, { dispatchId });
  }

  // If any completed writes are still absent from session history (for example, a retry whose session was
  // missing the assistant/tool pair), synthesize the completed pair so the model sees them as done.
  // A server can reuse a call id, within a turn and across turns, so ids are counted: each result this turn saved
  // stands for one finished write under its id, the earliest first, and any write beyond that count is missing.
  const resultsLeft = new Map<string, number>();
  for (const { message: msg, dispatchId: savedFor } of session.entries) {
    if (msg.role === 'tool' && savedFor === dispatchId) {
      resultsLeft.set(msg.toolCallId, (resultsLeft.get(msg.toolCallId) ?? 0) + 1);
    }
  }
  // A delegated child's writes are the child's: the parent's history holds the delegate call and its summary, never
  // the child's calls, so they aren't shown as the parent's own.
  const missingWrites = completedWrites.filter((w) => {
    if (w.callId.startsWith(DELEGATED_WRITE_CALL_ID_PREFIX)) return false;
    const left = resultsLeft.get(w.callId) ?? 0;
    if (left === 0) return true;
    resultsLeft.set(w.callId, left - 1);
    return false;
  });
  if (missingWrites.length > 0) {
    // A server that reuses call ids can leave two writes under one id, and a request can't carry an id twice: a
    // renamed copy takes a name no call in the history or this repair has.
    const usedIds = new Set<string>();
    for (const msg of session.messages) {
      if (msg.role === 'assistant') for (const tc of msg.toolCalls ?? []) usedIds.add(tc.id);
    }
    const syntheticIds = missingWrites.map((w) => {
      let id = w.callId;
      for (let n = 1; usedIds.has(id); n += 1) id = `${w.callId}_${n}`;
      usedIds.add(id);
      return id;
    });
    const syntheticAssistant: ModelAssistantMessage = {
      role: 'assistant',
      content: null,
      toolCalls: missingWrites.map((w, i) => ({
        id: syntheticIds[i] as string,
        name: w.tool,
        input: w.input ?? {},
      })),
    };
    const syntheticResults: ModelToolResultMessage[] = missingWrites.map((w, i) => ({
      role: 'tool',
      toolCallId: syntheticIds[i] as string,
      content: w.content,
      ...(w.isError ? { isError: true } : {}),
    }));
    await session.appendMany([syntheticAssistant, ...syntheticResults], { dispatchId });
  }

  // A cut-off edit gets its note unless the history already says it: its call may be missing from the history, or
  // closed by a plain "Cancelled." when Stop or a lost runner cut it off. Once only: a later retry of the same dispatch
  // finds it there. The note names only the file, so a note about an earlier cut-off edit of the same file doesn't
  // count: only one after this call, or saved for this dispatch when the call itself is no longer in the history.
  const alreadySaid = (write: UncertainWrite): boolean => {
    const text = interruptedEditText(write);
    const says = (msg: ModelMessage): boolean =>
      (msg.role === 'tool' && msg.toolCallId === write.callId && contentText(msg.content).includes(text)) ||
      (msg.role === 'user' && contentText(msg.content).includes(text));
    const messages = session.messages;
    const callAt = messages.findLastIndex(
      (msg) => msg.role === 'assistant' && (msg.toolCalls ?? []).some((tc) => tc.id === write.callId),
    );
    if (callAt >= 0) return messages.slice(callAt + 1).some(says);
    return session.entries.some((entry) => entry.dispatchId === dispatchId && says(entry.message));
  };
  const notes = [
    ...new Set(
      interruptedEdits
        .filter((write) => !alreadySaid(write))
        .map((write) => runtimeNote(interruptedEditText(write))),
    ),
  ];
  if (notes.length > 0) {
    await session.appendMany(
      notes.map((note) => ({ role: 'user' as const, content: note })),
      { dispatchId },
    );
  }

  // Anthropic rejects histories ending in an assistant message: guarantee a trailing user or tool message.
  const last = session.messages[session.messages.length - 1];
  if (!last || last.role === 'assistant') {
    promptSaved =
      (await session.append({ role: 'user', content: prompt }, { dispatchId })) !== null || promptSaved;
  }
  return promptSaved;
}

/** A recovery the next call makes because the last request no longer fitted the context window. */
interface PendingOverflow {
  /** The context limit the provider named, in tokens, when it named one. */
  limitTokens?: number;
  /** Which recovery this is in the turn (1-based). */
  attempt: number;
}

/** The request for one model call, and what it was built from. */
interface PreparedModelCall {
  request: ModelRequest;
  tools: readonly LoopTool[];
  toolDefs: readonly ModelToolDefinition[];
  measuredMessageCount: number;
}

/**
 * Runs one complete Digger agent turn against `ModelTransport`, managing session persistence,
 * per-dispatch write safety, parallel read-only / sequential write tool batches, steering & follow-up
 * queues, repeat guard, step limit, Stop via AbortSignal, timing phases, and cumulative token usage.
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
    answerSteersAtOnce = false,
    emit,
  } = options;

  const attempt = Math.max(1, Math.floor(options.attempt ?? 1));
  const hardCap =
    options.maxModelCalls !== undefined
      ? Math.max(1, Math.floor(options.maxModelCalls))
      : Number.POSITIVE_INFINITY;
  const stepLimit = Math.max(1, Math.floor(options.stepLimit ?? DEFAULT_STEP_LIMIT));
  const repeatConfig = resolveRepeatGuardConfig(options.repeatGuard);
  const retryPolicy = resolveRetryPolicy(options.retry);
  const retrySleep = options.retry?.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  const signal = options.signal ?? new AbortController().signal;

  const usageAcc = new TurnUsageAccumulator();
  let modelCalls = 0;
  // Every request sent counts against the step limit and the hard cap, retries included: a turn whose provider keeps
  // failing can't send more than its limit by retrying. Past the step limit only the one wrap-up request goes out.
  let requestsSent = 0;
  // Another ordinary model call fits in this turn: steers, follow-ups and asking the model again all need one.
  const anotherCallFits = () => requestsSent < hardCap && requestsSent < stepLimit;
  let lastFinalText = '';
  let promptSaved = false;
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
      promptSaved,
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
      promptSaved,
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
  let interruptedEdits: UncertainWrite[] = [];
  let unfinishedIds: ReadonlySet<string> = new Set();

  if (attempt > 1) {
    const inspection = await writeStore.inspect(dispatchId);
    // A command that only read changed nothing, and a file edit cut off part-way is the resumed turn's to check:
    // only a change outside the workspace that may or may not have happened stops the retry.
    const outside = inspection.uncertain.filter((w) => writeEffectOf(w.tool, w.input) === 'outside');
    interruptedEdits = inspection.uncertain.filter((w) => writeEffectOf(w.tool, w.input) === 'local_file');
    if (outside.length > 0) {
      queue?.close();
      const refusal = formatUncertainWriteRefusal(outside);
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
        promptSaved,
        error: err,
        uncertainWrites: outside,
      };
    }

    priorCompletedWrites = inspection.completed;
    unfinishedIds = new Set(inspection.uncertain.map((w) => w.callId));
    for (const write of inspection.completed) {
      if (write.ok && write.attempt < attempt) {
        priorSucceededWrites.set(`${write.tool}\0${write.inputDigest}`, write);
      }
    }
  }

  // 3. Reconcile history & append this turn's prompt.
  promptSaved = await prepareSessionHistoryForTurn(
    session,
    options.prompt,
    dispatchId,
    attempt,
    priorCompletedWrites,
    interruptedEdits,
    unfinishedIds,
  );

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

  /** Puts queued messages into the conversation; the turn answers them from the next request on. */
  const appendQueuedMessages = async (messages: readonly QueuedMessage[]): Promise<void> => {
    resetRepeatGuardState(repeatState);
    const modelMsgs: ModelMessage[] = messages.map((m) => ({
      role: 'user',
      content: m.content,
    }));
    await session.appendMany(modelMsgs, { dispatchId });
  };

  /** Says the session took these messages: the runner reports them delivered and treats what follows as a new request. */
  const reportSteered = async (messages: readonly QueuedMessage[]): Promise<void> => {
    for (const msg of messages) {
      if (msg.id) {
        await emit({ type: 'steered', id: msg.id });
      }
    }
  };

  const injectQueuedMessages = async (messages: readonly QueuedMessage[]): Promise<void> => {
    if (messages.length === 0) return;
    await appendQueuedMessages(messages);
    await reportSteered(messages);
  };

  // The output limit asked for; raised for the rest of the turn after a tool call was cut off at it.
  let outputLimit = options.maxTokens;

  /**
   * Builds the next request. `notes` are runtime notes that follow the history in this request without being saved
   * here. `overflow` asks `beforeModelCall` to compact now because the last request no longer fitted. `summingUp` is
   * the wrap-up's single request, which leaves the hook no model request of its own.
   */
  const prepareModelCall = async (
    notes: readonly (string | null)[],
    overflow: PendingOverflow | null,
    summingUp = false,
  ): Promise<PreparedModelCall | null> => {
    const currentTools = resolveTools();
    let currentSystem = resolveSystem();
    let toolDefs: readonly ModelToolDefinition[] = currentTools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
    let messagesSnapshot: readonly ModelMessage[] = session.messages;

    if (options.beforeModelCall) {
      // A summary the hook asks the model for is a request like any other: it may use what the turn has left, minus
      // the call being prepared, so shortening a conversation never takes the turn past its limit.
      const modelRequestsLeft = summingUp
        ? 0
        : Number.isFinite(hardCap)
          ? Math.max(0, hardCap - requestsSent - 1)
          : undefined;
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
        ...(overflow ? { forceCompaction: true, overflowAttempt: overflow.attempt } : {}),
        ...(overflow?.limitTokens !== undefined ? { overflowLimitTokens: overflow.limitTokens } : {}),
        ...(modelRequestsLeft !== undefined ? { modelRequestsLeft } : {}),
      });
      const hookRequests = patch?.modelRequests;
      if (typeof hookRequests === 'number' && Number.isFinite(hookRequests) && hookRequests > 0) {
        requestsSent += Math.floor(hookRequests);
      }
      if (signal.aborted) return null;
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

    const noteMessages: ModelMessage[] = notes.flatMap((note) =>
      note ? [{ role: 'user', content: note }] : [],
    );
    const requestMessages: readonly ModelMessage[] =
      noteMessages.length > 0 ? [...messagesSnapshot, ...noteMessages] : messagesSnapshot;
    const plannedCache = planModelRequestCache({
      system: currentSystem,
      tools: toolDefs,
      messages: requestMessages,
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
      ...(outputLimit !== undefined ? { maxTokens: outputLimit } : {}),
      ...(options.stopSequences !== undefined ? { stopSequences: options.stopSequences } : {}),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options.topP !== undefined ? { topP: options.topP } : {}),
      ...(options.responseFormat !== undefined ? { responseFormat: options.responseFormat } : {}),
      cache: plannedCache.cache,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      signal,
    };
    return { request, tools: currentTools, toolDefs, measuredMessageCount: messagesSnapshot.length };
  };

  /** Waits before a retry in short steps, saying the turn is still busy; false when Stop came first. */
  const waitBeforeRetry = async (ms: number): Promise<boolean> => {
    let left = Math.max(0, ms);
    do {
      await emit({ type: 'thinking' });
      const step = Math.min(left, RETRY_HEARTBEAT_MS);
      await retrySleep(step, signal);
      if (signal.aborted) return false;
      left -= step;
    } while (left > 0);
    return true;
  };

  /**
   * One model call with its retries. A failure is tried again only while nothing of the reply has reached the person:
   * once text has streamed, a second try would repeat it.
   */
  const callModel = async (request: ModelRequest): Promise<StreamConsumeResult> => {
    requestsSent += 1;
    let result = await consumeModelStream(transport, request, signal, emit, now);
    const progress = { quick: 0, outageRounds: 0 };
    while (result.kind === 'error' && !result.emittedText && !signal.aborted && anotherCallFits()) {
      const next = nextRetryDelayMs(result.error, progress, retryPolicy, now());
      if (!next) break;
      if (next.kind === 'quick') progress.quick += 1;
      else progress.outageRounds += 1;
      if (!(await waitBeforeRetry(next.ms))) return { kind: 'cancelled' };
      requestsSent += 1;
      result = await consumeModelStream(transport, request, signal, emit, now);
    }
    return result;
  };

  const emitModelRequestTiming = async () => {
    await emit({
      type: 'timing',
      phase: modelCalls === 1 ? LOOP_TIMING_PHASES.firstModelRequest : LOOP_TIMING_PHASES.modelRequest,
      atMs: now(),
    });
  };

  // What the answer being worked on has said so far: when its last reply is empty, these are the answer.
  let answerTexts: string[] = [];
  // Pieces of a reply cut off at the output limit, joined into one answer when it is finished.
  let cutOffParts: string[] = [];
  // Replies nudged for only announcing an action, since the last tool work: they streamed to the person, so when the
  // next reply answers without doing anything they are part of the answer.
  let nudgedTexts: string[] = [];
  let didToolWork = false;
  let emptyRetries = 0;
  let actNudges = 0;
  let cutOffToolRetries = 0;
  // Replies in a row whose tool calls were cut off at the output limit and so not run.
  let cutOffToolReplies = 0;
  let overflowRecoveries = 0;
  // A note for the next call only, never saved (an empty reply, a retry of the same request).
  let pendingNote: string | null = null;
  // A note asking the model to carry on (after a cut-off reply or an announced action). It goes out with the next
  // request and is saved only together with the next reply that is kept, so when that reply is empty the turn ends on
  // the model's last words instead of on the note, and the next question isn't read as part of it.
  let carryOnNote: string | null = null;
  let pendingOverflow: PendingOverflow | null = null;

  /** Saves a reply, after the carry-on note that asked for it: the same messages the request ended with. */
  const saveReply = async (message: ModelAssistantMessage): Promise<void> => {
    const asked = carryOnNote;
    carryOnNote = null;
    const before = session.messages.length;
    await session.appendMany(asked ? [{ role: 'user', content: asked }, message] : [message], { dispatchId });
    // The last call's measured tokens already hold the note it was sent with and the reply it wrote: the next size
    // estimate starts after them instead of counting them again. A server that reported no tokens for the reply
    // measured only the note, so the reply is still estimated.
    if (lastCallUsage && lastCallUsage.measuredMessageCount === before) {
      const measured = lastCallUsage.outputTokens > 0 ? session.messages.length : before + (asked ? 1 : 0);
      lastCallUsage = { ...lastCallUsage, measuredMessageCount: measured };
    }
  };

  const startNewAnswer = () => {
    answerTexts = [];
    cutOffParts = [];
    nudgedTexts = [];
    didToolWork = false;
    emptyRetries = 0;
    cutOffToolReplies = 0;
    carryOnNote = null;
  };

  /** Everything the answer being worked on has said so far, cut-off pieces included. */
  const textSoFar = () => joinAnswerTexts([...answerTexts, cutOffParts.join('')]);

  /** The last thing the answer being worked on said: a reply cut off in pieces counts as one. */
  const lastPieceSaid = () => {
    const cutOff = cutOffParts.join('');
    return cutOff.trim() ? cutOff : (answerTexts.at(-1) ?? '');
  };

  /** Ends a turn that has no model call left, keeping what it said so far for whoever reads the result. */
  const finishAtHardCap = async (): Promise<DiggerLoopResult> => {
    lastFinalText = textSoFar() || lastFinalText;
    return await finishError(
      {
        message: loopText('turn.stepLimit', options.replyLanguage),
        code: MAX_MODEL_CALLS_ERROR_CODE,
        retryable: false,
      },
      'max_model_calls',
    );
  };

  /**
   * Ends a turn that ran out of steps or kept repeating a blocked call: one last request, told not to use tools, sums up
   * what was done and what is left. The turn ends answered, so the person can ask to carry on. That request is not
   * retried (a failure falls back to what the turn said), and a turn with no request left under its hard cap ends there.
   */
  const wrapUp = async (reason: WrapUpReason): Promise<DiggerLoopResult> => {
    if (requestsSent >= hardCap) return await finishAtHardCap();
    const note = wrapUpNote(reason);
    // The summary note replaces any request to carry on.
    carryOnNote = null;
    // A conversation that just outgrew the context window is shortened for this call too.
    const overflow = pendingOverflow;
    pendingOverflow = null;
    const prepared = await prepareModelCall([note], overflow, true);
    if (!prepared) return finishCancelled();
    // A hook that asked the model for more than it was given leaves no room for the summary.
    if (requestsSent >= hardCap) return await finishAtHardCap();
    modelCalls += 1;
    await emitModelRequestTiming();
    requestsSent += 1;
    const result = await consumeModelStream(transport, prepared.request, signal, emit, now);
    if (result.kind === 'cancelled') return finishCancelled();
    let summary = '';
    if (result.kind === 'complete') {
      usageAcc.recordCall(result.usage);
      // The request still offers tools (the history's tool calls need them, and the cached prompt stays the same), so
      // a model may ignore the note and reach for one. Its tool calls are not run, and its words then are only what
      // it was about to do ("Let me run the tests"), not a summary: the answer falls back to what the turn has said.
      if (result.stopReason !== 'refusal' && result.toolCalls.length === 0) summary = result.text.trim();
    }
    if (summary) {
      await session.appendMany(
        [
          { role: 'user', content: note },
          { role: 'assistant', content: summary },
        ],
        { dispatchId },
      );
    }
    // Without a summary the person reads the turn's last words and why it stopped, not every piece since the last
    // answer: those streamed to them already, and the plain sentence says the turn ended here.
    lastFinalText =
      summary || joinAnswerTexts([lastPieceSaid(), wrapUpFallbackText(reason, options.replyLanguage)]);
    await emit({ type: 'final', text: lastFinalText, usage: usageAcc.snapshotOrZero() });
    queue?.close();
    await emit({ type: 'answered' });
    return {
      status: 'done',
      sessionId: session.id,
      finalText: lastFinalText,
      modelCalls,
      usage: usageAcc.snapshotOrZero(),
      promptSaved,
    };
  };

  /**
   * Messages the person added while the turn works (steering.md SX-19). Left to the model, a question asked mid-turn
   * was answered only with the turn's result, once ten minutes later, however the follow-up asked for a quick answer.
   * So the loop asks for it itself: one request with a note and no tool run, whose short reply goes out as a `final`
   * right before the messages' `steered`, which is when the runner posts an answer given before a follow-up joined
   * (SX-06). Tool calls, a cut-off or refused reply, `NO_REPLY` and a failure post nothing, and nothing is retried; the
   * messages join the turn either way. Only when that request and at least one more for the work fit in the turn.
   */
  const injectWhileWorking = async (messages: readonly QueuedMessage[]): Promise<'ok' | 'cancelled'> => {
    if (messages.length === 0) return 'ok';
    if (!answerSteersAtOnce || requestsSent + 2 > Math.min(hardCap, stepLimit)) {
      await injectQueuedMessages(messages);
      return 'ok';
    }
    await appendQueuedMessages(messages);
    const outcome = await answerAtOnce();
    // In the conversation already: reported even when Stop came meanwhile, so the turn's fate is theirs (SX-12).
    await reportSteered(messages);
    return outcome;
  };

  const answerAtOnce = async (): Promise<'ok' | 'cancelled'> => {
    const prepared = await prepareModelCall([ANSWER_NOW_NOTE], null);
    if (!prepared) return 'cancelled';
    // A hook that asked the model for more than it was given leaves no room for this answer and the work after it.
    if (requestsSent + 2 > Math.min(hardCap, stepLimit)) return 'ok';
    modelCalls += 1;
    await emitModelRequestTiming();
    requestsSent += 1;
    const result = await consumeModelStream(transport, prepared.request, signal, emit, now);
    if (result.kind === 'cancelled' || signal.aborted) return 'cancelled';
    if (result.kind !== 'complete') return 'ok';
    usageAcc.recordCall(result.usage);
    // The request still offers the tools (the history's calls need them and the cached prompt stays the same); a reply
    // that reaches for one runs nothing and says nothing to the person.
    if (result.stopReason === 'refusal' || result.stopReason === 'max_tokens' || result.toolCalls.length > 0)
      return 'ok';
    const text = result.text.trim();
    if (!text || isSilentReply(text)) return 'ok';
    await session.appendMany(
      [
        { role: 'user', content: ANSWER_NOW_NOTE },
        { role: 'assistant', content: text },
      ],
      { dispatchId },
    );
    // The next request goes back to the work; the note is saved with its reply, so the history never ends on it.
    carryOnNote = AFTER_ANSWER_NOW_NOTE;
    await emit({ type: 'final', text, usage: usageAcc.snapshotOrZero() });
    return 'ok';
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

      if (requestsSent >= hardCap) {
        return await finishAtHardCap();
      }
      if (requestsSent >= stepLimit) {
        return await wrapUp('step_limit');
      }

      const note: string | null = pendingNote;
      const overflow: PendingOverflow | null = pendingOverflow;
      pendingNote = null;
      pendingOverflow = null;
      const prepared = await prepareModelCall([carryOnNote, note], overflow);
      if (!prepared) {
        return finishCancelled();
      }
      if (requestsSent >= hardCap) {
        return await finishAtHardCap();
      }
      const { request, tools: currentTools, toolDefs } = prepared;

      modelCalls += 1;
      await emitModelRequestTiming();

      const streamResult = await callModel(request);

      if (streamResult.kind === 'cancelled') {
        return finishCancelled();
      }
      if (streamResult.kind === 'error') {
        const overflowed = contextOverflowOf(streamResult.error);
        if (overflowed) {
          // The conversation no longer fits: compact it (the hook decides how) and try again, a couple of times.
          if (options.beforeModelCall && overflowRecoveries < MAX_OVERFLOW_RECOVERIES) {
            overflowRecoveries += 1;
            pendingOverflow = { ...overflowed, attempt: overflowRecoveries };
            pendingNote = note;
            continue;
          }
          return await finishError({
            message: loopText('turn.tooLong', options.replyLanguage),
            code: CONTEXT_OVERFLOW_ERROR_CODE,
            retryable: false,
          });
        }
        // A failure a retry could get past, on the last request the step limit allows, ends the turn the way running
        // out of steps does: summed up and answered. Anything else (sign-in, quota, a rejected request) would fail the
        // summary too, so the person hears about it.
        if (
          requestsSent >= stepLimit &&
          requestsSent < hardCap &&
          retryKindOf(streamResult.error, now(), retryPolicy) !== 'none'
        ) {
          return await wrapUp('step_limit');
        }
        const mapped = options.mapModelError
          ? options.mapModelError(streamResult.error)
          : mapModelErrorInfo(streamResult.error, { model: options.model, now: new Date(now()) });
        return await finishError(mapped, 'error');
      }

      usageAcc.recordCall(streamResult.usage);
      lastCallUsage = {
        inputTokens: streamResult.usage.inputTokens,
        outputTokens: streamResult.usage.outputTokens,
        measuredMessageCount: prepared.measuredMessageCount,
      };

      if (streamResult.stopReason === 'refusal') {
        const refusalText =
          streamResult.refusal?.trim() ||
          streamResult.text.trim() ||
          'The model declined to answer this request.';
        const mapped = mapModelFailure({ kind: 'refused', detail: refusalText, code: 'refusal' });
        return await finishError(mapped, 'error');
      }

      const { text, toolCalls, stopReason } = streamResult;

      if (toolCalls.length > 0) {
        // A tool call cut off at the output limit can't be trusted; when the request names a limit, ask again with
        // more room instead of running it or keeping the cut-off reply. Not when the reply's words already streamed to
        // the person: asking again would show them twice, so the cut-off call is refused and the model sends it again.
        if (
          stopReason === 'max_tokens' &&
          !text.trim() &&
          options.maxTokens !== undefined &&
          outputLimit !== undefined &&
          cutOffToolRetries < MAX_CUT_OFF_TOOL_RETRIES &&
          anotherCallFits()
        ) {
          const boosted = boostedOutputLimit(options.maxTokens, cutOffToolRetries + 1);
          if (boosted > outputLimit) {
            cutOffToolRetries += 1;
            outputLimit = boosted;
            pendingNote = note;
            continue;
          }
        }

        emptyRetries = 0;
        didToolWork = true;
        nudgedTexts = [];
        // Cut-off calls are refused, not run; a model that keeps resending one too large to fit gets no further.
        cutOffToolReplies = stopReason === 'max_tokens' ? cutOffToolReplies + 1 : 0;
        // A reply cut off at the output limit that went on to tools is finished: its pieces are what the person read,
        // and the answer after the tools starts afresh instead of being glued onto them.
        const spoken = cutOffParts.join('') + text;
        cutOffParts = [];
        if (spoken.trim()) answerTexts.push(spoken);

        // Persist the assistant message BEFORE executing any tool (crash durability invariant).
        await saveReply(streamResult.message);

        // Never start tools when no model call remains to observe their results.
        if (requestsSent >= hardCap) {
          const capResults: ModelToolResultMessage[] = toolCalls.map((tc) => ({
            role: 'tool',
            toolCallId: tc.id,
            content: 'Turn step limit reached; tool was not executed.',
            isError: true,
          }));
          await session.appendMany(capResults, { dispatchId });
          return await finishAtHardCap();
        }

        const batch = await executeToolBatch({
          toolCalls,
          stopReason,
          tools: currentTools,
          readOnlyAllowlist: options.readOnlyAllowlist,
          beforeToolCall: options.beforeToolCall,
          repeatState,
          repeatConfig,
          now,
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

        if (batch.repeatStuck || cutOffToolReplies >= MAX_CUT_OFF_TOOL_REPLIES) {
          return await wrapUp('stuck');
        }

        if (batch.terminate) {
          lastFinalText = text;
          startNewAnswer();
          await emit({ type: 'final', text: lastFinalText, usage: usageAcc.snapshotOrZero() });
          continueInner = false;
        } else {
          // Inject any steers that arrived during tool execution before the next model call; while the work goes on,
          // a question among them is answered at once.
          if (queue) {
            const steers = queue.drainSteer(queueMode);
            if ((await injectWhileWorking(steers)) === 'cancelled') return finishCancelled();
          }
          continueInner = true;
        }
        continue;
      }

      // No tool calls: this is the answer, unless it was cut off, is empty, or only says what it is about to do. Asking
      // the model again needs another call; at the turn's limit, what it has said so far is the answer.
      const canAskAgain = anotherCallFits();
      if (
        stopReason === 'max_tokens' &&
        text.trim() &&
        cutOffParts.length < MAX_CONTINUATIONS &&
        canAskAgain
      ) {
        cutOffParts.push(text);
        await saveReply(streamResult.message);
        carryOnNote = CONTINUE_NOTE;
        continue;
      }

      const answer = cutOffParts.join('') + text;

      if (!answer.trim() && emptyRetries < MAX_EMPTY_RETRIES) {
        if (canAskAgain) {
          emptyRetries += 1;
          pendingNote = didToolWork ? EMPTY_AFTER_TOOLS_NOTE : EMPTY_REPLY_NOTE;
          continue;
        }
        // Out of calls with nothing said at all: the turn ends the way any turn at its limit does.
        if (!textSoFar()) continue;
      }

      if (
        cutOffParts.length === 0 &&
        actNudges < MAX_ACT_NUDGES &&
        toolDefs.length > 0 &&
        canAskAgain &&
        announcesActionWithoutDoingIt(text)
      ) {
        actNudges += 1;
        answerTexts.push(text);
        nudgedTexts.push(text);
        await saveReply(streamResult.message);
        carryOnNote = ACT_NOW_NOTE;
        continue;
      }

      // An empty reply is not kept: providers refuse an empty assistant message in the history. Nor is the note that
      // asked for it, so the history ends on the model's last words.
      if (text.trim()) await saveReply(streamResult.message);
      if (!answer.trim()) lastFinalText = joinAnswerTexts(answerTexts);
      // An answer of only the silent marker says there is nothing to post; joined to earlier words it would post them.
      else if (nudgedTexts.length > 0 && !isSilentReply(answer))
        lastFinalText = joinAnswerTexts([...nudgedTexts, answer]);
      else lastFinalText = answer;
      startNewAnswer();
      await emit({ type: 'final', text: lastFinalText, usage: usageAcc.snapshotOrZero() });

      // Only absorb a steer after `final` if another model call fits inside the turn's call cap;
      // otherwise close and let the answer stand so the steer runs as its own turn.
      if (queue && anotherCallFits()) {
        const steers = queue.drainSteer(queueMode);
        if (steers.length > 0) {
          await injectQueuedMessages(steers);
          continueInner = true;
          continue;
        }
      }
      continueInner = false;
    }

    if (signal.aborted) {
      return finishCancelled();
    }

    // Agent has no more tool calls and no steering messages: check the follow-up queue.
    if (queue && anotherCallFits()) {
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
      promptSaved,
    };
  }
}
