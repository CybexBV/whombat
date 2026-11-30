import { describe, expect, it } from 'vitest';
import type { ModelMessage, ModelToolDefinition } from '../model/types.js';
import {
  DOCUMENT_BASE_TOKENS,
  DOCUMENT_MAX_ESTIMATED_TOKENS,
  estimateJsonTokens,
  estimateMessagesTokens,
  estimateMessageTokens,
  estimateRequestTokens,
  estimateSystemTokens,
  estimateTextTokens,
  estimateToolsTokens,
  IMAGE_TOKENS,
  MESSAGE_OVERHEAD_TOKENS,
} from './tokens.js';

describe('token estimation accuracy against known counts', () => {
  it('matches known BPE token counts within tight bounds across English, Dutch, code, JSON, Cyrillic and CJK', () => {
    // Reference samples with established Claude/cl100k BPE token counts.
    const samples: { label: string; text: string; knownTokens: number; tolerance: number }[] = [
      {
        label: 'short English greeting',
        text: 'Hello, world!',
        knownTokens: 4,
        tolerance: 0.25,
      },
      {
        label: 'classic pangram',
        text: 'The quick brown fox jumps over the lazy dog.',
        knownTokens: 10,
        tolerance: 0.2,
      },
      {
        label: 'everyday engineering chat',
        text:
          'Can you check why the build failed on branch main? I saw a timeout in test_api.py line 42 ' +
          'after we bumped Node to 24.',
        knownTokens: 30,
        tolerance: 0.2,
      },
      {
        label: 'English paragraph (conservative overestimate on long words)',
        text:
          'Context compaction summarizes older conversation messages while keeping recent turns ' +
          'verbatim and leaving the system prompt and tool definitions untouched so prompt caching ' +
          'continues to hit on every subsequent model request during long sessions.',
        knownTokens: 48,
        tolerance: 0.35,
      },
      {
        label: 'Dutch paragraph',
        text:
          'Goedemorgen! Kun je mij helpen met het controleren van de serverstatus, de recente ' +
          'back-ups en eventuele meldingen die vannacht zijn binnengekomen?',
        knownTokens: 34,
        tolerance: 0.3,
      },
      {
        label: 'TypeScript function',
        text:
          'export function findCutPoint(messages: readonly ModelMessage[], keepRecentTokens: number): number {\n' +
          '  let total = 0;\n' +
          '  for (let i = messages.length - 1; i >= 0; i -= 1) {\n' +
          '    total += estimateMessageTokens(messages[i]);\n' +
          '    if (total >= keepRecentTokens) return i;\n' +
          '  }\n' +
          '  return 0;\n' +
          '}\n',
        knownTokens: 78,
        tolerance: 0.25,
      },
      {
        label: 'Cyrillic phrase (UTF-8 byte-width adjusted)',
        text: 'русский текст для проверки оценки токенов',
        knownTokens: 19,
        tolerance: 0.35,
      },
      {
        label: 'Japanese CJK + Kana (~1 token per dense char)',
        text: '漢字とかな交じり文でトークン数を推定します。',
        knownTokens: 20,
        tolerance: 0.3,
      },
      {
        label: 'Korean Hangul (~1 token per syllable)',
        text: '긴 대화 기록을 안전하게 압축하여 컨텍스트 한도를 유지합니다.',
        knownTokens: 28,
        tolerance: 0.3,
      },
    ];

    for (const sample of samples) {
      const estimated = estimateTextTokens(sample.text);
      const ratio = estimated / sample.knownTokens;
      expect(
        ratio,
        `${sample.label}: estimated=${estimated}, known=${sample.knownTokens}, ratio=${ratio.toFixed(2)}`,
      ).toBeGreaterThanOrEqual(1 - sample.tolerance);
      expect(
        ratio,
        `${sample.label}: estimated=${estimated}, known=${sample.knownTokens}, ratio=${ratio.toFixed(2)}`,
      ).toBeLessThanOrEqual(1 + sample.tolerance);
    }
  });

  it('prices compact JSON slightly denser than prose and matches known JSON token counts', () => {
    const payload = {
      title: 'Example Docs',
      url: 'https://example.com/docs/getting-started',
      description: 'Guide to installing and configuring the service.',
      position: 1,
    };
    // Serialized length is ~156 chars; real BPE count is ~40-44 tokens.
    const estimated = estimateJsonTokens(payload);
    expect(estimated).toBeGreaterThanOrEqual(36);
    expect(estimated).toBeLessThanOrEqual(52);
  });

  it('handles empty strings, accented Latin without over-inflating, and lone surrogates safely', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens('a'.repeat(400))).toBe(100);
    expect(estimateTextTokens('русский текст')).toBe(7);

    // Accented Western-European prose stays within 10% of pure ASCII length/4.
    const french =
      'La compression du contexte permet aux longues sessions de rester dans la fenêtre sans perdre le fil.';
    const asciiFloor = Math.ceil(french.length / 4);
    const estFrench = estimateTextTokens(french);
    expect(estFrench).toBeGreaterThanOrEqual(asciiFloor);
    expect(estFrench).toBeLessThanOrEqual(Math.ceil(asciiFloor * 1.1));

    // Unpaired surrogates from raw tool output never throw.
    expect(estimateTextTokens('abc\ud800def')).toBeGreaterThanOrEqual(2);
    expect(estimateTextTokens('漢字\udfff')).toBeGreaterThanOrEqual(2);
  });

  it('prices images and documents safely without counting raw base64 bytes, and ignores opaque replay signatures', () => {
    const hugeBase64 = 'A'.repeat(2_000_000);
    const imageMessage: ModelMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'What is in this screenshot?' },
        { type: 'image', mediaType: 'image/png', data: hugeBase64 },
      ],
    };
    const imgTokens = estimateMessageTokens(imageMessage);
    expect(imgTokens).toBeGreaterThan(IMAGE_TOKENS);
    expect(imgTokens).toBeLessThan(IMAGE_TOKENS + 50);

    const docMessage: ModelMessage = {
      role: 'user',
      content: [
        {
          type: 'document',
          source: { type: 'base64', media_type: 'application/pdf', data: hugeBase64 },
        },
      ],
    };
    const docTokens = estimateMessageTokens(docMessage);
    expect(docTokens).toBeGreaterThanOrEqual(DOCUMENT_BASE_TOKENS);
    expect(docTokens).toBeLessThanOrEqual(DOCUMENT_MAX_ESTIMATED_TOKENS + MESSAGE_OVERHEAD_TOKENS);

    // Signed replay carriers and redacted_thinking blobs must not inflate token estimates.
    const assistantWithCarrier: ModelMessage = {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Checking the config file.', signature: 'S'.repeat(50_000) },
        { type: 'redacted_thinking', data: 'R'.repeat(50_000) },
        { type: 'text', text: 'All good.' },
      ],
      replayCarrier: {
        type: 'digger.claude_native_assistant',
        version: 1,
        projection: { content: 'All good.', toolCalls: [] },
        messages: [{ role: 'assistant', content: [{ type: 'text', text: 'X'.repeat(50_000) }] }],
      },
    };
    const asstTokens = estimateMessageTokens(assistantWithCarrier);
    expect(asstTokens).toBeLessThan(50);

    const withoutThinking = estimateMessageTokens(assistantWithCarrier, { includeThinking: false });
    expect(withoutThinking).toBeLessThan(asstTokens);
  });

  it('estimates system prompts, tools, messages and anchored provider usage accurately', () => {
    const system = [
      {
        type: 'text' as const,
        text: 'You are a helpful assistant.',
        cacheControl: { type: 'ephemeral' as const },
      },
      { type: 'text' as const, text: 'Current workspace: /workspace/project' },
    ];
    const tools: ModelToolDefinition[] = [
      {
        name: 'web_search',
        description: 'Search the web with Brave Search.',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' }, limit: { type: 'integer' } },
          required: ['query'],
        },
      },
    ];
    const messages: ModelMessage[] = [
      { role: 'user', content: 'Look up the latest release notes.' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'tc_1', name: 'web_search', input: { query: 'example release notes' } }],
      },
      { role: 'tool', toolCallId: 'tc_1', content: 'Release 2.4 adds faster startup.' },
    ];

    expect(estimateSystemTokens(system)).toBeGreaterThan(10);
    expect(estimateToolsTokens(tools)).toBeGreaterThan(30);

    const unanchored = estimateRequestTokens({ system, messages, tools });
    expect(unanchored.source).toBe('estimated');
    expect(unanchored.totalTokens).toBe(
      unanchored.systemTokens + unanchored.toolsTokens + estimateMessagesTokens(messages),
    );

    // Anchored on provider usage covering the first 2 messages; only message[2] is estimated locally.
    const anchored = estimateRequestTokens({
      system,
      messages,
      tools,
      lastUsage: { inputTokens: 12_000, outputTokens: 250, measuredMessageCount: 2 },
    });
    expect(anchored.source).toBe('anchored');
    expect(anchored.totalTokens).toBe(12_250 + estimateMessageTokens(messages[2] as ModelMessage));
  });
});
