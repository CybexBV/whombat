import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
import { buildAnthropicParams } from './convert.js';
import { AnthropicApiModelTransport } from './transport.js';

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

describe('AnthropicApiModelTransport', () => {
  it('places up to 4 prompt-cache breakpoints, adaptive thinking/effort, and reads apiKeyFile', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'digger-anthropic-key-'));
    dirs.push(dir);
    const keyFile = join(dir, 'api-key');
    await writeFile(keyFile, 'sk-ant-test-key-from-file\n', { mode: 0o600 });

    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(
        res,
        [
          {
            type: 'message_start',
            message: {
              id: 'msg_01',
              type: 'message',
              role: 'assistant',
              model: 'claude-opus-5-5',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: {
                input_tokens: 120,
                output_tokens: 0,
                cache_creation_input_tokens: 300,
                cache_read_input_tokens: 900,
              },
            },
          },
          { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Checking ' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'files.' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig_abc' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } },
          { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'world!' } },
          { type: 'content_block_stop', index: 1 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 45, output_tokens_details: { thinking_tokens: 15 } },
          },
          { type: 'message_stop' },
        ],
        {
          'request-id': 'req_anthropic_01',
          'anthropic-ratelimit-requests-limit': '50',
          'anthropic-ratelimit-requests-remaining': '40',
          'anthropic-ratelimit-requests-reset': '2026-11-30T18:01:00Z',
        },
      );
    });
    servers.push(server);

    const transport = new AnthropicApiModelTransport({
      apiKeyFile: keyFile,
      baseUrl: server.baseUrl,
      now: () => NOW_MS,
    });

    const events: ModelEvent[] = [];
    for await (const ev of transport.stream({
      model: 'claude-opus-5-5',
      system: 'You are Dusty.',
      effort: 'high',
      cache: { ttl: '1h' },
      tools: [
        {
          name: 'read_file',
          description: 'Read a file',
          inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
      ],
      messages: [
        { role: 'user', content: 'First message' },
        { role: 'assistant', content: 'First answer' },
        { role: 'user', content: 'Second message' },
      ],
    })) {
      events.push(ev);
    }

    const req = server.requests[0];
    expect(req?.path).toBe('/v1/messages');
    expect(req?.headers.authorization).toBe('Bearer sk-ant-test-key-from-file');
    // Never spoofs Claude Code headers or OAuth beta flags on the API key route.
    expect(req?.headers['x-app']).toBeUndefined();
    expect(req?.headers['anthropic-beta']).toBeUndefined();

    const body = req?.body as {
      thinking?: unknown;
      output_config?: unknown;
      temperature?: unknown;
      tools?: Array<{ cache_control?: unknown }>;
      system?: Array<{ cache_control?: unknown }>;
      messages?: Array<{ content: Array<{ cache_control?: unknown }> }>;
    };
    expect(body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(body.output_config).toEqual({ effort: 'high' });
    expect(body.temperature).toBeUndefined();
    expect(body.tools?.[0]?.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
    expect(body.system?.[0]?.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });

    // Count total cache_control breakpoints across tools, system, and messages (at most 4).
    const messageMarks = (body.messages ?? []).flatMap((m) =>
      m.content.filter((b) => Boolean(b.cache_control)),
    );
    expect(messageMarks).toHaveLength(2);

    const textDeltas = events.filter((e) => e.type === 'text_delta').map((e) => e.text);
    const thinkingDeltas = events.filter((e) => e.type === 'thinking_delta').map((e) => e.text);
    expect(textDeltas).toEqual(['Hello ', 'world!']);
    expect(thinkingDeltas).toEqual(['Checking ', 'files.']);

    const rateLimit = events.find((e) => e.type === 'rate_limit');
    expect(rateLimit?.type === 'rate_limit' && rateLimit.reading.resetsAt).toBe('2026-11-30T18:01:00Z');

    const complete = events.find((e) => e.type === 'message_complete');
    expect(complete?.type).toBe('message_complete');
    if (complete?.type === 'message_complete') {
      expect(complete.stopReason).toBe('end_turn');
      expect(complete.requestId).toBe('req_anthropic_01');
      expect(complete.usage).toEqual({
        inputTokens: 1320,
        uncachedInputTokens: 120,
        outputTokens: 45,
        cacheReadTokens: 900,
        cacheWriteTokens: 300,
        reasoningTokens: 15,
      });
      // Preserves signed thinking block for lossless replay.
      expect(Array.isArray(complete.message.content)).toBe(true);
    }
  });

  it('streams tool calls and marks malformed tool arguments as unparsed', async () => {
    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(res, [
        {
          type: 'message_start',
          message: {
            id: 'msg_02',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5-5',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 50, output_tokens: 0 },
          },
        },
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: {} },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"path":' },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '"a.ts"}' },
        },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'toolu_bad', name: 'write_file', input: {} },
        },
        {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"cut":' },
        },
        { type: 'content_block_stop', index: 1 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { output_tokens: 30 },
        },
        { type: 'message_stop' },
      ]);
    });
    servers.push(server);

    const transport = new AnthropicApiModelTransport({ apiKey: 'sk-ant-test', baseUrl: server.baseUrl });
    const completion = await collectCompletion(
      transport.stream({
        model: 'claude-sonnet-5-5',
        messages: [{ role: 'user', content: 'read a.ts' }],
      }),
    );

    expect(completion.stopReason).toBe('tool_use');
    expect(completion.toolCalls).toEqual([
      { id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } },
      { id: 'toolu_bad', name: 'write_file', input: {}, rawArguments: '{"cut":', unparsed: true },
    ]);
  });

  it('maps 401, 429 with reset, 529 overloaded, and in-stream refusal accurately', async () => {
    let call = 0;
    const server = await startFakeHttpServer((_req, res) => {
      call++;
      if (call === 1) {
        writeJsonResponse(res, 401, {
          error: { type: 'authentication_error', message: 'invalid x-api-key' },
        });
      } else if (call === 2) {
        writeJsonResponse(
          res,
          429,
          { error: { type: 'rate_limit_error', message: 'Rate limit exceeded' } },
          { 'retry-after': '120' },
        );
      } else if (call === 3) {
        writeJsonResponse(res, 529, { error: { type: 'overloaded_error', message: 'Overloaded' } });
      } else if (call === 4) {
        // Mid-stream SSE error event (SDK throws APIError with status=undefined).
        writeSseResponse(res, [
          {
            type: 'message_start',
            message: {
              id: 'msg_err',
              type: 'message',
              role: 'assistant',
              model: 'claude-sonnet-5-5',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 15, output_tokens: 0 },
            },
          },
          { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded mid-stream' } },
        ]);
      } else if (call === 5) {
        writeJsonResponse(res, 400, {
          error: { type: 'invalid_request_error', message: 'Output blocked by content_filter.' },
        });
      } else {
        writeSseResponse(res, [
          {
            type: 'message_start',
            message: {
              id: 'msg_ref',
              type: 'message',
              role: 'assistant',
              model: 'claude-sonnet-5-5',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 20, output_tokens: 0 },
            },
          },
          {
            type: 'message_delta',
            delta: {
              stop_reason: 'refusal',
              stop_sequence: null,
              stop_details: { explanation: 'Safety filter refused this request.' },
            },
            usage: { output_tokens: 5 },
          },
          { type: 'message_stop' },
        ]);
      }
    });
    servers.push(server);

    const transport = new AnthropicApiModelTransport({
      apiKey: 'sk-ant-test',
      baseUrl: server.baseUrl,
      now: () => NOW_MS,
    });
    const req = { model: 'claude-sonnet-5-5', messages: [{ role: 'user' as const, content: 'hi' }] };

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'authentication_failed',
      statusCode: 401,
      credentialState: 'auth_revoked',
      retryable: false,
    });

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'rate_limit',
      statusCode: 429,
      retryable: true,
      credentialUntil: '2026-11-30T18:02:00Z',
    });

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'overloaded',
      statusCode: 529,
      credentialState: 'outage',
      retryable: true,
    });

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'overloaded',
      credentialState: 'outage',
      retryable: true,
    });

    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'request_rejected',
      statusCode: 400,
      credentialState: null,
      retryable: false,
    });

    const refused = await collectCompletion(transport.stream(req));
    expect(refused.stopReason).toBe('refusal');
    expect(refused.refusal).toContain('Safety filter refused');
    expect(refused.toolCalls).toEqual([]);
  });

  it('cancels an in-flight stream cleanly on AbortSignal', async () => {
    let releaseServer!: () => void;
    const serverHolding = new Promise<void>((resolve) => {
      releaseServer = resolve;
    });
    let requestArrived!: () => void;
    const arrived = new Promise<void>((resolve) => {
      requestArrived = resolve;
    });

    const server = await startFakeHttpServer(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `event: message_start\ndata: ${JSON.stringify({
          type: 'message_start',
          message: {
            id: 'msg_hold',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5-5',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 0 },
          },
        })}\n\n`,
      );
      requestArrived();
      await serverHolding;
      res.end();
    });
    servers.push(server);

    const ac = new AbortController();
    const transport = new AnthropicApiModelTransport({ apiKey: 'sk-ant-test', baseUrl: server.baseUrl });

    const run = collectCompletion(
      transport.stream({
        model: 'claude-sonnet-5-5',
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
      expect((err as ModelTransportError).retryable).toBe(false);
    } finally {
      releaseServer();
    }
  });

  it('respects oneShot cache mode and budget thinking on Haiku 4.5', () => {
    const params = buildAnthropicParams({
      model: 'claude-haiku-4-5-20251001',
      system: 'Summarize.',
      effort: 'low',
      cache: { oneShot: true },
      messages: [{ role: 'user', content: 'long text' }],
    });
    expect(params.thinking).toEqual({ type: 'enabled', budget_tokens: 2048, display: 'summarized' });
    const msgContent = params.messages[0]?.content;
    expect(Array.isArray(msgContent) && msgContent.some((b) => 'cache_control' in b && b.cache_control)).toBe(
      false,
    );
  });
});

