/**
 * Pure request/response transforms for the request-scoped admission relay around Claude Code (`claude -p`).
 *
 * Digger's single prompt-cache plan lives in `context/cache.ts`; these transforms only stabilize the raw
 * wire body emitted by Claude Code itself (restoring host tool results, moving trailing date reminders,
 * keeping native breakpoints within `MAX_CACHE_BREAKPOINTS`, and honoring `oneShot` from the cache plan).
 */
import { isIP } from 'node:net';
import { MAX_CACHE_BREAKPOINTS } from '../context/cache.js';

type Obj = Record<string, unknown>;

export const UNCACHEABLE_TYPES: ReadonlySet<string> = new Set(['thinking', 'redacted_thinking']);
export const CACHE_LOOKBACK = 20;
export const MAX_BREAKPOINTS = MAX_CACHE_BREAKPOINTS;
export const GZIP_HOSTS: ReadonlySet<string> = new Set(['api.anthropic.com']);
export const GZIP_MIN_BYTES = 4096;

const GZIP_CA_ENV = [
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'NODE_EXTRA_CA_CERTS',
] as const;

const GO_BAD_JSON = /^bad json: (?:invalid character |unexpected EOF$|unexpected end of JSON input$|EOF$)/;
const DATE_LINE = /^(?:<system-reminder>\n)?Today's date is \d{4}-\d{2}-\d{2}\.(?:\n<\/system-reminder>)?$/;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Structural deep equality (object key-order independent, matching Python dict/list equality). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ao = a as Obj;
    const bo = b as Obj;
    const aKeys = Object.keys(ao);
    const bKeys = Object.keys(bo);
    if (aKeys.length !== bKeys.length) return false;
    for (const k of aKeys) {
      if (!Object.hasOwn(bo, k)) return false;
      if (!deepEqual(ao[k], bo[k])) return false;
    }
    return true;
  }
  return false;
}

function stripCacheControl(block: unknown): unknown {
  if (!isObj(block)) return block;
  if (!('cache_control' in block)) return block;
  const out: Obj = {};
  for (const [k, v] of Object.entries(block)) {
    if (k !== 'cache_control') out[k] = v;
  }
  return out;
}

function countBreakpoints(value: unknown): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (isObj(node)) {
      if ('cache_control' in node) count += 1;
      for (const [k, v] of Object.entries(node)) {
        if (k !== 'cache_control') stack.push(v);
      }
    } else if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
    }
  }
  return count;
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

export type GzipRejectionKind = 'non_anthropic_rejection' | 'unsupported_encoding' | 'invalid_json_at_origin';

/** Whether this upstream request may be gzipped on the wire. */
export function gzipEligible(options: {
  upstream: URL;
  hasProxy: boolean;
  payloadLength: number;
  requestHeaders: Record<string, string | string[] | undefined>;
  latchedReason: GzipRejectionKind | null;
  env?: NodeJS.ProcessEnv;
}): boolean {
  const env = options.env ?? process.env;
  const port = options.upstream.port ? Number(options.upstream.port) : null;
  if (!GZIP_HOSTS.has(options.upstream.hostname) || (port !== null && port !== 443)) return false;
  if (options.hasProxy) return false;
  if (GZIP_CA_ENV.some((name) => name in env && env[name] !== undefined)) return false;
  const flag = (env.CLAUDE_CODE_GZIP_REQUEST_BODIES ?? '').toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'no' || flag === 'off') return false;
  if (options.payloadLength < GZIP_MIN_BYTES) return false;
  if (options.latchedReason !== null) return false;
  if (headerValue(options.requestHeaders, 'content-encoding') !== undefined) return false;
  return true;
}

