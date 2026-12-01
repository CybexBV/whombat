/**
 * Request body assembly, history replay normalization, tool name aliasing, JSON Schema
 * sanitization, native replay carrier projection, and embedded inert MCP server script.
 */
import { createHash } from 'node:crypto';
import type {
  ModelAssistantMessage,
  ModelContentBlock,
  ModelEffort,
  ModelMessage,
  ModelRequest,
  ModelTextBlock,
  ModelToolCall,
  ModelToolDefinition,
  NativeReplayCarrier,
  NativeReplayProjection,
} from '../model/types.js';
import { deepEqual } from './admission-transforms.js';
import { acceptsThinkingDisable, supportsAdaptiveThinking } from './catalog.js';

type Obj = Record<string, unknown>;

export const TOOL_PREFIX = 'mcp__digger__';
export const CARRIER_TYPE = 'digger.claude_native_assistant' as const;

const VALID_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_TOOL_ID = /^[a-zA-Z0-9_-]+$/;
const BANNED_TOP_LEVEL_SCHEMA_KEYS = ['oneOf', 'allOf', 'anyOf'] as const;

const NUMERIC_BOUNDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'] as const;
const UNSUPPORTED_FORMAT_KEYS: Readonly<Record<string, readonly string[]>> = {
  integer: NUMERIC_BOUNDS,
  number: NUMERIC_BOUNDS,
  array: ['maxItems', 'uniqueItems'],
  object: ['minProperties', 'maxProperties'],
};

/**
 * Embedded inert MCP stdio server written alongside each request's `tools.json`.
 * Advertises the tool inventory to Claude Code while refusing any native execution so Digger
 * always owns tool execution and policy enforcement.
 */
export const INERT_MCP_SCRIPT = `import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const manifest = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let row;
  try { row = JSON.parse(line); } catch { return; }
  const method = row.method;
  let result = {};
  if (method === 'initialize') {
    result = {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'digger-inert-inventory', version: '1' },
    };
  } else if (method === 'tools/list') {
    result = { tools: manifest };
  } else if (method === 'tools/call') {
    result = {
      isError: true,
      content: [{ type: 'text', text: 'Denied: native tools are inert; only Whombat Engine executes tools.' }],
    };
  }
  if ('id' in row) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result }) + '\\n');
  }
});
`;

export class RequestRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestRejectedError';
  }
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deterministic sorted-key JSON stringify for stable hashing (mirrors Python `json.dumps(..., sort_keys=True)`). */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Obj;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}

/**
 * Strips nullable unions (`type: ['string', 'null']`, `anyOf/oneOf: [T, { type: 'null' }]`)
 * recursively without mutating the caller's schema.
 */
export function stripNullableUnions(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripNullableUnions);
  if (!isObj(node)) return node;

  const out: Obj = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = stripNullableUnions(v);
  }

  if (Array.isArray(out.type)) {
    const nonNull = out.type.filter((t) => t !== 'null');
    if (nonNull.length === 1) {
      out.type = nonNull[0];
    } else if (nonNull.length > 1) {
      out.type = nonNull;
    }
  }

  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = out[key];
    if (!Array.isArray(branches)) continue;
    const isNullBranch = (b: unknown) =>
      isObj(b) && b.type === 'null' && Object.keys(b).every((k) => k === 'type' || k === 'title');
    if (!branches.some(isNullBranch)) continue;
    const kept = branches.filter((b) => !isNullBranch(b));
    if (kept.length === 1 && isObj(kept[0])) {
      delete out[key];
      const merged: Obj = { ...kept[0], ...out };
      return merged;
    }
    if (kept.length > 1) {
      out[key] = kept;
    }
  }

  return out;
}

/**
 * Normalizes a tool's `inputSchema` for Anthropic: strips nullable unions, removes banned
 * top-level combinators (`oneOf`/`allOf`/`anyOf`), and ensures `type: 'object'` has `properties: {}`.
 */
export function normalizeInputSchema(schema: Record<string, unknown>): Record<string, unknown> {
  let normalized = stripNullableUnions(schema) as Obj;
  if (!isObj(normalized)) normalized = { type: 'object', properties: {} };

  if (BANNED_TOP_LEVEL_SCHEMA_KEYS.some((k) => k in normalized)) {
    const cleaned: Obj = {};
    for (const [k, v] of Object.entries(normalized)) {
      if (!(BANNED_TOP_LEVEL_SCHEMA_KEYS as readonly string[]).includes(k)) cleaned[k] = v;
    }
    if (!('type' in cleaned)) cleaned.type = 'object';
    normalized = cleaned;
  }

  if (normalized.type === 'object' && !isObj(normalized.properties)) {
    normalized = { ...normalized, properties: {} };
  }
  return normalized;
}

