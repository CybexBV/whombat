import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { createFakeAi, type FakeAiAnswer } from './ai';

const body = <T>(a: FakeAiAnswer | null) => a?.body as T;

// The feature tests drive this fake's behaviour; here only that what it answers is what the contracts allow, so a
// contract change can't leave the fake world answering in an old shape.
describe('the fake AI side (fixtures and the fake managed world)', () => {
  it('answers in the contracts’ shapes: an install over time, a device-code sign-in, the sign-in console', async () => {
    let t = 1_000_000;
    const ai = createFakeAi({ now: () => t, installMs: 4_000, deviceCompletesAfterPolls: 1 });
    api.clients.list.response.parse(body(await ai.call('clients.list')));
    await ai.call('clients.install', { provider: 'claude' });
    t += 4_000;
    const done = body<{ clients: { state: string }[] }>(await ai.call('clients.list'));
    expect(done.clients[0]?.state).toBe('installed');
    api.clients.list.response.parse(done);

    const login = body<{ loginId: string }>(
      await ai.call('signins.loginStart', {}, {}, { provider: 'codex', authMode: 'chatgpt' }),
    );
    api.signins.loginStart.response.parse(login);
    await ai.call('signins.loginStatus', { loginId: login.loginId });

    const c = body<{ consoleId: string }>(
      await ai.call(
        'signins.consoleStart',
        {},
        {},
        { provider: 'claude', authMode: 'subscription_cli', cols: 80, rows: 24 },
      ),
    );
    await ai.call('signins.consoleWrite', { consoleId: c.consoleId }, {}, { seq: 1, data: 'abc123\r' });
    const end = body<{ console: { state: string } }>(
      await ai.call('signins.consoleRead', { consoleId: c.consoleId }, { cursor: 0, waitMs: 0 }),
    );
    expect(end.console.state).toBe('completed');
    api.signins.consoleRead.response.parse(end);
    api.signins.list.response.parse(body(await ai.call('signins.list')));
  });
});
