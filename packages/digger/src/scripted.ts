/**
 * Development-only scripted fake `ModelTransport` for Digger when running on a local dev box
 * without a signed-in Claude Code account. Never enabled in production or on a live Whombat.
 */
import type { ModelEvent, ModelMessage, ModelRequest, ModelTransport } from './model/types.js';

export interface ScriptedDevTransportOptions {
  /** Transport name reported in diagnostics. */
  name?: string;
}

const TURN_CONTEXT_BLOCK_RE = /^<turn-context>[\s\S]*<\/turn-context>$/;

/** Extracts the human prompt text from the latest user message, skipping `<turn-context>` blocks. */
function latestUserText(messages: readonly ModelMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== 'user') continue;
    if (typeof msg.content === 'string') {
      const cleaned = msg.content.trim();
      if (cleaned) return cleaned;
      continue;
    }
    const texts: string[] = [];
    for (const block of msg.content) {
      if (block.type !== 'text') continue;
      const trimmed = block.text.trim();
      if (!trimmed || TURN_CONTEXT_BLOCK_RE.test(trimmed)) continue;
      texts.push(trimmed);
    }
    if (texts.length > 0) return texts.join('\n');
  }
  return '';
}

/** Pulls the final line of a Whombat prompt (after any per-turn preface) for a concise echo. */
function extractQuestionSnippet(prompt: string): string {
  const lines = prompt
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const candidate = lines.at(-1) ?? '';
  const stripped = candidate.replace(/^[^:]{1,40}:\s*/, '').trim() || candidate;
  return stripped.length > 140 ? `${stripped.slice(0, 139)}…` : stripped;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function formatScriptedReply(messages: readonly ModelMessage[]): string {
  const userTurns = messages.filter((m) => m.role === 'user').length;
  const raw = latestUserText(messages);
  const snippet = extractQuestionSnippet(raw);
  if (userTurns > 1) {
    return snippet
      ? `Got it from Whombat Engine’s scripted development stand-in — continuing with: “${snippet}”.`
      : 'Got it from Whombat Engine’s scripted development stand-in — continuing in this session.';
  }
  if (snippet) {
    return `Hi from Whombat Engine’s scripted development stand-in. I received your message: “${snippet}”.`;
  }
  return 'Hi from Whombat Engine’s scripted development stand-in. Ready for your next question.';
}

/**
 * Deterministic in-process fake `ModelTransport` used on a development box when Claude Code is
 * not signed in locally. Streams plain-English replies with realistic token accounting and
 * respects AbortSignal cancellation.
 */
export function createScriptedDevTransport(options: ScriptedDevTransportOptions = {}): ModelTransport {
  const name = options.name ?? 'digger-scripted-dev';

  return {
    name,
    async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
      if (request.signal?.aborted) {
        yield {
          type: 'error',
          error: {
            message: 'Request cancelled.',
            code: 'cancelled',
            retryable: false,
          },
        };
        return;
      }

      const reply = formatScriptedReply(request.messages);
      const mid = Math.max(1, Math.floor(reply.length / 2));
      const chunks = reply.length > 1 ? [reply.slice(0, mid), reply.slice(mid)] : [reply];

      for (const chunk of chunks) {
        if (request.signal?.aborted) {
          yield {
            type: 'error',
            error: {
              message: 'Request cancelled.',
              code: 'cancelled',
              retryable: false,
            },
          };
          return;
        }
        yield { type: 'text_delta', text: chunk };
      }

      const sysLen =
        typeof request.system === 'string'
          ? request.system.length
          : Array.isArray(request.system)
            ? request.system.reduce((acc, b) => acc + b.text.length, 0)
            : 0;
      const msgLen = request.messages.reduce(
        (acc, m) =>
          acc + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length),
        0,
      );
      const isWarm = request.messages.length > 1;
      const uncachedInputTokens = estimateTokens(reply) + 32;
      const cacheReadTokens = isWarm ? Math.max(0, estimateTokens('x'.repeat(sysLen + msgLen))) : 0;
      const cacheWriteTokens = isWarm ? 0 : Math.max(0, estimateTokens('x'.repeat(sysLen)));
      const inputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens;
      const outputTokens = estimateTokens(reply);

      yield {
        type: 'message_complete',
        message: { role: 'assistant', content: reply },
        stopReason: 'end_turn',
        usage: {
          inputTokens,
          uncachedInputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
        },
      };
    },
  };
}
