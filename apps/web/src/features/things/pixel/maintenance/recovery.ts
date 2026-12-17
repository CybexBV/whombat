/**
 * Debugging and recovery support over the owner's browser ADB session (Item 9).
 *
 * Reads live Link Gateway package/permission/battery/service/USB-tether diagnostics directly
 * over ADB (including offline-recovery when Gateway itself is stopped) and opens Gateway's
 * Android permissions, app info, battery, or notification screens for the owner to review
 * interactively via scrcpy.
 *
 * Never hardcodes or emits Gateway's private application ID, never grants permissions,
 * never changes Android settings, and never force-stops or clears app data.
 */

import type { ExpectedPixelDevice } from '../transport';
import { PixelMaintenanceError } from './errors';
import {
  assertSafetyPolicy,
  type PixelCallerSafetyContext,
  type PixelSafetySnapshot,
  readPixelSafetyState,
} from './safety';
import {
  GATEWAY_PINNED_LOOKUP_SNIPPET,
  iterKeyValueLines,
  MAX_INT32,
  type PixelMaintenanceSessionLike,
  parseIntInRange,
  parseStrictBool,
  runBoundedCommand,
} from './shell';

export const DEFAULT_RECOVERY_TIMEOUT_MS = 10_000;

export type PixelGatewayScreen =
  | 'app_details'
  | 'app_permissions'
  | 'battery_optimization'
  | 'app_notifications';

export type PixelGatewayOpenedTarget =
  | 'app_details'
  | 'app_permissions'
  | 'battery_optimization'
  | 'app_notifications'
  | 'app_details_fallback';

export type PixelGatewayPermissionName =
  | 'read_phone_state'
  | 'read_phone_numbers'
  | 'call_phone'
  | 'answer_phone_calls'
  | 'read_call_log'
  | 'send_sms'
  | 'receive_sms'
  | 'read_sms'
  | 'record_audio'
  | 'post_notifications'
  | 'receive_mms'
  | 'read_contacts'
  | 'access_fine_location'
  | 'access_coarse_location'
  | 'bluetooth_connect';

export type PixelGatewayPermissionState = 'granted' | 'denied' | 'not_requested' | 'unknown';

export interface PixelGatewayPermissionEntry {
  readonly name: PixelGatewayPermissionName;
  readonly required: boolean;
  readonly state: PixelGatewayPermissionState;
}

export type PixelRecoveryStepCode =
  | 'wait_for_boot'
  | 'unlock_phone'
  | 'reinstall_gateway'
  | 'enable_gateway'
  | 'wait_for_call'
  | 'grant_gateway_permissions'
  | 'disable_battery_restrictions'
  | 'start_gateway'
  | 'check_usb_tether'
  | 'investigate_crashes'
  | 'none';

export interface PixelDebugRecoveryStatus {
  readonly checkedAtMs: number;
  readonly gateway: {
    readonly identity: 'verified' | 'missing' | 'mismatch' | 'unknown';
    readonly installed: boolean | null;
    readonly versionName: string | null;
    readonly versionCode: number | null;
    readonly targetSdk: number | null;
    readonly enabledState:
      | 'default'
      | 'enabled'
      | 'disabled'
      | 'disabled_user'
      | 'disabled_until_used'
      | 'unknown';
    readonly stopped: boolean | null;
    readonly suspended: boolean | null;
    readonly recoveryServiceRunning: boolean | null;
    readonly activeServiceCount: number | null;
    readonly foregroundServiceCount: number | null;
    readonly restartingServiceCount: number | null;
    readonly recentCrashCount: number | null;
    readonly lastExitReason: string | null;
  };
  readonly permissions: {
    readonly allRequiredGranted: boolean | null;
    readonly missingRequired: readonly PixelGatewayPermissionName[];
    readonly details: readonly PixelGatewayPermissionEntry[];
  };
  readonly batteryRestrictions: {
    readonly mode: 'unrestricted' | 'optimized' | 'restricted' | 'unknown';
    readonly dozeExempt: boolean | null;
    readonly backgroundRun: 'allow' | 'restricted' | 'default' | 'foreground' | 'unknown';
    readonly standbyBucket:
      | 'exempted'
      | 'active'
      | 'working_set'
      | 'frequent'
      | 'rare'
      | 'restricted'
      | 'never'
      | 'unknown';
    readonly hibernated: boolean | null;
    readonly autoRevokeUnused: boolean | null;
    readonly powerSaveMode: boolean | null;
    readonly dataSaverEnabled: boolean | null;
  };
  readonly usb: {
    readonly connected: boolean | null;
    readonly configured: boolean | null;
    readonly adbEnabled: boolean | null;
    readonly tetheringMode: 'ncm' | 'rndis' | 'none' | 'unknown';
    readonly tetherActive: boolean | null;
  };
  readonly recommendedSteps: readonly PixelRecoveryStepCode[];
  readonly safety: PixelSafetySnapshot;
}

