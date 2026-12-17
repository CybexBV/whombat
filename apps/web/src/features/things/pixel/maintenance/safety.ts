/**
 * Direct live Android safety checks for screen input gating and pre-action verification.
 *
 * Reads keyguard state (including Android 17 `KeyguardServiceDelegate` `showing=true/false`
 * under `dumpsys window policy`), all telephony modems, audio call mode, boot/user-0 unlock
 * state, and device model/codename directly over ADB, then combines them fail-closed with
 * the caller's paired-phone backup/Gateway context.
 */

import type { ExpectedPixelDevice } from '../transport';
import { PixelMaintenanceError, type PixelMaintenanceErrorCode } from './errors';
import {
  iterKeyValueLines,
  type PixelMaintenanceSessionLike,
  parseStrictBool,
  runBoundedCommand,
} from './shell';

export const DEFAULT_SAFETY_TIMEOUT_MS = 5_000;
/** Matches `LINK_GATEWAY_REPORT.freshS` (15 s). */
export const DEFAULT_SAFETY_CONTEXT_MAX_AGE_MS = 15_000;

export type PixelKeyguardState = 'unlocked' | 'locked' | 'ambiguous' | 'unknown';
export type PixelLineState = 'idle' | 'ringing' | 'active_call' | 'unknown';
export type PixelAudioMode =
  | 'normal'
  | 'ringtone'
  | 'in_call'
  | 'in_communication'
  | 'call_screening'
  | 'unknown';

export type PixelSafetyBlockReason =
  | 'device_mismatch'
  | 'boot_incomplete'
  | 'user_locked'
  | 'keyguard_locked'
  | 'keyguard_unknown'
  | 'keyguard_ambiguous'
  | 'line_ringing'
  | 'line_busy'
  | 'line_unknown'
  | 'backup_active'
  | 'backup_unknown'
  | 'gateway_busy'
  | 'gateway_status_unknown'
  | 'context_stale';

/**
 * Fresh owner-session context from `ThingPage.pixel` that ADB alone cannot observe
 * (failover guard / active backup internet, pending SMS / Gateway actions, offline recovery).
 */
export interface PixelCallerSafetyContext {
  /** `page.pixel.idle`: true only on a fresh authenticated idle Gateway report. */
  readonly gatewayIdle?: boolean | null;
  /** `page.pixel.backup`: true when Whombat mobile failover or guard is active. */
  readonly backupActive?: boolean | null;
  /** `page.pixel.offlineRecovery`: true only when daemon confirmed Gateway stopped while line idle. */
  readonly offlineRecovery?: boolean;
  /** Epoch ms when the page status was captured. Stale contexts fail closed. */
  readonly capturedAtMs?: number;
  /** Maximum permitted context age in ms (defaults to 15_000 ms). */
  readonly maxAgeMs?: number;
}

export interface ReadSafetyStateOptions {
  readonly context?: PixelCallerSafetyContext;
  readonly expectedDevice?: ExpectedPixelDevice;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** @internal Clock override for deterministic tests. */
  readonly nowMs?: number;
}

export interface PixelSafetySnapshot {
  readonly checkedAtMs: number;
  readonly keyguard: PixelKeyguardState;
  /** `true` when locked, `false` when confirmed unlocked, `null` when unknown or ambiguous. */
  readonly keyguardLocked: boolean | null;
  readonly userUnlocked: boolean | null;
  readonly bootCompleted: boolean | null;
  readonly line: PixelLineState;
  /** `true` only when every modem reported idle and audio mode is not in a call/ringtone. */
  readonly lineIdle: boolean | null;
  readonly modemCount: number | null;
  readonly audioMode: PixelAudioMode | null;
  readonly deviceVerified: boolean;
  readonly backupActive: boolean | null;
  readonly gatewayIdle: boolean | null;
  readonly offlineRecovery: boolean;
  readonly contextFresh: boolean | null;
  /**
   * True only when ADB readings confirm keyguard is unambiguously unlocked, Android modems
   * are idle, boot is not incomplete, and device identity matches. Does NOT include caller
   * backup/Gateway checks — use `interactionAllowed` for full gating.
   */
  readonly adbSafeForInput: boolean;
  /**
   * Fail-closed full gate for remote screen input and interactive controls: requires
   * `adbSafeForInput`, `backupActive === false`, `(gatewayIdle === true || offlineRecovery)`,
   * and fresh caller context.
   */
  readonly interactionAllowed: boolean;
  /** Closed list of every active blocker preventing full interaction. */
  readonly blockReasons: readonly PixelSafetyBlockReason[];
}

