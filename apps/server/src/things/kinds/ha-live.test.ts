import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { SmartHomeTriggers } from '../../automations/home-triggers';
import { emitConnectionLifecycle } from '../../connections/lifecycle';
import type { CatalogConnectionRow } from '../../connections/types';
import { automations } from '../../db/schema/index';
import type { Services } from '../../services';
import { HaLivePool, setHaLivePoolForTest } from './ha-live';
import { bufferMessages, HA_REGISTRY_MAX_BYTES, haSession, type OpenHomeAssistantOptions } from './ha-socket';
import { KIND_MAX_BYTES } from './read';

interface SubRecord {
  id: number;
  type: string;
  entityIds: string[];
  client: WebSocket;
}

function makeConnectionRow(over: Partial<CatalogConnectionRow> = {}): CatalogConnectionRow {
  return {
    id: 'con_ha_shared_1',
    burrowId: 'bur_1',
    catalogId: 'homeassistant',
    label: 'Home Assistant',
    access: 'manage',
    status: 'active',
    baseUrl: 'http://10.100.0.10:8123',
    fields: {},
    signIn: 'token',
    transport: 'mcp',
    auth: null,
    secretEnc: 'enc-1',
    clientSecretEnc: null,
    clientId: null,
    issuer: null,
    resource: null,
    credentialVersion: 1,
    updatedAt: new Date('2026-12-03T10:00:00Z'),
    ...over,
  } as unknown as CatalogConnectionRow;
}

function stubServices(
  opts: { getRow?: () => CatalogConnectionRow | null; triggerDefs?: () => unknown[] } = {},
): Services {
  const db = opts.getRow
    ? {
        select: () => ({
          from: (table: unknown) => {
            if (table === automations) {
              return {
                innerJoin: () => ({
                  where: async () => (opts.triggerDefs?.() ?? []).map((definition) => ({ definition })),
                }),
              };
            }
            return {
              where: async () => {
                const row = opts.getRow?.();
                return row ? [row] : [];
              },
            };
          },
        }),
      }
    : undefined;

  return {
    clock: () => new Date('2026-12-03T18:00:00Z'),
    schemaAccess: 'read-write',
    maintenance: { paused: false },
    newerAutomations: { directReady: async () => true },
    db,
    log: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    },
  } as unknown as Services;
}

interface FakeHaOptions {
  /** Number of initial `subscribe_entities` calls (for a specific entity) that fail before succeeding. */
  failSubscribeCount?: number;
  /** Delay before replying to a non-subscribe command (e.g. `ping` / `get_config`). */
  callDelayMs?: number;
}

