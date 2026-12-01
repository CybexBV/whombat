/**
 * Request conversion from Digger's `ModelRequest` to Anthropic Messages API parameters:
 * prompt-cache breakpoints (up to 4), adaptive/budget thinking and effort, tool definitions,
 * and cross-provider message replay normalization.
 *
 * Message, tool-result, and cache-control conversion is adapted from `pi-ai`
 * (`packages/ai/src/api/anthropic-messages.ts`, <https://github.com/earendil-works/pi>,
 * MIT License, Copyright (c) 2026 Earendil Inc.).
 */
import type {
  CacheControlEphemeral,
  ContentBlockParam,
  MessageCreateParamsStreaming,
  MessageParam,
  OutputConfig,
  TextBlockParam,
  ThinkingConfigParam,
  Tool,
  ToolResultBlockParam,
} from '@anthropic-ai/sdk/resources/messages/messages.js';
import { acceptsThinkingDisable, supportsAdaptiveThinking } from '../../claude/catalog.js';
import { clampEffort, nativeFormatSchema, normalizeInputSchema } from '../../claude/request.js';
import type {
  CacheControl,
  ModelCacheBreakpoint,
  ModelContentBlock,
  ModelEffort,
  ModelImageBlock,
  ModelMessage,
  ModelRequest,
  ModelToolDefinition,
  ModelToolResultMessage,
} from '../../model/types.js';
import {
  assistantToolCallsOf,
  normalizeAnthropicToolCallId,
  normalizeConversationMessages,
  normalizeSystemBlocks,
  sanitizeSurrogates,
  splitErrorToolResultImages,
} from '../shared/transforms.js';

export const DEFAULT_ANTHROPIC_MAX_TOKENS = 16_384;
const MAX_ANTHROPIC_CACHE_BREAKPOINTS = 4;

const THINKING_BUDGETS: Readonly<Record<Exclude<ModelEffort, 'none'>, number>> = {
  low: 2048,
  medium: 8192,
  high: 16_384,
  xhigh: 24_576,
  max: 32_768,
};

type AnthropicImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

function toAnthropicCacheControl(cc: CacheControl | undefined): CacheControlEphemeral | undefined {
  if (!cc) return undefined;
  return cc.ttl ? { type: 'ephemeral', ttl: cc.ttl } : { type: 'ephemeral' };
}

function defaultCacheControl(request: ModelRequest): CacheControlEphemeral {
  return request.cache?.ttl ? { type: 'ephemeral', ttl: request.cache.ttl } : { type: 'ephemeral' };
}

function convertImageBlock(image: ModelImageBlock): ContentBlockParam {
  const mediaType = image.mediaType as AnthropicImageMediaType;
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: mediaType,
      data: image.data,
    },
    ...(image.cacheControl ? { cache_control: toAnthropicCacheControl(image.cacheControl) } : {}),
  };
}

