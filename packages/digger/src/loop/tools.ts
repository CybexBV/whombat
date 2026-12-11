/**
 * Tool-call validation, segmented batch scheduling (parallel read-only allowlist vs sequential
 * writes/asks/edits), per-dispatch write recording, the repeated-call guard, and ordered result assembly.
 */
import type {
  ModelContentBlock,
  ModelStopReason,
  ModelTextBlock,
  ModelToolCall,
  ModelToolResultMessage,
} from '../model/types.js';
import { hermesToolCallError } from '../skills/hermes-names.js';
import { digestToolInput } from '../writes/digest.js';
import { writeEffectOf } from '../writes/effects.js';
import type { WriteRecordStore } from '../writes/store.js';
import type { CompletedWrite } from '../writes/types.js';
import {
  appendRepeatRedirectNote,
  checkToolRepeat,
  formatRepeatBlockedToolResult,
  noteBlockedRepeat,
  observeToolResult,
  type RepeatGuardState,
  type ResolvedRepeatGuardConfig,
  toolCallKey,
} from './repeat-guard.js';
import {
  type BeforeToolCallHook,
  type LoopEventSink,
  type LoopTool,
  type LoopToolContext,
  type LoopToolOutcome,
  type LoopToolResult,
  type LoopTurnEvent,
  type LoopTurnUsage,
  TOOL_OUTPUT_TAIL,
} from './types.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fail-closed read-only check: only explicitly read-only, non-edit, allowlisted tools count as read-only. */
export function isToolReadOnly(tool: LoopTool | undefined, readOnlyAllowlist?: ReadonlySet<string>): boolean {
  if (!tool) return false;
  if (tool.readOnly !== true) return false;
  if (tool.category === 'edit') return false;
  if (readOnlyAllowlist !== undefined && !readOnlyAllowlist.has(tool.name)) return false;
  return true;
}

/** True only when a tool is read-only, allowlisted, and does not pause to ask the person. */
export function canRunToolInParallel(
  tool: LoopTool | undefined,
  readOnlyAllowlist?: ReadonlySet<string>,
): boolean {
  return isToolReadOnly(tool, readOnlyAllowlist) && tool?.asks !== true;
}

/**
 * Anything not explicitly read-only fails closed as write-capable and is recorded per dispatch. A `Bash` command that
 * only reads (see `writeEffectOf`) changes nothing, so it is not recorded and never blocks a retry.
 */
export function isWriteTool(
  tool: LoopTool | undefined,
  readOnlyAllowlist?: ReadonlySet<string>,
  input?: Record<string, unknown>,
): boolean {
  if (isToolReadOnly(tool, readOnlyAllowlist)) return false;
  if (tool && input && writeEffectOf(tool.name, input) === 'none') return false;
  return true;
}

export interface IndexedToolCall {
  index: number;
  call: ModelToolCall;
  tool: LoopTool | undefined;
}

export interface ToolSegment {
  mode: 'parallel' | 'sequential';
  items: IndexedToolCall[];
}

/**
 * Partitions an assistant turn's tool calls into ordered contiguous segments so consecutive
 * read-only allowlisted calls execute in parallel while writes, asks, edits and non-allowlisted
 * calls act as strict sequential barriers that never overlap earlier or later work.
 */
export function planToolSegments(
  toolCalls: readonly ModelToolCall[],
  toolMap: ReadonlyMap<string, LoopTool>,
  readOnlyAllowlist?: ReadonlySet<string>,
): ToolSegment[] {
  const segments: ToolSegment[] = [];
  let parallelRun: IndexedToolCall[] = [];

  const pushSequential = (items: IndexedToolCall[]) => {
    const last = segments[segments.length - 1];
    if (last && last.mode === 'sequential') {
      last.items.push(...items);
    } else {
      segments.push({ mode: 'sequential', items: [...items] });
    }
  };

  const flushParallel = () => {
    if (parallelRun.length >= 2) {
      segments.push({ mode: 'parallel', items: parallelRun });
    } else if (parallelRun.length === 1) {
      pushSequential(parallelRun);
    }
    parallelRun = [];
  };

  for (let index = 0; index < toolCalls.length; index++) {
    const call = toolCalls[index];
    if (!call) continue;
    const tool = toolMap.get(call.name);
    const item: IndexedToolCall = { index, call, tool };
    if (!call.unparsed && canRunToolInParallel(tool, readOnlyAllowlist)) {
      parallelRun.push(item);
    } else {
      flushParallel();
      pushSequential([item]);
    }
  }
  flushParallel();
  return segments;
}

