/**
 * Brought-over Home Assistant automations running on the box, against a real Postgres: turning one on adopts it into
 * the Automations list (its helper and script too) and its trigger runs its steps; turning it off (on either page)
 * stops it; it runs again after a restart, and a retried turn-on makes no second one; Home Assistant set to Look only
 * switches it off and back on, with its record; a device moved off Home Assistant and back keeps it working and keeps
 * the owner's own edit; a move prepared after it was turned on still lets the owner switch Home Assistant's original
 * off; deleting one that is on tells the move; its source can't go while it still uses that source's devices; a
 * whole integration's move is no longer held back; one using trigger ids, months, a light's white level and a live
 * reading keeps them and runs with them; and one that needs a device Whombat can't change, or a box whose house
 * automations can't run yet, isn't turned on.
 *
 * Needs Postgres: the brought-over records (`house_ha_automation_imports`), the automations, house automation, helper
 * and sequence tables they become, the move tables, and the commit pipeline that writes them together. Home
 * Assistant and the native integration are stand-ins that only remember what they were asked, so no device is ever
 * touched.
 */
import {
  type AutomationDefinitionInput,
  HouseAutomationProgram,
  type HouseCapabilityMeta,
  type HouseCapabilityState,
  HouseHelperDefinition,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  matchDeviceCapabilities,
  newId,
} from '@whombat/core';
import { HOUSE_WIRING_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  deleteAutomation,
  publishAutomationDraft,
  saveAutomationDraft,
  setAutomationEnabled,
} from '../automations/commands';
import {
  automations,
  automationVersions,
  burrows,
  catalogConnections,
  events,
  houseAutomations,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHaAutomationHandoffs,
  houseHaAutomationImports,
  houseHelpers,
  houseRooms,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
  messages,
} from '../db/schema/index';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { haLivePoolFor } from '../things/kinds/ha-live';
import { houseAutomationHelperSet } from './automations-commands';
import { HouseAutomationsService } from './automations-service';
import { houseRoomsSet } from './commands';
import {
  houseHaAutomationsImport,
  houseHaAutomationsRemove,
  houseHaAutomationsSaveSnapshot,
  houseHaAutomationsSetEnabled,
} from './commands-ha-automations';
import { houseMovePrepare, houseMoveRollback, houseMoveSwitch } from './commands-moving';
import { houseSceneRemove, houseSceneRun } from './commands-scenes';
import type { EngineActionRequest } from './engine';
import { adoptedActingOnSources, broughtOverStillDependingOn } from './ha-automations-adopt';
import { loadImportRecords } from './ha-automations-context';
import { setHouseHaAutomationRuntime } from './ha-automations-hook';
import {
  downgradeHaProposalDetailForMinor,
  downgradeHaProposalItemForMinor,
  switchOffHouseHaAutomationInHa,
} from './ha-automations-reads';
import { followHaAutomationReplacements, readHouseMovePreview } from './moving';
import { houseServiceFor } from './service';

const w = useAutomationWorld();
const db = () => w.services.db;

const meta = (m: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta => ({
  deviceClass: null,
  unit: null,
  min: null,
  max: null,
  step: null,
  ...m,
});

const DOOR_ENTITY = 'binary_sensor.front_door';
const PORCH_ENTITY = 'light.porch';
const PORCH_REG = 'reg-porch-light';
const HA_PORCH_DEVICE = 'ha-device-porch';
const NATIVE_KEY = 'hue-light-00178801porch';
const NATIVE_PORCH = {
  key: NATIVE_KEY,
  name: 'Hue porch lamp',
  capabilities: [{ key: 'light', kind: 'light' as const, name: 'Light', readOnly: false, meta: meta() }],
};

let haId = '';
let houseId = '';
let haSourceId = '';
let nativeSourceId = '';
let roomId = '';
let doorId = '';
let doorCapId = '';
let porchId = '';
let porchCapId = '';

/** Records what a stand-in engine was asked; states are what it reports, by external id. */
class StandInEngine {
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

let bridge: StandInEngine;
let native: StandInEngine;
let hooks: { onStateChanged(sourceId: string): void } | null = null;
let svc: HouseAutomationsService;

const contact = (open: boolean): HouseCapabilityState => ({
  available: true,
  stale: false,
  lastChanged: w.now().toISOString(),
  on: open,
  contactOpen: open,
});

/** The front door opens (after being shut), as Home Assistant reports it. */
async function doorOpens(): Promise<void> {
  bridge.states.set(DOOR_ENTITY, contact(false));
  hooks?.onStateChanged(haSourceId);
  w.advance(1_000);
  bridge.states.set(DOOR_ENTITY, contact(true));
  hooks?.onStateChanged(haSourceId);
  await svc.idle();
}

/** What reached the porch light, through either engine. */
const porchActs = () => [
  ...bridge.acts.filter((a) => a.entityId === PORCH_ENTITY).map((a) => ({ via: 'bridge', action: a.action })),
  ...native.acts
    .filter((a) => a.externalId.includes(NATIVE_KEY))
    .map((a) => ({ via: 'native', action: a.action })),
];

function forgetActs(): void {
  bridge.acts = [];
  native.acts = [];
}

type ImportValues = typeof houseHaAutomationImports.$inferInsert;

async function broughtOver(values: Partial<ImportValues> & Pick<ImportValues, 'id' | 'itemKind' | 'name'>) {
  await db()
    .insert(houseHaAutomationImports)
    .values({
      houseId,
      sourceId: haSourceId,
      burrowId: w.burrowId,
      haEntityId: `${values.itemKind}.${values.id}`,
      haSourceId: values.id,
      enabled: false,
      revision: 1,
      changes: [],
      haEnabledLastSeen: values.itemKind === 'automation',
      importedAt: w.now(),
      updatedAt: w.now(),
      ...values,
    });
}

const doorTrigger = () => ({ kind: 'state', deviceId: doorId, capabilityId: doorCapId, to: 'on' });
const porchOn = () => ({
  kind: 'capability',
  deviceId: porchId,
  capabilityId: porchCapId,
  command: { kind: 'turn_on' },
});

async function importRow(id: string) {
  const [row] = await db().select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.id, id));
  return row;
}

async function automationRow(id: string) {
  const [row] = await db().select().from(automations).where(eq(automations.id, id));
  return row;
}

const turn = (whombatId: string, enabled: boolean) =>
  w.ok(IDS.mara, houseHaAutomationsSetEnabled, { whombatId, enabled });

