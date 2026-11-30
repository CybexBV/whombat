/**
 * Bounded tool output helpers: keeps the tail of large outputs for runner evidence (TOOL_OUTPUT_TAIL)
 * and prevents streaming commands or large responses from exhausting memory.
 */
import { TOOL_OUTPUT_TAIL, type ToolOutcome, type ToolResult } from './types';

/** Default upper bound for model-facing tool output when a tool does not set its own limit. */
export const TOOL_MODEL_OUTPUT_MAX = 100_000;

/** Default upper bound for streamed command output kept in memory and returned to the model. */
export const COMMAND_OUTPUT_MAX = 64_000;

type Obj = Record<string, unknown>;

function asObject(value: unknown): Obj | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Obj) : null;
}

/** The last `max` characters of `text`, or undefined when empty. */
export function outputTail(text: string | null | undefined, max = TOOL_OUTPUT_TAIL): string | undefined {
  if (typeof text !== 'string' || !text || max <= 0) return undefined;
  return text.length > max ? text.slice(text.length - max) : text;
}

/** Tail-caps model-facing text to `max` characters, prepending a short truncation header when trimmed. */
export function capModelOutput(
  text: string,
  max = TOOL_MODEL_OUTPUT_MAX,
): { text: string; truncated: boolean } {
  if (max <= 0) return { text: '', truncated: text.length > 0 };
  if (text.length <= max) return { text, truncated: false };
  const notice = `[output truncated; showing last ${max} characters]\n`;
  if (notice.length >= max) return { text: text.slice(text.length - max), truncated: true };
  const keep = max - notice.length;
  return { text: `${notice}${text.slice(text.length - keep)}`, truncated: true };
}

/**
 * Streaming tail buffer that bounds retained characters in memory as chunks arrive.
 * Keeps at most `maxChars` trailing characters while tracking whether earlier text was dropped.
 */
export class TailBuffer {
  readonly #maxChars: number;
  readonly #chunks: string[] = [];
  #length = 0;
  #truncated = false;
  #totalChars = 0;

  constructor(maxChars = COMMAND_OUTPUT_MAX) {
    this.#maxChars = Math.max(1, Math.floor(maxChars));
  }

  get truncated(): boolean {
    return this.#truncated;
  }

  get totalChars(): number {
    return this.#totalChars;
  }

  append(chunk: string): void {
    if (!chunk) return;
    this.#totalChars += chunk.length;
    if (chunk.length >= this.#maxChars) {
      this.#chunks.length = 0;
      this.#chunks.push(chunk.slice(chunk.length - this.#maxChars));
      this.#length = this.#maxChars;
      this.#truncated = this.#totalChars > this.#maxChars;
      return;
    }
    this.#chunks.push(chunk);
    this.#length += chunk.length;
    while (this.#length > this.#maxChars && this.#chunks.length > 0) {
      const first = this.#chunks[0] as string;
      const overflow = this.#length - this.#maxChars;
      if (first.length <= overflow) {
        this.#chunks.shift();
        this.#length -= first.length;
      } else {
        this.#chunks[0] = first.slice(overflow);
        this.#length -= overflow;
      }
      this.#truncated = true;
    }
  }

  /** Returns the retained text, with a short prefix if earlier output was dropped, staying within `maxChars`. */
  toString(): string {
    const body = this.#chunks.join('');
    if (!this.#truncated) return body;
    const notice = `[output truncated; showing last ${this.#maxChars} characters]\n`;
    if (notice.length >= this.#maxChars) return body.slice(body.length - this.#maxChars);
    const keep = this.#maxChars - notice.length;
    return `${notice}${body.length > keep ? body.slice(body.length - keep) : body}`;
  }
}

/** Extracts text from MCP content blocks (joining `{type: 'text', text}` blocks with newlines). */
export function contentText(content: unknown): string | undefined {
  if (typeof content === 'string') return content || undefined;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const raw of content) {
    const block = asObject(raw);
    if (block?.type === 'text' && typeof block.text === 'string' && block.text) parts.push(block.text);
  }
  return parts.length ? parts.join('\n') : undefined;
}

/** Parses a JSON object from text when it looks like one, else undefined. */
export function jsonObject(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return undefined;
  try {
    return asObject(JSON.parse(trimmed)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Builds a `ToolResult` with model output bounded and `outcome.output` tail-capped to TOOL_OUTPUT_TAIL. */
export function makeToolResult(params: {
  ok: boolean;
  output: string;
  error?: ToolOutcome['error'];
  exitCode?: number;
  structured?: Record<string, unknown>;
  paths?: string[];
  maxModelChars?: number;
}): ToolResult {
  const capped = capModelOutput(params.output, params.maxModelChars ?? TOOL_MODEL_OUTPUT_MAX);
  const tail = outputTail(capped.text, TOOL_OUTPUT_TAIL);
  const outcome: ToolOutcome = {
    ...(params.exitCode !== undefined ? { exitCode: params.exitCode } : {}),
    ...(!params.ok ? { error: params.error ?? 'error' } : {}),
    ...(tail !== undefined ? { output: tail } : {}),
    ...(params.structured ? { structured: params.structured } : {}),
  };
  return {
    ok: params.ok,
    output: capped.text,
    outcome,
    ...(params.paths?.length ? { paths: params.paths } : {}),
  };
}

/** Ensures an existing ToolResult's `outcome.output` obeys TOOL_OUTPUT_TAIL. */
export function normalizeToolResult(result: ToolResult): ToolResult {
  const source = result.outcome.output ?? result.output;
  const tail = outputTail(source, TOOL_OUTPUT_TAIL);
  const outcome: ToolOutcome = {
    ...result.outcome,
    ...(tail !== undefined ? { output: tail } : {}),
  };
  if (tail === undefined) delete outcome.output;
  return { ...result, outcome };
}