export interface ReadDebugRecoveryOptions {
  readonly context?: PixelCallerSafetyContext;
  readonly expectedDevice?: ExpectedPixelDevice;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly nowMs?: number;
}

export interface OpenGatewayScreenOptions extends ReadDebugRecoveryOptions {
  readonly screen: PixelGatewayScreen;
  /** Must be explicitly true after owner confirmation. */
  readonly confirmed: boolean;
}

export interface OpenGatewayScreenResult {
  readonly screen: PixelGatewayScreen;
  readonly openedTarget: PixelGatewayOpenedTarget;
  readonly verified: 'confirmed' | 'unconfirmed';
  readonly safety: PixelSafetySnapshot;
}

interface PermSpec {
  readonly android: string;
  readonly name: PixelGatewayPermissionName;
  readonly required: boolean;
}

/** Matches `packages/core/src/domain/link-gateway-diagnostics.ts` (6 required permissions). */
const GATEWAY_PERMISSIONS: readonly PermSpec[] = [
  { android: 'READ_PHONE_STATE', name: 'read_phone_state', required: true },
  { android: 'READ_PHONE_NUMBERS', name: 'read_phone_numbers', required: true },
  { android: 'CALL_PHONE', name: 'call_phone', required: true },
  { android: 'ANSWER_PHONE_CALLS', name: 'answer_phone_calls', required: false },
  { android: 'READ_CALL_LOG', name: 'read_call_log', required: false },
  { android: 'SEND_SMS', name: 'send_sms', required: true },
  { android: 'RECEIVE_SMS', name: 'receive_sms', required: true },
  { android: 'READ_SMS', name: 'read_sms', required: false },
  { android: 'RECORD_AUDIO', name: 'record_audio', required: false },
  { android: 'POST_NOTIFICATIONS', name: 'post_notifications', required: true },
  { android: 'RECEIVE_MMS', name: 'receive_mms', required: false },
  { android: 'READ_CONTACTS', name: 'read_contacts', required: false },
  { android: 'ACCESS_FINE_LOCATION', name: 'access_fine_location', required: false },
  { android: 'ACCESS_COARSE_LOCATION', name: 'access_coarse_location', required: false },
  { android: 'BLUETOOTH_CONNECT', name: 'bluetooth_connect', required: false },
];

const WS = '[ \t]';
const VERSION_NAME_RE = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}(?:[-+][A-Za-z0-9._-]+)?$/;

