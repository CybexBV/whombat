// Setup sessions in the house service: a definition's setup that makes a new instance, a running `single` instance's
// setup that adds a device to it, setup files that arrive in pieces, and setting up an existing hub again to repair it.
// Every turn has a time limit, so a setup never keeps the server waiting past what it was told.
import { createHash, randomBytes } from 'node:crypto';
import {
  capSetupStepWait,
  HOUSE_SERVICE_FILE_MAX_BYTES,
  HOUSE_SETUP_BEGIN_MS,
  type HouseIntegrationId,
  type HouseNativeFound,
  type HouseSetupAnswer,
  type HouseSetupStep,
  type HouseSetupTurn,
  houseSetupTurnLimitMs,
} from '@whombat/core';
import type {
  AnyIntegration,
  InstanceSetupResult,
  IntegrationContext,
  IntegrationInstance,
  SetupResult,
} from '../integrations/integration.js';
import type { HouseStore, StoredInstance } from '../store/store.js';
import {
  type BuildContextOptions,
  cleanupStagingDataDir,
  clearStagingDataDirs,
  createStagingDataDir,
  errorText,
  promoteStagingDataDir,
  settleWithin,
  TIMED_OUT,
} from './context.js';
import { createStagingStore, HouseHostError, type HouseLogger, type StagingStore } from './helpers.js';

// The server ends a setup sooner (15 minutes without a turn, 2 minutes after its session went) and keeps one whose
// file is still on its way to the box; this ends a setup whose server went away.
const SETUP_TTL_MS = 60 * 60 * 1000;
const MAX_ACTIVE_SETUPS = 32;

/** What a setup needs of a running instance. */
export interface SetupTarget {
  readonly stored: StoredInstance;
  readonly generation: number;
  readonly controller: AbortController | null;
  readonly instance: IntegrationInstance | null;
}

/** What setups need from the host that runs the instances. */
export interface SetupHost {
  readonly store: HouseStore;
  readonly log: HouseLogger;
  now(): number;
  paused(): boolean;
  integration(id: HouseIntegrationId): AnyIntegration | undefined;
  isSingle(def: AnyIntegration): boolean;
  target(instanceId: string): SetupTarget | undefined;
  /** The integration's own listener ports: the same for its setups and every instance. */
  listenerPorts(def: AnyIntegration): number[];
  buildContext(signal: AbortSignal, scope: string, opts: BuildContextOptions): IntegrationContext;
  /** Stores an instance's whole new config now (an added device, a repair); false when it couldn't. */
  saveConfig(instanceId: string, def: AnyIntegration, config: unknown): boolean;
  /** Stores a config update still waiting in its window, so "done" means stored. */
  flushConfig(instanceId: string): void;
  /** A new instance was stored: run it without making the setup wait for it to start. */
  added(stored: StoredInstance): void;
  /** An instance was set up again: restart it with its new config without making the setup wait. */
  repaired(instanceId: string): void;
}

export interface HouseSetupsOptions {
  ttlMs?: number;
  /** Test override of the first turn's limit (defaults to 30 s). */
  beginLimitMs?: number;
  /** Test override of a turn's limit (defaults to the step's own). */
  turnLimitMs?: (step: HouseSetupStep | null) => number;
}

interface PartialFile {
  size: number;
  received: number;
  bytes: Buffer;
}

interface ActiveSetup {
  setupId: string;
  integration: AnyIntegration;
  state: unknown;
  /** The step the person is answering now (null before the first turn answers). */
  step: HouseSetupStep | null;
  controller: AbortController;
  unlinkRuntimeAbort: (() => void) | null;
  expiryTimer: NodeJS.Timeout | null;
  stagingStore: StagingStore;
  stagingDataDir: string | null;
  /** Set when the turns go to a running `single` instance (adding a device), not to a new instance. */
  targetInstanceId: string | null;
  targetGeneration: number | null;
  /** Set when a definition's setup found an existing instance with the same `uniqueKey`: repair waits on the owner. */
  pendingRepair: { instanceId: string; config: unknown } | null;
  /** The socket peer that began it (the server); null when begun outside the socket. */
  owner: string | null;
  expiresAt: number;
  busy: boolean;
  file: PartialFile | null;
}

