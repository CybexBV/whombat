import { describe, expect, it } from 'vitest';
import type { ModelMessage } from '../model/types.js';
import { findCutPoint, findValidCutPoints } from './cut.js';
import { formatCompactionSummaryMessage, isCompactionSummaryMessage } from './prompt.js';
import { estimateMessageTokens } from './tokens.js';

function pad(label: string, chars: number): string {
  return `${label}: ${'x'.repeat(Math.max(0, chars))}`;
}

/** Asserts that no tool call in `older` has a matching tool result in `kept` and no orphan results start `kept`. */
function assertNoSplitToolPairs(older: readonly ModelMessage[], kept: readonly ModelMessage[]): void {
  const olderCallIds = new Set<string>();
  for (const m of older) {
    if (m.role !== 'assistant') continue;
    for (const tc of m.toolCalls ?? []) olderCallIds.add(tc.id);
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type === 'tool_use') olderCallIds.add(b.id);
      }
    }
  }

  for (const m of kept) {
    if (m.role === 'tool') {
      expect(olderCallIds.has(m.toolCallId)).toBe(false);
    }
    if (m.role === 'user' && Array.isArray(m.content)) {
      for (const b of m.content) {
        if (b.type === 'tool_result') {
          expect(olderCallIds.has(b.toolUseId)).toBe(false);
        }
      }
    }
  }

  // Kept suffix must never begin with a tool result message.
  const firstKept = kept[0];
  if (firstKept) {
    expect(firstKept.role).not.toBe('tool');
    if (firstKept.role === 'user' && Array.isArray(firstKept.content)) {
      expect(firstKept.content.some((b) => b.type === 'tool_result')).toBe(false);
    }
  }
}

