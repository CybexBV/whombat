/**
 * Home Assistant's originals of brought-over automations, followed live against a real Postgres: one Home Assistant
 * turned back on by itself is switched off there again, recorded and told once; one a person turned on is left on and
 * marked running twice, with a notice; one Home Assistant won't switch off is marked running twice too; one that comes
 * back within ten minutes isn't switched again; and a reconnect with an original on is handled like a restart.
 *
 * Needs Postgres: the brought-over records (`house_ha_automation_imports`) the watch writes through the commit
 * pipeline, the automations they were adopted as, and the notices those post in the owner's own Chat. Home Assistant
 * is a stand-in WebSocket server that sends `subscribe_entities` events and remembers what it was asked.
 */
import { createServer } from 'node:http';
import { HouseAutomationProgram, type HouseCapabilityMeta, newId } from '@whombat/core';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  automations,
  events,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHaAutomationImports,
  houseRooms,
  houseSources,
  houses,
  messages,
  notifications,
} from '../db/schema/index';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { HaLivePool, haLivePoolFor, setHaLivePoolForTest } from '../things/kinds/ha-live';
import { bufferMessages, haSession, type OpenHomeAssistantOptions } from '../things/kinds/ha-socket';
import { houseHaAutomationsSetEnabled } from './commands-ha-automations';
import { setHouseHaAutomationRuntime } from './ha-automations-hook';
import { haOriginalsWatchFor } from './ha-automations-originals-watch';
import { bindHouseService, closeHouseService } from './index';
import { houseServiceFor } from './service';

const w = useAutomationWorld();
const db = () => w.services.db;
const TOKEN = 'ha-token-for-originals';
const WHOMBAT_USER = 'usr_whombat';

type Ctx = string | { id: string; user_id: string | null };

