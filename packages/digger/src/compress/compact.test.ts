import { describe, expect, it } from 'vitest';
import { conversationSessionId, prepareHistory } from '../claude/request.js';
import { FakeModelTransport, fakeErrorReply, fakeTextReply, fakeToolCallReply } from '../model/fake.js';
import type {
  ModelCacheBreakpoints,
  ModelMessage,
  ModelTextBlock,
  ModelToolDefinition,
} from '../model/types.js';
import {
  CompactionError,
  compactForOverflow,
  compactHistory,
  compactIfNeeded,
  DEFAULT_SUMMARY_MAX_TOKENS,
  knownContextWindow,
  OVERFLOW_TARGET_RATIO,
  planCompactionCut,
  resolveCompactionThreshold,
  resolveContextWindow,
  resolveProtectedPrefixCount,
  shouldCompact,
} from './compact.js';
import { COMPACTION_SUMMARY_PREFIX, isCompactionSummaryMessage } from './prompt.js';

function longText(label: string, chars: number): string {
  return `${label}: ${'alpha beta gamma delta '.repeat(Math.ceil(chars / 23)).slice(0, chars)}`;
}

describe('context threshold and modelContextLength integration', () => {
  it('resolves model context windows via modelContextLength with reply and tools margins', () => {
    expect(resolveContextWindow('sonnet')).toBe(1_000_000);
    expect(resolveContextWindow('claude-haiku-4-5-20251001')).toBe(200_000);
    expect(resolveContextWindow('custom-model[1m]')).toBe(1_000_000);
    expect(resolveContextWindow('unknown-model')).toBe(200_000);
    expect(resolveContextWindow('sonnet', 64_000)).toBe(64_000);

    expect(
      resolveCompactionThreshold({ contextWindow: 200_000, reserveTokens: 16_384, toolsMarginTokens: 4000 }),
    ).toBe(179_616);
    expect(resolveCompactionThreshold({ contextWindow: 200_000, maxTokens: 32_768 })).toBe(167_232);
    expect(
      resolveCompactionThreshold({ contextWindow: 200_000, reserveTokens: 16_384, thresholdRatio: 0.65 }),
    ).toBe(130_000);
  });

  it('does nothing and makes zero model calls when below the threshold', async () => {
    const transport = new FakeModelTransport();
    const system: readonly ModelTextBlock[] = [
      { type: 'text', text: 'You are Dusty.', cacheControl: { type: 'ephemeral' } },
    ];
    const tools: readonly ModelToolDefinition[] = [
      { name: 'Read', description: 'Read a file.', inputSchema: { type: 'object', properties: {} } },
    ];
    const cache: ModelCacheBreakpoints = { ttl: '1h' };
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Hello!' },
      { role: 'assistant', content: 'Hi! How can I help?' },
      { role: 'user', content: 'Check the status.' },
    ];

    const check = shouldCompact({
      model: 'sonnet',
      system,
      messages,
      tools,
    });
    expect(check.needed).toBe(false);
    expect(check.contextWindow).toBe(1_000_000);

    const outcome = await compactIfNeeded({
      transport,
      model: 'sonnet',
      system,
      messages,
      tools,
      cache,
    });

    expect(outcome.compacted).toBe(false);
    expect(outcome.skipReason).toBe('below_threshold');
    expect(outcome.messages).toEqual(messages);
    expect(outcome.system).toBe(system);
    expect(outcome.tools).toBe(tools);
    expect(outcome.cache).toBe(cache);
    expect(outcome.stats.messagesBefore).toBe(3);
    expect(outcome.stats.messagesAfter).toBe(3);
    expect(outcome.stats.tokensBefore).toBe(outcome.stats.tokensAfter);
    expect(transport.requests).toHaveLength(0);
  });
});