/** Classifies a 400/403/415 response to a gzipped POST body so the relay can latch gzip off and resend raw. */
export function rejectionKind(
  status: number,
  responseHeaders: Record<string, string | string[] | undefined>,
  body: Buffer,
): GzipRejectionKind | null {
  if (status !== 400 && status !== 403 && status !== 415) return null;
  const reqId = headerValue(responseHeaders, 'request-id') ?? '';
  const cfRay = headerValue(responseHeaders, 'cf-ray');
  if (!reqId.startsWith('req_') && cfRay === undefined) return 'non_anthropic_rejection';
  if (status === 415) return 'unsupported_encoding';
  if (status !== 400) return null;

  const text = body.subarray(0, 8192).toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return GO_BAD_JSON.test(text.trimEnd()) ? 'invalid_json_at_origin' : null;
  }
  if (!isObj(parsed)) return null;
  const error = parsed.error;
  if (isObj(error)) {
    const details = error.details;
    const message = error.message;
    if (
      (isObj(details) && details.error_code === 'request_body_encoding_unsupported') ||
      (typeof message === 'string' && message.startsWith('Unsupported Content-Encoding'))
    ) {
      return 'unsupported_encoding';
    }
    if (
      parsed.type === 'error' &&
      typeof error.type === 'string' &&
      typeof message === 'string' &&
      (message.startsWith('The request body is not valid JSON') ||
        message.startsWith('Failed to parse request: could not parse request body as JSON'))
    ) {
      return 'invalid_json_at_origin';
    }
  } else if (parsed.reason === 'bad_json' && typeof error === 'string' && GO_BAD_JSON.test(error)) {
    return 'invalid_json_at_origin';
  }
  return null;
}

/**
 * Extracts epoch seconds when a rejected plan window reopens from a 429 response's unified headers.
 * Returns null for any non-429 status or any 429 whose window is still open (plain throttle).
 */
export function rejectedWindowReset(
  status: number,
  responseHeaders: Record<string, string | string[] | undefined>,
): number | null {
  if (status !== 429) return null;
  const unifiedStatus = (headerValue(responseHeaders, 'anthropic-ratelimit-unified-status') ?? '').trim();
  if (unifiedStatus !== 'rejected') return null;
  const raw = (headerValue(responseHeaders, 'anthropic-ratelimit-unified-reset') ?? '').trim();
  if (!raw) return null;
  const reset = Number(raw);
  return Number.isFinite(reset) && reset > 0 ? Math.round(reset) : null;
}

export class QueriedTurnMismatch extends Error {
  constructor(message = 'Native request does not uniquely match Whombat Engine tool results') {
    super(message);
    this.name = 'QueriedTurnMismatch';
  }
}

function isPlainTextBlockOnly(
  block: unknown,
): block is { type: 'text'; text: string; cache_control?: unknown } {
  if (!isObj(block) || block.type !== 'text' || typeof block.text !== 'string') return false;
  for (const key of Object.keys(block)) {
    if (key !== 'type' && key !== 'text' && key !== 'cache_control') return false;
  }
  return true;
}

function isBareTextBlock(block: unknown): block is { type: 'text'; text: string } {
  if (!isObj(block) || block.type !== 'text' || typeof block.text !== 'string') return false;
  const keys = Object.keys(block);
  return keys.length === 2 && keys.includes('type') && keys.includes('text');
}

function frameFirst(messages: Obj[], queried: readonly Obj[]): boolean {
  if (messages.some((m) => m.role === 'assistant')) return false;
  const first = messages.find((m) => m.role === 'user');
  if (
    !first ||
    !Array.isArray(first.content) ||
    queried.length === 0 ||
    first.content.length <= queried.length
  ) {
    return false;
  }
  const content = first.content as unknown[];
  const want = queried.map(stripCacheControl);
  const starts: number[] = [];
  for (let k = 0; k <= content.length - queried.length; k++) {
    let matches = true;
    for (let j = 0; j < queried.length; j++) {
      if (!deepEqual(stripCacheControl(content[k + j]), want[j])) {
        matches = false;
        break;
      }
    }
    if (matches) starts.push(k);
  }
  if (starts.length !== 1 || starts[0] === 0) return false;
  const k = starts[0] as number;
  for (let i = 0; i < k; i++) {
    if (!isPlainTextBlockOnly(content[i])) return false;
  }
  let mark: unknown;
  for (let i = 0; i < k; i++) {
    const b = content[i] as Obj;
    if ('cache_control' in b) {
      mark = b.cache_control;
      break;
    }
  }
  content.splice(0, k);
  if (mark !== undefined && isObj(content[0]) && !('cache_control' in content[0])) {
    content[0].cache_control = mark;
  }
  return true;
}

