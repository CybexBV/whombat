/**
 * Home Assistant's originals of brought-over automations, followed live against a real Postgres. One Home Assistant
 * turned back on by itself (another of its automations, its start, a reload) is switched off there again, recorded,
 * and named once a day; what one look finds is one message. One a person turned on, one nobody can place, one Home
 * Assistant won't switch off, and one a live change brings back within ten minutes run twice, and the owner is named.
 * Two restarts in a row are no loop, a reconnect without a start says no “restart”, one whose copy is off is left
 * alone, and one whose copy is turned off during the call leaves nothing running, which the owner hears.
 *
 * Needs Postgres: the brought-over records (`house_ha_automation_imports`) the watch writes through the commit
 * pipeline, the automations they were adopted as, the signed events that remember who was told today, and the
 * assistant's messages in the owner's Chat with their Inbox rows. Home Assistant is a stand-in WebSocket server that
 * sends `subscribe_entities` events, answers `logbook/get_events` and remembers what it was asked.
 */
import { createServer } from 'node:http';
import { HouseAutomationProgram, type HouseCapabilityMeta, newId } from '@whombat/core';
import { and, asc, eq, like } from 'drizzle-orm';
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
const PERSON = 'usr_example_person';

type Ctx = string | { id: string; user_id: string | null; parent_id?: string | null };
type HaState = { s: string; c: Ctx; lc: number; lu?: number };
type LogLine = Record<string, unknown> & { when: number };

/** Home Assistant's clock runs with the test's, in seconds as it sends them. */
const haNow = () => w.now().getTime() / 1000;