export const DEBUG_RECOVERY_STATUS_CMD =
  'exec 2>/dev/null; ' +
  GATEWAY_PINNED_LOOKUP_SNIPPET +
  `if [ -n "$pkg" ]; then ` +
  `dumpsys -t 2 package "$pkg" | sed -nE '` +
  `/^${WS}*Hidden system packages:/q` +
  '\n' +
  `s/^${WS}*versionName=([0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}([-+][A-Za-z0-9._-]+)?)$/gw.vn=\\1/p` +
  '\n' +
  `/^${WS}*versionCode=[0-9]+/{` +
  '\n' +
  `h; s/^${WS}*versionCode=([0-9]+).*$/gw.vc=\\1/p; g; s/^.*targetSdk=([0-9]+).*$/gw.sdk=\\1/p` +
  '\n' +
  `}` +
  '\n' +
  `s/^${WS}*targetSdk=([0-9]+).*$/gw.sdk=\\1/p` +
  '\n' +
  `/^${WS}*User 0: /,/^${WS}*(User [1-9]|Queries:|Dexopt state:|Compiler stats:|Hidden system packages:)/{` +
  '\n' +
  `/^${WS}*User 0: /{` +
  '\n' +
  `h; s/^.*installed=(true|false).*$/gw.inst=\\1/p; g; s/^.*stopped=(true|false).*$/gw.stop=\\1/p; g; s/^.*suspended=(true|false).*$/gw.susp=\\1/p; g; s/^.*enabled=([0-4]).*$/gw.en=\\1/p` +
  '\n' +
  `}` +
  '\n' +
  `s/^${WS}*runtime permissions:${WS}*$/gw.rperm=1/p` +
  '\n' +
  `s/^${WS}*android\\.permission\\.(READ_PHONE_STATE|READ_PHONE_NUMBERS|CALL_PHONE|ANSWER_PHONE_CALLS|READ_CALL_LOG|SEND_SMS|RECEIVE_SMS|READ_SMS|RECEIVE_MMS|RECORD_AUDIO|POST_NOTIFICATIONS|READ_CONTACTS|ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|BLUETOOTH_CONNECT): granted=(true|false).*$/gw.p=\\1:\\2/p` +
  '\n' +
  `}' | head -n 80; ` +
  `wl=$(dumpsys -t 1 deviceidle whitelist); case "$wl" in *",$pkg,"*) echo gw.doze=true;; *system,*|*user,*) echo gw.doze=false;; esac; ` +
  `am get-standby-bucket "$pkg" | sed -nE 's/^([0-9]{1,2})${WS}*$/gw.bkt=\\1/p' | head -n 1; ` +
  `cmd appops get "$pkg" | sed -nE 's/^${WS}*(Uid mode:${WS}*)?(RUN_ANY_IN_BACKGROUND|AUTO_REVOKE_PERMISSIONS_IF_UNUSED):${WS}*(allow|ignore|deny|default|foreground).*$/gw.op=\\2:\\3/p' | head -n 8; ` +
  `cmd app_hibernation get-state "$pkg" | sed -nE 's/^(true|false)${WS}*$/gw.hib=\\1/p' | head -n 1; ` +
  `dumpsys -t 1 activity services "$pkg"/.pairing.RecoveryService | sed -nE '` +
  `s/^  \\(nothing\\)$/gw.rec=false/p` +
  '\n' +
  `s/^${WS}+app=ProcessRecord\\{.*$/gw.rec=true/p' | head -n 2; ` +
  `dumpsys -t 1 activity services "$pkg" | sed -nE '` +
  `s/^ACTIVITY MANAGER SERVICES \\(dumpsys activity services\\)$/gw.svc=hdr/p` +
  '\n' +
  `s/^  \\(nothing\\)$/gw.svc=empty/p` +
  '\n' +
  `s/^  \\* ServiceRecord\\{[[:xdigit:]]+ u0 .*$/gw.svc=rec/p` +
  '\n' +
  `s/^${WS}+isForeground=(true|false).*$/gw.svc=fg:\\1/p` +
  '\n' +
  `s/^${WS}+app=null(${WS}|$).*$/gw.svc=null/p` +
  '\n' +
  `s/^${WS}*Restarting services:${WS}*$/gw.svc=restarting/p' | head -n 64; ` +
  `dumpsys -t 1 activity exit-info "$pkg" | sed -nE '` +
  `s/^ACTIVITY MANAGER .*$/gw.exit=hdr/p` +
  '\n' +
  `s/^${WS}*Historical Process Exit.*$/gw.exit=hdr/p` +
  '\n' +
  `s/^.*reason=([0-9]{1,2})${WS}*\\([A-Z0-9_]+\\).*$/gw.exit=\\1/p` +
  '\n' +
  `s/^${WS}*Reason:${WS}*REASON_[A-Z0-9_]+${WS}*\\(([0-9]{1,2})\\).*$/gw.exit=\\1/p' | head -n 24; ` +
  `fi; ` +
  `settings get global low_power | sed -nE 's/^([01])$/gw.psave=\\1/p' | head -n 1; ` +
  `cmd netpolicy get restrict-background | sed -nE 's/^Restrict background status: (enabled|disabled)${WS}*$/gw.dsave=\\1/p' | head -n 1; ` +
  `us=$(getprop sys.usb.state); [ -n "$us" ] || us=$(getprop sys.usb.config); ` +
  `case ",$us," in *,adb,*) echo usb.adb=true;; *[a-z]*,) echo usb.adb=false;; esac; ` +
  `case ",$us," in *,ncm,*) echo usb.tmode=ncm;; *,rndis,*) echo usb.tmode=rndis;; *[a-z]*,) echo usb.tmode=none;; esac; ` +
  `dumpsys -t 1 usb | sed -nE 's/^${WS}*mConnected[=:]${WS}*(true|false).*$/usb.conn=\\1/p; s/^${WS}*mConfigured[=:]${WS}*(true|false).*$/usb.conf=\\1/p' | head -n 4; ` +
  `dumpsys -t 1 tethering | sed -nE 's/^.*(ncm|rndis|usb)[0-9].*(Tethered|TETHERED|state=tethered).*$/usb.tact=true/p; s/^${WS}*Tethered:${WS}*\\[.*(ncm|rndis|usb)[0-9].*\\].*$/usb.tact=true/p; s/^${WS}*Tethered:${WS}*\\[\\].*$/usb.tact=false/p' | head -n 3; true`;

