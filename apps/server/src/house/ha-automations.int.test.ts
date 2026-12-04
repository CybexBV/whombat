/**
 * Postgres integration tests for bringing Home Assistant automations into Whombat House.
 *
 * Needs Postgres: exercises migration `0088_house_ha_automations`, the commit pipeline (snapshot, import, turning on
 * and off, switching Home Assistant's original off, removing), the `house.remove` refusal, owner-only gating over the
 * encrypted session dispatcher and the older-app (minor < 55) `not_found`.
 */
import { createServer } from 'node:http';
import {
  type HouseHaAutomationDetailResponse,
  type HouseHaAutomationRemoveResponse,
  type HouseHaAutomationSetEnabledResponse,
  type HouseHaAutomationSwitchOffHaResponse,
  type HouseHaAutomationsImportResponse,
  type HouseHaAutomationsReadResponse,
  type HouseHaAutomationsRefreshResponse,
  type HouseSettingsResponse,
  newId,
} from '@whombat/core';
import { HOUSE_HA_AUTOMATIONS_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  accounts,
  events,
  houseHaAutomationHandoffs,
  houseHaAutomationImports,
  houseMoves,
  houseSources,
  principals,
} from '../db/schema/index';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { insertConnection } from '../test/connections';
import { useManagedRuntime } from '../test/managed';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import { houseHaAutomationsSetEnabled } from './commands-ha-automations';
import {
  type HouseHaReplacementEvent,
  registerHouseHaReplacementListener,
  setHouseHaAutomationRuntime,
} from './ha-automations-hook';
import { bindHouseService, closeHouseService } from './index';
import { followHaAutomationReplacements } from './moving';
import { HouseService, setHouseServiceForTest } from './service';

const B = { burrow: 'burrow-hq' };
const CONN_TOKEN = 'ha-conn-reader-token';
const ADMIN_TOKEN = 'ha-admin-token-for-automations';

interface FakeState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
}

