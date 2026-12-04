// Running-instance Z-Wave inclusion (with S2 security class choice and 5-digit DSK PIN), exclusion, and
// single-device removal (`beginSetup`, `continueSetup`, `removeDevice`). Pairing windows are opened only
// inside an owner-started instance setup (never via a button capability), close by themselves when their
// time is up, and are stopped on the stick before the instance lets go of it.
//
// zwave-js's event order decides how a window ends. In every successful inclusion it says "inclusion stopped"
// first (it closes the stick's window as soon as one device joined), then goes Busy, says "node found", asks
// for the S2 classes and PIN, goes Idle and says "node added". Exclusion says "exclusion stopped" before
// "node removed". So "stopped" never ends a session here: the controller going back to Idle does, and only
// when no device came.
//
// When secure pairing fails (a wrong PIN, no classes granted, a timer running out) zwave-js still adds the
// device, without security, and says so on "node added". Setup then waits for that and tells the owner to
// remove the device and add it again, instead of calling it done.
import type { HouseCapabilityState, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import {
  type ExclusionOptions,
  type InclusionGrant,
  type InclusionOptions,
  type InclusionUserCallbacks,
  SecurityBootstrapFailure,
  ZWaveErrorCodes,
} from 'zwave-js';
import type { InstanceEvents, InstanceSetupResult, IntegrationContext } from '../integration.js';
import { sanitizeDetail, type ZwaveSecurityKeys } from './config.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY, parseNodeIdFromDeviceKey } from './keys.js';

/** How long a pairing window stays open, and how long the owner has to answer an S2 question (60 seconds). */
export const DEFAULT_PAIRING_WINDOW_MS = 60_000;

/** How long a joining device may take between steps of its secure bootstrapping before we give up on it. */
export const DEFAULT_S2_STEP_TIMEOUT_MS = 30_000;

/** How long stopping an open window may take when the instance stops, before the driver is destroyed anyway. */
export const DEFAULT_SHUTDOWN_STOP_TIMEOUT_MS = 2000;

/**
 * How long setup waits for zwave-js to add a device after its secure pairing was given up (it sends the
 * device a cancel first), so the owner hears that it joined without security.
 */
export const DEFAULT_JOIN_WAIT_MS = 10_000;

/** Kept with an error when a device joined without security; the owner can remove it from here. */
export const JOINED_WITHOUT_SECURITY_DETAIL = 'Joined without security; remove it and add it again';

/** zwave-js `InclusionState` values, as its "inclusion state changed" event reports them. */
export const ZWAVE_INCLUSION_STATE = {
  Idle: 0,
  Including: 1,
  Excluding: 2,
  Busy: 3,
  SmartStart: 4,
} as const;

// Numeric values from @zwave-js/core SecurityClass.
const SECURITY_CLASS_META: Readonly<Record<number, { key: string; name: string }>> = {
  2: { key: 's2_access_control', name: 'S2 Access Control' },
  1: { key: 's2_authenticated', name: 'S2 Authenticated' },
  0: { key: 's2_unauthenticated', name: 'S2 Unauthenticated' },
  7: { key: 's0_legacy', name: 'S0 Legacy' },
};

const KEY_TO_SECURITY_CLASS: Readonly<Record<string, number>> = {
  s2_access_control: 2,
  s2_authenticated: 1,
  s2_unauthenticated: 0,
  s0_legacy: 7,
};

const FIVE_DIGIT_PIN_RE = /^\d{5}$/;

export interface ZwavePairingController {
  beginInclusion(options?: InclusionOptions): Promise<boolean>;
  stopInclusion(): Promise<boolean>;
  beginExclusion(options?: ExclusionOptions): Promise<boolean>;
  stopExclusion(): Promise<boolean>;
  hasNode(nodeId: number): boolean;
  isNodeDead(nodeId: number): boolean;
  getNodeTitle(nodeId: number): string;
  isFailedNode(nodeId: number): Promise<boolean>;
  removeFailedNode(nodeId: number): Promise<void>;
}

/** zwave-js controller events the coordinator listens to (the instance forwards them). */
export type ZwaveControllerPairingEvent =
  | 'inclusion_started'
  | 'inclusion_stopped'
  | 'inclusion_failed'
  | 'node_found'
  | 'exclusion_started'
  | 'exclusion_stopped'
  | 'exclusion_failed'
  | 'node_added'
  | 'node_removed';

/** The device a "node added" or "node removed" names, and whether zwave-js added it without security. */
export interface ZwavePairingNode {
  nodeId: number;
  title: string;
  /** zwave-js's `InclusionResult.lowSecurity`: its secure pairing failed and it joined without security. */
  lowSecurity?: boolean;
  /** zwave-js's `SecurityBootstrapFailure` when `lowSecurity`. */
  lowSecurityReason?: number;
}

type InstanceSetupState =
  | { phase: 'choose_action' }
  | { phase: 'including'; sessionId: number }
  | { phase: 's2_grant'; sessionId: number; requestedClasses: number[] }
  | { phase: 's2_pin'; sessionId: number }
  | { phase: 'excluding'; sessionId: number };

type PairingEvent =
  | { kind: 's2_grant_requested'; requested: InclusionGrant }
  | { kind: 's2_pin_requested'; dsk: string }
  | {
      kind: 'node_added';
      nodeId: number;
      title: string;
      lowSecurity: boolean;
      lowSecurityReason: number | null;
    }
  | { kind: 'node_removed'; nodeId: number; title: string }
  | { kind: 'inclusion_failed' }
  | { kind: 'exclusion_failed' }
  /** The controller went back to Idle without a device joining or leaving. */
  | { kind: 'ended_without_device' }
  /** An exclusion reset a device that belonged to another network: it left, but none of ours did. */
  | { kind: 'foreign_device_reset' }
  /** The session's own deadline passed while a turn was waiting. */
  | { kind: 'window_expired' };

/** What a waiting turn can receive: a pairing event, the turn's abort, or the session closing under it. */
type WaitResult = PairingEvent | { kind: 'aborted' } | { kind: 'closed' };

interface PendingGrant {
  requested: InclusionGrant;
  resolve: (grant: InclusionGrant | false) => void;
}

interface PendingPin {
  dsk: string;
  resolve: (pin: string | false) => void;
}

/**
 * How a session that ended on its own deadline after its device was found turned out, kept for that session's
 * next turn: the owner may answer an S2 question long after zwave-js was told "no" and added the device.
 */
interface ParkedSession {
  sessionId: number;
  securityGivenUp: 'refused' | 'timed_out' | null;
  /** The answer once zwave-js added the device (or gave up on it); null while it hasn't yet. */
  result: InstanceSetupResult | null;
  waiter: ((result: InstanceSetupResult | null) => void) | null;
}

interface ActiveSession {
  id: number;
  mode: 'include' | 'exclude';
  targetRemoveNodeId?: number;
  /** The controller entered inclusion or exclusion for this session (so a later Idle means it ended). */
  started: boolean;
  /** A device joined and zwave-js is bootstrapping it: the session ends with "node added", not with a stop. */
  bootstrapping: boolean;
  nodeAdded: boolean;
  /**
   * Why the secure part of pairing was given up (the owner granted nothing, or a question or a zwave-js timer
   * ran out); zwave-js then adds the device without security.
   */
  securityGivenUp: 'refused' | 'timed_out' | null;
  /** The deadline ran out once while bootstrapping: the session now only waits for "node added". */
  joinWaiting: boolean;
  /** Another device than the one being removed left during this exclusion. */
  otherRemoved: boolean;
  /** The stick ended this exclusion by itself ("exclusion stopped" before we stopped it). */
  exclusionStopped: boolean;
  /** A device of this network left during this exclusion. */
  nodeRemoved: boolean;
  /** `beginInclusion` / `beginExclusion` in flight: a stop must wait for it, or zwave-js opens the window after. */
  beginPromise: Promise<boolean> | null;
  pendingGrant: PendingGrant | null;
  pendingPin: PendingPin | null;
  deadline: { cancel(): void } | null;
  eventQueue: PairingEvent[];
  waiter: ((ev: WaitResult) => void) | null;
  abortCleanups: Array<() => void>;
}

function chooseActionStep(): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'zwave.step.device_action',
    fields: [
      {
        key: 'action',
        kind: 'select',
        labelKey: 'zwave.field.device_action',
        optional: false,
        options: ['include', 'exclude'],
        value: 'include',
      },
    ],
  };
}