const codeOf = (err: unknown) => (err as { extra?: { details?: { code?: string } } }).extra?.details?.code;
const detailsOf = (err: unknown) => (err as { extra?: { details?: Record<string, unknown> } }).extra?.details;

beforeAll(async () => {
  const now = w.now();
  haId = await insertConnection(w.services, {
    catalogId: 'homeassistant',
    burrowId: w.burrowId,
    connectedById: IDS.mara,
    label: 'Home Assistant',
    fields: { url: 'http://homeassistant.example.com:8123' },
    secret: 'test-token',
  });
  houseId = newId('house');
  haSourceId = newId('houseSource');
  nativeSourceId = newId('houseSource');
  roomId = newId('houseRoom');
  doorId = newId('houseDevice');
  doorCapId = newId('houseCapability');
  porchId = newId('houseDevice');
  porchCapId = newId('houseCapability');
  const at = { createdAt: now, updatedAt: now };
  await db()
    .insert(houses)
    .values({ id: houseId, burrowId: w.burrowId, name: 'Home', ...at });
  await db()
    .insert(houseSources)
    .values([
      {
        id: haSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'homeassistant',
        connectionId: haId,
        name: 'Home Assistant',
        ...at,
      },
      {
        id: nativeSourceId,
        houseId,
        burrowId: w.burrowId,
        engine: 'native',
        nativeInstanceId: 'inst-hue-porch',
        nativeIntegration: 'hue',
        name: 'Hue',
        ...at,
      },
    ]);
  const groupId = newId('houseGroup');
  await db()
    .insert(houseGroups)
    .values({ id: groupId, houseId, name: 'Rooms', ...at });
  await db()
    .insert(houseRooms)
    .values({ id: roomId, houseId, groupId, name: 'Hall', ...at });
  await db()
    .insert(houseDevices)
    .values([
      {
        id: doorId,
        houseId,
        sourceId: haSourceId,
        engine: 'homeassistant',
        placement: 'room',
        roomId,
        name: 'Front door',
        deviceClass: 'door',
        externalId: 'ha-device-front-door',
        deviceExternalId: 'ha-device-front-door',
        ...at,
      },
      {
        id: porchId,
        houseId,
        sourceId: haSourceId,
        engine: 'homeassistant',
        placement: 'room',
        roomId,
        name: 'Porch light',
        deviceClass: 'everyday',
        externalId: HA_PORCH_DEVICE,
        deviceExternalId: HA_PORCH_DEVICE,
        haConnections: [['mac', '00:17:88:01:00:dd:ee:ff']],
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
        externalId: DOOR_ENTITY,
        deviceExternalId: 'ha-device-front-door',
        entityId: DOOR_ENTITY,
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
        externalId: PORCH_REG,
        deviceExternalId: HA_PORCH_DEVICE,
        entityId: PORCH_ENTITY,
        meta: meta({ haDomain: 'light' }),
        position: 0,
        ...at,
      },
    ]);

  bridge = new StandInEngine();
  native = new StandInEngine();
  bridge.states.set(DOOR_ENTITY, contact(false));
  const hs = houseServiceFor(w.services) as unknown as Record<string, unknown>;
  hs.engineFor = (kind: string) => (kind === 'homeassistant' ? bridge : kind === 'native' ? native : null);
  hs.sourceHealthFor = () => null;
  const bind = (hs.bindAutomations as (h: typeof hooks) => void).bind(hs);
  hs.bindAutomations = (h: typeof hooks) => {
    hooks = h;
    bind(h);
  };
  svc = new HouseAutomationsService(w.services, { firstSweep: 'period', sweepMs: 3_600_000 });
  svc.start();
});

afterAll(() => svc?.close());

describe('a brought-over automation that needs what Whombat can’t do', () => {
  it('isn’t turned on, and says which device and why', async () => {
    const lookOnly = newId('automation');
    const gone = newId('automation');
    const usesScene = newId('automation');
    await broughtOver({
      id: lookOnly,
      itemKind: 'automation',
      name: 'Porch on when the door opens',
      program: HouseAutomationProgram.parse({ revision: 1, triggers: [doorTrigger()], steps: [porchOn()] }),
    });
    await broughtOver({
      id: gone,
      itemKind: 'automation',
      name: 'Garage light',
      program: HouseAutomationProgram.parse({
        revision: 1,
        triggers: [doorTrigger()],
        steps: [{ ...porchOn(), deviceId: 'hdv_gone_garage', capabilityId: 'hcp_gone_garage' }],
      }),
    });
    await broughtOver({ id: 'hsc_evening', itemKind: 'scene', name: 'Evening', scene: null });
    await broughtOver({
      id: usesScene,
      itemKind: 'automation',
      name: 'Evening scene',
      program: HouseAutomationProgram.parse({
        revision: 1,
        triggers: [doorTrigger()],
        steps: [{ kind: 'scene', sceneId: 'hsc_evening' }],
      }),
    });

    // Home Assistant set to Look only: the porch light can't be switched through it.
    await db().update(catalogConnections).set({ access: 'read' }).where(eq(catalogConnections.id, haId));
    try {
      const refused = await turn(lookOnly, true).catch((err) => err);
      expect(codeOf(refused)).toBe('device_not_writable');
      expect(detailsOf(refused)).toMatchObject({
        deviceId: porchId,
        deviceName: 'Porch light',
        why: 'look_only',
      });
    } finally {
      await db().update(catalogConnections).set({ access: 'manage' }).where(eq(catalogConnections.id, haId));
    }

    const missing = await turn(gone, true).catch((err) => err);
    expect(codeOf(missing)).toBe('device_not_writable');
    expect(detailsOf(missing)).toMatchObject({ deviceId: 'hdv_gone_garage', why: 'gone' });

    const scene = await turn(usesScene, true).catch((err) => err);
    expect(codeOf(scene)).toBe('uses_scene');
    expect(detailsOf(scene)).toMatchObject({ sceneName: 'Evening' });

    // None of them came on, here or in the Automations list.
    for (const id of [lookOnly, gone, usesScene]) {
      expect((await importRow(id))?.enabled).toBe(false);
      expect(await automationRow(id)).toBeUndefined();
    }
    for (const id of [lookOnly, gone, usesScene, 'hsc_evening'])
      await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: id });
  });

  it('isn’t turned on while house automations can’t run on this Whombat yet', async () => {
    const id = newId('automation');
    await broughtOver({
      id,
      itemKind: 'automation',
      name: 'Porch on when the door opens',
      program: HouseAutomationProgram.parse({ revision: 1, triggers: [doorTrigger()], steps: [porchOn()] }),
    });
    const closed = vi.spyOn(w.services.newerAutomations, 'houseAutomationsReady').mockResolvedValue(false);
    try {
      const refused = await turn(id, true).catch((err) => err);
      expect(codeOf(refused)).toBe('house_automations_unavailable');
    } finally {
      closed.mockRestore();
    }
    expect((await importRow(id))?.enabled).toBe(false);
    expect(await automationRow(id)).toBeUndefined();
    await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: id });
  });
});

