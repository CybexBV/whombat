/**
 * Supervised Android update status, preflight checks, downloadable RFC 5545 calendar reminder,
 * and owner-approved Android System Update screen launcher (Item 7).
 *
 * Strictly read-only except for launching Android's public `SYSTEM_UPDATE_SETTINGS` activity
 * after owner confirmation and live safety rechecks. Never runs root tools, OTA commands,
 * settings writes, or reboots.
 */

import type { ExpectedPixelDevice } from '../transport';
import { PixelMaintenanceError } from './errors';
import {
  assertSafetyPolicy,
  evaluateSafetyPolicy,
  type PixelCallerSafetyContext,
  type PixelSafetyBlockReason,
  type PixelSafetySnapshot,
  readPixelSafetyState,
} from './safety';
import {
  iterKeyValueLines,
  type PixelMaintenanceSessionLike,
  parseFloatInRange,
  parseIntInRange,
  parseStrictBool,
  runBoundedCommand,
} from './shell';

export const DEFAULT_UPDATE_TIMEOUT_MS = 10_000;
export const MIN_UPDATE_BATTERY_PERCENT = 50;
export const MIN_UPDATE_STORAGE_FREE_MB = 4_096;
export const MIN_REMINDER_LEAD_MS = 60_000;
export const MAX_REMINDER_HORIZON_MS = 365 * 24 * 60 * 60 * 1000;
export const DEFAULT_REMINDER_DURATION_MINUTES = 45;
export const DEFAULT_REMINDER_ALARM_MINUTES = 15;

export type PixelAndroidUpdateStatusCode =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'finalizing'
  | 'needs_reboot'
  | 'error'
  | 'rolling_back'
  | 'disabled'
  | 'needs_permission'
  | 'unknown';

export interface PixelAndroidUpdateStatus {
  readonly checkedAtMs: number;
  readonly status: PixelAndroidUpdateStatusCode;
  readonly progressPercent: number | null;
  readonly rebootRequired: boolean | null;
  readonly securityUpdate: boolean | null;
  readonly autoUpdateDisabled: boolean | null;
  readonly activeSlot: 'a' | 'b' | null;
  readonly androidRelease: string | null;
  readonly sdkLevel: number | null;
  readonly securityPatch: string | null;
  readonly buildId: string | null;
}

export type PixelVerifiedBootState = 'green' | 'yellow' | 'orange' | 'red' | 'unknown';
export type PixelBatteryChargeState = 'charging' | 'full' | 'paused' | 'unplugged' | 'unknown';
export type PixelBatteryPluggedState = 'usb' | 'ac' | 'wireless' | 'dock' | 'none' | 'unknown';
export type PixelBatteryHealthState =
  | 'good'
  | 'overheat'
  | 'dead'
  | 'over_voltage'
  | 'cold'
  | 'failure'
  | 'unknown';
export type PixelThermalStatus =
  | 'none'
  | 'light'
  | 'moderate'
  | 'severe'
  | 'critical'
  | 'emergency'
  | 'shutdown'
  | 'unknown';

export type PixelRootUpdateRiskCode =
  | 'may_lose_root'
  | 'ota_may_fail_with_modified_boot'
  | 'requires_manual_post_update_unlock'
  | 'root_state_unknown';

export type PixelUpdateBlockerCode =
  | PixelSafetyBlockReason
  | 'usb_contaminant'
  | 'usb_not_connected'
  | 'not_plugged_in'
  | 'power_state_unknown'
  | 'battery_unknown'
  | 'battery_too_low'
  | 'battery_health_fault'
  | 'thermal_throttling'
  | 'storage_unknown'
  | 'storage_too_low';

export type PixelUpdateWarningCode =
  | 'rooted_update_risk'
  | 'root_state_unknown'
  | 'charging_paused'
  | 'usb_tether_off'
  | 'device_warm'
  | 'update_in_progress'
  | 'reboot_required_by_owner'
  | 'auto_update_enabled';

export type PixelPreflightCheckStatus = 'pass' | 'warn' | 'block' | 'unknown';

export interface PixelUpdatePreflight {
  readonly checkedAtMs: number;
  readonly requiresOwnerPresence: true;
  readonly update: PixelAndroidUpdateStatus;
  readonly safety: PixelSafetySnapshot;
  readonly checks: {
    readonly rootRisk: {
      readonly status: 'elevated' | 'not_detected' | 'unknown';
      readonly bootloaderLocked: boolean | null;
      readonly verifiedBoot: PixelVerifiedBootState;
      readonly gatewayUsesRoot: boolean | null;
      readonly risks: readonly PixelRootUpdateRiskCode[];
    };
    readonly powerAndUsb: {
      readonly status: PixelPreflightCheckStatus;
      readonly plugged: PixelBatteryPluggedState;
      readonly charge: PixelBatteryChargeState;
      readonly usbConnected: boolean | null;
      readonly usbConfigured: boolean | null;
      readonly usbContaminant: boolean | null;
      readonly tetherActive: boolean | null;
    };
    readonly battery: {
      readonly status: PixelPreflightCheckStatus;
      readonly percent: number | null;
      readonly minRequiredPercent: number;
      readonly health: PixelBatteryHealthState;
      readonly tempDeciC: number | null;
      readonly thermalStatus: PixelThermalStatus;
    };
    readonly storage: {
      readonly status: PixelPreflightCheckStatus;
      readonly totalMb: number | null;
      readonly freeMb: number | null;
      readonly minRequiredFreeMb: number;
      readonly lowStorage: boolean | null;
    };
    readonly lineAndBackup: {
      readonly status: PixelPreflightCheckStatus;
      readonly blockers: readonly PixelSafetyBlockReason[];
    };
  };
  readonly blockers: readonly PixelUpdateBlockerCode[];
  readonly warnings: readonly PixelUpdateWarningCode[];
  /** True only when zero blockers exist and keyguard + user-0 are unlocked. */
  readonly canOpenUpdateScreen: boolean;
}