/**
 * Returns a copy of a JSON Schema without the keywords Claude Code's native structured output
 * (`output_config.format`) rejects with HTTP 400.
 */
export function nativeFormatSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(nativeFormatSchema);
  if (!isObj(node)) return node;

  const declared = node.type;
  const kinds = Array.isArray(declared) ? declared : [declared];
  const dropped = new Set<string>();
  for (const kind of kinds) {
    if (typeof kind === 'string') {
      for (const key of UNSUPPORTED_FORMAT_KEYS[kind] ?? []) dropped.add(key);
    }
  }
  if (Array.isArray(declared) && 'enum' in node) {
    dropped.add('type');
  }

  const out: Obj = {};
  for (const [key, value] of Object.entries(node)) {
    if (dropped.has(key)) continue;
    if (key === 'properties' && isObj(value)) {
      // Property names themselves may coincide with schema keywords (e.g. a field named `maximum`).
      const props: Obj = {};
      for (const [propName, propSchema] of Object.entries(value)) {
        props[propName] = nativeFormatSchema(propSchema);
      }
      out[key] = props;
    } else {
      out[key] = nativeFormatSchema(value);
    }
  }

  if (
    kinds.includes('array') &&
    typeof out.minItems === 'number' &&
    Number.isInteger(out.minItems) &&
    out.minItems > 1
  ) {
    out.minItems = 1;
  }
  return out;
}

/** Clamps effort aliases (`minimal` -> `low`, `ultra` -> `max`) into Claude Code's effort scale. */
export function clampEffort(raw: string | undefined): ModelEffort | undefined {
  if (raw === undefined) return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'minimal') return 'low';
  if (lower === 'ultra') return 'max';
  if (
    lower === 'none' ||
    lower === 'low' ||
    lower === 'medium' ||
    lower === 'high' ||
    lower === 'xhigh' ||
    lower === 'max'
  ) {
    return lower;
  }
  throw new RequestRejectedError('Unsupported native reasoning effort');
}

export interface InertToolManifestEntry {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface BuiltRequestBody {
  /** Compact JSON written into `CLAUDE_CODE_EXTRA_BODY`. */
  encoded: string;
  /** Parsed object form of `encoded`. */
  body: Obj;
  /** Manifest passed to the inert MCP server (empty when no tools). */
  manifest: InertToolManifestEntry[];
  /** Map of `callerToolName -> nativeShortAlias` (alias has length <= 50). */
  names: Map<string, string>;
  /** Reverse map of `nativeShortAlias -> callerToolName`. */
  reverseNames: Map<string, string>;
  /** Effort level to pass via `--effort`, if any. */
  effort: string | null;
}

/**
 * Validates `request` and builds `CLAUDE_CODE_EXTRA_BODY`, the inert MCP tool manifest,
 * and deterministic tool-name aliases (keeping `mcp__digger__<alias>` within Anthropic's 64-char limit).
 */
export function buildRequestBody(
  request: ModelRequest,
  options: { excludeTools?: readonly string[] } = {},
): BuiltRequestBody {
  if (typeof request.model !== 'string' || !request.model.trim()) {
    throw new RequestRejectedError('model is required');
  }

  const body: Obj = {};
  const reasoning = request.reasoning;
  const rawEffort = reasoning?.effort ?? request.effort;
  const effort = clampEffort(rawEffort);

  if (reasoning !== undefined || effort !== undefined) {
    if (reasoning?.enabled !== undefined && typeof reasoning.enabled !== 'boolean') {
      throw new RequestRejectedError('reasoning.enabled must be boolean');
    }
    if (reasoning?.enabled === false || effort === 'none') {
      if (acceptsThinkingDisable(request.model)) {
        body.thinking = { type: 'disabled' };
        body.context_management = { edits: [] };
      } else {
        // Routes that reject thinking disable fall back to lowest effort instead of native default.
        body.output_config = { effort: 'low' };
      }
    } else {
      if (reasoning?.enabled === true && supportsAdaptiveThinking(request.model)) {
        body.thinking = { type: 'adaptive', display: 'summarized' };
      }
      if (effort) {
        body.output_config = { effort };
      }
    }
  }

  if (request.responseFormat && request.responseFormat.type !== 'text') {
    if (request.responseFormat.type !== 'json_schema') {
      throw new RequestRejectedError('Only json_schema structured output is supported');
    }
    if (!isObj(request.responseFormat.schema)) {
      throw new RequestRejectedError('response_format requires a JSON Schema object');
    }
    const outputConfig = isObj(body.output_config) ? body.output_config : {};
    outputConfig.format = {
      type: 'json_schema',
      schema: nativeFormatSchema(request.responseFormat.schema),
    };
    body.output_config = outputConfig;
  }

  if (request.maxTokens !== undefined) {
    if (!Number.isInteger(request.maxTokens) || request.maxTokens < 1) {
      throw new RequestRejectedError('max_tokens must be a positive integer');
    }
    body.max_tokens = request.maxTokens;
  }

  // Validate sampling parameters, then omit them: subscription models reject temperature/top_p.
  for (const [key, val] of [
    ['temperature', request.temperature],
    ['top_p', request.topP],
  ] as const) {
    if (val !== undefined) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) {
        throw new RequestRejectedError(`${key} must be finite and between zero and one`);
      }
    }
  }

  if (request.stopSequences !== undefined) {
    if (
      !Array.isArray(request.stopSequences) ||
      !request.stopSequences.every((s) => typeof s === 'string' && s.length > 0)
    ) {
      throw new RequestRejectedError('stop_sequences must be a list of nonempty strings');
    }
    body.stop_sequences = [...request.stopSequences];
  }

  const excluded = new Set(options.excludeTools ?? []);
  const manifest: InertToolManifestEntry[] = [];
  const wireTools: Obj[] = [];
  const names = new Map<string, string>();
  const reverseNames = new Map<string, string>();

  for (const tool of request.tools ?? []) {
    if (excluded.has(tool.name)) continue;
    validateAndAddTool(tool, names, reverseNames, manifest, wireTools);
  }
  body.tools = wireTools;

  const encoded = JSON.stringify(body);
  const outputConfig = isObj(body.output_config) ? body.output_config : null;
  const resolvedEffort = typeof outputConfig?.effort === 'string' ? outputConfig.effort : null;
  return { encoded, body, manifest, names, reverseNames, effort: resolvedEffort };
}