describe('a brought-over automation turned on', () => {
  const autoId = newId('automation');
  const helperId = 'hhp_guests_home';
  const scriptId = 'hsq_porch_welcome';

  beforeAll(async () => {
    await broughtOver({
      id: helperId,
      itemKind: 'helper',
      name: 'Guests home',
      helperDefinition: HouseHelperDefinition.parse({ kind: 'mode', id: helperId, name: 'Guests home' }),
      helperState: { kind: 'mode', on: true, changedAt: w.now().getTime() },
    });
    await broughtOver({
      id: scriptId,
      itemKind: 'script',
      name: 'Porch welcome',
      sequence: HouseSequenceDefinition.parse({
        id: scriptId,
        name: 'Porch welcome',
        revision: 1,
        steps: [porchOn()],
      }),
    });
    await broughtOver({
      id: autoId,
      itemKind: 'automation',
      name: 'Welcome guests',
      program: HouseAutomationProgram.parse({
        revision: 1,
        triggers: [doorTrigger()],
        conditions: [{ kind: 'helper', helperId, check: 'mode', is: true }],
        steps: [{ kind: 'sequence', sequenceId: scriptId }],
      }),
    });
  });

  it('joins the Automations list and runs its steps when its trigger happens', async () => {
    await turn(autoId, true);
    // An automation of Whombat's own under the same id, with the helper and script it needs.
    expect(await automationRow(autoId)).toMatchObject({ name: 'Welcome guests', status: 'published' });
    const [own] = await db().select().from(houseAutomations).where(eq(houseAutomations.automationId, autoId));
    expect(own).toMatchObject({ owner: 'server', placementReasons: ['uses_bridge'] });
    expect(await db().select().from(houseHelpers).where(eq(houseHelpers.id, helperId))).toHaveLength(1);
    expect(await db().select().from(houseSequences).where(eq(houseSequences.id, scriptId))).toHaveLength(1);
    // Home Assistant's original is still on: the record says both run, as the page warns.
    const record = await importRow(autoId);
    expect(record).toMatchObject({ enabled: true });
    expect(record?.bothOnSince).not.toBeNull();
    const [on] = await db()
      .select()
      .from(events)
      .where(and(eq(events.burrowId, w.burrowId), eq(events.type, 'house.ha_automation_replacement_on')));
    expect(on?.payload).toMatchObject({ whombatId: autoId, bothOn: true });

    await svc.idle();
    forgetActs();
    await doorOpens();
    await vi.waitFor(() => expect(porchActs()).toEqual([{ via: 'bridge', action: { kind: 'turn_on' } }]));
  });

  it('runs it again after a restart, in a new service', async () => {
    svc.close();
    svc = new HouseAutomationsService(w.services, { firstSweep: 'period', sweepMs: 3_600_000 });
    svc.start();
    // A restarted box's first sweep builds its engines from what is saved.
    await svc.sweep();
    forgetActs();
    await doorOpens();
    await vi.waitFor(() => expect(porchActs()).toEqual([{ via: 'bridge', action: { kind: 'turn_on' } }]));
  });

  it('makes no second automation when turning it on is tried again', async () => {
    const versions = async () =>
      (await db().select().from(automationVersions).where(eq(automationVersions.automationId, autoId)))
        .length;
    const ons = async () =>
      (
        await db()
          .select()
          .from(events)
          .where(and(eq(events.burrowId, w.burrowId), eq(events.type, 'house.ha_automation_replacement_on')))
      ).filter((e) => (e.payload as { whombatId?: string }).whombatId === autoId).length;
    const before = { versions: await versions(), ons: await ons() };
    const again = await turn(autoId, true);
    expect(again.changed).toBe(false);
    const named = await db()
      .select({ id: automations.id })
      .from(automations)
      .where(and(eq(automations.burrowId, w.burrowId), eq(automations.name, 'Welcome guests')));
    expect(named).toEqual([{ id: autoId }]);
    expect(await versions()).toBe(before.versions);
    expect(await ons()).toBe(before.ons);
  });

  it('is switched off while Home Assistant is set to Look only, and back on after, with its record', async () => {
    await db().update(catalogConnections).set({ access: 'read' }).where(eq(catalogConnections.id, haId));
    try {
      // Seen at two sweeps in a row, so a short blip doesn't switch it off.
      await svc.sweep();
      expect(await automationRow(autoId)).toMatchObject({ status: 'published' });
      await svc.sweep();
      expect(await automationRow(autoId)).toMatchObject({ status: 'disabled' });
      expect((await importRow(autoId))?.enabled).toBe(false);
    } finally {
      await db().update(catalogConnections).set({ access: 'manage' }).where(eq(catalogConnections.id, haId));
    }
    await svc.sweep();
    expect(await automationRow(autoId)).toMatchObject({ status: 'published' });
    expect((await importRow(autoId))?.enabled).toBe(true);
    await svc.idle();
    forgetActs();
    await doorOpens();
    await vi.waitFor(() => expect(porchActs()).toEqual([{ via: 'bridge', action: { kind: 'turn_on' } }]));
  });

  it('does nothing once turned off, on either page', async () => {
    await turn(autoId, false);
    expect(await automationRow(autoId)).toMatchObject({ status: 'disabled' });
    await svc.idle();
    forgetActs();
    await doorOpens();
    expect(porchActs()).toEqual([]);

    // On again from the Automations list: the Home Assistant page sees it too.
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: autoId, enabled: true });
    expect((await importRow(autoId))?.enabled).toBe(true);
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: autoId, enabled: false });
    expect((await importRow(autoId))?.enabled).toBe(false);
    await svc.idle();
    forgetActs();
    await doorOpens();
    expect(porchActs()).toEqual([]);
  });

  it('keeps working through a device move and Move back, and keeps the owner’s edit', async () => {
    await turn(autoId, true);
    // The owner changes it in the Automations list: the porch light straight away, without the script.
    const edited: AutomationDefinitionInput = {
      version: 1,
      conversationId: (await automationDefinition(autoId)).conversationId,
      triggers: [],
      steps: [],
      house: { revision: 2, triggers: [doorTrigger()], steps: [porchOn()] },
    } as never;
    await w.ok(IDS.mara, saveAutomationDraft, { automationId: autoId, definition: edited as never });
    await w.ok(IDS.mara, publishAutomationDraft, {
      automationId: autoId,
      enable: true,
      definitionHash: await w.draftHash(autoId),
    });
    const editedVersion = (await automationRow(autoId))?.currentVersion;

    const moveId = await prepareMove();
    const { move } = await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [NATIVE_PORCH] });
    expect(move.rewrittenAutomationIds).not.toContain(autoId);
    await svc.idle();
    forgetActs();
    await doorOpens();
    await vi.waitFor(() => expect(porchActs()).toEqual([{ via: 'native', action: { kind: 'turn_on' } }]));

    const back = await w.ok(IDS.mara, houseMoveRollback, { moveId });
    expect(back.move.state).toBe('rolled_back');
    await svc.idle();
    forgetActs();
    await doorOpens();
    await vi.waitFor(() => expect(porchActs()).toEqual([{ via: 'bridge', action: { kind: 'turn_on' } }]));
    // The owner's version is still the one that runs.
    expect((await automationRow(autoId))?.currentVersion).toBe(editedVersion);
    expect((await automationDefinition(autoId)).house?.steps).toEqual([expect.objectContaining(porchOn())]);
  });

  it('lets the Home Assistant source go once it runs here, and is removed from the Automations list too', async () => {
    await turn(autoId, false);
    await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: autoId });
    expect((await automationRow(autoId))?.deletedAt).not.toBeNull();
    expect(await importRow(autoId)).toBeUndefined();
    // The helper and script were adopted: nothing brought over still needs Home Assistant.
    const { broughtOverStillDependingOn } = await import('./ha-automations-adopt');
    expect(await broughtOverStillDependingOn(db() as never, [haSourceId])).toBeNull();
  });
});