export type PixelSafetyPolicy =
  | 'screen_input'
  | 'screen_activity'
  | 'file_read'
  | 'file_write'
  | 'network_test'
  | 'update_screen';

const WS = '[ \t]';

/**
 * Fixed read-only Android safety probe (uid 2000).
 * Anchored `sed` filters ensure no phone numbers, window titles, or private strings leave Android.
 */
export const SAFETY_PROBE_CMD =
  'exec 2>/dev/null; ' +
  `getprop ro.product.model | sed -nE 's/^([A-Za-z0-9 _.-]{1,64})$/dev.model=\\1/p' | head -n 1; ` +
  `getprop ro.product.device | sed -nE 's/^([A-Za-z0-9_.-]{1,64})$/dev.device=\\1/p' | head -n 1; ` +
  `getprop sys.boot_completed | sed -nE 's/^([01])$/bt.done=\\1/p' | head -n 1; ` +
  `getprop sys.user.0.ce_available | sed -nE 's/^(true|false)$/bt.ce=\\1/p' | head -n 1; ` +
  `dumpsys -t 1 user | sed -nE '/UserInfo\\{0:/,/UserInfo\\{[1-9]/{` +
  '\n' +
  `s/^${WS}*State:${WS}*(RUNNING_UNLOCKED|RUNNING_LOCKED|RUNNING_UNLOCKING|BOOTING|STOPPING|SHUTDOWN).*$/bt.ust=\\1/p` +
  '\n' +
  `}' | head -n 1; ` +
  `dumpsys -t 2 window policy | sed -nE '` +
  `s/^${WS}*mShowingLockscreen=([A-Za-z0-9_]{1,16}).*$/kg.mlock=\\1/p` +
  '\n' +
  `s/^${WS}*isStatusBarKeyguard=([A-Za-z0-9_]{1,16}).*$/kg.sbar=\\1/p` +
  '\n' +
  `s/^${WS}*keyguardShowing=([A-Za-z0-9_]{1,16}).*$/kg.kshow=\\1/p` +
  '\n' +
  `/^${WS}*KeyguardServiceDelegate(${WS}|:|$)/,/^${WS}*(interactiveState=|KeyguardStateMonitor|WindowManagerPolicy|m[A-Z]|$)/{` +
  '\n' +
  `s/^${WS}*KeyguardServiceDelegate(${WS}|:|$).*$/kg.ksd=1/p` +
  '\n' +
  `s/^${WS}*showing=([A-Za-z0-9_]{1,16})(${WS}|$).*$/kg.ksd_show=\\1/p` +
  '\n' +
  `s/^${WS}*inputRestricted=([A-Za-z0-9_]{1,16})(${WS}|$).*$/kg.ksd_in=\\1/p` +
  '\n' +
  `s/^${WS}*occluded=([A-Za-z0-9_]{1,16})(${WS}|$).*$/kg.ksd_occ=\\1/p` +
  '\n' +
  `}' | head -n 16; ` +
  `dumpsys -t 2 telephony.registry | sed -nE '` +
  `s/^${WS}*Phone Id=([0-9]+)$/tel.phone=\\1/p` +
  '\n' +
  `s/^${WS}*mCallState=([0-9]+)$/tel.call=\\1/p` +
  '\n' +
  `s/^${WS}*mDefaultPhoneId=-?[0-9]+$/tel.end=1/p` +
  '\n' +
  `/^${WS}*(Phone Id|mCallState|mDefaultPhoneId)/s/.*/tel.invalid=1/p' | head -n 16; ` +
  `dumpsys -t 1 audio | sed -nE 's/^${WS}*In mode:${WS}*(MODE_NORMAL|MODE_RINGTONE|MODE_IN_CALL|MODE_IN_COMMUNICATION|MODE_CALL_SCREENING).*$/aud.mode=\\1/p' | head -n 1; true`;

function mapAudioMode(raw: string): PixelAudioMode | null {
  switch (raw) {
    case 'MODE_NORMAL':
      return 'normal';
    case 'MODE_RINGTONE':
      return 'ringtone';
    case 'MODE_IN_CALL':
      return 'in_call';
    case 'MODE_IN_COMMUNICATION':
      return 'in_communication';
    case 'MODE_CALL_SCREENING':
      return 'call_screening';
    default:
      return null;
  }
}