function convertToolResultContent(
  content: string | readonly ModelContentBlock[],
): ToolResultBlockParam['content'] {
  if (typeof content === 'string') {
    return sanitizeSurrogates(content);
  }
  const hasNonText = content.some((b) => b.type !== 'text');
  if (!hasNonText) {
    return sanitizeSurrogates(
      content
        .filter((b): b is Extract<ModelContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('\n'),
    );
  }
  const blocks: Array<TextBlockParam | Extract<ContentBlockParam, { type: 'image' }>> = [];
  for (const block of content) {
    if (block.type === 'text') {
      blocks.push({ type: 'text', text: sanitizeSurrogates(block.text) });
    } else if (block.type === 'image') {
      blocks.push(convertImageBlock(block) as Extract<ContentBlockParam, { type: 'image' }>);
    }
  }
  if (!blocks.some((b) => b.type === 'text') && blocks.length > 0) {
    blocks.unshift({ type: 'text', text: '(see attached image)' });
  }
  return blocks;
}

/** A message's converted blocks, and where each of its own blocks went among them (-1: dropped). */
interface ConvertedBlocks {
  blocks: ContentBlockParam[];
  placed: number[];
}

function convertUserBlocks(content: string | readonly ModelContentBlock[]): ConvertedBlocks {
  if (typeof content === 'string') {
    const cleaned = sanitizeSurrogates(content);
    return cleaned.trim().length > 0
      ? { blocks: [{ type: 'text', text: cleaned }], placed: [0] }
      : { blocks: [], placed: [-1] };
  }
  const out: ContentBlockParam[] = [];
  const placed: number[] = [];
  for (const block of content) {
    placed.push(-1);
    if (block.type === 'text') {
      const cleaned = sanitizeSurrogates(block.text);
      if (cleaned.trim().length === 0) continue;
      out.push({
        type: 'text',
        text: cleaned,
        ...(block.cacheControl ? { cache_control: toAnthropicCacheControl(block.cacheControl) } : {}),
      });
    } else if (block.type === 'image') {
      out.push(convertImageBlock(block));
    } else if (block.type === 'document') {
      out.push({
        type: 'document',
        source: block.source,
        ...(block.cacheControl ? { cache_control: toAnthropicCacheControl(block.cacheControl) } : {}),
      } as unknown as ContentBlockParam);
    } else {
      continue;
    }
    placed[placed.length - 1] = out.length - 1;
  }
  return { blocks: out, placed };
}

function convertTools(tools: readonly ModelToolDefinition[]): Tool[] {
  return tools.map((tool) => {
    const schema = normalizeInputSchema(tool.inputSchema);
    return {
      name: tool.name,
      description: sanitizeSurrogates(tool.description),
      input_schema: schema as Tool.InputSchema,
      ...(tool.strict ? { strict: true } : {}),
    };
  });
}

/**
 * The block's signature when Anthropic made it. A reply from the OpenAI routes keeps its whole reasoning item (JSON) in
 * the same place, and Anthropic refuses a thinking block whose signature it didn't make, so that thinking goes as text.
 */
function anthropicSignatureOf(signature: string | undefined): string | undefined {
  const sig = signature?.trim();
  if (!sig || sig.startsWith('{')) return undefined;
  return sig;
}

function appendOrMergeUser(params: MessageParam[], blocks: ContentBlockParam[]): void {
  if (blocks.length === 0) return;
  const prev = params.at(-1);
  if (prev && prev.role === 'user') {
    const prevBlocks: ContentBlockParam[] =
      typeof prev.content === 'string' ? [{ type: 'text', text: prev.content }] : prev.content;
    prev.content = [...prevBlocks, ...blocks];
  } else {
    params.push({ role: 'user', content: blocks });
  }
}

/** Where a message's content ends in the converted list: the block written last by then. */
interface ConvertedEnd {
  message: number;
  block: number;
}

/** Where a message's own blocks went, when it became a message of its own in what is sent. */
interface OwnBlocks {
  message: number;
  /** For each of the message's blocks, its index in that message (-1: dropped). */
  placed: readonly number[];
}

interface ConvertedMessages {
  params: MessageParam[];
  /** One entry per message of the request, so cache marks placed on Digger's list land on the right block. */
  ends: Array<ConvertedEnd | undefined>;
  /** One entry per message of the request that wasn't merged into another, for a mark on one of its blocks. */
  own: Array<OwnBlocks | undefined>;
}

function lastBlockOf(params: readonly MessageParam[]): ConvertedEnd | undefined {
  const message = params.length - 1;
  const last = params[message];
  if (!last) return undefined;
  const length = typeof last.content === 'string' ? 1 : last.content.length;
  return length > 0 ? { message, block: length - 1 } : undefined;
}

/**
 * Matches the tidied history back to the request's own messages. Tidying keeps every message in order and only adds
 * tool results for calls that had none, right before the next user or assistant message, so a message whose role
 * differs from the next unmatched original is one of those additions.
 */
function originalIndexes(original: readonly ModelMessage[], tidied: readonly ModelMessage[]): number[] {
  const out: number[] = [];
  let next = 0;
  for (const msg of tidied) {
    if (next < original.length && original[next]?.role === msg.role) {
      out.push(next);
      next += 1;
    } else {
      out.push(-1);
    }
  }
  return out;
}

function convertMessages(messages: readonly ModelMessage[]): ConvertedMessages {
  const normalized = normalizeConversationMessages(messages, normalizeAnthropicToolCallId);
  const fromOriginal = originalIndexes(messages, normalized);
  const params: MessageParam[] = [];
  const endsByTidied: Array<ConvertedEnd | undefined> = new Array(normalized.length);
  const ownByTidied: Array<OwnBlocks | undefined> = new Array(normalized.length);

  for (let i = 0; i < normalized.length; i++) {
    const msg = normalized[i];
    if (!msg) continue;

    if (msg.role === 'user') {
      const { blocks, placed } = convertUserBlocks(msg.content);
      const before = params.length;
      appendOrMergeUser(params, blocks);
      // Merged into the user message before it, its blocks no longer start where its own indexes say.
      if (params.length > before) ownByTidied[i] = { message: params.length - 1, placed };
      endsByTidied[i] = lastBlockOf(params);
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks: ContentBlockParam[] = [];
      const placed: number[] = [];
      const seenToolIds = new Set<string>();

      if (typeof msg.content === 'string') {
        const cleaned = sanitizeSurrogates(msg.content);
        if (cleaned.trim().length > 0) {
          blocks.push({ type: 'text', text: cleaned });
        }
        placed.push(blocks.length - 1);
      } else if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          const count = blocks.length;
          if (block.type === 'text') {
            const cleaned = sanitizeSurrogates(block.text);
            if (cleaned.trim().length > 0) {
              blocks.push({
                type: 'text',
                text: cleaned,
                ...(block.cacheControl ? { cache_control: toAnthropicCacheControl(block.cacheControl) } : {}),
              });
            }
          } else if (block.type === 'thinking') {
            const sig = anthropicSignatureOf(block.signature);
            if (sig) {
              blocks.push({
                type: 'thinking',
                thinking: sanitizeSurrogates(block.thinking),
                signature: sig,
              });
            } else if (block.thinking.trim().length > 0) {
              // Unsigned thinking (e.g. from an aborted stream or another provider) is rejected by Anthropic.
              blocks.push({ type: 'text', text: sanitizeSurrogates(block.thinking) });
            }
          } else if (block.type === 'redacted_thinking') {
            blocks.push({ type: 'redacted_thinking', data: block.data });
          } else if (block.type === 'tool_use') {
            seenToolIds.add(block.id);
            blocks.push({
              type: 'tool_use',
              id: block.id,
              name: block.name,
              input: block.input ?? {},
              ...(block.cacheControl ? { cache_control: toAnthropicCacheControl(block.cacheControl) } : {}),
            });
          }
          placed.push(blocks.length > count ? blocks.length - 1 : -1);
        }
      }

      for (const tc of assistantToolCallsOf(msg)) {
        if (seenToolIds.has(tc.id)) continue;
        seenToolIds.add(tc.id);
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: tc.input ?? {},
        });
      }

      if (blocks.length > 0) {
        params.push({ role: 'assistant', content: blocks });
        ownByTidied[i] = { message: params.length - 1, placed };
      }
      endsByTidied[i] = lastBlockOf(params);
      continue;
    }

    if (msg.role === 'tool') {
      const toolResults: ContentBlockParam[] = [];
      const errorImages: ContentBlockParam[] = [];
      let j = i;
      while (j < normalized.length && normalized[j]?.role === 'tool') {
        const toolMsg = normalized[j] as ModelToolResultMessage;
        const split = splitErrorToolResultImages(toolMsg);
        const content = split
          ? convertToolResultContent(split.textBlocks)
          : convertToolResultContent(toolMsg.content);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: toolMsg.toolCallId,
          content,
          ...(toolMsg.isError ? { is_error: true } : {}),
        });
        if (split) {
          errorImages.push(
            { type: 'text', text: split.caption },
            ...split.images.map((img) => convertImageBlock(img)),
          );
        }
        j++;
      }
      appendOrMergeUser(params, [...toolResults, ...errorImages]);
      // Each result keeps its own block; the last one also covers the images that follow the results.
      const groupEnd = lastBlockOf(params);
      if (groupEnd) {
        const firstResult = groupEnd.block - (toolResults.length + errorImages.length) + 1;
        for (let k = i; k < j; k++) {
          endsByTidied[k] =
            k === j - 1 ? groupEnd : { message: groupEnd.message, block: firstResult + (k - i) };
        }
      }
      i = j - 1;
    }
  }

  const ends: Array<ConvertedEnd | undefined> = new Array(messages.length);
  const own: Array<OwnBlocks | undefined> = new Array(messages.length);
  let latest: ConvertedEnd | undefined;
  for (let k = 0; k < normalized.length; k++) {
    latest = endsByTidied[k] ?? latest;
    const original = fromOriginal[k];
    if (original !== undefined && original >= 0) {
      ends[original] = latest;
      own[original] = ownByTidied[k];
    }
  }
  return { params, ends, own };
}

