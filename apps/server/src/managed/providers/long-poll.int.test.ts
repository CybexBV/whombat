/**
 * The runner's long polls are held until work or the wait ends, and leave nothing behind (MR-30). Regression for the
 * managed runtime's memory growth: the request's own `close` event (fired once its body was read) aborted every poll
 * at once, so the runner's sign-in executor polled in a tight loop, and each poll's waiter stayed in the bridge.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { useTestServer } from '../../test/harness';
import { providerLogins } from './service';

const root = mkdtempSync(join(tmpdir(), 'wb-long-poll-'));
const t = useTestServer({
  listen: true,
  env: { WHOMBAT_CREDENTIALS_ROOT: root, WHOMBAT_SIGNIN_EXECUTOR: 'runner' },
});
const AUTH = { authorization: 'Bearer dev-runner-token', 'content-type': 'application/json' };

const post = (path: string, body: unknown, signal?: AbortSignal) =>
  fetch(`${t.baseUrl}/internal/runner${path}`, {
    method: 'POST',
    headers: AUTH,
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

describe('runner long polls', () => {
  it('a sign-in poll and a claim poll are each held for their wait, and leave no waiter behind', async () => {
    const bridge = providerLogins(t.services).bridge;
    expect(bridge).not.toBeNull();
    let started = Date.now();
    const res = await post('/signin/poll', { waitMs: 300 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ requests: [] });
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(bridge?.waiting).toBe(0);

    started = Date.now();
    const claim = await post('/claim', { runnerId: 'rnr_longpoll', providers: ['claude'], waitMs: 300 });
    expect(claim.status).toBe(200);
    expect(await claim.json()).toEqual({ dispatch: null });
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });

  it('a poll the runner hangs up on ends at once, and several in a row leave nothing behind', async () => {
    const bridge = providerLogins(t.services).bridge;
    for (let i = 0; i < 3; i++) {
      const ac = new AbortController();
      const pending = post('/signin/poll', { waitMs: 20_000 }, ac.signal).catch(() => null);
      // Hang up only once the server holds the poll, so the hang-up is the thing that ends it.
      await vi.waitFor(() => expect(bridge?.waiting).toBeGreaterThan(0), { interval: 5 });
      ac.abort();
      await pending;
      // The server sees each hang-up shortly after.
      await vi.waitFor(() => expect(bridge?.waiting).toBe(0), { interval: 5 });
    }
  });
});
