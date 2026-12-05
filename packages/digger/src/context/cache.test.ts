import { describe, expect, it } from 'vitest';
import {
  type AnthropicMessage,
  type AnthropicToolDefinition,
  buildSystemPrompt,
  countCacheBreakpoints,
  isOneShotRequest,
  MAX_CACHE_BREAKPOINTS,
  planAnthropicCache,
  planModelRequestCache,
  stripCacheControl,
} from './index.ts';

const SAMPLE_TOOLS: AnthropicToolDefinition[] = [
  { name: 'read_file', description: 'Read a file', input_schema: { type: 'object' } },
  { name: 'terminal', description: 'Run a command', input_schema: { type: 'object' } },
];

describe('planAnthropicCache', () => {
  it('places 4 breakpoints (2 system + last 2 messages) and never exceeds MAX_CACHE_BREAKPOINTS', () => {
    const prompt = buildSystemPrompt({
      soul: 'You are Dusty.',
      persona: 'Whombat box persona.',
      tools: ['read_file', 'terminal'],
      skillsIndex: '## Skills\n<available_skills>\n  - whombat:settings\n</available_skills>',
      memorySnapshot: { memory: '• Box runs Linux' },
      replyLanguage: 'en',
      turnContext: { now: '2026-11-30 10:00 UTC' },
    });

    const messages: AnthropicMessage[] = [
      { role: 'user', content: 'Turn 1 question' },
      { role: 'assistant', content: 'Turn 1 answer' },
      { role: 'user', content: 'Turn 2 question' },
      { role: 'assistant', content: 'Turn 2 answer' },
      { role: 'user', content: 'Turn 3 question' },
    ];

    const plan = planAnthropicCache({
      system: prompt,
      messages,
      tools: SAMPLE_TOOLS,
    });

    expect(plan.skippedOneShot).toBe(false);
    expect(plan.breakpointsUsed).toBe(MAX_CACHE_BREAKPOINTS);
    expect(countCacheBreakpoints(plan)).toBe(MAX_CACHE_BREAKPOINTS);
    expect(plan.system).toHaveLength(2);
    expect(plan.system[0]?.cache_control).toEqual({ type: 'ephemeral' });
    expect(plan.system[1]?.cache_control).toEqual({ type: 'ephemeral' });

    // Only the last 2 messages carry markers (indexes 3 and 4).
    const markedMsgIndexes = plan.messages
      .map((m, i) => (Array.isArray(m.content) && m.content.some((b) => b.cache_control) ? i : -1))
      .filter((i) => i !== -1);
    expect(markedMsgIndexes).toEqual([3, 4]);
  });

  it('uses 1 system + 3 message breakpoints when system has no prefix/suffix split', () => {
    const messages: AnthropicMessage[] = [
      { role: 'user', content: 'One' },
      { role: 'assistant', content: 'Two' },
      { role: 'user', content: 'Three' },
      { role: 'assistant', content: 'Four' },
      { role: 'user', content: 'Five' },
    ];

    const plan = planAnthropicCache({
      system: 'Single static prompt',
      messages,
      tools: SAMPLE_TOOLS,
    });

    expect(plan.system).toHaveLength(1);
    expect(plan.system[0]?.cache_control).toEqual({ type: 'ephemeral' });
    expect(countCacheBreakpoints(plan)).toBe(4);

    const markedMsgIndexes = plan.messages
      .map((m, i) => (Array.isArray(m.content) && m.content.some((b) => b.cache_control) ? i : -1))
      .filter((i) => i !== -1);
    expect(markedMsgIndexes).toEqual([2, 3, 4]);
  });

  it('preserves byte-identical system and message prefixes across calls within a turn AND across turns', () => {
    const shared = {
      soul: 'You are Dusty.',
      persona: 'Whombat persona.',
      tools: ['terminal'],
      skillsIndex: '## Skills\n<available_skills>\n  - whombat:settings\n</available_skills>',
      memorySnapshot: { memory: '• Host example.com' },
    };

    const turn1Prompt = buildSystemPrompt({
      ...shared,
      replyLanguage: 'en',
      turnContext: { now: '2026-11-30 10:00 UTC', turnsTaken: 0, maxTurns: 8 },
    });

    // Call 1 of Turn 1: initial user prompt
    const call1 = planAnthropicCache({
      system: turn1Prompt,
      messages: [{ role: 'user', content: 'Check disk space' }],
      tools: SAMPLE_TOOLS,
    });

    // Call 2 of Turn 1: assistant called terminal, tool_result returned.
    // Late block stays attached to messages[0] (human user turn), NOT shifted onto the tool_result!
    const call2 = planAnthropicCache({
      system: turn1Prompt,
      messages: [
        { role: 'user', content: 'Check disk space' },
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'terminal', input: { cmd: 'df -h' } }],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '42% used' }],
        },
      ],
      tools: SAMPLE_TOOLS,
    });

    // System blocks are byte-identical between Call 1 and Call 2.
    expect(call1.system).toEqual(call2.system);
    // Strip markers to compare underlying message[0] content: byte-identical across intra-turn calls!
    const call1Stripped = stripCacheControl({ messages: call1.messages }).messages;
    const call2Stripped = stripCacheControl({ messages: call2.messages }).messages;
    expect(call2Stripped[0]).toEqual(call1Stripped[0]);

    // Turn 2: clock ticks and language switches to Dutch.
    const turn2Prompt = buildSystemPrompt({
      ...shared,
      replyLanguage: 'nl',
      turnContext: { now: '2026-11-30 10:07 UTC', turnsTaken: 0, maxTurns: 8 },
    });

    // Conversation carries Turn 1's persisted messages plus new Turn 2 user message.
    const turn2 = planAnthropicCache({
      system: turn2Prompt,
      messages: [
        ...call2Stripped,
        { role: 'assistant', content: 'Disk is 42% used.' },
        { role: 'user', content: 'En het geheugen?' },
      ],
      tools: SAMPLE_TOOLS,
    });

    // System blocks remain 100% byte-identical across Turn 1 and Turn 2!
    expect(turn2.system).toEqual(call1.system);
    // Turn 1's messages stay untouched at the start of Turn 2's messages.
    const turn2Stripped = stripCacheControl({ messages: turn2.messages }).messages;
    expect(turn2Stripped.slice(0, 3)).toEqual(call2Stripped);
    // Turn 2's user message receives Turn 2's Dutch <turn-context>.
    expect(JSON.stringify(turn2Stripped[4])).toContain('je/jouw');
    expect(JSON.stringify(turn2Stripped[4])).toContain('2026-11-30 10:07 UTC');
  });

  it('supports 3-part system split when lateBlockPlacement is system', () => {
    const prompt = buildSystemPrompt({
      soul: 'You are Dusty.',
      persona: 'Whombat persona.',
      tools: ['terminal'],
      memorySnapshot: { memory: '• Fact 1' },
      replyLanguage: 'en',
      turnContext: { now: '2026-11-30 10:00 UTC' },
    });

    const firstCall = planAnthropicCache({
      system: prompt,
      messages: [{ role: 'user', content: 'Hi' }],
      tools: SAMPLE_TOOLS,
      lateBlockPlacement: 'system',
    });
    expect(firstCall.system).toHaveLength(3);
    expect(firstCall.system[0]?.cache_control).toBeDefined();
    expect(firstCall.system[1]?.cache_control).toBeDefined();
    expect(firstCall.system[2]?.cache_control).toBeDefined();
    expect(countCacheBreakpoints(firstCall)).toBe(4);

    const laterCall = planAnthropicCache({
      system: prompt,
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'Status?' },
      ],
      tools: SAMPLE_TOOLS,
      lateBlockPlacement: 'system',
    });
    expect(laterCall.system).toHaveLength(3);
    expect(laterCall.system[0]?.cache_control).toBeDefined();
    expect(laterCall.system[1]?.cache_control).toBeDefined();
    expect(laterCall.system[2]?.cache_control).toBeUndefined();
    expect(countCacheBreakpoints(laterCall)).toBe(4);
  });

  it('places tool-cache breakpoints on static prefix, last tool, and completed transaction endpoints', () => {
    const prompt = buildSystemPrompt({
      soul: 'You are Dusty.',
      persona: 'Whombat persona.',
      tools: ['read_file', 'terminal'],
      memorySnapshot: { memory: '• Fact 1' },
    });

    const messages: AnthropicMessage[] = [
      { role: 'user', content: 'Check files' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'read_file', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_2', name: 'terminal', input: {} }] },
    ];

    const plan = planAnthropicCache({
      system: prompt,
      messages,
      tools: SAMPLE_TOOLS,
      cacheTools: true,
      ttl: '1h',
    });

    expect(plan.system[0]?.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect(plan.system[1]?.cache_control).toBeUndefined();
    expect(plan.tools[0]?.cache_control).toBeUndefined();
    expect(plan.tools[1]?.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });

    // Completed tool run ends at index 2 (tool_result). Open tool_use at index 3 must NOT be marked.
    const markedMsgIndexes = plan.messages
      .map((m, i) => (Array.isArray(m.content) && m.content.some((b) => b.cache_control) ? i : -1))
      .filter((i) => i !== -1);
    expect(markedMsgIndexes).toEqual([2]);
    expect(countCacheBreakpoints(plan)).toBe(3);
  });

  it('skips markers on one-shot requests while still attaching lateBlock', () => {
    const prompt = buildSystemPrompt({
      soul: 'You are Dusty.',
      replyLanguage: 'nl',
      turnContext: { now: '2026-11-30 11:00 UTC' },
    });

    expect(isOneShotRequest([{ role: 'user', content: 'Summarize this' }], [])).toBe(true);
    expect(isOneShotRequest([{ role: 'user', content: 'Summarize this' }], SAMPLE_TOOLS)).toBe(false);

    const plan = planAnthropicCache({
      system: prompt,
      messages: [{ role: 'user', content: 'Summarize this' }],
      tools: [],
    });

    expect(plan.skippedOneShot).toBe(true);
    expect(plan.breakpointsUsed).toBe(0);
    expect(countCacheBreakpoints(plan)).toBe(0);
    expect(JSON.stringify(plan.messages[0])).toContain('<turn-context>');
  });

  it('skips thinking and empty text blocks, stays idempotent, and never mutates caller inputs', () => {
    const originalMessages: AnthropicMessage[] = [
      { role: 'user', content: 'Hello' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Working on it' },
          { type: 'thinking', thinking: 'internal' },
          { type: 'text', text: '' },
        ],
      },
    ];
    const snapshot = JSON.stringify(originalMessages);

    const first = planAnthropicCache({
      system: 'System',
      messages: originalMessages,
      tools: SAMPLE_TOOLS,
    });
    expect(JSON.stringify(originalMessages)).toBe(snapshot);

    // Marker on assistant message lands on index 0 ('Working on it'), skipping thinking and empty text.
    const asstBlocks = first.messages[1]?.content;
    expect(Array.isArray(asstBlocks)).toBe(true);
    if (Array.isArray(asstBlocks)) {
      expect(asstBlocks[0]?.cache_control).toEqual({ type: 'ephemeral' });
      expect(asstBlocks[1]?.cache_control).toBeUndefined();
      expect(asstBlocks[2]?.cache_control).toBeUndefined();
    }

    // Re-planning an already-planned output is strictly idempotent and stays <= 4 markers.
    const second = planAnthropicCache({
      system: first.system,
      messages: first.messages,
      tools: first.tools,
    });
    expect(second).toEqual(first);
    expect(countCacheBreakpoints(second)).toBeLessThanOrEqual(MAX_CACHE_BREAKPOINTS);
  });
});

