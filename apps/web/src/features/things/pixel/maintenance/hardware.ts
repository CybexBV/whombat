/**
 * Complementary live hardware checks over the owner's browser ADB session (Item 15).
 *
 * Complements `adbcheck.Diagnostics.Hardware` with live electrical battery/USB-PD telemetry,
 * USB link speed, display/wakefulness/refresh-rate state, UFS pre-EOL health, and thermal/sensor
 * checks. Strictly read-only, uid 2000, zero serials/IMEIs/MACs or private identifiers.
 */

import { isPixelMaintenanceError } from './errors';
import type { PixelAudioMode } from './safety';
import {
  iterKeyValueLines,
  type PixelMaintenanceSessionLike,
  parseDeciInRange,
  parseFloatInRange,
  parseIntInRange,
  parseStrictBool,
  runBoundedCommand,
} from './shell';
import type {
  PixelBatteryChargeState,
  PixelBatteryHealthState,
  PixelBatteryPluggedState,
  PixelThermalStatus,
  PixelVerifiedBootState,
} from './updates';

export const DEFAULT_HARDWARE_TIMEOUT_MS = 10_000;

export type PixelUsbLinkSpeed =
  | 'super_speed_plus'
  | 'super_speed'
  | 'high_speed'
  | 'full_speed'
  | 'low_speed'
  | 'unknown';

export type PixelDisplayState = 'on' | 'off' | 'doze' | 'doze_suspend' | 'unknown';
export type PixelWakefulness = 'awake' | 'asleep' | 'dozing' | 'dreaming' | 'unknown';
export type PixelStoragePreEol = 'normal' | 'warning' | 'urgent' | 'unknown';
export type PixelSystemServiceName = 'phone' | 'isms' | 'telecom' | 'audio' | 'connectivity' | 'wifi' | 'usb';

export type PixelHardwareFindingCode =
  | 'thermal_warning'
  | 'thermal_critical'
  | 'usb_contaminant'
  | 'battery_health_fault'
  | 'low_usb_charging_power'
  | 'storage_wear_high'
  | 'storage_eol_warning'
  | 'modem_missing'
  | 'sim_not_ready'
  | 'audio_hal_unavailable'
  | 'sensors_unavailable'
  | 'system_service_failed'
  | 'bootloader_unlocked'
  | 'incomplete_reading';

export interface PixelHardwareCheckResult {
  readonly checkedAtMs: number;
  readonly complete: boolean;
  readonly overall: 'healthy' | 'attention' | 'critical' | 'partial';
  readonly findings: readonly PixelHardwareFindingCode[];
  readonly thermal: {
    readonly status: PixelThermalStatus;
    readonly skinDeciC: number | null;
    readonly cpuDeciC: number | null;
    readonly gpuDeciC: number | null;
    readonly batteryDeciC: number | null;
    readonly usbPortDeciC: number | null;
    readonly modemDeciC: number | null;
  };
  readonly battery: {
    readonly percent: number | null;
    readonly charge: PixelBatteryChargeState;
    readonly plugged: PixelBatteryPluggedState;
    readonly health: PixelBatteryHealthState;
    readonly present: boolean | null;
    readonly tempDeciC: number | null;
    readonly voltageMv: number | null;
    readonly currentNowMa: number | null;
    readonly maxChargingCurrentMa: number | null;
    readonly maxChargingVoltageMv: number | null;
    readonly cycles: number | null;
    readonly chargeCounterMah: number | null;
    readonly capacityPercent: number | null;
  };
  readonly usb: {
    readonly connected: boolean | null;
    readonly configured: boolean | null;
    readonly portConnected: boolean | null;
    readonly contaminant: boolean | null;
    readonly dataRole: 'device' | 'host' | 'none' | 'unknown';
    readonly powerRole: 'sink' | 'source' | 'none' | 'unknown';
    readonly linkSpeed: PixelUsbLinkSpeed;
  };
  readonly display: {
    readonly state: PixelDisplayState;
    readonly wakefulness: PixelWakefulness;
    readonly stayOn: boolean | null;
    readonly brightness: number | null;
    readonly refreshRateHz: number | null;
  };
  readonly radioAndAudio: {
    readonly modemPresent: boolean | null;
    readonly simSlotsPresent: number | null;
    readonly simSlotsReady: number | null;
    readonly audioMode: PixelAudioMode;
    readonly micMuted: boolean | null;
    readonly audioHalOk: boolean | null;
  };
  readonly platform: {
    readonly sensorCount: number | null;
    readonly sensorsOk: boolean | null;
    readonly storageWearPercent: number | null;
    readonly storagePreEol: PixelStoragePreEol;
    readonly verifiedBoot: PixelVerifiedBootState;
    readonly bootloaderLocked: boolean | null;
    readonly failedSystemServices: readonly PixelSystemServiceName[];
  };
}