export interface ReadUpdateStatusOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly nowMs?: number;
}

export interface PreflightUpdateOptions {
  readonly context?: PixelCallerSafetyContext;
  readonly expectedDevice?: ExpectedPixelDevice;
  /** `page.pixel.root`: true when Link Gateway currently uses root, false when confirmed no root, null/undefined if unknown. */
  readonly gatewayRootAccess?: boolean | null;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly nowMs?: number;
}

export interface OpenUpdateScreenOptions extends PreflightUpdateOptions {
  /** Must be explicitly true after owner approval. */
  readonly confirmed: boolean;
  /** Must be true when `checks.rootRisk.status` is `'elevated'` or `'unknown'`. */
  readonly acknowledgedRootRisk?: boolean;
}

export interface OpenUpdateScreenResult {
  readonly opened: boolean;
  readonly verified: 'confirmed' | 'unconfirmed';
  readonly preflight: PixelUpdatePreflight;
}

export interface PixelUpdateReminderInput {
  /** Scheduled start time (must be at least 1 minute in the future and within 365 days). */
  readonly startAt: Date | string;
  /** Duration in minutes (15..180, default 45). */
  readonly durationMinutes?: number;
  /** Reminder alarm minutes before start (0..1440, default 15, or null for no VALARM). */
  readonly alarmMinutesBefore?: number | null;
  /** Short calendar event title (caller-supplied localized title; max 120 chars). */
  readonly summary?: string;
  /** Optional caller-supplied localized checklist description (max 2000 chars). */
  readonly description?: string;
  /** Optional safe OS facts appended in structured form (no serials/secrets). */
  readonly osFacts?: {
    readonly androidRelease?: string | null;
    readonly securityPatch?: string | null;
    readonly activeSlot?: 'a' | 'b' | null;
    readonly rootedRisk?: boolean;
  };
  /** @internal Clock override for deterministic tests. */
  readonly now?: Date;
}

export interface PixelUpdateReminderFile {
  readonly fileName: string;
  readonly mimeType: 'text/calendar; charset=utf-8';
  readonly content: string;
  readonly sizeBytes: number;
  readonly startAtIso: string;
  readonly endAtIso: string;
  readonly requiresOwnerPresence: true;
}

const WS = '[ \t]';
const NWS = '[^ \t]';
const ANDROID_RELEASE_RE = /^[0-9]{1,2}(?:\.[0-9]{1,2}){0,2}$/;
const SECURITY_PATCH_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const BUILD_ID_RE = /^[A-Za-z0-9._-]{2,32}$/;

const UPDATE_ENGINE_STATUS_PATTERN =
  '(UPDATE_STATUS_)?(IDLE|CHECKING_FOR_UPDATE|UPDATE_AVAILABLE|DOWNLOADING|VERIFYING|FINALIZING|UPDATED_NEED_REBOOT|REPORTING_ERROR_EVENT|ATTEMPTING_ROLLBACK|DISABLED|NEED_PERMISSION_TO_UPDATE)';

export const UPDATE_STATUS_CMD =
  'exec 2>/dev/null; ' +
  `getprop ro.boot.slot_suffix | sed -nE 's/^_([ab])$/up.slot=\\1/p' | head -n 1; ` +
  `getprop ro.build.version.release | sed -nE 's/^([0-9]{1,2}(\\.[0-9]{1,2}){0,2})$/up.rel=\\1/p' | head -n 1; ` +
  `getprop ro.build.version.sdk | sed -nE 's/^([0-9]{1,2})$/up.sdk=\\1/p' | head -n 1; ` +
  `getprop ro.build.version.security_patch | sed -nE 's/^([0-9]{4}-[0-9]{2}-[0-9]{2})$/up.pat=\\1/p' | head -n 1; ` +
  `getprop ro.build.id | sed -nE 's/^([A-Za-z0-9._-]{2,32})$/up.bid=\\1/p' | head -n 1; ` +
  `settings get global ota_disable_automatic_update | sed -nE 's/^([01])$/up.noauto=\\1/p' | head -n 1; ` +
  `ue='${UPDATE_ENGINE_STATUS_PATTERN}'; ` +
  `dumpsys -t 2 update_engine | sed -nE '` +
  `/CURRENT_OP=/{` +
  '\n' +
  `h; s/^.*CURRENT_OP=('"$ue"').*$/up.eng=\\1/p; g` +
  '\n' +
  `}` +
  '\n' +
  `/^${WS}*status[=:]/{` +
  '\n' +
  `h; s/^${WS}*status[=:]${WS}*(10|[0-9]|'"$ue"').*$/up.eng=\\1/p; g` +
  '\n' +
  `}` +
  '\n' +
  `/PROGRESS=/s/^.*PROGRESS=([01](\\.[0-9]+)?).*$/up.prog=\\1/p' | head -n 4; ` +
  `dumpsys -t 2 system_update | sed -nE '` +
  `/status=[0-5]/{` +
  '\n' +
  `h; s/^.*status=([0-5]).*$/up.sys=\\1/p; g` +
  '\n' +
  `}` +
  '\n' +
  `/is_security_update=(true|false)/s/^.*is_security_update=(true|false).*$/up.sec=\\1/p' | head -n 4; true`;