function parseTelephonyEvents(events: readonly string[]): {
  line: PixelLineState;
  modemCount: number | null;
} {
  // Expected strict sequence:
  // single-SIM: ['phone=0', 'call=<0|1|2>', 'end']
  // dual-SIM:   ['phone=0', 'call=<0|1|2>', 'phone=1', 'call=<0|1|2>', 'end']
  if (events.length !== 3 && events.length !== 5) {
    return { line: 'unknown', modemCount: null };
  }
  if (events[events.length - 1] !== 'end') {
    return { line: 'unknown', modemCount: null };
  }
  if (events[0] !== 'phone=0') {
    return { line: 'unknown', modemCount: null };
  }
  if (events.length === 5 && events[2] !== 'phone=1') {
    return { line: 'unknown', modemCount: null };
  }

  let hasRinging = false;
  let hasActiveCall = false;
  for (let i = 1; i < events.length - 1; i += 2) {
    const ev = events[i];
    if (ev === 'call=0') continue;
    if (ev === 'call=1') {
      hasRinging = true;
      continue;
    }
    if (ev === 'call=2') {
      hasActiveCall = true;
      continue;
    }
    return { line: 'unknown', modemCount: null };
  }

  const modemCount = events.length === 5 ? 2 : 1;
  if (hasActiveCall) return { line: 'active_call', modemCount };
  if (hasRinging) return { line: 'ringing', modemCount };
  return { line: 'idle', modemCount };
}

/**
 * Pure parser for `SAFETY_PROBE_CMD` output combined with caller safety context.
 * Strictly fail-closed on missing, partial, or conflicting keyguard/telephony readings.
 */