async function startFakeHa() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const serviceCalls: { domain: string; service: string; data: Record<string, unknown> }[] = [];
  let denyTurnOff = false;
  // Runs while Home Assistant is answering a switch-off, to change things on the Whombat side meanwhile.
  let duringTurnOff: (() => Promise<void>) | null = null;

  const areas = [
    { area_id: 'area_living', name: 'Living room', floor_id: 'floor_ground' },
    { area_id: 'area_hall', name: 'Hall', floor_id: 'floor_ground' },
  ];
  const devices = [
    { id: 'ha_dev_lamp', name: 'Reading lamp', area_id: 'area_living' },
    { id: 'ha_dev_lock', name: 'Front door lock', area_id: 'area_hall' },
  ];
  const entities = [
    {
      id: 'reg_lamp',
      entity_id: 'light.reading_lamp',
      device_id: 'ha_dev_lamp',
      area_id: null,
      name: 'Reading lamp',
      platform: 'hue',
      unique_id: 'hue_reading_lamp',
    },
    {
      id: 'reg_lock',
      entity_id: 'lock.front_door',
      device_id: 'ha_dev_lock',
      area_id: null,
      name: 'Front door',
      platform: 'nuki',
      unique_id: 'nuki_front_door',
    },
  ];
  const states = new Map<string, FakeState>(
    [
      {
        entity_id: 'light.reading_lamp',
        state: 'off',
        attributes: { friendly_name: 'Reading lamp', supported_color_modes: ['brightness'] },
      },
      { entity_id: 'lock.front_door', state: 'locked', attributes: { friendly_name: 'Front door' } },
      { entity_id: 'input_boolean.guest_mode', state: 'on', attributes: { friendly_name: 'Guest mode' } },
      {
        entity_id: 'automation.evening_lamp',
        state: 'on',
        attributes: { friendly_name: 'Evening lamp', id: 'evening_lamp_1' },
      },
      {
        entity_id: 'automation.guest_lamp',
        state: 'on',
        attributes: { friendly_name: 'Guest lamp', id: 'guest_lamp_1' },
      },
      {
        entity_id: 'automation.unlock_for_guests',
        state: 'on',
        attributes: { friendly_name: 'Unlock for guests', id: 'unlock_1' },
      },
    ].map((s) => [s.entity_id, s]),
  );
  const automationConfigs: Record<string, Record<string, unknown>> = {
    'automation.evening_lamp': {
      id: 'evening_lamp_1',
      alias: 'Evening lamp',
      triggers: [{ trigger: 'sun', event: 'sunset' }],
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.reading_lamp' } }],
    },
    'automation.guest_lamp': {
      id: 'guest_lamp_1',
      alias: 'Guest lamp',
      triggers: [{ trigger: 'state', entity_id: 'input_boolean.guest_mode', to: 'on' }],
      actions: [{ action: 'light.turn_on', target: { entity_id: 'light.reading_lamp' } }],
    },
    'automation.unlock_for_guests': {
      id: 'unlock_1',
      alias: 'Unlock for guests',
      triggers: [{ trigger: 'state', entity_id: 'input_boolean.guest_mode', to: 'on' }],
      actions: [{ action: 'lock.unlock', target: { entity_id: 'lock.front_door' } }],
    },
  };

  wss.on('connection', (ws) => {
    let authed = false;
    let isAdmin = false;
    ws.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.2' }));
    ws.on('message', async (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (!authed) {
        if (msg.type !== 'auth') return;
        if (msg.access_token === CONN_TOKEN || msg.access_token === ADMIN_TOKEN) {
          authed = true;
          isAdmin = msg.access_token === ADMIN_TOKEN;
          ws.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.2' }));
        } else {
          ws.send(JSON.stringify({ type: 'auth_invalid', message: 'Invalid access token' }));
        }
        return;
      }
      const id = msg.id as number;
      const ok = (result: unknown) => ws.send(JSON.stringify({ id, type: 'result', success: true, result }));
      const fail = (code: string) =>
        ws.send(JSON.stringify({ id, type: 'result', success: false, error: { code, message: code } }));
      switch (msg.type) {
        case 'auth/current_user':
          return ok({
            id: isAdmin ? 'usr_admin' : 'usr_reader',
            name: 'Maple',
            is_owner: isAdmin,
            is_admin: isAdmin,
          });
        case 'get_config':
          return ok({ version: '2026.11.2', state: 'RUNNING', unit_system: { temperature: '°C' } });
        case 'config/floor_registry/list':
          return ok([{ floor_id: 'floor_ground', name: 'Ground floor', level: 0 }]);
        case 'config/area_registry/list':
          return ok(areas);
        case 'config/device_registry/list':
          return ok(devices);
        case 'config/entity_registry/list':
          return ok(entities);
        case 'config/entity_registry/get_entries': {
          const out: Record<string, unknown> = {};
          for (const eid of (msg.entity_ids as string[]) ?? [])
            out[eid] = entities.find((e) => e.entity_id === eid) ?? null;
          return ok(out);
        }
        case 'get_states':
          return ok(
            [...states.values()].map((s) => ({
              ...s,
              last_changed: '2026-12-03T18:00:00+00:00',
              last_updated: '2026-12-03T18:00:00+00:00',
              context: { id: `ctx_${s.entity_id}` },
            })),
          );
        case 'automation/config': {
          if (!isAdmin) return fail('unauthorized');
          const config = automationConfigs[String(msg.entity_id)];
          return config ? ok({ config }) : fail('not_found');
        }
        case 'script/config':
          return isAdmin ? fail('not_found') : fail('unauthorized');
        case 'call_service': {
          const domain = String(msg.domain);
          const service = String(msg.service);
          const data = (msg.service_data ?? {}) as Record<string, unknown>;
          serviceCalls.push({ domain, service, data });
          if (domain === 'automation' && service === 'turn_off') {
            if (denyTurnOff) return fail('unauthorized');
            const st = states.get(String(data.entity_id));
            if (st) st.state = 'off';
            if (duringTurnOff) await duringTurnOff();
          }
          return ok({ context: { id: `ctx_call_${serviceCalls.length}` } });
        }
        case 'subscribe_entities':
        case 'subscribe_events':
        case 'unsubscribe_events':
          return ok(null);
        case 'ping':
          return ws.send(JSON.stringify({ id, type: 'pong' }));
        default:
          return fail('unknown_command');
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    port: typeof addr === 'object' && addr ? addr.port : 0,
    serviceCalls,
    states,
    setDenyTurnOff(v: boolean) {
      denyTurnOff = v;
    },
    setDuringTurnOff(fn: (() => Promise<void>) | null) {
      duringTurnOff = fn;
    },
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const m = useManagedRuntime({ seed: true });
let mara: Awaited<ReturnType<typeof m.enroll>>;
let fakeHa: Awaited<ReturnType<typeof startFakeHa>>;
let houseId = '';
const replacements: HouseHaReplacementEvent[] = [];
const runtimeChanges: string[][] = [];
let stopListening: (() => void) | null = null;

async function okResult<T>(
  client: Awaited<ReturnType<typeof m.client>>,
  op: string,
  input: unknown,
): Promise<T> {
  const ans = await client.request(op, input);
  if (ans.t !== 'result') throw new Error(`${op} failed: ${JSON.stringify(ans)}`);
  return ans.output as T;
}

async function errorOf(client: Awaited<ReturnType<typeof m.client>>, op: string, input: unknown) {
  const ans = await client.request(op, input);
  if (ans.t !== 'error') throw new Error(`${op} unexpectedly succeeded: ${JSON.stringify(ans)}`);
  return { code: ans.code, details: (ans as { details?: { code?: string } }).details };
}

beforeAll(async () => {
  fakeHa = await startFakeHa();
  mara = await m.enroll(IDS.mara);

  const pool = new HaLivePool(
    m.t.services,
    async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      const ws = new WebSocket(`ws://127.0.0.1:${fakeHa.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('fake ha open timeout')), deadlineMs);
        ws.once('open', () => {
          clearTimeout(t);
          resolve();
        });
        ws.once('error', (err) => {
          clearTimeout(t);
          reject(err);
        });
      });
      return haSession(q, options?.accessToken ?? CONN_TOKEN, deadlineMs);
    },
    { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(m.t.services, pool);

  const houseSvc = new HouseService(m.t.services, { debounceMs: 40 });
  setHouseServiceForTest(m.t.services, houseSvc);
  bindHouseService(m.t.services);

  stopListening = registerHouseHaReplacementListener(m.t.services, (e) => {
    replacements.push(e);
  });

  const connId = await insertConnection(m.t.services, {
    catalogId: 'homeassistant',
    burrowId: TEST_BURROW_ID,
    label: 'Maple Home Assistant',
    fields: { url: `http://10.100.0.10:${fakeHa.port}` },
    secret: CONN_TOKEN,
  });
  const owner = await m.client(mara);
  const setup = await okResult<{ houseId: string }>(owner, 'house.setup', {
    params: B,
    body: { name: 'Maple House', connectionIds: [connId] },
  });
  houseId = setup.houseId;
});

afterAll(async () => {
  stopListening?.();
  setHouseHaAutomationRuntime(m.t.services, null);
  closeHouseService(m.t.services);
  haLivePoolFor(m.t.services).close();
  await fakeHa?.close();
});

describe('Home Assistant automations become Whombat’s', () => {
  it('hides every op from older apps and needs a read before anything else', async () => {
    const older = await m.client(mara, { minor: HOUSE_HA_AUTOMATIONS_MINOR - 1 });
    for (const [op, input] of [
      ['house.haAutomations.read', { params: B, query: {} }],
      ['house.haAutomations.refresh', { params: B, body: {} }],
      [
        'house.haAutomations.import',
        { params: B, body: { items: [{ kind: 'automation', haEntityId: 'a.b' }] } },
      ],
      ['house.haAutomations.setEnabled', { params: B, body: { whombatId: 'aut_x', enabled: true } }],
      ['house.haAutomations.remove', { params: B, body: { whombatId: 'aut_x' } }],
    ] as const) {
      const denied = await older.request(op, input);
      expect(denied.t, op).toBe('error');
      if (denied.t === 'error') expect(denied.code, op).toBe('not_found');
    }
    older.close();

    const owner = await m.client(mara);
    const empty = await okResult<HouseHaAutomationsReadResponse>(owner, 'house.haAutomations.read', {
      params: B,
      query: {},
    });
    expect(empty.hasRead).toBe(false);
    expect(empty.counts).toBeNull();
    expect(empty.sources[0]?.haWritable).toBe(true);

    const notRead = await errorOf(owner, 'house.haAutomations.import', {
      params: B,
      body: { items: [{ kind: 'automation', haEntityId: 'automation.evening_lamp' }] },
    });
    expect(notRead.details?.code).toBe('not_read');
  });

  it('refuses household members and other people on every op', async () => {
    const memberAccountId = newId('account');
    const memberPrincipalId = newId('principal');
    const otherAccountId = newId('account');
    const otherPrincipalId = newId('principal');
    const now = new Date();
    await m.t.services.db.insert(accounts).values([
      {
        id: memberAccountId,
        email: 'member-ha-auto@example.com',
        name: 'Alex Member',
        createdAt: now,
        emailVerifiedAt: now,
      },
      {
        id: otherAccountId,
        email: 'other-ha-auto@example.com',
        name: 'Pat Guest',
        createdAt: now,
        emailVerifiedAt: now,
      },
    ]);
    await m.t.services.db.insert(principals).values([
      {
        id: memberPrincipalId,
        burrowId: TEST_BURROW_ID,
        kind: 'person',
        name: 'Alex Member',
        handle: 'alex-member-ha',
        publicKey: 'ed25519:member_ha_auto_key',
        fingerprint: 'fp_member_ha_auto',
        secretKeyEnc: 'enc:member_ha_auto_secret',
        createdAt: new Date(now.getTime() + 10_000),
        accountId: memberAccountId,
        initials: 'AM',
        tone: 'sage',
        memberAccess: 'talk',
      },
      {
        id: otherPrincipalId,
        burrowId: TEST_BURROW_ID,
        kind: 'person',
        name: 'Pat Guest',
        handle: 'pat-guest-ha',
        publicKey: 'ed25519:other_ha_auto_key',
        fingerprint: 'fp_other_ha_auto',
        secretKeyEnc: 'enc:other_ha_auto_secret',
        createdAt: new Date(now.getTime() + 20_000),
        accountId: otherAccountId,
        initials: 'PG',
        tone: 'slate',
        memberAccess: null,
      },
    ]);
    const member = await m.client(await m.enroll(memberPrincipalId));
    const other = await m.client(await m.enroll(otherPrincipalId));
    const ops = [
      ['house.haAutomations.read', { params: B, query: {} }],
      [
        'house.haAutomations.detail',
        { params: B, query: { kind: 'automation', haEntityId: 'automation.evening_lamp' } },
      ],
      ['house.haAutomations.refresh', { params: B, body: {} }],
      [
        'house.haAutomations.import',
        { params: B, body: { items: [{ kind: 'automation', haEntityId: 'a.b' }] } },
      ],
      ['house.haAutomations.setEnabled', { params: B, body: { whombatId: 'aut_x', enabled: true } }],
      ['house.haAutomations.switchOffHa', { params: B, body: { whombatId: 'aut_x' } }],
      ['house.haAutomations.remove', { params: B, body: { whombatId: 'aut_x' } }],
    ] as const;
    try {
      // Members never see these ops; a person row that slips past that is refused by the owner check.
      for (const [op, payload] of ops) {
        const reply = await member.request(op, payload);
        expect(reply.t === 'error' && reply.code, op).toBe('unknown_op');
      }
      for (const [op, payload] of ops) {
        const reply = await other.request(op, payload);
        expect(reply.t === 'error' && reply.code, op).toBe('not_allowed');
      }
    } finally {
      member.close();
      other.close();
      await m.t.services.db.delete(principals).where(eq(principals.id, memberPrincipalId));
      await m.t.services.db.delete(principals).where(eq(principals.id, otherPrincipalId));
      await m.t.services.db.delete(accounts).where(eq(accounts.id, memberAccountId));
      await m.t.services.db.delete(accounts).where(eq(accounts.id, otherAccountId));
    }
  });

  it('reads with the admin token, proposes, and keeps an unlock in Home Assistant', async () => {
    const owner = await m.client(mara);
    await okResult(owner, 'house.inventory.token', { params: B, body: { token: ADMIN_TOKEN } });

    const refreshed = await okResult<HouseHaAutomationsRefreshResponse>(
      owner,
      'house.haAutomations.refresh',
      {
        params: B,
        body: {},
      },
    );
    expect(refreshed.readWithAdminToken).toBe(true);
    expect(refreshed.missingParts).not.toContain('automation_configs');
    expect(refreshed.counts.automations.total).toBe(3);

    const list = await okResult<HouseHaAutomationsReadResponse>(owner, 'house.haAutomations.read', {
      params: B,
      query: { kind: 'automation' },
    });
    const byId = new Map(list.items.map((i) => [i.haEntityId, i]));
    expect(byId.get('automation.evening_lamp')?.status).toBe('can_move');
    expect(byId.get('automation.guest_lamp')?.status).not.toBe('stays_in_ha');
    expect(byId.get('automation.guest_lamp')?.dependencies.map((d) => d.haEntityId)).toEqual([
      'input_boolean.guest_mode',
    ]);
    const unlock = byId.get('automation.unlock_for_guests');
    expect(unlock?.status).toBe('stays_in_ha');
    expect(unlock?.topAllowlistCode).toBe('unlock_not_allowed');

    const detail = await okResult<HouseHaAutomationDetailResponse>(owner, 'house.haAutomations.detail', {
      params: B,
      query: { kind: 'automation', haEntityId: 'automation.evening_lamp' },
    });
    expect(detail.item.program?.triggers[0]?.kind).toBe('sun');
    expect(detail.item.haSourceId).toBe('evening_lamp_1');
    expect(detail.haWritable).toBe(true);

    const refused = await errorOf(owner, 'house.haAutomations.import', {
      params: B,
      body: { items: [{ kind: 'automation', haEntityId: 'automation.unlock_for_guests' }] },
    });
    expect(refused.details?.code).toBe('not_movable');
    const none = await m.t.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.houseId, houseId));
    expect(none).toHaveLength(0);
  });

  it('brings automations over switched off, with what they need, and only once', async () => {
    const owner = await m.client(mara);
    const imported = await okResult<HouseHaAutomationsImportResponse>(owner, 'house.haAutomations.import', {
      params: B,
      body: {
        items: [
          { kind: 'automation', haEntityId: 'automation.evening_lamp' },
          { kind: 'automation', haEntityId: 'automation.guest_lamp' },
        ],
      },
    });
    const kinds = imported.imported.map((r) => `${r.itemKind}:${r.haEntityId}`).sort();
    expect(kinds).toEqual([
      'automation:automation.evening_lamp',
      'automation:automation.guest_lamp',
      'helper:input_boolean.guest_mode',
    ]);
    for (const r of imported.imported) expect(r.enabled).toBe(false);
    const evening = imported.imported.find((r) => r.haEntityId === 'automation.evening_lamp');
    expect(evening?.name).toBe('Evening lamp');
    expect(evening?.haSourceId).toBe('evening_lamp_1');
    expect(evening?.whombatId).toMatch(/^aut_/);
    expect(imported.counts.automations.imported).toBe(2);

    // The guest automation's trigger points at the helper brought over with it.
    const rows = await m.t.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.houseId, houseId));
    const helper = rows.find((r) => r.itemKind === 'helper');
    const guest = rows.find((r) => r.haEntityId === 'automation.guest_lamp');
    expect(helper?.helperState).toBeTruthy();
    expect(JSON.stringify(guest?.program)).toContain(helper?.id ?? 'missing');

    const again = await okResult<HouseHaAutomationsImportResponse>(owner, 'house.haAutomations.import', {
      params: B,
      body: { items: [{ kind: 'automation', haEntityId: 'automation.evening_lamp' }] },
    });
    expect(again.imported).toHaveLength(0);
    expect(again.skipped).toEqual([
      { kind: 'automation', haEntityId: 'automation.evening_lamp', reason: 'already_imported' },
    ]);

    const [signed] = await m.t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, TEST_BURROW_ID), eq(events.type, 'house.ha_automations_imported')));
    expect(signed).toBeTruthy();
  });

  it('turns on only when something runs it, warns while both are on, and switches Home Assistant’s off', async () => {
    const owner = await m.client(mara);
    const [evening] = await m.t.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.haEntityId, 'automation.evening_lamp'));
    if (!evening) throw new Error('evening lamp not imported');

    const noRuntime = await errorOf(owner, 'house.haAutomations.setEnabled', {
      params: B,
      body: { whombatId: evening.id, enabled: true },
    });
    expect(noRuntime.details?.code).toBe('house_automations_unavailable');

    setHouseHaAutomationRuntime(m.t.services, {
      changed: ({ whombatIds }) => {
        runtimeChanges.push([...whombatIds]);
      },
    });

    const stale = await errorOf(owner, 'house.haAutomations.setEnabled', {
      params: B,
      body: { whombatId: evening.id, enabled: true, revision: evening.revision + 5 },
    });
    expect(stale.details?.code).toBe('stale');

    const switchFirst = await errorOf(owner, 'house.haAutomations.switchOffHa', {
      params: B,
      body: { whombatId: evening.id },
    });
    expect(switchFirst.details?.code).toBe('replacement_off');

    const on = await okResult<HouseHaAutomationSetEnabledResponse>(owner, 'house.haAutomations.setEnabled', {
      params: B,
      body: { whombatId: evening.id, enabled: true, revision: evening.revision },
    });
    expect(on.record.enabled).toBe(true);
    expect(on.bothOn).toBe(true);
    expect(on.record.bothOnSince).not.toBeNull();
    expect(on.offerSwitchOffHa).toBe(true);
    expect(on.haWritable).toBe(true);
    expect(replacements.at(-1)).toMatchObject({
      whombatId: evening.id,
      haEntityId: 'automation.evening_lamp',
      haSourceId: 'evening_lamp_1',
      on: true,
      haStillEnabled: true,
    });
    expect(runtimeChanges.at(-1)).toEqual([evening.id]);

    // Home Assistant refusing the switch-off leaves both on and records nothing.
    fakeHa.setDenyTurnOff(true);
    const denied = await okResult<HouseHaAutomationSwitchOffHaResponse>(
      owner,
      'house.haAutomations.switchOffHa',
      {
        params: B,
        body: { whombatId: evening.id },
      },
    );
    expect(denied.outcome).toBe('ha_access_denied');
    expect(denied.bothOn).toBe(true);
    fakeHa.setDenyTurnOff(false);

    const off = await okResult<HouseHaAutomationSwitchOffHaResponse>(
      owner,
      'house.haAutomations.switchOffHa',
      {
        params: B,
        body: { whombatId: evening.id },
      },
    );
    expect(off.outcome).toBe('switched_off');
    expect(off.bothOn).toBe(false);
    expect(off.record.haSwitchedOffAt).not.toBeNull();
    expect(fakeHa.states.get('automation.evening_lamp')?.state).toBe('off');
    expect(
      fakeHa.serviceCalls.filter(
        (c) => c.domain === 'automation' && c.data.entity_id === 'automation.evening_lamp',
      ),
    ).toHaveLength(2);

    const already = await okResult<HouseHaAutomationSwitchOffHaResponse>(
      owner,
      'house.haAutomations.switchOffHa',
      {
        params: B,
        body: { whombatId: evening.id },
      },
    );
    expect(already.outcome).toBe('already_off');

    // A fresh read that finds Home Assistant's back on shows both on again.
    const st = fakeHa.states.get('automation.evening_lamp');
    if (st) st.state = 'on';
    await okResult(owner, 'house.haAutomations.refresh', { params: B, body: {} });
    const detail = await okResult<HouseHaAutomationDetailResponse>(owner, 'house.haAutomations.detail', {
      params: B,
      query: { kind: 'automation', haEntityId: 'automation.evening_lamp' },
    });
    expect(detail.item.imported?.bothOn).toBe(true);
    expect(detail.item.imported?.haSwitchedOffAt).toBeNull();

    // The owner switched it off by hand in Home Assistant.
    const manual = await okResult<HouseHaAutomationSwitchOffHaResponse>(
      owner,
      'house.haAutomations.switchOffHa',
      {
        params: B,
        body: { whombatId: evening.id, confirmManual: true },
      },
    );
    expect(manual.outcome).toBe('manual_confirmed');
    expect(manual.bothOn).toBe(false);
    expect(manual.nothingRunsIt).toBe(false);

    // Turned off in Whombat while Home Assistant switches its own off: the write itself sees nothing runs it now.
    if (st) st.state = 'on';
    await okResult(owner, 'house.haAutomations.refresh', { params: B, body: {} });
    fakeHa.setDuringTurnOff(async () => {
      const turnedOff = await m.t.services.pipeline.commit(
        houseHaAutomationsSetEnabled,
        { whombatId: evening.id, enabled: false },
        { burrowId: TEST_BURROW_ID, actorId: IDS.mara },
      );
      expect(turnedOff.status).toBe('ok');
    });
    const raced = await okResult<HouseHaAutomationSwitchOffHaResponse>(
      owner,
      'house.haAutomations.switchOffHa',
      {
        params: B,
        body: { whombatId: evening.id },
      },
    );
    fakeHa.setDuringTurnOff(null);
    expect(raced.outcome).toBe('switched_off');
    expect(raced.nothingRunsIt).toBe(true);
    expect(raced.record).toMatchObject({ enabled: false, haStillEnabled: false });

    // Turning it on again leaves it as the next test expects: Whombat's on, Home Assistant's off.
    const [now] = await m.t.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.id, evening.id));
    const back = await okResult<HouseHaAutomationSetEnabledResponse>(
      owner,
      'house.haAutomations.setEnabled',
      {
        params: B,
        body: { whombatId: evening.id, enabled: true, revision: now?.revision },
      },
    );
    expect(back.nothingRunsIt).toBe(false);
  });

  it('switches Home Assistant’s off through a move that holds it, once its replacement is on', async () => {
    const owner = await m.client(mara);
    const [evening] = await m.t.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.haEntityId, 'automation.evening_lamp'));
    if (!evening) throw new Error('evening lamp not imported');
    const [haSource] = await m.t.services.db
      .select()
      .from(houseSources)
      .where(and(eq(houseSources.houseId, houseId), eq(houseSources.engine, 'homeassistant')));
    if (!haSource) throw new Error('no Home Assistant source');
    const at = new Date();
    const moveId = newId('houseMove');
    await m.t.services.db.insert(houseMoves).values({
      id: moveId,
      houseId,
      burrowId: TEST_BURROW_ID,
      scope: 'device',
      state: 'confirmed',
      haSourceId: haSource.id,
      nativeSourceId: haSource.id,
      nativeIntegration: 'shelly',
      sharing: 'shared',
      dependants: {
        haAccessDenied: false,
        haAutomations: [],
        haScripts: [],
        haScenes: [],
        haGroups: [],
        haAreas: [],
        appleHomeBridges: [],
        whombatScenes: [],
        whombatForYouCount: 0,
        whombatScreens: [],
        whombatAutomations: [],
      },
      createdById: IDS.mara,
      createdAt: at,
      updatedAt: at,
    });
    await m.t.services.db.insert(houseHaAutomationHandoffs).values({
      houseId,
      moveId,
      haSourceId: haSource.id,
      haAutomationEntityId: 'automation.evening_lamp',
      haAutomationName: 'Evening lamp',
      createdAt: at,
      updatedAt: at,
    });
    const handoff = async () =>
      (
        await m.t.services.db
          .select()
          .from(houseHaAutomationHandoffs)
          .where(eq(houseHaAutomationHandoffs.moveId, moveId))
      )[0];
    const stopFollowing = followHaAutomationReplacements(m.t.services);
    try {
      // Home Assistant's is on again, and the Whombat one goes off and on: the move hears both.
      const st = fakeHa.states.get('automation.evening_lamp');
      if (st) st.state = 'on';
      await okResult(owner, 'house.haAutomations.refresh', { params: B, body: {} });
      const [before] = await m.t.services.db
        .select()
        .from(houseHaAutomationImports)
        .where(eq(houseHaAutomationImports.id, evening.id));
      const off = await okResult<HouseHaAutomationSetEnabledResponse>(
        owner,
        'house.haAutomations.setEnabled',
        {
          params: B,
          body: { whombatId: evening.id, enabled: false, revision: before?.revision },
        },
      );
      expect((await handoff())?.replacementOn).toBe(false);
      await okResult(owner, 'house.haAutomations.setEnabled', {
        params: B,
        body: { whombatId: evening.id, enabled: true, revision: off.record.revision },
      });
      expect(await handoff()).toMatchObject({ replacementOn: true, status: 'offer_turn_off' });

      const done = await okResult<HouseHaAutomationSwitchOffHaResponse>(
        owner,
        'house.haAutomations.switchOffHa',
        {
          params: B,
          body: { whombatId: evening.id },
        },
      );
      expect(done.outcome).toBe('switched_off');
      expect(done.bothOn).toBe(false);
      expect(fakeHa.states.get('automation.evening_lamp')?.state).toBe('off');
      expect((await handoff())?.status).toBe('turned_off');
    } finally {
      stopFollowing();
      await m.t.services.db.delete(houseMoves).where(eq(houseMoves.id, moveId));
    }
  });

  it('removes only what is off and unused, and House can’t go while anything brought over stays', async () => {
    const owner = await m.client(mara);
    const rows = await m.t.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.houseId, houseId));
    const evening = rows.find((r) => r.haEntityId === 'automation.evening_lamp');
    const guest = rows.find((r) => r.haEntityId === 'automation.guest_lamp');
    const helper = rows.find((r) => r.itemKind === 'helper');
    if (!evening || !guest || !helper) throw new Error('imports missing');

    const stillOn = await errorOf(owner, 'house.haAutomations.remove', {
      params: B,
      body: { whombatId: evening.id },
    });
    expect(stillOn.details?.code).toBe('still_on');

    const inUse = await errorOf(owner, 'house.haAutomations.remove', {
      params: B,
      body: { whombatId: helper.id },
    });
    expect(inUse.details?.code).toBe('in_use');

    const houseGone = await errorOf(owner, 'house.remove', { params: B, body: { name: 'Maple House' } });
    expect(houseGone.details?.code).toBe('has_house_automations');

    // Removing the Home Assistant source would take what was brought over with it.
    const settings = await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B });
    const haSource = settings.sources.find((src) => src.engine === 'homeassistant');
    if (!haSource) throw new Error('no Home Assistant source');
    const sourceGone = await errorOf(owner, 'house.rooms.set', {
      params: B,
      body: {
        revision: settings.revision,
        groups: settings.groups
          .filter((g) => g.kind === 'rooms')
          .map((g, i) => ({ id: g.id, name: g.name, position: i, externalFloorId: g.externalFloorId })),
        rooms: settings.rooms.map((r, i) => ({
          id: r.id,
          groupId: r.groupId,
          name: r.name,
          icon: r.icon,
          position: i,
          externalAreaId: r.externalAreaId,
        })),
        removeSourceIds: [haSource.id],
      },
    });
    expect(sourceGone.details?.code).toBe('has_house_automations');
    expect(
      (await okResult<HouseSettingsResponse>(owner, 'house.settings', { params: B })).sources,
    ).toHaveLength(settings.sources.length);

    // Home Assistant's original is off, so turning this one off leaves nothing running it: the answer says so.
    const offToo = await okResult<HouseHaAutomationSetEnabledResponse>(
      owner,
      'house.haAutomations.setEnabled',
      {
        params: B,
        body: { whombatId: evening.id, enabled: false },
      },
    );
    expect(offToo.nothingRunsIt).toBe(true);
    expect(replacements.at(-1)).toMatchObject({ whombatId: evening.id, on: false });

    for (const id of [evening.id, guest.id, helper.id]) {
      const removed = await okResult<HouseHaAutomationRemoveResponse>(owner, 'house.haAutomations.remove', {
        params: B,
        body: { whombatId: id },
      });
      expect(removed.whombatId).toBe(id);
    }
    const left = await m.t.services.db
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.houseId, houseId));
    expect(left).toHaveLength(0);
  });
});
