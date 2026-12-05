/**
 * House automations on real Postgres: where one runs, the house service through an outage and catching up, a new
 * version, “Turning off…” while the house service is away (and the owner told after two minutes), moving between
 * engines, a refused server step, helpers both ways, a restart with an overdue siren, and who may do what.
 *
 * Needs Postgres: migration `0095_house_automations`, the commit pipeline (ownership, run records, notices, helpers,
 * watch) and the automations commands that publish, switch and delete. The house service and the house's engines are
 * stand-ins that answer like the real ones, so no device is ever touched.
 */
import {
  type AgentHouseContext,
  AutomationDefinition,
  type AutomationDefinitionInput,
  definitionHash,
  encodeNativeCapabilityId,
  HOUSE_PRESENCE_STALE_MS,
  type HouseCapabilityState,
  type HouseServiceAutomationsSyncResult,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { grantedResultOf } from '../approvals/granted-result';
import type { AgentAuth } from '../auth/agent-tokens';
import {
  deleteAutomation,
  publishAutomationDraft,
  runAutomationNow,
  saveAutomationDraft,
  setAutomationEnabled,
} from '../automations/commands';
import { smartHomePrincipal } from '../automations/home-triggers';
import { loadAutomationRow, toAutomation } from '../automations/store';
import { decideApproval } from '../commands/approvals';
import {
  approvals,
  automationRunSteps,
  automationRuns,
  automations,
  automationVersions,
  events,
  grants,
  houseAutomationDeadlines,
  houseAutomationState,
  houseAutomations,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseHelpers,
  housePermissions,
  housePresence,
  houseRooms,
  houseSources,
  houses,
  messages,
  principals,
} from '../db/schema/index';
import { callTool } from '../mcp/server';
import { IDS, useAutomationWorld } from '../test/automations';
import {
  houseAutomationForeignStep,
  houseAutomationHelperSet,
  houseAutomationOwnership,
  houseAutomationPresenceSet,
  houseAutomationRecordRun,
  houseAutomationSetWatch,
} from './automations-commands';
import { HouseAutomationsService } from './automations-service';
import { readHouseAutomationWatchChecks } from './automations-watch';
import { houseAct } from './commands-actions';
import { houseAssistantAct } from './commands-assistant';
import { houseSceneRemove, houseSceneSet } from './commands-scenes';
import type { EngineActionRequest } from './engine';
import { setHouseHaAutomationRuntime } from './ha-automations-hook';
import { houseMoveGatesFor } from './move-gates';
import { checkHousePresenceTransitions, housePresenceSet } from './presence';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

const w = useAutomationWorld();

const HOUSE = 'hse_automations';
const NATIVE_SRC = 'hsr_native';
const HA_SRC = 'hsr_ha';
const HALL = { device: 'hdv_hall', cap: 'hcp_hall' };
const PORCH = { device: 'hdv_porch', cap: 'hcp_porch' };
const SIREN = { device: 'hdv_siren', cap: 'hcp_siren' };
const NATIVE_BTN = {
  device: 'hdv_wall_btn',
  cap: 'hcp_wall_btn',
  ext: encodeNativeCapabilityId('wall', 'btn1'),
};
const HA_BTN = { device: 'hdv_ha_dimmer', cap: 'hcp_ha_dimmer', ext: 'event.hall_dimmer' };

/** The house service as the server sees it through its socket: what it holds and what it answers. */
class FakeHouseService {
  connected = true;
  readonly isConfigured = true;
  automations = new Map<string, { revision: number; enabled: boolean }>();
  /** Automations with a run going on there now (a removal can't say it stopped yet). */
  busy = new Set<string>();
  calls: { method: string; params: Record<string, unknown> }[] = [];
  syncAnswer: Partial<HouseServiceAutomationsSyncResult> = {};
  states = new Map<string, HouseCapabilityState>();
  actResult: {
    outcome: 'done' | 'failed' | 'not_confirmed';
    haContextId: string | null;
    errorCode: string | null;
    detail: string | null;
  } = { outcome: 'done', haContextId: null, errorCode: null, detail: null };
  acts: EngineActionRequest[] = [];

  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.connected) throw new Error('The house service is not answering just now.');
    this.calls.push({ method, params });
    switch (method) {
      case 'automations.upsert': {
        const entry = params.entry as { id: string; enabled: boolean; program: { revision: number } };
        this.automations.set(entry.id, { revision: entry.program.revision, enabled: entry.enabled });
        return {
          automationId: entry.id,
          revision: entry.program.revision,
          stopped: !this.busy.has(entry.id),
        };
      }
      case 'automations.remove': {
        const id = params.automationId as string;
        const removed = this.automations.delete(id);
        return { automationId: id, removed, stopped: !this.busy.has(id) };
      }
      case 'automations.sync': {
        const entries = params.automations as {
          id: string;
          enabled: boolean;
          program: { revision: number };
        }[];
        const removedIds = params.removedIds as string[];
        this.automations = new Map(
          entries.map((e) => [e.id, { revision: e.program.revision, enabled: e.enabled }]),
        );
        return {
          ackRevisions: Object.fromEntries(entries.map((e) => [e.id, e.program.revision])),
          stoppedIds: removedIds.filter((id) => !this.busy.has(id)),
          helpers: {},
          unsyncedRuns: [],
          pendingNotices: [],
          ...this.syncAnswer,
        };
      }
      case 'automations.ackRuns':
        return { acked: (params.runIds as string[]).length };
      case 'automations.ackNotices':
        return { acked: (params.ownerKeys as string[]).length };
      case 'automations.helper':
      case 'automations.presence':
      case 'automations.spot':
        return { applied: true, state: null };
      case 'automations.runNow':
        return { started: true };
      default:
        throw new Error(`unexpected ${method}`);
    }
  }

  of(method: string) {
    return this.calls.filter((c) => c.method === method);
  }

  async act(req: EngineActionRequest) {
    this.acts.push(req);
    return this.actResult;
  }
  stateOf(_sourceId: string, lookup: { externalId: string }) {
    const state = this.states.get(lookup.externalId);
    return state ? { state, contextId: null } : null;
  }
  health() {
    return null;
  }
  attachSource() {
    return undefined;
  }
  detachSource() {
    return undefined;
  }
}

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

let house: FakeHouseService;
let bridge: FakeBridge;
let svc: HouseAutomationsService;

function useFakes(): void {
  house = new FakeHouseService();
  bridge = new FakeBridge();
  const hs = houseServiceFor(w.services) as unknown as Record<string, unknown>;
  Object.defineProperty(hs, 'native', { value: house, configurable: true });
  hs.engineFor = (kind: string) => (kind === 'homeassistant' ? bridge : kind === 'native' ? house : null);
  hs.sourceHealthFor = () => null;
}

function startService(): HouseAutomationsService {
  const s = new HouseAutomationsService(w.services, { firstSweep: 'period', sweepMs: 3_600_000 });
  s.start();
  return s;
}