const RESUMED_SETTINGS_CHECK =
  `dumpsys -t 2 activity activities | sed -nE '` +
  `/ResumedActivity:|topResumedActivity=/ {` +
  '\n' +
  `/com\\.android\\.settings|permissioncontroller|com\\.google\\.android\\.permissioncontroller/s/^.*$/act.res=settings/p` +
  '\n' +
  `}' | head -n 2; true`;

function buildOpenGatewayScreenCommand(screen: PixelGatewayScreen): string {
  const appDetailsCmd =
    `out=$(am start -W --user 0 -a android.settings.APPLICATION_DETAILS_SETTINGS -d "package:$pkg" 2>&1); ` +
    `case "$out" in *"Status: ok"*) echo open.st=ok; echo open.tgt=app_details;; *) echo open.st=fail;; esac; `;

  let primaryCmd: string;
  switch (screen) {
    case 'app_details':
      primaryCmd = appDetailsCmd;
      break;
    case 'app_permissions':
      primaryCmd =
        `out=$(am start -W --user 0 -a android.intent.action.MANAGE_APP_PERMISSIONS -e android.intent.extra.PACKAGE_NAME "$pkg" 2>&1); ` +
        `case "$out" in *"Status: ok"*) echo open.st=ok; echo open.tgt=app_permissions;; ` +
        `*) fb=$(am start -W --user 0 -a android.settings.APPLICATION_DETAILS_SETTINGS -d "package:$pkg" 2>&1); ` +
        `case "$fb" in *"Status: ok"*) echo open.st=ok; echo open.tgt=app_details_fallback;; *) echo open.st=fail;; esac;; esac; `;
      break;
    case 'battery_optimization':
      primaryCmd =
        `out=$(am start -W --user 0 -a android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS 2>&1); ` +
        `case "$out" in *"Status: ok"*) echo open.st=ok; echo open.tgt=battery_optimization;; ` +
        `*) fb=$(am start -W --user 0 -a android.settings.APPLICATION_DETAILS_SETTINGS -d "package:$pkg" 2>&1); ` +
        `case "$fb" in *"Status: ok"*) echo open.st=ok; echo open.tgt=app_details_fallback;; *) echo open.st=fail;; esac;; esac; `;
      break;
    case 'app_notifications':
      primaryCmd =
        `out=$(am start -W --user 0 -a android.settings.APP_NOTIFICATION_SETTINGS --es android.provider.extra.APP_PACKAGE "$pkg" 2>&1); ` +
        `case "$out" in *"Status: ok"*) echo open.st=ok; echo open.tgt=app_notifications;; ` +
        `*) fb=$(am start -W --user 0 -a android.settings.APPLICATION_DETAILS_SETTINGS -d "package:$pkg" 2>&1); ` +
        `case "$fb" in *"Status: ok"*) echo open.st=ok; echo open.tgt=app_details_fallback;; *) echo open.st=fail;; esac;; esac; `;
      break;
  }

  return (
    'exec 2>/dev/null; ' +
    GATEWAY_PINNED_LOOKUP_SNIPPET +
    `if [ -n "$pkg" ]; then ${primaryCmd} ${RESUMED_SETTINGS_CHECK}; fi; true`
  );
}