/** A stand-in Home Assistant: states, `subscribe_entities` with its events, its logbook and `automation.turn_off`. */
async function startFakeHa() {
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/api/websocket' });
  const states = new Map<string, HaState>();
  const logbook: LogLine[] = [];
  const subs: { ws: WebSocket; id: number; entityIds: string[] }[] = [];
  const turnOffs: string[] = [];
  const logbookReads: Record<string, unknown>[] = [];
  let turnOffFails = false;
  let beforeTurnOff: ((entityId: string) => Promise<void>) | null = null;
  let onLogbookRead: (() => Promise<void>) | null = null;
  let n = 0;

  const send = (ws: WebSocket, msg: unknown) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  /** One state change, sent to every subscription that follows it, the way Home Assistant compresses it. */
  const change = (entityId: string, s: string, userId: string | null, parentId: string | null = null) => {
    const c = { id: `ctx_${++n}`, user_id: userId, parent_id: parentId };
    const lc = haNow();
    states.set(entityId, { s, c, lc });
    for (const sub of subs)
      if (sub.entityIds.includes(entityId))
        send(sub.ws, { id: sub.id, type: 'event', event: { c: { [entityId]: { '+': { s, c, lc } } } } });
  };

  wss.on('connection', (ws) => {
    let authed = false;
    send(ws, { type: 'auth_required', ha_version: '2026.11.2' });
    ws.on('close', () => {
      for (let i = subs.length - 1; i >= 0; i--) if (subs[i]?.ws === ws) subs.splice(i, 1);
    });
    ws.on('message', async (raw) => {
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
            if (st) a[eid] = { s: st.s, a: {}, c: st.c, lc: st.lc, ...(st.lu ? { lu: st.lu } : {}) };
          }
          return send(ws, { id, type: 'event', event: { a } });
        }
        case 'logbook/get_events': {
          logbookReads.push(msg);
          await onLogbookRead?.();
          const from = Date.parse(String(msg.start_time)) / 1000;
          const to = Date.parse(String(msg.end_time)) / 1000;
          const only = msg.entity_ids as string[] | undefined;
          return ok(
            logbook.filter(
              (l) => l.when >= from && l.when <= to && (!only || only.includes(String(l.entity_id))),
            ),
          );
        }
        case 'subscribe_events':
        case 'unsubscribe_events':
          return ok(null);
        case 'call_service': {
          const data = (msg.service_data ?? {}) as { entity_id?: string };
          if (msg.domain !== 'automation' || msg.service !== 'turn_off' || !data.entity_id)
            return fail('not_found');
          turnOffs.push(data.entity_id);
          await beforeTurnOff?.(data.entity_id);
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
    logbook,
    turnOffs,
    logbookReads,
    change,
    /** Whether the subscription that follows `entityId` is up. */
    follows: (entityId: string) => subs.some((s) => s.entityIds.includes(entityId)),
    setTurnOffFails(v: boolean) {
      turnOffFails = v;
    },
    setBeforeTurnOff(fn: ((entityId: string) => Promise<void>) | null) {
      beforeTurnOff = fn;
    },
    /** Runs while Whombat reads the logbook: after it decided, before it switches anything off. */
    setOnLogbookRead(fn: (() => Promise<void>) | null) {
      onLogbookRead = fn;
    },
    /** A person turns one on while Whombat is away: no event reaches Whombat, the logbook keeps the line. */
    turnedOnUnseen(entityId: string, userId: string) {
      const at = haNow();
      states.set(entityId, { s: 'on', c: { id: `ctx_${++n}`, user_id: userId }, lc: at });
      logbook.push({ when: at, entity_id: entityId, state: 'on', context_user_id: userId });
    },
    /**
     * Home Assistant restarts: every socket drops, and it comes back with `on` set for these, by nobody, and says it
     * started. `ranSince`: those ran before Whombat is back, so their context is a run's.
     */
    restart(on: readonly string[], ranSince: readonly string[] = []) {
      const at = haNow();
      for (const eid of on) {
        const ran = ranSince.includes(eid);
        states.set(eid, {
          s: 'on',
          c: ran
            ? { id: `ctx_run_${++n}`, user_id: null, parent_id: `ctx_trigger_${n}` }
            : `ctx_start_${++n}`,
          lc: at,
          ...(ran ? { lu: at + 40 } : {}),
        });
      }
      logbook.push({ when: at + 20, name: 'Home Assistant', message: 'started', domain: 'homeassistant' });
      for (const c of wss.clients) c.terminate();
    },
    /**
     * Whombat's socket drops while Home Assistant runs on, and these changed meanwhile. `ranSince`: it ran after, so
     * the context Whombat sees is that run's; the logbook keeps the change, with its user when a person made it.
     */
    dropWhile(changes: { entityId: string; userId: string | null; ranSince?: boolean }[]) {
      const at = haNow();
      for (const ch of changes) {
        const c = { id: `ctx_${++n}`, user_id: ch.userId };
        states.set(
          ch.entityId,
          ch.ranSince
            ? { s: 'on', c: { id: `ctx_run_${++n}`, user_id: null, parent_id: c.id }, lc: at, lu: at + 30 }
            : { s: 'on', c, lc: at },
        );
        logbook.push({
          when: at,
          entity_id: ch.entityId,
          state: 'on',
          ...(ch.userId ? { context_user_id: ch.userId } : {}),
        });
      }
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
    // The notices' Inbox rows are made after the commit.
    await w.services.background.settle();
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 15));
  }
}

const record = async (id: string) =>
  (await db().select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.id, id)))[0];

const named = new Set<string>();
/** The assistant's messages about the originals not looked at yet, of one kind. */
async function newNotices(kind: 'switched_back' | 'runs_twice' | 'nothing_runs') {
  const rows = await db()
    .select()
    .from(messages)
    .where(and(eq(messages.authorId, IDS.dusty), like(messages.clientId, `ha-back-on:${kind}:%`)))
    .orderBy(asc(messages.createdAt), asc(messages.id));
  const fresh = rows.filter((m) => !named.has(m.id));
  for (const m of fresh) named.add(m.id);
  return fresh;
}

/** What the owner's Inbox got for one message. */
const inboxFor = async (messageId: string | undefined) =>
  (
    await db()
      .select({ principalId: notifications.principalId, kind: notifications.kind })
      .from(notifications)
      .where(eq(notifications.messageId, messageId ?? ''))
  ).filter((n) => n.principalId === IDS.mara);