describe('a brought-over automation using trigger ids, months, a light’s white level and a reading', () => {
  const COVE_ENTITY = 'light.hall_cove';
  const THERMO_ENTITY = 'sensor.hall_temperature';
  const THERMO_REG = 'reg-hall-temperature';
  const coveId = newId('houseDevice');
  const coveCapId = newId('houseCapability');
  const thermoId = newId('houseDevice');
  const thermoCapId = newId('houseCapability');
  const inSeason = newId('automation');
  const outOfSeason = newId('automation');
  // The world's clock stands in September.
  const timeZone = 'Europe/Amsterdam';
  const opened = () => ({ ...doorTrigger(), id: 'opened' });
  const closed = () => ({
    kind: 'state',
    deviceId: doorId,
    capabilityId: doorCapId,
    to: 'off',
    id: 'closed',
  });
  const said = async (words: string) =>
    (await db().select().from(messages).where(eq(messages.burrowId, w.burrowId))).filter((m) =>
      m.text.includes(words),
    );

  beforeAll(async () => {
    const at = { createdAt: w.now(), updatedAt: w.now() };
    await db()
      .insert(houseDevices)
      .values([
        {
          id: coveId,
          houseId,
          sourceId: haSourceId,
          engine: 'homeassistant',
          placement: 'room',
          roomId,
          name: 'Hall cove',
          deviceClass: 'everyday',
          externalId: 'ha-device-hall-cove',
          deviceExternalId: 'ha-device-hall-cove',
          ...at,
        },
        {
          id: thermoId,
          houseId,
          sourceId: haSourceId,
          engine: 'homeassistant',
          placement: 'room',
          roomId,
          name: 'Hall thermometer',
          deviceClass: 'everyday',
          externalId: 'ha-device-hall-thermometer',
          deviceExternalId: 'ha-device-hall-thermometer',
          ...at,
        },
      ]);
    await db()
      .insert(houseCapabilities)
      .values([
        {
          id: coveCapId,
          houseId,
          deviceId: coveId,
          sourceId: haSourceId,
          kind: 'light',
          name: 'Hall cove',
          externalId: 'reg-hall-cove',
          deviceExternalId: 'ha-device-hall-cove',
          entityId: COVE_ENTITY,
          meta: meta({
            haDomain: 'light',
            supportsBrightness: true,
            supportsColor: true,
            supportsWhite: true,
          }),
          position: 0,
          ...at,
        },
        {
          id: thermoCapId,
          houseId,
          deviceId: thermoId,
          sourceId: haSourceId,
          kind: 'sensor',
          name: 'Hall temperature',
          externalId: THERMO_REG,
          deviceExternalId: 'ha-device-hall-thermometer',
          entityId: THERMO_ENTITY,
          readOnly: true,
          meta: meta({ haDomain: 'sensor', deviceClass: 'temperature', unit: '°C' }),
          position: 0,
          ...at,
        },
      ]);
    const program = (months: number[], message: string) =>
      HouseAutomationProgram.parse({
        revision: 1,
        triggers: [opened(), closed()],
        conditions: [
          { kind: 'trigger', ids: ['opened'] },
          { kind: 'time', months, timeZone },
        ],
        steps: [
          {
            kind: 'capability',
            deviceId: coveId,
            capabilityId: coveCapId,
            command: { kind: 'turn_on', rgb: [255, 80, 0], white: 180 },
          },
          {
            kind: 'notify',
            message: `${message} [Hall temperature] °C`,
            parts: [
              { kind: 'text', text: `${message} ` },
              {
                kind: 'reading',
                deviceId: thermoId,
                capabilityId: thermoCapId,
                label: 'Hall temperature',
                round: 1,
              },
              { kind: 'text', text: ' °C' },
            ],
          },
        ],
      });
    await broughtOver({
      id: inSeason,
      itemKind: 'automation',
      name: 'Warm cove in September',
      program: program([9], 'Hall reads'),
    });
    await broughtOver({
      id: outOfSeason,
      itemKind: 'automation',
      name: 'Cove outside September',
      program: program([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12], 'Out of season, hall reads'),
    });
  });

  it('keeps them when turned on, and the box’s engine runs it with the white level and the live reading', async () => {
    await turn(inSeason, true);
    await turn(outOfSeason, true);
    const house = (await automationDefinition(inSeason)).house;
    expect(house?.triggers.map((t) => t.id)).toEqual(['opened', 'closed']);
    expect(house?.conditions).toEqual([
      { kind: 'trigger', ids: ['opened'] },
      { kind: 'time', months: [9], timeZone },
    ]);
    expect(house?.steps[0]).toMatchObject({ command: { white: 180 } });
    expect(house?.steps[1]).toMatchObject({ parts: [{}, { deviceId: thermoId, round: 1 }, {}] });
    const [own] = await db()
      .select()
      .from(houseAutomations)
      .where(eq(houseAutomations.automationId, inSeason));
    expect(own).toMatchObject({ owner: 'server' });

    // The thermometer reports first, so the reading is there when the door opens.
    bridge.states.set(THERMO_REG, {
      available: true,
      stale: false,
      lastChanged: w.now().toISOString(),
      temperature: 21.46,
    });
    hooks?.onStateChanged(haSourceId);
    await svc.idle();
    bridge.acts = [];
    await doorOpens();

    // Only the opening runs it (closing has another id), only in September, with the white level as it was.
    await vi.waitFor(async () => expect(await said('Hall reads 21.5 °C')).toHaveLength(1));
    expect(bridge.acts.filter((a) => a.entityId === COVE_ENTITY).map((a) => a.action)).toEqual([
      { kind: 'turn_on', rgb: [255, 80, 0], white: 180 },
    ]);
    expect(await said('Out of season')).toEqual([]);
  });

  afterAll(async () => {
    for (const id of [inSeason, outOfSeason]) {
      await turn(id, false);
      await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: id });
    }
  });
});