export interface ReadHardwareCheckOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly nowMs?: number;
}

const WS = '[ \t]';
const SYSTEM_SERVICES: readonly PixelSystemServiceName[] = [
  'phone',
  'isms',
  'telecom',
  'audio',
  'connectivity',
  'wifi',
  'usb',
];

export const HARDWARE_POWER_USB_CMD =
  'exec 2>/dev/null; ' +
  `dumpsys -t 2 battery | sed -nE '` +
  `s/^${WS}*AC powered:${WS}*(true|false)${WS}*$/bat.ac=\\1/p` +
  '\n' +
  `s/^${WS}*USB powered:${WS}*(true|false)${WS}*$/bat.usb=\\1/p` +
  '\n' +
  `s/^${WS}*Wireless powered:${WS}*(true|false)${WS}*$/bat.wl=\\1/p` +
  '\n' +
  `s/^${WS}*Dock powered:${WS}*(true|false)${WS}*$/bat.dk=\\1/p` +
  '\n' +
  `s/^${WS}*Max charging current:${WS}*([0-9]+)${WS}*$/bat.maxc=\\1/p` +
  '\n' +
  `s/^${WS}*Max charging voltage:${WS}*([0-9]+)${WS}*$/bat.maxv=\\1/p` +
  '\n' +
  `s/^${WS}*status:${WS}*([0-9]+)${WS}*$/bat.st=\\1/p` +
  '\n' +
  `s/^${WS}*health:${WS}*([0-9]+)${WS}*$/bat.hl=\\1/p` +
  '\n' +
  `s/^${WS}*present:${WS}*(true|false)${WS}*$/bat.pr=\\1/p` +
  '\n' +
  `s/^${WS}*level:${WS}*([0-9]+)${WS}*$/bat.lv=\\1/p` +
  '\n' +
  `s/^${WS}*scale:${WS}*([0-9]+)${WS}*$/bat.sc=\\1/p` +
  '\n' +
  `s/^${WS}*voltage:${WS}*([0-9]+)${WS}*$/bat.mv=\\1/p` +
  '\n' +
  `s/^${WS}*temperature:${WS}*(-?[0-9]+)${WS}*$/bat.tc=\\1/p` +
  '\n' +
  `s/^${WS}*Charge counter:${WS}*([0-9]+)${WS}*$/bat.cc=\\1/p` +
  '\n' +
  `s/^${WS}*(Battery )?[Cc]ycle count:${WS}*([0-9]+)${WS}*$/bat.cy=\\2/p' | head -n 24; ` +
  `cn=$(cat /sys/class/power_supply/battery/current_now); printf '%s\\n' "$cn" | sed -nE 's/^(-?[0-9]{1,10})$/bat.cnow=\\1/p'; ` +
  `cf=$(cat /sys/class/power_supply/battery/charge_full); cd=$(cat /sys/class/power_supply/battery/charge_full_design); ` +
  `printf '%s,%s\\n' "$cf" "$cd" | sed -nE 's/^([0-9]{1,10}),([0-9]{1,10})$/bat.cap=\\1,\\2/p'; ` +
  `dumpsys -t 1 usb | sed -nE '` +
  `s/^${WS}*mConnected[=:]${WS}*(true|false).*$/usb.conn=\\1/p` +
  '\n' +
  `s/^${WS}*mConfigured[=:]${WS}*(true|false).*$/usb.conf=\\1/p` +
  '\n' +
  `/data_role=/{` +
  '\n' +
  `h; s/^.*data_role=(device|host|none).*$/usb.dr=\\1/p; g` +
  '\n' +
  `}` +
  '\n' +
  `/power_role=/{` +
  '\n' +
  `h; s/^.*power_role=(sink|source|none).*$/usb.pr=\\1/p; g` +
  '\n' +
  `}` +
  '\n' +
  `/connected=(true|false)/{` +
  '\n' +
  `h; s/^.*connected=(true|false).*$/usb.pconn=\\1/p; g` +
  '\n' +
  `}` +
  '\n' +
  `/contaminant/s/^.*contaminant[^=]*=(DETECTED|NOT_DETECTED|DISABLED|NOT_SUPPORTED).*$/usb.cont=\\1/p' | head -n 12; ` +
  `for f in /sys/class/udc/*/current_speed; do if [ -r "$f" ]; then sed -nE 's/^(super-speed-plus|super-speed|high-speed|full-speed|low-speed)$/usb.spd=\\1/p' "$f" | head -n 1; break; fi; done; ` +
  `dumpsys -t 1 power | sed -nE 's/^${WS}*mWakefulness=(Awake|Asleep|Dozing|Dreaming).*$/disp.wake=\\1/p; s/^${WS}*mStayOn=(true|false).*$/disp.stay=\\1/p' | head -n 4; ` +
  `dumpsys -t 1 display | sed -nE 's/^${WS}*mScreenState=(ON|OFF|DOZE|DOZE_SUSPEND).*$/disp.st=\\1/p; s/^.*renderFrameRate=([0-9]{2,3}(\\.[0-9]+)?).*$/disp.hz=\\1/p; s/^.*fps=([0-9]{2,3}(\\.[0-9]+)?).*$/disp.hz=\\1/p' | head -n 4; ` +
  `settings get system screen_brightness | sed -nE 's/^([0-9]{1,3})$/disp.br=\\1/p' | head -n 1; true`;

