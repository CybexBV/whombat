import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { callTarget } from '../../connections/call-target';
import type { CatalogConnectionRow } from '../../connections/types';
import type { Services } from '../../services';
import { HaLivePool } from './ha-live';
import { bufferMessages, haSession } from './ha-socket';
import { assertHaWritable, planHouseHaCall } from './home/ha-plan';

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

function stubServices(): Services {
  return {
    clock: () => new Date('2026-12-03T18:00:00Z'),
    log: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    },
  } as unknown as Services;
}

async function startFakeHaWs() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  let connections = 0;
  const subs = new Map<number, SubRecord>();
  const unsubscribed: number[] = [];
  const serviceCalls: { domain: string; service: string; service_data: Record<string, unknown> }[] = [];
  let ctxCounter = 1;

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
    pushChange(entityId: string, newState: string) {
      for (const sub of subs.values()) {
        if (sub.entityIds.includes(entityId)) {
          sub.client.send(
            JSON.stringify({
              id: sub.id,
              type: 'event',
              event: { c: { [entityId]: { '+': { s: newState } } } },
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

async function waitFor(pred: () => boolean, ms = 2_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('shared Home Assistant live socket pool', () => {
  const cleanups: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()?.();
  });

  it('keeps a smart-home trigger firing on one shared socket while House rooms open and close', async () => {
    const fake = await startFakeHaWs();
    cleanups.push(() => fake.close());

    const services = stubServices();
    const pool = new HaLivePool(services, async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${fake.port}/api/websocket`);
      const buf = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      return haSession(buf, 'test-token');
    });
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

    // 4. Smart-home trigger event fires cleanly while rooms were opened and closed.
    fake.pushChange('binary_sensor.water_leak', 'on');
    await waitFor(() => triggerEvents.length === 2);
    expect(triggerEvents[1]).toEqual({ c: { 'binary_sensor.water_leak': { '+': { s: 'on' } } } });

    // 5. call_service runs on the same shared socket and returns HA's context id.
    const res = await pool.callService(row, 'light', 'turn_on', { entity_id: 'light.keuken' });
    expect(res).toEqual({ ok: true, contextId: 'ha_ctx_1', code: null, message: null });
    expect(fake.connections).toBe(1);
    expect(fake.serviceCalls).toEqual([
      { domain: 'light', service: 'turn_on', service_data: { entity_id: 'light.keuken' } },
    ]);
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

  it('plans typed domain-checked service calls and guards limits and code-protected doors', () => {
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

    // Climate target checked against limits.
    expect(() =>
      planHouseHaCall({
        entityId: 'climate.woonkamer',
        capabilityKind: 'climate',
        doorKind: null,
        name: 'Woonkamer',
        state: { s: 'heat', a: { min_temp: 10, max_temp: 28, target_temp_step: 0.5 } },
        action: { kind: 'set_temperature', temperature: 25 },
        climateLimits: { minTemp: 17, maxTemp: 23 },
      }),
    ).toThrow(/limits/);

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
  });
});