describe('planModelRequestCache', () => {
  const tools = [{ name: 'read_file', description: 'Read', inputSchema: { type: 'object' } }];
  const messages = [
    { role: 'user' as const, content: 'm0' },
    { role: 'assistant' as const, content: 'm1' },
    { role: 'user' as const, content: 'm2' },
  ];

  it('marks the session part of a split system prompt even when there are tools', () => {
    // How the engine sends its instructions: the part every session shares, then this session's own part.
    const { cache } = planModelRequestCache({
      system: [
        { type: 'text', text: 'Shared guidance' },
        { type: 'text', text: 'Skills, memory and persona' },
      ],
      tools,
      messages,
    });
    expect(cache.positions).toHaveLength(MAX_CACHE_BREAKPOINTS);
    expect(cache.positions?.slice(0, 2)).toMatchObject([
      { target: 'system', index: 0 },
      { target: 'system', index: 1 },
    ]);
    expect(cache.positions?.some((p) => p.target === 'tools')).toBe(false);
  });

  it('still marks the tools when the system prompt is one piece, and no message on a one-shot request', () => {
    const { cache } = planModelRequestCache({ system: 'One prompt', tools, messages });
    expect(cache.positions?.map((p) => p.target)).toEqual(['system', 'tools', 'message', 'message']);

    const oneShot = planModelRequestCache({
      system: 'Summary prompt',
      messages: [{ role: 'user', content: 'Summarize this' }],
      oneShot: true,
    }).cache;
    expect(oneShot.oneShot).toBe(true);
    expect(oneShot.positions?.some((p) => p.target === 'message')).toBe(false);
  });
});
