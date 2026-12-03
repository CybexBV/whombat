// Inclusion (with S2 security class grant and 5-digit DSK PIN verification) and exclusion on a running
// Z-Wave instance, driven through the owner-only `controller` device capabilities in the shared shape.
import type { HouseCapabilityState } from '@whombat/core';
import type { ExclusionOptions, InclusionGrant, InclusionOptions, InclusionUserCallbacks } from 'zwave-js';
import type {
  InstanceEvents,
  IntegrationContext,
  NativeActionRequest,
  NativeActionResult,
} from '../integration.js';
import { CONTROLLER_CAP_KEYS, CONTROLLER_DEVICE_KEY } from './keys.js';

/** Default pairing window before automatically stopping inclusion/exclusion (60 seconds). */
export const DEFAULT_PAIRING_WINDOW_MS = 60_000;

// Numeric values from @zwave-js/core SecurityClass.
const SECURITY_CLASS_TO_NAME: Readonly<Record<number, string>> = {
  0: 's2_unauthenticated',
  1: 's2_authenticated',
  2: 's2_access_control',
  7: 's0_legacy',
};

const NAME_TO_SECURITY_CLASS: Readonly<Record<string, number>> = {
  s2_unauthenticated: 0,
  s2_authenticated: 1,
  s2_access_control: 2,
  s0_legacy: 7,
};

const FIVE_DIGIT_PIN_RE = /^\d{5}$/;

export interface ZwavePairingController {
  beginInclusion(options?: InclusionOptions): Promise<boolean>;
  stopInclusion(): Promise<boolean>;
  beginExclusion(options?: ExclusionOptions): Promise<boolean>;
  stopExclusion(): Promise<boolean>;
}

interface PendingGrant {
  requested: InclusionGrant;
  resolve: (grant: InclusionGrant | false) => void;
}

interface PendingPin {
  dsk: string;
  resolve: (pin: string | false) => void;
}

export type PairingPhase =
  | 'idle'
  | 'including'
  | 'excluding'
  | 'awaiting_security_grant'
  | 'awaiting_dsk_pin';

/**
 * Bridges zwave-js's async `InclusionUserCallbacks` (S2 grant + DSK PIN) and inclusion/exclusion lifecycle
 * onto Whombat's owner-only controller capabilities and `events.event`.
 */
export class InclusionCoordinator {
  private phase: PairingPhase = 'idle';
  private statusText = 'idle';
  private pendingGrant: PendingGrant | null = null;
  private pendingPin: PendingPin | null = null;
  private windowTimer: { cancel(): void } | null = null;
  private lastActionAt: Record<string, string | null> = {};
  private readonly pairingWindowMs: number;

  constructor(
    private readonly ctx: IntegrationContext,
    private readonly events: InstanceEvents,
    private readonly getController: () => ZwavePairingController | null,
    pairingWindowMs = DEFAULT_PAIRING_WINDOW_MS,
  ) {
    this.pairingWindowMs = pairingWindowMs;
  }

  /** Callbacks passed to `Driver` / `beginInclusion` for interactive S2 bootstrapping. */
  get userCallbacks(): InclusionUserCallbacks {
    return {
      grantSecurityClasses: (requested) => this.onGrantRequested(requested),
      validateDSKAndEnterPIN: (dsk) => this.onPinRequested(dsk),
      abort: () => this.onAborted(),
    };
  }

  get currentPhase(): PairingPhase {
    return this.phase;
  }

  get currentStatus(): string {
    return this.statusText;
  }