/** A stand-in Home Assistant: states, `subscribe_entities` with its events, and `automation.turn_off`. */
async function startFakeHa() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const states = new Map<string, { s: string; c: Ctx }>();
  const subs: { ws: WebSocket; id: number; entityIds: string[] }[] = [];
  const turnOffs: string[] = [];
  let turnOffFails = false;
  let n = 0;

  const send = (ws: WebSocket, msg: unknown) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  /** One state change, sent to every subscription that follows it, the way Home Assistant compresses it. */
  const change = (entityId: string, s: string, userId: string | null) => {
    const c = { id: `ctx_${++n}`, user_id: userId };
    states.set(entityId, { s, c });
    for (const sub of subs)
      if (sub.entityIds.includes(entityId))
        send(sub.ws, { id: sub.id, type: 'event', event: { c: { [entityId]: { '+': { s, c, lc: n } } } } });
  };

  wss.on('connection', (ws) => {
    let authed = false;
    send(ws, { type: 'auth_required', ha_version: '2026.11.2' });
    ws.on('close', () => {
      for (let i = subs.length - 1; i >= 0; i--) if (subs[i]?.ws === ws) subs.splice(i, 1);
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as Record<string, unknown>;
      if (!authed) {
        if (msg.type !== 'auth') return;
        authed = msg.access_token === TOKEN;
        send(
          ws,
          authed ? { type: 'auth_ok', ha_version: '2026.11.2' } : { type: 'auth_invalid', message: 'no' },
        );
        return;
      }
      const id = msg.id as number;
      const ok = (result: unknown) => send(ws, { id, type: 'result', success: true, result });
      const fail = (code: string) =>
        send(ws, { id, type: 'result', success: false, error: { code, message: code } });
      switch (msg.type) {
        case 'auth/current_user':
          return ok({ id: WHOMBAT_USER, name: 'Whombat', is_owner: false, is_admin: true });
        case 'subscribe_entities': {
          const entityIds = ((msg.entity_ids as string[]) ?? []).slice();
          subs.push({ ws, id, entityIds });
          ok(null);
          const a: Record<string, unknown> = {};
          for (const eid of entityIds) {
            const st = states.get(eid);
            if (st) a[eid] = { s: st.s, a: {}, c: st.c, lc: 1 };
          }
          return send(ws, { id, type: 'event', event: { a } });
        }
        case 'subscribe_events':
        case 'unsubscribe_events':
          return ok(null);
        case 'call_service': {
          const data = (msg.service_data ?? {}) as { entity_id?: string };
          if (msg.domain !== 'automation' || msg.service !== 'turn_off' || !data.entity_id)
            return fail('not_found');
          turnOffs.push(data.entity_id);
          if (turnOffFails) return fail('home_assistant_error');
          change(data.entity_id, 'off', WHOMBAT_USER);
          return ok({ context: { id: `ctx_call_${turnOffs.length}` } });
        }
        case 'ping':
          return send(ws, { id, type: 'pong' });
        default:
          // Registry reads after a reconnect find a Home Assistant that is still starting: nothing changes.
          return fail('unknown_command');
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    port: typeof addr === 'object' && addr ? addr.port : 0,
    states,
    turnOffs,
    change,
    /** Whether the subscription that follows `entityId` is up. */
    follows: (entityId: string) => subs.some((s) => s.entityIds.includes(entityId)),
    setTurnOffFails(v: boolean) {
      turnOffFails = v;
    },
    /** Home Assistant restarts: every socket drops, and it comes back with `on` set for these, by nobody. */
    restart(on: readonly string[]) {
      for (const eid of on) states.set(eid, { s: 'on', c: `ctx_start_${++n}` });
      for (const c of wss.clients) c.terminate();
    },
    async close() {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let fakeHa: Awaited<ReturnType<typeof startFakeHa>>;
let houseId = '';
let haSourceId = '';

const meta = (m: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta => ({
  deviceClass: null,
  unit: null,
  min: null,
  max: null,
  step: null,
  ...m,
});

/** Waits for something the watch does in the background (a Home Assistant event, a reconnect). */
async function until<T>(read: () => Promise<T | null | undefined | false>, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    await haOriginalsWatchFor(w.services).idle();
    // Its notices' Inbox rows are made after the commit.
    await w.services.background.settle();
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 15));
  }
}

const record = async (id: string) =>
  (await db().select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.id, id)))[0];

/** The notices one automation posted, by kind (`off`: switched off again, `twice`: both run). */
const notices = (id: string, kind: 'off' | 'twice') =>
  db()
    .select()
    .from(messages)
    .where(
      and(eq(messages.authorId, principalOf.get(id) ?? ''), like(messages.clientId, `ha-back-on:${kind}:%`)),
    );

const principalOf = new Map<string, string>();

/** What the owner's Inbox got for one message. */
const inboxFor = async (messageId: string | undefined) =>
  (
    await db()
      .select({ principalId: notifications.principalId, kind: notifications.kind })
      .from(notifications)
      .where(eq(notifications.messageId, messageId ?? ''))
  ).filter((n) => n.principalId === IDS.mara);

const AUTOS = {
  hall: { entity: 'automation.example_hall_light', name: 'Hall light at sunset', backOnAtRestart: false },
  porch: { entity: 'automation.example_porch_welcome', name: 'Porch welcome', backOnAtRestart: false },
  night: { entity: 'automation.example_night_lamp', name: 'Night lamp', backOnAtRestart: false },
  garden: { entity: 'automation.example_garden_lights', name: 'Garden lights', backOnAtRestart: true },
} as const;
const ids = {} as Record<keyof typeof AUTOS, string>;

beforeAll(async () => {
  fakeHa = await startFakeHa();
  const pool = new HaLivePool(
    w.services,
    async (_services, _row, deadlineMs, options?: OpenHomeAssistantOptions) => {
      const ws = new WebSocket(`ws://127.0.0.1:${fakeHa.port}/api/websocket`, {
        maxPayload: options?.maxPayload,
      });
      const q = bufferMessages(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', (err) => reject(err));
      });
      return haSession(q, options?.accessToken ?? TOKEN, deadlineMs);
    },
    { backoffFirstMs: 30, backoffMaxMs: 100, subRetryFirstMs: 25, subRetryMaxMs: 60 },
  );
  setHaLivePoolForTest(w.services, pool);

  const now = w.now();
  const at = { createdAt: now, updatedAt: now };
  const connId = await insertConnection(w.services, {
    catalogId: 'homeassistant',
    burrowId: w.burrowId,
    connectedById: IDS.mara,
    label: 'Home Assistant',
    fields: { url: 'http://homeassistant.example.com:8123' },
    secret: TOKEN,
  });
  houseId = newId('house');
  haSourceId = newId('houseSource');
  const groupId = newId('houseGroup');
  const roomId = newId('houseRoom');
  const [doorId, porchId] = [newId('houseDevice'), newId('houseDevice')];
  const [doorCapId, porchCapId] = [newId('houseCapability'), newId('houseCapability')];
  await db()
    .insert(houses)
    .values({ id: houseId, burrowId: w.burrowId, name: 'Home', ...at });
  await db()
    .insert(houseSources)
    .values({
      id: haSourceId,
      houseId,
      burrowId: w.burrowId,
      engine: 'homeassistant',
      connectionId: connId,
      name: 'Home Assistant',
      ...at,
    });
  await db()
    .insert(houseGroups)
    .values({ id: groupId, houseId, name: 'Rooms', ...at });
  await db()
    .insert(houseRooms)
    .values({ id: roomId, houseId, groupId, name: 'Hall', ...at });
  const device = {
    houseId,
    sourceId: haSourceId,
    engine: 'homeassistant' as const,
    placement: 'room' as const,
  };
  await db()
    .insert(houseDevices)
    .values([
      {
        ...device,
        id: doorId,
        roomId,
        name: 'Front door',
        deviceClass: 'door',
        externalId: 'ha-door',
        ...at,
      },
      {
        ...device,
        id: porchId,
        roomId,
        name: 'Porch light',
        deviceClass: 'everyday',
        externalId: 'ha-porch',
        ...at,
      },
    ]);
  await db()
    .insert(houseCapabilities)
    .values([
      {
        id: doorCapId,
        houseId,
        deviceId: doorId,
        sourceId: haSourceId,
        kind: 'binary',
        name: 'Front door',
        externalId: 'binary_sensor.example_front_door',
        entityId: 'binary_sensor.example_front_door',
        readOnly: true,
        meta: meta({ deviceClass: 'door', haDomain: 'binary_sensor' }),
        position: 0,
        ...at,
      },
      {
        id: porchCapId,
        houseId,
        deviceId: porchId,
        sourceId: haSourceId,
        kind: 'light',
        name: 'Porch light',
        externalId: 'light.example_porch',
        entityId: 'light.example_porch',
        meta: meta({ haDomain: 'light' }),
        position: 0,
        ...at,
      },
    ]);

  // Every one brought over, turned on (adopted into the Automations list), and Home Assistant's original off.
  setHouseHaAutomationRuntime(w.services, { changed: () => undefined });
  const program = HouseAutomationProgram.parse({
    revision: 1,
    triggers: [{ kind: 'state', deviceId: doorId, capabilityId: doorCapId, to: 'on' }],
    steps: [
      { kind: 'capability', deviceId: porchId, capabilityId: porchCapId, command: { kind: 'turn_on' } },
    ],
  });
  for (const key of Object.keys(AUTOS) as (keyof typeof AUTOS)[]) {
    const a = AUTOS[key];
    const id = newId('automation');
    ids[key] = id;
    await db()
      .insert(houseHaAutomationImports)
      .values({
        id,
        houseId,
        sourceId: haSourceId,
        burrowId: w.burrowId,
        itemKind: 'automation',
        haEntityId: a.entity,
        haSourceId: key,
        name: a.name,
        enabled: false,
        revision: 1,
        program,
        changes: a.backOnAtRestart
          ? [{ code: 'ha_turns_it_back_on', entityId: a.entity, targetName: a.name }]
          : [],
        haEnabledLastSeen: true,
        importedAt: now,
        updatedAt: now,
      });
    await w.ok(IDS.mara, houseHaAutomationsSetEnabled, { whombatId: id, enabled: true });
    await db()
      .update(houseHaAutomationImports)
      .set({
        haEnabledLastSeen: false,
        haSwitchedOffAt: new Date(now.getTime() - 3_600_000),
        bothOnSince: null,
      })
      .where(eq(houseHaAutomationImports.id, id));
    const [adopted] = await db()
      .select({ principalId: automations.principalId })
      .from(automations)
      .where(eq(automations.id, id));
    if (adopted) principalOf.set(id, adopted.principalId);
    fakeHa.states.set(a.entity, { s: 'off', c: { id: `ctx_off_${key}`, user_id: WHOMBAT_USER } });
  }

  bindHouseService(w.services);
  await houseServiceFor(w.services).refreshBurrow(w.burrowId);
  await until(async () => fakeHa.follows(AUTOS.garden.entity));
});

afterAll(async () => {
  setHouseHaAutomationRuntime(w.services, null);
  closeHouseService(w.services);
  haLivePoolFor(w.services).close();
  await fakeHa?.close();
});

describe('Home Assistant turns a brought-over automation’s original back on', () => {
  it('follows only the originals, and the first look changes nothing that is already right', async () => {
    for (const key of Object.keys(AUTOS) as (keyof typeof AUTOS)[]) {
      expect(fakeHa.follows(AUTOS[key].entity)).toBe(true);
      expect((await record(ids[key]))?.haEnabledLastSeen).toBe(false);
    }
    expect(fakeHa.turnOffs).toEqual([]);
  });

  it('switches one turned back on by itself off again, records it and tells the owner once', async () => {
    const id = ids.hall;
    fakeHa.change(AUTOS.hall.entity, 'on', null);
    const off = await until(async () => {
      const row = await record(id);
      return row?.haSwitchedOffAt && row.haSwitchedOffAt.getTime() === w.now().getTime() ? row : null;
    });
    expect(fakeHa.turnOffs).toEqual([AUTOS.hall.entity]);
    expect(off).toMatchObject({ enabled: true, haEnabledLastSeen: false, bothOnSince: null });
    const told = await notices(id, 'off');
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('“Hall light at sunset”');
    expect(told[0]?.text).not.toContain('initial_state');
    expect(told[0]?.mentions).toEqual([]);
    // Only news: it waits in Chat, with no Inbox row or push.
    expect(await inboxFor(told[0]?.id)).toEqual([]);
    const signed = await db()
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, w.burrowId), eq(events.type, 'house.ha_automation_switched_back')));
    expect(signed.map((e) => e.payload.whombatId)).toEqual([id]);

    // Later the same day it happens again: switched off again, and nobody is told a second time.
    w.advance(11 * 60_000);
    fakeHa.change(AUTOS.hall.entity, 'on', null);
    await until(
      async () =>
        fakeHa.turnOffs.length === 2 && (await record(id))?.haSwitchedOffAt?.getTime() === w.now().getTime(),
    );
    expect(await notices(id, 'off')).toHaveLength(1);
  });

  it('stops switching one that comes back within ten minutes: both run, and the owner hears so', async () => {
    const id = ids.hall;
    w.advance(60_000);
    fakeHa.change(AUTOS.hall.entity, 'on', null);
    const both = await until(async () => {
      const row = await record(id);
      return row?.bothOnSince ? row : null;
    });
    expect(fakeHa.turnOffs).toHaveLength(2);
    expect(both).toMatchObject({ enabled: true, haEnabledLastSeen: true, haSwitchedOffAt: null });
    const told = await notices(id, 'twice');
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('“Hall light at sunset”');
    expect(told[0]?.mentions).toEqual([IDS.mara]);
    expect(await inboxFor(told[0]?.id)).toEqual([{ principalId: IDS.mara, kind: 'mention' }]);
  });

  it('leaves one a person turned on in Home Assistant on, marked running twice, with a notice', async () => {
    const id = ids.porch;
    fakeHa.change(AUTOS.porch.entity, 'on', 'usr_example_person');
    const both = await until(async () => {
      const row = await record(id);
      return row?.bothOnSince ? row : null;
    });
    expect(fakeHa.turnOffs).not.toContain(AUTOS.porch.entity);
    expect(both).toMatchObject({ haEnabledLastSeen: true, haSwitchedOffAt: null });
    const told = await notices(id, 'twice');
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('“Porch welcome”');
    expect(await notices(id, 'off')).toHaveLength(0);
  });

  it('marks one Home Assistant won’t switch off as running twice, with a notice', async () => {
    const id = ids.night;
    fakeHa.setTurnOffFails(true);
    try {
      fakeHa.change(AUTOS.night.entity, 'on', null);
      const both = await until(async () => {
        const row = await record(id);
        return row?.bothOnSince ? row : null;
      });
      expect(fakeHa.turnOffs).toContain(AUTOS.night.entity);
      expect(both).toMatchObject({ haEnabledLastSeen: true, haSwitchedOffAt: null });
      expect(await notices(id, 'twice')).toHaveLength(1);
    } finally {
      fakeHa.setTurnOffFails(false);
    }
  });

  it('handles a reconnect with an original on like a restart', async () => {
    const id = ids.garden;
    w.advance(11 * 60_000);
    const before = fakeHa.turnOffs.length;
    fakeHa.restart([AUTOS.garden.entity]);
    const off = await until(async () => {
      const row = await record(id);
      return row?.haSwitchedOffAt?.getTime() === w.now().getTime() ? row : null;
    });
    expect(fakeHa.turnOffs.slice(before)).toEqual([AUTOS.garden.entity]);
    expect(off).toMatchObject({ haEnabledLastSeen: false, bothOnSince: null });
    const told = await notices(id, 'off');
    expect(told).toHaveLength(1);
    expect(told[0]?.text).toContain('“Garden lights”');
    // Home Assistant turns it on at every restart: the notice says what stops that.
    expect(told[0]?.text).toContain('initial_state: true');
    // The ones already running twice stay as they were.
    expect((await record(ids.porch))?.bothOnSince).not.toBeNull();
  });
});
