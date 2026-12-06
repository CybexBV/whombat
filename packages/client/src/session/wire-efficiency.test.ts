/**
 * Client-side wire efficiency unit tests: `0x06 controlDeflate` decoding, bounded zip-bomb rejection,
 * conditional read ETag caching / `notModified` reuse / cache clear on `authz_changed`, and
 * `SessionPool` event filtering.
 */
import { QueryClient } from '@tanstack/query-core';
import type { HostFleet, HostServer, HostServerDetail } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { deflateRaw, type Frame } from '@whombat/protocol';
import {
  type ApplianceMessage,
  CAPABILITIES,
  decodeClientMessage,
  encodeSessionMessage,
  SESSION_PROTOCOL,
} from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyHostMetrics, applyHostServer } from '../hosts/apply';
import type { WhombatClient } from '../http/client';
import type { KnownAppliance } from '../managed/registry';
import { queryKeys } from '../query/keys';
import { FAKE_PEER_ID } from './fake';
import { createSessionPool } from './pool';
import { createSecureSession } from './secure';
import { toJson } from './secure-requests';
import type { ApplianceSession, ConnectionState, DisconnectReason, SessionInfo } from './types';
import type { SessionConnector, WireConnection } from './wire';

const live: ApplianceSession[] = [];
afterEach(() => {
  for (const s of live.splice(0)) s.close();
});

function createControlledWire(
  onClientMessage: (
    msg: ReturnType<typeof decodeClientMessage>,
    wire: {
      sendFrame: (frame: Frame) => void;
      sendMessage: (msg: ApplianceMessage, compress?: boolean) => void;
    },
  ) => void,
) {
  let frameHandler: ((f: Frame) => void) | null = null;
  let closeHandler: ((info: { reason: DisconnectReason }) => void) | null = null;
  let closed = false;

  const helpers = {
    sendFrame(frame: Frame) {
      if (!closed) frameHandler?.(frame);
    },
    sendMessage(msg: ApplianceMessage, compress = false) {
      const raw = encodeSessionMessage(msg);
      if (compress) {
        helpers.sendFrame({ type: 'controlDeflate', streamId: 0, payload: deflateRaw(raw) });
      } else {
        helpers.sendFrame({ type: 'control', streamId: 0, payload: raw });
      }
    },
  };

  const connector: SessionConnector = {
    async connect() {
      closed = false;
      const wire: WireConnection = {
        send(frame) {
          if (frame.type === 'control') {
            queueMicrotask(() => onClientMessage(decodeClientMessage(frame.payload), helpers));
          }
        },
        onFrame(l) {
          frameHandler = l;
        },
        onClose(l) {
          closeHandler = l;
        },
        close(reason = 'closed') {
          if (closed) return;
          closed = true;
          closeHandler?.({ reason });
        },
        bytesSent: () => 0,
        congested: () => false,
        drained: () => Promise.resolve(),
      };
      return wire;
    },
  };

  return { connector, helpers };
}