const AUTOS = {
  hall: {
    entity: 'automation.example_hall_light',
    name: 'Hall light at sunset',
    backOnAtRestart: false,
    on: true,
  },
  porch: {
    entity: 'automation.example_porch_welcome',
    name: 'Porch welcome',
    backOnAtRestart: false,
    on: true,
  },
  night: { entity: 'automation.example_night_lamp', name: 'Night lamp', backOnAtRestart: false, on: true },
  garage: {
    entity: 'automation.example_garage_close',
    name: 'Garage at night',
    backOnAtRestart: false,
    on: true,
  },
  garden: {
    entity: 'automation.example_garden_lights',
    name: 'Garden lights',
    backOnAtRestart: true,
    on: true,
  },
  study: { entity: 'automation.example_study_fan', name: 'Study fan', backOnAtRestart: true, on: true },
  attic: {
    entity: 'automation.example_attic_heater',
    name: 'Attic heater',
    backOnAtRestart: false,
    on: true,
  },
  shed: { entity: 'automation.example_shed_light', name: 'Shed light', backOnAtRestart: false, on: true },
  kitchen: {
    entity: 'automation.example_kitchen_light',
    name: 'Kitchen light',
    backOnAtRestart: false,
    on: true,
  },
  pool: { entity: 'automation.example_pool_pump', name: 'Pool pump', backOnAtRestart: false, on: true },
  bath: { entity: 'automation.example_bath_fan', name: 'Bath fan', backOnAtRestart: false, on: true },
  loft: { entity: 'automation.example_loft_lamp', name: 'Loft lamp', backOnAtRestart: false, on: true },
  office: {
    entity: 'automation.example_office_heater',
    name: 'Office heater',
    backOnAtRestart: false,
    on: true,
  },
  cellar: {
    entity: 'automation.example_cellar_pump',
    name: 'Cellar pump',
    backOnAtRestart: false,
    on: false,
  },
} as const;
type Key = keyof typeof AUTOS;
const ids = {} as Record<Key, string>;
const principalOf = new Map<string, string>();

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
  // A short burst, so the tests don't wait seconds for each check.
  haOriginalsWatchFor(w.services, { burstMs: 20 });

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

  // Brought over; all but the cellar's turned on (adopted into the Automations list); Home Assistant's original off.
  setHouseHaAutomationRuntime(w.services, { changed: () => undefined });
  const program = HouseAutomationProgram.parse({
    revision: 1,
    triggers: [{ kind: 'state', deviceId: doorId, capabilityId: doorCapId, to: 'on' }],
    steps: [
      { kind: 'capability', deviceId: porchId, capabilityId: porchCapId, command: { kind: 'turn_on' } },
    ],
  });
  for (const key of Object.keys(AUTOS) as Key[]) {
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
    if (a.on) await w.ok(IDS.mara, houseHaAutomationsSetEnabled, { whombatId: id, enabled: true });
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
    fakeHa.states.set(a.entity, {
      s: 'off',
      c: { id: `ctx_off_${key}`, user_id: WHOMBAT_USER },
      lc: haNow() - 3_600,
    });
  }

  bindHouseService(w.services);
  await houseServiceFor(w.services).refreshBurrow(w.burrowId);
  await until(async () => fakeHa.follows(AUTOS.shed.entity));
});

afterAll(async () => {
  setHouseHaAutomationRuntime(w.services, null);
  closeHouseService(w.services);
  haLivePoolFor(w.services).close();
  await fakeHa?.close();
});

/** Waits until the record says Whombat switched Home Assistant's off at the test's now. */
const switchedNow = (key: Key) =>
  until(async () => {
    const row = await record(ids[key]);
    return row?.haSwitchedOffAt?.getTime() === w.now().getTime() ? row : null;
  });
const bothOn = (key: Key) =>
  until(async () => {
    const row = await record(ids[key]);
    return row?.bothOnSince ? row : null;
  });

