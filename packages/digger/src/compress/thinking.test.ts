import { describe, expect, it } from 'vitest';
import { prepareHistory } from '../claude/request.js';
import { FakeModelTransport, fakeTextReply } from '../model/fake.js';
import type { ModelMessage, NativeReplayCarrier } from '../model/types.js';
import { compactIfNeeded, fitOutcomeToolOutput } from './compact.js';
import { stripClaudeThinking } from './thinking.js';

const OPENAI_REASONING = JSON.stringify({ type: 'reasoning', id: 'rs_1', encrypted_content: 'sealed' });

function carrier(text: string, extra: Record<string, unknown>[] = []): NativeReplayCarrier {
  return {
    type: 'digger.claude_native_assistant',
    version: 1,
    projection: { content: text, toolCalls: [{ id: 'tc_1', name: 'Read', input: { file_path: 'a.ts' } }] },
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'plan the read', signature: 'sig-claude' },
          { type: 'text', text },
          { type: 'tool_use', id: 'tc_1', name: 'mcp__digger__Read', input: { file_path: 'a.ts' } },
        ],
      },
      ...extra,
    ],
  };
}

describe('stripClaudeThinking', () => {
  it('keeps text, tool calls and OpenAI reasoning and drops Claude thinking, carrier included', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Read a.ts.' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'plan the read', signature: 'sig-claude' },
          { type: 'redacted_thinking', data: 'opaque' },
          { type: 'thinking', thinking: 'openai summary', signature: OPENAI_REASONING },
          { type: 'text', text: 'Reading it.' },
        ],
        toolCalls: [{ id: 'tc_1', name: 'Read', input: { file_path: 'a.ts' } }],
        replayCarrier: carrier('Reading it.', [
          { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'only-thinking' }] },
        ]),
      },
      { role: 'tool', toolCallId: 'tc_1', content: 'file body' },
    ];

    const stripped = stripClaudeThinking(messages);
    const assistant = stripped[1];
    if (assistant?.role !== 'assistant') throw new Error('expected the assistant turn');
    expect((assistant.content as readonly { type: string }[]).map((b) => b.type)).toEqual([
      'thinking',
      'text',
    ]);
    expect(assistant.toolCalls?.[0]?.id).toBe('tc_1');
    // The native message that only thought is gone; the other keeps its text and tool call.
    expect(assistant.replayCarrier?.messages).toHaveLength(1);
    const native = assistant.replayCarrier?.messages[0]?.content as { type: string }[];
    expect(native.map((b) => b.type)).toEqual(['text', 'tool_use']);
    expect(stripped[0]).toBe(messages[0]);
    expect(stripped[2]).toBe(messages[2]);

    // The stripped carrier still matches its turn, so Claude Code gets the native blocks without thinking.
    const prepared = prepareHistory('system', stripped, new Set(['Read']));
    const frame = prepared.frames.find((f) => f.type === 'assistant');
    expect(JSON.stringify(frame)).not.toContain('thinking');
    expect(JSON.stringify(frame)).toContain('mcp__digger__Read');
  });

  it('drops an assistant turn that only thought and returns the same array when there is nothing to strip', () => {
    const thoughtOnly: ModelMessage[] = [
      { role: 'user', content: 'Hi.' },
      {
        role: 'assistant',
        content: null,
        replayCarrier: {
          type: 'digger.claude_native_assistant',
          version: 1,
          projection: { content: '', toolCalls: [] },
          messages: [
            { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 'sig' }] },
          ],
        },
      },
      { role: 'user', content: 'Go on.' },
    ];
    expect(stripClaudeThinking(thoughtOnly).map((m) => m.role)).toEqual(['user', 'user']);

    const plain: ModelMessage[] = [
      { role: 'user', content: 'Hi.' },
      { role: 'assistant', content: 'Hello.' },
    ];
    expect(stripClaudeThinking(plain)).toBe(plain);
  });

  it('leaves no Claude thinking in what a compaction keeps, or after a tool output is cut', async () => {
    const turn = (n: number): ModelMessage[] => [
      { role: 'user', content: `Question ${n}: ${'x'.repeat(1_000)}` },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: `thought ${n}`, signature: `sig-${n}` },
          { type: 'text', text: `Answer ${n}.` },
        ],
      },
    ];
    const messages: ModelMessage[] = [...turn(1), ...turn(2), ...turn(3), ...turn(4), ...turn(5)];
    messages.push({ role: 'user', content: 'And now?' });

    const outcome = await compactIfNeeded({
      transport: new FakeModelTransport([fakeTextReply('## Goal\nAnswer questions.')]),
      model: 'sonnet',
      contextWindow: 1_400,
      reserveTokens: 300,
      keepRecentTokens: 400,
      messages,
    });
    expect(outcome.compacted).toBe(true);
    expect(outcome.stats.keptMessages).toBeGreaterThan(0);
    expect(JSON.stringify(outcome.messages)).not.toContain('"thinking"');
    expect(JSON.stringify(outcome.messages)).toContain('Answer 5.');

    // A cut without a summary changes the history too, so the thinking after it goes as well.
    const uncompacted = {
      ...outcome,
      compacted: false,
      messages: [
        ...turn(1),
        { role: 'assistant', content: null, toolCalls: [{ id: 'big', name: 'Read', input: {} }] },
        { role: 'tool', toolCallId: 'big', content: 'y'.repeat(60_000) },
        ...turn(2),
        { role: 'user', content: 'Next.' },
      ] as ModelMessage[],
    };
    const fitted = fitOutcomeToolOutput(uncompacted, { targetTokens: 4_000 });
    expect(fitted.stats.trimmedToolOutputs).toBe(1);
    expect(JSON.stringify(fitted.messages)).not.toContain('"thinking"');
    expect(JSON.stringify(fitted.messages)).toContain('Answer 2.');
  });
});