describe('client wire efficiency', () => {
  it('decodes controlDeflate results, sends conditional ETags, reuses cached value on notModified, and clears on authz_changed', async () => {
    const seenRequests: { op: string; etag?: string }[] = [];
    let callCount = 0;
    let emitHelpers: { sendMessage: (m: ApplianceMessage, compress?: boolean) => void } | null = null;
    const sendFromServer = (m: ApplianceMessage) => emitHelpers?.sendMessage(m);

    const { connector } = createControlledWire((decoded, h) => {
      emitHelpers = h;
      if (!decoded.ok) return;
      const m = decoded.message;
      if (m.t === 'hello') {
        expect(m.capabilities).toContain(CAPABILITIES.wireDeflateRaw);
        expect(m.capabilities).toContain(CAPABILITIES.rpcEtag);
        h.sendMessage({
          t: 'welcome',
          version: SESSION_PROTOCOL,
          capabilities: [CAPABILITIES.events, CAPABILITIES.wireDeflateRaw, CAPABILITIES.rpcEtag],
          appliance: FAKE_PEER_ID,
          channel: 'app',
          principal: { accountId: 'acc_1', name: 'Mara', principals: [] },
          endpointId: 'ep_1',
          authzGeneration: 1,
          clearCache: false,
          serverTime: new Date().toISOString(),
          direct: null,
          limits: {
            maxControlBytes: 65536,
            maxDataBytes: 65536,
            maxInflightRequests: 32,
            maxOpenStreams: 16,
            initialStreamCredit: 262144,
          },
        });
      } else if (m.t === 'request') {
        seenRequests.push({ op: m.op, ...(m.etag ? { etag: m.etag } : {}) });
        callCount += 1;
        if (callCount === 1) {
          h.sendMessage(
            {
              t: 'result',
              id: m.id,
              kind: 'ok',
              etag: 'W/"abc123"',
              output: { ok: true, payload: 'x'.repeat(2000) },
            },
            true,
          );
        } else if (m.etag === 'W/"abc123"') {
          h.sendMessage({
            t: 'result',
            id: m.id,
            kind: 'ok',
            etag: 'W/"abc123"',
            notModified: true,
            output: null,
          });
        } else {
          h.sendMessage({
            t: 'result',
            id: m.id,
            kind: 'ok',
            etag: 'W/"def456"',
            output: { ok: true, payload: 'fresh-after-authz' },
          });
        }
      }
    });

    const session = createSecureSession({ connector, backoff: { initialMs: 5, maxMs: 10 } });
    live.push(session);
    session.connect();

    const first = await session.call(api.health.get, { params: {}, query: {}, body: undefined });
    expect(first.status).toBe(200);
    expect((first.body as { payload: string }).payload).toHaveLength(2000);

    // Second identical GET attaches the remembered ETag and returns the exact cached object on notModified.
    const second = await session.call(api.health.get, { params: {}, query: {}, body: undefined });
    expect(seenRequests[1]?.etag).toBe('W/"abc123"');
    expect(second.body).toBe(first.body);

    // authz_changed clears the per-session ETag cache so the next request sends no stale ETag.
    sendFromServer({ t: 'authz_changed', authzGeneration: 2, clearCache: false });
    const third = await session.call(api.health.get, { params: {}, query: {}, body: undefined });
    expect(seenRequests[2]?.etag).toBeUndefined();
    expect((third.body as { payload: string }).payload).toBe('fresh-after-authz');
  });

  it('drops the connection cleanly if a peer sends an oversized zip bomb in controlDeflate', async () => {
    const bomb = deflateRaw(new Uint8Array(2 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(65_536);
    const states: ConnectionState['status'][] = [];

    const { connector } = createControlledWire((decoded, h) => {
      if (!decoded.ok) return;
      const m = decoded.message;
      if (m.t === 'hello') {
        h.sendMessage({
          t: 'welcome',
          version: SESSION_PROTOCOL,
          capabilities: [CAPABILITIES.wireDeflateRaw],
          appliance: FAKE_PEER_ID,
          channel: 'app',
          principal: { accountId: 'acc_1', name: 'Mara', principals: [] },
          endpointId: 'ep_1',
          authzGeneration: 1,
          clearCache: false,
          serverTime: new Date().toISOString(),
          direct: null,
          limits: {
            maxControlBytes: 65536,
            maxDataBytes: 65536,
            maxInflightRequests: 32,
            maxOpenStreams: 16,
            initialStreamCredit: 262144,
          },
        });
        queueMicrotask(() => {
          h.sendFrame({ type: 'controlDeflate', streamId: 0, payload: bomb });
        });
      }
    });

    const session = createSecureSession({ connector, backoff: { initialMs: 500, maxMs: 500 } });
    live.push(session);
    session.onState((s) => states.push(s.status));
    session.connect();

    await expect.poll(() => states.includes('reconnecting')).toBe(true);
  });

  it('SessionPool ignores noisy non-summary realtime events and refreshes only on summary-affecting events', async () => {
    let fire: ((event: unknown) => void) | null = null;
    let state: ConnectionState = { status: 'idle' };
    const listeners = new Set<(s: ConnectionState) => void>();
    const info: SessionInfo = {
      protocol: SESSION_PROTOCOL,
      capabilities: ['events'],
      appliance: { id: '12D3KooWBox', name: 'Box' },
      account: { id: 'acc_1', name: 'Mara', principals: [] },
      endpointId: 'ep_1',
      authzGeneration: 1,
      clearCache: false,
      channel: 'app',
      direct: null,
      edition: 'commercial',
    };
    const fakeSession: ApplianceSession = {
      state: () => state,
      onState: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      onNotice: () => () => {},
      connect: () => {
        state = { status: 'open', info };
        for (const l of listeners) l(state);
      },
      reconnectNow: () => {},
      close: () => {
        state = { status: 'closed', reason: 'closed' };
      },
      supports: () => true,
      call: vi.fn(),
      invoke: vi.fn(async () => ({ status: 200, body: {}, requestId: 'r1' })),
      status: vi.fn(),
      subscribe: vi.fn((_topics, handlers) => {
        fire = (event) =>
          handlers.onEvent({ topic: 'me:p1', event, cursor: '1', at: new Date().toISOString() });
        return { setTopics: () => {}, close: () => {} };
      }),
      openResource: vi.fn(),
      upload: vi.fn(),
      openCollab: () => null,
      openConsole: () => null,
    };

    const bootstrapCalls = vi.fn(async () => ({
      burrow: { id: 'bur_1', slug: 'hq', name: 'HQ', purpose: null, accent: null },
      me: { id: 'p1', kind: 'person', name: 'Mara' },
      principals: [{ id: 'p2', kind: 'agent', name: 'Dusty' }],
      sidebar: { dms: [], branchRooms: [], counts: { canvases: 0, needsYou: 0 } },
      preferences: {},
      serverTime: new Date().toISOString(),
      realtime: { path: '/ws', topics: ['burrow:bur_1', 'me:p1'] },
    }));
    const fakeClient = {
      me: {
        get: vi.fn(async () => ({
          account: { id: 'acc_1', name: 'Mara' },
          memberships: [{ burrowSlug: 'hq', burrowName: 'HQ' }],
          preferences: {},
        })),
      },
      conversations: { bootstrap: bootstrapCalls, list: vi.fn(async () => ({ conversations: [] })) },
      home: {
        overview: vi.fn(async () => ({
          summary: { needsYou: 0, working: 0, problems: 0 },
          needsYou: [],
          needsYouList: [],
          chats: [],
          things: [],
          automationsToday: [],
          widgets: [],
          doneRecently: [],
          generatedAt: new Date().toISOString(),
        })),
      },
      channels: { list: vi.fn(async () => ({ channels: [] })) },
    } as unknown as WhombatClient;

    const pool = createSessionPool({
      createSession: () => fakeSession,
      createClient: () => fakeClient,
      refreshThrottleMs: 10,
    });
    const appliance: KnownAppliance = {
      device: 'dev-1',
      orgId: 'org-1',
      name: 'Home',
      peerId: '12D3KooWBox',
      pinSource: 'claim',
      enrolled: true,
      kitPending: false,
      ownAddress: 'https://home.whombat.app/',
    };
    try {
      pool.sync([appliance]);
      await expect.poll(() => bootstrapCalls.mock.calls.length).toBe(1);

      const emit = (event: unknown) => fire?.(event);
      // Noisy events must NOT trigger background pool refreshes.
      expect(fire).toBeTruthy();
      emit({ type: 'typing', conversationId: 'c1', active: true });
      emit({ type: 'audit.appended' });
      emit({ type: 'activity.updated' });
      emit({ type: 'hosts.metrics', updates: [] });
      await new Promise((r) => setTimeout(r, 40));
      expect(bootstrapCalls.mock.calls.length).toBe(1);

      // Summary-affecting events DO trigger a refresh.
      emit({ type: 'home.changed', parts: ['needs_you'] });
      await expect.poll(() => bootstrapCalls.mock.calls.length).toBe(2);
    } finally {
      pool.close();
    }
  });

  it('never subscribes to hosts-metrics: when connected to an older 5.102 box', async () => {
    const subscribedTopics: string[][] = [];
    const { connector } = createControlledWire((decoded, h) => {
      if (!decoded.ok) return;
      const m = decoded.message;
      if (m.t === 'hello') {
        h.sendMessage({
          t: 'welcome',
          version: { major: 5, minor: 102 },
          capabilities: [CAPABILITIES.events],
          appliance: FAKE_PEER_ID,
          channel: 'app',
          principal: { accountId: 'acc_1', name: 'Mara', principals: [] },
          endpointId: 'ep_1',
          authzGeneration: 1,
          clearCache: false,
          serverTime: new Date().toISOString(),
          direct: null,
          limits: {
            maxControlBytes: 65536,
            maxDataBytes: 65536,
            maxInflightRequests: 32,
            maxOpenStreams: 16,
            initialStreamCredit: 262144,
          },
        });
      } else if (m.t === 'subscribe') {
        subscribedTopics.push([...m.topics]);
        h.sendMessage({ t: 'subscribed', sub: m.sub, cursor: 'c1.test.1.1', denied: [] });
      }
    });

    const session = createSecureSession({ connector });
    live.push(session);
    session.connect();
    let readyCount = 0;
    const sub = session.subscribe(['burrow:b1', 'hosts:b1', 'hosts-metrics:b1'], {
      onEvent: () => {},
      onReady: () => {
        readyCount += 1;
      },
      onSnapshotRequired: () => {},
    });
    await expect.poll(() => readyCount).toBe(1);
    expect(subscribedTopics).toEqual([['burrow:b1', 'hosts:b1']]);
    // Updating topics to remove hosts-metrics: on a 5.102 box must be a no-op (no extra subscribe frame).
    sub.setTopics(['burrow:b1', 'hosts:b1']);
    await new Promise((r) => setTimeout(r, 30));
    expect(subscribedTopics).toHaveLength(1);
    sub.close();
  });

  it('refreshes top-level serverTime on 304 notModified and recovers cleanly on local cache eviction', async () => {
    let clockMs = Date.parse('2026-12-06T12:00:00.000Z');
    let calls = 0;
    const { connector } = createControlledWire((decoded, h) => {
      if (!decoded.ok) return;
      const m = decoded.message;
      if (m.t === 'hello') {
        h.sendMessage({
          t: 'welcome',
          version: SESSION_PROTOCOL,
          capabilities: [CAPABILITIES.wireDeflateRaw, CAPABILITIES.rpcEtag],
          appliance: FAKE_PEER_ID,
          channel: 'app',
          principal: { accountId: 'acc_1', name: 'Mara', principals: [] },
          endpointId: 'ep_1',
          authzGeneration: 1,
          clearCache: false,
          serverTime: new Date(clockMs).toISOString(),
          direct: null,
          limits: {
            maxControlBytes: 65536,
            maxDataBytes: 65536,
            maxInflightRequests: 32,
            maxOpenStreams: 16,
            initialStreamCredit: 262144,
          },
        });
      } else if (m.t === 'request') {
        calls += 1;
        if (calls === 1) {
          h.sendMessage({
            t: 'result',
            id: m.id,
            kind: 'ok',
            output: {
              serverTime: new Date(clockMs).toISOString(),
              asOf: new Date(clockMs).toISOString(),
              ok: true,
            },
            etag: 'r1:timecheck',
          });
        } else if (calls === 2 && m.etag === 'r1:timecheck') {
          h.sendMessage({
            t: 'result',
            id: m.id,
            kind: 'ok',
            output: null,
            etag: 'r1:timecheck',
            notModified: true,
          });
        } else if (calls === 3) {
          // Simulate server sending notModified for a key the client never cached (e.g. local eviction).
          h.sendMessage({
            t: 'result',
            id: m.id,
            kind: 'ok',
            output: null,
            etag: 'r1:evicted',
            notModified: true,
          });
        } else {
          h.sendMessage({
            t: 'result',
            id: m.id,
            kind: 'ok',
            output: { recovered: true },
          });
        }
      }
    });

    const session = createSecureSession({ connector, now: () => clockMs });
    live.push(session);
    session.connect();

    const first = await session.call(api.health.get, { params: {}, query: {}, body: undefined });
    expect((first.body as { serverTime: string }).serverTime).toBe('2026-12-06T12:00:00.000Z');

    clockMs += 5 * 60_000;
    const second = await session.call(api.health.get, { params: {}, query: {}, body: undefined });
    expect((second.body as { serverTime: string; asOf: string }).serverTime).toBe('2026-12-06T12:05:00.000Z');
    // Snapshot measurement timestamps (`asOf`) are preserved honestly rather than rewritten to current time.
    expect((second.body as { serverTime: string; asOf: string }).asOf).toBe('2026-12-06T12:00:00.000Z');

    // Unexpected notModified on an uncached query triggers one ETag-less re-issue and never returns null.
    const recovered = await session.call(api.me.get, { params: {}, query: {}, body: undefined });
    expect(recovered.body).toEqual({ recovered: true });
    expect(calls).toBe(4);
  });

  it('rejects BigInt in toJson just like JSON.stringify', () => {
    expect(() => toJson({ n: 1n })).toThrow(TypeError);
  });

  it('excludes offline servers from fleet KPI sums, preserves hub alert counts, and keeps server detail asOf honest', () => {
    const qc = new QueryClient();
    const onlineServer = {
      id: 'srv_online',
      name: 'Online',
      group: null,
      status: 'online',
      statusNote: null,
      os: 'Ubuntu',
      agent: { connected: true, version: '1.0' },
      remoteControl: true,
      maintenance: null,
      cpuPct: 20,
      memory: { usedPct: 50, usedGb: 8, totalGb: 16 },
      storage: { usedPct: 50, usedTb: 1, capacityTb: 2 },
      temperature: { maxC: 40, limitC: 85 },
      uptimeS: 500,
      diskWearMaxPct: 10,
      lastSeen: '2026-12-06T12:00:00.000Z',
      alerts: { critical: 0, warning: 1 },
      guests: { running: 1, stopped: 0, unhealthy: 0 },
      cpu24h: [10, 20],
    } as unknown as HostServer;
    const offlineServer = {
      ...onlineServer,
      id: 'srv_offline',
      name: 'Offline',
      status: 'offline',
      agent: { connected: false, version: '1.0' },
      cpuPct: 90,
      memory: { usedPct: 90, usedGb: 90, totalGb: 100 },
      storage: { usedPct: 90, usedTb: 9, capacityTb: 10 },
      diskWearMaxPct: 85,
      alerts: { critical: 1, warning: 0 },
    } as unknown as HostServer;
    const fleetKey = queryKeys.endpoint(api.hosts.fleet, { params: { burrow: 'hq' } });
    qc.setQueryData<HostFleet>(fleetKey, {
      asOf: '2026-12-06T12:00:00.000Z',
      servers: [onlineServer, offlineServer],
      agentsConnected: 1,
      kpis: {
        serversOnline: 1,
        serversTotal: 2,
        cpuAvgPct: 20,
        memoryUsedGb: 8,
        memoryTotalGb: 16,
        memoryPct: 50,
        storageUsedTb: 1.03,
        storageTotalTb: 2.04,
        storagePct: 50.5,
        disksOver75Wear: 2,
        openAlerts: 3,
        openAlertsCritical: 1,
        openAlertsWarning: 1,
        openAlertsAttention: 2,
      },
    } as unknown as HostFleet);
    const detailKey = queryKeys.endpoint(api.hosts.getServer, {
      params: { burrow: 'hq', serverId: 'srv_online' },
    });
    qc.setQueryData<HostServerDetail>(detailKey, {
      asOf: '2026-12-06T12:00:00.000Z',
      server: {
        id: 'srv_online',
        name: 'Online',
        group: null,
        status: 'online',
        statusNote: null,
        uptimeS: 500,
        agent: { connected: true, version: '1.0', lastSyncSAgo: 12 },
        remoteControl: true,
        maintenance: null,
      },
      live: { cpuPct: 20, memPct: 50, memUsedGb: 8 },
    } as unknown as HostServerDetail);

    applyHostMetrics(qc, {
      type: 'hosts.metrics',
      updates: [
        {
          serverId: 'srv_online',
          cpuPct: 40,
          memory: { usedPct: 75, usedGb: 12, totalGb: 16 },
          storage: { usedPct: 50, usedTb: 1, capacityTb: 2 },
          temperature: { maxC: 45, limitC: 85 },
          uptimeS: 600,
          lastSeen: '2026-12-06T12:01:00.000Z',
        },
      ],
    });

    const fleetAfter = qc.getQueryData<HostFleet>(fleetKey);
    expect(fleetAfter?.kpis.serversOnline).toBe(1);
    expect(fleetAfter?.kpis.cpuAvgPct).toBe(40);
    expect(fleetAfter?.kpis.memoryUsedGb).toBe(12);
    expect(fleetAfter?.kpis.memoryTotalGb).toBe(16);
    // Hub-computed per-SSD wear count and exact byte-summed storage totals are preserved on unchanged storage ticks.
    expect(fleetAfter?.kpis.disksOver75Wear).toBe(2);
    expect(fleetAfter?.kpis.storageUsedTb).toBe(1.03);
    expect(fleetAfter?.kpis.storageTotalTb).toBe(2.04);
    // Server-less/hub alert totals remain untouched by telemetry updates.
    expect(fleetAfter?.kpis.openAlerts).toBe(3);
    expect(fleetAfter?.kpis.openAlertsAttention).toBe(2);

    const detailAfter = qc.getQueryData<HostServerDetail>(detailKey);
    expect(detailAfter?.asOf).toBe('2026-12-06T12:00:00.000Z');
    expect((detailAfter?.server as Record<string, unknown> | undefined)?.lastSyncSAgo).toBeUndefined();
    expect(detailAfter?.server.agent.lastSyncSAgo).toBe(12);
    expect(detailAfter?.server.uptimeS).toBe(600);
    expect(detailAfter?.live?.cpuPct).toBe(40);

    // Telemetry-only hosts.server (e.g., from a 5.102 box) schedules a throttled detail invalidation when observed.
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    const query = qc.getQueryCache().find({ queryKey: detailKey });
    expect(query).toBeDefined();
    vi.spyOn(query as NonNullable<typeof query>, 'getObserversCount').mockReturnValue(1);
    applyHostServer(qc, {
      type: 'hosts.server',
      serverId: 'srv_online',
      server: { ...onlineServer, cpuPct: 55, lastSeen: '2026-12-06T12:02:00.000Z' },
    });
    expect(invalidateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: queryKeys.scope('hosts.getServer') }),
    );
    // CPU-only hosts.server preserves exact hub storage totals without rounding drift.
    const fleetAfterLegacyCpu = qc.getQueryData<HostFleet>(fleetKey);
    expect(fleetAfterLegacyCpu?.kpis.storageUsedTb).toBe(1.03);
    expect(fleetAfterLegacyCpu?.kpis.storageTotalTb).toBe(2.04);

    // Capacity upgrades update fleet denominators immediately.
    applyHostMetrics(qc, {
      type: 'hosts.metrics',
      updates: [
        {
          serverId: 'srv_online',
          cpuPct: 45,
          memory: { usedPct: 50, usedGb: 16, totalGb: 32 },
          storage: { usedPct: 25, usedTb: 1, capacityTb: 4 },
          temperature: { maxC: 45, limitC: 85 },
          uptimeS: 650,
          lastSeen: '2026-12-06T12:03:00.000Z',
        },
      ],
    });
    const fleetAfterUpgrade = qc.getQueryData<HostFleet>(fleetKey);
    expect(fleetAfterUpgrade?.kpis.memoryTotalGb).toBe(32);
    expect(fleetAfterUpgrade?.kpis.storageTotalTb).toBe(4);
    qc.clear();

    // Repeated telemetry-only hosts.server when hosts.fleet is uncached invalidates Home only once.
    const emptyQc = new QueryClient();
    const emptySpy = vi.spyOn(emptyQc, 'invalidateQueries');
    applyHostServer(emptyQc, { type: 'hosts.server', serverId: 'srv_online', server: onlineServer });
    const firstCalls = emptySpy.mock.calls.length;
    expect(firstCalls).toBeGreaterThan(0);
    applyHostServer(emptyQc, {
      type: 'hosts.server',
      serverId: 'srv_online',
      server: { ...onlineServer, cpuPct: 61, lastSeen: '2026-12-06T12:04:00.000Z' },
    });
    expect(emptySpy.mock.calls.length).toBe(firstCalls);
    emptyQc.clear();
  });
});
