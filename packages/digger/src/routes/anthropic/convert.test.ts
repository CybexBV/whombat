import { describe, expect, it } from 'vitest';
import { planModelRequestCache } from '../../context/cache.js';
import type { ModelMessage } from '../../model/types.js';
import { buildAnthropicParams } from './convert.js';

type Block = { type: string; cache_control?: unknown; tool_use_id?: string; text?: string };

function markedBlocks(messages: ReadonlyArray<{ content: unknown }>): Block[] {
  return messages.flatMap((m) =>
    Array.isArray(m.content) ? (m.content as Block[]).filter((b) => Boolean(b.cache_control)) : [],
  );
}

describe('prompt-cache marks on merged history', () => {
  it('marks the last tool results after a parallel tool round, where the converter merged them', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Look at three files' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          { id: 'toolu_a', name: 'Read', input: { path: 'a' } },
          { id: 'toolu_b', name: 'Read', input: { path: 'b' } },
          { id: 'toolu_c', name: 'Read', input: { path: 'c' } },
        ],
      },
      { role: 'tool', toolCallId: 'toolu_a', content: 'A' },
      { role: 'tool', toolCallId: 'toolu_b', content: 'B' },
      { role: 'tool', toolCallId: 'toolu_c', content: 'C' },
    ];
    const planned = planModelRequestCache({ system: 'You are Dusty.', messages });
    const params = buildAnthropicParams({
      model: 'claude-opus-5-5',
      system: 'You are Dusty.',
      messages: planned.messages,
      cache: planned.cache,
    });

    expect(params.messages).toHaveLength(3);
    const marks = markedBlocks(params.messages);
    expect(marks.map((b) => b.tool_use_id)).toEqual(['toolu_b', 'toolu_c']);
  });

  it('follows a message past a missing tool result the converter filled in', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Check two things' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          { id: 'toolu_a', name: 'Read', input: { path: 'a' } },
          { id: 'toolu_b', name: 'Read', input: { path: 'b' } },
        ],
      },
      { role: 'tool', toolCallId: 'toolu_a', content: 'A' },
      { role: 'user', content: 'And now the next step' },
      { role: 'assistant', content: 'Done' },
      { role: 'user', content: 'Thanks' },
    ];
    const params = buildAnthropicParams({
      model: 'claude-opus-5-5',
      messages,
      cache: {
        positions: [
          { target: 'message', messageIndex: 2 },
          { target: 'message', messageIndex: 3 },
        ],
      },
    });

    const marks = markedBlocks(params.messages);
    expect(marks).toHaveLength(2);
    expect(marks[0]?.tool_use_id).toBe('toolu_a');
    expect(marks[1]?.text).toBe('And now the next step');
  });

  it('marks the block a breakpoint names when its message stands on its own', () => {
    const messages: ModelMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '   ' },
          { type: 'text', text: 'The stable part' },
          { type: 'text', text: 'Today’s note' },
        ],
      },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'First half' },
          { type: 'text', text: 'Second half' },
        ],
      },
      { role: 'user', content: 'Next' },
    ];
    const params = buildAnthropicParams({
      model: 'claude-opus-5-5',
      messages,
      cache: {
        positions: [
          // The blank first block is dropped, so the named block moved up one; the mark follows it.
          { target: 'message', messageIndex: 0, blockIndex: 1 },
          { target: 'message', messageIndex: 1, blockIndex: 0 },
        ],
      },
    });
    expect(markedBlocks(params.messages).map((b) => b.text)).toEqual(['The stable part', 'First half']);
  });

  it('marks the end of a merged message, or of a message whose named block was dropped', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Before' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Merged first' },
          { type: 'text', text: 'Merged last' },
        ],
      },
      { role: 'assistant', content: 'Reply' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Kept' },
          { type: 'text', text: '  ' },
        ],
      },
    ];
    const params = buildAnthropicParams({
      model: 'claude-opus-5-5',
      messages,
      cache: {
        positions: [
          { target: 'message', messageIndex: 1, blockIndex: 0 },
          { target: 'message', messageIndex: 3, blockIndex: 1 },
        ],
      },
    });
    expect(markedBlocks(params.messages).map((b) => b.text)).toEqual(['Merged last', 'Kept']);
  });

  it('marks the latest block before a message that converted to nothing', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there' },
      { role: 'assistant', content: '   ' },
    ];
    const params = buildAnthropicParams({
      model: 'claude-opus-5-5',
      messages,
      cache: { positions: [{ target: 'message', messageIndex: 2 }] },
    });

    const marks = markedBlocks(params.messages);
    expect(marks.map((b) => b.text)).toEqual(['Hi there']);
  });
});

describe('thinking from another provider in the history', () => {
  it('is sent as plain text, not as a signed thinking block Anthropic would refuse', () => {
    const openAiReasoning = JSON.stringify({
      type: 'reasoning',
      id: 'rs_1',
      summary: [{ type: 'summary_text', text: 'Checking the disk' }],
      encrypted_content: 'enc_made_up',
    });
    const params = buildAnthropicParams({
      model: 'claude-opus-5-5',
      messages: [
        { role: 'user', content: 'How full is the disk?' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Checking the disk', signature: openAiReasoning },
            { type: 'text', text: 'It is 40% full.' },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Own thought', signature: 'EqQBCkgIARABGAIiQmFkZQ==' },
            { type: 'text', text: 'Anything else?' },
          ],
        },
        { role: 'user', content: 'And now?' },
      ],
    });

    const blocks = params.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
    const thinking = blocks.filter((b) => b.type === 'thinking') as Array<{ signature: string }>;
    expect(thinking.map((b) => b.signature)).toEqual(['EqQBCkgIARABGAIiQmFkZQ==']);
    const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).toContain('Checking the disk');
  });
});
