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
import type { HouseCapabilityState, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import type { ExclusionOptions, InclusionGrant, InclusionOptions, InclusionUserCallbacks } from 'zwave-js';
import type { InstanceEvents, InstanceSetupResult, IntegrationContext } from '../integration.js';
import { sanitizeDetail, type ZwaveSecurityKeys } from './config.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY, parseNodeIdFromDeviceKey } from './keys.js';

/** How long a pairing window stays open, and how long the owner has to answer an S2 question (60 seconds). */
export const DEFAULT_PAIRING_WINDOW_MS = 60_000;

/** How long a joining device may take between steps of its secure bootstrapping before we give up on it. */
export const DEFAULT_S2_STEP_TIMEOUT_MS = 30_000;

/** How long stopping an open window may take when the instance stops, before the driver is destroyed anyway. */
export const DEFAULT_SHUTDOWN_STOP_TIMEOUT_MS = 2000;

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

type InstanceSetupState =
  | { phase: 'choose_action' }
  | { phase: 'including'; sessionId: number }
  | { phase: 's2_grant'; sessionId: number; requestedClasses: number[] }
  | { phase: 's2_pin'; sessionId: number }
  | { phase: 'excluding'; sessionId: number };

type PairingEvent =
  | { kind: 's2_grant_requested'; requested: InclusionGrant }
  | { kind: 's2_pin_requested'; dsk: string }
  | { kind: 's2_aborted' }
  | { kind: 'node_added'; nodeId: number; title: string }
  | { kind: 'node_removed'; nodeId: number; title: string }
  | { kind: 'inclusion_failed' }
  | { kind: 'exclusion_failed' }
  /** The controller went back to Idle without a device joining or leaving. */
  | { kind: 'ended_without_device' }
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

interface ActiveSession {
  id: number;
  mode: 'include' | 'exclude';
  targetRemoveNodeId?: number;
  /** The controller entered inclusion or exclusion for this session (so a later Idle means it ended). */
  started: boolean;
  /** A device joined and zwave-js is bootstrapping it: the session ends with "node added", not with a stop. */
  bootstrapping: boolean;
  nodeAdded: boolean;
  /** Another device than the one being removed left during this exclusion. */
  otherRemoved: boolean;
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
  private readonly cancelling = new Map<number, Promise<void>>();
  private pairingOpen = false;
  private lastChanged: string | null = null;
  private readonly pairingWindowMs: number;
  private readonly s2StepTimeoutMs: number;
  private readonly stopTimeoutMs: number;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly events: InstanceEvents,
    private readonly getController: () => ZwavePairingController | null,
    private readonly keys?: ZwaveSecurityKeys,
    options?: { pairingWindowMs?: number; s2StepTimeoutMs?: number; stopTimeoutMs?: number },
  ) {
    this.pairingWindowMs = options?.pairingWindowMs ?? DEFAULT_PAIRING_WINDOW_MS;
    this.s2StepTimeoutMs = options?.s2StepTimeoutMs ?? DEFAULT_S2_STEP_TIMEOUT_MS;
    this.stopTimeoutMs = options?.stopTimeoutMs ?? DEFAULT_SHUTDOWN_STOP_TIMEOUT_MS;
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
  onControllerEvent(kind: ZwaveControllerPairingEvent, node?: { nodeId: number; title: string }): void {
    const session = this.active;
    switch (kind) {
      case 'inclusion_started':
      case 'exclusion_started':
        this.setPairingOpen(true, true);
        if (session && session.mode === (kind === 'inclusion_started' ? 'include' : 'exclude')) {
          session.started = true;
        }
        return;
      case 'inclusion_stopped':
      case 'exclusion_stopped':
        // The stick stopped listening for new devices. zwave-js says this before a joining device is
        // bootstrapped and before a leaving one is reported, so it never ends the session by itself.
        this.setPairingOpen(false, true);
        return;
      case 'node_found':
        this.setPairingOpen(false, true);
        if (session?.mode === 'include') this.markBootstrapping(session);
        return;
      case 'node_added':
        if (!node) return;
        this.setPairingOpen(false, true);
        if (session?.mode === 'include') session.nodeAdded = true;
        this.pushEvent({ kind: 'node_added', nodeId: node.nodeId, title: node.title });
        return;
      case 'node_removed':
        if (!node) return;
        this.setPairingOpen(false, true);
        this.pushEvent({ kind: 'node_removed', nodeId: node.nodeId, title: node.title });
        return;
      case 'inclusion_failed':
      case 'exclusion_failed':
        this.setPairingOpen(false, true);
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
    if (session.mode === 'exclude' || !session.bootstrapping) {
      // A removed device is reported before Idle, so it is already queued ahead of this.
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
        // If the node answered the controller's failed-node check, fall through to live exclusion.
        const msg = err instanceof Error ? err.message : String(err);
        if (!/not failed|still alive|responding/i.test(msg)) {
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
    return this.awaitInclusionProgress(session, signal, 'include');
  }

  private async handleS2GrantTurn(
    session: ActiveSession,
    requestedClasses: number[],
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    const pending = session.pendingGrant;
    if (!pending) {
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
      session.pendingGrant = null;
      pending.resolve(false);
      await this.cancelSession(session.id);
      return setupError('refused', 'No S2 security classes were granted');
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
    return this.awaitInclusionProgress(session, signal, 's2_grant');
  }

  private async handleS2PinTurn(
    session: ActiveSession,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    const pending = session.pendingPin;
    if (!pending) {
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
    return this.awaitInclusionProgress(session, signal, 's2_pin');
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
    stage: 'include' | 's2_grant' | 's2_pin',
  ): Promise<InstanceSetupResult> {
    while (this.isActiveSession(session.id)) {
      const ev = await this.waitForEvent(session, signal);
      if (ev.kind === 'aborted' || ev.kind === 'closed') {
        await this.cancelSession(session.id);
        return setupError('timed_out', 'Inclusion cancelled');
      }
      if (ev.kind === 'window_expired') {
        await this.cancelSession(session.id);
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
        return { kind: 'done', config: null, title: ev.title };
      }
      if (ev.kind === 's2_aborted') {
        this.clearSession(session.id);
        return {
          kind: 'error',
          errorCode: stage === 's2_pin' ? 'wrong_code' : 'failed',
          detail:
            stage === 's2_pin'
              ? 'The device did not accept the S2 PIN'
              : 'Secure pairing was cancelled; the device may have joined without security',
          step: null,
          state: null,
        };
      }
      if (ev.kind === 'inclusion_failed' || ev.kind === 'ended_without_device') {
        this.clearSession(session.id);
        return setupError('failed', 'Z-Wave inclusion stopped before a device joined');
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

  private onS2Aborted(): void {
    const session = this.active;
    if (!session) return;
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
    this.setPairingOpen(false, true);
    this.pushEvent({ kind: 's2_aborted' });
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
    const session: ActiveSession = {
      id: this.nextSessionId++,
      mode,
      targetRemoveNodeId,
      started: false,
      bootstrapping: false,
      nodeAdded: false,
      otherRemoved: false,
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
      if (session.waiter) {
        this.pushEvent({ kind: 'window_expired' });
      } else {
        // Nobody is waiting on this window any more: close it on the stick.
        void this.cancelSession(session.id);
      }
    }, ms);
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
   * task would then open the window with nobody watching.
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
        await raceWithTimeout(
          beginPromise.catch(() => false),
          this.ctx,
          this.stopTimeoutMs,
        );
      }
      try {
        if (session.mode === 'include') {
          await controller.stopInclusion();
        } else {
          await controller.stopExclusion();
        }
      } catch {
        // Controller may already have left inclusion or exclusion mode.
      }
    })().finally(() => {
      this.cancelling.delete(sessionId);
    });

    this.cancelling.set(sessionId, run);
    return run;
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

/** Waits for `promise` or `timeoutMs` (on the context's clock), whichever comes first; never rejects. */
function raceWithTimeout(
  promise: Promise<unknown>,
  ctx: IntegrationContext,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      timer.cancel();
      resolve();
    };
    const timer = ctx.setTimeout(finish, timeoutMs);
    promise.then(finish, finish);
  });
}
