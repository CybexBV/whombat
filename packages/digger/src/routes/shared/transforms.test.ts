import { describe, expect, it } from 'vitest';
import type { ModelMessage, ModelToolResultMessage } from '../../model/types.js';
import { parseSseFrames, parseSseJsonEvents } from './sse.js';
import {
  normalizeAnthropicToolCallId,
  normalizeCompletionsToolCallId,
  normalizeConversationMessages,
  parseToolArguments,
  sanitizeSurrogates,
  splitErrorToolResultImages,
  splitResponsesToolCallId,
} from './transforms.js';

function streamResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

describe('shared route transforms', () => {
  it('strips unpaired UTF-16 surrogates while preserving valid emoji pairs', () => {
    const validEmoji = 'hello 🚀 world';
    expect(sanitizeSurrogates(validEmoji)).toBe(validEmoji);

    const brokenHigh = `a${String.fromCharCode(0xd83d)}b`;
    const brokenLow = `c${String.fromCharCode(0xdc00)}d`;
    expect(sanitizeSurrogates(brokenHigh)).toBe('ab');
    expect(sanitizeSurrogates(brokenLow)).toBe('cd');
  });

  it('normalizes tool call IDs across Anthropic, Chat Completions, and Responses formats', () => {
    const longResponsesId = `call_abc.123|fc_${'x'.repeat(120)}`;
    const anthropicId = normalizeAnthropicToolCallId(longResponsesId);
    expect(anthropicId).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(anthropicId.length).toBe(64);

    const completionsId = normalizeCompletionsToolCallId(longResponsesId);
    expect(completionsId).toBe('call_abc_123');
    expect(completionsId.length).toBeLessThanOrEqual(40);

    expect(splitResponsesToolCallId('call_1|fc_item_2')).toEqual({
      callId: 'call_1',
      itemId: 'fc_item_2',
    });
    expect(splitResponsesToolCallId('call_1|non_fc_item')).toEqual({
      callId: 'call_1',
    });
  });

  it('remaps tool call IDs consistently and inserts synthetic results for orphaned calls', () => {
    const history: ModelMessage[] = [
      { role: 'user', content: 'run two tools' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          { id: 'call.1|fc_a', name: 'read_file', input: { path: 'a.txt' } },
          { id: 'call.2|fc_b', name: 'read_file', input: { path: 'b.txt' } },
        ],
      },
      { role: 'tool', toolCallId: 'call.1|fc_a', content: 'contents of a' },
      // Missing result for call.2|fc_b before the next user message.
      { role: 'user', content: 'continue' },
    ];

    const normalized = normalizeConversationMessages(history, normalizeCompletionsToolCallId);
    expect(normalized).toHaveLength(5);
    expect(normalized[1]).toMatchObject({
      role: 'assistant',
      toolCalls: [
        { id: 'call_1', name: 'read_file' },
        { id: 'call_2', name: 'read_file' },
      ],
    });
    expect(normalized[2]).toMatchObject({ role: 'tool', toolCallId: 'call_1', content: 'contents of a' });
    expect(normalized[3]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_2',
      isError: true,
    });
    expect(normalized[4]).toMatchObject({ role: 'user', content: 'continue' });
  });

  it('splits images out of error tool results for Anthropic compatibility', () => {
    const errResult: ModelToolResultMessage = {
      role: 'tool',
      toolCallId: 'toolu_1',
      isError: true,
      content: [
        { type: 'text', text: 'Screenshot failed' },
        { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
      ],
    };

    const split = splitErrorToolResultImages(errResult);
    expect(split).toBeDefined();
    expect(split?.images).toHaveLength(1);
    expect(split?.textBlocks.map((b) => b.text)).toEqual([
      'Screenshot failed',
      '(image attached after the tool results)',
    ]);
    expect(split?.caption).toContain('toolu_1');

    // Non-error tool results are untouched.
    expect(splitErrorToolResultImages({ ...errResult, isError: false })).toBeUndefined();
  });

  it('parses valid, empty, and truncated tool call JSON safely', () => {
    expect(parseToolArguments('{"path":"README.md"}')).toEqual({ input: { path: 'README.md' } });
    expect(parseToolArguments('   ')).toEqual({ input: {} });
    expect(parseToolArguments('{"path":')).toEqual({
      input: {},
      rawArguments: '{"path":',
      unparsed: true,
    });
    expect(parseToolArguments('[1,2,3]')).toEqual({
      input: {},
      rawArguments: '[1,2,3]',
      unparsed: true,
    });
  });

  it('parses SSE frames across chunk boundaries, CRLF endings, comments, and [DONE]', async () => {
    const response = streamResponse([
      ': keep-alive\r\n\r\n',
      'event: delta\r\ndata: {"type":"a",',
      '"value":1}\r\n\r\n',
      'data: [DONE]\n\n',
      'data: {"type":"b","value":2}',
    ]);

    const frames: Array<{ event?: string; data: string }> = [];
    for await (const frame of parseSseFrames(response)) {
      frames.push(frame);
    }
    expect(frames).toEqual([
      { event: 'delta', data: '{"type":"a","value":1}' },
      { data: '{"type":"b","value":2}' },
    ]);

    const jsonEvents: Record<string, unknown>[] = [];
    for await (const ev of parseSseJsonEvents(
      streamResponse(['event: custom_ev\ndata: {"n":42}\n\n', 'data: [DONE]\n\n']),
    )) {
      jsonEvents.push(ev);
    }
    expect(jsonEvents).toEqual([{ n: 42, type: 'custom_ev' }]);
  });
});