/**
 * Where a mark on one block of a request message goes in what is sent: that block, when the message became a message
 * of its own and the block was kept. Otherwise undefined, and the mark goes at the end of the message.
 */
function convertedBlockOf(
  converted: ConvertedMessages,
  messageIndex: number,
  blockIndex: number,
): ConvertedEnd | undefined {
  const own = converted.own[messageIndex];
  const block = own?.placed[blockIndex];
  return own && block !== undefined && block >= 0 ? { message: own.message, block } : undefined;
}

function countCacheControls(
  tools: Tool[] | undefined,
  system: TextBlockParam[] | undefined,
  messages: MessageParam[],
): number {
  let count = 0;
  for (const t of tools ?? []) {
    if (t.cache_control) count++;
  }
  for (const s of system ?? []) {
    if (s.cache_control) count++;
  }
  for (const m of messages) {
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if ('cache_control' in b && b.cache_control) count++;
      }
    }
  }
  return count;
}

function isCacheableBlock(block: ContentBlockParam): boolean {
  return (
    block.type === 'text' ||
    block.type === 'image' ||
    block.type === 'document' ||
    block.type === 'tool_use' ||
    block.type === 'tool_result'
  );
}

function markMessageBlock(msg: MessageParam | undefined, cc: CacheControlEphemeral): boolean {
  if (!msg) return false;
  if (typeof msg.content === 'string') {
    msg.content = [{ type: 'text', text: msg.content, cache_control: cc }];
    return true;
  }
  if (!Array.isArray(msg.content) || msg.content.length === 0) return false;
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const target = msg.content[i];
    if (!target || !isCacheableBlock(target)) continue;
    if ('cache_control' in target && target.cache_control) return false;
    (target as ContentBlockParam & { cache_control?: CacheControlEphemeral }).cache_control = cc;
    return true;
  }
  return false;
}

