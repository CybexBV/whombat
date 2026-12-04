/**
 * Runs house automations and keeps their two engines in step.
 *
 * - An automation whose every part is the house's own runs in the house service (`whombat-house`), which keeps
 *   running it while the server is down. The server sends it each revision and drops it there when it is switched
 *   off, moved or deleted; the house service says when a run of it is still going.
 * - Any other runs here, in the server's own engine, acting through the house's engines (Home Assistant, Victron,
 *   native through the house service) and running its server-only steps (a message, the assistant, a question).
 * - `house_automations.owner` says which engine may still run one, so both never run it at once
 *   (`automations-state.ts`).
 *
 * The house service is brought in step on every connect (`automations.sync`: the newest revisions before its held
 * triggers run, its runs and notices from while the server was away, helper values newest-wins) and after every
 * change. Every 30 seconds a sweep decides placement again (one that may no longer run is switched off), sends a moved
 * place of the box or changed device facts, and tells the owner about an automation still “Turning off…” after two
 * minutes while the house service doesn't answer.
 * - A valve or siren the server's engine turns on through the house service takes its switch-off time along, so it
 *   goes off on time while the server is down.
 * - Neither engine runs house automations while the release gate says they wait for the next update.
 */
import {
  type AutomationDefinition,
  alarmRuntimeToCapabilityState,
  HouseAlarmCommand,
  type HouseAutomationDeadline,
  HouseAutomationEngine,
  type HouseAutomationEntry,
  type HouseAutomationHost,
  type HouseAutomationNotice,
  type HouseAutomationRunEvent,
  type HouseAutomationSpot,
  type HouseEngineTimers,
  type HouseForeignStepRequest,
  type HouseForeignStepResult,
  type HouseHelperState,
  HouseRunRecorder,
  type HouseServiceAutomationNoticeRecord,
  type HouseServiceAutomationRunRecord,
  type HouseServiceAutomationsSyncParams,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  approvals,
  automations,
  automationVersions,
  houseAutomationDeadlines,
  houseAutomations,
  houseHelpers,
  houseSources,
  houses,
} from '../db/schema/index';
import type { Services } from '../services';
import type { HouseAlarmChange } from './alarm-runtime';
import {
  houseAutomationAllowedAgain,
  houseAutomationDeadlineAlert,
  houseAutomationForeignStep,
  houseAutomationHelperSync,
  houseAutomationNotAllowed,
  houseAutomationNotice,
  houseAutomationOwnership,
  houseAutomationQuestionWithdrawn,
  houseAutomationRecordRun,
  houseAutomationServerState,
  houseAutomationTurningOffNotice,
} from './automations-commands';
import {
  capKey,
  type HouseAutomationCatalog,
  houseSpotOf,
  houseTimeZoneOf,
  loadHouseAutomationCatalog,
  placeHouseProgram,
  type ResolvedHouseCapability,
  refusedBySafetyRules,
} from './automations-lookup';
import { type HouseAutomationChange, onHouseAutomationsChanged } from './automations-notify';
import {
  type HouseAutomationOwnership,
  type HouseAutomationOwnershipEvent,
  houseCopy,
  nextOwnership,
  serverRuns,
} from './automations-state';
import type { HouseEngineEvent } from './engine';
import { houseHaAutomationRuntimeAvailable, setHouseHaAutomationRuntime } from './ha-automations-hook';
import { registerHouseAutomationsReady } from './move-gates';
import type { HouseServiceAutomationPush } from './native-engine';
import { houseServiceFor } from './service';

const TURNING_OFF_NOTICE_MS = 2 * 60_000;
const SWEEP_MS = 30_000;
const APPROVAL_POLL_MS = 5_000;
const APPROVAL_WAIT_MS = 24 * 60 * 60_000;
const RPC_TIMEOUT_MS = 10_000;
/** Pages of finished runs taken from the house service in one sync (200 each). */
const MAX_RUN_PAGES = 50;

export interface HouseAutomationsOptions {
  /** How long “Turning off…” may wait on a house service that doesn't answer before the owner is told. */
  turningOffNoticeMs?: number;
  sweepMs?: number;
  /** Sweep at the next housekeeping tick after start (default), or one period later (tests drive it). */
  firstSweep?: 'tick' | 'period';
  approvalPollMs?: number;
  approvalWaitMs?: number;
  /** The server engine's timers (tests drive them). */
  timers?: HouseEngineTimers;
}

interface AutomationRow {
  ownership: HouseAutomationOwnership;
  automationId: string;
  houseId: string;
  principalId: string;
  name: string;
  deletedAt: Date | null;
  /** Switched on by its person (published, not disabled). */
  published: boolean;
  /** Why Whombat switched it off itself, to switch it on again once that is allowed; null otherwise. */
  offReason: string | null;
  definition: AutomationDefinition | null;
}

type OwnershipEvent = Parameters<typeof houseAutomationOwnership.apply>[2]['event'];

/** The server's engine for one burrow's house automations. */
interface ServerEngine {
  engine: HouseAutomationEngine;
  runs: HouseRunRecorder;
  catalog: HouseAutomationCatalog;
  /** What each capability looked like when last fed to the engine. */
  seen: Map<string, string>;
  /** Latest non-native button press epoch ms already seen or fired per capability; survives unavailable blips. */
  lastPressFiredAt: Map<string, number>;
  principals: Map<string, string>;
  /** Each automation's name, for the alarm's log when one arms or disarms it. */
  names: Map<string, string>;
  /** Its valves' and sirens' switch-off times, by id: one on a native device goes along with the action. */
  deadlines: Map<string, HouseAutomationDeadline>;
  started: boolean;
}

const realTimers: HouseEngineTimers = {
  setTimeout(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return { cancel: () => clearTimeout(t) };
  },
};

/**
 * Whether a capability's button presses come from its state's `lastPressedAt`: true for bridge and polling sources.
 * Native sources and Protect send each event themselves, with its exact kind.
 */
const pressFromState = (engine: string): boolean => engine !== 'native' && engine !== 'protect';

/**
 * What the house service's safety rules read of the house, and whether house automations may run at all (the release
 * gate), to tell when either changed since it was sent.
 */
const factsOf = (catalog: HouseAutomationCatalog, ready: boolean): string =>
  JSON.stringify([
    ready,
    catalog.nativeMappings,
    catalog.houseClimateLimits,
    catalog.houseTempUnit,
    [...catalog.scenes.values()].sort((a, b) => a.id.localeCompare(b.id)),
  ]);

export class HouseAutomationsService {
  readonly #engines = new Map<string, ServerEngine>();
  /** One chain of work per burrow, so its commits keep their order. */
  readonly #chains = new Map<string, Promise<void>>();
  /** The box's place as last sent to the house service. */
  #sentSpot: string | null = null;
  /** The device facts and limits as last sent to the house service, which applies its safety rules to them. */
  #sentFacts: string | null = null;
  /**
   * Per burrow, the automations the last sweep found its safety rules refuse: one that is still refused at the next
   * sweep is switched off. A moment's state (a device being added again, a room renamed and back) switches nothing.
   */
  readonly #refusedOnce = new Map<string, Set<string>>();
  #houseSyncing: Promise<void> | null = null;
  /** A change came in while a sync was being built: one more follows it. */
  #houseSyncAgain = false;
  #stopSweep: (() => void) | null = null;
  #closed = false;
  readonly #turningOffNoticeMs: number;
  readonly #approvalPollMs: number;
  readonly #approvalWaitMs: number;
  readonly #timers: HouseEngineTimers;

