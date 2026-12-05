/**
 * House automations with Whombat's own alarm on real Postgres: one starts on the alarm's state, checks it in a
 * condition, arms it, turns it off (and the alarm's log names it), and an arm the alarm refuses is a failed step
 * with the alarm's reason. Each change is heard once, with its own state, and never starts the automation that made
 * it; one that turns the alarm off through a sequence says so, and an older app can't turn such an automation on.
 *
 * Needs Postgres: the alarm's settings and state (`house_alarms`), its log lines and the automations' runs go through
 * the commit pipeline. The Home Assistant bridge is a stand-in that only remembers what it was asked, so no device is
 * ever touched.
 */
import {
  type AutomationDefinitionInput,
  HouseAutomationProgram,
  type HouseCapabilityState,
  HouseHaMigrationSnapshot,
  HouseSequenceDefinition,
} from '@whombat/core';
import {
  HOUSE_ALARM_AUTOMATIONS_MINOR,
  HOUSE_ALARM_MOVE_MINOR,
  HOUSE_AUTOMATIONS_MINOR,
} from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setAutomationEnabled } from '../automations/commands';
import { liveDefinition, loadAutomationRow, toAutomation } from '../automations/store';
import {
  accounts as authAccounts,
  automationRunSteps,
  automationRuns,
  automations,
  burrows,
  events,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHaAutomationImports,
  houseHaAutomationSnapshots,
  houseRooms,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { runApiHandler } from '../managed/dispatcher';
import { loadPrincipalRow } from '../read/principals';
import { ROUTES } from '../routes/index';
import { IDS, useAutomationWorld } from '../test/automations';
import { houseAlarmSet } from './alarm-commands';
import type { HouseAlarmChange } from './alarm-runtime';
import { houseAutomationSequenceSet } from './automations-commands';
import { capKey, loadHouseAutomationCatalog } from './automations-lookup';
import { HouseAutomationsService } from './automations-service';
import { houseDoor } from './commands-actions';
import type { EngineActionRequest } from './engine';
import {
  importHouseHaAutomations,
  readHouseHaAutomations,
  setHouseHaAlarmPanel,
  setHouseHaAutomationEnabled,
} from './ha-automations-reads';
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
let hooks: { onAlarmChanged?(burrowId: string, change: HouseAlarmChange): void } | null = null;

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

/** A minute later: the engine starts at most ten runs in ten seconds, and the test clock stands still otherwise. */
function nextMoment(): void {
  w.advance(60_000);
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
    const bind = (hs.bindAutomations as (h: typeof hooks) => void).bind(hs);
    hs.bindAutomations = (h: typeof hooks) => {
      hooks = h;
      bind(h);
    };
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
  it('hears each alarm change once, with the state that change was to', async () => {
    nextMoment();
    const id = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'state', deviceId: alarm.device, capabilityId: alarm.cap, to: 'pending' }],
        steps: [porchOn],
      }),
      { name: 'Porch on when someone comes in' },
    );
    await svc.idle();
    await w.ok(IDS.mara, houseDoor, door('arm_away'));
    const hs = houseServiceFor(w.services);
    const doorState = (open: boolean) => ({
      available: true,
      stale: false,
      lastChanged: w.now().toISOString(),
      contactOpen: open,
      on: open,
    });
    await hs.alarm.pushSensorState(w.burrowId, DOOR.device, DOOR.cap, doorState(true));
    expect(alarmState()?.state).toBe('pending');
    await vi.waitFor(async () => expect(await runs(id)).toHaveLength(1));
    await hs.alarm.pushSensorState(w.burrowId, DOOR.device, DOOR.cap, doorState(false));
    await disarmAsOwner();
    await svc.idle();
    expect(await runs(id)).toHaveLength(1);

    // What the engine hears is the change's own state, not whatever the alarm is at by then (disarmed here).
    const now = alarmState();
    if (!now || !hooks?.onAlarmChanged) throw new Error('no alarm hooks');
    hooks.onAlarmChanged(w.burrowId, { state: { ...now, state: 'pending' }, automationId: null });
    await vi.waitFor(async () => expect(await runs(id)).toHaveLength(2));
    hooks.onAlarmChanged(w.burrowId, { state: now, automationId: null });
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: id, enabled: false });
    await svc.idle();
  });

  it('never starts an automation through the alarm change it made itself', async () => {
    nextMoment();
    const armedHome = { kind: 'state', deviceId: alarm.device, capabilityId: alarm.cap, to: 'armed_home' };
    const itself = await w.publish(
      def({ revision: 1, triggers: [armedHome], steps: [alarmStep('arm_home')] }),
      {
        name: 'Keep it armed at home',
      },
    );
    const other = await w.publish(def({ revision: 1, triggers: [armedHome], steps: [porchOn] }), {
      name: 'Porch on when armed at home',
    });
    await svc.idle();
    const { run } = await runOnServer(itself);
    expect(run.status).toBe('succeeded');
    expect(alarmState()).toMatchObject({ state: 'armed_home', changedBy: { automationId: itself } });
    await vi.waitFor(async () => expect(await runs(other)).toHaveLength(1));
    await svc.idle();
    expect(await runs(itself)).toHaveLength(1);
    for (const automationId of [itself, other])
      await w.ok(IDS.mara, setAutomationEnabled, { automationId, enabled: false });
    await disarmAsOwner();
  });

  it('says it can turn the alarm off through a sequence, and an older app can’t turn it on', async () => {
    const sequence = HouseSequenceDefinition.parse({
      id: 'hsq_alarm_off',
      name: 'Alarm off',
      revision: 1,
      steps: [alarmStep('disarm')],
    });
    await w.ok(IDS.mara, houseAutomationSequenceSet, { action: 'upsert', sequence });
    const id = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunrise' }],
        steps: [{ kind: 'sequence', sequenceId: sequence.id }],
      }),
      { name: 'Morning' },
    );
    const read = async () =>
      toAutomation(w.services.db, await loadAutomationRow(w.services.db, w.burrowId, id));
    expect((await read()).house?.canDisarm).toBe(true);

    // The Automations list: refused for an app that wouldn't say so, fine for one that does.
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: id, enabled: false });
    const setEnabled = (minor: number) => asOwner('automations.setEnabled', { id }, { enabled: true }, minor);
    await expect(setEnabled(HOUSE_AUTOMATIONS_MINOR)).rejects.toMatchObject({
      code: 'unavailable',
      extra: { details: { code: 'update_app' } },
    });
    expect((await read()).status).toBe('disabled');
    await setEnabled(HOUSE_ALARM_AUTOMATIONS_MINOR);
    expect((await read()).status).toBe('published');
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: id, enabled: false });

    // Made and switched on at once from a file, the same.
    const file = {
      whombat: 'automation',
      name: 'Morning from a file',
      definition: def({
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunrise' }],
        steps: [{ kind: 'sequence', sequenceId: sequence.id }],
      }),
    };
    const create = (minor: number) =>
      asOwner('automations.create', {}, { source: { kind: 'import', file }, publish: true }, minor);
    await expect(create(HOUSE_AUTOMATIONS_MINOR)).rejects.toMatchObject({
      code: 'unavailable',
      extra: { details: { code: 'update_app' } },
    });
    const named = () =>
      w.services.db
        .select()
        .from(automations)
        .where(and(eq(automations.burrowId, w.burrowId), eq(automations.name, file.name)));
    expect(await named()).toHaveLength(0);
    await create(HOUSE_ALARM_AUTOMATIONS_MINOR);
    const [made] = await named();
    expect(made?.status).toBe('published');
    if (made) await w.ok(IDS.mara, setAutomationEnabled, { automationId: made.id, enabled: false });

    // The Home Assistant page: a brought-over automation whose brought-over script turns the alarm off.
    const at = w.now();
    await w.services.db.insert(houseHaAutomationImports).values([
      {
        id: 'hsq_ha_alarm_off',
        houseId: HOUSE,
        sourceId: HA_SRC,
        burrowId: w.burrowId,
        itemKind: 'script',
        haEntityId: 'script.alarm_off',
        haSourceId: 'alarm_off',
        name: 'Alarm off',
        enabled: false,
        revision: 1,
        sequence: { ...sequence, id: 'hsq_ha_alarm_off' },
        changes: [],
        haEnabledLastSeen: false,
        importedAt: at,
        updatedAt: at,
      },
      {
        id: 'aut_ha_morning',
        houseId: HOUSE,
        sourceId: HA_SRC,
        burrowId: w.burrowId,
        itemKind: 'automation',
        haEntityId: 'automation.morning',
        haSourceId: 'morning',
        name: 'Morning',
        enabled: false,
        revision: 1,
        program: HouseAutomationProgram.parse({
          revision: 1,
          triggers: [{ kind: 'sun', event: 'sunrise' }],
          steps: [{ kind: 'sequence', sequenceId: 'hsq_ha_alarm_off' }],
        }),
        changes: [],
        haEnabledLastSeen: true,
        importedAt: at,
        updatedAt: at,
      },
    ]);
    await expect(
      setHouseHaAutomationEnabled(
        w.services,
        await ownerAccess(),
        { whombatId: 'aut_ha_morning', enabled: true },
        HOUSE_AUTOMATIONS_MINOR,
      ),
    ).rejects.toMatchObject({ code: 'unavailable', extra: { details: { code: 'update_app' } } });
  });

  it('knows the alarm’s state from the moment it is switched on while automations run', async () => {
    nextMoment();
    await disarmAsOwner();
    const alarmIs = { deviceId: alarm.device, capabilityId: alarm.cap };
    const leaving = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'state', ...alarmIs, from: 'disarmed', to: 'armed_away' }],
        steps: [porchOn],
      }),
      { name: 'Porch on when leaving' },
    );
    const home = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        conditions: [{ kind: 'state', ...alarmIs, is: 'disarmed' }],
        steps: [porchOn],
      }),
      { name: 'Porch on at sunset when home' },
    );
    // The alarm off and the service restarted: its engine runs without ever having heard of the alarm.
    const [row] = await w.services.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, HOUSE));
    if (!row) throw new Error('no alarm');
    await w.ok(IDS.mara, houseAlarmSet, { config: { ...row.config, enabled: false } } as never);
    svc.close();
    svc = new HouseAutomationsService(w.services, { firstSweep: 'period', sweepMs: 3_600_000 });
    svc.start();
    await svc.sweep();
    expect(svc.serverEngineOf(w.burrowId)).not.toBeNull();

    // Switched on while it runs, the alarm is disarmed to it before it ever changes.
    await w.ok(IDS.mara, houseAlarmSet, { config: { ...row.config, enabled: true } } as never);
    await houseServiceFor(w.services).alarm.startBurrow(w.burrowId);
    await svc.idle();
    expect(svc.serverEngineOf(w.burrowId)?.triggerAutomation(home)).toBe(true);
    await vi.waitFor(async () => expect(await runs(home)).toHaveLength(1));

    // And its first arm is from disarmed.
    nextMoment();
    await w.ok(IDS.mara, houseDoor, door('arm_away'));
    await vi.waitFor(async () => expect(await runs(leaving)).toHaveLength(1));
    for (const automationId of [leaving, home])
      await w.ok(IDS.mara, setAutomationEnabled, { automationId, enabled: false });
    await disarmAsOwner();
  });

  it('moves automations that use Home Assistant’s alarm panel onto Whombat’s alarm once the owner says so', async () => {
    nextMoment();
    await disarmAsOwner();
    const db = w.services.db;
    const at = w.now();
    const PANEL = { device: 'hdv_alarm_panel', cap: 'hcp_alarm_panel', entity: 'alarm_control_panel.alarmo' };
    await db.insert(houseDevices).values({
      id: PANEL.device,
      houseId: HOUSE,
      sourceId: HA_SRC,
      engine: 'homeassistant' as const,
      placement: 'room' as const,
      roomId: 'hrm_alarm_hall',
      name: 'Alarmo',
      deviceClass: 'door' as const,
      externalId: `${PANEL.device}-ext`,
      createdAt: at,
      updatedAt: at,
    });
    await db.insert(houseCapabilities).values({
      id: PANEL.cap,
      houseId: HOUSE,
      deviceId: PANEL.device,
      sourceId: HA_SRC,
      kind: 'alarm',
      name: 'Alarmo',
      externalId: PANEL.entity,
      entityId: PANEL.entity,
      meta: { ...BARE_META, doorKind: 'alarm', needsCode: false },
      createdAt: at,
      updatedAt: at,
    });
    const automation = (entityId: string, alias: string, config: Record<string, unknown>) => ({
      entityId,
      haAutomationId: entityId.split('.')[1] ?? null,
      alias,
      enabled: true,
      configReadable: true,
      config: { alias, ...config },
    });
    await db.insert(houseHaAutomationSnapshots).values({
      houseId: HOUSE,
      sourceId: HA_SRC,
      burrowId: w.burrowId,
      readAt: at,
      updatedAt: at,
      snapshot: HouseHaMigrationSnapshot.parse({
        haVersion: '2026.11.0',
        readWithAdminToken: true,
        missingParts: [],
        automations: [
          automation('automation.arm_at_night', 'Arm at night', {
            triggers: [{ trigger: 'time', at: '23:30:00' }],
            actions: [{ action: 'alarm_control_panel.alarm_arm_away', target: { entity_id: PANEL.entity } }],
          }),
          automation('automation.porch_when_fired', 'Porch light when the alarm goes', {
            triggers: [{ trigger: 'state', entity_id: PANEL.entity, to: 'triggered' }],
            actions: [{ action: 'light.turn_on', target: { entity_id: PORCH.entity } }],
          }),
        ],
        scripts: [],
        scenes: [],
        helpers: [],
      }),
    });
    const access = await ownerAccess();
    const minor = HOUSE_ALARM_MOVE_MINOR;
    const imported = await importHouseHaAutomations(
      w.services,
      access,
      {
        items: [
          { kind: 'automation', haEntityId: 'automation.arm_at_night' },
          { kind: 'automation', haEntityId: 'automation.porch_when_fired' },
        ],
        includeDependencies: true,
      },
      minor,
    );
    const idOf = (entityId: string) => {
      const found = imported.imported.find((r) => r.haEntityId === entityId);
      if (!found) throw new Error(`${entityId} not brought over`);
      return found.whombatId;
    };
    const armAtNight = idOf('automation.arm_at_night');
    const porchWhenFired = idOf('automation.porch_when_fired');
    const programOf = async (id: string) =>
      JSON.stringify(
        (await db.select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.id, id)))[0]
          ?.program,
      );
    expect(await programOf(armAtNight)).toContain(PANEL.cap);

    // The list offers the panel, and an app from before the move doesn't see it.
    const listed = await readHouseHaAutomations(w.services, access, { sourceId: HA_SRC }, minor);
    expect(listed.whombatAlarmOn).toBe(true);
    expect(listed.alarmPanels).toEqual([{ entityId: PANEL.entity, name: 'Alarmo', usesWhombatAlarm: false }]);
    const older = await readHouseHaAutomations(w.services, access, { sourceId: HA_SRC }, minor - 1);
    expect(older.alarmPanels).toBeUndefined();
    await expect(
      setHouseHaAlarmPanel(w.services, access, { entityId: PANEL.entity, usesWhombatAlarm: true }, minor - 1),
    ).rejects.toMatchObject({ code: 'not_found' });

    // One already runs on the panel when the owner moves it over.
    await setHouseHaAutomationEnabled(
      w.services,
      access,
      { whombatId: porchWhenFired, enabled: true },
      minor,
    );
    const moved = await setHouseHaAlarmPanel(
      w.services,
      access,
      { sourceId: HA_SRC, entityId: PANEL.entity, usesWhombatAlarm: true },
      minor,
    );
    expect(moved.alarmPanels).toEqual([{ entityId: PANEL.entity, name: 'Alarmo', usesWhombatAlarm: true }]);
    expect(moved.updated).toBe(2);
    expect(await programOf(armAtNight)).toContain(alarm.cap);
    expect(await programOf(armAtNight)).not.toContain(PANEL.cap);
    const running = await loadAutomationRow(db, w.burrowId, porchWhenFired);
    const live = running ? await liveDefinition(db, running) : null;
    expect(JSON.stringify(live?.house)).toContain(alarm.cap);
    expect(JSON.stringify(live?.house)).not.toContain(PANEL.cap);

    // Turned on, it arms Whombat's alarm; Home Assistant's panel is never asked.
    await setHouseHaAutomationEnabled(w.services, access, { whombatId: armAtNight, enabled: true }, minor);
    await svc.idle();
    bridge.acts = [];
    const { run } = await runOnServer(armAtNight);
    expect(run.status).toBe('succeeded');
    expect(alarmState()?.state).toBe('armed_away');
    expect(bridge.acts.map((a) => a.entityId)).not.toContain(PANEL.entity);

    // Taken back, what isn't running yet follows the panel again; what runs stays on Whombat's alarm.
    for (const whombatId of [armAtNight, porchWhenFired])
      await setHouseHaAutomationEnabled(w.services, access, { whombatId, enabled: false }, minor);
    await setHouseHaAlarmPanel(
      w.services,
      access,
      { entityId: PANEL.entity, usesWhombatAlarm: false },
      minor,
    );
    const afterBack = await readHouseHaAutomations(w.services, access, { sourceId: HA_SRC }, minor);
    expect(afterBack.alarmPanels?.[0]?.usesWhombatAlarm).toBe(false);
    await disarmAsOwner();
  });

  it('brings a disarm over on a moved panel, drops it with the panel, and turns it on only from a new enough app', async () => {
    nextMoment();
    await disarmAsOwner();
    const db = w.services.db;
    const at = w.now();
    const minor = HOUSE_ALARM_MOVE_MINOR;
    const access = await ownerAccess();
    // The panel from the test before, and a second one on a Home Assistant device of its own.
    const HOUSE_PANEL = {
      device: 'hdv_alarm_panel',
      cap: 'hcp_alarm_panel',
      entity: 'alarm_control_panel.alarmo',
    };
    const GARAGE = {
      device: 'hdv_alarm_garage',
      cap: 'hcp_alarm_garage',
      entity: 'alarm_control_panel.garage',
    };
    await db
      .update(houseDevices)
      .set({ deviceExternalId: 'ha-dev-alarmo' })
      .where(eq(houseDevices.id, HOUSE_PANEL.device));
    await db.insert(houseDevices).values({
      id: GARAGE.device,
      houseId: HOUSE,
      sourceId: HA_SRC,
      engine: 'homeassistant' as const,
      placement: 'room' as const,
      roomId: 'hrm_alarm_hall',
      name: 'Garage alarm',
      deviceClass: 'door' as const,
      externalId: `${GARAGE.device}-ext`,
      deviceExternalId: 'ha-dev-garage',
      createdAt: at,
      updatedAt: at,
    });
    await db.insert(houseCapabilities).values({
      id: GARAGE.cap,
      houseId: HOUSE,
      deviceId: GARAGE.device,
      sourceId: HA_SRC,
      kind: 'alarm',
      name: 'Garage alarm',
      externalId: GARAGE.entity,
      entityId: GARAGE.entity,
      meta: { ...BARE_META, doorKind: 'alarm', needsCode: false },
      createdAt: at,
      updatedAt: at,
    });
    const [stored] = await db
      .select()
      .from(houseHaAutomationSnapshots)
      .where(eq(houseHaAutomationSnapshots.houseId, HOUSE));
    if (!stored?.snapshot) throw new Error('no snapshot');
    const snapshot = stored.snapshot;
    const automation = (entityId: string, alias: string, actions: unknown[]) => ({
      entityId,
      haAutomationId: entityId.split('.')[1] ?? null,
      alias,
      enabled: true,
      configReadable: true,
      config: { alias, triggers: [{ trigger: 'time', at: '07:00:00' }], actions },
    });
    await db
      .update(houseHaAutomationSnapshots)
      .set({
        snapshot: HouseHaMigrationSnapshot.parse({
          ...snapshot,
          automations: [
            ...snapshot.automations,
            automation('automation.off_in_the_morning', 'Off in the morning', [
              { action: 'alarm_control_panel.alarm_disarm', target: { entity_id: HOUSE_PANEL.entity } },
            ]),
            automation('automation.garage_at_night', 'Garage at night', [
              { action: 'alarm_control_panel.alarm_arm_night', target: { device_id: 'ha-dev-garage' } },
            ]),
          ],
        }),
      })
      .where(eq(houseHaAutomationSnapshots.houseId, HOUSE));
    const mapPanel = (entityId: string, usesWhombatAlarm: boolean) =>
      setHouseHaAlarmPanel(w.services, access, { sourceId: HA_SRC, entityId, usesWhombatAlarm }, minor);
    await mapPanel(HOUSE_PANEL.entity, true);
    await mapPanel(GARAGE.entity, true);

    const imported = await importHouseHaAutomations(
      w.services,
      access,
      {
        items: [
          { kind: 'automation', haEntityId: 'automation.off_in_the_morning' },
          { kind: 'automation', haEntityId: 'automation.garage_at_night' },
        ],
        includeDependencies: true,
      },
      minor,
    );
    const idOf = (entityId: string) => {
      const found = imported.imported.find((r) => r.haEntityId === entityId);
      if (!found) throw new Error(`${entityId} not brought over`);
      return found.whombatId;
    };
    const offInTheMorning = idOf('automation.off_in_the_morning');
    const programOf = async (id: string) =>
      (await db.select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.id, id)))[0]
        ?.program ?? null;
    expect(JSON.stringify(await programOf(offInTheMorning))).toContain(alarm.cap);
    // The second panel's device reaches Whombat's alarm too, once.
    const garageSteps = (await programOf(idOf('automation.garage_at_night')))?.steps ?? [];
    expect(garageSteps).toEqual([
      expect.objectContaining({ capabilityId: alarm.cap, command: { kind: 'door', command: 'arm_night' } }),
    ]);

    // While Whombat's alarm runs as a trial, the panels it stands in for are on trial with it: no sirens through them.
    const [alarmRow] = await db.select().from(houseAlarms).where(eq(houseAlarms.houseId, HOUSE));
    if (!alarmRow) throw new Error('no alarm');
    const trialOf = async () => {
      const catalog = await loadHouseAutomationCatalog(db, w.services, w.burrowId);
      return [HOUSE_PANEL, GARAGE, PORCH].map(
        (c) => catalog?.capabilities.get(capKey(c.device, c.cap))?.info.meta.alarmTrial ?? false,
      );
    };
    await w.ok(IDS.mara, houseAlarmSet, { config: { ...alarmRow.config, trial: true } } as never);
    expect(await trialOf()).toEqual([true, true, false]);
    await w.ok(IDS.mara, houseAlarmSet, { config: { ...alarmRow.config, trial: false } } as never);
    expect(await trialOf()).toEqual([false, false, false]);

    // Home Assistant stops reporting the panel, and the owner takes it back before the disarm was turned on: it can't
    // come over any more, so turning it on is refused and nothing acts on Whombat's alarm.
    await db.update(houseDevices).set({ goneAt: w.now() }).where(eq(houseDevices.id, HOUSE_PANEL.device));
    await mapPanel(HOUSE_PANEL.entity, false);
    expect(await programOf(offInTheMorning)).toBeNull();
    await w.ok(IDS.mara, houseDoor, door('arm_home'));
    await expect(
      setHouseHaAutomationEnabled(w.services, access, { whombatId: offInTheMorning, enabled: true }, minor),
    ).rejects.toMatchObject({ code: 'conflict', extra: { details: { code: 'not_movable' } } });
    await svc.idle();
    expect(alarmState()?.state).toBe('armed_home');

    // Moved over again: an app that wouldn't say it can turn the alarm off can't turn it on; a new enough one can.
    await mapPanel(HOUSE_PANEL.entity, true);
    expect(JSON.stringify(await programOf(offInTheMorning))).toContain(alarm.cap);
    await expect(
      setHouseHaAutomationEnabled(
        w.services,
        access,
        { whombatId: offInTheMorning, enabled: true },
        HOUSE_AUTOMATIONS_MINOR,
      ),
    ).rejects.toMatchObject({ code: 'unavailable', extra: { details: { code: 'update_app' } } });
    await setHouseHaAutomationEnabled(
      w.services,
      access,
      { whombatId: offInTheMorning, enabled: true },
      minor,
    );
    const adopted = await loadAutomationRow(db, w.burrowId, offInTheMorning);
    if (!adopted) throw new Error('not adopted');
    expect((await toAutomation(db, adopted)).house?.canDisarm).toBe(true);

    // It turns Whombat's alarm off, and the alarm's log names it.
    await svc.idle();
    const { run } = await runOnServer(offInTheMorning);
    expect(run.status).toBe('succeeded');
    expect(alarmState()).toMatchObject({
      state: 'disarmed',
      changedBy: { kind: 'automation', automationId: offInTheMorning },
    });
    await houseServiceFor(w.services).alarm.flushBurrow(w.burrowId);
    const logged = await db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, w.burrowId), eq(events.type, 'house.alarm_changed')));
    const line = logged.find(
      (e) => (e.payload as { to?: string }).to === 'disarmed' && e.text?.includes('Off in the morning'),
    );
    expect(line?.payload).toMatchObject({ changedBy: { kind: 'automation', automationId: offInTheMorning } });
    expect(bridge.acts.map((a) => a.entityId)).not.toContain(HOUSE_PANEL.entity);

    await setHouseHaAutomationEnabled(
      w.services,
      access,
      { whombatId: offInTheMorning, enabled: false },
      minor,
    );
    await mapPanel(HOUSE_PANEL.entity, false);
    await mapPanel(GARAGE.entity, false);
    await db.update(houseDevices).set({ goneAt: null }).where(eq(houseDevices.id, HOUSE_PANEL.device));
    await disarmAsOwner();
  });

  it('refuses to move a panel over while Whombat’s alarm is off', async () => {
    const [row] = await w.services.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, HOUSE));
    if (!row) throw new Error('no alarm');
    await w.ok(IDS.mara, houseAlarmSet, { config: { ...row.config, enabled: false } } as never);
    await expect(
      setHouseHaAlarmPanel(
        w.services,
        await ownerAccess(),
        { sourceId: HA_SRC, entityId: 'alarm_control_panel.alarmo', usesWhombatAlarm: true },
        HOUSE_ALARM_MOVE_MINOR,
      ),
    ).rejects.toMatchObject({ code: 'conflict', extra: { details: { code: 'alarm_disabled' } } });
    await w.ok(IDS.mara, houseAlarmSet, { config: { ...row.config, enabled: true } } as never);
    await houseServiceFor(w.services).alarm.startBurrow(w.burrowId);
  });
});

async function ownerAccess() {
  const [burrow] = await w.services.db.select().from(burrows).where(eq(burrows.id, w.burrowId));
  const principal = await loadPrincipalRow(w.services.db, IDS.mara);
  if (!burrow || !principal) throw new Error('no owner');
  return { burrow, principal };
}

const routeById = new Map(ROUTES.map((r) => [r.endpoint.id, r]));

/** An op as the owner's app at `minor` sends it. */
async function asOwner(op: string, params: Record<string, string>, body: unknown, minor: number) {
  const def = routeById.get(op);
  if (!def) throw new Error(`missing route ${op}`);
  const [owner] = await w.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  const [account] = owner?.accountId
    ? await w.services.db.select().from(authAccounts).where(eq(authAccounts.id, owner.accountId))
    : [];
  if (!account) throw new Error('no owner account');
  const [burrow] = await w.services.db.select().from(burrows).where(eq(burrows.id, w.burrowId));
  if (!burrow) throw new Error('no burrow');
  return runApiHandler(
    w.services,
    def,
    op,
    account,
    { params: { burrow: burrow.slug, ...params }, body },
    minor,
  );
}