type DefinitionDone = Extract<SetupResult<unknown>, { kind: 'done' }>;
type InstanceDone = Extract<InstanceSetupResult, { kind: 'done' }>;

function errorTurn(setupId: string, errorCode: 'already_set_up' | 'timed_out' | 'failed'): HouseSetupTurn {
  return { kind: 'error', setupId, errorCode, detail: null, step: null };
}

export class HouseSetups {
  readonly #host: SetupHost;
  readonly #setups = new Map<string, ActiveSetup>();
  readonly #ttlMs: number;
  readonly #beginLimitMs: number;
  readonly #turnLimitMs: (step: HouseSetupStep | null) => number;
  /** The one setup allowed to hold a file in pieces at a time, so memory stays bounded. */
  #fileHolder: ActiveSetup | null = null;

  constructor(host: SetupHost, options: HouseSetupsOptions = {}) {
    this.#host = host;
    clearStagingDataDirs(host.store.stateDir);
    this.#ttlMs = options.ttlMs ?? SETUP_TTL_MS;
    this.#beginLimitMs = options.beginLimitMs ?? HOUSE_SETUP_BEGIN_MS;
    this.#turnLimitMs = options.turnLimitMs ?? houseSetupTurnLimitMs;
  }

  get size(): number {
    return this.#setups.size;
  }

  async begin(
    params: {
      integration: HouseIntegrationId;
      found: HouseNativeFound | null;
      host: string | null;
    },
    owner: string | null = null,
  ): Promise<HouseSetupTurn> {
    this.#pruneExpired();
    const def = this.#host.integration(params.integration);
    if (!def) {
      throw new HouseHostError('integration_not_found', `Unknown integration: ${params.integration}`);
    }
    // A restored box stays paused until the owner releases it: nothing new is set up meanwhile.
    if (this.#host.paused()) {
      throw new HouseHostError('paused', 'The house service is paused.');
    }
    this.#makeRoom();
    const setupId = `hst_${randomBytes(9).toString('base64url')}`;

    // A `single` integration has one instance per box: once it exists, a setup adds a device to it; while its first
    // setup runs, a second one is refused.
    if (this.#host.isSingle(def)) {
      const existing = this.#host.store.listInstances().find((inst) => inst.integration === def.id);
      if (existing) return this.#beginOnInstance(setupId, def, existing.id, params, owner);
      const running = [...this.#setups.values()].some(
        (s) => s.integration.id === def.id && s.targetInstanceId === null,
      );
      if (running) return errorTurn(setupId, 'already_set_up');
    }

    const active = this.#open(setupId, def, null, null, owner);
    try {
      active.stagingDataDir = def.network.serial
        ? createStagingDataDir(this.#host.store.stateDir, setupId)
        : null;
      const ctx = this.#context(active);
      return await this.#turn(
        active,
        Promise.resolve().then(() => def.beginSetup(ctx, { found: params.found, host: params.host })),
        this.#beginLimitMs,
      );
    } catch (err) {
      return this.#failed(active, err);
    }
  }

