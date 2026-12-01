/**
 * The hosts service's server rows as realtime frames: flushes never overlap, also when one waits on another.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeBus } from '../realtime/bus';
import type { Logger } from '../services';
import { HostsRealtime } from './realtime';
import type { HostsChange, HostsService } from './service';

afterEach(() => {
  vi.useRealTimers();
});

describe('hosts realtime', () => {
  it('starts a flush only after the one before it finished', async () => {
    vi.useFakeTimers();
    let listener: ((c: HostsChange) => void) | null = null;
    const reads: { release: () => void }[] = [];
    let reading = 0;
    let most = 0;
    const hosts = {
      present: true,
      onChange: (cb: (c: HostsChange) => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      homeBurrowId: async () => 'brw_test',
      fleet: () =>
        new Promise((resolve) => {
          reading += 1;
          most = Math.max(most, reading);
          reads.push({
            release: () => {
              reading -= 1;
              resolve({ servers: [{ id: 'basalt', name: `basalt ${reads.length}` }] });
            },
          });
        }),
    } as unknown as HostsService;
    const bus = { publish: vi.fn() } as unknown as RealtimeBus;
    const log = () => ({ warn: vi.fn(), debug: vi.fn() }) as unknown as Logger;
    const realtime = new HostsRealtime(hosts, bus, log, 10);
    realtime.start();
    const change = () =>
      listener?.({ kind: 'server', serverId: 'basalt', event: 'server.online' } as unknown as HostsChange);

    change();
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toHaveLength(1);
    // The second flush waits for the first.
    change();
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toHaveLength(1);
    reads[0]?.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(2);
    // A third waits for the second, though the first has finished meanwhile.
    change();
    await vi.advanceTimersByTimeAsync(10);
    expect(reads).toHaveLength(2);
    reads[1]?.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(3);
    reads[2]?.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(most).toBe(1);
    realtime.close();
  });
});