export const UPDATE_PREFLIGHT_ENV_CMD =
  'exec 2>/dev/null; ' +
  `getprop ro.boot.verifiedbootstate | sed -nE 's/^(green|yellow|orange|red)$/hw.vb=\\1/p' | head -n 1; ` +
  `getprop ro.boot.flash.locked | sed -nE 's/^([01])$/hw.bl=\\1/p' | head -n 1; ` +
  `getprop ro.boot.vbmeta.device_state | sed -nE 's/^(locked|unlocked)$/hw.bl2=\\1/p' | head -n 1; ` +
  `df -k /data | sed -nE 's/^(${NWS}+${WS}+|${WS}*)([0-9]+)${WS}+[0-9]+${WS}+([0-9]+)${WS}+([0-9]{1,3})%${WS}+\\/data${WS}*$/st.df=\\2,\\3,\\4/p' | head -n 1; ` +
  `dumpsys -t 1 devicestoragemonitor | sed -nE 's/^.*mIsLow=(true|false).*$/st.low=\\1/p; s/^.*level=(NORMAL|LOW|FULL).*$/st.lvl=\\1/p' | head -n 2; ` +
  `dumpsys -t 1 battery | sed -nE '` +
  `s/^${WS}*AC powered:${WS}*(true|false)${WS}*$/bat.ac=\\1/p` +
  '\n' +
  `s/^${WS}*USB powered:${WS}*(true|false)${WS}*$/bat.usb=\\1/p` +
  '\n' +
  `s/^${WS}*Wireless powered:${WS}*(true|false)${WS}*$/bat.wl=\\1/p` +
  '\n' +
  `s/^${WS}*Dock powered:${WS}*(true|false)${WS}*$/bat.dk=\\1/p` +
  '\n' +
  `s/^${WS}*status:${WS}*([0-9]+)${WS}*$/bat.st=\\1/p` +
  '\n' +
  `s/^${WS}*health:${WS}*([0-9]+)${WS}*$/bat.hl=\\1/p` +
  '\n' +
  `s/^${WS}*level:${WS}*([0-9]+)${WS}*$/bat.lv=\\1/p` +
  '\n' +
  `s/^${WS}*scale:${WS}*([0-9]+)${WS}*$/bat.sc=\\1/p` +
  '\n' +
  `s/^${WS}*temperature:${WS}*(-?[0-9]+)${WS}*$/bat.tc=\\1/p' | head -n 16; ` +
  `dumpsys -t 1 thermalservice | sed -nE 's/^${WS}*Current Status:${WS}*([0-6]).*$/hw.thst=\\1/p' | head -n 1; ` +
  `dumpsys -t 1 usb | sed -nE '` +
  `s/^${WS}*mConnected[=:]${WS}*(true|false).*$/usb.conn=\\1/p` +
  '\n' +
  `s/^${WS}*mConfigured[=:]${WS}*(true|false).*$/usb.conf=\\1/p` +
  '\n' +
  `/contaminant/s/^.*contaminant[^=]*=(DETECTED|NOT_DETECTED|DISABLED|NOT_SUPPORTED).*$/usb.cont=\\1/p' | head -n 8; ` +
  `dumpsys -t 1 tethering | sed -nE '` +
  `s/^.*(ncm|rndis|usb)[0-9].*(Tethered|TETHERED|state=tethered).*$/usb.tact=true/p` +
  '\n' +
  `s/^${WS}*Tethered:${WS}*\\[.*(ncm|rndis|usb)[0-9].*\\].*$/usb.tact=true/p` +
  '\n' +
  `s/^${WS}*Tethered:${WS}*\\[\\].*$/usb.tact=false/p' | head -n 3; true`;

export const OPEN_UPDATE_SCREEN_CMD =
  'exec 2>/dev/null; ' +
  `am start -W --user 0 -a android.settings.SYSTEM_UPDATE_SETTINGS | sed -nE '` +
  `s/^Status:${WS}*(ok|timeout).*$/am.st=\\1/p` +
  '\n' +
  `s/^Complete$/am.done=1/p` +
  '\n' +
  `s/^Error:.*$/am.err=1/p' | head -n 6; ` +
  `dumpsys -t 2 activity activities | sed -nE '` +
  `/ResumedActivity:|topResumedActivity=/ {` +
  '\n' +
  `/com\\.google\\.android\\.gms\\/.*update|com\\.android\\.settings|SystemUpdate/s/^.*$/act.res=update_settings/p` +
  '\n' +
  `}' | head -n 2; true`;

function mapUpdateEngineStatus(raw: string): PixelAndroidUpdateStatusCode | null {
  const v = raw.startsWith('UPDATE_STATUS_') ? raw.slice('UPDATE_STATUS_'.length) : raw;
  switch (v) {
    case '0':
    case 'IDLE':
      return 'idle';
    case '1':
    case 'CHECKING_FOR_UPDATE':
      return 'checking';
    case '2':
    case 'UPDATE_AVAILABLE':
      return 'available';
    case '3':
    case 'DOWNLOADING':
      return 'downloading';
    case '4':
    case 'VERIFYING':
      return 'verifying';
    case '5':
    case 'FINALIZING':
      return 'finalizing';
    case '6':
    case 'UPDATED_NEED_REBOOT':
      return 'needs_reboot';
    case '7':
    case 'REPORTING_ERROR_EVENT':
      return 'error';
    case '8':
    case 'ATTEMPTING_ROLLBACK':
      return 'rolling_back';
    case '9':
    case 'DISABLED':
      return 'disabled';
    case '10':
    case 'NEED_PERMISSION_TO_UPDATE':
      return 'needs_permission';
    default:
      return null;
  }
}