/**
 * Moves native's per-request date line back into the opening environment system message and drops
 * plain text reminders prepended to later user turns before the queried frame so consecutive
 * per-call requests share a byte-identical cache prefix.
 */
export function stableRequestContext(payload: Buffer, queried: readonly Obj[] | null | undefined): Buffer {
  try {
    const body = JSON.parse(payload.toString('utf8')) as unknown;
    if (!isObj(body) || !Array.isArray(body.messages)) return payload;
    const messages = body.messages as unknown[];
    if (!messages.every(isObj)) return payload;
    for (const message of messages) {
      const content = message.content;
      const role = message.role;
      if (role !== 'system' && role !== 'user' && role !== 'assistant') return payload;
      if (typeof content !== 'string' && !Array.isArray(content)) return payload;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!isObj(b) || typeof b.type !== 'string') return payload;
          if (b.type === 'text' && typeof b.text !== 'string') return payload;
        }
      }
    }
    if (queried != null && (!Array.isArray(queried) || !queried.every(isObj))) return payload;

    let changed = false;
    const last = messages.length > 0 ? (messages[messages.length - 1] as Obj) : null;
    const env = messages.slice(0, -1).find((m) => m.role === 'system') ?? null;
    const content = last?.content;
    const tail: Obj | null =
      typeof content === 'string'
        ? { type: 'text', text: content }
        : Array.isArray(content) && content.length === 1 && isObj(content[0])
          ? content[0]
          : null;

    if (
      last?.role === 'system' &&
      env !== null &&
      tail?.type === 'text' &&
      typeof tail.text === 'string' &&
      DATE_LINE.test(tail.text)
    ) {
      const original = env.content;
      const line = `\n\n${tail.text}`;
      const target: Obj | null =
        typeof original === 'string'
          ? { type: 'text', text: original }
          : Array.isArray(original) && original.length > 0 && isObj(original[original.length - 1])
            ? (original[original.length - 1] as Obj)
            : null;
      if (target?.type === 'text' && typeof target.text === 'string' && !target.text.endsWith(tail.text)) {
        if (typeof original === 'string') {
          env.content = original + line;
        } else {
          target.text = target.text + line;
        }
        const mark = 'cache_control' in tail ? tail.cache_control : last.cache_control;
        messages.pop();
        const prev = messages[messages.length - 1]?.content;
        if (mark !== undefined && Array.isArray(prev) && prev.length > 0 && isObj(prev[prev.length - 1])) {
          const prevLast = prev[prev.length - 1] as Obj;
          if (!('cache_control' in prevLast)) prevLast.cache_control = mark;
        }
        changed = true;
      }
    } else if (
      last?.role === 'system' &&
      env !== null &&
      Array.isArray(content) &&
      content.length > 1 &&
      isObj(content[0]) &&
      content[0].type === 'text' &&
      typeof content[0].text === 'string' &&
      DATE_LINE.test(content[0].text)
    ) {
      const dateBlock = content[0];
      const dateText = dateBlock.text as string;
      const original = env.content;
      const target: Obj | null =
        typeof original === 'string'
          ? { type: 'text', text: original }
          : Array.isArray(original) && original.length > 0 && isObj(original[original.length - 1])
            ? (original[original.length - 1] as Obj)
            : null;
      if (target?.type === 'text' && typeof target.text === 'string' && !target.text.endsWith(dateText)) {
        if (typeof original === 'string') {
          env.content = `${original}\n\n${dateText}`;
        } else {
          target.text = `${target.text}\n\n${dateText}`;
        }
        content.shift();
        const mark = dateBlock.cache_control;
        const prev = messages.length > 1 ? messages[messages.length - 2]?.content : undefined;
        if (mark !== undefined && Array.isArray(prev) && prev.length > 0 && isObj(prev[prev.length - 1])) {
          const prevLast = prev[prev.length - 1] as Obj;
          if (!('cache_control' in prevLast)) prevLast.cache_control = mark;
        }
        changed = true;
      }
    }

    let newest: Obj | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === 'user') {
        newest = messages[i] as Obj;
        break;
      }
    }
    const blocks = newest?.content;
    if (
      queried &&
      queried.length > 0 &&
      queried.some((b) => b.type !== 'tool_result') &&
      Array.isArray(blocks) &&
      messages.some((m) => m.role === 'assistant')
    ) {
      const frame = queried.map(stripCacheControl);
      const hits: number[] = [];
      for (let i = 0; i <= blocks.length - frame.length; i++) {
        let eq = true;
        for (let j = 0; j < frame.length; j++) {
          if (!deepEqual(stripCacheControl(blocks[i + j]), frame[j])) {
            eq = false;
            break;
          }
        }
        if (eq) hits.push(i);
      }
      const k = hits.length === 1 ? (hits[0] as number) : null;
      if (k !== null && k > 0 && blocks.slice(0, k).every(isPlainTextBlockOnly)) {
        let mark: unknown;
        for (let i = 0; i < k; i++) {
          const b = blocks[i] as Obj;
          if ('cache_control' in b) {
            mark = b.cache_control;
            break;
          }
        }
        blocks.splice(0, k);
        if (mark !== undefined && isObj(blocks[0]) && !('cache_control' in blocks[0])) {
          blocks[0].cache_control = mark;
        }
        changed = true;
      }
    }

    return changed ? Buffer.from(JSON.stringify(body), 'utf8') : payload;
  } catch {
    return payload;
  }
}