async function seedHouse(): Promise<void> {
  const db = w.services.db;
  const at = w.now();
  await db
    .insert(houses)
    .values({ id: HOUSE, burrowId: w.burrowId, name: 'Home', createdAt: at, updatedAt: at });
  await db
    .insert(houseGroups)
    .values({ id: 'hgp_main', houseId: HOUSE, name: 'Inside', createdAt: at, updatedAt: at });
  await db.insert(houseRooms).values({
    id: 'hrm_hall',
    houseId: HOUSE,
    groupId: 'hgp_main',
    name: 'Hall',
    createdAt: at,
    updatedAt: at,
  });
  await db.insert(houseSources).values([
    {
      id: NATIVE_SRC,
      houseId: HOUSE,
      burrowId: w.burrowId,
      engine: 'native',
      nativeInstanceId: 'hsi_lights',
      name: 'Lights',
      createdAt: at,
      updatedAt: at,
    },
    {
      id: HA_SRC,
      houseId: HOUSE,
      burrowId: w.burrowId,
      engine: 'homeassistant',
      name: 'Bridge',
      createdAt: at,
      updatedAt: at,
    },
  ]);
  const device = (id: string, sourceId: string, engine: 'native' | 'homeassistant', name: string) => ({
    id,
    houseId: HOUSE,
    sourceId,
    engine,
    placement: 'room' as const,
    roomId: 'hrm_hall',
    name,
    deviceClass: 'everyday' as const,
    externalId: `${id}-ext`,
    createdAt: at,
    updatedAt: at,
  });
  await db
    .insert(houseDevices)
    .values([
      device(HALL.device, NATIVE_SRC, 'native', 'Hall light'),
      device(PORCH.device, HA_SRC, 'homeassistant', 'Porch light'),
      device(SIREN.device, HA_SRC, 'homeassistant', 'Garden siren'),
      device(NATIVE_BTN.device, NATIVE_SRC, 'native', 'Wall switch'),
      device(HA_BTN.device, HA_SRC, 'homeassistant', 'Hall dimmer'),
    ]);
  await db.insert(houseCapabilities).values([
    {
      id: HALL.cap,
      houseId: HOUSE,
      deviceId: HALL.device,
      sourceId: NATIVE_SRC,
      kind: 'light',
      name: 'Hall light',
      externalId: encodeNativeCapabilityId('hall', 'light'),
      meta: BARE_META,
      createdAt: at,
      updatedAt: at,
    },
    {
      id: PORCH.cap,
      houseId: HOUSE,
      deviceId: PORCH.device,
      sourceId: HA_SRC,
      kind: 'light',
      name: 'Porch light',
      externalId: 'light.porch',
      entityId: 'light.porch',
      meta: BARE_META,
      createdAt: at,
      updatedAt: at,
    },
    {
      id: SIREN.cap,
      houseId: HOUSE,
      deviceId: SIREN.device,
      sourceId: HA_SRC,
      kind: 'switch',
      name: 'Garden siren',
      externalId: 'siren.garden',
      entityId: 'siren.garden',
      meta: { ...BARE_META, haDomain: 'siren' },
      createdAt: at,
      updatedAt: at,
    },
    {
      id: NATIVE_BTN.cap,
      houseId: HOUSE,
      deviceId: NATIVE_BTN.device,
      sourceId: NATIVE_SRC,
      kind: 'button',
      name: 'Button 1',
      readOnly: true,
      externalId: NATIVE_BTN.ext,
      meta: { ...BARE_META, eventTypes: ['short_press', 'double_press', 'long_press'] },
      createdAt: at,
      updatedAt: at,
    },
    {
      id: HA_BTN.cap,
      houseId: HOUSE,
      deviceId: HA_BTN.device,
      sourceId: HA_SRC,
      kind: 'button',
      name: 'Dimmer button 1',
      readOnly: true,
      externalId: HA_BTN.ext,
      entityId: HA_BTN.ext,
      meta: { ...BARE_META, haDomain: 'event', eventTypes: ['short_press', 'double_press'] },
      createdAt: at,
      updatedAt: at,
    },
  ]);
}

/** A row the test expects to be there. */
function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('expected a value');
  return value;
}

const BARE_META = { deviceClass: null, unit: null, min: null, max: null, step: null };

const program = (deviceId: string, capabilityId: string) => ({
  revision: 1,
  triggers: [{ kind: 'sun', event: 'sunset' }],
  steps: [{ kind: 'capability', deviceId, capabilityId, command: { kind: 'turn_on' } }],
});

const def = (p: unknown): AutomationDefinitionInput =>
  ({
    version: 1,
    conversationId: IDS.general,
    triggers: [],
    steps: [],
    house: p,
  }) as unknown as AutomationDefinitionInput;

async function own(automationId: string) {
  const [row] = await w.services.db
    .select()
    .from(houseAutomations)
    .where(eq(houseAutomations.automationId, automationId));
  return row;
}