function validateAndAddTool(
  tool: ModelToolDefinition,
  names: Map<string, string>,
  reverseNames: Map<string, string>,
  manifest: InertToolManifestEntry[],
  wireTools: Obj[],
): void {
  const name = tool.name;
  if (typeof name !== 'string' || !VALID_TOOL_NAME.test(name) || names.has(name)) {
    throw new RequestRejectedError('Tool names must be unique ASCII identifiers of at most 64 characters');
  }
  if (tool.strict) {
    throw new RequestRejectedError('Strict function schemas are unsupported');
  }
  const nativeName =
    name.length <= 50
      ? name
      : `${name.slice(0, 41)}_${createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 8)}`;
  const existing = reverseNames.get(nativeName);
  if (existing !== undefined) {
    throw new RequestRejectedError(`Tool name collision: '${name}' and '${existing}' map to '${nativeName}'`);
  }
  if (!isObj(tool.inputSchema) || typeof tool.description !== 'string') {
    throw new RequestRejectedError('Tool schema must be an object and description a string');
  }
  names.set(name, nativeName);
  reverseNames.set(nativeName, name);

  const schema = normalizeInputSchema(tool.inputSchema);
  manifest.push({ name: nativeName, description: tool.description, inputSchema: schema });
  wireTools.push({
    name: TOOL_PREFIX + nativeName,
    description: tool.description,
    input_schema: schema,
  });
}

function wireCacheControl(cc: { type: 'ephemeral'; ttl?: '5m' | '1h' } | undefined): Obj | undefined {
  if (!cc) return undefined;
  return cc.ttl ? { type: cc.type, ttl: cc.ttl } : { type: cc.type };
}