  constructor(
    private readonly services: Services,
    private readonly options: HouseAutomationsOptions = {},
  ) {
    this.#turningOffNoticeMs = options.turningOffNoticeMs ?? TURNING_OFF_NOTICE_MS;
    this.#approvalPollMs = options.approvalPollMs ?? APPROVAL_POLL_MS;
    this.#approvalWaitMs = options.approvalWaitMs ?? APPROVAL_WAIT_MS;
    this.#timers = options.timers ?? realTimers;
  }

  start(): void {
    onHouseAutomationsChanged(this.services, (burrowId, change) => this.#changed(burrowId, change));
    houseServiceFor(this.services).bindAutomations({
      onConnected: () => this.#background('sync the house service', () => this.syncHouseService()),
      onPush: (push) => this.#background('house service push', () => this.handlePush(push)),
      onStateChanged: (sourceId) => this.#stateChanged(sourceId),
      onEvent: (sourceId, event) => this.#engineEvent(sourceId, event),
      onDeviceEvent: (sourceId, externalId, eventKind, atMs) =>
        this.#deviceEvent(sourceId, externalId, eventKind, atMs),
      onAlarmChanged: (burrowId, change) => this.#alarmChanged(burrowId, change),
    });
    // Brought-over Home Assistant automations run here once turned on: turning one on adopts it into the Automations
    // list, so this engine runs it like any house automation. A change to one settles its burrow.
    setHouseHaAutomationRuntime(this.services, {
      changed: ({ burrowId }) =>
        this.#background('settle a brought-over automation', () => this.settle(burrowId)),
    });
    this.#background('say whether house automations run', () => this.#sayReady());
    this.#stopSweep = this.services.housekeeping.add(
      'house automations',
      this.options.sweepMs ?? SWEEP_MS,
      () => this.sweep(),
      { first: this.options.firstSweep ?? 'tick' },
    );
  }

