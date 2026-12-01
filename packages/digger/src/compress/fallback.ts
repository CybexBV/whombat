/**
 * The summary written without the model, for when the model can't summarise.
 *
 * When every summary attempt fails, carrying on with the full history usually means the next request no longer
 * fits and the turn fails. Hermes instead writes a plain summary from what can be read off the messages: the
 * person's last request, the opening and closing stretch of the summarised part, errors seen, and the previous
 * summary. The caller adds the sections from `extras.ts` (the person's own words, exact ids, skills to load
 * again, the `session_search` pointer) and the file lists, exactly as for a model-written summary.
 */
import type { ModelContentBlock, ModelMessage } from '../model/types.js';
import { hasToolResultBlocks } from './cut.js';
import { collectUserWords, isSyntheticUserText, stripSummaryExtras, stripTurnContext } from './extras.js';
import { HISTORICAL_TASK_HEADING, redactSummarySecrets, stripFileOperationsTags } from './prompt.js';
import { elideMiddle } from './sample.js';

/** Messages shown from the start of the summarised part. */
export const FALLBACK_HEAD_MESSAGES = 4;
/** Messages shown from the end of the summarised part. */
export const FALLBACK_TAIL_MESSAGES = 8;
/** Longest one-line rendering of a single message. */
export const FALLBACK_MESSAGE_MAX_CHARS = 500;
/** Longest part of the previous summary carried over. */
export const FALLBACK_PREVIOUS_SUMMARY_MAX_CHARS = 3_000;

// "Error" and "Exception" also end names such as TypeError or IOException.
const ERROR_WORDS =
  /(?:error|exception)\b|\b(?:failed|failure|traceback|timed? ?out|fatal|denied|refused)\b/i;

function blocksText(content: string | readonly ModelContentBlock[] | null | undefined): string {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === 'text' && block.text) parts.push(block.text);
    else if (block.type === 'tool_result') parts.push(blocksText(block.content));
    else if (block.type === 'image' || block.type === 'image_url') parts.push('[image]');
    else if (block.type === 'document') parts.push('[document]');
  }
  return parts.join(' ');
}

function oneLine(text: string, maxChars = FALLBACK_MESSAGE_MAX_CHARS): string {
  return elideMiddle(redactSummarySecrets(text).replace(/\s+/g, ' ').trim(), maxChars);
}

function toolNameById(messages: readonly ModelMessage[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) names.set(call.id, call.name);
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block.type === 'tool_use') names.set(block.id, block.name);
      }
    }
  }
  return names;
}

function renderMessage(message: ModelMessage, toolNames: Map<string, string>): string | null {
  if (message.role === 'user') {
    if (hasToolResultBlocks(message)) {
      const text = oneLine(blocksText(message.content));
      return text ? `TOOL RESULT: ${text}` : null;
    }
    const words = stripTurnContext(blocksText(message.content));
    const text = oneLine(words);
    if (!text) return null;
    // The engine's own notes are stored as user rows; naming them the person's words would turn them into requests.
    return isSyntheticUserText(words) ? `ENGINE NOTE: ${text}` : `USER: ${text}`;
  }
  if (message.role === 'assistant') {
    const calls = (message.toolCalls ?? []).map((c) => c.name);
    const text = oneLine(blocksText(message.content));
    const prefix = calls.length > 0 ? `called ${[...new Set(calls)].slice(0, 6).join(', ')}` : '';
    const body = [prefix, text].filter(Boolean).join('; ');
    return body ? `ASSISTANT: ${body}` : null;
  }
  const text = oneLine(blocksText(message.content));
  if (!text) return null;
  const tool = toolNames.get(message.toolCallId) ?? 'tool';
  return `${message.isError ? 'TOOL ERROR' : 'TOOL RESULT'} (${tool}): ${text}`;
}

function bullets(items: readonly string[]): string {
  return items.length > 0 ? items.map((item) => `- ${item}`).join('\n') : 'None.';
}

export interface FallbackSummaryParams {
  /** Messages being summarised. */
  messages: readonly ModelMessage[];
  /** The previous summary's body, when this compaction updates one. */
  previousSummary?: string;
  /** Why the model's summary failed, in a few words. */
  reason?: string;
}

/** Builds a summary body from the messages alone, in the same structure as a model-written one. */
export function buildFallbackSummary(params: FallbackSummaryParams): string {
  const toolNames = toolNameById(params.messages);
  const rendered = params.messages
    .map((m) => renderMessage(m, toolNames))
    .filter((line): line is string => line !== null);
  const head = rendered.slice(0, FALLBACK_HEAD_MESSAGES);
  const tail = rendered.slice(Math.max(head.length, rendered.length - FALLBACK_TAIL_MESSAGES));
  const skipped = rendered.length - head.length - tail.length;

  const lastAsk = collectUserWords(params.messages)[0];
  const errors = [
    ...new Set(
      params.messages
        .filter((m) => m.role === 'tool' || (m.role === 'user' && hasToolResultBlocks(m)))
        .map((m) => oneLine(blocksText(m.content), 300))
        .filter((text) => ERROR_WORDS.test(text)),
    ),
  ].slice(-5);

  const sections: string[] = [
    `${HISTORICAL_TASK_HEADING}\n${lastAsk ? `The person's last request in this part: “${oneLine(lastAsk, 700)}”` : 'None recoverable.'}`,
    '## Goal\nThe model could not summarise this part, so this summary was put together without it. ' +
      'Continue from the recent messages after it, and check current files and state for exact details.',
  ];

  const previous = params.previousSummary
    ? stripSummaryExtras(stripFileOperationsTags(params.previousSummary)).trim()
    : '';
  if (previous) {
    sections.push(
      `## Previous Summary\n${elideMiddle(redactSummarySecrets(previous), FALLBACK_PREVIOUS_SUMMARY_MAX_CHARS)}`,
    );
  }

  sections.push(`## Start of the Summarised Part\n${bullets(head)}`);
  if (tail.length > 0) {
    const gap = skipped > 0 ? `(${skipped} message(s) in between are left out.)\n` : '';
    sections.push(`## End of the Summarised Part\n${gap}${bullets(tail)}`);
  }
  sections.push(`## Blocked\n${bullets(errors)}`);
  sections.push(
    '## Critical Context\n' +
      `Written without the model${params.reason ? ` after it failed (${oneLine(params.reason, 200)})` : ''}; ` +
      `it covers ${params.messages.length} message(s) and may miss details.`,
  );
  return sections.join('\n\n');
}
