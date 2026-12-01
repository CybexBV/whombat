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
import { AUTH_STORE_FILE } from './auth-store.js';
import { ChatGptCodexModelTransport, WHOMBAT_CODEX_ORIGINATOR } from './transport.js';

const NOW_MS = Date.parse('2026-11-30T18:00:00Z');
const NOW_SEC = Math.floor(NOW_MS / 1000);
const servers: FakeHttpServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

async function makeProfile(accessToken: string, refreshToken = 'rt_1'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'digger-chatgpt-transport-'));
  dirs.push(dir);
  await writeFile(
    join(dir, AUTH_STORE_FILE),
    JSON.stringify({
      version: 1,
      providers: {
        'openai-codex': {
          auth_mode: 'chatgpt',
          last_refresh: '2026-11-30T17:30:00Z',
          tokens: { access_token: accessToken, refresh_token: refreshToken },
        },
      },
    }),
    { mode: 0o600 },
  );
  return dir;
}

describe('ChatGptCodexModelTransport', () => {
  it('sends Whombat originator, account/residency headers, priority tier, streams text/tools/usage, and emits rate limits', async () => {
    const token = makeJwt({
      exp: NOW_SEC + 3600,
      'https://api.openai.com/auth': {
        chatgpt_account_id: 'acct_whombat_1',
        chatgpt_data_residency: 'eu',
      },
    });
    const profileDir = await makeProfile(token);

    const server = await startFakeHttpServer((_req, res) => {
      writeSseResponse(
        res,
        [
          { type: 'response.created', response: { id: 'resp_codex_1', status: 'in_progress' } },
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { type: 'message', id: 'msg_c1', role: 'assistant', status: 'in_progress', content: [] },
          },
          { type: 'response.output_text.delta', output_index: 0, delta: 'Hi from ChatGPT!' },
          {
            type: 'response.output_item.done',
            output_index: 0,
            item: {
              type: 'message',
              id: 'msg_c1',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Hi from ChatGPT!', annotations: [] }],
            },
          },
          {
            type: 'response.output_item.added',
            output_index: 1,
            item: {
              type: 'function_call',
              id: 'fc_c1',
              call_id: 'call_c1',
              name: 'check_status',
              arguments: '',
              status: 'in_progress',
            },
          },
          { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"host":"nas"}' },
          {
            type: 'response.output_item.done',
            output_index: 1,
            item: {
              type: 'function_call',
              id: 'fc_c1',
              call_id: 'call_c1',
              name: 'check_status',
              arguments: '{"host":"nas"}',
              status: 'completed',
            },
          },
          {
            type: 'response.completed',
            response: {
              id: 'resp_codex_1',
              status: 'completed',
              output: [],
              usage: {
                input_tokens: 600,
                input_tokens_details: { cached_tokens: 400 },
                output_tokens: 55,
                output_tokens_details: { reasoning_tokens: 12 },
                total_tokens: 655,
              },
            },
          },
        ],
        {
          'x-codex-primary-used-percent': '25',
          'x-codex-primary-window-minutes': '300',
          'x-codex-primary-reset-at': String(NOW_SEC + 7200),
        },
      );
    });
    servers.push(server);

    const transport = new ChatGptCodexModelTransport({
      profileDir,
      baseUrl: `${server.baseUrl}/backend-api/codex`,
      fast: true,
      sessionId: 'sess-chatgpt-1',
      now: () => NOW_MS,
    });

    const events: ModelEvent[] = [];
    for await (const ev of transport.stream({
      model: 'gpt-6-sol',
      system: 'You are Dusty.',
      effort: 'medium',
      tools: [
        {
          name: 'check_status',
          description: 'Check host status',
          inputSchema: { type: 'object', properties: { host: { type: 'string' } } },
        },
      ],
      messages: [{ role: 'user', content: 'Check nas' }],
    })) {
      events.push(ev);
    }

    const req = server.requests[0];
    expect(req?.path).toBe('/backend-api/codex/responses');
    expect(req?.headers.authorization).toBe(`Bearer ${token}`);
    expect(req?.headers.originator).toBe(WHOMBAT_CODEX_ORIGINATOR);
    expect(String(req?.headers['user-agent'])).toMatch(/^Whombat\//);
    expect(req?.headers['chatgpt-account-id']).toBe('acct_whombat_1');
    expect(req?.headers['x-openai-internal-codex-residency']).toBe('eu');
    expect(req?.headers['session-id']).toBe('sess-chatgpt-1');

    const body = req?.body as {
      service_tier?: string;
      instructions?: string;
      reasoning?: { effort: string };
      store?: boolean;
    };
    expect(body.store).toBe(false);
    expect(body.instructions).toBe('You are Dusty.');
    expect(body.service_tier).toBe('priority');
    expect(body.reasoning?.effort).toBe('medium');

    const rateLimit = events.find((e) => e.type === 'rate_limit');
    expect(rateLimit?.type).toBe('rate_limit');
    if (rateLimit?.type === 'rate_limit') {
      expect(rateLimit.reading.observation?.provider).toBe('codex');
      expect(rateLimit.reading.observation?.windows[0]).toMatchObject({
        kind: 'five_hour',
        usedPct: 25,
      });
    }

    const complete = events.find((e) => e.type === 'message_complete');
    expect(complete?.type).toBe('message_complete');
    if (complete?.type === 'message_complete') {
      expect(complete.stopReason).toBe('tool_use');
      expect(complete.message.toolCalls).toEqual([
        { id: 'call_c1|fc_c1', name: 'check_status', input: { host: 'nas' } },
      ]);
      expect(complete.usage).toEqual({
        inputTokens: 600,
        uncachedInputTokens: 200,
        outputTokens: 55,
        cacheReadTokens: 400,
        cacheWriteTokens: 0,
        reasoningTokens: 12,
      });
    }
  });

  it('refreshes once on 401 and retries, and maps 429 quota reset, 529, refusal, and abort', async () => {
    const firstToken = makeJwt({
      exp: NOW_SEC + 3600,
      'https://api.openai.com/auth': { chatgpt_account_id: 'a1' },
    });
    const refreshedToken = makeJwt({
      exp: NOW_SEC + 7200,
      'https://api.openai.com/auth': { chatgpt_account_id: 'a1' },
    });
    const profileDir = await makeProfile(firstToken, 'rt_first');

    const tokenServer = await startFakeHttpServer((_req, res) => {
      writeJsonResponse(res, 200, { access_token: refreshedToken, refresh_token: 'rt_second' });
    });
    servers.push(tokenServer);

    let call = 0;
    let releaseHold!: () => void;
    const hold = new Promise<void>((r) => {
      releaseHold = r;
    });
    let abortArrived!: () => void;
    const arrived = new Promise<void>((r) => {
      abortArrived = r;
    });

    const codexServer = await startFakeHttpServer(async (_req, res) => {
      call++;
      if (call === 1) {
        // First request gets 401 -> triggers refresh and retry.
        writeJsonResponse(res, 401, { error: { code: 'token_expired', message: 'Token expired' } });
      } else if (call === 2) {
        writeSseResponse(res, [
          { type: 'response.created', response: { id: 'resp_retry_ok' } },
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { type: 'message', id: 'm1', role: 'assistant', content: [] },
          },
          { type: 'response.output_text.delta', output_index: 0, delta: 'Recovered!' },
          {
            type: 'response.completed',
            response: {
              id: 'resp_retry_ok',
              status: 'completed',
              output: [],
              usage: { input_tokens: 10, output_tokens: 3 },
            },
          },
        ]);
      } else if (call === 3) {
        writeJsonResponse(
          res,
          429,
          {
            error: {
              code: 'usage_limit_reached',
              message: 'You have hit your ChatGPT usage limit.',
              resets_at: NOW_SEC + 3600,
            },
          },
          {
            'x-codex-primary-used-percent': '100',
            'x-codex-primary-window-minutes': '300',
            'x-codex-primary-reset-at': String(NOW_SEC + 3600),
          },
        );
      } else if (call === 4) {
        writeJsonResponse(res, 529, { error: { message: 'Service overloaded' } });
      } else if (call === 5) {
        writeSseResponse(res, [
          { type: 'response.created', response: { id: 'resp_ref' } },
          {
            type: 'response.incomplete',
            response: {
              id: 'resp_ref',
              status: 'incomplete',
              incomplete_details: { reason: 'content_filter' },
              output: [],
              usage: { input_tokens: 10, output_tokens: 0 },
            },
          },
        ]);
      } else {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_wait' } })}\n\n`);
        abortArrived();
        await hold;
        res.end();
      }
    });
    servers.push(codexServer);

    const transport = new ChatGptCodexModelTransport({
      profileDir,
      baseUrl: `${codexServer.baseUrl}/backend-api/codex`,
      tokenUrl: `${tokenServer.baseUrl}/oauth/token`,
      now: () => NOW_MS,
    });
    const req = { model: 'gpt-6-sol', messages: [{ role: 'user' as const, content: 'hi' }] };

    // Call 1 (401) -> refreshes token -> Call 2 (200) succeeds.
    const ok = await collectCompletion(transport.stream(req));
    expect(ok.text).toBe('Recovered!');
    expect(tokenServer.requests).toHaveLength(1);
    expect(codexServer.requests[1]?.headers.authorization).toBe(`Bearer ${refreshedToken}`);

    // Call 3: 429 quota limit with reset time + rate_limit event.
    const events429: ModelEvent[] = [];
    for await (const ev of transport.stream(req)) events429.push(ev);
    expect(events429.some((e) => e.type === 'rate_limit')).toBe(true);
    const err429 = events429.find((e) => e.type === 'error');
    expect(err429?.type === 'error' && err429.error).toMatchObject({
      code: 'rate_limit',
      statusCode: 429,
      credentialState: 'quota_exhausted',
      credentialUntil: '2026-11-30T19:00:00Z',
      retryable: false,
    });

    // Call 4: 529 overloaded.
    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'overloaded',
      statusCode: 529,
      credentialState: 'outage',
      retryable: true,
    });

    // Call 5: content_filter refusal.
    const refused = await collectCompletion(transport.stream(req));
    expect(refused.stopReason).toBe('refusal');

    // Call 6: Abort.
    const ac = new AbortController();
    const abortRun = collectCompletion(transport.stream({ ...req, signal: ac.signal }));
    await arrived;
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

async function collectEvents(events: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const out: ModelEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe('a reply that streams for longer than the timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const start = async (sse: ReturnType<typeof pacedSse>) => {
    const profileDir = await makeProfile(makeJwt({ exp: NOW_SEC + 3600 }));
    return collectEvents(
      new ChatGptCodexModelTransport({
        profileDir,
        baseUrl: 'http://127.0.0.1:9/backend-api/codex',
        fetch: sse.fetch,
        timeoutMs: 1000,
        now: () => NOW_MS,
      }).stream({ model: 'gpt-5.5', messages: [{ role: 'user', content: 'Write a long file' }] }),
    );
  };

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
});