export const HARDWARE_SENSORS_THERMAL_CMD =
  'exec 2>/dev/null; ' +
  `dumpsys -t 1 thermalservice | sed -nE '` +
  `s/^${WS}*Current Status:${WS}*([0-6]).*$/hw.thst=\\1/p` +
  '\n' +
  `/^Current temperatures from HAL:/,/^(Current cooling|HAL Ready|Cached|Thermal|${WS}*$)/s/^${WS}*Temperature\\{mValue=(-?[0-9]+(\\.[0-9]+)?),${WS}*mType=([0-5]),.*$/hw.th=\\3:\\1/p' | head -n 48; ` +
  `bb=$(getprop gsm.version.baseband); if [ -n "$bb" ]; then echo hw.modem=true; elif [ -n "$(getprop ro.build.version.sdk)" ]; then echo hw.modem=false; fi; ` +
  `sim='READY|LOADED|ABSENT|NOT_READY|PIN_REQUIRED|PUK_REQUIRED|NETWORK_LOCKED|CARD_IO_ERROR|CARD_RESTRICTED|PERM_DISABLED|UNKNOWN'; ` +
  `getprop gsm.sim.state | sed -nE 's/^(('"$sim"')(,('"$sim"'))?)$/hw.sim=\\1/p' | head -n 1; ` +
  `dumpsys -t 1 audio | sed -nE '` +
  `s/^${WS}*In mode:${WS}*(MODE_NORMAL|MODE_RINGTONE|MODE_IN_CALL|MODE_IN_COMMUNICATION|MODE_CALL_SCREENING).*$/hw.amode=\\1/p` +
  '\n' +
  `s/^${WS}*Microphone mute:${WS}*(true|false).*$/hw.micm=\\1/p` +
  '\n' +
  `s/^${WS}*mMicMuteFrom(Switch|Restrictions|Api)=(true|false).*$/hw.micm2=\\2/p' | head -n 8; ` +
  `case "$(service check media.audio_flinger)" in *": found") echo hw.ahal=true;; *": not found") echo hw.ahal=false;; esac; ` +
  `dumpsys -t 1 sensorservice | sed -nE 's/^${WS}*Total ([0-9]{1,3}) h\\/w sensors.*$/hw.sens=\\1/p' | head -n 1; ` +
  `getprop ro.boot.verifiedbootstate | sed -nE 's/^(green|yellow|orange|red)$/hw.vb=\\1/p' | head -n 1; ` +
  `getprop ro.boot.flash.locked | sed -nE 's/^([01])$/hw.bl=\\1/p' | head -n 1; ` +
  `getprop ro.boot.vbmeta.device_state | sed -nE 's/^(locked|unlocked)$/hw.bl2=\\1/p' | head -n 1; ` +
  `for f in /sys/devices/platform/*/health_descriptor/life_time_estimation_a /sys/bus/scsi/devices/*/health_descriptor/life_time_estimation_a; do ` +
  `if [ -r "$f" ]; then sed -nE 's/^(0x0[1-9aAbB])$/hw.ufs_a=\\1/p' "$f" | head -n 1; break; fi; done; ` +
  `for f in /sys/devices/platform/*/health_descriptor/life_time_estimation_b /sys/bus/scsi/devices/*/health_descriptor/life_time_estimation_b; do ` +
  `if [ -r "$f" ]; then sed -nE 's/^(0x0[1-9aAbB])$/hw.ufs_b=\\1/p' "$f" | head -n 1; break; fi; done; ` +
  `for f in /sys/devices/platform/*/health_descriptor/pre_eol_info /sys/bus/scsi/devices/*/health_descriptor/pre_eol_info; do ` +
  `if [ -r "$f" ]; then sed -nE 's/^(0x0[1-3])$/hw.ufs_eol=\\1/p' "$f" | head -n 1; break; fi; done; ` +
  `for s in phone isms telecom audio connectivity wifi usb; do ` +
  `case "$(service check "$s")" in *": found") echo "sys.svc=$s:ok";; *": not found") echo "sys.svc=$s:fail";; esac; done; true`;