/** Marks the last cacheable block at or before `end`; false when there is none or it is already marked. */
function markConvertedEnd(
  messages: MessageParam[],
  end: ConvertedEnd | undefined,
  cc: CacheControlEphemeral,
): boolean {
  if (!end) return false;
  const msg = messages[end.message];
  if (!msg || !Array.isArray(msg.content)) return false;
  for (let i = Math.min(end.block, msg.content.length - 1); i >= 0; i--) {
    const target = msg.content[i];
    if (!target || !isCacheableBlock(target)) continue;
    if ('cache_control' in target && target.cache_control) return false;
    (target as ContentBlockParam & { cache_control?: CacheControlEphemeral }).cache_control = cc;
    return true;
  }
  return false;
}

function applyExplicitBreakpoints(
  positions: readonly ModelCacheBreakpoint[],
  fallbackCc: CacheControlEphemeral,
  tools: Tool[] | undefined,
  system: TextBlockParam[] | undefined,
  converted: ConvertedMessages,
): void {
  const messages = converted.params;
  let used = countCacheControls(tools, system, messages);
  for (const bp of positions) {
    if (used >= MAX_ANTHROPIC_CACHE_BREAKPOINTS) break;
    const cc = toAnthropicCacheControl(bp.cacheControl) ?? fallbackCc;
    if (bp.target === 'tools' && tools && tools.length > 0) {
      const last = tools[tools.length - 1];
      if (last && !last.cache_control) {
        last.cache_control = cc;
        used++;
      }
    } else if (bp.target === 'system' && system && system.length > 0) {
      const idx = bp.index ?? system.length - 1;
      const target = system[idx];
      if (target && !target.cache_control) {
        target.cache_control = cc;
        used++;
      }
    } else if (bp.target === 'message') {
      // The plan counts Digger's own messages, which the conversion merges and tidies, and a block of one may be
      // dropped or moved: a mark on a block goes on that block when it still has its place, else where that
      // message's content ends in what is sent.
      const at =
        bp.blockIndex !== undefined ? convertedBlockOf(converted, bp.messageIndex, bp.blockIndex) : undefined;
      if (markConvertedEnd(messages, at ?? converted.ends[bp.messageIndex], cc)) {
        used++;
      }
    }
  }
}

/**
 * Applies up to 4 Anthropic prompt-cache breakpoints: tools, system, and up to two recent turns
 * (skipping message marks on single-shot auxiliary calls).
 */
function applyAutomaticBreakpoints(
  cc: CacheControlEphemeral,
  oneShot: boolean,
  tools: Tool[] | undefined,
  system: TextBlockParam[] | undefined,
  messages: MessageParam[],
): void {
  let used = countCacheControls(tools, system, messages);
  if (used >= MAX_ANTHROPIC_CACHE_BREAKPOINTS) return;

  if (tools && tools.length > 0) {
    const lastTool = tools[tools.length - 1];
    if (lastTool && !lastTool.cache_control) {
      lastTool.cache_control = cc;
      used++;
    }
  }

  if (used < MAX_ANTHROPIC_CACHE_BREAKPOINTS && system && system.length > 0) {
    const lastSys = system[system.length - 1];
    if (lastSys && !lastSys.cache_control) {
      lastSys.cache_control = cc;
      used++;
    }
  }

  if (oneShot || messages.length === 0) return;

  // Mark up to the last two cacheable messages (preferring user/tool-result boundaries, like Hermes).
  let messageMarks = 0;
  for (
    let i = messages.length - 1;
    i >= 0 && used < MAX_ANTHROPIC_CACHE_BREAKPOINTS && messageMarks < 2;
    i--
  ) {
    const msg = messages[i];
    if (!msg) continue;
    // Mark user messages first; if we only have one user message and an earlier assistant turn, allow that too.
    if (msg.role === 'user' || (messageMarks === 1 && i === messages.length - 2)) {
      if (markMessageBlock(msg, cc)) {
        used++;
        messageMarks++;
      }
    }
  }
}

