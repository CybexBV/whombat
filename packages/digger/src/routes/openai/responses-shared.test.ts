import { describe, expect, it } from 'vitest';
import type { ModelMessage } from '../../model/types.js';
import { convertResponsesInput } from './responses-shared.js';

const reasoning = (id: string) =>
  JSON.stringify({ type: 'reasoning', id, summary: [], encrypted_content: `enc_${id}` });

describe('replaying an assistant turn on the Responses routes', () => {
  it('keeps what the model said before and after its tool calls in the order it said it', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Check the disk, then the backups' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Plan', signature: reasoning('rs_1') },
          { type: 'text', text: 'Let me look at the disk first.' },
          { type: 'tool_use', id: 'call_1|fc_1', name: 'Bash', input: { command: 'df -h' } },
          { type: 'text', text: 'And the backups.' },
          { type: 'tool_use', id: 'call_2|fc_2', name: 'Bash', input: { command: 'ls /backups' } },
        ],
        toolCalls: [
          { id: 'call_1|fc_1', name: 'Bash', input: { command: 'df -h' } },
          { id: 'call_2|fc_2', name: 'Bash', input: { command: 'ls /backups' } },
        ],
      },
      { role: 'tool', toolCallId: 'call_1|fc_1', content: '40% used' },
      { role: 'tool', toolCallId: 'call_2|fc_2', content: 'nightly.tar' },
    ];

    const input = convertResponsesInput(messages) as unknown as Array<Record<string, unknown>>;
    const shape = input.map((item) =>
      item.type === 'message' && item.role === 'assistant'
        ? `say:${(item.content as Array<{ text: string }>)[0]?.text}`
        : item.type === 'function_call'
          ? `call:${item.call_id}`
          : item.type === 'function_call_output'
            ? `result:${item.call_id}`
            : String(item.type ?? item.role),
    );
    expect(shape).toEqual([
      'user',
      'reasoning',
      'say:Let me look at the disk first.',
      'call:call_1',
      'say:And the backups.',
      'call:call_2',
      'result:call_1',
      'result:call_2',
    ]);
    const ids = input.filter((item) => item.type === 'message').map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('still sends one message for an answer given as plain text with tool calls beside it', () => {
    const input = convertResponsesInput([
      { role: 'user', content: 'Hi' },
      {
        role: 'assistant',
        content: 'Checking.',
        toolCalls: [{ id: 'call_9', name: 'Read', input: { path: 'a' } }],
      },
      { role: 'tool', toolCallId: 'call_9', content: 'A' },
    ]) as unknown as Array<Record<string, unknown>>;
    expect(input.map((item) => item.type ?? item.role)).toEqual([
      'user',
      'message',
      'function_call',
      'function_call_output',
    ]);
  });
});
