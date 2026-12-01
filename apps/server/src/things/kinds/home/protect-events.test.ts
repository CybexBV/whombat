/**
 * Following Protect's event stream without a database: a dead connection is noticed by its unanswered ping, and a
 * failed check after a new credential is logged instead of ending the process.
 */
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emitConnectionLifecycle } from '../../../connections/lifecycle';
import { Housekeeping } from '../../../lib/housekeeping';
import type { Services } from '../../../services';
import { keepAlive, ProtectEventStreams } from './protect-events';

class FakeSocket extends EventEmitter {
  pings = 0;
  terminated = 0;
  ping(): void {
    this.pings += 1;
  }
  terminate(): void {
    this.terminated += 1;
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe('keeping the Protect stream alive', () => {
  it('pings, keeps a socket that answers, and ends one that stops answering', () => {
    vi.useFakeTimers();
    const ws = new FakeSocket();
    const stop = keepAlive(ws as never, 1_000);
    vi.advanceTimersByTime(1_000);
    expect(ws.pings).toBe(1);
    ws.emit('pong');
    vi.advanceTimersByTime(1_000);
    expect(ws.pings).toBe(2);
    expect(ws.terminated).toBe(0);
    // No answer to the second ping: ended at the next turn, and no more pings after it.
    vi.advanceTimersByTime(1_000);
    expect(ws.terminated).toBe(1);
    vi.advanceTimersByTime(5_000);
    expect(ws.pings).toBe(2);
    expect(ws.terminated).toBe(1);
    stop();
  });

  it('stops pinging once stopped', () => {
    vi.useFakeTimers();
    const ws = new FakeSocket();
    const stop = keepAlive(ws as never, 1_000);
    stop();
    vi.advanceTimersByTime(5_000);
    expect(ws.pings).toBe(0);
    expect(ws.listenerCount('pong')).toBe(0);
  });
});

describe('the Protect followers', () => {
  it('logs a check that fails after a new credential rather than leaving it unhandled', async () => {
    const warn = vi.fn();
    const log = { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() };
    const failing = {
      select: () => ({
        from: () => ({ where: () => Promise.reject(new Error('database gone')) }),
      }),
    };
    const services = {
      db: failing,
      log,
      // Never ticks by itself here: only the lifecycle event checks.
      housekeeping: new Housekeeping(() => log, 1e9),
      maintenance: { paused: false },
      clock: () => new Date(),
    } as unknown as Services;
    const streams = new ProtectEventStreams(services);
    streams.start();
    await emitConnectionLifecycle(services, { type: 'credential', connectionId: 'con_protect' });
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.stringContaining('database gone') }),
        expect.any(String),
      ),
    );
    await streams.close();
    await services.housekeeping.close(0);
  });
});