/** Pure parser for `UPDATE_STATUS_CMD` output. */
export function parseAndroidUpdateStatusOutput(stdout: string, nowMs = Date.now()): PixelAndroidUpdateStatus {
  let activeSlot: 'a' | 'b' | null = null;
  let androidRelease: string | null = null;
  let sdkLevel: number | null = null;
  let securityPatch: string | null = null;
  let buildId: string | null = null;
  let autoUpdateDisabled: boolean | null = null;
  let progressPercent: number | null = null;
  let securityUpdate: boolean | null = null;
  let engStatus: PixelAndroidUpdateStatusCode | null = null;
  let sysStatus: PixelAndroidUpdateStatusCode | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'up.slot':
        if (activeSlot === null && (v === 'a' || v === 'b')) activeSlot = v;
        break;
      case 'up.rel':
        if (androidRelease === null && ANDROID_RELEASE_RE.test(v)) androidRelease = v;
        break;
      case 'up.sdk':
        if (sdkLevel === null) sdkLevel = parseIntInRange(v, 1, 99);
        break;
      case 'up.pat':
        if (securityPatch === null && SECURITY_PATCH_RE.test(v)) securityPatch = v;
        break;
      case 'up.bid':
        if (buildId === null && BUILD_ID_RE.test(v)) buildId = v;
        break;
      case 'up.noauto':
        if (autoUpdateDisabled === null) autoUpdateDisabled = parseStrictBool(v);
        break;
      case 'up.eng':
        if (engStatus === null) engStatus = mapUpdateEngineStatus(v);
        break;
      case 'up.prog': {
        if (progressPercent === null) {
          const f = parseFloatInRange(v, 0, 1);
          if (f !== null) progressPercent = Math.round(f * 100);
        }
        break;
      }
      case 'up.sys': {
        if (sysStatus === null) {
          switch (v) {
            case '0':
              sysStatus = 'unknown';
              break;
            case '1':
              sysStatus = 'idle';
              break;
            case '2':
              sysStatus = 'available';
              break;
            case '3':
              sysStatus = 'downloading';
              break;
            case '4':
            case '5':
              sysStatus = 'needs_reboot';
              break;
          }
        }
        break;
      }
      case 'up.sec':
        if (securityUpdate === null) securityUpdate = parseStrictBool(v);
        break;
    }
  }

  let status: PixelAndroidUpdateStatusCode = engStatus ?? 'unknown';
  if (
    (status === 'unknown' || status === 'idle') &&
    sysStatus !== null &&
    sysStatus !== 'unknown' &&
    (status === 'unknown' || sysStatus !== 'idle')
  ) {
    status = sysStatus;
  }

  const rebootRequired: boolean | null = status === 'unknown' ? null : status === 'needs_reboot';

  return {
    checkedAtMs: nowMs,
    status,
    progressPercent,
    rebootRequired,
    securityUpdate,
    autoUpdateDisabled,
    activeSlot,
    androidRelease,
    sdkLevel,
    securityPatch,
    buildId,
  };
}

/** Read live Android OS update status, active slot, patch level, and progress over ADB. */
export async function readAndroidUpdateStatus(
  session: PixelMaintenanceSessionLike,
  options: ReadUpdateStatusOptions = {},
): Promise<PixelAndroidUpdateStatus> {
  const res = await runBoundedCommand(session, UPDATE_STATUS_CMD, {
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS,
    maxStdoutBytes: 8 * 1024,
  });
  return parseAndroidUpdateStatusOutput(res.stdout, options.nowMs ?? Date.now());
}

interface ParsedPreflightEnv {
  readonly verifiedBoot: PixelVerifiedBootState;
  readonly bootloaderLocked: boolean | null;
  readonly storageTotalMb: number | null;
  readonly storageFreeMb: number | null;
  readonly lowStorage: boolean | null;
  readonly plugged: PixelBatteryPluggedState;
  readonly charge: PixelBatteryChargeState;
  readonly batteryPercent: number | null;
  readonly batteryHealth: PixelBatteryHealthState;
  readonly batteryTempDeciC: number | null;
  readonly thermalStatus: PixelThermalStatus;
  readonly usbConnected: boolean | null;
  readonly usbConfigured: boolean | null;
  readonly usbContaminant: boolean | null;
  readonly tetherActive: boolean | null;
}