const EARLIER_ATTEMPT_NOTE =
  'Not run again: this exact call already succeeded in an earlier attempt of this turn, and this is its result from ' +
  'then. Call it again only if it really has to happen again.';

/** An earlier attempt's result, led by a note saying it wasn't run again. */
function withEarlierAttemptNote(
  content: string | readonly ModelContentBlock[],
): string | readonly ModelContentBlock[] {
  if (typeof content === 'string') return `${EARLIER_ATTEMPT_NOTE}\n\n${content}`;
  return [{ type: 'text', text: EARLIER_ATTEMPT_NOTE }, ...content];
}

function contentToOutputTail(content: string | readonly ModelContentBlock[]): string | undefined {
  let text: string;
  if (typeof content === 'string') {
    text = content;
  } else {
    text = content
      .filter((b): b is ModelTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
  }
  if (!text) return undefined;
  return text.length > TOOL_OUTPUT_TAIL ? text.slice(-TOOL_OUTPUT_TAIL) : text;
}

function validateSchemaInput(tool: LoopTool, input: Record<string, unknown>): string | null {
  const required = tool.inputSchema.required;
  if (Array.isArray(required)) {
    const missing: string[] = [];
    for (const key of required) {
      if (typeof key === 'string' && (!Object.hasOwn(input, key) || input[key] === undefined)) {
        missing.push(key);
      }
    }
    if (missing.length > 0) {
      return `Missing required argument${missing.length > 1 ? 's' : ''} for ${tool.name}: ${missing.join(', ')}.`;
    }
  }
  if (tool.validate) {
    const err = tool.validate(input);
    if (typeof err === 'string' && err.trim().length > 0) return err.trim();
  }
  return null;
}

type ToolRunOutcome =
  | { kind: 'ok'; result: LoopToolResult }
  | { kind: 'error'; message: string }
  | { kind: 'aborted' };

/**
 * Executes `fn` while racing against `signal` so Stop unblocks immediately even if a tool forgets
 * to settle its promise on abort. Tools that own subprocesses can specify `abortGraceMs` so Stop
 * waits up to that bound for process-tree teardown before unblocking.
 */
async function runWithAbort<T>(
  fn: () => Promise<T> | T,
  signal: AbortSignal,
  abortGraceMs = 0,
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (signal.aborted) return { aborted: true };
  const promise = Promise.resolve(fn());

  return await new Promise((resolve, reject) => {
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (outcome: { aborted: true } | { aborted: false; value: T }) => {
      if (settled) return;
      settled = true;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => {
      if (settled) return;
      // Swallow any late rejection from an abandoned tool promise after abort.
      promise.catch(() => {});
      if (abortGraceMs > 0) {
        graceTimer = setTimeout(() => finish({ aborted: true }), abortGraceMs);
        graceTimer.unref?.();
        return;
      }
      finish({ aborted: true });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (signal.aborted) {
          finish({ aborted: true });
          return;
        }
        finish({ aborted: false, value });
      },
      (err) => {
        if (graceTimer) {
          clearTimeout(graceTimer);
          graceTimer = null;
        }
        signal.removeEventListener('abort', onAbort);
        if (settled) return;
        settled = true;
        if (signal.aborted) {
          resolve({ aborted: true });
          return;
        }
        reject(err);
      },
    );
  });
}

async function runToolSafely(
  tool: LoopTool,
  input: Record<string, unknown>,
  ctx: LoopToolContext,
): Promise<ToolRunOutcome> {
  if (ctx.signal.aborted) return { kind: 'aborted' };
  try {
    const raced = await runWithAbort(() => tool.run(input, ctx), ctx.signal, tool.abortGraceMs ?? 0);
    if (raced.aborted || ctx.signal.aborted) return { kind: 'aborted' };
    return { kind: 'ok', result: raced.value };
  } catch (err) {
    if (ctx.signal.aborted) return { kind: 'aborted' };
    return { kind: 'error', message: err instanceof Error ? err.message : String(err) };
  }
}

export interface ExecuteToolBatchOptions {
  toolCalls: readonly ModelToolCall[];
  stopReason: ModelStopReason;
  tools: readonly LoopTool[];
  readOnlyAllowlist?: ReadonlySet<string>;
  beforeToolCall?: BeforeToolCallHook;
  repeatState: RepeatGuardState;
  repeatConfig: ResolvedRepeatGuardConfig;
  /** Epoch-ms clock, so the repeat guard can tell a quick repeat from a check made again later. */
  now?: () => number;
  writeStore: WriteRecordStore;
  /**
   * Succeeded writes from earlier attempts of this dispatch, keyed by `${tool}\0${inputDigest}`. Each answers one
   * identical call and is then taken out, so the next identical call runs.
   */
  priorSucceededWrites: Map<string, CompletedWrite>;
  dispatchId: string;
  sessionId: string;
  attempt: number;
  signal: AbortSignal;
  emit: LoopEventSink;
}

export interface ExecutedToolBatch {
  /** Tool result messages in the exact order the model requested. */
  messages: ModelToolResultMessage[];
  aborted: boolean;
  /** Set when the model kept sending replies whose calls the repeated-call guard blocked, so the turn should wrap up. */
  repeatStuck: boolean;
  /** True when every call in the batch asked to terminate the tool loop early. */
  terminate: boolean;
  /** Nested model usage reported by tools in this batch (for example delegated subagent runs). */
  usages: LoopTurnUsage[];
}

interface SlotOutcome {
  message: ModelToolResultMessage;
  /** Blocked by the repeated-call guard, or cancelled: not a call that ran, so the guard doesn't record it. */
  repeatBlocked: boolean;
  terminate: boolean;
  aborted: boolean;
  usage?: LoopTurnUsage;
}

interface PreparedCall {
  kind: 'prepared';
  item: IndexedToolCall;
  tool: LoopTool;
  input: Record<string, unknown>;
  ctx: LoopToolContext;
  isWrite: boolean;
}

interface ImmediateCall {
  kind: 'immediate';
  item: IndexedToolCall;
  outcome: SlotOutcome;
}

function cancelledMessage(callId: string): ModelToolResultMessage {
  return {
    role: 'tool',
    toolCallId: callId,
    content: 'Cancelled.',
    isError: true,
  };
}

/**
 * Checks tool calls in model order, runs read-only allowlisted segments in parallel (identical calls there once,
 * sharing the result) and writes/asks/edits sequentially, records writes before/after execution, and returns tool
 * result messages in exact model order.
 */
export async function executeToolBatch(options: ExecuteToolBatchOptions): Promise<ExecutedToolBatch> {
  const {
    toolCalls,
    stopReason,
    tools,
    readOnlyAllowlist,
    beforeToolCall,
    repeatState,
    repeatConfig,
    now = Date.now,
    writeStore,
    priorSucceededWrites,
    dispatchId,
    sessionId,
    attempt,
    signal,
    emit: emitEvent,
  } = options;

  // Events of a call whose identical twins in the same reply share its run, kept so each twin is shown the same.
  const sharedEvents = new Map<
    string,
    Extract<LoopTurnEvent, { type: 'tool_call' | 'tool_result' | 'permission' }>[]
  >();
  const emit: LoopEventSink = async (event) => {
    if (
      (event.type === 'tool_call' || event.type === 'tool_result' || event.type === 'permission') &&
      event.id !== undefined
    ) {
      sharedEvents.get(event.id)?.push(event);
    }
    await emitEvent(event);
  };

  const toolMap = new Map<string, LoopTool>();
  for (const tool of tools) toolMap.set(tool.name, tool);

  // If the model hit the output token cap, arguments may be truncated even if salvageable:
  // fail every call cleanly without executing any of them.
  if (stopReason === 'max_tokens') {
    const messages: ModelToolResultMessage[] = [];
    for (const call of toolCalls) {
      const tool = toolMap.get(call.name);
      const eventName = tool?.eventName ?? call.name;
      await emit({
        type: 'tool_call',
        id: call.id,
        name: eventName,
        input: call.input,
        ...(tool?.category ? { category: tool.category } : {}),
      });
      const text = `Tool call "${call.name}" was not run: your reply hit the output limit, so its arguments may be cut off. Send the call again with complete arguments; if they are long (a whole file, say), split the work into smaller calls.`;
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'error', output: text },
      });
      messages.push({ role: 'tool', toolCallId: call.id, content: text, isError: true });
    }
    return { messages, aborted: signal.aborted, repeatStuck: false, terminate: false, usages: [] };
  }

  const slots = new Array<SlotOutcome | undefined>(toolCalls.length);
  // When each call started and finished, so the repeat guard can tell a quick repeat from a check made again later.
  const startedAt = new Array<number | undefined>(toolCalls.length);
  const finishedAt = new Array<number | undefined>(toolCalls.length);
  const segments = planToolSegments(toolCalls, toolMap, readOnlyAllowlist);
  // Whether the guard blocked a call in this reply, and whether any call ran: a reply counts as blocked only as a whole.
  let blockedAny = false;
  let ranAny = false;

  const checkOne = async (item: IndexedToolCall): Promise<PreparedCall | ImmediateCall> => {
    const { call, tool } = item;
    const eventName = tool?.eventName ?? call.name;
    if (signal.aborted) {
      return {
        kind: 'immediate',
        item,
        outcome: {
          message: cancelledMessage(call.id),
          repeatBlocked: false,
          terminate: false,
          aborted: true,
        },
      };
    }

    const inputObj = isPlainObject(call.input) ? call.input : null;
    const paths = tool?.paths && inputObj ? tool.paths(inputObj) : undefined;
    await emit({
      type: 'tool_call',
      id: call.id,
      name: eventName,
      input: call.input,
      ...(tool?.category ? { category: tool.category } : {}),
      ...(paths && paths.length > 0 ? { paths } : {}),
    });

    if (call.unparsed) {
      const text = `Tool call "${call.name}" was not executed: arguments were malformed JSON.`;
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'error', output: text },
      });
      return {
        kind: 'immediate',
        item,
        outcome: {
          message: { role: 'tool', toolCallId: call.id, content: text, isError: true },
          repeatBlocked: false,
          terminate: false,
          aborted: false,
        },
      };
    }

    // A call that would repeat once too often is blocked, not run; the turn carries on and the model is told why.
    const at = now();
    startedAt[item.index] = at;
    const blocked = checkToolRepeat(repeatState, call, tool, repeatConfig, at);
    if (blocked) {
      blockedAny = true;
      const text = formatRepeatBlockedToolResult(blocked, repeatConfig.spacingMs);
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'denied', output: text },
      });
      return {
        kind: 'immediate',
        item,
        outcome: {
          message: { role: 'tool', toolCallId: call.id, content: text, isError: true },
          repeatBlocked: true,
          terminate: false,
          aborted: false,
        },
      };
    }

    if (!tool) {
      // Skills written for Hermes Agent name its tools (`terminal`, `read_file`, …). Such a call only used another
      // engine's name: it gets a plain pointer to the right tool, not a policy refusal with a denied-permission event.
      const hermesHint = hermesToolCallError(call.name);
      if (hermesHint) {
        await emit({
          type: 'tool_result',
          id: call.id,
          name: eventName,
          ok: false,
          outcome: { error: 'error', output: hermesHint },
        });
        return {
          kind: 'immediate',
          item,
          outcome: {
            message: { role: 'tool', toolCallId: call.id, content: hermesHint, isError: true },
            repeatBlocked: false,
            terminate: false,
            aborted: false,
          },
        };
      }
      if (beforeToolCall) {
        const ctx: LoopToolContext = {
          callId: call.id,
          signal,
          dispatchId,
          sessionId,
          attempt,
        };
        const raced = await runWithAbort(() => beforeToolCall(call, undefined, ctx), signal);
        if (!raced.aborted && !signal.aborted && !raced.value.allow) {
          const decision = raced.value;
          await emit({
            type: 'permission',
            id: call.id,
            tool: eventName,
            allowed: false,
            reason: decision.reason,
            ...(decision.target !== undefined ? { target: decision.target } : {}),
          });
          const errorKind = decision.errorKind ?? 'denied';
          await emit({
            type: 'tool_result',
            id: call.id,
            name: eventName,
            ok: false,
            outcome: { error: errorKind, output: contentToOutputTail(decision.reason) },
          });
          return {
            kind: 'immediate',
            item,
            outcome: {
              message: { role: 'tool', toolCallId: call.id, content: decision.reason, isError: true },
              repeatBlocked: false,
              terminate: decision.terminate === true,
              aborted: false,
            },
          };
        }
      }
      const text = `Tool "${call.name}" is not available.`;
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'error', output: text },
      });
      return {
        kind: 'immediate',
        item,
        outcome: {
          message: { role: 'tool', toolCallId: call.id, content: text, isError: true },
          repeatBlocked: false,
          terminate: false,
          aborted: false,
        },
      };
    }

    if (!inputObj) {
      const text = `Tool "${call.name}" requires a JSON object of arguments.`;
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'error', output: text },
      });
      return {
        kind: 'immediate',
        item,
        outcome: {
          message: { role: 'tool', toolCallId: call.id, content: text, isError: true },
          repeatBlocked: false,
          terminate: false,
          aborted: false,
        },
      };
    }

    const validationError = validateSchemaInput(tool, inputObj);
    if (validationError) {
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'error', output: validationError },
      });
      return {
        kind: 'immediate',
        item,
        outcome: {
          message: { role: 'tool', toolCallId: call.id, content: validationError, isError: true },
          repeatBlocked: false,
          terminate: false,
          aborted: false,
        },
      };
    }

    const ctx: LoopToolContext = {
      callId: call.id,
      signal,
      dispatchId,
      sessionId,
      attempt,
    };

    let effectiveInput = inputObj;
    if (beforeToolCall) {
      let raced: { aborted: true } | { aborted: false; value: Awaited<ReturnType<BeforeToolCallHook>> };
      try {
        raced = await runWithAbort(() => beforeToolCall(call, tool, ctx), signal);
      } catch (err) {
        if (signal.aborted) {
          await emit({
            type: 'tool_result',
            id: call.id,
            name: eventName,
            ok: false,
            outcome: { error: 'cancelled' },
          });
          return {
            kind: 'immediate',
            item,
            outcome: {
              message: cancelledMessage(call.id),
              repeatBlocked: false,
              terminate: false,
              aborted: true,
            },
          };
        }
        const text = err instanceof Error ? err.message : String(err);
        await emit({
          type: 'tool_result',
          id: call.id,
          name: eventName,
          ok: false,
          outcome: { error: 'error', output: text },
        });
        return {
          kind: 'immediate',
          item,
          outcome: {
            message: { role: 'tool', toolCallId: call.id, content: text, isError: true },
            repeatBlocked: false,
            terminate: false,
            aborted: false,
          },
        };
      }

      if (raced.aborted || signal.aborted) {
        await emit({
          type: 'tool_result',
          id: call.id,
          name: eventName,
          ok: false,
          outcome: { error: 'cancelled' },
        });
        return {
          kind: 'immediate',
          item,
          outcome: {
            message: cancelledMessage(call.id),
            repeatBlocked: false,
            terminate: false,
            aborted: true,
          },
        };
      }

      const decision = raced.value;
      if (!decision.allow) {
        await emit({
          type: 'permission',
          id: call.id,
          tool: eventName,
          allowed: false,
          reason: decision.reason,
          ...(decision.target !== undefined ? { target: decision.target } : {}),
        });
        const errorKind = decision.errorKind ?? 'denied';
        await emit({
          type: 'tool_result',
          id: call.id,
          name: eventName,
          ok: false,
          outcome: { error: errorKind, output: contentToOutputTail(decision.reason) },
        });
        return {
          kind: 'immediate',
          item,
          outcome: {
            message: { role: 'tool', toolCallId: call.id, content: decision.reason, isError: true },
            repeatBlocked: false,
            terminate: decision.terminate === true,
            aborted: false,
          },
        };
      }

      if (decision.permission) {
        await emit({
          type: 'permission',
          id: call.id,
          tool: eventName,
          allowed: true,
          ...(decision.permission.reason !== undefined ? { reason: decision.permission.reason } : {}),
          ...(decision.permission.target !== undefined ? { target: decision.permission.target } : {}),
        });
      }
      if (decision.input) effectiveInput = decision.input;
    }

    return {
      kind: 'prepared',
      item,
      tool,
      input: effectiveInput,
      ctx,
      isWrite: isWriteTool(tool, readOnlyAllowlist, effectiveInput),
    };
  };

  const executePrepared = async (prepared: PreparedCall): Promise<SlotOutcome> => {
    const { item, tool, input, ctx, isWrite } = prepared;
    const { call } = item;
    const eventName = tool.eventName ?? call.name;
    const loopOwnsWriteRecord = isWrite && tool.managesWriteRecord !== true;

    if (signal.aborted) {
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'cancelled' },
      });
      return {
        message: cancelledMessage(call.id),
        repeatBlocked: false,
        terminate: false,
        aborted: true,
      };
    }

    let inputDigest: string | undefined;
    if (isWrite) {
      inputDigest = digestToolInput(input);
      // On a retry, the first call identical to a write that succeeded in an earlier attempt gets that result, plainly
      // marked as not run again: a model repeating its steps after a crash doesn't send an email twice. The earlier
      // result is used once, so a model that means to do it again (a restart after a config change) can.
      const dedupeKey = `${tool.name}\0${inputDigest}`;
      const prior = priorSucceededWrites.get(dedupeKey);
      if (prior) {
        priorSucceededWrites.delete(dedupeKey);
        const content = withEarlierAttemptNote(prior.content);
        const output = contentToOutputTail(content);
        await emit({
          type: 'tool_result',
          id: call.id,
          name: eventName,
          ok: !prior.isError,
          ...(output ? { outcome: { output } } : {}),
        });
        return {
          message: {
            role: 'tool',
            toolCallId: call.id,
            content,
            ...(prior.isError ? { isError: true } : {}),
          },
          repeatBlocked: false,
          terminate: false,
          aborted: false,
        };
      }

      if (loopOwnsWriteRecord) {
        // Durably record intent BEFORE executing the write side effect.
        await writeStore.recordStart(dispatchId, {
          callId: call.id,
          tool: tool.name,
          input,
          inputDigest,
          ...(tool.writeLabel ? { label: tool.writeLabel } : {}),
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          attempt,
        });
      }
    }

    const ran = await runToolSafely(tool, input, ctx);
    if (ran.kind === 'aborted') {
      // If aborted while a write tool was in flight, leave the write record without a result so any
      // server retry fails closed as uncertain rather than risking a duplicate side effect.
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'cancelled' },
      });
      return {
        message: cancelledMessage(call.id),
        repeatBlocked: false,
        terminate: false,
        aborted: true,
      };
    }

    if (ran.kind === 'error') {
      if (loopOwnsWriteRecord) {
        await writeStore.recordResult(dispatchId, {
          callId: call.id,
          tool: tool.name,
          attempt,
          ok: false,
          isError: true,
          content: ran.message,
        });
      }
      await emit({
        type: 'tool_result',
        id: call.id,
        name: eventName,
        ok: false,
        outcome: { error: 'error', output: contentToOutputTail(ran.message) },
      });
      return {
        message: { role: 'tool', toolCallId: call.id, content: ran.message, isError: true },
        repeatBlocked: false,
        terminate: false,
        aborted: false,
      };
    }

    const toolResult = ran.result;
    const isError = toolResult.isError === true;
    const rawContent = toolResult.content;

    if (loopOwnsWriteRecord) {
      await writeStore.recordResult(dispatchId, {
        callId: call.id,
        tool: tool.name,
        attempt,
        ok: !isError,
        isError,
        content: rawContent,
      });
    }

    const outputTail = contentToOutputTail(rawContent);
    const outcome: LoopToolOutcome | undefined =
      toolResult.outcome || isError || outputTail !== undefined
        ? {
            ...(toolResult.outcome ?? {}),
            ...(isError && !toolResult.outcome?.error ? { error: 'error' as const } : {}),
            ...(toolResult.outcome?.output === undefined && outputTail !== undefined
              ? { output: outputTail }
              : {}),
          }
        : undefined;

    await emit({
      type: 'tool_result',
      id: call.id,
      name: eventName,
      ok: !isError,
      ...(outcome ? { outcome } : {}),
    });

    return {
      message: {
        role: 'tool',
        toolCallId: call.id,
        content: rawContent,
        ...(isError ? { isError: true } : {}),
      },
      repeatBlocked: false,
      terminate: toolResult.terminate === true,
      aborted: false,
      ...(toolResult.usage ? { usage: toolResult.usage } : {}),
    };
  };

  // Records a finished call with its result for the repeated-call guard, in model order, and adds the guard's
  // warning to what the model reads (the person's tool card keeps the plain result).
  const observe = (item: IndexedToolCall) => {
    const slot = slots[item.index];
    if (!slot || slot.repeatBlocked || slot.aborted) return;
    ranAny = true;
    const started = startedAt[item.index] ?? now();
    const verdict = observeToolResult(
      repeatState,
      item.call,
      item.tool,
      slot.message.content,
      repeatConfig,
      started,
      finishedAt[item.index] ?? started,
    );
    if (verdict) {
      slot.message = {
        ...slot.message,
        content: appendRepeatRedirectNote(slot.message.content, verdict, repeatConfig.stopAt),
      };
    }
  };

  // Gives a call the result of the identical call before it in the same reply: the same events under its own id and
  // the same message in its own place. Nested usage is counted once, with the call that ran.
  const shareResult = async (twin: IndexedToolCall, first: IndexedToolCall) => {
    for (const event of sharedEvents.get(first.call.id) ?? []) {
      await emitEvent(
        event.type === 'tool_call'
          ? { ...event, id: twin.call.id, input: twin.call.input }
          : { ...event, id: twin.call.id },
      );
    }
    const slot = slots[first.index];
    if (!slot) return;
    const { usage: _countedOnce, ...shared } = slot;
    slots[twin.index] = { ...shared, message: { ...slot.message, toolCallId: twin.call.id } };
  };

  for (const segment of segments) {
    if (segment.mode === 'parallel') {
      // Identical calls in one reply run once and share that result: run side by side, they would all start before
      // the repeat guard saw any of them. The guard counts them as one call.
      const firstByKey = new Map<string, IndexedToolCall>();
      const twins: { twin: IndexedToolCall; first: IndexedToolCall }[] = [];
      for (const item of segment.items) {
        const key = toolCallKey(item.call);
        const first = firstByKey.get(key);
        if (first) {
          twins.push({ twin: item, first });
          sharedEvents.set(first.call.id, []);
        } else {
          firstByKey.set(key, item);
        }
      }
      const twinIndexes = new Set(twins.map(({ twin }) => twin.index));
      // Check every call in this parallel segment strictly in model order before launching concurrently.
      const pending: PreparedCall[] = [];
      for (const item of segment.items) {
        if (twinIndexes.has(item.index)) continue;
        const checked = await checkOne(item);
        if (checked.kind === 'immediate') {
          slots[item.index] = checked.outcome;
        } else {
          pending.push(checked);
        }
      }
      if (pending.length > 0) {
        const settled = await Promise.all(
          pending.map(async (p) => {
            const outcome = await executePrepared(p);
            finishedAt[p.item.index] = now();
            return outcome;
          }),
        );
        for (let i = 0; i < pending.length; i++) {
          const item = pending[i];
          const outcome = settled[i];
          if (item && outcome) slots[item.item.index] = outcome;
        }
      }
      for (const item of segment.items) observe(item);
      for (const { twin, first } of twins) await shareResult(twin, first);
    } else {
      for (const item of segment.items) {
        const checked = await checkOne(item);
        if (checked.kind === 'immediate') {
          slots[item.index] = checked.outcome;
        } else {
          slots[item.index] = await executePrepared(checked);
          finishedAt[item.index] = now();
        }
        observe(item);
      }
    }
  }

  // A reply whose calls were all blocked is one more ignored block; a call that ran has already started the count afresh.
  const repeatStuck = blockedAny && !ranAny && noteBlockedRepeat(repeatState, repeatConfig);

  // Assemble results in the exact order the model requested.
  const messages: ModelToolResultMessage[] = [];
  const usages: LoopTurnUsage[] = [];
  let aborted = signal.aborted;
  let allTerminate = toolCalls.length > 0;

  for (let i = 0; i < toolCalls.length; i++) {
    const call = toolCalls[i];
    if (!call) continue;
    const slot = slots[i];
    if (!slot) {
      messages.push(cancelledMessage(call.id));
      aborted = true;
      allTerminate = false;
      continue;
    }
    messages.push(slot.message);
    if (slot.usage) usages.push(slot.usage);
    if (slot.aborted) aborted = true;
    if (!slot.terminate) allTerminate = false;
  }

  return {
    messages,
    aborted,
    repeatStuck,
    terminate: allTerminate,
    usages,
  };
}