describe('in-turn compaction', () => {
  it('makes one summary call, replaces the older part, keeps recent messages verbatim, and leaves cache prefix unchanged', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply(
        '## Historical Task Snapshot\nUser asked to inspect config.ts and fix the timeout.\n\n' +
          '## Goal\nFix timeout handling in config.ts.\n\n' +
          '## Completed Actions\n1. Read src/config.ts [tool: Read]',
        { usage: { inputTokens: 600, outputTokens: 80 } },
      ),
    ]);

    const system: readonly ModelTextBlock[] = [
      {
        type: 'text',
        text: 'Static persona and rules prefix.',
        cacheControl: { type: 'ephemeral', ttl: '1h' },
      },
      { type: 'text', text: 'Late dynamic context block.' },
    ];
    const tools: readonly ModelToolDefinition[] = [
      {
        name: 'Read',
        description: 'Read a file.',
        inputSchema: { type: 'object', properties: { file_path: { type: 'string' } } },
      },
      {
        name: 'Edit',
        description: 'Edit a file.',
        inputSchema: { type: 'object', properties: { file_path: { type: 'string' } } },
      },
    ];
    const cache: ModelCacheBreakpoints = { ttl: '1h' };

    const recentAssistantWithCarrier: ModelMessage = {
      role: 'assistant',
      content: 'Let me inspect the test file next.',
      toolCalls: [{ id: 'tc_recent', name: 'Read', input: { file_path: 'src/config.test.ts' } }],
      replayCarrier: {
        type: 'digger.claude_native_assistant',
        version: 1,
        projection: {
          content: 'Let me inspect the test file next.',
          toolCalls: [{ id: 'tc_recent', name: 'Read', input: { file_path: 'src/config.test.ts' } }],
        },
        messages: [
          {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Let me inspect the test file next.' },
              {
                type: 'tool_use',
                id: 'tc_recent',
                name: 'mcp__digger__Read',
                input: { file_path: 'src/config.test.ts' },
              },
            ],
          },
        ],
      },
    };
    const recentToolResult: ModelMessage = {
      role: 'tool',
      toolCallId: 'tc_recent',
      content: longText('recent-test-output', 600),
    };

    const messages: ModelMessage[] = [
      { role: 'user', content: longText('initial-request', 2000) },
      {
        role: 'assistant',
        content: 'Reading config.ts.',
        toolCalls: [{ id: 'tc_old_1', name: 'Read', input: { file_path: 'src/config.ts' } }],
      },
      { role: 'tool', toolCallId: 'tc_old_1', content: longText('old-config-body', 2400) },
      {
        role: 'assistant',
        content: 'Updating config.ts.',
        toolCalls: [{ id: 'tc_old_2', name: 'Edit', input: { file_path: 'src/config.ts' } }],
      },
      { role: 'tool', toolCallId: 'tc_old_2', content: 'Replaced 1 occurrence in src/config.ts.' },
      { role: 'user', content: longText('followup-request', 600) },
      recentAssistantWithCarrier,
      recentToolResult,
    ];
    const systemSnapshot = structuredClone(system);
    const toolsSnapshot = structuredClone(tools);
    const cacheSnapshot = structuredClone(cache);
    const originalMessagesCopy = structuredClone(messages);

    const outcome = await compactIfNeeded({
      transport,
      model: 'sonnet',
      contextWindow: 1800,
      reserveTokens: 300,
      keepRecentTokens: 300,
      system,
      messages,
      tools,
      cache,
    });

    // Exactly ONE summary call was made, using oneShot caching and empty tools.
    expect(transport.requests).toHaveLength(1);
    const summaryReq = transport.requests[0]?.request;
    if (!summaryReq) throw new Error('expected summary request');
    expect(summaryReq.tools).toEqual([]);
    expect(summaryReq.cache).toEqual({ oneShot: true });
    expect(summaryReq.messages).toHaveLength(1);
    expect(summaryReq.messages[0]?.role).toBe('user');
    expect(typeof summaryReq.system).toBe('string');
    expect(summaryReq.system as string).toContain('## Historical Task Snapshot');
    expect(summaryReq.system as string).toContain('## Unverified / Working Hypotheses');

    // Outcome compacted cleanly and shrunk both message count and tokens.
    expect(outcome.compacted).toBe(true);
    expect(outcome.stats.messagesBefore).toBe(8);
    expect(outcome.stats.messagesAfter).toBeLessThan(8);
    expect(outcome.stats.summarizedMessages).toBeGreaterThan(0);
    expect(outcome.stats.keptMessages).toBeGreaterThan(0);
    expect(outcome.stats.messagesAfter).toBe(1 + outcome.stats.keptMessages);
    expect(outcome.stats.tokensBefore).toBeGreaterThan(outcome.stats.thresholdTokens);
    expect(outcome.stats.tokensAfter).toBeLessThan(outcome.stats.tokensBefore);
    expect(outcome.stats.summaryUsage).toMatchObject({ inputTokens: 600, outputTokens: 80 });
    expect(outcome.stats.modifiedFiles).toEqual(['src/config.ts']);
    expect(outcome.stats.readFiles).toEqual([]);

    // Cache prefix (system prompt blocks + cacheControl, tools, cache config) is completely unchanged.
    expect(outcome.system).toBe(system);
    expect(outcome.system).toEqual(systemSnapshot);
    expect(outcome.tools).toBe(tools);
    expect(outcome.tools).toEqual(toolsSnapshot);
    expect(outcome.cache).toBe(cache);
    expect(outcome.cache).toEqual(cacheSnapshot);
    // Input messages array was never mutated.
    expect(messages).toEqual(originalMessagesCopy);

    // First message is the compaction summary; trailing recent messages are verbatim.
    const [first, ...kept] = outcome.messages;
    expect(first && isCompactionSummaryMessage(first)).toBe(true);
    expect((first as { content: string }).content).toContain(COMPACTION_SUMMARY_PREFIX);
    expect((first as { content: string }).content).toContain(
      '<modified-files>\nsrc/config.ts\n</modified-files>',
    );
    expect(kept).toContainEqual(recentAssistantWithCarrier);
    expect(kept).toContainEqual(recentToolResult);
    expect(kept[kept.length - 2]).toBe(recentAssistantWithCarrier);
    expect(kept[kept.length - 1]).toBe(recentToolResult);

    // Compacted history replays cleanly through Claude's prepareHistory without error and keeps the system prompt identical.
    const preparedBefore = prepareHistory(system, messages, new Set(['Read', 'Edit']));
    const preparedAfter = prepareHistory(outcome.system, outcome.messages, new Set(['Read', 'Edit']));
    expect(preparedAfter.system).toBe(preparedBefore.system);
    expect(preparedAfter.frames.length).toBeGreaterThanOrEqual(2);
    expect(preparedAfter.frames[0]?.type).toBe('user');
    expect(preparedAfter.frames[preparedAfter.frames.length - 1]?.type).toBe('user');
  });

  it('triggers compaction when tool schemas or an anchored provider usage count push the request past the threshold', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply('## Goal\nCompact because tools + history exceeded budget.'),
      fakeTextReply('## Goal\nCompact because anchored provider usage exceeded budget.'),
    ]);
    const bigTools: ModelToolDefinition[] = Array.from({ length: 12 }, (_, idx) => ({
      name: `tool_${idx}`,
      description: longText(`tool-${idx}-description`, 240),
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Target resource path or name.' },
          options: { type: 'object', description: 'Optional configuration payload.' },
        },
        required: ['target'],
      },
    }));
    const messages: ModelMessage[] = [
      { role: 'user', content: longText('old-u', 600) },
      { role: 'assistant', content: longText('old-a', 600) },
      { role: 'user', content: longText('new-u', 200) },
    ];

    // Messages alone (~360 tokens) fit inside 1500 - 300 = 1200, but adding bigTools pushes total over 1200.
    expect(shouldCompact({ model: 'sonnet', contextWindow: 1500, reserveTokens: 300, messages }).needed).toBe(
      false,
    );
    expect(
      shouldCompact({ model: 'sonnet', contextWindow: 1500, reserveTokens: 300, messages, tools: bigTools })
        .needed,
    ).toBe(true);

    const byTools = await compactIfNeeded({
      transport,
      model: 'sonnet',
      contextWindow: 1500,
      reserveTokens: 300,
      keepRecentTokens: 50,
      messages,
      tools: bigTools,
    });
    expect(byTools.compacted).toBe(true);
    expect(byTools.tools).toBe(bigTools);

    // Provider-anchored usage also triggers compaction when real inputTokens exceed the threshold.
    const byAnchor = await compactIfNeeded({
      transport,
      model: 'sonnet',
      contextWindow: 10_000,
      reserveTokens: 1_000,
      keepRecentTokens: 50,
      protectedPrefixCount: 0,
      messages,
      lastUsage: { inputTokens: 9_100, outputTokens: 150, measuredMessageCount: 2 },
    });
    expect(byAnchor.compacted).toBe(true);
    expect(byAnchor.stats.estimateBefore.source).toBe('anchored');
    expect(transport.requests).toHaveLength(2);
  });

  it('preserves an explicit protected message prefix untouched ahead of the summary', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply('## Goal\nKeep prefix cached while summarizing the middle.'),
    ]);
    const prefixUser: ModelMessage = { role: 'user', content: 'Static session primer.' };
    const prefixAsst: ModelMessage = { role: 'assistant', content: 'Understood.' };
    const messages: ModelMessage[] = [
      prefixUser,
      prefixAsst,
      { role: 'user', content: longText('middle-1', 2200) },
      { role: 'assistant', content: longText('middle-2', 2200) },
      { role: 'user', content: longText('recent-1', 400) },
    ];

    const outcome = await compactIfNeeded({
      transport,
      model: 'sonnet',
      contextWindow: 1200,
      reserveTokens: 200,
      keepRecentTokens: 100,
      protectedPrefixCount: 2,
      messages,
    });

    expect(outcome.compacted).toBe(true);
    expect(transport.requests).toHaveLength(1);
    expect(outcome.stats.protectedPrefixMessages).toBe(2);
    expect(outcome.messages[0]).toBe(prefixUser);
    expect(outcome.messages[1]).toBe(prefixAsst);
    expect(outcome.messages[2] && isCompactionSummaryMessage(outcome.messages[2])).toBe(true);
    expect(outcome.messages[3]).toBe(messages[4]);

    // With a protected leading prefix, Claude's derived session ID stays identical across compaction.
    const before = prepareHistory('System prompt', messages);
    const after = prepareHistory('System prompt', outcome.messages);
    expect(conversationSessionId(after.system, after.frames)).toBe(
      conversationSessionId(before.system, before.frames),
    );
  });

  it('handles split-turn tool loops in a single summary call and never splits tool pairs', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply('## Historical Task Snapshot\nInvestigating memory leak across 3 tool rounds.'),
    ]);
    const messages: ModelMessage[] = [
      { role: 'user', content: longText('investigate-leak', 1000) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'r1', name: 'Read', input: { file_path: 'src/a.ts' } }],
      },
      { role: 'tool', toolCallId: 'r1', content: longText('a-contents', 1600) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'r2', name: 'Read', input: { file_path: 'src/b.ts' } }],
      },
      { role: 'tool', toolCallId: 'r2', content: longText('b-contents', 1600) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'r3', name: 'Read', input: { file_path: 'src/c.ts' } }],
      },
      { role: 'tool', toolCallId: 'r3', content: longText('c-contents', 600) },
    ];

    const outcome = await compactHistory({
      transport,
      model: 'sonnet',
      contextWindow: 2000,
      reserveTokens: 300,
      keepRecentTokens: 250,
      messages,
    });

    // Still exactly ONE summary call even on a split turn.
    expect(transport.requests).toHaveLength(1);
    expect(outcome.compacted).toBe(true);
    expect(outcome.stats.isSplitTurn).toBe(true);
    expect(outcome.stats.readFiles).toEqual(['src/a.ts', 'src/b.ts']);
    // Kept suffix starts with assistant(r3) followed by tool(r3) — pair intact.
    expect(outcome.messages).toHaveLength(3);
    expect(outcome.messages[0] && isCompactionSummaryMessage(outcome.messages[0])).toBe(true);
    expect(outcome.messages[1]).toBe(messages[5]);
    expect(outcome.messages[2]).toBe(messages[6]);

    // Replays cleanly through Claude's prepareHistory (user summary -> assistant r3 -> user tool_result r3).
    const prepared = prepareHistory('System prompt', outcome.messages, new Set(['Read']));
    expect(prepared.frames.map((f) => f.type)).toEqual(['user', 'assistant', 'user']);
  });

  it('runs iterative update summaries across repeated compactions and accumulates tracked files', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply('## Goal\nRefactor auth.\n\n## Completed Actions\n1. Read src/auth.ts'),
      fakeTextReply(
        '## Goal\nRefactor auth.\n\n## Completed Actions\n1. Read src/auth.ts\n2. Edited src/session.ts',
      ),
    ]);

    const firstHistory: ModelMessage[] = [
      { role: 'user', content: longText('u1', 1200) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'f1', name: 'Read', input: { file_path: 'src/auth.ts' } }],
      },
      { role: 'tool', toolCallId: 'f1', content: longText('auth-code', 1200) },
      { role: 'user', content: longText('u2', 400) },
      { role: 'assistant', content: longText('a2', 400) },
    ];

    const pass1 = await compactHistory({
      transport,
      model: 'sonnet',
      contextWindow: 2000,
      reserveTokens: 300,
      keepRecentTokens: 250,
      messages: firstHistory,
    });
    expect(pass1.compacted).toBe(true);
    expect(pass1.stats.readFiles).toEqual(['src/auth.ts']);

    const grownHistory: ModelMessage[] = [
      ...pass1.messages,
      { role: 'user', content: longText('u3', 1200) },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'f2', name: 'Edit', input: { file_path: 'src/session.ts' } }],
      },
      { role: 'tool', toolCallId: 'f2', content: longText('edit-ok', 1200) },
      { role: 'user', content: longText('u4', 400) },
    ];

    const pass2 = await compactHistory({
      transport,
      model: 'sonnet',
      contextWindow: 2000,
      reserveTokens: 300,
      keepRecentTokens: 150,
      messages: grownHistory,
    });

    expect(pass2.compacted).toBe(true);
    expect(transport.requests).toHaveLength(2);
    // Second call passed the previous summary inside <previous-summary> tags.
    const secondPrompt = String(transport.requests[1]?.request.messages[0]?.content ?? '');
    expect(secondPrompt).toContain('<previous-summary>');
    expect(secondPrompt).toContain('Refactor auth.');
    expect(secondPrompt).not.toContain(COMPACTION_SUMMARY_PREFIX);
    // Cumulative file tracking preserved src/auth.ts alongside newly modified src/session.ts.
    expect(pass2.stats.readFiles).toEqual(['src/auth.ts']);
    expect(pass2.stats.modifiedFiles).toEqual(['src/session.ts']);
  });

  it('rejects truncated, empty, refused, or tool-calling summary responses without mutating input', async () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: longText('old-u', 1200) },
      { role: 'assistant', content: longText('old-a', 1200) },
      { role: 'user', content: 'recent' },
    ];

    const truncated = new FakeModelTransport([
      fakeTextReply('partial summary...', { stopReason: 'max_tokens' }),
    ]);
    await expect(
      compactHistory({
        transport: truncated,
        model: 'sonnet',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        messages,
      }),
    ).rejects.toMatchObject({ name: 'CompactionError', code: 'truncated' });

    const refused = new FakeModelTransport([
      fakeTextReply('', { stopReason: 'refusal', refusal: 'Cannot summarize.' }),
    ]);
    await expect(
      compactHistory({
        transport: refused,
        model: 'sonnet',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        messages,
      }),
    ).rejects.toMatchObject({ name: 'CompactionError', code: 'refusal' });

    const toolCalling = new FakeModelTransport([
      fakeToolCallReply([{ id: 'bad_1', name: 'Read', input: { file_path: 'a.ts' } }]),
    ]);
    await expect(
      compactHistory({
        transport: toolCalling,
        model: 'sonnet',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        messages,
      }),
    ).rejects.toBeInstanceOf(CompactionError);

    const empty = new FakeModelTransport([fakeTextReply('<think>internal only</think>   ')]);
    await expect(
      compactHistory({
        transport: empty,
        model: 'sonnet',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        messages,
      }),
    ).rejects.toMatchObject({ name: 'CompactionError', code: 'empty' });
  });
});