describe('findValidCutPoints and findCutPoint', () => {
  it('pairs a call id used again in a later reply with its own result, so the chat can still be cut', () => {
    // Some model servers number calls per reply, so `call_0` comes back.
    const call = (id: string): ModelMessage => ({
      role: 'assistant',
      content: null,
      toolCalls: [{ id, name: 'Read', input: { file_path: 'a.ts' } }],
    });
    const messages: ModelMessage[] = [
      { role: 'user', content: 'u0' },
      call('call_0'),
      { role: 'tool', toolCallId: 'call_0', content: 'r0' },
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u2' },
      call('call_0'),
      { role: 'tool', toolCallId: 'call_0', content: 'r1' },
      { role: 'assistant', content: 'a2' },
    ];
    expect(findValidCutPoints(messages)).toEqual([0, 1, 3, 4, 5, 6, 8]);
  });

  it('never cuts at a tool result message across single and parallel tool batches', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: pad('u0', 400) },
      {
        role: 'assistant',
        content: 'Calling two tools.',
        toolCalls: [
          { id: 'c1', name: 'Read', input: { file_path: 'a.ts' } },
          { id: 'c2', name: 'Read', input: { file_path: 'b.ts' } },
        ],
      },
      { role: 'tool', toolCallId: 'c1', content: pad('r1', 800) },
      { role: 'tool', toolCallId: 'c2', content: pad('r2', 800) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'c3', name: 'Grep', input: { pattern: 'foo' } }],
      },
      { role: 'tool', toolCallId: 'c3', content: pad('r3', 800) },
      { role: 'user', content: pad('u1', 400) },
      { role: 'assistant', content: pad('a2', 400) },
    ];

    // Valid cut points: 0 (u0), 1 (asst c1+c2), 4 (asst c3), 6 (u1), 7 (a2). Never 2, 3, or 5.
    expect(findValidCutPoints(messages)).toEqual([0, 1, 4, 6, 7]);

    // Sweep every possible keepRecentTokens budget from 0 up to total tokens and verify the invariant.
    for (let budget = 0; budget <= 1500; budget += 50) {
      const plan = findCutPoint(messages, { keepRecentTokens: budget });
      assertNoSplitToolPairs(plan.olderMessages, plan.keptMessages);
      expect([...plan.protectedPrefix, ...plan.olderMessages, ...plan.keptMessages]).toEqual(messages);
    }
  });

  it('never splits a tool pair even when a trailing tool result alone exceeds keepRecentTokens', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: pad('u0', 400) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'old_call', name: 'Read', input: { file_path: 'old.ts' } }],
      },
      { role: 'tool', toolCallId: 'old_call', content: pad('old_res', 400) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'huge_call', name: 'Read', input: { file_path: 'huge.log' } }],
      },
      { role: 'tool', toolCallId: 'huge_call', content: pad('huge_res', 20_000) },
    ];

    // keepRecentTokens (500) is far smaller than the final tool result (~5000 tokens).
    // Cut must back up onto index 3 (assistant huge_call) so huge_call and huge_res stay paired.
    const plan = findCutPoint(messages, { keepRecentTokens: 500 });
    expect(plan.cutIndex).toBe(3);
    expect(plan.isSplitTurn).toBe(true);
    expect(plan.turnStartIndex).toBe(0);
    expect(plan.olderMessages).toEqual(messages.slice(0, 3));
    expect(plan.keptMessages).toEqual(messages.slice(3));
    assertNoSplitToolPairs(plan.olderMessages, plan.keptMessages);
  });

  it('never splits Anthropic-style user messages containing tool_result blocks or interleaved steer messages', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'start' },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'x.ts' } }],
      },
      // Interleaved steer message arriving before the tool result for tu_1:
      { role: 'user', content: 'Wait, check y.ts too' },
      {
        role: 'user',
        content: [{ type: 'tool_result', toolUseId: 'tu_1', content: pad('out', 1200) }],
      },
      { role: 'assistant', content: 'Done with x.ts' },
      { role: 'user', content: 'Now summarize' },
    ];

    // Index 2 (steer) and index 3 (tool_result) MUST NOT be valid cut points because tu_1 is still open.
    expect(findValidCutPoints(messages)).toEqual([0, 1, 4, 5]);

    for (let budget = 0; budget <= 800; budget += 25) {
      const plan = findCutPoint(messages, { keepRecentTokens: budget });
      assertNoSplitToolPairs(plan.olderMessages, plan.keptMessages);
    }
  });

  it('keeps recent messages verbatim up to keepRecentTokens and marks clean turn cuts as non-split', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: pad('turn1-u', 800) },
      { role: 'assistant', content: pad('turn1-a', 800) },
      { role: 'user', content: pad('turn2-u', 800) },
      { role: 'assistant', content: pad('turn2-a', 800) },
      { role: 'user', content: pad('turn3-u', 800) },
      { role: 'assistant', content: pad('turn3-a', 800) },
    ];

    const m4 = messages[4];
    const m5 = messages[5];
    if (!m4 || !m5) throw new Error('expected messages[4..5]');
    const turn3Tokens = estimateMessageTokens(m4) + estimateMessageTokens(m5);
    const plan = findCutPoint(messages, { keepRecentTokens: turn3Tokens });

    expect(plan.cutIndex).toBe(4);
    expect(plan.isSplitTurn).toBe(false);
    expect(plan.olderMessages).toEqual(messages.slice(0, 4));
    expect(plan.keptMessages).toEqual(messages.slice(4));
    // Exact object references preserved verbatim.
    expect(plan.keptMessages[0]).toBe(m4);
    expect(plan.keptMessages[1]).toBe(m5);
  });

  it('aligns protectedPrefixCount forward so the protected prefix never splits a tool pair', () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'prefix prompt' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'p1', name: 'Read', input: { file_path: 'readme.md' } }],
      },
      { role: 'tool', toolCallId: 'p1', content: 'readme body' },
      { role: 'user', content: pad('middle-u', 1200) },
      { role: 'assistant', content: pad('middle-a', 1200) },
      { role: 'user', content: pad('recent-u', 400) },
      { role: 'assistant', content: pad('recent-a', 400) },
    ];

    // Requesting prefix of 2 lands right between assistant(p1) and tool(p1); must advance to 3.
    // recent-u + recent-a are ~212 tokens combined, so keepRecentTokens=200 cuts cleanly at index 5.
    const plan = findCutPoint(messages, { keepRecentTokens: 200, protectedPrefixCount: 2 });
    expect(plan.prefixEnd).toBe(3);
    expect(plan.protectedPrefix).toEqual(messages.slice(0, 3));
    expect(plan.olderMessages).toEqual(messages.slice(3, 5));
    expect(plan.keptMessages).toEqual(messages.slice(5));
    assertNoSplitToolPairs(plan.protectedPrefix, [...plan.olderMessages, ...plan.keptMessages]);
    assertNoSplitToolPairs([...plan.protectedPrefix, ...plan.olderMessages], plan.keptMessages);
  });

  it('reports hasCompactableMessages=false when only an existing compaction summary precedes the cut', () => {
    const messages: ModelMessage[] = [
      formatCompactionSummaryMessage('## Goal\nFinish setup.'),
      { role: 'user', content: pad('only-recent-u', 1000) },
      { role: 'assistant', content: pad('only-recent-a', 1000) },
    ];

    const plan = findCutPoint(messages, {
      keepRecentTokens: 400,
      isSummaryMessage: isCompactionSummaryMessage,
    });
    expect(plan.cutIndex).toBe(1);
    expect(plan.olderMessages).toHaveLength(1);
    expect(plan.hasCompactableMessages).toBe(false);
  });
});