describe('house automations', () => {
  beforeAll(async () => {
    await seedHouse();
    useFakes();
    svc = startService();
  });
  afterAll(() => svc?.close());

  it('runs an all-native automation in the house and one with a bridge device in Whombat', async () => {
    const inHouse = await w.publish(def(program(HALL.device, HALL.cap)), { name: 'Hall at sunset' });
    await svc.idle();
    expect(await own(inHouse)).toMatchObject({ owner: 'house', state: 'running_in_house', revision: 1 });
    expect(house.automations.get(inHouse)).toEqual({ revision: 1, enabled: true });
    expect((await own(inHouse))?.houseAckRevision).toBe(1);

    const inWhombat = await w.publish(def(program(PORCH.device, PORCH.cap)), { name: 'Porch at sunset' });
    await svc.idle();
    expect(await own(inWhombat)).toMatchObject({
      owner: 'server',
      state: 'running_in_server',
      placementReasons: ['uses_bridge'],
    });
    expect(house.automations.has(inWhombat)).toBe(false);
    expect(svc.serverEngineOf(w.burrowId)).not.toBeNull();

    // The list says where each one runs.
    const view = await toAutomation(
      w.services.db,
      await loadAutomationRow(w.services.db, w.burrowId, inHouse),
    );
    expect(view.house).toMatchObject({ state: 'running_in_house', targetRunner: 'house' });
  });

  it('refuses Run now and a test run of a house automation and of one a house device starts', async () => {
    const refused = async (automationId: string) => {
      for (const test of [true, false]) {
        const err = await w
          .commit(IDS.mara, runAutomationNow, { automationId, test })
          .catch((e: unknown) => e);
        expect(err).toMatchObject({ code: 'conflict' });
      }
      const runs = await w.services.db
        .select()
        .from(automationRuns)
        .where(eq(automationRuns.automationId, automationId));
      expect(runs).toEqual([]);
    };
    await refused(await w.publish(def(program(HALL.device, HALL.cap)), { name: 'Hall at sunset, tried' }));

    // An older automation whose device moved to House: a house trigger, a step of its own, a start by hand too.
    const id = await w.publish(
      {
        version: 1,
        conversationId: IDS.general,
        triggers: [{ kind: 'manual' }],
        steps: [{ id: 'tell', kind: 'post_message', text: 'Hello' }],
      } as AutomationDefinitionInput,
      { name: 'Hall light on, tell me' },
    );
    const definition = AutomationDefinition.parse({
      version: 1,
      conversationId: IDS.general,
      triggers: [
        { kind: 'manual' },
        {
          kind: 'house',
          deviceName: 'Hall',
          trigger: { kind: 'state', deviceId: HALL.device, capabilityId: HALL.cap, to: 'on' },
        },
      ],
      steps: [{ id: 'tell', kind: 'post_message', text: 'The hall light is on.' }],
    });
    await w.services.db.insert(automationVersions).values({
      automationId: id,
      n: 2,
      definition,
      definitionHash: definitionHash(definition),
      publishedById: IDS.mara,
      publishedAt: w.now(),
    });
    await w.services.db.update(automations).set({ currentVersion: 2 }).where(eq(automations.id, id));
    await refused(id);
  });

  it('tells a whole-integration move that automations run, brought-over ones too, and not without them', async () => {
    // The service runs brought-over Home Assistant automations itself, so moves may go ahead.
    await svc.sweep();
    expect(houseMoveGatesFor(w.services).houseAutomationsReady).toBe(true);
    setHouseHaAutomationRuntime(w.services, null);
    try {
      await svc.sweep();
      expect(houseMoveGatesFor(w.services).houseAutomationsReady).toBe(false);
    } finally {
      setHouseHaAutomationRuntime(w.services, { changed: () => undefined });
    }
    await svc.sweep();
    expect(houseMoveGatesFor(w.services).houseAutomationsReady).toBe(true);
  });

  it('sends a new version as a newer revision', async () => {
    const id = await w.publish(def(program(HALL.device, HALL.cap)), { name: 'Hall again' });
    await svc.idle();
    expect(house.automations.get(id)?.revision).toBe(1);
    const next = def({
      ...program(HALL.device, HALL.cap),
      steps: [
        { kind: 'capability', deviceId: HALL.device, capabilityId: HALL.cap, command: { kind: 'turn_off' } },
      ],
    });
    await w.ok(IDS.mara, saveAutomationDraft, { automationId: id, definition: next as never });
    await w.ok(IDS.mara, publishAutomationDraft, {
      automationId: id,
      enable: true,
      definitionHash: await w.draftHash(id),
    });
    await svc.idle();
    expect(await own(id)).toMatchObject({ revision: 2, state: 'running_in_house', houseAckRevision: 2 });
    expect(house.automations.get(id)?.revision).toBe(2);
  });

  it('shows Turning off… while the house service is away and tells the owner after two minutes', async () => {
    const id = await w.publish(def(program(HALL.device, HALL.cap)), { name: 'Hall nightlight' });
    await svc.idle();
    house.connected = false;
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: id, enabled: false });
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: 'house', state: 'turning_off', revision: 2 });
    const view = await toAutomation(w.services.db, await loadAutomationRow(w.services.db, w.burrowId, id));
    expect(view.house?.state).toBe('turning_off');

    // Not yet: one minute.
    w.advance(60_000);
    await svc.sweep();
    expect((await own(id))?.turningOffNotifiedAt).toBeNull();
    w.advance(61_000);
    await svc.sweep();
    expect((await own(id))?.turningOffNotifiedAt).not.toBeNull();
    const [auto] = await w.services.db.select().from(automations).where(eq(automations.id, id));
    const said = await w.services.db
      .select()
      .from(messages)
      .where(and(eq(messages.authorId, must(auto).principalId), eq(messages.conversationId, IDS.general)));
    expect(said.some((m) => m.text.includes('Hall nightlight'))).toBe(true);
    // Said once.
    w.advance(120_000);
    await svc.sweep();
    expect(
      (
        await w.services.db
          .select()
          .from(messages)
          .where(and(eq(messages.authorId, must(auto).principalId), eq(messages.conversationId, IDS.general)))
      ).length,
    ).toBe(said.length);

    // The house service is back: it drops it and says it stopped, so it is off.
    house.connected = true;
    await svc.syncHouseService();
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: null, state: 'off' });
    expect(house.automations.has(id)).toBe(false);
  });

  it('moves between engines only after the old one stopped', async () => {
    const id = await w.publish(def(program(HALL.device, HALL.cap)), { name: 'Hall movable' });
    await svc.idle();
    expect((await own(id))?.owner).toBe('house');

    // The hall light now comes through the bridge: it must run in Whombat. A run is still going in the house.
    await w.services.db
      .update(houseDevices)
      .set({ engine: 'homeassistant', sourceId: HA_SRC })
      .where(eq(houseDevices.id, HALL.device));
    await w.services.db
      .update(houseCapabilities)
      .set({ sourceId: HA_SRC })
      .where(eq(houseCapabilities.id, HALL.cap));
    house.busy.add(id);
    await svc.sweep();
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: 'house', state: 'moving_to_server' });
    expect(svc.serverEngineOf(w.burrowId)?.activeRunIds()).toEqual([]);

    // Its run ended: the house service says so, and the server takes it.
    house.busy.delete(id);
    await svc.settle(w.burrowId);
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: 'server', state: 'running_in_server' });

    // And back: the server drops its copy first, then the house takes the newer revision.
    await w.services.db
      .update(houseDevices)
      .set({ engine: 'native', sourceId: NATIVE_SRC })
      .where(eq(houseDevices.id, HALL.device));
    await w.services.db
      .update(houseCapabilities)
      .set({ sourceId: NATIVE_SRC })
      .where(eq(houseCapabilities.id, HALL.cap));
    await svc.sweep();
    await svc.idle();
    const back = await own(id);
    expect(back).toMatchObject({ owner: 'house', state: 'running_in_house' });
    expect(house.automations.get(id)?.revision).toBe(back?.revision);
  });

  it('records what the house service did while Whombat was away and posts its notices marked with their time', async () => {
    const id = await w.publish(def(program(HALL.device, HALL.cap)), { name: 'Hall while away' });
    await svc.idle();
    const at = w.now().getTime();
    const awayRun = {
      runId: 'hrun_away_1',
      automationId: id as never,
      sequenceId: null,
      revision: 1,
      triggerKind: 'sun',
      status: 'succeeded' as const,
      stopReason: null,
      refusalCode: null,
      startedAt: at - 60_000,
      finishedAt: at - 59_000,
      steps: [
        {
          stepIndex: 0,
          actionKind: 'capability',
          outcome: 'succeeded' as const,
          refusalCode: null,
          at: at - 59_500,
        },
      ],
    };
    house.syncAnswer = {
      unsyncedRuns: [
        awayRun,
        {
          runId: 'run_still_going',
          automationId: id as never,
          sequenceId: null,
          revision: 1,
          triggerKind: 'sun',
          status: 'running',
          stopReason: null,
          refusalCode: null,
          startedAt: at - 1_000,
          finishedAt: null,
          steps: [],
        },
      ],
      pendingNotices: [
        {
          ownerKey: 'n1',
          automationId: id as never,
          sequenceId: null,
          runId: 'hrun_away_1',
          occurredAt: at - 59_000,
          message: 'The hall light is on.',
          severity: 'info',
          delayed: true,
        },
        {
          ownerKey: 'n0',
          automationId: id as never,
          sequenceId: null,
          runId: 'hrun_away_0',
          occurredAt: at - 600_000,
          message: 'An older notice.',
          severity: 'info',
          delayed: true,
        },
      ],
    };
    await svc.syncHouseService();
    await svc.idle();
    house.syncAnswer = {};

    const runs = await w.services.db.select().from(automationRuns).where(eq(automationRuns.automationId, id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'succeeded', triggerKey: 'house:hrun_away_1' });
    expect(runs[0]?.trigger.kind).toBe('house');
    const steps = await w.services.db
      .select()
      .from(automationRunSteps)
      .where(eq(automationRunSteps.runId, must(runs[0]).id));
    expect(steps.map((s) => s.kind)).toEqual(['house']);
    expect(house.of('automations.ackRuns').at(-1)?.params).toEqual({ runIds: ['hrun_away_1'], page: true });
    // Only the latest notice of the automation, marked as from while Whombat was away.
    const [auto] = await w.services.db.select().from(automations).where(eq(automations.id, id));
    const said = await w.services.db
      .select()
      .from(messages)
      .where(eq(messages.authorId, must(auto).principalId));
    expect(said.map((m) => m.text).filter((t) => t.includes('hall light'))).toHaveLength(1);
    expect(said.some((m) => m.text.includes('older notice'))).toBe(false);
    expect(house.of('automations.ackNotices').at(-1)?.params).toEqual({ ownerKeys: ['n1', 'n0'] });

    // The same run told again (a push after the sync) is recorded once.
    await svc.handlePush({ kind: 'push', event: 'automation_run', run: awayRun } as never);
    expect(
      await w.services.db.select().from(automationRuns).where(eq(automationRuns.automationId, id)),
    ).toHaveLength(1);
  });

  it('keeps helper values newest-wins in both directions', async () => {
    const helper = { kind: 'mode' as const, id: 'hhp_guests', name: 'Guests' };
    await w.ok(IDS.mara, houseAutomationHelperSet, { action: 'upsert', definition: helper } as never);
    await w.ok(IDS.mara, houseAutomationHelperSet, {
      action: 'operate',
      helperId: 'hhp_guests',
      operation: { op: 'mode_on' },
    } as never);
    await svc.idle();
    const sent = house.of('automations.helper').at(-1)?.params as { helperId: string; changedAt: number };
    expect(sent.helperId).toBe('hhp_guests');

    const [row] = await w.services.db.select().from(houseHelpers).where(eq(houseHelpers.id, 'hhp_guests'));
    // An older value from the house loses; a newer one wins.
    const older = { ...must(row).state, changedAt: must(row).changedAtMs - 1 };
    await svc.handlePush({
      kind: 'push',
      event: 'automation_helper',
      helperId: 'hhp_guests',
      state: older,
      changedAt: older.changedAt,
    } as never);
    expect(
      (await w.services.db.select().from(houseHelpers).where(eq(houseHelpers.id, 'hhp_guests')))[0]
        ?.changedAtMs,
    ).toBe(row?.changedAtMs);
    const newer = { kind: 'mode' as const, on: false, changedAt: must(row).changedAtMs + 5_000 };
    await svc.handlePush({
      kind: 'push',
      event: 'automation_helper',
      helperId: 'hhp_guests',
      state: newer,
      changedAt: newer.changedAt,
    } as never);
    const [after] = await w.services.db.select().from(houseHelpers).where(eq(houseHelpers.id, 'hhp_guests'));
    expect(after?.changedAtMs).toBe(newer.changedAt);
    expect(after?.state).toMatchObject({ kind: 'mode', on: false });
  });

  it('refuses a server step that reaches for a house device, right before it runs', async () => {
    const id = await w.publish(def(program(PORCH.device, PORCH.cap)), { name: 'Porch with a message' });
    const [auto] = await w.services.db.select().from(automations).where(eq(automations.id, id));
    const refused = await w.ok(must(auto).principalId, houseAutomationForeignStep, {
      automationId: id,
      runId: 'srun_1',
      stepIndex: 0,
      stepKind: 'post_message',
      payload: { text: 'Open the gate', deviceId: 'hdv_gate' },
    });
    expect(refused).toMatchObject({ outcome: 'refused', code: 'foreign_house_action_refused' });
    const odd = await w.ok(must(auto).principalId, houseAutomationForeignStep, {
      automationId: id,
      runId: 'srun_1',
      stepIndex: 1,
      stepKind: 'unlock_door',
      payload: {},
    });
    expect(odd.outcome).toBe('refused');
    const posted = await w.ok(must(auto).principalId, houseAutomationForeignStep, {
      automationId: id,
      runId: 'srun_1',
      stepIndex: 2,
      stepKind: 'post_message',
      payload: { text: 'The porch light is on.' },
    });
    expect(posted.outcome).toBe('done');
    expect(bridge.acts).toHaveLength(0);
  });

  it('switches an overdue siren off first when the server engine starts again', async () => {
    const at = w.now().getTime();
    await w.services.db.insert(houseAutomationDeadlines).values({
      id: 'hdl_siren_overdue',
      burrowId: w.burrowId,
      houseId: HOUSE,
      deadline: {
        id: 'hdl_siren_overdue' as never,
        kind: 'siren',
        deviceId: SIREN.device,
        capabilityId: SIREN.cap,
        automationId: null,
        runId: null,
        startedAt: at - 600_000,
        deadlineAt: at - 300_000,
        shutoffCommand: { kind: 'turn_off' },
      },
      deadlineAt: new Date(at - 300_000),
      updatedAt: w.now(),
    });
    svc.close();
    useFakes();
    svc = startService();
    await svc.settle(w.burrowId);
    await svc.idle();
    const first = bridge.acts[0];
    expect(first).toMatchObject({ externalId: 'siren.garden', action: { kind: 'turn_off' } });
    expect(
      await w.services.db
        .select()
        .from(houseAutomationDeadlines)
        .where(eq(houseAutomationDeadlines.id, 'hdl_siren_overdue')),
    ).toHaveLength(0);
  });

  it('lets only the right signer do each part', async () => {
    const id = await w.publish(def(program(HALL.device, HALL.cap)), { name: 'Hall guarded' });
    await svc.idle();
    // The owner can't fake what an engine said; only the smart home signer can.
    await expect(
      w.commit(IDS.mara, houseAutomationOwnership, { automationId: id, event: { kind: 'server_stopped' } }),
    ).rejects.toThrow();
    const smartHome = await smartHomePrincipal.ensure(w.services, w.burrowId);
    await expect(
      w.commit(smartHome, houseAutomationOwnership, { automationId: id, event: { kind: 'server_stopped' } }),
    ).resolves.toMatchObject({ status: 'ok' });
    // A run is recorded only by the automation itself.
    const run = {
      runId: 'hrun_fake',
      automationId: id,
      sequenceId: null,
      revision: 1,
      triggerKind: 'sun',
      status: 'succeeded',
      startedAt: 1,
      finishedAt: 2,
      steps: [],
    };
    await expect(
      w.commit(IDS.mara, houseAutomationRecordRun, { run, runner: 'house' } as never),
    ).rejects.toThrow();
    // Helpers and watch switches are the owner's: not the assistant's.
    await expect(
      w.commit(IDS.dusty, houseAutomationHelperSet, { action: 'remove', helperId: 'hhp_guests' } as never),
    ).rejects.toThrow();
    await expect(
      w.commit(IDS.dusty, houseAutomationSetWatch, { checkId: 'house.automation_failed', on: true }),
    ).rejects.toThrow();
  });

  it('watches only a valve or siren left on from the start, and the owner turns the others on', async () => {
    const before = await readHouseAutomationWatchChecks(w.services.db, w.burrowId, 'en-GB');
    expect(Object.fromEntries(before.map((c) => [c.id, c.on]))).toEqual({
      'house.automation_failed': false,
      'house.automation_refused': false,
      'house.automation_deadline_failed': true,
    });
    await w.ok(IDS.mara, houseAutomationSetWatch, { checkId: 'house.automation_failed', on: true });
    await w.ok(IDS.mara, houseAutomationSetWatch, { checkId: 'house.automation_deadline_failed', on: false });
    const after = await readHouseAutomationWatchChecks(w.services.db, w.burrowId, 'en-GB');
    expect(Object.fromEntries(after.map((c) => [c.id, c.on]))).toEqual({
      'house.automation_failed': true,
      'house.automation_refused': false,
      'house.automation_deadline_failed': false,
    });
    const logged = await w.services.db
      .select()
      .from(events)
      .where(eq(events.type, 'house.automation.watch_on'));
    expect(logged.length).toBeGreaterThan(0);
  });

  it('lets Dusty read the house and draft a house automation with its real ids', async () => {
    const dispatchId = await w.turn(IDS.dusty, IDS.dmDusty);
    const auth: AgentAuth = { dispatchId, agentId: IDS.dusty, burrowId: w.burrowId };
    const read = (await callTool(w.services, auth, 'automation_read', {})).structuredContent as {
      house?: AgentHouseContext;
      guide: string;
    };
    const hall = read.house?.devices.find((d) => d.deviceId === HALL.device);
    expect(hall).toMatchObject({
      engine: 'native',
      roomName: 'Hall',
      capabilities: [expect.objectContaining({ capabilityId: HALL.cap, kind: 'light' })],
    });
    expect(read.house?.people.map((p) => p.principalId)).toContain(IDS.mara);
    expect(read.guide).toContain('definition.house');

    const drafted = await callTool(w.services, auth, 'draft_automation', {
      name: 'Hall light at sunset',
      definition: { ...def(program(HALL.device, HALL.cap)), conversationId: IDS.dmDusty },
    });
    expect(drafted.structuredContent).toMatchObject({ problems: [], planId: expect.stringMatching(/^apl_/) });
    // A siren outside an alarm comes back as a problem, without a card.
    const siren = await callTool(w.services, auth, 'draft_automation', {
      name: 'Siren at sunset',
      definition: { ...def(program(SIREN.device, SIREN.cap)), conversationId: IDS.dmDusty },
    });
    expect(siren.structuredContent).toMatchObject({
      planId: null,
      problems: [expect.stringContaining('siren')],
    });
  });

  it('runs Whombat scenes on both the server and house-service paths and resyncs when a scene changes', async () => {
    // 1. Bridge scene -> runs on the server engine, updates when edited, and respects run-time safety rules.
    const porchScene = await w.ok(IDS.mara, houseSceneSet, {
      name: 'Porch evening',
      roomId: 'hrm_hall',
      actions: [
        {
          deviceId: PORCH.device,
          capabilityId: PORCH.cap,
          action: { kind: 'turn_on', brightness: 55 },
        },
      ],
    });
    await svc.idle();

    const serverSceneAuto = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
        conditions: [],
        steps: [
          { kind: 'scene', sceneId: porchScene.sceneId as never, onError: 'stop', skipUnavailable: false },
        ],
        mode: 'ignore',
        maxRunsPerHour: 60,
      }),
      { name: 'Porch evening scene' },
    );
    await svc.idle();
    expect(await own(serverSceneAuto)).toMatchObject({ owner: 'server', state: 'running_in_server' });

    bridge.acts = [];
    expect(await svc.runNow(w.burrowId, serverSceneAuto)).toBe(true);
    await svc.idle();
    expect(bridge.acts.at(-1)).toMatchObject({
      externalId: 'light.porch',
      action: { kind: 'turn_on', brightness: 55 },
    });

    // Editing the scene immediately resyncs the server engine AND pushes a sync to the house service.
    const syncsBeforeEdit = house.of('automations.sync').length;
    await w.ok(IDS.mara, houseSceneSet, {
      sceneId: porchScene.sceneId,
      name: 'Porch evening',
      roomId: 'hrm_hall',
      actions: [
        {
          deviceId: PORCH.device,
          capabilityId: PORCH.cap,
          action: { kind: 'turn_on', brightness: 90 },
        },
      ],
    });
    await svc.idle();
    expect(house.of('automations.sync').length).toBeGreaterThan(syncsBeforeEdit);

    bridge.acts = [];
    expect(await svc.runNow(w.burrowId, serverSceneAuto)).toBe(true);
    await svc.idle();
    expect(bridge.acts.at(-1)).toMatchObject({
      externalId: 'light.porch',
      action: { kind: 'turn_on', brightness: 90 },
    });

    // Making the device read-only stops the scene action at run time.
    await w.services.db
      .update(houseCapabilities)
      .set({ readOnly: true })
      .where(eq(houseCapabilities.id, PORCH.cap));
    await svc.settle(w.burrowId);
    await svc.idle();
    bridge.acts = [];
    expect(await svc.runNow(w.burrowId, serverSceneAuto)).toBe(true);
    await svc.idle();
    expect(bridge.acts).toHaveLength(0);
    await w.services.db
      .update(houseCapabilities)
      .set({ readOnly: false })
      .where(eq(houseCapabilities.id, PORCH.cap));
    await svc.settle(w.burrowId);
    await svc.idle();

    // 2. Native scene -> placed on the house service and synced there on create, edit, and remove.
    const nativeScene = await w.ok(IDS.mara, houseSceneSet, {
      name: 'Hall warm',
      roomId: 'hrm_hall',
      actions: [
        {
          deviceId: HALL.device,
          capabilityId: HALL.cap,
          action: { kind: 'turn_on', brightness: 40 },
        },
      ],
    });
    await svc.idle();
    const syncedAfterCreate = house.of('automations.sync').at(-1)?.params.scenes as
      | { id: string; actions: { command: { brightness?: number } }[] }[]
      | undefined;
    expect(syncedAfterCreate).toContainEqual(
      expect.objectContaining({
        id: nativeScene.sceneId,
        actions: [expect.objectContaining({ command: { kind: 'turn_on', brightness: 40 } })],
      }),
    );

    const houseSceneAuto = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
        conditions: [],
        steps: [
          { kind: 'scene', sceneId: nativeScene.sceneId as never, onError: 'stop', skipUnavailable: false },
        ],
        mode: 'ignore',
        maxRunsPerHour: 60,
      }),
      { name: 'Hall warm scene' },
    );
    await svc.idle();
    expect(await own(houseSceneAuto)).toMatchObject({ owner: 'house', state: 'running_in_house' });

    // Edit native scene -> resyncs updated definition to house service.
    await w.ok(IDS.mara, houseSceneSet, {
      sceneId: nativeScene.sceneId,
      name: 'Hall warm',
      roomId: 'hrm_hall',
      actions: [
        {
          deviceId: HALL.device,
          capabilityId: HALL.cap,
          action: { kind: 'turn_on', brightness: 75 },
        },
      ],
    });
    await svc.idle();
    const syncedAfterEdit = house.of('automations.sync').at(-1)?.params.scenes as
      | { id: string; actions: { command: { brightness?: number } }[] }[]
      | undefined;
    expect(syncedAfterEdit).toContainEqual(
      expect.objectContaining({
        id: nativeScene.sceneId,
        actions: [expect.objectContaining({ command: { kind: 'turn_on', brightness: 75 } })],
      }),
    );

    // Removing a scene while an automation still uses it (even disabled) is refused with `in_use`, naming it.
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: houseSceneAuto, enabled: false });
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: serverSceneAuto, enabled: false });
    const refusedNative = await w
      .ok(IDS.mara, houseSceneRemove, { sceneId: nativeScene.sceneId })
      .catch((err) => err);
    expect(refusedNative).toMatchObject({
      code: 'conflict',
      extra: {
        details: expect.objectContaining({
          code: 'in_use',
          usedBy: houseSceneAuto,
          name: 'Hall warm scene',
          names: ['Hall warm scene'],
        }),
      },
    });
    const refusedPorch = await w
      .ok(IDS.mara, houseSceneRemove, { sceneId: porchScene.sceneId })
      .catch((err) => err);
    expect(refusedPorch).toMatchObject({
      code: 'conflict',
      extra: {
        details: expect.objectContaining({
          code: 'in_use',
          usedBy: serverSceneAuto,
          name: 'Porch evening scene',
          names: ['Porch evening scene'],
        }),
      },
    });

    // Once the automations using the scenes are deleted, removing the scenes succeeds and removes them from sync.
    await w.ok(IDS.mara, deleteAutomation, { automationId: houseSceneAuto });
    await w.ok(IDS.mara, deleteAutomation, { automationId: serverSceneAuto });
    await w.ok(IDS.mara, houseSceneRemove, { sceneId: nativeScene.sceneId });
    await w.ok(IDS.mara, houseSceneRemove, { sceneId: porchScene.sceneId });
    await svc.idle();
    const syncedAfterRemove = house.of('automations.sync').at(-1)?.params.scenes as
      | { id: string }[]
      | undefined;
    expect(syncedAfterRemove?.some((s) => s.id === nativeScene.sceneId)).toBe(false);
  });

  it('routes member house.presence.set and 12-hour staleness to automations and the house service', async () => {
    const tijnId = 'prn_tijn_presence';
    const tijnKeys = w.services.custody.newPrincipalKeys(tijnId, { seed: 'tijn-presence-test' });
    await w.services.db.insert(principals).values({
      id: tijnId,
      burrowId: w.burrowId,
      kind: 'person',
      name: 'Tijn',
      handle: 'tijn',
      publicKey: tijnKeys.publicKey,
      fingerprint: tijnKeys.fingerprint,
      secretKeyEnc: tijnKeys.secretKeyEnc,
      shortName: 'Tijn',
      initials: 'TJ',
      tone: 'teal',
      memberAccess: 'talk',
      memberRole: 'member',
      createdAt: w.now(),
    });
    await w.services.db.insert(housePermissions).values({
      houseId: HOUSE,
      principalId: tijnId,
      permissions: { see: true, use: true, doors: false, cameras: false, alerts: false, technical: false },
      defaultForYou: [],
      updatedAt: w.now(),
    });

    const awayPorch = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away' }],
        conditions: [],
        steps: [
          {
            kind: 'capability',
            deviceId: PORCH.device,
            capabilityId: PORCH.cap,
            command: { kind: 'turn_off' },
            onError: 'stop',
            skipUnavailable: false,
          },
        ],
        mode: 'ignore',
        maxRunsPerHour: 60,
      }),
      { name: 'Porch off when everyone leaves' },
    );
    const awayHall = await w.publish(
      def({
        revision: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away' }],
        conditions: [],
        steps: [
          {
            kind: 'capability',
            deviceId: HALL.device,
            capabilityId: HALL.cap,
            command: { kind: 'turn_off' },
            onError: 'stop',
            skipUnavailable: false,
          },
        ],
        mode: 'ignore',
        maxRunsPerHour: 60,
      }),
      { name: 'Hall off when everyone leaves' },
    );
    await svc.idle();
    expect(await own(awayPorch)).toMatchObject({ owner: 'server', state: 'running_in_server' });
    expect(await own(awayHall)).toMatchObject({ owner: 'house', state: 'running_in_house' });

    const autoPresence = async () =>
      (
        await w.services.db.select().from(houseAutomationState).where(eq(houseAutomationState.houseId, HOUSE))
      )[0]?.presence ?? {};

    try {
      // Owner sets a manual Home/Away entry for Tijn while Tijn has never shared -> Tijn sending `sharing: false`
      // or `backgroundAllowed: false` must preserve the owner's manual entry.
      await w.ok(IDS.mara, houseAutomationPresenceSet, { personId: tijnId, state: 'home' });
      await svc.idle();
      expect(await autoPresence()).toMatchObject({ [tijnId]: 'home' });
      await w.ok(tijnId, housePresenceSet, { sharing: false });
      await w.ok(tijnId, housePresenceSet, { backgroundAllowed: false });
      await svc.idle();
      expect(await autoPresence()).toMatchObject({ [tijnId]: 'home' });

      // Both Mara and member Tijn turn on presence sharing and report Home.
      const t0 = w.now().toISOString();
      await w.ok(IDS.mara, housePresenceSet, { sharing: true, state: 'home', seenAt: t0 });
      await w.ok(tijnId, housePresenceSet, {
        sharing: true,
        backgroundAllowed: true,
        state: 'home',
        seenAt: t0,
      });
      await svc.idle();
      expect(await autoPresence()).toMatchObject({ [IDS.mara]: 'home', [tijnId]: 'home' });

      // Mara leaves while Tijn is still Home -> everyone_away must NOT fire yet.
      bridge.acts = [];
      w.advance(60_000);
      await w.ok(IDS.mara, housePresenceSet, { state: 'away', seenAt: w.now().toISOString() });
      await svc.idle();
      expect(bridge.acts).toHaveLength(0);

      // Member Tijn reports Away -> everyone_away FIRES on the server engine AND reaches the house service.
      w.advance(60_000);
      await w.ok(tijnId, housePresenceSet, { state: 'away', seenAt: w.now().toISOString() });
      await svc.idle();
      expect(bridge.acts).toContainEqual(
        expect.objectContaining({ externalId: 'light.porch', action: { kind: 'turn_off' } }),
      );
      expect(house.of('automations.presence').at(-1)?.params).toMatchObject({
        personId: tijnId,
        state: 'away',
        version: w.now().getTime(),
      });

      // Both return Home; after 12 hours Tijn goes stale (`unknown`) via checkHousePresenceTransitions.
      w.advance(60_000);
      const returnIso = w.now().toISOString();
      await w.ok(IDS.mara, housePresenceSet, { state: 'home', seenAt: returnIso });
      await w.ok(tijnId, housePresenceSet, { state: 'home', seenAt: returnIso });
      await svc.idle();

      w.advance(HOUSE_PRESENCE_STALE_MS + 1_000);
      // Mara reports a fresh heartbeat so only Tijn goes stale.
      await w.ok(IDS.mara, housePresenceSet, { state: 'home', seenAt: w.now().toISOString() });
      await checkHousePresenceTransitions(w.services);
      await svc.idle();
      expect(await autoPresence()).toMatchObject({ [IDS.mara]: 'home', [tijnId]: 'unknown' });
      expect(house.of('automations.presence').at(-1)?.params).toMatchObject({
        personId: tijnId,
        state: 'unknown',
      });

      // Because Tijn is `unknown`, Mara leaving does NOT falsely trigger `everyone_away`.
      bridge.acts = [];
      w.advance(60_000);
      await w.ok(IDS.mara, housePresenceSet, { state: 'away', seenAt: w.now().toISOString() });
      await svc.idle();
      expect(bridge.acts).toHaveLength(0);

      // Once Tijn turns sharing off, they are removed from automation presence and no longer block `everyone_away`.
      w.advance(60_000);
      await w.ok(tijnId, housePresenceSet, { sharing: false });
      await svc.idle();
      expect(await autoPresence()).toEqual({ [IDS.mara]: 'away' });
      expect(house.of('automations.presence').at(-1)?.params).toMatchObject({
        all: { [IDS.mara]: 'away' },
      });

      w.advance(60_000);
      await w.ok(IDS.mara, housePresenceSet, { state: 'home', seenAt: w.now().toISOString() });
      await svc.idle();
      bridge.acts = [];
      w.advance(60_000);
      await w.ok(IDS.mara, housePresenceSet, { state: 'away', seenAt: w.now().toISOString() });
      await svc.idle();
      expect(bridge.acts).toContainEqual(
        expect.objectContaining({ externalId: 'light.porch', action: { kind: 'turn_off' } }),
      );
    } finally {
      await w.ok(IDS.mara, setAutomationEnabled, { automationId: awayPorch, enabled: false });
      await w.ok(IDS.mara, setAutomationEnabled, { automationId: awayHall, enabled: false });
      await w.ok(IDS.mara, housePresenceSet, { sharing: false });
      await w.services.db.delete(housePresence).where(eq(housePresence.houseId, HOUSE));
      await w.services.db.delete(housePermissions).where(eq(housePermissions.principalId, tijnId));
      await w.services.db.delete(principals).where(eq(principals.id, tijnId));
      await svc.idle();
    }
  });

  it('shows why a native light is on from Whombat actions and automation runs, and names native sources in Dusty errors', async () => {
    const hallExt = encodeNativeCapabilityId('hall', 'light');
    const loadHallCause = async () => {
      const snap = await loadHouseSnapshot(w.services, w.burrowId, {
        resolveCausesForRoomId: 'hrm_hall',
        includeAlerts: false,
      });
      const dev = snap?.devices.find((d) => d.id === HALL.device);
      return dev?.capabilities.find((c) => c.id === HALL.cap)?.state.cause;
    };

    try {
      // 1. Native light turned on by Mara through Whombat -> cause credits Mara with the action id.
      w.advance(60_000);
      const actRes = await w.ok(IDS.mara, houseAct, {
        deviceId: HALL.device,
        capabilityId: HALL.cap,
        action: { kind: 'turn_on', brightness: 75 },
      });
      expect(actRes.outcome).toBe('done');
      w.advance(1_000);
      const changedAtPerson = w.now().toISOString();
      house.states.set(hallExt, {
        available: true,
        stale: false,
        on: true,
        brightness: 75,
        lastChanged: changedAtPerson,
      });
      expect(await loadHallCause()).toMatchObject({
        kind: 'whombat',
        byName: 'Mara',
        actionId: actRes.actionId,
        since: changedAtPerson,
      });

      // 2. Native light turned on by a house automation running a Whombat scene -> cause credits the automation.
      w.advance(120_000);
      const hallScene = await w.ok(IDS.mara, houseSceneSet, {
        name: 'Hall bright',
        roomId: 'hrm_hall',
        actions: [
          { deviceId: HALL.device, capabilityId: HALL.cap, action: { kind: 'turn_on', brightness: 90 } },
        ],
      });
      const autoId = await w.publish(
        def({
          revision: 1,
          triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
          conditions: [],
          steps: [
            { kind: 'scene', sceneId: hallScene.sceneId as never, onError: 'stop', skipUnavailable: false },
          ],
          mode: 'ignore',
          maxRunsPerHour: 60,
        }),
        { name: 'Hall bright at sunset' },
      );
      await svc.idle();

      const runAt = w.now().getTime();
      await svc.handlePush({
        kind: 'push',
        v: 2,
        event: 'automation_run',
        run: {
          runId: 'hrun_native_why_1',
          automationId: autoId as never,
          sequenceId: null,
          revision: 1,
          triggerKind: 'sun',
          status: 'succeeded',
          stopReason: null,
          refusalCode: null,
          startedAt: runAt - 500,
          finishedAt: runAt,
          steps: [
            {
              stepIndex: 0,
              actionKind: 'scene',
              outcome: 'succeeded',
              refusalCode: null,
              at: runAt - 200,
            },
          ],
        },
      });
      await svc.idle();
      w.advance(1_000);
      const changedAtAuto = w.now().toISOString();
      house.states.set(hallExt, {
        available: true,
        stale: false,
        on: true,
        brightness: 90,
        lastChanged: changedAtAuto,
      });
      expect(await loadHallCause()).toEqual({
        kind: 'automation',
        since: changedAtAuto,
        olderThanDay: false,
        byName: null,
        automationName: 'Hall bright at sunset',
        actionId: null,
      });

      // 3. Native light turned on outside Whombat (no action or run nearby) -> time only (`unknown`).
      w.advance(10 * 60_000);
      const changedAtWall = w.now().toISOString();
      house.states.set(hallExt, {
        available: true,
        stale: false,
        on: true,
        brightness: 100,
        lastChanged: changedAtWall,
      });
      expect(await loadHallCause()).toEqual({
        kind: 'unknown',
        since: changedAtWall,
        olderThanDay: false,
        byName: null,
        automationName: null,
        actionId: null,
      });

      // 3b. Branched automation (`if` hall else kitchen): step target attribution credits ONLY the light that
      // actually ran, and legacy runs recorded without step targets get NO credit for steps inside `if`/`else`.
      const KITCHEN = { device: 'hdv_kitchen', cap: 'hcp_kitchen' };
      const kitchenExt = encodeNativeCapabilityId('kitchen', 'light');
      const loadKitchenCause = async () => {
        const snap = await loadHouseSnapshot(w.services, w.burrowId, {
          resolveCausesForRoomId: 'hrm_hall',
          includeAlerts: false,
        });
        const dev = snap?.devices.find((d) => d.id === KITCHEN.device);
        return dev?.capabilities.find((c) => c.id === KITCHEN.cap)?.state.cause;
      };
      const kitchenCreatedAt = w.now();
      await w.services.db.insert(houseDevices).values({
        id: KITCHEN.device,
        houseId: HOUSE,
        sourceId: NATIVE_SRC,
        engine: 'native',
        placement: 'room',
        roomId: 'hrm_hall',
        name: 'Kitchen light',
        deviceClass: 'everyday',
        externalId: 'hdv_kitchen-ext',
        createdAt: kitchenCreatedAt,
        updatedAt: kitchenCreatedAt,
      });
      await w.services.db.insert(houseCapabilities).values({
        id: KITCHEN.cap,
        houseId: HOUSE,
        deviceId: KITCHEN.device,
        sourceId: NATIVE_SRC,
        kind: 'light',
        name: 'Kitchen light',
        externalId: kitchenExt,
        meta: BARE_META,
        createdAt: kitchenCreatedAt,
        updatedAt: kitchenCreatedAt,
      });

      const branchAutoId = await w.publish(
        def({
          revision: 1,
          triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
          conditions: [],
          steps: [
            {
              kind: 'if',
              conditions: [
                {
                  kind: 'state',
                  deviceId: HALL.device as never,
                  capabilityId: HALL.cap as never,
                  is: 'off',
                },
              ],
              // biome-ignore lint/suspicious/noThenProperty: HouseAutomationIfStep schema property
              then: [
                {
                  kind: 'capability',
                  deviceId: HALL.device as never,
                  capabilityId: HALL.cap as never,
                  command: { kind: 'turn_on' },
                  onError: 'stop',
                  skipUnavailable: false,
                },
              ],
              else: [
                {
                  kind: 'capability',
                  deviceId: KITCHEN.device as never,
                  capabilityId: KITCHEN.cap as never,
                  command: { kind: 'turn_on' },
                  onError: 'stop',
                  skipUnavailable: false,
                },
              ],
            },
          ],
          mode: 'ignore',
          maxRunsPerHour: 60,
        }),
        { name: 'Hall or kitchen light' },
      );
      await svc.idle();

      try {
        // New run takes the hall branch and records `{ deviceId, capabilityId, commandKind }` in step output.
        w.advance(10 * 60_000);
        const branchRunAt = w.now().getTime();
        await svc.handlePush({
          kind: 'push',
          v: 2,
          event: 'automation_run',
          run: {
            runId: 'hrun_branch_hall_1',
            automationId: branchAutoId as never,
            sequenceId: null,
            revision: 1,
            triggerKind: 'sun',
            status: 'succeeded',
            stopReason: null,
            refusalCode: null,
            startedAt: branchRunAt - 300,
            finishedAt: branchRunAt,
            steps: [
              {
                stepIndex: 0,
                actionKind: 'capability',
                outcome: 'succeeded',
                refusalCode: null,
                deviceId: HALL.device,
                capabilityId: HALL.cap,
                commandKind: 'turn_on',
                at: branchRunAt - 100,
              },
            ],
          },
        });
        await svc.idle();

        const [persistedRun] = await w.services.db
          .select({ id: automationRuns.id })
          .from(automationRuns)
          .where(eq(automationRuns.automationId, branchAutoId));
        if (!persistedRun) throw new Error('expected persisted run');
        const persistedSteps = await w.services.db
          .select({ output: automationRunSteps.output })
          .from(automationRunSteps)
          .where(eq(automationRunSteps.runId, persistedRun.id));
        expect(persistedSteps[0]?.output).toMatchObject({
          deviceId: HALL.device,
          capabilityId: HALL.cap,
          commandKind: 'turn_on',
        });

        // Both Hall and Kitchen lights turn on at the same second -> Hall credits the automation, Kitchen is unknown.
        w.advance(1_000);
        const bothChangedAt = w.now().toISOString();
        house.states.set(hallExt, {
          available: true,
          stale: false,
          on: true,
          brightness: 100,
          lastChanged: bothChangedAt,
        });
        house.states.set(kitchenExt, {
          available: true,
          stale: false,
          on: true,
          brightness: 100,
          lastChanged: bothChangedAt,
        });
        expect(await loadHallCause()).toMatchObject({
          kind: 'automation',
          automationName: 'Hall or kitchen light',
          since: bothChangedAt,
        });
        expect(await loadKitchenCause()).toEqual({
          kind: 'unknown',
          since: bothChangedAt,
          olderThanDay: false,
          byName: null,
          automationName: null,
          actionId: null,
        });

        // Legacy run (no deviceId/capabilityId in step output) for the same `if`/`else` automation -> NEITHER gets credit.
        w.advance(10 * 60_000);
        const legacyRunAt = w.now().getTime();
        await svc.handlePush({
          kind: 'push',
          v: 2,
          event: 'automation_run',
          run: {
            runId: 'hrun_branch_legacy_1',
            automationId: branchAutoId as never,
            sequenceId: null,
            revision: 1,
            triggerKind: 'sun',
            status: 'succeeded',
            stopReason: null,
            refusalCode: null,
            startedAt: legacyRunAt - 300,
            finishedAt: legacyRunAt,
            steps: [
              {
                stepIndex: 0,
                actionKind: 'capability',
                outcome: 'succeeded',
                refusalCode: null,
                at: legacyRunAt - 100,
              },
            ],
          },
        });
        await svc.idle();
        w.advance(1_000);
        const legacyChangedAt = w.now().toISOString();
        house.states.set(hallExt, {
          available: true,
          stale: false,
          on: true,
          brightness: 100,
          lastChanged: legacyChangedAt,
        });
        house.states.set(kitchenExt, {
          available: true,
          stale: false,
          on: true,
          brightness: 100,
          lastChanged: legacyChangedAt,
        });
        expect(await loadHallCause()).toMatchObject({ kind: 'unknown', since: legacyChangedAt });
        expect(await loadKitchenCause()).toMatchObject({ kind: 'unknown', since: legacyChangedAt });
      } finally {
        await w.ok(IDS.mara, deleteAutomation, { automationId: branchAutoId });
        await w.services.db.delete(houseCapabilities).where(eq(houseCapabilities.id, KITCHEN.cap));
        await w.services.db.delete(houseDevices).where(eq(houseDevices.id, KITCHEN.device));
      }

      // 4. Dusty approval error on native source names the real source ("Lights"), not "Home Assistant".
      await w.services.db
        .insert(grants)
        .values({
          burrowId: w.burrowId,
          agentId: IDS.dusty,
          keyId: 'connections.write',
          tier: 'ask',
        })
        .onConflictDoUpdate({
          target: [grants.agentId, grants.keyId],
          set: { tier: 'ask' },
        });
      const askCard = await w.services.pipeline.commit(
        houseAssistantAct,
        {
          deviceId: HALL.device,
          capabilityId: HALL.cap,
          action: { kind: 'turn_on' },
          conversationId: IDS.dmDusty,
          expectedCallTarget: null,
          title: 'Turn on Hall light',
          whereLabel: 'House · Hall',
          whatHappens: ['Turn on Hall light through Lights.'],
          askerName: null,
          sourceName: 'Lights',
        },
        { burrowId: w.burrowId, actorId: IDS.dusty },
      );
      expect(askCard.status).toBe('pending_approval');
      if (askCard.status !== 'pending_approval') throw new Error('expected approval card');

      house.actResult = { outcome: 'failed', haContextId: null, errorCode: 'not_answering', detail: null };
      const approveRes = await w.services.pipeline.commit(
        decideApproval,
        { number: askCard.approvalNumber, decision: 'approve' },
        { burrowId: w.burrowId, actorId: IDS.mara },
      );
      expect(approveRes.status).toBe('ok');
      await vi.waitFor(async () => {
        const [row] = await w.services.db
          .select({ execution: approvals.execution })
          .from(approvals)
          .where(eq(approvals.id, askCard.approvalId));
        expect(row?.execution.state).toBe('failed');
        expect(row?.execution.error).toContain('Lights didn’t answer just now.');
        expect(row?.execution.error).not.toContain('Home Assistant');
      });
      const wokenResult = await grantedResultOf(w.services.db, w.services.custody, askCard.approvalId);
      expect(wokenResult?.outcome).toBe('failed');
      expect(wokenResult?.text).toContain('Lights didn’t answer just now.');
      expect(wokenResult?.text).not.toContain('Home Assistant');

      await w.ok(IDS.mara, deleteAutomation, { automationId: autoId });
      await w.ok(IDS.mara, houseSceneRemove, { sceneId: hallScene.sceneId });
    } finally {
      house.states.clear();
      house.actResult = { outcome: 'done', haContextId: null, errorCode: null, detail: null };
    }
  });

  it('preserves button event kinds on the server path for native and HA event.* presses and renders trigger_device', async () => {
    const nativeBtnAuto = await w.publish(
      def({
        revision: 1,
        triggers: [
          {
            kind: 'event',
            deviceId: NATIVE_BTN.device,
            capabilityId: NATIVE_BTN.cap,
            eventKind: 'double_press',
          },
          {
            kind: 'event',
            deviceId: HA_BTN.device,
            capabilityId: HA_BTN.cap,
            eventKind: 'double_press',
          },
        ],
        steps: [
          {
            kind: 'capability',
            deviceId: PORCH.device,
            capabilityId: PORCH.cap,
            command: { kind: 'turn_on' },
          },
          {
            kind: 'notify',
            severity: 'info',
            message: 'Pressed',
            parts: [
              { kind: 'trigger_device', field: 'name' },
              { kind: 'text', text: ' in ' },
              { kind: 'trigger_device', field: 'room' },
              { kind: 'text', text: ' double pressed' },
            ],
          },
        ],
      }),
      { name: 'Double press porch' },
    );
    await svc.idle();
    expect((await own(nativeBtnAuto))?.owner).toBe('server');

    const hs = houseServiceFor(w.services);
    const nowMs = w.now().getTime();
    const actsBefore = bridge.acts.length;

    const capturedHooks: {
      onStateChanged?: (sourceId: string) => void;
      onDeviceEvent?: (sourceId: string, extId: string, kind: string, atMs: number) => void;
    } = {};
    const origBind = hs.bindAutomations.bind(hs);
    hs.bindAutomations = (h) => {
      if (h) {
        capturedHooks.onStateChanged = h.onStateChanged;
        capturedHooks.onDeviceEvent = h.onDeviceEvent;
      }
      origBind(h);
    };
    // Start with an already-existing HA button press at engine start: it must be seeded, not replayed.
    bridge.states.set(HA_BTN.ext, {
      available: true,
      stale: false,
      lastChanged: new Date(nowMs - 5000).toISOString(),
      lastPressedAt: new Date(nowMs - 5000).toISOString(),
      lastEventKind: 'double_press',
    });
    svc.close();
    svc = startService();
    await svc.settle(w.burrowId);
    await svc.idle();
    expect(bridge.acts.length).toBe(actsBefore);

    // HA short_press does NOT fire double_press
    bridge.states.set(HA_BTN.ext, {
      available: true,
      stale: false,
      lastChanged: new Date(nowMs + 1000).toISOString(),
      lastPressedAt: new Date(nowMs + 1000).toISOString(),
      lastEventKind: 'short_press',
    });
    capturedHooks.onStateChanged?.(HA_SRC);
    await must(svc.serverEngineOf(w.burrowId)).flush();
    await svc.idle();
    expect(bridge.acts.length).toBe(actsBefore);

    // HA double_press DOES fire double_press and names "Hall dimmer in Hall"
    const doublePressTs = new Date(nowMs + 2000).toISOString();
    bridge.states.set(HA_BTN.ext, {
      available: true,
      stale: false,
      lastChanged: doublePressTs,
      lastPressedAt: doublePressTs,
      lastEventKind: 'double_press',
    });
    capturedHooks.onStateChanged?.(HA_SRC);
    await must(svc.serverEngineOf(w.burrowId)).flush();
    await svc.idle();
    expect(bridge.acts.length).toBe(actsBefore + 1);

    // HA entity goes unavailable (clearing lastPressedAt) and comes back with the SAME old timestamp -> must NOT fire again
    bridge.states.set(HA_BTN.ext, {
      available: false,
      stale: false,
      lastChanged: new Date(nowMs + 2500).toISOString(),
      lastPressedAt: null,
      lastEventKind: null,
    });
    capturedHooks.onStateChanged?.(HA_SRC);
    await must(svc.serverEngineOf(w.burrowId)).flush();
    await svc.idle();
    bridge.states.set(HA_BTN.ext, {
      available: true,
      stale: false,
      lastChanged: doublePressTs,
      lastPressedAt: doublePressTs,
      lastEventKind: 'double_press',
    });
    capturedHooks.onStateChanged?.(HA_SRC);
    await must(svc.serverEngineOf(w.burrowId)).flush();
    await svc.idle();
    expect(bridge.acts.length).toBe(actsBefore + 1);

    // Native short_press does NOT fire double_press
    capturedHooks.onDeviceEvent?.(NATIVE_SRC, NATIVE_BTN.ext, 'short_press', nowMs + 3000);
    await must(svc.serverEngineOf(w.burrowId)).flush();
    await svc.idle();
    expect(bridge.acts.length).toBe(actsBefore + 1);

    // Native double_press DOES fire double_press and posts "Wall switch in Hall double pressed"
    capturedHooks.onDeviceEvent?.(NATIVE_SRC, NATIVE_BTN.ext, 'double_press', nowMs + 4000);
    await must(svc.serverEngineOf(w.burrowId)).flush();
    await svc.idle();
    expect(bridge.acts.length).toBe(actsBefore + 2);

    const posted = await w.services.db.select({ text: messages.text }).from(messages);
    expect(posted.some((m) => m.text.includes('Hall dimmer in Hall double pressed'))).toBe(true);
    expect(posted.some((m) => m.text.includes('Wall switch in Hall double pressed'))).toBe(true);
  });
});