describe('a move prepared after brought-over automations were turned on', () => {
  const byHand = newId('automation');
  const byWhombat = newId('automation');
  const deleted = newId('automation');
  const stillOn = newId('automation');
  const entity = (id: string) => `automation.${id}`.toLowerCase();
  let moveId = '';
  let stopFollowing: () => void = () => undefined;

  const handoff = async (id: string) =>
    (
      await db()
        .select()
        .from(houseHaAutomationHandoffs)
        .where(
          and(
            eq(houseHaAutomationHandoffs.moveId, moveId),
            eq(houseHaAutomationHandoffs.haAutomationEntityId, entity(id)),
          ),
        )
    )[0];

  beforeAll(async () => {
    stopFollowing = followHaAutomationReplacements(w.services);
    const names: [string, string][] = [
      [byHand, 'Porch on at the door'],
      [byWhombat, 'Porch on for the post'],
      [deleted, 'Porch on for guests'],
      [stillOn, 'Porch on at night'],
    ];
    for (const [id, name] of names) {
      await broughtOver({
        id,
        itemKind: 'automation',
        name,
        program: HouseAutomationProgram.parse({ revision: 1, triggers: [doorTrigger()], steps: [porchOn()] }),
      });
      await turn(id, true);
    }
    moveId = await prepareMove(names.map(([id, name]) => ({ id: entity(id), name })));
  });

  afterAll(() => stopFollowing());

  it('still lets the owner switch Home Assistant’s original off, by hand or through Whombat', async () => {
    // The move began after they were on: it starts out offering to switch Home Assistant's originals off.
    expect(await handoff(byHand)).toMatchObject({
      status: 'offer_turn_off',
      replacementOn: true,
      replacementAutomationId: byHand,
    });
    const access = await ownerAccess();
    const manual = await switchOffHouseHaAutomationInHa(w.services, access, {
      whombatId: byHand,
      confirmManual: true,
    });
    expect(manual.outcome).toBe('manual_confirmed');
    expect(await handoff(byHand)).toMatchObject({
      status: 'manual_done',
      replacementOn: true,
      replacementAutomationId: byHand,
    });

    // Home Assistant answers the switch-off.
    const pool = haLivePoolFor(w.services);
    const asked: unknown[] = [];
    const answer = vi.spyOn(pool, 'withReadSocket').mockImplementation((async (
      _row: unknown,
      _ms: number,
      fn: (ha: { call: (...args: unknown[]) => Promise<unknown> }) => Promise<unknown>,
    ) =>
      fn({
        call: async (...args: unknown[]) => {
          asked.push(args[1]);
          return { success: true };
        },
      })) as never);
    try {
      const res = await switchOffHouseHaAutomationInHa(w.services, access, {
        whombatId: byWhombat,
        confirmManual: false,
      });
      expect(res.outcome).toBe('switched_off');
    } finally {
      answer.mockRestore();
    }
    expect(asked).toContainEqual(expect.objectContaining({ service_data: { entity_id: entity(byWhombat) } }));
    expect(await handoff(byWhombat)).toMatchObject({ status: 'turned_off', replacementOn: true });
    expect((await importRow(byWhombat))?.haSwitchedOffAt).not.toBeNull();
  });

  it('refuses switching an original off while Home Assistant is paused, and asks it nothing', async () => {
    const pool = haLivePoolFor(w.services);
    const sends = (['withReadSocket', 'call', 'callService', 'probeEntityWithinLimit'] as const).map((name) =>
      vi.spyOn(pool, name),
    );
    await db()
      .update(houseSources)
      .set({ pausedAt: w.now(), enabled: false })
      .where(eq(houseSources.id, haSourceId));
    try {
      const refused = await switchOffHouseHaAutomationInHa(w.services, await ownerAccess(), {
        whombatId: stillOn,
        confirmManual: false,
      }).catch((err) => err);
      expect(codeOf(refused)).toBe('source_paused');
      expect(sends.reduce((n, spy) => n + spy.mock.calls.length, 0)).toBe(0);
      expect((await importRow(stillOn))?.haSwitchedOffAt).toBeNull();
      expect(await handoff(stillOn)).toMatchObject({ status: 'offer_turn_off' });
    } finally {
      await db()
        .update(houseSources)
        .set({ pausedAt: null, enabled: true })
        .where(eq(houseSources.id, haSourceId));
      for (const spy of sends) spy.mockRestore();
    }
  });

  it('tells the move when a copy that is on is deleted', async () => {
    // Turned off and on again, the move follows: Home Assistant's original is offered for switching off while it runs.
    await turn(deleted, false);
    await vi.waitFor(async () =>
      expect(await handoff(deleted)).toMatchObject({ status: 'waiting_replacement', replacementOn: false }),
    );
    await turn(deleted, true);
    await vi.waitFor(async () =>
      expect(await handoff(deleted)).toMatchObject({ status: 'offer_turn_off', replacementOn: true }),
    );

    await w.ok(IDS.mara, deleteAutomation, { automationId: deleted });
    expect(await importRow(deleted)).toBeUndefined();
    const offs = await db()
      .select()
      .from(events)
      .where(and(eq(events.burrowId, w.burrowId), eq(events.type, 'house.ha_automation_replacement_off')));
    expect(offs.map((e) => e.payload)).toContainEqual(expect.objectContaining({ whombatId: deleted }));
    await vi.waitFor(async () =>
      expect(await handoff(deleted)).toMatchObject({ status: 'waiting_replacement', replacementOn: false }),
    );
  });

  /** The owner removes the Home Assistant source in House's settings, rooms as they are. */
  async function removeHomeAssistant() {
    const [house] = await db().select().from(houses).where(eq(houses.id, houseId));
    const groups = await db().select().from(houseGroups).where(eq(houseGroups.houseId, houseId));
    const rooms = await db().select().from(houseRooms).where(eq(houseRooms.houseId, houseId));
    return w.ok(IDS.mara, houseRoomsSet, {
      revision: house?.revision ?? 1,
      groups: groups.map((g, i) => ({
        id: g.id,
        name: g.name,
        position: i,
        externalFloorId: g.externalFloorId,
      })),
      rooms: rooms.map((r, i) => ({
        id: r.id,
        groupId: r.groupId,
        name: r.name,
        icon: r.icon,
        position: i,
        externalAreaId: r.externalAreaId,
      })),
      removeSourceIds: [haSourceId],
    });
  }

  it('keeps Home Assistant while one that is on still switches its devices, and names it', async () => {
    await turn(byHand, false);
    await turn(byWhombat, false);
    const refused = await removeHomeAssistant().catch((err) => err);
    expect(codeOf(refused)).toBe('automation_acts_on_source');
    expect(detailsOf(refused)).toMatchObject({ automationId: stillOn, name: 'Porch on at night' });
    expect(await db().select().from(houseSources).where(eq(houseSources.id, haSourceId))).toHaveLength(1);

    // Turned off, it no longer holds the source.
    await turn(stillOn, false);
    expect(await adoptedActingOnSources(db() as never, [haSourceId])).toBeNull();
  });

  it('keeps it too for one that only starts on or checks a device there', async () => {
    const notify = { kind: 'notify', message: 'The front door opened.' };
    const startsOn = {
      id: newId('automation'),
      name: 'Tell me when the door opens',
      program: { revision: 1, triggers: [doorTrigger()], steps: [notify] },
    };
    const checks = {
      id: newId('automation'),
      name: 'Sunset reminder while the door is shut',
      program: {
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        conditions: [
          { kind: 'not', condition: { kind: 'state', deviceId: doorId, capabilityId: doorCapId, is: 'on' } },
        ],
        steps: [notify],
      },
    };
    for (const one of [startsOn, checks]) {
      await broughtOver({
        id: one.id,
        itemKind: 'automation',
        name: one.name,
        program: HouseAutomationProgram.parse(one.program),
      });
      await turn(one.id, true);
      const refused = await removeHomeAssistant().catch((err) => err);
      expect(codeOf(refused)).toBe('automation_acts_on_source');
      expect(detailsOf(refused)).toMatchObject({ automationId: one.id, name: one.name });
      await turn(one.id, false);
      await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: one.id });
    }
    expect(await adoptedActingOnSources(db() as never, [haSourceId])).toBeNull();
  });

  afterAll(async () => {
    await w.ok(IDS.mara, houseMoveRollback, { moveId });
    for (const id of [byHand, byWhombat, stillOn])
      await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: id });
  });
});