function parseSimSlots(raw: string): { present: number; ready: number } | null {
  const tokens = raw.split(',');
  if (tokens.length < 1 || tokens.length > 2) return null;
  let present = 0;
  let ready = 0;
  for (const tok of tokens) {
    if (tok === 'ABSENT') continue;
    if (tok === 'READY' || tok === 'LOADED') {
      present += 1;
      ready += 1;
    } else if (
      tok === 'NOT_READY' ||
      tok === 'PIN_REQUIRED' ||
      tok === 'PUK_REQUIRED' ||
      tok === 'NETWORK_LOCKED' ||
      tok === 'CARD_IO_ERROR' ||
      tok === 'CARD_RESTRICTED' ||
      tok === 'PERM_DISABLED'
    ) {
      present += 1;
    }
  }
  return { present, ready };
}

function parseUfsHexPercent(raw: string): number | null {
  if (!/^0x0[1-9aAbB]$/.test(raw)) return null;
  const n = Number.parseInt(raw.slice(2), 16);
  if (!Number.isSafeInteger(n) || n < 1 || n > 0x0b) return null;
  return Math.min(n * 10, 100);
}

/** Pure parser for combined `HARDWARE_POWER_USB_CMD` + `HARDWARE_SENSORS_THERMAL_CMD` outputs. */
export function parseHardwareCheckOutput(
  powerUsbStdout: string,
  sensorsThermalStdout: string,
  options: { readonly complete: boolean; readonly nowMs?: number },
): PixelHardwareCheckResult {
  const combined = `${powerUsbStdout}\n${sensorsThermalStdout}`;

  let thermalStatus: PixelThermalStatus = 'unknown';
  let skinDeciC: number | null = null;
  let cpuDeciC: number | null = null;
  let gpuDeciC: number | null = null;
  let batteryThermalDeciC: number | null = null;
  let usbPortDeciC: number | null = null;
  let modemDeciC: number | null = null;

  let batAc: boolean | null = null;
  let batUsb: boolean | null = null;
  let batWl: boolean | null = null;
  let batDk: boolean | null = null;
  let charge: PixelBatteryChargeState = 'unknown';
  let health: PixelBatteryHealthState = 'unknown';
  let present: boolean | null = null;
  let batLevel: number | null = null;
  let batScale: number | null = null;
  let batTempDeciC: number | null = null;
  let voltageMv: number | null = null;
  let currentNowMa: number | null = null;
  let maxChargingCurrentMa: number | null = null;
  let maxChargingVoltageMv: number | null = null;
  let cycles: number | null = null;
  let chargeCounterMah: number | null = null;
  let capacityPercent: number | null = null;

  let usbConnected: boolean | null = null;
  let usbConfigured: boolean | null = null;
  let usbPortConnected: boolean | null = null;
  let usbContaminant: boolean | null = null;
  let dataRole: PixelHardwareCheckResult['usb']['dataRole'] = 'unknown';
  let powerRole: PixelHardwareCheckResult['usb']['powerRole'] = 'unknown';
  let linkSpeed: PixelUsbLinkSpeed = 'unknown';

  let displayState: PixelDisplayState = 'unknown';
  let wakefulness: PixelWakefulness = 'unknown';
  let stayOn: boolean | null = null;
  let brightness: number | null = null;
  let refreshRateHz: number | null = null;

  let modemPresent: boolean | null = null;
  let simSlotsPresent: number | null = null;
  let simSlotsReady: number | null = null;
  let audioMode: PixelAudioMode = 'unknown';
  let micMute1: boolean | null = null;
  let micMute2Seen = false;
  let micMute2AnyTrue = false;
  let audioHalOk: boolean | null = null;

  let sensorCount: number | null = null;
  let sensorsOk: boolean | null = null;
  let ufsA: number | null = null;
  let ufsB: number | null = null;
  let storagePreEol: PixelStoragePreEol = 'unknown';
  let verifiedBoot: PixelVerifiedBootState = 'unknown';
  let bl1: boolean | null = null;
  let bl2: boolean | null = null;
  const failedSystemServices: PixelSystemServiceName[] = [];

  const updateMax = (cur: number | null, next: number): number => (cur === null || next > cur ? next : cur);

  for (const [k, v] of iterKeyValueLines(combined)) {
    switch (k) {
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
      case 'hw.th': {
        const sep = v.indexOf(':');
        if (sep <= 0) break;
        const typ = v.slice(0, sep);
        const deci = parseDeciInRange(v.slice(sep + 1), -500, 1500);
        if (deci === null) break;
        if (typ === '0') cpuDeciC = updateMax(cpuDeciC, deci);
        else if (typ === '1') gpuDeciC = updateMax(gpuDeciC, deci);
        else if (typ === '2') batteryThermalDeciC = updateMax(batteryThermalDeciC, deci);
        else if (typ === '3') skinDeciC = updateMax(skinDeciC, deci);
        else if (typ === '4') usbPortDeciC = updateMax(usbPortDeciC, deci);
        else if (typ === '5') modemDeciC = updateMax(modemDeciC, deci);
        break;
      }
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
          if (v === '2') charge = 'charging';
          else if (v === '3') charge = 'unplugged';
          else if (v === '4') charge = 'paused';
          else if (v === '5') charge = 'full';
        }
        break;
      case 'bat.hl':
        if (health === 'unknown') {
          if (v === '2') health = 'good';
          else if (v === '3') health = 'overheat';
          else if (v === '4') health = 'dead';
          else if (v === '5') health = 'over_voltage';
          else if (v === '6') health = 'failure';
          else if (v === '7') health = 'cold';
        }
        break;
      case 'bat.pr':
        if (present === null) present = parseStrictBool(v);
        break;
      case 'bat.lv':
        if (batLevel === null) batLevel = parseIntInRange(v, 0, 10_000);
        break;
      case 'bat.sc':
        if (batScale === null) batScale = parseIntInRange(v, 1, 10_000);
        break;
      case 'bat.tc':
        if (batTempDeciC === null) batTempDeciC = parseIntInRange(v, -500, 1000);
        break;
      case 'bat.mv': {
        if (voltageMv === null) {
          let n = parseIntInRange(v, 0, 20_000_000);
          if (n !== null) {
            if (n > 100_000) n = Math.floor(n / 1000);
            if (n <= 20_000) voltageMv = n;
          }
        }
        break;
      }
      case 'bat.cnow': {
        if (currentNowMa === null) {
          const ua = parseIntInRange(v, -30_000_000, 30_000_000);
          if (ua !== null) {
            // Android power_supply current_now is usually in uA; convert if magnitude > 30_000.
            currentNowMa = Math.abs(ua) > 30_000 ? Math.round(ua / 1000) : ua;
          }
        }
        break;
      }
      case 'bat.maxc': {
        if (maxChargingCurrentMa === null) {
          const ua = parseIntInRange(v, 0, 30_000_000);
          if (ua !== null) maxChargingCurrentMa = Math.round(ua / 1000);
        }
        break;
      }
      case 'bat.maxv': {
        if (maxChargingVoltageMv === null) {
          const uv = parseIntInRange(v, 0, 50_000_000);
          if (uv !== null) maxChargingVoltageMv = Math.round(uv / 1000);
        }
        break;
      }
      case 'bat.cy':
        if (cycles === null) cycles = parseIntInRange(v, 0, 100_000);
        break;
      case 'bat.cc': {
        if (chargeCounterMah === null) {
          const uah = parseIntInRange(v, 0, 50_000_000);
          if (uah !== null) chargeCounterMah = Math.floor(uah / 1000);
        }
        break;
      }
      case 'bat.cap': {
        if (capacityPercent === null) {
          const parts = v.split(',');
          if (parts.length === 2) {
            const cf = parseIntInRange(parts[0] ?? '', 0, 10_000_000_000);
            const cd = parseIntInRange(parts[1] ?? '', 1, 10_000_000_000);
            if (cf !== null && cd !== null) {
              const pct = Math.round((cf * 100) / cd);
              if (pct >= 0 && pct <= 150) capacityPercent = pct;
            }
          }
        }
        break;
      }
      case 'usb.conn':
        if (usbConnected === null) usbConnected = parseStrictBool(v);
        break;
      case 'usb.conf':
        if (usbConfigured === null) usbConfigured = parseStrictBool(v);
        break;
      case 'usb.pconn':
        if (usbPortConnected === null) usbPortConnected = parseStrictBool(v);
        break;
      case 'usb.cont':
        if (usbContaminant === null) {
          if (v === 'DETECTED') usbContaminant = true;
          else if (v === 'NOT_DETECTED') usbContaminant = false;
        }
        break;
      case 'usb.dr':
        if (dataRole === 'unknown' && (v === 'device' || v === 'host' || v === 'none')) dataRole = v;
        break;
      case 'usb.pr':
        if (powerRole === 'unknown' && (v === 'sink' || v === 'source' || v === 'none')) powerRole = v;
        break;
      case 'usb.spd':
        if (linkSpeed === 'unknown') {
          if (v === 'super-speed-plus') linkSpeed = 'super_speed_plus';
          else if (v === 'super-speed') linkSpeed = 'super_speed';
          else if (v === 'high-speed') linkSpeed = 'high_speed';
          else if (v === 'full-speed') linkSpeed = 'full_speed';
          else if (v === 'low-speed') linkSpeed = 'low_speed';
        }
        break;
      case 'disp.st':
        if (displayState === 'unknown') {
          if (v === 'ON') displayState = 'on';
          else if (v === 'OFF') displayState = 'off';
          else if (v === 'DOZE') displayState = 'doze';
          else if (v === 'DOZE_SUSPEND') displayState = 'doze_suspend';
        }
        break;
      case 'disp.wake':
        if (wakefulness === 'unknown') {
          if (v === 'Awake') wakefulness = 'awake';
          else if (v === 'Asleep') wakefulness = 'asleep';
          else if (v === 'Dozing') wakefulness = 'dozing';
          else if (v === 'Dreaming') wakefulness = 'dreaming';
        }
        break;
      case 'disp.stay':
        if (stayOn === null) stayOn = parseStrictBool(v);
        break;
      case 'disp.br':
        if (brightness === null) brightness = parseIntInRange(v, 0, 255);
        break;
      case 'disp.hz': {
        if (refreshRateHz === null) {
          const hz = parseFloatInRange(v, 1, 240);
          if (hz !== null) refreshRateHz = Math.round(hz);
        }
        break;
      }
      case 'hw.modem':
        if (modemPresent === null) modemPresent = parseStrictBool(v);
        break;
      case 'hw.sim':
        if (simSlotsPresent === null) {
          const parsed = parseSimSlots(v);
          if (parsed) {
            simSlotsPresent = parsed.present;
            simSlotsReady = parsed.ready;
          }
        }
        break;
      case 'hw.amode':
        if (audioMode === 'unknown') {
          if (v === 'MODE_NORMAL') audioMode = 'normal';
          else if (v === 'MODE_RINGTONE') audioMode = 'ringtone';
          else if (v === 'MODE_IN_CALL') audioMode = 'in_call';
          else if (v === 'MODE_IN_COMMUNICATION') audioMode = 'in_communication';
          else if (v === 'MODE_CALL_SCREENING') audioMode = 'call_screening';
        }
        break;
      case 'hw.micm':
        if (micMute1 === null) micMute1 = parseStrictBool(v);
        break;
      case 'hw.micm2': {
        const b = parseStrictBool(v);
        if (b !== null) {
          micMute2Seen = true;
          if (b) micMute2AnyTrue = true;
        }
        break;
      }
      case 'hw.ahal':
        if (audioHalOk === null) audioHalOk = parseStrictBool(v);
        break;
      case 'hw.sens':
        if (sensorCount === null) {
          const n = parseIntInRange(v, 0, 256);
          if (n !== null) {
            sensorCount = n;
            sensorsOk = n > 0;
          }
        }
        break;
      case 'hw.ufs_a':
        if (ufsA === null) ufsA = parseUfsHexPercent(v);
        break;
      case 'hw.ufs_b':
        if (ufsB === null) ufsB = parseUfsHexPercent(v);
        break;
      case 'hw.ufs_eol':
        if (storagePreEol === 'unknown') {
          if (v === '0x01') storagePreEol = 'normal';
          else if (v === '0x02') storagePreEol = 'warning';
          else if (v === '0x03') storagePreEol = 'urgent';
        }
        break;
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
      case 'sys.svc': {
        const sep = v.indexOf(':');
        if (sep <= 0) break;
        const name = v.slice(0, sep) as PixelSystemServiceName;
        const st = v.slice(sep + 1);
        if (st === 'fail' && SYSTEM_SERVICES.includes(name) && !failedSystemServices.includes(name)) {
          failedSystemServices.push(name);
        }
        break;
      }
    }
  }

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

  const micMuted: boolean | null = micMute1 !== null ? micMute1 : micMute2Seen ? micMute2AnyTrue : null;
  const bootloaderLocked: boolean | null = bl1 !== null ? bl1 : bl2;
  const storageWearPercent: number | null =
    ufsA !== null && ufsB !== null ? Math.max(ufsA, ufsB) : (ufsA ?? ufsB);

  const findings: PixelHardwareFindingCode[] = [];
  const addFinding = (code: PixelHardwareFindingCode) => {
    if (!findings.includes(code)) findings.push(code);
  };

  let critical = false;
  if (
    thermalStatus === 'severe' ||
    thermalStatus === 'critical' ||
    thermalStatus === 'emergency' ||
    thermalStatus === 'shutdown'
  ) {
    addFinding('thermal_critical');
    critical = true;
  } else if (thermalStatus === 'light' || thermalStatus === 'moderate') {
    addFinding('thermal_warning');
  }

  if (usbContaminant === true) {
    addFinding('usb_contaminant');
    critical = true;
  }
  if (health === 'overheat' || health === 'dead' || health === 'over_voltage' || health === 'failure') {
    addFinding('battery_health_fault');
    critical = true;
  }
  if (
    plugged === 'usb' &&
    maxChargingCurrentMa !== null &&
    maxChargingCurrentMa > 0 &&
    maxChargingCurrentMa < 500
  ) {
    addFinding('low_usb_charging_power');
  }
  if (storageWearPercent !== null && storageWearPercent >= 80) {
    addFinding('storage_wear_high');
  }
  if (storagePreEol === 'warning' || storagePreEol === 'urgent') {
    addFinding('storage_eol_warning');
    if (storagePreEol === 'urgent') critical = true;
  }
  if (modemPresent === false) {
    addFinding('modem_missing');
    critical = true;
  }
  if (simSlotsPresent !== null && simSlotsReady !== null && (simSlotsPresent === 0 || simSlotsReady === 0)) {
    addFinding('sim_not_ready');
  }
  if (audioHalOk === false) {
    addFinding('audio_hal_unavailable');
    critical = true;
  }
  if (sensorsOk === false) {
    addFinding('sensors_unavailable');
  }
  if (failedSystemServices.length > 0) {
    addFinding('system_service_failed');
    critical = true;
  }
  if (bootloaderLocked === false) {
    addFinding('bootloader_unlocked');
  }
  const hasPowerUsbData =
    batteryPercent !== null ||
    charge !== 'unknown' ||
    usbConnected !== null ||
    displayState !== 'unknown' ||
    wakefulness !== 'unknown';
  const hasSensorsThermalData =
    thermalStatus !== 'unknown' ||
    modemPresent !== null ||
    audioHalOk !== null ||
    sensorCount !== null ||
    verifiedBoot !== 'unknown';
  const effectiveComplete = options.complete && hasPowerUsbData && hasSensorsThermalData;

  if (!effectiveComplete) {
    addFinding('incomplete_reading');
  }

  let overall: PixelHardwareCheckResult['overall'];
  if (critical) overall = 'critical';
  else if (!effectiveComplete) overall = 'partial';
  else if (findings.length > 0) overall = 'attention';
  else overall = 'healthy';

  return {
    checkedAtMs: options.nowMs ?? Date.now(),
    complete: effectiveComplete,
    overall,
    findings,
    thermal: {
      status: thermalStatus,
      skinDeciC,
      cpuDeciC,
      gpuDeciC,
      batteryDeciC: batteryThermalDeciC ?? batTempDeciC,
      usbPortDeciC,
      modemDeciC,
    },
    battery: {
      percent: batteryPercent,
      charge,
      plugged,
      health,
      present,
      tempDeciC: batTempDeciC,
      voltageMv,
      currentNowMa,
      maxChargingCurrentMa,
      maxChargingVoltageMv,
      cycles,
      chargeCounterMah,
      capacityPercent,
    },
    usb: {
      connected: usbConnected,
      configured: usbConfigured,
      portConnected: usbPortConnected,
      contaminant: usbContaminant,
      dataRole,
      powerRole,
      linkSpeed,
    },
    display: {
      state: displayState,
      wakefulness,
      stayOn,
      brightness,
      refreshRateHz,
    },
    radioAndAudio: {
      modemPresent,
      simSlotsPresent,
      simSlotsReady,
      audioMode,
      micMuted,
      audioHalOk,
    },
    platform: {
      sensorCount,
      sensorsOk,
      storageWearPercent,
      storagePreEol,
      verifiedBoot,
      bootloaderLocked,
      failedSystemServices,
    },
  };
}