function opensTurn(message: Obj): boolean {
  if (message.role !== 'user') return false;
  const content = message.content;
  if (typeof content === 'string') return true;
  if (!Array.isArray(content)) return true;
  return content.some((b) => !isObj(b) || b.type !== 'tool_result');
}

function keepTurnMark(
  body: Obj,
  messages: Obj[],
  lastAssistant: number,
  target: [number, number, Obj],
): boolean {
  let opening: number | null = null;
  for (let i = lastAssistant - 1; i >= 0; i--) {
    if (opensTurn(messages[i] as Obj)) {
      opening = i;
      break;
    }
  }
  if (opening === null) return false;

  let thought: number | null = null;
  for (let i = opening + 1; i <= lastAssistant; i++) {
    const m = messages[i] as Obj;
    if (
      m.role === 'assistant' &&
      Array.isArray(m.content) &&
      m.content.some((b) => isObj(b) && typeof b.type === 'string' && UNCACHEABLE_TYPES.has(b.type))
    ) {
      thought = i;
      break;
    }
  }
  if (thought === null) return false;

  let frame = opening;
  for (let i = thought - 1; i > opening; i--) {
    if (messages[i]?.role === 'user') {
      frame = i;
      break;
    }
  }
  const content = messages[frame]?.content;
  if (!Array.isArray(content)) return false;

  let j: number | null = null;
  for (let k = content.length - 1; k >= 0; k--) {
    const b = content[k];
    if (isObj(b) && (typeof b.type !== 'string' || !UNCACHEABLE_TYPES.has(b.type))) {
      j = k;
      break;
    }
  }
  if (j === null) return false;
  const candidate = content[j] as Obj;
  if ('cache_control' in candidate) return false;
  if (frame > target[0] || (frame === target[0] && j >= target[1])) return false;

  let span = 0;
  for (let i = frame; i < target[0]; i++) {
    const c = messages[i]?.content;
    span += Array.isArray(c) ? c.length : 1;
  }
  if (span - j + target[1] + 1 <= CACHE_LOOKBACK) return false;

  const marks: [number, number, Obj][] = [];
  for (let i = 0; i < messages.length; i++) {
    const c = messages[i]?.content;
    if (!Array.isArray(c)) continue;
    for (let k = 0; k < c.length; k++) {
      const b = c[k];
      if (isObj(b) && 'cache_control' in b) marks.push([i, k, b]);
    }
  }
  const later = marks.filter(([i, k]) => frame < i || (frame === i && j < k));
  if (later.length === 0) return false;

  if (countBreakpoints(body) < MAX_BREAKPOINTS) {
    candidate.cache_control = structuredClone(later[0]?.[2].cache_control);
    return true;
  }
  const spare = later.find(([i, k]) => i < target[0] || (i === target[0] && k < target[1]))?.[2];
  if (!spare || !('cache_control' in target[2])) return false;
  candidate.cache_control = spare.cache_control;
  delete spare.cache_control;
  return true;
}

