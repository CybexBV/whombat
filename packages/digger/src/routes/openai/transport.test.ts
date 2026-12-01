import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectCompletion, type ModelEvent, ModelTransportError } from '../../model/types.js';
import {
  type FakeHttpServer,
  startFakeHttpServer,
  writeJsonResponse,
  writeSseResponse,
} from '../shared/testing/fake-http.js';
import { pacedSse } from './testing/paced-sse.js';
import { OpenAiResponsesModelTransport } from './transport.js';

const NOW_MS = Date.parse('2026-11-30T18:00:00Z');
const servers: FakeHttpServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
});

describe('OpenAiResponsesModelTransport', () => {
  it('streams reasoning, text, tool calls, cache usage, and rate-limit headers via the Responses API', async () => {
    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(
        res,
        [
          { type: 'response.created', response: { id: 'resp_01', status: 'in_progress' } },
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { type: 'reasoning', id: 'rs_1', summary: [] },
          },
          { type: 'response.reasoning_summary_text.delta', output_index: 0, delta: 'Looking up weather.' },
          {
            type: 'response.output_item.done',
            output_index: 0,
            item: {
              type: 'reasoning',
              id: 'rs_1',
              summary: [{ type: 'summary_text', text: 'Looking up weather.' }],
              encrypted_content: 'enc_blob_1',
            },
          },
          {
            type: 'response.output_item.added',
            output_index: 1,
            item: { type: 'message', id: 'msg_1', role: 'assistant', status: 'in_progress', content: [] },
          },
          { type: 'response.output_text.delta', output_index: 1, delta: 'Checking ' },
          { type: 'response.output_text.delta', output_index: 1, delta: 'now.' },
          {
            type: 'response.output_item.done',
            output_index: 1,
            item: {
              type: 'message',
              id: 'msg_1',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Checking now.', annotations: [] }],
            },
          },
          {
            type: 'response.output_item.added',
            output_index: 2,
            item: {
              type: 'function_call',
              id: 'fc_1',
              call_id: 'call_weather',
              name: 'get_weather',
              arguments: '',
              status: 'in_progress',
            },
          },
          { type: 'response.function_call_arguments.delta', output_index: 2, delta: '{"city":' },
          { type: 'response.function_call_arguments.delta', output_index: 2, delta: '"Utrecht"}' },
          {
            type: 'response.output_item.done',
            output_index: 2,
            item: {
              type: 'function_call',
              id: 'fc_1',
              call_id: 'call_weather',
              name: 'get_weather',
              arguments: '{"city":"Utrecht"}',
              status: 'completed',
            },
          },
          {
            type: 'response.completed',
            response: {
              id: 'resp_01',
              status: 'completed',
              output: [],
              usage: {
                input_tokens: 1000,
                input_tokens_details: { cached_tokens: 750 },
                output_tokens: 80,
                output_tokens_details: { reasoning_tokens: 30 },
                total_tokens: 1080,
              },
            },
          },
        ],
        {
          'x-request-id': 'req_oai_01',
          'x-ratelimit-limit-requests': '500',
          'x-ratelimit-remaining-requests': '450',
          'x-ratelimit-reset-requests': '10s',
        },
      );
    });
    servers.push(server);

    const transport = new OpenAiResponsesModelTransport({
      apiKey: 'sk-openai-test',
      baseUrl: `${server.baseUrl}/v1`,
      promptCacheKey: 'session-123',
      now: () => NOW_MS,
    });

    const events: ModelEvent[] = [];
    for await (const ev of transport.stream({
      model: 'gpt-6-sol',
      system: 'Be concise.',
      effort: 'high',
      cache: { ttl: '1h' },
      tools: [
        {
          name: 'get_weather',
          description: 'Look up weather',
          inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
        },
      ],
      messages: [{ role: 'user', content: 'Weather in Utrecht?' }],
    })) {
      events.push(ev);
    }

    const req = server.requests[0];
    expect(req?.path).toBe('/v1/responses');
    expect(req?.headers.authorization).toBe('Bearer sk-openai-test');
    const body = req?.body as {
      model: string;
      store: boolean;
      stream: boolean;
      instructions: string;
      reasoning?: { effort: string; summary?: string };
      prompt_cache_key?: string;
      prompt_cache_retention?: string;
      tools?: Array<{ type: string; name: string }>;
    };
    expect(body.model).toBe('gpt-6-sol');
    expect(body.store).toBe(false);
    expect(body.stream).toBe(true);
    expect(body.instructions).toBe('Be concise.');
    expect(body.reasoning).toEqual({ effort: 'high', summary: 'auto' });
    expect(body.prompt_cache_key).toBe('session-123');
    expect(body.prompt_cache_retention).toBe('24h');
    expect(body.tools?.[0]).toMatchObject({ type: 'function', name: 'get_weather' });

    const complete = events.find((e) => e.type === 'message_complete');
    expect(complete?.type).toBe('message_complete');
    if (complete?.type === 'message_complete') {
      expect(complete.stopReason).toBe('tool_use');
      expect(complete.requestId).toBe('req_oai_01');
      expect(complete.message.toolCalls).toEqual([
        { id: 'call_weather|fc_1', name: 'get_weather', input: { city: 'Utrecht' } },
      ]);
      // OpenAI input_tokens (1000) includes cached_tokens (750) -> uncached is 250, total stays 1000.
      expect(complete.usage).toEqual({
        inputTokens: 1000,
        uncachedInputTokens: 250,
        outputTokens: 80,
        cacheReadTokens: 750,
        cacheWriteTokens: 0,
        reasoningTokens: 30,
      });
    }

    const rateLimit = events.find((e) => e.type === 'rate_limit');
    expect(rateLimit?.type === 'rate_limit' && rateLimit.reading.resetsAt).toBe('2026-11-30T18:00:10Z');
  });

  it('handles 401, 429 (quota & transient with reset), 529, refusal, and abort', async () => {
    let call = 0;
    const server = await startFakeHttpServer((_req, res) => {
      call++;
      if (call === 1) {
        writeJsonResponse(res, 401, {
          error: { code: 'invalid_api_key', message: 'Incorrect API key provided' },
        });
      } else if (call === 2) {
        writeJsonResponse(
          res,
          429,
          { error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } },
          { 'retry-after': '60' },
        );
      } else if (call === 3) {
        writeJsonResponse(res, 529, { error: { type: 'server_error', message: 'Engine overloaded' } });
      } else {
        writeSseResponse(res, [
          { type: 'response.created', response: { id: 'resp_ref', status: 'in_progress' } },
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { type: 'message', id: 'msg_r', role: 'assistant', status: 'in_progress', content: [] },
          },
          { type: 'response.refusal.delta', output_index: 0, delta: 'I cannot help with that request.' },
          {
            type: 'response.completed',
            response: {
              id: 'resp_ref',
              status: 'completed',
              output: [],
              usage: { input_tokens: 15, output_tokens: 8, total_tokens: 23 },
            },
          },
        ]);
      }
    });
    servers.push(server);

    const transport = new OpenAiResponsesModelTransport({
      apiKey: 'sk-openai-test',
      baseUrl: `${server.baseUrl}/v1`,
      now: () => NOW_MS,
    });
    const req = { model: 'gpt-6-sol', messages: [{ role: 'user' as const, content: 'hi' }] };

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'authentication_failed',
      statusCode: 401,
      credentialState: 'auth_revoked',
      retryable: false,
    });

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'rate_limit',
      statusCode: 429,
      credentialState: 'quota_exhausted',
      credentialUntil: '2026-11-30T18:01:00Z',
      retryable: false,
    });

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'overloaded',
      statusCode: 529,
      credentialState: 'outage',
      retryable: true,
    });

    const refused = await collectCompletion(transport.stream(req));
    expect(refused.stopReason).toBe('refusal');
    expect(refused.refusal).toContain('cannot help');
  });

  it('cancels an in-flight OpenAI Responses stream on AbortSignal', async () => {
    let releaseServer!: () => void;
    const hold = new Promise<void>((r) => {
      releaseServer = r;
    });
    let arrivedResolve!: () => void;
    const arrived = new Promise<void>((r) => {
      arrivedResolve = r;
    });

    const server = await startFakeHttpServer(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_abort' } })}\n\n`);
      arrivedResolve();
      await hold;
      res.end();
    });
    servers.push(server);

    const ac = new AbortController();
    const transport = new OpenAiResponsesModelTransport({
      apiKey: 'sk-openai-test',
      baseUrl: `${server.baseUrl}/v1`,
    });

    const run = collectCompletion(
      transport.stream({
        model: 'gpt-6-sol',
        messages: [{ role: 'user', content: 'wait' }],
        signal: ac.signal,
      }),
    );

    await arrived;
    ac.abort();
    try {
      await run;
      expect.unreachable('should have aborted');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelTransportError);
      expect((err as ModelTransportError).code).toBe('cancelled');
    } finally {
      releaseServer();
    }
  });
});