export interface BuildAnthropicParamsOptions {
  /** Override default `max_tokens` when `request.maxTokens` is omitted. */
  defaultMaxTokens?: number;
  /** Optional explicit thinking budget for budget-mode models. */
  thinkingBudgetTokens?: number;
  /** Disable automatic prompt-cache breakpoints (explicit block/position marks still apply). */
  disablePromptCaching?: boolean;
}

/** Builds a streaming Anthropic Messages API request body from Digger's `ModelRequest`. */
export function buildAnthropicParams(
  request: ModelRequest,
  options: BuildAnthropicParamsOptions = {},
): MessageCreateParamsStreaming {
  if (typeof request.model !== 'string' || !request.model.trim()) {
    throw new Error('Anthropic request requires a non-empty model id.');
  }

  const systemBlocks: TextBlockParam[] = normalizeSystemBlocks(request.system).map((b) => ({
    type: 'text',
    text: b.text,
    ...(b.cacheControl ? { cache_control: toAnthropicCacheControl(b.cacheControl) } : {}),
  }));
  const tools = request.tools && request.tools.length > 0 ? convertTools(request.tools) : undefined;
  const converted = convertMessages(request.messages);
  const messages = converted.params;

  const cc = defaultCacheControl(request);
  if (request.cache?.positions && request.cache.positions.length > 0) {
    applyExplicitBreakpoints(
      request.cache.positions,
      cc,
      tools,
      systemBlocks.length > 0 ? systemBlocks : undefined,
      converted,
    );
  } else if (!options.disablePromptCaching) {
    applyAutomaticBreakpoints(
      cc,
      Boolean(request.cache?.oneShot),
      tools,
      systemBlocks.length > 0 ? systemBlocks : undefined,
      messages,
    );
  }

  const maxTokens = request.maxTokens ?? options.defaultMaxTokens ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
  const rawEffort = request.reasoning?.effort ?? request.effort;
  const effort = clampEffort(rawEffort);

  let thinking: ThinkingConfigParam | undefined;
  let outputConfig: OutputConfig | undefined;

  if (request.reasoning !== undefined || effort !== undefined) {
    if (request.reasoning?.enabled === false || effort === 'none') {
      if (acceptsThinkingDisable(request.model)) {
        thinking = { type: 'disabled' };
      } else {
        outputConfig = { effort: 'low' };
      }
    } else if (options.thinkingBudgetTokens !== undefined) {
      const budget = Math.max(1024, Math.min(options.thinkingBudgetTokens, Math.max(1024, maxTokens - 1024)));
      thinking = { type: 'enabled', budget_tokens: budget, display: 'summarized' };
    } else if (supportsAdaptiveThinking(request.model)) {
      if (request.reasoning?.enabled === true || effort !== undefined) {
        thinking = { type: 'adaptive', display: 'summarized' };
      }
      if (effort) {
        outputConfig = { effort };
      }
    } else if (request.reasoning?.enabled === true || effort !== undefined) {
      const level = effort ?? 'medium';
      const targetBudget = THINKING_BUDGETS[level];
      const clampedBudget = Math.max(1024, Math.min(targetBudget, Math.max(1024, maxTokens - 1024)));
      thinking = { type: 'enabled', budget_tokens: clampedBudget, display: 'summarized' };
    }
  }

  if (request.responseFormat && request.responseFormat.type === 'json_schema') {
    outputConfig = {
      ...outputConfig,
      format: {
        type: 'json_schema',
        schema: nativeFormatSchema(request.responseFormat.schema) as Record<string, unknown>,
      },
    };
  }

  const thinkingActive = thinking?.type === 'adaptive' || thinking?.type === 'enabled';

  const params: MessageCreateParamsStreaming = {
    model: request.model.trim(),
    max_tokens: maxTokens,
    messages,
    stream: true,
    ...(systemBlocks.length > 0 ? { system: systemBlocks } : {}),
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(thinking ? { thinking } : {}),
    ...(outputConfig ? { output_config: outputConfig } : {}),
    ...(!thinkingActive && request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(!thinkingActive && request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.stopSequences && request.stopSequences.length > 0
      ? { stop_sequences: [...request.stopSequences] }
      : {}),
  };

  return params;
}