describe('Hermes lean-mode compaction', () => {
  function chat(turns: number, chars = 1_200): ModelMessage[] {
    const messages: ModelMessage[] = [];
    for (let i = 0; i < turns; i += 1) {
      messages.push({ role: 'user', content: longText(`ask-${i}`, chars) });
      messages.push({ role: 'assistant', content: longText(`reply-${i}`, chars) });
    }
    return messages;
  }

  it('keeps the first three messages as they are and puts the summary after them', async () => {
    const transport = new FakeModelTransport([fakeTextReply('## Goal\nSummarised middle.')]);
    const messages = chat(6);
    const outcome = await compactHistory({
      transport,
      model: 'sonnet',
      contextWindow: 20_000,
      reserveTokens: 1_000,
      keepRecentTokens: 400,
      messages,
    });
    expect(outcome.compacted).toBe(true);
    expect(outcome.stats.protectedPrefixMessages).toBe(3);
    expect(outcome.messages.slice(0, 3)).toEqual(messages.slice(0, 3));
    expect(outcome.messages[3] && isCompactionSummaryMessage(outcome.messages[3])).toBe(true);

    // The next compaction keeps the same opening and updates the summary in place.
    const again = await compactHistory({
      transport: new FakeModelTransport([fakeTextReply('## Goal\nUpdated.')]),
      model: 'sonnet',
      contextWindow: 20_000,
      reserveTokens: 1_000,
      keepRecentTokens: 400,
      messages: [...outcome.messages, ...chat(4)],
    });
    expect(again.messages.slice(0, 3)).toEqual(messages.slice(0, 3));
    expect(again.messages.filter((m) => isCompactionSummaryMessage(m))).toHaveLength(1);
  });

  it('keeps an older summary first and summarises a huge opening message like the rest', async () => {
    const oldLog: ModelMessage[] = [
      { role: 'user', content: `${COMPACTION_SUMMARY_PREFIX}\n\n## Goal\nOld summary.` },
      ...chat(5),
    ];
    const fromOldLog = await compactHistory({
      transport: new FakeModelTransport([fakeTextReply('## Goal\nMerged.')]),
      model: 'sonnet',
      contextWindow: 20_000,
      keepRecentTokens: 400,
      messages: oldLog,
    });
    expect(fromOldLog.stats.protectedPrefixMessages).toBe(0);
    expect(fromOldLog.messages[0] && isCompactionSummaryMessage(fromOldLog.messages[0])).toBe(true);

    const hugeOpening: ModelMessage[] = [
      { role: 'user', content: longText('pasted-doc', 20_000) },
      ...chat(5),
    ];
    const fromHuge = await compactHistory({
      transport: new FakeModelTransport([fakeTextReply('## Goal\nDoc summarised.')]),
      model: 'sonnet',
      contextWindow: 30_000,
      reserveTokens: 1_000,
      keepRecentTokens: 400,
      messages: hugeOpening,
    });
    expect(fromHuge.stats.protectedPrefixMessages).toBe(0);
  });

  it('never drops the opening an earlier compaction kept, and gives it up only when nothing else is left', () => {
    const opening: ModelMessage[] = [
      { role: 'user', content: longText('opening', 4_000) },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'next' },
    ];
    const afterSummary: ModelMessage[] = [
      ...opening,
      { role: 'user', content: `${COMPACTION_SUMMARY_PREFIX}\n\n## Goal\nX` },
      ...chat(3),
    ];
    // Too big for the share now (a lower threshold, as between turns), but it was kept before: it stays.
    expect(resolveProtectedPrefixCount(afterSummary, { thresholdTokens: 1_000 })).toBe(3);
    expect(resolveProtectedPrefixCount(afterSummary, { requested: 0, thresholdTokens: 1_000 })).toBe(3);

    const short: ModelMessage[] = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'go' },
      { role: 'assistant', content: longText('answer', 4_000) },
    ];
    const plan = planCompactionCut(short, { keepRecentTokens: 500, thresholdTokens: 100_000 });
    expect(plan.protectedPrefix).toHaveLength(0);
    expect(plan.hasCompactableMessages).toBe(true);
  });

  it('adds the person’s words, exact ids and the session_search pointer, and keeps them across updates', async () => {
    const tools: ModelToolDefinition[] = [
      { name: 'session_search', description: 'Search past sessions.', inputSchema: { type: 'object' } },
    ];
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Opening message.' },
      { role: 'assistant', content: 'Hello.' },
      { role: 'user', content: 'Second message.' },
      { role: 'user', content: `Use branch fix/backup-window and ticket #4821. ${longText('pad', 1_500)}` },
      { role: 'assistant', content: longText('reply', 1_500) },
      { role: 'user', content: longText('latest', 800) },
    ];
    const transport = new FakeModelTransport([
      // The summariser copies a section it shouldn't; it is replaced by the rebuilt one.
      fakeTextReply('## Goal\nBackups.\n\n## User Messages (verbatim, newest first)\n> paraphrased'),
      fakeTextReply('## Goal\nBackups, updated.'),
    ]);
    const first = await compactHistory({
      transport,
      model: 'sonnet',
      contextWindow: 20_000,
      keepRecentTokens: 200,
      messages,
      tools,
      sessionId: 'digger:s-1',
    });
    expect(first.summary).toContain('> Use branch fix/backup-window and ticket #4821.');
    expect(first.summary).not.toContain('> paraphrased');
    expect(first.summary).toContain('fix/backup-window');
    expect(first.summary).toContain('#4821');
    expect(first.summary).toContain("session_id='digger:s-1'");

    const second = await compactHistory({
      transport,
      model: 'sonnet',
      contextWindow: 20_000,
      keepRecentTokens: 200,
      messages: [
        ...first.messages,
        { role: 'user', content: longText('newer', 1_500) },
        { role: 'user', content: 'x' },
      ],
      tools,
      sessionId: 'digger:s-1',
    });
    // The summariser reads the previous summary without the rebuilt sections...
    const secondPrompt = String(transport.requests[1]?.request.messages[0]?.content ?? '');
    expect(secondPrompt).toContain('Backups.');
    expect(secondPrompt).not.toContain('## User Messages');
    // ...and the person's earlier words still come through.
    expect(second.summary).toContain('ticket #4821');
    expect(second.summary?.match(/## User Messages/g)).toHaveLength(1);
  });

  it('retries a failed summary with shorter tool output and counts every attempt', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply('cut off...', {
        stopReason: 'max_tokens',
        usage: { inputTokens: 300, outputTokens: 50 },
      }),
      fakeTextReply('## Goal\nSecond try worked.', { usage: { inputTokens: 200, outputTokens: 40 } }),
    ]);
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Check the log.' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 't1', name: 'Read', input: { file_path: 'a.log' } }],
      },
      { role: 'tool', toolCallId: 't1', content: longText('log-body', 3_000) },
      { role: 'user', content: longText('next', 2_000) },
      { role: 'assistant', content: longText('answer', 400) },
    ];
    const outcome = await compactHistory({
      transport,
      model: 'sonnet',
      keepRecentTokens: 100,
      protectedPrefixCount: 0,
      summaryAttempts: 3,
      messages,
    });
    expect(outcome.compacted).toBe(true);
    expect(outcome.stats.summaryAttempts).toBe(2);
    expect(outcome.stats.fallbackUsed).toBe(false);
    expect(outcome.stats.summaryError).toContain('output token limit');
    expect(outcome.stats.summaryUsage).toMatchObject({ inputTokens: 500, outputTokens: 90 });
    const firstPrompt = String(transport.requests[0]?.request.messages[0]?.content ?? '');
    const retryPrompt = String(transport.requests[1]?.request.messages[0]?.content ?? '');
    expect(retryPrompt.length).toBeLessThan(firstPrompt.length);
  });

  it('writes the summary without the model after three failed attempts instead of failing the turn', async () => {
    const overloaded = { message: 'Overloaded', code: 'overloaded' as const, retryable: true };
    const transport = new FakeModelTransport([
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
    ]);
    const messages: ModelMessage[] = [
      { role: 'user', content: `Please rotate the keys on the NAS. ${longText('pad', 1_500)}` },
      { role: 'assistant', content: longText('working', 1_500) },
      { role: 'user', content: longText('latest', 300) },
    ];
    await expect(
      compactHistory({
        transport: new FakeModelTransport([fakeErrorReply(overloaded)]),
        model: 'sonnet',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        messages,
      }),
    ).rejects.toMatchObject({ code: 'overloaded' });

    const outcome = await compactHistory({
      transport,
      model: 'sonnet',
      keepRecentTokens: 50,
      protectedPrefixCount: 0,
      summaryAttempts: 3,
      fallbackSummary: true,
      messages,
    });
    expect(transport.requests).toHaveLength(3);
    expect(outcome.compacted).toBe(true);
    expect(outcome.stats.fallbackUsed).toBe(true);
    expect(outcome.stats.summaryAttempts).toBe(3);
    expect(outcome.summary).toContain('## Historical Task Snapshot');
    expect(outcome.summary).toContain('Please rotate the keys on the NAS.');
    expect(outcome.messages[0] && isCompactionSummaryMessage(outcome.messages[0])).toBe(true);
  });

  it('does not retry or fall back when signed out or stopped', async () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: longText('old', 1_500) },
      { role: 'assistant', content: longText('older', 1_500) },
      { role: 'user', content: 'recent' },
    ];
    const signedOut = new FakeModelTransport([
      fakeErrorReply({ message: 'Signed out', code: 'logged_out', retryable: false }),
    ]);
    await expect(
      compactHistory({
        transport: signedOut,
        model: 'sonnet',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        summaryAttempts: 3,
        fallbackSummary: true,
        messages,
      }),
    ).rejects.toMatchObject({ code: 'logged_out' });
    expect(signedOut.requests).toHaveLength(1);

    const stop = new AbortController();
    stop.abort();
    const stopped = new FakeModelTransport([fakeTextReply('## Goal\nnever used')]);
    await expect(
      compactHistory({
        transport: stopped,
        model: 'sonnet',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        summaryAttempts: 3,
        fallbackSummary: true,
        signal: stop.signal,
        messages,
      }),
    ).rejects.toBeDefined();
    expect(stopped.requests.length).toBeLessThanOrEqual(1);
  });

  it('keeps the messages when the provider is down during routine compaction, and falls back only on overflow', async () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: `Please rotate the keys on the NAS. ${longText('pad', 1_500)}` },
      { role: 'assistant', content: longText('working', 1_500) },
      { role: 'user', content: longText('latest', 300) },
    ];
    const params = {
      model: 'sonnet',
      contextWindow: 900,
      reserveTokens: 200,
      keepRecentTokens: 50,
      protectedPrefixCount: 0,
      summaryAttempts: 3,
      fallbackSummary: true,
      messages,
    };
    const overloaded = { message: 'Overloaded', code: 'overloaded' as const, retryable: true };
    const routine = new FakeModelTransport([fakeErrorReply(overloaded), fakeErrorReply(overloaded)]);
    await expect(compactIfNeeded({ ...params, transport: routine })).rejects.toMatchObject({
      code: 'overloaded',
    });
    expect(routine.requests).toHaveLength(1);

    // A summary that is merely unusable still falls back on the routine path.
    const cutOff = () => fakeTextReply('## Goal\nCut off', { stopReason: 'max_tokens' });
    const unusable = await compactIfNeeded({
      ...params,
      transport: new FakeModelTransport([cutOff(), cutOff(), cutOff()]),
    });
    expect(unusable.stats.fallbackUsed).toBe(true);

    const overflow = new FakeModelTransport([
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
      fakeErrorReply(overloaded),
    ]);
    const forced = await compactForOverflow({ ...params, transport: overflow, overflowLimitTokens: 900 });
    expect(overflow.requests).toHaveLength(3);
    expect(forced.compacted).toBe(true);
    expect(forced.stats.fallbackUsed).toBe(true);
  });

  it('compacts on overflow whatever the threshold and cuts a huge new tool output so the retry fits', async () => {
    const transport = new FakeModelTransport([fakeTextReply('## Goal\nRead the big file.')]);
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Opening.' },
      { role: 'assistant', content: 'Sure.' },
      { role: 'user', content: 'Read the export.' },
      ...chat(3, 1_000),
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'big', name: 'Read', input: { file_path: 'export.csv' } }],
      },
      { role: 'tool', toolCallId: 'big', content: longText('csv-rows', 120_000) },
    ];
    // Far below the model's 1M window: only the forced path compacts this.
    expect(shouldCompact({ model: 'sonnet', messages }).needed).toBe(false);

    const outcome = await compactForOverflow({
      transport,
      model: 'sonnet',
      messages,
      overflowLimitTokens: 40_000,
      reserveTokens: 4_000,
    });
    const target = Math.floor((40_000 - 4_000) * OVERFLOW_TARGET_RATIO);
    expect(outcome.compacted).toBe(true);
    expect(outcome.summary).toContain('Read the big file.');
    expect(outcome.stats.trimmedToolOutputs).toBe(1);
    expect(outcome.stats.tokensAfter).toBeLessThanOrEqual(target);
    const last = outcome.messages[outcome.messages.length - 1];
    const call = outcome.messages[outcome.messages.length - 2];
    expect(last?.role === 'tool' && last.toolCallId).toBe('big');
    expect(call?.role === 'assistant' && call.toolCalls?.[0]?.id).toBe('big');
  });

  it('aims lower when asked to, so a second recovery doesn’t send the same request again', async () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Read the export.' },
      ...chat(3, 1_000),
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'big', name: 'Read', input: { file_path: 'export.csv' } }],
      },
      { role: 'tool', toolCallId: 'big', content: longText('csv-rows', 120_000) },
    ];
    // The first try's target fits the big output once it is cut a little; the lower one needs it cut further.
    const params = { model: 'sonnet', messages, overflowLimitTokens: 12_000, reserveTokens: 1_000 };
    const first = await compactForOverflow({
      ...params,
      transport: new FakeModelTransport([fakeTextReply('## Goal\nRead it.')]),
    });
    const lower = await compactForOverflow({
      ...params,
      transport: new FakeModelTransport([fakeTextReply('## Goal\nRead it.')]),
      targetRatio: OVERFLOW_TARGET_RATIO / 2,
    });
    expect(first.stats.tokensAfter).toBeLessThanOrEqual(Math.floor(11_000 * OVERFLOW_TARGET_RATIO));
    expect(lower.stats.tokensAfter).toBeLessThanOrEqual(Math.floor(11_000 * (OVERFLOW_TARGET_RATIO / 2)));
    expect(lower.stats.tokensAfter).toBeLessThan(first.stats.tokensAfter);
  });

  it('knows the window of pinned models and of the plan’s default', () => {
    expect(knownContextWindow('sonnet')).toBe(1_000_000);
    expect(knownContextWindow('claude-haiku-4-5-20251001')).toBe(200_000);
    // Claude Code opens 200k for the account's default unless `[1m]` is named, whatever model answers.
    expect(knownContextWindow('default')).toBe(200_000);
    expect(knownContextWindow('default[1m]')).toBeNull();
    expect(knownContextWindow('gpt-5.5')).toBeNull();
  });

  it('caps summary output tokens and uses a separate fast summary model with primary-model fallback', async () => {
    const messages: ModelMessage[] = [
      { role: 'user', content: longText('first-request', 2_000) },
      { role: 'assistant', content: longText('first-answer', 2_000) },
      { role: 'user', content: 'continue' },
    ];

    // Happy path: sends `summaryModel` with default maxTokens cap.
    const fastOk = new FakeModelTransport([fakeTextReply('## Goal\nFast summary.')]);
    const ok = await compactHistory({
      transport: fastOk,
      model: 'gpt-6.3-astra',
      summaryModel: 'gpt-6-luna',
      keepRecentTokens: 50,
      protectedPrefixCount: 0,
      summaryAttempts: 3,
      messages,
    });
    expect(fastOk.requests).toHaveLength(1);
    expect(fastOk.requests[0]?.request.model).toBe('gpt-6-luna');
    expect(fastOk.requests[0]?.request.maxTokens).toBe(DEFAULT_SUMMARY_MAX_TOKENS);
    expect(ok.stats.summaryModel).toBe('gpt-6-luna');

    // Rejected or rate-limited small model falls back to the turn's main model with the full excerpt.
    const rejected = new FakeModelTransport([
      fakeErrorReply({ message: 'Model not allowed', code: 'request_rejected', retryable: false }),
      fakeTextReply('## Goal\nMain model summary.'),
    ]);
    const fallbackOk = await compactHistory({
      transport: rejected,
      model: 'gpt-6.3-astra',
      summaryModel: 'gpt-6-luna',
      summaryMaxTokens: 4_096,
      keepRecentTokens: 50,
      protectedPrefixCount: 0,
      summaryAttempts: 3,
      messages,
    });
    expect(rejected.requests.map((r) => r.request.model)).toEqual(['gpt-6-luna', 'gpt-6.3-astra']);
    expect(rejected.requests[0]?.request.maxTokens).toBe(4_096);
    expect(rejected.requests[1]?.request.maxTokens).toBe(4_096);
    expect(rejected.requests[1]?.request.messages).toEqual(rejected.requests[0]?.request.messages);
    expect(fallbackOk.stats.summaryModel).toBe('gpt-6.3-astra');

    // Small-model rate limit falls back to the main model; auth failure does not.
    const rateLimited = new FakeModelTransport([
      fakeErrorReply({ message: 'Luna busy', code: 'rate_limit', retryable: true }),
      fakeTextReply('## Goal\nRecovered on main.'),
    ]);
    const recovered = await compactHistory({
      transport: rateLimited,
      model: 'gpt-6.3-astra',
      summaryModel: 'gpt-6-luna',
      keepRecentTokens: 50,
      protectedPrefixCount: 0,
      summaryAttempts: 2,
      messages,
    });
    expect(rateLimited.requests.map((r) => r.request.model)).toEqual(['gpt-6-luna', 'gpt-6.3-astra']);
    expect(recovered.stats.summaryModel).toBe('gpt-6.3-astra');

    const loggedOut = new FakeModelTransport([
      fakeErrorReply({ message: 'Signed out', code: 'logged_out', retryable: false }),
      fakeTextReply('## Goal\nNever reached.'),
    ]);
    await expect(
      compactHistory({
        transport: loggedOut,
        model: 'gpt-6.3-astra',
        summaryModel: 'gpt-6-luna',
        keepRecentTokens: 50,
        protectedPrefixCount: 0,
        summaryAttempts: 2,
        messages,
      }),
    ).rejects.toMatchObject({ code: 'logged_out' });
    expect(loggedOut.requests).toHaveLength(1);
  });
});