export function parseSafetyOutput(
  stdout: string,
  options: {
    readonly context?: PixelCallerSafetyContext;
    readonly expectedDevice?: ExpectedPixelDevice;
    readonly banner?: Pick<{ readonly model?: string; readonly device?: string }, 'model' | 'device'>;
    readonly nowMs?: number;
  } = {},
): PixelSafetySnapshot {
  const checkedAtMs = options.nowMs ?? Date.now();
  let model: string | null = null;
  let device: string | null = null;
  let bootCompleted: boolean | null = null;
  let ceUnlocked: boolean | null = null;
  let userStateUnlocked: boolean | null = null;

  let kgSeenTrue = false;
  let kgSeenFalse = false;
  let kgSeenInvalid = false;
  let ksdInputRestrictedTrue = false;
  let ksdOccludedTrue = false;

  const telEvents: string[] = [];
  let audioMode: PixelAudioMode | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'dev.model':
        if (model === null && v.length > 0) model = v;
        break;
      case 'dev.device':
        if (device === null && v.length > 0) device = v;
        break;
      case 'bt.done': {
        if (bootCompleted === null) {
          bootCompleted = parseStrictBool(v);
        }
        break;
      }
      case 'bt.ce': {
        if (ceUnlocked === null) {
          ceUnlocked = parseStrictBool(v);
        }
        break;
      }
      case 'bt.ust': {
        if (userStateUnlocked === null) {
          if (v === 'RUNNING_UNLOCKED') {
            userStateUnlocked = true;
          } else if (
            v === 'RUNNING_LOCKED' ||
            v === 'RUNNING_UNLOCKING' ||
            v === 'BOOTING' ||
            v === 'STOPPING' ||
            v === 'SHUTDOWN'
          ) {
            userStateUnlocked = false;
          }
        }
        break;
      }
      case 'kg.mlock':
      case 'kg.sbar':
      case 'kg.kshow':
      case 'kg.ksd_show': {
        const parsed = parseStrictBool(v);
        if (parsed === true) kgSeenTrue = true;
        else if (parsed === false) kgSeenFalse = true;
        else kgSeenInvalid = true;
        break;
      }
      case 'kg.ksd_in': {
        const parsed = parseStrictBool(v);
        if (parsed === true) ksdInputRestrictedTrue = true;
        else if (parsed === null) kgSeenInvalid = true;
        break;
      }
      case 'kg.ksd_occ': {
        const parsed = parseStrictBool(v);
        if (parsed === true) ksdOccludedTrue = true;
        else if (parsed === null) kgSeenInvalid = true;
        break;
      }
      case 'tel.phone':
        telEvents.push(`phone=${v}`);
        break;
      case 'tel.call':
        telEvents.push(`call=${v}`);
        break;
      case 'tel.end':
        telEvents.push('end');
        break;
      case 'tel.invalid':
        telEvents.push('invalid');
        break;
      case 'aud.mode': {
        if (audioMode === null) {
          audioMode = mapAudioMode(v);
        }
        break;
      }
    }
  }

  // Combine user-0 unlock signals fail-closed.
  let userUnlocked: boolean | null = null;
  if (ceUnlocked !== null && userStateUnlocked !== null) {
    userUnlocked = ceUnlocked && userStateUnlocked;
  } else if (ceUnlocked !== null) {
    userUnlocked = ceUnlocked;
  } else if (userStateUnlocked !== null) {
    userUnlocked = userStateUnlocked;
  }

  // Combine keyguard signals fail-closed: missing or ambiguous blocks all interaction.
  let keyguard: PixelKeyguardState;
  let keyguardLocked: boolean | null;
  if (kgSeenInvalid || (kgSeenTrue && kgSeenFalse)) {
    keyguard = 'ambiguous';
    keyguardLocked = null;
  } else if (!kgSeenTrue && !kgSeenFalse) {
    keyguard = 'unknown';
    keyguardLocked = null;
  } else if (kgSeenTrue) {
    keyguard = 'locked';
    keyguardLocked = true;
  } else if (ksdInputRestrictedTrue || ksdOccludedTrue) {
    // showing=false while inputRestricted=true or occluded=true is contradictory -> fail closed.
    keyguard = 'ambiguous';
    keyguardLocked = null;
  } else {
    keyguard = 'unlocked';
    keyguardLocked = false;
  }

  // Telephony + audio call check.
  const tel = parseTelephonyEvents(telEvents);
  let line: PixelLineState = tel.line;
  if (audioMode === 'in_call' || audioMode === 'call_screening') {
    line = 'active_call';
  } else if (audioMode === 'ringtone' && line !== 'active_call') {
    line = 'ringing';
  }
  const lineIdle: boolean | null = line === 'idle' ? true : line === 'unknown' ? null : false;

  // Verify connected device identity against expectedDevice (and session banner when available).
  let deviceVerified = true;
  const expectedModel = options.expectedDevice?.model ?? options.banner?.model;
  const expectedDeviceName = options.expectedDevice?.device ?? options.banner?.device;
  if (expectedModel && model !== expectedModel) {
    deviceVerified = false;
  }
  if (expectedDeviceName && device !== expectedDeviceName) {
    deviceVerified = false;
  }

  // Caller context freshness and backup/Gateway flags.
  const ctx = options.context;
  const backupActive = typeof ctx?.backupActive === 'boolean' ? ctx.backupActive : null;
  const gatewayIdle = typeof ctx?.gatewayIdle === 'boolean' ? ctx.gatewayIdle : null;
  const offlineRecovery = ctx?.offlineRecovery === true;

  let contextFresh: boolean | null = null;
  if (typeof ctx?.capturedAtMs === 'number' && Number.isFinite(ctx.capturedAtMs)) {
    const maxAgeMs =
      typeof ctx.maxAgeMs === 'number' && Number.isFinite(ctx.maxAgeMs) && ctx.maxAgeMs > 0
        ? ctx.maxAgeMs
        : DEFAULT_SAFETY_CONTEXT_MAX_AGE_MS;
    const ageMs = checkedAtMs - ctx.capturedAtMs;
    // Reject stale timestamps and implausibly far-future timestamps (> 5 s clock skew).
    contextFresh = ageMs <= maxAgeMs && ageMs >= -5_000;
  }

  const blockReasons: PixelSafetyBlockReason[] = [];
  if (!deviceVerified) blockReasons.push('device_mismatch');
  if (bootCompleted === false) blockReasons.push('boot_incomplete');
  if (userUnlocked === false) blockReasons.push('user_locked');

  if (keyguard === 'locked') blockReasons.push('keyguard_locked');
  else if (keyguard === 'unknown') blockReasons.push('keyguard_unknown');
  else if (keyguard === 'ambiguous') blockReasons.push('keyguard_ambiguous');

  if (line === 'active_call') blockReasons.push('line_busy');
  else if (line === 'ringing') blockReasons.push('line_ringing');
  else if (line === 'unknown') blockReasons.push('line_unknown');

  if (contextFresh === false) blockReasons.push('context_stale');

  if (backupActive === true) blockReasons.push('backup_active');
  else if (backupActive === null) blockReasons.push('backup_unknown');

  if (!offlineRecovery) {
    if (gatewayIdle === false) blockReasons.push('gateway_busy');
    else if (gatewayIdle === null) blockReasons.push('gateway_status_unknown');
  }

  const adbSafeForInput =
    deviceVerified && bootCompleted !== false && keyguard === 'unlocked' && line === 'idle';

  const interactionAllowed =
    adbSafeForInput &&
    contextFresh !== false &&
    backupActive === false &&
    (gatewayIdle === true || offlineRecovery);

  return {
    checkedAtMs,
    keyguard,
    keyguardLocked,
    userUnlocked,
    bootCompleted,
    line,
    lineIdle,
    modemCount: tel.modemCount,
    audioMode,
    deviceVerified,
    backupActive,
    gatewayIdle,
    offlineRecovery,
    contextFresh,
    adbSafeForInput,
    interactionAllowed,
    blockReasons,
  };
}

