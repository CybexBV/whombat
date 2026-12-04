/**
 * Brought-over Home Assistant automations running on the box, against a real Postgres: turning one on adopts it into
 * the Automations list (its helper and script too) and its trigger runs its steps; turning it off (on either page)
 * stops it; it runs again after a restart, and a retried turn-on makes no second one; Home Assistant set to Look only
 * switches it off and back on, with its record; a device moved off Home Assistant and back keeps it working and keeps
 * the owner's own edit; a move prepared after it was turned on still lets the owner switch Home Assistant's original
 * off; deleting one that is on tells the move; its source can't go while it still uses that source's devices; a
 * whole integration's move is no longer held back; and one that needs a device Whombat can't change, or a box whose
 * house automations can't run yet, isn't turned on.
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
  HouseSequenceDefinition,
  matchDeviceCapabilities,
  newId,
} from '@whombat/core';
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
  houseSequences,
  houseSources,
  houses,
} from '../db/schema/index';
import { loadPrincipalRow } from '../read/principals';
import { IDS, useAutomationWorld } from '../test/automations';
import { insertConnection } from '../test/connections';
import { haLivePoolFor } from '../things/kinds/ha-live';
import { HouseAutomationsService } from './automations-service';
import { houseRoomsSet } from './commands';
import { houseHaAutomationsRemove, houseHaAutomationsSetEnabled } from './commands-ha-automations';
import { houseMovePrepare, houseMoveRollback, houseMoveSwitch } from './commands-moving';
import type { EngineActionRequest } from './engine';
import { adoptedActingOnSources } from './ha-automations-adopt';
import { setHouseHaAutomationRuntime } from './ha-automations-hook';
import { switchOffHouseHaAutomationInHa } from './ha-automations-reads';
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