  /** Returns the current state for any capability on the `controller` device. */
  stateOf(capabilityKey: string, answering: boolean): HouseCapabilityState | null {
    const stale = !answering;
    if (capabilityKey === CONTROLLER_CAP_KEYS.pairingStatus) {
      return {
        available: answering,
        stale,
        lastChanged: this.lastActionAt[capabilityKey] ?? null,
        value: this.statusText,
      };
    }
    if (
      capabilityKey === CONTROLLER_CAP_KEYS.include ||
      capabilityKey === CONTROLLER_CAP_KEYS.exclude ||
      capabilityKey === CONTROLLER_CAP_KEYS.stopPairing ||
      capabilityKey === CONTROLLER_CAP_KEYS.s2Grant ||
      capabilityKey === CONTROLLER_CAP_KEYS.s2Pin
    ) {
      return {
        available: answering,
        stale,
        lastChanged: this.lastActionAt[capabilityKey] ?? null,
        lastPressedAt: this.lastActionAt[capabilityKey] ?? null,
      };
    }
    return null;
  }

  /** Called by the instance when zwave-js emits controller inclusion/exclusion lifecycle events. */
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
  ): void {
    const now = this.ctx.now();
    if (kind === 'inclusion_stopped' || kind === 'inclusion_failed' || kind === 'node_added') {
      this.clearWindowTimer();
      if (this.phase === 'including') {
        this.setStatus('idle', 'idle', true);
      }
      this.events.event?.(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.include, { kind, at: now });
      return;
    }
    if (kind === 'exclusion_stopped' || kind === 'exclusion_failed' || kind === 'node_removed') {
      this.clearWindowTimer();
      if (this.phase === 'excluding') {
        this.setStatus('idle', 'idle', true);
      }
      this.events.event?.(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.exclude, { kind, at: now });
      return;
    }
    if (kind === 'inclusion_started') {
      this.setStatus('including', 'including', true);
    } else if (kind === 'exclusion_started') {
      this.setStatus('excluding', 'excluding', true);
    }
  }

  /** Handles an action directed at the `controller` device. */
  async act(req: NativeActionRequest, answering: boolean): Promise<NativeActionResult> {
    if (!answering) {
      return { outcome: 'failed', errorCode: 'not_answering', detail: null };
    }
    const controller = this.getController();
    if (!controller) {
      return { outcome: 'failed', errorCode: 'not_answering', detail: null };
    }

    switch (req.capabilityKey) {
      case CONTROLLER_CAP_KEYS.include:
        if (req.action.kind !== 'press') {
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
        }
        return this.startInclusion(controller);

      case CONTROLLER_CAP_KEYS.exclude:
        if (req.action.kind !== 'press') {
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
        }
        return this.startExclusion(controller);

      case CONTROLLER_CAP_KEYS.stopPairing:
        if (req.action.kind !== 'press') {
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
        }
        return this.stopPairing(controller);

      case CONTROLLER_CAP_KEYS.s2Grant:
        if (req.action.kind !== 'set_value' || typeof req.action.value !== 'string') {
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
        }
        return this.submitGrant(req.action.value);

      case CONTROLLER_CAP_KEYS.s2Pin:
        if (req.action.kind !== 'set_value' || typeof req.action.value !== 'string') {
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
        }
        return this.submitPin(req.action.value);

      case CONTROLLER_CAP_KEYS.pairingStatus:
        return { outcome: 'failed', errorCode: 'read_only', detail: null };

      default:
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    }
  }

  /** Cancels any pending S2 prompts and timers on disconnect or stop. */
  reset(): void {
    this.clearWindowTimer();
    const grant = this.pendingGrant;
    this.pendingGrant = null;
    grant?.resolve(false);
    const pin = this.pendingPin;
    this.pendingPin = null;
    pin?.resolve(false);
    this.phase = 'idle';
    this.statusText = 'idle';
  }

  private async startInclusion(controller: ZwavePairingController): Promise<NativeActionResult> {
    if (this.phase !== 'idle') {
      return { outcome: 'failed', errorCode: 'refused', detail: 'Pairing is already active' };
    }
    try {
      // InclusionStrategy.Default = 0: S2 when supported, S0 when required, insecure otherwise.
      const started = await controller.beginInclusion({
        strategy: 0,
        userCallbacks: this.userCallbacks,
      });
      if (!started) {
        return { outcome: 'failed', errorCode: 'refused', detail: 'Controller refused inclusion' };
      }
      this.markPressed(CONTROLLER_CAP_KEYS.include);
      this.setStatus('including', 'including', true);
      this.events.event?.(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.include, {
        kind: 'inclusion_started',
        at: this.ctx.now(),
      });
      this.armWindowTimer(controller, 'include');
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return {
        outcome: 'failed',
        errorCode: 'failed',
        detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      };
    }
  }

  private async startExclusion(controller: ZwavePairingController): Promise<NativeActionResult> {
    if (this.phase !== 'idle') {
      return { outcome: 'failed', errorCode: 'refused', detail: 'Pairing is already active' };
    }
    try {
      // ExclusionStrategy.ExcludeOnly = 0.
      const started = await controller.beginExclusion({ strategy: 0 });
      if (!started) {
        return { outcome: 'failed', errorCode: 'refused', detail: 'Controller refused exclusion' };
      }
      this.markPressed(CONTROLLER_CAP_KEYS.exclude);
      this.setStatus('excluding', 'excluding', true);
      this.events.event?.(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.exclude, {
        kind: 'exclusion_started',
        at: this.ctx.now(),
      });
      this.armWindowTimer(controller, 'exclude');
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return {
        outcome: 'failed',
        errorCode: 'failed',
        detail: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
      };
    }
  }

  private async stopPairing(controller: ZwavePairingController): Promise<NativeActionResult> {
    const prevPhase = this.phase;
    this.reset();
    try {
      if (prevPhase === 'excluding') {
        await controller.stopExclusion();
      } else {
        await controller.stopInclusion();
      }
    } catch {
      // Controller may already have left inclusion/exclusion mode.
    }
    this.markPressed(CONTROLLER_CAP_KEYS.stopPairing);
    this.setStatus('idle', 'idle', true);
    return { outcome: 'done', errorCode: null, detail: null };
  }

  private onGrantRequested(requested: InclusionGrant): Promise<InclusionGrant | false> {
    this.clearWindowTimer();
    return new Promise((resolve) => {
      this.pendingGrant = { requested, resolve };
      const names = requested.securityClasses.map((c) => SECURITY_CLASS_TO_NAME[c] ?? String(c)).join(',');
      const suffix = requested.clientSideAuth ? `${names};csa` : names;
      this.setStatus('awaiting_security_grant', `awaiting_security_grant:${suffix}`, true);
      this.events.event?.(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.s2Grant, {
        kind: 's2_grant_requested',
        at: this.ctx.now(),
      });
    });
  }

  private onPinRequested(dsk: string): Promise<string | false> {
    this.clearWindowTimer();
    return new Promise((resolve) => {
      this.pendingPin = { dsk, resolve };
      // Only the public partial DSK suffix (without the secret 5-digit PIN) is exposed so the owner can verify the label.
      this.setStatus('awaiting_dsk_pin', `awaiting_dsk_pin:${dsk}`, true);
      this.events.event?.(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.s2Pin, {
        kind: 's2_pin_requested',
        at: this.ctx.now(),
      });
    });
  }

  private onAborted(): void {
    this.reset();
    this.setStatus('idle', 'idle', true);
    this.events.event?.(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.stopPairing, {
      kind: 's2_aborted',
      at: this.ctx.now(),
    });
  }

  private submitGrant(rawValue: string): NativeActionResult {
    const pending = this.pendingGrant;
    if (!pending) {
      return { outcome: 'failed', errorCode: 'refused', detail: 'No S2 security grant is waiting' };
    }
    const trimmed = rawValue.trim().toLowerCase();
    if (trimmed === 'reject' || trimmed === 'cancel') {
      this.pendingGrant = null;
      this.markPressed(CONTROLLER_CAP_KEYS.s2Grant);
      this.setStatus('idle', 'idle', true);
      pending.resolve(false);
      return { outcome: 'done', errorCode: null, detail: null };
    }

    let chosen: number[];
    let clientSideAuth = false;

    if (trimmed === 'accept_requested') {
      chosen = [...pending.requested.securityClasses];
      clientSideAuth = false;
    } else if (trimmed === 'accept_requested_csa') {
      chosen = [...pending.requested.securityClasses];
      clientSideAuth = pending.requested.clientSideAuth;
    } else {
      const tokens = trimmed
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      if (tokens.length === 0) {
        return { outcome: 'failed', errorCode: 'out_of_range', detail: 'Choose at least one security class' };
      }
      const selected: number[] = [];
      for (const tok of tokens) {
        if (tok === 'csa') {
          if (!pending.requested.clientSideAuth) {
            return { outcome: 'failed', errorCode: 'out_of_range', detail: 'Device did not request CSA' };
          }
          clientSideAuth = true;
          continue;
        }
        const cls = NAME_TO_SECURITY_CLASS[tok];
        if (cls === undefined || !pending.requested.securityClasses.includes(cls)) {
          return {
            outcome: 'failed',
            errorCode: 'out_of_range',
            detail: `Security class ${tok} was not requested by the device`,
          };
        }
        if (!selected.includes(cls)) selected.push(cls);
      }
      if (selected.length === 0) {
        return { outcome: 'failed', errorCode: 'out_of_range', detail: 'Choose at least one security class' };
      }
      chosen = selected;
    }

    this.pendingGrant = null;
    this.markPressed(CONTROLLER_CAP_KEYS.s2Grant);
    this.setStatus('including', 'including', true);
    pending.resolve({ securityClasses: chosen, clientSideAuth });
    return { outcome: 'done', errorCode: null, detail: null };
  }

  private submitPin(rawValue: string): NativeActionResult {
    const pending = this.pendingPin;
    if (!pending) {
      return { outcome: 'failed', errorCode: 'refused', detail: 'No S2 PIN prompt is waiting' };
    }
    const trimmed = rawValue.trim();
    if (trimmed.toLowerCase() === 'cancel' || trimmed.toLowerCase() === 'reject') {
      this.pendingPin = null;
      this.markPressed(CONTROLLER_CAP_KEYS.s2Pin);
      this.setStatus('idle', 'idle', true);
      pending.resolve(false);
      return { outcome: 'done', errorCode: null, detail: null };
    }
    // Validate strictly as 5 digits without ever echoing or logging the PIN.
    if (!FIVE_DIGIT_PIN_RE.test(trimmed)) {
      return { outcome: 'failed', errorCode: 'out_of_range', detail: 'PIN must be 5 digits' };
    }
    this.pendingPin = null;
    this.markPressed(CONTROLLER_CAP_KEYS.s2Pin);
    this.setStatus('including', 'including', true);
    pending.resolve(trimmed);
    return { outcome: 'done', errorCode: null, detail: null };
  }

  private armWindowTimer(controller: ZwavePairingController, kind: 'include' | 'exclude'): void {
    this.clearWindowTimer();
    this.windowTimer = this.ctx.setTimeout(() => {
      this.windowTimer = null;
      if (this.phase !== 'including' && this.phase !== 'excluding') return;
      void (kind === 'include' ? controller.stopInclusion() : controller.stopExclusion()).catch(() => {});
      this.setStatus('idle', 'idle', true);
    }, this.pairingWindowMs);
  }

  private clearWindowTimer(): void {
    this.windowTimer?.cancel();
    this.windowTimer = null;
  }

  private markPressed(capKey: string): void {
    const iso = new Date(this.ctx.now()).toISOString();
    this.lastActionAt[capKey] = iso;
    this.events.state(CONTROLLER_DEVICE_KEY, capKey, {
      available: true,
      stale: false,
      lastChanged: iso,
      lastPressedAt: iso,
    });
  }

  private setStatus(phase: PairingPhase, text: string, answering: boolean): void {
    this.phase = phase;
    this.statusText = text;
    const iso = new Date(this.ctx.now()).toISOString();
    this.lastActionAt[CONTROLLER_CAP_KEYS.pairingStatus] = iso;
    this.events.state(CONTROLLER_DEVICE_KEY, CONTROLLER_CAP_KEYS.pairingStatus, {
      available: answering,
      stale: !answering,
      lastChanged: iso,
      value: text,
    });
  }
}
