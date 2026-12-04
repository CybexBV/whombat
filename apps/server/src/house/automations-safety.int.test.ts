/**
 * House automations staying safe on real Postgres: a valve's switch-off time handed to the house service with the
 * action and listed in a sync before it is saved, alerts said once and settled however the valve went off, a kept
 * switch-off time of a deleted automation after a restart, a question that stops waiting and closes when its run is
 * cancelled, the assistant asked the way an automation step asks it, a refused step in a mixed automation, runs from a
 * long outage paged, newer presence, a change during a sync, the release gate, a quiet sweep and sync, and an
 * automation switched off when its device stays off-limits and back on once it isn't.
 *
 * Needs Postgres: the commit pipeline keeps ownership, kept switch-off times, alerts, runs, approvals, dispatches and
 * messages in migration `0095_house_automations`'s tables and the shared ones. The house service is a stand-in that
 * answers like the real one, so no device is ever touched.
 */
import {
  type AutomationDefinitionInput,
  encodeNativeCapabilityId,
  type HouseCapabilityState,
  type HouseEngineTimers,
  type HouseServiceAutomationRunRecord,
  type HouseServiceAutomationsSyncResult,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { publishAutomationDraft, saveAutomationDraft, setAutomationEnabled } from '../automations/commands';
import {
  approvals,
  automationRunSteps,
  automationRuns,
  automations,
  automationVersions,
  events,
  houseAutomationAlerts,
  houseAutomationDeadlines,
  houseAutomations,
  houseCapabilities,
  houseDevices,
  houseGroups,
  houseRooms,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { agentBriefOf } from '../domain/agent-brief';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { IDS, useAutomationWorld } from '../test/automations';
import { houseAutomationOwnership, houseAutomationPresenceSet } from './automations-commands';
import { loadHouseAutomationCatalog } from './automations-lookup';
import { HouseAutomationsService } from './automations-service';
import type { EngineActionRequest } from './engine';
import { houseServiceFor } from './service';

const w = useAutomationWorld();

const HOUSE = 'hse_safety';
const NATIVE_SRC = 'hsr_native';
const HALL = { device: 'hdv_hall', cap: 'hcp_hall', ext: encodeNativeCapabilityId('hall', 'light') };
const VALVE = { device: 'hdv_valve', cap: 'hcp_valve', ext: encodeNativeCapabilityId('garden', 'valve') };
const PLUG = { device: 'hdv_plug', cap: 'hcp_plug', ext: encodeNativeCapabilityId('plug', 'switch') };
const BARE_META = { deviceClass: null, unit: null, min: null, max: null, step: null };

/** The house service as the server sees it through its socket, and the native engine that acts through it. */
class FakeHouseService {
  connected = true;
  readonly isConfigured = true;
  automations = new Map<string, { revision: number; enabled: boolean }>();
  calls: { method: string; params: Record<string, unknown> }[] = [];
  acts: EngineActionRequest[] = [];
  actOutcome: 'done' | 'failed' = 'done';
  states = new Map<string, HouseCapabilityState>();
  syncAnswer: Partial<HouseServiceAutomationsSyncResult> = {};
  /** Pages of finished runs the house service still has, handed out one per `ackRuns`. */
  runPages: HouseServiceAutomationRunRecord[][] = [];
  /** A sync held open until the test lets it answer. */
  syncGate: Promise<void> | null = null;

  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.connected) throw new Error('The house service is not answering just now.');
    this.calls.push({ method, params });
    switch (method) {
      case 'automations.upsert': {
        const entry = params.entry as { id: string; enabled: boolean; program: { revision: number } };
        this.automations.set(entry.id, { revision: entry.program.revision, enabled: entry.enabled });
        return { automationId: entry.id, revision: entry.program.revision, stopped: true };
      }
      case 'automations.remove': {
        const id = params.automationId as string;
        return { automationId: id, removed: this.automations.delete(id), stopped: true };
      }
      case 'automations.sync': {
        if (this.syncGate) await this.syncGate;
        const entries = params.automations as {
          id: string;
          enabled: boolean;
          program: { revision: number };
        }[];
        this.automations = new Map(
          entries.map((e) => [e.id, { revision: e.program.revision, enabled: e.enabled }]),
        );
        return {
          ackRevisions: Object.fromEntries(entries.map((e) => [e.id, e.program.revision])),
          stoppedIds: params.removedIds as string[],
          helpers: {},
          unsyncedRuns: [],
          pendingNotices: [],
          ...this.syncAnswer,
        };
      }
      case 'automations.ackRuns':
        return { acked: (params.runIds as string[]).length, next: this.runPages.shift() ?? [] };
      case 'automations.ackNotices':
        return { acked: (params.ownerKeys as string[]).length };
      case 'automations.ackDeadlines':
        return { acked: (params.deadlineIds as string[]).length };
      case 'automations.dropDeadline':
        return { dropped: true };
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

  async act(req: EngineActionRequest) {
    this.acts.push(req);
    return { outcome: this.actOutcome, haContextId: null, errorCode: null, detail: null };
  }

  of(method: string) {
    return this.calls.filter((c) => c.method === method);
  }

  stateOf(_sourceId: string, lookup: { externalId: string }) {
    const state = this.states.get(lookup.externalId);
    return state ? { state, contextId: null } : null;
  }

  health() {
    return null;
  }
}

/** The server engine's timers, run when the test moves the clock and fires them. */
class DrivenTimers implements HouseEngineTimers {
  #due: { at: number; fn: () => void; live: boolean }[] = [];
  setTimeout(fn: () => void, ms: number) {
    const t = { at: w.now().getTime() + ms, fn, live: true };
    this.#due.push(t);
    return {
      cancel: () => {
        t.live = false;
      },
    };
  }
  /** Runs every timer due by now. */
  fire(): void {
    const now = w.now().getTime();
    const ready = this.#due.filter((t) => t.live && t.at <= now);
    this.#due = this.#due.filter((t) => t.live && t.at > now);
    for (const t of ready) t.fn();
  }
}

type Hooks = { onStateChanged(sourceId: string): void };

let house: FakeHouseService;
let timers: DrivenTimers;
let hooks: Hooks | null;
let svc: HouseAutomationsService;

function useFakes(): void {
  house = new FakeHouseService();
  const hs = houseServiceFor(w.services) as unknown as Record<string, unknown>;
  Object.defineProperty(hs, 'native', { value: house, configurable: true });
  hs.engineFor = (kind: string) => (kind === 'native' ? house : null);
  hs.sourceHealthFor = () => null;
  const bind = (hs.bindAutomations as (h: Hooks | null) => void).bind(hs);
  hs.bindAutomations = (h: Hooks | null) => {
    hooks = h;
    bind(h);
  };
}

function startService(): HouseAutomationsService {
  timers = new DrivenTimers();
  const s = new HouseAutomationsService(w.services, {
    firstSweep: 'period',
    sweepMs: 3_600_000,
    approvalPollMs: 1_000,
    timers,
  });
  s.start();
  return s;
}

/** A row the test expects to be there. */
function must<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('expected a value');
  return value;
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
  await db.insert(houseSources).values({
    id: NATIVE_SRC,
    houseId: HOUSE,
    burrowId: w.burrowId,
    engine: 'native',
    nativeInstanceId: 'hsi_lights',
    name: 'Lights',
    createdAt: at,
    updatedAt: at,
  });
  const device = (id: string, name: string, ownerSetClass = false) => ({
    id,
    houseId: HOUSE,
    sourceId: NATIVE_SRC,
    engine: 'native' as const,
    placement: 'room' as const,
    roomId: 'hrm_hall',
    name,
    deviceClass: 'everyday' as const,
    ownerSetClass,
    externalId: `${id}-ext`,
    createdAt: at,
    updatedAt: at,
  });
  await db
    .insert(houseDevices)
    .values([
      device(HALL.device, 'Hall light'),
      device(VALVE.device, 'Garden tap'),
      device(PLUG.device, 'Hall plug', true),
    ]);
  const cap = (
    c: { device: string; cap: string; ext: string },
    kind: 'light' | 'valve' | 'switch',
    meta = {},
  ) => ({
    id: c.cap,
    houseId: HOUSE,
    deviceId: c.device,
    sourceId: NATIVE_SRC,
    kind,
    name: c.cap,
    externalId: c.ext,
    meta: { ...BARE_META, ...meta },
    createdAt: at,
    updatedAt: at,
  });
  await db
    .insert(houseCapabilities)
    .values([
      cap(HALL, 'light'),
      cap(VALVE, 'valve', { deviceClass: 'watering', wateringMaxRunSeconds: 600 }),
      cap(PLUG, 'switch'),
    ]);
}

type Step = Record<string, unknown>;
const turnOn = (c: { device: string; cap: string }, extra: Step = {}): Step => ({
  kind: 'capability',
  deviceId: c.device,
  capabilityId: c.cap,
  command: { kind: 'turn_on' },
  ...extra,
});
const foreign = (stepKind: string, payload: Step): Step => ({ kind: 'foreign', stepKind, payload });

const def = (steps: Step[], revision = 1): AutomationDefinitionInput =>
  ({
    version: 1,
    conversationId: IDS.general,
    triggers: [],
    steps: [],
    house: { revision, triggers: [{ kind: 'sun', event: 'sunset' }], steps },
  }) as unknown as AutomationDefinitionInput;

async function own(automationId: string) {
  const [row] = await w.services.db
    .select()
    .from(houseAutomations)
    .where(eq(houseAutomations.automationId, automationId));
  return row;
}

async function principalOf(automationId: string): Promise<string> {
  const [row] = await w.services.db
    .select({ principalId: automations.principalId })
    .from(automations)
    .where(eq(automations.id, automationId));
  return must(row).principalId;
}

async function recordedRuns(automationId: string) {
  return w.services.db.select().from(automationRuns).where(eq(automationRuns.automationId, automationId));
}

/** Runs a server-run automation now and waits until its run is recorded. */
async function runOnServer(automationId: string): Promise<(typeof automationRuns.$inferSelect)[]> {
  const before = (await recordedRuns(automationId)).length;
  expect(await svc.runNow(w.burrowId, automationId)).toBe(true);
  await vi.waitFor(async () => expect((await recordedRuns(automationId)).length).toBeGreaterThan(before));
  await svc.idle();
  return recordedRuns(automationId);
}

async function publishNew(id: string, steps: Step[]): Promise<void> {
  await w.ok(IDS.mara, saveAutomationDraft, { automationId: id, definition: def(steps, 2) as never });
  await w.ok(IDS.mara, publishAutomationDraft, {
    automationId: id,
    enable: true,
    definitionHash: await w.draftHash(id),
  });
}

async function alertOf(deadlineId: string) {
  const [row] = await w.services.db
    .select()
    .from(houseAutomationAlerts)
    .where(
      and(
        eq(houseAutomationAlerts.checkId, 'house.automation_deadline_failed'),
        eq(houseAutomationAlerts.subject, deadlineId),
      ),
    );
  return row;
}

async function deadlineFailedEvents(): Promise<number> {
  return (
    await w.services.db.select().from(events).where(eq(events.type, 'house.automation.deadline_failed'))
  ).length;
}

describe('house automations stay safe', () => {
  beforeAll(async () => {
    await seedHouse();
    useFakes();
    svc = startService();
  });
  afterAll(() => svc?.close());

  it('switches a deleted automation’s overdue valve off after a restart', async () => {
    // No automation is left in the house; only the valve's kept switch-off time.
    const at = w.now().getTime();
    await w.services.db.insert(houseAutomationDeadlines).values({
      id: 'hdl_valve_overdue',
      burrowId: w.burrowId,
      houseId: HOUSE,
      deadline: {
        id: 'hdl_valve_overdue' as never,
        kind: 'watering',
        deviceId: VALVE.device,
        capabilityId: VALVE.cap,
        automationId: 'aut_gone',
        runId: 'hrun_gone',
        startedAt: at - 600_000,
        deadlineAt: at - 60_000,
        shutoffCommand: { kind: 'turn_off' },
      },
      deadlineAt: new Date(at - 60_000),
      updatedAt: w.now(),
    });
    expect(await w.services.db.select().from(houseAutomations)).toHaveLength(0);
    svc.close();
    useFakes();
    svc = startService();
    await svc.sweep();
    await svc.idle();
    expect(house.acts[0]).toMatchObject({ externalId: VALVE.ext, action: { kind: 'turn_off' } });
    expect(
      await w.services.db
        .select()
        .from(houseAutomationDeadlines)
        .where(eq(houseAutomationDeadlines.id, 'hdl_valve_overdue')),
    ).toHaveLength(0);
  });

  it('hands a valve’s switch-off time to the house service and says a stuck valve once, until it is off', async () => {
    const id = await w.publish(
      def([
        turnOn(VALVE, { durationSeconds: 60 }),
        foreign('post_message', { text: 'Watering the garden.' }),
      ]),
      { name: 'Water the garden' },
    );
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: 'server', state: 'running_in_server' });

    const startedAt = w.now().getTime();
    house.acts = [];
    await runOnServer(id);
    const on = house.acts.find((a) => a.action.kind === 'turn_on');
    expect(on?.deadline).toMatchObject({
      kind: 'watering',
      deviceId: VALVE.device,
      capabilityId: VALVE.cap,
      automationId: id,
      deadlineAt: startedAt + 60_000,
      shutoffCommand: { kind: 'turn_off' },
    });
    const deadlineId = must(on?.deadline).id;
    const [kept] = await w.services.db
      .select()
      .from(houseAutomationDeadlines)
      .where(eq(houseAutomationDeadlines.id, deadlineId));
    expect(kept).toBeDefined();

    // The valve doesn't go off at its time: the owner is told once, however often it is tried again.
    const before = await deadlineFailedEvents();
    house.actOutcome = 'failed';
    w.advance(60_000);
    timers.fire();
    await vi.waitFor(async () => expect((await alertOf(deadlineId))?.resolvedAt).toBeNull());
    await svc.idle();
    const firstTry = must(await alertOf(deadlineId)).occurredAt.getTime();
    w.advance(60_000);
    timers.fire();
    // Counted once the second failed try is written, not while it is still on its way.
    await vi.waitFor(async () =>
      expect(must(await alertOf(deadlineId)).occurredAt.getTime()).toBeGreaterThan(firstTry),
    );
    await svc.idle();
    expect(house.acts.filter((a) => a.action.kind === 'turn_off').length).toBeGreaterThanOrEqual(2);
    expect(await deadlineFailedEvents()).toBe(before + 1);

    // Someone turns it off another way: the switch-off time clears in both places and the alert settles.
    house.actOutcome = 'done';
    house.states.set(VALVE.ext, {
      available: true,
      stale: false,
      lastChanged: w.now().toISOString(),
      on: false,
    } as HouseCapabilityState);
    must(hooks).onStateChanged(NATIVE_SRC);
    await vi.waitFor(async () => expect((await alertOf(deadlineId))?.resolvedAt).not.toBeNull());
    await svc.idle();
    expect(house.of('automations.dropDeadline').map((c) => c.params.deadlineId)).toContain(deadlineId);
    expect(
      await w.services.db
        .select()
        .from(houseAutomationDeadlines)
        .where(eq(houseAutomationDeadlines.id, deadlineId)),
    ).toHaveLength(0);
  });

  it('settles a stuck valve the house service told about once it says the valve is off', async () => {
    const push = {
      kind: 'push',
      event: 'automation_deadline_failed',
      deadlineId: 'hdl_house_valve',
      kindOfDeadline: 'watering',
      deviceId: VALVE.device,
      capabilityId: VALVE.cap,
      automationId: null,
      at: w.now().getTime(),
    };
    const before = await deadlineFailedEvents();
    await svc.handlePush(push as never);
    expect((await alertOf('hdl_house_valve'))?.resolvedAt).toBeNull();
    await svc.handlePush({ ...push, resolved: true } as never);
    expect((await alertOf('hdl_house_valve'))?.resolvedAt).not.toBeNull();
    expect(await deadlineFailedEvents()).toBe(before + 1);
    expect(house.of('automations.ackDeadlines').map((c) => c.params.deadlineIds)).toEqual([
      ['hdl_house_valve'],
      ['hdl_house_valve'],
    ]);
  });

  it('refuses a step that reaches for a device when it is saved, and again in Whombat right before it runs', async () => {
    const gate = foreign('post_message', { text: 'Open the gate', deviceId: 'hdv_gate' });
    await expect(w.publish(def([turnOn(HALL), gate]), { name: 'Hall and gate' })).rejects.toThrow();

    // One that got past that check (saved before it, or changed in the database) still can't do it.
    svc.close();
    const id = await w.publish(def([turnOn(HALL), foreign('post_message', { text: 'Open the gate' })]), {
      name: 'Hall and gate',
    });
    const [auto] = await w.services.db.select().from(automations).where(eq(automations.id, id));
    const version = and(
      eq(automationVersions.automationId, id),
      eq(automationVersions.n, must(must(auto).currentVersion)),
    );
    const [saved] = await w.services.db.select().from(automationVersions).where(version);
    const definition = structuredClone(must(saved).definition);
    (must(definition.house).steps as unknown as Step[])[1] = gate;
    await w.services.db.update(automationVersions).set({ definition }).where(version);
    useFakes();
    svc = startService();
    await svc.settle(w.burrowId);
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: 'server', placementReasons: ['uses_server_feature'] });

    const [run] = await runOnServer(id);
    expect(house.acts.map((a) => [a.externalId, a.action.kind])).toEqual([[HALL.ext, 'turn_on']]);
    const steps = await w.services.db
      .select()
      .from(automationRunSteps)
      .where(eq(automationRunSteps.runId, must(run).id));
    expect(steps.map((s) => s.output)).toEqual([
      { outcome: 'succeeded', deviceId: HALL.device, capabilityId: HALL.cap, commandKind: 'turn_on' },
      { outcome: 'refused', refusalCode: 'foreign_house_action_refused' },
    ]);
    expect(run?.status).toBe('failed');
    const said = await w.messagesBy(await principalOf(id));
    expect(said.some((m) => m.text.includes('Open the gate'))).toBe(false);
  });

  it('asks the assistant the way an automation step does: one plain line, the instructions for it alone', async () => {
    const prompt = 'Check whether the hall light is on and tell me.';
    const id = await w.publish(def([turnOn(HALL), foreign('dispatch_agent', { prompt })]), {
      name: 'Hall check',
    });
    await svc.idle();
    const before = (await w.dispatchesOf('automation')).length;
    await runOnServer(id);
    const said = await w.messagesBy(await principalOf(id));
    const [agent] = await w.services.db.select().from(principals).where(eq(principals.id, IDS.dusty));
    const locale = await burrowLocale(w.services, w.burrowId);
    const line = said.find((m) => m.text.startsWith(`@${must(agent).name} `));
    expect(line?.text).toBe(
      `@${must(agent).name} ${tServer(locale, 'automations.house.askAgent', { name: 'Hall check' })}`,
    );
    expect(said.some((m) => m.text.includes(prompt))).toBe(false);
    const turns = await w.dispatchesOf('automation');
    expect(turns).toHaveLength(before + 1);
    expect(turns.at(-1)).toMatchObject({
      agentId: IDS.dusty,
      messageId: must(line).id,
      trigger: 'automation',
    });
    expect(turns.at(-1)?.onBehalfOfAccountId).not.toBeNull();
    expect(await agentBriefOf(w.services.db, w.burrowId, must(line).id, IDS.dusty)).toBe(prompt);
    expect(await w.dispatchesOf('mention')).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ messageId: must(line).id })]),
    );
  });

  it('stops waiting for an answer as soon as its run is cancelled, so a move to the house goes on, and closes the question', async () => {
    const id = await w.publish(
      def([
        turnOn(HALL),
        foreign('request_approval', { title: 'Turn the hall light on?', details: 'It is getting dark.' }),
      ]),
      { name: 'Hall with a question' },
    );
    await svc.idle();
    expect(await svc.runNow(w.burrowId, id)).toBe(true);
    const asked = async () =>
      w.services.db.select().from(approvals).where(eq(approvals.burrowId, w.burrowId));
    await vi.waitFor(async () =>
      expect((await asked()).some((a) => a.target === 'Hall with a question')).toBe(true),
    );
    const approval = must((await asked()).find((a) => a.target === 'Hall with a question'));
    const locale = await burrowLocale(w.services, w.burrowId);
    expect(approval.explainer).toBe(
      tServer(locale, 'automations.house.approvalExplainer', { name: 'Hall with a question' }),
    );

    // The question goes: now everything it does can run in the house. Its waiting run is cancelled there.
    await publishNew(id, [turnOn(HALL)]);
    await svc.idle();
    expect((await own(id))?.state).toBe('moving_to_house');
    w.advance(1_000);
    timers.fire();
    await vi.waitFor(async () =>
      expect(await own(id)).toMatchObject({ owner: 'house', state: 'running_in_house' }),
    );
    expect(house.automations.get(id)?.revision).toBe((await own(id))?.revision);

    // Nobody reads a later answer: the question reads as answered by the automation, not open.
    const asker = await principalOf(id);
    await vi.waitFor(async () => {
      const [closed] = await w.services.db.select().from(approvals).where(eq(approvals.id, approval.id));
      expect(closed).toMatchObject({ state: 'declined', decidedById: asker });
    });
    const [said] = await w.services.db
      .select()
      .from(events)
      .where(and(eq(events.type, 'approval.declined'), eq(events.approvalId, approval.id)));
    expect(said?.payload).toMatchObject({ withdrawn: true });
  });

  it('takes every finished run from a long outage, a page at a time', async () => {
    const id = await w.publish(def([turnOn(HALL)]), { name: 'Hall in the house' });
    await svc.idle();
    expect((await own(id))?.owner).toBe('house');
    const at = w.now().getTime();
    const run = (n: number): HouseServiceAutomationRunRecord => ({
      runId: `hrun_outage_${n}`,
      automationId: id as never,
      sequenceId: null,
      revision: 1,
      triggerKind: 'sun',
      status: 'succeeded',
      stopReason: null,
      refusalCode: null,
      startedAt: at - 100_000 + n,
      finishedAt: at - 99_000 + n,
      steps: [],
    });
    const all = Array.from({ length: 205 }, (_, n) => run(n));
    house.syncAnswer = { unsyncedRuns: all.slice(0, 200) };
    house.runPages = [all.slice(200)];
    await svc.syncHouseService();
    await svc.idle();
    house.syncAnswer = {};
    expect(await recordedRuns(id)).toHaveLength(205);
    const acks = house.of('automations.ackRuns').slice(-2);
    expect(acks.map((c) => (c.params.runIds as string[]).length)).toEqual([200, 5]);
  });

  it('versions presence and syncs again after a change made during a sync', async () => {
    await w.ok(IDS.mara, houseAutomationPresenceSet, { personId: IDS.mara, state: 'away' });
    await svc.idle();
    const sent = house.of('automations.presence').at(-1)?.params as { version: number };
    expect(sent.version).toBe(w.now().getTime());
    await svc.syncHouseService();
    expect(house.of('automations.sync').at(-1)?.params.presenceVersion).toBe(sent.version);

    // The house service takes its time over one sync; a change comes in meanwhile.
    let answer = () => {};
    house.syncGate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const syncs = house.of('automations.sync').length;
    const first = svc.syncHouseService();
    await vi.waitFor(() => expect(house.of('automations.sync').length).toBe(syncs + 1));
    void svc.syncHouseService();
    house.syncGate = null;
    answer();
    await first;
    expect(house.of('automations.sync').length).toBe(syncs + 2);
  });

  it('runs no house automation in either engine while the release gate says not yet', async () => {
    const inHouse = await w.publish(def([turnOn(HALL)]), { name: 'Hall after the update' });
    const inWhombat = await w.publish(
      def([turnOn(HALL), foreign('post_message', { text: 'The hall light is on.' })]),
      { name: 'Hall with a note after the update' },
    );
    await svc.syncHouseService();
    await svc.idle();
    expect(house.automations.has(inHouse)).toBe(true);

    // The box may still go back to a release without house automations: neither engine runs them meanwhile.
    const ready = vi.spyOn(w.services.newerAutomations, 'houseAutomationsReady').mockResolvedValue(false);
    try {
      await svc.sweep();
      await svc.idle();
      expect(house.automations.size).toBe(0);
      expect(house.of('automations.sync').at(-1)?.params.automations).toEqual([]);
      expect(await svc.runNow(w.burrowId, inWhombat)).toBe(false);
    } finally {
      ready.mockRestore();
    }

    // It may again: both take them back.
    await svc.sweep();
    await svc.idle();
    expect(house.automations.has(inHouse)).toBe(true);
    expect(await runOnServer(inWhombat)).toHaveLength(1);
  });

  it('lists a switch-off time the server engine set a moment ago in a sync, before it is saved', async () => {
    const id = await w.publish(
      def([turnOn(VALVE, { durationSeconds: 60 }), foreign('post_message', { text: 'Watering the lawn.' })]),
      { name: 'Water the lawn' },
    );
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: 'server', state: 'running_in_server' });
    const engine = must(svc.serverEngineOf(w.burrowId));
    house.acts = [];
    const syncs = house.of('automations.sync').length;

    // The engine turns the valve on while a sync is being put together: saving its switch-off time waits behind it.
    const ready = vi
      .spyOn(w.services.newerAutomations, 'houseAutomationsReady')
      .mockImplementationOnce(async () => {
        expect(engine.triggerAutomation(id, { skipConditions: true })).toBe(true);
        await vi.waitFor(() => expect(house.acts.some((a) => a.deadline)).toBe(true));
        return true;
      });
    try {
      await svc.syncHouseService();
      await svc.idle();
    } finally {
      ready.mockRestore();
    }
    const handedOver = must(house.acts.find((a) => a.deadline)?.deadline);
    expect(house.of('automations.sync')[syncs]?.params.serverDeadlineIds).toContain(handedOver.id);

    // Its time comes: off it goes.
    w.advance(60_000);
    timers.fire();
    await vi.waitFor(() => expect(house.acts.some((a) => a.action.kind === 'turn_off')).toBe(true));
    await svc.idle();
  });

  it('reads the house once a sweep and writes nothing when a sync finds everything as it was', async () => {
    const id = await w.publish(def([turnOn(HALL)]), { name: 'Hall, quietly' });
    await svc.syncHouseService();
    await svc.idle();
    expect(await own(id)).toMatchObject({ owner: 'house', state: 'running_in_house' });

    // Reading the house asks for each device's state once: a sweep asks as often as one reading does.
    const hs = houseServiceFor(w.services) as unknown as { engineFor: (kind: string) => unknown };
    const engineFor = vi.spyOn(hs, 'engineFor');
    try {
      await loadHouseAutomationCatalog(w.services.db, w.services, w.burrowId);
      const oneReading = engineFor.mock.calls.length;
      expect(oneReading).toBeGreaterThan(0);
      engineFor.mockClear();
      await svc.sweep();
      await svc.idle();
      expect(engineFor.mock.calls.length).toBe(oneReading);
    } finally {
      engineFor.mockRestore();
    }

    const commit = vi.spyOn(w.services.pipeline, 'commit');
    try {
      await svc.syncHouseService();
      await svc.idle();
      expect(commit.mock.calls.filter(([command]) => command === houseAutomationOwnership)).toHaveLength(0);
    } finally {
      commit.mockRestore();
    }
  });

  it('switches off an automation whose device stays read-only or a door, and back on once that’s undone', async () => {
    const light = await w.publish(def([turnOn(HALL)]), { name: 'Hall light on' });
    const plug = await w.publish(def([turnOn(PLUG)]), { name: 'Hall plug on' });
    await svc.syncHouseService();
    await svc.idle();
    expect(await own(light)).toMatchObject({ owner: 'house', state: 'running_in_house' });
    expect(await own(plug)).toMatchObject({ owner: 'house', state: 'running_in_house' });
    const syncs = house.of('automations.sync').length;
    const statusOf = async (id: string) =>
      (await w.services.db.select().from(automations).where(eq(automations.id, id)))[0]?.status;
    const sweep = async () => {
      await svc.sweep();
      await svc.idle();
    };

    // The hall light may only be read now. The house service hears it at once and refuses the action itself; the
    // automation goes off when the next check still sees it.
    await w.services.db
      .update(houseCapabilities)
      .set({ readOnly: true })
      .where(eq(houseCapabilities.id, HALL.cap));
    await sweep();
    expect(house.of('automations.sync').length).toBeGreaterThan(syncs);
    const hall = house.of('automations.sync').at(-1)?.params.capabilities as {
      info: { capabilityId: string; readOnly: boolean };
    }[];
    expect(hall.find((c) => c.info.capabilityId === HALL.cap)?.info.readOnly).toBe(true);
    expect(await statusOf(light)).toBe('published');
    await sweep();
    expect(await statusOf(light)).toBe('disabled');
    expect(house.automations.has(light)).toBe(false);
    const locale = await burrowLocale(w.services, w.burrowId);
    expect((await w.messagesBy(await principalOf(light))).map((m) => m.text)).toContain(
      tServer(locale, 'automations.house.notAllowedAnyMore', { name: 'Hall light on' }),
    );

    // The plug is marked a garage door.
    await w.services.db
      .update(houseDevices)
      .set({ deviceClass: 'door' })
      .where(eq(houseDevices.id, PLUG.device));
    await sweep();
    await sweep();
    expect(await statusOf(plug)).toBe('disabled');
    expect(house.automations.has(plug)).toBe(false);
    // Said once: it is off now and stays off.
    await sweep();
    const plugSaid = (await w.messagesBy(await principalOf(plug))).filter((m) =>
      m.text.includes('Hall plug on'),
    );
    expect(plugSaid).toHaveLength(1);
    // Its person switches it off themselves too: from now on it is theirs to switch on.
    await w.ok(IDS.mara, setAutomationEnabled, { automationId: plug, enabled: false });

    // Both undone: the one Whombat switched off comes back on and says so; the one its person switched off stays off.
    await w.services.db
      .update(houseCapabilities)
      .set({ readOnly: false })
      .where(eq(houseCapabilities.id, HALL.cap));
    await w.services.db
      .update(houseDevices)
      .set({ deviceClass: 'everyday' })
      .where(eq(houseDevices.id, PLUG.device));
    await sweep();
    expect(await statusOf(light)).toBe('published');
    expect(await own(light)).toMatchObject({ owner: 'house', state: 'running_in_house', offReason: null });
    expect(house.automations.has(light)).toBe(true);
    expect((await w.messagesBy(await principalOf(light))).map((m) => m.text)).toContain(
      tServer(locale, 'automations.house.allowedAgain', { name: 'Hall light on' }),
    );
    expect(await statusOf(plug)).toBe('disabled');
    expect(house.automations.has(plug)).toBe(false);
  });
});