export function parsePreflightEnvOutput(stdout: string): ParsedPreflightEnv {
  let verifiedBoot: PixelVerifiedBootState = 'unknown';
  let bl1: boolean | null = null;
  let bl2: boolean | null = null;
  let storageTotalMb: number | null = null;
  let storageFreeMb: number | null = null;
  let lowStorage: boolean | null = null;

  let batAc: boolean | null = null;
  let batUsb: boolean | null = null;
  let batWl: boolean | null = null;
  let batDk: boolean | null = null;
  let charge: PixelBatteryChargeState = 'unknown';
  let batteryHealth: PixelBatteryHealthState = 'unknown';
  let batLevel: number | null = null;
  let batScale: number | null = null;
  let batteryTempDeciC: number | null = null;
  let thermalStatus: PixelThermalStatus = 'unknown';

  let usbConnected: boolean | null = null;
  let usbConfigured: boolean | null = null;
  let usbContaminant: boolean | null = null;
  let tetherActive: boolean | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'hw.vb':
        if (
          verifiedBoot === 'unknown' &&
          (v === 'green' || v === 'yellow' || v === 'orange' || v === 'red')
        ) {
          verifiedBoot = v;
        }
        break;
      case 'hw.bl':
        if (bl1 === null) bl1 = parseStrictBool(v);
        break;
      case 'hw.bl2':
        if (bl2 === null) {
          if (v === 'locked') bl2 = true;
          else if (v === 'unlocked') bl2 = false;
        }
        break;
      case 'st.df': {
        if (storageTotalMb !== null) break;
        const parts = v.split(',');
        if (parts.length === 3) {
          const totK = parseIntInRange(parts[0] ?? '', 0, Number.MAX_SAFE_INTEGER);
          const availK = parseIntInRange(parts[1] ?? '', 0, Number.MAX_SAFE_INTEGER);
          if (totK !== null && availK !== null && availK <= totK) {
            storageTotalMb = Math.floor(totK / 1024);
            storageFreeMb = Math.floor(availK / 1024);
          }
        }
        break;
      }
      case 'st.low':
        if (lowStorage === null) lowStorage = parseStrictBool(v);
        break;
      case 'st.lvl':
        if (lowStorage === null) {
          if (v === 'NORMAL') lowStorage = false;
          else if (v === 'LOW' || v === 'FULL') lowStorage = true;
        }
        break;
      case 'bat.ac':
        if (batAc === null) batAc = parseStrictBool(v);
        break;
      case 'bat.usb':
        if (batUsb === null) batUsb = parseStrictBool(v);
        break;
      case 'bat.wl':
        if (batWl === null) batWl = parseStrictBool(v);
        break;
      case 'bat.dk':
        if (batDk === null) batDk = parseStrictBool(v);
        break;
      case 'bat.st':
        if (charge === 'unknown') {
          switch (v) {
            case '2':
              charge = 'charging';
              break;
            case '3':
              charge = 'unplugged';
              break;
            case '4':
              charge = 'paused';
              break;
            case '5':
              charge = 'full';
              break;
          }
        }
        break;
      case 'bat.hl':
        if (batteryHealth === 'unknown') {
          switch (v) {
            case '2':
              batteryHealth = 'good';
              break;
            case '3':
              batteryHealth = 'overheat';
              break;
            case '4':
              batteryHealth = 'dead';
              break;
            case '5':
              batteryHealth = 'over_voltage';
              break;
            case '6':
              batteryHealth = 'failure';
              break;
            case '7':
              batteryHealth = 'cold';
              break;
          }
        }
        break;
      case 'bat.lv':
        if (batLevel === null) batLevel = parseIntInRange(v, 0, 10_000);
        break;
      case 'bat.sc':
        if (batScale === null) batScale = parseIntInRange(v, 1, 10_000);
        break;
      case 'bat.tc':
        if (batteryTempDeciC === null) batteryTempDeciC = parseIntInRange(v, -500, 1000);
        break;
      case 'hw.thst':
        if (thermalStatus === 'unknown') {
          switch (v) {
            case '0':
              thermalStatus = 'none';
              break;
            case '1':
              thermalStatus = 'light';
              break;
            case '2':
              thermalStatus = 'moderate';
              break;
            case '3':
              thermalStatus = 'severe';
              break;
            case '4':
              thermalStatus = 'critical';
              break;
            case '5':
              thermalStatus = 'emergency';
              break;
            case '6':
              thermalStatus = 'shutdown';
              break;
          }
        }
        break;
      case 'usb.conn':
        if (usbConnected === null) usbConnected = parseStrictBool(v);
        break;
      case 'usb.conf':
        if (usbConfigured === null) usbConfigured = parseStrictBool(v);
        break;
      case 'usb.cont':
        if (usbContaminant === null) {
          if (v === 'DETECTED') usbContaminant = true;
          else if (v === 'NOT_DETECTED') usbContaminant = false;
        }
        break;
      case 'usb.tact':
        if (tetherActive === null) tetherActive = parseStrictBool(v);
        break;
    }
  }

  const bootloaderLocked = bl1 !== null ? bl1 : bl2;
  let plugged: PixelBatteryPluggedState = 'unknown';
  if (batAc === true) plugged = 'ac';
  else if (batUsb === true) plugged = 'usb';
  else if (batWl === true) plugged = 'wireless';
  else if (batDk === true) plugged = 'dock';
  else if (batAc !== null || batUsb !== null || batWl !== null || batDk !== null) plugged = 'none';

  let batteryPercent: number | null = null;
  if (batLevel !== null && batScale !== null && batScale > 0) {
    const pct = Math.floor((batLevel * 100) / batScale);
    if (pct >= 0 && pct <= 100) batteryPercent = pct;
  }

  return {
    verifiedBoot,
    bootloaderLocked,
    storageTotalMb,
    storageFreeMb,
    lowStorage,
    plugged,
    charge,
    batteryPercent,
    batteryHealth,
    batteryTempDeciC,
    thermalStatus,
    usbConnected,
    usbConfigured,
    usbContaminant,
    tetherActive,
  };
}

