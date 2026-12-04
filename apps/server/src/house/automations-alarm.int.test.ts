/**
 * House automations with Whombat's own alarm on real Postgres: one starts on the alarm's state, checks it in a
 * condition, arms it, turns it off (and the alarm's log names it), and an arm the alarm refuses is a failed step
 * with the alarm's reason.
 *
 * Needs Postgres: the alarm's settings and state (`house_alarms`), its log lines and the automations' runs go through
 * the commit pipeline. The Home Assistant bridge is a stand-in that only remembers what it was asked, so no device is
 * ever touched.
 */
import type { AutomationDefinitionInput, HouseCapabilityState } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  automationRunSteps,
  automationRuns,
  events,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { IDS, useAutomationWorld } from '../test/automations';
import { houseAlarmSet } from './alarm-commands';
import { HouseAutomationsService } from './automations-service';
import { houseDoor } from './commands-actions';
import type { EngineActionRequest } from './engine';
import { houseServiceFor } from './service';

const w = useAutomationWorld();

const HOUSE = 'hse_alarm_automations';
const HA_SRC = 'hsr_alarm_ha';
const PORCH = { device: 'hdv_alarm_porch', cap: 'hcp_alarm_porch', entity: 'light.porch' };
const DOOR = { device: 'hdv_alarm_door', cap: 'hcp_alarm_door', entity: 'binary_sensor.front_door' };
const BARE_META = { deviceClass: null, unit: null, min: null, max: null, step: null };

/** A Home Assistant bridge that only remembers what it was asked to do. */
class FakeBridge {
  acts: EngineActionRequest[] = [];
  states = new Map<string, HouseCapabilityState>();
  async act(req: EngineActionRequest) {
    this.acts.push(req);
    return { outcome: 'done' as const, haContextId: null, errorCode: null, detail: null };
  }
  stateOf(_sourceId: string, lookup: { externalId: string }) {
    const state = this.states.get(lookup.externalId);
    return state ? { state, contextId: null } : null;
  }
}

let bridge: FakeBridge;
let svc: HouseAutomationsService;
let alarm: { device: string; cap: string };

async function seedHouse(): Promise<void> {
  const db = w.services.db;
  const at = w.now();
  await db
    .insert(houses)
    .values({ id: HOUSE, burrowId: w.burrowId, name: 'Home', createdAt: at, updatedAt: at });
  await db
    .insert(houseGroups)
    .values({ id: 'hgp_alarm_main', houseId: HOUSE, name: 'Inside', createdAt: at, updatedAt: at });
  await db.insert(houseRooms).values({
    id: 'hrm_alarm_hall',
    houseId: HOUSE,
    groupId: 'hgp_alarm_main',
    name: 'Hall',
    createdAt: at,
    updatedAt: at,
  });
  await db.insert(houseSources).values({
    id: HA_SRC,
    houseId: HOUSE,
    burrowId: w.burrowId,
    engine: 'homeassistant',
    name: 'Bridge',
    createdAt: at,
    updatedAt: at,
  });
  const device = (id: string, name: string, deviceClass: 'everyday' | 'door') => ({
    id,
    houseId: HOUSE,
    sourceId: HA_SRC,
    engine: 'homeassistant' as const,
    placement: 'room' as const,
    roomId: 'hrm_alarm_hall',
    name,
    deviceClass,
    externalId: `${id}-ext`,
    createdAt: at,
    updatedAt: at,
  });
  await db
    .insert(houseDevices)
    .values([device(PORCH.device, 'Porch light', 'everyday'), device(DOOR.device, 'Front door', 'door')]);
  await db.insert(houseCapabilities).values([
    {
      id: PORCH.cap,
      houseId: HOUSE,
      deviceId: PORCH.device,
      sourceId: HA_SRC,
      kind: 'light',
      name: 'Porch light',
      externalId: PORCH.entity,
      entityId: PORCH.entity,
      meta: BARE_META,
      createdAt: at,
      updatedAt: at,
    },
    {
      id: DOOR.cap,
      houseId: HOUSE,
      deviceId: DOOR.device,
      sourceId: HA_SRC,
      kind: 'binary',
      name: 'Front door',
      externalId: DOOR.entity,
      entityId: DOOR.entity,
      meta: { ...BARE_META, deviceClass: 'door' },
      createdAt: at,
      updatedAt: at,
    },
  ]);
}

