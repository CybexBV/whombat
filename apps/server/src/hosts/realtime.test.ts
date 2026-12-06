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

  it('retains throttled metrics and flushes them on the trailing cadence without dropping updates', async () => {
    vi.useFakeTimers();
    let listener: ((c: HostsChange) => void) | null = null;
    let cpuPct = 20;
    const published: { topic: string; event: unknown }[] = [];
    const hosts = {
      present: true,
      onChange: (cb: (c: HostsChange) => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      homeBurrowId: async () => 'brw_test',
      fleet: async (_actor: unknown, opts?: { includeSeries?: boolean }) => ({
        servers: [
          {
            id: 'basalt',
            name: 'Basalt',
            status: 'online',
            statusNote: null,
            group: null,
            agent: { connected: true, version: '1.0' },
            cpuPct,
            memory: { usedPct: 40, usedGb: 8, totalGb: 20 },
            storage: { usedPct: 30, usedTb: 1, totalTb: 3 },
            temperature: { c: 42 },
            uptimeS: 1000,
            lastSeen: '2026-12-06T00:00:00.000Z',
            cpu24h: opts?.includeSeries ? [20, cpuPct] : [],
          },
        ],
      }),
    } as unknown as HostsService;
    const bus = {
      publish: (frame: { topic: string; event: unknown }) => published.push(frame),
      hasTopicSubscribers: (topic: string) => topic === 'hosts-metrics:brw_test',
    } as unknown as RealtimeBus;
    const log = () => ({ warn: vi.fn(), debug: vi.fn() }) as unknown as Logger;
    const realtime = new HostsRealtime(hosts, bus, log, 10, 100);
    realtime.start();

    const emit = (c: HostsChange) => listener?.(c);

    // First event: initial discovery emits semantic `hosts.server`.
    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(10);
    expect(published).toHaveLength(1);
    expect((published[0]?.event as { type?: string } | undefined)?.type).toBe('hosts.server');

    // Second event: metric change triggers leading `hosts.metrics` immediately.
    cpuPct = 35;
    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(10);
    expect(published).toHaveLength(2);
    expect((published[1]?.event as { type?: string } | undefined)?.type).toBe('hosts.metrics');

    // Third event within the 100 ms throttle window must NOT be silently dropped: it flushes once the window opens.
    cpuPct = 58;
    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(10);
    expect(published).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(100);
    expect(published).toHaveLength(3);
    const trailing = published[2]?.event as { type: string; updates: { serverId: string; cpuPct: number }[] };
    expect(trailing.type).toBe('hosts.metrics');
    expect(trailing.updates[0]?.cpuPct).toBe(58);
    realtime.close();
  });

  it('fetches cpu24h sparklines for rare semantic hosts.server frames even with no metrics subscribers', async () => {
    vi.useFakeTimers();
    let listener: ((c: HostsChange) => void) | null = null;
    const calls: (boolean | undefined)[] = [];
    const published: { topic: string; event: unknown }[] = [];
    const hosts = {
      present: true,
      onChange: (cb: (c: HostsChange) => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      homeBurrowId: async () => 'brw_test',
      fleet: async (_actor: unknown, opts?: { includeSeries?: boolean }) => {
        calls.push(opts?.includeSeries);
        return {
          servers: [
            {
              id: 'basalt',
              name: 'Basalt',
              status: 'online',
              agent: { connected: true, version: '1.0' },
              cpuPct: 22,
              memory: { usedPct: 40 },
              storage: { usedPct: 30 },
              temperature: { c: 40 },
              lastSeen: '2026-12-06T00:00:00.000Z',
              cpu24h: opts?.includeSeries ? [18, 20, 22] : [],
            },
          ],
        };
      },
    } as unknown as HostsService;
    const bus = {
      publish: (frame: { topic: string; event: unknown }) => published.push(frame),
      hasTopicSubscribers: () => false,
    } as unknown as RealtimeBus;
    const log = () => ({ warn: vi.fn(), debug: vi.fn() }) as unknown as Logger;
    const realtime = new HostsRealtime(hosts, bus, log, 10, 100);
    realtime.start();

    const emit = (c: HostsChange) => listener?.(c);

    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual([false, true]);
    const evt = published[0]?.event as { type: string; server: { cpu24h: number[] } };
    expect(evt.type).toBe('hosts.server');
    expect(evt.server.cpu24h).toEqual([18, 20, 22]);

    // Subsequent pure metric tick with no subscribers skips includeSeries: true and emits nothing.
    calls.length = 0;
    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toEqual([false]);
    expect(published).toHaveLength(1);
    realtime.close();
  });

  it('omits unchanged cpu24h from hosts.metrics and falls back to throttled hosts.server for legacy subscribers', async () => {
    vi.useFakeTimers();
    let listener: ((c: HostsChange) => void) | null = null;
    let cpuPct = 20;
    let series = [18, 20];
    let hasLegacy = false;
    const published: { topic: string; event: unknown }[] = [];
    const hosts = {
      present: true,
      onChange: (cb: (c: HostsChange) => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      homeBurrowId: async () => 'brw_test',
      fleet: async (_actor: unknown, opts?: { includeSeries?: boolean }) => ({
        servers: [
          {
            id: 'basalt',
            name: 'Basalt',
            status: 'online',
            statusNote: null,
            group: null,
            agent: { connected: true, version: '1.0' },
            cpuPct,
            memory: { usedPct: 40, usedGb: 8, totalGb: 20 },
            storage: { usedPct: 30, usedTb: 1, totalTb: 3 },
            temperature: { c: 42 },
            uptimeS: 1000,
            lastSeen: '2026-12-06T00:00:00.000Z',
            cpu24h: opts?.includeSeries ? series : [],
          },
        ],
      }),
    } as unknown as HostsService;
    const bus = {
      publish: (frame: { topic: string; event: unknown }) => published.push(frame),
      hasTopicSubscribers: (topic: string) => topic === 'hosts-metrics:brw_test',
      hasLegacySubscribers: (topic: string) => hasLegacy && topic === 'hosts:brw_test',
    } as unknown as RealtimeBus;
    const log = () => ({ warn: vi.fn(), debug: vi.fn() }) as unknown as Logger;
    const realtime = new HostsRealtime(hosts, bus, log, 10, 50);
    realtime.start();

    const emit = (c: HostsChange) => listener?.(c);

    // Initial semantic discovery seeds #sentCpu24h with [18, 20].
    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(10);
    expect(published).toHaveLength(1);

    // Metric tick with unchanged cpu24h omits cpu24h from HostMetricDelta.
    cpuPct = 35;
    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(60);
    expect(published).toHaveLength(2);
    const delta1 = published[1]?.event as { type: string; updates: { cpuPct: number; cpu24h?: number[] }[] };
    expect(delta1.type).toBe('hosts.metrics');
    expect(delta1.updates[0]?.cpuPct).toBe(35);
    expect(delta1.updates[0]?.cpu24h).toBeUndefined();

    // When a legacy 5.102 subscriber connects and cpu24h advances, both hosts.metrics (with cpu24h) and
    // throttled hosts.server (for the 5.102 client) are emitted.
    hasLegacy = true;
    cpuPct = 44;
    series = [18, 20, 44];
    emit({ kind: 'server', serverId: 'basalt', event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(60);
    expect(published).toHaveLength(4);
    const delta2 = published[2]?.event as { type: string; updates: { cpu24h?: number[] }[] };
    expect(delta2.type).toBe('hosts.metrics');
    expect(delta2.updates[0]?.cpu24h).toEqual([18, 20, 44]);
    const legacyServer = published[3]?.event as { type: string; server: { cpuPct: number } };
    expect(published[3]?.topic).toBe('hosts:brw_test');
    expect(legacyServer.type).toBe('hosts.server');
    expect(legacyServer.server.cpuPct).toBe(44);
    realtime.close();
  });

  it('chunks hosts.metrics into frames of at most 200 updates to stay within the protocol contract limit', async () => {
    vi.useFakeTimers();
    let listener: ((c: HostsChange) => void) | null = null;
    let tick = 1;
    const published: { topic: string; event: unknown }[] = [];
    const serverIds = Array.from({ length: 205 }, (_, i) => `srv_${i}`);
    const hosts = {
      present: true,
      onChange: (cb: (c: HostsChange) => void) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
      homeBurrowId: async () => 'brw_test',
      fleet: async () => ({
        servers: serverIds.map((id) => ({
          id,
          name: id,
          status: 'online',
          statusNote: null,
          group: null,
          agent: { connected: true, version: '1.0' },
          cpuPct: 10 + tick,
          memory: { usedPct: 40, usedGb: 8, totalGb: 20 },
          storage: { usedPct: 30, usedTb: 1, capacityTb: 3 },
          temperature: { maxC: 40, limitC: 85 },
          uptimeS: 1000 + tick,
          lastSeen: '2026-12-06T00:00:00.000Z',
          cpu24h: [10],
        })),
      }),
    } as unknown as HostsService;
    const bus = {
      publish: (frame: { topic: string; event: unknown }) => published.push(frame),
      hasTopicSubscribers: (topic: string) => topic === 'hosts-metrics:brw_test',
      hasLegacySubscribers: () => false,
    } as unknown as RealtimeBus;
    const log = () => ({ warn: vi.fn(), debug: vi.fn() }) as unknown as Logger;
    const realtime = new HostsRealtime(hosts, bus, log, 10, 50);
    realtime.start();

    const emit = (c: HostsChange) => listener?.(c);
    // Initial discovery emits semantic hosts.server for each server.
    for (const id of serverIds)
      emit({ kind: 'server', serverId: id, event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(10);
    published.length = 0;

    // Metric tick across all 205 servers must split into 200 + 5 updates.
    tick = 2;
    for (const id of serverIds)
      emit({ kind: 'server', serverId: id, event: 'server.updated' } as unknown as HostsChange);
    await vi.advanceTimersByTimeAsync(60);
    const metricFrames = published
      .map((p) => p.event as { type: string; updates?: unknown[] })
      .filter((e) => e.type === 'hosts.metrics');
    expect(metricFrames.map((f) => f.updates?.length)).toEqual([200, 5]);
    realtime.close();
  });
});