describe('Home Assistant turns a brought-over automation’s original back on', () => {
  it('follows only the originals, and the first look changes nothing that is already right', async () => {
    for (const key of Object.keys(AUTOS) as Key[]) {
      expect(fakeHa.follows(AUTOS[key].entity)).toBe(true);
      expect((await record(ids[key]))?.haEnabledLastSeen).toBe(false);
    }
    expect(fakeHa.turnOffs).toEqual([]);
    expect(fakeHa.logbookReads).toEqual([]);
  });

  it('switches one turned back on by itself off again, records it and names it once a day', async () => {
    fakeHa.change(AUTOS.hall.entity, 'on', null);
    const off = await switchedNow('hall');
    expect(fakeHa.turnOffs).toEqual([AUTOS.hall.entity]);
    expect(off).toMatchObject({ enabled: true, haEnabledLastSeen: false, bothOnSince: null });
    const [told, ...more] = await newNotices('switched_back');
    expect(more).toEqual([]);
    expect(told?.conversationId).toBe(IDS.dmDusty);
    expect(told?.text).toContain('“Hall light at sunset”');
    // A live change is no restart.
    expect(told?.text).not.toContain('restart');
    expect(told?.mentions).toEqual([]);
    // Only news: it waits in Chat, with no Inbox row or push.
    expect(await inboxFor(told?.id)).toEqual([]);
    const signed = await db()
      .select({ aboutId: events.aboutId, payload: events.payload })
      .from(events)
      .where(and(eq(events.burrowId, w.burrowId), eq(events.type, 'house.ha_automation_switched_back')));
    expect(signed).toEqual([
      {
        aboutId: principalOf.get(ids.hall),
        payload: expect.objectContaining({ whombatId: ids.hall, told: 'switched_back' }),
      },
    ]);

    // Later the same day it happens again: switched off again, and it isn't named a second time.
    w.advance(11 * 60_000);
    fakeHa.change(AUTOS.hall.entity, 'on', null);
    await switchedNow('hall');
    expect(fakeHa.turnOffs).toHaveLength(2);
    expect(await newNotices('switched_back')).toEqual([]);
  });

  it('switches one another Home Assistant automation turned on off as by itself, and names a new one the same day', async () => {
    fakeHa.change(AUTOS.garage.entity, 'on', null, 'ctx_example_other_automation');
    await switchedNow('garage');
    expect(fakeHa.turnOffs.at(-1)).toBe(AUTOS.garage.entity);
    const [told, ...more] = await newNotices('switched_back');
    expect(more).toEqual([]);
    expect(told?.text).toContain('“Garage at night”');
    expect(told?.text).not.toContain('Hall light');
  });

  it('stops switching one a live change brings back within ten minutes: both run, and the owner is named once', async () => {
    w.advance(60_000);
    const before = fakeHa.turnOffs.length;
    fakeHa.change(AUTOS.hall.entity, 'on', null);
    const both = await bothOn('hall');
    expect(fakeHa.turnOffs).toHaveLength(before);
    expect(both).toMatchObject({ enabled: true, haEnabledLastSeen: true, haSwitchedOffAt: null });
    const [told, ...more] = await newNotices('runs_twice');
    expect(more).toEqual([]);
    expect(told?.text).toContain('“Hall light at sunset”');
    expect(told?.mentions).toEqual([IDS.mara]);
    expect(await inboxFor(told?.id)).toEqual([{ principalId: IDS.mara, kind: 'mention' }]);
  });

  it('leaves one a person turned on in Home Assistant on, marked running twice', async () => {
    fakeHa.change(AUTOS.porch.entity, 'on', PERSON);
    const both = await bothOn('porch');
    expect(fakeHa.turnOffs).not.toContain(AUTOS.porch.entity);
    expect(both).toMatchObject({ haEnabledLastSeen: true, haSwitchedOffAt: null });
    const [told] = await newNotices('runs_twice');
    expect(told?.text).toContain('“Porch welcome”');
    expect(await newNotices('switched_back')).toEqual([]);
  });

  it('marks one Home Assistant won’t switch off as running twice', async () => {
    fakeHa.setTurnOffFails(true);
    try {
      fakeHa.change(AUTOS.night.entity, 'on', null);
      const both = await bothOn('night');
      expect(fakeHa.turnOffs).toContain(AUTOS.night.entity);
      expect(both).toMatchObject({ haEnabledLastSeen: true, haSwitchedOffAt: null });
      const [told] = await newNotices('runs_twice');
      expect(told?.text).toContain('“Night lamp”');
    } finally {
      fakeHa.setTurnOffFails(false);
    }
  });

  it('leaves one alone whose Whombat copy is off: nothing is switched or said', async () => {
    const before = fakeHa.turnOffs.length;
    fakeHa.change(AUTOS.cellar.entity, 'on', null);
    const row = await until(async () => {
      const r = await record(ids.cellar);
      return r?.haEnabledLastSeen ? r : null;
    });
    expect(row).toMatchObject({ enabled: false, haSwitchedOffAt: null, bothOnSince: null });
    expect(fakeHa.turnOffs).toHaveLength(before);
    for (const kind of ['switched_back', 'runs_twice', 'nothing_runs'] as const)
      expect(await newNotices(kind)).toEqual([]);
  });

  it('names only the new one when a later check the same day finds a named one again', async () => {
    fakeHa.change(AUTOS.kitchen.entity, 'on', null);
    await switchedNow('kitchen');
    const [first] = await newNotices('switched_back');
    expect(first?.text).toContain('“Kitchen light”');

    // Later the same day one burst brings the kitchen light back with the pool pump: both are switched off again, and
    // the one message names only the pool pump.
    w.advance(11 * 60_000);
    fakeHa.change(AUTOS.kitchen.entity, 'on', null);
    fakeHa.change(AUTOS.pool.entity, 'on', null);
    await switchedNow('kitchen');
    await switchedNow('pool');
    const [next, ...more] = await newNotices('switched_back');
    expect(more).toEqual([]);
    expect(next?.text).toContain('“Pool pump”');
    expect(next?.text).not.toContain('Kitchen light');
  });

  it('tells what one restart brought back in one message, and a second restart three minutes later is no loop', async () => {
    w.advance(11 * 60_000);
    const before = fakeHa.turnOffs.length;
    // The study fan ran before Whombat was back: its context is that run's, and Home Assistant's start places it.
    fakeHa.restart([AUTOS.garden.entity, AUTOS.study.entity], [AUTOS.study.entity]);
    await switchedNow('garden');
    await switchedNow('study');
    expect(fakeHa.turnOffs.slice(before).sort()).toEqual([AUTOS.garden.entity, AUTOS.study.entity].sort());
    const [told, ...more] = await newNotices('switched_back');
    expect(more).toEqual([]);
    expect(told?.text).toContain('“Garden lights”');
    expect(told?.text).toContain('“Study fan”');
    expect(told?.text).toContain('2');
    expect(told?.text).toContain('restart');
    // Home Assistant turns the garden lights on at every start: the message says what stops that.
    expect(told?.text).toContain('initial_state: true');
    // The ones already running twice stay as they were.
    expect((await record(ids.porch))?.bothOnSince).not.toBeNull();

    // Home Assistant restarts again three minutes later: switched off again, nothing runs twice, nothing said again.
    w.advance(3 * 60_000);
    const second = fakeHa.turnOffs.length;
    fakeHa.restart([AUTOS.garden.entity, AUTOS.study.entity]);
    const garden = await switchedNow('garden');
    const study = await switchedNow('study');
    expect(fakeHa.turnOffs.slice(second).sort()).toEqual([AUTOS.garden.entity, AUTOS.study.entity].sort());
    expect(garden.bothOnSince).toBeNull();
    expect(study.bothOnSince).toBeNull();
    expect(await newNotices('switched_back')).toEqual([]);
    expect(await newNotices('runs_twice')).toEqual([]);
  });

  it('on a reconnect without a start, asks the logbook who did it and never says “restart”', async () => {
    // The next day: each is named again when it happens again.
    w.advance(24 * 60 * 60_000);
    const before = fakeHa.turnOffs.length;
    fakeHa.dropWhile([
      // Home Assistant turned it on (a reload, another automation) and nothing ran since: switched off.
      { entityId: AUTOS.garage.entity, userId: null },
      // A person turned it on and it ran since: the logbook names them, so it stays on.
      { entityId: AUTOS.attic.entity, userId: PERSON, ranSince: true },
    ]);
    await switchedNow('garage');
    await bothOn('attic');
    expect(fakeHa.turnOffs.slice(before)).toEqual([AUTOS.garage.entity]);
    expect(fakeHa.logbookReads.length).toBeGreaterThan(0);
    const [off] = await newNotices('switched_back');
    expect(off?.text).toContain('“Garage at night”');
    expect(off?.text).not.toContain('restart');
    const [twice] = await newNotices('runs_twice');
    expect(twice?.text).toContain('“Attic heater”');
  });

  it('leaves one on that nobody can place: it ran since, and the logbook doesn’t say who turned it on', async () => {
    w.advance(60_000);
    const before = fakeHa.turnOffs.length;
    fakeHa.dropWhile([{ entityId: AUTOS.shed.entity, userId: null, ranSince: true }]);
    // The logbook keeps no line for it (Home Assistant left the change out).
    fakeHa.logbook.splice(fakeHa.logbook.length - 1, 1);
    await bothOn('shed');
    expect(fakeHa.turnOffs).toHaveLength(before);
    const [twice] = await newNotices('runs_twice');
    expect(twice?.text).toContain('“Shed light”');
  });

  it('switches off one that ran since when the logbook’s line has no user and Home Assistant didn’t start', async () => {
    w.advance(60_000);
    const before = fakeHa.turnOffs.length;
    fakeHa.dropWhile([{ entityId: AUTOS.bath.entity, userId: null, ranSince: true }]);
    await switchedNow('bath');
    expect(fakeHa.turnOffs.slice(before)).toEqual([AUTOS.bath.entity]);
    const [told] = await newNotices('switched_back');
    expect(told?.text).toContain('“Bath fan”');
    expect(told?.text).not.toContain('restart');
  });

  it('keeps a person’s turn-on that a restart hid on: without initial_state it runs twice', async () => {
    w.advance(60_000);
    const before = fakeHa.turnOffs.length;
    fakeHa.turnedOnUnseen(AUTOS.loft.entity, PERSON);
    w.advance(60_000);
    fakeHa.restart([AUTOS.loft.entity]);
    await bothOn('loft');
    expect(fakeHa.turnOffs).toHaveLength(before);
    const [twice] = await newNotices('runs_twice');
    expect(twice?.text).toContain('“Loft lamp”');
    expect(await newNotices('switched_back')).toEqual([]);
  });

  it('leaves one alone whose Whombat copy is turned off after the decision, before the call', async () => {
    w.advance(60_000);
    const before = fakeHa.turnOffs.length;
    fakeHa.setOnLogbookRead(async () => {
      fakeHa.setOnLogbookRead(null);
      await w.ok(IDS.mara, houseHaAutomationsSetEnabled, { whombatId: ids.office, enabled: false });
    });
    try {
      fakeHa.dropWhile([{ entityId: AUTOS.office.entity, userId: null }]);
      const row = await until(async () => {
        const r = await record(ids.office);
        return r?.haEnabledLastSeen ? r : null;
      });
      // Home Assistant's is the one that runs now: nothing is switched off, and nothing is said.
      expect(row).toMatchObject({ enabled: false, bothOnSince: null });
      expect(fakeHa.turnOffs).toHaveLength(before);
      for (const kind of ['switched_back', 'runs_twice', 'nothing_runs'] as const)
        expect(await newNotices(kind)).toEqual([]);
    } finally {
      fakeHa.setOnLogbookRead(null);
    }
  });

  it('says nothing runs it when its Whombat copy is turned off just as Home Assistant’s is switched off', async () => {
    w.advance(60_000);
    fakeHa.setBeforeTurnOff(async () => {
      await w.ok(IDS.mara, houseHaAutomationsSetEnabled, { whombatId: ids.garden, enabled: false });
    });
    try {
      fakeHa.change(AUTOS.garden.entity, 'on', null);
      const row = await switchedNow('garden');
      expect(row).toMatchObject({ enabled: false, haEnabledLastSeen: false, bothOnSince: null });
      const [told, ...more] = await newNotices('nothing_runs');
      expect(more).toEqual([]);
      expect(told?.text).toContain('“Garden lights”');
      expect(await newNotices('switched_back')).toEqual([]);
    } finally {
      fakeHa.setBeforeTurnOff(null);
    }
  });
});
