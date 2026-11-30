/**
 * Scriptable fake `ModelTransport` for unit and integration tests across Digger packages.
 * Records every request snapshot and replays scripted event streams or high-level reply definitions.
 */
import type {
  ModelAssistantMessage,
  ModelErrorInfo,
  ModelEvent,
  ModelRateLimitReading,
  ModelRequest,
  ModelStopReason,
  ModelToolCall,
  ModelTransport,
  ModelUsage,
} from './types.js';

/** High-level scripted response converted automatically into a standard `ModelEvent` stream. */
export interface FakeModelResponse {
  /** Text chunks streamed as `text_delta` events (or one single string). */
  text?: string | readonly string[];
  /** Optional thinking chunks streamed as `thinking_delta` events before text/tools. */
  thinking?: string | readonly string[];
  /** Optional tool calls emitted as start/delta/complete events. */
  toolCalls?: readonly ModelToolCall[];
  /** Optional rate-limit readings emitted during the stream. */
  rateLimits?: readonly ModelRateLimitReading[];
  stopReason?: ModelStopReason;
  usage?: Partial<ModelUsage>;
  refusal?: string | null;
  requestId?: string | null;
  /** Optional error emitted instead of `message_complete`. */
  error?: ModelErrorInfo;
  /** Optional gate that resolves before streaming begins (event-driven pauses without sleeps). */
  waitFor?: Promise<void> | ((signal?: AbortSignal) => Promise<void>);
}

export type FakeScriptEntry =
  | readonly ModelEvent[]
  | FakeModelResponse
  | ((
      request: ModelRequest,
      callIndex: number,
    ) =>
      | FakeModelResponse
      | readonly ModelEvent[]
      | AsyncIterable<ModelEvent>
      | Promise<FakeModelResponse | readonly ModelEvent[] | AsyncIterable<ModelEvent>>);

/** Snapshot of one request observed by `FakeModelTransport`. */
export interface RecordedModelRequest {
  index: number;
  request: Omit<ModelRequest, 'signal'>;
  aborted: boolean;
}

const DEFAULT_USAGE: ModelUsage = {
  inputTokens: 10,
  uncachedInputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
};

function normalizeUsage(partial?: Partial<ModelUsage>): ModelUsage {
  const uncachedInputTokens =
    partial?.uncachedInputTokens ?? partial?.inputTokens ?? DEFAULT_USAGE.uncachedInputTokens;
  const cacheReadTokens = partial?.cacheReadTokens ?? 0;
  const cacheWriteTokens = partial?.cacheWriteTokens ?? 0;
  const inputTokens = partial?.inputTokens ?? uncachedInputTokens + cacheReadTokens + cacheWriteTokens;
  return {
    inputTokens,
    uncachedInputTokens,
    outputTokens: partial?.outputTokens ?? DEFAULT_USAGE.outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(partial?.reasoningTokens !== undefined ? { reasoningTokens: partial.reasoningTokens } : {}),
    ...(partial?.costUsd !== undefined ? { costUsd: partial.costUsd } : {}),
    ...(partial?.admission !== undefined ? { admission: partial.admission } : {}),
  };
}

