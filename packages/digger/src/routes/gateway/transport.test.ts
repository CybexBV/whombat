import { afterEach, describe, expect, it } from 'vitest';
import { GatewayConfigError } from '../../claude/env.js';
import { collectCompletion, type ModelEvent, ModelTransportError } from '../../model/types.js';
import {
  type FakeHttpServer,
  startFakeHttpServer,
  writeJsonResponse,
  writeSseResponse,
} from '../shared/testing/fake-http.js';
import { ChatGptGatewayModelTransport, validateChatGptGatewayOptions } from './transport.js';

const NOW_MS = Date.parse('2026-11-30T18:00:00Z');
const servers: FakeHttpServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
});

describe('ChatGptGatewayModelTransport', () => {
  it('validates loopback relay URL, normalizes /ai-gateway/codex to /v1, and rejects personal logins or non-loopback hosts', () => {
    expect(
      validateChatGptGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/codex',
        gatewayToken: 'wat_turn_123',
      }),
    ).toEqual({
      baseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
      token: 'wat_turn_123',
    });

    expect(() =>
      validateChatGptGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
        gatewayToken: 'wat_turn_123',
        profileDir: '/tmp/personal-profile',
      }),
    ).toThrow(GatewayConfigError);

    expect(() =>
      validateChatGptGatewayOptions({
        gatewayBaseUrl: 'https://fusebox.example.com:8317/ai-gateway/codex/v1',
        gatewayToken: 'wat_turn_123',
      }),
    ).toThrow(GatewayConfigError);

    expect(() =>
      validateChatGptGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/codex/v1',
        gatewayToken: '   ',
      }),
    ).toThrow(GatewayConfigError);
  });

  it('streams Responses through /ai-gateway/codex/v1/responses with turn token, suppresses personal rate limits, and handles Fusebox 429/503/529/refusal/abort', async () => {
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
        writeSseResponse(
          res,
          [
            { type: 'response.created', response: { id: 'resp_gw_1' } },
            {
              type: 'response.output_item.added',
              output_index: 0,
              item: { type: 'message', id: 'm_gw', role: 'assistant', content: [] },
            },
            { type: 'response.output_text.delta', output_index: 0, delta: 'Via Fusebox!' },
            {
              type: 'response.completed',
              response: {
                id: 'resp_gw_1',
                status: 'completed',
                output: [],
                usage: {
                  input_tokens: 300,
                  input_tokens_details: { cached_tokens: 200 },
                  output_tokens: 20,
                  total_tokens: 320,
                },
              },
            },
          ],
          {
            // Gateway turns must NOT forward rate-limit headers into personal subscription meters.
            'x-ratelimit-limit-requests': '100',
            'x-ratelimit-remaining-requests': '10',
          },
        );
      } else if (call === 2) {
        // Fusebox 429 pool exhaustion.
        writeJsonResponse(res, 429, {
          error: { message: 'all accounts for gpt-6-sol are rate limited; next available in 2949s' },
        });
      } else if (call === 3) {
        // Fusebox 503 restart.
        writeJsonResponse(res, 503, {
          error: { message: 'Fusebox is restarting; try again' },
        });
      } else if (call === 4) {
        // Relay 401 (expired turn token — does not mark a personal credential revoked).
        writeJsonResponse(res, 401, {
          error: { message: 'Whombat didn’t accept this key: it isn’t a running turn’s.' },
        });
      } else if (call === 5) {
        writeJsonResponse(res, 529, { error: { message: 'Upstream overloaded' } });
      } else if (call === 6) {
        // Mid-stream Fusebox restart cutoff.
        writeSseResponse(res, [
          { type: 'response.created', response: { id: 'resp_cut' } },
          { type: 'error', error: { message: 'Fusebox stopped before the answer was complete' } },
        ]);
      } else {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_hold' } })}\n\n`);
        abortReady();
        await hold;
        res.end();
      }
    });
    servers.push(server);

    const transport = new ChatGptGatewayModelTransport({
      gatewayBaseUrl: `${server.baseUrl}/ai-gateway/codex`,
      gatewayToken: 'whombat-pod',
      gatewayName: 'Fusebox',
      now: () => NOW_MS,
    });
    const req = { model: 'gpt-6-sol', messages: [{ role: 'user' as const, content: 'Hello' }] };

    // 1. Success through /ai-gateway/codex/v1/responses, no rate_limit events emitted.
    const events1: ModelEvent[] = [];
    for await (const ev of transport.stream(req)) events1.push(ev);
    expect(server.requests[0]?.path).toBe('/ai-gateway/codex/v1/responses');
    expect(server.requests[0]?.headers.authorization).toBe('Bearer whombat-pod');
    expect(server.requests[0]?.headers.originator).toBeUndefined();
    expect(server.requests[0]?.headers['chatgpt-account-id']).toBeUndefined();
    expect(
      (server.requests[0]?.body as { service_tier?: unknown } | undefined)?.service_tier,
    ).toBeUndefined();
    expect(events1.some((e) => e.type === 'rate_limit')).toBe(false);
    const complete1 = events1.find((e) => e.type === 'message_complete');
    expect(complete1?.type === 'message_complete' && complete1.usage).toEqual({
      inputTokens: 300,
      uncachedInputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 200,
      cacheWriteTokens: 0,
    });

    // 2. Fusebox 429 pool exhaustion -> quota_exhausted with exact reset ISO.
    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'rate_limit',
      statusCode: 429,
      credentialState: 'quota_exhausted',
      credentialUntil: '2026-11-30T18:49:09Z',
      retryable: false,
    });

    // 3. Fusebox 503 restarting -> retryable outage.
    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'server_error',
      statusCode: 503,
      credentialState: 'outage',
      retryable: true,
    });

    // 4. Relay 401 -> authentication_failed without tainting personal credential state.
    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'authentication_failed',
      statusCode: 401,
      credentialState: null,
      retryable: false,
    });

    // 5. 529 overloaded -> retryable outage.
    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'overloaded',
      statusCode: 529,
      credentialState: 'outage',
      retryable: true,
    });

    // 6. Mid-stream Fusebox cutoff -> retryable outage.
    await expect(collectCompletion(transport.stream(req))).rejects.toMatchObject({
      code: 'server_error',
      credentialState: 'outage',
      retryable: true,
    });

    // 7. Abort.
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
