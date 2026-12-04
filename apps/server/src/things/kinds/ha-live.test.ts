import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { SmartHomeTriggers } from '../../automations/home-triggers';
import { callTarget } from '../../connections/call-target';
import { emitConnectionLifecycle } from '../../connections/lifecycle';
import type { CatalogConnectionRow } from '../../connections/types';
import { automations } from '../../db/schema/index';
import { HomeAssistantBridgeEngine } from '../../house/ha-bridge';
import { haStateToCapabilityState } from '../../house/ha-mapper';
import { ApiError } from '../../lib/errors';
import type { Services } from '../../services';
import { HaLivePool, type HaOpener, setHaLivePoolForTest } from './ha-live';
import { bufferMessages, HA_REGISTRY_MAX_BYTES, haSession, type OpenHomeAssistantOptions } from './ha-socket';
import { assertHaWritable, houseActionErrorCodeOf, planHouseHaCall } from './home/ha-plan';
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

  it('keeps a smart-home trigger firing on one shared socket while House rooms open and close, and splits 4 MiB live vs 32 MiB read sockets', async () => {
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

    // 2. House subscribes to its base set on the same connection.
    pool.setSubscription(row, 'house:base', {
      type: 'subscribe_entities',
      data: { entity_ids: ['light.keuken'] },
      onEvent: (ev) => baseEvents.push(ev),
    });

    await waitFor(() => triggerEvents.length === 1 && baseEvents.length === 1);
    expect(fake.connections).toBe(1);
    // Shared live socket keeps the 4 MiB payload limit.
    expect(opened.maxPayloads[0]).toBe(KIND_MAX_BYTES);

    // 3. Open Keuken room, then close it, then open Woonkamer room, then close it.
    pool.setSubscription(row, 'house:room:hrm_keuken', {
      type: 'subscribe_entities',
      data: { entity_ids: ['light.keuken', 'sensor.keuken_temp'] },
      onEvent: (ev) => kitchenEvents.push(ev),
    });
    await waitFor(() => kitchenEvents.length === 1);

    pool.removeSubscription(row.id, 'house:room:hrm_keuken');
    await waitFor(() => fake.unsubscribed.length === 1);

    const woonEvents: unknown[] = [];
    pool.setSubscription(row, 'house:room:hrm_woonkamer', {
      type: 'subscribe_entities',
      data: { entity_ids: ['climate.woonkamer'] },
      onEvent: (ev) => woonEvents.push(ev),
    });
    await waitFor(() => woonEvents.length === 1);

    pool.removeSubscription(row.id, 'house:room:hrm_woonkamer');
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
    pool.setSubscription(refreshed, 'house:room:hrm_1', {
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
    pool.acquire(row, 'house:src_1');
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
    pool.acquire(row, 'house:src_1');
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

    // 2. House opens a room watch; a trigger change pushed WHILE watching fires through HomeFollower.
    const roomEvents: unknown[] = [];
    pool.setSubscription(currentRow, 'house:room:hrm_keuken', {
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
    pool.removeSubscription(currentRow.id, 'house:room:hrm_keuken');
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
    hangingPool.acquire(row, 'house:src_hang');
    const sharedRes = await hangingPool.call(
      row,
      'call_service',
      { domain: 'light', service: 'turn_on' },
      40,
    );
    expect(sharedRes).toMatchObject({ success: false, code: 'not_sent' });
  });

  it('oversized entity in triggers splits only triggers (never excluding House entities), logs & excludes it, and keeps other triggers working', async () => {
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
      'light.house_ok_1': { s: 'on', a: { friendly_name: 'Kitchen' } },
      'light.house_ok_2': { s: 'off', a: { friendly_name: 'Hall' } },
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

    const bridge = new HomeAssistantBridgeEngine(services, { debounceMs: 500 });
    cleanups.push(() => bridge.close());
    const triggers = new SmartHomeTriggers(services);
    const signed: { changes: unknown[] }[] = [];
    triggers.sign = async (_row, what) => {
      signed.push({ changes: what.changes ?? [] });
    };
    cleanups.push(() => triggers.close());

    bridge.attachSource('hsr_shared', row, 'Home Assistant');
    bridge.setBaseEntities('hsr_shared', row, ['light.house_ok_1', 'light.house_ok_2']);
    await triggers.tick();

    await waitFor(
      () =>
        triggers.excludedEntities(row.id).includes('sensor.trigger_huge') &&
        triggers.current(row.id, 'binary_sensor.leak_ok') !== null &&
        bridge.rawStateOf('hsr_shared', 'light.house_ok_1')?.s === 'on' &&
        bridge.rawStateOf('hsr_shared', 'light.house_ok_2')?.s === 'off',
      5_000,
    );

    // Zero House entities excluded; only the oversized trigger entity was logged & excluded.
    expect(bridge.excludedOversizedEntitiesOf('hsr_shared')).toEqual([]);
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

  it('caps fast split reconnects per time window and falls back to normal backoff', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });

    const hugePad = 'X'.repeat(4_500_000);
    let connections = 0;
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
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          // Every entity here is huge so it repeatedly triggers maxPayload closes.
          ws.send(
            JSON.stringify({
              id,
              type: 'event',
              event: { a: { 'sensor.b': { s: '1', a: { blob: hugePad } } } },
            }),
          );
          return;
        }
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const row = makeConnectionRow();
    const services = stubServices({ getRow: () => row });

    const pool = new HaLivePool(services, makeWsOpener(port), {
      backoffFirstMs: 5_000,
      backoffMaxMs: 10_000,
      fastReconnectMax: 2,
      fastReconnectWindowMs: 60_000,
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const bridge = new HomeAssistantBridgeEngine(services, { debounceMs: 500 });
    cleanups.push(() => bridge.close());

    bridge.attachSource('hsr_cap', row, 'Home Assistant');
    // 8 huge entities would normally take > 2 fast reconnects; cap at 2 stops fast burst and falls back to 5s backoff.
    bridge.setBaseEntities('hsr_cap', row, [
      'sensor.h1',
      'sensor.h2',
      'sensor.h3',
      'sensor.h4',
      'sensor.h5',
      'sensor.h6',
      'sensor.h7',
      'sensor.h8',
    ]);

    // Initial connect (1) + at most 2 fast reconnects = 3 connections, then blocked in normal 5s backoff!
    await waitFor(() => connections === 3, 2_000);
    await new Promise((r) => setTimeout(r, 120));
    expect(connections).toBe(3);
    expect(pool.isFastReconnecting(row.id)).toBe(false);
  });

  it('split reconnect keeps source answering during short grace and marks not answering if socket stays down past grace', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });

    const medPad = 'M'.repeat(1_500_000);
    const states: Record<string, { s: string; a: Record<string, unknown> }> = {
      'sensor.g1': { s: '1', a: { blob: medPad } },
      'sensor.g2': { s: '2', a: { blob: medPad } },
      'sensor.g3': { s: '3', a: { blob: medPad } },
      'sensor.g4': { s: '4', a: { blob: medPad } },
    };
    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_entities') {
          const eids = (m.entity_ids as string[]) ?? [];
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) if (states[eid]) a[eid] = states[eid];
          ws.send(JSON.stringify({ id, type: 'event', event: { a } }));
          return;
        }
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const row = makeConnectionRow();
    const services = stubServices({ getRow: () => row });

    // Part 1: quick split reconnect never dims the house (answering stays true throughout!).
    const pool = new HaLivePool(services, makeWsOpener(port), {
      backoffFirstMs: 2_000,
      backoffMaxMs: 10_000,
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const healthTransitions: boolean[] = [];
    const bridge = new HomeAssistantBridgeEngine(services, {
      debounceMs: 500,
      splitGraceMs: 1_000,
      onHealthChanged: (_src, h) => healthTransitions.push(h.answering),
    });
    cleanups.push(() => bridge.close());

    bridge.attachSource('hsr_grace', row, 'Home Assistant');
    bridge.setBaseEntities('hsr_grace', row, ['sensor.g1', 'sensor.g2', 'sensor.g3', 'sensor.g4']);

    await waitFor(
      () =>
        bridge.rawStateOf('hsr_grace', 'sensor.g1')?.s === '1' &&
        bridge.rawStateOf('hsr_grace', 'sensor.g4')?.s === '4',
      5_000,
    );
    expect(bridge.health('hsr_grace')?.answering).toBe(true);
    // Once connected, it must NOT have flickered to `false` during the split!
    expect(healthTransitions).toEqual([true]);

    // Part 2: if the reconnect stalls past the grace window, the source DOES flip to not answering.
    let blockReconnect = false;
    let cleaningUp = false;
    let releaseBlocked!: () => void;
    const blockedGate = new Promise<void>((r) => {
      releaseBlocked = r;
    });
    const services2 = stubServices({ getRow: () => row });
    let openCalls = 0;
    const pool2 = new HaLivePool(
      services2,
      async (s, r, d, opts) => {
        openCalls += 1;
        if (openCalls >= 2 && blockReconnect) {
          await blockedGate;
          if (cleaningUp) throw new Error('closed');
        }
        return makeWsOpener(port)(s, r, d, opts);
      },
      { backoffFirstMs: 2_000, backoffMaxMs: 10_000 },
    );
    setHaLivePoolForTest(services2, pool2);
    cleanups.push(() => {
      cleaningUp = true;
      pool2.close();
      releaseBlocked();
    });

    const bridge2 = new HomeAssistantBridgeEngine(services2, {
      debounceMs: 500,
      splitGraceMs: 80,
    });
    cleanups.push(() => bridge2.close());

    blockReconnect = true;
    bridge2.attachSource('hsr_grace_expire', row, 'Home Assistant');
    bridge2.setBaseEntities('hsr_grace_expire', row, ['sensor.g1', 'sensor.g2', 'sensor.g3', 'sensor.g4']);

    // Wait for first open + split close -> stays answering briefly during grace, then dims after 80ms!
    await waitFor(() => openCalls >= 2, 2_000);
    await waitFor(() => bridge2.health('hsr_grace_expire')?.answering === false, 2_000);
    expect(bridge2.health('hsr_grace_expire')?.answering).toBe(false);
  });

  it('retries only named or daily excluded entities on a short-lived 4 MiB socket without dropping the shared socket, and keeps unwatched exclusions until removed from HA', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });

    let hugeEnabled = true;
    let entityPresent = true;
    const hugePad = 'Z'.repeat(4_500_000);
    const regEventSubs: { id: number; ws: WebSocket }[] = [];
    let totalSocketOpens = 0;

    wss.on('connection', (ws) => {
      totalSocketOpens += 1;
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'subscribe_events' && m.event_type === 'entity_registry_updated') {
          regEventSubs.push({ id, ws });
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          return;
        }
        if (m.type === 'subscribe_entities') {
          const eids = (m.entity_ids as string[]) ?? [];
          ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
          const a: Record<string, unknown> = {};
          for (const eid of eids) {
            if (eid === 'sensor.big') {
              if (entityPresent) {
                a[eid] = hugeEnabled ? { s: 'huge', a: { blob: hugePad } } : { s: 'fixed', a: {} };
              }
            } else {
              a[eid] = { s: 'on', a: {} };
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
    let nowMs = Date.parse('2026-12-03T18:00:00Z');
    const services = stubServices({ getRow: () => row });
    services.clock = () => new Date(nowMs);

    const pool = new HaLivePool(services, makeWsOpener(port), {
      backoffFirstMs: 25,
      backoffMaxMs: 60,
    });
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const exclusionUpdates: { entityId: string; excludedAt: Date }[][] = [];
    const bridge = new HomeAssistantBridgeEngine(services, {
      debounceMs: 20,
      exclusionRetryMs: 24 * 60 * 60_000,
      onExclusionsChanged: (_src, list) => exclusionUpdates.push(list),
    });
    cleanups.push(() => bridge.close());

    bridge.attachSource('hsr_excl', row, 'Home Assistant');
    bridge.setBaseEntities('hsr_excl', row, ['light.ok', 'sensor.big']);

    await waitFor(
      () =>
        bridge.excludedOversizedEntitiesOf('hsr_excl').includes('sensor.big') &&
        bridge.rawStateOf('hsr_excl', 'light.ok')?.s === 'on' &&
        pool.health(row.id)?.connected === true &&
        regEventSubs.some((s) => s.ws.readyState === WebSocket.OPEN),
      5_000,
    );
    expect(bridge.excludedEntityRecordsOf('hsr_excl')).toEqual([
      { entityId: 'sensor.big', excludedAt: new Date(nowMs) },
    ]);
    expect(exclusionUpdates.at(-1)?.map((e) => e.entityId)).toEqual(['sensor.big']);

    // Track disconnects on the shared live socket after the post-exclusion socket has settled.
    let sharedDrops = 0;
    pool.onHealth(row.id, (h) => {
      if (!h.connected) sharedDrops += 1;
    });

    // 1. An entity_registry_updated naming a DIFFERENT entity does NOT retry sensor.big.
    const opensBeforeOther = totalSocketOpens;
    const latestReg = [...regEventSubs].reverse().find((s) => s.ws.readyState === WebSocket.OPEN);
    latestReg?.ws.send(
      JSON.stringify({
        id: latestReg.id,
        type: 'event',
        event: { data: { action: 'update', entity_id: 'sensor.unrelated' } },
      }),
    );
    await new Promise((r) => setTimeout(r, 60));
    expect(totalSocketOpens).toBe(opensBeforeOther);
    expect(bridge.excludedOversizedEntitiesOf('hsr_excl')).toEqual(['sensor.big']);

    // 2. Retrying sensor.big while STILL oversized probes on a short-lived socket and NEVER drops the shared socket!
    nowMs += 60_000;
    const opensBeforeOversizedProbe = totalSocketOpens;
    latestReg?.ws.send(
      JSON.stringify({
        id: latestReg.id,
        type: 'event',
        event: { data: { action: 'update', entity_id: 'sensor.big' } },
      }),
    );
    await waitFor(() => totalSocketOpens > opensBeforeOversizedProbe, 3_000);
    await waitFor(() => bridge.excludedEntityRecordsOf('hsr_excl')[0]?.excludedAt.getTime() === nowMs, 3_000);
    expect(sharedDrops).toBe(0);
    expect(bridge.health('hsr_excl')?.answering).toBe(true);

    // 3. An ordinary socket reconnect does NOT retry excluded entities.
    const regCountBeforeReconnect = regEventSubs.length;
    hugeEnabled = false;
    for (const c of wss.clients) c.close();
    await waitFor(
      () =>
        pool.health(row.id)?.connected === true &&
        regEventSubs.length > regCountBeforeReconnect &&
        regEventSubs.some((s) => s.ws.readyState === WebSocket.OPEN),
      3_000,
    );
    await new Promise((r) => setTimeout(r, 60));
    expect(bridge.excludedOversizedEntitiesOf('hsr_excl')).toEqual(['sensor.big']);
    expect(bridge.rawStateOf('hsr_excl', 'sensor.big')).toBeNull();

    // 4. Naming sensor.big once it shrinks probes on a short-lived socket, recovers it, and NEVER drops the shared socket!
    sharedDrops = 0;
    const latestReg2 = [...regEventSubs].reverse().find((s) => s.ws.readyState === WebSocket.OPEN);
    latestReg2?.ws.send(
      JSON.stringify({
        id: latestReg2.id,
        type: 'event',
        event: { data: { action: 'update', entity_id: 'sensor.big' } },
      }),
    );
    await waitFor(() => bridge.rawStateOf('hsr_excl', 'sensor.big')?.s === 'fixed', 3_000);
    expect(bridge.excludedOversizedEntitiesOf('hsr_excl')).toEqual([]);
    expect(exclusionUpdates.at(-1)).toEqual([]);
    expect(sharedDrops).toBe(0);

    // 5. Unwatched exclusion stays kept while nobody watches it; pruned when HA removes it.
    hugeEnabled = true;
    bridge.detachSource('hsr_excl');
    bridge.attachSource('hsr_excl', row, 'Home Assistant', {
      excludedEntities: [{ entityId: 'sensor.big', excludedAt: new Date(nowMs) }],
    });
    // Base only watches light.ok (nobody watches sensor.big right now).
    bridge.setBaseEntities('hsr_excl', row, ['light.ok']);
    await waitFor(() => bridge.rawStateOf('hsr_excl', 'light.ok')?.s === 'on', 3_000);
    expect(bridge.excludedOversizedEntitiesOf('hsr_excl')).toEqual(['sensor.big']);
    expect(bridge.retryDueExclusions('hsr_excl')).toBe(false);

    // Daily retry while unwatched and still oversized keeps exclusion and bumps timestamp (no shared drop).
    nowMs += 24 * 60 * 60_000;
    sharedDrops = 0;
    expect(bridge.retryDueExclusions('hsr_excl')).toBe(true);
    await waitFor(() => bridge.excludedEntityRecordsOf('hsr_excl')[0]?.excludedAt.getTime() === nowMs, 3_000);
    expect(bridge.excludedOversizedEntitiesOf('hsr_excl')).toEqual(['sensor.big']);
    expect(sharedDrops).toBe(0);

    // Entity gone from HA (probe returns no entry) -> exclusion is pruned cleanly!
    entityPresent = false;
    nowMs += 24 * 60 * 60_000;
    expect(bridge.retryDueExclusions('hsr_excl')).toBe(true);
    await waitFor(() => bridge.excludedOversizedEntitiesOf('hsr_excl').length === 0, 3_000);
    expect(sharedDrops).toBe(0);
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
    // Part 1: trigger-only follower (no House lease!) with 8 huge entities and fastReconnectMax: 2.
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

  it('does not cache empty logbook answers younger than 15s and shares concurrent in-flight lookups', async () => {
    const server = createServer();
    const wss = new WebSocketServer({ server, path: '/api/websocket' });
    cleanups.push(async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    });

    let logbookCalls = 0;
    let replyEntries: unknown[] = [];
    let holdFirst = true;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    wss.on('connection', (ws) => {
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.0' }));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as Record<string, unknown>;
        if (m.type === 'auth') {
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.0' }));
          return;
        }
        const id = m.id as number;
        if (m.type === 'logbook/get_events') {
          logbookCalls += 1;
          const send = () =>
            ws.send(JSON.stringify({ id, type: 'result', success: true, result: replyEntries }));
          if (holdFirst) {
            holdFirst = false;
            void firstGate.then(send);
          } else {
            send();
          }
          return;
        }
        ws.send(JSON.stringify({ id, type: 'result', success: true, result: null }));
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const row = makeConnectionRow();
    // Light changed at 18:00:00; first lookup happens at 18:00:02 (age 2s < 15s).
    let nowMs = Date.parse('2026-12-03T18:00:02Z');
    const lastChanged = '2026-12-03T18:00:00.000Z';
    const services = stubServices({ getRow: () => row });
    services.clock = () => new Date(nowMs);

    const pool = new HaLivePool(services, makeWsOpener(port));
    setHaLivePoolForTest(services, pool);
    cleanups.push(() => pool.close());

    const bridge = new HomeAssistantBridgeEngine(services);
    cleanups.push(() => bridge.close());

    // 1. Three concurrent lookups for the same light and change share ONE HA call!
    const p1 = bridge.fetchLogbook('hsr_lb', row.id, 'light.keuken', lastChanged, 'ctx_fresh');
    const p2 = bridge.fetchLogbook('hsr_lb', row.id, 'light.keuken', lastChanged, 'ctx_fresh');
    const p3 = bridge.fetchLogbook('hsr_lb', row.id, 'light.keuken', lastChanged, 'ctx_fresh');
    await waitFor(() => logbookCalls === 1);
    releaseFirst();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(logbookCalls).toBe(1);
    expect([r1, r2, r3]).toEqual([[], [], []]);

    // 2. Because the empty answer was younger than 15s, it was NOT cached: once HA's recorder flushes at +6s, next call gets it!
    nowMs = Date.parse('2026-12-03T18:00:06Z');
    replyEntries = [{ entity_id: 'light.keuken', name: 'Motion rule', domain: 'automation' }];
    const found = await bridge.fetchLogbook('hsr_lb', row.id, 'light.keuken', lastChanged, 'ctx_fresh');
    expect(logbookCalls).toBe(2);
    expect(found).toHaveLength(1);

    // 3. Non-empty answer IS cached immediately.
    const cached = await bridge.fetchLogbook('hsr_lb', row.id, 'light.keuken', lastChanged, 'ctx_fresh');
    expect(logbookCalls).toBe(2);
    expect(cached).toHaveLength(1);

    // 4. An empty answer for a change >= 15s old IS cached so HA isn't queried again.
    nowMs = Date.parse('2026-12-03T18:00:20Z');
    replyEntries = [];
    const oldEmpty1 = await bridge.fetchLogbook('hsr_lb', row.id, 'light.keuken', lastChanged, 'ctx_older');
    const oldEmpty2 = await bridge.fetchLogbook('hsr_lb', row.id, 'light.keuken', lastChanged, 'ctx_older');
    expect(oldEmpty1).toEqual([]);
    expect(oldEmpty2).toEqual([]);
    expect(logbookCalls).toBe(3);

    // 5. Fresh-logbook check uses Home Assistant's clock (pool's clockAheadMs), not the box's clock:
    //    box is 30s ahead of HA (clockAheadMs = -30_000), so a change at 18:01:00 checked at box 18:01:32
    //    is only 2s old on HA's clock (< 15s) and its empty reply must NOT be cached!
    const skewedOpener: HaOpener = async (s, r, d, opts) => {
      const ha = await makeWsOpener(port)(s, r, d, opts);
      return Object.assign(ha, { clockAheadMs: -30_000 });
    };
    const servicesSkew = stubServices({ getRow: () => row });
    let skewNowMs = Date.parse('2026-12-03T18:01:32Z');
    servicesSkew.clock = () => new Date(skewNowMs);
    const poolSkew = new HaLivePool(servicesSkew, skewedOpener);
    setHaLivePoolForTest(servicesSkew, poolSkew);
    cleanups.push(() => poolSkew.close());
    const bridgeSkew = new HomeAssistantBridgeEngine(servicesSkew);
    cleanups.push(() => bridgeSkew.close());
    bridgeSkew.attachSource('hsr_skew', row, 'Home Assistant');
    await waitFor(() => poolSkew.health(row.id)?.connected === true, 2_000);

    const callsBeforeSkew = logbookCalls;
    replyEntries = [];
    const skewFirst = await bridgeSkew.fetchLogbook(
      'hsr_skew',
      row.id,
      'light.keuken',
      '2026-12-03T18:01:00.000Z',
      'ctx_skew',
    );
    expect(skewFirst).toEqual([]);
    expect(logbookCalls).toBe(callsBeforeSkew + 1);

    // 4 seconds later (still 6s old on HA's clock), recorder has flushed -> second lookup queries HA and finds it!
    skewNowMs += 4_000;
    replyEntries = [{ entity_id: 'light.keuken', name: 'Motion rule', domain: 'automation' }];
    const skewSecond = await bridgeSkew.fetchLogbook(
      'hsr_skew',
      row.id,
      'light.keuken',
      '2026-12-03T18:01:00.000Z',
      'ctx_skew',
    );
    expect(logbookCalls).toBe(callsBeforeSkew + 2);
    expect(skewSecond).toHaveLength(1);
  });
});

describe('shared Home Assistant service planner', () => {
  it('enforces Look only and target binding before calling Home Assistant', () => {
    const manage = makeConnectionRow({ access: 'manage' });
    const look = makeConnectionRow({ access: 'read' });
    const target = callTarget(manage);

    expect(assertHaWritable(manage, target)).toBe(manage);
    expect(() => assertHaWritable(look)).toThrow(/Look only/);
    expect(() => assertHaWritable(makeConnectionRow({ credentialVersion: 2 }), target)).toThrow(
      /connection changed/i,
    );
  });

  it('lets the owner switch a camera’s setting named after a door, but never a door relay, through house.act', () => {
    const plan = (entityCategory: string | null) =>
      planHouseHaCall({
        entityId: 'switch.example_side_door_cam_status_light',
        capabilityKind: 'switch',
        doorKind: null,
        name: 'Status light',
        state: { s: 'off', a: {} },
        action: { kind: 'turn_on' },
        isOwner: true,
        entityCategory,
      });
    expect(plan('config')).toMatchObject({ domain: 'switch', service: 'turn_on' });
    expect(() => plan(null)).toThrow(/house\.door/);
  });

  it('keeps a light dimmed below 1 % on instead of turning it off', () => {
    const plan = (
      action: { kind: 'turn_on'; brightness: number } | { kind: 'set_brightness'; brightness: number },
    ) =>
      planHouseHaCall({
        entityId: 'light.hall',
        capabilityKind: 'light',
        doorKind: null,
        name: 'Hall',
        state: { s: 'off', a: {} },
        action,
      });
    expect(plan({ kind: 'turn_on', brightness: 0.3 })).toMatchObject({
      service: 'turn_on',
      data: { entity_id: 'light.hall', brightness_pct: 1 },
    });
    expect(plan({ kind: 'set_brightness', brightness: 0.3 })).toMatchObject({
      service: 'turn_on',
      data: { brightness_pct: 1 },
    });
    expect(plan({ kind: 'set_brightness', brightness: 0 })).toMatchObject({ service: 'turn_off' });
  });

  it('plans typed domain-checked service calls and guards limits, features, unknown state, door words, and toggle state', () => {
    expect(
      planHouseHaCall({
        entityId: 'light.eettafel',
        capabilityKind: 'light',
        doorKind: null,
        name: 'Eettafel',
        state: { s: 'off', a: {} },
        action: { kind: 'turn_on', brightness: 60 },
      }),
    ).toMatchObject({
      domain: 'light',
      service: 'turn_on',
      data: { entity_id: 'light.eettafel', brightness_pct: 60 },
    });

    // Climate target checked against limits and range-only thermostats are refused with structured codes.
    let outOfRangeErr: unknown;
    try {
      planHouseHaCall({
        entityId: 'climate.woonkamer',
        capabilityKind: 'climate',
        doorKind: null,
        name: 'Woonkamer',
        state: { s: 'heat', a: { temperature: 21, min_temp: 10, max_temp: 28, target_temp_step: 0.5 } },
        action: { kind: 'set_temperature', temperature: 25 },
        houseClimateLimits: { minTemp: 17, maxTemp: 23, unit: 'C' },
      });
    } catch (err) {
      outOfRangeErr = err;
    }
    expect(outOfRangeErr).toBeDefined();
    expect(houseActionErrorCodeOf(outOfRangeErr)).toBe('out_of_range');
    expect((outOfRangeErr as ApiError).extra.details).toEqual({
      code: 'out_of_range',
      reason: 'member_limits',
    });

    // `not_allowed` ApiError maps to `not_allowed` in houseActionErrorCodeOf.
    expect(houseActionErrorCodeOf(new ApiError('not_allowed', 'Only the owner can do that.'))).toBe(
      'not_allowed',
    );

    // Inverted device min > max answers the owner with device_range, never member_limits.
    let invertedErr: unknown;
    try {
      planHouseHaCall({
        entityId: 'climate.woonkamer',
        capabilityKind: 'climate',
        doorKind: null,
        name: 'Woonkamer',
        state: { s: 'heat', a: { temperature: 20, min_temp: 25, max_temp: 15, target_temp_step: 0.5 } },
        action: { kind: 'set_temperature', temperature: 20 },
        isOwner: true,
      });
    } catch (err) {
      invertedErr = err;
    }
    expect(invertedErr).toBeInstanceOf(ApiError);
    expect((invertedErr as ApiError).code).toBe('bad_request');
    expect((invertedErr as ApiError).extra.details).toEqual({
      code: 'out_of_range',
      reason: 'device_range',
    });

    // Shown member limits rounded inward to 0.1° work in both unit directions:
    // 65–71°F limits in a °C house on a °C thermostat (step 0.1 and 1) accept 18.4 and 21.6.
    for (const [target, step, expected] of [
      [18.4, 0.1, 18.4],
      [21.6, 0.1, 21.6],
      [18.4, 1, 19],
      [21.6, 1, 21],
    ] as const) {
      expect(
        planHouseHaCall({
          entityId: 'climate.woonkamer',
          capabilityKind: 'climate',
          doorKind: null,
          name: 'Woonkamer',
          state: { s: 'heat', a: { temperature: 20, min_temp: 10, max_temp: 28, target_temp_step: step } },
          action: { kind: 'set_temperature', temperature: target },
          houseClimateLimits: { minTemp: 65, maxTemp: 71, unit: 'F' },
          targetTemperatureUnit: 'C',
          temperatureUnit: 'C',
        }),
      ).toMatchObject({
        domain: 'climate',
        service: 'set_temperature',
        data: { entity_id: 'climate.woonkamer', temperature: expected },
      });
    }

    // Reverse direction: 18.3–21.7°C limits in a °F house accept shown ends (65.0°F and 71.0°F).
    for (const [target, expected] of [
      [65, 65],
      [71, 71],
    ] as const) {
      expect(
        planHouseHaCall({
          entityId: 'climate.den',
          capabilityKind: 'climate',
          doorKind: null,
          name: 'Den',
          state: { s: 'heat', a: { temperature: 68, min_temp: 45, max_temp: 85, target_temp_step: 1 } },
          action: { kind: 'set_temperature', temperature: target },
          houseClimateLimits: { minTemp: 18.3, maxTemp: 21.7, unit: 'C' },
          targetTemperatureUnit: 'F',
          temperatureUnit: 'F',
        }),
      ).toMatchObject({
        domain: 'climate',
        service: 'set_temperature',
        data: { entity_id: 'climate.den', temperature: expected },
      });
    }

    // Round, then check: member with 65–73°F on a °C source with 0.5° steps asking 73°F sends 22.5°C, never 23.0°C.
    expect(
      planHouseHaCall({
        entityId: 'climate.woonkamer',
        capabilityKind: 'climate',
        doorKind: null,
        name: 'Woonkamer',
        state: { s: 'heat', a: { temperature: 20, min_temp: 10, max_temp: 28, target_temp_step: 0.5 } },
        action: { kind: 'set_temperature', temperature: 73 },
        houseClimateLimits: { minTemp: 65, maxTemp: 73, unit: 'F' },
        targetTemperatureUnit: 'F',
        temperatureUnit: 'C',
      }),
    ).toMatchObject({
      domain: 'climate',
      service: 'set_temperature',
      data: { entity_id: 'climate.woonkamer', temperature: 22.5 },
    });

    // Bounds survive conversion: 26.7°C on a 45–80°F thermostat is within 0.1° of 80°F and sends exact 80°F.
    expect(
      planHouseHaCall({
        entityId: 'climate.den',
        capabilityKind: 'climate',
        doorKind: null,
        name: 'Den',
        state: { s: 'heat', a: { temperature: 70, min_temp: 45, max_temp: 80, target_temp_step: 1 } },
        action: { kind: 'set_temperature', temperature: 26.7 },
        isOwner: true,
        targetTemperatureUnit: 'C',
        temperatureUnit: 'F',
      }),
    ).toMatchObject({
      domain: 'climate',
      service: 'set_temperature',
      data: { entity_id: 'climate.den', temperature: 80 },
    });

    let rangeErr: unknown;
    try {
      planHouseHaCall({
        entityId: 'climate.auto_range',
        capabilityKind: 'climate',
        doorKind: null,
        name: 'Auto range',
        state: { s: 'heat_cool', a: { target_temp_low: 19, target_temp_high: 23 } },
        action: { kind: 'set_temperature', temperature: 21 },
      });
    } catch (err) {
      rangeErr = err;
    }
    expect(rangeErr).toBeDefined();
    expect(houseActionErrorCodeOf(rangeErr)).toBe('unsupported');

    // Fahrenheit thermostat uses Fahrenheit default range & step when HA omits min/max.
    expect(
      planHouseHaCall({
        entityId: 'climate.den',
        capabilityKind: 'climate',
        doorKind: null,
        name: 'Den',
        state: { s: 'heat', a: { temperature: 70 } },
        action: { kind: 'set_temperature', temperature: 72 },
        temperatureUnit: 'F',
      }),
    ).toMatchObject({
      domain: 'climate',
      service: 'set_temperature',
      data: { entity_id: 'climate.den', temperature: 72 },
    });

    // Code-protected lock refuses unlock.
    expect(() =>
      planHouseHaCall({
        entityId: 'lock.voordeur',
        capabilityKind: 'lock',
        doorKind: 'lock',
        name: 'Voordeur',
        state: { s: 'locked', a: { code_format: '^\\d{4}$' } },
        action: { kind: 'door', command: 'unlock' },
      }),
    ).toThrow(/code/);

    // Unknown or missing state refuses door actions.
    expect(() =>
      planHouseHaCall({
        entityId: 'lock.voordeur',
        capabilityKind: 'lock',
        doorKind: 'lock',
        name: 'Voordeur',
        state: { s: 'unknown', a: {} },
        action: { kind: 'door', command: 'unlock' },
      }),
    ).toThrow(/unknown/);
    expect(() =>
      planHouseHaCall({
        entityId: 'lock.voordeur',
        capabilityKind: 'lock',
        doorKind: 'lock',
        name: 'Voordeur',
        state: null,
        action: { kind: 'door', command: 'lock' },
      }),
    ).toThrow(/unknown/);

    // Missing supported_features is refused for door covers and alarms.
    expect(() =>
      planHouseHaCall({
        entityId: 'cover.garagedeur',
        capabilityKind: 'cover',
        doorKind: 'cover',
        name: 'Garagedeur',
        state: { s: 'closed', a: { device_class: 'garage' } },
        action: { kind: 'door', command: 'open' },
      }),
    ).toThrow(/can’t do that/);
    expect(() =>
      planHouseHaCall({
        entityId: 'alarm_control_panel.home',
        capabilityKind: 'alarm',
        doorKind: 'alarm',
        name: 'Home Alarm',
        state: { s: 'disarmed', a: {} },
        action: { kind: 'door', command: 'arm_away' },
      }),
    ).toThrow(/can’t do that/);
    expect(() =>
      planHouseHaCall({
        entityId: 'alarm_control_panel.home',
        capabilityKind: 'alarm',
        doorKind: 'alarm',
        name: 'Home Alarm',
        state: { s: 'armed_away', a: {} },
        action: { kind: 'door', command: 'disarm' },
      }),
    ).toThrow(/can’t do that/);

    // set_cover checks feature bits (position=4, tilt=128, open=1, close=2, stop=8).
    expect(() =>
      planHouseHaCall({
        entityId: 'cover.living_blind',
        capabilityKind: 'cover',
        doorKind: null,
        name: 'Living blind',
        state: { s: 'open', a: { supported_features: 3 } },
        action: { kind: 'set_cover', position: 50 },
      }),
    ).toThrow(/position/);
    expect(() =>
      planHouseHaCall({
        entityId: 'cover.living_blind',
        capabilityKind: 'cover',
        doorKind: null,
        name: 'Living blind',
        state: { s: 'open', a: { supported_features: 3 } },
        action: { kind: 'set_cover', command: 'stop' },
      }),
    ).toThrow(/can’t do that/);
    expect(
      planHouseHaCall({
        entityId: 'cover.living_blind',
        capabilityKind: 'cover',
        doorKind: null,
        name: 'Living blind',
        state: { s: 'open', a: { supported_features: 15 } },
        action: { kind: 'set_cover', position: 50 },
      }),
    ).toMatchObject({
      domain: 'cover',
      service: 'set_cover_position',
      data: { entity_id: 'cover.living_blind', position: 50 },
    });

    // toggle derives its service and message from HA's reported state and refuses unknown/missing state.
    expect(
      planHouseHaCall({
        entityId: 'light.keuken',
        capabilityKind: 'light',
        doorKind: null,
        name: 'Keuken',
        state: { s: 'on', a: {} },
        action: { kind: 'toggle' },
      }),
    ).toMatchObject({
      domain: 'light',
      service: 'turn_off',
      message: 'Turned off Keuken.',
    });
    expect(() =>
      planHouseHaCall({
        entityId: 'light.keuken',
        capabilityKind: 'light',
        doorKind: null,
        name: 'Keuken',
        state: null,
        action: { kind: 'toggle' },
      }),
    ).toThrow(/answering/);
    expect(() =>
      planHouseHaCall({
        entityId: 'light.keuken',
        capabilityKind: 'light',
        doorKind: null,
        name: 'Keuken',
        state: { s: 'unknown', a: {} },
        action: { kind: 'toggle' },
      }),
    ).toThrow(/answering/);

    // Door words cannot be acted on via house.act even if doorKind were passed as null.
    expect(() =>
      planHouseHaCall({
        entityId: 'switch.poort_openen',
        capabilityKind: 'switch',
        doorKind: null,
        name: 'Poort',
        state: { s: 'off', a: {} },
        action: { kind: 'turn_on' },
      }),
    ).toThrow(/house\.door/);
    expect(() =>
      planHouseHaCall({
        entityId: 'cover.garage_door',
        capabilityKind: 'cover',
        doorKind: null,
        name: 'Garage',
        state: { s: 'closed', a: { supported_features: 3 } },
        action: { kind: 'set_cover', command: 'open' },
      }),
    ).toThrow(/house\.door/);

    // Pulse gate switch calls turn_on on open, refuses close.
    expect(
      planHouseHaCall({
        entityId: 'switch.poort_openen',
        capabilityKind: 'switch',
        doorKind: 'pulse',
        name: 'Poort',
        state: { s: 'off', a: {} },
        action: { kind: 'door', command: 'open' },
      }),
    ).toMatchObject({
      domain: 'switch',
      service: 'turn_on',
      data: { entity_id: 'switch.poort_openen' },
      everyday: false,
    });
    expect(() =>
      planHouseHaCall({
        entityId: 'switch.poort_openen',
        capabilityKind: 'switch',
        doorKind: 'pulse',
        name: 'Poort',
        state: { s: 'off', a: {} },
        action: { kind: 'door', command: 'close' },
      }),
    ).toThrow(/only supports Open/);

    // set_media and toggle on media_player check supported_features (pause 1, volume 4, mute 8, prev 16, next 32, play 16384).
    const allMediaFeatures = 1 | 4 | 8 | 16 | 32 | 16384;
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'playing', a: { supported_features: allMediaFeatures } },
        action: { kind: 'toggle' },
      }),
    ).toMatchObject({ domain: 'media_player', service: 'media_pause', everyday: true });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'paused', a: { supported_features: allMediaFeatures } },
        action: { kind: 'toggle' },
      }),
    ).toMatchObject({ domain: 'media_player', service: 'media_play', everyday: true });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'playing', a: { supported_features: allMediaFeatures } },
        action: { kind: 'set_media', volume: 35 },
      }),
    ).toMatchObject({
      domain: 'media_player',
      service: 'volume_set',
      data: { entity_id: 'media_player.living_room', volume_level: 0.35 },
    });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'playing', a: { supported_features: allMediaFeatures } },
        action: { kind: 'set_media', command: 'mute' },
      }),
    ).toMatchObject({
      domain: 'media_player',
      service: 'volume_mute',
      data: { entity_id: 'media_player.living_room', is_volume_muted: true },
    });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'playing', a: { supported_features: allMediaFeatures } },
        action: { kind: 'set_media', command: 'unmute' },
      }),
    ).toMatchObject({
      domain: 'media_player',
      service: 'volume_mute',
      data: { entity_id: 'media_player.living_room', is_volume_muted: false },
    });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'playing', a: { supported_features: allMediaFeatures } },
        action: { kind: 'set_media', command: 'next' },
      }),
    ).toMatchObject({ domain: 'media_player', service: 'media_next_track' });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'playing', a: { supported_features: allMediaFeatures } },
        action: { kind: 'set_media', command: 'previous' },
      }),
    ).toMatchObject({ domain: 'media_player', service: 'media_previous_track' });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'paused', a: { supported_features: allMediaFeatures } },
        action: { kind: 'set_media', command: 'play' },
      }),
    ).toMatchObject({ domain: 'media_player', service: 'media_play' });
    expect(
      planHouseHaCall({
        entityId: 'media_player.living_room',
        capabilityKind: 'media',
        doorKind: null,
        name: 'Living Room',
        state: { s: 'playing', a: { supported_features: allMediaFeatures } },
        action: { kind: 'set_media', command: 'pause' },
      }),
    ).toMatchObject({ domain: 'media_player', service: 'media_pause' });

    // Missing supported_features bits refuse the corresponding set_media / toggle calls.
    for (const action of [
      { kind: 'set_media' as const, command: 'pause' as const },
      { kind: 'set_media' as const, command: 'play' as const },
      { kind: 'set_media' as const, command: 'next' as const },
      { kind: 'set_media' as const, command: 'previous' as const },
      { kind: 'set_media' as const, command: 'mute' as const },
      { kind: 'set_media' as const, volume: 20 },
      { kind: 'toggle' as const },
    ]) {
      expect(() =>
        planHouseHaCall({
          entityId: 'media_player.living_room',
          capabilityKind: 'media',
          doorKind: null,
          name: 'Living Room',
          state: { s: 'playing', a: { supported_features: 0 } },
          action,
        }),
      ).toThrow();
    }

    // ha-mapper translates media_artist, volume_level (0..1 -> 0..100) and is_volume_muted.
    const mappedMedia = haStateToCapabilityState(
      'media',
      { deviceClass: 'speaker', unit: null, min: null, max: null, step: null },
      {
        s: 'playing',
        a: {
          media_title: 'Morning Coffee',
          media_artist: 'Example Quartet',
          volume_level: 0.42,
          is_volume_muted: true,
        },
      },
      false,
    );
    expect(mappedMedia.state).toMatchObject({
      available: true,
      on: true,
      mediaState: 'playing',
      mediaTitle: 'Morning Coffee',
      mediaArtist: 'Example Quartet',
      volume: 42,
      muted: true,
    });
  });
});