/** The alarm on, guarding the front door when away, with no exit delay and an entry delay when away. */
async function setUpAlarm(): Promise<void> {
  await w.ok(IDS.mara, houseAlarmSet, {
    config: {
      enabled: true,
      name: 'Alarm',
      sensors: [{ deviceId: DOOR.device, capabilityId: DOOR.cap, modes: ['armed_away'], instant: false }],
      exitDelaySeconds: { armed_home: 0, armed_away: 0, armed_night: 0 },
      entryDelaySeconds: { armed_home: 0, armed_away: 30, armed_night: 0 },
    },
  } as never);
  const [row] = await w.services.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, HOUSE));
  if (!row) throw new Error('no alarm');
  alarm = { device: row.deviceId, cap: row.capabilityId };
  await houseServiceFor(w.services).alarm.startBurrow(w.burrowId);
}

const door = (command: 'arm_home' | 'arm_away' | 'arm_night' | 'disarm') => ({
  deviceId: alarm.device,
  capabilityId: alarm.cap,
  action: { kind: 'door' as const, command },
});

const alarmStep = (command: 'arm_home' | 'arm_away' | 'arm_night' | 'disarm') => ({
  kind: 'capability',
  deviceId: alarm.device,
  capabilityId: alarm.cap,
  command: { kind: 'door', command },
});

const porchOn = {
  kind: 'capability',
  deviceId: PORCH.device,
  capabilityId: PORCH.cap,
  command: { kind: 'turn_on' },
};

const def = (p: unknown): AutomationDefinitionInput =>
  ({ version: 1, conversationId: IDS.general, triggers: [], steps: [], house: p }) as never;

const alarmState = () => houseServiceFor(w.services).alarm.runtimeStateFor(w.burrowId);

async function runs(automationId: string) {
  return w.services.db.select().from(automationRuns).where(eq(automationRuns.automationId, automationId));
}

/** Runs a server-run automation now and waits until its run is recorded. */
async function runOnServer(automationId: string) {
  const before = (await runs(automationId)).length;
  expect(await svc.runNow(w.burrowId, automationId)).toBe(true);
  await vi.waitFor(async () => expect((await runs(automationId)).length).toBeGreaterThan(before));
  await svc.idle();
  const all = await runs(automationId);
  const last = all.sort((a, b) => a.number - b.number).at(-1);
  if (!last) throw new Error('no run');
  const steps = await w.services.db
    .select()
    .from(automationRunSteps)
    .where(eq(automationRunSteps.runId, last.id));
  return { run: last, steps };
}

/** The owner puts the alarm back to disarmed for the next test. */
async function disarmAsOwner(): Promise<void> {
  if (alarmState()?.state !== 'disarmed') await w.ok(IDS.mara, houseDoor, door('disarm'));
  await houseServiceFor(w.services).alarm.flushBurrow(w.burrowId);
}