function s2ClassesStep(requestedClasses: number[]): HouseSetupStep {
  return {
    kind: 'choose',
    stepKey: 'zwave.step.s2_classes',
    choices: requestedClasses.map((cls) => {
      const info = SECURITY_CLASS_META[cls];
      return {
        key: info?.key ?? String(cls),
        name: info?.name ?? `Security class ${cls}`,
        chosen: true,
      };
    }),
  };
}

function s2PinStep(): HouseSetupStep {
  return {
    kind: 'pin',
    stepKey: 'zwave.step.s2_pin',
    length: 5,
  };
}

/**
 * After a device joined without security: the add-or-remove choice, set to remove, under a line that says
 * what happened, so the owner can remove it and add it again from the same screen.
 */
function joinedWithoutSecurityStep(): HouseSetupStep {
  const step = chooseActionStep();
  if (step.kind !== 'form') return step;
  return {
    ...step,
    stepKey: 'zwave.step.joined_without_security',
    fields: step.fields.map((f) => (f.key === 'action' ? { ...f, value: 'exclude' } : f)),
  };
}

/**
 * After an exclusion reset a device that wasn't on this network: the add-or-remove choice, set to add, under
 * a line that says it can be added now. zwave-js doesn't say which device it was, so nothing names it.
 */
function deviceResetStep(): HouseSetupStep {
  const step = chooseActionStep();
  if (step.kind !== 'form') return step;
  return { ...step, stepKey: 'zwave.step.device_reset' };
}

function setupError(
  errorCode: Extract<InstanceSetupResult, { kind: 'error' }>['errorCode'],
  detail: string | null,
): InstanceSetupResult {
  return { kind: 'error', errorCode, detail, step: null, state: null };
}

/**
 * Coordinates running-instance Z-Wave inclusion (including S2 security-class choice and 5-digit DSK PIN),
 * exclusion, and `removeDevice`, plus the read-only `controller:pairing_open` sensor state.
 */