/** Pure synthesis of the supervised Android update preflight decision. */
export function buildUpdatePreflight(
  update: PixelAndroidUpdateStatus,
  env: ParsedPreflightEnv,
  safety: PixelSafetySnapshot,
  gatewayRootAccess: boolean | null,
  nowMs = Date.now(),
): PixelUpdatePreflight {
  const blockers: PixelUpdateBlockerCode[] = [];
  const warnings: PixelUpdateWarningCode[] = [];
  const addBlocker = (code: PixelUpdateBlockerCode) => {
    if (!blockers.includes(code)) blockers.push(code);
  };
  const addWarning = (code: PixelUpdateWarningCode) => {
    if (!warnings.includes(code)) warnings.push(code);
  };

  // 1. Rooted-update risk
  const rootRisks: PixelRootUpdateRiskCode[] = [];
  let rootStatus: 'elevated' | 'not_detected' | 'unknown';
  const rootElevated =
    env.bootloaderLocked === false ||
    env.verifiedBoot === 'orange' ||
    env.verifiedBoot === 'yellow' ||
    env.verifiedBoot === 'red' ||
    gatewayRootAccess === true;

  if (rootElevated) {
    rootStatus = 'elevated';
    rootRisks.push('may_lose_root', 'ota_may_fail_with_modified_boot', 'requires_manual_post_update_unlock');
    addWarning('rooted_update_risk');
  } else if (env.bootloaderLocked === true && env.verifiedBoot === 'green' && gatewayRootAccess === false) {
    rootStatus = 'not_detected';
    rootRisks.push('requires_manual_post_update_unlock');
  } else {
    rootStatus = 'unknown';
    rootRisks.push('root_state_unknown', 'may_lose_root', 'requires_manual_post_update_unlock');
    addWarning('root_state_unknown');
  }

  // 2. USB and charging
  let powerStatus: PixelPreflightCheckStatus = 'pass';
  if (env.usbContaminant === true) {
    addBlocker('usb_contaminant');
    powerStatus = 'block';
  }
  if (env.usbConnected === false) {
    addBlocker('usb_not_connected');
    powerStatus = 'block';
  }
  if (env.plugged === 'none') {
    addBlocker('not_plugged_in');
    powerStatus = 'block';
  }
  if (env.plugged === 'unknown' || env.usbConnected === null) {
    addBlocker('power_state_unknown');
    if (powerStatus !== 'block') powerStatus = 'unknown';
  }
  if (powerStatus === 'pass') {
    if (env.charge === 'paused') {
      addWarning('charging_paused');
      powerStatus = 'warn';
    }
    if (env.tetherActive === false) {
      addWarning('usb_tether_off');
      powerStatus = 'warn';
    }
  }

  // 3. Battery & thermal
  let batteryStatus: PixelPreflightCheckStatus = 'pass';
  if (env.batteryPercent === null) {
    addBlocker('battery_unknown');
    batteryStatus = 'unknown';
  } else if (env.batteryPercent < MIN_UPDATE_BATTERY_PERCENT) {
    addBlocker('battery_too_low');
    batteryStatus = 'block';
  }
  if (
    env.batteryHealth === 'overheat' ||
    env.batteryHealth === 'dead' ||
    env.batteryHealth === 'over_voltage' ||
    env.batteryHealth === 'failure'
  ) {
    addBlocker('battery_health_fault');
    batteryStatus = 'block';
  }
  if (
    env.thermalStatus === 'severe' ||
    env.thermalStatus === 'critical' ||
    env.thermalStatus === 'emergency' ||
    env.thermalStatus === 'shutdown'
  ) {
    addBlocker('thermal_throttling');
    batteryStatus = 'block';
  } else if (env.thermalStatus === 'light' || env.thermalStatus === 'moderate') {
    addWarning('device_warm');
    if (batteryStatus === 'pass') batteryStatus = 'warn';
  }

  // 4. Storage
  let storageStatus: PixelPreflightCheckStatus = 'pass';
  if (env.storageFreeMb === null) {
    addBlocker('storage_unknown');
    storageStatus = 'unknown';
  } else if (env.lowStorage === true || env.storageFreeMb < MIN_UPDATE_STORAGE_FREE_MB) {
    addBlocker('storage_too_low');
    storageStatus = 'block';
  }

  // 5. Current line, keyguard, boot & backup
  const lineBlockers = evaluateSafetyPolicy(safety, 'update_screen');
  for (const b of lineBlockers) addBlocker(b);
  const lineStatus: PixelPreflightCheckStatus = lineBlockers.length === 0 ? 'pass' : 'block';

  // Update-state advisories
  if (update.status === 'downloading' || update.status === 'verifying' || update.status === 'finalizing') {
    addWarning('update_in_progress');
  }
  if (update.status === 'needs_reboot' || update.rebootRequired === true) {
    addWarning('reboot_required_by_owner');
  }
  if (update.autoUpdateDisabled === false) {
    addWarning('auto_update_enabled');
  }

  return {
    checkedAtMs: nowMs,
    requiresOwnerPresence: true,
    update,
    safety,
    checks: {
      rootRisk: {
        status: rootStatus,
        bootloaderLocked: env.bootloaderLocked,
        verifiedBoot: env.verifiedBoot,
        gatewayUsesRoot: gatewayRootAccess,
        risks: rootRisks,
      },
      powerAndUsb: {
        status: powerStatus,
        plugged: env.plugged,
        charge: env.charge,
        usbConnected: env.usbConnected,
        usbConfigured: env.usbConfigured,
        usbContaminant: env.usbContaminant,
        tetherActive: env.tetherActive,
      },
      battery: {
        status: batteryStatus,
        percent: env.batteryPercent,
        minRequiredPercent: MIN_UPDATE_BATTERY_PERCENT,
        health: env.batteryHealth,
        tempDeciC: env.batteryTempDeciC,
        thermalStatus: env.thermalStatus,
      },
      storage: {
        status: storageStatus,
        totalMb: env.storageTotalMb,
        freeMb: env.storageFreeMb,
        minRequiredFreeMb: MIN_UPDATE_STORAGE_FREE_MB,
        lowStorage: env.lowStorage,
      },
      lineAndBackup: {
        status: lineStatus,
        blockers: lineBlockers,
      },
    },
    blockers,
    warnings,
    canOpenUpdateScreen: blockers.length === 0,
  };
}

/**
 * Run the full live supervised Android update preflight against the paired Pixel.
 * Checks rooted-update risk, USB and charging, battery, storage, current line, backup, and update status.
 */