describe('house automations and Whombat’s own alarm', () => {
  beforeAll(async () => {
    await seedHouse();
    bridge = new FakeBridge();
    const hs = houseServiceFor(w.services) as unknown as Record<string, unknown>;
    hs.engineFor = (kind: string) => (kind === 'homeassistant' ? bridge : null);
    hs.sourceHealthFor = () => null;
    await setUpAlarm();
    svc = new HouseAutomationsService(w.services, { firstSweep: 'period', sweepMs: 3_600_000 });
    svc.start();
  });
  afterAll(() => svc?.close());

  it('starts on the alarm being armed and runs in Whombat', async () => {
    const id = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'state', deviceId: alarm.device, capabilityId: alarm.cap, to: 'armed_away' }],
        steps: [porchOn],
      }),
      { name: 'Porch on when away' },
    );
    await svc.idle();
    expect(svc.serverEngineOf(w.burrowId)).not.toBeNull();

    await w.ok(IDS.mara, houseDoor, door('arm_away'));
    await vi.waitFor(() => expect(bridge.acts.map((a) => a.entityId)).toContain(PORCH.entity));
    const { run } = await vi.waitFor(async () => {
      const [r] = await runs(id);
      if (!r) throw new Error('not recorded yet');
      return { run: r };
    });
    expect(run.status).toBe('succeeded');
    await disarmAsOwner();
  });

  it('checks the alarm’s state in a condition', async () => {
    // It starts whenever the alarm is armed, and goes on only when that is for the night.
    const armed = (to: string) => ({ kind: 'state', deviceId: alarm.device, capabilityId: alarm.cap, to });
    await w.publish(
      def({
        revision: 1,
        triggers: [armed('armed_home'), armed('armed_night')],
        conditions: [{ kind: 'state', deviceId: alarm.device, capabilityId: alarm.cap, is: 'armed_night' }],
        steps: [porchOn],
      }),
      { name: 'Porch on when armed for the night' },
    );
    await svc.idle();
    bridge.acts = [];

    await w.ok(IDS.mara, houseDoor, door('arm_home'));
    await svc.idle();
    expect(bridge.acts).toHaveLength(0);
    await disarmAsOwner();

    await w.ok(IDS.mara, houseDoor, door('arm_night'));
    await vi.waitFor(() => expect(bridge.acts.map((a) => a.entityId)).toEqual([PORCH.entity]));
    await disarmAsOwner();
  });

  it('arms the alarm by the alarm’s own rules, as the automation', async () => {
    const id = await w.publish(
      def({ revision: 1, triggers: [{ kind: 'sun', event: 'sunset' }], steps: [alarmStep('arm_home')] }),
      { name: 'Arm at sunset' },
    );
    await svc.idle();
    const { run } = await runOnServer(id);
    expect(run.status).toBe('succeeded');
    expect(alarmState()).toMatchObject({
      state: 'armed_home',
      changedBy: { kind: 'automation', name: 'Arm at sunset', automationId: id },
    });
    await disarmAsOwner();
  });

  it('turns the alarm off, and the alarm’s log names the automation', async () => {
    await w.ok(IDS.mara, houseDoor, door('arm_home'));
    const id = await w.publish(
      def({ revision: 1, triggers: [{ kind: 'sun', event: 'sunrise' }], steps: [alarmStep('disarm')] }),
      { name: 'Off at sunrise' },
    );
    await svc.idle();
    const { run } = await runOnServer(id);
    expect(run.status).toBe('succeeded');
    expect(alarmState()).toMatchObject({
      state: 'disarmed',
      changedBy: { kind: 'automation', automationId: id },
    });
    await houseServiceFor(w.services).alarm.flushBurrow(w.burrowId);
    const logged = await w.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, w.burrowId), eq(events.type, 'house.alarm_changed')));
    const line = logged.find(
      (e) => (e.payload as { to?: string }).to === 'disarmed' && e.text?.includes('Off at sunrise'),
    );
    expect(line?.payload).toMatchObject({ changedBy: { kind: 'automation', automationId: id } });
  });

  it('records an arm the alarm refuses as a failed step with the alarm’s reason', async () => {
    // Armed away and the front door opens: the entry delay runs, and the alarm takes no other arm until it ends.
    await w.ok(IDS.mara, houseDoor, door('arm_away'));
    const hs = houseServiceFor(w.services);
    await hs.alarm.pushSensorState(w.burrowId, DOOR.device, DOOR.cap, {
      available: true,
      stale: false,
      lastChanged: w.now().toISOString(),
      contactOpen: true,
      on: true,
    });
    expect(alarmState()?.state).toBe('pending');

    const id = await w.publish(
      def({ revision: 1, triggers: [{ kind: 'sun', event: 'sunset' }], steps: [alarmStep('arm_night')] }),
      { name: 'Night arm' },
    );
    await svc.idle();
    const { run, steps } = await runOnServer(id);
    expect(run.status).toBe('failed');
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ state: 'failed', error: 'not_allowed' });
    expect(alarmState()?.state).toBe('pending');

    await hs.alarm.pushSensorState(w.burrowId, DOOR.device, DOOR.cap, {
      available: true,
      stale: false,
      lastChanged: w.now().toISOString(),
      contactOpen: false,
      on: false,
    });
    await disarmAsOwner();
  });
});