function toChunks(value: string | readonly string[] | undefined): readonly string[] {
  if (value === undefined) return [];
  return typeof value === 'string' ? (value ? [value] : []) : value;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<ModelEvent> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

function buildEventsFromResponse(response: FakeModelResponse): ModelEvent[] {
  const events: ModelEvent[] = [];
  for (const reading of response.rateLimits ?? []) {
    events.push({ type: 'rate_limit', reading });
  }
  const thinkingChunks = toChunks(response.thinking);
  for (const chunk of thinkingChunks) {
    events.push({ type: 'thinking_delta', text: chunk });
  }
  const textChunks = toChunks(response.text);
  for (const chunk of textChunks) {
    events.push({ type: 'text_delta', text: chunk });
  }
  const toolCalls = response.toolCalls ?? [];
  for (let i = 0; i < toolCalls.length; i++) {
    const call = toolCalls[i] as ModelToolCall;
    events.push({ type: 'tool_call_start', index: i, id: call.id, name: call.name });
    const serialized = call.rawArguments ?? JSON.stringify(call.input);
    events.push({ type: 'tool_call_delta', index: i, id: call.id, argumentsDelta: serialized });
    events.push({ type: 'tool_call', call });
  }
  if (response.error) {
    events.push({ type: 'error', error: response.error });
    return events;
  }
  const fullText = textChunks.join('');
  const fullThinking = thinkingChunks.join('') || null;
  const stopReason: ModelStopReason =
    response.stopReason ?? (response.refusal ? 'refusal' : toolCalls.length > 0 ? 'tool_use' : 'end_turn');
  const message: ModelAssistantMessage = {
    role: 'assistant',
    content: fullText || null,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(fullThinking ? { thinking: fullThinking } : {}),
    ...(response.refusal ? { refusal: response.refusal } : {}),
  };
  events.push({
    type: 'message_complete',
    message,
    stopReason,
    usage: normalizeUsage(response.usage),
    ...(response.refusal !== undefined ? { refusal: response.refusal } : {}),
    ...(response.requestId !== undefined ? { requestId: response.requestId } : {}),
  });
  return events;
}

async function waitWithAbort(
  gate: Promise<void> | ((signal?: AbortSignal) => Promise<void>),
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return true;
  const promise = typeof gate === 'function' ? gate(signal) : gate;
  if (!signal) {
    await promise;
    return false;
  }
  return await new Promise<boolean>((resolve, reject) => {
    const onAbort = () => resolve(true);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve(signal.aborted);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** Convenience helper for a scripted text reply. */
export function fakeTextReply(
  text: string | readonly string[],
  extra: Omit<FakeModelResponse, 'text'> = {},
): FakeModelResponse {
  return { text, ...extra };
}

/** Convenience helper for a scripted tool-call reply. */
export function fakeToolCallReply(
  toolCalls: readonly ModelToolCall[],
  extra: Omit<FakeModelResponse, 'toolCalls'> = {},
): FakeModelResponse {
  return { toolCalls, stopReason: 'tool_use', ...extra };
}

/** Convenience helper for a scripted error reply. */
export function fakeErrorReply(error: ModelErrorInfo): FakeModelResponse {
  return { error };
}

export class FakeModelTransport implements ModelTransport {
  readonly name: string;
  readonly requests: RecordedModelRequest[] = [];
  readonly #queue: FakeScriptEntry[];
  #callIndex = 0;
  #closed = false;

  constructor(script: readonly FakeScriptEntry[] = [], options: { name?: string } = {}) {
    this.name = options.name ?? 'fake-model';
    this.#queue = [...script];
  }

  /** Appends additional scripted responses for subsequent requests. */
  enqueue(...entries: FakeScriptEntry[]): void {
    this.#queue.push(...entries);
  }

  get closed(): boolean {
    return this.#closed;
  }

  close(): void {
    this.#closed = true;
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const index = this.#callIndex++;
    const { signal, ...serializable } = request;
    const record: RecordedModelRequest = {
      index,
      request: structuredClone(serializable),
      aborted: Boolean(signal?.aborted),
    };
    this.requests.push(record);
    const markAborted = () => {
      record.aborted = true;
    };
    signal?.addEventListener('abort', markAborted, { once: true });

    try {
      if (signal?.aborted) {
        yield {
          type: 'error',
          error: { message: 'Model request cancelled', code: 'cancelled', retryable: false },
        };
        return;
      }

      const entry = this.#queue[index];
      if (!entry) {
        yield {
          type: 'error',
          error: {
            message: `FakeModelTransport has no scripted response for call #${index}.`,
            code: 'native_error',
            retryable: false,
          },
        };
        return;
      }

      const resolved = typeof entry === 'function' ? await entry(request, index) : entry;

      if (isAsyncIterable(resolved)) {
        for await (const ev of resolved) {
          if (signal?.aborted) {
            record.aborted = true;
            yield {
              type: 'error',
              error: { message: 'Model request cancelled', code: 'cancelled', retryable: false },
            };
            return;
          }
          yield ev;
        }
        return;
      }

      if (!Array.isArray(resolved) && (resolved as FakeModelResponse).waitFor) {
        const cancelled = await waitWithAbort(
          (resolved as FakeModelResponse).waitFor as Promise<void> | ((s?: AbortSignal) => Promise<void>),
          signal,
        );
        if (cancelled) {
          record.aborted = true;
          yield {
            type: 'error',
            error: { message: 'Model request cancelled', code: 'cancelled', retryable: false },
          };
          return;
        }
      }

      const events = Array.isArray(resolved)
        ? (resolved as readonly ModelEvent[])
        : buildEventsFromResponse(resolved as FakeModelResponse);
      for (const ev of events) {
        if (signal?.aborted) {
          record.aborted = true;
          yield {
            type: 'error',
            error: { message: 'Model request cancelled', code: 'cancelled', retryable: false },
          };
          return;
        }
        yield ev;
      }
    } finally {
      signal?.removeEventListener('abort', markAborted);
    }
  }
}