export async function preflightAndroidUpdate(
  session: PixelMaintenanceSessionLike,
  options: PreflightUpdateOptions = {},
): Promise<PixelUpdatePreflight> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
  const partTimeout = Math.max(2_000, Math.floor(timeoutMs / 3));

  const update = await readAndroidUpdateStatus(session, {
    signal: options.signal,
    timeoutMs: partTimeout,
    nowMs: options.nowMs,
  });

  const envRes = await runBoundedCommand(session, UPDATE_PREFLIGHT_ENV_CMD, {
    signal: options.signal,
    timeoutMs: partTimeout,
    maxStdoutBytes: 8 * 1024,
  });
  const env = parsePreflightEnvOutput(envRes.stdout);

  const safety = await readPixelSafetyState(session, {
    context: options.context,
    expectedDevice: options.expectedDevice,
    signal: options.signal,
    timeoutMs: partTimeout,
    nowMs: options.nowMs,
  });

  const rootAccess = typeof options.gatewayRootAccess === 'boolean' ? options.gatewayRootAccess : null;
  return buildUpdatePreflight(update, env, safety, rootAccess, options.nowMs ?? Date.now());
}

/**
 * Open Android's System Update screen (`android.settings.SYSTEM_UPDATE_SETTINGS`) after explicit
 * owner approval, root-risk acknowledgment (when applicable), and fresh preflight + safety checks.
 * Never triggers downloads, installs, root tools, settings writes, or reboots.
 */
export async function openAndroidUpdateScreen(
  session: PixelMaintenanceSessionLike,
  options: OpenUpdateScreenOptions,
): Promise<OpenUpdateScreenResult> {
  if (options.confirmed !== true) {
    throw new PixelMaintenanceError('confirmation_required');
  }

  const preflight = await preflightAndroidUpdate(session, options);
  assertSafetyPolicy(preflight.safety, 'update_screen');

  if (preflight.blockers.length > 0) {
    throw new PixelMaintenanceError('update_preflight_blocked', {
      safety: preflight.safety,
    });
  }

  if (preflight.checks.rootRisk.status !== 'not_detected' && options.acknowledgedRootRisk !== true) {
    throw new PixelMaintenanceError('root_risk_not_acknowledged', {
      safety: preflight.safety,
    });
  }

  const launchRes = await runBoundedCommand(session, OPEN_UPDATE_SCREEN_CMD, {
    signal: options.signal,
    timeoutMs: Math.min(options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS, 6_000),
    maxStdoutBytes: 2_048,
  });

  if (launchRes.stderrPermissionDenied) {
    throw new PixelMaintenanceError('permission_denied', { safety: preflight.safety });
  }

  let statusOk = false;
  let hasErr = false;
  let resumedUpdate = false;
  for (const [k, v] of iterKeyValueLines(launchRes.stdout)) {
    if (k === 'am.st' && v === 'ok') statusOk = true;
    if (k === 'am.err' && v === '1') hasErr = true;
    if (k === 'act.res' && v === 'update_settings') resumedUpdate = true;
  }

  if (!statusOk || hasErr) {
    throw new PixelMaintenanceError('activity_launch_failed', { safety: preflight.safety });
  }

  return {
    opened: true,
    verified: resumedUpdate ? 'confirmed' : 'unconfirmed',
    preflight,
  };
}

// ── Downloadable RFC 5545 Calendar Reminder (no remote calendar service) ─────────────────

function formatIcsUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function sanitizeIcsInput(text: string, maxLen: number): string {
  // Reject NUL or unsafe C0/C1 control chars (allow \n and \t inside descriptions).
  let cleaned = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x0a || cp === 0x0d || cp === 0x09) {
      cleaned += ch;
      continue;
    }
    if (cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) {
      throw new PixelMaintenanceError('invalid_schedule');
    }
    cleaned += ch;
  }
  const trimmed = cleaned.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw new PixelMaintenanceError('invalid_schedule');
  }
  return trimmed;
}

function escapeIcsText(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll('\n', '\\n')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,');
}

/**
 * RFC 5545 §3.1 octet-aware line folding (max 75 UTF-8 octets per line, CRLF + single space).
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).byteLength <= 75) {
    return line;
  }
  const out: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).byteLength;
    if (currentBytes + chBytes > limit && current.length > 0) {
      out.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
      limit = 75;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out.join('\r\n');
}

export interface IcsValidationResult {
  readonly valid: boolean;
  readonly reason?: string;
}

/**
 * Validate a generated downloadable RFC 5545 `.ics` update reminder.
 * Confirms CRLF endings, 75-octet folding, required VCALENDAR/VEVENT fields, owner-presence
 * marker, and absence of remote invite / organizer / attendee fields.
 */