export class InstancePairingCoordinator {
  private nextSessionId = 1;
  private active: ActiveSession | null = null;
  /** One slot: the last session that ended on its deadline while its device was being added. */
  private parked: ParkedSession | null = null;
  private readonly cancelling = new Map<number, Promise<void>>();
  private pairingOpen = false;
  private lastChanged: string | null = null;
  private readonly pairingWindowMs: number;
  private readonly s2StepTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly joinWaitMs: number;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly events: InstanceEvents,
    private readonly getController: () => ZwavePairingController | null,
    private readonly keys?: ZwaveSecurityKeys,
    options?: {
      pairingWindowMs?: number;
      s2StepTimeoutMs?: number;
      stopTimeoutMs?: number;
      joinWaitMs?: number;
    },
  ) {
    this.pairingWindowMs = options?.pairingWindowMs ?? DEFAULT_PAIRING_WINDOW_MS;
    this.s2StepTimeoutMs = options?.s2StepTimeoutMs ?? DEFAULT_S2_STEP_TIMEOUT_MS;
    this.stopTimeoutMs = options?.stopTimeoutMs ?? DEFAULT_SHUTDOWN_STOP_TIMEOUT_MS;
    this.joinWaitMs = options?.joinWaitMs ?? DEFAULT_JOIN_WAIT_MS;
  }

  /** Callbacks passed to `Driver` / `beginInclusion` for interactive S2 bootstrapping. */
  get userCallbacks(): InclusionUserCallbacks {
    return {
      grantSecurityClasses: (requested) => this.onGrantRequested(requested),
      validateDSKAndEnterPIN: (dsk) => this.onPinRequested(dsk),
      abort: () => this.onS2Aborted(),
    };
  }

  get isPairingOpen(): boolean {
    return this.pairingOpen;
  }

  /** Returns the read-only `controller:pairing_open` capability state. */
  stateOf(capabilityKey: string, answering: boolean): HouseCapabilityState | null {
    if (capabilityKey !== CONTROLLER_CAP_KEYS.pairingOpen) return null;
    return {
      available: answering,
      stale: !answering,
      lastChanged: this.lastChanged,
      on: this.pairingOpen,
      value: this.pairingOpen,
    };
  }

  /** Called by the instance when zwave-js emits controller inclusion/exclusion/node lifecycle events. */
  onControllerEvent(kind: ZwaveControllerPairingEvent, node?: ZwavePairingNode): void {
    const session = this.active;
    switch (kind) {
      case 'inclusion_started':
      case 'exclusion_started': {
        const mode = kind === 'inclusion_started' ? 'include' : 'exclude';
        if (session?.mode !== mode) {
          // A window that opened after its session was given up (a slow start, a cancel): nobody watches it.
          void this.stopWindow(mode);
          return;
        }
        this.setPairingOpen(true, true);
        session.started = true;
        return;
      }
      case 'inclusion_stopped':
      case 'exclusion_stopped':
        // The stick stopped listening for new devices. zwave-js says this before a joining device is
        // bootstrapped and before a leaving one is reported, so it never ends the session by itself.
        this.setPairingOpen(false, true);
        if (kind === 'exclusion_stopped' && session?.mode === 'exclude' && session.started) {
          session.exclusionStopped = true;
        }
        return;
      case 'node_found':
        this.setPairingOpen(false, true);
        if (session?.mode === 'include') this.markBootstrapping(session);
        return;
      case 'node_added': {
        if (!node) return;
        this.setPairingOpen(false, true);
        const ev: PairingEvent = {
          kind: 'node_added',
          nodeId: node.nodeId,
          title: node.title,
          lowSecurity: node.lowSecurity === true,
          lowSecurityReason: node.lowSecurity === true ? (node.lowSecurityReason ?? null) : null,
        };
        if (!session && this.parked && !this.parked.result) {
          this.settleParked(this.parked, addedResult(this.parked.securityGivenUp, ev));
          return;
        }
        if (session?.mode === 'include') session.nodeAdded = true;
        this.pushEvent(ev);
        return;
      }
      case 'node_removed':
        if (!node) return;
        this.setPairingOpen(false, true);
        if (session?.mode === 'exclude') session.nodeRemoved = true;
        this.pushEvent({ kind: 'node_removed', nodeId: node.nodeId, title: node.title });
        return;
      case 'inclusion_failed':
      case 'exclusion_failed':
        this.setPairingOpen(false, true);
        if (kind === 'inclusion_failed' && !session && this.parked && !this.parked.result) {
          this.settleParked(this.parked, inclusionStoppedError());
          return;
        }
        this.pushEvent({ kind });
        return;
    }
  }

  /** Called by the instance on zwave-js's "inclusion state changed" (an `ZWAVE_INCLUSION_STATE` value). */
  onInclusionStateChanged(state: number): void {
    const session = this.active;
    if (!session) return;
    if (state === ZWAVE_INCLUSION_STATE.Including && session.mode === 'include') {
      session.started = true;
      return;
    }
    if (state === ZWAVE_INCLUSION_STATE.Excluding && session.mode === 'exclude') {
      session.started = true;
      return;
    }
    if (state === ZWAVE_INCLUSION_STATE.Busy) {
      if (session.mode === 'include' && session.started) this.markBootstrapping(session);
      return;
    }
    if (state !== ZWAVE_INCLUSION_STATE.Idle && state !== ZWAVE_INCLUSION_STATE.SmartStart) return;
    // Leaving SmartStart listening before a window opens also passes through Idle: only an Idle after
    // the window started ends it.
    if (!session.started) return;
    this.setPairingOpen(false, true);
    if (session.mode === 'exclude') {
      // A removed device is reported before Idle, so it is already queued ahead of this. zwave-js resets a
      // device of another network the same way, but reports no "node removed" for it: only the stick
      // ending the exclusion by itself shows that one left.
      const foreign = session.exclusionStopped && !session.nodeRemoved;
      this.pushEvent({ kind: foreign ? 'foreign_device_reset' : 'ended_without_device' });
      return;
    }
    if (!session.bootstrapping) {
      this.pushEvent({ kind: 'ended_without_device' });
      return;
    }
    // zwave-js goes Idle and then says "node added" in the same turn of the event loop; only when that
    // didn't come (the device was dropped while bootstrapping) did the session end without a device.
    queueMicrotask(() => {
      if (this.active === session && !session.nodeAdded) {
        this.pushEvent({ kind: 'ended_without_device' });
      }
    });
  }

  /** Starts an owner-initiated device inclusion or exclusion turn on the running Z-Wave instance. */
  async beginSetup(
    _from: { found: unknown; host: string | null },
    signal: AbortSignal,
    answering: boolean,
  ): Promise<InstanceSetupResult> {
    if (!answering || !this.getController()) {
      return setupError('not_reached', 'Z-Wave controller is not answering');
    }
    if (signal.aborted) {
      return setupError('timed_out', 'Setup cancelled');
    }
    if (this.active) {
      return setupError('refused', 'Another Z-Wave pairing session is already open');
    }
    return {
      kind: 'step',
      step: chooseActionStep(),
      state: { phase: 'choose_action' } satisfies InstanceSetupState,
    };
  }

  /** Advances an owner-initiated inclusion (with S2 grant + DSK PIN) or exclusion setup. */
  async continueSetup(
    rawState: unknown,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
    answering: boolean,
  ): Promise<InstanceSetupResult> {
    const controller = answering ? this.getController() : null;
    if (!controller) {
      await this.cancelActiveSession();
      return setupError('not_reached', 'Z-Wave controller is not answering');
    }
    const state = parseInstanceSetupState(rawState);
    if (!state) {
      return setupError('failed', 'Invalid Z-Wave pairing state');
    }

    if (signal.aborted) {
      if ('sessionId' in state) {
        await this.cancelSession(state.sessionId);
      }
      return setupError('timed_out', 'Pairing cancelled');
    }

    if (state.phase === 'choose_action') {
      return this.handleChooseAction(controller, answer, signal);
    }

    const session = this.active;
    if (!session || session.id !== state.sessionId) {
      if (this.parked?.sessionId === state.sessionId) return this.takeParked(this.parked, signal);
      return setupError('timed_out', 'This Z-Wave pairing session is no longer active');
    }

    // Bind this turn's abort signal so cancelling stops inclusion/exclusion immediately.
    this.bindAbortSignal(session, signal);

    switch (state.phase) {
      case 'including':
        return this.handleIncludingTurn(session, answer, signal);
      case 's2_grant':
        return this.handleS2GrantTurn(session, state.requestedClasses, answer, signal);
      case 's2_pin':
        return this.handleS2PinTurn(session, answer, signal);
      case 'excluding':
        return this.handleExcludingTurn(session, answer, signal);
    }
  }

  /**
   * Removes a single Z-Wave device within `signal`:
   * - `forgotten`: failed/dead node removed from controller memory (`removeFailedNode`) or already absent.
   * - `unpaired`: live node excluded over the air during the `signal`-bounded exclusion window.
   * - `refused`: controller itself, unknown key, offline controller, or live node did not exclude in time.
   */
  async removeDevice(
    deviceKey: string,
    signal: AbortSignal,
    answering: boolean,
  ): Promise<{ outcome: 'unpaired' | 'forgotten' } | { outcome: 'refused'; detail: string | null }> {
    if (deviceKey === CONTROLLER_DEVICE_KEY) {
      return {
        outcome: 'refused',
        detail: 'The Z-Wave controller cannot be removed as a device; remove the Z-Wave integration instead',
      };
    }
    const nodeId = parseNodeIdFromDeviceKey(deviceKey);
    if (nodeId === null || nodeId <= 1) {
      return { outcome: 'refused', detail: 'Unknown Z-Wave device key' };
    }
    const controller = this.getController();
    if (!answering || !controller) {
      return { outcome: 'refused', detail: 'Z-Wave controller is not answering' };
    }
    if (signal.aborted) {
      return { outcome: 'refused', detail: 'Removal cancelled' };
    }
    if (!controller.hasNode(nodeId)) {
      return { outcome: 'forgotten' };
    }

    // Check whether the controller considers the node failed so dead devices can be forgotten cleanly.
    let failed = controller.isNodeDead(nodeId);
    if (!failed) {
      try {
        failed = await raceWithAbort(controller.isFailedNode(nodeId), signal);
      } catch (err) {
        if (signal.aborted) return { outcome: 'refused', detail: 'Removal cancelled' };
        return {
          outcome: 'refused',
          detail: sanitizeDetail(err instanceof Error ? err.message : String(err), this.keys),
        };
      }
    }

    if (failed) {
      try {
        await raceWithAbort(controller.removeFailedNode(nodeId), signal);
        return { outcome: 'forgotten' };
      } catch (err) {
        if (signal.aborted) return { outcome: 'refused', detail: 'Removal cancelled' };
        // A device that answers (a ping before the removal, or the stick's own check) isn't failed after all:
        // fall through to the normal removal window, where it can leave the network itself.
        const msg = err instanceof Error ? err.message : String(err);
        if (!deviceAnswered(err, msg)) {
          return { outcome: 'refused', detail: sanitizeDetail(msg, this.keys) };
        }
      }
    }

    // Live node: open a signal-bounded exclusion window and wait for this node to unpair itself.
    if (this.active) {
      return { outcome: 'refused', detail: 'Another Z-Wave pairing session is already open' };
    }
    const session = this.createSession('exclude', nodeId);
    this.bindAbortSignal(session, signal);
    const opened = await this.openWindow(session, controller, signal);
    if (opened !== 'open') {
      return {
        outcome: 'refused',
        detail: opened === 'refused' ? 'Controller refused exclusion mode' : opened.detail,
      };
    }

    while (this.isActiveSession(session.id)) {
      const ev = await this.waitForEvent(session, signal);
      if (ev.kind === 'aborted' || ev.kind === 'closed' || ev.kind === 'window_expired') {
        await this.cancelSession(session.id);
        return {
          outcome: 'refused',
          detail:
            'Put the device into exclusion mode while removing it, or disconnect it so it can be forgotten',
        };
      }
      if (ev.kind === 'node_removed') {
        if (ev.nodeId === nodeId) {
          this.clearSession(session.id);
          return { outcome: 'unpaired' };
        }
        session.otherRemoved = true;
        continue;
      }
      if (ev.kind === 'foreign_device_reset') {
        this.clearSession(session.id);
        return {
          outcome: 'refused',
          detail: 'This device didn’t leave the network; the exclusion ended without it',
        };
      }
      if (ev.kind === 'ended_without_device' || ev.kind === 'exclusion_failed') {
        const other = session.otherRemoved;
        this.clearSession(session.id);
        return {
          outcome: 'refused',
          detail: other
            ? 'A different Z-Wave device left the network; this one is still paired'
            : 'Exclusion stopped before the device left the network',
        };
      }
    }

    return { outcome: 'refused', detail: 'Removal interrupted' };
  }

  /**
   * Stops an open inclusion or exclusion on the stick, within a short limit, before the instance destroys
   * its driver: zwave-js would otherwise leave the stick listening for devices with nobody to answer them.
   * Pending S2 questions are answered "no" so zwave-js doesn't wait for them.
   */
  async shutdown(timeoutMs = this.stopTimeoutMs): Promise<void> {
    this.dropParked();
    const stopping = [...this.cancelling.values()];
    const session = this.active;
    if (session) stopping.push(this.cancelSession(session.id));
    this.pairingOpen = false;
    if (stopping.length === 0) return;
    await raceWithTimeout(Promise.all(stopping), this.ctx, timeoutMs);
  }

  private async handleChooseAction(
    controller: ZwavePairingController,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    if (answer.kind !== 'form') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Choose whether to add or remove a Z-Wave device',
        step: chooseActionStep(),
        state: { phase: 'choose_action' } satisfies InstanceSetupState,
      };
    }
    const rawAction = answer.values.action;
    const action = rawAction === 'exclude' ? 'exclude' : rawAction === 'include' ? 'include' : null;
    if (!action) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: 'Choose include or exclude',
        step: chooseActionStep(),
        state: { phase: 'choose_action' } satisfies InstanceSetupState,
      };
    }

    if (this.active) {
      return setupError('refused', 'Another Z-Wave pairing session is already open');
    }

    const session = this.createSession(action);
    this.bindAbortSignal(session, signal);
    const opened = await this.openWindow(session, controller, signal);
    if (opened === 'refused') {
      return setupError(
        'refused',
        action === 'include' ? 'Controller refused inclusion' : 'Controller refused exclusion',
      );
    }
    if (opened !== 'open') {
      return setupError(opened.code, opened.detail);
    }

    return {
      kind: 'step',
      step: {
        kind: 'pairing_window',
        stepKey: action === 'include' ? 'zwave.step.include_window' : 'zwave.step.exclude_window',
        seconds: this.windowSeconds(),
      },
      state: (action === 'include'
        ? { phase: 'including', sessionId: session.id }
        : { phase: 'excluding', sessionId: session.id }) satisfies InstanceSetupState,
    };
  }

  /**
   * Opens the stick's window for a session and starts the window's own deadline, so a window nobody
   * answers closes on time even when no further turn comes.
   */
  private async openWindow(
    session: ActiveSession,
    controller: ZwavePairingController,
    signal: AbortSignal,
  ): Promise<'open' | 'refused' | { code: 'timed_out' | 'failed'; detail: string | null }> {
    const beginPromise =
      session.mode === 'include'
        ? controller.beginInclusion({ strategy: 0, userCallbacks: this.userCallbacks })
        : controller.beginExclusion({ strategy: 0 });
    session.beginPromise = beginPromise;
    try {
      const started = await raceWithAbort(beginPromise, signal);
      if (!started) {
        this.clearSession(session.id);
        return 'refused';
      }
    } catch (err) {
      await this.cancelSession(session.id);
      if (signal.aborted) return { code: 'timed_out', detail: 'Pairing cancelled' };
      return {
        code: 'failed',
        detail: sanitizeDetail(err instanceof Error ? err.message : String(err), this.keys),
      };
    }
    if (signal.aborted || !this.isActiveSession(session.id)) {
      await this.cancelSession(session.id);
      return { code: 'timed_out', detail: 'Pairing cancelled' };
    }
    session.started = true;
    this.armDeadline(session, this.pairingWindowMs);
    this.setPairingOpen(true, true);
    return 'open';
  }

  private windowSeconds(): number {
    return Math.max(5, Math.min(600, Math.round(this.pairingWindowMs / 1000)));
  }

  private async handleIncludingTurn(
    session: ActiveSession,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    if (answer.kind !== 'pairing_open') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Expected pairing window confirmation',
        step: { kind: 'pairing_window', stepKey: 'zwave.step.include_window', seconds: this.windowSeconds() },
        state: { phase: 'including', sessionId: session.id } satisfies InstanceSetupState,
      };
    }
    return this.awaitInclusionProgress(session, signal);
  }

  private async handleS2GrantTurn(
    session: ActiveSession,
    requestedClasses: number[],
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    const pending = session.pendingGrant;
    if (!pending) {
      // The question was answered "no" already (its time ran out): the device joins without security.
      if (session.securityGivenUp) return this.awaitInclusionProgress(session, signal);
      await this.cancelSession(session.id);
      return setupError('timed_out', 'S2 security grant prompt expired');
    }
    if (answer.kind !== 'choose') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Choose the S2 security classes to grant',
        step: s2ClassesStep(requestedClasses),
        state: { phase: 's2_grant', sessionId: session.id, requestedClasses } satisfies InstanceSetupState,
      };
    }

    if (answer.keys.length === 0) {
      // zwave-js adds the device all the same, without security: wait for it so the owner hears that.
      this.giveUpSecurity(session, 'refused');
      return this.awaitInclusionProgress(session, signal);
    }

    const selected: number[] = [];
    for (const key of answer.keys) {
      const cls = KEY_TO_SECURITY_CLASS[key];
      if (cls === undefined || !pending.requested.securityClasses.includes(cls)) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: 'Selected security class was not requested by the device',
          step: s2ClassesStep(requestedClasses),
          state: { phase: 's2_grant', sessionId: session.id, requestedClasses } satisfies InstanceSetupState,
        };
      }
      if (!selected.includes(cls)) selected.push(cls);
    }

    session.pendingGrant = null;
    this.armDeadline(session, this.bootstrapMs());
    pending.resolve({ securityClasses: selected, clientSideAuth: false });
    return this.awaitInclusionProgress(session, signal);
  }

  private async handleS2PinTurn(
    session: ActiveSession,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    const pending = session.pendingPin;
    if (!pending) {
      if (session.securityGivenUp) return this.awaitInclusionProgress(session, signal);
      await this.cancelSession(session.id);
      return setupError('timed_out', 'S2 PIN prompt expired');
    }
    if (answer.kind !== 'pin') {
      return {
        kind: 'error',
        errorCode: 'wrong_code',
        detail: 'Enter the 5-digit DSK PIN from the device label',
        step: s2PinStep(),
        state: { phase: 's2_pin', sessionId: session.id } satisfies InstanceSetupState,
      };
    }

    const trimmed = answer.pin.trim();
    // Validate strictly as 5 digits without ever echoing or logging the PIN.
    if (!FIVE_DIGIT_PIN_RE.test(trimmed)) {
      return {
        kind: 'error',
        errorCode: 'wrong_code',
        detail: 'PIN must be 5 digits',
        step: s2PinStep(),
        state: { phase: 's2_pin', sessionId: session.id } satisfies InstanceSetupState,
      };
    }

    session.pendingPin = null;
    this.armDeadline(session, this.bootstrapMs());
    pending.resolve(trimmed);
    return this.awaitInclusionProgress(session, signal);
  }

  private async handleExcludingTurn(
    session: ActiveSession,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    if (answer.kind !== 'pairing_open') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Expected pairing window confirmation',
        step: { kind: 'pairing_window', stepKey: 'zwave.step.exclude_window', seconds: this.windowSeconds() },
        state: { phase: 'excluding', sessionId: session.id } satisfies InstanceSetupState,
      };
    }

    while (this.isActiveSession(session.id)) {
      const ev = await this.waitForEvent(session, signal);
      if (ev.kind === 'aborted' || ev.kind === 'closed') {
        await this.cancelSession(session.id);
        return setupError('timed_out', 'Exclusion cancelled');
      }
      if (ev.kind === 'window_expired') {
        await this.cancelSession(session.id);
        return setupError('timed_out', 'No Z-Wave device was excluded before the window closed');
      }
      if (ev.kind === 'node_removed') {
        this.clearSession(session.id);
        return { kind: 'done', config: null, title: ev.title };
      }
      if (ev.kind === 'foreign_device_reset') {
        // A device left without being one of ours (it belonged to another network): resetting it is what the
        // owner wanted, and it can be added now. The same step offers to add it.
        this.clearSession(session.id);
        return {
          kind: 'step',
          step: deviceResetStep(),
          state: { phase: 'choose_action' } satisfies InstanceSetupState,
        };
      }
      if (ev.kind === 'ended_without_device' || ev.kind === 'exclusion_failed') {
        this.clearSession(session.id);
        return setupError('failed', 'Exclusion stopped without removing a device');
      }
    }

    return setupError('timed_out', 'Exclusion interrupted');
  }

  private async awaitInclusionProgress(
    session: ActiveSession,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    while (this.isActiveSession(session.id)) {
      const ev = await this.waitForEvent(session, signal);
      if (ev.kind === 'aborted' || ev.kind === 'closed') {
        await this.cancelSession(session.id);
        return setupError('timed_out', 'Inclusion cancelled');
      }
      if (ev.kind === 'window_expired') {
        await this.cancelSession(session.id);
        if (session.securityGivenUp) {
          return setupError(
            session.securityGivenUp,
            'Secure pairing was cancelled or timed out; the device may have joined without security',
          );
        }
        return setupError(
          'timed_out',
          session.bootstrapping
            ? 'Timed out waiting for the Z-Wave device to finish S2 pairing'
            : 'No Z-Wave device joined before the pairing window closed',
        );
      }
      if (ev.kind === 's2_grant_requested') {
        const classes = [...ev.requested.securityClasses];
        return {
          kind: 'step',
          step: s2ClassesStep(classes),
          state: {
            phase: 's2_grant',
            sessionId: session.id,
            requestedClasses: classes,
          } satisfies InstanceSetupState,
        };
      }
      if (ev.kind === 's2_pin_requested') {
        return {
          kind: 'step',
          step: s2PinStep(),
          state: { phase: 's2_pin', sessionId: session.id } satisfies InstanceSetupState,
        };
      }
      if (ev.kind === 'node_added') {
        this.clearSession(session.id);
        return addedResult(session.securityGivenUp, ev);
      }
      if (ev.kind === 'inclusion_failed' || ev.kind === 'ended_without_device') {
        this.clearSession(session.id);
        return inclusionStoppedError();
      }
    }

    return setupError('timed_out', 'Inclusion interrupted');
  }

  private onGrantRequested(requested: InclusionGrant): Promise<InclusionGrant | false> {
    const session = this.active;
    if (session?.mode !== 'include') {
      return Promise.resolve(false);
    }
    this.markBootstrapping(session);
    // The owner gets as long as a pairing window to answer.
    this.armDeadline(session, this.pairingWindowMs);
    return new Promise((resolve) => {
      session.pendingGrant = { requested, resolve };
      this.pushEvent({ kind: 's2_grant_requested', requested });
    });
  }

  private onPinRequested(dsk: string): Promise<string | false> {
    const session = this.active;
    if (session?.mode !== 'include') {
      return Promise.resolve(false);
    }
    this.markBootstrapping(session);
    this.armDeadline(session, this.pairingWindowMs);
    return new Promise((resolve) => {
      session.pendingPin = { dsk, resolve };
      this.pushEvent({ kind: 's2_pin_requested', dsk });
    });
  }

  /**
   * zwave-js gave up secure pairing: the owner said no, or one of its timers ran out (never a wrong PIN, which
   * it reports on "node added"). It still adds the device, without security, so the turn keeps waiting.
   */
  private onS2Aborted(): void {
    const session = this.active;
    if (session?.mode !== 'include') return;
    this.giveUpSecurity(session, 'timed_out');
    this.setPairingOpen(false, true);
  }

  /**
   * Answers any S2 question "no" and waits a short while for zwave-js to add the device without security.
   * The first reason stays: the owner refusing comes before the cancel zwave-js reports for it.
   */
  private giveUpSecurity(session: ActiveSession, reason: 'refused' | 'timed_out'): void {
    session.securityGivenUp ??= reason;
    session.joinWaiting = true;
    answerQuestionsNo(session);
    this.armDeadline(session, this.joinWaitMs);
  }

  /** A device joined: from here only "node added" (or a bootstrapping failure) ends the session. */
  private markBootstrapping(session: ActiveSession): void {
    if (session.bootstrapping) return;
    session.bootstrapping = true;
    this.armDeadline(session, this.bootstrapMs());
  }

  /** How long a joining device may take to finish bootstrapping after it joined or after an answer. */
  private bootstrapMs(): number {
    return Math.max(this.pairingWindowMs, this.s2StepTimeoutMs * 2);
  }

  private isActiveSession(sessionId: number): boolean {
    return this.active?.id === sessionId;
  }

  private createSession(mode: 'include' | 'exclude', targetRemoveNodeId?: number): ActiveSession {
    // A new session means the owner moved on: an earlier session's late result is no longer wanted.
    this.dropParked();
    const session: ActiveSession = {
      id: this.nextSessionId++,
      mode,
      targetRemoveNodeId,
      started: false,
      bootstrapping: false,
      nodeAdded: false,
      securityGivenUp: null,
      joinWaiting: false,
      otherRemoved: false,
      exclusionStopped: false,
      nodeRemoved: false,
      beginPromise: null,
      pendingGrant: null,
      pendingPin: null,
      deadline: null,
      eventQueue: [],
      waiter: null,
      abortCleanups: [],
    };
    this.active = session;
    return session;
  }

  private armDeadline(session: ActiveSession, ms: number): void {
    session.deadline?.cancel();
    session.deadline = this.ctx.setTimeout(() => {
      session.deadline = null;
      if (!this.isActiveSession(session.id)) return;
      if (session.bootstrapping && !session.joinWaiting) {
        // A device joined, so zwave-js adds it whatever happens next: answer its open question "no" and wait
        // a little for "node added" rather than leaving the owner without an answer.
        if (session.pendingGrant || session.pendingPin) {
          this.giveUpSecurity(session, 'timed_out');
        } else {
          session.joinWaiting = true;
          this.armDeadline(session, this.joinWaitMs);
        }
        return;
      }
      if (session.waiter) {
        this.pushEvent({ kind: 'window_expired' });
      } else if (session.bootstrapping) {
        this.parkSession(session);
      } else {
        // Nobody is waiting on this window any more: close it on the stick.
        void this.cancelSession(session.id);
      }
    }, ms);
  }

  /**
   * Ends a session whose device was found while no turn is waiting (the owner is still looking for a PIN),
   * keeping how it turned out for that session's next turn. The stick stopped including when the device was
   * found, so there is nothing to stop; zwave-js adds the device whatever happens.
   */
  private parkSession(session: ActiveSession): void {
    let result: InstanceSetupResult | null = null;
    for (const ev of session.eventQueue) {
      if (ev.kind === 'node_added') {
        result = addedResult(session.securityGivenUp, ev);
        break;
      }
      if (ev.kind === 'inclusion_failed' || ev.kind === 'ended_without_device') {
        result = inclusionStoppedError();
        break;
      }
    }
    this.dropParked();
    this.parked = { sessionId: session.id, securityGivenUp: session.securityGivenUp, result, waiter: null };
    this.clearSession(session.id);
  }

  /** Answers a late turn of a parked session, waiting a short while when zwave-js hasn't added the device yet. */
  private async takeParked(parked: ParkedSession, signal: AbortSignal): Promise<InstanceSetupResult> {
    let result = parked.result;
    if (!result) {
      result = await new Promise<InstanceSetupResult | null>((resolve) => {
        let settled = false;
        const finish = (r: InstanceSetupResult | null) => {
          if (settled) return;
          settled = true;
          timer.cancel();
          signal.removeEventListener('abort', onAbort);
          if (parked.waiter === finish) parked.waiter = null;
          resolve(r);
        };
        const timer = this.ctx.setTimeout(() => finish(null), this.joinWaitMs);
        const onAbort = () => finish(null);
        signal.addEventListener('abort', onAbort, { once: true });
        parked.waiter = finish;
      });
    }
    if (this.parked === parked) this.parked = null;
    if (result) return result;
    if (signal.aborted) return setupError('timed_out', 'Inclusion cancelled');
    return setupError(
      parked.securityGivenUp ?? 'timed_out',
      'Secure pairing was cancelled or timed out; the device may have joined without security',
    );
  }

  private settleParked(parked: ParkedSession, result: InstanceSetupResult): void {
    parked.result = result;
    parked.waiter?.(result);
  }

  private dropParked(): void {
    const parked = this.parked;
    this.parked = null;
    parked?.waiter?.(null);
  }

  private bindAbortSignal(session: ActiveSession, signal: AbortSignal): void {
    const onAbort = () => {
      void this.cancelSession(session.id);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    session.abortCleanups.push(() => signal.removeEventListener('abort', onAbort));
  }

  private pushEvent(ev: PairingEvent): void {
    const session = this.active;
    if (!session) return;
    if (session.waiter) {
      const waiter = session.waiter;
      session.waiter = null;
      waiter(ev);
    } else {
      session.eventQueue.push(ev);
    }
  }

  private waitForEvent(session: ActiveSession, signal: AbortSignal): Promise<WaitResult> {
    const queued = session.eventQueue.shift();
    if (queued) return Promise.resolve(queued);
    if (signal.aborted) return Promise.resolve({ kind: 'aborted' });

    return new Promise((resolve) => {
      let settled = false;
      const done = (result: WaitResult) => {
        if (settled) return;
        settled = true;
        if (session.waiter === onEvent) session.waiter = null;
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onEvent = (ev: WaitResult) => done(ev);
      const onAbort = () => done({ kind: 'aborted' });
      session.waiter = onEvent;
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async cancelActiveSession(): Promise<void> {
    if (!this.active) return;
    await this.cancelSession(this.active.id);
  }

  /**
   * Ends a session and stops its window on the stick. A `beginInclusion` still in flight is awaited first
   * (within a short limit): stopping before zwave-js entered inclusion is a no-op there, and its queued
   * task would then open the window with nobody watching. A start slower than that limit is stopped
   * whenever it finishes.
   */
  private cancelSession(sessionId: number): Promise<void> {
    const inFlight = this.cancelling.get(sessionId);
    if (inFlight) return inFlight;

    const session = this.active;
    if (!session || session.id !== sessionId) return Promise.resolve();
    this.active = null;
    const beginPromise = session.beginPromise;
    this.cleanupSession(session);

    const run = (async () => {
      const controller = this.getController();
      this.setPairingOpen(false, Boolean(controller));
      if (!controller) return;
      if (beginPromise) {
        const begun = beginPromise.catch(() => false);
        const settled = await raceWithTimeout(begun, this.ctx, this.stopTimeoutMs);
        if (!settled) {
          void begun.then((opened) => (opened ? this.stopWindow(session.mode) : undefined));
          return;
        }
      }
      await this.stopWindow(session.mode);
    })().finally(() => {
      this.cancelling.delete(sessionId);
    });

    this.cancelling.set(sessionId, run);
    return run;
  }

  /** Stops inclusion or exclusion on the stick; a no-op when it isn't in that mode. */
  private async stopWindow(mode: 'include' | 'exclude'): Promise<void> {
    const controller = this.getController();
    if (!controller) return;
    try {
      if (mode === 'include') {
        await controller.stopInclusion();
      } else {
        await controller.stopExclusion();
      }
    } catch {
      // The controller may already have left inclusion or exclusion mode, or the driver closed.
    }
  }

  /** Ends a session that finished on its own (a device joined or left, or the stick ended the window). */
  private clearSession(sessionId: number): void {
    const session = this.active;
    if (!session || session.id !== sessionId) return;
    this.active = null;
    this.cleanupSession(session);
    this.setPairingOpen(false, true);
  }

  /** Cancels the deadline, answers pending S2 questions "no" (zwave-js would wait 240 s), wakes the turn. */
  private cleanupSession(session: ActiveSession): void {
    session.deadline?.cancel();
    session.deadline = null;
    for (const fn of session.abortCleanups.splice(0)) fn();
    answerQuestionsNo(session);
    session.eventQueue.length = 0;
    const waiter = session.waiter;
    session.waiter = null;
    waiter?.({ kind: 'closed' });
  }

  private setPairingOpen(open: boolean, answering: boolean): void {
    if (this.pairingOpen === open && this.lastChanged !== null) return;
    this.pairingOpen = open;
    const iso = new Date(this.ctx.now()).toISOString();
    this.lastChanged = iso;
    this.events.state(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.pairingOpen, {
      available: answering,
      stale: !answering,
      lastChanged: iso,
      on: open,
      value: open,
    });
  }
}

/** Answers a pending S2 grant or PIN question "no", so zwave-js stops waiting for it. */
function answerQuestionsNo(session: ActiveSession): void {
  if (session.pendingGrant) {
    const g = session.pendingGrant;
    session.pendingGrant = null;
    g.resolve(false);
  }
  if (session.pendingPin) {
    const p = session.pendingPin;
    session.pendingPin = null;
    p.resolve(false);
  }
}

/**
 * The answer when zwave-js added a device without security: why (the owner refused, a wrong PIN, a timer),
 * and the remove-or-add step so the owner can remove it and add it again. The device stays in House.
 */
function joinedWithoutSecurity(
  givenUp: 'refused' | 'timed_out' | null,
  reason: number | null,
): InstanceSetupResult {
  let errorCode: 'refused' | 'wrong_code' | 'timed_out' | 'failed';
  if (givenUp === 'refused') errorCode = 'refused';
  else if (reason === SecurityBootstrapFailure.S2IncorrectPIN) errorCode = 'wrong_code';
  else if (
    givenUp === 'timed_out' ||
    reason === SecurityBootstrapFailure.Timeout ||
    // zwave-js reports its own question timers as a cancel by the user.
    reason === SecurityBootstrapFailure.UserCanceled
  ) {
    errorCode = 'timed_out';
  } else errorCode = 'failed';
  return {
    kind: 'error',
    errorCode,
    detail: JOINED_WITHOUT_SECURITY_DETAIL,
    step: joinedWithoutSecurityStep(),
    state: { phase: 'choose_action' } satisfies InstanceSetupState,
  };
}

/** The answer to "node added": done, or why the device joined without security. */
function addedResult(
  securityGivenUp: 'refused' | 'timed_out' | null,
  ev: Extract<PairingEvent, { kind: 'node_added' }>,
): InstanceSetupResult {
  if (ev.lowSecurity) return joinedWithoutSecurity(securityGivenUp, ev.lowSecurityReason);
  return { kind: 'done', config: null, title: ev.title };
}

function inclusionStoppedError(): InstanceSetupResult {
  return setupError('failed', 'Z-Wave inclusion stopped before a device joined');
}

/** True when zwave-js refused to forget a device because it answered (so it isn't failed). */
function deviceAnswered(err: unknown, message: string): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: unknown }).code : undefined;
  return code === ZWaveErrorCodes.RemoveFailedNode_NodeOK || /respond/i.test(message);
}

function parseInstanceSetupState(raw: unknown): InstanceSetupState | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (rec.phase === 'choose_action') return { phase: 'choose_action' };
  if (typeof rec.sessionId !== 'number' || !Number.isInteger(rec.sessionId)) return null;
  if (rec.phase === 'including') return { phase: 'including', sessionId: rec.sessionId };
  if (rec.phase === 'excluding') return { phase: 'excluding', sessionId: rec.sessionId };
  if (rec.phase === 's2_pin') return { phase: 's2_pin', sessionId: rec.sessionId };
  if (
    rec.phase === 's2_grant' &&
    Array.isArray(rec.requestedClasses) &&
    rec.requestedClasses.every((c) => typeof c === 'number')
  ) {
    return {
      phase: 's2_grant',
      sessionId: rec.sessionId,
      requestedClasses: rec.requestedClasses,
    };
  }
  return null;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error('Aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('Aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Waits for `promise` or `timeoutMs` (on the context's clock), whichever comes first; never rejects.
 * True when the promise settled in time.
 */
function raceWithTimeout(
  promise: Promise<unknown>,
  ctx: IntegrationContext,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (settled: boolean) => {
      if (done) return;
      done = true;
      timer.cancel();
      resolve(settled);
    };
    const timer = ctx.setTimeout(() => finish(false), timeoutMs);
    promise.then(
      () => finish(true),
      () => finish(true),
    );
  });
}