/**
 * Keeps the recurring message `cache_control` breakpoint on content the next request replays
 * unchanged, strips native's opening preamble on turn 1, folds extra trailing breakpoints,
 * and keeps an anchor before a long tool loop's first thinking block within Anthropic's 4-mark cap.
 */
export function pinMessageBreakpoint(payload: Buffer, queried: readonly Obj[] | null | undefined): Buffer {
  if (!queried || queried.length === 0) return payload;
  try {
    const body = JSON.parse(payload.toString('utf8')) as unknown;
    if (!isObj(body) || !Array.isArray(body.messages)) return payload;
    const messages = body.messages as Obj[];
    const reordered = frameFirst(messages, queried);

    const blocks: [number, number, unknown][] = [];
    for (let i = 0; i < messages.length; i++) {
      const c = messages[i]?.content;
      if (!Array.isArray(c)) continue;
      for (let j = 0; j < c.length; j++) blocks.push([i, j, c[j]]);
    }
    const marked = blocks.filter(([, , b]) => isObj(b) && 'cache_control' in b) as [number, number, Obj][];
    if (marked.length === 0 && !reordered) return payload;

    let lastAssistant = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i]?.role === 'assistant') lastAssistant = i;
    }

    const stable = blocks.filter(([i]) => i <= lastAssistant);
    const newest = lastAssistant + 1 < messages.length ? messages[lastAssistant + 1] : undefined;
    if (newest?.role === 'user' && Array.isArray(newest.content)) {
      const prefix: [number, number, unknown][] = [];
      const limit = Math.min(newest.content.length, queried.length);
      for (let j = 0; j < limit; j++) {
        if (!deepEqual(stripCacheControl(newest.content[j]), stripCacheControl(queried[j]))) break;
        prefix.push([lastAssistant + 1, j, newest.content[j]]);
      }
      const rest = newest.content.slice(prefix.length);
      const stoppedAtChangedToolResult = rest.length > 0 && isObj(rest[0]) && rest[0].type === 'tool_result';
      if (!stoppedAtChangedToolResult) {
        stable.push(...prefix);
      }
    }

    let target: [number, number, Obj] | null = null;
    for (let idx = stable.length - 1; idx >= 0; idx--) {
      const entry = stable[idx] as [number, number, unknown];
      const b = entry[2];
      if (isObj(b) && (typeof b.type !== 'string' || !UNCACHEABLE_TYPES.has(b.type))) {
        target = [entry[0], entry[1], b];
        break;
      }
    }

    const after =
      target === null
        ? []
        : marked.filter(([i, j]) => target[0] < i || (target[0] === i && target[1] < j)).map(([, , b]) => b);

    const folded = target !== null && after.length > 0;
    if (folded && target !== null) {
      const moved = after.map((b) => {
        const val = b.cache_control;
        delete b.cache_control;
        return val;
      })[0];
      if (!('cache_control' in target[2])) target[2].cache_control = moved;
    }

    const turnMarked = target !== null && keepTurnMark(body, messages, lastAssistant, target);
    if (!reordered && !folded && !turnMarked) return payload;
    return Buffer.from(JSON.stringify(body), 'utf8');
  } catch {
    return payload;
  }
}

/** Removes message `cache_control` marks from a tool-less one-shot while keeping system/tools marks. */
export function dropMessageBreakpoints(payload: Buffer): Buffer {
  try {
    const body = JSON.parse(payload.toString('utf8')) as unknown;
    if (!isObj(body) || !Array.isArray(body.messages)) return payload;
    let dropped = false;
    for (const message of body.messages) {
      if (!isObj(message) || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (isObj(block) && 'cache_control' in block) {
          delete block.cache_control;
          dropped = true;
        }
      }
    }
    return dropped ? Buffer.from(JSON.stringify(body), 'utf8') : payload;
  } catch {
    return payload;
  }
}