export function validateUpdateReminderIcs(content: string): IcsValidationResult {
  if (typeof content !== 'string' || content.length === 0 || content.length > 16 * 1024) {
    return { valid: false, reason: 'size_out_of_bounds' };
  }
  if (!content.endsWith('\r\n')) {
    return { valid: false, reason: 'missing_trailing_crlf' };
  }
  // Reject bare LF or bare CR outside CRLF.
  const withoutCrlf = content.replaceAll('\r\n', '');
  if (withoutCrlf.includes('\n') || withoutCrlf.includes('\r')) {
    return { valid: false, reason: 'invalid_line_endings' };
  }

  const encoder = new TextEncoder();
  const rawLines = content.slice(0, -2).split('\r\n');
  for (const line of rawLines) {
    if (encoder.encode(line).byteLength > 75) {
      return { valid: false, reason: 'line_exceeds_75_octets' };
    }
  }

  // Unfold per RFC 5545 §3.1
  const unfolded: string[] = [];
  for (const line of rawLines) {
    if (line.startsWith(' ') || line.startsWith('\t')) {
      if (unfolded.length === 0) return { valid: false, reason: 'invalid_folding' };
      unfolded[unfolded.length - 1] += line.slice(1);
    } else {
      unfolded.push(line);
    }
  }

  if (unfolded[0] !== 'BEGIN:VCALENDAR' || unfolded[unfolded.length - 1] !== 'END:VCALENDAR') {
    return { valid: false, reason: 'invalid_calendar_envelope' };
  }

  const requiredPrefixes = [
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'END:VEVENT',
    'UID:',
    'DTSTAMP:',
    'DTSTART:',
    'DTEND:',
    'SUMMARY:',
    'X-WHOMBAT-OWNER-PRESENT:TRUE',
  ];
  for (const req of requiredPrefixes) {
    if (!unfolded.some((l) => l === req || (req.endsWith(':') && l.startsWith(req)))) {
      return { valid: false, reason: `missing_${req.replace(':', '').toLowerCase()}` };
    }
  }

  // Never permit remote calendar invite properties.
  const forbiddenPrefixes = ['ORGANIZER', 'ATTENDEE', 'URL:', 'ATTACH', 'METHOD:REQUEST'];
  for (const line of unfolded) {
    const upper = line.toUpperCase();
    for (const bad of forbiddenPrefixes) {
      if (upper.startsWith(bad)) {
        return { valid: false, reason: 'forbidden_remote_calendar_property' };
      }
    }
  }

  return { valid: true };
}

/**
 * Build and validate a local, downloadable `.ics` reminder for an owner-supervised Pixel Android update.
 * Uses no remote calendar service and explicitly marks owner presence required.
 */
export function buildUpdateReminderIcs(input: PixelUpdateReminderInput): PixelUpdateReminderFile {
  const now = input.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new PixelMaintenanceError('invalid_schedule');
  }

  const start = input.startAt instanceof Date ? new Date(input.startAt.getTime()) : new Date(input.startAt);
  if (!Number.isFinite(start.getTime())) {
    throw new PixelMaintenanceError('invalid_schedule');
  }
  const leadMs = start.getTime() - now.getTime();
  if (leadMs < MIN_REMINDER_LEAD_MS || leadMs > MAX_REMINDER_HORIZON_MS) {
    throw new PixelMaintenanceError('invalid_schedule');
  }

  const durationMinutes = input.durationMinutes ?? DEFAULT_REMINDER_DURATION_MINUTES;
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 180) {
    throw new PixelMaintenanceError('invalid_schedule');
  }

  const alarmMinutes =
    input.alarmMinutesBefore === undefined ? DEFAULT_REMINDER_ALARM_MINUTES : input.alarmMinutesBefore;
  if (
    alarmMinutes !== null &&
    (!Number.isSafeInteger(alarmMinutes) || alarmMinutes < 0 || alarmMinutes > 1440)
  ) {
    throw new PixelMaintenanceError('invalid_schedule');
  }

  const summaryRaw = input.summary ?? 'Pixel Android update (owner present)';
  const summary = sanitizeIcsInput(summaryRaw, 120);
  if (summary.includes('\n') || summary.includes('\r')) {
    throw new PixelMaintenanceError('invalid_schedule');
  }

  const descParts: string[] = [];
  if (input.description !== undefined) {
    descParts.push(sanitizeIcsInput(input.description, 2_000));
  } else {
    descParts.push('Owner presence required to supervise Pixel Android update and first unlock.');
  }

  if (input.osFacts) {
    const facts: string[] = [];
    if (input.osFacts.androidRelease && ANDROID_RELEASE_RE.test(input.osFacts.androidRelease)) {
      facts.push(`Android=${input.osFacts.androidRelease}`);
    }
    if (input.osFacts.securityPatch && SECURITY_PATCH_RE.test(input.osFacts.securityPatch)) {
      facts.push(`Patch=${input.osFacts.securityPatch}`);
    }
    if (input.osFacts.activeSlot === 'a' || input.osFacts.activeSlot === 'b') {
      facts.push(`Slot=${input.osFacts.activeSlot}`);
    }
    if (input.osFacts.rootedRisk === true) {
      facts.push('RootedUpdateRisk=true');
    }
    if (facts.length > 0) {
      descParts.push(facts.join(' '));
    }
  }

  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const dtStamp = formatIcsUtcTimestamp(now);
  const dtStart = formatIcsUtcTimestamp(start);
  const dtEnd = formatIcsUtcTimestamp(end);

  const randBytes = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(randBytes);
  }
  let uidRand = '';
  for (const b of randBytes) uidRand += b.toString(16).padStart(2, '0');
  const uid = `whombat-pixel-update-${dtStart}-${uidRand}@whombat.invalid`;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Whombat//Pixel Maintenance//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
    'CATEGORIES:MAINTENANCE',
    'TRANSP:OPAQUE',
    'X-WHOMBAT-OWNER-PRESENT:TRUE',
  ];

  if (alarmMinutes !== null) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `TRIGGER:-PT${alarmMinutes}M`,
      `DESCRIPTION:${escapeIcsText(summary)}`,
      'END:VALARM',
    );
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');

  const content = `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
  const check = validateUpdateReminderIcs(content);
  if (!check.valid) {
    throw new PixelMaintenanceError('invalid_schedule');
  }

  const dateTag = start.toISOString().slice(0, 10);
  const fileName = `pixel-android-update-${dateTag}.ics`;
  const sizeBytes = new TextEncoder().encode(content).byteLength;

  return {
    fileName,
    mimeType: 'text/calendar; charset=utf-8',
    content,
    sizeBytes,
    startAtIso: start.toISOString(),
    endAtIso: end.toISOString(),
    requiresOwnerPresence: true,
  };
}