/** Converts provider-neutral content into Anthropic wire content blocks. */
export function contentBlocks(content: string | readonly ModelContentBlock[] | null | undefined): Obj[] {
  if (content === null || content === undefined) return [];
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];

  const result: Obj[] = [];
  for (const block of content) {
    if (typeof block !== 'object' || block === null || Array.isArray(block)) {
      throw new RequestRejectedError('Unsupported content block: invalid');
    }
    switch (block.type) {
      case 'text': {
        const out: Obj = { type: 'text', text: block.text };
        const cc = wireCacheControl(block.cacheControl);
        if (cc) out.cache_control = cc;
        result.push(out);
        break;
      }
      case 'image': {
        const out: Obj = {
          type: 'image',
          source: { type: 'base64', media_type: block.mediaType, data: block.data },
        };
        const cc = wireCacheControl(block.cacheControl);
        if (cc) out.cache_control = cc;
        result.push(out);
        break;
      }
      case 'image_url': {
        const url = (block as { url?: unknown }).url;
        if (typeof url !== 'string') {
          throw new RequestRejectedError('Only base64 data image_url inputs are supported');
        }
        const lower = url.slice(0, 8).toLowerCase();
        if (lower.startsWith('http://') || lower.startsWith('https://')) {
          result.push({
            type: 'text',
            text: `[Image not attached: remote URL ${url}. Call vision_analyze with this URL to see it.]`,
          });
          break;
        }
        const sep = url.indexOf(';base64,');
        if (!url.startsWith('data:') || sep === -1) {
          throw new RequestRejectedError('Only base64 data image_url inputs are supported');
        }
        const mediaType = url.slice(5, sep);
        const data = url.slice(sep + ';base64,'.length);
        result.push({
          type: 'image',
          source: { type: 'base64', media_type: mediaType, data },
        });
        break;
      }
      case 'document': {
        const cloned = structuredClone(block) as Obj;
        if ('cacheControl' in cloned) {
          const cc = wireCacheControl(block.cacheControl);
          delete cloned.cacheControl;
          if (cc) cloned.cache_control = cc;
        }
        result.push(cloned);
        break;
      }
      case 'tool_result': {
        const out: Obj = {
          type: 'tool_result',
          tool_use_id: block.toolUseId,
          content: typeof block.content === 'string' ? block.content : contentBlocks(block.content),
        };
        if (block.isError !== undefined) out.is_error = Boolean(block.isError);
        const cc = wireCacheControl(block.cacheControl);
        if (cc) out.cache_control = cc;
        result.push(out);
        break;
      }
      case 'thinking': {
        const out: Obj = { type: 'thinking', thinking: block.thinking };
        if (block.signature !== undefined) out.signature = block.signature;
        result.push(out);
        break;
      }
      case 'redacted_thinking': {
        result.push({ type: 'redacted_thinking', data: block.data });
        break;
      }
      case 'tool_use': {
        const out: Obj = {
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: structuredClone(block.input),
        };
        const cc = wireCacheControl(block.cacheControl);
        if (cc) out.cache_control = cc;
        result.push(out);
        break;
      }
      default:
        throw new RequestRejectedError(
          `Unsupported content block: ${String((block as { type?: unknown }).type)}`,
        );
    }
  }
  return result;
}

/** Computes the visible projection of an assistant message to detect host-side edits. */
export function projectionOf(
  message: Pick<ModelAssistantMessage, 'content' | 'toolCalls'>,
): NativeReplayProjection {
  let text = '';
  if (typeof message.content === 'string') {
    text = message.content;
  } else if (Array.isArray(message.content)) {
    text = message.content
      .filter((b): b is ModelTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
  }
  const toolCalls = (message.toolCalls ?? []).map((tc: ModelToolCall) => ({
    id: tc.id,
    name: tc.name,
    input: structuredClone(tc.input),
  }));
  return { content: text.trim(), toolCalls };
}

export interface WireHistoryFrame {
  type: 'user' | 'assistant';
  shouldQuery?: boolean;
  message: {
    role: 'user' | 'assistant';
    content: Obj[];
    [key: string]: unknown;
  };
}

/**
 * Maps non-Anthropic tool call/result IDs (e.g. containing `:` or `/`) to deterministic valid
 * `[a-zA-Z0-9_-]+` wire IDs without mutating the source history or breaking call/result pairing.
 */
export function normalizeHistoryToolIds(frames: WireHistoryFrame[]): void {
  const references: { block: Obj; field: 'id' | 'tool_use_id'; toolId: string }[] = [];
  for (const frame of frames) {
    const content = frame.message.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isObj(block)) continue;
      const field = block.type === 'tool_use' ? 'id' : block.type === 'tool_result' ? 'tool_use_id' : null;
      if (field === null) continue;
      const toolId = block[field];
      if (typeof toolId !== 'string' || !toolId) {
        throw new RequestRejectedError('Tool call/result IDs must be nonempty strings');
      }
      references.push({ block, field, toolId });
    }
  }

  const originalIds = new Set(references.map((r) => r.toolId));
  const used = new Set<string>();
  const foreign: string[] = [];
  for (const id of originalIds) {
    if (VALID_TOOL_ID.test(id)) used.add(id);
    else foreign.push(id);
  }
  foreign.sort();

  const mapping = new Map<string, string>();
  for (const id of foreign) {
    const base = `toolu_digger_${createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 32)}`;
    let candidate = base;
    let suffix = 0;
    while (used.has(candidate)) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    mapping.set(id, candidate);
    used.add(candidate);
  }

  for (const ref of references) {
    const mapped = mapping.get(ref.toolId);
    if (mapped !== undefined) ref.block[ref.field] = mapped;
  }
}