/** Static pre-built command map indexed strictly by closed `PixelGatewayScreen`. */
export const OPEN_GATEWAY_SCREEN_COMMANDS: Readonly<Record<PixelGatewayScreen, string>> = {
  app_details: buildOpenGatewayScreenCommand('app_details'),
  app_permissions: buildOpenGatewayScreenCommand('app_permissions'),
  battery_optimization: buildOpenGatewayScreenCommand('battery_optimization'),
  app_notifications: buildOpenGatewayScreenCommand('app_notifications'),
};

function mapExitReasonCode(code: number): string {
  switch (code) {
    case 1:
      return 'exit_self';
    case 2:
      return 'signaled';
    case 3:
      return 'low_memory';
    case 4:
      return 'crash';
    case 5:
      return 'crash_native';
    case 6:
      return 'anr';
    case 7:
      return 'init_failure';
    case 8:
      return 'permission_change';
    case 9:
      return 'excessive_resource';
    case 10:
      return 'user_requested';
    case 11:
      return 'user_stopped';
    case 12:
      return 'dependency_died';
    case 13:
      return 'other';
    case 14:
      return 'freezer';
    case 15:
      return 'package_state_change';
    case 16:
      return 'package_updated';
    default:
      return 'unknown';
  }
}

export function parseDebugRecoveryOutput(
  stdout: string,
  safety: PixelSafetySnapshot,
  nowMs = Date.now(),
): PixelDebugRecoveryStatus {
  let identity: 'verified' | 'missing' | 'mismatch' | 'unknown' = 'unknown';
  let installed: boolean | null = null;
  let versionName: string | null = null;
  let versionCode: number | null = null;
  let targetSdk: number | null = null;
  let enabledState: PixelDebugRecoveryStatus['gateway']['enabledState'] = 'unknown';
  let stopped: boolean | null = null;
  let suspended: boolean | null = null;
  let recoveryRunning: boolean | null = null;

  let seenRPerm = false;
  const permByAndroid = new Map<string, boolean>();

  let dozeExempt: boolean | null = null;
  let backgroundRun: PixelDebugRecoveryStatus['batteryRestrictions']['backgroundRun'] = 'unknown';
  let standbyBucket: PixelDebugRecoveryStatus['batteryRestrictions']['standbyBucket'] = 'unknown';
  let hibernated: boolean | null = null;
  let autoRevokeUnused: boolean | null = null;
  let powerSaveMode: boolean | null = null;
  let dataSaverEnabled: boolean | null = null;

  let seenSvcHdr = false;
  let inRestarting = false;
  let curHasFg = false;
  let activeSvc = 0;
  let fgSvc = 0;
  let restartingSvc = 0;

  let seenExitHdr = false;
  let crashCount = 0;
  let firstExitReason: string | null = null;

  let usbConnected: boolean | null = null;
  let usbConfigured: boolean | null = null;
  let adbEnabled: boolean | null = null;
  let tetheringMode: PixelDebugRecoveryStatus['usb']['tetheringMode'] = 'unknown';
  let tetherActive: boolean | null = null;

  for (const [k, v] of iterKeyValueLines(stdout)) {
    switch (k) {
      case 'gw.pkg':
        if (v === 'ok') identity = 'verified';
        else if (v === 'missing') {
          identity = 'missing';
          installed = false;
        } else if (v === 'mismatch') {
          identity = 'mismatch';
        }
        break;
      case 'gw.vn':
        if (versionName === null && VERSION_NAME_RE.test(v)) versionName = v;
        break;
      case 'gw.vc':
        if (versionCode === null) versionCode = parseIntInRange(v, 0, MAX_INT32);
        break;
      case 'gw.sdk':
        if (targetSdk === null) targetSdk = parseIntInRange(v, 1, 99);
        break;
      case 'gw.inst':
        if (installed === null) installed = parseStrictBool(v);
        break;
      case 'gw.stop':
        if (stopped === null) stopped = parseStrictBool(v);
        break;
      case 'gw.susp':
        if (suspended === null) suspended = parseStrictBool(v);
        break;
      case 'gw.en':
        if (enabledState === 'unknown') {
          switch (v) {
            case '0':
              enabledState = 'default';
              break;
            case '1':
              enabledState = 'enabled';
              break;
            case '2':
              enabledState = 'disabled';
              break;
            case '3':
              enabledState = 'disabled_user';
              break;
            case '4':
              enabledState = 'disabled_until_used';
              break;
          }
        }
        break;
      case 'gw.rperm':
        if (v === '1') seenRPerm = true;
        break;
      case 'gw.p': {
        const sep = v.indexOf(':');
        if (sep <= 0) break;
        const pName = v.slice(0, sep);
        const granted = parseStrictBool(v.slice(sep + 1));
        if (granted !== null && !permByAndroid.has(pName)) {
          permByAndroid.set(pName, granted);
        }
        break;
      }
      case 'gw.doze':
        if (dozeExempt === null) dozeExempt = parseStrictBool(v);
        break;
      case 'gw.bkt':
        if (standbyBucket === 'unknown') {
          switch (v) {
            case '5':
              standbyBucket = 'exempted';
              break;
            case '10':
              standbyBucket = 'active';
              break;
            case '20':
              standbyBucket = 'working_set';
              break;
            case '30':
              standbyBucket = 'frequent';
              break;
            case '40':
              standbyBucket = 'rare';
              break;
            case '45':
              standbyBucket = 'restricted';
              break;
            case '50':
              standbyBucket = 'never';
              break;
          }
        }
        break;
      case 'gw.op': {
        const sep = v.indexOf(':');
        if (sep <= 0) break;
        const op = v.slice(0, sep);
        const mode = v.slice(sep + 1);
        if (op === 'RUN_ANY_IN_BACKGROUND') {
          if (mode === 'allow') backgroundRun = 'allow';
          else if (mode === 'ignore' || mode === 'deny') backgroundRun = 'restricted';
          else if (mode === 'default') backgroundRun = 'default';
          else if (mode === 'foreground') backgroundRun = 'foreground';
        } else if (op === 'AUTO_REVOKE_PERMISSIONS_IF_UNUSED') {
          if (mode === 'ignore' || mode === 'deny') autoRevokeUnused = false;
          else if (mode === 'allow' || mode === 'default') autoRevokeUnused = true;
        }
        break;
      }
      case 'gw.hib':
        if (hibernated === null) hibernated = parseStrictBool(v);
        break;
      case 'gw.psave':
        if (powerSaveMode === null) powerSaveMode = parseStrictBool(v);
        break;
      case 'gw.dsave':
        if (dataSaverEnabled === null) dataSaverEnabled = parseStrictBool(v);
        break;
      case 'gw.rec':
        if (recoveryRunning === null) recoveryRunning = parseStrictBool(v);
        break;
      case 'gw.svc':
        if (v === 'hdr' || v === 'empty') {
          seenSvcHdr = true;
        } else if (v === 'restarting') {
          seenSvcHdr = true;
          inRestarting = true;
        } else if (v === 'rec') {
          seenSvcHdr = true;
          curHasFg = false;
          if (inRestarting) restartingSvc += 1;
          else activeSvc += 1;
        } else if (v === 'fg:true') {
          if (!inRestarting && !curHasFg && fgSvc < activeSvc) {
            curHasFg = true;
            fgSvc += 1;
          }
        } else if (v === 'null' && !inRestarting) {
          restartingSvc += 1;
        }
        break;
      case 'gw.exit':
        if (v === 'hdr') {
          seenExitHdr = true;
          break;
        }
        {
          const code = parseIntInRange(v, 0, 99);
          if (code !== null) {
            seenExitHdr = true;
            const reason = mapExitReasonCode(code);
            if (firstExitReason === null) firstExitReason = reason;
            if (code === 4 || code === 5 || code === 6) crashCount += 1;
          }
        }
        break;
      case 'usb.conn':
        if (usbConnected === null) usbConnected = parseStrictBool(v);
        break;
      case 'usb.conf':
        if (usbConfigured === null) usbConfigured = parseStrictBool(v);
        break;
      case 'usb.adb':
        if (adbEnabled === null) adbEnabled = parseStrictBool(v);
        break;
      case 'usb.tmode':
        if (tetheringMode === 'unknown' && (v === 'ncm' || v === 'rndis' || v === 'none')) {
          tetheringMode = v;
        }
        break;
      case 'usb.tact':
        if (tetherActive === null) tetherActive = parseStrictBool(v);
        break;
    }
  }

  const missingRequired: PixelGatewayPermissionName[] = [];
  const details: PixelGatewayPermissionEntry[] = [];
  let allRequiredGranted: boolean | null = null;
  if (seenRPerm || permByAndroid.size > 0) {
    for (const spec of GATEWAY_PERMISSIONS) {
      const granted = permByAndroid.get(spec.android);
      if (granted !== undefined) {
        const state: PixelGatewayPermissionState = granted ? 'granted' : 'denied';
        if (!granted && spec.required) missingRequired.push(spec.name);
        details.push({ name: spec.name, required: spec.required, state });
      } else if (spec.required) {
        details.push({ name: spec.name, required: true, state: 'not_requested' });
      }
    }
    allRequiredGranted = missingRequired.length
      ? false
      : GATEWAY_PERMISSIONS.every((spec) => !spec.required || permByAndroid.has(spec.android))
        ? true
        : null;
  }

  let batteryMode: PixelDebugRecoveryStatus['batteryRestrictions']['mode'] = 'unknown';
  if (backgroundRun === 'restricted' || standbyBucket === 'restricted' || hibernated === true) {
    batteryMode = 'restricted';
  } else if (dozeExempt === true) {
    batteryMode = 'unrestricted';
  } else if (dozeExempt === false) {
    batteryMode = 'optimized';
  }

  const steps: PixelRecoveryStepCode[] = [];
  const addStep = (step: PixelRecoveryStepCode) => {
    if (!steps.includes(step)) steps.push(step);
  };

  if (safety.bootCompleted === false) addStep('wait_for_boot');
  if (safety.userUnlocked === false || safety.keyguard === 'locked') addStep('unlock_phone');
  if (identity === 'missing' || installed === false || identity === 'mismatch') {
    addStep('reinstall_gateway');
  }
  if (enabledState === 'disabled' || enabledState === 'disabled_user' || suspended === true) {
    addStep('enable_gateway');
  }
  if (safety.line === 'active_call' || safety.line === 'ringing') {
    addStep('wait_for_call');
  }
  if (missingRequired.length > 0) {
    addStep('grant_gateway_permissions');
  }
  if (batteryMode === 'restricted' || batteryMode === 'optimized') {
    addStep('disable_battery_restrictions');
  }
  if (installed === true && recoveryRunning === false) {
    addStep('start_gateway');
  }
  if (tetherActive === false) {
    addStep('check_usb_tether');
  }
  if (
    crashCount > 0 &&
    (firstExitReason === 'crash' || firstExitReason === 'crash_native' || firstExitReason === 'anr')
  ) {
    addStep('investigate_crashes');
  }
  if (steps.length === 0) {
    steps.push('none');
  }

  return {
    checkedAtMs: nowMs,
    gateway: {
      identity,
      installed,
      versionName,
      versionCode,
      targetSdk,
      enabledState,
      stopped,
      suspended,
      recoveryServiceRunning: recoveryRunning,
      activeServiceCount: seenSvcHdr ? Math.min(activeSvc, 64) : null,
      foregroundServiceCount: seenSvcHdr ? Math.min(fgSvc, Math.min(activeSvc, 64)) : null,
      restartingServiceCount: seenSvcHdr ? Math.min(restartingSvc, 64) : null,
      recentCrashCount: seenExitHdr ? Math.min(crashCount, 100) : null,
      lastExitReason: seenExitHdr ? (firstExitReason ?? 'none') : null,
    },
    permissions: {
      allRequiredGranted,
      missingRequired,
      details,
    },
    batteryRestrictions: {
      mode: batteryMode,
      dozeExempt,
      backgroundRun,
      standbyBucket,
      hibernated,
      autoRevokeUnused,
      powerSaveMode,
      dataSaverEnabled,
    },
    usb: {
      connected: usbConnected,
      configured: usbConfigured,
      adbEnabled,
      // Android can report only the ADB function while USB tethering works.
      tetheringMode: tetherActive === true && tetheringMode === 'none' ? 'unknown' : tetheringMode,
      tetherActive,
    },
    recommendedSteps: steps,
    safety,
  };
}

