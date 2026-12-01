import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectCompletion, type ModelEvent, ModelTransportError } from '../../model/types.js';
import { pacedSse } from '../openai/testing/paced-sse.js';
import {
  type FakeHttpServer,
  startFakeHttpServer,
  writeJsonResponse,
  writeSseResponse,
} from '../shared/testing/fake-http.js';
import { ChatCompletionsModelTransport } from './transport.js';

const NOW_MS = Date.parse('2026-11-30T18:00:00Z');
const servers: FakeHttpServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('ChatCompletionsModelTransport', () => {
  it('calls a local OpenAI-compatible endpoint without an API key and streams text, thinking, tools, and cache usage', async () => {
    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(res, [
        {
          id: 'chatcmpl_1',
          choices: [
            { index: 0, delta: { role: 'assistant', reasoning_content: 'Step 1.' }, finish_reason: null },
          ],
        },
        {
          id: 'chatcmpl_1',
          choices: [{ index: 0, delta: { content: 'Running ' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl_1',
          choices: [{ index: 0, delta: { content: 'tool.' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl_1',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_local_1',
                    type: 'function',
                    function: { name: 'ls', arguments: '{"dir":' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl_1',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '"."}' } }],
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl_1',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        },
        {
          id: 'chatcmpl_1',
          choices: [],
          usage: {
            prompt_tokens: 200,
            completion_tokens: 40,
            prompt_tokens_details: { cached_tokens: 120 },
            completion_tokens_details: { reasoning_tokens: 10 },
          },
        },
        '[DONE]',
      ]);
    });
    servers.push(server);

    const transport = new ChatCompletionsModelTransport({
      baseUrl: `${server.baseUrl}/v1`,
      now: () => NOW_MS,
    });

    const events: ModelEvent[] = [];
    for await (const ev of transport.stream({
      model: 'qwen3-coder:32b',
      system: 'Local assistant.',
      tools: [
        {
          name: 'ls',
          description: 'List directory',
          inputSchema: { type: 'object', properties: { dir: { type: 'string' } } },
        },
      ],
      messages: [
        { role: 'user', content: 'List files' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [{ id: 'call_prev|fc_long_item_id', name: 'ls', input: { dir: '/tmp' } }],
        },
        {
          role: 'tool',
          toolCallId: 'call_prev|fc_long_item_id',
          content: [
            { type: 'text', text: 'file.png' },
            { type: 'image', mediaType: 'image/png', data: 'AAAA' },
          ],
        },
      ],
    })) {
      events.push(ev);
    }

    const req = server.requests[0];
    expect(req?.path).toBe('/v1/chat/completions');
    // Local endpoint without API key sends no Authorization header.
    expect(req?.headers.authorization).toBeUndefined();

    const body = req?.body as {
      model: string;
      stream: boolean;
      stream_options?: { include_usage: boolean };
      messages: Array<{ role: string; tool_call_id?: string; content: unknown }>;
    };
    expect(body.model).toBe('qwen3-coder:32b');
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    // Tool call ID pipe suffix stripped, and image from tool result moved to trailing user turn.
    expect(body.messages.find((m) => m.role === 'tool')?.tool_call_id).toBe('call_prev');
    const trailingUser = body.messages[body.messages.length - 1];
    expect(trailingUser?.role).toBe('user');
    expect(Array.isArray(trailingUser?.content)).toBe(true);

    const complete = events.find((e) => e.type === 'message_complete');
    expect(complete?.type).toBe('message_complete');
    if (complete?.type === 'message_complete') {
      expect(complete.stopReason).toBe('tool_use');
      expect(complete.message.content).toBe('Running tool.');
      expect(complete.message.thinking).toBe('Step 1.');
      expect(complete.message.toolCalls).toEqual([{ id: 'call_local_1', name: 'ls', input: { dir: '.' } }]);
      expect(complete.usage).toEqual({
        inputTokens: 200,
        uncachedInputTokens: 80,
        outputTokens: 40,
        cacheReadTokens: 120,
        cacheWriteTokens: 0,
        reasoningTokens: 10,
      });
    }
  });

  it('reads apiKeyFile, handles 401/429/529/refusal, and aborts cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'digger-local-key-'));
    dirs.push(dir);
    const keyFile = join(dir, 'local-model.key');
    await writeFile(keyFile, 'local-secret-token\n', { mode: 0o600 });

    let call = 0;
    let releaseHold!: () => void;
    const hold = new Promise<void>((r) => {
      releaseHold = r;
    });
    let abortReady!: () => void;
    const ready = new Promise<void>((r) => {
      abortReady = r;
    });

    const server = await startFakeHttpServer(async (_req, res) => {
      call++;
      if (call === 1) {
        writeJsonResponse(res, 401, { error: { message: 'Invalid API key' } });
      } else if (call === 2) {
        writeJsonResponse(res, 429, { error: { message: 'Too many requests' } }, { 'retry-after': '15' });
      } else if (call === 3) {
        writeJsonResponse(res, 529, { error: { message: 'Model overloaded' } });
      } else if (call === 4) {
        writeSseResponse(res, [
          {
            id: 'chatcmpl_ref',
            choices: [
              { index: 0, delta: { refusal: 'Declined due to policy.' }, finish_reason: 'content_filter' },
            ],
          },
          '[DONE]',
        ]);
      } else {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({ id: 'h', choices: [{ index: 0, delta: { content: 'start' } }] })}\n\n`,
        );
        abortReady();
        await hold;
        res.end();
      }
    });
    servers.push(server);

    const transport = new ChatCompletionsModelTransport({
      baseUrl: `${server.baseUrl}/v1`,
      apiKeyFile: keyFile,
      now: () => NOW_MS,
    });
    const req = { model: 'llama-3.3-70b', messages: [{ role: 'user' as const, content: 'hi' }] };

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'authentication_failed',
      statusCode: 401,
      credentialState: 'auth_revoked',
    });
    expect(server.requests[0]?.headers.authorization).toBe('Bearer local-secret-token');

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'rate_limit',
      statusCode: 429,
      retryable: true,
      credentialUntil: '2026-11-30T18:00:15Z',
    });

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'overloaded',
      statusCode: 529,
      credentialState: 'outage',
      retryable: true,
    });

    const refused = await collectCompletion(transport.stream(req));
    expect(refused.stopReason).toBe('refusal');
    expect(refused.refusal).toContain('Declined');

    const ac = new AbortController();
    const abortRun = collectCompletion(transport.stream({ ...req, signal: ac.signal }));
    await ready;
    ac.abort();
    try {
      await abortRun;
      expect.unreachable('should abort');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelTransportError);
      expect((err as ModelTransportError).code).toBe('cancelled');
    } finally {
      releaseHold();
    }
  });
});

describe('the model that answered on a Chat Completions endpoint', () => {
  async function answeredModel(reply: (res: ServerResponse) => void) {
    const server = await startFakeHttpServer((_req, res) => reply(res));
    servers.push(server);
    const transport = new ChatCompletionsModelTransport({
      baseUrl: `${server.baseUrl}/v1`,
      now: () => NOW_MS,
    });
    const events: ModelEvent[] = [];
    for await (const ev of transport.stream({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] })) {
      events.push(ev);
    }
    const complete = events.find((ev) => ev.type === 'message_complete');
    expect(complete).toBeDefined();
    return complete?.type === 'message_complete' ? complete.model : undefined;
  }

  it('reports the model the chunks name, streamed or not, and nothing for a name that isn’t a model id', async () => {
    const chunk = (model: unknown, content: string, finish: string | null = null) => ({
      id: 'chatcmpl_m',
      model,
      choices: [{ index: 0, delta: { content }, finish_reason: finish }],
    });
    expect(
      await answeredModel((res) =>
        writeSseResponse(res, [
          chunk('example-org/coder-7b', 'Do'),
          chunk('example-org/coder-7b', 'ne.', 'stop'),
          '[DONE]',
        ]),
      ),
    ).toBe('example-org/coder-7b');
    expect(
      await answeredModel((res) =>
        writeSseResponse(res, [chunk('/models/coder 7b.gguf', 'Done.', 'stop'), '[DONE]']),
      ),
    ).toBeUndefined();
    expect(
      await answeredModel((res) =>
        writeJsonResponse(res, 200, {
          id: 'chatcmpl_json',
          model: 'llama3.3:70b',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }],
        }),
      ),
    ).toBe('llama3.3:70b');
  });
});

describe('tool calls a server streams without an id', () => {
  const toolChunk = (index: number, name: string, args: string, finish: string | null = null) => ({
    id: 'chatcmpl_noid',
    choices: [
      {
        index: 0,
        delta: { tool_calls: [{ index, type: 'function', function: { name, arguments: args } }] },
        finish_reason: finish,
      },
    ],
  });
  const moreArgs = (index: number, args: string) => ({
    id: 'chatcmpl_noid',
    choices: [
      { index: 0, delta: { tool_calls: [{ index, function: { arguments: args } }] }, finish_reason: null },
    ],
  });

  it('gets an id of its own in every reply of a turn, and one id for all of one call’s pieces', async () => {
    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(res, [
        toolChunk(0, 'Read', '{"path":'),
        moreArgs(0, '"a"}'),
        toolChunk(1, 'Read', '{"path":"b"}', 'tool_calls'),
        '[DONE]',
      ]);
    });
    servers.push(server);
    const transport = new ChatCompletionsModelTransport({
      baseUrl: `${server.baseUrl}/v1`,
      now: () => NOW_MS,
    });
    const request = {
      model: 'qwen3-coder:32b',
      messages: [{ role: 'user' as const, content: 'Read a and b' }],
    };

    const ids: string[] = [];
    for (let reply = 0; reply < 2; reply++) {
      const events: ModelEvent[] = [];
      for await (const ev of transport.stream(request)) events.push(ev);
      const calls = events.flatMap((e) => (e.type === 'tool_call' ? [e.call] : []));
      expect(calls.map((c) => c.input)).toEqual([{ path: 'a' }, { path: 'b' }]);
      const startIds = events.flatMap((e) => (e.type === 'tool_call_start' ? [e.id] : []));
      expect(startIds).toEqual(calls.map((c) => c.id));
      ids.push(...calls.map((c) => c.id));
    }
    expect(new Set(ids).size).toBe(4);
  });

  it('gets an id of its own when the server answers with one JSON reply', async () => {
    const server = await startFakeHttpServer((_req, res) => {
      writeJsonResponse(res, 200, {
        id: 'chatcmpl_json',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } }],
            },
            finish_reason: 'tool_calls',
          },
        ],
      });
    });
    servers.push(server);
    const transport = new ChatCompletionsModelTransport({
      baseUrl: `${server.baseUrl}/v1`,
      now: () => NOW_MS,
    });
    const request = { model: 'llama3.3:70b', messages: [{ role: 'user' as const, content: 'Read a' }] };

    const ids: string[] = [];
    for (let reply = 0; reply < 2; reply++) {
      const done = await collectCompletion(transport.stream(request));
      ids.push(...(done.message.toolCalls ?? []).map((c) => c.id));
    }
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('keeps an id the server gives, also when it arrives after the first piece', async () => {
    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(res, [
        toolChunk(0, 'Read', '{"path":'),
        {
          id: 'chatcmpl_noid',
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, id: 'call_from_server', function: { arguments: '"a"}' } }] },
              finish_reason: 'tool_calls',
            },
          ],
        },
        '[DONE]',
      ]);
    });
    servers.push(server);
    const transport = new ChatCompletionsModelTransport({
      baseUrl: `${server.baseUrl}/v1`,
      now: () => NOW_MS,
    });
    const done = await collectCompletion(
      transport.stream({ model: 'qwen3-coder:32b', messages: [{ role: 'user', content: 'Read a' }] }),
    );
    expect(done.message.toolCalls?.map((c) => c.id)).toEqual(['call_from_server']);
  });
});

async function collectEvents(events: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe('a reply that streams for longer than the timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const start = (sse: ReturnType<typeof pacedSse>) =>
    collectEvents(
      new ChatCompletionsModelTransport({
        baseUrl: 'http://127.0.0.1:9/v1',
        fetch: sse.fetch,
        timeoutMs: 1000,
        now: () => NOW_MS,
      }).stream({ model: 'qwen3-coder:32b', messages: [{ role: 'user', content: 'Write a long file' }] }),
    );
  const piece = (content: string, finish: string | null = null) => ({
    id: 'chatcmpl_long',
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  });

  it('is not cut off while pieces keep arriving', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sse = pacedSse();
    const collected = start(sse);
    await sse.requested;
    for (const text of ['One ', 'two ', 'three ', 'four.']) {
      sse.send(piece(text));
      await vi.advanceTimersByTimeAsync(600);
    }
    sse.send(piece('', 'stop'));
    sse.end();

    const events = await collected;
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    const complete = events.find((e) => e.type === 'message_complete');
    expect(complete?.type === 'message_complete' && complete.message.content).toBe('One two three four.');
  });

  it('is not cut off while only keep-alive comment lines arrive', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sse = pacedSse();
    const collected = start(sse);
    await sse.requested;
    sse.send(piece('Thinking it over. '));
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(600);
      sse.comment();
    }
    await vi.advanceTimersByTimeAsync(600);
    sse.send(piece('Done.', 'stop'));
    sse.end();

    const events = await collected;
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    const complete = events.find((e) => e.type === 'message_complete');
    expect(complete?.type === 'message_complete' && complete.message.content).toBe('Thinking it over. Done.');
  });

  it('times out after a silence as long as the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sse = pacedSse();
    const collected = start(sse);
    await sse.requested;
    sse.send(piece('Hello'));
    await vi.advanceTimersByTimeAsync(1001);

    const events = await collected;
    const error = events.find((e) => e.type === 'error');
    expect(error?.type === 'error' && error.error.code).toBe('timeout');
  });
});
