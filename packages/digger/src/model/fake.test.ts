import { describe, expect, it } from 'vitest';
import {
  collectCompletion,
  FakeModelTransport,
  fakeErrorReply,
  fakeTextReply,
  fakeToolCallReply,
  type ModelEvent,
  ModelTransportError,
} from './index.js';

describe('FakeModelTransport and collectCompletion', () => {
  it('streams text deltas, cache usage, rate-limit readings, and records request snapshots', async () => {
    const transport = new FakeModelTransport([
      fakeTextReply(['Hello, ', 'world!'], {
        thinking: 'Planning response',
        usage: { uncachedInputTokens: 20, cacheReadTokens: 100, cacheWriteTokens: 15, outputTokens: 8 },
        rateLimits: [
          { window: 'five_hour', overageStatus: 'allowed', usingOverage: false, utilization: 0.42 },
        ],
        requestId: 'req_fake_001',
      }),
    ]);

    const request = {
      model: 'claude-sonnet-5-5[1m]',
      system: 'Be concise.',
      messages: [{ role: 'user' as const, content: 'Say hi' }],
      effort: 'low' as const,
      cache: { ttl: '5m' as const },
    };

    const events: ModelEvent[] = [];
    for await (const ev of transport.stream(request)) events.push(ev);

    expect(events.map((e) => e.type)).toEqual([
      'rate_limit',
      'thinking_delta',
      'text_delta',
      'text_delta',
      'message_complete',
    ]);
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.request.model).toBe('claude-sonnet-5-5[1m]');
    expect(transport.requests[0]?.request.effort).toBe('low');

    const replay = new FakeModelTransport([events]);
    const done = await collectCompletion(replay.stream(request));
    expect(done.text).toBe('Hello, world!');
    expect(done.thinking).toBe('Planning response');
    expect(done.stopReason).toBe('end_turn');
    expect(done.usage.inputTokens).toBe(135);
    expect(done.usage.cacheReadTokens).toBe(100);
    expect(done.usage.cacheWriteTokens).toBe(15);
    expect(done.rateLimits).toHaveLength(1);
    expect(done.requestId).toBe('req_fake_001');
  });

  it('streams tool calls and throws ModelTransportError with credential state on error', async () => {
    const transport = new FakeModelTransport([
      fakeToolCallReply([{ id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }]),
      fakeErrorReply({
        message: 'Plan limit reached',
        code: 'extra_usage_blocked',
        statusCode: 429,
        retryable: false,
        credentialState: 'quota_exhausted',
        credentialUntil: '2030-01-01T00:00:00Z',
      }),
    ]);

    const first = await collectCompletion(
      transport.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'read' }] }),
    );
    expect(first.stopReason).toBe('tool_use');
    expect(first.toolCalls).toEqual([{ id: 'toolu_1', name: 'read_file', input: { path: 'a.txt' } }]);

    await expect(
      collectCompletion(
        transport.stream({ model: 'sonnet', messages: [{ role: 'user', content: 'again' }] }),
      ),
    ).rejects.toMatchObject({
      name: 'ModelTransportError',
      code: 'extra_usage_blocked',
      statusCode: 429,
      retryable: false,
      credentialState: 'quota_exhausted',
      credentialUntil: '2030-01-01T00:00:00Z',
    });
  });

  it('cancels waiting scripted streams via AbortSignal without sleeping', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const transport = new FakeModelTransport([fakeTextReply('never', { waitFor: gate })]);
    const ac = new AbortController();

    const pending = collectCompletion(
      transport.stream({
        model: 'sonnet',
        messages: [{ role: 'user', content: 'hi' }],
        signal: ac.signal,
      }),
    );
    ac.abort();

    try {
      await pending;
      expect.unreachable('should have aborted');
    } catch (err) {
      expect(err).toBeInstanceOf(ModelTransportError);
      expect((err as ModelTransportError).code).toBe('cancelled');
    } finally {
      release();
    }
    expect(transport.requests[0]?.aborted).toBe(true);
  });
});
