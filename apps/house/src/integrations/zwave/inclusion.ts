// Running-instance Z-Wave inclusion (with S2 security class choice and 5-digit DSK PIN), exclusion, and
// single-device removal (`beginSetup`, `continueSetup`, `removeDevice`). Pairing windows are opened only
// inside an owner-started instance setup (never via a button capability) and always close when aborted.
import type { HouseCapabilityState, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import type { ExclusionOptions, InclusionGrant, InclusionOptions, InclusionUserCallbacks } from 'zwave-js';
import type { InstanceEvents, InstanceSetupResult, IntegrationContext } from '../integration.js';
import { sanitizeDetail, type ZwaveSecurityKeys } from './config.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY, parseNodeIdFromDeviceKey } from './keys.js';

/** Default pairing window before automatically stopping inclusion/exclusion (60 seconds). */
export const DEFAULT_PAIRING_WINDOW_MS = 60_000;

/** Default timeout waiting for the next S2 step or device completion after submitting a grant/PIN. */
export const DEFAULT_S2_STEP_TIMEOUT_MS = 30_000;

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
  | { kind: 'inclusion_stopped' }
  | { kind: 'inclusion_failed' }
  | { kind: 'exclusion_stopped' }
  | { kind: 'exclusion_failed' };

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
  pendingGrant: PendingGrant | null;
  pendingPin: PendingPin | null;
  eventQueue: PairingEvent[];
  waiter: ((ev: PairingEvent) => void) | null;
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
 * Coordinates running-instance Z-Wave inclusion (including S2 security-class choice and 5-digit DSK PIN),
 * exclusion, and `removeDevice`, plus the read-only `controller:pairing_open` sensor state.
 */
export class InstancePairingCoordinator {
  private nextSessionId = 1;
  private active: ActiveSession | null = null;
  private pairingOpen = false;
  private lastChanged: string | null = null;
  private readonly pairingWindowMs: number;
  private readonly s2StepTimeoutMs: number;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly events: InstanceEvents,
    private readonly getController: () => ZwavePairingController | null,
    private readonly keys?: ZwaveSecurityKeys,
    options?: { pairingWindowMs?: number; s2StepTimeoutMs?: number },
  ) {
    this.pairingWindowMs = options?.pairingWindowMs ?? DEFAULT_PAIRING_WINDOW_MS;
    this.s2StepTimeoutMs = options?.s2StepTimeoutMs ?? DEFAULT_S2_STEP_TIMEOUT_MS;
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
  onControllerEvent(
    kind:
      | 'inclusion_started'
      | 'inclusion_stopped'
      | 'inclusion_failed'
      | 'exclusion_started'
      | 'exclusion_stopped'
      | 'exclusion_failed'
      | 'node_added'
      | 'node_removed',
    node?: { nodeId: number; title: string },
  ): void {
    if (kind === 'inclusion_started' || kind === 'exclusion_started') {
      this.setPairingOpen(true, true);
      return;
    }
    if (kind === 'node_added' && node) {
      this.setPairingOpen(false, true);
      this.pushEvent({ kind: 'node_added', nodeId: node.nodeId, title: node.title });
      return;
    }
    if (kind === 'node_removed' && node) {
      this.setPairingOpen(false, true);
      this.pushEvent({ kind: 'node_removed', nodeId: node.nodeId, title: node.title });
      return;
    }
    if (
      kind === 'inclusion_stopped' ||
      kind === 'inclusion_failed' ||
      kind === 'exclusion_stopped' ||
      kind === 'exclusion_failed'
    ) {
      this.setPairingOpen(false, true);
      this.pushEvent({ kind });
    }
  }

  /** Starts an owner-initiated device inclusion or exclusion turn on the running Z-Wave instance. */
  async beginSetup(
    _from: { found: unknown; host: string | null },
    signal: AbortSignal,
    answering: boolean,
  ): Promise<InstanceSetupResult> {
    if (!answering || !this.getController()) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: 'Z-Wave controller is not answering',
        step: null,
        state: null,
      };
    }
    if (signal.aborted) {
      return { kind: 'error', errorCode: 'timed_out', detail: 'Setup cancelled', step: null, state: null };
    }
    if (this.active) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: 'Another Z-Wave pairing session is already open',
        step: null,
        state: null,
      };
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
    if (!answering) {
      await this.cancelActiveSession();
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: 'Z-Wave controller is not answering',
        step: null,
        state: null,
      };
    }
    const controller = this.getController();
    if (!controller) {
      await this.cancelActiveSession();
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: 'Z-Wave controller is not answering',
        step: null,
        state: null,
      };
    }
    const state = parseInstanceSetupState(rawState);
    if (!state) {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Invalid Z-Wave pairing state',
        step: null,
        state: null,
      };
    }

    if (signal.aborted) {
      if ('sessionId' in state) {
        await this.cancelSession(state.sessionId);
      }
      return { kind: 'error', errorCode: 'timed_out', detail: 'Pairing cancelled', step: null, state: null };
    }

    if (state.phase === 'choose_action') {
      return this.handleChooseAction(controller, answer, signal);
    }

    const session = this.active;
    if (!session || session.id !== state.sessionId) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: 'This Z-Wave pairing session is no longer active',
        step: null,
        state: null,
      };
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
    try {
      const started = await raceWithAbort(controller.beginExclusion({ strategy: 0 }), signal);
      if (!started) {
        this.clearSession(session.id);
        return { outcome: 'refused', detail: 'Controller refused exclusion mode' };
      }
    } catch (err) {
      await this.cancelSession(session.id);
      return {
        outcome: 'refused',
        detail: signal.aborted
          ? 'Removal cancelled'
          : sanitizeDetail(err instanceof Error ? err.message : String(err), this.keys),
      };
    }

    this.setPairingOpen(true, true);

    while (this.isActiveSession(session.id)) {
      const ev = await this.waitForEvent(session, signal, null);
      if (ev.kind === 'aborted') {
        await this.cancelSession(session.id);
        return {
          outcome: 'refused',
          detail:
            'Put the device into exclusion mode while removing it, or disconnect it so it can be forgotten',
        };
      }
      if (ev.kind === 'node_removed' && ev.nodeId === nodeId) {
        await this.cancelSession(session.id);
        return { outcome: 'unpaired' };
      }
      if (ev.kind === 'exclusion_stopped' || ev.kind === 'exclusion_failed') {
        this.clearSession(session.id);
        this.setPairingOpen(false, true);
        return {
          outcome: 'refused',
          detail: 'Exclusion stopped before the device left the network',
        };
      }
    }

    return { outcome: 'refused', detail: 'Removal interrupted' };
  }

  /** Cancels any active pairing session, S2 prompts, and timers on disconnect or instance stop. */
  reset(): void {
    const session = this.active;
    this.active = null;
    if (session) {
      this.cleanupSessionWaiters(session);
    }
    this.pairingOpen = false;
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
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: 'Another Z-Wave pairing session is already open',
        step: null,
        state: null,
      };
    }

    const session = this.createSession(action);
    this.bindAbortSignal(session, signal);
    const windowSeconds = Math.max(5, Math.min(600, Math.round(this.pairingWindowMs / 1000)));

    try {
      const started =
        action === 'include'
          ? await raceWithAbort(
              controller.beginInclusion({ strategy: 0, userCallbacks: this.userCallbacks }),
              signal,
            )
          : await raceWithAbort(controller.beginExclusion({ strategy: 0 }), signal);
      if (!started) {
        this.clearSession(session.id);
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: action === 'include' ? 'Controller refused inclusion' : 'Controller refused exclusion',
          step: null,
          state: null,
        };
      }
    } catch (err) {
      await this.cancelSession(session.id);
      if (signal.aborted) {
        return {
          kind: 'error',
          errorCode: 'timed_out',
          detail: 'Pairing cancelled',
          step: null,
          state: null,
        };
      }
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: sanitizeDetail(err instanceof Error ? err.message : String(err), this.keys),
        step: null,
        state: null,
      };
    }

    this.setPairingOpen(true, true);

    if (action === 'include') {
      return {
        kind: 'step',
        step: {
          kind: 'pairing_window',
          stepKey: 'zwave.step.include_window',
          seconds: windowSeconds,
        },
        state: { phase: 'including', sessionId: session.id } satisfies InstanceSetupState,
      };
    }
    return {
      kind: 'step',
      step: {
        kind: 'pairing_window',
        stepKey: 'zwave.step.exclude_window',
        seconds: windowSeconds,
      },
      state: { phase: 'excluding', sessionId: session.id } satisfies InstanceSetupState,
    };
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
        step: {
          kind: 'pairing_window',
          stepKey: 'zwave.step.include_window',
          seconds: Math.max(5, Math.min(600, Math.round(this.pairingWindowMs / 1000))),
        },
        state: { phase: 'including', sessionId: session.id } satisfies InstanceSetupState,
      };
    }
    return this.awaitInclusionProgress(session, signal, this.pairingWindowMs, 'include');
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
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: 'S2 security grant prompt expired',
        step: null,
        state: null,
      };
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
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: 'No S2 security classes were granted',
        step: null,
        state: null,
      };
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
    pending.resolve({ securityClasses: selected, clientSideAuth: false });
    return this.awaitInclusionProgress(session, signal, this.s2StepTimeoutMs, 's2_grant');
  }

  private async handleS2PinTurn(
    session: ActiveSession,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> {
    const pending = session.pendingPin;
    if (!pending) {
      await this.cancelSession(session.id);
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: 'S2 PIN prompt expired',
        step: null,
        state: null,
      };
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
    pending.resolve(trimmed);
    return this.awaitInclusionProgress(session, signal, this.s2StepTimeoutMs, 's2_pin');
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
        step: {
          kind: 'pairing_window',
          stepKey: 'zwave.step.exclude_window',
          seconds: Math.max(5, Math.min(600, Math.round(this.pairingWindowMs / 1000))),
        },
        state: { phase: 'excluding', sessionId: session.id } satisfies InstanceSetupState,
      };
    }

    while (this.active?.id === session.id) {
      const ev = await this.waitForEvent(session, signal, this.pairingWindowMs);
      if (ev.kind === 'aborted') {
        await this.cancelSession(session.id);
        return {
          kind: 'error',
          errorCode: 'timed_out',
          detail: 'Exclusion cancelled',
          step: null,
          state: null,
        };
      }
      if (ev.kind === 'timed_out') {
        await this.cancelSession(session.id);
        return {
          kind: 'error',
          errorCode: 'timed_out',
          detail: 'No Z-Wave device was excluded before the window closed',
          step: null,
          state: null,
        };
      }
      if (ev.kind === 'node_removed') {
        this.clearSession(session.id);
        this.setPairingOpen(false, true);
        return { kind: 'done', config: null, title: ev.title };
      }
      if (ev.kind === 'exclusion_stopped' || ev.kind === 'exclusion_failed') {
        this.clearSession(session.id);
        this.setPairingOpen(false, true);
        return {
          kind: 'error',
          errorCode: 'failed',
          detail: 'Exclusion stopped without removing a device',
          step: null,
          state: null,
        };
      }
    }

    return {
      kind: 'error',
      errorCode: 'timed_out',
      detail: 'Exclusion interrupted',
      step: null,
      state: null,
    };
  }

  private async awaitInclusionProgress(
    session: ActiveSession,
    signal: AbortSignal,
    timeoutMs: number,
    stage: 'include' | 's2_grant' | 's2_pin',
  ): Promise<InstanceSetupResult> {
    while (this.active?.id === session.id) {
      const ev = await this.waitForEvent(session, signal, timeoutMs);
      if (ev.kind === 'aborted') {
        await this.cancelSession(session.id);
        return {
          kind: 'error',
          errorCode: 'timed_out',
          detail: 'Inclusion cancelled',
          step: null,
          state: null,
        };
      }
      if (ev.kind === 'timed_out') {
        await this.cancelSession(session.id);
        return {
          kind: 'error',
          errorCode: 'timed_out',
          detail:
            stage === 'include'
              ? 'No Z-Wave device joined before the pairing window closed'
              : 'Timed out waiting for the Z-Wave device to finish S2 pairing',
          step: null,
          state: null,
        };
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
        this.setPairingOpen(false, true);
        return { kind: 'done', config: null, title: ev.title };
      }
      if (ev.kind === 's2_aborted' || ev.kind === 'inclusion_failed' || ev.kind === 'inclusion_stopped') {
        this.clearSession(session.id);
        this.setPairingOpen(false, true);
        return {
          kind: 'error',
          errorCode: stage === 's2_pin' ? 'wrong_code' : 'failed',
          detail:
            stage === 's2_pin'
              ? 'The device did not accept the S2 PIN'
              : 'Z-Wave inclusion stopped before a device joined',
          step: null,
          state: null,
        };
      }
    }

    return {
      kind: 'error',
      errorCode: 'timed_out',
      detail: 'Inclusion interrupted',
      step: null,
      state: null,
    };
  }

  private onGrantRequested(requested: InclusionGrant): Promise<InclusionGrant | false> {
    const session = this.active;
    if (session?.mode !== 'include') {
      return Promise.resolve(false);
    }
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

  private isActiveSession(sessionId: number): boolean {
    return this.active?.id === sessionId;
  }

  private createSession(mode: 'include' | 'exclude', targetRemoveNodeId?: number): ActiveSession {
    const session: ActiveSession = {
      id: this.nextSessionId++,
      mode,
      targetRemoveNodeId,
      pendingGrant: null,
      pendingPin: null,
      eventQueue: [],
      waiter: null,
      abortCleanups: [],
    };
    this.active = session;
    return session;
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

  private waitForEvent(
    session: ActiveSession,
    signal: AbortSignal,
    timeoutMs: number | null,
  ): Promise<PairingEvent | { kind: 'aborted' } | { kind: 'timed_out' }> {
    const queued = session.eventQueue.shift();
    if (queued) return Promise.resolve(queued);
    if (signal.aborted) return Promise.resolve({ kind: 'aborted' });

    return new Promise((resolve) => {
      let settled = false;
      const done = (result: PairingEvent | { kind: 'aborted' } | { kind: 'timed_out' }) => {
        if (settled) return;
        settled = true;
        if (session.waiter === onEvent) session.waiter = null;
        timer?.cancel();
        signal.removeEventListener('abort', onAbort);
        resolve(result);
      };

      const onEvent = (ev: PairingEvent) => done(ev);
      const onAbort = () => done({ kind: 'aborted' });
      session.waiter = onEvent;
      signal.addEventListener('abort', onAbort, { once: true });
      const timer =
        timeoutMs !== null ? this.ctx.setTimeout(() => done({ kind: 'timed_out' }), timeoutMs) : null;
    });
  }

  private async cancelActiveSession(): Promise<void> {
    if (!this.active) return;
    await this.cancelSession(this.active.id);
  }

  private async cancelSession(sessionId: number): Promise<void> {
    const session = this.active;
    if (!session || session.id !== sessionId) return;
    this.active = null;
    this.cleanupSessionWaiters(session);

    const controller = this.getController();
    this.setPairingOpen(false, Boolean(controller));
    if (controller) {
      try {
        if (session.mode === 'include') {
          await controller.stopInclusion();
        } else {
          await controller.stopExclusion();
        }
      } catch {
        // Controller may already have left inclusion or exclusion mode.
      }
    }
  }

  private clearSession(sessionId: number): void {
    const session = this.active;
    if (!session || session.id !== sessionId) return;
    this.active = null;
    for (const fn of session.abortCleanups.splice(0)) fn();
    session.waiter = null;
  }

  private cleanupSessionWaiters(session: ActiveSession): void {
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
    session.waiter = null;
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