async function startFakeHaWs(opts: FakeHaOptions = {}) {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  let connections = 0;
  let failSubRemaining = opts.failSubscribeCount ?? 0;
  const subs = new Map<number, SubRecord>();
  const unsubscribed: number[] = [];
  const serviceCalls: { domain: string; service: string; service_data: Record<string, unknown> }[] = [];
  const subscribeAttempts: { type: string; entityIds: string[] }[] = [];
  const rawCalls: { type: string; wsIndex: number }[] = [];
  let ctxCounter = 1;

  wss.on('connection', (ws) => {
    connections += 1;
    const wsIndex = connections;
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as Record<string, unknown>;
      if (m.type === 'auth') {
        ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
        return;
      }
      const id = m.id as number;
      if (m.type === 'subscribe_entities') {
        const entityIds = (m.entity_ids as string[]) ?? [];
        subscribeAttempts.push({ type: 'subscribe_entities', entityIds });
        if (failSubRemaining > 0) {
          failSubRemaining -= 1;
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: false,
              error: { code: 'not_ready', message: 'Try again shortly' },
            }),
          );
          return;
        }
        subs.set(id, { id, type: 'subscribe_entities', entityIds, client: ws });
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        const a: Record<string, unknown> = {};
        for (const eid of entityIds) a[eid] = { s: 'off', a: { friendly_name: eid } };
        ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
        return;
      }
      if (m.type === 'unsubscribe_events') {
        const subId = m.subscription as number;
        subs.delete(subId);
        unsubscribed.push(subId);
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
        return;
      }
      if (m.type === 'call_service') {
        rawCalls.push({ type: 'call_service', wsIndex });
        serviceCalls.push({
          domain: String(m.domain),
          service: String(m.service),
          service_data: (m.service_data ?? {}) as Record<string, unknown>,
        });
        ws.send(
          JSON.stringify({
            id,
            type: 'result',
            success: true,
            result: { context: { id: `ha_ctx_${ctxCounter++}` } },
          }),
        );
        return;
      }
      if (m.type === 'get_config') {
        rawCalls.push({ type: 'get_config', wsIndex });
        const reply = () =>
          ws.send(
            JSON.stringify({
              id,
              type: 'result',
              success: true,
              result: { unit_system: { temperature: '°C' } },
            }),
          );
        if (opts.callDelayMs) setTimeout(reply, opts.callDelayMs);
        else reply();
        return;
      }
      if (m.type === 'ping') {
        ws.send(JSON.stringify({ id, type: 'pong' }));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    port,
    get connections() {
      return connections;
    },
    subs,
    unsubscribed,
    serviceCalls,
    subscribeAttempts,
    rawCalls,
    dropAllClients() {
      subs.clear();
      for (const c of wss.clients) c.close();
    },
    pushChange(entityId: string, newState: string, lc?: number) {
      for (const sub of subs.values()) {
        if (sub.client.readyState !== WebSocket.OPEN) continue;
        if (sub.entityIds.includes(entityId)) {
          sub.client.send(
            JSON.stringify({
              id: sub.id,
              type: 'event',
              event: {
                c: {
                  [entityId]: {
                    '+': { s: newState, ...(lc !== undefined ? { lc } : {}) },
                  },
                },
              },
            }),
          );
        }
      }
    },
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitFor(pred: () => boolean, ms = 3_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

function makeWsOpener(
  port: number,
  record?: { maxPayloads: (number | undefined)[]; rows: CatalogConnectionRow[] },
) {
  return async (
    _services: Services,
    row: CatalogConnectionRow,
    _deadlineMs: number,
    options?: OpenHomeAssistantOptions,
  ) => {
    record?.maxPayloads.push(options?.maxPayload);
    record?.rows.push(row);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`, {
      maxPayload: options?.maxPayload,
    });
    const buf = bufferMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    return haSession(buf, 'test-token');
  };
}

describe('shared Home Assistant live socket pool', () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it('keeps a smart-home trigger firing on one shared socket while room watches open and close, and splits 4 MiB live vs 32 MiB read sockets', async () => {
    const fake = await startFakeHaWs();
    cleanups.push(() => fake.close());

    const opened = { maxPayloads: [] as (number | undefined)[], rows: [] as CatalogConnectionRow[] };
    const services = stubServices();
    const pool = new HaLivePool(services, makeWsOpener(fake.port, opened));
    cleanups.push(() => pool.close());

    const row = makeConnectionRow();
    const triggerEvents: unknown[] = [];
    const baseEvents: unknown[] = [];
    const kitchenEvents: unknown[] = [];

    // 1. Smart-home trigger subscribes to leak sensor.
    pool.setSubscription(row, 'triggers', {
      type: 'subscribe_entities',
      data: { entity_ids: ['binary_sensor.water_leak'] },
      onEvent: (ev) => triggerEvents.push(ev),
    });

    // 2. A page subscribes to its base set on the same connection.
    pool.setSubscription(row, 'page:base', {
      type: 'subscribe_entities',
      data: { entity_ids: ['light.keuken'] },
      onEvent: (ev) => baseEvents.push(ev),
    });

    await waitFor(() => triggerEvents.length === 1 && baseEvents.length === 1);
    expect(fake.connections).toBe(1);
    // Shared live socket keeps the 4 MiB payload limit.
    expect(opened.maxPayloads[0]).toBe(KIND_MAX_BYTES);

    // 3. Open Keuken room, then close it, then open Woonkamer room, then close it.
    pool.setSubscription(row, 'room:keuken', {
      type: 'subscribe_entities',
      data: { entity_ids: ['light.keuken', 'sensor.keuken_temp'] },
      onEvent: (ev) => kitchenEvents.push(ev),
    });
    await waitFor(() => kitchenEvents.length === 1);

    pool.removeSubscription(row.id, 'room:keuken');
    await waitFor(() => fake.unsubscribed.length === 1);

    const woonEvents: unknown[] = [];
    pool.setSubscription(row, 'room:woonkamer', {
      type: 'subscribe_entities',
      data: { entity_ids: ['climate.woonkamer'] },
      onEvent: (ev) => woonEvents.push(ev),
    });
    await waitFor(() => woonEvents.length === 1);

    pool.removeSubscription(row.id, 'room:woonkamer');
    await waitFor(() => fake.unsubscribed.length === 2);

    // Still the exact same single live socket; trigger subscription was never unsubscribed!
    expect(fake.connections).toBe(1);

    // 4. Bulk read uses a short-lived socket of its own with the 32 MiB reply limit.
    const cfgRes = await pool.withReadSocket(row, 5_000, (ha) => ha.call('get_config'));
    expect(cfgRes.success).toBe(true);
    expect(opened.maxPayloads).toEqual([KIND_MAX_BYTES, HA_REGISTRY_MAX_BYTES]);

    // 5. Smart-home trigger event fires cleanly while rooms were opened and closed.
    fake.pushChange('binary_sensor.water_leak', 'on');
    await waitFor(() => triggerEvents.length === 2);
    expect(triggerEvents[1]).toEqual({ c: { 'binary_sensor.water_leak': { '+': { s: 'on' } } } });

    // 6. call_service runs on the same shared socket and returns HA's context id.
    const res = await pool.callService(row, 'light', 'turn_on', { entity_id: 'light.keuken' });
    expect(res).toEqual({ ok: true, contextId: 'ha_ctx_1', code: null, message: null });
    expect(fake.serviceCalls).toEqual([
      { domain: 'light', service: 'turn_on', service_data: { entity_id: 'light.keuken' } },
    ]);
  });

  it('retries failed subscriptions with backoff while keeping the live socket up', async () => {
    const fake = await startFakeHaWs({ failSubscribeCount: 2 });
    cleanups.push(() => fake.close());

    const services = stubServices();
    const pool = new HaLivePool(services, makeWsOpener(fake.port), {
      subRetryFirstMs: 25,
      subRetryMaxMs: 60,
    });
    cleanups.push(() => pool.close());

    const row = makeConnectionRow();
    const events: unknown[] = [];
    let subscribedCount = 0;

    pool.setSubscription(row, 'triggers', {
      type: 'subscribe_entities',
      data: { entity_ids: ['binary_sensor.water_leak'] },
      onSubscribed: () => {
        subscribedCount += 1;
      },
      onEvent: (ev) => events.push(ev),
    });

    await waitFor(() => events.length === 1);
    expect(fake.connections).toBe(1);
    expect(fake.subscribeAttempts.length).toBe(3);
    expect(subscribedCount).toBe(1);

    fake.pushChange('binary_sensor.water_leak', 'on');
    await waitFor(() => events.length === 2);
  });

  it('ignores token refreshes (updatedAt only) but reconnects on address/credential change with fresh row and rejects wrong-target calls', async () => {
    const fake = await startFakeHaWs();
    cleanups.push(() => fake.close());

    let currentRow = makeConnectionRow();
    const opened = { maxPayloads: [] as (number | undefined)[], rows: [] as CatalogConnectionRow[] };
    const services = stubServices({ getRow: () => currentRow });
    const pool = new HaLivePool(services, makeWsOpener(fake.port, opened), {
      backoffFirstMs: 30,
      backoffMaxMs: 80,
    });
    cleanups.push(() => pool.close());

    const events: unknown[] = [];
    pool.setSubscription(currentRow, 'triggers', {
      type: 'subscribe_entities',
      data: { entity_ids: ['binary_sensor.water_leak'] },
      onEvent: (ev) => events.push(ev),
    });
    await waitFor(() => events.length === 1);
    expect(fake.connections).toBe(1);

    // OAuth token refresh only updates `updatedAt` and `accessTokenEnc`: must NOT reconnect.
    const refreshed = makeConnectionRow({
      updatedAt: new Date('2026-12-03T11:30:00Z'),
      accessTokenEnc: 'new-access-token',
    });
    currentRow = refreshed;
    pool.setSubscription(refreshed, 'room:one', {
      type: 'subscribe_entities',
      data: { entity_ids: ['light.keuken'] },
      onEvent: () => undefined,
    });
    await waitFor(() => fake.subscribeAttempts.length === 2);
    expect(fake.connections).toBe(1);

    // Calling with a different target fingerprint is refused without sending to the open socket.
    const changedRow = makeConnectionRow({
      baseUrl: 'http://10.100.0.11:8123',
      credentialVersion: 2,
    });
    const wrongTargetRes = await pool.call(changedRow, 'get_config', {}, 1_000);
    expect(wrongTargetRes).toMatchObject({ success: false, code: 'target_changed' });
    expect(fake.rawCalls).toHaveLength(0);

    // Real credential/address change updates DB + emits lifecycle -> old socket closes synchronously,
    // reconnect opens with the fresh DB row (`credentialVersion: 2`).
    currentRow = changedRow;
    await emitConnectionLifecycle(services, { type: 'credential', connectionId: currentRow.id });
    await waitFor(() => fake.connections === 2 && opened.rows.length === 2);
    expect(opened.rows[1]?.baseUrl).toBe('http://10.100.0.11:8123');
    expect(opened.rows[1]?.credentialVersion).toBe(2);

    // Stale row cannot send on the new socket either.
    const staleCallRes = await pool.call(refreshed, 'get_config', {}, 1_000);
    expect(staleCallRes).toMatchObject({ success: false, code: 'target_changed' });

    // Fresh row succeeds on the new socket (#2).
    const okRes = await pool.call(changedRow, 'get_config', {}, 1_000);
    expect(okRes.success).toBe(true);
    expect(fake.rawCalls.at(-1)?.wsIndex).toBe(2);
  });

  it('abandons an in-flight open when the connection row changes before it completes', async () => {
    const fake = await startFakeHaWs();
    cleanups.push(() => fake.close());

    let currentRow = makeConnectionRow({ credentialVersion: 1 });
    const services = stubServices({ getRow: () => currentRow });
    let releaseFirstOpen: (() => void) | null = null;
    let openCount = 0;
    const openedVersions: number[] = [];

    const pool = new HaLivePool(services, async (_s, row, _d, options) => {
      openCount += 1;
      openedVersions.push(row.credentialVersion);
      if (openCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstOpen = resolve;
        });
      }
      const ws = new WebSocket(`ws://127.0.0.1:${fake.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
      const buf = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      return haSession(buf, 'test-token');
    });
    cleanups.push(() => pool.close());

    pool.acquire(currentRow, 'lease:1');
    await waitFor(() => releaseFirstOpen !== null);

    // Before open #1 finishes, credentials change to version 2.
    currentRow = makeConnectionRow({ credentialVersion: 2 });
    pool.acquire(currentRow, 'lease:2');

    // Wait for open #2 to establish.
    await waitFor(() => pool.health(currentRow.id)?.connected === true);
    // Now let the outdated open #1 resolve: it must be closed and abandoned, never replacing #2.
    (releaseFirstOpen as (() => void) | null)?.();
    await new Promise((r) => setTimeout(r, 40));

    expect(openedVersions).toEqual([1, 2]);
    const okRes = await pool.call(currentRow, 'get_config', {}, 1_000);
    expect(okRes.success).toBe(true);
  });

  it('fails fast during reconnect backoff and honours its own timeout', async () => {
    const fake = await startFakeHaWs({ callDelayMs: 300 });
    cleanups.push(() => fake.close());

    let failOpen = true;
    const services = stubServices();
    const pool = new HaLivePool(
      services,
      async (_s, _row, _d, options) => {
        if (failOpen) throw new Error('ECONNREFUSED');
        const ws = new WebSocket(`ws://127.0.0.1:${fake.port}/api/websocket`, {
          maxPayload: options?.maxPayload,
        });
        const buf = bufferMessages(ws);
        await new Promise<void>((resolve, reject) => {
          ws.once('open', () => resolve());
          ws.once('error', reject);
        });
        return haSession(buf, 'test-token');
      },
      { backoffFirstMs: 5_000, backoffMaxMs: 10_000 },
    );
    cleanups.push(() => pool.close());

    const row = makeConnectionRow();
    pool.acquire(row, 'lease:one');
    // Wait briefly for the first open attempt to fail and enter 5s backoff.
    await waitFor(() => pool.health(row.id)?.downSince !== null);

    // call() must fail fast instead of waiting 5s for the reconnect timer.
    const t0 = Date.now();
    const downRes = await pool.call(row, 'get_config', {}, 2_000);
    expect(downRes).toMatchObject({ success: false, code: 'unreachable' });
    expect(Date.now() - t0).toBeLessThan(300);

    // Once connected, call() honours its own short timeout.
    failOpen = false;
    pool.closeConnection(row.id);
    pool.acquire(row, 'lease:one');
    await waitFor(() => pool.health(row.id)?.connected === true);

    const t1 = Date.now();
    const timeoutRes = await pool.call(row, 'get_config', {}, 60);
    expect(timeoutRes).toMatchObject({ success: false, code: 'timeout' });
    expect(Date.now() - t1).toBeLessThan(250);
  });

  it('keeps real SmartHomeTriggers and HomeFollower firing through room watches, reconnects, failed subscribes, and token refreshes', async () => {
    const fake = await startFakeHaWs({ failSubscribeCount: 1 });
    cleanups.push(() => fake.close());

    let currentRow = makeConnectionRow();
    const triggerDefs = [
      {
        triggers: [
          {
            kind: 'home_state',
            connectionId: currentRow.id,
            entity: 'binary_sensor.water_leak',
            to: 'on',
          },
        ],
      },
    ];
    const services = stubServices({
      getRow: () => currentRow,
      triggerDefs: () => triggerDefs,
    });
    const pool = new HaLivePool(services, makeWsOpener(fake.port), {
      backoffFirstMs: 25,
      backoffMaxMs: 60,
      subRetryFirstMs: 25,
      subRetryMaxMs: 60,
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const triggers = new SmartHomeTriggers(services);
    const signed: { connectionId: string; changes: unknown[] }[] = [];
    triggers.sign = async (row, what) => {
      signed.push({ connectionId: row.id, changes: what.changes ?? [] });
    };
    cleanups.push(() => triggers.close());

    const leakState = () => {
      const cur = triggers.current(currentRow.id, 'binary_sensor.water_leak');
      return cur && cur !== 'gone' ? cur.state : null;
    };

    // 1. First tick subscribes triggers; first subscribe fails and is retried with backoff until subscribed.
    await triggers.tick();
    await waitFor(() => leakState() === 'off');
    expect(fake.subscribeAttempts.length).toBe(2);
    expect(fake.connections).toBe(1);

    // 2. A room watch opens; a trigger change pushed WHILE watching fires through HomeFollower.
    const roomEvents: unknown[] = [];
    pool.setSubscription(currentRow, 'room:keuken', {
      type: 'subscribe_entities',
      data: { entity_ids: ['light.keuken'] },
      onEvent: (ev) => roomEvents.push(ev),
    });
    await waitFor(() => roomEvents.length === 1);

    fake.pushChange('binary_sensor.water_leak', 'on');
    await waitFor(() => signed.length === 1);
    expect(signed[0]?.changes).toMatchObject([{ entity: 'binary_sensor.water_leak', from: 'off', to: 'on' }]);

    // 3. Token refresh during a room watch + triggers.tick() must NOT reconnect or drop triggers.
    currentRow = makeConnectionRow({
      updatedAt: new Date('2026-12-03T12:00:00Z'),
      accessTokenEnc: 'refreshed-oauth-token',
    });
    await triggers.tick();
    expect(fake.connections).toBe(1);

    // 4. Unwatch the room AND push a trigger change concurrently; triggers keep firing.
    pool.removeSubscription(currentRow.id, 'room:keuken');
    fake.pushChange('binary_sensor.water_leak', 'off');
    await waitFor(() => signed.length === 2);
    expect(signed[1]?.changes).toMatchObject([{ entity: 'binary_sensor.water_leak', from: 'on', to: 'off' }]);

    // 5. Socket drop + reconnect re-subscribes triggers and fires subsequent changes.
    fake.dropAllClients();
    await waitFor(() => fake.connections === 2);
    await waitFor(() => leakState() === 'off');
    fake.pushChange('binary_sensor.water_leak', 'on');
    await waitFor(() => signed.length === 3);
    expect(signed[2]?.changes).toMatchObject([{ entity: 'binary_sensor.water_leak', from: 'off', to: 'on' }]);
  });

  it('keeps triggers firing when two DB reads finish out of order during a credential change and never strands an outdated open', async () => {
    const fake = await startFakeHaWs();
    cleanups.push(() => fake.close());

    const row1 = makeConnectionRow({ secretEnc: 'enc-1', credentialVersion: 1 });
    const row2 = makeConnectionRow({ secretEnc: 'enc-2', credentialVersion: 2 });

    // Hold DB read #1 (from open 1) until AFTER DB read #2 (from credential-change open 2) resolves!
    // Remember SmartHomeTriggers.tick() reads catalogConnections first, then SharedHaConnection.#loadFreshRow reads it.
    const loadFreshResolvers: Array<(row: CatalogConnectionRow) => void> = [];
    let tickDone = false;
    const triggerDefs = [
      {
        triggers: [
          {
            kind: 'home_state',
            connectionId: row1.id,
            entity: 'binary_sensor.door_sensor',
            to: 'on',
          },
        ],
      },
    ];
    const services = {
      clock: () => new Date('2026-12-03T18:00:00Z'),
      schemaAccess: 'read-write',
      maintenance: { paused: false },
      newerAutomations: { directReady: async () => true },
      db: {
        select: () => ({
          from: (table: unknown) => {
            if (table === automations) {
              return {
                innerJoin: () => ({
                  where: async () => triggerDefs.map((definition) => ({ definition })),
                }),
              };
            }
            return {
              where: () => {
                // First query is SmartHomeTriggers.tick(); let that return row1 immediately.
                if (!tickDone) {
                  tickDone = true;
                  return Promise.resolve([row1]);
                }
                return new Promise<CatalogConnectionRow[]>((resolve) => {
                  if (loadFreshResolvers.length < 2) {
                    loadFreshResolvers.push((r) => resolve([r]));
                  } else {
                    resolve([row2]);
                  }
                });
              },
            };
          },
        }),
      },
      log: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined },
    } as unknown as Services;

    // Also hold open 2's WebSocket open until AFTER stale DB read #1 finishes, reproducing the exact overwrite race!
    let releaseOpen2!: () => void;
    const open2Gate = new Promise<void>((r) => {
      releaseOpen2 = r;
    });
    const openedSecrets: string[] = [];
    const pool = new HaLivePool(
      services,
      async (_s, row, _deadline, options) => {
        openedSecrets.push(row.secretEnc ?? '');
        if (row.secretEnc === 'enc-2') await open2Gate;
        return makeWsOpener(fake.port)(_s, row, _deadline, options);
      },
      { backoffFirstMs: 25, backoffMaxMs: 60 },
    );
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const triggers = new SmartHomeTriggers(services);
    const signed: { changes: unknown[] }[] = [];
    triggers.sign = async (_row, what) => {
      signed.push({ changes: what.changes ?? [] });
    };
    cleanups.push(() => triggers.close());

    // Start triggers -> tick reads row1, then SharedHaConnection starts open 1 -> queues DB read #1 (openGen = 1).
    await triggers.tick();
    await waitFor(() => loadFreshResolvers.length === 1);

    // Credential change triggers reconnectNow -> bumps connectGen to 2 and queues DB read #2.
    emitConnectionLifecycle(services, { type: 'credential', connectionId: row1.id });
    await waitFor(() => loadFreshResolvers.length === 2);

    // Finish DB read #2 FIRST with the new credential (enc-2), then finish stale DB read #1 with old credential (enc-1)!
    loadFreshResolvers[1]?.(row2);
    await waitFor(() => openedSecrets.includes('enc-2'));
    loadFreshResolvers[0]?.(row1);
    await new Promise((r) => setTimeout(r, 20));

    // Now let open 2 finish opening: stale DB read #1 must NOT have overwritten target back to enc-1!
    releaseOpen2();
    await waitFor(() => triggers.current(row1.id, 'binary_sensor.door_sensor') !== null);

    // Push a real state change and verify the trigger fires!
    fake.pushChange('binary_sensor.door_sensor', 'on');
    await waitFor(() => signed.length === 1);
    expect(signed[0]?.changes).toHaveLength(1);
    expect(openedSecrets).toEqual(['enc-2']);
  });

  it('unsubscribes a timed-out subscription when Home Assistant accepts it late, and reports not_sent when socket never opened', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    const unsubscribedIds: number[] = [];
    let delayedSubId: number | null = null;
    let delayedWs: WebSocket | null = null;

    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        if (m.type === 'subscribe_entities') {
          // Hold the reply so Whombat's subscribeHandle times out first, then accept late!
          delayedSubId = m.id as number;
          delayedWs = ws;
          return;
        }
        if (m.type === 'unsubscribe_events') {
          unsubscribedIds.push(m.subscription as number);
          ws.send(JSON.stringify({ id: m.id, type: 'result', success: true, result: null }));
        }
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('bad address');
    const port = addr.port;
    cleanups.push(async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });

    // 1. Timed-out subscription accepted late -> automatically unsubscribed, onEvent never called.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/websocket`);
    const buf = bufferMessages(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const session = await haSession(buf, 'test-token');
    cleanups.push(() => session.close());

    const receivedEvents: unknown[] = [];
    const sub = await session.subscribeHandle(
      'subscribe_entities',
      { entity_ids: ['light.keuken'] },
      (ev) => receivedEvents.push(ev),
      40,
    );
    expect(sub.result).toMatchObject({ success: false, code: 'timeout' });
    expect(delayedSubId).toBe(sub.id);

    // Now HA accepts that timed-out subscription late!
    (delayedWs as WebSocket | null)?.send(
      JSON.stringify({ id: delayedSubId, type: 'result', success: true, result: null }),
    );
    await waitFor(() => unsubscribedIds.includes(sub.id));
    expect(receivedEvents).toHaveLength(0);

    // 2. call() on a socket that never opened returns `not_sent` (never `timeout`), both on shared and ad-hoc paths.
    const services = stubServices();
    let rejectNeverOpen!: (err: Error) => void;
    const neverOpen = new Promise<never>((_resolve, reject) => {
      rejectNeverOpen = reject;
    });
    // Prevent unhandled rejection when cancelled during cleanup.
    neverOpen.catch(() => undefined);
    const hangingPool = new HaLivePool(services, () => neverOpen, { openMs: 2_000 });
    cleanups.push(() => {
      hangingPool.close();
      rejectNeverOpen(new Error('cancelled'));
    });

    const row = makeConnectionRow();
    // Ad-hoc call (no shared lease) timing out while opening -> `not_sent`.
    const adhocRes = await hangingPool.call(row, 'call_service', { domain: 'light', service: 'turn_on' }, 40);
    expect(adhocRes).toMatchObject({ success: false, code: 'not_sent' });

    // Shared connection whose open never completes -> `not_sent`.
    hangingPool.acquire(row, 'lease:hang');
    const sharedRes = await hangingPool.call(
      row,
      'call_service',
      { domain: 'light', service: 'turn_on' },
      40,
    );
    expect(sharedRes).toMatchObject({ success: false, code: 'not_sent' });
  });

  it('oversized entity in triggers splits only triggers (never excluding another subscription’s entities), logs & excludes it, and keeps other triggers working', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });

    const hugePad = 'H'.repeat(4_500_000);
    const states: Record<string, { s: string; a: Record<string, unknown> }> = {
      'binary_sensor.leak_ok': { s: 'off', a: { friendly_name: 'Leak sensor' } },
      'sensor.trigger_huge': { s: 'on', a: { friendly_name: 'Huge trigger', blob: hugePad } },
      'light.kitchen': { s: 'on', a: { friendly_name: 'Kitchen' } },
      'light.hall': { s: 'off', a: { friendly_name: 'Hall' } },
    };
    let connections = 0;
    const activeSubs = new Map<number, { client: WebSocket; entityIds: string[] }>();

    wss.on('connection', (ws) => {
      connections += 1;
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_entities') {
          const entityIds = (m.entity_ids as string[]) ?? [];
          activeSubs.set(id, { client: ws, entityIds });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of entityIds) if (states[eid]) a[eid] = states[eid];
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        if (m.type === 'unsubscribe_events') {
          activeSubs.delete(m.subscription as number);
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        }
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const row = makeConnectionRow();
    const triggerDefs = [
      {
        triggers: [
          { kind: 'home_state', connectionId: row.id, entity: 'binary_sensor.leak_ok', to: 'on' },
          { kind: 'home_state', connectionId: row.id, entity: 'sensor.trigger_huge', to: 'off' },
        ],
      },
    ];
    const warnings: { obj: unknown; msg?: string }[] = [];
    const services = stubServices({ getRow: () => row, triggerDefs: () => triggerDefs });
    services.log.warn = ((obj: unknown, msg?: string) => {
      warnings.push({ obj, msg });
    }) as typeof services.log.warn;

    const pool = new HaLivePool(services, makeWsOpener(port), {
      backoffFirstMs: 2_000,
      backoffMaxMs: 10_000,
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const triggers = new SmartHomeTriggers(services);
    const signed: { changes: unknown[] }[] = [];
    triggers.sign = async (_row, what) => {
      signed.push({ changes: what.changes ?? [] });
    };
    cleanups.push(() => triggers.close());

    const pageEvents: unknown[] = [];
    pool.setSubscription(row, 'page', {
      type: 'subscribe_entities',
      data: { entity_ids: ['light.kitchen', 'light.hall'] },
      onEvent: (ev) => pageEvents.push(ev),
    });
    await triggers.tick();

    await waitFor(
      () =>
        triggers.excludedEntities(row.id).includes('sensor.trigger_huge') &&
        triggers.current(row.id, 'binary_sensor.leak_ok') !== null &&
        pageEvents.length > 0,
      5_000,
    );

    // Only the oversized trigger entity was logged & excluded; the other subscription kept its entities.
    expect(triggers.excludedEntities(row.id)).toEqual(['sensor.trigger_huge']);
    expect(
      warnings.some((w) => (w.obj as { entityId?: string } | null)?.entityId === 'sensor.trigger_huge'),
    ).toBe(true);
    // Bounded split reconnects (not a burst).
    const settledConnections = connections;
    expect(settledConnections).toBeLessThanOrEqual(5);
    await new Promise((r) => setTimeout(r, 80));
    expect(connections).toBe(settledConnections);

    // Other trigger entities keep firing cleanly on the shared socket!
    for (const [id, sub] of activeSubs.entries()) {
      if (sub.client.readyState === WebSocket.OPEN && sub.entityIds.includes('binary_sensor.leak_ok')) {
        sub.client.send(
          JSON.stringify({
            id,
            type: 'event',
            event: { c: { 'binary_sensor.leak_ok': { '+': { s: 'on' } } } },
          }),
        );
      }
    }
    await waitFor(() => signed.length === 1);
    expect(signed[0]?.changes).toMatchObject([{ entity: 'binary_sensor.leak_ok', from: 'off', to: 'on' }]);
  });

  it('first split in trigger-only follower respects the reconnect cap and keeps unwatched trigger exclusions until removed', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });

    const hugePad = 'T'.repeat(4_500_000);
    let connections = 0;
    let triggerHuge = true;
    const regSubs: { id: number; ws: WebSocket }[] = [];
    wss.on('connection', (ws) => {
      connections += 1;
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_events' && m.event_type === 'entity_registry_updated') {
          regSubs.push({ id, ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        }
        if (m.type === 'subscribe_entities') {
          const eids = (m.entity_ids as string[]) ?? [];
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) {
            if (eid.startsWith('sensor.th')) {
              a[eid] = triggerHuge ? { s: 'huge', a: { blob: hugePad } } : { s: 'ok', a: {} };
            } else {
              a[eid] = { s: 'off', a: {} };
            }
          }
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const row = makeConnectionRow();
    // Part 1: trigger-only follower (no other lease!) with 8 huge entities and fastReconnectMax: 2.
    // Because halves are added BEFORE removing the culprit, the pool never goes idle and strictly caps at 1 + 2 = 3 opens!
    let triggerDefs = [
      {
        triggers: Array.from({ length: 8 }, (_, i) => ({
          kind: 'home_state',
          connectionId: row.id,
          entity: `sensor.th${i + 1}`,
          to: 'on',
        })),
      },
    ];
    const services = stubServices({ getRow: () => row, triggerDefs: () => triggerDefs });
    const pool = new HaLivePool(services, makeWsOpener(port), {
      backoffFirstMs: 5_000,
      backoffMaxMs: 10_000,
      fastReconnectMax: 2,
      fastReconnectWindowMs: 60_000,
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const triggers = new SmartHomeTriggers(services);
    cleanups.push(() => triggers.close());
    await triggers.tick();

    await waitFor(() => connections === 3, 2_000);
    await new Promise((r) => setTimeout(r, 120));
    expect(connections).toBe(3);

    // Part 2: automations keep exclusions when an entity is temporarily unwatched, and prune on HA remove.
    const services2 = stubServices({ getRow: () => row, triggerDefs: () => triggerDefs });
    const pool2 = new HaLivePool(services2, makeWsOpener(port), {
      backoffFirstMs: 50,
      backoffMaxMs: 200,
    });
    setHaLivePoolForTest(services2, pool2);
    cleanups.push(() => pool2.close());

    triggerDefs = [
      {
        triggers: [
          { kind: 'home_state', connectionId: row.id, entity: 'sensor.th1', to: 'on' },
          { kind: 'home_state', connectionId: row.id, entity: 'binary_sensor.ok', to: 'on' },
        ],
      },
    ];
    const triggers2 = new SmartHomeTriggers(services2);
    cleanups.push(() => triggers2.close());
    await triggers2.tick();
    await waitFor(() => triggers2.excludedEntities(row.id).includes('sensor.th1'), 3_000);

    // Stop watching sensor.th1: exclusion is KEPT!
    triggerDefs = [
      { triggers: [{ kind: 'home_state', connectionId: row.id, entity: 'binary_sensor.ok', to: 'on' }] },
    ];
    await triggers2.tick();
    expect(triggers2.excludedEntities(row.id)).toEqual(['sensor.th1']);

    // HA removes sensor.th1 -> exclusion is pruned!
    await waitFor(() => regSubs.length > 0, 2_000);
    const sub = regSubs.at(-1);
    sub?.ws.send(
      JSON.stringify({
        id: sub.id,
        type: 'event',
        event: { data: { action: 'remove', entity_id: 'sensor.th1' } },
      }),
    );
    await waitFor(() => triggers2.excludedEntities(row.id).length === 0, 2_000);
    triggerHuge = false;

    // Part 3: an error result during exclusion retry backs off (~1 hour) instead of retrying every 30 s tick.
    let nowMs = Date.parse('2026-12-03T18:00:00Z');
    const services3 = stubServices({ getRow: () => row, triggerDefs: () => triggerDefs });
    services3.clock = () => new Date(nowMs);
    const pool3 = new HaLivePool(services3, makeWsOpener(port), {
      backoffFirstMs: 50,
      backoffMaxMs: 200,
    });
    setHaLivePoolForTest(services3, pool3);
    cleanups.push(() => pool3.close());

    triggerHuge = true;
    triggerDefs = [
      {
        triggers: [
          { kind: 'home_state', connectionId: row.id, entity: 'sensor.th1', to: 'on' },
          { kind: 'home_state', connectionId: row.id, entity: 'binary_sensor.ok', to: 'on' },
        ],
      },
    ];
    const triggers3 = new SmartHomeTriggers(services3);
    cleanups.push(() => triggers3.close());
    await triggers3.tick();
    await waitFor(() => triggers3.excludedEntities(row.id).includes('sensor.th1'), 3_000);

    // Intercept probeEntityWithinLimit to return transient error (HA unreachable) and count attempts.
    let probeCalls = 0;
    pool3.probeEntityWithinLimit = async () => {
      probeCalls += 1;
      return { status: 'error' as const };
    };

    // Advance past the 24 h retry window so the first due retry runs and returns 'error'.
    nowMs += 24 * 60 * 60_000 + 1_000;
    await triggers3.tick();
    await waitFor(() => probeCalls === 1, 2_000);

    // 30 s later (and 30 min later): must NOT probe again because the error backed off for 1 hour!
    nowMs += 30_000;
    await triggers3.tick();
    nowMs += 30 * 60_000;
    await triggers3.tick();
    // A due retry calls the probe synchronously inside tick(), so nothing to wait for here.
    expect(triggers3.retryDueExclusions(row.id)).toBe(false);
    expect(probeCalls).toBe(1);

    // After 1 full hour from the error attempt, the next tick retries once more.
    nowMs += 31 * 60_000;
    await triggers3.tick();
    await waitFor(() => probeCalls === 2, 2_000);
    triggerHuge = false;
  });
});