/**
 * Read live keyguard, Android modem line, boot/unlock, and device identity directly over ADB.
 * Never returns guesses; missing or ambiguous readings fail closed.
 */
export async function readPixelSafetyState(
  session: PixelMaintenanceSessionLike,
  options: ReadSafetyStateOptions = {},
): Promise<PixelSafetySnapshot> {
  const res = await runBoundedCommand(session, SAFETY_PROBE_CMD, {
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? DEFAULT_SAFETY_TIMEOUT_MS,
    maxStdoutBytes: 8 * 1024,
  });

  return parseSafetyOutput(res.stdout, {
    context: options.context,
    expectedDevice: options.expectedDevice,
    banner: session.banner,
    nowMs: options.nowMs,
  });
}

function blockReasonToErrorCode(reason: PixelSafetyBlockReason): PixelMaintenanceErrorCode {
  return reason;
}

/**
 * Evaluate a fresh `PixelSafetySnapshot` against an action policy and return all active
 * policy-specific block reasons (empty means permitted).
 */
export function evaluateSafetyPolicy(
  snapshot: PixelSafetySnapshot,
  policy: PixelSafetyPolicy,
): PixelSafetyBlockReason[] {
  const blockers: PixelSafetyBlockReason[] = [];

  if (!snapshot.deviceVerified) blockers.push('device_mismatch');
  if (snapshot.bootCompleted === false) blockers.push('boot_incomplete');
  if (snapshot.contextFresh === false) blockers.push('context_stale');

  const needsKeyguard =
    policy === 'screen_input' ||
    policy === 'screen_activity' ||
    policy === 'file_read' ||
    policy === 'file_write' ||
    policy === 'update_screen';

  if (needsKeyguard) {
    if (snapshot.keyguard === 'locked') blockers.push('keyguard_locked');
    else if (snapshot.keyguard === 'unknown') blockers.push('keyguard_unknown');
    else if (snapshot.keyguard === 'ambiguous') blockers.push('keyguard_ambiguous');
  }

  const needsUserUnlocked = policy === 'file_read' || policy === 'file_write' || policy === 'update_screen';
  if (needsUserUnlocked && snapshot.userUnlocked !== true) {
    blockers.push('user_locked');
  }

  const needsIdleLine =
    policy === 'screen_input' ||
    policy === 'screen_activity' ||
    policy === 'file_write' ||
    policy === 'network_test' ||
    policy === 'update_screen';

  if (needsIdleLine) {
    if (snapshot.line === 'active_call') blockers.push('line_busy');
    else if (snapshot.line === 'ringing') blockers.push('line_ringing');
    else if (snapshot.line === 'unknown') blockers.push('line_unknown');
  }

  const needsNoBackup =
    policy === 'screen_input' ||
    policy === 'screen_activity' ||
    policy === 'file_write' ||
    policy === 'network_test' ||
    policy === 'update_screen';

  if (needsNoBackup) {
    if (snapshot.backupActive === true) blockers.push('backup_active');
    else if (snapshot.backupActive === null) blockers.push('backup_unknown');
  }

  const needsGatewayIdle =
    policy === 'screen_input' ||
    policy === 'screen_activity' ||
    policy === 'file_write' ||
    policy === 'network_test' ||
    policy === 'update_screen';

  if (needsGatewayIdle) {
    const allowOffline = policy !== 'update_screen' && snapshot.offlineRecovery;
    if (!allowOffline) {
      if (snapshot.gatewayIdle === false) blockers.push('gateway_busy');
      else if (snapshot.gatewayIdle === null) blockers.push('gateway_status_unknown');
    }
  }

  return blockers;
}

/** Throw a typed `PixelMaintenanceError` with the primary failing gate if the policy is not met. */
export function assertSafetyPolicy(snapshot: PixelSafetySnapshot, policy: PixelSafetyPolicy): void {
  const blockers = evaluateSafetyPolicy(snapshot, policy);
  if (blockers.length > 0) {
    const primary = blockers[0] as PixelSafetyBlockReason;
    throw new PixelMaintenanceError(blockReasonToErrorCode(primary), {
      safety: snapshot,
      blockReasons: blockers,
    });
  }
}