describe('a whole integration moving off Home Assistant', () => {
  it('isn’t held back for automations, now that brought-over ones run here', async () => {
    const zigbeeSourceId = newId('houseSource');
    const upstairsId = newId('houseSource');
    const at = { createdAt: w.now(), updatedAt: w.now() };
    await db()
      .insert(houseSources)
      .values([
        {
          id: zigbeeSourceId,
          houseId,
          burrowId: w.burrowId,
          engine: 'native',
          nativeInstanceId: 'inst-zigbee-adopt',
          nativeIntegration: 'zigbee',
          name: 'Zigbee',
          ...at,
        },
        // A second Home Assistant without a connection: the preview asks it nothing over the network.
        { id: upstairsId, houseId, burrowId: w.burrowId, engine: 'homeassistant', name: 'Upstairs', ...at },
      ]);
    const preview = async () =>
      readHouseMovePreview(w.services, await ownerAccess(), {
        scope: 'integration',
        haSourceId: upstairsId,
        nativeSourceId: zigbeeSourceId,
      });
    const cached = vi.spyOn(houseServiceFor(w.services).native, 'getCachedDevices').mockReturnValue([]);
    try {
      await svc.sweep();
      expect((await preview()).blocks).not.toContainEqual({ code: 'house_automations_required' });
      // Without anything running brought-over automations, it would be.
      setHouseHaAutomationRuntime(w.services, null);
      await svc.sweep();
      expect((await preview()).blocks).toContainEqual({ code: 'house_automations_required' });
    } finally {
      setHouseHaAutomationRuntime(w.services, { changed: () => undefined });
      await svc.sweep();
      cached.mockRestore();
    }
  });
});