/** Sets `eager_input_streaming: true` on tools that do not already declare it. */
export function streamToolInput(payload: Buffer): Buffer {
  try {
    const body = JSON.parse(payload.toString('utf8')) as unknown;
    if (!isObj(body) || !Array.isArray(body.tools)) return payload;
    const tools = body.tools.filter((t): t is Obj => isObj(t) && !('eager_input_streaming' in t));
    if (tools.length === 0) return payload;
    for (const tool of tools) tool.eager_input_streaming = true;
    return Buffer.from(JSON.stringify(body), 'utf8');
  } catch {
    return payload;
  }
}

/**
 * Restores a uniquely anchored tool-result frame when Claude Code appended plain text reminders
 * (such as account email hints) to the tool result. Throws `QueriedTurnMismatch` when the wire
 * frame cannot be proven lossless so the caller can forward unmodified and record diagnostics.
 */
export function restoreQueriedTurn(payload: Buffer, queried: readonly Obj[] | null | undefined): Buffer {
  if (!Array.isArray(queried) || queried.length === 0) return payload;
  const strict = queried.some((block) => isObj(block) && block.type === 'tool_result');
  if (!strict) return payload;

  const unmatched = (): never => {
    throw new QueriedTurnMismatch();
  };

  const restoreContent = (sent: unknown, host: unknown): unknown => {
    if (typeof host === 'string' || typeof sent === 'string') {
      const toText = (value: unknown): string | null => {
        if (typeof value === 'string') return value;
        if (Array.isArray(value) && value.every(isBareTextBlock)) {
          return value.map((b) => b.text).join('');
        }
        return null;
      };
      const left = toText(sent);
      const right = toText(host);
      if (left === null || right === null || !left.startsWith(right)) return unmatched();
      return structuredClone(host);
    }
    if (Array.isArray(sent) && Array.isArray(host)) {
      return restoreSequence(sent, host);
    }
    if (!deepEqual(sent, host)) return unmatched();
    return structuredClone(host);
  };

  const restoreBlock = (sent: unknown, host: unknown): Obj => {
    if (!isObj(sent) || !isObj(host)) return unmatched();
    const restored = structuredClone(host);
    if (host.type === 'tool_result') {
      const leftError = 'is_error' in sent ? sent.is_error : false;
      const rightError = 'is_error' in host ? host.is_error : false;
      if (typeof leftError !== 'boolean' || typeof rightError !== 'boolean' || leftError !== rightError) {
        return unmatched();
      }
      const ignored = new Set(['content', 'is_error', 'cache_control']);
      const pick = (o: Obj) => Object.fromEntries(Object.entries(o).filter(([k]) => !ignored.has(k)));
      if (!deepEqual(pick(sent), pick(host))) return unmatched();
      if ('content' in sent !== 'content' in host) return unmatched();
      if ('content' in host) {
        restored.content = restoreContent(sent.content, host.content);
      }
    } else if (!deepEqual(stripCacheControl(sent), stripCacheControl(host))) {
      return unmatched();
    }
    if ('cache_control' in sent) {
      if ('cache_control' in host && !deepEqual(sent.cache_control, host.cache_control)) {
        return unmatched();
      }
      restored.cache_control = structuredClone(sent.cache_control);
    }
    return restored;
  };

  const restoreSequence = (sent: unknown[], host: readonly unknown[]): unknown[] => {
    const restored: unknown[] = [];
    let i = 0;
    let j = 0;
    while (i < host.length) {
      if (j >= sent.length) return unmatched();
      if (isBareTextBlock(host[i]) && isBareTextBlock(sent[j])) {
        let hostEnd = i + 1;
        let sentEnd = j + 1;
        while (hostEnd < host.length && isBareTextBlock(host[hostEnd])) hostEnd++;
        while (sentEnd < sent.length && isBareTextBlock(sent[sentEnd])) sentEnd++;
        const original = (host.slice(i, hostEnd) as { text: string }[]).map((b) => b.text).join('');
        const actual = (sent.slice(j, sentEnd) as { text: string }[]).map((b) => b.text).join('');
        const matches = hostEnd === host.length ? actual.startsWith(original) : actual === original;
        if (!matches) return unmatched();
        restored.push(...structuredClone(host.slice(i, hostEnd)));
        i = hostEnd;
        j = sentEnd;
      } else {
        restored.push(restoreBlock(sent[j], host[i]));
        i++;
        j++;
      }
    }
    for (let tailIdx = j; tailIdx < sent.length; tailIdx++) {
      if (!isBareTextBlock(sent[tailIdx])) return unmatched();
    }
    return restored;
  };

  try {
    const body = JSON.parse(payload.toString('utf8')) as unknown;
    if (!isObj(body) || !Array.isArray(body.messages)) return unmatched();
    const messages = body.messages as Obj[];
    let lastAssistant = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i]?.role === 'assistant') lastAssistant = i;
    }
    const newest = lastAssistant + 1 < messages.length ? messages[lastAssistant + 1] : undefined;
    const native = newest?.role === 'user' ? newest.content : undefined;
    if (!Array.isArray(native)) return unmatched();

    const resultIds = queried.filter((b) => isObj(b) && b.type === 'tool_result').map((b) => b.tool_use_id);
    if (
      resultIds.some((id) => typeof id !== 'string' || !id) ||
      new Set(resultIds).size !== resultIds.length
    ) {
      return unmatched();
    }
    const nativeIds = native
      .filter((b): b is Obj => isObj(b) && b.type === 'tool_result')
      .map((b) => b.tool_use_id);
    if (!deepEqual(resultIds, nativeIds)) return unmatched();

    const restored = restoreSequence(native, queried);
    if (deepEqual(native, restored)) return payload;
    (newest as Obj).content = restored;
    return Buffer.from(JSON.stringify(body), 'utf8');
  } catch (err) {
    if (err instanceof QueriedTurnMismatch) throw err;
    return unmatched();
  }
}