export interface PreparedHistory {
  system: string;
  frames: WireHistoryFrame[];
}

function normalizeSystemPrompt(system: ModelRequest['system']): string {
  if (system === undefined) return '';
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) {
    return system.map((b) => b.text).join('\n\n');
  }
  throw new RequestRejectedError('System content must be text');
}

function replayCarrierMatches(message: ModelAssistantMessage, carrier: NativeReplayCarrier): boolean {
  if (carrier.type !== CARRIER_TYPE || carrier.version !== 1) {
    throw new RequestRejectedError('Unsupported native assistant carrier version');
  }
  const expected: NativeReplayProjection = {
    content: carrier.projection.content.trim(),
    toolCalls: carrier.projection.toolCalls,
  };
  return deepEqual(projectionOf(message), expected);
}

/**
 * Converts a `ModelRequest`'s system prompt and message history into Claude Code's stream-JSON
 * stdin frames, preserving signed replay carriers when unmodified and rebuilding canonical visible
 * blocks after host edits.
 */
export function prepareHistory(
  systemPrompt: ModelRequest['system'],
  messages: readonly ModelMessage[],
  toolNames?: ReadonlyMap<string, string> | ReadonlySet<string> | null,
): PreparedHistory {
  const system = normalizeSystemPrompt(systemPrompt);
  const frames: WireHistoryFrame[] = [];

  for (const message of messages) {
    const role = message.role;
    if (role === 'assistant') {
      const carrier = message.replayCarrier;
      if (carrier) {
        if (replayCarrierMatches(message, carrier)) {
          for (const rawNative of carrier.messages) {
            const cloned = structuredClone(rawNative) as Obj;
            // Drop local `usage` metadata so post-compaction replays never trip native's local size gate.
            delete cloned.usage;
            frames.push({
              type: 'assistant',
              message: cloned as WireHistoryFrame['message'],
            });
          }
          continue;
        }
      }
      const blocks = contentBlocks(message.content);
      for (const call of message.toolCalls ?? []) {
        let wireName = call.name;
        if (toolNames === undefined || toolNames === null) {
          wireName = TOOL_PREFIX + wireName;
        } else if (toolNames instanceof Map) {
          const alias = toolNames.get(wireName);
          if (alias !== undefined) wireName = TOOL_PREFIX + alias;
        } else if (toolNames.has(wireName)) {
          wireName = TOOL_PREFIX + wireName;
        }
        blocks.push({
          type: 'tool_use',
          id: call.id,
          name: wireName,
          input: structuredClone(call.input),
        });
      }
      frames.push({ type: 'assistant', message: { role: 'assistant', content: blocks } });
    } else if (role === 'tool') {
      const resultBlock: Obj = {
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: typeof message.content === 'string' ? message.content : contentBlocks(message.content),
      };
      if (message.isError !== undefined) resultBlock.is_error = Boolean(message.isError);
      const last = frames[frames.length - 1];
      if (last && last.type === 'user') {
        last.message.content.push(resultBlock);
      } else {
        frames.push({ type: 'user', message: { role: 'user', content: [resultBlock] } });
      }
    } else if (role === 'user') {
      const blocks = contentBlocks(message.content);
      const last = frames[frames.length - 1];
      if (last && last.type === 'user') {
        last.message.content.push(...blocks);
      } else {
        frames.push({ type: 'user', message: { role: 'user', content: blocks } });
      }
    } else {
      throw new RequestRejectedError(`Unsupported message role: ${String(role)}`);
    }
  }

  const tail = frames[frames.length - 1];
  if (tail?.type !== 'user' || tail.message.content.length === 0) {
    throw new RequestRejectedError(
      'History must end in a nonempty user/tool-result message; assistant prefill is unsupported',
    );
  }

  normalizeHistoryToolIds(frames);
  return { system, frames };
}

/**
 * Deterministic UUID v4 derived from the system prompt and opening frame so every round of one
 * conversation passes the same `--session-id` (keeping native's per-session environment path stable).
 */
export function conversationSessionId(system: string, frames: readonly WireHistoryFrame[]): string {
  const first = frames[0]?.message ?? null;
  const bytes = Buffer.from(
    createHash('sha256')
      .update(canonicalJson([system, first]), 'utf8')
      .digest()
      .subarray(0, 16),
  );
  // Set RFC 4122 UUID version 4 and variant bits.
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