describe('adopting brought-over scenes, scripts and helpers on their own', () => {
  it('adopts a brought-over scene alone into house_scenes, runs it, runs it from an automation, and clears removal block', async () => {
    const sceneId = 'hsc_porch_cozy';
    const helperId = 'hhp_standalone_mode';
    const scriptId = 'hsq_standalone_porch';
    const autoId = newId('automation');

    await broughtOver({
      id: sceneId,
      itemKind: 'scene',
      name: 'Porch cozy',
      scene: HouseSceneDefinition.parse({
        id: sceneId,
        name: 'Porch cozy',
        actions: [
          { deviceId: porchId, capabilityId: porchCapId, command: { kind: 'turn_on', brightness: 45 } },
        ],
      }),
    });
    await broughtOver({
      id: helperId,
      itemKind: 'helper',
      name: 'Guest quiet',
      helperDefinition: HouseHelperDefinition.parse({ id: helperId, name: 'Guest quiet', kind: 'mode' }),
      helperState: { kind: 'mode', on: false, changedAt: w.now().getTime() },
    });
    await broughtOver({
      id: scriptId,
      itemKind: 'script',
      name: 'Porch dim',
      sequence: HouseSequenceDefinition.parse({
        id: scriptId,
        name: 'Porch dim',
        revision: 1,
        mode: 'ignore',
        maxRunsPerHour: 60,
        steps: [{ kind: 'scene', sceneId, onError: 'stop', skipUnavailable: false }],
      }),
    });

    // Unadopted items still block removing the Home Assistant source.
    expect(await broughtOverStillDependingOn(db() as never, [haSourceId])).not.toBeNull();

    // 1. Adopt the scene alone -> becomes a real Whombat scene in house_scenes and runs on its own!
    const adoptedScene = await turn(sceneId, true);
    expect(adoptedScene.record.enabled).toBe(true);
    const [storedScene] = await db().select().from(houseScenes).where(eq(houseScenes.id, sceneId));
    expect(storedScene).toMatchObject({
      id: sceneId,
      name: 'Porch cozy',
      roomId,
      actions: [{ deviceId: porchId, capabilityId: porchCapId, action: { kind: 'turn_on', brightness: 45 } }],
    });

    bridge.acts = [];
    const runRes = await w.ok(IDS.mara, houseSceneRun, { sceneId });
    expect(runRes.outcome).toBe('done');
    expect(bridge.acts.at(-1)).toMatchObject({
      entityId: PORCH_ENTITY,
      action: { kind: 'turn_on', brightness: 45 },
    });

    // 2. Adopt the helper and script alone -> become rows in house_helpers and house_sequences.
    expect((await turn(helperId, true)).record.enabled).toBe(true);
    expect((await turn(scriptId, true)).record.enabled).toBe(true);
    expect(await db().select().from(houseHelpers).where(eq(houseHelpers.id, helperId))).toHaveLength(1);
    expect(await db().select().from(houseSequences).where(eq(houseSequences.id, scriptId))).toHaveLength(1);

    // Non-automations refuse `enabled: false` (they are removed instead).
    const offRefused = await turn(sceneId, false).catch((err) => err);
    expect(codeOf(offRefused)).toBe('invalid_target');

    // Now every brought-over item for haSourceId is adopted, so nothing blocks removal for adoption.
    expect(await broughtOverStillDependingOn(db() as never, [haSourceId])).toBeNull();

    // 3. An automation using that adopted scene turns on and runs the scene without `uses_scene` refusal.
    await broughtOver({
      id: autoId,
      itemKind: 'automation',
      name: 'Porch cozy at door',
      program: HouseAutomationProgram.parse({
        revision: 1,
        triggers: [doorTrigger()],
        steps: [{ kind: 'scene', sceneId }],
      }),
    });
    expect((await turn(autoId, true)).record.enabled).toBe(true);
    await svc.idle();

    bridge.acts = [];
    await doorOpens();
    await vi.waitFor(() =>
      expect(bridge.acts).toContainEqual(
        expect.objectContaining({ entityId: PORCH_ENTITY, action: { kind: 'turn_on', brightness: 45 } }),
      ),
    );

    // An enabled automation using a scene touching an HA device still guards against removing that HA source.
    expect(await adoptedActingOnSources(db() as never, [haSourceId])).toMatchObject({
      automationId: autoId,
      name: 'Porch cozy at door',
    });

    // `house.scene.remove` refuses with `in_use` naming the automation and sequence while they still use the scene.
    const sceneInUse = await w.ok(IDS.mara, houseSceneRemove, { sceneId }).catch((err) => err);
    expect(codeOf(sceneInUse)).toBe('in_use');
    expect(detailsOf(sceneInUse)?.names).toEqual(expect.arrayContaining(['Porch dim', 'Porch cozy at door']));

    // `loadImportRecords` reflects `house_helpers`/`house_sequences`/`house_scenes` existence in BOTH directions:
    // 1) A row present in `house_helpers` reads `enabled: true` even if the import row's flag is false.
    await db()
      .update(houseHaAutomationImports)
      .set({ enabled: false })
      .where(eq(houseHaAutomationImports.id, helperId));
    expect((await loadImportRecords(db(), houseId)).find((r) => r.whombatId === helperId)?.enabled).toBe(
      true,
    );
    // 2) A row missing from `house_helpers` reads `enabled: false` even if the kept import row's flag is true.
    const helperUserId = newId('automation');
    await broughtOver({
      id: helperUserId,
      itemKind: 'automation',
      name: 'Helper user',
      program: HouseAutomationProgram.parse({
        revision: 1,
        triggers: [doorTrigger()],
        steps: [{ kind: 'helper', helperId, operation: { op: 'mode_on' } }],
      }),
    });
    await db()
      .update(houseHaAutomationImports)
      .set({ enabled: true })
      .where(eq(houseHaAutomationImports.id, helperId));
    await w.ok(IDS.mara, houseAutomationHelperSet, { action: 'remove', helperId });
    // `forgetBroughtOverItem` kept the import row (because `helperUserId` still uses it) and set `enabled: false`.
    expect((await importRow(helperId))?.enabled).toBe(false);
    // Even if the column still held `true`, `loadImportRecords` derives `enabled: false` from `house_helpers`.
    await db()
      .update(houseHaAutomationImports)
      .set({ enabled: true })
      .where(eq(houseHaAutomationImports.id, helperId));
    expect((await loadImportRecords(db(), houseId)).find((r) => r.whombatId === helperId)?.enabled).toBe(
      false,
    );
    await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: helperUserId });

    // Clean up in reverse dependency order; removing an adopted scene deletes its house_scenes row too.
    await turn(autoId, false);
    await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: autoId });
    await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: scriptId });
    await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: sceneId });
    await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: helperId });
    await svc.idle();
    expect(await db().select().from(houseScenes).where(eq(houseScenes.id, sceneId))).toHaveLength(0);
    expect(await db().select().from(houseSequences).where(eq(houseSequences.id, scriptId))).toHaveLength(0);
    expect(await db().select().from(houseHelpers).where(eq(houseHelpers.id, helperId))).toHaveLength(0);
  });

  it('downgrades lock-in-scene reason and change codes for apps below HOUSE_WIRING_MINOR', () => {
    const summary = {
      kind: 'scene' as const,
      haEntityId: 'scene.lock_up',
      haSourceId: 'lock_up',
      name: 'Lock up',
      haEnabled: null,
      status: 'stays_in_ha' as const,
      changeCount: 1,
      reasonCount: 1,
      topReasonCode: 'scene_locks_not_allowed' as const,
      topAllowlistCode: null,
      summary: { triggers: [], conditions: [], steps: [] },
      dependencies: [],
      imported: null,
    };
    const detail = {
      ...summary,
      configReadable: true,
      sourceMode: null,
      changes: [{ code: 'scene_locks_to_steps' as const, names: ['Front door'] }],
      reasons: [{ code: 'scene_locks_not_allowed' as const }],
      program: null,
      sequence: null,
      helper: null,
      scene: null,
    };
    expect(downgradeHaProposalItemForMinor(summary, HOUSE_WIRING_MINOR - 1).topReasonCode).toBe(
      'scene_model_unsupported',
    );
    const oldDetail = downgradeHaProposalDetailForMinor(detail, HOUSE_WIRING_MINOR - 1);
    expect(oldDetail.changes[0]?.code).toBe('scene_attribute_omitted');
    expect(oldDetail.reasons[0]?.code).toBe('scene_model_unsupported');

    expect(downgradeHaProposalItemForMinor(summary, HOUSE_WIRING_MINOR).topReasonCode).toBe(
      'scene_locks_not_allowed',
    );
    const currentDetail = downgradeHaProposalDetailForMinor(detail, HOUSE_WIRING_MINOR);
    expect(currentDetail.changes[0]?.code).toBe('scene_locks_to_steps');
    expect(currentDetail.reasons[0]?.code).toBe('scene_locks_not_allowed');
  });

  it('imports a Home Assistant automation naming a device after that device moved off Home Assistant', async () => {
    const moveId = await prepareMove([]);
    await w.ok(IDS.mara, houseMoveSwitch, { moveId, nativeDevices: [NATIVE_PORCH] });
    const importedIds: string[] = [];
    try {
      // Confirm the move cleared live entityId and populated originHa* fields.
      const [movedDev] = await db().select().from(houseDevices).where(eq(houseDevices.id, porchId));
      const [movedCap] = await db()
        .select()
        .from(houseCapabilities)
        .where(eq(houseCapabilities.id, porchCapId));
      expect(movedDev).toMatchObject({
        engine: 'native',
        entityId: null,
        originHaDeviceId: HA_PORCH_DEVICE,
      });
      expect(movedCap).toMatchObject({ entityId: null, originHaEntityId: PORCH_ENTITY });

      await w.ok(IDS.mara, houseHaAutomationsSaveSnapshot, {
        sourceId: haSourceId,
        snapshot: {
          haVersion: '2026.11.0',
          readWithAdminToken: true,
          missingParts: [],
          automations: [
            {
              entityId: 'automation.porch_after_move_entity',
              haAutomationId: 'porch_after_move_entity',
              alias: 'Porch on by entity after move',
              enabled: true,
              configReadable: true,
              config: {
                id: 'porch_after_move_entity',
                alias: 'Porch on by entity after move',
                trigger: { platform: 'state', entity_id: DOOR_ENTITY, to: 'on' },
                action: { service: 'light.turn_on', target: { entity_id: PORCH_ENTITY } },
              },
            },
            {
              entityId: 'automation.porch_after_move_device',
              haAutomationId: 'porch_after_move_device',
              alias: 'Porch on by device id after move',
              enabled: true,
              configReadable: true,
              config: {
                id: 'porch_after_move_device',
                alias: 'Porch on by device id after move',
                trigger: { platform: 'state', entity_id: DOOR_ENTITY, to: 'on' },
                action: { service: 'light.turn_on', target: { device_id: HA_PORCH_DEVICE } },
              },
            },
          ],
          scripts: [],
          scenes: [],
          helpers: [],
          areaNames: {},
          areaFloorIds: {},
          areaLabels: {},
          entityNames: { [PORCH_ENTITY]: 'Porch light', [DOOR_ENTITY]: 'Front door' },
          entityAreaIds: {},
          entityLabels: {},
          deviceLabels: {},
          entityRegistryIds: {},
        },
      });

      const res = await w.ok(IDS.mara, houseHaAutomationsImport, {
        sourceId: haSourceId,
        items: [
          { kind: 'automation', haEntityId: 'automation.porch_after_move_entity' },
          { kind: 'automation', haEntityId: 'automation.porch_after_move_device' },
        ],
        includeDependencies: true,
      });
      expect(res.imported).toHaveLength(2);
      for (const rec of res.imported) {
        importedIds.push(rec.whombatId);
        const row = await importRow(rec.whombatId);
        expect(row?.program?.steps).toEqual([
          expect.objectContaining({
            kind: 'capability',
            deviceId: porchId,
            capabilityId: porchCapId,
            command: { kind: 'turn_on' },
          }),
        ]);
      }
    } finally {
      for (const id of importedIds) {
        await w.ok(IDS.mara, houseHaAutomationsRemove, { whombatId: id });
      }
      await w.ok(IDS.mara, houseMoveRollback, { moveId });
      await svc.idle();
    }
  });
});