describe('the model that answered on the Responses API', () => {
  async function answeredModel(created: unknown, completed: unknown): Promise<string | null | undefined> {
    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(res, [
        { type: 'response.created', response: { id: 'resp_m', status: 'in_progress', model: created } },
        { type: 'response.output_text.delta', output_index: 0, delta: 'Done.' },
        {
          type: 'response.completed',
          response: {
            id: 'resp_m',
            status: 'completed',
            model: completed,
            output: [],
            usage: { input_tokens: 10, output_tokens: 2 },
          },
        },
      ]);
    });
    servers.push(server);
    const transport = new OpenAiResponsesModelTransport({
      apiKey: 'sk-openai-test',
      baseUrl: `${server.baseUrl}/v1`,
      now: () => NOW_MS,
    });
    const events: ModelEvent[] = [];
    for await (const ev of transport.stream({
      model: 'gpt-5.5',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      events.push(ev);
    }
    const complete = events.find((ev) => ev.type === 'message_complete');
    expect(complete).toBeDefined();
    return complete?.type === 'message_complete' ? complete.model : undefined;
  }

  it('reports the model the response names, the finished response’s name first', async () => {
    expect(await answeredModel('gpt-5.5', 'gpt-5.5-2026-10-01')).toBe('gpt-5.5-2026-10-01');
    expect(await answeredModel('gpt-5.5', undefined)).toBe('gpt-5.5');
    expect(await answeredModel(undefined, 'two words')).toBeUndefined();
    expect(await answeredModel(undefined, undefined)).toBeUndefined();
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
      new OpenAiResponsesModelTransport({
        apiKey: 'sk-test-key',
        baseUrl: 'http://127.0.0.1:9/v1',
        fetch: sse.fetch,
        timeoutMs: 1000,
        now: () => NOW_MS,
      }).stream({ model: 'gpt-5.5', messages: [{ role: 'user', content: 'Write a long file' }] }),
    );

  it('is not cut off while pieces keep arriving', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sse = pacedSse();
    const collected = start(sse);
    await sse.requested;
    sse.send({ type: 'response.created', response: { id: 'resp_long', status: 'in_progress' } });
    for (const piece of ['One ', 'two ', 'three ', 'four.']) {
      await vi.advanceTimersByTimeAsync(600);
      sse.send({ type: 'response.output_text.delta', output_index: 0, delta: piece });
    }
    await vi.advanceTimersByTimeAsync(600);
    sse.send({ type: 'response.completed', response: { id: 'resp_long', status: 'completed' } });
    sse.end();

    const events = await collected;
    expect(events.filter((e) => e.type === 'error')).toEqual([]);
    const complete = events.find((e) => e.type === 'message_complete');
    expect(complete?.type === 'message_complete' && complete.message.content).toBe('One two three four.');
  });

  it('times out after a silence as long as the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sse = pacedSse();
    const collected = start(sse);
    await sse.requested;
    sse.send({ type: 'response.created', response: { id: 'resp_quiet', status: 'in_progress' } });
    await vi.advanceTimersByTimeAsync(1001);

    const events = await collected;
    const error = events.find((e) => e.type === 'error');
    expect(error?.type === 'error' && error.error.code).toBe('timeout');
    expect(error?.type === 'error' && error.error.retryable).toBe(true);
  });
});