export interface UnparsedToolCall {
  id: string;
  nativeName: string;
  rawArguments: string;
}

/**
 * Captures the authoritative assistant message directly from the upstream HTTP 200 SSE stream,
 * keeping signed thinking blocks, usage, stop_reason, stop_details, and unparsed tool calls.
 */
export class SseCapture {
  message: Obj | null = null;
  complete = false;
  readonly unparsedIndices: number[] = [];
  readonly unparsedCalls: UnparsedToolCall[] = [];
  #pending = '';
  readonly #decoder = new TextDecoder('utf-8');
  readonly #arguments = new Map<number, string>();

  feed(chunk: Buffer): void {
    this.#pending += this.#decoder.decode(chunk, { stream: true });
    const sep = /\r?\n\r?\n/;
    let match = sep.exec(this.#pending);
    while (match !== null) {
      const frame = this.#pending.slice(0, match.index);
      this.#pending = this.#pending.slice(match.index + match[0].length);
      const dataLines: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          const rest = line.slice(5);
          dataLines.push(rest.startsWith(' ') ? rest.slice(1) : rest);
        }
      }
      const data = dataLines.join('\n');
      if (data) {
        this.applyEvent(JSON.parse(data) as Obj);
      }
      match = sep.exec(this.#pending);
    }
  }