  async #beginOnInstance(
    setupId: string,
    def: AnyIntegration,
    instanceId: string,
    params: { found: HouseNativeFound | null; host: string | null },
    owner: string | null,
  ): Promise<HouseSetupTurn> {
    const target = this.#host.target(instanceId);
    const instance = target?.instance;
    if (!target?.stored.enabled || !instance?.beginSetup) return errorTurn(setupId, 'already_set_up');
    const active = this.#open(setupId, def, instanceId, target.generation, owner);
    // The instance stopping ends its setups: close any pairing window with it.
    const rtSignal = target.controller?.signal ?? null;
    if (rtSignal) {
      const onStop = () => active.controller.abort();
      if (rtSignal.aborted) active.controller.abort();
      else {
        rtSignal.addEventListener('abort', onStop, { once: true });
        active.unlinkRuntimeAbort = () => rtSignal.removeEventListener('abort', onStop);
      }
    }
    const begin = instance.beginSetup;
    try {
      return await this.#turn(
        active,
        Promise.resolve().then(() =>
          begin.call(instance, { found: params.found, host: params.host }, active.controller.signal),
        ),
        this.#beginLimitMs,
      );
    } catch (err) {
      return this.#failed(active, err);
    }
  }

  async continue(params: { setupId: string; answer: HouseSetupAnswer }): Promise<HouseSetupTurn> {
    this.#pruneExpired();
    const active = this.#active(params.setupId);
    if (active.busy) throw new HouseHostError('busy', 'That setup turn is already in progress.');
    if (active.file) {
      // An answer that skips the pieces already sent drops them.
      this.#dropFile(active);
    }
    return this.#answer(active, params.answer);
  }

  async #answer(active: ActiveSetup, answer: HouseSetupAnswer): Promise<HouseSetupTurn> {
    if (this.#host.paused()) {
      this.#end(active);
      throw new HouseHostError('paused', 'The house service is paused.');
    }
    if (active.pendingRepair) {
      if (answer.kind !== 'confirm') {
        throw new HouseHostError('bad_request', 'Confirm whether to set it up again.');
      }
      return this.#repair(active, answer.confirmed);
    }
    try {
      let work: Promise<SetupResult<unknown> | InstanceSetupResult>;
      if (active.targetInstanceId !== null) {
        const target = this.#host.target(active.targetInstanceId);
        const instance = target?.instance;
        const cont = instance?.continueSetup;
        if (!cont || target?.generation !== active.targetGeneration) {
          this.#end(active);
          throw new HouseHostError(
            'setup_not_found',
            'That integration restarted or stopped while setup was in progress.',
          );
        }
        work = Promise.resolve().then(() =>
          cont.call(instance, active.state, answer, active.controller.signal),
        );
      } else {
        const ctx = this.#context(active);
        work = Promise.resolve().then(() => active.integration.continueSetup(ctx, active.state, answer));
      }
      return await this.#turn(active, work, this.#turnLimitMs(active.step));
    } catch (err) {
      return this.#failed(active, err);
    }
  }

  /** Runs one turn within its limit. A turn past it ends the setup (closing any window it opened). */
  async #turn(
    active: ActiveSetup,
    work: Promise<SetupResult<unknown> | InstanceSetupResult>,
    limitMs: number,
  ): Promise<HouseSetupTurn> {
    active.busy = true;
    this.#armExpiry(active);
    try {
      const result = await settleWithin(work, limitMs);
      if (result === TIMED_OUT) {
        this.#host.log.warn('integration setup turn ran past its time', {
          integration: active.integration.id,
          step: active.step?.kind ?? 'begin',
        });
        this.#end(active);
        return errorTurn(active.setupId, 'timed_out');
      }
      return await this.#finish(active, result);
    } finally {
      active.busy = false;
    }
  }

  /** An integration that throws in setup ends its setup with "failed"; a host refusal goes to the server as is. */
  #failed(active: ActiveSetup, err: unknown): HouseSetupTurn {
    this.#end(active);
    if (err instanceof HouseHostError) throw err;
    this.#host.log.warn('integration setup failed', {
      integration: active.integration.id,
      err: errorText(err),
    });
    return errorTurn(active.setupId, 'failed');
  }

  async #finish(
    active: ActiveSetup,
    result: SetupResult<unknown> | InstanceSetupResult,
  ): Promise<HouseSetupTurn> {
    // Cancelled, expired or its instance stopped while the turn ran: nothing it answered may take effect.
    if (active.controller.signal.aborted) {
      this.#end(active);
      throw new HouseHostError('setup_not_found', 'That setup was cancelled.');
    }
    const { setupId } = active;
    if (result.kind === 'step') {
      // A longer wait than one turn may take would be cut off on its way to the app: the person gets the longest.
      const step = capSetupStepWait(result.step);
      active.state = result.state;
      active.step = step;
      return { kind: 'step', setupId, step, ...(result.words ? { words: result.words } : {}) };
    }
    if (result.kind === 'error') {
      const step = capSetupStepWait(result.step);
      if (step !== null) {
        active.state = result.state;
        active.step = step;
      } else {
        this.#end(active);
      }
      return {
        kind: 'error',
        setupId,
        errorCode: result.errorCode,
        ...(result.hintKey !== undefined ? { hintKey: result.hintKey } : {}),
        ...(result.words ? { words: result.words } : {}),
        detail: result.detail ? result.detail.slice(0, 300) : null,
        step,
      };
    }
    if (active.targetInstanceId !== null) {
      return this.#instanceDone(active, active.targetInstanceId, result as InstanceDone);
    }
    return this.#definitionDone(active, result as DefinitionDone);
  }

  #instanceDone(active: ActiveSetup, instanceId: string, result: InstanceDone): HouseSetupTurn {
    this.#end(active);
    // The instance's new config (a device added to its network) is stored before "done" goes out.
    if (result.config !== null && result.config !== undefined) {
      if (!this.#host.saveConfig(instanceId, active.integration, result.config)) {
        throw new HouseHostError('internal', 'Could not store the integration’s new settings.');
      }
    } else {
      this.#host.flushConfig(instanceId);
    }
    const stored = this.#host.target(instanceId)?.stored ?? this.#host.store.getInstance(instanceId);
    return {
      kind: 'done',
      setupId: active.setupId,
      instanceId,
      title: (result.title || stored?.title || active.integration.id).slice(0, 120),
    };
  }

  async #definitionDone(active: ActiveSetup, result: DefinitionDone): Promise<HouseSetupTurn> {
    const def = active.integration;
    const parsed = def.configSchema.safeParse(result.config);
    if (!parsed.success) {
      this.#end(active);
      this.#host.log.warn('integration setup finished with settings that don’t fit its schema', {
        integration: def.id,
      });
      return errorTurn(active.setupId, 'failed');
    }
    const uniqueKey = result.uniqueKey.slice(0, 200);
    const existing = this.#host.store.getInstanceByUniqueKey(def.id, uniqueKey);
    if (existing) {
      // The same hub again: the server asks the owner whether to set it up again (a new address, a new key).
      active.pendingRepair = { instanceId: existing.id, config: parsed.data };
      active.state = null;
      active.step = {
        kind: 'confirm',
        stepKey: 'house.repair_confirm',
        title: existing.title,
        instanceId: existing.id,
      };
      return { kind: 'step', setupId: active.setupId, step: active.step };
    }
    if (
      this.#host.isSingle(def) &&
      this.#host.store.listInstances().some((inst) => inst.integration === def.id)
    ) {
      this.#end(active);
      return errorTurn(active.setupId, 'already_set_up');
    }

    const stored = this.#host.store.createInstance({
      id: `hin_${randomBytes(9).toString('base64url')}`,
      integration: def.id,
      configVersion: def.configVersion,
      config: parsed.data,
      title: result.title.slice(0, 120),
      uniqueKey,
      enabled: true,
    });
    await this.#keepStagedKeys(active, stored.id);
    promoteStagingDataDir(this.#host.store, stored.id, active.stagingDataDir);
    this.#end(active);
    this.#host.added(stored);
    return { kind: 'done', setupId: active.setupId, instanceId: stored.id, title: stored.title };
  }

  /**
   * Repair by setting up again: the new settings replace the instance's config and it restarts, keeping its id,
   * devices, data folder and stored keys (keys the new pairing wrote replace those of the same name).
   */
  async #repair(active: ActiveSetup, confirmed: boolean): Promise<HouseSetupTurn> {
    const repair = active.pendingRepair;
    if (!repair || !confirmed) {
      this.#end(active);
      return errorTurn(active.setupId, 'already_set_up');
    }
    const stored = this.#host.store.getInstance(repair.instanceId);
    if (!stored) {
      this.#end(active);
      throw new HouseHostError('instance_not_found', `Unknown instance: ${repair.instanceId}`);
    }
    await this.#keepStagedKeys(active, stored.id);
    this.#end(active);
    if (!this.#host.saveConfig(stored.id, active.integration, repair.config)) {
      throw new HouseHostError('internal', 'Could not store the repaired settings.');
    }
    this.#host.repaired(stored.id);
    return { kind: 'done', setupId: active.setupId, instanceId: stored.id, title: stored.title };
  }

  async #keepStagedKeys(active: ActiveSetup, instanceId: string): Promise<void> {
    if (active.stagingStore.entries.size === 0) return;
    const persisted = this.#host.store.instanceStore(instanceId);
    for (const [key, value] of active.stagingStore.entries) {
      await persisted.set(key, value);
    }
  }

  cancel(setupId: string): { cancelled: boolean } {
    const active = this.#setups.get(setupId);
    if (!active) return { cancelled: false };
    this.#end(active);
    return { cancelled: true };
  }

  /** Ends the setups that add devices to `instanceId` (it stopped or restarts). */
  endForInstance(instanceId: string): void {
    for (const active of [...this.#setups.values()]) {
      if (active.targetInstanceId === instanceId) this.#end(active);
    }
  }

  /** Ends the setups `owner` began: the peer went, so nobody can finish them (a server restart forgets its own). */
  endForOwner(owner: string): void {
    for (const active of [...this.#setups.values()]) {
      if (active.owner === owner) this.#end(active);
    }
  }

  /** Ends every setup (the service pauses or stops), closing any window they opened. */
  endAll(): void {
    for (const active of [...this.#setups.values()]) this.#end(active);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Setup files in pieces
  // -------------------------------------------------------------------------------------------------------------

  /** Takes one piece of the file the current step asks for, in order from offset 0. */
  file(params: { setupId: string; size: number; offset: number; bytesBase64: string }): { received: number } {
    this.#pruneExpired();
    const active = this.#active(params.setupId);
    if (active.busy) throw new HouseHostError('busy', 'That setup turn is already in progress.');
    const step = active.step;
    if (step?.kind !== 'file') {
      throw new HouseHostError('bad_request', 'This setup step doesn’t take a file.');
    }
    if (params.size > Math.min(step.maxBytes, HOUSE_SERVICE_FILE_MAX_BYTES)) {
      throw new HouseHostError('bad_request', 'That file is larger than this step takes.');
    }
    if (params.offset === 0) {
      if (this.#fileHolder && this.#fileHolder !== active) {
        throw new HouseHostError('busy', 'Another setup is receiving a file.');
      }
      active.file = { size: params.size, received: 0, bytes: Buffer.alloc(params.size) };
      this.#fileHolder = active;
    }
    const file = active.file;
    if (!file || file.size !== params.size || params.offset !== file.received) {
      throw new HouseHostError('bad_request', 'File pieces must arrive in order.');
    }
    const piece = Buffer.from(params.bytesBase64, 'base64');
    if (piece.length === 0 || file.received + piece.length > file.size) {
      this.#dropFile(active);
      throw new HouseHostError('bad_request', 'That piece doesn’t fit the file.');
    }
    piece.copy(file.bytes, file.received);
    file.received += piece.length;
    this.#armExpiry(active);
    return { received: file.received };
  }

  /** The file is whole: checks its sha256 and answers the file step with it. */
  async fileDone(params: { setupId: string; name: string; sha256: string }): Promise<HouseSetupTurn> {
    this.#pruneExpired();
    const active = this.#active(params.setupId);
    if (active.busy) throw new HouseHostError('busy', 'That setup turn is already in progress.');
    const file = active.file;
    if (!file || file.received !== file.size) {
      throw new HouseHostError('bad_request', 'The file isn’t complete.');
    }
    this.#dropFile(active);
    const sha256 = createHash('sha256').update(file.bytes).digest('hex');
    if (sha256 !== params.sha256) {
      throw new HouseHostError('bad_request', 'The file didn’t arrive intact.');
    }
    return this.#answer(active, {
      kind: 'file',
      name: params.name,
      contentBase64: file.bytes.toString('base64'),
    });
  }

  #dropFile(active: ActiveSetup): void {
    active.file = null;
    if (this.#fileHolder === active) this.#fileHolder = null;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Bookkeeping
  // -------------------------------------------------------------------------------------------------------------

  #open(
    setupId: string,
    def: AnyIntegration,
    targetInstanceId: string | null,
    targetGeneration: number | null,
    owner: string | null,
  ): ActiveSetup {
    const active: ActiveSetup = {
      setupId,
      integration: def,
      state: null,
      step: null,
      controller: new AbortController(),
      unlinkRuntimeAbort: null,
      expiryTimer: null,
      stagingStore: createStagingStore(),
      stagingDataDir: null,
      targetInstanceId,
      targetGeneration,
      pendingRepair: null,
      owner,
      expiresAt: this.#host.now() + this.#ttlMs,
      busy: false,
      file: null,
    };
    this.#setups.set(setupId, active);
    this.#armExpiry(active);
    return active;
  }

  #context(active: ActiveSetup): IntegrationContext {
    const def = active.integration;
    const ports = (def.network.listenerPorts ?? 0) > 0 ? this.#host.listenerPorts(def) : [];
    return this.#host.buildContext(active.controller.signal, `setup:${def.id}:${active.setupId}`, {
      ...(ports.length > 0 ? { listenerPorts: ports } : {}),
      store: active.stagingStore,
      serial: Boolean(def.network.serial),
      ...(active.stagingDataDir !== null ? { dataDir: active.stagingDataDir } : {}),
    });
  }

  #active(setupId: string): ActiveSetup {
    const active = this.#setups.get(setupId);
    if (!active) throw new HouseHostError('setup_not_found', 'That setup expired or was cancelled.');
    return active;
  }

  /** Ends a setup: aborts its signal (closing any window), drops its staging and its file. */
  #end(active: ActiveSetup): void {
    if (active.expiryTimer) {
      clearTimeout(active.expiryTimer);
      active.expiryTimer = null;
    }
    active.unlinkRuntimeAbort?.();
    active.unlinkRuntimeAbort = null;
    active.controller.abort();
    this.#dropFile(active);
    cleanupStagingDataDir(active.stagingDataDir);
    active.stagingDataDir = null;
    if (this.#setups.get(active.setupId) === active) this.#setups.delete(active.setupId);
  }

  /** Every setup ends by itself an hour after its last turn or file piece, even when nobody asks again. */
  #armExpiry(active: ActiveSetup): void {
    if (active.expiryTimer) clearTimeout(active.expiryTimer);
    active.expiresAt = this.#host.now() + this.#ttlMs;
    active.expiryTimer = setTimeout(() => {
      active.expiryTimer = null;
      this.#end(active);
    }, this.#ttlMs);
    active.expiryTimer.unref?.();
  }

  #pruneExpired(): void {
    const now = this.#host.now();
    for (const active of [...this.#setups.values()]) {
      if (active.expiresAt <= now && !active.busy) this.#end(active);
    }
  }

  #makeRoom(): void {
    if (this.#setups.size < MAX_ACTIVE_SETUPS) return;
    const oldest = [...this.#setups.values()]
      .filter((s) => !s.busy)
      .sort((a, b) => a.expiresAt - b.expiresAt)[0];
    if (oldest) this.#end(oldest);
  }
}