/**
 * Read live debugging and Gateway recovery status directly over the browser ADB session.
 */
export async function readDebugRecoveryStatus(
  session: PixelMaintenanceSessionLike,
  options: ReadDebugRecoveryOptions = {},
): Promise<PixelDebugRecoveryStatus> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS;
  const safety = await readPixelSafetyState(session, options, Math.min(timeoutMs, 5_000));

  const res = await runBoundedCommand(session, DEBUG_RECOVERY_STATUS_CMD, {
    signal: options.signal,
    timeoutMs: Math.max(2_000, timeoutMs - 3_000),
    maxStdoutBytes: 16 * 1024,
  });

  return parseDebugRecoveryOutput(res.stdout, safety, options.nowMs ?? Date.now());
}

/**
 * Open Link Gateway's Android Settings/Permissions/Battery/Notifications screen on the Pixel
 * for owner interactive review over scrcpy.
 * Requires explicit confirmation and fresh live safety checks (unlocked keyguard, idle line,
 * no active backup). Never grants permissions or alters settings automatically.
 */
export async function openGatewayScreen(
  session: PixelMaintenanceSessionLike,
  options: OpenGatewayScreenOptions,
): Promise<OpenGatewayScreenResult> {
  if (options.confirmed !== true) {
    throw new PixelMaintenanceError('confirmation_required');
  }

  const cmd = OPEN_GATEWAY_SCREEN_COMMANDS[options.screen];
  if (!cmd) {
    throw new PixelMaintenanceError('protocol_error');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_RECOVERY_TIMEOUT_MS;
  const safety = await readPixelSafetyState(session, options, Math.min(timeoutMs, 5_000));
  assertSafetyPolicy(safety, 'screen_activity');

  const res = await runBoundedCommand(session, cmd, {
    signal: options.signal,
    timeoutMs: Math.min(timeoutMs, 6_000),
    maxStdoutBytes: 2_048,
  });

  if (res.stderrPermissionDenied) {
    throw new PixelMaintenanceError('permission_denied', { safety });
  }

  let pkgState: string | null = null;
  let openSt: string | null = null;
  let openTgt: string | null = null;
  let resumedSettings = false;

  for (const [k, v] of iterKeyValueLines(res.stdout)) {
    if (k === 'gw.pkg' && pkgState === null) pkgState = v;
    if (k === 'open.st' && openSt === null) openSt = v;
    if (k === 'open.tgt' && openTgt === null) openTgt = v;
    if (k === 'act.res' && v === 'settings') resumedSettings = true;
  }

  if (pkgState === 'missing') {
    throw new PixelMaintenanceError('gateway_not_installed', { safety });
  }
  if (pkgState === 'mismatch') {
    throw new PixelMaintenanceError('gateway_identity_mismatch', { safety });
  }
  if (pkgState !== 'ok' || openSt !== 'ok') {
    throw new PixelMaintenanceError('activity_launch_failed', { safety });
  }

  const validTargets: readonly PixelGatewayOpenedTarget[] = [
    'app_details',
    'app_permissions',
    'battery_optimization',
    'app_notifications',
    'app_details_fallback',
  ];
  const openedTarget: PixelGatewayOpenedTarget = validTargets.includes(openTgt as PixelGatewayOpenedTarget)
    ? (openTgt as PixelGatewayOpenedTarget)
    : 'app_details_fallback';

  return {
    screen: options.screen,
    openedTarget,
    verified: resumedSettings ? 'confirmed' : 'unconfirmed',
    safety,
  };
}