async function automationDefinition(id: string) {
  const row = await automationRow(id);
  const [v] = await db()
    .select()
    .from(automationVersions)
    .where(and(eq(automationVersions.automationId, id), eq(automationVersions.n, row?.currentVersion ?? 0)));
  if (!v) throw new Error('no live version');
  return v.definition;
}

async function ownerAccess() {
  const [burrow] = await db().select().from(burrows).where(eq(burrows.id, w.burrowId));
  const principal = await loadPrincipalRow(db(), IDS.mara);
  if (!burrow || !principal) throw new Error('no owner');
  return { burrow, principal };
}

/** A move of the porch light from Home Assistant to the Hue integration, prepared, holding these Home Assistant ones. */
async function prepareMove(haAutomations: { id: string; name: string }[] = []): Promise<string> {
  const caps = await db().select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, porchId));
  const match = matchDeviceCapabilities(
    NATIVE_KEY,
    caps.map((c) => ({
      id: c.id,
      externalId: c.externalId,
      entityId: c.entityId,
      name: c.name,
      kind: c.kind,
      meta: c.meta,
    })),
    NATIVE_PORCH.capabilities.map((c) => ({ key: c.key, name: c.name, kind: c.kind, meta: c.meta })),
  );
  const { move } = await w.ok(IDS.mara, houseMovePrepare, {
    scope: 'device',
    haSourceId,
    nativeSourceId,
    nativeIntegration: 'hue',
    sharing: 'shared',
    devices: [
      {
        deviceId: porchId,
        deviceName: 'Porch light',
        haDeviceId: HA_PORCH_DEVICE,
        haExternalId: HA_PORCH_DEVICE,
        haEntityIds: [PORCH_ENTITY],
        nativeSourceId,
        nativeIntegration: 'hue',
        nativeDeviceKey: NATIVE_KEY,
        nativeDeviceName: NATIVE_PORCH.name,
        proofs: [{ kind: 'mac', value: '00:17:88:01:00:dd:ee:ff' }],
        matchedCapabilities: match.matched,
        unmatchedHaCapabilities: match.unmatchedHa,
        unmatchedNativeCapabilities: match.unmatchedNative,
        exposedToAppleHome: false,
      },
    ],
    dependants: {
      haAccessDenied: false,
      haAutomations,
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
  });
  return move.id;
}