/**
 * Run live complementary hardware checks over the owner's browser ADB session.
 * Preserves partial readings when one command group times out, marking `complete: false`.
 */
export async function readHardwareCheck(
  session: PixelMaintenanceSessionLike,
  options: ReadHardwareCheckOptions = {},
): Promise<PixelHardwareCheckResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HARDWARE_TIMEOUT_MS;
  const halfTimeout = Math.max(250, Math.floor(timeoutMs / 2));

  let powerUsbStdout = '';
  let sensorsThermalStdout = '';
  let complete = true;

  const powerRes = await runBoundedCommand(session, HARDWARE_POWER_USB_CMD, {
    signal: options.signal,
    timeoutMs: halfTimeout,
    maxStdoutBytes: 12 * 1024,
  });
  powerUsbStdout = powerRes.stdout;

  try {
    const sensRes = await runBoundedCommand(session, HARDWARE_SENSORS_THERMAL_CMD, {
      signal: options.signal,
      timeoutMs: Math.max(250, timeoutMs - halfTimeout),
      maxStdoutBytes: 12 * 1024,
    });
    sensorsThermalStdout = sensRes.stdout;
  } catch (err) {
    // Only degrade to partial on non-fatal group timeout; propagate abort/session errors.
    if (isPixelMaintenanceError(err) && err.code === 'timeout') {
      complete = false;
    } else {
      throw err;
    }
  }

  return parseHardwareCheckOutput(powerUsbStdout, sensorsThermalStdout, {
    complete,
    nowMs: options.nowMs ?? Date.now(),
  });
}