  close(): void {
    this.#closed = true;
    registerHouseAutomationsReady(this.services, false);
    this.#stopSweep?.();
    onHouseAutomationsChanged(this.services, null);
    setHouseHaAutomationRuntime(this.services, null);
    houseServiceFor(this.services).bindAutomations(null);
    for (const e of this.#engines.values()) e.engine.stop();
    this.#engines.clear();
  }

  /**
   * Tells the device moves whether house automations run here. A move that takes a whole integration off Home
   * Assistant (a Zigbee radio, a KNX tunnel) leaves Home Assistant's automations for those devices with nothing to
   * work, so it waits until their brought-over copies can run too: the release gate open and a runtime for them.
   */
  async #sayReady(): Promise<void> {
    const ready =
      (await this.services.newerAutomations.houseAutomationsReady()) &&
      houseHaAutomationRuntimeAvailable(this.services);
    registerHouseAutomationsReady(this.services, ready && !this.#closed);
  }

  /** Waits for the work started so far (tests). */
  async idle(): Promise<void> {
    for (;;) {
      const pending = [...this.#chains.values(), this.#houseSyncing].filter(Boolean);
      if (pending.length === 0) return;
      await Promise.all(pending);
      if ([...this.#chains.values(), this.#houseSyncing].filter(Boolean).every((p) => pending.includes(p)))
        return;
    }
  }

  /** The server engine of a burrow, when it runs one (tests and the run-now path). */
  serverEngineOf(burrowId: string): HouseAutomationEngine | null {
    return this.#engines.get(burrowId)?.engine ?? null;
  }

  #background(what: string, work: () => Promise<void>): void {
    if (this.#closed) return;
    void work().catch((err) => {
      this.services.log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        `house automations: ${what}`,
      );
    });
  }

  /** Runs `work` after the burrow's earlier work, never at the same time. */
  #serial(burrowId: string, work: () => Promise<void>): Promise<void> {
    const prev = this.#chains.get(burrowId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => (this.#closed ? undefined : work()))
      .catch((err) => {
        this.services.log.warn(
          { burrowId, err: err instanceof Error ? err.message : String(err) },
          'house automations step failed',
        );
      })
      .finally(() => {
        if (this.#chains.get(burrowId) === next) this.#chains.delete(burrowId);
      });
    this.#chains.set(burrowId, next);
    return next;
  }

  async #changed(burrowId: string, change: HouseAutomationChange): Promise<void> {
    const hasPresence = Boolean(
      change.presence ||
        (change.presenceUpdates && change.presenceUpdates.length > 0) ||
        change.presenceRemoved,
    );
    if (hasPresence) {
      void this.#serial(burrowId, async () => {
        const serverEngine = this.#engines.get(burrowId);
        if (change.presence) {
          const { personId, state, version } = change.presence;
          if (serverEngine) {
            serverEngine.catalog.presence = { ...serverEngine.catalog.presence, [personId]: state };
            serverEngine.engine.onPresenceChange(personId, state);
          }
          await this.#houseRequest('automations.presence', { personId, state, version });
        }
        if (change.presenceUpdates && change.presenceUpdates.length > 0) {
          const version = change.presenceVersion;
          for (const { personId, state } of change.presenceUpdates) {
            if (serverEngine) {
              serverEngine.catalog.presence = { ...serverEngine.catalog.presence, [personId]: state };
              serverEngine.engine.onPresenceChange(personId, state);
            }
            await this.#houseRequest('automations.presence', {
              personId,
              state,
              ...(version !== undefined ? { version } : {}),
            });
          }
        }
        if (change.presenceRemoved) {
          const { personIds, all, version } = change.presenceRemoved;
          if (serverEngine) {
            serverEngine.catalog.presence = { ...all };
            for (const personId of personIds) serverEngine.engine.removePresence(personId);
          }
          await this.#houseRequest('automations.presence', { all, version });
        }
      });
    }
    if (change.helperId) await this.#helperChanged(burrowId, change.helperId);
    // A helper or sequence made, changed or removed: the house service takes the whole set again.
    if (change.automationId === null && !hasPresence && !change.helperId) void this.syncHouseService();
    // Presence-only updates are applied in order on the burrow chain without reloading the catalog in between.
    if (!hasPresence || change.automationId !== null || change.helperId) void this.settle(burrowId);
  }

  /* Settling one burrow -------------------------------------------------------------------------------------- */

  /** Brings both engines in step with the burrow's rows; each change commits and settles again. */
  settle(burrowId: string): Promise<void> {
    return this.#serial(burrowId, () => this.#settle(burrowId));
  }

  /** `loaded`: the catalog its caller read a moment ago in the same step, so it isn't read twice. */
  async #settle(burrowId: string, loaded?: HouseAutomationCatalog | null): Promise<void> {
    const catalog =
      loaded === undefined
        ? await loadHouseAutomationCatalog(this.services.db, this.services, burrowId)
        : loaded;
    if (!catalog) {
      this.#engines.get(burrowId)?.engine.stop();
      this.#engines.delete(burrowId);
      return;
    }
    const ready = await this.services.newerAutomations.houseAutomationsReady();
    const rows = await this.#rows(burrowId);
    await this.#syncServerEngine(burrowId, catalog, rows, ready);

    // A move to the house: the server dropped its copy; once no run of it is left here, the house takes it.
    const engine = this.#engines.get(burrowId);
    for (const row of rows) {
      const o = row.ownership;
      if (
        o.state === 'moving_to_house' &&
        o.owner === 'server' &&
        !engine?.runs.running(row.automationId).length
      )
        await this.#ownership(burrowId, row.automationId, { kind: 'server_stopped' });
    }

    const native = houseServiceFor(this.services).native;
    if (!native.connected) return;
    for (const row of rows) {
      const copy = houseCopy(row.ownership);
      const o = row.ownership;
      if (ready && copy === 'run' && (o.houseAckRevision ?? 0) < o.revision && row.definition?.house) {
        const res = await this.#houseRequest('automations.upsert', {
          entry: this.#entry(row, true),
          capabilities: catalog.nativeMappings,
        });
        if (res)
          await this.#ownership(burrowId, row.automationId, {
            kind: 'house_ack',
            revision: res.revision,
            stopped: false,
          });
      } else if (copy === 'stop') {
        const res = await this.#houseRequest('automations.remove', {
          automationId: row.automationId,
          revision: o.revision,
        });
        if (res)
          await this.#ownership(burrowId, row.automationId, {
            kind: 'house_ack',
            revision: o.revision,
            stopped: res.stopped,
          });
      }
    }
  }

  async #rows(burrowId: string): Promise<AutomationRow[]> {
    const rows = await this.services.db
      .select({
        own: houseAutomations,
        principalId: automations.principalId,
        name: automations.name,
        deletedAt: automations.deletedAt,
        status: automations.status,
        definition: automationVersions.definition,
      })
      .from(houseAutomations)
      .innerJoin(automations, eq(automations.id, houseAutomations.automationId))
      .leftJoin(
        automationVersions,
        and(
          eq(automationVersions.automationId, automations.id),
          eq(automationVersions.n, automations.currentVersion),
        ),
      )
      .where(eq(houseAutomations.burrowId, burrowId));
    return rows.map((r) => ({
      ownership: {
        owner: r.own.owner,
        targetRunner: r.own.targetRunner,
        placementReasons: r.own.placementReasons,
        state: r.own.state,
        revision: r.own.revision,
        houseAckRevision: r.own.houseAckRevision,
        pendingSince: r.own.pendingSince,
        turningOffNotifiedAt: r.own.turningOffNotifiedAt,
      },
      automationId: r.own.automationId,
      houseId: r.own.houseId,
      principalId: r.principalId,
      name: r.name,
      deletedAt: r.deletedAt,
      published: r.status === 'published',
      offReason: r.own.offReason,
      definition: r.definition ?? null,
    }));
  }

  /** The program an engine runs: the definition's, at the row's live revision. */
  #entry(row: AutomationRow, enabled: boolean): HouseAutomationEntry {
    const program = row.definition?.house;
    if (!program) throw new Error('A house automation without its program.');
    return { id: row.automationId, enabled, program: { ...program, revision: row.ownership.revision } };
  }

  async #ownership(burrowId: string, automationId: string, event: OwnershipEvent): Promise<void> {
    const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
    await this.services.pipeline.commit(
      houseAutomationOwnership,
      { automationId, event },
      { burrowId, actorId },
    );
  }

  /* The server's engine --------------------------------------------------------------------------------------- */

  async #syncServerEngine(
    burrowId: string,
    catalog: HouseAutomationCatalog,
    rows: AutomationRow[],
    ready: boolean,
  ): Promise<void> {
    // Waiting for the next update, it runs none: it only switches off valves and sirens on time.
    const mine = ready
      ? rows.filter((r) => serverRuns(r.ownership) && !r.deletedAt && r.definition?.house)
      : [];
    let e = this.#engines.get(burrowId);
    if (!e) {
      const [kept] = await this.services.db
        .select({ id: houseAutomationDeadlines.id })
        .from(houseAutomationDeadlines)
        .where(eq(houseAutomationDeadlines.houseId, catalog.houseId))
        .limit(1);
      // Nothing to run and no valve or siren to switch off: no engine.
      if (mine.length === 0 && !kept) return;
      e = this.#newEngine(burrowId, catalog);
      this.#engines.set(burrowId, e);
    }
    // The alarm switched off: what the engine last heard of it goes too, so switched on again it starts from the
    // alarm as it is then.
    for (const c of e.catalog.capabilities.values()) {
      const key = capKey(c.info.deviceId, c.info.capabilityId);
      if (c.ownAlarm && !catalog.capabilities.has(key)) e.seen.delete(key);
    }
    e.catalog = catalog;
    for (const r of rows) {
      e.principals.set(r.automationId, r.principalId);
      e.names.set(r.automationId, r.name);
    }
    // Once a running engine holds the own alarm's state it hears each change one by one (`#alarmChanged`): the newest
    // state here would make it miss the change it is about to hear. Until then (the alarm just switched on) it takes
    // this one.
    const fresh = (c: ResolvedHouseCapability) =>
      c.liveState && !(e.started && c.ownAlarm && e.seen.has(capKey(c.info.deviceId, c.info.capabilityId)));
    e.engine.syncCapabilities(
      [...catalog.capabilities.values()].map((c) => ({
        info: c.info,
        ...(fresh(c) && c.liveState ? { state: c.liveState } : {}),
      })),
    );
    for (const c of catalog.capabilities.values())
      if (fresh(c) && c.liveState) {
        const key = capKey(c.info.deviceId, c.info.capabilityId);
        e.seen.set(key, JSON.stringify(c.liveState));
        if (pressFromState(c.info.engine)) {
          const pressed = c.liveState.lastPressedAt;
          const pressedMs = pressed ? Date.parse(pressed) : Number.NaN;
          const prevFired = e.lastPressFiredAt.get(key);
          if (Number.isFinite(pressedMs)) {
            if (prevFired === undefined || pressedMs > prevFired) e.lastPressFiredAt.set(key, pressedMs);
          } else if (prevFired === undefined && c.liveState.available) {
            e.lastPressFiredAt.set(key, 0);
          }
        }
      }
    e.engine.syncScenes([...catalog.scenes.values()]);
    e.engine.syncSequences([...catalog.sequences.values()]);
    e.engine.syncHelpers([...catalog.helpers.values()].map((h) => h.definition));
    e.engine.syncPresence(catalog.presence);
    const [spot, timeZone] = await Promise.all([this.#spotOf(burrowId), this.#timeZoneOf(burrowId)]);
    e.engine.setTimeZone(timeZone);
    e.engine.setSpot(spot);
    e.engine.setHouseClimateLimits(catalog.houseClimateLimits, catalog.houseTempUnit);
    e.engine.syncAutomations(mine.map((r) => this.#entry(r, true)));
    if (!e.started) {
      // A change made while the catalog was read, before there was an engine to hear it: the alarm as it is now.
      this.#takeOwnAlarmNow(burrowId, e);
      e.started = true;
      const deadlines = await this.services.db
        .select({ deadline: houseAutomationDeadlines.deadline })
        .from(houseAutomationDeadlines)
        .where(eq(houseAutomationDeadlines.houseId, catalog.houseId));
      for (const d of deadlines) e.deadlines.set(d.deadline.id, d.deadline);
      e.engine.setServerConnected(true);
      // Overdue valves and sirens are switched off first.
      await e.engine.start({
        deadlines: deadlines.map((d) => d.deadline),
        helperStates: Object.fromEntries([...catalog.helpers].map(([id, h]) => [id, h.state])),
        scheduleAnchors: catalog.scheduleAnchors,
        alarmFiringStartedAt: catalog.alarmFiringStartedAtMs,
        ...(catalog.lastActiveAtMs !== null ? { lastActiveAt: catalog.lastActiveAtMs } : {}),
      });
    }
  }

  #newEngine(burrowId: string, catalog: HouseAutomationCatalog): ServerEngine {
    const runs = new HouseRunRecorder();
    const e: ServerEngine = {
      runs,
      catalog,
      seen: new Map(),
      lastPressFiredAt: new Map(),
      principals: new Map(),
      names: new Map(),
      deadlines: new Map(),
      started: false,
      engine: null as unknown as HouseAutomationEngine,
    };
    const host: HouseAutomationHost = {
      executeCapabilityAction: (req) => this.#act(e, req),
      emitNotice: (notice) => this.#serverNotice(burrowId, e, notice),
      runForeignStep: (req) => this.#foreignStep(burrowId, e, req),
      onDeadlineSet: (deadline) => {
        e.deadlines.set(deadline.id, deadline);
        this.#keep(burrowId, { setDeadline: deadline });
      },
      onDeadlineCleared: (deadlineId) => {
        const deadline = e.deadlines.get(deadlineId);
        e.deadlines.delete(deadlineId);
        this.#keep(burrowId, { clearDeadlineId: deadlineId });
        // The house service kept it with the action that turned the device on: it goes there too.
        const cap = deadline && e.catalog.capabilities.get(capKey(deadline.deviceId, deadline.capabilityId));
        if (!deadline || cap?.info.engine === 'native')
          this.#background('drop a switch-off time', async () => {
            await this.#houseRequest('automations.dropDeadline', { deadlineId });
          });
      },
      onScheduleAnchorSet: (key, anchor) => this.#keep(burrowId, { scheduleAnchor: { key, anchor } }),
      onAlarmFiringChanged: (at) => this.#keep(burrowId, { alarmFiringStartedAtMs: at }),
      onHelperChanged: (helperId, state, changedAt) => {
        void this.#serial(burrowId, () => this.#serverHelperChanged(burrowId, helperId, state, changedAt));
      },
      onRunEvent: (event) => this.#serverRunEvent(burrowId, e, event),
    };
    e.engine = new HouseAutomationEngine({
      clock: { now: () => this.services.clock().getTime() },
      timers: this.#timers,
      host,
    });
    return e;
  }

  async #act(
    e: ServerEngine,
    req: Parameters<HouseAutomationHost['executeCapabilityAction']>[0],
  ): ReturnType<HouseAutomationHost['executeCapabilityAction']> {
    const cap = e.catalog.capabilities.get(capKey(req.deviceId, req.capabilityId));
    if (!cap) return { outcome: 'failed', errorCode: 'no_entity' };
    if (cap.ownAlarm) return this.#actOnOwnAlarm(e, req);
    const svc = houseServiceFor(this.services);
    const engine = svc.engineFor(cap.info.engine);
    if (!engine) return { outcome: 'failed', errorCode: 'no_engine' };
    const health = svc.sourceHealthFor(cap.sourceId, cap.info.engine);
    if (health && !health.answering) return { outcome: 'failed', errorCode: 'not_answering' };
    const action =
      req.command.kind === 'set_temperature' && typeof req.context.resolvedTemperature === 'number'
        ? {
            ...req.command,
            temperature: req.context.resolvedTemperature,
            ...(cap.info.sourceTempUnit ? { unit: cap.info.sourceTempUnit } : {}),
          }
        : req.command;
    // A valve or siren turned on with a time limit: its switch-off time goes along to the house service.
    const deadline =
      cap.info.engine === 'native' && req.context.deadlineAt !== null && !req.context.isDeadlineShutoff
        ? [...e.deadlines.values()].find(
            (d) =>
              d.deviceId === req.deviceId &&
              d.capabilityId === req.capabilityId &&
              d.deadlineAt === req.context.deadlineAt,
          )
        : undefined;
    try {
      const res = await engine.act({
        sourceId: cap.sourceId,
        connectionId: cap.connectionId,
        expectedCallTarget: null,
        entityId: cap.entityId,
        externalId: cap.externalId,
        capabilityKind: cap.info.kind,
        capabilityMeta: cap.info.meta,
        doorKind: cap.info.meta.doorKind ?? null,
        name: cap.info.capabilityName,
        action,
        deviceClimateLimits: cap.info.deviceClimateLimits ?? null,
        houseClimateLimits: e.catalog.houseClimateLimits,
        isOwner: false,
        houseTempUnit: e.catalog.houseTempUnit,
        ...(cap.info.sourceTempUnit ? { sourceTempUnit: cap.info.sourceTempUnit } : {}),
        ...(deadline ? { deadline } : {}),
      });
      return { outcome: res.outcome, errorCode: res.errorCode, sourceContextId: res.haContextId };
    } catch {
      return { outcome: 'failed', errorCode: 'failed' };
    }
  }

  /**
   * A step on Whombat's own alarm. The alarm judges it by its own rules, as it does a person's: open sensors are left
   * out, the exit delay runs, and an arm it refuses is a failed step with the alarm's reason. Its log names the
   * automation.
   */
  async #actOnOwnAlarm(
    e: ServerEngine,
    req: Parameters<HouseAutomationHost['executeCapabilityAction']>[0],
  ): ReturnType<HouseAutomationHost['executeCapabilityAction']> {
    const command = req.command.kind === 'door' ? HouseAlarmCommand.safeParse(req.command.command) : null;
    if (!command?.success) return { outcome: 'failed', errorCode: 'unsupported' };
    const automationId = req.context.automationId;
    try {
      const res = await houseServiceFor(this.services).alarm.applyDoorCommand(
        e.catalog.burrowId,
        command.data,
        {
          kind: 'automation',
          principalId: null,
          name: (automationId && e.names.get(automationId)) || null,
          ...(automationId ? { automationId } : {}),
        },
      );
      return { outcome: res.outcome, errorCode: res.errorCode };
    } catch {
      return { outcome: 'failed', errorCode: 'failed' };
    }
  }

  /** Gives a starting engine the own alarm's state as the alarm holds it now. */
  #takeOwnAlarmNow(burrowId: string, e: ServerEngine): void {
    const cap = [...e.catalog.capabilities.values()].find((c) => c.ownAlarm);
    const running = cap ? houseServiceFor(this.services).alarm.runtimeStateFor(burrowId) : null;
    if (!cap || !running) return;
    const state = alarmRuntimeToCapabilityState(running);
    e.engine.upsertCapability(cap.info, state);
    e.seen.set(capKey(cap.info.deviceId, cap.info.capabilityId), JSON.stringify(state));
  }

  /**
   * Whombat's own alarm changed state: the server's engine hears each change, with the state it changed to (a quick
   * pending then triggered are two changes), and an automation that changed it isn't started by its own change.
   */
  #alarmChanged(burrowId: string, change: HouseAlarmChange): void {
    const e = this.#engines.get(burrowId);
    if (!e) return;
    const cap = [...e.catalog.capabilities.values()].find((c) => c.ownAlarm);
    if (!cap) return;
    const state = alarmRuntimeToCapabilityState(change.state);
    e.seen.set(capKey(cap.info.deviceId, cap.info.capabilityId), JSON.stringify(state));
    // Still starting: it only takes the state, so it starts from the alarm as it is.
    if (!e.started) {
      e.engine.upsertCapability(cap.info, state);
      return;
    }
    e.engine.onStateChange({
      deviceId: cap.info.deviceId,
      capabilityId: cap.info.capabilityId,
      state,
      originAutomationId: change.automationId,
    });
  }

  /**
   * Keeps one of the server engine's timers. Queued behind the burrow's work and never waited for: the engine calls
   * this from inside that work (its start switches overdue valves off), so waiting would wait on itself.
   */
  #keep(burrowId: string, input: Parameters<typeof houseAutomationServerState.apply>[2]): void {
    void this.#serial(burrowId, async () => {
      const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
      await this.services.pipeline.commit(houseAutomationServerState, input, { burrowId, actorId });
    });
  }

  #serverRunEvent(burrowId: string, e: ServerEngine, event: HouseAutomationRunEvent): void {
    const run = e.runs.apply(event);
    if (run?.finished) {
      const record = run.record;
      void this.#serial(burrowId, async () => {
        await this.#recordRun(burrowId, record, 'server');
        await this.#settle(burrowId);
      });
      return;
    }
    // A valve or siren that is off settles its alert when its deadline clears (`house.automation_server_state`).
    if (event.kind === 'deadline_enforced' && event.outcome !== 'done') {
      void this.#serial(burrowId, async () => {
        const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
        const deadline = (
          await this.services.db
            .select({ deadline: houseAutomationDeadlines.deadline })
            .from(houseAutomationDeadlines)
            .where(eq(houseAutomationDeadlines.id, event.deadlineId))
        )[0]?.deadline;
        await this.services.pipeline.commit(
          houseAutomationDeadlineAlert,
          {
            deadlineId: event.deadlineId,
            kindOfDeadline: event.kindOfDeadline,
            deviceId: event.deviceId,
            capabilityId: event.capabilityId,
            automationId: deadline?.automationId ?? null,
            resolved: false,
            at: event.at,
          },
          { burrowId, actorId },
        );
      });
    }
  }

  async #recordRun(
    burrowId: string,
    record: HouseServiceAutomationRunRecord,
    runner: 'house' | 'server',
  ): Promise<void> {
    if (!record.automationId || record.finishedAt === null) return;
    const actorId = await this.#principalOf(burrowId, record.automationId);
    if (!actorId) return;
    await this.services.pipeline.commit(
      houseAutomationRecordRun,
      { run: record, runner },
      { burrowId, actorId },
    );
  }

  async #principalOf(burrowId: string, automationId: string): Promise<string | null> {
    const known = this.#engines.get(burrowId)?.principals.get(automationId);
    if (known) return known;
    const [row] = await this.services.db
      .select({ principalId: automations.principalId })
      .from(automations)
      .where(and(eq(automations.id, automationId), eq(automations.burrowId, burrowId)));
    return row?.principalId ?? null;
  }

  #serverNotice(burrowId: string, _e: ServerEngine, notice: HouseAutomationNotice): void {
    void this.#serial(burrowId, () =>
      this.#postNotice(burrowId, {
        ownerKey: `${notice.runId}:${notice.occurredAt}`,
        automationId: notice.automationId as HouseServiceAutomationNoticeRecord['automationId'],
        sequenceId: notice.sequenceId,
        runId: notice.runId,
        occurredAt: notice.occurredAt,
        ...(notice.title ? { title: notice.title } : {}),
        message: notice.message,
        roomId: notice.roomId ?? null,
        severity: notice.severity,
        delayed: false,
      }),
    );
  }

  async #postNotice(burrowId: string, notice: HouseServiceAutomationNoticeRecord): Promise<void> {
    if (!notice.automationId) return;
    const actorId = await this.#principalOf(burrowId, notice.automationId);
    if (!actorId) return;
    await this.services.pipeline.commit(houseAutomationNotice, { notice }, { burrowId, actorId });
  }

  async #foreignStep(
    burrowId: string,
    e: ServerEngine,
    req: HouseForeignStepRequest,
  ): Promise<HouseForeignStepResult> {
    if (!req.automationId) return { outcome: 'failed', refusalCode: 'foreign_step_unsupported' };
    const actorId = await this.#principalOf(burrowId, req.automationId);
    if (!actorId) return { outcome: 'failed' };
    let said: {
      outcome: 'done' | 'failed' | 'refused' | 'waiting';
      code: string | null;
      approvalId: string | null;
    };
    try {
      const res = await this.services.pipeline.commit(
        houseAutomationForeignStep,
        {
          automationId: req.automationId,
          runId: req.runId,
          stepIndex: req.stepIndex,
          stepKind: req.stepKind,
          payload: req.payload,
        },
        { burrowId, actorId },
      );
      if (res.status !== 'ok') return { outcome: 'failed' };
      said = res.result;
    } catch {
      return { outcome: 'failed' };
    }
    if (said.outcome === 'refused')
      return {
        outcome: 'failed',
        refusalCode: said.code === 'foreign_house_action_refused' ? said.code : 'foreign_step_unsupported',
      };
    if (said.outcome !== 'waiting' || !said.approvalId)
      return { outcome: said.outcome === 'done' ? 'done' : 'failed' };
    const onDecline = (req.payload as { onDecline?: string }).onDecline === 'continue' ? 'continue' : 'stop';
    // A run stopped meanwhile (switched off, changed, moved to the house) waits no longer: the move waits on it.
    const live = () => e.engine.isRunLive(req.runId);
    const answer = await this.#approvalAnswer(said.approvalId, live);
    if (answer === 'approved') return { outcome: 'done' };
    if (answer === 'declined') return { outcome: onDecline === 'continue' ? 'done' : 'failed' };
    // Nobody reads a later answer: the card closes rather than wait for a yes that would do nothing.
    if (!this.#closed) {
      const approvalId = said.approvalId;
      const why = live() ? 'wait_ended' : 'run_stopped';
      void this.#serial(burrowId, async () => {
        await this.services.pipeline.commit(
          houseAutomationQuestionWithdrawn,
          { automationId: req.automationId as string, approvalId, why },
          { burrowId, actorId },
        );
      });
    }
    return { outcome: 'not_confirmed' };
  }

  /** The person's answer to a question a run waits on, read until it comes, the wait ends or the run stopped. */
  #approvalAnswer(approvalId: string, live: () => boolean): Promise<'approved' | 'declined' | 'none'> {
    const until = this.services.clock().getTime() + this.#approvalWaitMs;
    return new Promise((resolve) => {
      const look = async () => {
        if (this.#closed || !live()) return resolve('none');
        const [row] = await this.services.db
          .select({ state: approvals.state })
          .from(approvals)
          .where(eq(approvals.id, approvalId))
          .catch(() => []);
        if (row?.state === 'approved' || row?.state === 'declined') return resolve(row.state);
        if (!row || this.services.clock().getTime() >= until) return resolve('none');
        this.#timers.setTimeout(() => void look(), this.#approvalPollMs);
      };
      void look();
    });
  }

  /* Helpers, presence, the box's place ------------------------------------------------------------------------ */

  async #serverHelperChanged(
    burrowId: string,
    helperId: string,
    state: HouseHelperState,
    changedAt: number,
  ): Promise<void> {
    const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
    const res = await this.services.pipeline.commit(
      houseAutomationHelperSync,
      { helperId, state, changedAt },
      { burrowId, actorId },
    );
    if (res.status === 'ok' && res.result.applied)
      await this.#houseRequest('automations.helper', { helperId, state, changedAt });
  }

  /** The owner set a helper: both engines take the value. */
  async #helperChanged(burrowId: string, helperId: string): Promise<void> {
    const [row] = await this.services.db
      .select({ state: houseHelpers.state, changedAtMs: houseHelpers.changedAtMs })
      .from(houseHelpers)
      .where(and(eq(houseHelpers.id, helperId), eq(houseHelpers.burrowId, burrowId)));
    if (!row) return;
    this.#engines
      .get(burrowId)
      ?.engine.applyHelper({ helperId: helperId as never, state: row.state, changedAt: row.changedAtMs });
    await this.#houseRequest('automations.helper', {
      helperId,
      state: row.state,
      changedAt: row.changedAtMs,
    });
  }

  #spotOf(burrowId: string): Promise<HouseAutomationSpot | null> {
    return houseSpotOf(this.services.db, burrowId);
  }

  #timeZoneOf(burrowId: string): Promise<string> {
    return houseTimeZoneOf(this.services.db, burrowId);
  }

  /** A momentary native device event (button press, dimmer click, doorbell ring) with its exact kind. */
  #deviceEvent(sourceId: string, externalId: string, eventKind: string, atMs: number): void {
    for (const e of this.#engines.values()) {
      if (!e.started) continue;
      for (const cap of e.catalog.capabilities.values()) {
        if (cap.sourceId !== sourceId || cap.externalId !== externalId || cap.ownAlarm) continue;
        e.engine.onEvent({
          deviceId: cap.info.deviceId,
          capabilityId: cap.info.capabilityId,
          eventKind,
          at: atMs,
        });
      }
    }
  }

  /** A state the server engine should see: a source told us its states changed. */
  #stateChanged(sourceId: string): void {
    for (const e of this.#engines.values()) {
      if (!e.started) continue;
      const svc = houseServiceFor(this.services);
      for (const cap of e.catalog.capabilities.values()) {
        if (cap.sourceId !== sourceId || cap.ownAlarm) continue;
        const engine = svc.engineFor(cap.info.engine);
        const reading = engine?.stateOf(cap.sourceId, {
          externalId: cap.externalId,
          entityId: cap.entityId,
          kind: cap.info.kind,
          meta: cap.info.meta,
        });
        if (!reading) continue;
        const key = capKey(cap.info.deviceId, cap.info.capabilityId);
        const json = JSON.stringify(reading.state);
        const before = e.seen.get(key);
        if (before === json) continue;
        e.seen.set(key, json);
        // Native sources deliver momentary events directly with their exact kind via `#deviceEvent`, and Protect
        // delivers its own (rings as `'press'` and smart detections by kind) via `#engineEvent`, so only
        // bridge/polling sources (such as Home Assistant `event.*` / `button.*`) derive events from `lastPressedAt`.
        if (pressFromState(cap.info.engine)) {
          const pressed = reading.state.lastPressedAt;
          const pressedMs = pressed ? Date.parse(pressed) : Number.NaN;
          const lastFired = e.lastPressFiredAt.get(key);
          if (lastFired === undefined) {
            if (Number.isFinite(pressedMs)) {
              e.lastPressFiredAt.set(key, pressedMs);
            } else if (reading.state.available) {
              e.lastPressFiredAt.set(key, 0);
            }
          } else if (Number.isFinite(pressedMs) && pressedMs > lastFired) {
            e.lastPressFiredAt.set(key, pressedMs);
            e.engine.onEvent({
              deviceId: cap.info.deviceId,
              capabilityId: cap.info.capabilityId,
              eventKind: reading.state.lastEventKind ?? 'press',
              at: pressedMs,
              contextId: reading.contextId,
            });
          }
        }
        e.engine.onStateChange({
          deviceId: cap.info.deviceId,
          capabilityId: cap.info.capabilityId,
          state: reading.state,
          contextId: reading.contextId,
        });
      }
    }
  }

  /** A discrete capability event from an engine (e.g. Protect doorbell ring or smart detection). */
  #engineEvent(sourceId: string, event: HouseEngineEvent): void {
    for (const e of this.#engines.values()) {
      if (!e.started) continue;
      for (const cap of e.catalog.capabilities.values()) {
        if (cap.sourceId !== sourceId || cap.ownAlarm) continue;
        if (cap.externalId !== event.externalId) continue;
        e.engine.onEvent({
          deviceId: cap.info.deviceId,
          capabilityId: cap.info.capabilityId,
          eventKind: event.eventKind,
          at: event.at,
          ...(event.contextId !== undefined ? { contextId: event.contextId } : {}),
        });
      }
    }
  }

  /* The house service ----------------------------------------------------------------------------------------- */

  async #houseRequest<
    M extends
      | 'automations.upsert'
      | 'automations.remove'
      | 'automations.presence'
      | 'automations.helper'
      | 'automations.spot'
      | 'automations.runNow'
      | 'automations.ackRuns'
      | 'automations.ackNotices'
      | 'automations.dropDeadline'
      | 'automations.ackDeadlines',
  >(method: M, params: unknown) {
    const native = houseServiceFor(this.services).native;
    if (!native.isConfigured || !native.connected) return null;
    try {
      return await native.request(method, params, RPC_TIMEOUT_MS);
    } catch (err) {
      this.services.log.warn(
        { method, err: err instanceof Error ? err.message : String(err) },
        'house service automation request failed',
      );
      return null;
    }
  }

  /** The burrow whose house the house service serves: the one with native sources, else the first house. */
  async #houseBurrow(): Promise<string | null> {
    const [native] = await this.services.db
      .select({ burrowId: houseSources.burrowId })
      .from(houseSources)
      .where(eq(houseSources.engine, 'native'))
      .limit(1);
    if (native) return native.burrowId;
    const [first] = await this.services.db.select({ burrowId: houses.burrowId }).from(houses).limit(1);
    return first?.burrowId ?? null;
  }

  /**
   * Brings the house service fully in step: the automations it runs at their newest revision (it holds its triggers
   * until then), the ones it must drop, sequences, helpers, capabilities, the box's place and presence. What it kept
   * while the server was away comes back: finished runs, notices (marked with their time) and newer helper values.
   */
  syncHouseService(): Promise<void> {
    if (this.#houseSyncing) {
      // What changed may have been read before the change: one more sync after this one.
      this.#houseSyncAgain = true;
      return this.#houseSyncing;
    }
    const p = (async () => {
      do {
        this.#houseSyncAgain = false;
        await this.#syncHouseService();
      } while (this.#houseSyncAgain && !this.#closed);
    })().finally(() => {
      if (this.#houseSyncing === p) this.#houseSyncing = null;
    });
    this.#houseSyncing = p;
    return p;
  }

  async #syncHouseService(): Promise<void> {
    const native = houseServiceFor(this.services).native;
    if (!native.connected) return;
    const burrowId = await this.#houseBurrow();
    if (!burrowId) return;
    await this.#serial(burrowId, async () => {
      const catalog = await loadHouseAutomationCatalog(this.services.db, this.services, burrowId);
      if (!catalog) return;
      const rows = await this.#rows(burrowId);
      // Waiting for the next update, the house runs none: it drops what it has until the gate opens.
      const ready = await this.services.newerAutomations.houseAutomationsReady();
      const runs = ready ? rows.filter((r) => houseCopy(r.ownership) === 'run' && r.definition?.house) : [];
      const stops = rows.filter((r) => houseCopy(r.ownership) === 'stop');
      const [spot, timeZone] = await Promise.all([this.#spotOf(burrowId), this.#timeZoneOf(burrowId)]);
      // The server's switch-off times: those kept in Postgres and those its engine set a moment ago, whose save waits
      // behind this step. The house service drops a time it holds for the server only when neither lists it.
      const serverDeadlines = new Set(
        (
          await this.services.db
            .select({ id: houseAutomationDeadlines.id })
            .from(houseAutomationDeadlines)
            .where(eq(houseAutomationDeadlines.houseId, catalog.houseId))
        ).map((d) => d.id),
      );
      for (const id of this.#engines.get(burrowId)?.deadlines.keys() ?? []) serverDeadlines.add(id);
      const params: HouseServiceAutomationsSyncParams = {
        automations: runs.map((r) => this.#entry(r, true)),
        removedIds: stops.map((r) => r.automationId as HouseAutomationEntry['id']),
        sequences: [...catalog.sequences.values()],
        scenes: [...catalog.scenes.values()],
        capabilities: catalog.nativeMappings,
        helpers: [...catalog.helpers.values()],
        spot,
        timeZone,
        presence: catalog.presence,
        presenceVersion: catalog.presenceVersion,
        climateLimits: catalog.houseClimateLimits,
        tempUnit: catalog.houseTempUnit,
        serverDeadlineIds: [...serverDeadlines] as HouseAutomationDeadline['id'][],
      };
      let res: Awaited<ReturnType<typeof native.request<'automations.sync'>>>;
      try {
        res = await native.request('automations.sync', params, 30_000);
      } catch (err) {
        this.services.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'house service automation sync failed',
        );
        return;
      }
      this.#sentSpot = JSON.stringify({ spot, timeZone });
      this.#sentFacts = factsOf(catalog, ready);
      // Only what the answer changes is written: a sync that finds everything as it was commits nothing.
      const acked = async (r: AutomationRow, event: OwnershipEvent) => {
        if (nextOwnership(r.ownership, event as HouseAutomationOwnershipEvent, this.services.clock()))
          await this.#ownership(burrowId, r.automationId, event);
      };
      for (const r of runs) {
        const revision = res.ackRevisions[r.automationId];
        if (revision !== undefined) await acked(r, { kind: 'house_ack', revision, stopped: false });
      }
      for (const r of stops)
        await acked(r, {
          kind: 'house_ack',
          revision: r.ownership.revision,
          stopped: res.stoppedIds.includes(r.automationId as HouseAutomationEntry['id']),
        });
      // Helper values the house changed while the server was away: newest wins.
      const smartHome = await smartHomePrincipal.ensure(this.services, burrowId);
      for (const [helperId, state] of Object.entries(res.helpers)) {
        const out = await this.services.pipeline.commit(
          houseAutomationHelperSync,
          { helperId, state, changedAt: state.changedAt },
          { burrowId, actorId: smartHome },
        );
        if (out.status === 'ok' && out.result.applied)
          this.#engines
            .get(burrowId)
            ?.engine.applyHelper({ helperId: helperId as never, state, changedAt: state.changedAt });
      }
      // Finished runs from while the server was away, a page at a time until none is left.
      let page = res.unsyncedRuns;
      for (let n = 0; n < MAX_RUN_PAGES && page.length; n++) {
        const done: string[] = [];
        for (const run of page) {
          if (run.finishedAt === null) continue;
          await this.#recordRun(burrowId, run, 'house');
          done.push(run.runId);
        }
        if (!done.length) break;
        page = (await this.#houseRequest('automations.ackRuns', { runIds: done, page: true }))?.next ?? [];
      }
      // The latest notice of each automation from while the server was away, marked with its time.
      const latest = new Map<string, HouseServiceAutomationNoticeRecord>();
      for (const n of res.pendingNotices) {
        const key = n.automationId ?? n.ownerKey;
        const kept = latest.get(key);
        if (!kept || kept.occurredAt <= n.occurredAt) latest.set(key, n);
      }
      for (const n of latest.values()) await this.#postNotice(burrowId, { ...n, delayed: true });
      if (res.pendingNotices.length)
        await this.#houseRequest('automations.ackNotices', {
          ownerKeys: res.pendingNotices.map((n) => n.ownerKey),
        });
      await this.#settle(burrowId, catalog);
    });
  }

  /** What the house service says about its automations while connected. */
  async handlePush(push: HouseServiceAutomationPush): Promise<void> {
    switch (push.event) {
      case 'automation_run': {
        const burrowId = await this.#burrowOfAutomation(push.run.automationId);
        if (!burrowId) {
          if (push.run.finishedAt !== null)
            await this.#houseRequest('automations.ackRuns', { runIds: [push.run.runId] });
          return;
        }
        await this.#serial(burrowId, async () => {
          await this.#recordRun(burrowId, push.run, 'house');
          if (push.run.finishedAt !== null)
            await this.#houseRequest('automations.ackRuns', { runIds: [push.run.runId] });
          // A run that ended may be what a turn-off or a move waited for.
          await this.#settle(burrowId);
        });
        return;
      }
      case 'automation_notice': {
        const burrowId = await this.#burrowOfAutomation(push.notice.automationId);
        if (burrowId) await this.#serial(burrowId, () => this.#postNotice(burrowId, push.notice));
        await this.#houseRequest('automations.ackNotices', { ownerKeys: [push.notice.ownerKey] });
        return;
      }
      case 'automation_helper': {
        const burrowId = await this.#houseBurrow();
        if (!burrowId) return;
        await this.#serial(burrowId, async () => {
          const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
          const res = await this.services.pipeline.commit(
            houseAutomationHelperSync,
            { helperId: push.helperId, state: push.state, changedAt: push.changedAt },
            { burrowId, actorId },
          );
          if (res.status === 'ok' && res.result.applied)
            this.#engines
              .get(burrowId)
              ?.engine.applyHelper({ helperId: push.helperId, state: push.state, changedAt: push.changedAt });
        });
        return;
      }
      case 'automation_deadline_failed': {
        const burrowId = await this.#houseBurrow();
        if (!burrowId) return;
        await this.#serial(burrowId, async () => {
          const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
          await this.services.pipeline.commit(
            houseAutomationDeadlineAlert,
            {
              deadlineId: push.deadlineId,
              kindOfDeadline: push.kindOfDeadline,
              deviceId: push.deviceId,
              capabilityId: push.capabilityId,
              automationId: push.automationId,
              resolved: push.resolved ?? false,
              at: push.at,
            },
            { burrowId, actorId },
          );
          await this.#houseRequest('automations.ackDeadlines', { deadlineIds: [push.deadlineId] });
        });
      }
    }
  }

  async #burrowOfAutomation(automationId: string | null): Promise<string | null> {
    if (!automationId) return null;
    const [row] = await this.services.db
      .select({ burrowId: automations.burrowId })
      .from(automations)
      .where(eq(automations.id, automationId));
    return row?.burrowId ?? null;
  }

  /** Runs a house automation now, in whichever engine runs it. */
  async runNow(burrowId: string, automationId: string): Promise<boolean> {
    const [row] = await this.services.db
      .select()
      .from(houseAutomations)
      .where(and(eq(houseAutomations.automationId, automationId), eq(houseAutomations.burrowId, burrowId)));
    if (!row) return false;
    if (serverRuns(row)) {
      await this.settle(burrowId);
      return (
        this.#engines.get(burrowId)?.engine.triggerAutomation(automationId, { skipConditions: true }) ?? false
      );
    }
    if (houseCopy(row) === 'run') {
      const res = await this.#houseRequest('automations.runNow', { automationId });
      return res?.started ?? false;
    }
    return false;
  }

  /* The sweep ------------------------------------------------------------------------------------------------- */

  /**
   * Every 30 seconds: placement decided again (a device moved to another engine), an automation its devices no longer
   * allow switched off (seen at two sweeps in a row) and one Whombat switched off for that switched on again once they
   * do, the box's place sent when it moved, the owner told about a turn-off the house service hasn't confirmed in two
   * minutes, both engines settled. Each burrow's house is read once a sweep.
   */
  async sweep(): Promise<void> {
    await this.#sayReady();
    // A deleted automation's valve may still have to go off: its burrow is visited for its kept deadline too.
    const burrowIds = [
      ...new Set([
        ...(
          await this.services.db
            .selectDistinct({ burrowId: houseAutomations.burrowId })
            .from(houseAutomations)
        ).map((r) => r.burrowId),
        ...(
          await this.services.db
            .selectDistinct({ burrowId: houseAutomationDeadlines.burrowId })
            .from(houseAutomationDeadlines)
        ).map((r) => r.burrowId),
      ]),
    ];
    const houseBurrow = await this.#houseBurrow();
    const connected = houseServiceFor(this.services).native.connected;
    if (houseBurrow) {
      const [spot, timeZone] = await Promise.all([this.#spotOf(houseBurrow), this.#timeZoneOf(houseBurrow)]);
      const json = JSON.stringify({ spot, timeZone });
      if (json !== this.#sentSpot && connected) {
        if (await this.#houseRequest('automations.spot', { spot, timeZone })) this.#sentSpot = json;
      }
      const houseEngine = this.#engines.get(houseBurrow)?.engine;
      houseEngine?.setTimeZone(timeZone);
      houseEngine?.setSpot(spot);
    }
    const now = this.services.clock().getTime();
    let houseCatalog: HouseAutomationCatalog | null | undefined;
    for (const burrowId of burrowIds) {
      await this.#serial(burrowId, async () => {
        const catalog = await loadHouseAutomationCatalog(this.services.db, this.services, burrowId);
        if (burrowId === houseBurrow) houseCatalog = catalog;
        if (!catalog) return;
        await this.#sweepBurrow(burrowId, catalog, now);
        await this.#settle(burrowId, catalog);
      });
    }
    // The house service checks every action against what it was told of each device (read-only, a door, everyday,
    // the watering and siren limits, the climate limits, whether it is there): changed facts are sent again, and so
    // is a release gate that closed or opened since. Outside the burrow's step, which the sync takes itself.
    if (houseBurrow && connected && this.#sentFacts !== null) {
      const catalog =
        houseCatalog === undefined
          ? await loadHouseAutomationCatalog(this.services.db, this.services, houseBurrow)
          : houseCatalog;
      const ready = await this.services.newerAutomations.houseAutomationsReady();
      if (catalog && factsOf(catalog, ready) !== this.#sentFacts) await this.syncHouseService();
    }
  }

  async #sweepBurrow(burrowId: string, catalog: HouseAutomationCatalog, now: number): Promise<void> {
    const rows = await this.#rows(burrowId);
    const refusedBefore = this.#refusedOnce.get(burrowId) ?? new Set<string>();
    const refusedNow = new Set<string>();
    for (const row of rows) {
      const program = row.definition?.house;
      if (program && !row.deletedAt) {
        const placed = placeHouseProgram(program, catalog);
        // One that may no longer run (a device made read-only, marked a door): switched off, not left running, once
        // the next sweep still sees it. Meanwhile both engines refuse the action itself.
        if (row.published && refusedBySafetyRules(placed)) {
          refusedNow.add(row.automationId);
          if (refusedBefore.has(row.automationId))
            await this.services.pipeline.commit(
              houseAutomationNotAllowed,
              { automationId: row.automationId },
              { burrowId, actorId: row.principalId },
            );
          continue;
        }
        // One Whombat switched off for that, now allowed again: back on as it was. One its person switched off
        // stays off (their change cleared the reason).
        if (!row.published && row.offReason !== null && placed.ok) {
          await this.services.pipeline.commit(
            houseAutomationAllowedAgain,
            { automationId: row.automationId },
            { burrowId, actorId: row.principalId },
          );
          continue;
        }
        if (
          placed.ok &&
          (placed.runner !== row.ownership.targetRunner ||
            placed.reasons.join() !== row.ownership.placementReasons.join())
        )
          await this.#ownership(burrowId, row.automationId, {
            kind: 'placed',
            target: placed.runner,
            reasons: placed.reasons,
          });
      }
      const o = row.ownership;
      if (
        o.state === 'turning_off' &&
        o.turningOffNotifiedAt === null &&
        o.pendingSince !== null &&
        now - o.pendingSince.getTime() >= this.#turningOffNoticeMs &&
        !houseServiceFor(this.services).native.connected
      ) {
        await this.services.pipeline.commit(
          houseAutomationTurningOffNotice,
          { automationId: row.automationId },
          { burrowId, actorId: row.principalId },
        );
      }
    }
    this.#refusedOnce.set(burrowId, refusedNow);
    if (this.#engines.get(burrowId)?.started) await this.#keepNow(burrowId, now);
  }

  /** The server engine was active now: after a restart, schedules missed since then are reported, not run. */
  async #keepNow(burrowId: string, now: number): Promise<void> {
    const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
    await this.services.pipeline.commit(
      houseAutomationServerState,
      { lastActiveAtMs: now },
      { burrowId, actorId },
    );
  }
}

const instances = new WeakMap<Services, HouseAutomationsService>();

/** The server's house automation service (one per `Services`). */
export function houseAutomationsFor(services: Services): HouseAutomationsService {
  let svc = instances.get(services);
  if (!svc) {
    svc = new HouseAutomationsService(services);
    instances.set(services, svc);
  }
  return svc;
}

/** Tests only: a service with short waits and driven timers. */
export function setHouseAutomationsForTest(services: Services, svc: HouseAutomationsService): void {
  instances.get(services)?.close();
  instances.set(services, svc);
}