describe('the model that answered on the Anthropic API', () => {
  async function answeredModel(named: unknown): Promise<string | null | undefined> {
    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(res, [
        {
          type: 'message_start',
          message: {
            id: 'msg_model',
            type: 'message',
            role: 'assistant',
            model: named,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 12, output_tokens: 0 },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 2 },
        },
        { type: 'message_stop' },
      ]);
    });
    servers.push(server);
    const transport = new AnthropicApiModelTransport({ apiKey: 'sk-ant-test', baseUrl: server.baseUrl });
    const events: ModelEvent[] = [];
    for await (const ev of transport.stream({
      model: 'sonnet',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      events.push(ev);
    }
    const complete = events.find((ev) => ev.type === 'message_complete');
    expect(complete).toBeDefined();
    return complete?.type === 'message_complete' ? complete.model : undefined;
  }

  it('reports the model named in the stream’s first event, and nothing when it names no real model', async () => {
    expect(await answeredModel('claude-sonnet-5-5')).toBe('claude-sonnet-5-5');
    expect(await answeredModel('not a model')).toBeUndefined();
    expect(await answeredModel('')).toBeUndefined();
    expect(await answeredModel(42)).toBeUndefined();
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
      new AnthropicApiModelTransport({
        apiKey: 'sk-ant-test-key',
        baseUrl: 'http://127.0.0.1:9',
        fetch: sse.fetch,
        timeoutMs: 1000,
        now: () => NOW_MS,
      }).stream({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'Write a long file' }] }),
    );
  const messageStart = {
    type: 'message_start',
    message: {
      id: 'msg_long',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 0 },
    },
  };

  it('is not cut off while pieces keep arriving', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sse = pacedSse();
    const collected = start(sse);
    await sse.requested;
    sse.send(messageStart);
    sse.send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    for (const piece of ['One ', 'two ', 'three ', 'four.']) {
      await vi.advanceTimersByTimeAsync(600);
      sse.send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
    }
    await vi.advanceTimersByTimeAsync(600);
    sse.send({ type: 'content_block_stop', index: 0 });
    sse.send({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 4 },
    });
    sse.send({ type: 'message_stop' });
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
    sse.send(messageStart);
    await vi.advanceTimersByTimeAsync(1001);

    const events = await collected;
    const error = events.find((e) => e.type === 'error');
    expect(error?.type === 'error' && error.error.code).toBe('timeout');
  });
});