  applyEvent(event: Obj): void {
    const kind = event.type;
    if (kind === 'message_start') {
      this.message = structuredClone(event.message) as Obj;
    } else if (kind === 'content_block_start') {
      if (!this.message) return;
      const content = this.message.content as unknown[];
      content.push(structuredClone(event.content_block));
    } else if (kind === 'content_block_delta') {
      if (!this.message) return;
      const delta = event.delta as Obj;
      const index = event.index as number;
      const block = (this.message.content as Obj[])[index];
      if (!block || !delta) return;
      const deltaType = delta.type;
      if (deltaType === 'text_delta') {
        block.text = `${typeof block.text === 'string' ? block.text : ''}${String(delta.text ?? '')}`;
      } else if (deltaType === 'thinking_delta') {
        block.thinking = `${typeof block.thinking === 'string' ? block.thinking : ''}${String(delta.thinking ?? '')}`;
      } else if (deltaType === 'signature_delta') {
        block.signature = `${typeof block.signature === 'string' ? block.signature : ''}${String(delta.signature ?? '')}`;
      } else if (deltaType === 'input_json_delta') {
        this.#arguments.set(index, `${this.#arguments.get(index) ?? ''}${String(delta.partial_json ?? '')}`);
      } else if (deltaType === 'citations_delta') {
        if (!Array.isArray(block.citations)) block.citations = [];
        (block.citations as unknown[]).push(structuredClone(delta.citation));
      }
    } else if (kind === 'content_block_stop') {
      if (!this.message) return;
      const index = event.index as number;
      if (this.#arguments.has(index)) {
        const raw = this.#arguments.get(index) as string;
        this.#arguments.delete(index);
        const block = (this.message.content as Obj[])[index];
        if (!block) return;
        try {
          block.input = raw.trim() ? JSON.parse(raw) : {};
        } catch {
          this.unparsedIndices.push(index);
          this.unparsedCalls.push({
            id: typeof block.id === 'string' ? block.id : '',
            nativeName: typeof block.name === 'string' ? block.name : '',
            rawArguments: raw,
          });
        }
      }
    } else if (kind === 'message_delta') {
      if (!this.message) return;
      if (isObj(event.delta)) Object.assign(this.message, event.delta);
      if (isObj(event.usage)) {
        if (!isObj(this.message.usage)) this.message.usage = {};
        Object.assign(this.message.usage as Obj, event.usage);
      }
    } else if (kind === 'message_stop') {
      if (!this.message) return;
      const content = this.message.content as unknown[];
      for (const idx of [...this.unparsedIndices].sort((a, b) => b - a)) {
        content.splice(idx, 1);
      }
      this.complete = Boolean(this.message.stop_reason && this.#arguments.size === 0);
    }
  }
}

export interface ConnectProxyConfig {
  host: string;
  port: number;
  tunnelHeaders?: Record<string, string>;
}

/** Checks whether `hostname:port` matches a `NO_PROXY` list (comma or space separated). */
export function matchesNoProxy(hostname: string, port: number, noProxy: string): boolean {
  const host = hostname.toLowerCase();
  const entries = noProxy
    .replace(/\s+/g, ',')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (entry === '*') return true;
    // Strip optional :port suffix (careful with IPv6 brackets).
    let entryHost = entry;
    let entryPort: number | null = null;
    if (entry.startsWith('[')) {
      const close = entry.indexOf(']');
      if (close !== -1) {
        entryHost = entry.slice(1, close);
        const rest = entry.slice(close + 1);
        if (rest.startsWith(':')) entryPort = Number(rest.slice(1));
      }
    } else {
      const colon = entry.lastIndexOf(':');
      if (colon !== -1 && !entry.slice(0, colon).includes(':')) {
        entryHost = entry.slice(0, colon);
        entryPort = Number(entry.slice(colon + 1));
      }
    }
    if (entryPort !== null && entryPort !== port) continue;
    const bare = entryHost.startsWith('.') ? entryHost.slice(1) : entryHost;
    if (host === bare || host.endsWith(`.${bare}`)) return true;
  }
  return false;
}

/** Whether `hostname` is a loopback address (`localhost`, `127.0.0.0/8`, `::1`). */
export function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (clean === 'localhost' || clean === '::1') return true;
  if (isIP(clean) === 4 && clean.startsWith('127.')) return true;
  return false;
}

/**
 * Resolves an HTTP CONNECT proxy from environment variables (`https_proxy`/`HTTPS_PROXY`, then
 * `http_proxy`/`HTTP_PROXY`, honoring `no_proxy`/`NO_PROXY`) for HTTPS upstreams.
 */
export function upstreamProxy(
  upstream: URL,
  env: NodeJS.ProcessEnv = process.env,
): ConnectProxyConfig | null {
  if (upstream.protocol !== 'https:') return null;
  const port = upstream.port ? Number(upstream.port) : 443;
  const noProxy = env.no_proxy ?? env.NO_PROXY ?? '';
  if (noProxy && matchesNoProxy(upstream.hostname, port, noProxy)) return null;

  const raw = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || '';
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' || !parsed.hostname) return null;
  const proxyPort = parsed.port ? Number(parsed.port) : 80;
  if (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) return null;

  let tunnelHeaders: Record<string, string> | undefined;
  if (parsed.username || parsed.password) {
    const credentials = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
    tunnelHeaders = {
      'Proxy-Authorization': `Basic ${Buffer.from(credentials, 'utf8').toString('base64')}`,
    };
  }
  return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port: proxyPort, tunnelHeaders };
}
