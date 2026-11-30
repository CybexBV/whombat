import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ModelAssistantMessage, ModelMessage } from '../model/index.js';
import {
  buildRequestBody,
  CARRIER_TYPE,
  contentBlocks,
  conversationSessionId,
  nativeFormatSchema,
  normalizeInputSchema,
  prepareHistory,
  projectionOf,
  RequestRejectedError,
  TOOL_PREFIX,
} from './index.js';

const LONG_NAME = `mcp__server__${'x'.repeat(51)}`;
const LONG_ALIAS = `${LONG_NAME.slice(0, 41)}_${createHash('sha256').update(LONG_NAME, 'utf8').digest('hex').slice(0, 8)}`;

describe('request body, tool names, schemas, and history replay (ported from DirectSDK upstream tests)', () => {
  it('assigns deterministic <=50-char aliases for long tool names and detects collisions', () => {
    const first = buildRequestBody({
      model: 'sonnet',
      messages: [{ role: 'user', content: 'go' }],
      tools: [{ name: LONG_NAME, description: 'Long', inputSchema: { type: 'object' } }],
    });
    const second = buildRequestBody({
      model: 'sonnet',
      messages: [{ role: 'user', content: 'go' }],
      tools: [{ name: LONG_NAME, description: 'Long', inputSchema: { type: 'object' } }],
    });
    expect(first.encoded).toBe(second.encoded);
    expect(LONG_ALIAS.length).toBe(50);
    expect(first.names.get(LONG_NAME)).toBe(LONG_ALIAS);
    expect(first.reverseNames.get(LONG_ALIAS)).toBe(LONG_NAME);
    expect(first.manifest[0]?.name).toBe(LONG_ALIAS);
    const wireTools = first.body.tools as { name: string }[];
    expect(wireTools[0]?.name).toBe(TOOL_PREFIX + LONG_ALIAS);
    expect((wireTools[0]?.name.length ?? 0) <= 64).toBe(true);

    // Collision between long name and its alias is rejected in either order.
    expect(() =>
      buildRequestBody({
        model: 'sonnet',
        messages: [{ role: 'user', content: 'go' }],
        tools: [
          { name: LONG_NAME, description: '', inputSchema: { type: 'object' } },
          { name: LONG_ALIAS, description: '', inputSchema: { type: 'object' } },
        ],
      }),
    ).toThrow(/collision/);

    // Invalid and duplicate tool names are rejected.
    for (const bad of ['x'.repeat(65), 'has.dot', '']) {
      expect(() =>
        buildRequestBody({
          model: 'sonnet',
          messages: [{ role: 'user', content: 'go' }],
          tools: [{ name: bad, description: '', inputSchema: { type: 'object' } }],
        }),
      ).toThrow(RequestRejectedError);
    }
    expect(() =>
      buildRequestBody({
        model: 'sonnet',
        messages: [{ role: 'user', content: 'go' }],
        tools: [
          { name: 'dup', description: '', inputSchema: { type: 'object' } },
          { name: 'dup', description: '', inputSchema: { type: 'object' } },
        ],
      }),
    ).toThrow(RequestRejectedError);
  });

  it('filters excluded tools (browser_cdp) and strips unsupported sampling params after validating them', () => {
    const built = buildRequestBody(
      {
        model: 'sonnet',
        messages: [{ role: 'user', content: 'go' }],
        temperature: 0.3,
        topP: 0.9,
        maxTokens: 256,
        tools: [
          { name: 'browser_cdp', description: 'raw', inputSchema: { type: 'object' } },
          { name: 'memory', description: 'mem', inputSchema: { type: 'object' } },
        ],
      },
      { excludeTools: ['browser_cdp'] },
    );
    expect(built.manifest.map((t) => t.name)).toEqual(['memory']);
    expect(built.body.temperature).toBeUndefined();
    expect(built.body.top_p).toBeUndefined();
    expect(built.body.max_tokens).toBe(256);

    expect(() =>
      buildRequestBody({
        model: 'sonnet',
        messages: [{ role: 'user', content: 'go' }],
        temperature: 1.5,
      }),
    ).toThrow(RequestRejectedError);
  });

  it('cleans structured output JSON schemas without mutating caller schema', () => {
    const schema = {
      type: 'object',
      minProperties: 1,
      maxProperties: 4,
      properties: {
        page: { type: ['integer', 'null'], minimum: 0, maximum: 216, multipleOf: 2 },
        ratio: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1, description: 'kept' },
        tags: {
          type: 'array',
          items: { type: 'string', maxLength: 40 },
          minItems: 3,
          maxItems: 5,
          uniqueItems: true,
        },
        audience: { type: ['string', 'null'], enum: ['a', 'b', null] },
        maximum: { type: 'string' },
      },
    };
    const before = structuredClone(schema);
    const cleaned = nativeFormatSchema(schema) as Record<string, unknown>;
    expect(schema).toEqual(before);
    expect(cleaned).toEqual({
      type: 'object',
      properties: {
        page: { type: ['integer', 'null'] },
        ratio: { type: 'number', description: 'kept' },
        tags: { type: 'array', items: { type: 'string', maxLength: 40 }, minItems: 1 },
        audience: { enum: ['a', 'b', null] },
        maximum: { type: 'string' },
      },
    });
  });

  it('normalizes tool input schemas by stripping nullable unions and top-level combinators', () => {
    const normalized = normalizeInputSchema({
      anyOf: [{ type: 'object' }, { type: 'object' }],
      properties: {
        a: { type: ['string', 'null'] },
        b: { anyOf: [{ type: 'integer' }, { type: 'null' }], description: 'num' },
      },
    });
    expect(normalized).toEqual({
      type: 'object',
      properties: {
        a: { type: 'string' },
        b: { type: 'integer', description: 'num' },
      },
    });
  });

  it('replays signed native carriers verbatim (dropping usage) and falls back to canonical blocks after host edits', () => {
    const msg: ModelAssistantMessage = {
      role: 'assistant',
      content: 'Writing.',
      toolCalls: [{ id: 't1', name: 'write_file', input: { path: 'x', content: 'data' } }],
    };
    const nativeBlocks = [
      { type: 'thinking', thinking: 'private', signature: 'sig-opaque' },
      { type: 'text', text: 'Writing.' },
      { type: 'tool_use', id: 't1', name: `${TOOL_PREFIX}write_file`, input: { path: 'x', content: 'data' } },
    ];
    msg.replayCarrier = {
      type: CARRIER_TYPE,
      version: 1,
      projection: projectionOf(msg),
      messages: [
        {
          id: 'msg_1',
          role: 'assistant',
          content: nativeBlocks,
          usage: { input_tokens: 180_000, output_tokens: 500 },
          stop_reason: 'tool_use',
        },
      ],
    };

    const history: ModelMessage[] = [
      { role: 'user', content: 'write' },
      msg,
      { role: 'tool', toolCallId: 't1', content: 'ok' },
    ];
    const original = structuredClone(history);

    const replayed = prepareHistory('', history, new Set(['write_file']));
    expect(replayed.frames[1]?.message.content).toEqual(nativeBlocks);
    // Local usage metadata is stripped on replay so compression doesn't trip native's local size gate.
    expect(replayed.frames[1]?.message.usage).toBeUndefined();
    expect(history).toEqual(original);

    // Host edit invalidates carrier projection -> rebuilds canonical visible blocks without stale thinking.
    const edited: ModelMessage[] = [
      { role: 'user', content: 'write' },
      { ...msg, content: 'Edited by host' },
      { role: 'tool', toolCallId: 't1', content: 'ok' },
    ];
    const rebuilt = prepareHistory('', edited, new Set(['write_file']));
    expect(rebuilt.frames[1]?.message.content).toEqual([
      { type: 'text', text: 'Edited by host' },
      { type: 'tool_use', id: 't1', name: `${TOOL_PREFIX}write_file`, input: { path: 'x', content: 'data' } },
    ]);

    // Unoffered tool calls keep their literal name instead of getting the MCP prefix.
    const unofferedHistory: ModelMessage[] = [
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          { id: 't1', name: 'mcp__other__tool', input: {} },
          { id: 't2', name: 'write_file', input: {} },
        ],
      },
      { role: 'tool', toolCallId: 't1', content: 'err', isError: true },
      { role: 'tool', toolCallId: 't2', content: 'ok' },
    ];
    const unoffered = prepareHistory('', unofferedHistory, new Set(['write_file']));
    const toolNames = (unoffered.frames[1]?.message.content ?? []).map((b) => b.name);
    expect(toolNames).toEqual(['mcp__other__tool', `${TOOL_PREFIX}write_file`]);
  });

  it('maps foreign tool IDs deterministically while keeping valid IDs and call/result pairs intact', () => {
    const ids = ['terminal:42', 'terminal/42', 'terminal_42', 'toolu_01Abc-DEF_123'];
    const history: ModelMessage[] = [
      { role: 'user', content: 'run' },
      {
        role: 'assistant',
        content: 'Running.',
        toolCalls: ids.map((id) => ({ id, name: 'read_file', input: { marker: id } })),
      },
      ...ids.map((id): ModelMessage => ({ role: 'tool', toolCallId: id, content: `res for ${id}` })),
    ];
    const original = structuredClone(history);
    const { frames } = prepareHistory('Keep terminal:42 literal.', history, new Set(['read_file']));

    const calls = frames[1]?.message.content.filter((b) => b.type === 'tool_use') ?? [];
    const results = frames[2]?.message.content.filter((b) => b.type === 'tool_result') ?? [];
    const callIds = calls.map((c) => c.id as string);
    const resultIds = results.map((r) => r.tool_use_id as string);

    expect(callIds).toEqual(resultIds);
    expect(new Set(callIds).size).toBe(ids.length);
    for (const id of callIds) expect(id).toMatch(/^[a-zA-Z0-9_-]+$/);
    // Valid IDs stayed unchanged.
    expect(callIds[2]).toBe('terminal_42');
    expect(callIds[3]).toBe('toolu_01Abc-DEF_123');
    // Payload text and source history were not modified.
    expect((calls[0]?.input as { marker?: string } | undefined)?.marker).toBe('terminal:42');
    expect(results[0]?.content).toBe('res for terminal:42');
    expect(history).toEqual(original);
  });

  it('handles base64 and remote image_url blocks safely and rejects invalid URLs', () => {
    const blocks = contentBlocks([
      { type: 'image_url', url: 'data:image/png;base64,AAAA' },
      { type: 'image_url', url: 'https://example.com/pic.png' },
    ]);
    expect(blocks[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'AAAA' },
    });
    expect(blocks[1]?.type).toBe('text');
    expect(String(blocks[1]?.text)).toContain('https://example.com/pic.png');

    expect(() => contentBlocks([{ type: 'image_url', url: 'file:///etc/passwd' }])).toThrow(
      RequestRejectedError,
    );
  });

  it('derives a deterministic UUID v4 session id per conversation and rejects assistant prefill', () => {
    const a = prepareHistory('sys', [{ role: 'user', content: 'hello' }]);
    const b = prepareHistory('sys', [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'next' },
    ]);
    const c = prepareHistory('sys', [{ role: 'user', content: 'different' }]);

    const idA = conversationSessionId(a.system, a.frames);
    const idB = conversationSessionId(b.system, b.frames);
    const idC = conversationSessionId(c.system, c.frames);
    expect(idA).toBe(idB);
    expect(idA).not.toBe(idC);
    expect(idA).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    expect(() =>
      prepareHistory('', [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'prefill' },
      ]),
    ).toThrow(RequestRejectedError);
  });
});
